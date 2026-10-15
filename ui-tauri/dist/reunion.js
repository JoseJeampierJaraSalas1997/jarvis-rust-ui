// v1.8 — Acompañante de reuniones (contrato app-v1 §v1.8).
// · Botón «Reunión» en la cabecera: sin reunión abre un popover con el título opcional («Empezar» → `reunion.iniciar`);
//   con reunión pide confirmación para terminar (`reunion.terminar`). También se activa por voz (el backend manda
//   `reunion.estado`) y al conectar se pide `reunion.estado` para recuperar una reunión en curso.
// · Modo reunión: la esfera se encoge arriba y aparece el panel con cabecera (●, título, cronómetro, fuentes micrófono /
//   audio del sistema y aviso si falta el sistema) y tres columnas —o pestañas si no caben—: Transcripción en vivo
//   (`reunion.transcripcion`, «Tú» / «Otros», auto-scroll que se pausa si subes), Notas (`reunion.notas`, markdown que se
//   reemplaza) y Consejos (`reunion.consejo`, tarjetas por tipo y prioridad, la más reciente arriba, «Hecho» la descarta).
// · Banner de consentimiento («Avisa a los participantes…») si `aviso_consentimiento`, descartable.
// · `reunion.fin`: sale del modo reunión y deja en la conversación la tarjeta del acta (ruta + «Copiar ruta», duración y
//   nº de segmentos).
// Todo el texto del backend entra con textContent o por el markdown seguro (md.js); nunca como HTML.
import {renderMarkdown, copiarTexto} from './md.js';
import {mmss, duracionLegible} from './deleg.js';
import {anclaDe} from './barra.js';

const MAX_SEGMENTOS = 600;       // filas de transcripción en el DOM (las más antiguas se quitan)
const MAX_CONSEJOS = 30;
const PEGADO_PX = 48;            // a menos de esto del final, la transcripción sigue el directo
const PESTANAS_BAJO_PX = 760;    // más estrecho que esto: pestañas en vez de 3 columnas
const FIN_ESPERA_MS = 25000;     // si tras «terminar» no llega reunion.fin, se cierra con lo que se sabe

const ICO = {
  pregunta: '<circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.1 6.2a2 2 0 113 1.7c-.7.4-1.1.8-1.1 1.6M8 11.6v.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  riesgo: '<path d="M8 1.8l6.6 11.7H1.4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.2v3.4M8 11.6v.3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  aclarar: '<path d="M2.5 3h11v7.5H8l-3 2.5v-2.5H2.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.5 6.8h5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  dato: '<ellipse cx="8" cy="4" rx="5" ry="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  compromiso: '<circle cx="8" cy="5" r="2.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 14c.4-2.8 2.4-4.3 5-4.3s4.6 1.5 5 4.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  mic: '<rect x="6" y="1.8" width="4" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 7.5a4.5 4.5 0 009 0M8 12v2.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  sistema: '<path d="M2 6h2.6L8 3v10L4.6 10H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M10.5 5.5q1.6 2.5 0 5M12.4 3.8q3 4.2 0 8.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  acta: '<path d="M3.5 1.8h6L12.5 5v9.2h-9z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.5 7.5h5M5.5 10h5M5.5 12.3h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  copiar: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10.5H2.5v-8h8V3" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  carpeta: '<path d="M2 4.5h4l1.4 1.5H14v6.5H2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  segmentos: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  ok: '<path d="M3.5 8.5l3 3 6-6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

/** Tipos de consejo (contrato §v1.8): etiqueta legible e icono. */
export const TIPOS_CONSEJO = {
  pregunta:   {etq: 'Pregunta'},
  riesgo:     {etq: 'Riesgo'},
  aclarar:    {etq: 'Aclarar'},
  dato:       {etq: 'Dato que falta'},
  compromiso: {etq: 'Compromiso sin dueño'},
};
export const PRIORIDADES = {1: 'Alta', 2: 'Media', 3: 'Baja'};
export const infoConsejo = (tipo) => TIPOS_CONSEJO[tipo] || {etq: String(tipo || 'Consejo').replace(/_/g, ' ')};
export const etiquetaPrioridad = (p) => PRIORIDADES[p] || PRIORIDADES[3];
/** «Tú» / «Otros». */
export const nombreHablante = (h) => (h === 'tu' ? 'Tú' : 'Otros');
/** Título visible: el del backend o «Reunión». */
export const tituloReunion = (t) => (typeof t === 'string' && t.trim() ? t.trim().replace(/\s+/g, ' ') : 'Reunión');
/** Cronómetro mm:ss (h:mm:ss pasada la hora) desde `inicio_ts` (segundos UNIX) hasta `ahoraMs`. */
export const cronoReunion = (inicioTs, ahoraMs = Date.now()) => mmss(Math.max(0, ahoraMs / 1000 - Number(inicioTs || 0)));
/** Marca de tiempo de un segmento: `t_ini` relativo al inicio (o absoluto UNIX, por si acaso) → «03:12». */
export function marcaSegmento(t, inicioTs) {
  const x = Number(t);
  if (!Number.isFinite(x) || x < 0) return '';
  return mmss(x > 1e9 && inicioTs ? x - inicioTs : x);
}
const MOTIVOS_SISTEMA = {sin_monitor: 'no se encontró la salida de audio del equipo', monitor_caido: 'se cortó la captura del audio del equipo'};
/** Aviso cuando falta una fuente (null si están las dos). */
export function avisoFuentes(fuentes, motivo) {
  if (!fuentes) return null;
  if (fuentes.sistema === false) {
    const m = MOTIVOS_SISTEMA[motivo];
    return `No llega el audio del sistema${m ? ` (${m})` : ''}: solo se transcribe tu micrófono, no lo que dicen los demás.`;
  }
  if (fuentes.mic === false) return 'No llega tu micrófono: solo se transcribe lo que dicen los demás.';
  return null;
}
/** «12 min 5 s · 24 segmentos». */
export function resumenActa(d) {
  const n = Math.max(0, Math.floor(Number(d?.n_segmentos) || 0));
  return `${duracionLegible(d?.duracion_s)} · ${n.toLocaleString('es')} segmento${n === 1 ? '' : 's'}`;
}
const MOTIVOS_FIN = {tope: 'Se cerró sola al llegar al tiempo máximo de reunión.', parada: 'Se cerró porque Jarvis se detuvo.'};
export const motivoFin = (m) => MOTIVOS_FIN[m] || '';
/** Añade un consejo arriba (el más reciente primero), sin duplicar ids ni pasar de `max`. Devuelve la lista nueva. */
export function ponerConsejo(lista, c, max = MAX_CONSEJOS) {
  if (!c || lista.some((x) => x.consejo_id === c.consejo_id)) return lista;
  return [c, ...lista].slice(0, max);
}

export function iniciarReunion({cmd, errorLegible, agregar, logEl, aviso, alCambiar, prueba, log, rm}) {
  const $ = (id) => document.getElementById(id);
  const P = $('reunion'), boton = $('reu'), pop = $('rn-pop');
  let conectado = false, reu = null, tReloj = 0, tFin = 0, focoPop = null;
  const finalizadas = new Set(), consentVisto = new Set();
  const actas = new Map();        // reunion_id → tarjeta del acta (para pruebas y para no duplicar)

  // ---------- cabecera de la app (botón) y popover iniciar/terminar ----------
  function pintarBoton() {
    boton.dataset.e = !reu ? 'no' : reu.terminando ? 'cerrando' : 'si';
    boton.querySelector('.rn-bt').textContent = !reu ? '' : reu.terminando ? 'cerrando…' : cronoReunion(reu.inicioTs);
    boton.querySelector('.rn-bt').hidden = !reu;
    boton.disabled = !conectado && !reu;
    boton.title = !reu ? 'Acompañante de reuniones: transcripción, notas y consejos' : 'Terminar la reunión';
    boton.setAttribute('aria-label', !reu ? 'Empezar una reunión' : `Reunión en curso, ${cronoReunion(reu.inicioTs)}. Terminar la reunión`);
  }
  function abrirPop(vista) {
    if (!vista) vista = reu ? 'terminar' : 'iniciar';
    if (vista === 'terminar' && (!reu || reu.terminando)) return;
    focoPop = document.activeElement;
    pop.dataset.v = vista; pop.hidden = false; boton.setAttribute('aria-expanded', 'true');
    const r = anclaDe(boton).getBoundingClientRect();   // si «Reunión» está en el menú «Más» de la cabecera, bajo «Más»
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    $('rn-pop-msg').textContent = '';
    if (vista === 'iniciar') { $('rn-tit-in').value = ''; $('rn-tit-in').focus(); } else $('rn-no').focus();
  }
  function cerrarPop(devolverFoco = true) {
    if (pop.hidden) return false;
    pop.hidden = true; boton.setAttribute('aria-expanded', 'false');
    if (devolverFoco) (focoPop && document.contains(focoPop) && focoPop !== document.body ? focoPop : boton).focus();
    return true;
  }
  boton.addEventListener('click', () => (pop.hidden ? abrirPop() : cerrarPop()));
  $('rn-cancelar').addEventListener('click', () => cerrarPop());
  $('rn-no').addEventListener('click', () => cerrarPop());
  $('rn-empezar').addEventListener('click', () => iniciar($('rn-tit-in').value));
  $('rn-si').addEventListener('click', terminar);
  $('rn-tit-in').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); iniciar($('rn-tit-in').value); } });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrarPop(); }
    else if (e.key === 'Tab') {   // Tab no sale del popover
      const f = [...pop.querySelectorAll('input, button')].filter((x) => x.offsetParent && !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !boton.contains(e.target)) cerrarPop(false); });
  $('rn-fin').addEventListener('click', () => abrirPop('terminar'));

  async function iniciar(titulo) {
    if (!conectado || reu) return;
    const t = String(titulo || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    $('rn-empezar').disabled = true; $('rn-pop-msg').textContent = 'Empezando…';
    try {
      const r = await cmd('reunion.iniciar', t ? {titulo: t} : {});
      cerrarPop(false);
      // el evento reunion.estado suele llegar antes que la resp; si no, se pide
      setTimeout(() => { if (!reu || reu.id !== r.reunion_id) sincronizar(); }, 1200);
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      $('rn-pop-msg').textContent = cod === 'ocupado' ? 'Ya hay una reunión en curso.' : errorLegible(e);
      if (cod === 'ocupado') sincronizar();
    } finally { $('rn-empezar').disabled = false; }
  }
  async function terminar() {
    if (!reu || reu.terminando) return;
    const r0 = reu;
    $('rn-si').disabled = true;
    r0.terminando = true; pintar(); cerrarPop(false);
    try {
      const r = await cmd('reunion.terminar');
      r0.actaResp = r.acta_ruta;
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      // escribir el acta puede tardar más que el timeout del comando: se sigue esperando a reunion.fin
      if (cod !== 'timeout') { r0.terminando = false; $('rn-msg').textContent = errorLegible(e); pintar(); return; }
    } finally { $('rn-si').disabled = false; }
    clearTimeout(tFin);
    tFin = setTimeout(() => {
      if (reu === r0) fin({reunion_id: r0.id, acta_ruta: r0.actaResp ?? '', duracion_s: Date.now() / 1000 - r0.inicioTs, n_segmentos: r0.nSeg, _local: true});
    }, FIN_ESPERA_MS);
  }
  async function sincronizar() {
    if (!conectado) return;
    try { estado(await cmd('reunion.estado'), true); }
    catch (e) { if (log) log(`reunion.estado: ${String(e).split(':')[0]}`); }
  }

  // ---------- modo reunión ----------
  function entrar(d) {
    reu = {id: d.reunion_id, titulo: tituloReunion(d.titulo), inicioTs: Number(d.inicio_ts) || Date.now() / 1000, fuentes: d.fuentes, motivoSis: d.motivo_sistema,
           segs: new Map(), nSeg: 0, ultHab: null, nuevos: 0, pegado: true, consejos: [], hechos: new Set(), sinVer: {trans: 0, notas: 0, cons: 0}, terminando: false};
    $('rn-trans').replaceChildren(h('p', 'rn-vacio', 'Esperando a que alguien hable…'));
    $('rn-notas').replaceChildren(h('p', 'rn-vacio', 'Jarvis irá tomando notas cada pocos minutos: temas, decisiones, tareas y preguntas abiertas.'));
    $('rn-cons').replaceChildren(h('p', 'rn-vacio', 'Aquí aparecerán consejos breves: preguntas que hacer, riesgos, datos que faltan…'));
    $('rn-notas-ts').textContent = ''; $('rn-msg').textContent = ''; $('rn-nuevos').hidden = true;
    $('rn-consent').hidden = !(d.aviso_consentimiento && !consentVisto.has(d.reunion_id));
    P.hidden = false; document.body.classList.add('en-reunion');
    pestana(P.dataset.tab || 'trans', false);
    clearInterval(tReloj); tReloj = setInterval(reloj, 1000);
    pintar(); alCambiar?.();
    if (log) log(`reunión ${reu.id} activa (sistema=${d.fuentes?.sistema})`);
  }
  function salir() {
    clearInterval(tReloj); tReloj = 0; clearTimeout(tFin);
    reu = null; P.hidden = true; document.body.classList.remove('en-reunion');
    cerrarPop(false); pintarBoton(); alCambiar?.();
  }
  function reloj() { if (!reu) return; $('rn-crono').textContent = cronoReunion(reu.inicioTs); pintarBoton(); }
  function pintar() {
    pintarBoton();
    if (!reu) return;
    $('rn-tit').textContent = reu.titulo; $('rn-tit').title = reu.titulo;
    $('rn-crono').textContent = cronoReunion(reu.inicioTs);
    P.dataset.e = reu.terminando ? 'cerrando' : 'curso';
    $('rn-fin').disabled = reu.terminando || !conectado;
    $('rn-cerrando').hidden = !reu.terminando;
    const f = reu.fuentes || {};
    for (const [k, id] of [['mic', 'rn-f-mic'], ['sistema', 'rn-f-sis']]) {
      const el = $(id); el.dataset.ok = String(f[k] !== false);
      el.title = (k === 'mic' ? 'Micrófono (Tú)' : 'Audio del sistema (Otros: Meet, Teams, Zoom…)') + (f[k] === false ? ': no llega' : ': capturando');
    }
    const a = avisoFuentes(reu.fuentes, reu.motivoSis);
    $('rn-aviso-sis').hidden = !a; $('rn-aviso-sis').lastChild.textContent = a || '';
    $('rn-pedir').disabled = !conectado || reu.terminando;
  }
  function estado(d, desdeResp = false) {
    if (!d || typeof d !== 'object') return;
    if (d.activa) {
      if (!d.reunion_id || finalizadas.has(d.reunion_id)) return;
      if (!reu || reu.id !== d.reunion_id) { if (reu) salir(); entrar(d); return; }
      reu.fuentes = d.fuentes || reu.fuentes; reu.motivoSis = d.motivo_sistema; reu.titulo = tituloReunion(d.titulo);
      if (d.inicio_ts) reu.inicioTs = Number(d.inicio_ts);
      pintar();
    } else if (reu) {
      // terminada sin reunion.fin (o el backend se reinició): esperar un poco al fin y, si no, salir con un aviso
      const r0 = reu;
      if (r0.terminando) return;   // el fin llegará (o lo cierra el temporizador)
      setTimeout(() => { if (reu === r0) { salir(); aviso(desdeResp ? 'La reunión ya no está activa en Jarvis.' : 'La reunión terminó.', 'info'); } }, desdeResp ? 0 : 1500);
    }
  }

  // ---------- transcripción ----------
  const trans = $('rn-trans');
  trans.addEventListener('scroll', () => {
    if (!reu) return;
    reu.pegado = trans.scrollHeight - trans.scrollTop - trans.clientHeight < PEGADO_PX;
    if (reu.pegado) { reu.nuevos = 0; $('rn-nuevos').hidden = true; }
    trans.classList.toggle('pausado', !reu.pegado);
  }, {passive: true});
  $('rn-nuevos').addEventListener('click', () => alFinal(true));
  function alFinal(forzar) {
    if (!reu) return;
    if (forzar) { reu.pegado = true; reu.nuevos = 0; $('rn-nuevos').hidden = true; trans.classList.remove('pausado'); }
    trans.scrollTop = trans.scrollHeight;
  }
  function segmento(d) {
    if (!reu || d.reunion_id !== reu.id) { if (!reu) sincronizar(); return; }
    const prev = reu.segs.get(d.seg_id);
    const fila = prev || h('div', 'rn-seg');
    if (!prev) {
      trans.querySelector('.rn-vacio')?.remove();
      fila.innerHTML = '<span class="rn-q"><b></b><time></time></span><p></p>';
      reu.segs.set(d.seg_id, fila); reu.nSeg++;
      const cont = reu.ultHab === d.hablante;
      fila.classList.toggle('cont', cont);
      reu.ultHab = d.hablante;
      trans.appendChild(fila);
      while (trans.children.length > MAX_SEGMENTOS) { const x = trans.firstElementChild; for (const [k, v] of reu.segs) if (v === x) { reu.segs.delete(k); break; } x.remove(); }
      if (P.dataset.modo === 'pestanas' && P.dataset.tab !== 'trans') { reu.sinVer.trans++; pintarPestanas(); }
    }
    fila.dataset.h = d.hablante === 'tu' ? 'tu' : 'otros';
    fila.querySelector('b').textContent = nombreHablante(d.hablante);
    fila.querySelector('time').textContent = marcaSegmento(d.t_ini, reu.inicioTs);
    fila.querySelector('p').textContent = String(d.texto || '').trim();
    if (reu.pegado) requestAnimationFrame(() => alFinal(false));
    else if (!prev) { reu.nuevos++; const b = $('rn-nuevos'); b.hidden = false; b.lastChild.textContent = `${reu.nuevos} nuevo${reu.nuevos === 1 ? '' : 's'}`; }
  }

  // ---------- notas ----------
  function notas(d) {
    if (!reu || d.reunion_id !== reu.id) return;
    const md = String(d.markdown || '');
    const c = $('rn-notas'), arriba = c.scrollTop;
    c.replaceChildren(md.trim() ? renderMarkdown(md) : h('p', 'rn-vacio', 'Sin notas todavía.'));
    c.scrollTop = arriba;   // se reemplaza sin perder por dónde ibas leyendo
    const ts = Number(d.ts) > 0 ? new Date(Number(d.ts) * 1000) : new Date();
    $('rn-notas-ts').textContent = 'actualizadas ' + ts.toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
    if (!rm) { c.classList.remove('destello'); void c.offsetWidth; c.classList.add('destello'); }
    if (P.dataset.modo === 'pestanas' && P.dataset.tab !== 'notas') { reu.sinVer.notas = 1; pintarPestanas(); }
  }
  async function pedirNotas() {
    if (!reu) return;
    const b = $('rn-pedir'); b.disabled = true; b.lastChild.textContent = 'Pidiendo…';
    try { notas(await cmd('reunion.notas')); b.lastChild.textContent = 'Actualizar'; }
    catch (e) { b.lastChild.textContent = String(e).startsWith('desconocido') ? 'No disponible' : 'Reintentar'; $('rn-msg').textContent = errorLegible(e); }
    finally { b.disabled = !conectado || !reu; setTimeout(() => { if (b.lastChild.textContent !== 'Pidiendo…') b.lastChild.textContent = 'Actualizar'; }, 2500); }
  }
  $('rn-pedir').addEventListener('click', pedirNotas);

  // ---------- consejos ----------
  function consejo(d) {
    if (!reu || d.reunion_id !== reu.id || reu.hechos.has(d.consejo_id)) return;
    const antes = reu.consejos;
    reu.consejos = ponerConsejo(reu.consejos, d);
    if (reu.consejos === antes) return;
    const lista = $('rn-cons');
    lista.querySelector('.rn-vacio')?.remove();
    const info = infoConsejo(d.tipo), p = [1, 2, 3].includes(d.prioridad) ? d.prioridad : 3;
    const el = h('article', 'rn-c');
    el.dataset.tipo = TIPOS_CONSEJO[d.tipo] ? d.tipo : 'otro'; el.dataset.p = String(p); el.dataset.id = d.consejo_id;
    el.innerHTML = `<span class="rn-c-ico">${svg(TIPOS_CONSEJO[d.tipo] ? d.tipo : 'pregunta')}</span><div class="rn-c-b"><div class="rn-c-h"><b></b><span class="rn-c-p"></span></div><p></p><div class="rn-c-pie"><button type="button" class="mini rn-c-ok">${svg('ok')}<span>Hecho</span></button></div></div>`;
    el.querySelector('b').textContent = info.etq;
    el.querySelector('.rn-c-p').textContent = etiquetaPrioridad(p);
    el.querySelector('.rn-c-p').title = `Prioridad ${etiquetaPrioridad(p).toLowerCase()}`;
    el.querySelector('p').textContent = String(d.texto || '').trim();
    el.querySelector('.rn-c-ok').setAttribute('aria-label', `Hecho: descartar el consejo «${String(d.texto || '').trim().slice(0, 60)}»`);
    el.querySelector('.rn-c-ok').addEventListener('click', () => hecho(d.consejo_id));
    lista.prepend(el);
    while (lista.children.length > MAX_CONSEJOS) lista.lastElementChild.remove();
    lista.scrollTop = 0;
    pintarNConsejos();
    if (P.dataset.modo === 'pestanas' && P.dataset.tab !== 'cons') { reu.sinVer.cons++; pintarPestanas(); }
  }
  function hecho(id) {
    if (!reu) return;
    reu.hechos.add(id);
    reu.consejos = reu.consejos.filter((x) => x.consejo_id !== id);
    const el = $('rn-cons').querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    const sig = el.nextElementSibling?.querySelector('.rn-c-ok') || el.previousElementSibling?.querySelector('.rn-c-ok');
    const conFoco = el.contains(document.activeElement);
    const quitar = () => { el.remove(); if (!$('rn-cons').children.length) $('rn-cons').appendChild(h('p', 'rn-vacio', 'Sin consejos pendientes.')); pintarNConsejos(); };
    if (conFoco) (sig || $('rn-pedir')).focus();
    if (rm) quitar(); else { el.classList.add('sale'); setTimeout(quitar, 180); }
  }
  function pintarNConsejos() {
    const n = reu ? reu.consejos.length : 0;
    $('rn-cons-n').textContent = n ? String(n) : ''; $('rn-cons-n').hidden = !n;
  }

  // ---------- 3 columnas o pestañas ----------
  const TABS = ['trans', 'notas', 'cons'];
  let forzarPestanas = false;
  function pestana(t, foco = true) {
    if (!TABS.includes(t)) t = 'trans';
    P.dataset.tab = t;
    if (reu) reu.sinVer[t] = 0;
    for (const b of P.querySelectorAll('[role=tab]')) {
      const on = b.dataset.tab === t;
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
      if (on && foco) b.focus();
    }
    pintarPestanas();
    if (t === 'trans' && reu?.pegado) requestAnimationFrame(() => alFinal(false));
  }
  function pintarPestanas() {
    for (const b of P.querySelectorAll('[role=tab]')) {
      const n = reu?.sinVer[b.dataset.tab] || 0, i = b.querySelector('i');
      i.hidden = !n || b.dataset.tab === P.dataset.tab; i.textContent = b.dataset.tab === 'notas' ? '•' : String(n);
    }
  }
  for (const b of P.querySelectorAll('[role=tab]')) {
    b.addEventListener('click', () => pestana(b.dataset.tab));
    b.addEventListener('keydown', (e) => {
      const i = TABS.indexOf(P.dataset.tab);
      if (e.key === 'ArrowRight') { e.preventDefault(); pestana(TABS[(i + 1) % 3]); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); pestana(TABS[(i + 2) % 3]); }
    });
  }
  function modo() {
    const m = forzarPestanas || P.getBoundingClientRect().width < PESTANAS_BAJO_PX ? 'pestanas' : 'columnas';
    if (P.dataset.modo !== m) { P.dataset.modo = m; pintarPestanas(); }
  }
  new ResizeObserver(modo).observe(P);

  // ---------- consentimiento ----------
  $('rn-consent-x').addEventListener('click', () => {
    if (reu) consentVisto.add(reu.id);
    $('rn-consent').hidden = true; alCambiar?.();
  });

  // ---------- fin: tarjeta del acta en la conversación ----------
  function fin(d) {
    if (finalizadas.has(d.reunion_id)) return;
    finalizadas.add(d.reunion_id);
    const titulo = reu && reu.id === d.reunion_id ? reu.titulo : 'Reunión';
    if (reu && reu.id === d.reunion_id) salir();
    const el = h('article', 'dres rfin');
    const ruta = String(d.acta_ruta || '').trim();
    el.dataset.r = ruta ? 'ok' : 'err';
    el.innerHTML = `<header class="dc-h">${svg('acta')}<span class="dc-k">REUNIÓN · ACTA</span><span class="dr-badge"></span></header>
      <h3 class="dc-t" tabindex="-1"></h3><p class="dc-sub rf-sub"></p>
      <dl class="dc-meta"><dt>${svg('reloj')}Duración</dt><dd class="rf-dur"></dd><dt>${svg('segmentos')}Segmentos</dt><dd class="rf-n"></dd>
      <dt>${svg('carpeta')}Acta</dt><dd class="dr-rutad"><code class="dr-ruta"></code><button type="button" class="mini dr-cp">${svg('copiar')}<span>Copiar ruta</span></button></dd></dl>`;
    const q = (s) => el.querySelector(s);
    q('.dr-badge').textContent = ruta ? '✓ GUARDADA' : '✕ SIN ACTA';
    q('.dc-t').textContent = titulo;
    const n = Math.max(0, Math.floor(Number(d.n_segmentos) || 0));
    q('.rf-dur').textContent = duracionLegible(d.duracion_s);
    q('.rf-n').textContent = `${n.toLocaleString('es')} segmento${n === 1 ? '' : 's'} transcritos`;
    q('.rf-sub').textContent = ruta
      ? 'Resumen, decisiones, tareas, preguntas abiertas y la transcripción completa. No se guardó audio.' + (motivoFin(d.motivo) ? ' ' + motivoFin(d.motivo) : '')
      : 'No se pudo escribir el acta.' + (motivoFin(d.motivo) ? ' ' + motivoFin(d.motivo) : '');
    q('.dr-ruta').textContent = ruta || '—';
    q('.dr-ruta').classList.toggle('falta', !ruta);
    const cp = q('.dr-cp'); cp.hidden = !ruta;
    cp.addEventListener('click', async () => { const ok = await copiarTexto(ruta); cp.lastChild.textContent = ok ? 'Copiada ✓' : 'No se pudo copiar'; setTimeout(() => { cp.lastChild.textContent = 'Copiar ruta'; }, 1800); });
    agregar(el);
    actas.set(d.reunion_id, el);
    if (log) log(`reunión ${d.reunion_id} fin: acta=${ruta ? 'sí' : 'no'} segmentos=${n}${d._local ? ' (sin reunion.fin)' : ''}`);
  }

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  function pasoPrueba(accion, arg) {
    const ver = (el) => { logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, el.offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; };
    switch (accion) {
      case 'abrir': abrirPop('iniciar'); return 300;
      case 'titulo': $('rn-tit-in').value = arg; return 150;
      case 'iniciar': if (!conectado) return -1; iniciar($('rn-tit-in').value); return 600;
      case 'activa': return reu ? 100 : -1;
      case 'segs': return reu && reu.nSeg >= Number(arg || 1) ? 100 : -1;
      case 'consejos': return reu && reu.consejos.length >= Number(arg || 1) ? 100 : -1;
      case 'notas': return reu && $('rn-notas').querySelector('.md-h, ul, p:not(.rn-vacio)') ? 100 : -1;
      case 'arriba': trans.scrollTop = 0; trans.dispatchEvent(new Event('scroll')); return 300;
      case 'abajo': alFinal(true); return 300;
      case 'hecho': { const c = reu?.consejos.find((x) => !arg || x.tipo === arg); if (!c) return -1; hecho(c.consejo_id); return 400; }
      case 'pestanas': forzarPestanas = arg !== '0'; modo(); return 300;
      case 'pestana': pestana(arg, false); return 300;
      case 'consent': return !$('rn-consent').hidden ? 100 : -1;
      case 'descartar': $('rn-consent-x').click(); return 300;
      case 'pedirnotas': pedirNotas(); return 800;
      case 'terminar': if (!reu) return -1; abrirPop('terminar'); setTimeout(terminar, 400); return 900;
      case 'acta': { const a = [...actas.values()].at(-1); if (!a) return -1; ver(a); return 400; }
      default: return 0;
    }
  }

  pintarBoton();
  return {
    evento(nombre, d) {
      if (nombre === 'reunion.estado') estado(d);
      else if (nombre === 'reunion.transcripcion') segmento(d);
      else if (nombre === 'reunion.notas') notas(d);
      else if (nombre === 'reunion.consejo') consejo(d);
      else if (nombre === 'reunion.fin') fin(d);
    },
    conexion(c) { conectado = c; if (c) sincronizar(); pintar(); if (!c && reu) $('rn-msg').textContent = 'Sin conexión con Jarvis: la reunión sigue en el equipo, se recuperará al reconectar.'; else $('rn-msg').textContent = ''; },
    activa: () => !!reu,
    popAbierto: () => !pop.hidden,
    cerrarPop,
    /** px que ocupa el panel de la reunión por abajo (la escena se encoge y sube). */
    /** rectángulos que las etiquetas del grafo deben evitar. */
    obstaculos: () => (P.hidden ? [] : [P.getBoundingClientRect()]),
    reservaAbajo: () => (P.hidden ? 0 : Math.max(0, innerHeight - P.getBoundingClientRect().top + 8)),
    prueba: prueba ? pasoPrueba : null,
  };
}
