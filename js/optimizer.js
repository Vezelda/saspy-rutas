// optimizer.js — ORS Matrix por chofer + solver local con corredores reales

const Optimizer = {

  MATRIX_URL: 'https://api.openrouteservice.org/v2/matrix/driving-car',

  // Corredor real de cada chofer interior
  CORRIDORS: {
    'HERNAN':   { depts: new Set(['Concepción','San Pedro','Amambay']),
                  waypoints: [
                    { lat:-25.2796, lng:-57.4686 }, // CDD (Asuncion)
                    { lat:-24.66, lng:-56.44 }, // Santani
                    { lat:-22.54, lng:-55.73 }, // Pedro Juan Caballero
                  ]},
    'CARBALLO': { depts: new Set(['Cordillera','Caaguazú','Alto Paraná','Canindeyú']),
                  waypoints: [
                    { lat:-25.2796, lng:-57.4686 }, // CDD
                    { lat:-25.39, lng:-57.15 }, // Caacupe
                    { lat:-25.47, lng:-56.46 }, // Coronel Oviedo
                    { lat:-25.52, lng:-54.61 }, // Ciudad del Este
                  ]},
    'JOSE':     { depts: new Set(['Paraguarí','Guairá','Itapúa','Misiones']),
                  waypoints: [
                    { lat:-25.2796, lng:-57.4686 }, // CDD
                    { lat:-25.63, lng:-57.15 }, // Paraguari
                    { lat:-25.78, lng:-56.45 }, // Villarrica
                    { lat:-27.33, lng:-55.87 }, // Encarnacion
                  ]},
  },

  INTERIOR_DEPTS: new Set([
    'Amambay','Caaguazú','Alto Paraná','Canindeyú','Guairá','Itapúa',
    'Misiones','Paraguarí','San Pedro','Concepción','Cordillera',
    'Presidente Hayes','Neembucú','Pdte. Hayes',
  ]),

  SPEED: { city: 33, interior: 68 },

  // ── Haversine (km) ─────────────────────────────────────────────────────
  haversine(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dL = (b.lat-a.lat)*r, dG = (b.lng-a.lng)*r;
    const s  = Math.sin(dL/2)**2 + Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dG/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1-s));
  },

  // ── Distancia de un punto a la polilínea del corredor (proyección sobre segmento más cercano) ──
  corridorPosition(stop, corridor) {
    let bestProj = -Infinity;
    const wps = corridor.waypoints;
    for (let i=0; i<wps.length-1; i++) {
      const ax=wps[i].lng,   ay=wps[i].lat;
      const bx=wps[i+1].lng, by=wps[i+1].lat;
      const dx=bx-ax, dy=by-ay;
      const len2 = dx*dx + dy*dy;
      if (len2===0) continue;
      const t = Math.max(0, Math.min(1, ((stop.lng-ax)*dx + (stop.lat-ay)*dy) / len2));
      // Proyección acumulada: distancia desde inicio del corredor hasta el punto proyectado
      const segLen = Math.sqrt(len2);
      const accumulated = i * 1000 + t * segLen * 111; // aprox km acumulados
      if (accumulated > bestProj) bestProj = accumulated;
    }
    return bestProj;
  },

  // ── Obtener matriz ORS real (por chofer, max ~25+1=26 puntos = 676 celdas) ──
  async fetchMatrix(points, apiKey) {
    const locations = points.map(p => [p.lng, p.lat]);
    const res = await fetch(this.MATRIX_URL, {
      method: 'POST',
      headers: { 'Authorization': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ locations, metrics: ['duration','distance'] }),
    });
    if (!res.ok) {
      const err = await res.json().catch(()=>({}));
      throw new Error(err.error?.message || 'Matrix API error ' + res.status);
    }
    const data = await res.json();
    return { durations: data.durations, distances: data.distances };
  },

  // ── Matriz local Haversine (fallback sin API) ──────────────────────────
  buildLocalMatrix(points, isInterior) {
    const n = points.length;
    const spd = isInterior ? this.SPEED.interior : this.SPEED.city;
    const dur = Array.from({length:n}, () => new Array(n).fill(0));
    const dst = Array.from({length:n}, () => new Array(n).fill(0));
    for (let i=0; i<n; i++) for (let j=0; j<n; j++) {
      if (i===j) continue;
      const km = this.haversine(points[i], points[j]);
      dst[i][j] = km * 1000;
      dur[i][j] = (km / spd) * 3600;
    }
    return { durations: dur, distances: dst };
  },

  // ── Consolidar paradas muy cercanas (< 100m) ──────────────────────────
  consolidateNearby(stops, maxDistKm = 0.1) {
    // Usa componentes conectadas para agrupar paradas cercanas transitivamente
    // Ejemplo: si A-B están a 50m, B-C a 50m → A,B,C en el mismo grupo
    // maxDistKm = 0.1 → ~100m
    
    const n = stops.length;
    if (n === 0) return { groups: [], mapping: {} };
    
    // Construir grafo de adyacencia
    const adj = Array.from({length: n}, () => []);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dist = this.haversine(stops[i], stops[j]);
        if (dist <= maxDistKm) {
          adj[i].push(j);
          adj[j].push(i);
        }
      }
    }
    
    // DFS para encontrar componentes conectadas
    const visited = Array(n).fill(false);
    const groups = [];
    const mapping = {};
    
    const dfs = (idx, group) => {
      visited[idx] = true;
      group.push(stops[idx]);
      for (const next of adj[idx]) {
        if (!visited[next]) dfs(next, group);
      }
    };
    
    for (let i = 0; i < n; i++) {
      if (!visited[i]) {
        const group = [];
        dfs(i, group);
        const groupIdx = groups.length;
        groups.push(group);
        group.forEach(s => { mapping[s.id] = groupIdx; });
      }
    }
    
    return { groups, mapping };
  },

  // ── Auto-asignación por corredor ───────────────────────────────────────
  autoAssign(session) {
    const stops    = Storage.getStops();
    const drivers  = Storage.getDrivers();
    const carriers = Storage.getCarriers();
    const sMap     = Object.fromEntries(stops.map(s => [s.id, s]));

    const activeDrivers = session.assignments.map(a => {
      const d = drivers.find(x => x.id === a.driverId);
      return { ...a, name: d?.name || '' };
    });

    const activeStops = Object.entries(session.packages)
      .filter(([, qty]) => qty > 0)
      .map(([id]) => sMap[id])
      .filter(s => s && s.lat !== null && s.type !== 'DEPOT');
    
    // Consolidar paradas cercanas (< 100m)
    const { groups: nearbyGroups, mapping: nearbyMapping } = this.consolidateNearby(activeStops);

    const findDriver = (name) => activeDrivers.find(a => a.name === name);
    const result = {};

    for (const stop of activeStops) {
      let assigned = false;
      // Buscar corredor que cubra este departamento
      for (const [dName, corridor] of Object.entries(this.CORRIDORS)) {
        if (corridor.depts.has(stop.dept)) {
          const driver = findDriver(dName);
          if (driver) { result[stop.id] = driver.driverId; assigned = true; break; }
        }
      }
      if (assigned) continue;

      // Parada de interior sin corredor disponible → interior fallback
      if (this.INTERIOR_DEPTS.has(stop.dept)) {
        const anyInterior = activeDrivers.find(a => this.CORRIDORS[a.name]);
        if (anyInterior) { result[stop.id] = anyInterior.driverId; continue; }
      }

      // Parada urbana → balance entre conductores urbanos y transportadoras
      const urban = [
        ...activeDrivers.filter(a => !this.CORRIDORS[a.name]),
        ...(session.carrierAssignments||[]).map(a => ({ driverId: a.carrierId })),
      ];
      if (!urban.length && activeDrivers.length) {
        result[stop.id] = activeDrivers[0].driverId; continue;
      }
      if (urban.length) {
        const counts = Object.fromEntries(urban.map(a => [a.driverId, 0]));
        Object.values(result).forEach(id => { if (counts[id]!==undefined) counts[id]++; });
        urban.sort((a,b) => (counts[a.driverId]||0) - (counts[b.driverId]||0));
        result[stop.id] = urban[0].driverId;
      }
    }
    
    // Consolidar: asegurarar que todos los stops de un grupo cercano tengan el mismo chofer
    for (const group of nearbyGroups) {
      if (group.length <= 1) continue;
      // Usar la asignación del primer stop del grupo
      const mainId = group[0].id;
      const mainDriverId = result[mainId];
      if (!mainDriverId) continue;
      // Asignar todos los demás al mismo chofer
      for (let i = 1; i < group.length; i++) {
        result[group[i].id] = mainDriverId;
      }
    }
    
    return result;
  },


  // ── Calcular descansos por tiempo de conducción real ──────────────────
  insertBreaks(steps, breakInterval) {
    if (!breakInterval || breakInterval <= 0) return steps;
    const result = [];
    let drivingSinceBreak = 0;
    let prevDeparture = steps.length ? steps[0].arrival : 0;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.type === 'job') {
        const driving = step.arrival - prevDeparture;
        drivingSinceBreak += Math.max(0, driving);
        if (drivingSinceBreak >= breakInterval) {
          result.push({
            type: 'break',
            arrival: step.arrival,
            duration: 1800, // 30 min
            stopId: null,
          });
          drivingSinceBreak = 0;
        }
        result.push(step);
        prevDeparture = step.arrival + (step.service || 0);
      } else {
        result.push(step);
      }
    }
    return result;
  },

  // ── Optimización principal ────────────────────────────────────────────
  async optimize(session, onProgress) {
    const allStops = Storage.getStops();
    const drivers  = Storage.getDrivers();
    const carriers = Storage.getCarriers();
    const sMap     = Object.fromEntries(allStops.map(s => [s.id, s]));
    const dMap     = Object.fromEntries(drivers.map(d => [d.id, d]));
    const cMap     = Object.fromEntries(carriers.map(c => [c.id, c]));
    const depot    = allStops.find(s => s.type === 'DEPOT');
    if (!depot?.lat) throw new Error('El CDD no tiene coordenadas.');

    const apiKey = Storage.getApiKey();

    const stopsByAssigned = {};
    for (const [stopId, qty] of Object.entries(session.packages)) {
      if (!qty || qty <= 0) continue;
      const assignedId = session.stopAssignments?.[stopId];
      if (!assignedId) continue;
      const stop = sMap[stopId];
      if (!stop || stop.lat === null) continue;
      if (!stopsByAssigned[assignedId]) stopsByAssigned[assignedId] = [];
      stopsByAssigned[assignedId].push(stop);
    }

    const allRoutes = [];
    const allUnassigned = Object.entries(session.packages)
      .filter(([id, qty]) => qty > 0 && !session.stopAssignments?.[id])
      .map(([id]) => ({ stopId: id, reason: 'Sin chofer asignado' }));

    const totalDrivers = session.assignments.filter(a => (stopsByAssigned[a.driverId]||[]).length > 0).length;
    let done = 0;

    for (let ai = 0; ai < session.assignments.length; ai++) {
      const asgn        = session.assignments[ai];
      const driverStops = stopsByAssigned[asgn.driverId] || [];
      if (!driverStops.length) continue;

      const driver     = dMap[asgn.driverId];
      const depTime    = timeToSecs(asgn.departureTime || '06:00');
      const isInterior = driverStops.some(s => this.INTERIOR_DEPTS.has(s.dept));
      const corridor   = driver ? this.CORRIDORS[driver.name] : null;

      onProgress && onProgress(done, totalDrivers, driver?.name || 'Chofer');

      const points = [depot, ...driverStops];
      let matrix;

      // Intentar obtener matriz real de ORS
      if (apiKey) {
        try {
          matrix = await this.fetchMatrix(points, apiKey);
        } catch(e) {
          console.warn('ORS Matrix falló, usando Haversine:', e.message);
          matrix = this.buildLocalMatrix(points, isInterior);
        }
      } else {
        matrix = this.buildLocalMatrix(points, isInterior);
      }

      const solution = this.solveLocal(driverStops, matrix, depTime, session.packages, depot, isInterior, corridor);

      let totalDist = 0, prevNode = 0;
      solution.forEach(s => {
        const idx = driverStops.findIndex(x => x.id === s.stopId);
        if (idx >= 0) { totalDist += matrix.distances[prevNode][idx+1]; prevNode = idx+1; }
      });

      const endTime = solution.length
        ? solution[solution.length-1].arrival + solution[solution.length-1].service
        : depTime;

      const rawSteps = [
        { type:'start', arrival:depTime, stopId:null },
        ...solution.map(s => ({ type:'job', arrival:s.arrival, service:s.service, stopId:s.stopId })),
        { type:'end', arrival:endTime, stopId:null },
      ];
      const stepsWithBreaks = this.insertBreaks(rawSteps, asgn.breakInterval || 0);

      allRoutes.push({
        vehicleIdx: ai, duration: endTime-depTime, distance: totalDist, isCarrier: false,
        breakInterval: asgn.breakInterval || 0,
        steps: stepsWithBreaks,
      });

      done++;
      // Pausa entre llamadas a ORS
      if (apiKey && ai < session.assignments.length-1) await new Promise(r => setTimeout(r, 500));
    }

    // Transportadoras
    for (const ca of (session.carrierAssignments||[])) {
      const cStops = stopsByAssigned[ca.carrierId] || [];
      if (!cStops.length) continue;
      const carrier = cMap[ca.carrierId];
      allRoutes.push({
        vehicleIdx: null, carrierId: ca.carrierId,
        carrierName: carrier?.name || 'Transportadora',
        duration: 0, distance: 0, isCarrier: true,
        steps: cStops.map(s => ({ type:'job', arrival:0, service:0, stopId:s.id })),
      });
    }

    onProgress && onProgress(totalDrivers, totalDrivers, 'Completado');
    if (!allRoutes.length) throw new Error('No se genero ninguna ruta.');
    return { routes: allRoutes, unassigned: allUnassigned };
  },

  // ── Solver: corredor real → ventanas de tiempo → 2-opt ────────────────
  // ── SWEEP Algorithm: Barrido angular desde depot ────────────────────────
  // Agrupa paradas en "sectores" geográficos → menos cruces, mejor local
  sweepAlgorithm(stops, depot) {
    const n = stops.length;
    if (n === 0) return [];
    
    // Calcular ángulo polar de cada parada respecto al depot
    const angles = stops.map((s, i) => {
      const dy = s.lat - depot.lat;
      const dx = s.lng - depot.lng;
      const angle = Math.atan2(dy, dx); // -π a π
      return { i, angle, dist: this.haversine(depot, s) };
    });
    
    // Ordenar por ángulo (crea "barridoo" desde 0° a 360°)
    angles.sort((a, b) => {
      // Si ángulos cerca, ordenar por distancia (cercanas primero)
      const angleDiff = a.angle - b.angle;
      if (Math.abs(angleDiff) > 0.2) return angleDiff; // > ~11°
      return a.dist - b.dist; // dentro del sector, por distancia
    });
    
    return angles.map(x => x.i);
  },

  solveLocal(stops, matrix, depTime, packages, depot, isInterior, corridor) {
    const n = stops.length;
    if (n === 0) return [];

    let order;

    if (corridor) {
      // Ordenar por posición a lo largo de la polilínea del corredor
      // Aplica a TODOS los stops del chofer (incluyendo Central/urbanos que van de camino)
      order = stops
        .map((s, i) => ({ i, pos: this.corridorPosition(s, corridor) }))
        .sort((a, b) => a.pos - b.pos)
        .map(x => x.i);

    } else if (isInterior) {
      // Interior sin corredor: por distancia desde depot
      order = stops
        .map((s, i) => ({ i, dist: this.haversine(depot, s) }))
        .sort((a, b) => a.dist - b.dist)
        .map(x => x.i);

    } else {
      // Ciudad: Sweep Algorithm para agrupar en sectores geográficos
      order = this.sweepAlgorithm(stops, depot);
    }

    // Ajustar ventanas de tiempo sin romper la lógica de corredor
    order = this.enforceWindows(order, stops, matrix, depTime, packages);

    // 2-opt mejora el orden final
    order = this.twoOpt(order, stops, matrix, packages, depTime);
    return this.replayRoute(order, stops, matrix, packages, depTime);
  },

  // Nearest-neighbor para rutas urbanas (sin API real, da buen orden local)
  nearestNeighborOrder(stops, matrix) {
    const n = stops.length;
    const visited = new Array(n).fill(false);
    const order = [];
    let cur = 0; // depot

    for (let iter = 0; iter < n; iter++) {
      let bestJ = -1, bestD = Infinity;
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        if (matrix.durations[cur][j+1] < bestD) {
          bestD = matrix.durations[cur][j+1];
          bestJ = j;
        }
      }
      if (bestJ === -1) break;
      visited[bestJ] = true;
      order.push(bestJ);
      cur = bestJ + 1;
    }
    return order;
  },

  enforceWindows(order, stops, matrix, depTime, packages) {  // depTime passed through for overnight fix
    const result = [], remaining = order.slice();
    let cur = 0, time = depTime;
    while (remaining.length) {
      let picked = 0;
      // Buscar primero dentro del orden dado que sea factible
      for (let k = 0; k < remaining.length; k++) {
        const j   = remaining[k];
        const arr = Math.max(time + matrix.durations[cur][j+1], this._opens(stops[j], depTime));
        if (arr <= this._closes(stops[j], depTime)) { picked = k; break; }
      }
      const j = remaining.splice(picked, 1)[0];
      result.push(j);
      const arr = Math.max(time + matrix.durations[cur][j+1], this._opens(stops[j], depTime));
      time = arr + this._svc(stops[j], packages);
      cur  = j + 1;
    }
    return result;
  },

  twoOpt(route, stops, matrix, packages, depTime) {
    let best = route.slice();
    let bestCost = this.routeCost(this.replayRoute(best, stops, matrix, packages, depTime));
    let improved = true;
    while (improved) {
      improved = false;
      outer:
      for (let i=0; i<best.length-1; i++) {
        for (let j=i+2; j<best.length; j++) {
          const cand = [...best.slice(0,i+1), ...best.slice(i+1,j+1).reverse(), ...best.slice(j+1)];
          const cost = this.routeCost(this.replayRoute(cand, stops, matrix, packages, depTime));
          if (cost < bestCost - 30) { best=cand; bestCost=cost; improved=true; break outer; }
        }
      }
    }
    return best;
  },

  routeCost(r) { return r.length ? r[r.length-1].arrival + r[r.length-1].service : 0; },

  replayRoute(route, stops, matrix, packages, depTime) {
    const result=[]; let cur=0, time=depTime;
    for (const idx of route) {
      const travelTime = matrix.durations[cur][idx+1];
      const arr = Math.max(time + travelTime, this._opens(stops[idx], depTime));
      const svc = this._svc(stops[idx], packages);
      result.push({ stopId:stops[idx].id, arrival:arr, service:svc, travelTime });
      time = arr + svc; cur = idx+1;
    }
    return result;
  },

  // depTime: hora de salida en segundos — necesaria para rutas nocturnas
  _opens(s, depTime) {
    const raw = s.opens ? timeToSecs(s.opens) : 0;
    if (!depTime) return raw;
    // Si la ruta arranca tarde (>18h) y la ventana ya "pasó", la corremos al día siguiente
    return (depTime >= 18*3600 && raw < depTime && raw < 12*3600) ? raw + 86400 : raw;
  },
  _closes(s, depTime) {
    let raw;
    if (!s.closes) {
      // 24 horas: si salida nocturna, extender hasta el doble del día siguiente
      raw = (depTime >= 18*3600) ? 86400 * 2 : 86400;
    } else {
      const c = timeToSecs(s.closes);
      raw = (c === 0 || c <= timeToSecs(s.opens||'00:00')) ? 86400 : c;
      // Corrección nocturna: si el cierre ya pasó y la apertura es mañana, sumar 86400
      if (depTime >= 18*3600 && raw < depTime && raw < 12*3600) raw += 86400;
    }
    return raw;
  },
  _svc(s, packages) {
    const p = packages[s.id] || 1;
    // Tiempo de servicio = Estacionar (180s) + Bajar (120s) + Por paquete (120s c/u)
    // Mínimo 5 min (300s), máximo 35 min (2100s)
    const serviceTime = 180 + 120 + (p * 120);
    return Math.min(2100, Math.max(300, serviceTime));
  },
};
