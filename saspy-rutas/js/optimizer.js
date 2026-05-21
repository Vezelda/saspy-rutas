// optimizer.js — Matriz ORS + solver local (sin límites de cómputo de servidor)

const Optimizer = {

  MATRIX_URL: 'https://api.openrouteservice.org/v2/matrix/driving-car',

  INTERIOR_DEPTS: new Set([
    'Amambay','Caaguazú','Alto Paraná','Canindeyú','Guairá','Itapúa',
    'Misiones','Paraguarí','San Pedro','Concepción','Cordillera',
    'Presidente Hayes','Neembucú','Pdte. Hayes',
  ]),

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

  // ── Haversine (km) ────────────────────────────────────────────────────
  haversine(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dL = (b.lat-a.lat)*r, dG = (b.lng-a.lng)*r;
    const s  = Math.sin(dL/2)**2 + Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dG/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1-s));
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

  // ── Auto-asignación por clustering geográfico (k-means) ───────────────
  autoAssign(session) {
    const stops   = Storage.getStops();
    const drivers = Storage.getDrivers();
    const sMap    = Object.fromEntries(stops.map(s => [s.id, s]));

    const activeDrivers = session.assignments.map(a => {
      const d = drivers.find(x => x.id === a.driverId);
      return { ...a, name: d?.name || '' };
    });

    const activeStops = Object.entries(session.packages)
      .filter(([, qty]) => qty > 0)
      .map(([id]) => sMap[id])
      .filter(s => s && s.lat !== null && s.type !== 'DEPOT');

    if (!activeStops.length || !activeDrivers.length) return { ...(session.stopAssignments || {}) };

    // Consolidar paradas cercanas (< 100m)
    const { groups: nearbyGroups, mapping: nearbyMapping } = this.consolidateNearby(activeStops);

    const interiorDrivers = activeDrivers.filter(a => ['HERNAN','CARBALLO','JOSE'].includes(a.name));
    const cityDrivers     = activeDrivers.filter(a => !['HERNAN','CARBALLO','JOSE'].includes(a.name));
    const interiorStops   = activeStops.filter(s => this.INTERIOR_DEPTS.has(s.dept));
    const cityStops       = activeStops.filter(s => !this.INTERIOR_DEPTS.has(s.dept));
    const result = {};

    if (interiorStops.length > 0) {
      const pool = interiorDrivers.length > 0 ? interiorDrivers : activeDrivers;
      const k    = Math.min(pool.length, interiorStops.length);
      const clusters = geoKMeans(interiorStops, k);
      clusters.sort((a, b) => clusterCenter(b).lat - clusterCenter(a).lat);
      clusters.forEach((cluster, i) =>
        cluster.forEach(stop => { result[stop.id] = pool[i % pool.length].driverId; }));
    }

    if (cityStops.length > 0) {
      const pool = cityDrivers.length > 0 ? cityDrivers : activeDrivers;
      const k    = Math.min(pool.length, cityStops.length);
      const clusters = geoKMeans(cityStops, k);
      clusters.sort((a, b) => clusterCenter(a).lng - clusterCenter(b).lng);
      clusters.forEach((cluster, i) =>
        cluster.forEach(stop => { result[stop.id] = pool[i % pool.length].driverId; }));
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

  // ── Obtener matriz de distancias/tiempos desde ORS ─────────────────────
  async getMatrix(points, apiKey) {
    const locations = points.map(p => [p.lng, p.lat]);
    const res = await fetch(this.MATRIX_URL, {
      method:  'POST',
      headers: { 'Authorization': apiKey, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ locations, metrics: ['duration', 'distance'] }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Matrix API error ${res.status}`);
    }
    const data = await res.json();
    return { durations: data.durations, distances: data.distances };
  },

  // ── Optimización principal: matriz ORS + solver local ──────────────────
  async optimize(session) {
    const key = Storage.getApiKey();
    if (!key) throw new Error('API Key no configurada. Ir a Configuración → API Key ORS.');

    const allStops = Storage.getStops();
    const drivers  = Storage.getDrivers();
    const sMap     = Object.fromEntries(allStops.map(s => [s.id, s]));
    const dMap     = Object.fromEntries(drivers.map(d => [d.id, d]));
    const depot    = allStops.find(s => s.type === 'DEPOT');
    if (!depot?.lat) throw new Error('El CDD no tiene coordenadas. Editalo en Configuración → Paradas.');

    // Agrupar paradas por chofer
    const stopsByDriver = {};
    for (const [stopId, qty] of Object.entries(session.packages)) {
      if (!qty || qty <= 0) continue;
      const driverId = session.stopAssignments?.[stopId];
      if (!driverId) continue;
      const stop = sMap[stopId];
      if (!stop || stop.lat === null) continue;
      if (!stopsByDriver[driverId]) stopsByDriver[driverId] = [];
      stopsByDriver[driverId].push(stop);
    }

    const allRoutes     = [];
    const allUnassigned = Object.entries(session.packages)
      .filter(([id, qty]) => qty > 0 && !session.stopAssignments?.[id])
      .map(([id]) => ({ stopId: id, reason: 'Sin chofer asignado' }));

    for (let ai = 0; ai < session.assignments.length; ai++) {
      const asgn        = session.assignments[ai];
      const driverStops = stopsByDriver[asgn.driverId] || [];
      if (!driverStops.length) continue;

      const driver  = dMap[asgn.driverId];
      const depTime = timeToSecs(asgn.departureTime || '06:00');

      try {
        // Paso 1: obtener matriz de tiempos reales (depot + paradas del chofer)
        const points = [depot, ...driverStops];
        const matrix = await this.getMatrix(points, key);

        // Paso 2: resolver orden localmente
        const solution = this.solveLocal(driverStops, matrix, depTime, session.packages, depot);

        // Paso 3: calcular distancia total estimada
        let totalDist = 0;
        let prevNode = 0;
        solution.forEach(s => {
          const idx = driverStops.findIndex(x => x.id === s.stopId);
          if (idx >= 0 && matrix.distances) totalDist += matrix.distances[prevNode][idx + 1];
          prevNode = idx + 1;
        });

        const endTime = solution.length
          ? solution[solution.length - 1].arrival + solution[solution.length - 1].service
          : depTime;

        allRoutes.push({
          vehicleIdx: ai,
          duration:   endTime - depTime,
          distance:   totalDist,
          steps: [
            { type: 'start', arrival: depTime,  stopId: null },
            ...solution.map(s => ({ type: 'job', arrival: s.arrival, service: s.service, stopId: s.stopId })),
            { type: 'end',   arrival: endTime,  stopId: null },
          ],
        });

        if (ai < session.assignments.length - 1) await new Promise(r => setTimeout(r, 400));

      } catch(e) {
        throw new Error(`Error en ruta de ${driver?.name || 'chofer'}: ${e.message}`);
      }
    }

    if (!allRoutes.length) throw new Error('No se generó ninguna ruta. Verificá que los choferes tengan paradas asignadas.');
    return { routes: allRoutes, unassigned: allUnassigned };
  },

  // ── Solver local: sweep algorithm con ventanas de tiempo + 2-opt ────────
  solveLocal(stops, matrix, depTime, packages, depot) {
    const n = stops.length;
    if (n === 0) return [];
    if (n === 1) {
      const svc = this._svc(stops[0], packages);
      const arr = Math.max(depTime + matrix.durations[0][1], this._opens(stops[0]));
      return [{ stopId: stops[0].id, arrival: arr, service: svc }];
    }

    // SWEEP Algorithm: Obtener orden inicial por sectores geográficos
    let route = this.sweepAlgorithm(stops, depot);

    // Ajustar por ventanas de tiempo (reordenar si es necesario)
    route = this.enforceWindowsOrder(route, stops, matrix, depTime, packages);

    // Mejora 2-opt
    route = this.twoOpt(route, stops, matrix, packages, depTime);

    return this.replayRoute(route, stops, matrix, packages, depTime);
  },

  // ── Ajustar orden respetando ventanas de tiempo ─────────────────────────
  enforceWindowsOrder(order, stops, matrix, depTime, packages) {
    const result = [];
    const remaining = order.slice();
    let cur = 0, time = depTime;
    
    while (remaining.length) {
      let picked = 0;
      
      // Buscar el siguiente en el orden que sea factible en su ventana
      for (let k = 0; k < remaining.length; k++) {
        const j = remaining[k];
        const arr = Math.max(time + matrix.durations[cur][j+1], this._opens(stops[j]));
        if (arr <= this._closes(stops[j])) { 
          picked = k; 
          break; 
        }
      }
      
      const j = remaining.splice(picked, 1)[0];
      result.push(j);
      const arr = Math.max(time + matrix.durations[cur][j+1], this._opens(stops[j]));
      time = arr + this._svc(stops[j], packages);
      cur = j + 1;
    }
    
    return result;
  },

  // ── 2-opt: intercambiar segmentos para reducir tiempo total ───────────
  twoOpt(route, stops, matrix, packages, depTime) {
    let best     = route.slice();
    let bestCost = this.routeCost(this.replayRoute(best, stops, matrix, packages, depTime));
    let improved = true;

    while (improved) {
      improved = false;
      for (let i = 0; i < best.length - 1 && !improved; i++) {
        for (let j = i + 2; j < best.length; j++) {
          const candidate = [
            ...best.slice(0, i + 1),
            ...best.slice(i + 1, j + 1).reverse(),
            ...best.slice(j + 1),
          ];
          const cost = this.routeCost(this.replayRoute(candidate, stops, matrix, packages, depTime));
          if (cost < bestCost - 60) { // mejoría mínima de 1 minuto
            best = candidate; bestCost = cost; improved = true; break;
          }
        }
      }
    }
    return best;
  },

  routeCost(replayed) {
    if (!replayed.length) return 0;
    const last = replayed[replayed.length - 1];
    return last.arrival + last.service;
  },

  replayRoute(route, stops, matrix, packages, depTime) {
    const result = [];
    let cur  = 0;
    let time = depTime;
    for (const idx of route) {
      const travel = matrix.durations[cur][idx + 1];
      const arr    = Math.max(time + travel, this._opens(stops[idx]));
      const svc    = this._svc(stops[idx], packages);
      result.push({ stopId: stops[idx].id, arrival: arr, service: svc, travelTime: travel });
      time = arr + svc;
      cur  = idx + 1;
    }
    return result;
  },

  // ── Helpers ─────────────────────────────────────────────────────────────
  _opens(stop) {
    return stop.opens ? timeToSecs(stop.opens) : 0;
  },
  _closes(stop) {
    if (!stop.closes) return 86400;
    const c = timeToSecs(stop.closes);
    return c === 0 ? 86400 : c;
  },
  _svc(stop, packages) {
    const pkgs = packages[stop.id] || 1;
    // Tiempo de servicio = Estacionar (180s) + Bajar (120s) + Por paquete (120s c/u)
    // Mínimo 5 min (300s), máximo 35 min (2100s)
    const serviceTime = 180 + 120 + (pkgs * 120);
    return Math.min(2100, Math.max(300, serviceTime));
  },
};

// ── K-Means geográfico ──────────────────────────────────────────────────────
function geoKMeans(points, k, maxIter = 40) {
  if (!points.length) return [];
  k = Math.min(k, points.length);
  if (k === 1) return [points.slice()];

  const sorted = points.slice().sort((a, b) => (a.lat * 0.7 + a.lng * 0.3) - (b.lat * 0.7 + b.lng * 0.3));
  const step = Math.floor(sorted.length / k);
  let centroids = Array.from({ length: k }, (_, i) => ({
    lat: sorted[Math.min(i * step, sorted.length - 1)].lat,
    lng: sorted[Math.min(i * step, sorted.length - 1)].lng,
  }));

  let clusters = [];
  for (let iter = 0; iter < maxIter; iter++) {
    clusters = Array.from({ length: k }, () => []);
    points.forEach(p => {
      let best = 0, bestD = Infinity;
      centroids.forEach((c, i) => { const d = geoDist(p, c); if (d < bestD) { bestD = d; best = i; } });
      clusters[best].push(p);
    });
    clusters.forEach((cluster, i) => {
      if (!cluster.length) {
        const largest  = clusters.reduce((mx, cl, j) => cl.length > clusters[mx].length ? j : mx, 0);
        const farthest = clusters[largest].reduce((mx, p) =>
          geoDist(p, centroids[largest]) > geoDist(mx, centroids[largest]) ? p : mx);
        clusters[largest] = clusters[largest].filter(p => p !== farthest);
        clusters[i].push(farthest);
      }
    });
    let moved = false;
    clusters.forEach((cluster, i) => {
      if (!cluster.length) return;
      const newLat = cluster.reduce((s, p) => s + p.lat, 0) / cluster.length;
      const newLng = cluster.reduce((s, p) => s + p.lng, 0) / cluster.length;
      if (Math.abs(newLat - centroids[i].lat) > 0.00005 || Math.abs(newLng - centroids[i].lng) > 0.00005) {
        centroids[i] = { lat: newLat, lng: newLng }; moved = true;
      }
    });
    if (!moved) break;
  }
  return clusters;
}

function geoDist(a, b) {
  const dlat = a.lat - b.lat, dlng = a.lng - b.lng;
  return Math.sqrt(dlat * dlat + dlng * dlng);
}

function clusterCenter(cluster) {
  if (!cluster.length) return { lat: 0, lng: 0 };
  return {
    lat: cluster.reduce((s, p) => s + p.lat, 0) / cluster.length,
    lng: cluster.reduce((s, p) => s + p.lng, 0) / cluster.length,
  };
}
