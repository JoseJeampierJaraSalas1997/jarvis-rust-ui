// App Jarvis: conversación (turno.*), estado (estado.cambio), esfera reactiva (tts.envelope) y controles
// (texto.enviar, escucha.ptt, turno.cancelar) sobre el bus-v1 vía el núcleo Rust (contrato app-v1).
// v1.1: panel «Mi voz» (voz.js: perfil.*, enrolamiento.*) y verificación de hablante (turno.hablante).
// v1.2 «Cerebro»: grafo REAL de memoria (grafo.js: memoria.grafo / memoria.cambio), respuesta completa en markdown
// seguro (md.js: turno.respuesta), vía del router (turno.intencion) y progreso del agente (turno.agente).
// v1.4: delegar desarrollo a Claude Code (deleg.js: delegacion.* — tarjeta de confirmación, tira en curso, historial).
// v1.6: «¿qué estoy viendo?» (vía Pantalla, captura_pantalla/leer_ventana en la línea del agente, marca de turno.vision).
// v1.7: archivos y navegador de Hermes en la línea del agente (agente.js) y eliminar solo con confirmación (archivos.js).
// v1.8: acompañante de reuniones (reunion.js: reunion.* — modo reunión con transcripción, notas, consejos y acta).
// v1.9: artefactos (artefactos.js: visor aislado y panel), atención inmediata (atencion.requerida → la ventana se trae al frente
// y la tarjeta se resalta), preguntas (pregunta.js), ajustes del sistema (sistema.js) y estudio de carpetas (estudio.js).
// v1.10: elegir las carpetas del estudio (estudio.js) y flujos de trabajo (flujos.js: panel, borrador editable y ejecución).
// v1.12: tareas del agente en segundo plano (tareas.js: chip «Tareas N», panel con cancelar y recientes, progreso en la burbuja).
// v1.13: equipo de especialistas (equipo.js: panel «Equipo», «Preguntar», mesa, autocompletar «@»; quién responde en la burbuja de la
// tarea con su nombre y color) y consumo (fotogramas.js: la esfera se pinta a 0/12/20/30/60 fps según el estado y la ventana).
// v1.14: ejecutar (ejecutor.js: tarjeta «Jarvis quiere ejecutar» para lo peligroso, panel «Procesos» con consola en vivo y la línea
// «▸ Abrí Spotify» de lo que hace libremente).
// v1.15: centro del grafo funcional (nodo.js: clic en un nodo → la esfera se condensa en un panel con su detalle `memoria.nodo`,
// «Escúchalo» con `memoria.nodo.narrar`) y manos libres permanente (manos.js: botón en la cabecera, `conversacion.continua.*`).
// v1.16: galería multimedia holográfica (medios.js + galeria3d.js: sección «Medios», medios.mostrar/ocultar) y pantalla flotante
// (holoctl.js controla la ventana «holo» —holo.html/holo.js—: botón «Pantalla», holo.*, modo continuo de v1.15 + holo.auto).
// v1.17: control total (ejecutor.js: tarjetas de OK de la web y del escritorio, acciones libres y pasos de «usar la computadora»;
// control.js: «Jarvis está usando tu PC / tu Chrome» con «Parar» → pc.cancelar) y encender.js («Jarvis está apagado» → «Volver a
// encender Jarvis», solo al pulsarlo). La app es de una sola instancia (relanzarla muestra esta ventana: evento «instancia»).
// v1.19: «Escucha lo que yo escucho» (escucha.js: interruptor «Escucha» de la cabecera → `escucha.continua`, que refleja `escucha.estado`;
// tarjetas `escucha.tarjeta` agrupadas en la conversación; las tareas `tipo:"escucha"` se pintan con las etapas de v1.18 en tareas.js).
// Cabecera «Prioridades + Más» (barra.js): el estado y los interruptores, fijos a la izquierda; los paneles por prioridad y lo que no cabe,
// al menú «⋯ Más» (los mismos botones); lo activo (reunión, flujo, tareas en curso…) siempre a la vista.
import {iniciarEscena} from './escena.js';
import {QUIETO_MS} from './fotogramas.js';
import {iniciarVoz} from './voz.js';
import {iniciarGrafo} from './grafo.js';
import {renderMarkdown, copiarTexto} from './md.js';
import {iniciarDeleg} from './deleg.js';
import {iniciarArchivos} from './archivos.js';
import {iniciarReunion} from './reunion.js';
import {iniciarSolicitudes} from './solicitud.js';
import {iniciarArtefactos} from './artefactos.js';
import {iniciarPreguntas} from './pregunta.js';
import {iniciarSistema} from './sistema.js';
import {iniciarEstudio} from './estudio.js';
import {iniciarFlujos} from './flujos.js';
import {iniciarTareas} from './tareas.js';
import {iniciarEquipo} from './equipo.js';
import {iniciarEjecutor} from './ejecutor.js';
import {iniciarNodo, ACTIVACIONES_SIN_USUARIO} from './nodo.js';
import {iniciarManos} from './manos.js';
import {iniciarMedios} from './medios.js';
import {iniciarHoloCtl} from './holoctl.js';
import {iniciarControl} from './control.js';
import {iniciarEncender} from './encender.js';
import {iniciarNavegacion} from './navegacion.js';
import {iniciarEscucha} from './escucha.js';
import {iniciarBarra} from './barra.js';
import {textoHerramienta, etiquetaHerramienta, familia, estadoDetalle, detalleLegible, nombreBase, INICIO_VIA, marcaVision} from './agente.js';

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const cfg = T ? await T.core.invoke('config') : {modo: 'bus', debug: false};
// v1.17: «reducir animaciones» del sistema o JARVIS_UI_REDUCIR_ANIMACIONES=1 (forzarlo)
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches || !!cfg.reducir_animaciones;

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
const turnos = new Map();     // turno_id -> {usuario, jarvis, oraciones[], activacion, hablante, rechazado, oculto}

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
let grafo = null;   // grafo.js (se crea cuando existe cmd)
let deleg = null;   // deleg.js (v1.4)
let archivos = null; // archivos.js (v1.7)
let reunion = null;  // reunion.js (v1.8)
let estudio = null;  // estudio.js (v1.9)
let flujos = null;   // flujos.js (v1.10)
let nodo = null;     // nodo.js (v1.15)
const escena = iniciarEscena({
  contenedor: $('escena'), rm: RM, low: false, bandas: bandasTTS,
  reservaDerecha: () => $('panel').getBoundingClientRect().width + 32,
  reservaArriba: () => deleg?.reservaArriba() || 0,
  reservaAbajo: () => reunion?.reservaAbajo() || 0,   // v1.8: en modo reunión la esfera se encoge arriba
  alLayout: () => { nodo?.colocar(); grafo?.colocar(); },
  alFrame: cfg.debug ? frameDebug : null,
  alFps: cfg.debug ? (f, antes) => T.core.invoke('log_ui', {linea: `escena fps ${antes} → ${f}`}) : null,   // v1.13
});
new ResizeObserver(() => escena.encuadre()).observe($('panel'));
new ResizeObserver(() => escena.encuadre()).observe($('dtira'));   // v1.4: la tira de la delegación reserva su franja arriba

// ---------- v1.13: consumo — la esfera solo se pinta cuando se ve (fotogramas.js) ----------
// Foco: eventos de la ventana de Tauri (fiables en Wayland) y focus/blur del documento. Minimizada: WebKitGTK no siempre lanza
// `visibilitychange` al minimizar, así que al perder el foco (y cada 2 s mientras siga sin él) se pregunta a Tauri isMinimized/isVisible.
const ventanaTauri = T?.window?.getCurrentWindow?.() || null;
// Al abrir, la ventana recién mapeada se da por enfocada (en Wayland el primer `focus` puede llegar tarde o, sin teclado —shell
// headless de pruebas—, no llegar): si no lo está, el primer blur / onFocusChanged(false) lo corrige.
let focoVentana = true, tMin = 0;
async function comprobarOculta() {
  if (!ventanaTauri) return;
  try {
    const [min, vis] = await Promise.all([ventanaTauri.isMinimized(), ventanaTauri.isVisible()]);
    const oculta = !!min || !vis;
    if (cfg.debug && oculta !== comprobarOculta.ult) T.core.invoke('log_ui', {linea: `ventana minimizada=${min} visible=${vis}`});
    comprobarOculta.ult = oculta;
    escena.setVentana({oculta});
  } catch (e) { if (cfg.debug && !comprobarOculta.err) { comprobarOculta.err = true; T.core.invoke('log_ui', {linea: `ventana isMinimized error ${e}`}); } }
}
function setFoco(f) {
  if (f === focoVentana && setFoco.hecho) return;
  focoVentana = f; setFoco.hecho = true;
  if (cfg.debug) T?.core.invoke('log_ui', {linea: `ventana foco=${f}`});
  escena.setVentana({foco: f, ...(f ? {oculta: false} : {})});
  if (!f) comprobarOculta();
}
// «quieto»: nadie toca la app (ratón, teclado, rueda, foco) ni Jarvis cambia de estado en QUIETO_MS → la esfera en reposo baja a 12 fps
let ultActividad = performance.now(), quieto = false;
function actividad() { ultActividad = performance.now(); if (quieto) { quieto = false; escena.setVentana({quieto}); } }
for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focus']) addEventListener(ev, actividad, {passive: true, capture: true});
setInterval(() => { const q = performance.now() - ultActividad > QUIETO_MS; if (q !== quieto) { quieto = q; escena.setVentana({quieto}); } }, 5000);
// minimizada u oculta: se pregunta al perder el foco y cada 2 s (dos llamadas IPC baratas; también cubre minimizar sin perder el foco)
if (ventanaTauri) tMin = setInterval(comprobarOculta, 2000);
addEventListener('focus', () => setFoco(true));
addEventListener('blur', () => setFoco(false));
ventanaTauri?.onFocusChanged?.(({payload}) => setFoco(!!payload)).catch(() => {});
setFoco(true);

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
const ICO_AVISO = '<circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5v4.2M8 11v.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
const ICO_VOZ_NO = '<path d="M1.5 8h1.5M4.5 5.5v5M7 3v10M9.5 5.5v5M12 7v2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M2 2l12 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
function aviso(texto, clase = '', ico = ICO_AVISO) {
  const el = document.createElement('div');
  el.className = 'aviso ' + clase;
  el.setAttribute('role', 'status');
  el.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">${ico}</svg><span></span>`;
  el.querySelector('span').textContent = texto;
  return agregar(el);
}
const num2 = (x) => Number(x).toLocaleString('es', {minimumFractionDigits: 2, maximumFractionDigits: 2});
// «✓ tu voz» discreto en la burbuja del usuario de un turno de voz verificado; v1.3: «✓ tu voz · 99 %» con la confianza
// calibrada (sin redondear hacia arriba: 0,996 → 99 %)
function marcarVoz(tr) {
  if (!tr.usuario || !tr.hablante?.verificado || tr.usuario.querySelector('.vozok')) return;
  const m = document.createElement('span');
  const c = Number(tr.hablante.confianza);
  const conf = tr.hablante.confianza != null && Number.isFinite(c) && c >= 0 && c <= 1 ? Math.floor(c * 100) : null;
  m.className = 'vozok';
  m.textContent = conf == null ? '✓ tu voz' : `✓ tu voz · ${conf} %`;
  m.title = conf == null ? 'Jarvis reconoció tu voz' : `Jarvis reconoció tu voz (confianza ${conf} %)`;
  tr.usuario.querySelector('.quien').appendChild(m);
}
// Turno de voz rechazado: sin transcripción, solo el aviso (la similitud únicamente con JARVIS_UI_DEBUG=1)
function rechazarVoz(tr) {
  if (tr.rechazado) return;
  tr.rechazado = true;
  if (tr.usuario) { tr.usuario.remove(); tr.usuario = null; }
  if (tr.jarvis) { tr.jarvis.remove(); tr.jarvis = null; }
  const el = aviso('No reconocí tu voz', 'voz', ICO_VOZ_NO);
  el.title = 'Este turno de voz no se atendió porque no coincide con tu perfil (panel Mi voz).';
  if (cfg.debug && tr.hablante) {
    const d = document.createElement('span'); d.className = 'dbgv';
    d.textContent = `similitud ${num2(tr.hablante.similitud)} < umbral ${num2(tr.hablante.umbral)}`
      + (tr.hablante.confianza != null ? ` · confianza ${num2(tr.hablante.confianza)}` : '');
    el.appendChild(d);
  }
}
const norm = (s) => (s || '').trim().replace(/\s+/g, ' ');
function turno(id) {
  if (!turnos.has(id)) turnos.set(id, {usuario: null, jarvis: null, oraciones: [], activacion: null, t0: performance.now()});
  return turnos.get(id);
}
function jarvisDe(tr) { if (!tr.jarvis) { tr.jarvis = agregar(burbuja('jarvis')); pensandoEn(tr.jarvis); } return tr.jarvis; }
const MOTIVOS = {sin_voz: 'no detecté voz', vacio: 'no se entendió nada', corto: 'el audio fue muy corto', ruido: 'había demasiado ruido',
  stt_vacio: 'no se entendió nada', timeout: 'se agotó el tiempo', cancelado: 'cancelado'};
const motivoLegible = (m) => MOTIVOS[m] || (m ? String(m).replace(/_/g, ' ') : 'sin detalle');

// ---------- v1.2: vía del router, progreso del agente y respuesta completa ----------
const VIAS = {
  conversar: {etq: 'Conversación', ico: '<path d="M2.5 3.5h11v7H7l-3 2.5v-2.5H2.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'},
  recordar: {etq: 'Memoria', ico: '<circle cx="8" cy="8" r="2" fill="currentColor"/><circle cx="3" cy="4" r="1.3" fill="currentColor"/><circle cx="13" cy="4.5" r="1.3" fill="currentColor"/><circle cx="12" cy="12.5" r="1.3" fill="currentColor"/><path d="M4 4.7L6.5 7M12 5.4L9.6 7.2M11.3 11.6L9.4 9.4" stroke="currentColor" stroke-width="1.1"/>'},
  buscar_web: {etq: 'Búsqueda web', ico: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.6 8h10.8M8 2.4c-2.2 3-2.2 8.2 0 11.2M8 2.4c2.2 3 2.2 8.2 0 11.2" fill="none" stroke="currentColor" stroke-width="1.1"/>'},
  tarea_agente: {etq: 'Tarea', ico: '<rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 8.2l2 2 4-4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>'},
  delegar_desarrollo: {etq: 'Desarrollo', ico: '<path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4M9 2.5l-2 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>'},
  // v1.6: «¿qué estoy viendo?» (captura a pedido)
  ver_pantalla: {etq: 'Pantalla', ico: '<rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.8h5M8 11v2.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  // v1.7: eliminar con confirmación (a la Papelera)
  eliminar_archivos: {etq: 'Eliminar', ico: '<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'},
  // v1.8: acompañante de reuniones
  reunion_iniciar: {etq: 'Reunión', ico: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2.4" fill="currentColor"/>'},
  reunion_terminar: {etq: 'Fin de reunión', ico: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="5.8" y="5.8" width="4.4" height="4.4" rx=".8" fill="currentColor"/>'},
  // v1.9
  crear_artefacto: {etq: 'Artefacto', ico: '<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 5.5h12M5 8.5h6M5 11h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  preguntar: {etq: 'Pregunta', ico: '<circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.1 6.2a2 2 0 113 1.7c-.7.4-1.1.8-1.1 1.6M8 11.4v.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'},
  info_sistema: {etq: 'Sistema', ico: '<rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.8h5M8 11v2.8M4.5 7.5l1.6-1.8 1.7 1.2 2.2-2.6 1.5 1.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'},
  cambiar_ajuste: {etq: 'Ajuste del sistema', ico: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'},
  estudiar_carpetas: {etq: 'Estudio', ico: '<path d="M6 2.5a2.2 2.2 0 00-3.4 2.3A2.3 2.3 0 002 9a2.3 2.3 0 002.6 3.3A2 2 0 008 13V3.4A1.7 1.7 0 006 2.5zM10 2.5a2.2 2.2 0 013.4 2.3A2.3 2.3 0 0114 9a2.3 2.3 0 01-2.6 3.3A2 2 0 018 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'},
  consultar_conocimiento: {etq: 'Conocimiento', ico: '<path d="M2.5 3h4.2c.8 0 1.3.5 1.3 1.3v9c0-.7-.5-1.2-1.2-1.2H2.5zM13.5 3H9.3C8.5 3 8 3.5 8 4.3v9c0-.7.5-1.2 1.2-1.2h4.3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'},
  // v1.10: flujos de trabajo
  flujo_crear: {etq: 'Flujo nuevo', ico: '<circle cx="3.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12.5" cy="8" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.3 3.5h3.2a2 2 0 012 2v.7M5.3 12.5h3.2a2 2 0 002-2v-.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  flujo_ejecutar: {etq: 'Flujo', ico: '<circle cx="3.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12.5" cy="8" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.3 3.5h3.2a2 2 0 012 2v.7M5.3 12.5h3.2a2 2 0 002-2v-.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  flujo_listar: {etq: 'Flujos', ico: '<circle cx="3.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12.5" cy="8" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.3 3.5h3.2a2 2 0 012 2v.7M5.3 12.5h3.2a2 2 0 002-2v-.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  // v1.13: equipo de especialistas
  consultar_especialista: {etq: 'Especialista', ico: '<circle cx="8" cy="5.2" r="2.7" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.8 14a5.2 5.2 0 0110.4 0" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'},
  mesa_especialistas: {etq: 'Mesa', ico: '<circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="2.4" r="1.3" fill="currentColor"/><circle cx="13.2" cy="10.6" r="1.3" fill="currentColor"/><circle cx="2.8" cy="10.6" r="1.3" fill="currentColor"/>'},
  // v1.16: galería y pantalla flotante
  mostrar_medios: {etq: 'Medios', ico: '<rect x="3.5" y="3" width="10" height="7.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 5.5v6.2c0 .7.5 1.3 1.3 1.3H11M5.2 9l2.2-2.4 1.6 1.6 1.3-1.2 1.6 2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  holo_mostrar: {etq: 'Pantalla', ico: '<rect x="1.8" y="3.2" width="9" height="6.6" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="6.2" y="7" width="8" height="6" rx="1" fill="currentColor" fill-opacity=".25" stroke="currentColor" stroke-width="1.3"/>'},
  holo_ocultar: {etq: 'Quitar pantalla', ico: '<rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 6l5 4M10.5 6l-5 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  // v1.17: control total
  abrir_chrome: {etq: 'Chrome', ico: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2.3" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 5.7h5.6M6 9.2L3.3 4.4M10 9.2l-2.8 4.8" stroke="currentColor" stroke-width="1.2"/>'},
  controlar_web: {etq: 'Web', ico: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 8h11.2M8 2.2c-2.2 3-2.2 8.6 0 11.6M8 2.2c2.2 3 2.2 8.6 0 11.6" fill="none" stroke="currentColor" stroke-width="1.1"/>'},
  usar_pc: {etq: 'Usar la PC', ico: '<rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.8h5M8 11v2.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M7 5l3.6 2-1.6.4.9 1.8-.8.4-.9-1.8L7 9z" fill="currentColor"/>'},
  documento_activo: {etq: 'Documento', ico: '<path d="M3.5 1.8h6l3 3v9.4h-9z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.5 1.8v3h3M5.5 8h5M5.5 10.5h5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>'},
  // v1.18: análisis completo en segundo plano (tarea con etapas e informe)
  analizar_segundo_plano: {etq: 'Análisis', ico: '<circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.2 10.2L14 14M5 8.5V7M7 8.5V5.5M9 8.5V6.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  diagnosticar: {etq: 'Diagnóstico', ico: '<circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.2 10.2L14 14M5 7h1.2l.8-1.6 1 3.2.8-1.6H9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'},
  // v1.19: escucha lo que suena
  que_suena: {etq: 'Lo que suena', ico: '<path d="M6 12.2V3.6l7-1.4v8.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="4.3" cy="12.2" r="1.8" fill="currentColor"/><circle cx="11.3" cy="10.6" r="1.8" fill="currentColor"/>'},
  escucha_analizar: {etq: 'Escucha', ico: '<path d="M4 6.5a4 4 0 018 0c0 2.2-1.6 2.8-2.2 4-.4.8-.2 2.3-1.8 2.3-1 0-1.6-.6-1.6-1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M6.4 6.6a1.6 1.6 0 013.2 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  escucha_continua: {etq: 'Escucha continua', ico: '<path d="M4 6.5a4 4 0 018 0c0 2.2-1.6 2.8-2.2 4-.4.8-.2 2.3-1.8 2.3-1 0-1.6-.6-1.6-1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M6.4 6.6a1.6 1.6 0 013.2 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
  escucha_buscar: {etq: 'Lo que escuchaste', ico: '<path d="M6 12.2V3.6l7-1.4v8.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="4.3" cy="12.2" r="1.8" fill="currentColor"/><circle cx="11.3" cy="10.6" r="1.8" fill="currentColor"/>'},
  escucha_recomendar: {etq: 'Recomendación', ico: '<path d="M8 1.8l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.2l-3.7 2.1.8-4.2L2 6.2l4.2-.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'},
  flujo_editar: {etq: 'Editar flujo', ico: '<circle cx="3.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12.5" cy="8" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.3 3.5h3.2a2 2 0 012 2v.7M5.3 12.5h3.2a2 2 0 002-2v-.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'},
};
// vías del esquema general bus-v1 (gramatica|chat|tool|aclarar), por si el backend las manda
const VIAS_ALIAS = {chat: 'conversar', tool: 'tarea_agente', gramatica: ['Comando', 'tarea_agente'], aclarar: ['Aclaración', 'conversar']};
function infoVia(v) {
  if (VIAS[v]) return {clave: v, ...VIAS[v]};
  const a = VIAS_ALIAS[v];
  if (typeof a === 'string') return {clave: a, ...VIAS[a]};
  if (a) return {clave: a[1], ...VIAS[a[1]], etq: a[0]};
  // v1.18: vías de la memoria de navegación (búsqueda, resumen de lo leído…) y de WhatsApp Web, con nombres aún por fijar
  if (/^navegacion/.test(v || '')) return {clave: 'navegacion', etq: 'Navegación', ico: VIAS.controlar_web.ico};
  if (/^(wa_|whatsapp)/.test(v || '')) return {clave: 'whatsapp', etq: 'WhatsApp', ico: VIAS.conversar.ico};
  return {clave: 'otra', etq: String(v || '').replace(/_/g, ' '), ico: VIAS.conversar.ico};
}
function marcarVia(tr) {
  if (!tr.via || tr.rechazado) return;
  const el = jarvisDe(tr), q = el.querySelector('.quien');
  let chip = q.querySelector('.via');
  if (!chip) { chip = document.createElement('span'); q.appendChild(chip); }
  const v = infoVia(tr.via);
  chip.className = 'via v-' + v.clave;
  chip.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${v.ico}</svg><span></span>`;
  chip.lastChild.textContent = v.etq;
  chip.title = 'Vía elegida por Jarvis: ' + v.etq;
}
// Línea de progreso: texto de la herramienta en curso (agente.js) + chips de las herramientas de este turno con su estado
// (en curso / ✓ / ✕). Visión (v1.6) lanza captura_pantalla y leer_ventana en paralelo: se ven las dos a la vez.
const ICO_FAM = {
  vision: '<rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 13.8h5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  archivo: '<path d="M4 1.8h5.2L12.5 5v9.2H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  navegador: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 8h11.2M8 2.3c-2.2 3-2.2 8.4 0 11.4M8 2.3c2.2 3 2.2 8.4 0 11.4" fill="none" stroke="currentColor" stroke-width="1.1"/>',
  otra: '<circle cx="8" cy="8" r="2.2" fill="currentColor"/>',
};
function progresoAgente(tr, d) {
  if (tr.rechazado) return;
  if (d.fase === 'fin') { quitarAgente(tr); return; }
  const el = jarvisDe(tr);
  let ln = el.querySelector('.agente');
  if (!ln) {
    ln = document.createElement('div'); ln.className = 'agente'; ln.setAttribute('role', 'status');
    ln.innerHTML = '<span class="giro" aria-hidden="true"></span><span class="ag-t"></span><span class="ag-hs"></span><small class="ag-d" hidden></small>';
    el.insertBefore(ln, el.querySelector('.txt').nextSibling);
    tr.herrs = new Map();
  }
  const h = d.herramienta ? nombreBase(d.herramienta) : '';
  const est = estadoDetalle(d.detalle);
  if (d.fase === 'herramienta' && h) {
    const prev = tr.herrs.get(h);
    tr.herrs.delete(h);   // la más reciente, al final
    tr.herrs.set(h, {est: est === 'nada' ? (prev?.est === 'ok' ? 'curso' : prev?.est || 'curso') : est, det: est === 'nada' ? d.detalle : null});
    if (tr.herrs.size > 6) tr.herrs.delete(tr.herrs.keys().next().value);
  }
  // texto: la última herramienta en curso; si todas terminaron, la última que llegó
  const lista = [...tr.herrs.entries()];
  const actual = [...lista].reverse().find(([, v]) => v.est === 'curso') || lista.at(-1);
  const txt = actual ? textoHerramienta(actual[0])
    : (INICIO_VIA[infoVia(tr.via).clave] || ln.querySelector('.ag-t').textContent || 'Trabajando…');
  ln.querySelector('.ag-t').textContent = txt;
  ln.dataset.f = actual ? familia(actual[0]) : (tr.via === 'ver_pantalla' ? 'vision' : 'otra');
  const hs = ln.querySelector('.ag-hs'); hs.replaceChildren();
  for (const [n, v] of lista) {
    const c = document.createElement('code');
    c.className = 'ag-h f-' + familia(n) + ' e-' + v.est;
    c.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO_FAM[familia(n)]}</svg><span></span><i aria-hidden="true"></i>`;
    c.querySelector('span').textContent = etiquetaHerramienta(n);
    c.lastChild.textContent = v.est === 'ok' ? '✓' : v.est === 'mal' ? '✕' : '';
    c.title = `${n} — ${v.est === 'ok' ? 'hecho' : v.est === 'mal' ? 'falló' : 'en curso'}`;
    hs.appendChild(c);
  }
  // detalle: el motivo de un fallo («pantalla: permiso denegado») o el detalle libre más reciente; los estados
  // running/completed ya se ven en los chips
  if (d.fase === 'herramienta' && h && est === 'mal') { tr.agDet = `${etiquetaHerramienta(h)}: ${detalleLegible(d.detalle)}`; tr.agMal = true; }
  else if (est === 'nada' && d.detalle) { tr.agDet = detalleLegible(d.detalle); tr.agMal = false; }
  const dd = ln.querySelector('.ag-d'); dd.hidden = !tr.agDet; dd.textContent = tr.agDet || '';
  dd.classList.toggle('mal', !!tr.agMal);
  alFondo();
}
// v1.6: lo que vio Jarvis (turno.vision), discreto al pie de la burbuja: app, host de la URL y tamaño, o «solo texto»
function marcarVision(tr) {
  if (!tr.vision || tr.rechazado) return;
  const m = marcaVision(tr.vision); if (!m) return;
  const el = jarvisDe(tr);
  let v = el.querySelector('.vista');
  if (!v) { v = document.createElement('div'); v.className = 'vista'; el.appendChild(v); }
  v.classList.toggle('solo', m.soloTexto);
  v.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${m.soloTexto ? '<path d="M3 3.5h10M3 6.5h10M3 9.5h7M3 12.5h5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' : '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="currentColor"/>'}</svg><span></span>`;
  v.lastChild.textContent = m.texto;
  v.title = m.titulo;
}
function quitarAgente(tr) { tr.jarvis?.querySelector('.agente')?.remove(); }
const LARGA = 700;
function mostrarCompleta(tr, texto) {
  if (tr.rechazado || typeof texto !== 'string' || !texto.trim()) return;
  tr.completo = texto;
  const el = jarvisDe(tr);
  quitarAgente(tr);
  const t = el.querySelector('.txt');
  t.replaceChildren(renderMarkdown(texto));
  t.classList.add('md');
  const conCodigo = /(^|\n)\s{0,3}(```|~~~)/.test(texto);
  el.classList.toggle('ancha', conCodigo || texto.length > LARGA);
  if ((conCodigo || texto.length > LARGA) && !el.querySelector('.acciones')) {
    const a = document.createElement('div'); a.className = 'acciones';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'mini';
    b.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>Ver en grande';
    b.addEventListener('click', () => abrirLector(tr));
    const c = document.createElement('button'); c.type = 'button'; c.className = 'mini';
    c.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10.5H2.5v-8h8V3" fill="none" stroke="currentColor" stroke-width="1.4"/></svg><span>Copiar todo</span>';
    c.addEventListener('click', async () => { const ok = await copiarTexto(texto); c.lastChild.textContent = ok ? 'Copiado ✓' : 'No se pudo copiar'; setTimeout(() => { c.lastChild.textContent = 'Copiar todo'; }, 1800); });
    a.append(b, c); el.appendChild(a);
  }
  // una respuesta larga se lee desde el principio: se desplaza a su inicio, no al final
  requestAnimationFrame(() => {
    if (el.offsetHeight > log.clientHeight * 0.75) log.scrollTop = Math.max(0, el.offsetTop - log.offsetTop - 12);
    else alFondo(true);
  });
}
// lector a pantalla grande para respuestas largas o con código
let lectorDe = null, focoAntes = null;
function abrirLector(tr) {
  if (!tr.completo) return;
  lectorDe = tr; focoAntes = document.activeElement;
  $('lector-t').textContent = tr.titulo ? `TAREA · ${tr.titulo.length > 70 ? tr.titulo.slice(0, 69) + '…' : tr.titulo}` : 'RESPUESTA COMPLETA';   // v1.12
  $('lector-c').replaceChildren(renderMarkdown(tr.completo));
  $('lector-velo').hidden = false; $('lector').hidden = false;
  $('lector-c').scrollTop = 0;
  $('lector-x').focus();
}
function cerrarLector() {
  if ($('lector').hidden) return false;
  $('lector').hidden = true; $('lector-velo').hidden = true; lectorDe = null;
  (focoAntes && document.contains(focoAntes) ? focoAntes : $('txt')).focus();
  return true;
}
$('lector-x').addEventListener('click', cerrarLector);
$('lector-velo').addEventListener('click', cerrarLector);
$('lector-cp').addEventListener('click', async () => { if (!lectorDe) return; const b = $('lector-cp'); const ok = await copiarTexto(lectorDe.completo); b.lastChild.textContent = ok ? 'Copiado ✓' : 'No se pudo copiar'; setTimeout(() => { b.lastChild.textContent = 'Copiar todo'; }, 1800); });

function onTurno(nombre, d) {
  const id = d.turno_id; if (!id) return;
  const tr = turno(id);
  // un backend que abriera turno durante el enrolamiento: esas grabaciones son muestras, no conversación
  if (nombre === 'turno.inicio' && d.activacion !== 'texto' && voz.enrolando()) tr.oculto = true;
  if (tr.oculto) { if (nombre === 'turno.fin' && turnoActivo === id) turnoActivo = null; actualizarControles(); return; }
  if (tr.rechazado && nombre !== 'turno.fin') return;
  if (nombre === 'turno.inicio') {
    tr.activacion = d.activacion; turnoActivo = id;
    if (d.activacion === 'texto' && pendienteTexto) { tr.usuario = pendienteTexto.el; pendienteTexto = null; }
    // v1.10 B: un turno `flujo` (lo abre un flujo de trabajo: continuación tras una tarjeta o lanzado con flujo.ejecutar) no tiene
    // transcripción: no se pinta «Escuchando…»
    // v1.15: la narración de un nodo (`memoria.nodo.narrar`) es un turno sin transcripción
    else if (d.activacion !== 'texto' && !ACTIVACIONES_SIN_USUARIO.includes(d.activacion) && !tr.usuario) { tr.usuario = agregar(burbuja('usuario', 'Escuchando…')); tr.usuario.classList.add('escuchando'); }
  } else if (nombre === 'turno.transcripcion') {
    if (!tr.usuario && pendienteTexto && norm(pendienteTexto.texto) === norm(d.texto)) { tr.usuario = pendienteTexto.el; pendienteTexto = null; }
    if (!tr.usuario) tr.usuario = agregar(burbuja('usuario'));
    tr.usuario.classList.remove('escuchando', 'pendiente');
    setTexto(tr.usuario, d.texto);
    marcarVoz(tr);
    jarvisDe(tr);
    preguntas.turnoNuevo(id, d.texto);   // v1.9: responder hablando (o escribiendo) cierra la pregunta pendiente
  } else if (nombre === 'turno.hablante') {
    tr.hablante = d;
    if (d.verificado) marcarVoz(tr); else rechazarVoz(tr);
  } else if (nombre === 'turno.oracion') {
    tr.oraciones[d.idx] = d.texto;
    if (!tr.completo) setTexto(jarvisDe(tr), tr.oraciones.filter((x) => x != null).join(' '));
    // v1.13: el aviso de fin de un especialista («Investigador respondió. …») lleva su nombre y color
    if (d.idx === 0 && !tr.via) { const e = equipo.porNombreAlInicio(d.texto); if (e) equipo.marcarBurbuja(tr.jarvis, e.id); }
  } else if (nombre === 'turno.intencion') {
    tr.via = d.via; marcarVia(tr);
  } else if (nombre === 'turno.agente') {
    progresoAgente(tr, d);
  } else if (nombre === 'turno.vision') {
    tr.vision = d; marcarVision(tr);
  } else if (nombre === 'turno.respuesta') {
    mostrarCompleta(tr, d.texto_completo);
  } else if (nombre === 'turno.pregunta') {
    preguntas.evento(d);
  } else if (nombre === 'turno.fin') {
    cerrarTurno(id, d.resultado, d.motivo);
    nodo?.turnoFin(d);   // v1.15: fin (o corte) de la narración de un nodo
  }
  actualizarControles();
}
function cerrarTurno(id, resultado, motivo) {
  const tr = turno(id);
  quitarAgente(tr);
  const conTexto = !!tr.completo || tr.oraciones.some((x) => x);
  if (tr.jarvis && !conTexto && !tr.conTarea) { tr.jarvis.remove(); tr.jarvis = null; }   // v1.12: con tarea la burbuja se queda
  if (resultado === 'rechazado') {
    rechazarVoz(tr);
  } else if (resultado === 'vacio') {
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
  if (cfg.debug) T.core.invoke('log_ui', {linea: `turno ${id} fin=${resultado}${motivo ? ' motivo=' + motivo : ''}${tr.hablante ? ` voz=${tr.hablante.verificado ? 'verificada' : 'rechazada'} sim=${tr.hablante.similitud}` : ''} usuario=${tr.usuario ? JSON.stringify(cfg.debug_text ? tr.usuario.querySelector('.txt').textContent : tr.usuario.querySelector('.txt').textContent.length + ' car.') : '-'} jarvis=${conTexto ? (cfg.debug_text ? JSON.stringify(tr.completo || tr.oraciones.join(' ')) : tr.oraciones.length + ' oraciones' + (tr.completo ? ` +completa ${tr.completo.length} car.` : '')) : '-'}${tr.via ? ' via=' + tr.via : ''} burbujas=${log.querySelectorAll('.burbuja').length} avisos=${log.querySelectorAll('.aviso').length}`});
  if (cfg.captura && !cfg.captura_ms && !capturaPorPasos && !cerrarTurno.capturado && resultado === 'ok' && (!cfg.autotest || tr.activacion === 'texto')) { cerrarTurno.capturado = true; setTimeout(() => T.core.invoke('captura'), 1200); }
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
  if (nuevo !== estado) actividad();   // v1.13: tras un turno la esfera vuelve a 20 fps un rato
  estado = ESTADOS[nuevo] ? nuevo : 'error';
  if (estado === 'escuchando' && motivo === 'grabando' && !voz.enrolando()) grabando = true;
  if (estado !== 'escuchando') grabando = false;
  pintarEstado(); actualizarControles();
  nodo?.estadoGlobal(estado);   // v1.15: la onda de «Escúchalo» sigue a «hablando»
  // si el backend no manda turno.fin (versión antigua), no dejar el turno colgado
  clearTimeout(tInactivo);
  if (estado === 'inactivo' && turnoActivo) { const id = turnoActivo; tInactivo = setTimeout(() => { if (turnoActivo === id && estado === 'inactivo') { turnoActivo = null; const tr = turnos.get(id); if (tr) quitarAgente(tr); if (tr?.jarvis && !tr.completo && !tr.oraciones.some((x) => x) && !tr.conTarea) { tr.jarvis.remove(); tr.jarvis = null; } actualizarControles(); } }, 4000); }
}
function setConexion(c) {
  conectado = c;
  document.body.classList.toggle('sin-bus', !c);
  const conn = $('conn');
  conn.className = 'chip ' + (c ? (cfg.modo === 'bus' ? 'ok' : 'sim') : 'no');
  conn.querySelector('span').textContent = c ? (cfg.modo === 'bus' ? 'Conectado' : 'Simulado') : 'Sin conexión';
  $('pmodo').textContent = cfg.modo === 'bus' ? 'bus-v1' : 'modo simulado';
  if (!c) { grabando = false; turnoActivo = null; if (pendienteTexto) { pendienteTexto.el.remove(); pendienteTexto = null; } }
  if (c !== setConexion.ult) { setConexion.ult = c; voz.conexion(c); grafo.conexion(c); deleg.conexion(c); archivos.conexion(c); reunion.conexion(c);
    solicitudes.conexion(c); preguntas.conexion(c); estudio.conexion(c); artefactos.conexion(c); flujos.conexion(c); tareas.conexion(c); equipo.conexion(c);
    ejecutor.conexion(c); nodo.conexion(c); manos.conexion(c); medios.conexion(c); holo.conexion?.(c);
    control.conexion(c); encender.conexion(c);   // v1.17
    navegacion.conexion(c);   // v1.18
    escucha.conexion(c); }   // v1.19
  pintarEstado(); actualizarControles();
  if (c && cfg.autotest && !setConexion.auto) { setConexion.auto = true; setTimeout(autotest, 1500); }
}

// Solo pruebas (JARVIS_UI_AUTOTEST): pasos separados por «|»: texto a enviar (espera a que Jarvis esté libre),
// «!mic» (pulsa el micrófono), «!detener», «!esperar:<ms>», «!captura:<sufijo>» (JARVIS_UI_CAPTURA con sufijo).
// Mi voz: «!voz» (abre el panel), «!enrolar» (Grabar mi voz), «!frase» (micrófono del enrolamiento; espera si
// está analizando), «!activar:0|1», «!borrar» (pide confirmación), «!cerrarvoz», «!tecla:<key>» (keydown en el foco).
const pasos = cfg.autotest ? cfg.autotest.split('|') : [];
let sinBusPrueba = false;
const capturaPorPasos = pasos.some((p) => p.startsWith('!captura'));
async function autotest() {
  if (!pasos.length) return;
  const p = pasos[0];
  // v1.17: «!apagado:<acción>» (visible, sintetico, encender, encendiendo, conectado) corre aunque no haya bus; tras el primero, también
  // «!captura» y «!esperar» hasta «!apagado:conectado»
  if (p.startsWith('!apagado:')) {
    sinBusPrueba = p !== '!apagado:conectado';
    const ms = encender.prueba(p.slice(9));
    if (ms < 0) return setTimeout(autotest, 250);
    pasos.shift(); return setTimeout(autotest, ms);
  }
  if (!conectado && !(sinBusPrueba && (p.startsWith('!captura') || p.startsWith('!esperar:') || p.startsWith('!holo:')))) return setTimeout(autotest, 400);
  if (p.startsWith('!esperar:')) { pasos.shift(); return setTimeout(autotest, Number(p.slice(9)) || 0); }
  if (p.startsWith('!captura')) { pasos.shift(); await T.core.invoke('captura', {sufijo: p.split(':')[1] || null}); return setTimeout(autotest, 400); }
  if (p === '!voz') { pasos.shift(); voz.abrir(); return setTimeout(autotest, 300); }
  if (p === '!cerrarvoz') { pasos.shift(); await voz.cerrar(); return setTimeout(autotest, 300); }
  if (p === '!enrolar') { pasos.shift(); await voz.iniciarEnrolamiento(); return setTimeout(autotest, 300); }
  if (p === '!frase') { if (voz.analizando()) return setTimeout(autotest, 200); pasos.shift(); await voz.alternarFrase(); return setTimeout(autotest, 150); }
  if (p.startsWith('!activar:')) { pasos.shift(); await voz.activar(p.endsWith('1')); return setTimeout(autotest, 300); }
  if (p === '!borrar') { pasos.shift(); voz.pedirBorrar(); return setTimeout(autotest, 300); }
  if (p.startsWith('!tecla:')) {   // tecla sobre el elemento con foco (p. ej. «!tecla:Escape»)
    pasos.shift();
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', {key: p.slice(7), bubbles: true, cancelable: true}));
    if (cfg.debug) T.core.invoke('log_ui', {linea: `tecla ${p.slice(7)} → panel Mi voz ${voz.abierto() ? 'abierto' : 'cerrado'}, foco en #${document.activeElement?.id || '-'}`});
    return setTimeout(autotest, 300);
  }
  // v1.2: «!tip:<id>» fija el detalle de un nodo del grafo, «!soltar» lo cierra, «!grafo» lo vuelve a pedir,
  // «!libre» espera a que Jarvis termine el turno, «!lector» abre la última respuesta en grande, «!cerrarlector»
  if (p.startsWith('!tip:')) { if (!grafo.n()) return setTimeout(autotest, 300); pasos.shift(); grafo.fijar(p.slice(5)); return setTimeout(autotest, 300); }
  if (p === '!soltar') { pasos.shift(); grafo.soltar(); return setTimeout(autotest, 200); }
  if (p === '!grafo') { pasos.shift(); grafo.recargar(); return setTimeout(autotest, 500); }
  if (p === '!libre') { if (ocupado() || grabando || enviando || turnoActivo) return setTimeout(autotest, 300); pasos.shift(); return setTimeout(autotest, 200); }
  if (p === '!lector') { pasos.shift(); const ult = [...turnos.values()].reverse().find((x) => x.completo); if (ult) abrirLector(ult); return setTimeout(autotest, 300); }
  if (p === '!cerrarlector') { pasos.shift(); cerrarLector(); return setTimeout(autotest, 200); }
  // v1.4: «!deleg:<acción>[:arg]» (solicitud, editar, escribir:<texto>, listo, existente, nuevo, filtro:<t>, repo:<n>, permisos,
  // ver, confirmar, cancelar, caducada, progreso[:n], detener, detener-si, fin, resultado, cerrartira); «!desarrollo» / «!cerrardesarrollo»
  if (p.startsWith('!deleg:')) {
    const [, accion, ...resto] = p.split(':');
    const ms = deleg.prueba(accion, resto.join(':'));
    if (ms < 0) return setTimeout(autotest, 250);
    pasos.shift(); return setTimeout(autotest, ms);
  }
  // v1.7: «!arch:<acción>» (solicitud, ver, sintetico, confirmar, cancelar, caducada, fin, resultado)
  if (p.startsWith('!arch:')) {
    const ms = archivos.prueba(p.slice(6));
    if (ms < 0) return setTimeout(autotest, 250);
    pasos.shift(); return setTimeout(autotest, ms);
  }
  // v1.8: «!reu:<acción>[:arg]» (abrir, titulo:<t>, iniciar, activa, segs:N, consejos:N, notas, arriba, abajo, hecho[:tipo],
  // pestanas:0|1, pestana:trans|notas|cons, consent, descartar, pedirnotas, terminar, acta)
  if (p.startsWith('!reu:')) {
    const [, accion, ...resto] = p.split(':');
    const ms = reunion.prueba(accion, resto.join(':'));
    if (ms < 0) return setTimeout(autotest, 250);
    pasos.shift(); return setTimeout(autotest, ms);
  }
  // v1.9: «!art:<acción>[:arg]» (listo, ver, abrir[:id], codigo, cerrar, panel, cerrarpanel, n:N), «!preg:<acción>[:arg]» (pregunta,
  // opcion:i, enviar, libre:<t>, escribir:<t>, respondida, sintetico), «!sis:<acción>» (solicitud, sintetico, confirmar, cancelar, fin, ver),
  // «!est:<acción>» (solicitud, confirmar, cancelar, progreso, mitad, pausado, pausar, reanudar, detener, detener-si, fin),
  // «!aten» (espera a que se haya atendido un atencion.requerida), «!foco» (pide traer la ventana al frente)
  // v1.10: «!flu:<acción>[:arg]» (panel, cerrarpanel, lista, ver:i, borrar:i, borrar-si, ejecutar:i, borrador, verborrador, editar[:t],
  // confirmarpaso:i, sintetico, guardar, descartar, guardado, progreso, paso:n, esperando, detener, detener-si, fin); «!est:» suma
  // carpetas, marcar:i, todas, ninguna, abrirexcl, ver, bloqueada
  // v1.12: «!tar:<acción>[:arg]» (panel, cerrarpanel, curso[:n], cola, herramienta[:h], fase:f, habla:id, sintesis, fin[:resultado], nfin:n, cancelar[:i],
  // cancelar-no, cancelar-si, ver[:i], verburbuja, burbuja); «!pedido» abre el panel que haya pedido la extensión (pedido_panel)
  if (p === '!pedido') { pasos.shift(); await pedidoPanel(); return setTimeout(autotest, 600); }
  // v1.13: «!equ:<acción>[:arg]» (panel, cerrarpanel, cargado[:n], estado:id,est, preguntar:id, mesa, elegir:id, pedido:<t>, convocar,
  // escribir:<t>, ac[:n], tecla:<key>, caja:<t>, vaciar)
  // v1.16: «!med:<acción>[:arg]» (galería, ver medios.js) y «!holo:<acción>[:arg]» (pantalla flotante, ver holoctl.js)
  // v1.14: «!eje:<acción>[:arg]» (solicitud, nsol:n, foco, ver, fondo, permitir, rechazar, intro, sintetico, copiar, caducada, plegada, panel,
  // cerrarpanel, procesos:n, url, estado:i,e, consola:i, lineas:n, subir, detener:i, abrir:i, accion:n)
  // v1.15: «!nodo:<acción>[:arg]» (abrir:<id>|tipo=<t>, cargado, accion:narrar|preguntar|abrir|continuar, rel[:i], scroll[:fin|px],
  // voz:<fase>, esc, fuera, cerrado); «!man:<acción>[:arg]» (clic, estado:na|off|on|pausa, aviso:0|1, ok, olvidar)
  // v1.19: «!esc:<acción>[:arg]» (escucha.js: switch, oculto, estado:na|off|on|pausa, clic, title, tarjetas:n, grupos:n, abrir[:i], pista, mas,
  // info); las tareas de escucha usan «!tar:etapa[:n]»
  // cabecera: «!barra:<acción>[:arg]» (barra.js: abrir, cerrar, mas:N espera N paneles en «Más», en:<id>,barra|mas, info)
  // v1.18: «!nav:<acción>[:arg]» (navegacion.js: indicador[:n], clic, cerrar, n:N, nmin:N, buscar:<t>, vaciar, perfil:<p>, dia:<d>, tema:<t>,
  // olvidar[:i], olvidardom[:i], todo, si, no, abrir[:i], modo:<perfil>,<modo>, nueva, fila[:i], info); en tareas.js «!tar:etapa|pausar|
  // pausada|informe|informeburbuja|avance» y en nodo.js «!nodo:pagina|informe»
  // v1.17: «!pc:<acción>[:arg]» (control.js: activo:1|0, que:pc|chrome, paso:n, parar, detenido); «!inst:ocultar» oculta esta ventana
  // (solo pruebas) e «!inst:visible:0|1» espera a que esté oculta / visible (la segunda instancia la vuelve a mostrar)
  if (p === '!inst:ocultar') { pasos.shift(); try { await T.core.invoke('prueba_ocultar'); logUi && logUi('instancia: ventana principal oculta (prueba)'); } catch (e) { logUi && logUi(`prueba_ocultar error ${e}`); } return setTimeout(autotest, 800); }
  if (p.startsWith('!inst:visible:')) {
    const quiero = p.endsWith(':1'), vis = await ventanaTauri.isVisible().catch(() => null);
    if (vis !== quiero) return setTimeout(autotest, 300);
    pasos.shift(); logUi && logUi(`instancia: ventana principal visible=${vis}`); return setTimeout(autotest, 300);
  }
  for (const [pre, mod] of [['!pc:', control], ['!art:', artefactos], ['!preg:', preguntas], ['!sis:', sistema], ['!est:', estudio], ['!flu:', flujos], ['!tar:', tareas], ['!equ:', equipo], ['!eje:', ejecutor],
    ['!nodo:', nodo], ['!man:', manos], ['!med:', medios], ['!holo:', holo], ['!nav:', navegacion], ['!esc:', escucha], ['!barra:', barra]]) {
    if (!p.startsWith(pre)) continue;
    const [accion, ...resto] = p.slice(pre.length).split(':');
    const ms = mod.prueba(accion, resto.join(':'));
    if (ms < 0) return setTimeout(autotest, 250);
    pasos.shift(); return setTimeout(autotest, ms);
  }
  // v1.11: «!pal:<acción>[:arg]» (grabar, mic, rep[:ms], listo, paso:n, tipo:positivo|negativo, grabado, entrenar, entrenando[:p],
  // resultado, activar[:0], perfil, borrar, borrar-sintetico, borrar-si, cancelar, scroll[:fin|px]) en el panel «Mi voz»
  if (p.startsWith('!pal:')) {
    const [accion, ...resto] = p.slice(5).split(':');
    const ms = voz.palabra.prueba(accion, resto.join(':'));
    if (ms < 0) return setTimeout(autotest, 250);
    pasos.shift(); return setTimeout(autotest, ms);
  }
  // v1.13: «!ventana:sinfoco|foco» simula perder / recuperar el foco (el shell headless no tiene teclado: no hay eventos de foco)
  if (p.startsWith('!ventana:')) { pasos.shift(); setFoco(p.endsWith(':foco')); logUi && logUi(`ventana ${p.slice(9)} (simulado)`); return setTimeout(autotest, 300); }
  if (p === '!aten') { if (!atencionAtendida) return setTimeout(autotest, 250); pasos.shift(); return setTimeout(autotest, 300); }
  if (p === '!desarrollo') { pasos.shift(); deleg.abrir(); return setTimeout(autotest, 600); }
  if (p === '!cerrardesarrollo') { pasos.shift(); deleg.cerrar(); return setTimeout(autotest, 200); }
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
  const enr = voz.enrolando();
  $('mic').disabled = !conectado || (oc && !grabando) || enr;
  $('txt').disabled = !conectado;
  $('txt').placeholder = conectado ? 'Escribe a Jarvis…' : 'Esperando a Jarvis…';
  $('send').disabled = !conectado || oc || grabando || enviando || enr || !norm($('txt').value);
  $('stop').hidden = !(conectado && oc);
  $('send').hidden = (conectado && oc) || grabando;
  voz.repintar();
}
const ERRORES = {ocupado: 'Jarvis está ocupado; espera a que termine o pulsa Detener.', invalido: 'El mensaje está vacío o supera los 2000 caracteres.',
  desconectado: 'Jarvis no está en ejecución.', timeout: 'Jarvis no respondió a tiempo.', desconocido: 'Esta versión de Jarvis no admite esa acción.'};
function errorLegible(e) { const s = String(e); const cod = s.split(':')[0].trim(); return ERRORES[cod] || s; }
async function cmd(nombre, datos = {}) { if (!T) throw 'desconectado: sin Tauri'; return T.core.invoke('enviar_cmd', {nombre, datos}); }
const voz = iniciarVoz({cmd, errorLegible, ocupado: () => !conectado || ocupado() || grabando, alCambiar: () => actualizarControles(), debug: cfg.debug,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null});
// v1.15: panel del centro del grafo (detalle del nodo); el grafo le pasa los clics en los nodos
nodo = iniciarNodo({escena, grafo: () => grafo, cmd, errorLegible: (e) => errorLegible(e), txt: $('txt'), autoAltura: () => autoAltura(), rm: RM, prueba: !!cfg.autotest,
  tiraMedios: (contenedor, ids) => medios.tira(contenedor, ids),   // v1.16 (medios se crea más abajo; solo se usa al abrir un nodo)
  limDer: () => $('panel').getBoundingClientRect().left || innerWidth,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null,
  decir: (t) => { if (!conectado || ocupado() || grabando || enviando) { aviso('Jarvis está ocupado; prueba en un momento.'); return false; } $('txt').value = t; autoAltura(); enviarTexto(); return true; },
  // v1.18 (F): el nodo `tarea` de un análisis abre su informe (artefacto v1.9)
  verInforme: (id) => artefactos.ver(id), informeDeTarea: (k) => tareas?.informe(k) || null});
const manos = iniciarManos({cmd, errorLegible: (e) => errorLegible(e), aviso: (t, c) => aviso(t, c), prueba: !!cfg.autotest,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null});
grafo = iniciarGrafo({escena, cmd, panel: $('panel'), debug: cfg.debug, centro: nodo,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null, obstaculos: () => [...(deleg?.obstaculos() || []), ...(reunion?.obstaculos() || []), ...(estudio?.obstaculos() || []), ...(flujos?.obstaculos() || [])]});
deleg = iniciarDeleg({cmd, errorLegible, agregar, logEl: log, debug: cfg.debug, prueba: !!cfg.autotest,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null,
  alCambiarTira: () => requestAnimationFrame(() => escena.encuadre())});
archivos = iniciarArchivos({cmd, errorLegible, agregar, logEl: log, prueba: !!cfg.autotest,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null});
reunion = iniciarReunion({cmd, errorLegible, agregar, logEl: log, aviso, rm: RM, prueba: !!cfg.autotest,
  log: cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null,
  alCambiar: () => requestAnimationFrame(() => escena.encuadre())});
new ResizeObserver(() => escena.encuadre()).observe($('reunion'));
// v1.9
const logUi = cfg.debug ? (l) => T.core.invoke('log_ui', {linea: l}) : null;
const solicitudes = iniciarSolicitudes({cmd, errorLegible, log: logUi});
const artefactos = iniciarArtefactos({cmd, errorLegible, agregar, logEl: log, log: logUi, prueba: !!cfg.autotest});
// la pregunta va justo debajo de la burbuja de Jarvis de su turno
function insertarTras(turnoId, el) {
  const j = turnos.get(turnoId)?.jarvis;
  if (!j || !j.isConnected) return agregar(el);
  $('vacio')?.remove(); j.after(el); alFondo(true); return el;
}
const preguntas = iniciarPreguntas({cmd, errorLegible, agregar, insertarTras, log: logUi, prueba: !!cfg.autotest});
const sistema = iniciarSistema({solicitudes, agregar, logEl: log, log: logUi, prueba: !!cfg.autotest});
estudio = iniciarEstudio({cmd, errorLegible, solicitudes, agregar, logEl: log, log: logUi, prueba: !!cfg.autotest,
  alCambiar: () => grafo?.colocar()});
// v1.10: flujos de trabajo (borrar se confirma en una tarjeta de solicitud.js; «Nuevo flujo» y, solo si el backend no tiene
// flujo.ejecutar, «Ejecutar» se le piden a Jarvis por texto)
flujos = iniciarFlujos({cmd, errorLegible, agregar, solicitudes, logEl: log, log: logUi, prueba: !!cfg.autotest, alCambiar: () => grafo?.colocar(),
  decir: (t) => { if (!conectado || ocupado() || grabando || enviando) { aviso('Jarvis está ocupado; prueba en un momento.'); return; } $('txt').value = t; autoAltura(); enviarTexto(); }});

// ---------- v1.12: tareas en segundo plano ----------
// Burbuja de Jarvis donde se pinta una tarea: la de su turno (`turno_id`, aditivo); sin él, el último turno de la vía
// tarea_agente/recordar de los últimos 60 s que aún no tenga tarea, o el turno en curso. `soloSiExiste`: no crear burbujas
// (al recuperar tareas con tarea.listar). null → tareas.js pinta una burbuja propia.
function burbujaPara(turnoId, _tareaId, soloSiExiste = false) {
  let id = turnoId || null, tr = id ? turnos.get(id) : null;
  if (!id) {
    const ahora = performance.now();
    const cands = [...turnos.entries()].reverse().filter(([, x]) => !x.oculto && !x.rechazado && ahora - (x.t0 || 0) < 60000 && !(x.jarvis && tareas.tieneTarea(x.jarvis)));
    const par = cands.find(([, x]) => ['tarea_agente', 'recordar', 'consultar_especialista', 'mesa_especialistas', 'escucha_analizar'].includes(infoVia(x.via).clave)) || cands.find(([k]) => k === turnoActivo);
    if (par) [id, tr] = par;
  }
  if (!tr || tr.rechazado || tr.oculto || (soloSiExiste && !tr.jarvis)) return null;
  tr.conTarea = true;
  const el = jarvisDe(tr); el.dataset.turno = id;
  return el;
}
let equipo = null;   // v1.13 (se crea justo después: necesita el título de las tareas)
const tareas = iniciarTareas({cmd, errorLegible, agregar, burbujaPara, log: logUi, prueba: !!cfg.autotest,
  verTexto: (texto, titulo) => abrirLector({completo: texto, titulo}),
  verInforme: (id) => artefactos.ver(id),   // v1.18 (F): el informe del análisis
  especialista: (id) => equipo?.info(id), alEquipo: (d) => equipo?.tarea(d)});
// ---------- v1.13: equipo de especialistas ----------
equipo = iniciarEquipo({cmd, errorLegible, txt: $('txt'), autoAltura, tituloTarea: (id) => tareas.titulo(id), log: logUi, prueba: !!cfg.autotest,
  alCargar: () => tareas.repintar(),
  // la mesa se pide por texto (como si el usuario la escribiera); lo que hubiera en la caja se conserva
  enviar: (t) => {
    if (!conectado || ocupado() || grabando || enviando) return false;
    const antes = $('txt').value; $('txt').value = t; autoAltura(); enviarTexto();
    if (antes.trim()) { $('txt').value = antes; autoAltura(); }
    return true;
  }});
// ---------- v1.14: ejecutor (comandos peligrosos con confirmación, procesos y acciones libres) ----------
const ejecutor = iniciarEjecutor({cmd, errorLegible, solicitudes, agregar, logEl: log, txt: $('txt'), especialista: (id) => equipo?.info(id),
  log: logUi, prueba: !!cfg.autotest});
// ---------- v1.17: «Jarvis está usando tu PC / tu Chrome» y «Volver a encender Jarvis» ----------
const control = iniciarControl({cmd, errorLegible, log: logUi, prueba: !!cfg.autotest});
const encender = iniciarEncender({T, log: logUi, prueba: !!cfg.autotest,
  alVolver: (lanzado) => aviso(lanzado ? 'Jarvis está de vuelta.' : 'Jarvis se conectó de nuevo.', 'info')});
// ---------- v1.16: galería multimedia y pantalla flotante ----------
const medios = iniciarMedios({cmd, errorLegible, rm: RM, log: logUi, prueba: !!cfg.autotest,
  alCambiar: (abierta) => { if (abierta && grafo.fijado()) grafo.soltar(); if (abierta && navegacion?.abierto()) navegacion.cerrar(); document.body.classList.toggle('medios-abierto', abierta); }});
// ---------- v1.18: Jarvis conoce lo que navegas (indicador de la cabecera y sección «Navegación») ----------
const navegacion = iniciarNavegacion({cmd, errorLegible, log: logUi, prueba: !!cfg.autotest,
  decir: (t) => { if (!conectado || ocupado() || grabando || enviando) { aviso('Jarvis está ocupado; prueba en un momento.'); return false; } $('txt').value = t; autoAltura(); enviarTexto(); return true; },
  alCambiar: (abierta) => { if (abierta && grafo.fijado()) grafo.soltar(); if (abierta && medios.abierto()) medios.cerrar(); document.body.classList.toggle('nav-abierta', abierta); }});
// ---------- v1.19: escucha lo que suena (interruptor «Escucha» y tarjetas en la conversación) ----------
const escucha = iniciarEscucha({cmd, errorLegible, log: logUi, prueba: !!cfg.autotest, rm: RM, agregar, logEl: log,
  aviso: (t, c) => aviso(t, c),
  decir: (t) => { if (!conectado || ocupado() || grabando || enviando) { aviso('Jarvis está ocupado; prueba en un momento.'); return false; } $('txt').value = t; autoAltura(); enviarTexto(); return true; }});
const holo = T ? iniciarHoloCtl({T, cmd, log: logUi, prueba: !!cfg.autotest, medios, atencion: (d) => atencion(d), encender: () => encender.resaltar()})
  : {evento() {}, conexion() {}, prueba: null};
// ---------- cabecera: qué paneles caben y cuáles van a «Más» (recalcula sola con el ancho y con el estado de cada chip) ----------
const barra = iniciarBarra({rm: RM, log: logUi}) || {prueba: () => 100, abierto: () => false};
// La extensión GNOME pide abrir el panel de tareas (clic en la fila de tarea o en el aviso del widget): al arrancar y al ganar el foco
async function pedidoPanel() {
  if (!T) return;
  try { const p = await T.core.invoke('pedido_panel'); if (p === 'tareas') { logUi && logUi('pedido_panel → panel de tareas'); tareas.abrir(); } }
  catch (e) { logUi && logUi(`pedido_panel error ${e}`); }
}
addEventListener('focus', pedidoPanel);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pedidoPanel(); });

// ---------- v1.9: atención inmediata ----------
// `atencion.requerida {tipo, ref_id, titulo}` → la ventana se trae al frente (des-minimizar, mostrar, foco y, si el compositor
// niega el foco, aviso de atención del sistema), y la tarjeta de esa solicitud se desplaza a la vista y se resalta. Si la
// tarjeta aún no ha llegado (el aviso puede adelantarse a la solicitud) se reintenta durante 6 s.
let atencionAtendida = false;
const claseAtencion = (t) => { const s = String(t || ''); return s === 'turno.pregunta' || s === 'pregunta' ? 'pregunta' : s.split('.')[0]; };
function tarjetaDe(clase, ref) {
  const m = {delegacion: deleg, archivos, sistema, estudio, pregunta: preguntas, flujo: flujos, tarea: tareas, ejecutor}[clase];
  return m?.tarjeta?.(ref) || [deleg, archivos, sistema, estudio, preguntas, flujos, tareas, ejecutor].map((x) => x.tarjeta?.(ref)).find(Boolean) || null;
}
function resaltar(el) {
  // los paneles modales no deben tapar lo que se pide
  if (artefactos.abierto()) artefactos.cerrar();
  if (!$('lector').hidden) cerrarLector();
  if (deleg.abierto()) deleg.cerrar();
  if (flujos.abierto()) flujos.cerrar();
  if (tareas.abierto()) tareas.cerrar();
  if (equipo.abierto()) equipo.cerrar(false);
  if (ejecutor.abierto()) ejecutor.cerrar();
  if (medios.abierto()) medios.cerrar();   // v1.16
  if (navegacion.abierto()) navegacion.cerrar();   // v1.18
  el.classList.remove('atencion-resalte'); void el.offsetWidth;
  el.classList.add('atencion-resalte');
  log.style.scrollBehavior = RM ? 'auto' : 'smooth';
  log.scrollTop = Math.max(0, el.offsetTop - log.offsetTop - 12);
  setTimeout(() => { log.style.scrollBehavior = ''; }, 600);
  setTimeout(() => el.classList.remove('atencion-resalte'), 3600);
  // el título (nunca el botón de confirmar); v1.14: si la tarjeta marca un foco por defecto seguro («Rechazar»), ese
  (el.querySelector('[data-foco-def]:not(:disabled)') || el.querySelector('.dc-t'))?.focus({preventScroll: true});
}
async function atencion(d) {
  const clase = claseAtencion(d.tipo);
  try { const r = await T.core.invoke('traer_al_frente'); logUi && logUi(`atencion.requerida ${clase} ${d.ref_id} → al frente (foco=${r.foco})`); }
  catch (e) { logUi && logUi(`atencion.requerida traer_al_frente error ${e}`); }
  const t0 = performance.now();
  (function buscar() {
    const el = tarjetaDe(clase, d.ref_id);
    if (el) { resaltar(el); atencionAtendida = true; logUi && logUi(`atencion ${d.ref_id} tarjeta resaltada`); return; }
    if (performance.now() - t0 < 6000) setTimeout(buscar, 200);
    else logUi && logUi(`atencion ${d.ref_id} sin tarjeta`);
  })();
}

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
  if (!conectado || (ocupado() && !grabando) || voz.enrolando()) return;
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
  if (voz.abierto()) return;   // el panel Mi voz gestiona su teclado (Esc cierra, Ctrl+Espacio graba la frase)
  if (deleg.abierto()) return; // el panel Desarrollo gestiona su teclado (Esc cierra, Tab no sale)
  if (reunion.popAbierto()) return; // el popover de la reunión gestiona su teclado (Esc cierra)
  if (artefactos.abierto()) return; // v1.9: el visor y el panel de artefactos gestionan su teclado (Esc cierra, Tab no sale)
  if (flujos.abierto()) return;     // v1.10: el panel de flujos gestiona su teclado
  if (tareas.abierto()) return;     // v1.12: el panel de tareas gestiona su teclado
  if (equipo.abierto()) return;     // v1.13: el panel Equipo gestiona su teclado
  if (ejecutor.abierto()) return;   // v1.14: el panel Procesos gestiona su teclado
  if (manos.avisoAbierto()) return; // v1.15: el aviso de manos libres gestiona su teclado (Esc cierra)
  if (medios.abierto()) return;     // v1.16: la galería y su visor gestionan su teclado (flechas, Intro, Esc)
  if (navegacion.abierto()) return; // v1.18: la sección Navegación gestiona su teclado («/», Esc, Tab)
  if (!$('lector').hidden) {   // lector: Esc cierra, Tab no sale del diálogo
    if (e.key === 'Escape') { e.preventDefault(); cerrarLector(); }
    else if (e.key === 'Tab') {
      const f = [...$('lector').querySelectorAll('button, pre[tabindex]')].filter((x) => x.offsetParent);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
    return;
  }
  if (e.key === 'Escape' && grafo.fijado()) { e.preventDefault(); grafo.soltar(); return; }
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
    else if (n.startsWith('enrolamiento.') || n.startsWith('palabra.')) voz.evento(n, d);   // v1.11: palabra.* en «Mi voz»
    else if (n.startsWith('memoria.nodo.')) nodo.evento(n, d);   // v1.15: memoria.nodo.narracion
    else if (n.startsWith('memoria.')) grafo.evento(n, d);
    else if (n.startsWith('conversacion.')) manos.evento(n, d);   // v1.15: conversacion.continua.estado
    else if (n.startsWith('delegacion.')) deleg.evento(n, d);
    else if (n.startsWith('archivos.')) archivos.evento(n, d);
    else if (n.startsWith('reunion.')) reunion.evento(n, d);
    else if (n.startsWith('artefacto.')) artefactos.evento(n, d);
    else if (n === 'atencion.requerida') atencion(d);
    else if (n === 'atencion.resuelta') { flujos.resuelta(d.ref_id); ejecutor.resuelta(d.ref_id); control.resuelta(d.ref_id); }   // v1.10 flujos; v1.14 la tarjeta del ejecutor se pliega
    else if (n.startsWith('sistema.')) sistema.evento(n, d);
    else if (n.startsWith('estudio.')) estudio.evento(n, d);
    else if (n.startsWith('flujo.')) flujos.evento(n, d);
    else if (n.startsWith('tarea.')) tareas.evento(n, d);   // v1.12
    else if (n.startsWith('ejecutor.')) { ejecutor.evento(n, d); control.evento(n, d); }   // v1.14; v1.17 «usando tu PC»
    // v1.16: galería (medios.*) y pantalla flotante (holo.*, modo continuo de v1.15)
    if (n.startsWith('medios.')) medios.evento(n, d);
    if (n.startsWith('navegacion.')) navegacion.evento(n, d);   // v1.18
    if (n.startsWith('escucha.')) escucha.evento(n, d);   // v1.19 (solo eventos: escucha.ptt / escucha.oneshot son comandos)
    if (n.startsWith('holo.') || n.startsWith('turno.') || n === 'conversacion.continua.estado' || n === 'medios.mostrar') holo.evento(n, d);
  });
  // v1.17: otra instancia de la app pidió mostrarse (relanzar desde el menú): esta ventana ya está al frente
  await T.event.listen('instancia', ({payload}) => { logUi && logUi(`instancia: mostrar (${payload?.motivo || '-'})`); pedidoPanel(); });
  setConexion(await T.core.invoke('estado_conexion'));
  pedidoPanel();
} else setConexion(false);
pintarEstado(); actualizarControles();
$('txt').focus();
if (cfg.captura && cfg.captura_ms) setTimeout(() => T.core.invoke('captura'), cfg.captura_ms);

// ---------- depuración (JARVIS_UI_DEBUG=1): fps y latencia envolvente→píxel ----------
var nf = 0, tf = performance.now();   // var: el primer cuadro puede llegar antes de evaluar esta línea (await arriba)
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
