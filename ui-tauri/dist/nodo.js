// v1.15 — Centro del grafo funcional (contrato app-v1 §v1.15 A). Al hacer clic en un nodo del grafo, la esfera de partículas se condensa
// en un panel holográfico en el centro con el detalle del nodo (`memoria.nodo {id}`):
// · cabecera: tipo, título, subtítulo y fecha; acciones «Escúchalo» (`memoria.nodo.narrar`: onda de voz mientras habla y «Detener»),
//   «Preguntar sobre esto» (rellena la caja del chat con el contexto), «Abrir» y «Continuar» (se le piden a Jarvis por texto);
// · contenido con scroll: resumen y bloques — conversación en burbujas (tú / Jarvis) con las herramientas en una línea discreta, texto
//   (markdown seguro), listas, archivos y commits —; al final, chips de relacionados navegables (el centro cambia a ese nodo).
// · se cierra con Esc, con la ✕ o con un clic en la escena fuera del panel; la esfera vuelve a su forma.
// Sin backend v1.15 (`memoria.nodo` → desconocido) muestra lo que ya trae el nodo del grafo (etiqueta y detalle) y sus vecinos.
// Todo el texto del backend entra con textContent o con el markdown seguro de md.js (nunca HTML).
import {TIPOS, icono} from './grafo.js';
import {renderMarkdown} from './md.js';

const svg = (p, cls = '') => `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 16 16" aria-hidden="true">${p}</svg>`;
export const ICO = {
  narrar: '<path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M10.5 5.5q1.6 2.5 0 5M12.5 3.5q3.2 4.5 0 9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  preguntar: '<path d="M2.5 3.5h11v7H7l-3 2.5v-2.5H2.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  abrir: '<path d="M9.5 2.5h4v4M13.5 2.5L8 8M12 9.5v4H2.5V4h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  continuar: '<path d="M4 3l8 5-8 5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  detener: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>',
  herramienta: '<path d="M10.2 2.3a3.2 3.2 0 00-3.9 4.1L2.4 10.3a1.3 1.3 0 001.8 1.8l3.9-3.9a3.2 3.2 0 004.1-3.9L10.4 6.1 8.6 5.6 8.1 3.8z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
  archivo: '<path d="M4 1.8h5.2L12.5 5v9.2H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  commit: '<circle cx="8" cy="8" r="2.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M1.5 8h3.9M10.6 8h3.9" stroke="currentColor" stroke-width="1.4"/>',
  x: '<path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
};
/** Etiquetas de las acciones (en el orden en que se pintan). */
export const ACCIONES = {narrar: 'Escúchalo', preguntar: 'Preguntar sobre esto', abrir: 'Abrir', continuar: 'Continuar'};
const ORDEN_ACC = ['narrar', 'preguntar', 'abrir', 'continuar'];
const ARTICULO = {sesion: 'la sesión', tarea: 'la tarea', skill: 'la skill', proyecto: 'el proyecto', dato: 'el dato', persona: 'la persona',
  documento: 'el documento', tema: 'el tema', especialista: 'el especialista', pagina: 'la página', yo: 'lo que sabes de mí'};

export const nombreTipo = (t) => (t === 'yo' ? 'Tú' : TIPOS[t]?.nombre || 'Nodo');
const unaLinea = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const corta = (s, n) => { s = unaLinea(s); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

/** Modelo del panel a partir del nodo del grafo (sin backend v1.15, o mientras llega `memoria.nodo`): etiqueta, detalle y vecinos. */
export function modeloDesdeGrafo(nodo, vecinos = []) {
  const det = unaLinea(nodo?.detalle);
  const tit = unaLinea(nodo?.etiqueta) || nombreTipo(nodo?.tipo);
  return {
    id: nodo?.id, tipo: nodo?.tipo || 'dato', titulo: tit, parcial: true,
    bloques: det && det !== tit ? [{tipo: 'texto', texto: String(nodo.detalle).trim()}] : [],
    relacionados: (vecinos || []).filter((v) => v && v.tipo !== 'yo' && v.id !== nodo?.id).slice(0, 30).map((v) => ({id: v.id, tipo: v.tipo, etiqueta: v.etiqueta})),
    acciones: [{tipo: 'preguntar'}],
  };
}
/** Acciones a pintar (objetos {tipo, ruta?}), en orden fijo; `narrar` solo si el backend lo admite. */
export function accionesDe(m, {narrar = true} = {}) {
  const a = (m?.acciones || []).map((x) => (typeof x === 'string' ? {tipo: x} : x)).filter((x) => x && ACCIONES[x.tipo]);
  return ORDEN_ACC.map((t) => a.find((x) => x.tipo === t)).filter((x) => x && (narrar || x.tipo !== 'narrar'));
}
/** Texto que «Preguntar sobre esto» deja en la caja: «Sobre la sesión «Plan de la app»: ». */
export function textoPreguntar(m, acc) {
  const c = unaLinea(acc?.contexto).replace(/[\s:.]+$/, '');   // el backend lo da hecho: «Sobre «título»»
  if (c) return `${corta(c, 300)}: `;
  return `Sobre ${ARTICULO[m?.tipo] || 'esto'}${m?.tipo === 'yo' ? '' : ` «${corta(m?.titulo, 80)}»`}: `;
}
/** Lo que «Abrir» le pide a Jarvis (v1.14 `abrir`): la ruta de la acción o del nodo, o el título. */
export function textoAbrir(m, acc) {
  const r = unaLinea(acc?.ruta || m?.ruta);
  return r ? `Abre ${r}` : `Abre ${ARTICULO[m?.tipo] || ''} «${corta(m?.titulo, 80)}»`.replace(/\s+/g, ' ');
}
/** «Continuar» aún no tiene comando en el backend: deja en la caja el arranque para retomar la conversación (como «Preguntar»). */
export function textoContinuar(m) { return `Continuemos ${m?.tipo === 'sesion' ? 'la conversación' : ARTICULO[m?.tipo] || 'con'} «${corta(m?.titulo, 80)}»: `; }
/** Fecha legible: número (s UNIX) → «12 oct 2026, 21:09»; texto → tal cual. */
export function fechaLegible(f) {
  if (typeof f === 'number' && Number.isFinite(f) && f > 0) {
    try { return new Date(f * 1000).toLocaleString('es', {day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'}); } catch { return ''; }
  }
  return typeof f === 'string' ? unaLinea(f) : '';
}
/** Rectángulo del panel (px) dentro del hueco de la escena: centrado en la esfera y algo mayor que ella, sin salirse ni tapar el chat. */
export function rectPanel(c, vw, vh, limDer) {
  const der = Math.max(380, (limDer || vw) - 16);
  const w = Math.round(Math.max(340, Math.min(c.r * 2.3, 600, der - 24)));
  const h = Math.round(Math.max(320, Math.min(c.r * 2.5, 680, vh - 64 - 16)));
  const left = Math.round(Math.max(12, Math.min(c.x - w / 2, der - w)));
  const top = Math.round(Math.max(64, Math.min(c.y - h / 2, vh - 12 - h)));
  return {left, top, w, h, x: left + w / 2, y: top + h / 2};
}
/** Narración: fase siguiente ante un suceso. Fases: nada | pidiendo | preparando | hablando | fin.
 *  Sucesos: {t:'pedir'} | {t:'resp'} | {t:'error'} | {t:'estado', estado} | {t:'fin', resultado} | {t:'detener'}. */
export function faseNarracion(f, ev) {
  switch (ev.t) {
    case 'pedir': return 'pidiendo';
    case 'resp': return f === 'pidiendo' ? 'preparando' : f;
    case 'error': case 'detener': return 'nada';
    case 'estado':
      if ((f === 'pidiendo' || f === 'preparando') && ev.estado === 'hablando') return 'hablando';
      if (f === 'hablando' && ev.estado !== 'hablando') return 'fin';
      return f;
    case 'fin': return f === 'nada' || f === 'fin' ? f : ev.resultado === 'ok' ? 'fin' : 'nada';
    default: return f;
  }
}
/** Activaciones de turno sin transcripción del usuario (la app no pinta «Escuchando…»): flujo (v1.10) y la narración de un nodo. */
export const ACTIVACIONES_SIN_USUARIO = ['flujo', 'narrar', 'narracion', 'nodo'];

function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const codigo = (e) => String(e).split(':')[0].trim();
const hora = (ts) => (typeof ts === 'number' && ts > 0 ? new Date(ts * 1000).toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'}) : '');

/**
 * @param o.escena     escena.js (centro, condensar, amp)
 * @param o.grafo      () → grafo.js (fijar, marcar, soltar, nodo)
 * @param o.cmd        comando al bus; o.errorLegible(e)
 * @param o.txt        la caja de texto (#txt) y o.autoAltura()
 * @param o.decir      (texto) → se lo pide a Jarvis como si se escribiera
 * @param o.limDer     () → px del borde izquierdo del panel de conversación
 */
/** v1.18: URL http/https de una página (la ruta de su acción `abrir`), o null. */
export function urlDePagina(m) {
  if (m?.tipo !== 'pagina') return null;
  const a = (m.acciones || []).find((x) => x && x.tipo === 'abrir' && /^https?:\/\/[^\s]+$/i.test(String(x.ruta || '')));
  return a ? a.ruta : /^https?:\/\/[^\s]+$/i.test(String(m.ruta || '')) ? m.ruta : null;
}
/** v1.18 (F): id del informe de un nodo `tarea` (el del detalle o, si no, el que conoce el panel de tareas por su `tarea_id`). */
export function informeDeNodo(m, porTarea) {
  if (m?.tipo !== 'tarea') return null;
  if (m.artefacto_id) return m.artefacto_id;
  const k = String(m.id || '').match(/\bk-[0-9a-f]+/i);
  return (k && porTarea ? porTarea(k[0]) : null) || null;
}

export function iniciarNodo({escena, grafo, cmd, errorLegible, txt, autoAltura, decir, limDer, rm, log, prueba, tiraMedios, verInforme, informeDeTarea}) {
  const $ = (id) => document.getElementById(id);
  const el = $('ncentro'), cont = $('nc-c'), accs = $('nc-acc'), voz = $('nc-voz'), estadoEl = $('nc-estado');
  let abierto = false, m = null, token = 0, soportado = null, narrable = true, focoAntes = null, tSalir = 0, rect = null;
  let narr = {fase: 'nada', id: null, turno: null, texto: '', t0: 0}, estadoJarvis = 'inactivo', raf = 0;

  // ================= abrir / cerrar =================
  function colocar() {
    if (!abierto) return;
    rect = rectPanel(escena.centro(), innerWidth, innerHeight, limDer());
    Object.assign(el.style, {left: rect.left + 'px', top: rect.top + 'px', width: rect.w + 'px', height: rect.h + 'px'});
    escena.condensar(true, rect);
  }
  /** Abre (o cambia a) el nodo `id`. `nodo` y `vecinos` vienen del grafo (para pintar algo al instante y como respaldo). */
  function abrir(id, nodo, vecinos) {
    const nuevo = !abierto;
    clearTimeout(tSalir);
    if (nuevo) {
      focoAntes = document.activeElement;
      abierto = true; el.hidden = false;
      el.classList.remove('saliendo'); el.classList.add('entrando');
      colocar();
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('entrando')));
    } else if (m?.id !== id) {
      cont.classList.remove('cambio'); void cont.offsetWidth; cont.classList.add('cambio');
    }
    const base = modeloDesdeGrafo(nodo || {id, tipo: 'dato', etiqueta: id}, vecinos);
    if (m?.id !== id || !m) { m = base; pintar(); cont.scrollTop = 0; }
    if (nuevo) $('nc-t').focus({preventScroll: true});
    cargar(id, base);
    log && log(`nodo abrir ${id} (${base.tipo})`);
  }
  async function cargar(id, base) {
    const k = ++token;
    if (soportado === false) { estado(''); return; }
    estado('Cargando el detalle…', 'cargando');
    try {
      const r = await cmd('memoria.nodo', {id});
      if (k !== token || !abierto) return;
      soportado = true;
      m = r; pintar();
      estado('');
      grafo()?.marcar(m.id);
      log && log(`memoria.nodo ${id} → ${r.tipo} bloques=${r.bloques.map((b) => b.tipo + (b.turnos ? ':' + b.turnos.length : '')).join(',') || '-'} relacionados=${r.relacionados.length} acciones=${r.acciones.map((a) => a.tipo).join(',') || '-'}`);
    } catch (e) {
      if (k !== token || !abierto) return;
      const c = codigo(e);
      if (c === 'desconocido') { soportado = false; estado(''); log && log('memoria.nodo desconocido: se muestra el nodo del grafo'); return; }
      m = base; pintar();
      // `invalido` (el nodo ya no está en el grafo o su detalle no se puede leer): lo que trae el grafo, con una nota discreta
      if (c === 'invalido') estado('Solo tengo lo que muestra el grafo para este nodo.');
      else estado('No pude cargar el detalle: ' + errorLegible(e), 'error');
      log && log(`memoria.nodo ${id} error ${c}`);
    }
  }
  function cerrar() {
    if (!abierto) return false;
    abierto = false; token++;
    el.classList.add('saliendo');
    escena.condensar(false);
    clearTimeout(tSalir);
    tSalir = setTimeout(() => { el.hidden = true; el.classList.remove('saliendo'); }, rm ? 0 : 260);
    pararOnda();
    log && log(`nodo cerrar ${m?.id || ''}`);
    const f = focoAntes; focoAntes = null;
    grafo()?.soltar();
    if (el.contains(document.activeElement)) (f && document.contains(f) && !el.contains(f) ? f : txt).focus({preventScroll: true});
    return true;
  }
  function irA(r) {
    const g = grafo();
    if (g?.nodo(r.id)) { g.fijar(r.id); return; }
    abrir(r.id, {id: r.id, tipo: r.tipo, etiqueta: r.etiqueta}, []);
    g?.marcar(r.id);
  }
  function estado(t, cls = '') { estadoEl.textContent = t; estadoEl.className = 'nc-estado' + (cls ? ' ' + cls : ''); estadoEl.hidden = !t; }

  // ================= pintar =================
  function pintar() {
    const T = TIPOS[m.tipo] || TIPOS.dato;
    el.style.setProperty('--c', m.tipo === 'yo' ? 'var(--a1)' : T.col);
    el.dataset.tipo = m.tipo;
    $('nc-tipo').innerHTML = icono(T.forma, T.col) + '<span></span>';
    $('nc-tipo').lastChild.textContent = nombreTipo(m.tipo).toUpperCase();
    $('nc-t').textContent = m.titulo;
    const sub = [unaLinea(m.subtitulo), fechaLegible(m.fecha)].filter(Boolean).join(' · ');
    $('nc-sub').textContent = sub; $('nc-sub').hidden = !sub;
    el.setAttribute('aria-label', `Detalle: ${nombreTipo(m.tipo)} ${m.titulo}`);
    pintarAcciones();
    pintarVoz();
    cont.replaceChildren();
    if (m.resumen) { const r = h('div', 'nc-res nc-md'); r.appendChild(renderMarkdown(m.resumen)); cont.appendChild(r); }
    // v1.18: una página muestra su URL (copiable; «Abrir» se lo pide a Jarvis) y una tarea de análisis, su informe
    const url = urlDePagina(m);
    if (url) {
      const s = h('section', 'nc-b nc-url'); s.setAttribute('aria-label', 'Dirección de la página');
      s.appendChild(h('h3', 'nc-sec', 'DIRECCIÓN'));
      const fila = h('div', 'nc-url-f'), c = h('code', null, url); c.title = url;
      const cp = h('button', 'mini nc-url-cp', 'Copiar'); cp.type = 'button';
      cp.addEventListener('click', async () => { try { await navigator.clipboard.writeText(url); cp.textContent = 'Copiado ✓'; } catch { cp.textContent = 'No se pudo'; } setTimeout(() => { cp.textContent = 'Copiar'; }, 1500); });
      fila.append(c, cp); s.appendChild(fila); cont.appendChild(s);
    }
    const inf = informeDeNodo(m, informeDeTarea);
    if (inf && verInforme) {
      const s = h('section', 'nc-b nc-informe'); s.setAttribute('aria-label', 'Informe del análisis');
      s.appendChild(h('h3', 'nc-sec', 'INFORME'));
      const b = h('button', 'mini prim nc-inf'); b.type = 'button'; b.dataset.artefacto = inf;
      b.innerHTML = svg(ICO.archivo) + '<span>Ver el informe</span>';
      b.addEventListener('click', async () => {
        log && log(`nodo informe ${m.id} → ${inf}`);
        if (!(await verInforme(inf))) estado('Jarvis ya no tiene ese informe.', 'error');
      });
      s.appendChild(b); cont.appendChild(s);
    }
    for (const b of m.bloques || []) cont.appendChild(bloque(b));
    if (!(m.bloques || []).length && !m.resumen) cont.appendChild(h('p', 'nc-vacio', m.parcial ? 'Este nodo no tiene más detalle guardado.' : 'Sin detalle.'));
    if ((m.relacionados || []).length) {
      const s = h('section', 'nc-rel'); s.setAttribute('aria-label', 'Relacionados');
      s.appendChild(h('h3', 'nc-sec', 'RELACIONADOS'));
      const ul = h('ul', 'nc-chips');
      for (const r of m.relacionados) {
        const T2 = TIPOS[r.tipo] || TIPOS.dato;
        const li = h('li'), b = h('button', 'nc-chip'); b.type = 'button';
        b.style.setProperty('--c', T2.col);
        b.innerHTML = icono(T2.forma, T2.col) + '<span></span>';
        b.lastChild.textContent = corta(r.etiqueta, 42);
        b.title = `${nombreTipo(r.tipo)}: ${r.etiqueta} — ver su detalle`;
        b.addEventListener('click', () => irA(r));
        li.appendChild(b); ul.appendChild(li);
      }
      s.appendChild(ul); cont.appendChild(s);
    }
  }
  function bloque(b) {
    const s = h('section', 'nc-b nc-' + b.tipo);
    if (b.tipo === 'conversacion') {
      s.setAttribute('aria-label', `Conversación, ${b.turnos.length} mensajes`);
      if (b.omitidos > 0) s.appendChild(h('p', 'nc-omit', `${b.omitidos} ${b.omitidos === 1 ? 'mensaje anterior omitido' : 'mensajes anteriores omitidos'} (se muestran los ${b.turnos.length} más recientes)`));
      for (const t of b.turnos) {
        if (t.rol === 'herramienta') {
          const l = h('div', 'nc-herr'); l.innerHTML = svg(ICO.herramienta); l.appendChild(h('span', null, t.texto.replace(/^herramienta:\s*/i, '')));
          l.setAttribute('aria-label', 'Herramienta: ' + t.texto.replace(/^herramienta:\s*/i, ''));
          s.appendChild(l); continue;
        }
        const u = t.rol === 'usuario';
        const bb = h('div', 'nc-burb ' + (u ? 'u' : 'j'));
        const q = h('span', 'nc-quien', u ? 'TÚ' : 'JARVIS');
        const hh = hora(t.ts); if (hh) q.appendChild(h('small', null, hh));
        bb.append(q, h('span', 'nc-txt', t.texto));
        s.appendChild(bb);
      }
    } else if (b.tipo === 'texto') {
      if (b.titulo) s.appendChild(h('h3', 'nc-sec', b.titulo.toUpperCase()));
      const d = h('div', 'nc-md'); d.appendChild(renderMarkdown(b.texto)); s.appendChild(d);
    } else if (b.tipo === 'lista' && m?.tipo === 'pagina' && /^temas$/i.test(b.titulo || '')) {   // v1.18: temas de una página como chips
      s.classList.add('nc-temas');
      s.appendChild(h('h3', 'nc-sec', 'TEMAS'));
      const ul = h('ul', 'nc-chips');
      for (const i of b.items) { const li = h('li'); const c = h('span', 'nc-chip nc-tema'); c.innerHTML = icono(TIPOS.tema.forma, TIPOS.tema.col) + '<span></span>'; c.lastChild.textContent = corta(i, 42); li.appendChild(c); ul.appendChild(li); }
      s.appendChild(ul);
    } else if (b.tipo === 'lista') {
      if (b.titulo) s.appendChild(h('h3', 'nc-sec', b.titulo.toUpperCase()));
      const ul = h('ul', 'nc-lista'); for (const i of b.items) ul.appendChild(h('li', null, i)); s.appendChild(ul);
    } else if (b.tipo === 'archivos') {
      s.appendChild(h('h3', 'nc-sec', b.rutas.length === 1 ? 'ARCHIVO' : `ARCHIVOS · ${b.rutas.length}`));
      const ul = h('ul', 'nc-arch');
      for (const r of b.rutas) {   // carpeta (se recorta) + nombre (siempre visible)
        const li = h('li'); li.innerHTML = svg(ICO.archivo); li.title = r;
        const i = r.replace(/\/+$/, '').lastIndexOf('/');
        const c = h('code'); c.append(h('span', 'nc-dir', i >= 0 ? r.slice(0, i + 1) : ''), h('b', null, i >= 0 ? r.slice(i + 1) : r));
        li.appendChild(c); ul.appendChild(li);
      }
      s.appendChild(ul);
    } else if (b.tipo === 'medios') {   // v1.16: tira de miniaturas (medios.js); clic → la galería ampliada en ese medio
      s.appendChild(h('h3', 'nc-sec', b.medio_ids.length === 1 ? 'MEDIO' : `MEDIOS · ${b.medio_ids.length}`));
      if (tiraMedios) tiraMedios(s, b.medio_ids); else s.appendChild(h('p', 'nc-vacio', 'Galería no disponible.'));
    } else if (b.tipo === 'commits') {
      s.appendChild(h('h3', 'nc-sec', `COMMITS · ${b.items.length}`));
      const ul = h('ul', 'nc-commits');
      for (const c of b.items) { const li = h('li'); li.innerHTML = svg(ICO.commit); li.append(h('code', null, c.sha.slice(0, 7)), h('span', null, c.mensaje)); ul.appendChild(li); }
      s.appendChild(ul);
    }
    return s;
  }
  function pintarAcciones() {
    accs.replaceChildren();
    for (const a of accionesDe(m, {narrar: narrable && soportado !== false})) {
      const b = h('button', 'mini nc-a nc-a-' + a.tipo); b.type = 'button'; b.dataset.accion = a.tipo;
      b.innerHTML = svg(ICO[a.tipo]) + '<span></span>';
      b.lastChild.textContent = ACCIONES[a.tipo];   // los nombres de la app; la etiqueta del backend va en el título
      b.title = a.tipo === 'abrir' ? textoAbrir(m, a).replace(/^Abre /, 'Abrir ') : a.tipo === 'continuar' ? 'Escribe cómo seguir esta conversación (se envía cuando quieras)'
        : (a.etiqueta || ACCIONES[a.tipo]);
      b.addEventListener('click', () => accion(a, b));
      accs.appendChild(b);
    }
    accs.hidden = !accs.children.length;
    pintarVoz();
  }

  // ================= acciones =================
  async function accion(a, b) {
    if (a.tipo === 'narrar') return narrar();
    if (a.tipo === 'preguntar') {
      txt.value = textoPreguntar(m, a); autoAltura(); txt.focus();
      try { txt.setSelectionRange(txt.value.length, txt.value.length); } catch {}
      log && log(`nodo preguntar ${m.id}`);
      return;
    }
    if (a.tipo === 'continuar') {
      txt.value = textoContinuar(m); autoAltura(); txt.focus();
      try { txt.setSelectionRange(txt.value.length, txt.value.length); } catch {}
      log && log(`nodo continuar ${m.id}`);
      return;
    }
    const t = textoAbrir(m, a);
    if (decir(t) !== false) { log && log(`nodo ${a.tipo} ${m.id} → «${t}»`); b.classList.add('hecho'); setTimeout(() => b.classList.remove('hecho'), 1600); }
  }
  async function narrar() {
    if (narr.fase === 'pidiendo' || narr.fase === 'preparando' || narr.fase === 'hablando') return detener();
    narr = {fase: faseNarracion(narr.fase, {t: 'pedir'}), id: m.id, turno: null, texto: '', t0: performance.now()};
    pintarVoz();
    try {
      const r = await cmd('memoria.nodo.narrar', {id: m.id});
      narr.turno = r.turno_id || null;
      narr.fase = faseNarracion(narr.fase, {t: 'resp'});
      log && log(`memoria.nodo.narrar ${narr.id} → ${narr.turno || 'sin turno'}`);
    } catch (e) {
      narr.fase = faseNarracion(narr.fase, {t: 'error'});
      if (codigo(e) === 'desconocido') { narrable = false; pintarAcciones(); }
      else estado('No pude narrarlo: ' + errorLegible(e), 'error');
      log && log(`memoria.nodo.narrar error ${codigo(e)}`);
    }
    pintarVoz();
  }
  async function detener() {
    narr.fase = faseNarracion(narr.fase, {t: 'detener'}); pintarVoz();
    try { await cmd('turno.cancelar'); } catch (e) { estado(errorLegible(e), 'error'); }
    log && log('nodo narración detenida');
  }
  function pintarVoz() {
    const b = accs.querySelector('.nc-a-narrar');
    const mio = narr.id && m && narr.id === m.id;
    const f = mio ? narr.fase : 'nada';
    el.dataset.voz = f;
    if (b) {
      const activo = f === 'pidiendo' || f === 'preparando' || f === 'hablando';
      b.innerHTML = svg(activo ? ICO.detener : ICO.narrar) + '<span></span>';
      b.lastChild.textContent = activo ? 'Detener' : f === 'fin' ? 'Escúchalo otra vez' : ACCIONES.narrar;
      b.setAttribute('aria-pressed', String(activo));
      b.classList.toggle('activo', activo);
      b.title = activo ? 'Detener la narración' : 'Jarvis te lo cuenta en voz alta';
    }
    const ver = mio && f !== 'nada';
    voz.hidden = !ver;
    if (ver) {
      $('nc-voz-e').textContent = f === 'pidiendo' || f === 'preparando' ? 'Preparando el resumen…' : f === 'hablando' ? 'Jarvis te lo está contando' : 'Lo que te conté';
      const t = $('nc-voz-t'); t.textContent = narr.texto; t.hidden = !narr.texto;
    }
    if (f === 'hablando') onda(); else pararOnda();
  }
  // onda de voz: barras que siguen la envolvente real del TTS (escena.amp); con «reducir animaciones», quieta
  const barras = [...voz.querySelectorAll('.nc-onda i')];
  function onda() {
    if (raf || rm) return;
    let t = 0;
    const paso = () => {
      t += 1; const a = escena.amp;
      barras.forEach((x, i) => { const k = 0.18 + Math.min(1, a * (0.6 + 0.8 * Math.abs(Math.sin(t * 0.21 + i * 0.9)) * Math.abs(Math.sin(t * 0.07 + i * 1.7)))); x.style.transform = `scaleY(${k.toFixed(3)})`; });
      raf = requestAnimationFrame(paso);
    };
    raf = requestAnimationFrame(paso);
  }
  function pararOnda() { if (raf) cancelAnimationFrame(raf); raf = 0; barras.forEach((x) => { x.style.transform = ''; }); }

  // ================= eventos =================
  function evento(nombre, d) {
    if (nombre === 'memoria.nodo.narracion') {
      if (narr.id === d.id || (narr.turno && d.turno_id === narr.turno) || (!narr.id && m?.id === d.id)) {
        narr.id = d.id; narr.texto = d.texto; if (d.turno_id) narr.turno = d.turno_id; if (narr.fase === 'nada') narr.fase = 'preparando'; pintarVoz();
      }
      log && log(`memoria.nodo.narracion ${d.id} (${String(d.texto).length} car.)`);
    }
  }
  function estadoGlobal(e) {
    estadoJarvis = e;
    const antes = narr.fase;
    narr.fase = faseNarracion(narr.fase, {t: 'estado', estado: e});
    if (narr.fase !== antes) { log && log(`nodo narración ${antes} → ${narr.fase}`); pintarVoz(); }
  }
  function turnoFin(d) {
    if (narr.fase === 'nada' || narr.fase === 'fin') return;
    if (narr.turno && d.turno_id !== narr.turno) return;
    const antes = narr.fase;
    narr.fase = faseNarracion(narr.fase, {t: 'fin', resultado: d.resultado});
    if (narr.fase !== antes) { log && log(`nodo narración ${antes} → ${narr.fase} (turno.fin ${d.resultado})`); pintarVoz(); }
  }

  $('nc-x').addEventListener('click', cerrar);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrar(); } });

  // ================= pruebas (autotest) =================
  function pruebaAccion(accion, arg) {
    const g = grafo();
    switch (accion) {
      case 'abrir': {   // «!nodo:abrir:<id>» o «!nodo:abrir:tipo=sesion» (el primero de ese tipo)
        if (!g?.primero('yo') && !g?.nodo(arg)) return -1;
        const id = arg.startsWith('tipo=') ? g.primero(arg.slice(5)) : arg;
        if (!id) return -1;
        g.fijar(id); return 500;
      }
      case 'cargado': return abierto && estadoEl.hidden && m && !m.parcial ? 200 : (soportado === false && abierto ? 200 : -1);
      case 'accion': { const b = accs.querySelector(`[data-accion="${arg}"]`); if (!b) return -1; b.click(); return 400; }
      case 'rel': { const b = cont.querySelectorAll('.nc-chip')[Number(arg) || 0]; if (!b) return -1; b.click(); return 500; }
      case 'scroll': cont.scrollTop = arg === 'fin' ? cont.scrollHeight : Number(arg) || 0; return 300;
      case 'voz': return narr.fase === arg ? 200 : -1;   // espera a una fase (preparando, hablando, fin, nada)
      case 'esc': el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true})); return 400;
      case 'fuera': {   // clic en la escena, fuera del panel (esquina inferior izquierda del hueco)
        const x = 30, y = innerHeight - 140, t = document.elementFromPoint(x, y) || document.body;
        t.dispatchEvent(new MouseEvent('mousedown', {clientX: x, clientY: y, bubbles: true, cancelable: true}));
        return 400;
      }
      case 'cerrado': return abierto ? -1 : 300;
      case 'info': log && log('nodo info ' + JSON.stringify(info())); return 100;
      // v1.18: «!nodo:pagina» registra lo que se ve de una página (URL, temas, visitas); «!nodo:informe» pulsa «Ver el informe»
      case 'pagina': {
        if (!m || m.tipo !== 'pagina' || m.parcial) return -1;
        const temas = [...cont.querySelectorAll('.nc-temas .nc-chip')].map((x) => x.textContent);
        const vis = [...cont.querySelectorAll('.nc-lista li')].length;
        log && log(`nodo pagina url=${urlDePagina(m) || '-'} resumen=${m.resumen ? 'sí' : 'no'} temas=${temas.join('|')} visitas=${vis} acciones=${[...accs.children].map((b) => b.dataset.accion).join(',')}`);
        return 200;
      }
      case 'informe': { const b = cont.querySelector('.nc-inf'); if (!b) return -1; b.click(); return 900; }
      default: return 0;
    }
  }
  if (prueba) iniciarNodo.prueba = pruebaAccion;

  return {
    abrir, cerrar, colocar, evento, estadoGlobal, turnoFin,
    abierto: () => abierto,
    rect: () => (abierto && rect ? {left: rect.left, top: rect.top, width: rect.w, height: rect.h} : null),
    relacionados: () => (abierto && m ? (m.relacionados || []).map((r) => r.id) : []),
    conexion(c) { if (c) { soportado = null; narrable = true; } else if (narr.fase !== 'nada') { narr.fase = 'nada'; pintarVoz(); } },
    prueba: pruebaAccion,
    info,
  };
  /** diagnóstico para las pruebas */
  function info() {
    return ({abierto, id: m?.id, tipo: m?.tipo, parcial: !!m?.parcial, bloques: (m?.bloques || []).map((b) => b.tipo), fase: narr.fase,
      burbujas: cont.querySelectorAll('.nc-burb').length, herramientas: cont.querySelectorAll('.nc-herr').length, chips: cont.querySelectorAll('.nc-chip').length,
      scroll: cont.scrollHeight > cont.clientHeight, condensada: +escena.condensada.toFixed(2), acciones: [...accs.querySelectorAll('.nc-a')].map((b) => b.textContent),
      caja: txt.value, foco: document.activeElement?.id || document.activeElement?.className || ''});
  }
}
