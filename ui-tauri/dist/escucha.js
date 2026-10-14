// v1.19 — «Escucha lo que yo escucho» (diseño 2026-10-14-escucha-design.md §3 y §4; contrato app-v1 §v1.19).
// · Cabecera: interruptor «Escucha» (`role="switch"`, junto a «Manos libres», con su mismo patrón y estilo) → `escucha.continua {activa}`.
//   Refleja `escucha.estado` (lo pide al conectar y lo sigue por evento): apagada; escuchando, con un punto que late (quieto con «reducir
//   animaciones»); o «Pausada: reunión» (la reunión ya captura el audio; vuelve sola al terminar). El `title` dice qué suena (`sonando`, o
//   la última `escucha.sonando`). Si el backend no conoce `escucha.*` (código `desconocido`), el interruptor no aparece.
// · Conversación: las tarjetas `escucha.tarjeta` (canción, contenido, recomendaciones, aviso) entran discretas, con su icono, título,
//   texto y hasta 6 recomendaciones; «Abrir» de una recomendación se lo pide a Jarvis como el resto de la app («Abre <url>», vía `abrir`
//   del router) y «Volver a ponerla» / «Abrir donde sonó» usa `escucha.abrir {pista_id}`. Si Jarvis la dijo en voz alta (`hablada`), la
//   marca «Te lo dije en voz alta». Para que no se apilen sin fin: las tarjetas seguidas comparten un grupo «Escuchando contigo» que
//   enseña las 3 últimas (el resto, plegadas tras «Ver N anteriores»), la misma tarjeta se actualiza en su sitio, la misma canción seguida
//   sustituye a la anterior y en total hay como mucho MAX_TARJETAS (se van las más viejas). `escucha.olvidada {todo:true}` las quita.
// Todo el texto del backend entra con textContent. El registro de depuración lleva ids, tipos y cuentas, nunca títulos ni URLs.
// Las funciones puras se prueban con `node tests/v119.test.mjs`.
import {textoAbrir, horaVisita} from './navegacion.js';

// ================================================= funciones puras =================================================
/** ¿La escucha continua está encendida (escuchando o en pausa por una reunión)? */
export const encendida = (st) => !!st && (st.estado === 'escuchando' || st.estado === 'pausada_reunion');
/** Por qué está apagada cuando no la apagó Jeampier (`EstadoEscucha.motivo`): texto corto del interruptor y frase del `title`. */
export const MOTIVOS = {
  tope: {corto: 'Se apagó sola', largo: 'se apagó sola tras 4 h.'},
  no_disponible: {corto: 'No disponible', largo: 'no está disponible'},
  error: {corto: 'Falló la captura', largo: 'falló la captura del audio'},
};
/** Vista del interruptor: {modo: 'na'|'off'|'on'|'pausa', estado (texto corto), checked}. */
export function vistaEscucha(st) {
  if (!st) return {modo: 'na', estado: '', checked: false};
  if (st.estado === 'escuchando') return {modo: 'on', estado: 'Escuchando', checked: true};
  if (st.estado === 'pausada_reunion') return {modo: 'pausa', estado: 'Pausada: reunión', checked: true};
  return {modo: 'off', estado: MOTIVOS[st.motivo]?.corto || '', checked: false};
}
/** «Not Afraid» de Eminem en Google Chrome (+ « (en pausa)»); sin título, «Algo suena en Spotify»; nada → ''. */
export function queSuena(s) {
  if (!s || typeof s !== 'object') return '';
  const t = String(s.titulo || '').trim(), ar = String(s.artista || '').trim(), app = String(s.app || '').trim();
  let x = t ? `«${t}»${ar ? ` de ${ar}` : ''}${app ? ` en ${app}` : ''}` : app ? `Algo suena en ${app}` : '';
  if (x && s.estado === 'pausado') x += ' (en pausa)';
  return x;
}
/** `title` del interruptor: qué hace, qué suena y qué pasa al pulsar. */
export function tituloEscucha(st) {
  const suena = queSuena(st?.sonando), s = suena ? ` Suena: ${suena}.` : '';
  const priv = 'Solo texto: nunca guarda audio.';
  if (!st) return 'Escucha: Jarvis puede oír lo que suena en tu PC y comentarte lo que aporte.';
  if (st.estado === 'escuchando') return `Escucha continua encendida: Jarvis oye lo que suena en tu PC y te comenta lo que aporte. ${priv}${s} Pulsa para apagarla.`;
  if (st.estado === 'pausada_reunion') return `Escucha continua en pausa mientras dura la reunión (vuelve sola al terminar).${s} Pulsa para apagarla.`;
  // apagada sin que la apagara Jeampier: por qué (tope de 4 h, sin monitor de audio, fallo de la captura), con el mensaje del backend
  const m = MOTIVOS[st.motivo];
  if (m && st.motivo === 'tope') return `Escucha continua apagada: ${m.largo}${s} Pulsa para encenderla otra vez.`;
  if (m) return `Escucha continua apagada: ${m.largo}${st.mensaje ? `: ${st.mensaje.replace(/\.$/, '')}` : ''}.${s} Pulsa para intentarlo otra vez.`;
  return `Escucha continua apagada: enciéndela para que Jarvis oiga lo que suena en tu PC y te comente lo que aporte. ${priv}${s} Pulsa para encenderla.`;
}
/** Aviso en la conversación cuando el backend cambia la escucha por su cuenta (no por el interruptor). El apagado a las 4 h llega
 *  con su tarjeta «aviso»: no se repite. */
export function avisoCambio(antes, st) {
  if (!antes || !st) return null;
  if (st.estado === 'pausada_reunion' && antes.estado === 'escuchando') return 'Escucha en pausa: empezó una reunión.';
  if (antes.estado === 'pausada_reunion' && st.estado === 'escuchando') return 'Terminó la reunión: vuelvo a escuchar lo que suena.';
  return null;
}
/** Tras pulsar: si el backend no pudo hacer lo pedido (p. ej. sin monitor de audio), su motivo. */
export function avisoTrasPedir(quiere, st) {
  if (!st || encendida(st) === quiere) return null;
  return st.mensaje || (quiere ? 'No pude encender la escucha.' : 'No pude apagar la escucha.');
}
/** `escucha.sonando {pista}` → lo que suena ahora (solo si la pista sigue abierta: sin `fin_ts`). */
export function sonandoDePista(p) {
  if (!p || p.fin_ts) return null;
  return {titulo: p.titulo || null, artista: p.artista || null, app: p.app || null, tipo: p.tipo || 'desconocido', estado: 'reproduciendo'};
}

const ICO = {
  cancion: '<path d="M6 12.2V3.6l7-1.4v8.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="4.3" cy="12.2" r="1.8" fill="currentColor"/><circle cx="11.3" cy="10.6" r="1.8" fill="currentColor"/>',
  contenido: '<path d="M3.5 6.2a4.5 4.5 0 019 0c0 2.4-1.8 3-2.4 4.3-.4.9-.2 2.5-1.9 2.5-1.1 0-1.7-.7-1.7-1.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M6.3 6.3a1.7 1.7 0 013.4 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  recomendacion: '<path d="M8 1.8l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.2l-3.7 2.1.8-4.2L2 6.2l4.2-.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  aviso: '<circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6v4.2M8 11v.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
};
/** Tipos de tarjeta: etiqueta (en mayúsculas, como el resto de cabeceras) e icono. */
export const TIPOS_TARJETA = {
  cancion: {etq: 'CANCIÓN', ico: ICO.cancion}, contenido: {etq: 'LO QUE ESCUCHÉ', ico: ICO.contenido},
  recomendacion: {etq: 'RECOMENDACIONES', ico: ICO.recomendacion}, aviso: {etq: 'AVISO', ico: ICO.aviso},
};
export const etiquetaTipo = (t) => TIPOS_TARJETA[t]?.etq || 'ESCUCHA';
/** Dominio para mostrar una fuente (sin `www.`); '' si no es http/https. */
export function dominioDe(u) {
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.hostname.replace(/^www\./, '') : ''; } catch { return ''; }
}
/** Texto del botón de la pista de la tarjeta (`escucha.abrir`). */
export const textoPista = (tipo) => (tipo === 'cancion' ? 'Volver a ponerla' : 'Abrir donde sonó');
/** Aviso tras `escucha.olvidada`: solo el olvido total limpia las tarjetas de la conversación. */
export function textoOlvidada(d) {
  if (!d?.todo) return null;
  const n = Number(d.olvidadas) || 0;
  return `Olvidé todo lo que escuchaste (${n} pista${n === 1 ? '' : 's'}).`;
}

/** Tarjetas visibles por grupo (las anteriores, plegadas) y tope total en la conversación. */
export const VISIBLES = 3;
export const MAX_TARJETAS = 24;
export const nuevoMazo = () => ({n: 0, grupos: []});
/**
 * Dónde va una tarjeta (sin tocar el mazo de entrada). `pegado`: el último grupo sigue siendo lo último de la conversación.
 * → {mazo, accion: 'actualizar'|'sustituir'|'agregar'|'grupo', grupo (id), quitadas: [tarjeta_id], gruposQuitados: [id]}
 */
export function ponerTarjeta(mazo, t, {pegado = false, max = MAX_TARJETAS} = {}) {
  const m = {n: mazo.n, grupos: mazo.grupos.map((g) => ({...g, tarjetas: g.tarjetas.slice()}))};
  for (const g of m.grupos) {
    const i = g.tarjetas.findIndex((x) => x.tarjeta_id === t.tarjeta_id);
    if (i >= 0) { g.tarjetas[i] = t; return {mazo: m, accion: 'actualizar', grupo: g.id, quitadas: [], gruposQuitados: []}; }
  }
  const ult = m.grupos.at(-1);
  let accion, grupo;
  const quitadas = [], gruposQuitados = [];
  if (pegado && ult) {
    const prev = ult.tarjetas.at(-1);
    grupo = ult.id;
    if (prev && t.tipo === 'cancion' && prev.tipo === 'cancion' && t.pista_id && prev.pista_id === t.pista_id) {
      ult.tarjetas[ult.tarjetas.length - 1] = t; quitadas.push(prev.tarjeta_id);
      return {mazo: m, accion: 'sustituir', grupo, quitadas, gruposQuitados};
    }
    ult.tarjetas.push(t); accion = 'agregar';
  } else {
    m.n++; grupo = `g${m.n}`; m.grupos.push({id: grupo, tarjetas: [t]}); accion = 'grupo';
  }
  let total = m.grupos.reduce((a, g) => a + g.tarjetas.length, 0);
  while (total > max && m.grupos.length) {
    const g = m.grupos[0];
    quitadas.push(g.tarjetas.shift().tarjeta_id); total--;
    if (!g.tarjetas.length) { gruposQuitados.push(g.id); m.grupos.shift(); }
  }
  return {mazo: m, accion, grupo, quitadas, gruposQuitados};
}
/** Cuántas tarjetas de un grupo quedan plegadas. */
export const ocultas = (g, expandido) => (expandido ? 0 : Math.max(0, g.tarjetas.length - VISIBLES));

// ================================================= interruptor y tarjetas =================================================
const ICO_UI = {
  abrir: '<path d="M9.5 2.5h4v4M13.5 2.5L8 8M12 9.5v4H2.5V4h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  voz: '<path d="M2 6h3l4-3v10l-4-3H2zM11 5q2 3 0 6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  oido: '<path d="M4 6.5a4 4 0 018 0c0 2.2-1.6 2.8-2.2 4-.4.8-.2 2.3-1.8 2.3-1 0-1.6-.6-1.6-1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
};
const svg = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const codigo = (e) => String(e).split(':')[0].trim();

/**
 * @param o.cmd           comando al bus; o.errorLegible(e)
 * @param o.decir         (texto) → se lo pide a Jarvis como si se escribiera (false si está ocupado)
 * @param o.agregar       añade un elemento a la conversación; o.logEl el contenedor de la conversación (para saber qué va último)
 * @param o.aviso         (texto, clase) → aviso breve en la conversación
 * @param o.rm            «reducir animaciones» forzado (JARVIS_UI_REDUCIR_ANIMACIONES)
 * @param o.alCambiar     (estado) → la app puede reaccionar al nuevo estado (opcional)
 */
export function iniciarEscucha({cmd, errorLegible, decir, agregar, logEl, aviso, log, prueba, rm, alCambiar}) {
  const $ = (id) => document.getElementById(id);
  const btn = $('escb');
  let st = null, conectado = false, enviando = false, soportado = null, visto = false;   // visto: el backend ya contestó escucha.estado
  let mazo = nuevoMazo();
  const expandidos = new Set(), els = new Map(), grupos = new Map();   // tarjeta_id → elemento; grupo id → {el, lista, mas}
  btn.classList.toggle('rm', !!rm);

  // ================= interruptor =================
  function pintar() {
    const v = vistaEscucha(st);
    btn.hidden = soportado === false || !visto;   // sin conexión se queda visible y deshabilitado (como «Manos libres»)
    btn.dataset.e = conectado ? v.modo : 'na';
    btn.setAttribute('aria-checked', String(v.checked));
    btn.setAttribute('aria-disabled', String(!conectado || enviando));
    btn.title = conectado ? tituloEscucha(st) : 'Escucha: Jarvis no está conectado.';
    const e = btn.querySelector('.ml-est');
    e.textContent = v.estado; e.hidden = !v.estado;
  }
  function poner(nuevo, origen) {
    const antes = st;
    st = {...nuevo};
    soportado = true; visto = true;
    if (origen === 'evento') { const t = avisoCambio(antes, st); if (t) aviso(t, 'info'); }
    log && log(`escucha ${origen}: estado=${st.estado} continua=${st.continua} sonando=${st.sonando ? st.sonando.tipo || '?' : '-'}${st.motivo ? ' motivo=' + st.motivo : ''} → ${vistaEscucha(st).modo}`);
    pintar();
    alCambiar && alCambiar(st);
  }
  async function consultar() {
    try { poner(await cmd('escucha.estado'), 'estado'); }
    catch (e) {
      if (codigo(e) === 'desconocido') { soportado = false; visto = false; }   // backend sin v1.19: el interruptor no aparece
      log && log(`escucha.estado error ${codigo(e)}`);
      pintar();
    }
  }
  async function alternar() {
    if (!conectado || enviando || soportado === false) return;
    const quiere = !encendida(st);
    enviando = true; pintar();
    try {
      const r = await cmd('escucha.continua', {activa: quiere});
      poner(r, 'continua');
      const t = avisoTrasPedir(quiere, r); if (t) aviso(t);
    } catch (e) {
      const c = codigo(e);
      if (c === 'desconocido') { soportado = false; aviso('Esta versión de Jarvis aún no escucha lo que suena.', 'info'); }
      else aviso((quiere ? 'No pude encender la escucha: ' : 'No pude apagar la escucha: ') + errorLegible(e));
      log && log(`escucha.continua error ${c}`);
    } finally { enviando = false; pintar(); }
  }
  btn.addEventListener('click', alternar);

  // ================= tarjetas =================
  function grupoEl(id) {
    let g = grupos.get(id);
    if (g) return g;
    const el = h('section', 'esc-g'); el.dataset.g = id;
    el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Lo que Jarvis escuchó contigo');
    const cab = h('div', 'esc-g-h');
    cab.innerHTML = svg(ICO_UI.oido) + '<span>ESCUCHANDO CONTIGO</span>';
    const mas = h('button', 'mini esc-mas'); mas.type = 'button'; mas.hidden = true;
    const lista = h('div', 'esc-g-l'); lista.id = `esc-${id}-l`;
    mas.setAttribute('aria-controls', lista.id); mas.setAttribute('aria-expanded', 'false');
    mas.addEventListener('click', () => {
      if (expandidos.has(id)) expandidos.delete(id); else expandidos.add(id);
      plegar(id);
      log && log(`escucha grupo ${id} ${expandidos.has(id) ? 'expandido' : 'plegado'}`);
    });
    cab.appendChild(mas);
    el.append(cab, lista);
    g = {el, lista, mas};
    grupos.set(id, g);
    return g;
  }
  /** Pliega las anteriores de un grupo (las VISIBLES últimas siempre a la vista). */
  function plegar(id) {
    const g = grupos.get(id), md = mazo.grupos.find((x) => x.id === id);
    if (!g || !md) return;
    const exp = expandidos.has(id), n = ocultas(md, exp), anteriores = Math.max(0, md.tarjetas.length - VISIBLES);
    md.tarjetas.forEach((t, i) => { const el = els.get(t.tarjeta_id); if (el) el.hidden = !exp && i < anteriores; });
    g.mas.hidden = anteriores === 0;
    g.mas.setAttribute('aria-expanded', String(exp));
    g.mas.textContent = exp ? 'Ocultar anteriores' : `Ver ${n} anterior${n === 1 ? '' : 'es'}`;
  }
  function tarjetaEl(t) {
    const tipo = TIPOS_TARJETA[t.tipo] ? t.tipo : 'aviso';
    const el = h('article', 'esc-t'); el.dataset.id = t.tarjeta_id; el.dataset.tipo = tipo;
    const idt = `esc-${t.tarjeta_id}-t`; el.setAttribute('aria-labelledby', idt);
    const ico = h('span', 'esc-ico'); ico.setAttribute('aria-hidden', 'true'); ico.innerHTML = svg(TIPOS_TARJETA[tipo].ico);
    const c = h('div', 'esc-c');
    const cab = h('div', 'esc-h');
    cab.appendChild(h('span', 'esc-k', etiquetaTipo(tipo)));
    const hora = horaVisita(t.ts);
    if (hora) { const tm = h('time', 'esc-hora', hora); tm.dateTime = new Date(t.ts * 1000).toISOString(); cab.appendChild(tm); }
    if (t.hablada) {
      const v = h('span', 'esc-voz'); v.innerHTML = svg(ICO_UI.voz); v.appendChild(h('span', null, 'Te lo dije en voz alta'));
      v.title = 'Jarvis te lo dijo en voz alta porque le pareció que aportaba';
      cab.appendChild(v);
    }
    const tit = h('b', 'esc-tit', t.titulo); tit.id = idt;
    c.append(cab, tit);
    if (t.texto) c.appendChild(h('p', 'esc-txt', t.texto));
    const recos = (t.recomendaciones || []).slice(0, 6);
    if (recos.length) {
      const ul = h('ul', 'esc-recs'); ul.setAttribute('aria-label', 'Recomendaciones');
      recos.forEach((r, i) => {
        const li = h('li', 'esc-r');
        const rc = h('div', 'esc-r-c');
        rc.appendChild(h('b', null, r.titulo));
        if (r.motivo) rc.appendChild(h('small', null, r.motivo));
        li.appendChild(rc);
        if (r.url) {
          const b = h('button', 'mini esc-abrir'); b.type = 'button'; b.dataset.k = `${t.tarjeta_id}-r${i}`;
          b.innerHTML = svg(ICO_UI.abrir) + '<span>Abrir</span>';
          b.title = `Le pido a Jarvis que abra ${r.url}`;
          b.setAttribute('aria-label', `Abrir «${r.titulo}»`);
          b.addEventListener('click', () => abrirReco(t, i, r, b));
          li.appendChild(b);
        }
        ul.appendChild(li);
      });
      c.appendChild(ul);
    }
    const fu = (t.fuentes || []).map((u) => [u, dominioDe(u)]).filter(([, d]) => d);
    if (fu.length) {
      const p = h('p', 'esc-fu'); p.appendChild(document.createTextNode('Fuentes: '));
      fu.forEach(([u, d], i) => { if (i) p.appendChild(document.createTextNode(' · ')); const s = h('span', null, d); s.title = u; p.appendChild(s); });
      c.appendChild(p);
    }
    if (t.pista_id) {
      const acc = h('div', 'esc-acc');
      const b = h('button', 'mini esc-pista'); b.type = 'button'; b.dataset.k = `${t.tarjeta_id}-p`;
      b.innerHTML = svg(ICO_UI.abrir) + `<span>${textoPista(tipo)}</span>`;
      b.title = 'Que Jarvis la abra otra vez donde sonó (la app o la pestaña)';
      b.addEventListener('click', () => abrirPista(t, b));
      acc.appendChild(b);
      c.appendChild(acc);
    }
    const msg = h('p', 'esc-msg'); msg.setAttribute('role', 'status');
    c.appendChild(msg);
    el.append(ico, c);
    return el;
  }
  function tarjeta(t) {
    const ult = [...grupos.values()].at(-1);
    const pegado = !!ult && logEl.lastElementChild === ult.el;
    const cerca = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 160;
    const r = ponerTarjeta(mazo, t, {pegado});
    mazo = r.mazo;
    const nueva = tarjetaEl(t);
    if (r.accion === 'actualizar' || r.accion === 'sustituir') {
      const viejo = els.get(r.accion === 'actualizar' ? t.tarjeta_id : r.quitadas[0]);
      if (viejo) viejo.replaceWith(nueva); else grupoEl(r.grupo).lista.appendChild(nueva);
      if (r.accion === 'sustituir') els.delete(r.quitadas[0]);
    } else {
      const g = grupoEl(r.grupo);
      g.lista.appendChild(nueva);
      if (r.accion === 'grupo') agregar(g.el);
    }
    els.set(t.tarjeta_id, nueva);
    if (r.accion !== 'sustituir') for (const id of r.quitadas) { els.get(id)?.remove(); els.delete(id); }
    for (const id of r.gruposQuitados) { grupos.get(id)?.el.remove(); grupos.delete(id); expandidos.delete(id); }
    plegar(r.grupo);
    if (r.accion === 'agregar' && cerca) requestAnimationFrame(() => { logEl.scrollTop = logEl.scrollHeight; });   // un grupo nuevo ya lo baja agregar()
    log && log(`escucha.tarjeta ${t.tarjeta_id} ${t.tipo} ${r.accion} grupo=${r.grupo} recos=${(t.recomendaciones || []).length}${t.hablada ? ' hablada' : ''} total=${els.size}`);
  }
  function limpiarTarjetas() {
    for (const g of grupos.values()) g.el.remove();
    grupos.clear(); els.clear(); expandidos.clear(); mazo = nuevoMazo();
  }
  function marcar(b, txt) {
    b.classList.add('hecho'); const s = b.lastChild, antes = s.textContent; s.textContent = txt;
    setTimeout(() => { b.classList.remove('hecho'); s.textContent = antes; }, 1600);
  }
  function abrirReco(t, i, r, b) {
    const txt = textoAbrir(r); if (!txt) return;
    if (decir(txt) !== false) { log && log(`escucha abrir recomendación ${t.tarjeta_id}#${i}`); marcar(b, 'Pedido ✓'); }
  }
  async function abrirPista(t, b) {
    const msg = els.get(t.tarjeta_id)?.querySelector('.esc-msg');
    b.disabled = true;
    try {
      const r = await cmd('escucha.abrir', {pista_id: t.pista_id});
      log && log(`escucha.abrir ${t.pista_id} → ${r.estado}`);
      if (msg) { msg.textContent = r.mensaje || (r.estado === 'ok' ? 'Listo.' : 'No pude abrirla.'); msg.dataset.e = r.estado === 'ok' ? 'ok' : 'err'; }
      if (r.estado === 'ok') marcar(b, 'Abierta ✓');
    } catch (e) {
      if (msg) { msg.textContent = codigo(e) === 'desconocido' ? 'Esta versión de Jarvis no sabe volver a abrirla.' : 'No pude abrirla: ' + errorLegible(e); msg.dataset.e = 'err'; }
      log && log(`escucha.abrir error ${codigo(e)}`);
    } finally { b.disabled = false; }
  }

  // ================= eventos =================
  function evento(n, d) {
    if (n === 'escucha.estado') poner(d, 'evento');
    else if (n === 'escucha.sonando') {
      const s = sonandoDePista(d.pista);
      if (s && st) { st = {...st, sonando: s}; pintar(); }
      log && log(`escucha.sonando ${d.pista?.pista_id || '-'} ${d.pista?.tipo || '-'}`);
    } else if (n === 'escucha.tarjeta') tarjeta(d);
    else if (n === 'escucha.olvidada') {
      const t = textoOlvidada(d);
      log && log(`escucha.olvidada ${d.olvidadas}${d.todo ? ' todo' : ''}`);
      if (t) { limpiarTarjetas(); aviso(t, 'info'); }
      if (st && d.todo) { st = {...st, pistas_hoy: 0}; pintar(); }
    }
  }

  // ================= pruebas (JARVIS_UI_AUTOTEST «!esc:<acción>[:arg]») =================
  function pasoPrueba(accion, arg) {
    const tarjetas = () => [...logEl.querySelectorAll('.esc-t')];
    const ultima = () => tarjetas().at(-1);
    switch (accion) {
      case 'switch': return btn.hidden ? -1 : 200;   // espera al interruptor
      case 'oculto': return btn.hidden ? 200 : -1;   // backend sin v1.19
      case 'estado': return vistaEscucha(st).modo === arg && btn.dataset.e === arg ? 200 : -1;   // na | off | on | pausa
      case 'clic': if (!conectado || enviando || btn.hidden) return -1; btn.click(); return 700;
      case 'title': log && log(`escucha title «${btn.title}» e=${btn.dataset.e} checked=${btn.getAttribute('aria-checked')} est=«${btn.querySelector('.ml-est').textContent}»`); return 200;
      case 'tarjetas': return tarjetas().length === Number(arg) ? 200 : -1;
      case 'grupos': return logEl.querySelectorAll('.esc-g').length === Number(arg) ? 200 : -1;
      case 'abrir': { const b = ultima()?.querySelectorAll('.esc-abrir')[Number(arg) || 0]; if (!b) return -1; b.click(); return 500; }
      case 'pista': { const b = ultima()?.querySelector('.esc-pista'); if (!b || b.disabled) return -1; b.click(); return 900; }
      case 'mas': { const b = [...logEl.querySelectorAll('.esc-mas:not([hidden])')].at(-1); if (!b) return -1; b.click(); return 300; }
      case 'info': {
        const gs = [...logEl.querySelectorAll('.esc-g')].map((g) => `${g.dataset.g}:${g.querySelectorAll('.esc-t').length}/${g.querySelectorAll('.esc-t:not([hidden])').length}`);
        const u = ultima();
        log && log(`escucha info grupos=${gs.join(',') || '-'} ultima=${u ? `${u.dataset.tipo} recos=${u.querySelectorAll('.esc-r').length} abrir=${u.querySelectorAll('.esc-abrir').length} voz=${u.querySelector('.esc-voz') ? 'sí' : 'no'} pista=${u.querySelector('.esc-pista') ? 'sí' : 'no'} msg=«${u.querySelector('.esc-msg').textContent}»` : '-'}`);
        return 200;
      }
      default: return 0;
    }
  }

  pintar();
  return {
    evento,
    conexion(c) {
      conectado = c;
      if (c) { soportado = null; consultar(); }
      else st = null;   // sin backend nadie escucha: el interruptor no puede seguir marcado
      pintar();
    },
    estado: () => st,
    prueba: prueba ? pasoPrueba : null,
  };
}
