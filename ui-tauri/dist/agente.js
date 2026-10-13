// Textos de la línea de progreso del agente (`turno.agente`) y de la marca de visión (`turno.vision`).
// v1.2: herramientas de Hermes (web, memory, skills…). v1.6: «¿qué estoy viendo?» (captura_pantalla, leer_ventana).
// v1.7: archivos (read_file, write_file, patch, search_files) y navegador (browser_*) de Hermes.
// Sin DOM: lo prueba `node tests/agente.test.mjs`.

/** Texto de la línea de progreso por herramienta (nombre de la tool de Hermes o de Jarvis). */
export const HERRAMIENTAS = {
  web: 'Buscando en la web…', search: 'Buscando en la web…', web_search: 'Buscando en la web…', web_extract: 'Leyendo una página web…',
  memory: 'Guardando en la memoria…', skills: 'Consultando sus skills…', skill_view: 'Consultando sus skills…', skills_list: 'Consultando sus skills…',
  session_search: 'Revisando conversaciones anteriores…', todo: 'Organizando la tarea…', vision: 'Analizando la imagen…', vision_analyze: 'Analizando la imagen…',
  // v1.6 — visión a pedido
  captura_pantalla: 'Capturando tu pantalla…', leer_ventana: 'Leyendo la ventana activa…',
  // v1.7 — archivos
  read_file: 'Leyendo archivo…', write_file: 'Escribiendo archivo…', patch: 'Editando archivo…', search_files: 'Buscando archivos…',
  // v1.7 — navegador (Chromium de Hermes, no el del usuario)
  browser_navigate: 'Navegando…', browser_snapshot: 'Leyendo la página…', browser_click: 'Haciendo clic en la página…',
  browser_type: 'Escribiendo en la página…', browser_scroll: 'Desplazándose por la página…', browser_back: 'Volviendo a la página anterior…',
  browser_press: 'Pulsando una tecla en la página…', browser_get_images: 'Revisando las imágenes de la página…',
  browser_vision: 'Mirando la página…', browser_console: 'Revisando la consola de la página…', browser_close: 'Cerrando el navegador…',
};
/** Etiqueta corta de la herramienta (chip junto al texto): «archivo · leer», «navegador · abrir»… */
export const ETIQUETAS = {
  captura_pantalla: 'pantalla', leer_ventana: 'ventana',
  read_file: 'leer', write_file: 'escribir', patch: 'editar', search_files: 'buscar',
  browser_navigate: 'abrir', browser_snapshot: 'leer', browser_click: 'clic', browser_type: 'escribir', browser_scroll: 'desplazar',
  browser_back: 'atrás', browser_press: 'tecla', browser_get_images: 'imágenes', browser_vision: 'mirar', browser_console: 'consola', browser_close: 'cerrar',
};
/** Familia de la herramienta: color e icono del chip. */
export function familia(h) {
  const n = nombreBase(h);
  if (n === 'captura_pantalla' || n === 'leer_ventana') return 'vision';
  if (['read_file', 'write_file', 'patch', 'search_files'].includes(n)) return 'archivo';
  if (n.startsWith('browser_')) return 'navegador';
  return 'otra';
}
/** Inicio de la línea según la vía (antes de que llegue la primera herramienta). */
export const INICIO_VIA = {buscar_web: 'Buscando en la web…', recordar: 'Guardando en la memoria…', tarea_agente: 'Trabajando en la tarea…',
  ver_pantalla: 'Mirando tu pantalla…', eliminar_archivos: 'Preparando lo que hay que eliminar…'};
/** `detalle` de Hermes / Jarvis → texto legible (nunca vienen argumentos: solo estado o motivo). */
const DETALLES = {running: 'en curso', started: 'en curso', completed: 'hecho', ok: 'hecho', error: 'falló', failed: 'falló',
  denegado: 'permiso denegado', tiempo_agotado: 'se agotó el tiempo', no_disponible: 'no disponible', cancelado: 'cancelado',
  omitido_secreto: 'omitido: parecía contener datos sensibles', no_guardado: 'no se guardó'};

/** `file.read_file`, `browser:navigate`… → `read_file` / `browser_navigate` (Hermes puede prefijar el conjunto). */
export function nombreBase(h) {
  let s = String(h || '').trim();
  if (/^browser[.:]/.test(s)) s = 'browser_' + s.slice(8);
  const i = Math.max(s.lastIndexOf('.'), s.lastIndexOf(':'), s.lastIndexOf('/'));
  return (i >= 0 ? s.slice(i + 1) : s).toLowerCase();
}
export function textoHerramienta(h) {
  const n = nombreBase(h);
  if (HERRAMIENTAS[n]) return HERRAMIENTAS[n];
  if (n.startsWith('browser_')) return 'Usando el navegador…';
  if (n.startsWith('memory')) return HERRAMIENTAS.memory;
  return n ? `Usando «${n.replace(/_/g, ' ')}»…` : 'Trabajando…';
}
export function etiquetaHerramienta(h) {
  const n = nombreBase(h), f = familia(n);
  const e = ETIQUETAS[n] || (n.startsWith('browser_') ? n.slice(8).replace(/_/g, ' ') : n.replace(/_/g, ' '));
  return f === 'archivo' ? `archivo · ${e}` : f === 'navegador' ? `navegador · ${e}` : e;
}
/** Estado de una herramienta según su `detalle`: `curso` | `ok` | `mal` | `nada` (detalle libre). */
export function estadoDetalle(d) {
  const s = String(d || '').trim().toLowerCase();
  if (!s) return 'nada';
  if (s === 'running' || s === 'started') return 'curso';
  if (s === 'completed' || s === 'ok') return 'ok';
  if (['error', 'failed', 'denegado', 'tiempo_agotado', 'no_disponible', 'omitido_secreto', 'cancelado', 'no_guardado'].includes(s)) return 'mal';
  return 'nada';
}
export function detalleLegible(d) {
  const s = String(d ?? '').trim();
  return DETALLES[s.toLowerCase()] ?? s;
}

/**
 * Marca de `turno.vision`: qué vio Jarvis (sin la imagen ni el texto). → {texto, titulo, soloTexto}
 * portal: «Vio tu pantalla · Firefox · github.com · 1568×441»; atspi: «Leyó la ventana · Firefox · solo texto».
 */
export function marcaVision(d) {
  if (!d) return null;
  const soloTexto = d.fuente === 'atspi' || !(Number(d.ancho) > 0 && Number(d.alto) > 0);
  const partes = [soloTexto ? 'Leyó la ventana' : 'Vio tu pantalla'];
  const app = String(d.app || '').trim();
  const host = String(d.url_host || '').trim();
  if (app) partes.push(app.length > 40 ? app.slice(0, 39) + '…' : app);
  if (host) partes.push(host.length > 60 ? host.slice(0, 59) + '…' : host);
  partes.push(soloTexto ? 'solo texto' : `${Math.round(d.ancho)}×${Math.round(d.alto)}`);
  const titulo = soloTexto
    ? 'Jarvis no pudo capturar la pantalla y respondió con el texto visible de la ventana activa. No se guarda nada.'
    : 'Jarvis capturó tu pantalla solo para esta pregunta. La imagen no se guarda ni sale de tu PC.';
  return {texto: partes.join(' · '), titulo, soloTexto};
}
