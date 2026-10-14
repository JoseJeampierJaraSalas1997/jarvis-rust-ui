// v1.16 — lógica pura de la galería multimedia y de la pantalla flotante (sin DOM ni Tauri: la prueban tests/v116.test.mjs).

export const TIPOS = {
  imagen: {etq: 'Imagen', plural: 'Imágenes'},
  video: {etq: 'Video', plural: 'Videos'},
  captura: {etq: 'Captura', plural: 'Capturas'},
  web: {etq: 'Web', plural: 'Web'},
};
export const ORIGENES = {
  vision: 'Tu pantalla', archivo: 'Archivo', busqueda: 'Búsqueda web', navegador: 'Navegador',
  artefacto: 'Artefacto', conversacion: 'Conversación',
};
export const FECHAS = {todo: 'Cualquier fecha', hoy: 'Hoy', ayer: 'Ayer', semana: 'Últimos 7 días', mes: 'Últimos 30 días'};
/** Atenuar la pantalla flotante tras 20 s sin actividad (contrato §v1.16 B). */
export const ATENUAR_MS = 20000;

const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const inicioDia = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** ¿Pasa el medio los filtros? `f = {tipo, origen, fecha, texto}` ('' o 'todo' = sin filtro); `ahora` en ms. */
export function pasaFiltro(m, f = {}, ahora = Date.now()) {
  if (f.tipo && f.tipo !== 'todo' && m.tipo !== f.tipo) return false;
  if (f.origen && f.origen !== 'todo' && m.origen !== f.origen) return false;
  const t = (m.ts || 0) * 1000, hoy = inicioDia(ahora);
  switch (f.fecha || 'todo') {
    case 'hoy': if (t < hoy) return false; break;
    case 'ayer': if (t < hoy - 86400000 || t >= hoy) return false; break;
    case 'semana': if (t < ahora - 7 * 86400000) return false; break;
    case 'mes': if (t < ahora - 30 * 86400000) return false; break;
  }
  const q = sinTildes(f.texto).trim();
  if (q) {
    const pajar = sinTildes([m.titulo, m.nombre, m.url, ORIGENES[m.origen], TIPOS[m.tipo]?.etq].filter(Boolean).join(' '));
    if (!q.split(/\s+/).every((p) => pajar.includes(p))) return false;
  }
  return true;
}
/** Filtra y ordena (más nuevo primero). Con `ids` (medios.mostrar) se queda solo con esos, en ese orden. */
export function filtrar(medios, f = {}, ahora = Date.now(), ids = null) {
  if (ids) { const por = new Map(medios.map((m) => [m.medio_id, m])); return ids.map((i) => por.get(i)).filter(Boolean); }
  return medios.filter((m) => pasaFiltro(m, f, ahora)).sort((a, b) => (b.ts || 0) - (a.ts || 0));
}
/** Recuento por tipo (para los chips de filtro). */
export function contarTipos(medios) {
  const c = {todo: medios.length}; for (const k of Object.keys(TIPOS)) c[k] = 0;
  for (const m of medios) c[m.tipo] = (c[m.tipo] || 0) + 1;
  return c;
}
/** Orígenes presentes (para el selector), en el orden del contrato. */
export const origenesDe = (medios) => Object.keys(ORIGENES).filter((o) => medios.some((m) => m.origen === o));

/** «hoy 14:05», «ayer 09:12», «lun 13 oct», «13 oct 2025». */
export function fechaLegible(ts, ahora = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts * 1000), hoy = inicioDia(ahora);
  const hm = d.toLocaleTimeString('es-PE', {hour: '2-digit', minute: '2-digit', hour12: false});
  if (d.getTime() >= hoy) return `hoy ${hm}`;
  if (d.getTime() >= hoy - 86400000) return `ayer ${hm}`;
  const mismoAnio = d.getFullYear() === new Date(ahora).getFullYear();
  return d.toLocaleDateString('es-PE', mismoAnio ? {weekday: 'short', day: 'numeric', month: 'short'} : {day: 'numeric', month: 'short', year: 'numeric'}).replace(/\./g, '');
}

/**
 * Carrusel en arco: posición de la tarjeta `i` cuando la del centro es `c` (puede ser fraccionaria durante la animación).
 * Las tarjetas se reparten sobre un arco de radio `R` alrededor de la cámara; la del centro va delante y más grande; las lejanas se
 * desvanecen. Devuelve {x, y, z, rotY, escala, opacidad, visible}.
 */
export function posArco(i, c, {R = 7.5, paso = 0.36, visibles = 4.6} = {}) {
  const k = i - c, ang = k * paso, a = Math.abs(k);
  const x = Math.sin(ang) * R, z = (Math.cos(ang) - 1) * R;
  const escala = 1 - Math.min(a, 3) * 0.08;
  const opacidad = a <= visibles - 1 ? 1 - a * 0.12 : Math.max(0, (visibles - a) * 0.5);
  return {x, y: -a * 0.06, z, rotY: -ang, escala, opacidad, visible: a < visibles};
}
/** Siguiente índice con el teclado (flechas, Inicio/Fin, RePág/AvPág de 5 en 5), acotado a [0, n). null = tecla no usada. */
export function indicePorTecla(i, n, tecla) {
  if (!n) return null;
  const d = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, PageDown: 5, PageUp: -5}[tecla];
  if (d != null) return Math.max(0, Math.min(n - 1, i + d));
  if (tecla === 'Home') return 0;
  if (tecla === 'End') return n - 1;
  return null;
}
/** Texto del pie de una tarjeta: «Captura · Tu pantalla · hoy 14:05». */
export const subtitulo = (m, ahora) => [TIPOS[m.tipo]?.etq, ORIGENES[m.origen], fechaLegible(m.ts, ahora)].filter(Boolean).join(' · ');
/** Dominio de una URL (para las tarjetas web), sin www. */
export function dominio(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }

// ---------------- pantalla flotante (holo) ----------------
/**
 * ¿Debe la pantalla flotante aparecer sola? Con el modo continuo de v1.15 activo y la preferencia `holo.auto`, al empezar a responder
 * (turno.inicio / turno.oracion) o al mostrar medios; nunca si el usuario la cerró a mano en este turno de conversación (`cerradaEnTurno`).
 */
export function debeAparecer({continua, auto, visible, cerradaEnTurno}, evento) {
  if (visible || !continua || !auto || cerradaEnTurno) return false;
  return ['turno.inicio', 'turno.oracion', 'turno.respuesta', 'medios.mostrar'].includes(evento);
}
/** Estado visual de la ventana holo: atenuada a los 20 s sin actividad. v1.17: el orbe atenuado ya NO deja pasar los clics por defecto
 * (Jeampier: «no tiene funcionalidad»; con la región de entrada vacía no se podía pulsar ni despertar al pasar el ratón). Solo con
 * `orbeFantasma` (preferencia futura) vuelve el clic a través de v1.16. */
export function estadoVisual({modo, ultActividad, ahora, hover = false, fijada = false, orbeFantasma = false}) {
  const atenuada = !hover && !fijada && ahora - ultActividad >= ATENUAR_MS;
  return {atenuada, clicATraves: atenuada && modo === 'mini' && orbeFantasma};
}
/** Eventos del bus que cuentan como actividad para la pantalla flotante. */
export const ACTIVIDAD_HOLO = ['turno.inicio', 'turno.transcripcion', 'turno.oracion', 'turno.respuesta', 'turno.agente', 'medios.mostrar',
  'holo.mostrar', 'ejecutor.proceso', 'atencion.requerida'];
/** Barras de la onda de voz: últimas `n` muestras de rms (0..1) suavizadas para dibujar. */
export function barrasOnda(muestras, n = 48) {
  const v = muestras.slice(-n);
  while (v.length < n) v.unshift(0);
  return v.map((x, i) => Math.max(0.04, Math.min(1, (x * 0.7 + (v[i - 1] ?? x) * 0.3) * 2.2)));
}
/** Proceso de v1.14 legible: «● corriendo · localhost:5173». */
export function procesoLegible(p) {
  const est = {corriendo: 'En marcha', terminado: 'Terminado', fallo: 'Falló', detenido: 'Detenido'}[p?.estado] || (p?.estado ? String(p.estado) : '');
  let url = '';
  if (p?.url) { try { const u = new URL(p.url); if (/^https?:$/.test(u.protocol)) url = u.host + (u.pathname === '/' ? '' : u.pathname); } catch { url = ''; } }
  return {nombre: String(p?.nombre || p?.comando || 'Proceso').slice(0, 80), estado: est, url, ok: p?.estado === 'corriendo'};
}
/** Confirmaciones pendientes (atencion.requerida / *.solicitud) → texto del atajo. */
export function textoConfirmaciones(n) { return !n ? '' : n === 1 ? '1 confirmación pendiente' : `${n} confirmaciones pendientes`; }
