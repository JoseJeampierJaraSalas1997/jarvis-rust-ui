// v1.18 — Jarvis conoce lo que navegas (contrato app-v1 §v1.18 E, «Protocolo v1.18» §3).
// · Cabecera: indicador discreto «Aprendiendo de tu navegación · N hoy» (`navegacion.estado.hoy`); con todo en Manual, «Navegación ·
//   N hoy (manual)»; con todo apagado, «Navegación apagada». Al pulsarlo abre la sección.
// · Sección «Navegación» (capa sobre la escena, la conversación sigue a la derecha):
//   - perfiles de Chrome con su modo (Automático / Manual / Apagado) → `navegacion.modo {perfil, modo}` (la extensión lo aplica si ese
//     Chrome está abierto; si no, `no_disponible` y se explica que se cambia en la extensión). Modo `desconocido` = sin la extensión;
//   - búsqueda (`navegacion.lista {texto}`: por relevancia, con el `fragmento` y la coincidencia resaltada), filtros por perfil y por día
//     (`desde`/`hasta`) y temas como chips filtrables (los de las páginas cargadas, por frecuencia);
//   - lista: favicon (si llega una URL https/data: en `favicon`) o la inicial del dominio en un color estable, título, dominio, hora,
//     visitas, perfil y resumen; acciones «Abrir» (se le pide a Jarvis: «Abre <url>», vía `abrir` del router), «Olvidar» y «Olvidar todo de
//     este dominio» (`navegacion.olvidar`, siempre con confirmación en la fila) y, al pie, «Olvidar todo» (confirmación propia);
//   - en vivo: `navegacion.nueva` añade o actualiza la página (destello «nueva»; `actualizada:true` = llegó el resumen) y
//     `navegacion.olvidada` la quita (también si se olvidó desde la extensión o por voz).
// · Backend sin v1.18 (`desconocido`): el indicador no aparece y la sección explica que esta versión de Jarvis aún no aprende de la
//   navegación.
// Todo el texto del backend entra con textContent. Las funciones puras se prueban con `node tests/v118.test.mjs`.

// ================================================= funciones puras =================================================
export const MODOS = {
  automatico: {etq: 'Automático', ayuda: 'Aprende de cada página en la que te quedas al menos 8 s'},
  manual: {etq: 'Manual', ayuda: 'Solo las que compartes con el botón de la extensión o Alt+J'},
  apagado: {etq: 'Apagado', ayuda: 'No aprende nada de este perfil'},
};
export const DIAS = {todo: 'Cualquier día', hoy: 'Hoy', ayer: 'Ayer', semana: 'Últimos 7 días', mes: 'Últimos 30 días'};
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const dos = (n) => String(n).padStart(2, '0');

/** Dominio para mostrar (sin `www.`). */
export const dominioVisible = (p) => String(p?.dominio || '').replace(/^www\./, '') || (() => { try { return new URL(p?.url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
/** Inicial del dominio (o del título) en mayúscula, para cuando no hay favicon. */
export function inicial(p) {
  const s = dominioVisible(p) || String(p?.titulo || '');
  const c = [...s].find((x) => /[\p{L}\p{N}]/u.test(x));
  return c ? c.toLocaleUpperCase('es') : '·';
}
/** Tono estable (0–359) por dominio: el mismo sitio, el mismo color. */
export function tonoDominio(d) {
  let x = 2166136261;
  for (const ch of String(d || '')) { x ^= ch.codePointAt(0); x = Math.imul(x, 16777619) >>> 0; }
  return x % 360;
}
/** Favicon utilizable (el puente ya lo filtró; aquí, otra vez por si acaso): https o data:image de mapa de bits. */
export const faviconOk = (f) => typeof f === 'string' && (/^https:\/\/[^\s"'<>]+$/.test(f) || /^data:image\/(png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(f));

/** Medianoche local del día de `ms`. */
export const inicioDia = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Rango (s UNIX) del filtro de día: {desde?, hasta?}. */
export function rangoDia(dia, ahora = Date.now()) {
  const h0 = inicioDia(ahora) / 1000;
  switch (dia) {
    case 'hoy': return {desde: h0};
    case 'ayer': return {desde: inicioDia(ahora - 864e5) / 1000, hasta: h0};
    case 'semana': return {desde: inicioDia(ahora - 6 * 864e5) / 1000};
    case 'mes': return {desde: inicioDia(ahora - 29 * 864e5) / 1000};
    default: return {};
  }
}
/** Hora de la visita: «10:13» (hoy), «ayer 10:13», «lun 10:13» (esta semana) o «14 oct 10:13». */
export function horaVisita(ts, ahora = Date.now()) {
  if (!(Number(ts) > 0)) return '';
  const ms = ts * 1000, d = new Date(ms), hh = `${dos(d.getHours())}:${dos(d.getMinutes())}`;
  if (ms >= inicioDia(ahora)) return hh;
  if (ms >= inicioDia(ahora - 864e5)) return `ayer ${hh}`;
  if (ms >= inicioDia(ahora - 6 * 864e5)) return `${['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][d.getDay()]} ${hh}`;
  return `${d.getDate()} ${MESES[d.getMonth()]}${d.getFullYear() !== new Date(ahora).getFullYear() ? ` ${d.getFullYear()}` : ''} ${hh}`;
}
/** ¿La página es de hoy? */
export const esDeHoy = (p, ahora = Date.now()) => Number(p?.ultima_vez) * 1000 >= inicioDia(ahora);
/** Temas de las páginas, por frecuencia (sin distinguir mayúsculas; se queda la primera grafía): [{tema, n}]. */
export function temasDe(paginas, max = 14) {
  const m = new Map();
  for (const p of paginas || []) for (const t of p.temas || []) {
    const k = String(t).toLocaleLowerCase('es');
    const x = m.get(k) || {tema: String(t), n: 0}; x.n++; m.set(k, x);
  }
  return [...m.values()].sort((a, b) => b.n - a.n || a.tema.localeCompare(b.tema, 'es')).slice(0, max);
}
/** Filtro local (lo que el backend no filtra: tema; y por si acaso perfil y día). */
export function filtrar(paginas, f = {}, ahora = Date.now()) {
  const r = rangoDia(f.dia, ahora), tema = f.tema ? String(f.tema).toLocaleLowerCase('es') : null;
  return (paginas || []).filter((p) => {
    if (tema && !(p.temas || []).some((t) => String(t).toLocaleLowerCase('es') === tema)) return false;
    if (f.perfil && f.perfil !== 'todo' && p.perfil && p.perfil !== f.perfil) return false;
    const u = Number(p.ultima_vez) || 0;
    if (r.desde && u && u < r.desde) return false;
    if (r.hasta && u && u >= r.hasta) return false;
    return true;
  });
}
/** Inserta o actualiza una página (por id) manteniendo el orden por `ultima_vez` descendente. Devuelve {lista, nueva}. */
export function fusionar(lista, p) {
  const i = (lista || []).findIndex((x) => x.pagina_id === p.pagina_id);
  const l = (lista || []).slice();
  if (i >= 0) l[i] = {...l[i], ...p, fragmento: p.fragmento ?? l[i].fragmento}; else l.push(p);
  l.sort((a, b) => (Number(b.ultima_vez) || 0) - (Number(a.ultima_vez) || 0));
  return {lista: l, nueva: i < 0};
}
/** Quita lo olvidado: {pagina_ids?, pagina_id?, dominio?, todo?}. */
export function quitar(lista, o = {}) {
  if (o.todo) return [];
  const ids = new Set([...(o.pagina_ids || []), ...(o.pagina_id ? [o.pagina_id] : [])]);
  const dom = o.dominio ? String(o.dominio).toLowerCase().replace(/^www\./, '') : null;
  return (lista || []).filter((p) => !ids.has(p.pagina_id) && !(dom && dominioVisible(p).toLowerCase() === dom));
}
/** `fragmento` con la coincidencia entre [ ] → partes [{t, marca}]. */
export function partesFragmento(f) {
  const out = [], s = String(f || '');
  const re = /\[([^\]]{1,200})\]/g;
  let i = 0, m;
  while ((m = re.exec(s))) { if (m.index > i) out.push({t: s.slice(i, m.index), marca: false}); out.push({t: m[1], marca: true}); i = m.index + m[0].length; }
  if (i < s.length) out.push({t: s.slice(i), marca: false});
  return out;
}
/** Lo que dice el indicador de la cabecera según `navegacion.estado`: {texto, corto, e: aprende|manual|apagado|sin, title}. */
export function indicador(est) {
  if (!est) return null;
  const perfiles = est.perfiles || [];
  const hoy = Number.isFinite(est.hoy) ? est.hoy : null;
  const n = hoy == null ? '' : ` · ${hoy} hoy`;
  const modos = perfiles.map((p) => p.modo).filter(Boolean);
  const total = Number.isFinite(est.paginas) ? est.paginas : null;
  const base = total == null ? '' : `Jarvis conoce ${total} página${total === 1 ? '' : 's'}`;
  if (modos.includes('automatico')) return {texto: `Aprendiendo de tu navegación${n}`, corto: hoy == null ? 'Navegación' : `${hoy} hoy`, e: 'aprende',
    title: [base, 'Aprende de las páginas en las que te quedas (modo Automático)'].filter(Boolean).join('. ') + '. Pulsa para verlas.'};
  if (modos.includes('manual')) return {texto: `Navegación${n} (manual)`, corto: hoy == null ? 'Navegación' : `${hoy} hoy`, e: 'manual',
    title: [base, 'Solo aprende de las páginas que compartes con el botón de la extensión'].filter(Boolean).join('. ') + '.'};
  if (modos.length) return {texto: 'Navegación apagada', corto: 'Apagada', e: 'apagado', title: [base, 'No aprende de tu navegación (modo Apagado)'].filter(Boolean).join('. ') + '.'};
  return {texto: total ? `Navegación${n}` : 'Navegación', corto: 'Navegación', e: 'sin',
    title: 'Instala la extensión de Jarvis en Chrome para que aprenda de lo que navegas.'};
}
/** Nombre legible de un perfil (de la página o de `navegacion.estado`). */
export const nombrePerfil = (p) => String(p?.nombre_perfil || p?.nombre || p?.perfil || '').trim();
/** «Abre <url>»: lo que «Abrir» le pide a Jarvis (vía `abrir` del router: xdg-open de la URL). */
export const textoAbrir = (p) => (p?.url ? `Abre ${p.url}` : '');
/** Mensaje tras `navegacion.olvidar`. */
export function textoOlvidadas(n, que) {
  if (!n) return que === 'pagina' ? 'Esa página ya no estaba.' : 'No había nada que olvidar.';
  if (que === 'todo') return `Olvidé todo: ${n} página${n === 1 ? '' : 's'}.`;
  if (que === 'dominio') return `Olvidé ${n} página${n === 1 ? '' : 's'} de ese sitio.`;
  return 'Olvidé la página.';
}

// ================================================= sección =================================================
const ICO = {
  abrir: '<path d="M9.5 2.5h4v4M13.5 2.5L8 8M12 9.5v4H2.5V4h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  olvidar: '<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  dominio: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 8h11.2M8 2.2c-2.2 3-2.2 8.6 0 11.6M8 2.2c2.2 3 2.2 8.6 0 11.6" fill="none" stroke="currentColor" stroke-width="1.1"/>',
  x: '<path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const codigo = (e) => String(e).split(':')[0].trim();
const LIMITE = 200;

/**
 * @param o.cmd           comando al bus; o.errorLegible(e)
 * @param o.decir         (texto) → se lo pide a Jarvis como si se escribiera (false si está ocupado)
 * @param o.alCambiar     (abierta) → la app ajusta la escena (se suelta el nodo fijado, etc.)
 */
export function iniciarNavegacion({cmd, errorLegible, decir, log, prueba, alCambiar}) {
  const $ = (id) => document.getElementById(id);
  const panel = $('pnav'), btn = $('navb'), lista = $('nav-lista');
  let conectado = false, soportado = null, estado = null, paginas = [], total = null, cargando = false, error = '', pedido = 0;
  let confirmar = null;   // {tipo: 'pagina'|'dominio'|'todo', id?, dominio?}
  let focoAntes = null, tBusca = 0, tEstado = 0, msg = '', msgE = '', modoMsg = {}, recientes = new Map();
  const filtro = {texto: '', perfil: 'todo', dia: 'todo', tema: null};

  // ================= datos =================
  async function cargarEstado() {
    try {
      estado = await cmd('navegacion.estado');
      soportado = true;
      log && log(`navegacion.estado perfiles=${estado.perfiles.map((p) => `${p.perfil}:${p.modo || '?'}${p.conectado ? '+' : ''}`).join(',') || '-'} hoy=${estado.hoy ?? '-'} paginas=${estado.paginas ?? '-'}`);
    } catch (e) {
      if (codigo(e) === 'desconocido') soportado = false;
      log && log(`navegacion.estado error ${codigo(e)}`);
    }
    pintarIndicador();
    if (!panel.hidden) { pintarPerfiles(); pintarFiltros(); }
  }
  function refrescarEstado(ms = 600) { clearTimeout(tEstado); tEstado = setTimeout(cargarEstado, ms); }
  async function listar() {
    const n = ++pedido;
    cargando = true; error = '';
    if (!paginas.length) pintarLista();
    const d = {limite: LIMITE, ...rangoDia(filtro.dia)};
    if (filtro.texto.trim()) d.texto = filtro.texto.trim();
    if (filtro.perfil !== 'todo') d.perfil = filtro.perfil;
    try {
      const r = await cmd('navegacion.lista', d);
      if (n !== pedido) return;
      soportado = true; paginas = r.paginas || []; total = Number.isFinite(r.total) ? r.total : null;
      log && log(`navegacion.lista texto=${d.texto ? `«${d.texto}»` : '-'} perfil=${d.perfil || '-'} dia=${filtro.dia} → ${paginas.length}${total != null ? `/${total}` : ''}`);
    } catch (e) {
      if (n !== pedido) return;
      if (codigo(e) === 'desconocido') soportado = false; else error = 'No pude cargar tus páginas: ' + errorLegible(e);
      log && log(`navegacion.lista error ${codigo(e)}`);
    } finally { if (n === pedido) cargando = false; }
    pintar();
  }

  // ================= indicador de la cabecera =================
  function pintarIndicador() {
    const i = soportado === false || !conectado ? null : indicador(estado);
    btn.hidden = !i;
    if (!i) return;
    btn.dataset.e = i.e;
    btn.querySelector('.navb-l').textContent = i.texto;
    btn.querySelector('.navb-c').textContent = i.corto;
    btn.title = i.title;
    btn.setAttribute('aria-label', `${i.texto}. Abrir la sección Navegación`);
  }

  // ================= sección =================
  function abrir() {
    if (!panel.hidden) { listar(); return; }
    focoAntes = document.activeElement;
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true');
    alCambiar && alCambiar(true);
    msg = ''; confirmar = null;
    pintar();
    cargarEstado();
    listar();
    setTimeout(() => $('nav-q').focus({preventScroll: true}), 30);
    log && log('navegacion abrir');
  }
  function cerrar() {
    if (panel.hidden) return false;
    panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); confirmar = null;
    alCambiar && alCambiar(false);
    (focoAntes && focoAntes.isConnected ? focoAntes : btn).focus({preventScroll: true});
    log && log('navegacion cerrar');
    return true;
  }
  function pintar() {
    if (panel.hidden) return;
    pintarPerfiles(); pintarFiltros(); pintarTemas(); pintarLista();
  }
  function pintarPerfiles() {
    const c = $('nav-perfiles'); c.textContent = '';
    const ps = estado?.perfiles || [];
    c.hidden = soportado === false || !ps.length;
    if (c.hidden) return;
    const editable = estado?.modo_editable !== false;
    for (const p of ps) {
      const f = h('div', 'nav-pf'); f.dataset.perfil = p.perfil;
      const nom = h('div', 'nav-pf-n');
      const punto = h('i', 'nav-pf-dot'); punto.dataset.c = String(!!p.conectado); punto.title = p.conectado ? 'La extensión de este perfil está conectada' : 'Chrome con este perfil no está abierto (o no tiene la extensión)';
      nom.append(punto, h('b', null, nombrePerfil(p) || p.perfil));
      const det = [Number.isFinite(p.paginas) ? `${p.paginas} página${p.paginas === 1 ? '' : 's'}` : '', p.nombre && p.nombre !== p.perfil ? p.perfil : ''].filter(Boolean).join(' · ');
      if (det) nom.appendChild(h('small', null, det));
      f.appendChild(nom);
      const g = h('div', 'nav-modos'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', `Modo de ${nombrePerfil(p) || p.perfil}`);
      const puede = editable && !!p.conectado && conectado;
      for (const [k, v] of Object.entries(MODOS)) {
        const b = h('button', 'nav-modo', v.etq); b.type = 'button'; b.dataset.modo = k;
        b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(p.modo === k));
        b.title = v.ayuda; b.disabled = !puede || !!p.cambiando;
        b.addEventListener('click', () => cambiarModo(p, k));
        g.appendChild(b);
      }
      f.appendChild(g);
      const nota = modoMsg[p.perfil] || (!p.modo ? 'Sin la extensión de Jarvis en este perfil.' : !p.conectado ? 'Para cambiarlo, abre Chrome con este perfil o usa el botón de la extensión.'
        : p.pausa_hasta && p.pausa_hasta * 1000 > Date.now() ? `En pausa hasta las ${horaVisita(p.pausa_hasta)}.` : '');
      if (nota) { const s = h('small', 'nav-pf-nota', nota); if (modoMsg[p.perfil]) s.dataset.e = 'msg'; f.appendChild(s); }
      c.appendChild(f);
    }
  }
  async function cambiarModo(p, modo) {
    if (p.modo === modo || p.cambiando) return;
    p.cambiando = true; modoMsg[p.perfil] = 'Cambiando…'; pintarPerfiles();
    try {
      const r = await cmd('navegacion.modo', {perfil: p.perfil, modo});
      log && log(`navegacion.modo ${p.perfil} ${modo} → ${r.estado}`);
      if (r.estado === 'ok') { p.modo = modo; modoMsg[p.perfil] = `Listo: ${MODOS[modo].etq}.`; }
      else if (r.estado === 'no_disponible') modoMsg[p.perfil] = 'Ese Chrome no está abierto: cámbialo desde la extensión cuando lo abras.';
      else modoMsg[p.perfil] = 'No pude cambiarlo' + (r.mensaje ? `: ${r.mensaje}` : '.');
    } catch (e) {
      modoMsg[p.perfil] = codigo(e) === 'desconocido' ? 'Esta versión de Jarvis no cambia el modo desde la app: hazlo en la extensión.' : 'No pude cambiarlo: ' + errorLegible(e);
      if (codigo(e) === 'desconocido' && estado) estado.modo_editable = false;
      log && log(`navegacion.modo error ${codigo(e)}`);
    }
    p.cambiando = false;
    pintarPerfiles(); pintarIndicador();
    setTimeout(() => { delete modoMsg[p.perfil]; if (!panel.hidden) pintarPerfiles(); }, 6000);
    refrescarEstado(1500);
  }
  function pintarFiltros() {
    const sp = $('nav-perfil'), prev = filtro.perfil;
    sp.textContent = '';
    sp.appendChild(new Option('Todos los perfiles', 'todo'));
    const vistos = new Set();
    for (const p of [...(estado?.perfiles || []), ...paginas]) {
      if (!p.perfil || vistos.has(p.perfil)) continue;
      vistos.add(p.perfil); sp.appendChild(new Option(nombrePerfil(p) || p.perfil, p.perfil));
    }
    sp.value = [...sp.options].some((o) => o.value === prev) ? prev : 'todo';
    sp.hidden = sp.options.length <= 2 && prev === 'todo';
    const sd = $('nav-dia');
    if (!sd.options.length) for (const [k, v] of Object.entries(DIAS)) sd.appendChild(new Option(v, k));
    sd.value = filtro.dia;
    $('nav-q').disabled = sp.disabled = sd.disabled = soportado === false;
  }
  function pintarTemas() {
    const c = $('nav-temas'); c.textContent = '';
    const ts = temasDe(filtrar(paginas, {...filtro, tema: null}));
    c.hidden = !ts.length && !filtro.tema;
    if (filtro.tema && !ts.some((t) => t.tema.toLocaleLowerCase('es') === filtro.tema.toLocaleLowerCase('es'))) ts.unshift({tema: filtro.tema, n: 0});
    for (const t of ts) {
      const b = h('button', 'nav-tema'); b.type = 'button';
      const on = !!filtro.tema && filtro.tema.toLocaleLowerCase('es') === t.tema.toLocaleLowerCase('es');
      b.setAttribute('aria-pressed', String(on));
      b.append(h('span', null, t.tema), h('small', null, String(t.n)));
      b.title = on ? 'Quitar el filtro de este tema' : `Ver solo las páginas sobre «${t.tema}»`;
      b.addEventListener('click', () => { filtro.tema = on ? null : t.tema; log && log(`navegacion tema ${filtro.tema || '-'}`); pintarTemas(); pintarLista(); });
      c.appendChild(b);
    }
  }
  function pintarLista() {
    if (panel.hidden) return;
    const vista = filtrar(paginas, filtro);
    $('pnav-n').textContent = soportado === false ? '' : total != null && !filtro.tema && !filtro.texto ? `${total}` : `${vista.length}${paginas.length !== vista.length ? ` de ${paginas.length}` : ''}`;
    const vacio = $('nav-vacio');
    let m = null;
    if (soportado === false) m = ['Aún no disponible', 'Esta versión de Jarvis todavía no aprende de lo que navegas. Cuando se actualice, aquí verás las páginas que conoce.'];
    else if (!conectado) m = ['Jarvis no está conectado', 'Cuando vuelva, aquí verás las páginas que conoce.'];
    else if (error) m = ['No pude cargar tus páginas', error];
    else if (cargando && !paginas.length) m = ['Cargando…', ''];
    else if (!paginas.length && !filtro.texto && filtro.perfil === 'todo' && filtro.dia === 'todo') m = ['Aún no conoce ninguna página', 'Con la extensión de Jarvis en Chrome en modo Automático, aprende de las páginas en las que te quedas. En Manual, comparte una con el botón de la extensión o Alt+J.'];
    else if (!vista.length) m = ['Nada coincide', filtro.texto ? `No encontré páginas sobre «${filtro.texto}». Prueba con otras palabras, otro perfil o día.` : 'Prueba con otro perfil, día o tema.'];
    vacio.hidden = !m; lista.hidden = !!m;
    if (m) { vacio.textContent = ''; vacio.append(h('b', null, m[0]), h('span', null, m[1])); vacio.dataset.k = soportado === false ? 'sin-backend' : ''; }
    $('nav-pie').hidden = soportado === false || !paginas.length;
    pintarPie();
    $('nav-msg').textContent = msg; $('nav-msg').dataset.e = msgE;
    if (m) { lista.textContent = ''; return; }
    const foco = document.activeElement && lista.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    const ol = document.createDocumentFragment();
    for (const p of vista) ol.appendChild(fila(p));
    lista.replaceChildren(ol);
    if (foco) (lista.querySelector(`[data-k="${foco}"]`) || $('nav-q')).focus({preventScroll: true});
  }
  function fila(p) {
    const li = h('li', 'nav-p'); li.dataset.id = p.pagina_id;
    if (recientes.has(p.pagina_id)) li.dataset.nueva = recientes.get(p.pagina_id);
    const ico = h('span', 'nav-ico'); ico.setAttribute('aria-hidden', 'true');
    ico.style.setProperty('--h', String(tonoDominio(dominioVisible(p))));
    if (faviconOk(p.favicon)) {
      const im = h('img'); im.alt = ''; im.src = p.favicon; im.decoding = 'async'; im.referrerPolicy = 'no-referrer';
      im.addEventListener('error', () => { im.remove(); ico.textContent = inicial(p); ico.dataset.f = 'inicial'; });
      ico.appendChild(im); ico.dataset.f = 'favicon';
    } else { ico.textContent = inicial(p); ico.dataset.f = 'inicial'; }
    const cuerpo = h('div', 'nav-c');
    const t = h('b', 'nav-t', p.titulo); t.title = p.url || p.titulo;
    const meta = h('div', 'nav-meta');
    meta.append(h('span', 'nav-dom', dominioVisible(p)));
    const hora = horaVisita(p.ultima_vez);
    if (hora) { const tm = h('time', null, hora); tm.dateTime = new Date(p.ultima_vez * 1000).toISOString(); meta.append(h('span', 'nav-sep', '·'), tm); }
    if (p.visitas > 1) meta.append(h('span', 'nav-sep', '·'), h('span', 'nav-vis', `${p.visitas} visitas`));
    if (p.perfil && (estado?.perfiles?.length || 0) > 1) meta.append(h('span', 'nav-sep', '·'), h('span', 'nav-perf', nombrePerfil(p)));
    if (li.dataset.nueva) meta.append(h('span', 'nav-nueva', li.dataset.nueva === 'resumen' ? 'resumen nuevo' : 'nueva'));
    cuerpo.append(t, meta);
    if (p.fragmento) {
      const fr = h('p', 'nav-frag');
      for (const x of partesFragmento(p.fragmento)) fr.appendChild(x.marca ? h('mark', null, x.t) : document.createTextNode(x.t));
      cuerpo.appendChild(fr);
    }
    if (p.resumen) cuerpo.appendChild(h('p', 'nav-res', p.resumen));
    else cuerpo.appendChild(h('p', 'nav-res nav-res-pend', 'Jarvis aún está resumiendo esta página…'));
    if (p.temas?.length) {
      const ts = h('div', 'nav-pt');
      for (const x of p.temas) {
        const b = h('button', 'nav-pt-t', x); b.type = 'button'; b.title = `Ver solo las páginas sobre «${x}»`;
        b.addEventListener('click', () => { filtro.tema = x; pintarTemas(); pintarLista(); });
        ts.appendChild(b);
      }
      cuerpo.appendChild(ts);
    }
    const acc = h('div', 'nav-acc');
    const bA = h('button', 'mini nav-abrir'); bA.type = 'button'; bA.dataset.k = 'a-' + p.pagina_id;
    bA.innerHTML = svg('abrir') + '<span>Abrir</span>'; bA.hidden = !p.url; bA.title = p.url ? `Le pido a Jarvis que abra ${p.url}` : '';
    bA.addEventListener('click', () => abrirPagina(p, bA));
    const bO = h('button', 'mini nav-olv'); bO.type = 'button'; bO.dataset.k = 'o-' + p.pagina_id;
    bO.innerHTML = svg('olvidar') + '<span>Olvidar</span>'; bO.title = 'Que Jarvis olvide esta página';
    bO.addEventListener('click', () => pedirConfirmar({tipo: 'pagina', id: p.pagina_id}));
    const dom = dominioVisible(p);
    const bD = h('button', 'mini nav-olvdom'); bD.type = 'button'; bD.dataset.k = 'd-' + p.pagina_id; bD.hidden = !p.dominio;
    bD.innerHTML = svg('dominio') + '<span>Olvidar todo de este dominio</span>'; bD.title = `Que Jarvis olvide todas las páginas de ${dom}`;
    bD.addEventListener('click', () => pedirConfirmar({tipo: 'dominio', dominio: p.dominio, id: p.pagina_id}));
    acc.append(bA, bO, bD);
    cuerpo.appendChild(acc);
    li.append(ico, cuerpo);
    if (confirmar && confirmar.id === p.pagina_id) li.appendChild(cajaConfirmar());
    return li;
  }
  function cajaConfirmar() {
    const c = confirmar, n = c.tipo === 'dominio' ? paginas.filter((x) => dominioVisible(x) === String(c.dominio).replace(/^www\./, '')).length : 0;
    const box = h('div', 'nav-conf'); box.setAttribute('role', 'alertdialog');
    const txt = c.tipo === 'todo' ? `¿Olvidar TODAS las páginas que conoce Jarvis${Number.isFinite(estado?.paginas) ? ` (${estado.paginas})` : ''}? No se puede deshacer.`
      : c.tipo === 'dominio' ? `¿Olvidar todo lo de ${String(c.dominio).replace(/^www\./, '')}${n > 1 ? ` (al menos ${n} páginas)` : ''}? No se puede deshacer.`
      : '¿Olvidar esta página? Jarvis dejará de usarla y desaparecerá del grafo.';
    const id = 'nav-conf-t'; const t = h('span', 'nav-conf-t', txt); t.id = id; box.setAttribute('aria-labelledby', id);
    const no = h('button', 'mini nav-no', 'Cancelar'); no.type = 'button'; no.dataset.k = 'no';
    const si = h('button', 'mini peligro nav-si', c.tipo === 'pagina' ? 'Sí, olvidarla' : 'Sí, olvidar todo'); si.type = 'button'; si.dataset.k = 'si';
    no.addEventListener('click', () => cancelarConfirmar());
    si.addEventListener('click', () => olvidar(c));
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelarConfirmar(); } });
    box.append(t, no, si);
    return box;
  }
  function pedirConfirmar(c) {
    confirmar = c; msg = '';
    log && log(`navegacion confirmar ${c.tipo}${c.dominio ? ` ${c.dominio}` : c.id ? ` ${c.id}` : ''}`);
    pintarLista();
    (c.tipo === 'todo' ? $('nav-pie') : lista).querySelector('.nav-no')?.focus({preventScroll: true});
  }
  function cancelarConfirmar() {
    const c = confirmar; confirmar = null; pintarLista();
    const k = c?.tipo === 'todo' ? null : (c?.tipo === 'dominio' ? 'd-' : 'o-') + c?.id;
    (k && lista.querySelector(`[data-k="${k}"]`) || $('nav-todo')).focus({preventScroll: true});
  }
  function pintarPie() {
    const p = $('nav-pie'); if (p.hidden) return;
    const box = p.querySelector('.nav-conf'); if (box) box.remove();
    $('nav-todo').hidden = confirmar?.tipo === 'todo';
    if (confirmar?.tipo === 'todo') p.appendChild(cajaConfirmar());
    $('nav-pie-t').textContent = estado?.pendientes_resumen ? `Resumiendo ${estado.pendientes_resumen} página${estado.pendientes_resumen === 1 ? '' : 's'}…` : '';
  }
  async function olvidar(c) {
    const datos = c.tipo === 'todo' ? {todo: true} : c.tipo === 'dominio' ? {dominio: c.dominio} : {pagina_id: c.id};
    confirmar = null;
    try {
      const r = await cmd('navegacion.olvidar', datos);
      paginas = quitar(paginas, c.tipo === 'todo' ? {todo: true} : c.tipo === 'dominio' ? {dominio: c.dominio} : {pagina_id: c.id});
      msg = textoOlvidadas(r.olvidadas, c.tipo); msgE = 'ok';
      log && log(`navegacion.olvidar ${c.tipo} ${c.dominio || c.id || ''} → olvidadas=${r.olvidadas}`);
    } catch (e) {
      msg = 'No pude olvidarla: ' + errorLegible(e); msgE = 'err';
      log && log(`navegacion.olvidar error ${codigo(e)}`);
    }
    pintarTemas(); pintarLista();
    $('nav-q').focus({preventScroll: true});
    refrescarEstado();
  }
  function abrirPagina(p, b) {
    const t = textoAbrir(p); if (!t) return;
    if (decir(t) !== false) {
      log && log(`navegacion abrir ${p.pagina_id} → «${t}»`);
      b.classList.add('hecho'); b.lastChild.textContent = 'Pedido ✓';
      setTimeout(() => { b.classList.remove('hecho'); b.lastChild.textContent = 'Abrir'; }, 1600);
    }
  }

  // ================= eventos en vivo =================
  function nueva(d) {
    const p = d.pagina; if (!p) return;
    const r = fusionar(paginas, p);
    // solo entra en la lista si casa con la búsqueda actual (sin texto: siempre; con texto, solo si ya estaba)
    if (!filtro.texto || !r.nueva) paginas = r.lista;
    recientes.set(p.pagina_id, d.actualizada ? 'resumen' : 'nueva');
    setTimeout(() => { recientes.delete(p.pagina_id); if (!panel.hidden) lista.querySelector(`[data-id="${p.pagina_id}"]`)?.removeAttribute('data-nueva'); }, 8000);
    if (estado && r.nueva && !d.actualizada && esDeHoy(p)) { estado.hoy = (estado.hoy || 0) + 1; if (Number.isFinite(estado.paginas)) estado.paginas++; }
    log && log(`navegacion.nueva ${p.pagina_id} ${d.actualizada ? 'actualizada' : r.nueva ? 'nueva' : 'repetida'} «${p.titulo}» hoy=${estado?.hoy ?? '-'}`);
    pintarIndicador();
    if (!panel.hidden) { pintarTemas(); pintarLista(); pintarFiltros(); }
    refrescarEstado(2500);
  }
  function olvidada(d) {
    paginas = quitar(paginas, d);
    log && log(`navegacion.olvidada ${d.olvidadas}${d.todo ? ' todo' : d.dominio ? ` ${d.dominio}` : ''}`);
    if (!panel.hidden) { pintarTemas(); pintarLista(); }
    refrescarEstado();
  }

  // ================= controles =================
  btn.addEventListener('click', () => (panel.hidden ? abrir() : cerrar()));
  $('pnav-x').addEventListener('click', cerrar);
  $('nav-q').addEventListener('input', () => { filtro.texto = $('nav-q').value; clearTimeout(tBusca); tBusca = setTimeout(listar, 280); });
  $('nav-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(tBusca); listar(); } });
  $('nav-perfil').addEventListener('change', () => { filtro.perfil = $('nav-perfil').value; listar(); });
  $('nav-dia').addEventListener('change', () => { filtro.dia = $('nav-dia').value; listar(); });
  $('nav-todo').addEventListener('click', () => pedirConfirmar({tipo: 'todo'}));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (confirmar) cancelarConfirmar(); else if (filtro.texto && document.activeElement === $('nav-q')) { $('nav-q').value = ''; filtro.texto = ''; listar(); } else cerrar(); }
    else if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') { e.preventDefault(); $('nav-q').focus(); }
    else if (e.key === 'Tab') {
      const f = [...panel.querySelectorAll('button, input, select')].filter((x) => x.offsetParent && !x.disabled && !x.hidden);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });

  // ================= pruebas (JARVIS_UI_AUTOTEST «!nav:<acción>[:arg]») =================
  function pasoPrueba(accion, arg) {
    const filas = () => [...lista.querySelectorAll('.nav-p')];
    switch (accion) {
      case 'indicador': {   // espera al indicador (con «N hoy» si se da arg) y lo registra
        if (btn.hidden || (arg && !btn.querySelector('.navb-l').textContent.includes(`${arg} hoy`))) return -1;
        log && log(`navegacion indicador «${btn.querySelector('.navb-l').textContent}» e=${btn.dataset.e}`); return 200;
      }
      case 'clic': btn.click(); return 700;   // abre la sección desde el indicador
      case 'oculto': return btn.hidden ? 200 : -1;   // backend sin v1.18: no hay indicador
      case 'cerrar': cerrar(); return 300;
      case 'abierta': return panel.hidden ? -1 : 200;
      case 'n': return !cargando && filas().length === Number(arg) ? 200 : -1;
      case 'nmin': return !cargando && filas().length >= Number(arg) ? 200 : -1;
      case 'buscar': $('nav-q').value = arg; $('nav-q').dispatchEvent(new Event('input')); return 900;
      case 'vaciar': $('nav-q').value = ''; $('nav-q').dispatchEvent(new Event('input')); return 900;
      case 'perfil': $('nav-perfil').value = arg; $('nav-perfil').dispatchEvent(new Event('change')); return 800;
      case 'dia': $('nav-dia').value = arg; $('nav-dia').dispatchEvent(new Event('change')); return 800;
      case 'tema': { const b = [...$('nav-temas').children].find((x) => x.firstChild.textContent === arg); if (!b) return -1; b.click(); return 400; }
      case 'olvidar': { const b = filas()[Number(arg) || 0]?.querySelector('.nav-olv'); if (!b) return -1; b.click(); return 400; }
      case 'olvidardom': { const b = filas()[Number(arg) || 0]?.querySelector('.nav-olvdom'); if (!b) return -1; b.click(); return 400; }
      case 'todo': $('nav-todo').click(); return 400;
      case 'si': { const b = panel.querySelector('.nav-si'); if (!b) return -1; b.click(); return 900; }
      case 'no': { const b = panel.querySelector('.nav-no'); if (!b) return -1; b.click(); return 300; }
      case 'abrir': { const b = filas()[Number(arg) || 0]?.querySelector('.nav-abrir'); if (!b) return -1; b.click(); return 400; }
      case 'modo': { const [perfil, m] = arg.split(','); const b = panel.querySelector(`.nav-pf[data-perfil="${CSS.escape(perfil)}"] [data-modo="${m}"]`); if (!b || b.disabled) return -1; b.click(); return 900; }
      case 'nueva': return lista.querySelector('.nav-p[data-nueva]') ? 200 : -1;   // espera a una fila recién llegada
      case 'fila': {   // registra lo que se ve de la fila i
        const f = filas()[Number(arg) || 0]; if (!f) return -1;
        log && log(`navegacion fila ico=${f.querySelector('.nav-ico').dataset.f}:${f.querySelector('.nav-ico').textContent || 'img'} titulo=«${f.querySelector('.nav-t').textContent}» dom=${f.querySelector('.nav-dom').textContent} hora=${f.querySelector('time')?.textContent || '-'} resumen=${f.querySelector('.nav-res:not(.nav-res-pend)') ? 'sí' : 'no'} temas=${[...f.querySelectorAll('.nav-pt-t')].map((x) => x.textContent).join('|')}${f.querySelector('mark') ? ` marca=«${f.querySelector('mark').textContent}»` : ''}`);
        return 200;
      }
      case 'info': log && log(`navegacion info filas=${filas().length} temas=${[...$('nav-temas').children].map((x) => `${x.firstChild.textContent}${x.getAttribute('aria-pressed') === 'true' ? '*' : ''}`).join('|')} perfiles=${[...panel.querySelectorAll('.nav-pf')].map((x) => `${x.dataset.perfil}:${x.querySelector('[aria-checked=true]')?.dataset.modo || '-'}`).join(',')} msg=«${$('nav-msg').textContent}»`); return 200;
      default: return 0;
    }
  }

  return {
    evento(nombre, d) {
      if (nombre === 'navegacion.nueva') nueva(d);
      else if (nombre === 'navegacion.olvidada') olvidada(d);
    },
    conexion(v) {
      conectado = v;
      if (v) { soportado = null; cargarEstado(); if (!panel.hidden) listar(); }
      pintarIndicador();
      if (!panel.hidden) pintar();
    },
    abrir, cerrar,
    abierto: () => !panel.hidden,
    prueba: prueba ? pasoPrueba : null,
  };
}
