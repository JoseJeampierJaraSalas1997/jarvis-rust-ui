// Cabecera «Prioridades + Más» (arreglo de la barra). A la izquierda, siempre visibles, el estado y los interruptores (#estado, #conn,
// #manos, #escb, #voz); detrás, en #hdr-zona, los paneles por orden de prioridad (ORDEN_PANELES, el mismo de index.html). Los que no
// caben pasan solos al menú «⋯ Más ▾» según el ancho de la ventana; lo activo (reunión en curso, flujo en marcha, tareas en curso…)
// se queda siempre a la vista y solo va a «Más» como último recurso (ventana mínima), y entonces «Más» lleva un punto.
// Se mueven LOS MISMOS botones (no copias) entre la barra y el menú: conservan sus listeners y su estado. El reparto es una función
// pura (repartirBarra) probada en node (tests/barra.test.mjs); aquí solo se mide, se mueve y se gestiona el menú (teclado y foco).

/** Paneles de la cabecera, del más importante al menos (es también su orden en la barra y en el menú). */
export const ORDEN_PANELES = ['des', 'reu', 'arts', 'med', 'holob', 'flu', 'flub', 'estu', 'equ', 'tar', 'pro', 'navb'];

// data-e de cada chip que cuenta como actividad en curso (nunca a «Más») o como novedad (si está en «Más», punto en el botón)
const ACTIVO = {des: ['curso'], reu: ['si', 'cerrando'], holob: ['on', 'mini'], flub: ['curso', 'espera'], estu: ['curso', 'pausa'],
  equ: ['curso'], tar: ['curso'], pro: ['curso']};
const AVISO = {des: ['ok', 'err', 'can'], flub: ['ok', 'parcial', 'can', 'err'], estu: ['ok', 'can'], equ: ['cola'], tar: ['nuevo']};

/** Importancia de un chip según su estado (`data-e`): 'activo' | 'aviso' | ''. */
export function importancia(id, e) {
  if (ACTIVO[id]?.includes(e)) return 'activo';
  if (AVISO[id]?.includes(e)) return 'aviso';
  return '';
}

const EPS = 0.5;   // medio píxel: el navegador mide con decimales
const anchoDe = (p) => (Number.isFinite(p?.ancho) && p.ancho > 0 ? p.ancho : 0);

/**
 * Qué paneles van en la barra y cuáles en «Más».
 * @param {object} o
 * @param {{id: string, ancho: number, importancia?: ''|'aviso'|'activo'}[]} o.paneles visibles, en orden de prioridad (primero, el más importante)
 * @param {number} o.disponible ancho de la zona de paneles (paneles + «Más» + chuleta)
 * @param {number} [o.hueco] separación entre elementos
 * @param {number} [o.anchoMas] ancho del botón «Más»
 * @param {number} [o.anchoExtra] ancho de la chuleta de atajos: solo se muestra si cabe todo sin «Más»
 * @param {number} [o.ahorro] sitio que se libera a la izquierda (la palabra «JARVIS») si lo activo y «Más» no caben; `disponible` se
 *   mide siempre SIN compactar, así la decisión no depende de si ya lo estaba (sin vaivén)
 * @returns {{dentro: string[], mas: string[], extra: boolean, punto: ''|'aviso'|'activo', compacta: boolean}} `dentro` y `mas` en
 *   orden de prioridad
 */
export function repartirBarra({paneles = [], disponible = 0, hueco = 8, anchoMas = 0, anchoExtra = 0, ahorro = 0} = {}) {
  const ps = paneles.filter((p) => p && p.id);
  const conAncho = ps.filter((p) => anchoDe(p) > 0);
  const total = conAncho.reduce((a, p) => a + anchoDe(p), 0) + Math.max(0, conAncho.length - 1) * hueco;
  const cabe = (x) => x <= disponible + EPS;
  const todos = ps.map((p) => p.id);
  if (anchoExtra > 0 && cabe(total + (conAncho.length ? hueco : 0) + anchoExtra)) return {dentro: todos, mas: [], extra: true, punto: '', compacta: false};
  if (cabe(total)) return {dentro: todos, mas: [], extra: false, punto: '', compacta: false};
  // Hace falta «Más». Si ni lo activo y «Más» caben, se compacta la izquierda (si se puede) y se cuenta con ese sitio.
  const minimo = anchoMas + ps.filter((p) => p.importancia === 'activo').reduce((a, p) => a + (anchoDe(p) ? anchoDe(p) + hueco : 0), 0);
  const compacta = ahorro > 0 && !cabe(minimo);
  const disp = disponible + (compacta ? ahorro : 0);
  if (total <= disp + EPS) return {dentro: todos, mas: [], extra: false, punto: '', compacta};
  // «Más» va al final. Primero lo activo (en orden de prioridad, aprovechando huecos) y luego el resto por prioridad estricta: al
  // primero que no cabe se para, así «Más» es siempre la cola de la lista y nada salta de sitio al cambiar el ancho.
  let libre = disp - anchoMas;
  const elegidos = new Set();
  const tomar = (p) => {
    const coste = anchoDe(p) ? anchoDe(p) + hueco : 0;
    if (coste > libre + EPS) return false;
    elegidos.add(p.id); libre -= coste; return true;
  };
  for (const p of ps) if (p.importancia === 'activo') tomar(p);
  for (const p of ps) if (p.importancia !== 'activo' && !tomar(p)) break;
  const dentro = ps.filter((p) => elegidos.has(p.id)), mas = ps.filter((p) => !elegidos.has(p.id));
  const punto = mas.some((p) => p.importancia === 'activo') ? 'activo' : mas.some((p) => p.importancia === 'aviso') ? 'aviso' : '';
  return {dentro: dentro.map((p) => p.id), mas: mas.map((p) => p.id), extra: false, punto, compacta};
}

/** Siguiente elemento enfocado del menú con el teclado: flechas con vuelta, Inicio y Fin. -1 si el menú está vacío. */
export function indiceMenu(i, n, tecla) {
  if (!n) return -1;
  if (tecla === 'Home') return 0;
  if (tecla === 'End') return n - 1;
  if (tecla === 'ArrowDown') return i < 0 ? 0 : (i + 1) % n;
  if (tecla === 'ArrowUp') return i < 0 ? n - 1 : (i - 1 + n) % n;
  return i;
}

/** Nombre accesible y title del botón «Más» a partir de lo que hay dentro ({nombre, importancia}). */
export function textoMas(items = []) {
  if (!items.length) return {etiqueta: 'Más paneles', title: 'Más paneles'};
  const de = (imp) => items.filter((x) => x.importancia === imp).map((x) => x.nombre);
  const extra = [de('activo').length ? `En curso: ${de('activo').join(', ')}` : '', de('aviso').length ? `Con novedades: ${de('aviso').join(', ')}` : '']
    .filter(Boolean).map((s) => `. ${s}`).join('');
  return {etiqueta: `Más paneles (${items.length})${extra}`, title: `Más paneles: ${items.map((x) => x.nombre).join(', ')}${extra}`};
}

/** Elemento visible al que anclar un popover de `el`: si el chip está escondido en «Más», el botón «Más». */
export function anclaDe(el) {
  const enMenu = el?.closest?.('#hdr-mas-menu');
  return (enMenu && document.getElementById('hdr-mas')) || el;
}

/**
 * Pone en marcha la barra. Recalcula con ResizeObserver (ancho de la ventana, textos de la izquierda) y cuando un chip cambia de
 * estado, de texto o se muestra/oculta (MutationObserver). Con el menú abierto no se mueve nada (se recalcula al cerrarlo).
 * `prueba(accion, arg)` (JARVIS_UI_AUTOTEST, «!barra:»): abrir, cerrar, mas:N (espera N paneles en «Más»), en:<id>,barra|mas, info.
 */
export function iniciarBarra({rm = false, log = null} = {}) {
  const $ = (id) => document.getElementById(id);
  const hdr = $('hdr'), zona = $('hdr-zona'), masW = $('hdr-mas-w'), mas = $('hdr-mas'), menu = $('hdr-mas-menu');
  if (!hdr || !zona || !masW || !mas || !menu) return null;
  const palabra = hdr.querySelector('.marca span');   // «JARVIS»: lo que se esconde al compactar (el logotipo se queda)
  const atajo = zona.querySelector(':scope > .atajo');
  const punto = mas.querySelector('.mas-punto');
  const chips = ORDEN_PANELES.map($).filter((c) => c && zona.contains(c));
  const pulsables = new Set(chips.filter((c) => c.hasAttribute('aria-pressed')));   // «Pantalla»: en el menú, menuitemcheckbox
  const anchos = new Map();   // ancho de cada chip EN LA BARRA (en el menú no se puede medir: se usa el último)
  let abierto = false, pendiente = false, raf = 0, anchoMas = 0, anchoAtajo = 0, ahorro = 0;
  let ultimo = {dentro: [], mas: [], extra: false, punto: '', compacta: false};
  const compacta = () => hdr.classList.contains('compacta');
  mas.classList.toggle('rm', !!rm);

  const enMenu = (c) => c.parentElement === menu;
  const hueco = () => parseFloat(getComputedStyle(zona).columnGap) || 0;
  const nombre = (c) => c.dataset.nombre || c.getAttribute('aria-label') || c.textContent.trim();

  // ---------- medir ----------
  // «Más» y la chuleta: si están ocultos se muestran, se miden y se vuelven a ocultar en la misma tarea (no llega a pintarse)
  function medirOculto(el) {
    const h = el.hidden; el.hidden = false;
    const w = el.getBoundingClientRect().width;
    el.hidden = h; return w;
  }
  function medir() {
    for (const c of chips) if (!c.hidden && !enMenu(c)) { const w = c.getBoundingClientRect().width; if (w > 0) anchos.set(c.id, w); }
    anchoMas = masW.hidden ? anchoMas || medirOculto(masW) : masW.getBoundingClientRect().width;
    if (atajo) anchoAtajo = atajo.hidden ? anchoAtajo || medirOculto(atajo) : atajo.getBoundingClientRect().width;
    if (palabra && !compacta()) ahorro = palabra.getBoundingClientRect().width + (parseFloat(getComputedStyle(palabra.parentElement).columnGap) || 0);
  }
  function repartir() {
    const cs = getComputedStyle(zona);
    // siempre el ancho SIN compactar (si ya lo está, la zona tiene de más lo que ocupaba «JARVIS»)
    const disponible = zona.getBoundingClientRect().width - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - (compacta() ? ahorro : 0);
    const paneles = chips.filter((c) => !c.hidden).map((c) => ({id: c.id, ancho: anchos.get(c.id) || 0, importancia: importancia(c.id, c.dataset.e)}));
    return repartirBarra({paneles, disponible, hueco: hueco(), anchoMas, anchoExtra: anchoAtajo, ahorro});
  }

  // ---------- mover (solo lo que cambia de sitio, para no perder el foco) ----------
  function ordenar(padre, lista, fin) {
    const quiero = new Set(lista);
    let ref = padre.firstElementChild, movido = false;
    const saltar = () => { while (ref && ref !== fin && !quiero.has(ref)) ref = ref.nextElementSibling; };
    saltar();
    for (const c of lista) {
      if (c === ref) { ref = ref.nextElementSibling; saltar(); continue; }
      padre.insertBefore(c, ref && ref !== fin ? ref : fin);
      movido = true;
    }
    return movido;
  }
  // dentro del menú, cada chip es un menuitem (o menuitemcheckbox si es un interruptor con aria-pressed); en la barra, botón otra vez
  function rolDe(c) {
    if (enMenu(c)) {
      const rol = pulsables.has(c) ? 'menuitemcheckbox' : 'menuitem';
      if (c.getAttribute('role') !== rol) c.setAttribute('role', rol);
      if (c.tabIndex !== -1) c.tabIndex = -1;
      if (pulsables.has(c) && c.hasAttribute('aria-pressed')) { c.setAttribute('aria-checked', c.getAttribute('aria-pressed')); c.removeAttribute('aria-pressed'); }
    } else {
      if (c.hasAttribute('role')) c.removeAttribute('role');
      if (c.hasAttribute('tabindex')) c.removeAttribute('tabindex');
      // aria-pressed lo escribe el módulo dueño (holoctl.js): si ya lo volvió a poner, manda sobre el aria-checked del menú
      if (pulsables.has(c) && c.hasAttribute('aria-checked')) {
        if (!c.hasAttribute('aria-pressed')) c.setAttribute('aria-pressed', c.getAttribute('aria-checked'));
        c.removeAttribute('aria-checked');
      }
    }
  }
  function aplicar(r) {
    const aMas = new Set(r.mas), foco = document.activeElement;
    const alMenu = chips.filter((c) => !c.hidden && aMas.has(c.id)), aBarra = chips.filter((c) => c.hidden || !aMas.has(c.id));
    const movido = ordenar(zona, aBarra, masW) | ordenar(menu, alMenu, null);
    for (const c of chips) rolDe(c);
    if (masW.hidden !== !alMenu.length) masW.hidden = !alMenu.length;
    if (atajo && atajo.hidden !== !r.extra) atajo.hidden = !r.extra;
    if (compacta() !== r.compacta) hdr.classList.toggle('compacta', r.compacta);
    if ((mas.dataset.punto || '') !== r.punto) mas.dataset.punto = r.punto;
    if (punto) punto.hidden = !r.punto;
    const t = textoMas(alMenu.map((c) => ({nombre: nombre(c), importancia: importancia(c.id, c.dataset.e)})));
    if (mas.getAttribute('aria-label') !== t.etiqueta) mas.setAttribute('aria-label', t.etiqueta);
    if (mas.title !== t.title) mas.title = t.title;
    // el foco no se pierde: si su chip acabó escondido en «Más», pasa al botón; si «Más» desaparece, al último panel
    if (movido && foco && foco !== document.activeElement && foco !== document.body) {
      if (chips.includes(foco) && enMenu(foco)) mas.focus({preventScroll: true});
      else if (foco.isConnected) foco.focus({preventScroll: true});
    }
    if (foco === mas && masW.hidden) chips.filter((c) => !c.hidden && !enMenu(c)).at(-1)?.focus({preventScroll: true});
    if (movido && log) log(`barra: dentro=${r.dentro.join(',') || '-'} mas=${r.mas.join(',') || '-'}${r.punto ? ' punto=' + r.punto : ''}${r.compacta ? ' compacta' : ''}`);
    ultimo = r;
    return movido;
  }

  function recalcular() {
    if (!zona.isConnected) return;
    if (abierto) { pendiente = true; for (const c of chips) rolDe(c); return; }   // sin mover nada; aria-checked al día
    // un chip recién llegado a la barra se mide de verdad en la vuelta siguiente (el ancho guardado de «Más» puede estar viejo)
    for (let i = 0; i < 3; i++) { medir(); if (!aplicar(repartir())) return; }
    programar();   // aún moviéndose tras tres vueltas: una más en el cuadro siguiente
  }
  function programar() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; recalcular(); }); }

  // ---------- menú «Más» ----------
  const items = () => [...menu.children].filter((c) => !c.hidden && !c.disabled);
  function colocar() {   // debajo de «Más», alineado a su derecha y siempre dentro de la ventana
    const r = mas.getBoundingClientRect(), w = menu.offsetWidth;
    menu.style.top = Math.round(r.bottom + 6) + 'px';
    menu.style.left = Math.round(Math.max(8, Math.min(r.right - w, innerWidth - w - 8))) + 'px';
    menu.style.maxHeight = Math.max(120, Math.floor(innerHeight - r.bottom - 18)) + 'px';
  }
  function abrir(donde = 'primero') {
    if (abierto || masW.hidden) return false;
    abierto = true; menu.hidden = false; mas.setAttribute('aria-expanded', 'true');
    colocar();
    const its = items();
    (donde === 'ultimo' ? its.at(-1) : its[0])?.focus({preventScroll: true});
    return true;
  }
  function cerrar(devolverFoco = true) {
    if (!abierto) return false;
    abierto = false; menu.hidden = true; mas.setAttribute('aria-expanded', 'false');
    if (devolverFoco) mas.focus({preventScroll: true});
    if (pendiente) { pendiente = false; recalcular(); }
    return true;
  }
  mas.addEventListener('click', () => (abierto ? cerrar() : abrir()));
  mas.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!abierto) abrir(e.key === 'ArrowUp' ? 'ultimo' : 'primero'); else items()[0]?.focus(); }
    else if (e.key === 'Escape' && abierto) { e.preventDefault(); e.stopPropagation(); cerrar(); }
  });
  menu.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      const its = items();
      its[indiceMenu(its.indexOf(document.activeElement), its.length, e.key)]?.focus();
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrar(); }
    else if (e.key === 'Tab') cerrar();   // el Tab normal sigue desde «Más»: al siguiente (o al anterior con Mayús)
  });
  // elegir un panel: antes que su propio botón, se cierra el menú y el foco pasa a «Más». Así su panel guarda «Más» como el foco al
  // que volver al cerrarse, y un popover (el de Reunión) se ancla a «Más» con anclaDe().
  menu.addEventListener('click', (e) => { if (e.target.closest?.('#hdr-mas-menu > *')) cerrar(true); }, true);
  // clic fuera: cierra; si el clic no deja el foco en otro sitio, vuelve a «Más»
  document.addEventListener('pointerdown', (e) => {
    if (!abierto || menu.contains(e.target) || mas.contains(e.target)) return;
    const teniaFoco = menu.contains(document.activeElement);
    cerrar(false);
    if (teniaFoco) setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) mas.focus({preventScroll: true}); }, 0);
  }, true);

  // ---------- cuándo recalcular ----------
  new ResizeObserver(() => { if (abierto) colocar(); programar(); }).observe(zona);
  // microtarea: antes de pintar, sin un cuadro con la barra desbordada. Si cambia el texto de un chip que está en «Más», su ancho
  // guardado ya no vale: sin ancho cuenta como 0 (cabe), pasa a la barra, se mide y, si no cabe, vuelve al menú en la misma vuelta.
  const mo = new MutationObserver((recs) => {
    for (const r of recs) {
      const c = chips.find((x) => x.contains(r.target));
      if (c && enMenu(c) && (r.type !== 'attributes' || r.target !== c)) anchos.delete(c.id);
    }
    recalcular();
  });
  for (const c of chips) mo.observe(c, {attributes: true, attributeFilter: ['hidden', 'data-e', 'aria-pressed', 'disabled'], childList: true, characterData: true, subtree: true});
  // con las fuentes ya cargadas los anchos cambian: se vuelve a medir todo (lo del menú, de vuelta a la barra para medirlo)
  document.fonts?.ready?.then(() => {
    anchoMas = 0; anchoAtajo = 0;
    if (!abierto) { anchos.clear(); for (const c of chips) if (enMenu(c)) zona.insertBefore(c, masW); }
    recalcular();
  });
  recalcular();

  function prueba(accion, arg) {
    switch (accion) {
      case 'abrir': abrir(); return 400;
      case 'cerrar': cerrar(); return 200;
      case 'mas': return ultimo.mas.length === Number(arg) ? 100 : -1;
      case 'en': { const [id, donde] = String(arg).split(','); const c = $(id); return c && (enMenu(c) ? 'mas' : 'barra') === donde ? 100 : -1; }
      case 'info': log && log(`barra: dentro=${ultimo.dentro.join(',')} mas=${ultimo.mas.join(',')} punto=${ultimo.punto || '-'} compacta=${ultimo.compacta} abierto=${abierto}`); return 100;
      default: return 100;
    }
  }
  return {recalcular, abrir, cerrar, abierto: () => abierto, estado: () => ({...ultimo}), ancla: anclaDe, prueba};
}
