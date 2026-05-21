// daily.js — Constructor diario de rutas (4 pasos)

const Daily = {

  session:        null,
  step:           1,
  stopSearch2:    '',
  stopTypeFilter2:'ALL',
  dragRI:         null,
  dragSI:         null,

  // ── Sesión ────────────────────────────────────────────────────────────────
  init() {
    const saved = localStorage.getItem('saspy_daily');
    try { this.session = saved ? JSON.parse(saved) : this.fresh(); }
    catch(e) { this.session = this.fresh(); }
    // Si ya hay resultados, arrancar en paso 4
    this.step = this.session.results ? 4 : 1;
    this.render();
  },

  fresh() {
    return {
      date:        new Date().toISOString().slice(0, 10),
      assignments: [],   // [{driverId, vehicleId, departureTime, endsAtHome}]
      packages:    {},   // {stopId: qty}
      stopAssignments: {}, // {stopId: driverId}
      results:     null, // rutas optimizadas de ORS
      unassigned:  [],
    };
  },

  save() {
    localStorage.setItem('saspy_daily', JSON.stringify(this.session));
  },

  newDay() {
    if (!confirm('¿Empezar un nuevo día? Se borrará la sesión actual.')) return;
    localStorage.removeItem('saspy_daily');
    this.session = this.fresh();
    this.step    = 1;
    this.render();
  },

  // ── Render principal ──────────────────────────────────────────────────────
  render() {
    const main  = document.getElementById('main');
    const STEPS = ['Choferes', 'Paquetes', 'Generar rutas', 'Revisar y ajustar'];

    main.innerHTML = `
      <div class="module-header mh-row">
        <div>
          <h1>Armar ruta del día</h1>
          <p>Seleccioná choferes, cargá los paquetes y generá las rutas optimizadas.</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input type="date" id="daily-date" value="${this.session.date}"
            onchange="Daily.session.date=this.value; Daily.save();"
            class="date-input">
          <button class="btn" onclick="Daily.newDay()">Nuevo día</button>
        </div>
      </div>

      <div class="step-bar">
        ${STEPS.map((l, i) => `
          <div class="step-item ${this.step===i+1?'active':this.step>i+1?'done':''}">
            <div class="step-circle">${this.step>i+1?'✓':i+1}</div>
            <div class="step-label">${l}</div>
          </div>
          ${i < STEPS.length-1 ? '<div class="step-line"></div>' : ''}
        `).join('')}
      </div>

      <div id="step-content" style="margin-top:1.5rem;"></div>
    `;

    if (this.step===1) this.renderStep1();
    if (this.step===2) this.renderStep2();
    if (this.step===3) this.renderStep3();
    if (this.step===4) this.renderStep4();
  },

  // ── PASO 1: Choferes del día ──────────────────────────────────────────────
  renderStep1() {
    const drivers  = Storage.getDrivers();
    const vehicles = Storage.getVehicles();
    const vMap     = Object.fromEntries(vehicles.map(v => [v.id, v]));
    const asgMap   = Object.fromEntries(this.session.assignments.map(a => [a.driverId, a]));

    const cards = drivers.map(d => {
      const a      = asgMap[d.id] || { driverId:d.id, vehicleId:d.defaultVehicle, departureTime:'06:00', endsAtHome:d.canEndAtHome||false };
      const active = !!asgMap[d.id];
      const veh    = vMap[a.vehicleId];

      return `
        <div class="driver-card ${active?'active':''}" id="dc-${d.id}">
          <div class="driver-card-header">
            <div style="display:flex;align-items:center;gap:10px;">
              <div class="driver-avatar">${d.name.charAt(0)}</div>
              <div>
                <div class="driver-name">${d.name}</div>
                <div class="driver-veh-label">${veh?.name || 'Sin vehículo'}</div>
              </div>
            </div>
            <label class="toggle-wrap">
              <input type="checkbox" ${active?'checked':''}
                onchange="Daily.toggleDriver('${d.id}', this.checked)">
              <span class="toggle-slider"></span>
            </label>
          </div>
          <div class="driver-card-body" id="dcb-${d.id}" style="display:${active?'block':'none'}">
            <div class="form-row">
              <div class="form-group">
                <label>Vehículo hoy</label>
                <select onchange="Daily.updateAsgn('${d.id}','vehicleId',this.value)">
                  ${vehicles.map(v => `<option value="${v.id}" ${a.vehicleId===v.id?'selected':''}>${v.name}</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label>Hora de salida</label>
                <input type="time" value="${a.departureTime}"
                  onchange="Daily.updateAsgn('${d.id}','departureTime',this.value)">
              </div>
              ${d.canEndAtHome ? `
              <div class="form-group">
                <label>Termina en</label>
                <select onchange="Daily.updateAsgn('${d.id}','endsAtHome',this.value==='1')">
                  <option value="0" ${!a.endsAtHome?'selected':''}>CDD</option>
                  <option value="1" ${a.endsAtHome?'selected':''}>Su casa 🏠</option>
                </select>
              </div>` : ''}
            </div>
          </div>
        </div>`;
    }).join('');

    document.getElementById('step-content').innerHTML = `
      <p style="color:var(--text2);font-size:13px;margin-bottom:1rem;">
        Activá los choferes que salen hoy. Podés cambiar el vehículo y la hora de salida.
      </p>
      <div class="driver-grid">${cards}</div>
      <div class="step-footer">
        <div></div>
        <button class="btn btn-primary" onclick="Daily.goStep2()">
          Siguiente: Cargar paquetes →
        </button>
      </div>
    `;
  },

  toggleDriver(id, on) {
    const body = document.getElementById(`dcb-${id}`);
    const card = document.getElementById(`dc-${id}`);
    if (body) body.style.display = on ? 'block' : 'none';
    if (card) card.classList.toggle('active', on);

    if (on) {
      if (!this.session.assignments.find(a => a.driverId === id)) {
        const d = Storage.getDrivers().find(x => x.id === id);
        this.session.assignments.push({
          driverId: id, vehicleId: d?.defaultVehicle||'',
          departureTime: '06:00', endsAtHome: d?.canEndAtHome||false,
        });
      }
    } else {
      this.session.assignments = this.session.assignments.filter(a => a.driverId !== id);
    }
    this.save();
  },

  updateAsgn(driverId, field, value) {
    const idx = this.session.assignments.findIndex(a => a.driverId === driverId);
    if (idx === -1) return;
    this.session.assignments[idx][field] = value;
    this.save();
  },

  goStep2() {
    if (!this.session.assignments.length) {
      alert('Seleccioná al menos un chofer.'); return;
    }
    this.step = 2; this.render();
  },

  // ── PASO 2: Paquetes por parada ───────────────────────────────────────────
  renderStep2() {
    const stops = Storage.getStops().filter(s => s.type !== 'DEPOT' && s.lat !== null);

    const filtered = stops.filter(s => {
      const q = (this.stopSearch2||'').toLowerCase();
      const matchQ = !q || s.name.toLowerCase().includes(q) || s.city.toLowerCase().includes(q);
      const matchT = this.stopTypeFilter2==='ALL' || s.type===this.stopTypeFilter2;
      return matchQ && matchT;
    });

    const totalPkg    = Object.values(this.session.packages).reduce((a,b) => a+(b||0), 0);
    const activeStops = Object.values(this.session.packages).filter(v => v>0).length;

    const driversList = Storage.getDrivers();
    const buildDriverSel = (stopId, qty) => {
      const assigned = Daily.session.stopAssignments?.[stopId] || '';
      const opts = Daily.session.assignments.map(a => {
        const d = driversList.find(x => x.id === a.driverId);
        const sel = assigned === a.driverId ? ' selected' : '';
        return '<option value="' + a.driverId + '"' + sel + '>' + (d?.name||a.driverId) + '</option>';
      }).join('');
      const warn = qty > 0 && !assigned ? ' sel-warn' : '';
      const dis  = qty === 0 ? ' disabled' : '';
      return '<select class="assign-sel' + warn + '" id="asgn-' + stopId + '"' + dis +
             ' onchange="Daily.setStopDriver(\'' + stopId + '\',this.value)">' +
             '<option value="">— chofer —</option>' + opts + '</select>';
    };

    const rows = filtered.map(s => {
      const qty    = this.session.packages[s.id] || 0;
      const colors = { SUCURSAL:'badge-sucursal', LOCKER:'badge-locker', TRANSPORTADORA:'badge-trans' };
      return `
        <tr class="${qty>0?'row-active':''}">
          <td class="td-name">
            <div class="stop-name">${s.name}</div>
            <div class="stop-sub">${s.city} · ${s.opens||'00:00'}–${s.closes||'24:00'}</div>
          </td>
          <td><span class="badge ${colors[s.type]||''}">${s.type}</span></td>
          <td>
            <div class="pkg-wrap">
              <button class="pkg-btn" onclick="Daily.adjPkg('${s.id}',-1)">−</button>
              <input type="number" class="pkg-input" min="0" value="${qty}" id="pk-${s.id}"
                onchange="Daily.setPkg('${s.id}',parseInt(this.value)||0)">
              <button class="pkg-btn" onclick="Daily.adjPkg('${s.id}',1)">+</button>
            </div>
          </td>
          <td style="min-width:130px;">${buildDriverSel(s.id, qty)}</td>
        </tr>`;
    }).join('');

    document.getElementById('step-content').innerHTML = `
      <p style="color:var(--text2);font-size:13px;margin-bottom:.875rem;">
        Ingresá cuántos paquetes van a cada parada. Las que queden en 0 no se incluyen en la ruta.
      </p>
      <div class="toolbar">
        <div class="toolbar-left">
          <input type="search" class="search-input" placeholder="Buscar parada..."
            value="${this.stopSearch2||''}"
            oninput="Daily.stopSearch2=this.value; Daily.renderStep2()">
          <div class="filter-pills">
            ${['ALL','LOCKER','SUCURSAL','TRANSPORTADORA'].map(t => `
              <button class="pill ${this.stopTypeFilter2===t?'active':''}"
                onclick="Daily.stopTypeFilter2='${t}'; Daily.renderStep2()">
                ${t==='ALL'?'Todos':t}
              </button>`).join('')}
          </div>
        </div>
        <div class="toolbar-right">
          <div class="stat-chip">
            <strong>${activeStops}</strong> paradas · <strong>${totalPkg}</strong> paquetes
          </div>
          <button class="btn" onclick="Daily.autoAssign()">⚡ Auto-asignar</button>
          <button class="btn btn-ghost" onclick="Daily.clearPkgs()">Limpiar</button>
        </div>
      </div>
      <div class="table-wrap" style="max-height:50vh;overflow-y:auto;">
        <table class="data-table">
          <thead><tr><th>Parada</th><th>Tipo</th><th>Paquetes</th><th>Chofer</th></tr></thead>
          <tbody>${rows||'<tr><td colspan="3" class="empty-row">Sin resultados</td></tr>'}</tbody>
        </table>
      </div>
      <div class="step-footer">
        <button class="btn" onclick="Daily.step=1; Daily.render()">← Volver</button>
        <button class="btn btn-primary" onclick="Daily.goStep3()">Generar rutas →</button>
      </div>
    `;
  },

  setPkg(stopId, qty) {
    if (qty <= 0) delete this.session.packages[stopId];
    else this.session.packages[stopId] = qty;
    this.save();
    const total = Object.values(this.session.packages).reduce((a,b)=>a+(b||0),0);
    const active= Object.values(this.session.packages).filter(v=>v>0).length;
    const chip  = document.querySelector('.stat-chip');
    if (chip) chip.innerHTML = `<strong>${active}</strong> paradas · <strong>${total}</strong> paquetes`;
    document.getElementById(`pk-${stopId}`)?.closest('tr')?.classList.toggle('row-active', qty>0);
  },

  adjPkg(stopId, delta) {
    const cur = this.session.packages[stopId] || 0;
    const nxt = Math.max(0, cur + delta);
    const inp = document.getElementById(`pk-${stopId}`);
    if (inp) inp.value = nxt;
    this.setPkg(stopId, nxt);
  },

  clearPkgs() {
    if (!confirm('¿Limpiar todos los paquetes?')) return;
    this.session.packages = {}; this.save(); this.renderStep2();
  },

  setStopDriver(stopId, driverId) {
    if (!this.session.stopAssignments) this.session.stopAssignments = {};
    if (driverId) this.session.stopAssignments[stopId] = driverId;
    else delete this.session.stopAssignments[stopId];
    this.save();
    // update select appearance
    const sel = document.getElementById('asgn-' + stopId);
    if (sel) sel.classList.toggle('sel-warn', !driverId && (this.session.packages[stopId]||0) > 0);
  },

  autoAssign() {
    this.session.stopAssignments = Optimizer.autoAssign(this.session);
    this.save();
    this.renderStep2();
  },

  goStep3() {
    const active = Object.entries(this.session.packages).filter(([,v])=>v>0);
    if (!active.length) { alert('Ingresá al menos 1 paquete para generar rutas.'); return; }
    const unassigned = active.filter(([id]) => !this.session.stopAssignments?.[id]);
    if (unassigned.length) {
      const ok = confirm(unassigned.length + ' parada(s) con paquetes no tienen chofer asignado y se omitirán.\n\nUsá "⚡ Auto-asignar" o asignalas manualmente.\n\n¿Continuar de todas formas?');
      if (!ok) return;
    }
    this.session.results = null;
    this.step = 3; this.render();
  },

  // ── PASO 3: Optimizar ─────────────────────────────────────────────────────
  renderStep3() {
    const totalStops = Object.values(this.session.packages).filter(v=>v>0).length;
    const totalPkg   = Object.values(this.session.packages).reduce((a,b)=>a+(b||0),0);
    const nDrivers   = this.session.assignments.length;

    document.getElementById('step-content').innerHTML = `
      <div class="opt-panel">
        <div class="opt-icon">🗺️</div>
        <h2 style="font-size:18px;font-weight:600;margin-bottom:.5rem;">Optimización de rutas</h2>
        <p style="color:var(--text2);font-size:13px;margin-bottom:1.5rem;max-width:420px;text-align:center;">
          Se calcularán las rutas óptimas para <strong>${nDrivers} chofer${nDrivers>1?'es':''}</strong>,
          considerando horarios de apertura/cierre y hora de salida de cada uno.
        </p>
        <div class="opt-summary">
          <div class="opt-stat"><strong>${nDrivers}</strong><span>choferes</span></div>
          <div class="opt-stat"><strong>${totalStops}</strong><span>paradas</span></div>
          <div class="opt-stat"><strong>${totalPkg}</strong><span>paquetes</span></div>
        </div>
        <div id="opt-status" style="margin-top:1.5rem;">
          <button class="btn btn-primary btn-lg" id="opt-btn" onclick="Daily.runOptimizer()">
            ⚡ Generar rutas optimizadas
          </button>
        </div>
        <div id="opt-error" style="margin-top:1rem;max-width:420px;text-align:center;"></div>
        <div style="margin-top:1.25rem;">
          <button class="btn" onclick="Daily.step=2; Daily.render()">← Volver</button>
        </div>
      </div>
    `;
  },

  async runOptimizer() {
    const btn   = document.getElementById('opt-btn');
    const errEl = document.getElementById('opt-error');
    btn.disabled = true;
    btn.textContent = '⏳ Calculando rutas...';
    errEl.innerHTML = '';

    try {
      const result = await Optimizer.optimize(this.session);
      this.session.results    = result.routes;
      this.session.unassigned = result.unassigned;
      this.save();
      this.step = 4;
      this.render();
    } catch(e) {
      errEl.innerHTML = `
        <p class="test-error">❌ ${e.message}</p>
        <p style="font-size:12px;color:var(--text2);margin-top:.5rem;">
          Verificá que la API Key esté configurada y que el CDD tenga coordenadas.
        </p>`;
      btn.disabled = false;
      btn.textContent = '⚡ Reintentar';
    }
  },

  // ── PASO 4: Revisar y ajustar ─────────────────────────────────────────────
  renderStep4() {
    const drivers  = Storage.getDrivers();
    const vehicles = Storage.getVehicles();
    const stops    = Storage.getStops();
    const dMap     = Object.fromEntries(drivers.map(d  => [d.id, d]));
    const vMap     = Object.fromEntries(vehicles.map(v => [v.id, v]));
    const sMap     = Object.fromEntries(stops.map(s    => [s.id, s]));
    const routes   = this.session.results || [];
    const unassign = this.session.unassigned || [];
    const typeClr  = { SUCURSAL:'badge-sucursal', LOCKER:'badge-locker', TRANSPORTADORA:'badge-trans' };

    const unassignHtml = unassign.length ? `
      <div class="unassigned-panel">
        <div class="unassigned-title">⚠ ${unassign.length} parada${unassign.length>1?'s':''} sin asignar</div>
        <p style="font-size:12px;color:var(--text2);margin:.4rem 0 .75rem;">
          No entraron en ninguna ruta (ventana de tiempo, distancia). Podés arrastrarlas manualmente.
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${unassign.map(u => {
            const s = sMap[u.stopId];
            return s ? `<span class="unassigned-chip">${s.name}</span>` : '';
          }).join('')}
        </div>
      </div>` : '';

    const routeCards = routes.map((route, ri) => {
      const asgn   = this.session.assignments[route.vehicleIdx];
      if (!asgn) return '';
      const driver = dMap[asgn.driverId];
      const veh    = vMap[asgn.vehicleId];
      const jobs   = route.steps.filter(s => s.type === 'job');
      const endLbl = asgn.endsAtHome ? '🏠 Casa' : '🏭 CDD';

      const stopsHtml = jobs.map((step, si) => {
        const stop = sMap[step.stopId];
        if (!stop) return '';
        const qty = this.session.packages[stop.id] || 0;
        return `
          <div class="route-stop" draggable="true"
            ondragstart="Daily.ds(${ri},${si})"
            ondragover="Daily.dov(event,${ri},${si})"
            ondrop="Daily.dp(event,${ri},${si})"
            ondragend="Daily.de()"
            id="rs-${ri}-${si}">
            <div class="rs-num">${si+1}</div>
            <div style="flex:1;min-width:0;">
              <div style="font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${stop.name}
              </div>
              <div style="font-size:11px;color:var(--text3);">
                ${stop.city} · ${qty} paquete${qty!==1?'s':''}
              </div>
              <div style="font-size:10px;color:#666;margin-top:2px;">
                ${step.travelTime ? 'Viaje: ' + Math.round(step.travelTime/60) + ' min' : ''} 
                ${step.service ? (step.travelTime ? ' • ' : '') + 'Servicio: ' + Math.round(step.service/60) + ' min' : ''}
              </div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
              <span style="font-size:12px;color:var(--text2);">⏰ ${secsToTime(step.arrival)}</span>
              ${stop.mapsUrl ? `<a href="${stop.mapsUrl}" target="_blank" class="maps-lnk">mapa</a>` : ''}
              <span class="badge ${typeClr[stop.type]||''}">${stop.type}</span>
              <button class="rm-stop-btn"
                onclick="Daily.removeStop(${ri},${si})" title="Quitar parada">×</button>
            </div>
          </div>`;
      }).join('');

      return `
        <div class="route-card">
          <div class="route-card-hdr">
            <div style="display:flex;align-items:center;gap:12px;">
              <div class="driver-avatar">${driver?.name.charAt(0)||'?'}</div>
              <div>
                <div style="font-weight:600;font-size:15px;">${driver?.name||'?'}</div>
                <div style="font-size:12px;color:var(--text2);">
                  ${veh?.name||'?'} · Sale ${asgn.departureTime} · ${endLbl}
                </div>
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <div class="route-stat"><strong>${jobs.length}</strong><span>paradas</span></div>
              <div class="route-stat"><strong>${(route.distance/1000).toFixed(0)} km</strong><span>distancia</span></div>
              <div class="route-stat"><strong>${fmtDuration(route.duration)}</strong><span>duración</span></div>
              <button class="btn btn-sm" onclick="Daily.openMaps(${ri})">📍 Maps</button>
              <button class="btn btn-sm btn-primary" onclick="Printer.printDriver(${ri})">🖨 Imprimir</button>
            </div>
          </div>
          <div class="route-stops-list" id="rsl-${ri}">${stopsHtml}</div>
        </div>`;
    }).join('');

    document.getElementById('step-content').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;gap:8px;flex-wrap:wrap;">
        <p style="color:var(--text2);font-size:13px;">
          Podés arrastrar paradas para reordenarlas o moverlas entre choferes.
        </p>
        <div style="display:flex;gap:8px;">
          <button class="btn" onclick="Daily.step=2; Daily.render()">← Volver</button>
          <button class="btn" onclick="Daily.step=3; Daily.render()">Reoptimizar</button>
          <button class="btn btn-primary" onclick="Printer.printAll()">🖨 Imprimir todo</button>
        </div>
      </div>
      ${unassignHtml}
      <div style="background:#f5f5f5;padding:1rem;border-radius:6px;margin-bottom:1rem;font-size:12px;border-left:4px solid #3b82f6;">
        <strong style="display:block;margin-bottom:0.5rem;">📊 Cómo se calcula el tiempo:</strong>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.75rem;">
          <div>⏱️ <strong>Viaje</strong>: Distancia entre puntos (velocidad ciudad 33 km/h, interior 68 km/h)</div>
          <div>🚐 <strong>Estacionar</strong>: 3 min fijo por parada</div>
          <div>📦 <strong>Bajar paquetes</strong>: 2 min fijo + 2 min por paquete</div>
          <div style="grid-column: 1/-1;color:#666;font-style:italic;">Ejemplo: 5 paquetes = 3 + 2 + (5×2) = 15 minutos de servicio</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:1rem;">
        ${routeCards || '<p style="color:var(--text3);text-align:center;padding:2rem;">Sin rutas generadas.</p>'}
      </div>
    `;
  },

  removeStop(ri, si) {
    const route = this.session.results?.[ri];
    if (!route) return;
    let jobCount = 0;
    route.steps = route.steps.filter(s => {
      if (s.type !== 'job') return true;
      return jobCount++ !== si;
    });
    this.save();
    this.renderStep4();
  },

  openMaps(ri) {
    const stops  = Storage.getStops();
    const drivers= Storage.getDrivers();
    const sMap   = Object.fromEntries(stops.map(s => [s.id, s]));
    const depot  = stops.find(s => s.type === 'DEPOT');
    const route  = this.session.results?.[ri];
    if (!route) return;

    const asgn   = this.session.assignments[route.vehicleIdx];
    const driver = drivers.find(d => d.id === asgn?.driverId);
    const jobs   = route.steps.filter(s => s.type === 'job');
    const wpts   = jobs.map(s => sMap[s.stopId]).filter(s => s?.lat).map(s => `${s.lat},${s.lng}`);

    if (!wpts.length) { alert('Las paradas no tienen coordenadas.'); return; }

    const origin = depot?.lat ? `${depot.lat},${depot.lng}` : '';
    const dest   = asgn?.endsAtHome && driver?.homeLat
      ? `${driver.homeLat},${driver.homeLng}` : origin;

    let url = `https://www.google.com/maps/dir/?api=1`;
    if (origin) url += `&origin=${origin}`;
    url += `&destination=${wpts.at(-1)}`;
    if (wpts.length > 1) url += `&waypoints=${wpts.slice(0,-1).slice(0,9).join('|')}`;
    url += `&travelmode=driving`;

    window.open(url, '_blank');
  },

  // ── Drag & drop ───────────────────────────────────────────────────────────
  ds(ri, si) {
    this.dragRI = ri; this.dragSI = si;
    setTimeout(() => document.getElementById(`rs-${ri}-${si}`)?.classList.add('dragging'), 0);
  },

  de() {
    document.querySelectorAll('.route-stop').forEach(el => {
      el.classList.remove('dragging'); el.classList.remove('drop-over');
    });
  },

  dov(e, ri, si) {
    e.preventDefault();
    document.querySelectorAll('.route-stop').forEach(el => el.classList.remove('drop-over'));
    if (this.dragRI !== null && !(this.dragRI === ri && this.dragSI === si)) {
      document.getElementById(`rs-${ri}-${si}`)?.classList.add('drop-over');
    }
  },

  dp(e, ri, si) {
    e.preventDefault();
    if (this.dragRI === null || (this.dragRI === ri && this.dragSI === si)) {
      this.de(); return;
    }

    const fromRoute = this.session.results[this.dragRI];
    const toRoute   = this.session.results[ri];
    const fromJobs  = fromRoute.steps.filter(s => s.type === 'job');
    const toJobs    = ri === this.dragRI ? fromJobs : toRoute.steps.filter(s => s.type === 'job');

    const [moved] = fromJobs.splice(this.dragSI, 1);
    toJobs.splice(si, 0, moved);

    const rebuildSteps = (route, jobs) => {
      const start = route.steps.find(s => s.type === 'start');
      const end   = route.steps.find(s => s.type === 'end');
      route.steps = [start, ...jobs, end].filter(Boolean);
    };

    if (ri === this.dragRI) {
      rebuildSteps(fromRoute, fromJobs);
    } else {
      rebuildSteps(fromRoute, fromJobs);
      rebuildSteps(toRoute, toJobs);
    }

    this.dragRI = null; this.dragSI = null;
    this.save();
    this.renderStep4();
  },
};
