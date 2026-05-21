// utils.js — Helpers compartidos

function secsToTime(secs) {
  if (!secs && secs !== 0) return '—';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
}

function timeToSecs(str) {
  if (!str) return 0;
  const [h, m] = str.split(':').map(Number);
  return (h||0)*3600 + (m||0)*60;
}

function esc(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g,'&amp;').replace(/"/g,'&quot;')
    .replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function fmtDate(str) {
  if (!str) return '—';
  return new Date(str+'T12:00').toLocaleDateString('es-PY',{
    weekday:'long', day:'numeric', month:'long', year:'numeric'
  });
}

function fmtDuration(secs) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return h > 0 ? `${h}h${m > 0 ? m+'m' : ''}` : `${m}min`;
}
