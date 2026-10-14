// v1.13 — Equipo de especialistas (contrato app-v1 §v1.13). Cada especialista es un perfil de Hermes; Jarvis los coordina.
// · Cabecera: botón «Equipo» (con un punto del color del que trabaja) → panel con `equipo.listar`: tarjetas agrupadas (Negocio, Día a
//   día, Creatividad, Ingeniería) con icono, nombre, rol, color y estado (libre / trabajando / en cola, con la tarea actual).
//   «Preguntar» rellena la caja de texto con «@id » y la enfoca. «Mesa» pasa a modo selección: 2–4 especialistas + el pedido →
//   «Mesa con @a, @b y @c: pedido» por texto.enviar (el backend reconoce las menciones y la palabra «mesa»).
// · Caja de texto: al escribir «@» aparece la lista de especialistas (↑/↓, Intro o Tab elige, Esc cierra; también con el ratón).
// · Lo usan tareas.js (nombre y color del especialista en la burbuja y en el panel de tareas) y grafo.js (iconos).
// El estado se vuelve a pedir al abrir el panel y, con el panel abierto, tras cada tarea.* que nombra a un especialista.
import {iconoSvg, colorDe, nombreDeId, agrupar, textoEstado, tokenArroba, filtrar, insertarMencion, textoPreguntar, textoMesa,
  MESA_MIN, MESA_MAX, ESTADOS} from './especialistas.js';

const $ = (id) => document.getElementById(id);
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const codigo = (e) => String(e).split(':')[0].trim();
const ICO_PREG = '<path d="M2.5 3.5h11v7H7l-3 2.5v-2.5H2.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>';
const ICO_MESA = '<circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="2.4" r="1.3" fill="currentColor"/><circle cx="13.2" cy="10.6" r="1.3" fill="currentColor"/><circle cx="2.8" cy="10.6" r="1.3" fill="currentColor"/>';
const svg = (p) => `<svg viewBox="0 0 16 16" aria-hidden="true">${p}</svg>`;

/**
 * @param o.cmd        comando al bus
 * @param o.txt        la caja de texto (#txt) y o.autoAltura() para reajustarla
 * @param o.enviar     (texto) → envía como si se escribiera (false si Jarvis está ocupado)
 * @param o.tituloTarea (tarea_id) → título de esa tarea (tareas.js) o ''
 */
export function iniciarEquipo({cmd, errorLegible, txt, autoAltura, enviar, tituloTarea, alCargar, log, prueba}) {
  let lista = [], porId = new Map(), conectado = false, soportado = null, cargando = false, otraVez = false, tPedir = 0, focoPanel = null;
  let modoMesa = false, elegidos = [], msg = '';
  const panel = $('pequ'), btn = $('equ'), velo = $('vvelo'), cont = $('pequ-c');

  // ================= datos =================
  async function listar() {
    if (cargando) { otraVez = true; return; }
    cargando = true;
    try {
      const r = await cmd('equipo.listar');
      soportado = true;
      lista = r.especialistas; porId = new Map(lista.map((e) => [e.id, e]));
      elegidos = elegidos.filter((i) => porId.has(i));
      log && log(`equipo.listar ${lista.length} especialistas (${lista.filter((e) => e.estado !== 'libre').length} ocupados)`);
      alCargar && alCargar();
    } catch (e) {
      if (codigo(e) === 'desconocido') soportado = false;
      msg = soportado === false ? '' : 'No pude cargar el equipo: ' + errorLegible(e);
      log && log(`equipo.listar error ${codigo(e)}`);
    } finally {
      cargando = false;
      pintarChip(); if (!panel.hidden) pintarPanel();
      if (otraVez) { otraVez = false; listar(); }
    }
  }
  const pedir = (ms = 400) => { clearTimeout(tPedir); tPedir = setTimeout(listar, ms); };

  /** Info para pintar a alguien: la del catálogo o, si no está (perfil borrado, catálogo sin cargar), una genérica. */
  function info(id) {
    const e = porId.get(id);
    return e ? {id, nombre: e.nombre, rol: e.rol, icono: e.icono, color: colorDe(e.color), conocido: true}
      : {id, nombre: nombreDeId(id), rol: '', icono: '', color: colorDe(null), conocido: false};
  }
  /** «Investigador respondió. …» (aviso hablado de fin) → el especialista que nombra, o null. */
  function porNombreAlInicio(texto) {
    const s = String(texto || '').trim();
    return lista.find((e) => s.startsWith(e.nombre + ' respondió') || s.startsWith(e.nombre + ' no pudo responder')) || null;
  }

  // ================= chip =================
  function pintarChip() {
    btn.hidden = !conectado || soportado === false;
    const ocupados = lista.filter((e) => e.estado === 'trabajando');
    const enCola = lista.filter((e) => e.estado === 'en_cola').length;
    btn.dataset.e = ocupados.length ? 'curso' : enCola ? 'cola' : 'na';
    const p = btn.querySelector('.equ-p');
    p.hidden = !ocupados.length; p.style.background = ocupados.length ? colorDe(ocupados[0].color) : '';
    const n = lista.length;
    btn.setAttribute('aria-label', ocupados.length ? `Equipo de especialistas: ${ocupados.map((e) => e.nombre).join(', ')} trabajando` : `Equipo de especialistas${n ? ` (${n})` : ''}`);
    btn.title = ocupados.length ? `Trabajando: ${ocupados.map((e) => e.nombre).join(', ')}` : 'Tu equipo de especialistas: pregúntale a uno o arma una mesa';
  }

  // ================= panel =================
  function pintarPanel() {
    const ocup = lista.filter((e) => e.estado !== 'libre').length;
    $('pequ-n').textContent = lista.length ? `${lista.length}${ocup ? ` · ${ocup} ocupado${ocup === 1 ? '' : 's'}` : ''}` : '';
    $('pequ-mesa').setAttribute('aria-pressed', String(modoMesa));
    $('pequ-mesa').hidden = lista.length < MESA_MIN;
    panel.dataset.modo = modoMesa ? 'mesa' : 'lista';
    const foco = panel.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    if (soportado === false) { cont.replaceChildren(h('p', 'dh-vacio', 'Esta versión de Jarvis aún no tiene equipo de especialistas.')); pintarMesa(); return; }
    if (!lista.length) {
      const v = h('div', 'dh-vacio eq-vacio');
      if (msg) v.appendChild(h('p', 'err', msg));
      else if (cargando || soportado === null) v.appendChild(h('p', null, 'Cargando…'));
      else {
        v.innerHTML = `${iconoSvg('persona', 'eq-vacio-ico')}<p>Aún no tienes especialistas.</p><p>Cada especialista es un perfil de Hermes con su rol y sus skills (<code>~/.hermes/profiles/&lt;id&gt;/</code>). Cuando crees alguno aparecerá aquí sin reiniciar Jarvis.</p>`;
      }
      cont.replaceChildren(v); pintarMesa(); return;
    }
    const frag = document.createDocumentFragment();
    if (msg) frag.appendChild(h('p', 'eq-msg', msg));
    if (modoMesa) frag.appendChild(h('p', 'eq-ayuda', `Elige de ${MESA_MIN} a ${MESA_MAX} especialistas. Jarvis les consulta uno tras otro y te trae una síntesis con acuerdos y desacuerdos.`));
    for (const g of agrupar(lista)) {
      frag.appendChild(h('h4', 'eq-sec', g.t.toUpperCase()));
      const ul = h('ul', 'eq-grid'); ul.setAttribute('aria-label', g.t);
      for (const e of g.lista) ul.appendChild(tarjeta(e));
      frag.appendChild(ul);
    }
    cont.replaceChildren(frag);
    pintarMesa();
    if (foco) (cont.querySelector(`[data-k="${CSS.escape(foco)}"]`) || $('pequ-x')).focus();
  }
  function tarjeta(e) {
    const li = h('li', 'eq-c'); li.dataset.id = e.id; li.dataset.e = e.estado; li.style.setProperty('--ce', colorDe(e.color));
    const sel = elegidos.includes(e.id);
    li.innerHTML = `<div class="eq-av">${iconoSvg(e.icono)}</div><div class="eq-tx"><b></b><span class="eq-rol"></span>
      <span class="eq-est"><i aria-hidden="true"></i><span></span></span></div>
      <button type="button" class="mini eq-preg">${svg(ICO_PREG)}<span>Preguntar</span></button>
      <button type="button" class="eq-sel" role="checkbox" aria-checked="${sel}"><span class="eq-tick" aria-hidden="true"></span><span class="sr"></span></button>`;
    const q = (s) => li.querySelector(s);
    q('b').textContent = e.nombre;
    q('.eq-rol').textContent = e.rol || '';
    q('.eq-rol').title = e.rol || '';
    const est = textoEstado(e, e.tarea_id ? tituloTarea(e.tarea_id) : '');
    q('.eq-est span').textContent = est; q('.eq-est').title = est;
    if (e.skills) { const s = h('small', 'eq-sk', `${e.skills} skill${e.skills === 1 ? '' : 's'}`); q('.eq-tx').insertBefore(s, q('.eq-est')); }
    const bp = q('.eq-preg'); bp.dataset.k = 'p-' + e.id; bp.setAttribute('aria-label', `Preguntar a ${e.nombre}`); bp.disabled = !conectado;
    bp.addEventListener('click', () => preguntar(e.id));
    const bs = q('.eq-sel'); bs.dataset.k = 's-' + e.id; bs.querySelector('.sr').textContent = `Elegir a ${e.nombre} para la mesa`;
    bs.disabled = !sel && elegidos.length >= MESA_MAX;
    bs.addEventListener('click', () => alternar(e.id));
    li.classList.toggle('sel', sel);
    return li;
  }
  function pintarMesa() {
    const pie = $('pequ-pie'); pie.hidden = !modoMesa;
    if (!modoMesa) return;
    const ch = $('pequ-elegidos'); ch.replaceChildren();
    for (const id of elegidos) {
      const x = info(id), c = h('span', 'eq-chip'); c.style.setProperty('--ce', x.color);
      c.innerHTML = iconoSvg(x.icono) + '<span></span>'; c.lastChild.textContent = x.nombre; ch.appendChild(c);
    }
    if (!elegidos.length) ch.appendChild(h('span', 'eq-chip-v', 'Nadie elegido aún'));
    $('pequ-cuenta').textContent = `${elegidos.length} de ${MESA_MAX}`;
    const ok = elegidos.length >= MESA_MIN && elegidos.length <= MESA_MAX && $('pequ-pedido').value.trim().length > 0;
    $('pequ-convocar').disabled = !ok || !conectado;
    $('pequ-convocar').title = elegidos.length < MESA_MIN ? `Elige al menos ${MESA_MIN}` : !$('pequ-pedido').value.trim() ? 'Escribe qué quieres que debatan' : '';
  }
  function alternar(id) {
    const i = elegidos.indexOf(id);
    if (i >= 0) elegidos.splice(i, 1); else if (elegidos.length < MESA_MAX) elegidos.push(id);
    pintarPanel();
  }
  function ponerModoMesa(on) {
    modoMesa = on; msg = '';
    if (!on) elegidos = [];
    pintarPanel();
    if (on) (cont.querySelector('.eq-sel') || $('pequ-x')).focus();
  }
  function preguntar(id) {
    const e = info(id);
    cerrar(false);
    txt.value = textoPreguntar(txt.value, id); autoAltura();
    txt.focus(); txt.setSelectionRange(txt.value.length, txt.value.length);
    txt.dispatchEvent(new Event('input'));
    log && log(`equipo preguntar ${id} → caja «@${id} »`);
    return e;
  }
  function convocar() {
    const pedido = $('pequ-pedido').value.trim();
    if (elegidos.length < MESA_MIN || !pedido) return;
    const t = textoMesa(elegidos, pedido);
    if (enviar(t) === false) { msg = 'Jarvis está ocupado; prueba en un momento.'; pintarPanel(); return; }
    log && log(`equipo mesa ${elegidos.join(',')} (${pedido.length} car.)`);
    $('pequ-pedido').value = ''; modoMesa = false; elegidos = [];
    cerrar(false);
  }

  function abrir() {
    if (!panel.hidden) { listar(); return; }
    focoPanel = document.activeElement;
    panel.hidden = false; velo.hidden = false; btn.setAttribute('aria-expanded', 'true');
    msg = ''; pintarPanel(); $('pequ-x').focus();
    listar();
  }
  function cerrar(devolverFoco = true) {
    if (panel.hidden) return false;
    panel.hidden = true;
    velo.hidden = ['pflu', 'parts', 'visor', 'ptar'].every((id) => $(id)?.hidden ?? true);
    btn.setAttribute('aria-expanded', 'false');
    if (devolverFoco) (focoPanel && document.contains(focoPanel) ? focoPanel : btn).focus();
    return true;
  }
  btn.addEventListener('click', () => (panel.hidden ? abrir() : cerrar()));
  $('pequ-x').addEventListener('click', () => cerrar());
  $('pequ-act').addEventListener('click', listar);
  $('pequ-mesa').addEventListener('click', () => ponerModoMesa(!modoMesa));
  $('pequ-cancelar').addEventListener('click', () => ponerModoMesa(false));
  $('pequ-convocar').addEventListener('click', convocar);
  $('pequ-pedido').addEventListener('input', pintarMesa);
  $('pequ-pedido').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); convocar(); } });
  velo.addEventListener('click', () => { if (!panel.hidden) cerrar(); });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (modoMesa) ponerModoMesa(false); else cerrar(); }
    else if (e.key === 'Tab') {
      const f = [...panel.querySelectorAll('button, textarea')].filter((x) => x.offsetParent && !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });

  // ================= autocompletar «@» en la caja de texto =================
  const ac = $('eq-ac');
  let acLista = [], acSel = 0, acTok = null;
  function acCerrar() {
    if (ac.hidden) return;
    ac.hidden = true; acLista = []; acTok = null;
    txt.setAttribute('aria-expanded', 'false'); txt.removeAttribute('aria-activedescendant');
  }
  function acPintar() {
    ac.replaceChildren();
    acLista.forEach((e, i) => {
      const li = h('li', 'eq-ac-i'); li.id = 'eq-ac-' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === acSel));
      li.style.setProperty('--ce', colorDe(e.color));
      li.innerHTML = `${iconoSvg(e.icono)}<b></b><code></code><span class="eq-ac-r"></span><i class="eq-ac-e" aria-hidden="true"></i>`;
      li.querySelector('b').textContent = e.nombre; li.querySelector('code').textContent = '@' + e.id;
      li.querySelector('.eq-ac-r').textContent = e.rol || '';
      li.dataset.e = e.estado; li.title = `${e.nombre} — ${ESTADOS[e.estado] || ''}`;
      li.addEventListener('mousedown', (ev) => { ev.preventDefault(); acElegir(i); });
      ac.appendChild(li);
    });
    txt.setAttribute('aria-expanded', 'true'); txt.setAttribute('aria-activedescendant', 'eq-ac-' + acSel);
    ac.querySelector('[aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
  }
  function acActualizar() {
    const tok = soportado !== false && lista.length ? tokenArroba(txt.value, txt.selectionStart) : null;
    if (!tok) { acCerrar(); return; }
    const l = filtrar(lista, tok.q);
    if (!l.length) { acCerrar(); return; }
    const antes = acLista[acSel]?.id;
    acTok = tok; acLista = l; acSel = Math.max(0, l.findIndex((e) => e.id === antes));
    ac.hidden = false; acPintar();
  }
  function acElegir(i) {
    const e = acLista[i]; if (!e || !acTok) return;
    const r = insertarMencion(txt.value, acTok, e.id);
    txt.value = r.texto; txt.setSelectionRange(r.cursor, r.cursor);
    acCerrar(); autoAltura(); txt.focus(); txt.dispatchEvent(new Event('input'));
    log && log(`equipo autocompletar @${e.id}`);
  }
  txt.addEventListener('input', () => { acActualizar(); if (!lista.length && soportado !== false && /@/.test(txt.value) && conectado) pedir(0); });
  txt.addEventListener('click', acActualizar);
  txt.addEventListener('blur', () => setTimeout(acCerrar, 120));
  // en captura sobre el formulario: antes que el Intro = enviar de app.js y que el Esc = detener global
  $('entrada').addEventListener('keydown', (e) => {
    if (e.target !== txt || ac.hidden || !acLista.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); acSel = (acSel + (e.key === 'ArrowDown' ? 1 : acLista.length - 1)) % acLista.length; acPintar(); }
    else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); acElegir(acSel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); acCerrar(); }
  }, true);

  // ================= autotest (JARVIS_UI_AUTOTEST «!equ:<acción>[:arg]») =================
  function pasoPrueba(accion, arg) {
    switch (accion) {
      case 'panel': abrir(); return 700;
      case 'cerrarpanel': cerrar(); return 200;
      case 'cargado': return lista.length >= (Number(arg) || 1) ? 200 : -1;
      case 'estado': { const [id, est] = arg.split(','); return porId.get(id)?.estado === est ? 200 : (pedir(0), -1); }
      case 'preguntar': { const b = cont.querySelector(`[data-k="p-${CSS.escape(arg)}"]`); if (!b || panel.hidden) return -1; b.click(); return 400; }
      case 'mesa': if (panel.hidden) return -1; ponerModoMesa(true); return 400;
      case 'elegir': { const b = cont.querySelector(`[data-k="s-${CSS.escape(arg)}"]`); if (!b) return -1; b.click(); return 250; }
      case 'pedido': $('pequ-pedido').value = arg; pintarMesa(); return 200;
      case 'convocar': { const b = $('pequ-convocar'); if (b.disabled) return -1; b.click(); return 500; }
      case 'escribir': txt.focus(); txt.value = arg; txt.setSelectionRange(arg.length, arg.length); txt.dispatchEvent(new Event('input')); return 400;
      case 'ac': return !ac.hidden && acLista.length >= (Number(arg) || 1) ? 200 : -1;
      case 'tecla': txt.focus(); txt.dispatchEvent(new KeyboardEvent('keydown', {key: arg, bubbles: true, cancelable: true})); return 300;
      case 'caja': return txt.value === arg.replace(/_$/, ' ') || txt.value.startsWith(arg) ? 200 : -1;
      case 'vaciar': txt.value = ''; autoAltura(); txt.dispatchEvent(new Event('input')); return 150;
      default: return 0;
    }
  }

  return {
    conexion(v) { conectado = v; if (v) listar(); else acCerrar(); pintarChip(); if (!panel.hidden) pintarPanel(); },
    /** tarea.* con especialista(s): el estado cambia (con el panel abierto se repinta; si no, solo el chip al pedir de nuevo). */
    tarea(d) { if (d && (d.especialista || d.especialistas)) pedir(); },
    info, porNombreAlInicio,
    /** Marca una burbuja de Jarvis con el especialista (nombre en su color en la cabecera). */
    marcarBurbuja(b, id) {
      const x = info(id), q = b?.querySelector('.quien'); if (!q) return;
      let s = q.querySelector('.esp');
      if (!s) { s = document.createElement('span'); s.className = 'esp'; q.appendChild(s); }
      s.style.setProperty('--ce', x.color); s.innerHTML = iconoSvg(x.icono) + '<span></span>';
      s.lastChild.textContent = x.nombre.toUpperCase(); s.title = x.rol ? `${x.nombre}: ${x.rol}` : x.nombre;
      b.classList.add('con-esp'); b.style.setProperty('--ce', x.color);
    },
    lista: () => lista,
    abrir, cerrar,
    abierto: () => !panel.hidden,
    acAbierto: () => !ac.hidden,
    prueba: prueba ? pasoPrueba : null,
  };
}
