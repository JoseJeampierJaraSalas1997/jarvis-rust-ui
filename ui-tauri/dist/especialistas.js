// v1.13 — Equipo de especialistas: funciones puras (sin DOM) que comparten el panel «Equipo» (equipo.js), las tareas (tareas.js), el
// grafo (grafo.js) y la caja de texto (autocompletar «@»). Se prueban con `node tests/v113.test.mjs`.
// Cada especialista llega de `equipo.listar` ya validado por el núcleo Rust: {id, nombre, rol, icono, color #rrggbb, skills, estado
// libre|trabajando|en_cola, tarea_id?}. El texto del backend siempre se pinta con textContent; aquí solo se eligen iconos y grupos.

/** Iconos (palabra del perfil → trazo SVG 16×16). Sinónimos frecuentes apuntan al mismo dibujo; desconocido → persona. */
export const ICONOS = {
  grafico: '<path d="M2.5 13.5h11M4.5 11V8M7.5 11V5M10.5 11V7M13 11V3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  megafono: '<path d="M2.5 6.5v3h2l5 3v-9l-5 3zM4.5 9.5l1 3.5h1.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M12 6q1.4 2 0 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  brujula: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.6 5.4L9 9 5.4 10.6 7 7z" fill="currentColor"/>',
  agenda: '<rect x="2.5" y="3" width="11" height="10.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 6.5h11M5.5 1.8v2.5M10.5 1.8v2.5M5 9h2M9 9h2M5 11.3h2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  lupa: '<circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.2 10.2l3.6 3.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  pincel: '<path d="M13.5 2.5l-6.3 6.3M7.2 8.8c-1.8-.3-3.2 1-3.2 2.7 0 1-.6 1.6-1.5 2 2.8.6 5.6-.4 5.6-3.1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  codigo: '<path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4M9 2.5l-2 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  pantalla: '<rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 13.8h5M8 11v2.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  servidor: '<rect x="2.5" y="2.5" width="11" height="4.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="2.5" y="9" width="11" height="4.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 4.8h.5M5 11.3h.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  datos: '<ellipse cx="8" cy="4" rx="5" ry="1.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  nube: '<path d="M4.5 12.5a2.8 2.8 0 01-.4-5.6 4 4 0 017.6-1 2.6 2.6 0 01.8 5.1V12.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  escudo: '<path d="M8 1.8l5 2v4c0 3-2.2 5.2-5 6.4C5.2 13 3 10.8 3 7.8v-4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.8 8l1.6 1.6 3-3.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  lista: '<path d="M6.5 4h7M6.5 8h7M6.5 12h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M2.3 4l1 1 1.6-1.8M2.3 8l1 1 1.6-1.8M2.3 12l1 1 1.6-1.8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
  persona: '<circle cx="8" cy="5.2" r="2.7" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.8 14a5.2 5.2 0 0110.4 0" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
};
const SINONIMOS = {chart: 'grafico', grafica: 'grafico', analisis: 'grafico', estadistica: 'grafico', megaphone: 'megafono', altavoz: 'megafono',
  compass: 'brujula', producto: 'brujula', calendario: 'agenda', calendar: 'agenda', secretario: 'agenda', search: 'lupa', buscar: 'lupa',
  brush: 'pincel', paleta: 'pincel', idea: 'pincel', bombilla: 'pincel', code: 'codigo', terminal: 'codigo', monitor: 'pantalla',
  web: 'pantalla', server: 'servidor', api: 'servidor', database: 'datos', base: 'datos', basedatos: 'datos', cloud: 'nube',
  shield: 'escudo', seguridad: 'escudo', candado: 'escudo', check: 'lista', test: 'lista', qa: 'lista', user: 'persona'};
const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Clave de icono conocida para una palabra del perfil. */
export function claveIcono(icono) {
  const k = sinTildes(icono).replace(/[^a-z0-9]/g, '');
  return ICONOS[k] ? k : SINONIMOS[k] || 'persona';
}
export const iconoSvg = (icono, cls = 'eico') => `<svg class="${cls}" viewBox="0 0 16 16" aria-hidden="true">${ICONOS[claveIcono(icono)]}</svg>`;

/** Color seguro (#rrggbb) o el lavanda de las tareas. */
export const colorDe = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toLowerCase() : '#8fb4ff');
/** Nombre legible de un id sin catálogo («ing-seguridad» → «Ing seguridad»). */
export function nombreDeId(id) {
  const s = String(id || '').replace(/[-_]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Especialista';
}

/** Grupos del panel, en orden. */
export const GRUPOS = [
  {k: 'negocio', t: 'Negocio'}, {k: 'dia', t: 'Día a día'}, {k: 'creatividad', t: 'Creatividad'}, {k: 'ingenieria', t: 'Ingeniería'}, {k: 'otros', t: 'Otros'},
];
const POR_ID = {'analista-aybar': 'negocio', marketing: 'negocio', producto: 'negocio', ventas: 'negocio', finanzas: 'negocio',
  secretario: 'dia', secretaria: 'dia', investigador: 'dia', investigadora: 'dia', creativo: 'creatividad', creativa: 'creatividad',
  desarrollador: 'ingenieria', desarrolladora: 'ingenieria'};
/** Grupo de un especialista: por id conocido; si no, por el id («ing-…»), el icono o el rol. */
export function grupoDe(e) {
  const id = String(e?.id || ''), rol = sinTildes(e?.rol), ico = claveIcono(e?.icono);
  if (POR_ID[id]) return POR_ID[id];
  if (/^(ing|dev|eng)[-_]/.test(id) || ['codigo', 'servidor', 'datos', 'nube', 'escudo'].includes(ico) || /ingenier|codigo|software|devops|backend|frontend|despliegue|pruebas|seguridad/.test(rol)) return 'ingenieria';
  if (/campan|venta|negocio|cartera|finanz|cliente|mercado|indicador|producto|presupuesto|comercial/.test(rol) || ['grafico', 'megafono', 'brujula'].includes(ico)) return 'negocio';
  if (/idea|disen|creativ|guion|arte|nombre|concepto|visual|escrit/.test(rol) || ico === 'pincel') return 'creatividad';
  if (/agenda|correo|recordatorio|investig|resum|busca|organiz|viaje|compras/.test(rol) || ['agenda', 'lupa'].includes(ico)) return 'dia';
  return 'otros';
}
/** Especialistas agrupados (grupos vacíos fuera; dentro, en el orden del backend). */
export function agrupar(lista) {
  const m = new Map(GRUPOS.map((g) => [g.k, []]));
  for (const e of lista || []) m.get(grupoDe(e)).push(e);
  return GRUPOS.map((g) => ({...g, lista: m.get(g.k)})).filter((g) => g.lista.length);
}

export const ESTADOS = {libre: 'Libre', trabajando: 'Trabajando', en_cola: 'En cola'};
/** «Trabajando: Precios de paneles…» con el título de su tarea (sin el «Investigador: » del principio). */
export function textoEstado(e, tituloTarea) {
  const base = ESTADOS[e?.estado] || ESTADOS.libre;
  if (!tituloTarea || e?.estado === 'libre') return base;
  const t = String(tituloTarea).replace(/^[^:]{1,60}:\s*/, '').replace(/\s+/g, ' ').trim();
  return t ? `${base}: ${t.length > 60 ? t.slice(0, 59).trimEnd() + '…' : t}` : base;
}

// ---------- autocompletar «@» en la caja de texto ----------
/** Token «@…» que se está escribiendo justo antes del cursor: {ini, fin, q} o null («hola @inv|» → q "inv"). */
export function tokenArroba(texto, cursor) {
  const s = String(texto ?? ''), c = Math.max(0, Math.min(cursor ?? s.length, s.length));
  const m = /(^|[\s(¿¡,;:])@([\p{L}\p{N}_-]{0,64})$/u.exec(s.slice(0, c));
  if (!m) return null;
  const ini = c - m[2].length - 1;
  let fin = c; while (fin < s.length && /[\p{L}\p{N}_-]/u.test(s[fin])) fin++;   // si el cursor está en medio de la palabra, se sustituye entera
  return {ini, fin, q: m[2]};
}
/** Especialistas que encajan con lo escrito tras «@»: primero los que empiezan por ello (id, nombre o una palabra), luego los que lo
 * contienen; sin tildes ni mayúsculas; vacío → todos. Como mucho `max`. */
export function filtrar(lista, q, max = 8) {
  const k = sinTildes(q).trim();
  if (!k) return (lista || []).slice(0, max);
  const pts = (e) => {
    const id = e.id, n = sinTildes(e.nombre), palabras = n.split(/\s+/).concat(id.split(/[-_]/));
    if (id.startsWith(k) || n.startsWith(k)) return 0;
    if (palabras.some((w) => w.startsWith(k))) return 1;
    if (id.includes(k) || n.includes(k) || sinTildes(e.rol).includes(k)) return 2;
    return -1;
  };
  return (lista || []).map((e, i) => [pts(e), i, e]).filter(([p]) => p >= 0).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, max).map((x) => x[2]);
}
/** Sustituye el token por «@id » y devuelve {texto, cursor}. */
export function insertarMencion(texto, tok, id) {
  const s = String(texto ?? ''), ins = `@${id} `;
  const resto = s.slice(tok.fin).replace(/^\s+/, '');
  return {texto: s.slice(0, tok.ini) + ins + resto, cursor: tok.ini + ins.length};
}
/** Texto de «Preguntar»: «@id » delante de lo que hubiera (sin duplicar la mención). */
export function textoPreguntar(actual, id) {
  const s = String(actual ?? '').replace(new RegExp(`(^|\\s)@${id}(?=\\s|$)`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  return `@${id} ${s}`.replace(/\s+$/, ' ');
}
/** Pedido de una mesa con las menciones explícitas («Mesa con @a, @b y @c: pedido»): el backend la reconoce por «mesa» + «@id». */
export function textoMesa(ids, pedido) {
  const m = ids.map((i) => `@${i}`);
  const l = m.length > 1 ? `${m.slice(0, -1).join(', ')} y ${m.at(-1)}` : m[0] || '';
  return `Mesa con ${l}: ${String(pedido ?? '').replace(/\s+/g, ' ').trim()}`;
}
export const MESA_MIN = 2, MESA_MAX = 4;
