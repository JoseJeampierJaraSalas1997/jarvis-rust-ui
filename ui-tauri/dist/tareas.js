// v1.12 — Tareas del agente en segundo plano (contrato app-v1 §v1.12).
// `tarea_agente` (y `recordar` si tarda) ya no bloquea el turno: Jarvis responde «Lo hago en segundo plano y te aviso cuando termine»
// y crea una TAREA (`tarea_id` `k-<hex>`) que sigue sola.
// · Cabecera: chip «Tareas N» (N = en curso, incluidas las que esperan en la cola) → panel con `tarea.listar` ({en_curso, recientes}):
//   en curso con fase / herramienta actual, detalle y cronómetro, y «Cancelar» con confirmación → `tarea.cancelar {tarea_id}`;
//   recientes con su resultado, el resumen y «Ver respuesta» (abre `texto_completo` en el lector con md.js).
// · Conversación: la burbuja de Jarvis del turno que lanzó la tarea muestra «En segundo plano…» con el progreso en vivo
//   (`tarea.progreso`) y se completa con el resumen al `tarea.fin`; error / tiempo agotado / cancelada en lenguaje claro.
//   Qué burbuja: la del `turno_id` si el backend lo manda (aditivo); si no, el último turno de la vía tarea_agente/recordar (≤ 60 s)
//   que aún no tenga tarea; si tampoco, el turno en curso; y si no hay ninguno, una burbuja propia.
// · `atencion.requerida {tipo:"tarea.fin", ref_id}` resalta esa burbuja (app.js → tarjeta()).
// · La extensión GNOME puede pedir abrir este panel (clic en la fila de tarea del widget): ver `pedido_panel` en main.rs.
// Las funciones puras (textos, fases, resultados) se prueban con `node tests/v112.test.mjs`.
// v1.13: tareas de un especialista (`via` consultar_especialista, campo `especialista`) o de una mesa (`mesa_especialistas`,
// `especialistas` 1–4 y `especialista` = el que habla ahora): la burbuja y el panel muestran quién trabaja con su nombre, icono y
// color; en la mesa, los participantes en orden (✓ ya habló · ● habla ahora) y, al terminar, la síntesis.
// v1.18 (F): los análisis en segundo plano (`tipo:"analisis"`, vía `analizar_segundo_plano`) son tareas con etapas: `tarea.progreso`
// trae `etapa`, `etapa_n`/`etapas` y `progreso` (0–1); el `detalle` «Página 21/60: Contratos» da las páginas recorridas / máximo y el
// módulo actual. La burbuja y el panel muestran «Etapa 2/4 · Recorriendo páginas», una barra de progreso y «Páginas 21/60 · Módulo:
// Contratos»; se pueden pausar y reanudar (`tarea.pausar|reanudar`). Al terminar, `artefacto_id` es el informe (artefacto v1.9):
// «Ver el informe» lo abre en el visor de artefactos (y el nodo `tarea` del núcleo también, vía `informe(tarea_id)`).
// v1.19: el análisis de lo que suena (`tipo:"escucha"`, vía `escucha_analizar`) es una tarea con las mismas etapas («Escuchando»,
// «Reconociendo», «Buscando en la web», «Preparando recomendaciones»): misma barra y «Etapa n/N», sin pausa ni informe.
import {textoHerramienta, nombreBase} from './agente.js';
import {mmss, duracionLegible} from './deleg.js';
import {iconoSvg} from './especialistas.js';

/** Resultados de `tarea.fin`: insignia corta, título y clase de color. */
export const RESULTADOS = {
  ok: {badge: '✓ LISTA', titulo: 'Tarea terminada', e: 'ok'},
  error: {badge: '✕ ERROR', titulo: 'No pude terminar la tarea', e: 'err'},
  cancelada: {badge: '■ CANCELADA', titulo: 'Tarea cancelada', e: 'can'},
  tiempo_agotado: {badge: '⏱ SIN RESPUESTA', titulo: 'La tarea se cortó', e: 'tiempo'},
  perdida: {badge: '? SIN DATOS', titulo: 'No sé cómo terminó', e: 'can'},
};
export const infoResultado = (r) => RESULTADOS[r] || RESULTADOS.error;
/** Fases conocidas de `tarea.progreso` (el contrato no las fija: las desconocidas se muestran tal cual, sin guiones bajos). */
export const FASES = {
  en_cola: 'En cola: empieza cuando termine la anterior', iniciando: 'Empezando', preparando: 'Preparando', pensando: 'Pensando',
  planificando: 'Planificando los pasos', herramienta: 'Usando herramientas', trabajando: 'Trabajando', redactando: 'Redactando la respuesta',
  respondiendo: 'Redactando la respuesta', ejecutando: 'Trabajando', reintentando: 'Se cortó la conexión: reintentando', esperando: 'Esperando al agente',
  keepalive: 'Trabajando', cancelando: 'Cancelando…',
  // v1.18 (F): análisis
  etapa: 'Analizando', pausada: 'En pausa', reanudada: 'Reanudando',
};
/** v1.18 (F): ¿es un análisis en segundo plano? (con pausa e informe) */
export const esAnalisis = (t) => t?.tipo === 'analisis' || t?.via === 'analizar_segundo_plano';
/** v1.19: ¿es un análisis de lo que suena? */
export const esEscucha = (t) => t?.tipo === 'escucha' || t?.via === 'escucha_analizar';
/** v1.19: tareas que se pintan por etapas (barra y «Etapa n/N»): los análisis de v1.18 y los de lo que suena. */
export const conEtapas = (t) => esAnalisis(t) || esEscucha(t);
/** v1.18 (F): «Página 21/60: Contratos» → {n: 21, max: 60, modulo: 'Contratos'} (o null). También «Páginas 21 de 60 · Contratos». */
export function paginasDe(detalle) {
  const m = String(detalle || '').match(/p[aá]ginas?\s+(\d+)\s*(?:\/|de)\s*(\d+)\s*(?:[:·—-]\s*(.+))?/i);
  if (!m) return null;
  const n = Number(m[1]), max = Number(m[2]);
  if (!(max > 0) || n > max * 10) return null;
  return {n, max, modulo: m[3] ? recortar(m[3], 60) : ''};
}
/** v1.18 (F): lo que se pinta del avance de un análisis: etapa («Etapa 2/4 · Recorriendo páginas»), % (0–100 o null), páginas y módulo. */
export function avanceAnalisis(t) {
  const n = Number.isInteger(t?.etapaN) && t.etapaN > 0 ? t.etapaN : null, tot = Number.isInteger(t?.etapas) && t.etapas > 0 ? t.etapas : null;
  const nombre = String(t?.etapa || '').replace(/\s+/g, ' ').trim();
  const etapa = [n && tot ? `Etapa ${n}/${tot}` : n ? `Etapa ${n}` : '', nombre].filter(Boolean).join(' · ');
  const p = Number.isFinite(t?.progreso) ? Math.round(Math.max(0, Math.min(1, t.progreso)) * 100) : null;
  const pg = paginasDe(t?.detalle);
  const extra = pg ? [`Páginas ${pg.n}/${pg.max}`, pg.modulo ? `Módulo: ${pg.modulo}` : ''].filter(Boolean).join(' · ') : '';
  return {etapa: etapa || (t?.pausada ? 'En pausa' : esEscucha(t) ? 'Preparando la escucha' : 'Preparando el análisis'), pct: p, paginas: pg, extra, pausada: !!t?.pausada};
}
export function faseLegible(f) {
  const s = String(f || '').trim();
  if (!s) return 'Trabajando';
  if (FASES[s.toLowerCase()]) return FASES[s.toLowerCase()];
  const t = s.replace(/[_-]+/g, ' ');
  return recortar(t.charAt(0).toUpperCase() + t.slice(1), 50);
}
/** Línea de progreso: la herramienta en curso («Buscando en la web…») o, sin herramienta, la fase. */
export function textoProgreso(t) {
  if (!t) return '';
  if (t.estado === 'en_cola') return FASES.en_cola;
  if (t.herramienta && nombreBase(t.herramienta)) return textoHerramienta(t.herramienta);
  return faseLegible(t.fase);
}
/** Recorta por palabra a `max` caracteres con «…». */
export function recortar(t, max) {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  let c = s.slice(0, max - 1);
  const e = c.lastIndexOf(' ');
  if (s.charAt(max - 1) !== ' ' && e > max * 0.6) c = c.slice(0, e);   // no partir una palabra (si el corte cae en un espacio, vale)
  return c.replace(/[\s,;:.\-–—]+$/, '') + '…';
}
/** ¿El resumen parece un error técnico (traza, excepción, código HTTP) en vez de una frase para el usuario? */
export function pareceTecnico(s) {
  return /Traceback|Exception|Error:|\b[A-Z][a-zA-Z]+Error\b|ReadTimeout|PlazoAgotado|finish_reason|Clean EOF|HTTP \d{3}|errno|stack|\bnull\b|\{.*:.*\}/.test(String(s || ''));
}
/** Explicación en lenguaje claro de cómo terminó (lo que se pinta bajo el título). El resumen técnico va solo al `title`. */
export function explicacion(resultado, resumen) {
  const r = String(resumen || '').trim(), tecnico = pareceTecnico(r), util = r && !tecnico;
  switch (resultado) {
    case 'ok': return util ? r : 'Terminé la tarea.';
    case 'cancelada': return util ? r : 'La cancelaste antes de que terminara. Lo que el agente ya hubiera hecho no se deshace.';
    case 'tiempo_agotado':
      return 'El agente dejó de dar señales durante demasiado tiempo y la corté para que no se quedara colgada.' + (util ? ` ${r}` : ' Puedes pedírmela otra vez.');
    case 'perdida': return 'Jarvis se reinició mientras la hacía y no sé cómo terminó. Pídemela otra vez si la necesitas.';
    default: return util ? `No pude terminarla: ${r}` : 'El agente tuvo un problema y no pude terminarla. Puedes pedírmela otra vez.';
  }
}
/** Duración de una tarea terminada (s): `duracion_s` del backend, o fin − inicio. */
export function duracionDe(t) {
  if (!t?.fin) return null;
  if (Number.isFinite(t.fin.duracion_s)) return t.fin.duracion_s;
  return t.t0 && t.fin.t ? Math.max(0, (t.fin.t - t.t0) / 1000) : null;
}
/** «hace 3 min», «hace 2 h», «ayer 18:40», «13 oct 09:12». */
export function haceCuanto(ms, ahora = Date.now()) {
  const s = Math.max(0, (ahora - ms) / 1000);
  if (s < 45) return 'hace un momento';
  if (s < 3600) return `hace ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 6 * 3600) return `hace ${Math.round(s / 3600)} h`;
  const d = new Date(ms), hoy = new Date(ahora), hh = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === hoy.toDateString()) return `hoy ${hh}`;
  const ayer = new Date(ahora - 864e5);
  if (d.toDateString() === ayer.toDateString()) return `ayer ${hh}`;
  return `${d.getDate()} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][d.getMonth()]} ${hh}`;
}
/** Texto del chip: «Tareas» o «Tareas 2». */
export const textoChip = (n) => (n > 0 ? `Tareas ${n}` : 'Tareas');

/** v1.13: cabecera de la burbuja de una tarea de especialista o de mesa (`nombre(id)` → nombre legible). */
export function tituloEquipo(t, nombre) {
  const mesa = !!t.esps?.length && t.via !== 'consultar_especialista';
  const quien = mesa ? 'La mesa' : nombre(t.esp || t.esps?.[0]);
  if (!t.fin) {
    if (t.estado === 'en_cola') return mesa ? 'Mesa en cola…' : `${quien}: en cola…`;
    if (mesa) return t.sintesis ? 'Jarvis prepara la síntesis…' : t.esp ? `Mesa · habla ${nombre(t.esp)}…` : 'Mesa en marcha…';
    return `${quien} está trabajando…`;
  }
  const r = t.fin.resultado;
  if (r === 'ok') return mesa ? 'Síntesis de la mesa' : `${quien} respondió`;
  if (r === 'cancelada') return mesa ? 'Mesa cancelada' : `Consulta a ${quien} cancelada`;
  if (r === 'tiempo_agotado') return mesa ? 'La mesa se cortó' : `${quien} dejó de responder`;
  if (r === 'perdida') return 'No sé cómo terminó';
  return mesa ? 'La mesa no pudo terminar' : `${quien} no pudo responder`;
}
/** v1.13: estado de cada participante de la mesa: hecho (ya habló), habla (ahora) o espera. */
export function participantes(t) {
  const fin = !!t.fin, ok = fin && t.fin.resultado === 'ok';
  return (t.esps || []).map((id) => ({id, e: ok || t.hechos?.has(id) ? 'hecho' : !fin && t.esp === id ? 'habla' : 'espera'}));
}

const MAX_TAREAS = 40, MAX_DETALLE = 200;
const ICO = {
  tarea: '<rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 8.2l2 2 4-4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>',
  ver: '<path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  pausa: '<rect x="4" y="3.5" width="2.6" height="9" rx=".8" fill="currentColor"/><rect x="9.4" y="3.5" width="2.6" height="9" rx=".8" fill="currentColor"/>',
  seguir: '<path d="M5 3.2l8 4.8-8 4.8z" fill="currentColor"/>',
  informe: '<path d="M4 1.8h5.2L12.5 5v9.2H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 8h4.5M6 10.5h4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
const $ = (id) => document.getElementById(id);
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const codigo = (e) => String(e).split(':')[0].trim();

/**
 * @param o.cmd           comando al bus
 * @param o.burbujaPara   (turnoId|null) → elemento .burbuja.jarvis donde pintar la tarea (o null)
 * @param o.agregar       añade un elemento a la conversación (burbuja propia si no hay turno)
 * @param o.verTexto      (texto, titulo) → abre la respuesta completa en el lector
 */
export function iniciarTareas({cmd, errorLegible, burbujaPara, agregar, verTexto, verInforme, log, prueba, especialista, alEquipo}) {
  const info = (id) => especialista?.(id) || {id, nombre: id, color: '#8fb4ff', icono: ''};
  const nombreEsp = (id) => info(id).nombre;
  const tareas = new Map();   // tarea_id → {id, titulo, tipo, estado, fase, herramienta, detalle, t0, turnoId, fin, el, cancelando, msg}
  let conectado = false, soportado = null, sinVer = 0, confirmando = null, tCrono = 0, focoPanel = null;
  const panel = $('ptar'), btn = $('tar'), velo = $('vvelo');

  const enCurso = () => [...tareas.values()].filter((t) => !t.fin).sort((a, b) => (a.estado === 'en_cola') - (b.estado === 'en_cola') || a.t0 - b.t0);
  const recientes = () => [...tareas.values()].filter((t) => t.fin).sort((a, b) => b.fin.t - a.fin.t);
  function podar() {
    if (tareas.size <= MAX_TAREAS) return;
    for (const t of recientes().slice(20)) tareas.delete(t.id);
  }
  function nueva(id, d = {}) {
    let t = tareas.get(id);
    if (!t) {
      t = {id, titulo: 'Tarea', tipo: 'agente', estado: 'en_curso', fase: '', herramienta: '', detalle: '', t0: Date.now(), turnoId: null, fin: null, el: null};
      tareas.set(id, t); podar();
    }
    if (d.titulo) t.titulo = recortar(d.titulo, 300);
    if (d.tipo) t.tipo = d.tipo;
    // v1.13: equipo
    if (d.via) t.via = d.via;
    if (Array.isArray(d.especialistas) && d.especialistas.length) t.esps = d.especialistas.slice(0, 4);
    if (d.especialista) avanzar(t, d.especialista);
    if (d.turno_id) t.turnoId = d.turno_id;
    analisis(t, d);   // v1.18 (F)
    const ts = Number(d.inicio_ts);
    if (Number.isFinite(ts) && ts > 0) t.t0 = ts * 1000;
    else if (Number.isFinite(Number(d.transcurrido_s))) t.t0 = Date.now() - Number(d.transcurrido_s) * 1000;
    return t;
  }

  /** v1.18 (F): campos del análisis (los valida el puente Rust). */
  function analisis(t, d) {
    if (typeof d.etapa === 'string' && d.etapa.trim()) t.etapa = d.etapa;
    if (Number.isInteger(d.etapa_n)) t.etapaN = d.etapa_n;
    if (Number.isInteger(d.etapas)) t.etapas = d.etapas;
    if (Number.isFinite(d.progreso)) t.progreso = d.progreso;
    if (typeof d.artefacto_id === 'string' && d.artefacto_id) t.artefacto = d.artefacto_id;
    if (typeof d.informe_ruta === 'string' && d.informe_ruta) t.informeRuta = d.informe_ruta;
  }
  /** v1.13: en la mesa, el que hablaba pasa a «hecho» cuando habla otro (o empieza la síntesis). */
  function avanzar(t, id) {
    t.hechos ??= new Set();
    if (t.esp && t.esp !== id && t.esps?.length) t.hechos.add(t.esp);
    t.esp = id;
  }
  const esEquipo = (t) => !!(t.esp || t.esps?.length || /especialista/.test(t.via || ''));
  const esMesa = (t) => !!t.esps?.length && t.via !== 'consultar_especialista';

  // ================= burbuja de la conversación =================
  function enlazar(t) {
    if (t.el?.isConnected) return;
    const b = burbujaPara(t.turnoId, t.id) || agregar(Object.assign(h('div', 'burbuja jarvis'), {innerHTML: '<span class="quien">JARVIS</span><span class="txt"></span>'}));
    const txt = b.querySelector('.txt');
    if (txt && (!txt.textContent.trim() || txt.querySelector('.puntos'))) txt.textContent = 'Lo hago en segundo plano y te aviso cuando termine.';
    const el = h('div', 'tbg'); el.dataset.id = t.id; el.setAttribute('role', 'status');
    el.innerHTML = `<div class="tbg-h"><span class="giro" aria-hidden="true"></span><b class="tbg-k"></b><span class="tbg-t"></span><span class="tbg-crono" role="timer"></span></div>
      <div class="tbg-eq" hidden></div><div class="tbg-p"></div><div class="tbg-an" hidden><div class="an-barra" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><small class="an-extra"></small></div>
      <p class="tbg-res" hidden></p><div class="tbg-acc" hidden><button type="button" class="mini prim tbg-inf" hidden>${svg('informe')}<span>Ver el informe</span></button><button type="button" class="mini tbg-ver">${svg('ver')}<span>Ver respuesta</span></button></div>`;
    el.querySelector('.tbg-ver').addEventListener('click', () => ver(t));
    el.querySelector('.tbg-inf').addEventListener('click', () => abrirInforme(t));
    b.appendChild(el);
    t.el = el;
  }
  function pintarBurbuja(t) {
    const el = t.el; if (!el?.isConnected) return;
    const q = (s) => el.querySelector(s);
    el.dataset.e = t.fin ? infoResultado(t.fin.resultado).e : t.estado === 'en_cola' ? 'cola' : 'curso';
    q('.tbg-t').textContent = recortar(t.titulo, 90); q('.tbg-t').title = t.titulo;
    const eq = esEquipo(t);
    pintarEquipo(t, el);
    if (!t.fin) {
      q('.tbg-k').textContent = eq ? tituloEquipo(t, nombreEsp) : t.estado === 'en_cola' ? 'En cola…' : 'En segundo plano…';
      q('.tbg-crono').textContent = t.estado === 'en_cola' ? '' : mmss((Date.now() - t.t0) / 1000);   // en cola: sin cronómetro
      const p = q('.tbg-p'); p.hidden = false;
      // v1.13: en una tarea del equipo el detalle ya lo dice todo («Consultando a Marketing (2/3)», «Jarvis prepara la síntesis»)
      const soloDetalle = eq && t.detalle && !t.herramienta && /^(ejecutando|trabajando|iniciando)?$/i.test(t.fase || '');
      p.textContent = t.cancelando ? 'Cancelando…' : soloDetalle ? t.detalle : textoProgreso(t) + (t.detalle ? ` · ${t.detalle}` : '');
      pintarAvance(t, q('.tbg-an'), p);
      q('.tbg-res').hidden = true; q('.tbg-acc').hidden = true;
      return;
    }
    q('.tbg-an').hidden = true;
    const r = infoResultado(t.fin.resultado), dur = duracionDe(t);
    q('.tbg-k').textContent = eq ? tituloEquipo(t, nombreEsp) : r.titulo;
    q('.tbg-crono').textContent = dur != null ? duracionLegible(dur) : '';
    q('.tbg-p').hidden = true;
    const res = q('.tbg-res'); res.hidden = false;
    const sint = esMesa(t) && t.fin.resultado === 'ok';
    res.classList.toggle('tbg-sint', sint);
    res.textContent = sint || (eq && t.fin.resultado === 'error' && t.fin.resumen && !pareceTecnico(t.fin.resumen)) ? t.fin.resumen || 'La mesa terminó.' : explicacion(t.fin.resultado, t.fin.resumen);
    if (sint) { const b = document.createElement('b'); b.textContent = 'SÍNTESIS'; res.prepend(b); }
    res.title = pareceTecnico(t.fin.resumen) ? `Detalle técnico: ${recortar(t.fin.resumen, 300)}` : '';
    const inf = !!(t.artefacto && t.fin.resultado === 'ok' && verInforme);
    q('.tbg-acc').hidden = !t.fin.texto && !inf;
    q('.tbg-inf').hidden = !inf;
    q('.tbg-ver').hidden = !t.fin.texto;
    q('.tbg-ver span').textContent = esMesa(t) ? 'Ver síntesis y respuestas' : 'Ver respuesta';
  }
  /** v1.18 (F): etapa, barra y páginas/módulo de un análisis en curso (en la burbuja o en el panel). */
  function pintarAvance(t, caja, lineaFase) {
    if (!conEtapas(t) || t.estado === 'en_cola') { caja.hidden = true; return; }
    const a = avanceAnalisis(t);
    caja.hidden = false; caja.dataset.pausada = String(a.pausada);
    if (lineaFase && !t.cancelando) lineaFase.textContent = a.pausada ? `En pausa · ${a.etapa}` : a.etapa;
    const b = caja.querySelector('.an-barra');
    b.dataset.indet = String(a.pct == null);
    b.querySelector('i').style.width = a.pct == null ? '' : `${a.pct}%`;
    if (a.pct == null) b.removeAttribute('aria-valuenow'); else b.setAttribute('aria-valuenow', String(a.pct));
    b.setAttribute('aria-label', `Avance del análisis${a.pct == null ? '' : `: ${a.pct} %`}`);
    const ex = caja.querySelector('.an-extra');
    ex.textContent = [a.pct != null ? `${a.pct} %` : '', a.extra].filter(Boolean).join(' · ');
    ex.hidden = !ex.textContent;
  }
  async function abrirInforme(t) {
    if (!t.artefacto || !verInforme) return;
    cerrar();
    const ok = await verInforme(t.artefacto);
    log && log(`tarea informe ${t.id} → ${t.artefacto} ${ok ? 'abierto' : 'no está'}`);
    if (!ok) { t.msg = 'Jarvis ya no tiene ese informe.'; pintar(t); }
  }
  /** v1.13: quién trabaja (consulta: avatar + nombre + rol; mesa: participantes en orden) y el nombre en la cabecera de la burbuja. */
  function pintarEquipo(t, el) {
    const c = el.querySelector('.tbg-eq');
    if (!esEquipo(t)) { c.hidden = true; return; }
    c.hidden = false;
    const b = el.closest('.burbuja');
    if (esMesa(t)) {
      el.classList.remove('esp'); el.style.removeProperty('--ce');
      const ul = document.createElement('ul'); ul.className = 'tbg-mesa'; ul.setAttribute('aria-label', 'Participantes de la mesa');
      for (const p of participantes(t)) {
        const x = info(p.id), li = document.createElement('li');
        li.dataset.e = p.e; li.style.setProperty('--ce', x.color);
        li.innerHTML = iconoSvg(x.icono) + '<span></span><i></i>';
        li.children[1].textContent = x.nombre;
        li.lastChild.textContent = p.e === 'habla' ? 'habla' : p.e === 'hecho' ? '' : '';
        if (p.e === 'habla') li.setAttribute('aria-current', 'true');
        li.title = `${x.nombre}: ${p.e === 'hecho' ? 'ya respondió' : p.e === 'habla' ? 'está respondiendo ahora' : 'espera su turno'}`;
        ul.appendChild(li);
      }
      c.replaceChildren(ul);   // la cabecera de la burbuja ya dice «Mesa» (vía mesa_especialistas)
    } else {
      const x = info(t.esp || t.esps?.[0]);
      el.classList.add('esp'); el.style.setProperty('--ce', x.color);
      c.innerHTML = `<span class="tbg-av">${iconoSvg(x.icono)}</span><span class="tbg-quien"><b></b><small></small></span>`;
      c.querySelector('.tbg-av').style.setProperty('--ce', x.color);
      c.querySelector('b').textContent = x.nombre; c.querySelector('small').textContent = x.rol || '';
      c.querySelector('small').hidden = !x.rol;
      if (b) { marcarQuien(b, x); b.classList.add('con-esp'); b.style.setProperty('--ce', x.color); }
    }
  }
  function marcarQuien(b, x) {
    const q = b.querySelector('.quien'); if (!q) return;
    let s = q.querySelector('.esp');
    if (!s) { s = document.createElement('span'); s.className = 'esp'; q.appendChild(s); }
    s.style.setProperty('--ce', x.color);
    s.innerHTML = iconoSvg(x.icono) + '<span></span>';
    s.lastChild.textContent = x.nombre.toUpperCase();
    s.title = x.rol ? `${x.nombre}: ${x.rol}` : x.nombre;
  }

  // ================= cronómetro (1 Hz solo con tareas en curso) =================
  function sincCrono() {
    const hay = enCurso().some((t) => t.estado !== 'en_cola');
    if (hay && !tCrono) tCrono = setInterval(tic, 1000);
    else if (!hay && tCrono) { clearInterval(tCrono); tCrono = 0; }
  }
  function tic() {
    for (const t of enCurso().filter((x) => x.estado !== 'en_cola')) {
      const s = mmss((Date.now() - t.t0) / 1000);
      const c = t.el?.isConnected && t.el.querySelector('.tbg-crono'); if (c && c.textContent !== s) c.textContent = s;
    }
    if (!panel.hidden) for (const c of panel.querySelectorAll('.tp-crono[data-id]')) { const t = tareas.get(c.dataset.id); if (t && !t.fin) c.textContent = mmss((Date.now() - t.t0) / 1000); }
  }

  // ================= chip =================
  function pintarChip() {
    const n = enCurso().length;
    btn.hidden = !conectado || (soportado === false && !tareas.size);
    btn.dataset.e = n ? 'curso' : sinVer ? 'nuevo' : 'na';
    btn.querySelector('.tar-n').textContent = n ? String(n) : '';
    btn.querySelector('.tar-n').hidden = !n;
    btn.setAttribute('aria-label', n ? `Tareas en segundo plano: ${n} en curso` : sinVer ? 'Tareas en segundo plano: hay resultados nuevos' : 'Tareas en segundo plano');
    btn.title = n ? `${n} tarea${n === 1 ? '' : 's'} en segundo plano` : 'Tareas que Jarvis hace en segundo plano';
  }
  function pintar(t) { if (t) pintarBurbuja(t); pintarChip(); if (!panel.hidden) pintarPanel(); sincCrono(); }

  // ================= eventos =================
  function inicio(d) {
    const t = nueva(d.tarea_id, d);
    t.fin = null; t.estado = d.en_cola ? 'en_cola' : 'en_curso';
    if (!(Number(d.inicio_ts) > 0)) t.t0 = Date.now();
    enlazar(t);
    log && log(`tarea.inicio ${t.id} turno=${t.turnoId || '-'} burbuja=${t.el?.closest('.burbuja')?.dataset.turno || 'propia'}`);
    pintar(t);
  }
  function progreso(d) {
    const t = nueva(d.tarea_id);
    if (t.fin) return;   // un progreso tardío no revive una tarea terminada
    const antes = t.estado;
    t.fase = String(d.fase || ''); t.estado = t.fase.toLowerCase() === 'en_cola' ? 'en_cola' : 'en_curso';
    // v1.18 (F): pausa / reanudación de un análisis y sus etapas
    if (t.fase === 'pausada') { t.pausada = true; t.pausando = false; } else if (t.fase === 'reanudada' || t.fase === 'etapa') { t.pausada = false; t.pausando = false; }
    analisis(t, d);
    if (antes === 'en_cola' && t.estado === 'en_curso') t.t0 = Date.now();   // el cronómetro cuenta desde que sale de la cola
    t.herramienta = d.herramienta || ''; t.detalle = d.detalle ? recortar(d.detalle, MAX_DETALLE) : '';
    // v1.13: mesa — el que habla ahora; sin especialista (y con la lista) = la síntesis de Jarvis
    if (Array.isArray(d.especialistas) && d.especialistas.length) t.esps = d.especialistas.slice(0, 4);
    if (d.especialista) { avanzar(t, d.especialista); t.sintesis = false; }
    else if (t.esps?.length && (d.especialistas || /s[ií]ntesis/i.test(d.detalle || ''))) { if (t.esp) avanzar(t, null); t.sintesis = true; }
    pintar(t);
  }
  function fin(d) {
    const t = nueva(d.tarea_id);
    if (Array.isArray(d.especialistas) && d.especialistas.length) t.esps = d.especialistas.slice(0, 4);
    if (d.especialista && !t.esps?.length) t.esp = d.especialista;
    analisis(t, d); t.pausada = false;   // v1.18 (F): artefacto_id = el informe
    t.fin = {resultado: d.resultado, resumen: String(d.resumen || ''), texto: typeof d.texto_completo === 'string' && d.texto_completo.trim() ? d.texto_completo : '',
      duracion_s: Number.isFinite(Number(d.duracion_s)) && d.duracion_s !== null ? Number(d.duracion_s) : null, t: Date.now(), vivo: true};
    t.cancelando = false;
    if (confirmando === t.id) confirmando = null;
    if (panel.hidden) sinVer++;
    log && log(`tarea.fin ${t.id} ${d.resultado} resumen=${t.fin.resumen.length} car. texto=${t.fin.texto.length} car.${t.artefacto ? ` informe=${t.artefacto}` : ''}`);
    pintar(t);
  }

  // ================= panel =================
  async function listar() {
    const c = $('ptar-c');
    if (!tareas.size) c.replaceChildren(h('p', 'dh-vacio', 'Cargando…'));
    try {
      const r = await cmd('tarea.listar');
      soportado = true;
      const vivos = new Set();
      for (const x of r.en_curso) {
        const t = nueva(x.tarea_id, x); vivos.add(t.id);
        t.fin = null; t.estado = x.estado === 'pausada' ? 'en_curso' : x.estado || 'en_curso';
        t.pausada = x.estado === 'pausada';   // v1.18 (F)
        if (x.fase) t.fase = x.fase;
        t.herramienta = x.herramienta || ''; t.detalle = x.detalle ? recortar(x.detalle, MAX_DETALLE) : '';
        if (x.turno_id && !t.el) { const b = burbujaPara(x.turno_id, t.id, true); if (b) enlazar(t); }
        pintarBurbuja(t);
      }
      for (const x of r.recientes) {
        const t = nueva(x.tarea_id, x); vivos.add(t.id);
        if (!t.fin) {
          const ft = Number(x.fin_ts);
          t.fin = {resultado: x.resultado, resumen: x.resumen || '', texto: x.texto_completo || '', duracion_s: Number.isFinite(Number(x.duracion_s)) ? Number(x.duracion_s) : null,
            t: Number.isFinite(ft) && ft > 0 ? ft * 1000 : Number.isFinite(Number(x.inicio_ts)) ? Number(x.inicio_ts) * 1000 : Date.now() - 1000 * vivos.size};
          pintarBurbuja(t);
        } else if (!t.fin.texto && x.texto_completo) t.fin.texto = x.texto_completo;
      }
      // en curso para la app pero el backend ya no la conoce (p. ej. se reinició): no se queda girando para siempre
      for (const t of tareas.values()) if (!t.fin && !vivos.has(t.id)) { t.fin = {resultado: 'perdida', resumen: '', texto: '', duracion_s: null, t: Date.now()}; pintarBurbuja(t); }
      pintarPanel();
    } catch (e) {
      if (codigo(e) === 'desconocido') soportado = false;
      if (!panel.hidden) c.replaceChildren(h('p', 'dh-vacio err', soportado === false ? 'Esta versión de Jarvis aún no hace tareas en segundo plano.' : 'No pude cargar las tareas: ' + errorLegible(e)));
    }
    pintarChip(); sincCrono();
  }
  function pintarPanel() {
    const c = $('ptar-c'), ec = enCurso(), re = recientes();
    $('ptar-n').textContent = ec.length ? `${ec.length} en curso` : '';
    if (!ec.length && !re.length) {
      const p = h('div', 'dh-vacio tp-vacio');
      p.innerHTML = `${svg('tarea')}<p>No hay tareas en segundo plano.</p><p>Cuando le pidas a Jarvis algo largo (<b>«investiga…»</b>, <b>«revisa mis archivos y…»</b>) lo hará aquí sin bloquear la conversación y te avisará al terminar.</p>`;
      c.replaceChildren(p); return;
    }
    const frag = document.createDocumentFragment();
    if (ec.length) {
      frag.appendChild(h('h4', 'tp-sec', 'EN CURSO'));
      const ol = h('ol', 'tp-lista');
      for (const t of ec) ol.appendChild(itemCurso(t));
      frag.appendChild(ol);
    }
    if (re.length) {
      frag.appendChild(h('h4', 'tp-sec', 'RECIENTES'));
      const ol = h('ol', 'tp-lista');
      for (const t of re.slice(0, 20)) ol.appendChild(itemReciente(t));
      frag.appendChild(ol);
    }
    const foco = document.activeElement && panel.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    c.replaceChildren(frag);
    if (foco) (c.querySelector(`[data-k="${foco}"]`) || $('ptar-x')).focus();
  }
  function itemCurso(t) {
    const li = h('li', 'tp-i'); li.dataset.id = t.id; li.dataset.e = t.estado === 'en_cola' ? 'cola' : 'curso';
    li.innerHTML = `<div class="tp-it"><span class="giro" aria-hidden="true"></span><div class="tp-tx"><b></b><span class="tp-fase"></span><small class="tp-det"></small></div>
      <span class="tp-crono" role="timer"></span><button type="button" class="mini tp-pausa" hidden></button><button type="button" class="mini peligro tp-cancel">${svg('stop')}<span>Cancelar</span></button></div>
      <div class="tbg-an tp-an" hidden><div class="an-barra" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><small class="an-extra"></small></div>
      <div class="tp-conf" role="alertdialog" hidden><span class="tp-conf-t">¿Cancelar esta tarea? Lo que el agente ya haya hecho no se deshace.</span>
      <button type="button" class="mini tp-no">Seguir</button><button type="button" class="mini peligro tp-si">Sí, cancelar</button></div><p class="tp-msg" role="status"></p>`;
    const q = (s) => li.querySelector(s);
    q('b').textContent = t.titulo;
    lineaEquipo(t, q('.tp-tx'));
    q('.tp-fase').textContent = t.cancelando ? 'Cancelando…' : esMesa(t) ? (t.detalle || tituloEquipo(t, nombreEsp)) : textoProgreso(t);
    q('.tp-det').textContent = t.detalle || ''; q('.tp-det').hidden = !t.detalle;
    // v1.18 (F): etapas, barra, páginas/módulo y Pausar / Reanudar
    pintarAvance(t, q('.tp-an'), q('.tp-fase'));
    if (conEtapas(t) && q('.tp-an').hidden === false) q('.tp-det').hidden = !!paginasDe(t.detalle);
    const bp = q('.tp-pausa');
    if (esAnalisis(t) && t.estado !== 'en_cola') {
      bp.hidden = false; bp.dataset.k = 'p-' + t.id; bp.disabled = !conectado || !!t.pausando || !!t.cancelando;
      bp.innerHTML = svg(t.pausada ? 'seguir' : 'pausa') + `<span>${t.pausando ? (t.pausada ? 'Reanudando…' : 'Pausando…') : t.pausada ? 'Reanudar' : 'Pausar'}</span>`;
      bp.addEventListener('click', () => pausar(t));
    }
    li.dataset.pausada = String(!!t.pausada);
    const cr = q('.tp-crono');
    if (t.estado === 'en_cola') cr.textContent = 'en cola'; else { cr.dataset.id = t.id; cr.textContent = mmss((Date.now() - t.t0) / 1000); }
    const bc = q('.tp-cancel'); bc.dataset.k = 'c-' + t.id; bc.disabled = !!t.cancelando || !conectado;
    q('.tp-no').dataset.k = 'n-' + t.id; q('.tp-si').dataset.k = 's-' + t.id;
    q('.tp-msg').textContent = t.msg || '';
    const conf = q('.tp-conf');
    conf.hidden = confirmando !== t.id;
    bc.addEventListener('click', () => { confirmando = t.id; t.msg = ''; pintarPanel(); $('ptar-c').querySelector(`[data-k="n-${t.id}"]`)?.focus(); });
    q('.tp-no').addEventListener('click', () => { confirmando = null; pintarPanel(); $('ptar-c').querySelector(`[data-k="c-${t.id}"]`)?.focus(); });
    q('.tp-si').addEventListener('click', () => cancelar(t));
    conf.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); confirmando = null; pintarPanel(); } });
    return li;
  }
  function itemReciente(t) {
    const r = infoResultado(t.fin.resultado), dur = duracionDe(t);
    const li = h('li', 'tp-i'); li.dataset.id = t.id; li.dataset.e = r.e;
    li.innerHTML = `<div class="tp-it"><span class="tp-badge"></span><div class="tp-tx"><b></b><p class="tp-res"></p><small class="tp-meta"></small></div>
      <button type="button" class="mini prim tp-inf" hidden>${svg('informe')}<span>Ver el informe</span></button><button type="button" class="mini tp-ver">${svg('ver')}<span>Ver respuesta</span></button></div><p class="tp-msg" role="status"></p>`;
    const q = (s) => li.querySelector(s);
    q('.tp-badge').textContent = r.badge;
    q('b').textContent = t.titulo;
    lineaEquipo(t, q('.tp-tx'));
    q('.tp-res').textContent = explicacion(t.fin.resultado, t.fin.resumen);
    q('.tp-meta').textContent = [haceCuanto(t.fin.t), dur != null ? `duró ${duracionLegible(dur)}` : ''].filter(Boolean).join(' · ');
    const v = q('.tp-ver'); v.hidden = !t.fin.texto; v.dataset.k = 'v-' + t.id;
    v.addEventListener('click', () => ver(t));
    // v1.18 (F): el informe del análisis (artefacto v1.9)
    const vi = q('.tp-inf'); vi.hidden = !(t.artefacto && t.fin.resultado === 'ok' && verInforme); vi.dataset.k = 'i-' + t.id;
    vi.title = t.informeRuta ? `Informe: ${t.informeRuta}` : 'Abrir el informe del análisis';
    vi.addEventListener('click', () => abrirInforme(t));
    q('.tp-msg').textContent = t.msg || '';
    return li;
  }
  /** v1.13: «● Investigador» (o los de la mesa) bajo el título en el panel de tareas. */
  function lineaEquipo(t, tx) {
    if (!esEquipo(t)) return;
    const d = document.createElement('span'); d.className = 'tp-esps';
    for (const id of esMesa(t) ? t.esps : [t.esp || t.esps?.[0]]) {
      const x = info(id), s = document.createElement('span'); s.className = 'tp-esp'; s.style.setProperty('--ce', x.color);
      s.innerHTML = iconoSvg(x.icono) + '<span></span>'; s.lastChild.textContent = x.nombre + (esMesa(t) && !t.fin && t.esp === id ? ' · habla' : '');
      d.appendChild(s);
    }
    tx.insertBefore(d, tx.children[1] || null);
  }
  async function cancelar(t) {
    if (t.fin || t.cancelando) return;
    confirmando = null; t.cancelando = true; t.msg = '';
    pintar(t);
    try {
      const r = await cmd('tarea.cancelar', {tarea_id: t.id});
      log && log(`tarea.cancelar ${t.id} → cancelada=${r.cancelada}`);
      if (!r.cancelada && !t.fin) { t.cancelando = false; t.msg = 'Jarvis no pudo cancelarla (quizá ya estaba terminando).'; }
    } catch (e) {
      t.cancelando = false;
      if (!t.fin) t.msg = codigo(e) === 'invalido' ? 'Esa tarea ya no está en curso.' : 'No se pudo cancelar: ' + errorLegible(e);
      log && log(`tarea.cancelar ${t.id} error ${codigo(e)}`);
    }
    pintar(t);
  }
  /** v1.18 (F): Pausar / Reanudar un análisis. La confirmación real llega con `tarea.progreso` `pausada` / `reanudada`. */
  async function pausar(t) {
    if (t.fin || t.pausando || !esAnalisis(t)) return;
    const quiere = t.pausada ? 'tarea.reanudar' : 'tarea.pausar';
    t.pausando = true; t.msg = ''; pintar(t);
    try {
      const r = await cmd(quiere, {tarea_id: t.id});
      log && log(`${quiere} ${t.id} → ok=${r.ok} estado=${r.estado || '-'}`);
      if (r.ok) { if (r.estado === 'pausada') t.pausada = true; else if (r.estado) t.pausada = false; }
      else t.msg = t.pausada ? 'Jarvis no pudo reanudarla.' : 'Jarvis no pudo pausarla (quizá ya estaba terminando).';
    } catch (e) {
      t.msg = codigo(e) === 'desconocido' ? 'Esta versión de Jarvis no puede pausar análisis.' : 'No se pudo: ' + errorLegible(e);
      log && log(`${quiere} ${t.id} error ${codigo(e)}`);
    }
    t.pausando = false;
    pintar(t);
  }
  function ver(t) {
    if (!t.fin?.texto) return;
    cerrar();
    verTexto(t.fin.texto, t.titulo);
    log && log(`tarea ver respuesta ${t.id} (${t.fin.texto.length} car.)`);
  }
  function abrir() {
    if (!panel.hidden) { listar(); return; }
    focoPanel = document.activeElement;
    panel.hidden = false; velo.hidden = false; btn.setAttribute('aria-expanded', 'true');
    sinVer = 0; pintarChip();
    pintarPanel();
    $('ptar-x').focus();
    listar();
  }
  function cerrar() {
    if (panel.hidden) return false;
    panel.hidden = true; confirmando = null;
    velo.hidden = ['pflu', 'parts', 'visor'].every((id) => $(id)?.hidden ?? true);
    btn.setAttribute('aria-expanded', 'false');
    (focoPanel && document.contains(focoPanel) ? focoPanel : btn).focus();
    return true;
  }
  btn.addEventListener('click', () => (panel.hidden ? abrir() : cerrar()));
  $('ptar-x').addEventListener('click', cerrar);
  $('ptar-act').addEventListener('click', listar);
  velo.addEventListener('click', () => { if (!panel.hidden) cerrar(); });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (confirmando) { confirmando = null; pintarPanel(); } else cerrar(); }
    else if (e.key === 'Tab') {
      const f = [...panel.querySelectorAll('button')].filter((x) => x.offsetParent && !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });

  // ================= autotest (JARVIS_UI_AUTOTEST «!tar:<acción>[:arg]») =================
  function pasoPrueba(accion, arg) {
    const n = Number(arg) || 0;
    switch (accion) {
      case 'panel': abrir(); return 600;
      case 'cerrarpanel': cerrar(); return 200;
      case 'curso': return enCurso().filter((t) => t.estado !== 'en_cola').length >= (n || 1) ? 200 : -1;
      case 'cola': return enCurso().some((t) => t.estado === 'en_cola') ? 200 : -1;
      case 'herramienta': return enCurso().some((t) => t.herramienta && (!arg || nombreBase(t.herramienta) === arg)) ? 200 : -1;
      case 'fase': return enCurso().some((t) => t.fase === arg) ? 200 : -1;
      case 'habla': return enCurso().some((t) => t.esp === arg) ? 200 : -1;          // v1.13: en la mesa habla <id>
      case 'sintesis': return enCurso().some((t) => t.sintesis) ? 200 : -1;           // v1.13: Jarvis prepara la síntesis
      // solo las terminadas por un tarea.fin de esta sesión (no las recientes que trae tarea.listar); la más reciente sin ver aún
      case 'fin': { const t = recientes().find((x) => x.fin.vivo && !x.fin.vista && (!arg || x.fin.resultado === arg)); if (!t) return -1; t.fin.vista = true; return 200; }
      case 'nfin': return recientes().length >= n ? 200 : -1;
      // v1.18 (F): «!tar:etapa:n» espera a un análisis en la etapa n; «!tar:pausar» / «!tar:pausada:0|1»; «!tar:informe» (panel) e
      // «!tar:informeburbuja» abren el informe; «!tar:avance» registra lo que se ve del análisis en el panel
      case 'etapa': return enCurso().some((t) => conEtapas(t) && t.etapaN >= (n || 1)) ? 200 : -1;
      case 'pausar': { const b = panel.querySelector('.tp-pausa:not([hidden]):not(:disabled)'); if (!b || panel.hidden) return -1; b.click(); return 500; }
      case 'pausada': return enCurso().some((t) => esAnalisis(t) && t.pausada === (arg === '1')) ? 200 : -1;
      case 'informe': { const b = panel.querySelector('.tp-inf:not([hidden])'); if (!b || panel.hidden) return -1; b.click(); return 1200; }
      case 'informeburbuja': { const b = [...document.querySelectorAll('.tbg-inf:not([hidden])')].at(-1); if (!b) return -1; b.click(); return 1200; }
      case 'avance': {
        const li = panel.querySelector('.tp-i[data-id] .tp-an:not([hidden])')?.closest('.tp-i'); if (!li) return -1;
        log && log(`tarea avance ${li.dataset.id} fase=«${li.querySelector('.tp-fase').textContent}» extra=«${li.querySelector('.an-extra').textContent}» barra=${li.querySelector('.an-barra').getAttribute('aria-valuenow') || '-'} pausa=«${li.querySelector('.tp-pausa').textContent}»`);
        return 200;
      }
      case 'cancelar': { const b = panel.querySelectorAll('.tp-cancel')[n]; if (!b || panel.hidden) return -1; b.click(); return 300; }
      case 'cancelar-no': { const b = panel.querySelector('.tp-conf:not([hidden]) .tp-no'); if (!b) return -1; b.click(); return 300; }
      case 'cancelar-si': { const b = panel.querySelector('.tp-conf:not([hidden]) .tp-si'); if (!b) return -1; b.click(); return 500; }
      case 'ver': { const b = [...panel.querySelectorAll('.tp-ver')].filter((x) => !x.hidden)[n]; if (!b) return -1; b.click(); return 500; }
      case 'verburbuja': { const b = [...document.querySelectorAll('.tbg-acc:not([hidden]) .tbg-ver')].at(-1); if (!b) return -1; b.click(); return 500; }
      case 'burbuja': {   // desplaza la conversación hasta la última burbuja con tarea
        const el = [...document.querySelectorAll('.tbg')].at(-1); if (!el) return -1;
        const lg = $('log'); lg.style.scrollBehavior = 'auto'; lg.scrollTop = Math.max(0, el.closest('.burbuja').offsetTop - lg.offsetTop - 60); lg.style.scrollBehavior = ''; return 300;
      }
      default: return 0;
    }
  }

  return {
    evento(nombre, d) {
      if (nombre === 'tarea.inicio') inicio(d);
      else if (nombre === 'tarea.progreso') progreso(d);
      else if (nombre === 'tarea.fin') fin(d);
      alEquipo && alEquipo(d);   // v1.13: el estado del equipo cambia con las tareas de especialistas
    },
    /** v1.13: título de una tarea (para «Trabajando: …» en el panel Equipo). */
    titulo: (id) => tareas.get(id)?.titulo || '',
    /** v1.13: repinta las burbujas y el panel (llegó el catálogo con nombres y colores). */
    repintar() { for (const t of tareas.values()) pintarBurbuja(t); if (!panel.hidden) pintarPanel(); },
    conexion(v) {
      conectado = v;
      if (v) listar();
      pintarChip();
      if (!panel.hidden) pintarPanel();
    },
    /** atencion.requerida {tipo:"tarea.fin", ref_id: tarea_id} → la burbuja de esa tarea. */
    tarjeta: (id) => (tareas.get(id)?.el?.isConnected ? tareas.get(id).el.closest('.burbuja') : null),
    /** ¿Esta burbuja de Jarvis ya tiene una tarea? (para no volver a elegirla como destino). */
    tieneTarea: (el) => !!el?.querySelector('.tbg'),
    abrir, cerrar,
    /** v1.18 (F): id del informe de una tarea de análisis terminada (para el nodo `tarea` del núcleo). */
    informe: (id) => tareas.get(id)?.artefacto || null,
    abierto: () => !panel.hidden,
    enCurso: () => enCurso().length,
    prueba: prueba ? pasoPrueba : null,
  };
}
