// v1.16 B — Pantalla flotante holográfica (ventana Tauri «holo», título jarvis-holo, siempre encima).
// Escucha el mismo bus que la app (evento «bus» de Tauri) y muestra:
//  · la respuesta en curso: lo que dijiste, el texto de Jarvis oración a oración (turno.oracion) y, al final, completo en markdown
//    seguro (turno.respuesta); la onda de voz con `tts.envelope`;
//  · medios (`medios.mostrar`: miniaturas; clic → la galería de la app en grande);
//  · resultados (`holo.mostrar {contenido}` o la respuesta de una búsqueda web);
//  · el proceso levantado de v1.14 (`ejecutor.proceso`: nombre, estado y URL);
//  · las confirmaciones pendientes (`atencion.requerida` / `ejecutor.solicitud`) con un atajo a la app.
// Modos «completo» y «mini» (orbe). Arrastrable (cabecera u orbe), redimensionable (esquina), Esc la oculta. A los 20 s sin actividad se
// atenúa; atenuada en modo orbe deja pasar los clics (input region vacía). Nada de esto se escribe en logs salvo con JARVIS_UI_DEBUG
// (y nunca los textos del usuario).
// v1.17: orbe vivo (orbe.js): cada estado se ve y se mueve distinto (reposo respira, escuchando sigue el micrófono, pensando con
// partículas, hablando con la onda de `tts.envelope`, error ámbar, apagado gris); insignias de aprobaciones pendientes, procesos
// corriendo, manos libres y «usando tu PC»; al pasar el ratón, la última frase de Jarvis. Clic → panel; mantener pulsado o el botón del
// micrófono → hablar (`escucha.ptt`); doble clic → la app principal; arrastrar → mover. «Usando tu PC / tu Chrome» con «Parar»
// (`pc.cancelar`, control.js) y, sin backend, «Jarvis está apagado» (el botón lleva a la app: el encendido solo se pulsa allí).
import {renderMarkdown} from './md.js';
import {estadoVisual, ACTIVIDAD_HOLO, barrasOnda, procesoLegible, textoConfirmaciones, ATENUAR_MS} from './mediosutil.js';
import {estadoOrbe, insignias, nivelDeDbfs, fraseCorta, dibujarOrbe, fpsOrbe} from './orbe.js';
import {nuevoControl, alAccion, alSolicitud, alResuelta, parar as pararControl, vigente, textoControl} from './control.js';

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const cfg = T ? await T.core.invoke('config') : {debug: false};
// v1.17: «reducir animaciones» del sistema o JARVIS_UI_REDUCIR_ANIMACIONES=1 (forzarlo)
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches || !!cfg.reducir_animaciones;
const log = cfg.debug ? (l) => T.core.invoke('log_ui', {linea: 'holo ' + l}) : null;
const raiz = $('holo');
if (log) {
  addEventListener('error', (e) => log(`JS error ${e.message} @${String(e.filename || '').split('/').pop()}:${e.lineno}`));
  addEventListener('unhandledrejection', (e) => log(`JS promesa rechazada ${String(e.reason?.message || e.reason).slice(0, 200)}`));
}
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const cmd = (nombre, datos = {}) => T.core.invoke('enviar_cmd', {nombre, datos});

let modo = 'completo', visible = false, ultActividad = performance.now(), hover = false, atenuada = false, clicATraves = false;
let turnoId = null, oraciones = [], completo = null, estadoJ = 'inactivo';
const rms = [];
let ultEnv = 0;
const procesos = new Map(), pendientes = new Map();
// v1.17
let conectado = true, nivel = null, tNivel = 0, manos = false, ultimaFrase = '', hoverOrbe = false, ptt = false, simulado = null;
const ctrl = nuevoControl();
const LARGO_MS = 550, DOBLE_MS = 280;
const ESTADOS = {inactivo: 'En espera', escuchando: 'Escuchando…', pensando: 'Pensando…', hablando: 'Hablando', error: 'Error', pausado: 'En pausa'};

// ---------------- actividad y atenuado ----------------
function actividad() { ultActividad = performance.now(); revisar(); }
function revisar() {
  const e = estadoVisual({modo, ultActividad, ahora: performance.now(), hover});
  if (e.atenuada !== atenuada) { atenuada = e.atenuada; raiz.classList.toggle('atenuada', atenuada); log && log(`atenuada=${atenuada}`); }
  if (e.clicATraves !== clicATraves) {
    clicATraves = e.clicATraves;
    T.core.invoke('holo_clic_a_traves', {activo: clicATraves}).then(() => log && log(`clic a través=${clicATraves}`))
      .catch((err) => log && log(`clic a través error ${err}`));
  }
}
setInterval(revisar, 1000);
raiz.addEventListener('pointerenter', () => { hover = true; revisar(); });
raiz.addEventListener('pointerleave', () => { hover = false; revisar(); });
for (const ev of ['pointerdown', 'keydown', 'wheel']) addEventListener(ev, actividad, {passive: true, capture: true});

// ---------------- contenido ----------------
function hayContenido() { return ['h-resp', 'h-med', 'h-res', 'h-proc'].some((id) => !$(id).hidden); }
function repintarVacio() { $('h-vacio').hidden = hayContenido() || !conectado; }
function pintarTexto(final = false) {
  const t = $('h-txt'); t.textContent = '';
  if (completo != null) t.appendChild(renderMarkdown(completo));
  else { t.appendChild(document.createTextNode(oraciones.filter(Boolean).join(' '))); if (!final) t.appendChild(h('span', 'cursor')); }
  $('h-resp').hidden = false; repintarVacio();
  const c = $('h-cuerpo'); c.scrollTop = c.scrollHeight;
}
function onTurno(n, d) {
  if (n === 'turno.inicio') {
    turnoId = d.turno_id; oraciones = []; completo = null;
    $('h-usu').hidden = true; $('h-txt').textContent = '';
    if (d.activacion !== 'palabra') { $('h-resp').hidden = false; $('h-txt').appendChild(h('span', 'cursor')); repintarVacio(); }
  } else if (n === 'turno.transcripcion' && d.turno_id === turnoId) {
    $('h-usu').textContent = d.texto || ''; $('h-usu').hidden = !d.texto; $('h-resp').hidden = false; repintarVacio();
  } else if (n === 'turno.oracion') {
    if (d.turno_id !== turnoId && turnoId && !String(d.turno_id || '').startsWith('sistema')) return;
    if (d.hablada === false && d.texto && /```/.test(d.texto)) return;   // bloques de código: llegan completos en turno.respuesta
    oraciones[d.idx ?? oraciones.length] = d.texto; pintarTexto();
    if (d.texto) { ultimaFrase = fraseCorta(d.texto); pintarFrase(); }
  } else if (n === 'turno.respuesta' && (d.turno_id === turnoId || !turnoId)) {
    completo = d.texto_completo || oraciones.join(' '); pintarTexto(true);
    const ult = oraciones.filter(Boolean).at(-1) || completo; if (ult) { ultimaFrase = fraseCorta(ult); pintarFrase(); }
    if (turnoVia === 'buscar_web') ponerResultados({titulo: 'Búsqueda web', texto: completo});
  } else if (n === 'turno.fin' && d.turno_id === turnoId) {
    if (completo == null && oraciones.length) pintarTexto(true);
    if (completo == null && !oraciones.length) { $('h-resp').hidden = true; repintarVacio(); }
    $('h-txt').querySelector('.cursor')?.remove();
  }
}
let turnoVia = null;

async function ponerMedios(ids) {
  const l = $('h-med-l'); l.textContent = '';
  const lista = ids.slice(0, 8);
  $('h-med').hidden = false; $('h-med-n').textContent = ids.length > 8 ? `8 de ${ids.length}` : String(ids.length); repintarVacio();
  for (const id of lista) {
    const b = h('button', 'h-med-i'); b.type = 'button'; l.appendChild(b);
    b.addEventListener('click', () => T.core.invoke('holo_principal', {accion: {accion: 'medio', medio_id: id}}));
    try {
      const r = await cmd('medios.obtener', {medio_id: id});
      const m = r.medio || {};
      b.dataset.tipo = m.tipo || '';
      const src = m.mini || (r.url && String(r.mime || '').startsWith('image/') ? r.url : null);
      if (src) { const im = h('img'); im.src = src; im.alt = ''; b.appendChild(im); }
      b.appendChild(h('span', null, m.titulo || id)); b.title = m.titulo || '';
    } catch (e) { b.appendChild(h('span', null, 'No disponible')); log && log(`medios.obtener ${id} error ${String(e).split(':')[0]}`); }
  }
  log && log(`medios ${lista.length}`);
}
function ponerResultados(c) {
  if (!c || typeof c !== 'object') return;
  const caja = $('h-res-c'); caja.textContent = '';
  $('h-res-t').textContent = String(c.titulo || 'RESULTADOS').toUpperCase().slice(0, 60);
  if (Array.isArray(c.items)) {
    for (const it of c.items.slice(0, 12)) {
      const p = h('div', 'h-res-i');
      p.appendChild(h('b', null, String(it?.titulo || it?.texto || '').slice(0, 160)));
      if (it?.detalle) p.appendChild(h('span', null, String(it.detalle).slice(0, 300)));
      if (it?.url) p.appendChild(h('code', null, String(it.url).slice(0, 200)));
      caja.appendChild(p);
    }
  } else if (c.texto) caja.appendChild(renderMarkdown(String(c.texto).slice(0, 8000)));
  else return;
  $('h-res').hidden = false; repintarVacio();
  if (Array.isArray(c.medio_ids) && c.medio_ids.length) ponerMedios(c.medio_ids.filter((x) => typeof x === 'string'));
}
// `holo_contenido {tipo: respuesta|medios|busqueda|proceso|confirmaciones, medio_ids?, …}`: qué enseñar delante
function contenido(c) {
  actividad();
  const ir = (id) => { const el = $(id); if (!el.hidden) { el.scrollIntoView({block: 'start', behavior: RM ? 'auto' : 'smooth'}); el.classList.remove('h-foco'); void el.offsetWidth; el.classList.add('h-foco'); } };
  switch (c.tipo) {
    case 'medios': if (Array.isArray(c.medio_ids) && c.medio_ids.length) ponerMedios(c.medio_ids); ir('h-med'); break;
    case 'busqueda': if (c.items || c.texto) ponerResultados({titulo: c.titulo || 'Búsqueda web', ...c}); ir('h-res'); break;
    case 'proceso': if (c.proceso_id) { procesos.set(String(c.proceso_id), {...c, t: performance.now()}); pintarProcesos(); } ir('h-proc'); break;
    case 'confirmaciones': pintarConfirmaciones(); $('h-conf').classList.remove('h-foco'); void $('h-conf').offsetWidth; $('h-conf').classList.add('h-foco'); break;
    default: ir('h-resp');
  }
  log && log(`contenido ${c.tipo}`);
}
function pintarProcesos() {
  const l = $('h-proc-l'); l.textContent = '';
  const v = [...procesos.values()].sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 3);
  for (const p of v) {
    const x = procesoLegible(p), f = h('div', 'h-proc'); f.dataset.ok = String(x.ok);
    f.append(h('i'), h('b', null, x.nombre), h('small', null, x.estado));
    if (x.url) f.appendChild(h('code', null, x.url));
    l.appendChild(f);
  }
  $('h-proc').hidden = !v.length; repintarVacio();
}
function pintarConfirmaciones() {
  const n = pendientes.size;
  $('h-conf').hidden = !n;
  $('h-conf-t').textContent = textoConfirmaciones(n);
}
$('h-conf').addEventListener('click', () => {
  const p = [...pendientes.values()].at(-1);
  T.core.invoke('holo_principal', {accion: {accion: 'confirmaciones', tipo: p?.tipo || '', ref_id: p?.ref_id || ''}});
  log && log('atajo a confirmaciones');
});

// ---------------- onda de voz y orbe ----------------
const onda = $('h-onda'), og = onda.getContext('2d');
const orbe = $('h-orbe-c'), ob = orbe.getContext('2d');
let raf = 0;
const nivelFresco = () => performance.now() - tNivel < 600;
function visOrbe() { return simulado || estadoOrbe({estado: ptt && estadoJ === 'inactivo' ? 'escuchando' : estadoJ, conectado}); }
function fpsAhora() {
  const ahora = performance.now(), hablando = ahora - ultEnv < 400, vis = visOrbe();
  let f = fpsOrbe({vis, rm: RM, atenuada, visible, mini: modo === 'mini'});
  if (modo === 'mini' && visible && RM && (hablando || nivelFresco())) f = Math.max(f, 4);   // reducir animaciones: solo el grosor, a 4 fps
  if (modo === 'completo' && visible && (hablando || rms.some((x) => x > 0.01))) f = Math.max(f, 30);
  return f;
}
function dibujar() {
  raf = 0;
  if (!visible) return;
  const ahora = performance.now(), hablando = ahora - ultEnv < 400;
  if (!hablando && rms.length) { rms.push(0); if (rms.length > 96) rms.shift(); }
  if (modo === 'completo' && !$('h-resp').hidden) {
    const W = onda.width, H = onda.height, b = barrasOnda(rms, 48), w = W / b.length;
    og.clearRect(0, 0, W, H);
    for (let i = 0; i < b.length; i++) {
      const a = b[i] * H * 0.9, x = i * w + w * 0.2;
      og.fillStyle = `rgba(0,212,255,${0.35 + b[i] * 0.6})`;
      og.fillRect(x, (H - a) / 2, w * 0.6, a);
    }
  }
  if (modo === 'mini') {
    dibujarOrbe(ob, orbe.width, {vis: visOrbe(), t: ahora / 1000, nivel: nivelFresco() ? nivel : null, rms: rms.slice(-48),
      control: vigente(ctrl, Date.now()), rm: RM});
    dibujar.n = (dibujar.n || 0) + 1;
  }
  const f = fpsAhora();
  if (f > 0) raf = setTimeout(() => requestAnimationFrame(dibujar), 1000 / f);
}
const despertar = () => { if (!raf && visible) raf = requestAnimationFrame(dibujar); };
// un cambio de estado se pinta ya (también con reducir animaciones, que no tiene bucle)
function repintarOrbe() { if (raf) { clearTimeout(raf); cancelAnimationFrame(raf); raf = 0; } despertar(); pintarOrbeDom(); }

// insignias, frase al pasar el ratón y texto accesible
const ICO_INS = {
  manos: '<svg viewBox="0 0 16 16"><path d="M3 8.5a5 5 0 0110 0M5 8.5a3 3 0 016 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="9.5" r="1.4" fill="currentColor"/></svg>',
  pc: '<svg viewBox="0 0 16 16"><path d="M4 2.5l8 5-3.4.8 1.9 3.6-1.6.8-1.9-3.6L4 11.5z" fill="currentColor"/></svg>',
};
const ETQ_VIS = {reposo: 'en espera', escuchando: 'escuchando', pensando: 'pensando', hablando: 'hablando', error: 'con un error', apagado: 'apagado', pausado: 'en pausa'};
function pintarOrbeDom() {
  const corriendo = [...procesos.values()].filter((p) => p.estado === 'corriendo').length;
  const v = insignias({pendientes: pendientes.size, procesos: corriendo, manos, control: vigente(ctrl, Date.now())});
  const caja = $('h-ins'), clave = v.map((x) => x.k + x.n).join('|');
  if (caja.dataset.k !== clave) {
    caja.dataset.k = clave; caja.textContent = '';
    for (const x of v) { const e = h('span', 'h-in'); e.dataset.k = x.k; e.title = x.t; if (x.n) e.textContent = x.n; else e.innerHTML = ICO_INS[x.k] || ''; caja.appendChild(e); }
  }
  const vis = visOrbe();
  raiz.dataset.vis = vis;
  const extra = v.map((x) => x.t).join(', ');
  $('h-orbe').setAttribute('aria-label', `Jarvis ${ETQ_VIS[vis] || vis}${extra ? ' (' + extra + ')' : ''}. Clic: ampliar; mantener pulsado: hablar; doble clic: abrir la app`);
  $('h-orbe').title = ultimaFrase ? `Jarvis: «${ultimaFrase}»` : 'Jarvis';
  $('h-mic').setAttribute('aria-pressed', String(ptt));
  $('h-mic').disabled = !conectado;
}
function pintarFrase() {
  const f = $('h-frase');
  f.textContent = ultimaFrase ? `«${ultimaFrase}»` : (conectado ? 'Jarvis aún no ha dicho nada.' : 'Jarvis está apagado.');
  f.hidden = !(hoverOrbe && modo === 'mini');
  $('h-orbe').title = ultimaFrase ? `Jarvis: «${ultimaFrase}»` : 'Jarvis';
}
$('h-orbe-w').addEventListener('pointerenter', () => { hoverOrbe = true; pintarFrase(); });
$('h-orbe-w').addEventListener('pointerleave', () => { hoverOrbe = false; pintarFrase(); });

// «usando tu PC / tu Chrome» (panel completo) y «Parar»
let tCtrl = 0;
function pintarControl() {
  clearTimeout(tCtrl);
  const v = vigente(ctrl, Date.now()) && conectado;
  $('h-usando').hidden = !v;
  if (v) {
    const x = textoControl(ctrl);
    $('h-usando').querySelector('.hu-t').textContent = [x.titulo, x.paso, x.detalle].filter(Boolean).join(' · ');
    tCtrl = setTimeout(pintarControl, Math.max(250, Math.min(ctrl.hasta - Date.now() + 50, 5000)));
  }
  pintarOrbeDom(); despertar();
}
$('h-parar').addEventListener('click', async () => {
  $('h-parar').disabled = true;
  try { const r = await cmd('pc.cancelar', {}); log && log(`parar → cancelado=${r.cancelado}`); }
  catch (e) { log && log(`parar error ${String(e).split(':')[0]}`); }
  pararControl(ctrl); $('h-parar').disabled = false; pintarControl();
});
function pintarConexion() {
  $('h-apagado').hidden = conectado;
  if (!conectado) $('h-vacio').hidden = true; else repintarVacio();
  pintarFrase(); pintarControl(); repintarOrbe();
}
$('h-encender').addEventListener('click', () => { T.core.invoke('holo_principal', {accion: {accion: 'encender'}}); log && log('apagado → la app (encender)'); });

// interacción con el orbe: clic → panel; mantener pulsado → hablar; doble clic → app; arrastrar → mover
let pulsado = null, tClic = 0;
async function empezarPtt(origen) {
  if (ptt || !conectado) return;
  try { const r = await cmd('escucha.ptt'); ptt = !!r.grabando; log && log(`orbe ptt (${origen}) grabando=${ptt}`); }
  catch (e) { log && log(`orbe ptt error ${String(e).split(':')[0]}`); }
  pintarOrbeDom(); repintarOrbe();
}
async function terminarPtt(origen) {
  if (!ptt) return;
  try { const r = await cmd('escucha.ptt'); ptt = !!r.grabando; log && log(`orbe ptt fin (${origen}) grabando=${ptt}`); }
  catch (e) { ptt = false; log && log(`orbe ptt fin error ${String(e).split(':')[0]}`); }
  pintarOrbeDom(); repintarOrbe();
}
function expandir(origen) { log && log(`orbe → panel (${origen})`); cambiarModo('completo'); }
function abrirApp() { log && log('orbe doble clic → app principal'); T.core.invoke('holo_principal', {accion: {accion: 'abrir'}}).catch(() => {}); }
function clicOrbe() {
  if (tClic) { clearTimeout(tClic); tClic = 0; abrirApp(); return; }
  tClic = setTimeout(() => { tClic = 0; expandir('clic'); }, DOBLE_MS);
}
const ob_ = $('h-orbe');
ob_.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  pulsado = {x: e.clientX, y: e.clientY, largo: false, arrastre: false};
  pulsado.timer = setTimeout(() => { if (pulsado && !pulsado.arrastre) { pulsado.largo = true; empezarPtt('mantener pulsado'); } }, LARGO_MS);
});
ob_.addEventListener('pointermove', (e) => {
  if (!pulsado || pulsado.largo || pulsado.arrastre) return;
  if (Math.hypot(e.clientX - pulsado.x, e.clientY - pulsado.y) > 4) {
    pulsado.arrastre = true; clearTimeout(pulsado.timer);
    T.core.invoke('holo_arrastrar').catch(() => {});
  }
});
const soltarPulsado = () => { if (!pulsado) return null; clearTimeout(pulsado.timer); const p = pulsado; pulsado = null; return p; };
ob_.addEventListener('pointerup', () => { const p = soltarPulsado(); if (!p) return; if (p.largo) terminarPtt('soltar'); else if (!p.arrastre) clicOrbe(); });
ob_.addEventListener('pointercancel', () => { const p = soltarPulsado(); if (p?.largo) terminarPtt('cancelado'); });
// teclado (Intro/Espacio sobre el orbe): el «click» llega sin puntero (detail 0) → ampliar
ob_.addEventListener('click', (e) => { if (e.detail === 0) expandir('teclado'); });
ob_.addEventListener('keydown', (e) => { if (e.key === 'o' || e.key === 'O') { e.preventDefault(); abrirApp(); } });
$('h-mic').addEventListener('click', () => (ptt ? terminarPtt('botón') : empezarPtt('botón')));

// ---------------- ventana ----------------
function aplicarControl(e) {
  const antes = visible;
  visible = !!e.visible; modo = e.modo || modo;
  raiz.dataset.modo = modo;
  $('h-auto').setAttribute('aria-pressed', String(!!e.auto));
  $('h-mini').setAttribute('aria-label', modo === 'mini' ? 'Modo completo' : 'Modo orbe');
  if (visible && !antes) actividad();
  revisar(); pintarFrase(); repintarOrbe();
}
async function ocultar() {
  log && log('ocultar (Esc o botón)');
  await T.core.invoke('holo_ocultar');
  cmd('holo.ocultar').catch(() => {});   // el backend lo sabe (si tiene v1.16); la ventana se oculta igual
}
const cambiarModo = (m) => T.core.invoke('holo_modo', {modo: m}).catch((e) => log && log(`modo error ${e}`));
$('h-x').addEventListener('click', ocultar);
$('h-mini').addEventListener('click', () => cambiarModo(modo === 'mini' ? 'completo' : 'mini'));
// AUTO: la app principal lo guarda (preferencia local) y se lo dice al backend (`holo.auto.set`)
$('h-auto').addEventListener('click', () => T.event.emitTo('main', 'holo-auto', $('h-auto').getAttribute('aria-pressed') !== 'true'));
addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); ocultar(); } });
// arrastrar: cabecera (no sus botones) y orbe (si se mueve más de 4 px; si no, es un clic → completo)
$('h-cab').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button')) return;
  T.core.invoke('holo_arrastrar').catch(() => {});
});
$('h-grip').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  T.window?.getCurrentWindow?.().startResizeDragging('SouthEast').catch((err) => log && log(`redimensionar error ${err}`));
});

async function cargarInsignias() {
  if (!T || !conectado) return;
  try { const r = await cmd('conversacion.continua.estado', {}); manos = !!r.activo; } catch { /* backend sin v1.15 */ }
  try { const r = await cmd('ejecutor.procesos'); for (const p of r.procesos || []) if (!procesos.has(p.proceso_id)) procesos.set(p.proceso_id, {...p, t: 0}); } catch { /* sin v1.14 */ }
  pintarOrbeDom();
}

// ---------------- bus ----------------
if (T) {
  await T.event.listen('holo-control', ({payload}) => aplicarControl(payload));
  await T.event.listen('bus', ({payload: {sobre}}) => {
    if (sobre.tipo !== 'evento') return;
    const n = sobre.nombre, d = sobre.datos || {};
    if (ACTIVIDAD_HOLO.includes(n)) actividad();
    if (n === 'tts.envelope') {
      for (const f of d.frames || []) { rms.push(Math.max(0, Math.min(1, Number(f.rms) || 0))); }
      while (rms.length > 96) rms.shift();
      ultEnv = performance.now(); despertar(); return;
    }
    if (n === 'estado.cambio') {
      estadoJ = d.estado || 'inactivo'; raiz.dataset.estado = estadoJ; $('h-est').textContent = ESTADOS[estadoJ] || estadoJ;
      if (estadoJ !== 'escuchando' && estadoJ !== 'inactivo') ptt = false;
      if (estadoJ !== 'inactivo') actividad();
      repintarOrbe();
      return;
    }
    // v1.17: nivel del micrófono (solo llega durante la grabación de la palabra), manos libres, «usando tu PC»
    if (n === 'palabra.grabacion.nivel') { nivel = nivelDeDbfs(d.dbfs); tNivel = performance.now(); despertar(); return; }
    if (n === 'conversacion.continua.estado') { manos = !!d.activo; pintarOrbeDom(); return; }
    if (n === 'ejecutor.accion') { if (alAccion(ctrl, d, Date.now())) { actividad(); pintarControl(); } return; }
    if (n === 'turno.intencion') { turnoVia = d.via || null; return; }
    if (n === 'turno.inicio') turnoVia = null;
    if (n.startsWith('turno.')) { onTurno(n, d); return; }
    if (n === 'medios.mostrar' && Array.isArray(d.medio_ids)) { ponerMedios(d.medio_ids); return; }
    if (n === 'medios.ocultar') { $('h-med').hidden = true; repintarVacio(); return; }
    if ((n === 'holo.estado' || n === 'holo.mostrar') && d.contenido) { contenido(d.contenido); return; }
    if (n === 'ejecutor.proceso' && d.proceso_id) { procesos.set(String(d.proceso_id), {...d, t: performance.now()}); pintarProcesos(); pintarOrbeDom(); return; }
    if (n === 'atencion.requerida' && d.ref_id) { pendientes.set(d.ref_id, {tipo: d.tipo, ref_id: d.ref_id}); pintarConfirmaciones(); pintarOrbeDom(); return; }
    if (n === 'ejecutor.solicitud' && d.solicitud_id) {
      pendientes.set(d.solicitud_id, {tipo: 'ejecutor', ref_id: d.solicitud_id}); actividad(); pintarConfirmaciones();
      if (alSolicitud(ctrl, d, Date.now())) pintarControl();
      pintarOrbeDom(); return;
    }
    if (n === 'atencion.resuelta' && d.ref_id) { pendientes.delete(d.ref_id); alResuelta(ctrl, d.ref_id, Date.now()); pintarConfirmaciones(); pintarControl(); return; }
    if (/\.(fin|resuelta)$/.test(n) && (d.solicitud_id || d.ref_id)) { if (pendientes.delete(d.solicitud_id || d.ref_id)) { pintarConfirmaciones(); pintarOrbeDom(); } }
  });
  // pruebas: la app principal pide acciones a esta ventana («!holo:…» del autotest) y espera la respuesta
  await T.event.listen('holo-prueba', async ({payload: {id, accion, arg}}) => {
    let ms = 300;
    switch (accion) {
      case 'captura': await T.core.invoke('captura', {sufijo: arg || 'holo'}); ms = 500; break;
      case 'atenuada': ms = atenuada ? 300 : -1; break;
      case 'nitida': ms = !atenuada ? 300 : -1; break;
      case 'clic': ms = clicATraves === (arg === '1') ? 300 : -1; break;
      case 'texto': ms = $('h-txt').textContent.includes(arg) ? 300 : -1; break;
      case 'medios': ms = $('h-med-l').querySelectorAll('img').length >= Number(arg || 1) ? 300 : -1; break;
      case 'proceso': ms = !$('h-proc').hidden ? 300 : -1; break;
      case 'conf': ms = pendientes.size === Number(arg) ? 300 : -1; break;
      case 'confclic': $('h-conf').click(); break;
      case 'mediosclic': $('h-med-l').querySelector('button')?.click(); break;
      case 'tecla': dispatchEvent(new KeyboardEvent('keydown', {key: arg, bubbles: true})); break;
      case 'envejecer': ultActividad = performance.now() - ATENUAR_MS - 50; revisar(); break;   // simula 20 s quieta
      case 'modo': ms = modo === arg ? 300 : -1; break;
      case 'orbe': actividad(); expandir('prueba'); break;   // clic (sin arrastre) en el orbe → modo completo
      // v1.17: «estado:<e>» simula el estado de Jarvis (capturas de cada estado; «-» vuelve al real), «vis:<v>» comprueba el visual,
      // «nivel:x», «hover:1|0», «frase:<t>», «ins:conf,proc,…» (insignias presentes), «largo» (mantener pulsado → PTT y soltar),
      // «doble» (doble clic → app), «clic1» (clic → panel), «mic», «usando:1|0», «parar», «fps» (registro)
      case 'estado': simulado = arg === '-' ? null : arg; actividad(); repintarOrbe(); ms = 500; break;
      case 'vis': ms = visOrbe() === arg ? 300 : -1; break;
      case 'nivel': nivel = Number(arg); tNivel = performance.now() + 60000; despertar(); break;
      case 'hover': hoverOrbe = arg === '1'; pintarFrase(); break;
      case 'frase': ms = !$('h-frase').hidden && $('h-frase').textContent.includes(arg) ? 300 : -1; break;
      case 'ins': { const k = $('h-ins').dataset.k || ''; ms = String(arg).split(',').every((x) => k.split('|').some((y) => y.startsWith(x))) ? 300 : -1; break; }
      case 'largo': actividad(); await empezarPtt('mantener pulsado (prueba)'); await new Promise((r) => setTimeout(r, 900)); await terminarPtt('soltar (prueba)'); ms = 600; break;
      case 'doble': clicOrbe(); clicOrbe(); ms = 600; break;
      case 'clic1': clicOrbe(); ms = 700; break;
      case 'mic': $('h-mic').click(); ms = 500; break;
      case 'usando': ms = (vigente(ctrl, Date.now()) && conectado) === (arg === '1') ? 300 : -1; break;
      case 'parar': if ($('h-usando').hidden) { ms = -1; break; } $('h-parar').click(); ms = 600; break;
      case 'fps': log && log(`orbe vis=${visOrbe()} fps=${fpsAhora()} rm=${RM} fotogramas=${dibujar.n || 0}`); break;
      default: log && log(`prueba desconocida ${accion}`);
    }
    if (ms >= 0) log && log(`prueba ${accion}${arg ? ':' + arg : ''} ok`);
    T.event.emitTo('main', 'holo-prueba-ok', {id, ms});
  });
  // v1.17: conexión con Jarvis (sin backend: orbe gris y «Jarvis está apagado») y estado inicial de las insignias
  await T.event.listen('conexion', ({payload}) => { const c = !!payload?.conectado; if (c !== conectado) { conectado = c; log && log(`conexion=${c}`); if (!c) { pararControl(ctrl); ptt = false; } pintarConexion(); if (c) cargarInsignias(); } });
  try { conectado = await T.core.invoke('estado_conexion'); } catch { /* sin núcleo */ }
  aplicarControl(await T.core.invoke('holo_estado'));
  pintarConexion();
  cargarInsignias();
  log && log('lista');
}
repintarVacio();
