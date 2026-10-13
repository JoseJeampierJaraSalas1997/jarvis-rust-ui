// v1.10 — Flujos de trabajo (contrato app-v1 §v1.10 B): rutinas con nombre que Jeampier define y lanza cuando quiere
// («Jarvis, ejecuta mi flujo de cierre del día»).
// · Cabecera «Flujos» → panel con `flujo.listar` (nombre, descripción, nº de pasos, frases) y, por flujo, Ejecutar / Ver (`flujo.leer`:
//   parámetros y pasos) / Borrar (confirmación en línea → `flujo.borrar`). «Nuevo flujo» le pide a Jarvis que te entreviste.
// · `flujo.borrador {flujo_id, flujo}` → tarjeta en la conversación con el flujo EDITABLE en campos (nombre, descripción, frases,
//   preguntas de los parámetros, pasos numerados con su acción, instrucción y «confirmar antes»; subir/bajar/quitar/añadir pasos).
//   «Guardar flujo» (solo clic real, armado 1,2 s, sin foco automático) → `flujo.guardar {flujo_id, aprobado:true, flujo?}` (el flujo
//   solo sale si lo editaste); «Descartar» → `aprobado:false`. Nada se guarda sin tu clic.
// · `flujo.progreso {ejecucion_id, flujo, paso_id, titulo, estado, detalle?}` → panel HUD abajo a la izquierda con la lista de pasos y
//   su estado (icono y color), el paso actual destacado, barra, «paso N de M» y Cancelar (con confirmación → `flujo.cancelar`). La
//   cabecera muestra «Flujo 2/5». `flujo.fin {ejecucion_id, resultado, resumen}` → el panel pasa a ✓/◐/■/✕ y queda en la conversación
//   una tarjeta con el resumen.
// · Ejecutar desde el panel: `flujo.ejecutar {flujo_id}`; si el backend no lo admite (`desconocido`), se le pide por texto
//   («Ejecuta mi flujo «X»»), que es la vía del contrato (`flujo_ejecutar`). Jarvis pregunta los parámetros con `turno.pregunta`.
import {renderMarkdown} from './md.js';
import {duracionLegible} from './deleg.js';

export const ACCIONES = {
  conversar: 'Conversar', buscar_web: 'Búsqueda web', tarea_agente: 'Tarea (agente)', crear_artefacto: 'Crear artefacto',
  delegar_desarrollo: 'Desarrollo (Claude Code)', info_sistema: 'Info del sistema', cambiar_ajuste: 'Ajuste del sistema',
  ver_pantalla: 'Ver la pantalla', recordar: 'Recordar', consultar_conocimiento: 'Consultar lo estudiado', reunion_iniciar: 'Empezar reunión',
};
export const etiquetaAccion = (a) => ACCIONES[a] || String(a || '').replace(/_/g, ' ');
export const TIPOS_PARAM = {texto: 'Texto', numero: 'Número', fecha: 'Fecha', opcion: 'Opción'};
export const ESTADOS_PASO = {
  pendiente: 'Pendiente', en_curso: 'En curso', esperando_confirmacion: 'Esperando tu confirmación', hecho: 'Hecho', error: 'Error', omitido: 'Omitido',
};
export const RESULTADOS = {
  ok: {badge: '✓ TERMINADO', titulo: 'Flujo terminado', e: 'ok'}, parcial: {badge: '◐ PARCIAL', titulo: 'Flujo terminado a medias', e: 'parcial'},
  cancelado: {badge: '■ CANCELADO', titulo: 'Flujo cancelado', e: 'can'}, error: {badge: '✕ ERROR', titulo: 'El flujo falló', e: 'err'},
};

/** Marcadores `{parametro}` y `{resultado.<id>}` de una instrucción. */
export function plantillas(instr) {
  const out = [];
  for (const m of String(instr || '').matchAll(/\{\s*([^{}\s]+)\s*\}/g)) {
    const k = m[1];
    out.push(k.startsWith('resultado.') ? {tipo: 'resultado', nombre: k.slice(10)} : {tipo: 'param', nombre: k});
  }
  return out;
}
/** «a; b ;; c» o una por línea → ['a','b','c'] sin repetir (sin distinguir mayúsculas). */
export function frasesDeTexto(t) {
  const vistas = new Set(), out = [];
  for (const f of String(t || '').split(/[;\n]/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    const k = f.toLowerCase(); if (!vistas.has(k)) { vistas.add(k); out.push(f); }
  }
  return out.slice(0, 20);
}
/** Errores que impiden guardar y avisos (marcadores desconocidos) de un flujo editado. */
export function validarFlujo(f) {
  const errores = [], avisos = [];
  if (!String(f?.nombre || '').trim()) errores.push('Ponle un nombre al flujo.');
  const pasos = Array.isArray(f?.pasos) ? f.pasos : [];
  if (!pasos.length) errores.push('El flujo necesita al menos un paso.');
  const params = new Set((f?.parametros || []).map((p) => p.nombre));
  for (const p of f?.parametros || []) {
    if (!String(p.pregunta || '').trim()) errores.push(`Falta la pregunta del parámetro «${p.nombre}».`);
    if (p.tipo === 'opcion' && !(p.opciones || []).length) errores.push(`El parámetro «${p.nombre}» es de opción y no tiene opciones.`);
  }
  const vistos = new Set();
  pasos.forEach((p, i) => {
    const n = i + 1;
    if (!String(p.titulo || '').trim()) errores.push(`El paso ${n} no tiene título.`);
    if (!String(p.instruccion || '').trim()) errores.push(`El paso ${n} no tiene instrucción.`);
    if (!ACCIONES[p.accion]) errores.push(`El paso ${n} tiene una acción desconocida.`);
    for (const m of plantillas(p.instruccion)) {
      if (m.tipo === 'param' && !params.has(m.nombre)) avisos.push(`Paso ${n}: {${m.nombre}} no es un parámetro del flujo.`);
      if (m.tipo === 'resultado' && !vistos.has(m.nombre)) avisos.push(`Paso ${n}: {resultado.${m.nombre}} no es de un paso anterior.`);
    }
    vistos.add(p.id);
  });
  return {errores, avisos};
}
/** Id libre para un paso nuevo: p1, p2… */
export function nuevoIdPaso(pasos) { let i = (pasos?.length || 0) + 1; const ids = new Set((pasos || []).map((p) => p.id)); while (ids.has(`p${i}`)) i++; return `p${i}`; }
/** Forma canónica (para saber si se editó): solo los campos del contrato, en orden. */
export function canonico(f) {
  return {
    nombre: String(f?.nombre || '').replace(/\s+/g, ' ').trim(), descripcion: String(f?.descripcion || '').trim(), frases: [...(f?.frases || [])],
    parametros: (f?.parametros || []).map((p) => ({nombre: p.nombre, pregunta: String(p.pregunta || '').replace(/\s+/g, ' ').trim(), tipo: p.tipo || 'texto',
      ...(p.tipo === 'opcion' ? {opciones: [...(p.opciones || [])]} : {})})),
    pasos: (f?.pasos || []).map((p) => ({id: p.id, titulo: String(p.titulo || '').replace(/\s+/g, ' ').trim(), accion: p.accion,
      instruccion: String(p.instruccion || '').trim(), confirmar: !!p.confirmar})),
  };
}
/** Progreso de una ejecución: {hechos, total, actual (1..n o 0), pc}. «Hechos» incluye omitidos. */
export function cuentaPasos(pasos, total) {
  const n = Math.max(Number(total) || 0, pasos.length);
  const hechos = pasos.filter((p) => p.estado === 'hecho' || p.estado === 'omitido').length;
  let i = pasos.findIndex((p) => p.estado === 'en_curso' || p.estado === 'esperando_confirmacion' || p.estado === 'error');
  if (i < 0) i = Math.min(pasos.length - 1, hechos);
  return {hechos, total: n, actual: n ? i + 1 : 0, pc: n ? Math.round(100 * hechos / n) : 0};
}

const ICO = {
  flujo: '<circle cx="3.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12.5" cy="8" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.3 3.5h3.2a2 2 0 012 2v.7M5.3 12.5h3.2a2 2 0 002-2v-.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  play: '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>',
  ojo: '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="currentColor"/>',
  papelera: '<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  mas: '<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  arriba: '<path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  abajo: '<path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  x: '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  guardar: '<path d="M3 2.5h8.2L13.5 4.8v8.7H3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M5.5 2.5v3.2h4.5V2.5M5 13.5V9.5h6v4" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  // estados de un paso
  pendiente: '<circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 2.2"/>',
  en_curso: '<circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="1.8"/><path d="M8 2.8a5.2 5.2 0 015.2 5.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  esperando_confirmacion: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="5.9" y="5.3" width="1.5" height="5.4" rx=".6" fill="currentColor"/><rect x="8.6" y="5.3" width="1.5" height="5.4" rx=".6" fill="currentColor"/>',
  hecho: '<circle cx="8" cy="8" r="6" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.3"/><path d="M5.2 8.3l2 2 3.8-4.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  error: '<circle cx="8" cy="8" r="6" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.3"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  omitido: '<path d="M3 8h7.5M8 5l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M13 4v8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
};
export const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k] || ''}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const ARMADO_MS = 1200;

export function iniciarFlujos({cmd, errorLegible, agregar, decir, logEl, log, prueba, alCambiar}) {
  const $ = (id) => document.getElementById(id);
  const borradores = new Map();     // flujo_id → {el, original, estado, armado, ...}
  const ejecuciones = new Map();    // ejecucion_id → {id, nombre, pasos:[{id,titulo,estado,detalle}], total, t0, fin}
  let lista = null, conectado = false, actual = null, ocultoEj = false, confirmando = false, msgEj = '', tFin = 0, focoPanel = null;

  // ================= borrador (tarjeta editable) =================
  function crearBorrador({flujo_id, flujo}) {
    const prev = borradores.get(flujo_id);
    if (prev && prev.estado === 'pendiente') prev.el.remove();   // un borrador nuevo del mismo flujo sustituye al anterior
    const b = {id: flujo_id, original: canonico(flujo), f: structuredClone(canonico(flujo)), estado: 'pendiente', armado: performance.now() + ARMADO_MS, msg: '', msgTipo: ''};
    const el = h('article', 'fcard');
    b.el = el;
    el.innerHTML = `
      <header class="dc-h">${svg('flujo')}<span class="dc-k">FLUJO DE TRABAJO · BORRADOR</span><span class="fl-ed" hidden>EDITADO</span></header>
      <h3 class="dc-t" tabindex="-1">Revisa el flujo antes de guardarlo</h3>
      <p class="fl-sub">Puedes cambiar cualquier campo. No se guarda nada hasta que pulses «Guardar flujo».</p>
      <div class="fl-campos">
        <label class="fl-l fl-l-nom"><span>Nombre</span><input class="fl-nombre" maxlength="120" autocomplete="off"></label>
        <label class="fl-l"><span>Descripción</span><textarea class="fl-desc" rows="2" maxlength="1000"></textarea></label>
        <label class="fl-l"><span>Frases para lanzarlo <small>(sepáralas con «;»)</small></span><input class="fl-frases" autocomplete="off"></label>
      </div>
      <section class="fl-sec fl-params" hidden><h4>PARÁMETROS <small>· te los preguntaré cada vez</small></h4><ul class="fl-plist"></ul></section>
      <section class="fl-sec"><h4>PASOS <small class="fl-npasos"></small></h4><ol class="fl-pasos"></ol>
        <button type="button" class="mini fl-add">${svg('mas')}<span>Añadir paso</span></button></section>
      <ul class="fl-avisos" role="status" aria-live="polite"></ul>
      <p class="dc-sello" role="status" hidden></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec fl-no">Descartar</button><button type="button" class="btn fl-si">${svg('guardar')}<span>Guardar flujo</span></button></div>`;
    const q = (x) => el.querySelector(x);
    q('.fl-nombre').value = b.f.nombre;
    q('.fl-desc').value = b.f.descripcion;
    q('.fl-frases').value = b.f.frases.join('; ');
    q('.fl-nombre').addEventListener('input', (e) => { b.f.nombre = e.target.value; cambio(b); });
    q('.fl-desc').addEventListener('input', (e) => { b.f.descripcion = e.target.value; cambio(b); });
    q('.fl-frases').addEventListener('input', (e) => { b.f.frases = frasesDeTexto(e.target.value); cambio(b); });
    pintarParams(b);
    pintarPasos(b);
    q('.fl-add').addEventListener('click', () => {
      b.f.pasos.push({id: nuevoIdPaso(b.f.pasos), titulo: '', accion: 'conversar', instruccion: '', confirmar: false});
      pintarPasos(b); cambio(b);
      el.querySelector('.fl-pasos li:last-child .fl-ptit')?.focus();
    });
    q('.fl-si').addEventListener('click', (e) => { if (e.isTrusted) guardar(b); });
    q('.fl-no').addEventListener('click', (e) => { if (e.isTrusted) descartar(b); });
    borradores.set(flujo_id, b);
    agregar(el);
    cambio(b, false);
    setTimeout(() => pintarBorrador(b), ARMADO_MS + 30);
    log && log(`flujo.borrador ${flujo_id} pasos=${b.f.pasos.length} parametros=${b.f.parametros.length}`);
  }
  function pintarParams(b) {
    const sec = b.el.querySelector('.fl-params'), ul = b.el.querySelector('.fl-plist');
    sec.hidden = !b.f.parametros.length;
    ul.replaceChildren();
    for (const p of b.f.parametros) {
      const li = h('li', 'fl-par');
      li.innerHTML = `<code class="fl-pn"></code><input class="fl-pp" maxlength="300" aria-label="Pregunta"><select class="fl-pt" aria-label="Tipo"></select><input class="fl-po" placeholder="Opciones separadas por «;»" aria-label="Opciones">`;
      li.querySelector('.fl-pn').textContent = `{${p.nombre}}`;
      const pp = li.querySelector('.fl-pp'), pt = li.querySelector('.fl-pt'), po = li.querySelector('.fl-po');
      pp.value = p.pregunta;
      for (const [k, v] of Object.entries(TIPOS_PARAM)) { const o = h('option', null, v); o.value = k; pt.appendChild(o); }
      pt.value = p.tipo; po.value = (p.opciones || []).join('; '); po.hidden = p.tipo !== 'opcion';
      pp.addEventListener('input', () => { p.pregunta = pp.value; cambio(b); });
      pt.addEventListener('change', () => { p.tipo = pt.value; po.hidden = p.tipo !== 'opcion'; if (p.tipo === 'opcion') p.opciones = frasesDeTexto(po.value); else delete p.opciones; cambio(b); });
      po.addEventListener('input', () => { p.opciones = frasesDeTexto(po.value); cambio(b); });
      ul.appendChild(li);
    }
  }
  function pintarPasos(b) {
    const ol = b.el.querySelector('.fl-pasos');
    ol.replaceChildren();
    b.f.pasos.forEach((p, i) => {
      const li = h('li', 'fl-paso');
      li.innerHTML = `<span class="fl-n" aria-hidden="true"></span><div class="fl-pc">
          <div class="fl-pf"><input class="fl-ptit" maxlength="200" aria-label="Título del paso"><select class="fl-pa" aria-label="Acción"></select></div>
          <textarea class="fl-pi" rows="2" maxlength="4000" aria-label="Instrucción"></textarea>
          <div class="fl-pie"><label class="fl-conf"><input type="checkbox"><span>Preguntarme antes de este paso</span></label>
            <span class="fl-herr"><button type="button" class="x fl-up" title="Subir">${svg('arriba')}</button><button type="button" class="x fl-down" title="Bajar">${svg('abajo')}</button><button type="button" class="x fl-del" title="Quitar el paso">${svg('x')}</button></span></div></div>`;
      const q = (x) => li.querySelector(x);
      q('.fl-n').textContent = String(i + 1);
      q('.fl-ptit').value = p.titulo;
      const sa = q('.fl-pa');
      for (const [k, v] of Object.entries(ACCIONES)) { const o = h('option', null, v); o.value = k; sa.appendChild(o); }
      if (!ACCIONES[p.accion]) { const o = h('option', null, etiquetaAccion(p.accion)); o.value = p.accion; sa.appendChild(o); }
      sa.value = p.accion;
      q('.fl-pi').value = p.instruccion;
      q('.fl-conf input').checked = !!p.confirmar;
      q('.fl-ptit').setAttribute('aria-label', `Título del paso ${i + 1}`);
      q('.fl-ptit').addEventListener('input', (e) => { p.titulo = e.target.value; cambio(b); });
      sa.addEventListener('change', () => { p.accion = sa.value; cambio(b); });
      q('.fl-pi').addEventListener('input', (e) => { p.instruccion = e.target.value; cambio(b); });
      q('.fl-conf input').addEventListener('change', (e) => { p.confirmar = e.target.checked; cambio(b); });
      const mover = (d) => { const j = i + d; if (j < 0 || j >= b.f.pasos.length) return; [b.f.pasos[i], b.f.pasos[j]] = [b.f.pasos[j], b.f.pasos[i]]; pintarPasos(b); cambio(b); };
      q('.fl-up').disabled = i === 0; q('.fl-down').disabled = i === b.f.pasos.length - 1;
      q('.fl-up').addEventListener('click', () => mover(-1));
      q('.fl-down').addEventListener('click', () => mover(1));
      q('.fl-del').addEventListener('click', () => { b.f.pasos.splice(i, 1); pintarPasos(b); cambio(b); });
      ol.appendChild(li);
    });
    b.el.querySelector('.fl-npasos').textContent = `· ${b.f.pasos.length} paso${b.f.pasos.length === 1 ? '' : 's'}`;
  }
  const editado = (b) => JSON.stringify(canonico(b.f)) !== JSON.stringify(b.original);
  function cambio(b, pintar = true) {
    const {errores, avisos} = validarFlujo(b.f);
    b.errores = errores;
    const ul = b.el.querySelector('.fl-avisos');
    ul.replaceChildren(...[...errores.map((t) => h('li', 'err', t)), ...avisos.map((t) => h('li', 'warn', t))].slice(0, 6));
    if (pintar !== false) pintarBorrador(b);
  }
  function pintarBorrador(b) {
    const el = b.el, q = (x) => el.querySelector(x), pend = b.estado === 'pendiente';
    el.dataset.e = b.estado;
    q('.fl-ed').hidden = !editado(b);
    for (const x of el.querySelectorAll('input, textarea, select, .fl-add, .fl-herr button')) {
      if (!pend) x.disabled = true;
    }
    q('.fl-si').disabled = !pend || !conectado || performance.now() < b.armado || b.errores?.length > 0;
    q('.fl-si').lastChild.textContent = b.estado === 'enviando' ? 'Guardando…' : 'Guardar flujo';
    q('.fl-no').disabled = !pend || !conectado;
    const sellos = {guardado: ['✓ Guardado. Lánzalo cuando quieras: «Jarvis, ejecuta mi flujo …» o desde «Flujos» en la cabecera.', 'ok'],
      descartado: ['Descartado — no se guardó nada.', 'info'], invalido: ['Este borrador ya no es válido (caducó o ya se respondió). No se guardó nada.', 'warn']};
    const s = sellos[b.estado], sello = q('.dc-sello');
    sello.hidden = !s;
    if (s) { sello.dataset.t = s[1]; sello.textContent = b.estado === 'guardado' ? s[0].replace('…', `«${canonico(b.f).nombre}»`) : s[0]; }
    q('.dc-acc').hidden = !!s;
    const m = q('.dc-msg');
    m.textContent = b.msg || (!conectado && pend ? 'Sin conexión con Jarvis.' : '');
    m.dataset.t = b.msg ? b.msgTipo : 'info';
  }
  async function guardar(b) {
    if (b.estado !== 'pendiente' || !conectado || performance.now() < b.armado || b.errores?.length) return false;
    const ed = editado(b), f = canonico(b.f);
    b.estado = 'enviando'; b.msg = ''; pintarBorrador(b);
    try {
      await cmd('flujo.guardar', {flujo_id: b.id, aprobado: true, ...(ed ? {flujo: f} : {})});
      b.estado = 'guardado'; lista = null;
      log && log(`flujo.guardar ${b.id} aprobado editado=${ed}`);
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'invalido' && !String(e).includes('flujo.')) b.estado = 'invalido';
      else { b.estado = 'pendiente'; b.msg = errorLegible(e); b.msgTipo = 'err'; }
      log && log(`flujo.guardar ${b.id} error ${cod}`);
    }
    pintarBorrador(b);
    return b.estado === 'guardado';
  }
  async function descartar(b) {
    if (b.estado !== 'pendiente' || !conectado) return;
    b.estado = 'enviando'; pintarBorrador(b);
    try { await cmd('flujo.guardar', {flujo_id: b.id, aprobado: false}); b.estado = 'descartado'; }
    catch (e) { const cod = String(e).split(':')[0].trim(); if (cod === 'invalido') b.estado = 'invalido'; else { b.estado = 'pendiente'; b.msg = errorLegible(e); b.msgTipo = 'err'; } }
    pintarBorrador(b);
    log && log(`flujo.guardar ${b.id} descartado → ${b.estado}`);
  }

  // ================= panel «Flujos» =================
  const panel = $('pflu'), btn = $('flu'), velo = $('vvelo');
  async function listar() {
    const c = $('pflu-c');
    if (!lista) c.replaceChildren(h('p', 'dh-vacio', 'Cargando…'));
    try {
      lista = (await cmd('flujo.listar')).flujos;
      pintarLista();
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      c.replaceChildren(h('p', 'dh-vacio err', cod === 'desconocido' ? 'Esta versión de Jarvis aún no tiene flujos de trabajo.' : 'No pude cargar los flujos: ' + errorLegible(e)));
    }
    return lista;
  }
  function pintarLista() {
    const c = $('pflu-c');
    $('pflu-n').textContent = lista ? String(lista.length) : '';
    if (!lista?.length) {
      const p = h('div', 'dh-vacio fl-vacio');
      p.innerHTML = `${svg('flujo')}<p>Aún no tienes flujos.</p><p>Un flujo es una rutina con nombre que lanzas cuando quieres. Dile a Jarvis <b>«crea un flujo para el cierre del día»</b> o pulsa <b>Nuevo flujo</b>: te hará unas preguntas y te enseñará el borrador antes de guardarlo.</p>`;
      c.replaceChildren(p); return;
    }
    const ol = h('ol', 'fl-lista');
    for (const f of lista) {
      const li = h('li', 'fl-i'); li.dataset.id = f.flujo_id;
      li.innerHTML = `<div class="fl-it">${svg('flujo')}<div class="fl-tx"><b></b><small></small><p></p><span class="fl-fr"></span></div>
        <div class="fl-acc"><button type="button" class="mini prim fl-ej">${svg('play')}<span>Ejecutar</span></button>
          <button type="button" class="mini fl-ver" aria-expanded="false">${svg('ojo')}<span>Ver</span></button>
          <button type="button" class="mini peligro fl-bor">${svg('papelera')}<span>Borrar</span></button></div></div>
        <div class="fl-bconf" role="alertdialog" hidden><span></span><button type="button" class="mini fl-bno">No</button><button type="button" class="mini peligro fl-bsi">Sí, borrar</button></div>
        <div class="fl-det" hidden></div><p class="fl-imsg" role="status"></p>`;
      const q = (x) => li.querySelector(x);
      q('b').textContent = f.nombre;
      q('small').textContent = `${f.n_pasos} paso${f.n_pasos === 1 ? '' : 's'}`;
      q('.fl-tx p').textContent = f.descripcion || '';
      q('.fl-tx p').hidden = !f.descripcion;
      for (const fr of f.frases.slice(0, 4)) q('.fl-fr').appendChild(h('span', 'fl-frase', `«${fr}»`));
      q('.fl-ej').addEventListener('click', () => ejecutar(f, li));
      q('.fl-ver').addEventListener('click', () => verDetalle(f, li));
      q('.fl-bor').addEventListener('click', () => { q('.fl-bconf span').textContent = `¿Borrar «${f.nombre}»? No se puede deshacer.`; q('.fl-bconf').hidden = false; q('.fl-bno').focus(); });
      q('.fl-bno').addEventListener('click', () => { q('.fl-bconf').hidden = true; q('.fl-bor').focus(); });
      q('.fl-bsi').addEventListener('click', (e) => { if (e.isTrusted) borrar(f, li); });
      ol.appendChild(li);
    }
    c.replaceChildren(ol);
  }
  async function leer(id) { return (await cmd('flujo.leer', {flujo_id: id})).flujo; }
  async function verDetalle(f, li) {
    const det = li.querySelector('.fl-det'), b = li.querySelector('.fl-ver');
    if (!det.hidden) { det.hidden = true; b.setAttribute('aria-expanded', 'false'); return; }
    det.hidden = false; b.setAttribute('aria-expanded', 'true');
    det.replaceChildren(h('p', 'fl-cargando', 'Cargando…'));
    try {
      const fl = await leer(f.flujo_id);
      det.replaceChildren();
      if (fl.parametros.length) {
        det.appendChild(h('h5', null, 'PARÁMETROS'));
        const ul = h('ul', 'fl-dpar');
        for (const p of fl.parametros) { const x = h('li'); x.append(h('code', null, `{${p.nombre}}`), h('span', null, p.pregunta), h('em', null, TIPOS_PARAM[p.tipo] + (p.opciones?.length ? `: ${p.opciones.join(' / ')}` : ''))); ul.appendChild(x); }
        det.appendChild(ul);
      }
      det.appendChild(h('h5', null, 'PASOS'));
      const ol = h('ol', 'fl-dpasos');
      for (const p of fl.pasos) {
        const x = h('li'); const cab = h('div', 'fl-dcab');
        cab.append(h('b', null, p.titulo), h('span', 'fl-acc-chip', etiquetaAccion(p.accion)));
        if (p.confirmar) cab.appendChild(h('span', 'fl-conf-chip', 'confirma antes'));
        x.append(cab, h('p', null, p.instruccion)); ol.appendChild(x);
      }
      det.appendChild(ol);
    } catch (e) { det.replaceChildren(h('p', 'fl-cargando err', 'No pude leer el flujo: ' + errorLegible(e))); }
  }
  async function borrar(f, li) {
    const m = li.querySelector('.fl-imsg');
    try {
      await cmd('flujo.borrar', {flujo_id: f.flujo_id});
      log && log(`flujo.borrar ${f.flujo_id} ok`);
      await listar();
    } catch (e) { m.textContent = errorLegible(e); li.querySelector('.fl-bconf').hidden = true; log && log(`flujo.borrar ${f.flujo_id} error`); }
  }
  async function ejecutar(f, li) {
    const m = li?.querySelector('.fl-imsg');
    try {
      await cmd('flujo.ejecutar', {flujo_id: f.flujo_id});
      log && log(`flujo.ejecutar ${f.flujo_id} ok`);
      cerrarPanel();
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'desconocido' && decir) {   // backend sin el comando: la vía del contrato es por voz/texto
        cerrarPanel(); decir(`Ejecuta mi flujo «${f.nombre}»`);
        log && log(`flujo.ejecutar ${f.flujo_id} → por texto`);
      } else if (m) m.textContent = errorLegible(e);
    }
  }
  function abrirPanel() {
    if (!panel.hidden) return;
    focoPanel = document.activeElement;
    panel.hidden = false; velo.hidden = false; btn.setAttribute('aria-expanded', 'true');
    $('pflu-x').focus();
    listar();
  }
  function cerrarPanel() {
    if (panel.hidden) return false;
    panel.hidden = true; velo.hidden = !($('parts')?.hidden ?? true) || !($('visor')?.hidden ?? true) ? false : true;
    btn.setAttribute('aria-expanded', 'false');
    (focoPanel && document.contains(focoPanel) ? focoPanel : btn).focus();
    return true;
  }
  btn.addEventListener('click', () => (panel.hidden ? abrirPanel() : cerrarPanel()));
  $('pflu-x').addEventListener('click', cerrarPanel);
  $('pflu-act').addEventListener('click', listar);
  $('pflu-nuevo').addEventListener('click', () => { cerrarPanel(); decir && decir('Quiero crear un flujo de trabajo nuevo'); });
  velo.addEventListener('click', () => { if (!panel.hidden) cerrarPanel(); });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrarPanel(); }
    else if (e.key === 'Tab') {
      const f = [...panel.querySelectorAll('button, input')].filter((x) => x.offsetParent && !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });

  // ================= ejecución en curso =================
  const pe = $('flujo'), chip = $('flub');
  async function completarPasos(ej) {
    // la lista completa de pasos (los que aún no empezaron como «pendiente») sale del flujo guardado
    try {
      const l = lista || await listar();
      const f = (l || []).find((x) => x.flujo_id === ej.nombre || x.nombre === ej.nombre);
      if (!f) return;
      const fl = await leer(f.flujo_id);
      ej.nombre = fl.nombre;
      const vistos = new Map(ej.pasos.map((p) => [p.id, p]));
      ej.pasos = fl.pasos.map((p) => vistos.get(p.id) || {id: p.id, titulo: p.titulo, estado: 'pendiente'})
        .concat(ej.pasos.filter((p) => !fl.pasos.some((x) => x.id === p.id)));
      ej.total = Math.max(ej.total || 0, ej.pasos.length);
      pintarEj();
    } catch (e) { /* sin lista: se ven los pasos a medida que llegan */ }
  }
  function progreso(d) {
    let ej = ejecuciones.get(d.ejecucion_id);
    if (!ej) {
      ej = {id: d.ejecucion_id, nombre: d.flujo, pasos: [], total: 0, t0: Date.now(), fin: null};
      ejecuciones.set(d.ejecucion_id, ej);
      if (ejecuciones.size > 20) ejecuciones.delete(ejecuciones.keys().next().value);
      actual = ej; ocultoEj = false; confirmando = false; msgEj = ''; clearTimeout(tFin);
      completarPasos(ej);
      log && log(`flujo.progreso nueva ejecución ${d.ejecucion_id}`);
    }
    if (ej.fin) return;
    let p = ej.pasos.find((x) => x.id === d.paso_id);
    if (!p) { p = {id: d.paso_id, titulo: d.titulo, estado: d.estado}; ej.pasos.push(p); }
    p.titulo = d.titulo || p.titulo; p.estado = d.estado; p.detalle = d.detalle || '';
    if (Number(d.total) > 0) ej.total = Number(d.total);
    if (actual !== ej && !actual?.fin) return pintarEj();
    actual = ej;
    pintarEj();
  }
  function terminar(d) {
    const ej = ejecuciones.get(d.ejecucion_id) || {id: d.ejecucion_id, nombre: 'Flujo', pasos: [], total: 0, t0: Date.now()};
    if (ej.fin) return;
    ej.fin = d; ej.dur = (Date.now() - ej.t0) / 1000;
    ejecuciones.set(d.ejecucion_id, ej);
    actual = ej; confirmando = false;
    pintarEj();
    const r = RESULTADOS[d.resultado] || RESULTADOS.ok;
    const el = h('article', 'fres');
    el.dataset.r = r.e;
    el.innerHTML = `<header class="dc-h">${svg('flujo')}<span class="dc-k">FLUJO DE TRABAJO</span><span class="dr-badge"></span></header>
      <h3 class="dc-t" tabindex="-1"></h3><div class="fres-md md"></div><ol class="fres-pasos"></ol><p class="fres-pie"></p>`;
    el.querySelector('.dr-badge').textContent = r.badge;
    el.querySelector('.dc-t').textContent = `${r.titulo}: ${ej.nombre}`;
    if (d.resumen) el.querySelector('.fres-md').appendChild(renderMarkdown(d.resumen)); else el.querySelector('.fres-md').remove();
    for (const p of ej.pasos) {
      const li = h('li'); li.dataset.e = p.estado;
      li.innerHTML = svg(p.estado);
      li.appendChild(h('span', null, p.titulo));
      li.title = ESTADOS_PASO[p.estado] || p.estado;
      el.querySelector('.fres-pasos').appendChild(li);
    }
    const c = cuentaPasos(ej.pasos, ej.total);
    el.querySelector('.fres-pie').textContent = `${c.hechos} de ${c.total} pasos · ${duracionLegible(ej.dur)}`;
    agregar(el);
    tFin = setTimeout(() => { if (actual === ej) { actual = null; pintarEj(); } }, 20000);
    log && log(`flujo.fin ${d.ejecucion_id} ${d.resultado}`);
  }
  function pintarEj() {
    const ej = actual, activo = !!ej;
    chip.hidden = !activo;
    pe.hidden = !activo || ocultoEj;
    document.body.classList.toggle('con-flujo', !pe.hidden);
    if (!pe.hidden) requestAnimationFrame(() => document.body.style.setProperty('--flujo-h', pe.offsetHeight + 'px'));
    alCambiar && alCambiar();
    if (!activo) return;
    const fin = ej.fin, r = fin ? (RESULTADOS[fin.resultado] || RESULTADOS.ok) : null;
    const c = cuentaPasos(ej.pasos, ej.total);
    const esperando = !fin && ej.pasos.some((p) => p.estado === 'esperando_confirmacion');
    const est = fin ? r.e : esperando ? 'espera' : 'curso';
    pe.dataset.e = est; chip.dataset.e = est;
    chip.querySelector('.fbt').textContent = fin ? r.badge.split(' ')[0] : `${c.actual}/${c.total}`;
    chip.setAttribute('aria-expanded', String(!pe.hidden));
    chip.setAttribute('aria-label', fin ? `Flujo ${ej.nombre}: ${r.titulo.toLowerCase()}` : `Flujo ${ej.nombre}: paso ${c.actual} de ${c.total}`);
    $('fe-k').textContent = fin ? r.badge.replace(/^\S+\s/, 'FLUJO ') : esperando ? 'FLUJO · ESPERA TU CONFIRMACIÓN' : 'FLUJO EN CURSO';
    $('fe-nombre').textContent = ej.nombre;
    $('fe-n').textContent = fin ? `${c.hechos} de ${c.total} pasos` : `paso ${c.actual} de ${c.total}`;
    const barra = $('fe-barra');
    barra.firstElementChild.style.width = `${fin && fin.resultado === 'ok' ? 100 : c.pc}%`;
    barra.setAttribute('aria-valuenow', String(c.pc));
    barra.setAttribute('aria-valuetext', fin ? r.titulo : `paso ${c.actual} de ${c.total}`);
    const ol = $('fe-pasos');
    ol.replaceChildren();
    ej.pasos.forEach((p, i) => {
      const li = h('li'); li.dataset.e = p.estado;
      if (!fin && i + 1 === c.actual) { li.classList.add('actual'); li.setAttribute('aria-current', 'step'); }
      li.innerHTML = `<span class="fe-ico" title="${ESTADOS_PASO[p.estado] || ''}">${svg(p.estado)}</span>`;
      const t = h('div', 'fe-tx'); t.appendChild(h('span', 'fe-tit', `${i + 1}. ${p.titulo}`));
      const det = p.estado === 'esperando_confirmacion' ? (p.detalle || 'Esperando tu confirmación (respóndele a Jarvis)') : p.detalle;
      if (det && (p.estado !== 'hecho' || !fin)) t.appendChild(h('small', 'fe-det', det));
      li.appendChild(t);
      li.setAttribute('aria-label', `Paso ${i + 1}: ${p.titulo}. ${ESTADOS_PASO[p.estado] || p.estado}`);
      ol.appendChild(li);
    });
    const res = $('fe-resumen');
    res.hidden = !fin?.resumen;
    res.textContent = fin?.resumen ? fin.resumen.replace(/[#*_`>]/g, '').slice(0, 280) : '';
    $('fe-acc').hidden = !!fin || confirmando;
    $('fe-conf').hidden = !!fin || !confirmando;
    $('fe-stop').disabled = !conectado;
    $('fe-msg').textContent = msgEj;
    $('fe-cerrar').hidden = !fin;
    // el paso actual a la vista dentro de la lista
    ol.querySelector('.actual')?.scrollIntoView({block: 'nearest'});
  }
  async function cancelar() {
    if (!actual || actual.fin) return;
    msgEj = '';
    try {
      await cmd('flujo.cancelar', {ejecucion_id: actual.id});
      confirmando = false;
      log && log(`flujo.cancelar ${actual.id} ok`);
      const ej = actual;   // el backend cierra con flujo.fin cancelado; si no llega, se retira igual
      setTimeout(() => { if (actual === ej && !ej.fin) terminar({ejecucion_id: ej.id, resultado: 'cancelado', resumen: ''}); }, 5000);
    } catch (e) { msgEj = errorLegible(e); }
    pintarEj();
  }
  $('fe-stop').addEventListener('click', () => { confirmando = true; pintarEj(); $('fe-no').focus(); });
  $('fe-no').addEventListener('click', () => { confirmando = false; pintarEj(); $('fe-stop').focus(); });
  $('fe-si').addEventListener('click', (e) => { if (e.isTrusted) cancelar(); });
  $('fe-min').addEventListener('click', () => { ocultoEj = true; pintarEj(); chip.focus(); });
  $('fe-cerrar').addEventListener('click', () => { clearTimeout(tFin); actual = null; pintarEj(); });
  chip.addEventListener('click', () => { ocultoEj = !ocultoEj; pintarEj(); });
  pe.addEventListener('keydown', (e) => { if (e.key === 'Escape' && confirmando) { e.preventDefault(); e.stopPropagation(); confirmando = false; pintarEj(); } });

  // ================= pruebas (solo JARVIS_UI_AUTOTEST) =================
  const ultimo = () => [...borradores.values()].at(-1);
  function pasoPrueba(accion, arg) {
    const b = ultimo();
    const item = () => panel.querySelectorAll('.fl-i')[Number(arg) || 0];
    switch (accion) {
      case 'panel': abrirPanel(); return 900;
      case 'cerrarpanel': cerrarPanel(); return 300;
      case 'lista': return lista && !panel.hidden && panel.querySelector('.fl-i') ? 200 : -1;
      case 'ver': { const li = item(); if (!li) return -1; verDetalle(lista[Number(arg) || 0], li); return 700; }
      case 'borrar': { const li = item(); if (!li) return -1; li.querySelector('.fl-bor').click(); return 300; }
      case 'borrar-si': { const li = panel.querySelector('.fl-bconf:not([hidden])')?.closest('.fl-i'); if (!li) return -1; borrar(lista.find((x) => x.flujo_id === li.dataset.id), li); return 700; }
      case 'ejecutar': { const li = item(); if (!li) return -1; ejecutar(lista[Number(arg) || 0], li); return 500; }
      case 'borrador': return b && b.estado === 'pendiente' && performance.now() >= b.armado ? 200 : -1;
      case 'verborrador': if (!b) return -1; logEl.style.scrollBehavior = 'auto';
        logEl.scrollTop = arg === 'fin' ? Math.max(0, b.el.offsetTop + b.el.offsetHeight - logEl.offsetTop - logEl.clientHeight + 12) : Math.max(0, b.el.offsetTop - logEl.offsetTop - 12 + (Number(arg) || 0));
        logEl.style.scrollBehavior = ''; return 300;
      case 'editar': { if (!b) return -1; const i = b.el.querySelector('.fl-nombre'); i.value = arg || (i.value + ' (editado)'); i.dispatchEvent(new Event('input')); return 200; }
      case 'confirmarpaso': { if (!b) return -1; const c = b.el.querySelectorAll('.fl-conf input')[Number(arg) || 0]; if (!c) return -1; c.click(); return 200; }
      case 'sintetico': if (!b) return -1; b.el.querySelector('.fl-si').click(); setTimeout(() => log && log(`flujo clic sintético → ${b.estado}`), 250); return 400;
      case 'guardar': if (!b) return -1; guardar(b); return 600;
      case 'descartar': if (!b) return -1; descartar(b); return 500;
      case 'guardado': return b && b.estado === 'guardado' ? 100 : -1;
      case 'progreso': return actual && !actual.fin && actual.pasos.some((p) => p.estado !== 'pendiente') ? 200 : -1;
      case 'paso': { const c = actual && cuentaPasos(actual.pasos, actual.total); return c && !actual.fin && c.hechos >= (Number(arg) || 1) ? 200 : -1; }
      case 'esperando': return actual && actual.pasos.some((p) => p.estado === 'esperando_confirmacion') ? 200 : -1;
      case 'detener': $('fe-stop').click(); return 300;
      case 'detener-si': cancelar(); return 600;
      case 'fin': return actual?.fin ? 200 : -1;
      default: return 0;
    }
  }
  return {
    evento(nombre, d) {
      if (nombre === 'flujo.borrador') crearBorrador(d);
      else if (nombre === 'flujo.progreso') progreso(d);
      else if (nombre === 'flujo.fin') terminar(d);
    },
    conexion(v) { conectado = v; for (const b of borradores.values()) pintarBorrador(b); if (actual) pintarEj(); },
    tarjeta: (id) => borradores.get(id)?.el || null,
    obstaculos: () => (pe.hidden ? [] : [pe.getBoundingClientRect()]),
    abierto: () => !panel.hidden,
    cerrar: cerrarPanel,
    prueba: prueba ? pasoPrueba : null,
  };
}
