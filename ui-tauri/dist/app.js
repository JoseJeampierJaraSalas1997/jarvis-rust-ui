// App Jarvis: conversación (turno.*), estado (estado.cambio), esfera reactiva (tts.envelope) y controles
// (texto.enviar, escucha.ptt, turno.cancelar) sobre el bus-v1 vía el núcleo Rust (contrato app-v1).
import {iniciarEscena} from './escena.js';

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const cfg = T ? await T.core.invoke('config') : {modo: 'bus', debug: false};
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- estado ----------
const ESTADOS = {
  inactivo:   {etq: 'Inactivo',   esc: 'idle',      col: 'var(--a1)',  ico: '<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.5"/>'},
  escuchando: {etq: 'Escuchando', esc: 'listening', col: 'var(--a2)',  ico: '<path d="M3 8v0M6 5v6M9 3v10M12 6v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'},
  pensando:   {etq: 'Pensando',   esc: 'thinking',  col: 'var(--a1)',  ico: '<circle cx="3" cy="8" r="1.6" fill="currentColor"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/><circle cx="13" cy="8" r="1.6" fill="currentColor"/>'},
  hablando:   {etq: 'Hablando',   esc: 'speaking',  col: 'var(--a3)',  ico: '<path d="M2 6h3l4-3v10l-4-3H2zM11 5q2 3 0 6M13 3q4 5 0 10" fill="none" stroke="currentColor" stroke-width="1.4"/>'},
  urgente:    {etq: 'Urgente',    esc: 'urgente',   col: 'var(--urg)', ico: '<path d="M8 1l7 13H1z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 6v4M8 12v.5" stroke="currentColor" stroke-width="1.6"/>'},
  pausado:    {etq: 'Pausado',    esc: 'pausado',   col: 'var(--pause)', ico: '<rect x="3" y="7" width="10" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5 7V5a3 3 0 016 0v2" fill="none" stroke="currentColor" stroke-width="1.5"/>'},
  error:      {etq: 'Error',      esc: 'error',     col: 'var(--err)', ico: '<path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8"/>'},
};
const SIN_CONEXION = {etq: 'Sin estado', esc: 'pausado', col: 'var(--tx2)', ico: '<path d="M2 8h4M10 8h4M6 5l4 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'};

let estado = 'inactivo', conectado = false, grabando = false, enviando = false;
let turnoActivo = null;       // turno_id en curso (de turno.inicio a turno.fin)
let pendienteTexto = null;    // {texto, el}: burbuja optimista hasta casarla con su turno
const turnos = new Map();     // turno_id -> {usuario, jarvis, oraciones[], activacion}

// ---------- reloj monotónico y envolvente TTS ----------
let offsetNs = 0;
async function calibrar() { const a = performance.now(); const m = await T.core.invoke('mono_ns_cmd'); const b = performance.now(); offsetNs = m - ((a + b) / 2) * 1e6; }
const monoAhora = () => performance.now() * 1e6 + offsetNs;
let env = [], ultEnv = -1e18, pulsos = [], lat = [];
function bandasTTS(t, id) {
  if (id !== 'speaking') return null;
  const ahora = monoAhora();
  if (ahora - ultEnv > 1.5e9) return null;          // sin envelope: animación sintética
  let f = null;
  while (env.length && env[0].t_mono_ns <= ahora) f = env.shift();
  if (f) bandasTTS.ult = f; else f = bandasTTS.ult;
  if (!f || ahora - f.t_mono_ns > 2.5e8) return [0, 0, 0];
  if (f.bandas && f.bandas.length >= 3) return f.bandas.slice(0, 3);
  const v = Math.min(1, f.rms * 2.2);
  return [v, v * 0.85, v * 0.55];
}

// ---------- escena ----------
const escena = iniciarEscena({
  contenedor: $('escena'), rm: RM, low: false, bandas: bandasTTS,
  reservaDerecha: () => $('panel').getBoundingClientRect().width + 32,
  alFrame: cfg.debug ? frameDebug : null,
});
new ResizeObserver(() => escena.encuadre()).observe($('panel'));

// ---------- conversación ----------
const log = $('log');
function alFondo(fuerza) {
  const cerca = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  if (cerca || fuerza) requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
}
function agregar(el) { $('vacio')?.remove(); log.appendChild(el); alFondo(true); return el; }
function burbuja(tipo, texto) {
  const el = document.createElement('div');
  el.className = 'burbuja ' + tipo;
  el.innerHTML = `<span class="quien">${tipo === 'usuario' ? 'TÚ' : 'JARVIS'}</span><span class="txt"></span>`;
  el.querySelector('.txt').textContent = texto ?? '';
  return el;
}
function setTexto(el, texto) { el.querySelector('.txt').textContent = texto; alFondo(); }
function pensandoEn(el) { el.querySelector('.txt').innerHTML = '<span class="puntos" aria-label="Jarvis está pensando"><i></i><i></i><i></i></span>'; }
function aviso(texto, clase = '') {
  const el = document.createElement('div');
  el.className = 'aviso ' + clase;
  el.setAttribute('role', 'status');
  el.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5v4.2M8 11v.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span></span>';
  el.querySelector('span').textContent = texto;
  return agregar(el);
}
const norm = (s) => (s || '').trim().replace(/\s+/g, ' ');
function turno(id) {
  if (!turnos.has(id)) turnos.set(id, {usuario: null, jarvis: null, oraciones: [], activacion: null});
  return turnos.get(id);
}
function jarvisDe(tr) { if (!tr.jarvis) { tr.jarvis = agregar(burbuja('jarvis')); pensandoEn(tr.jarvis); } return tr.jarvis; }
const MOTIVOS = {sin_voz: 'no detecté voz', vacio: 'no se entendió nada', corto: 'el audio fue muy corto', ruido: 'había demasiado ruido',
  stt_vacio: 'no se entendió nada', timeout: 'se agotó el tiempo', cancelado: 'cancelado'};
const motivoLegible = (m) => MOTIVOS[m] || (m ? String(m).replace(/_/g, ' ') : 'sin detalle');

function onTurno(nombre, d) {
  const id = d.turno_id; if (!id) return;
  const tr = turno(id);
  if (nombre === 'turno.inicio') {
    tr.activacion = d.activacion; turnoActivo = id;
    if (d.activacion === 'texto' && pendienteTexto) { tr.usuario = pendienteTexto.el; pendienteTexto = null; }
    else if (d.activacion !== 'texto' && !tr.usuario) { tr.usuario = agregar(burbuja('usuario', 'Escuchando…')); tr.usuario.classList.add('escuchando'); }
  } else if (nombre === 'turno.transcripcion') {
    if (!tr.usuario && pendienteTexto && norm(pendienteTexto.texto) === norm(d.texto)) { tr.usuario = pendienteTexto.el; pendienteTexto = null; }
    if (!tr.usuario) tr.usuario = agregar(burbuja('usuario'));
    tr.usuario.classList.remove('escuchando', 'pendiente');
    setTexto(tr.usuario, d.texto);
    jarvisDe(tr);
  } else if (nombre === 'turno.oracion') {
    tr.oraciones[d.idx] = d.texto;
    setTexto(jarvisDe(tr), tr.oraciones.filter((x) => x != null).join(' '));
  } else if (nombre === 'turno.fin') {
    cerrarTurno(id, d.resultado, d.motivo);
  }
  actualizarControles();
}
function cerrarTurno(id, resultado, motivo) {
  const tr = turno(id);
  const conTexto = tr.oraciones.some((x) => x);
  if (tr.jarvis && !conTexto) { tr.jarvis.remove(); tr.jarvis = null; }
  if (resultado === 'vacio') {
    if (tr.usuario && tr.usuario.classList.contains('escuchando')) { tr.usuario.remove(); tr.usuario = null; }
    aviso(`No te escuché bien (${motivoLegible(motivo)})`);
  } else if (resultado === 'cancelado') {
    if (tr.usuario && tr.usuario.classList.contains('escuchando')) { tr.usuario.remove(); tr.usuario = null; }
    if (conTexto) { const s = document.createElement('span'); s.className = 'etq'; s.textContent = '· interrumpido'; tr.jarvis.appendChild(s); }
    else aviso('Respuesta cancelada', 'info');
  } else if (resultado === 'error') {
    aviso(`No pude completar la respuesta (${motivoLegible(motivo)})`);
  }
  if (turnoActivo === id) turnoActivo = null;
  if (cfg.debug) T.core.invoke('log_ui', {linea: `turno ${id} fin=${resultado}${motivo ? ' motivo=' + motivo : ''} usuario=${tr.usuario ? JSON.stringify(cfg.debug_text ? tr.usuario.querySelector('.txt').textContent : tr.usuario.querySelector('.txt').textContent.length + ' car.') : '-'} jarvis=${conTexto ? (cfg.debug_text ? JSON.stringify(tr.oraciones.join(' ')) : tr.oraciones.length + ' oraciones') : '-'} burbujas=${log.querySelectorAll('.burbuja').length} avisos=${log.querySelectorAll('.aviso').length}`});
  if (cfg.captura && !cfg.captura_ms && !cerrarTurno.capturado && resultado === 'ok' && (!cfg.autotest || tr.activacion === 'texto')) { cerrarTurno.capturado = true; setTimeout(() => T.core.invoke('captura'), 1200); }
}

// ---------- estado y conexión ----------
function pintarEstado() {
  const e = conectado ? (ESTADOS[estado] || ESTADOS.error) : SIN_CONEXION;
  const chip = $('estado');
  chip.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${e.ico}</svg><span>${e.etq}</span>`;
  chip.style.color = e.col;
  escena.setEstado(e.esc);
}
let tInactivo = 0;
function setEstado(nuevo, motivo) {
  estado = ESTADOS[nuevo] ? nuevo : 'error';
  if (estado === 'escuchando' && motivo === 'grabando') grabando = true;
  if (estado !== 'escuchando') grabando = false;
  pintarEstado(); actualizarControles();
  // si el backend no manda turno.fin (versión antigua), no dejar el turno colgado
  clearTimeout(tInactivo);
  if (estado === 'inactivo' && turnoActivo) { const id = turnoActivo; tInactivo = setTimeout(() => { if (turnoActivo === id && estado === 'inactivo') { turnoActivo = null; const tr = turnos.get(id); if (tr?.jarvis && !tr.oraciones.some((x) => x)) { tr.jarvis.remove(); tr.jarvis = null; } actualizarControles(); } }, 4000); }
}
function setConexion(c) {
  conectado = c;
  document.body.classList.toggle('sin-bus', !c);
  $('sinbus').hidden = c;
  const conn = $('conn');
  conn.className = 'chip ' + (c ? (cfg.modo === 'bus' ? 'ok' : 'sim') : 'no');
  conn.querySelector('span').textContent = c ? (cfg.modo === 'bus' ? 'Conectado' : 'Simulado') : 'Sin conexión';
  $('pmodo').textContent = cfg.modo === 'bus' ? 'bus-v1' : 'modo simulado';
  if (!c) { grabando = false; turnoActivo = null; if (pendienteTexto) { pendienteTexto.el.remove(); pendienteTexto = null; } }
  pintarEstado(); actualizarControles();
  if (c && cfg.autotest && !setConexion.auto) { setConexion.auto = true; setTimeout(autotest, 1500); }
}

// Solo pruebas (JARVIS_UI_AUTOTEST): pasos separados por «|»: texto a enviar (espera a que Jarvis esté libre),
// «!mic» (pulsa el micrófono), «!detener», «!esperar:<ms>».
const pasos = cfg.autotest ? cfg.autotest.split('|') : [];
async function autotest() {
  if (!pasos.length) return;
  const p = pasos[0];
  if (!conectado) return setTimeout(autotest, 400);
  if (p.startsWith('!esperar:')) { pasos.shift(); return setTimeout(autotest, Number(p.slice(9)) || 0); }
  if (p === '!detener') { pasos.shift(); await detener(); return setTimeout(autotest, 150); }
  if (p === '!mic') { if (ocupado() && !grabando) return setTimeout(autotest, 400); pasos.shift(); await alternarMic(); return setTimeout(autotest, 150); }
  if (ocupado() || grabando || enviando) return setTimeout(autotest, 400);
  pasos.shift(); $('txt').value = p; autoAltura(); await enviarTexto(); setTimeout(autotest, 300);
}

// ---------- controles ----------
const ocupado = () => estado === 'pensando' || estado === 'hablando' || (turnoActivo !== null && !grabando);
function actualizarControles() {
  const oc = ocupado();
  document.body.classList.toggle('grabando', grabando);
  $('mic').setAttribute('aria-pressed', String(grabando));
  $('mic').setAttribute('aria-label', grabando ? 'Terminar de hablar y procesar (Ctrl+Espacio)' : 'Hablar con el micrófono (Ctrl+Espacio)');
  $('mic').disabled = !conectado || (oc && !grabando);
  $('txt').disabled = !conectado;
  $('txt').placeholder = conectado ? 'Escribe a Jarvis…' : 'Esperando a Jarvis…';
  $('send').disabled = !conectado || oc || grabando || enviando || !norm($('txt').value);
  $('stop').hidden = !(conectado && oc);
  $('send').hidden = (conectado && oc) || grabando;
}
const ERRORES = {ocupado: 'Jarvis está ocupado; espera a que termine o pulsa Detener.', invalido: 'El mensaje está vacío o supera los 2000 caracteres.',
  desconectado: 'Jarvis no está en ejecución.', timeout: 'Jarvis no respondió a tiempo.', desconocido: 'Esta versión de Jarvis no admite esa acción.'};
function errorLegible(e) { const s = String(e); const cod = s.split(':')[0].trim(); return ERRORES[cod] || s; }
async function cmd(nombre, datos = {}) { if (!T) throw 'desconectado: sin Tauri'; return T.core.invoke('enviar_cmd', {nombre, datos}); }

async function enviarTexto() {
  const texto = norm($('txt').value) && $('txt').value.trim();
  if (!texto || !conectado || enviando || ocupado() || grabando) return;
  enviando = true;
  const el = agregar(burbuja('usuario', texto)); el.classList.add('pendiente');
  pendienteTexto = {texto, el};
  $('txt').value = ''; autoAltura(); actualizarControles();
  try {
    const r = await cmd('texto.enviar', {texto});
    if (pendienteTexto && pendienteTexto.el === el) { const tr = turno(r.turno_id); if (!tr.usuario) tr.usuario = el; pendienteTexto = null; turnoActivo = turnoActivo || r.turno_id; }
    el.classList.remove('pendiente');
  } catch (e) {
    el.remove(); if (pendienteTexto?.el === el) pendienteTexto = null;
    if (!$('txt').value) { $('txt').value = texto; autoAltura(); }
    aviso(errorLegible(e));
  } finally { enviando = false; actualizarControles(); }
}
async function alternarMic() {
  if (!conectado || (ocupado() && !grabando)) return;
  $('mic').disabled = true;
  try { const r = await cmd('escucha.ptt'); grabando = !!r.grabando; }
  catch (e) { aviso(errorLegible(e)); }
  actualizarControles();
}
async function detener() {
  if (!conectado || !(ocupado() || grabando)) return;
  try { await cmd('turno.cancelar'); } catch (e) { aviso(errorLegible(e)); }
}
function autoAltura() { const t = $('txt'); t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight + 2) + 'px'; }
$('entrada').addEventListener('submit', (e) => { e.preventDefault(); enviarTexto(); });
$('txt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); enviarTexto(); } });
$('txt').addEventListener('input', () => { autoAltura(); actualizarControles(); });
$('mic').addEventListener('click', alternarMic);
$('stop').addEventListener('click', detener);
addEventListener('keydown', (e) => {
  if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) { e.preventDefault(); alternarMic(); }
  else if (e.key === 'Escape' && (ocupado() || grabando)) { e.preventDefault(); detener(); }
});

// ---------- bus ----------
if (T) {
  await calibrar(); setInterval(calibrar, 5000);
  await T.event.listen('conexion', ({payload}) => setConexion(!!payload.conectado));
  await T.event.listen('bus', ({payload: {sobre}}) => {
    const d = sobre.datos || {};
    if (sobre.tipo === 'resp' && sobre.nombre === 'hola') { if (d.estado?.estado) setEstado(d.estado.estado, d.estado.motivo); if (!conectado) setConexion(true); return; }
    if (sobre.tipo !== 'evento') return;
    const n = sobre.nombre;
    if (n === 'estado.cambio') setEstado(d.estado, d.motivo);
    else if (n === 'tts.envelope') {
      for (const f of d.frames || []) { env.push(f); if (cfg.debug && (d.sim_pulso || f.rms >= 0.999)) pulsos.push(f.t_mono_ns); }
      if (env.length > 200) env.splice(0, env.length - 200);
      ultEnv = monoAhora();
    } else if (n.startsWith('turno.')) onTurno(n, d);
  });
  setConexion(await T.core.invoke('estado_conexion'));
} else setConexion(false);
pintarEstado(); actualizarControles();
$('txt').focus();
if (cfg.captura && cfg.captura_ms) setTimeout(() => T.core.invoke('captura'), cfg.captura_ms);

// ---------- depuración (JARVIS_UI_DEBUG=1): fps y latencia envolvente→píxel ----------
let nf = 0, tf = performance.now();
function frameDebug() {
  if (pulsos.length) { const a = monoAhora(); for (const tm of pulsos) lat.push((a - tm) / 1e6); pulsos = []; }
  if (lat.length >= 20) { T.core.invoke('latencia', {muestras: lat}); lat = []; }
  nf++; const now = performance.now();
  if (now - tf >= 1000) {
    const fps = nf * 1000 / (now - tf); nf = 0; tf = now;
    $('dbg').hidden = false;
    $('dbg').textContent = `fps ${fps.toFixed(1)} · estado ${estado} · escena ${escena.estado} · amp ${escena.amp.toFixed(2)} · ${cfg.modo}`;
    T.core.invoke('fps', {v: fps, estado});
  }
}
