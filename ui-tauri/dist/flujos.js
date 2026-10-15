// v1.10 — Flujos de trabajo (contrato app-v1 §v1.10 B; forma exacta del backend real `jarvis/flujos.py`): rutinas con nombre que
// Jeampier define y lanza cuando quiere («Jarvis, ejecuta mi flujo de cierre del día»).
// · Cabecera «Flujos» → panel con `flujo.listar` (nombre, descripción, nº de pasos, frases) y, por flujo, Ejecutar / Ver (`flujo.leer`:
//   parámetros y pasos) / Borrar. «Nuevo flujo» le pide a Jarvis que te entreviste.
// · `flujo.borrador {flujo_id, nonce, flujo, modo, caduca_ts}` → tarjeta en la conversación con el flujo EDITABLE en campos (nombre,
//   descripción, frases, preguntas de los parámetros, pasos numerados con su acción, instrucción y «confirmar antes»; subir/bajar/
//   quitar/añadir pasos) y la cuenta atrás hasta `caduca_ts` (30 min). «Guardar flujo» (solo clic real, armado 1,2 s, sin foco
//   automático) → `flujo.guardar {flujo_id, nonce, aprobado:true, flujo?}` (el flujo solo sale si lo editaste); «Descartar» →
//   `aprobado:false`. Las reglas del backend (límites, lista blanca, plantillas) se comprueban antes de enviar. Nada se guarda sin tu clic.
// · Borrar (dos fases, como el backend): «Borrar» en el panel SOLO pide el borrado (`flujo.borrar {flujo_id}` → `{solicitud_id,
//   pendiente}`); el backend publica `flujo.borrar.solicitud {solicitud_id, nonce, flujo_id, nombre, caduca_ts}` + `atencion.requerida`
//   y la app muestra una tarjeta de confirmación con el patrón anti-clic de solicitud.js → `flujo.borrar {solicitud_id, nonce,
//   aprobado}` → `{borrado, flujo_id}`; luego llega `atencion.resuelta`.
// · `flujo.progreso {ejecucion_id, flujo, flujo_id, paso_id, titulo, estado, detalle?, indice, total}` → panel HUD abajo a la
//   izquierda con la lista de pasos y su estado, el paso actual destacado, barra, «paso N de M» y Cancelar (con confirmación →
//   `flujo.cancelar`). `flujo.fin {ejecucion_id, resultado, resumen, flujo, flujo_id, duracion_s}` → ✓/◐/■/✕ y una tarjeta con el resumen.
// · Ejecutar desde el panel: `flujo.ejecutar {flujo_id}` → `{ejecucion_id}` (el HUD aparece al momento); solo si el backend no
//   tiene el comando (`desconocido`) se le pide por texto («Ejecuta mi flujo «X»»). Al conectar, `flujo.estado` recupera la
//   ejecución en curso (pasos, paso actual y qué espera).
import {renderMarkdown} from './md.js';
import {duracionLegible, mmss} from './deleg.js';
import {anclaDe} from './barra.js';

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

/** Límites del backend (`flujos.py` y `$defs/flujo` del esquema): lo que los supere, el backend lo rechaza (`invalido`). */
export const LIM = {nombre: 80, descripcion: 500, frases: 8, frase: 120, parametros: 8, pregunta: 300, opcionesMin: 2, opcionesMax: 4, opcion: 80,
  pasos: 20, titulo: 120, instruccion: 2000};
/** Qué espera una ejecución (`flujo.estado` / `flujo.listar` → `esperando`). */
export const ESPERAS = {parametro: 'Esperando tu respuesta a una pregunta', confirmar: 'Esperando que confirmes si sigo', error: 'Un paso falló: dime si lo reintento, lo salto o paro',
  solicitud: 'Esperando que confirmes una tarjeta en la conversación', elegir: 'Esperando que elijas una opción', continuar: 'Esperando para continuar'};

/** Marcadores `{parametro}` y `{resultado.<id>}` de una instrucción (forma laxa, para mostrar). */
export function plantillas(instr) {
  const out = [];
  for (const m of String(instr || '').matchAll(/\{\s*([^{}\s]+)\s*\}/g)) {
    const k = m[1];
    out.push(k.startsWith('resultado.') ? {tipo: 'resultado', nombre: k.slice(10)} : {tipo: 'param', nombre: k});
  }
  return out;
}
/** Marcadores como los lee el backend (`flujos.marcadores`): `{{`/`}}` = llave literal; `{x}` = marcador; una llave suelta o vacía
 *  es un error. → {lista: ['tema', 'resultado.p1'], error: null | texto}. */
export function marcadores(t) {
  const c = [...String(t || '')], lista = [];
  for (let i = 0; i < c.length;) {
    if ((c[i] === '{' && c[i + 1] === '{') || (c[i] === '}' && c[i + 1] === '}')) { i += 2; continue; }
    if (c[i] === '}') return {lista, error: 'tiene una «}» suelta (usa «}}» para escribir una llave)'};
    if (c[i] === '{') {
      let j = i + 1; while (j < c.length && c[j] !== '{' && c[j] !== '}') j++;
      if (c[j] !== '}') return {lista, error: 'tiene una «{» sin cerrar (usa «{{» para escribir una llave)'};
      const m = c.slice(i + 1, j).join('').trim();
      if (!m) return {lista, error: 'tiene unas llaves vacías «{}»'};
      lista.push(m); i = j + 1; continue;
    }
    i++;
  }
  return {lista, error: null};
}
/** «a; b ;; c» o una por línea → ['a','b','c'] sin repetir (sin distinguir mayúsculas). */
export function frasesDeTexto(t) {
  const vistas = new Set(), out = [];
  for (const f of String(t || '').split(/[;\n]/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    const k = f.toLowerCase(); if (!vistas.has(k)) { vistas.add(k); out.push(f); }
  }
  return out.slice(0, 20);
}
const largo = (x) => [...String(x || '').replace(/\s+/g, ' ').trim()].length;
/** Errores que impiden guardar (todo lo que el backend rechazaría con `invalido`) y avisos (parámetros que ningún paso usa). */
export function validarFlujo(f) {
  const errores = [], avisos = [];
  const nombre = largo(f?.nombre);
  if (!nombre) errores.push('Ponle un nombre al flujo.');
  else if (nombre > LIM.nombre) errores.push(`El nombre tiene más de ${LIM.nombre} caracteres.`);
  if ([...String(f?.descripcion || '').trim()].length > LIM.descripcion) errores.push(`La descripción tiene más de ${LIM.descripcion} caracteres.`);
  const frases = f?.frases || [];
  if (frases.length > LIM.frases) errores.push(`Como mucho ${LIM.frases} frases para lanzarlo (hay ${frases.length}).`);
  if (frases.some((x) => largo(x) > LIM.frase)) errores.push(`Cada frase puede tener hasta ${LIM.frase} caracteres.`);
  const parametros = f?.parametros || [];
  if (parametros.length > LIM.parametros) errores.push(`Como mucho ${LIM.parametros} parámetros.`);
  const params = new Set(parametros.map((p) => p.nombre));
  for (const p of parametros) {
    const n = largo(p.pregunta);
    if (!n) errores.push(`Falta la pregunta del parámetro «${p.nombre}».`);
    else if (n > LIM.pregunta) errores.push(`La pregunta de «${p.nombre}» tiene más de ${LIM.pregunta} caracteres.`);
    if (p.tipo === 'opcion') {
      const ops = p.opciones || [];
      if (ops.length < LIM.opcionesMin || ops.length > LIM.opcionesMax) errores.push(`El parámetro «${p.nombre}» es de opción: necesita de ${LIM.opcionesMin} a ${LIM.opcionesMax} opciones.`);
      else if (ops.some((o) => largo(o) > LIM.opcion)) errores.push(`Las opciones de «${p.nombre}» pueden tener hasta ${LIM.opcion} caracteres.`);
    }
  }
  const pasos = Array.isArray(f?.pasos) ? f.pasos : [];
  if (!pasos.length) errores.push('El flujo necesita al menos un paso.');
  else if (pasos.length > LIM.pasos) errores.push(`Como mucho ${LIM.pasos} pasos (hay ${pasos.length}).`);
  const vistos = new Set(), usados = new Set();
  pasos.forEach((p, i) => {
    const n = i + 1, tl = largo(p.titulo), il = [...String(p.instruccion || '').trim()].length;
    if (!tl) errores.push(`El paso ${n} no tiene título.`);
    else if (tl > LIM.titulo) errores.push(`El título del paso ${n} tiene más de ${LIM.titulo} caracteres.`);
    if (!il) errores.push(`El paso ${n} no tiene instrucción.`);
    else if (il > LIM.instruccion) errores.push(`La instrucción del paso ${n} tiene más de ${LIM.instruccion} caracteres.`);
    if (!ACCIONES[p.accion]) errores.push(`El paso ${n} tiene una acción desconocida.`);
    const m = marcadores(p.instruccion);
    if (m.error) errores.push(`La instrucción del paso ${n} ${m.error}.`);
    for (const k of m.lista) {
      if (k.startsWith('resultado.')) { if (!vistos.has(k.slice(10))) errores.push(`Paso ${n}: {${k}} no es el resultado de un paso anterior.`); }
      else if (!params.has(k)) errores.push(`Paso ${n}: {${k}} no es un parámetro del flujo.`);
      else usados.add(k);
    }
    vistos.add(p.id);
  });
  for (const p of parametros) if (!usados.has(p.nombre)) avisos.push(`El parámetro {${p.nombre}} no se usa en ningún paso (te lo preguntaré igual).`);
  return {errores, avisos};
}
/** Error del backend al guardar: ¿el borrador ya no vale (caducó, nonce, ya respondido) o es el flujo editado el que no pasa? */
export function borradorQuemado(e) {
  const t = String(e || ''), cod = t.split(':')[0].trim();
  return cod === 'invalido' && /borrador|nonce|caduc|no existe|respondid/i.test(t);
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
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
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

export function iniciarFlujos({cmd, errorLegible, agregar, decir, logEl, log, prueba, alCambiar, solicitudes}) {
  const $ = (id) => document.getElementById(id);
  const borradores = new Map();     // flujo_id → {el, original, nonce, caduca_ts, estado, armado, ...}
  const borrados = new Map();       // solicitud_id → {c (solicitud.js), sol, res}
  const ejecuciones = new Map();    // ejecucion_id → {id, nombre, flujoId, pasos:[{id,titulo,estado,detalle}], total, t0, fin, esperando}
  let lista = null, conectado = false, actual = null, ocultoEj = false, confirmando = false, msgEj = '', tFin = 0, focoPanel = null;
  const AVISO_CADUCA_S = 120;
  const codigo = (e) => String(e).split(':')[0].trim();

  // ================= borrador (tarjeta editable) =================
  function crearBorrador({flujo_id, flujo, nonce, caduca_ts, modo}) {
    const prev = borradores.get(flujo_id);
    if (prev && prev.estado === 'pendiente') prev.el.remove();   // un borrador nuevo del mismo flujo sustituye al anterior
    const b = {id: flujo_id, nonce, caduca_ts: Number(caduca_ts) || 0, modo, original: canonico(flujo), f: structuredClone(canonico(flujo)),
      estado: 'pendiente', armado: performance.now() + ARMADO_MS, msg: '', msgTipo: ''};
    const el = h('article', 'fcard');
    b.el = el;
    el.innerHTML = `
      <header class="dc-h">${svg('flujo')}<span class="dc-k">FLUJO DE TRABAJO · BORRADOR</span><span class="fl-ed" hidden>EDITADO</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" tabindex="-1">Revisa el flujo antes de guardarlo</h3>
      <p class="fl-sub">Puedes cambiar cualquier campo. No se guarda nada hasta que pulses «Guardar flujo».</p>
      <div class="fl-campos">
        <label class="fl-l fl-l-nom"><span>Nombre</span><input class="fl-nombre" maxlength="${LIM.nombre}" autocomplete="off"></label>
        <label class="fl-l"><span>Descripción</span><textarea class="fl-desc" rows="2" maxlength="${LIM.descripcion}"></textarea></label>
        <label class="fl-l"><span>Frases para lanzarlo <small>(sepáralas con «;», hasta ${LIM.frases})</small></span><input class="fl-frases" autocomplete="off"></label>
      </div>
      <section class="fl-sec fl-params" hidden><h4>PARÁMETROS <small>· te los preguntaré cada vez</small></h4><ul class="fl-plist"></ul></section>
      <section class="fl-sec"><h4>PASOS <small class="fl-npasos"></small></h4><ol class="fl-pasos"></ol>
        <button type="button" class="mini fl-add">${svg('mas')}<span>Añadir paso</span></button></section>
      <ul class="fl-avisos" role="status" aria-live="polite"></ul>
      <p class="dc-sello" role="status" hidden></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec fl-no">Descartar</button><button type="button" class="btn fl-si">${svg('guardar')}<span>Guardar flujo</span></button></div>`;
    const q = (x) => el.querySelector(x);
    if (modo === 'editar') { q('.dc-k').textContent = 'FLUJO DE TRABAJO · CAMBIOS'; q('.dc-t').textContent = 'Revisa los cambios antes de guardarlos'; }
    q('.fl-nombre').value = b.f.nombre;
    q('.fl-desc').value = b.f.descripcion;
    q('.fl-frases').value = b.f.frases.join('; ');
    q('.fl-nombre').addEventListener('input', (e) => { b.f.nombre = e.target.value; cambio(b); });
    q('.fl-desc').addEventListener('input', (e) => { b.f.descripcion = e.target.value; cambio(b); });
    q('.fl-frases').addEventListener('input', (e) => { b.f.frases = frasesDeTexto(e.target.value); cambio(b); });
    pintarParams(b);
    pintarPasos(b);
    q('.fl-add').addEventListener('click', () => {
      if (b.f.pasos.length >= LIM.pasos) return;
      b.f.pasos.push({id: nuevoIdPaso(b.f.pasos), titulo: '', accion: 'conversar', instruccion: '', confirmar: false});
      pintarPasos(b); cambio(b);
      el.querySelector('.fl-pasos li:last-child .fl-ptit')?.focus();
    });
    q('.fl-si').addEventListener('click', (e) => { if (e.isTrusted) guardar(b); });
    q('.fl-no').addEventListener('click', (e) => { if (e.isTrusted) descartar(b); });
    borradores.set(flujo_id, b);
    agregar(el);
    cambio(b, false);
    pintarBorrador(b);
    setTimeout(() => pintarBorrador(b), ARMADO_MS + 30);
    log && log(`flujo.borrador ${flujo_id} modo=${modo || '-'} pasos=${b.f.pasos.length} parametros=${b.f.parametros.length}`);
  }
  function pintarParams(b) {
    const sec = b.el.querySelector('.fl-params'), ul = b.el.querySelector('.fl-plist');
    sec.hidden = !b.f.parametros.length;
    ul.replaceChildren();
    for (const p of b.f.parametros) {
      const li = h('li', 'fl-par');
      li.innerHTML = `<code class="fl-pn"></code><input class="fl-pp" maxlength="${LIM.pregunta}" aria-label="Pregunta"><select class="fl-pt" aria-label="Tipo"></select><input class="fl-po" placeholder="De ${LIM.opcionesMin} a ${LIM.opcionesMax} opciones separadas por «;»" aria-label="Opciones">`;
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
          <div class="fl-pf"><input class="fl-ptit" maxlength="${LIM.titulo}" aria-label="Título del paso"><select class="fl-pa" aria-label="Acción"></select></div>
          <textarea class="fl-pi" rows="2" maxlength="${LIM.instruccion}" aria-label="Instrucción"></textarea>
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
    b.el.querySelector('.fl-npasos').textContent = `· ${b.f.pasos.length} paso${b.f.pasos.length === 1 ? '' : 's'} (máx. ${LIM.pasos})`;
  }
  const editado = (b) => JSON.stringify(canonico(b.f)) !== JSON.stringify(b.original);
  const restanteB = (b) => b.caduca_ts - Date.now() / 1000;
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
    if (pend) q('.fl-add').disabled = b.f.pasos.length >= LIM.pasos;
    // cuenta atrás hasta caduca_ts (30 min): ámbar los 2 últimos minutos
    const r = restanteB(b), reloj = q('.dc-reloj');
    reloj.hidden = !(pend || b.estado === 'enviando') || !b.caduca_ts;
    reloj.lastChild.textContent = r > 0 ? `caduca en ${mmss(r)}` : 'caducado';
    reloj.classList.toggle('urg', r <= AVISO_CADUCA_S);
    if (b.caduca_ts) reloj.title = 'El borrador caduca a las ' + new Date(b.caduca_ts * 1000).toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
    q('.fl-si').disabled = !pend || !conectado || performance.now() < b.armado || b.errores?.length > 0;
    q('.fl-si').lastChild.textContent = b.estado === 'enviando' ? 'Guardando…' : 'Guardar flujo';
    q('.fl-no').disabled = !pend || !conectado;
    const sellos = {guardado: [`✓ Guardado. Lánzalo cuando quieras: «Jarvis, ejecuta mi flujo «${canonico(b.f).nombre}»» o desde «Flujos» en la cabecera.`, 'ok'],
      descartado: ['Descartado — no se guardó nada.', 'info'], invalido: ['Este borrador ya no es válido (caducó o ya se respondió). No se guardó nada.', 'warn'],
      caducado: ['Caducó sin guardarse — no se guardó nada. Si aún lo quieres, pídele a Jarvis que lo vuelva a armar.', 'warn'],
      resuelto: ['Ya se respondió desde otro sitio.', 'info']};
    const s = sellos[b.estado], sello = q('.dc-sello');
    sello.hidden = !s;
    if (s) { sello.dataset.t = s[1]; sello.textContent = s[0]; }
    q('.dc-acc').hidden = !!s;
    const m = q('.dc-msg');
    m.textContent = b.msg || (!conectado && pend ? 'Sin conexión con Jarvis.' : '');
    m.dataset.t = b.msg ? b.msgTipo : 'info';
  }
  function caducarB(b) { if (b.estado !== 'pendiente') return; b.estado = 'caducado'; b.msg = ''; pintarBorrador(b); log && log(`flujo.borrador ${b.id} caducado`); }
  async function guardar(b) {
    if (b.estado !== 'pendiente' || !conectado || performance.now() < b.armado || b.errores?.length) return false;
    if (b.caduca_ts && restanteB(b) <= 0) { caducarB(b); return false; }
    const ed = editado(b), f = canonico(b.f);
    b.estado = 'enviando'; b.msg = ''; pintarBorrador(b);
    try {
      const r = await cmd('flujo.guardar', {flujo_id: b.id, nonce: b.nonce, aprobado: true, ...(ed ? {flujo: f} : {})});
      b.estado = r?.guardado === false ? 'invalido' : 'guardado'; lista = null;
      if (r?.flujo_id && r.flujo_id !== b.id) b.guardadoComo = r.flujo_id;
      log && log(`flujo.guardar ${b.id} aprobado editado=${ed} → ${r?.flujo_id || b.id}`);
    } catch (e) {
      // un nonce erróneo, un borrador caducado o ya respondido lo queman; un flujo editado inválido NO (se corrige y se reenvía)
      if (borradorQuemado(e)) b.estado = restanteB(b) <= 0 && b.caduca_ts ? 'caducado' : 'invalido';
      else { b.estado = 'pendiente'; b.msg = errorLegible(e); b.msgTipo = 'err'; }
      log && log(`flujo.guardar ${b.id} error ${codigo(e)}`);
    }
    pintarBorrador(b);
    return b.estado === 'guardado';
  }
  async function descartar(b) {
    if (b.estado !== 'pendiente' || !conectado) return;
    b.estado = 'enviando'; pintarBorrador(b);
    try { await cmd('flujo.guardar', {flujo_id: b.id, nonce: b.nonce, aprobado: false}); b.estado = 'descartado'; }
    catch (e) { if (codigo(e) === 'invalido') b.estado = 'invalido'; else { b.estado = 'pendiente'; b.msg = errorLegible(e); b.msgTipo = 'err'; } }
    pintarBorrador(b);
    log && log(`flujo.guardar ${b.id} descartado → ${b.estado}`);
  }

  // ================= borrar: tarjeta de confirmación (flujo.borrar.solicitud) =================
  function crearBorrado(sol) {
    if (borrados.has(sol.solicitud_id) || !solicitudes) return;
    const el = h('article', 'scard fbcard');
    el.innerHTML = `
      <header class="dc-h">${svg('papelera')}<span class="dc-k">FLUJO DE TRABAJO · BORRAR</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" tabindex="-1"></h3>
      <p class="fb-txt">Se borra el flujo guardado (sus pasos y frases). No se puede deshacer; lo que ya hicieron sus ejecuciones se queda.</p>
      <p class="dc-sello" role="status" hidden></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec so-no">No borrar</button><button type="button" class="btn so-si fb-si">${svg('papelera')}<span>Borrar flujo</span></button></div>`;
    el.querySelector('.dc-t').textContent = `¿Borrar el flujo «${sol.nombre}»?`;
    const t = {sol, res: null};
    t.c = solicitudes.nueva({sol, el, nombre: 'flujo.borrar',
      textos: {si: 'Borrar flujo', enviando: 'Borrando…', sellos: {
        confirmada: [() => t.res && t.res.borrado === false ? `No se pudo borrar «${sol.nombre}» (ya no existía).` : `✓ Borrado — «${sol.nombre}» ya no está entre tus flujos.`, 'ok'],
        rechazada: [`Cancelado — «${sol.nombre}» sigue guardado.`, 'info'],
        caducada: ['Caducada — no se borró nada. Si aún quieres borrarlo, pulsa «Borrar» otra vez en «Flujos».', 'warn'],
        invalida: ['Esta solicitud ya no es válida (caducó o ya se respondió). No se borró nada.', 'warn'],
        resuelta: ['Ya se respondió desde otro sitio.', 'info']}},
      alResp: (c, r) => { t.res = r; lista = null; if (!panel.hidden) listar(); log && log(`flujo.borrar ${sol.flujo_id} borrado=${r?.borrado}`); }});
    borrados.set(sol.solicitud_id, t);
    agregar(el);
    log && log(`flujo.borrar.solicitud ${sol.solicitud_id} ${sol.flujo_id}`);
  }
  /** `atencion.resuelta {ref_id}`: un borrador (ref = flujo_id) o un borrado (ref = solicitud_id) que siga pendiente ya se respondió
   *  en otro sitio (otra ventana, la voz…); los que respondió esta app ya cambiaron de estado y se ignoran. */
  function resuelta(ref) {
    const b = borradores.get(ref);
    if (b && b.estado === 'pendiente') { b.estado = 'resuelto'; pintarBorrador(b); }
    const t = borrados.get(ref);
    if (t && t.c.estado === 'pendiente') { t.c.estado = 'resuelta'; solicitudes.pintar(t.c); }
  }

  // ================= panel «Flujos» =================
  const panel = $('pflu'), btn = $('flu'), velo = $('vvelo');
  async function listar() {
    const c = $('pflu-c');
    if (!lista) c.replaceChildren(h('p', 'dh-vacio', 'Cargando…'));
    try {
      const r = await cmd('flujo.listar');
      lista = r.flujos;
      pintarLista();
      if (r.en_curso && !actual) recuperar();   // hay una ejecución que la app no conoce (p. ej. lanzada por voz antes de abrir)
    } catch (e) {
      c.replaceChildren(h('p', 'dh-vacio err', codigo(e) === 'desconocido' ? 'Esta versión de Jarvis aún no tiene flujos de trabajo.' : 'No pude cargar los flujos: ' + errorLegible(e)));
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
          <button type="button" class="mini peligro fl-bor" title="Pide el borrado: lo confirmas en una tarjeta de la conversación">${svg('papelera')}<span>Borrar</span></button></div></div>
        <div class="fl-det" hidden></div><p class="fl-imsg" role="status"></p>`;
      const q = (x) => li.querySelector(x);
      q('b').textContent = f.nombre;
      q('small').textContent = `${f.n_pasos} paso${f.n_pasos === 1 ? '' : 's'}`;
      q('.fl-tx p').textContent = f.descripcion || '';
      q('.fl-tx p').hidden = !f.descripcion;
      for (const fr of f.frases.slice(0, 4)) q('.fl-fr').appendChild(h('span', 'fl-frase', `«${fr}»`));
      q('.fl-ej').addEventListener('click', () => ejecutar(f, li));
      q('.fl-ver').addEventListener('click', () => verDetalle(f, li));
      q('.fl-bor').addEventListener('click', () => pedirBorrado(f, li));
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
  /** «Borrar» solo PIDE el borrado: la confirmación es la tarjeta de `flujo.borrar.solicitud` (con su nonce) en la conversación. */
  async function pedirBorrado(f, li) {
    const m = li?.querySelector('.fl-imsg'), bb = li?.querySelector('.fl-bor');
    if (bb) bb.disabled = true;
    try {
      const r = await cmd('flujo.borrar', {flujo_id: f.flujo_id});
      log && log(`flujo.borrar ${f.flujo_id} → solicitud ${r.solicitud_id || '-'}`);
      if (m) m.textContent = '';
      cerrarPanel();   // la tarjeta para confirmarlo aparece en la conversación (atencion.requerida la resalta)
    } catch (e) { if (m) m.textContent = errorLegible(e); log && log(`flujo.borrar ${f.flujo_id} error ${codigo(e)}`); }
    if (bb) bb.disabled = false;
  }
  async function ejecutar(f, li) {
    const m = li?.querySelector('.fl-imsg');
    try {
      const r = await cmd('flujo.ejecutar', {flujo_id: f.flujo_id});
      log && log(`flujo.ejecutar ${f.flujo_id} → ${r.ejecucion_id}`);
      cerrarPanel();
      if (r.ejecucion_id) nuevaEj(r.ejecucion_id, f.nombre, f.flujo_id);   // el HUD aparece ya (los parámetros se preguntan antes del 1.er paso)
    } catch (e) {
      if (codigo(e) === 'desconocido' && decir) {   // backend sin el comando: la vía del contrato es por voz/texto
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
  function nuevaEj(id, nombre, flujoId) {
    let ej = ejecuciones.get(id);
    if (ej) return ej;
    ej = {id, nombre: nombre || 'Flujo', flujoId: flujoId || null, pasos: [], total: 0, t0: Date.now(), fin: null, esperando: ''};
    ejecuciones.set(id, ej);
    if (ejecuciones.size > 20) ejecuciones.delete(ejecuciones.keys().next().value);
    actual = ej; ocultoEj = false; confirmando = false; msgEj = ''; clearTimeout(tFin);
    completarPasos(ej);
    log && log(`flujo nueva ejecución ${id}`);
    pintarEj();
    return ej;
  }
  async function completarPasos(ej) {
    // la lista completa de pasos (los que aún no empezaron como «pendiente») sale del flujo guardado
    try {
      let id = ej.flujoId;
      if (!id) { const l = lista || await listar(); id = (l || []).find((x) => x.nombre === ej.nombre)?.flujo_id; }
      if (!id) return;
      const fl = await leer(id);
      ej.flujoId = id; ej.nombre = fl.nombre;
      const vistos = new Map(ej.pasos.map((p) => [p.id, p]));
      ej.pasos = fl.pasos.map((p) => vistos.get(p.id) || {id: p.id, titulo: p.titulo, estado: 'pendiente'})
        .concat(ej.pasos.filter((p) => !fl.pasos.some((x) => x.id === p.id)));
      ej.total = Math.max(ej.total || 0, ej.pasos.length);
      pintarEj();
    } catch (e) { /* sin lista: se ven los pasos a medida que llegan */ }
  }
  /** Al (re)conectar: `flujo.estado` → la ejecución en curso con todos sus pasos, el actual y qué espera. */
  async function recuperar() {
    try {
      const {en_curso: e} = await cmd('flujo.estado');
      if (!e) { if (actual && !actual.fin) { msgEj = 'Jarvis ya no tiene este flujo en curso.'; terminar({ejecucion_id: actual.id, resultado: 'cancelado', resumen: ''}, false); } return; }
      const ej = ejecuciones.get(e.ejecucion_id) || nuevaEj(e.ejecucion_id, e.flujo, e.flujo_id);
      if (ej.fin) return;
      ej.nombre = e.flujo; ej.flujoId = e.flujo_id || ej.flujoId;
      ej.pasos = e.pasos.map((p) => ({id: p.paso_id, titulo: p.titulo, estado: p.estado, detalle: ej.pasos.find((x) => x.id === p.paso_id)?.detalle || ''}));
      ej.total = e.pasos.length; ej.pasoActual = e.paso_actual; ej.esperando = e.esperando || '';
      actual = ej;
      pintarEj();
      log && log(`flujo.estado recuperada ${e.ejecucion_id} esperando=${e.esperando || '-'}`);
    } catch (e) { /* backend sin flujo.estado: nada que recuperar */ }
  }
  function progreso(d) {
    let ej = ejecuciones.get(d.ejecucion_id);
    if (!ej) ej = nuevaEj(d.ejecucion_id, d.flujo, d.flujo_id);
    if (ej.fin) return;
    if (d.flujo_id && !ej.flujoId) ej.flujoId = d.flujo_id;
    let p = ej.pasos.find((x) => x.id === d.paso_id);
    if (!p) { p = {id: d.paso_id, titulo: d.titulo, estado: d.estado}; ej.pasos.push(p); }
    p.titulo = d.titulo || p.titulo; p.estado = d.estado; p.detalle = d.detalle || '';
    ej.esperando = '';   // un progreso nuevo sustituye a lo que dijo flujo.estado
    if (Number(d.total) > 0) ej.total = Number(d.total);
    if (actual !== ej && !actual?.fin) return pintarEj();
    actual = ej;
    pintarEj();
  }
  function terminar(d, conTarjeta = true) {
    const ej = ejecuciones.get(d.ejecucion_id) || {id: d.ejecucion_id, nombre: d.flujo || 'Flujo', flujoId: d.flujo_id || null, pasos: [], total: 0, t0: Date.now()};
    if (ej.fin) return;
    ej.fin = d; ej.dur = Number.isFinite(Number(d.duracion_s)) && d.duracion_s != null ? Number(d.duracion_s) : (Date.now() - ej.t0) / 1000;
    if (d.flujo) ej.nombre = d.flujo;
    ejecuciones.set(d.ejecucion_id, ej);
    actual = ej; confirmando = false;
    pintarEj();
    const r = RESULTADOS[d.resultado] || RESULTADOS.ok;
    tFin = setTimeout(() => { if (actual === ej) { actual = null; pintarEj(); } }, 20000);
    log && log(`flujo.fin ${d.ejecucion_id} ${d.resultado}`);
    if (!conTarjeta) return;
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
  }
  const detallePaso = (p) => {
    if (p.estado === 'esperando_confirmacion') return p.detalle === 'tarjeta' || !p.detalle ? 'Esperando tu confirmación (en la tarjeta o respondiéndole a Jarvis)' : p.detalle;
    return p.detalle;
  };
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
    const esperando = !fin && (ej.pasos.some((p) => p.estado === 'esperando_confirmacion') || !!ej.esperando);
    const est = fin ? r.e : esperando ? 'espera' : 'curso';
    pe.dataset.e = est; chip.dataset.e = est;
    chip.querySelector('.fbt').textContent = fin ? r.badge.split(' ')[0] : c.total ? `${c.actual}/${c.total}` : '…';
    chip.setAttribute('aria-expanded', String(!pe.hidden));
    chip.setAttribute('aria-label', fin ? `Flujo ${ej.nombre}: ${r.titulo.toLowerCase()}` : `Flujo ${ej.nombre}: paso ${c.actual} de ${c.total}`);
    $('fe-k').textContent = fin ? r.badge.replace(/^\S+\s/, 'FLUJO ') : esperando ? 'FLUJO · ESPERA TU RESPUESTA' : 'FLUJO EN CURSO';
    $('fe-nombre').textContent = ej.nombre;
    $('fe-n').textContent = fin ? `${c.hechos} de ${c.total} pasos` : c.total ? `paso ${c.actual} de ${c.total}` : 'preparando…';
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
      const det = detallePaso(p);
      if (det && (p.estado !== 'hecho' || !fin)) t.appendChild(h('small', 'fe-det', det));
      li.appendChild(t);
      li.setAttribute('aria-label', `Paso ${i + 1}: ${p.titulo}. ${ESTADOS_PASO[p.estado] || p.estado}`);
      ol.appendChild(li);
    });
    const res = $('fe-resumen');
    const espera = !fin && ej.esperando ? (ESPERAS[ej.esperando] || '') : '';
    res.hidden = !fin?.resumen && !espera;
    res.textContent = fin?.resumen ? fin.resumen.replace(/[#*_`>]/g, '').slice(0, 280) : espera;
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
    const ej = actual;
    try {
      const r = await cmd('flujo.cancelar', {ejecucion_id: ej.id});
      confirmando = false;
      log && log(`flujo.cancelar ${ej.id} cancelado=${r?.cancelado}`);
      if (r?.cancelado === false) { msgEj = 'Ese flujo ya no estaba en curso.'; terminar({ejecucion_id: ej.id, resultado: 'cancelado', resumen: ''}, false); }
      // el backend cierra con flujo.fin cancelado; si no llega, se retira igual
      else setTimeout(() => { if (actual === ej && !ej.fin) terminar({ejecucion_id: ej.id, resultado: 'cancelado', resumen: ''}); }, 5000);
    } catch (e) { msgEj = errorLegible(e); }
    pintarEj();
  }
  $('fe-stop').addEventListener('click', () => { confirmando = true; pintarEj(); $('fe-no').focus(); });
  $('fe-no').addEventListener('click', () => { confirmando = false; pintarEj(); $('fe-stop').focus(); });
  $('fe-si').addEventListener('click', (e) => { if (e.isTrusted) cancelar(); });
  $('fe-min').addEventListener('click', () => { ocultoEj = true; pintarEj(); anclaDe(chip).focus(); });   // en «Más»: el foco, al botón «Más»
  $('fe-cerrar').addEventListener('click', () => { clearTimeout(tFin); actual = null; pintarEj(); });
  chip.addEventListener('click', () => { ocultoEj = !ocultoEj; pintarEj(); });
  pe.addEventListener('keydown', (e) => { if (e.key === 'Escape' && confirmando) { e.preventDefault(); e.stopPropagation(); confirmando = false; pintarEj(); } });
  // cuenta atrás de los borradores (los de borrado los lleva solicitud.js)
  setInterval(() => {
    for (const b of borradores.values()) {
      if (b.estado !== 'pendiente' || !b.caduca_ts) continue;
      if (restanteB(b) <= 0) caducarB(b); else pintarBorrador(b);
    }
  }, 1000);

  // ================= pruebas (solo JARVIS_UI_AUTOTEST) =================
  const ultimo = () => [...borradores.values()].at(-1);
  const ultimoBorrado = () => [...borrados.values()].at(-1);
  function pasoPrueba(accion, arg) {
    const b = ultimo();
    const item = () => panel.querySelectorAll('.fl-i')[Number(arg) || 0];
    switch (accion) {
      case 'panel': abrirPanel(); return 900;
      case 'cerrarpanel': cerrarPanel(); return 300;
      case 'lista': return lista && !panel.hidden && panel.querySelector('.fl-i') ? 200 : -1;
      case 'ver': { const li = item(); if (!li) return -1; verDetalle(lista[Number(arg) || 0], li); return 700; }
      // «Borrar» del panel: pide el borrado; la tarjeta llega con flujo.borrar.solicitud
      case 'borrar': { const li = item(); if (!li) return -1; li.querySelector('.fl-bor').click(); return 600; }
      case 'borrado': { const t = ultimoBorrado(); return t && t.c.estado === 'pendiente' && performance.now() >= t.c.armado ? 200 : -1; }
      case 'verborrado': { const t = ultimoBorrado(); if (!t) return -1; logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, t.c.el.offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; return 300; }
      case 'borrar-sintetico': { const t = ultimoBorrado(); if (!t) return -1; t.c.el.querySelector('.so-si').click(); setTimeout(() => log && log(`flujo.borrar clic sintético → ${t.c.estado}`), 250); return 400; }
      case 'borrar-si': { const t = ultimoBorrado(); if (!t || t.c.estado !== 'pendiente' || performance.now() < t.c.armado) return -1; solicitudes.confirmar(t.c); return 700; }
      case 'borrar-no': { const t = ultimoBorrado(); if (!t) return -1; solicitudes.rechazar(t.c); return 500; }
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
      else if (nombre === 'flujo.borrar.solicitud') crearBorrado(d);
      else if (nombre === 'flujo.progreso') progreso(d);
      else if (nombre === 'flujo.fin') terminar(d);
    },
    resuelta,
    conexion(v) { conectado = v; if (v) recuperar(); for (const b of borradores.values()) pintarBorrador(b); if (actual) pintarEj(); },
    tarjeta: (id) => borradores.get(id)?.el || borrados.get(id)?.c.el || null,
    obstaculos: () => (pe.hidden ? [] : [pe.getBoundingClientRect()]),
    abierto: () => !panel.hidden,
    cerrar: cerrarPanel,
    prueba: prueba ? pasoPrueba : null,
  };
}
