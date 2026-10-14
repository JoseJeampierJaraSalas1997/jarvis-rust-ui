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
import {renderMarkdown} from './md.js';
import {estadoVisual, ACTIVIDAD_HOLO, barrasOnda, procesoLegible, textoConfirmaciones, ATENUAR_MS} from './mediosutil.js';

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const cfg = T ? await T.core.invoke('config') : {debug: false};
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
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
function repintarVacio() { $('h-vacio').hidden = hayContenido(); }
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
  } else if (n === 'turno.respuesta' && (d.turno_id === turnoId || !turnoId)) {
    completo = d.texto_completo || oraciones.join(' '); pintarTexto(true);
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
    const W = orbe.width, c = W / 2, v = rms.length ? rms[rms.length - 1] : 0, t = ahora / 1000;
    const r = W * 0.3 * (1 + Math.min(0.25, v * 0.6)) * (RM ? 1 : 1 + Math.sin(t * 1.6) * 0.02);
    ob.clearRect(0, 0, W, W);
    const g = ob.createRadialGradient(c, c, r * 0.2, c, c, r * 1.6);
    g.addColorStop(0, 'rgba(190,245,255,.95)'); g.addColorStop(0.35, 'rgba(0,212,255,.85)'); g.addColorStop(0.7, 'rgba(0,90,140,.35)'); g.addColorStop(1, 'rgba(0,40,70,0)');
    ob.fillStyle = g; ob.beginPath(); ob.arc(c, c, r * 1.6, 0, Math.PI * 2); ob.fill();
    ob.strokeStyle = 'rgba(0,212,255,.8)'; ob.lineWidth = 3;
    ob.beginPath(); ob.arc(c, c, r * 1.25, (RM ? 0 : t) % (Math.PI * 2), ((RM ? 0 : t) % (Math.PI * 2)) + Math.PI * 1.4); ob.stroke();
    ob.strokeStyle = 'rgba(0,229,176,.55)'; ob.lineWidth = 2;
    ob.beginPath(); ob.arc(c, c, r * 1.42, -(RM ? 0 : t * 0.7), -(RM ? 0 : t * 0.7) + Math.PI * 0.8); ob.stroke();
  }
  // a 30 fps mientras habla o en modo orbe; si no, nada (la onda queda quieta)
  if (hablando || (modo === 'mini' && !RM && !atenuada) || rms.some((x) => x > 0.01)) raf = setTimeout(() => requestAnimationFrame(dibujar), 33);
}
const despertar = () => { if (!raf && visible) raf = requestAnimationFrame(dibujar); };

// ---------------- ventana ----------------
function aplicarControl(e) {
  const antes = visible;
  visible = !!e.visible; modo = e.modo || modo;
  raiz.dataset.modo = modo;
  $('h-auto').setAttribute('aria-pressed', String(!!e.auto));
  $('h-mini').setAttribute('aria-label', modo === 'mini' ? 'Modo completo' : 'Modo orbe');
  if (visible && !antes) actividad();
  revisar(); despertar();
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
let pOrbe = null;
$('h-orbe').addEventListener('pointerdown', (e) => { if (e.button === 0) pOrbe = {x: e.clientX, y: e.clientY}; });
$('h-orbe').addEventListener('pointermove', (e) => {
  if (pOrbe && Math.hypot(e.clientX - pOrbe.x, e.clientY - pOrbe.y) > 4) { pOrbe = null; T.core.invoke('holo_arrastrar').catch(() => {}); }
});
$('h-orbe').addEventListener('click', () => { if (pOrbe) cambiarModo('completo'); pOrbe = null; });
$('h-grip').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  T.window?.getCurrentWindow?.().startResizeDragging('SouthEast').catch((err) => log && log(`redimensionar error ${err}`));
});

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
      if (estadoJ !== 'inactivo') actividad();
      return;
    }
    if (n === 'turno.intencion') { turnoVia = d.via || null; return; }
    if (n === 'turno.inicio') turnoVia = null;
    if (n.startsWith('turno.')) { onTurno(n, d); return; }
    if (n === 'medios.mostrar' && Array.isArray(d.medio_ids)) { ponerMedios(d.medio_ids); return; }
    if (n === 'medios.ocultar') { $('h-med').hidden = true; repintarVacio(); return; }
    if ((n === 'holo.estado' || n === 'holo.mostrar') && d.contenido) { contenido(d.contenido); return; }
    if (n === 'ejecutor.proceso' && d.proceso_id) { procesos.set(String(d.proceso_id), {...d, t: performance.now()}); pintarProcesos(); return; }
    if (n === 'atencion.requerida' && d.ref_id) { pendientes.set(d.ref_id, {tipo: d.tipo, ref_id: d.ref_id}); pintarConfirmaciones(); return; }
    if (n === 'ejecutor.solicitud' && d.solicitud_id) { pendientes.set(d.solicitud_id, {tipo: 'ejecutor', ref_id: d.solicitud_id}); actividad(); pintarConfirmaciones(); return; }
    if (n === 'atencion.resuelta' && d.ref_id) { pendientes.delete(d.ref_id); pintarConfirmaciones(); return; }
    if (/\.(fin|resuelta)$/.test(n) && (d.solicitud_id || d.ref_id)) { if (pendientes.delete(d.solicitud_id || d.ref_id)) pintarConfirmaciones(); }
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
      case 'orbe': actividad(); pOrbe = {x: 0, y: 0}; $('h-orbe').click(); break;   // un clic real trae pointerdown (= actividad)   // clic (sin arrastre) en el orbe → modo completo
      default: log && log(`prueba desconocida ${accion}`);
    }
    if (ms >= 0) log && log(`prueba ${accion}${arg ? ':' + arg : ''} ok`);
    T.event.emitTo('main', 'holo-prueba-ok', {id, ms});
  });
  aplicarControl(await T.core.invoke('holo_estado'));
  log && log('lista');
}
repintarVacio();
