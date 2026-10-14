// v1.16 — Galería multimedia holográfica (contrato app-v1 §v1.16 A).
// · Botón «Medios» de la cabecera → sección a pantalla (sobre la escena, la conversación sigue a la derecha) con el carrusel 3D en arco
//   (galeria3d.js), filtros por tipo (chips con recuento), fecha y origen, y búsqueda. ← → mueven, Intro amplía, Esc cierra, «/» busca.
// · `medios.mostrar {medio_ids, disposicion}` (por voz: «enséñame la captura de ayer») → la misma capa con solo esos medios («Jarvis te
//   muestra 3 medios · Ver todos»); `disposicion:"uno"` abre directamente el visor. `medios.ocultar` la cierra.
// · Visor ampliado: imagen a pantalla, video con controles, web como tarjeta (la app no navega: se copia el enlace). ← → y Esc.
// · Los archivos se piden con `medios.obtener` → `url` jarvis-medio://… (el puente Rust valida y registra la ruta; nunca rutas crudas).
// · Backend sin v1.16 (`desconocido`): aviso amable en la sección; el botón sigue (por si se actualiza Jarvis).
import {crearGaleria3D} from './galeria3d.js';
import {TIPOS, ORIGENES, FECHAS, filtrar, contarTipos, origenesDe, subtitulo, indicePorTecla, dominio} from './mediosutil.js';
import {copiarTexto} from './md.js';

const $ = (id) => document.getElementById(id);
const codigo = (e) => String(e).split(':')[0].trim();
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const MOTIVOS = {sin_archivo: 'el archivo ya no está guardado', sin_ruta: 'Jarvis no indicó dónde está el archivo', remota: 'es una página web', 'ruta sensible': 'está en una carpeta protegida',
  'no existe': 'el archivo ya no existe', 'fuera de las carpetas permitidas': 'está fuera de tus carpetas', 'no es una imagen ni un video': 'no es una imagen ni un video'};

export function iniciarMedios({cmd, errorLegible, rm, log, prueba, alCambiar}) {
  const panel = $('pmed'), btn = $('med'), escenaEl = $('med-escena'), vis = $('mvis');
  let soportado = null, cargando = false, todos = [], vista = [], ids = null, idxVisor = -1, conectado = false, error = '', tituloMostrar = '';
  const filtro = {tipo: 'todo', origen: 'todo', fecha: 'todo', texto: ''};
  // depuración: los errores de JS (también los de un requestAnimationFrame) al registro de la app
  if (log) {
    addEventListener('error', (e) => log(`JS error ${e.message} @${String(e.filename || '').split('/').pop()}:${e.lineno}`));
    addEventListener('unhandledrejection', (e) => log(`JS promesa rechazada ${String(e.reason?.message || e.reason).slice(0, 200)}`));
  }
  const cache = new Map();   // medio_id → resp normalizada de medios.obtener
  let g3d, sinWebgl = false, focoAntes = null;

  // ================= datos =================
  async function listar() {
    if (cargando) return;
    cargando = true; error = '';
    try {
      const r = await cmd('medios.lista', {limite: 200});
      soportado = true; todos = r.medios || [];
      log && log(`medios.lista ${todos.length} medios (${todos.filter((m) => m.mini).length} con miniatura)`);
    } catch (e) {
      if (codigo(e) === 'desconocido') soportado = false; else error = 'No pude cargar tus medios: ' + errorLegible(e);
      log && log(`medios.lista error ${codigo(e)}`);
    } finally { cargando = false; }
    pintar();
  }
  async function obtener(id) {
    if (cache.has(id)) return cache.get(id);
    const r = await cmd('medios.obtener', {medio_id: id});
    cache.set(id, r);
    return r;
  }

  // ================= panel =================
  function abrir({mostrar = null, disposicion = 'galeria', titulo = '', inicio = null} = {}) {
    tituloMostrar = titulo || '';
    const estaba = !panel.hidden;
    if (!estaba) focoAntes = document.activeElement;
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true');
    ids = mostrar; panel.dataset.modo = mostrar ? 'mostrar' : 'todo';
    if (!g3d && !sinWebgl) {
      g3d = crearGaleria3D({contenedor: escenaEl, rm, log, alAmpliar: (i) => abrirVisor(i), alCentro: (i) => pintarInfo(i)});
      if (!g3d) sinWebgl = true;
    }
    g3d?.activa(true);
    alCambiar && alCambiar(true);
    if (mostrar) cargarMostrar(mostrar, disposicion, inicio); else if (soportado !== false || !estaba) listar();
    pintar();
    if (!estaba) setTimeout(() => (panel.querySelector('#med-q') || panel).focus({preventScroll: true}), 30);
  }
  async function cargarMostrar(lista, disposicion, inicio = null) {
    const res = await Promise.all(lista.map((id) => obtener(id).then((r) => r.medio || null).catch((e) => {
      if (codigo(e) === 'desconocido') soportado = false;
      log && log(`medios.obtener ${id} error ${codigo(e)}`); return null;
    })));
    if (ids !== lista) return;   // otro mostrar llegó entretanto
    const encontrados = res.filter(Boolean);
    for (const m of encontrados) if (!todos.some((x) => x.medio_id === m.medio_id)) todos.push(m);
    if (soportado !== false) soportado = true;
    log && log(`medios.mostrar ${encontrados.length}/${lista.length} medios (${disposicion})`);
    pintar();
    const i0 = Math.max(0, inicio ? vista.findIndex((m) => m.medio_id === inicio) : 0);
    if (inicio) g3d?.centrar(i0, true);
    if (disposicion === 'uno' && encontrados.length) abrirVisor(i0);
  }
  function cerrar() {
    if (panel.hidden) return;
    cerrarVisor(false);
    panel.hidden = true; btn.setAttribute('aria-expanded', 'false');
    g3d?.activa(false); ids = null;
    alCambiar && alCambiar(false);
    log && log('medios cerrar');
    if (focoAntes && focoAntes.isConnected) focoAntes.focus({preventScroll: true});
  }

  function pintar() {
    if (panel.hidden) return;
    const c = contarTipos(todos);
    // chips de tipo con recuento
    const tipos = $('med-tipos'); tipos.textContent = '';
    for (const k of ['todo', ...Object.keys(TIPOS)]) {
      const b = h('button', 'med-tipo'); b.type = 'button'; b.dataset.tipo = k;
      b.setAttribute('aria-pressed', String(filtro.tipo === k));
      b.append(h('span', null, k === 'todo' ? 'Todo' : TIPOS[k].plural), h('small', null, String(c[k] || 0)));
      b.disabled = !!ids;
      b.addEventListener('click', () => { filtro.tipo = k; aplicar(); });
      tipos.appendChild(b);
    }
    const so = $('med-origen'), prev = filtro.origen;
    so.textContent = '';
    so.appendChild(new Option('Todos los orígenes', 'todo'));
    for (const o of origenesDe(todos)) so.appendChild(new Option(ORIGENES[o], o));
    so.value = [...so.options].some((x) => x.value === prev) ? prev : 'todo';
    so.disabled = $('med-fecha').disabled = $('med-q').disabled = !!ids;
    aplicar(false);
  }
  function aplicar(registrar = true) {
    const antes = vista[g3d?.centro() ?? 0]?.medio_id;
    vista = filtrar(todos, filtro, Date.now(), ids);
    $('pmed-n').textContent = ids ? `${vista.length} de ${ids.length}` : vista.length === todos.length ? `${todos.length}` : `${vista.length} de ${todos.length}`;
    for (const b of $('med-tipos').children) b.setAttribute('aria-pressed', String(filtro.tipo === b.dataset.tipo));
    $('med-banda').hidden = !ids;
    if (ids) $('med-banda-t').textContent = (vista.length === 1 ? 'Jarvis te muestra 1 medio' : `Jarvis te muestra ${vista.length} medios`) + (tituloMostrar ? ` · ${tituloMostrar}` : '');
    // mensajes: sin backend, error, vacío, sin resultados
    const vacio = $('med-vacio');
    let msg = null;
    if (soportado === false) msg = ['Galería aún no disponible', 'Esta versión de Jarvis todavía no guarda lo que ves. Cuando se actualice, aquí aparecerán las imágenes, capturas y videos que hayas visto con él, para verlos a lo grande.'];
    else if (error) msg = ['No pude cargar tus medios', error];
    else if (cargando && !todos.length) msg = ['Cargando…', ''];
    else if (!todos.length && !ids) msg = ['Aún no hay medios', 'Cuando Jarvis vea tu pantalla, abra una imagen o un video, o encuentre imágenes en la web, aparecerán aquí.'];
    else if (!vista.length) msg = ['Nada coincide', 'Prueba con otro tipo, fecha u origen, o borra la búsqueda.'];
    vacio.hidden = !msg; escenaEl.hidden = !!msg || sinWebgl; $('med-info').hidden = !!msg;
    if (msg) { vacio.textContent = ''; vacio.append(h('b', null, msg[0]), h('span', null, msg[1])); if (soportado === false) vacio.dataset.k = 'sin-backend'; else delete vacio.dataset.k; }
    if (sinWebgl) pintarRejilla(); else $('med-rejilla').hidden = true;
    const i0 = Math.max(0, vista.findIndex((m) => m.medio_id === antes));
    g3d?.poner(vista, i0);
    if (!vista.length) pintarInfo(-1);
    if (registrar && log) log(`medios filtro tipo=${filtro.tipo} origen=${filtro.origen} fecha=${filtro.fecha} texto=${filtro.texto ? 'sí' : 'no'} → ${vista.length}`);
  }
  // sin WebGL: rejilla DOM con las mismas miniaturas
  function pintarRejilla() {
    const r = $('med-rejilla'); r.hidden = !vista.length; r.textContent = '';
    vista.forEach((m, i) => {
      const b = h('button', 'med-cel'); b.type = 'button';
      if (m.mini) { const im = h('img'); im.src = m.mini; im.alt = ''; b.appendChild(im); } else b.appendChild(h('span', 'med-cel-t', TIPOS[m.tipo]?.etq));
      b.appendChild(h('b', null, m.titulo));
      b.addEventListener('click', () => abrirVisor(i));
      r.appendChild(b);
    });
  }
  function pintarInfo(i) {
    const m = vista[i];
    $('med-tit').textContent = m ? m.titulo : '';
    $('med-sub').textContent = m ? subtitulo(m) : '';
    $('med-pos').textContent = m ? `${i + 1} / ${vista.length}` : '';
    $('med-abrir').hidden = !m;
  }

  // ================= visor =================
  async function abrirVisor(i) {
    if (i < 0 || i >= vista.length) return;
    idxVisor = i;
    const m = vista[i];
    vis.hidden = false;
    $('mvis-t').textContent = m.titulo;
    $('mvis-sub').textContent = subtitulo(m);
    $('mvis-pos').textContent = `${i + 1} / ${vista.length}`;
    $('mvis-ant').disabled = i === 0; $('mvis-sig').disabled = i === vista.length - 1;
    const c = $('mvis-c'); c.textContent = ''; c.dataset.tipo = m.tipo;
    c.appendChild(h('div', 'mvis-carga', 'Cargando…'));
    g3d?.centrar(i, true); g3d?.activa(false);
    $('mvis-x').focus({preventScroll: true});
    let r = null, err = '';
    try { r = await obtener(m.medio_id); } catch (e) { err = errorLegible(e); }
    if (idxVisor !== i || vis.hidden) return;
    c.textContent = '';
    const url = r?.url;
    if (url && (m.tipo === 'video' || String(r.mime || '').startsWith('video/'))) {
      const v = h('video'); v.controls = true; v.preload = 'metadata'; v.playsInline = true;
      // WebKitGTK no reproduce video desde jarvis-medio:// (GStreamer): el puente lo sirve por loopback (holo.rs, medio_video_url)
      let src = url;
      try { src = await window.__TAURI__.core.invoke('medio_video_url', {medioId: m.medio_id}); } catch (e) { log && log(`visor video sin loopback: ${e}`); }
      if (idxVisor !== i || vis.hidden) return;
      v.src = src;
      if (m.mini) v.poster = m.mini;
      v.setAttribute('aria-label', m.titulo);
      v.addEventListener('error', () => {
        log && log(`visor video error ${m.medio_id} ${v.error?.code ?? ''}`);
        if (v.isConnected) v.replaceWith(h('div', 'mvis-carga', 'No pude reproducir este video aquí.'));
      });
      v.addEventListener('loadedmetadata', () => { log && log(`visor video listo ${m.medio_id} ${Math.round(v.duration || 0)} s`); });
      c.appendChild(v);
    } else if (url) {
      const im = h('img'); im.src = url; im.alt = m.titulo; im.decoding = 'async';
      im.addEventListener('load', () => log && log(`visor imagen ${m.medio_id} ${im.naturalWidth}x${im.naturalHeight}`));
      im.addEventListener('error', () => { im.replaceWith(h('div', 'mvis-carga', 'No pude cargar la imagen.')); });
      c.appendChild(im);
    } else {
      // web o sin archivo: la miniatura (si hay) + la explicación; la app no navega a la web
      const t = h('div', 'mvis-web');
      if (m.mini) { const im = h('img'); im.src = m.mini; im.alt = ''; t.appendChild(im); }
      const u = r?.medio?.url || m.url;
      if (u) {
        t.append(h('b', null, dominio(u) || 'Página web'), h('code', null, u));
        const cp = h('button', 'mini', 'Copiar enlace'); cp.type = 'button';
        cp.addEventListener('click', async () => { await copiarTexto(u); cp.textContent = 'Copiado'; });
        t.appendChild(cp);
        t.appendChild(h('small', null, 'Jarvis no abre páginas dentro de la app: copia el enlace para verlo en tu navegador.'));
      } else {
        t.appendChild(h('b', null, 'No puedo mostrar el original'));
        t.appendChild(h('small', null, err || (r?.motivo ? `Motivo: ${MOTIVOS[r.motivo] || r.motivo}.` : 'El archivo no está disponible.')));
      }
      c.appendChild(t);
    }
    log && log(`visor ${m.medio_id} tipo=${m.tipo} url=${url ? 'sí' : 'no'}${r?.motivo ? ' motivo=' + r.motivo : ''}`);
  }
  function cerrarVisor(volverFoco = true) {
    if (vis.hidden) return;
    const v = vis.querySelector('video'); if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    vis.hidden = true; idxVisor = -1;
    if (document.fullscreenElement) document.exitFullscreen?.();
    if (!panel.hidden) { g3d?.activa(true); if (volverFoco) $('med-abrir').focus({preventScroll: true}); }
    log && log('visor cerrar');
  }

  // ================= teclado =================
  function enfocables(raiz) { return [...raiz.querySelectorAll('button, input, select, video, [tabindex]')].filter((x) => !x.disabled && x.offsetParent !== null); }
  function trampa(e, raiz) {
    if (e.key !== 'Tab') return;
    const f = enfocables(raiz), i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
  }
  document.addEventListener('keydown', (e) => {
    if (!vis.hidden) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrarVisor(); return; }
      const enVideo = document.activeElement?.tagName === 'VIDEO';
      if (!enVideo && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); abrirVisor(idxVisor + (e.key === 'ArrowRight' ? 1 : -1)); return; }
      if (e.key === 'f' || e.key === 'F') { e.preventDefault(); pantallaCompleta(); return; }
      trampa(e, vis); return;
    }
    if (panel.hidden) return;
    const enCampo = ['INPUT', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (document.activeElement === $('med-q') && $('med-q').value) { $('med-q').value = ''; filtro.texto = ''; aplicar(); return; }
      cerrar(); return;
    }
    if (e.key === '/' && !enCampo) { e.preventDefault(); $('med-q').focus(); return; }
    if (e.key === 'Enter' && document.activeElement === $('med-q') && vista.length) { e.preventDefault(); abrirVisor(g3d?.centro() ?? 0); return; }
    if (!enCampo || (document.activeElement === $('med-q') && ['ArrowLeft', 'ArrowRight'].includes(e.key) && !$('med-q').value)) {
      const n = indicePorTecla(g3d?.centro() ?? 0, vista.length, e.key);
      if (n != null) { e.preventDefault(); g3d?.centrar(n); return; }
      if ((e.key === 'Enter' || e.key === ' ') && vista.length && !['BUTTON'].includes(document.activeElement?.tagName)) { e.preventDefault(); abrirVisor(g3d?.centro() ?? 0); return; }
    }
    trampa(e, panel);
  }, true);
  function pantallaCompleta() {
    const el = vis;
    if (document.fullscreenElement) document.exitFullscreen?.(); else el.requestFullscreen?.().catch(() => {});
  }

  // ================= controles =================
  btn.addEventListener('click', () => { if (panel.hidden) abrir(); else cerrar(); });
  $('pmed-x').addEventListener('click', cerrar);
  $('med-todos').addEventListener('click', () => { ids = null; panel.dataset.modo = 'todo'; listar(); });
  $('med-fecha').addEventListener('change', (e) => { filtro.fecha = e.target.value; aplicar(); });
  $('med-origen').addEventListener('change', (e) => { filtro.origen = e.target.value; aplicar(); });
  let tQ = 0;
  $('med-q').addEventListener('input', (e) => { clearTimeout(tQ); tQ = setTimeout(() => { filtro.texto = e.target.value; aplicar(); }, 180); });
  $('med-abrir').addEventListener('click', () => abrirVisor(g3d?.centro() ?? 0));
  $('med-ant').addEventListener('click', () => g3d?.centrar((g3d?.centro() ?? 0) - 1));
  $('med-sig').addEventListener('click', () => g3d?.centrar((g3d?.centro() ?? 0) + 1));
  $('mvis-x').addEventListener('click', () => cerrarVisor());
  $('mvis-ant').addEventListener('click', () => abrirVisor(idxVisor - 1));
  $('mvis-sig').addEventListener('click', () => abrirVisor(idxVisor + 1));
  $('mvis-full').addEventListener('click', pantallaCompleta);
  const sf = $('med-fecha'); for (const [k, v] of Object.entries(FECHAS)) sf.appendChild(new Option(v, k));

  // ================= bus =================
  function evento(n, d) {
    if (n === 'medios.mostrar') {
      const lista = [...new Set(d.medio_ids || [])];
      if (!lista.length) return;
      abrir({mostrar: lista, disposicion: d.disposicion || 'galeria', titulo: d.titulo || ''});
    } else if (n === 'medios.ocultar') { log && log('medios.ocultar'); cerrar(); }
    else if (n === 'medios.nuevo') {
      soportado = true;
      if (!panel.hidden && !ids) { clearTimeout(evento.t); evento.t = setTimeout(listar, 500); }
    }
  }
  function conexion(c) {
    conectado = c;
    if (!c) { cache.clear(); return; }
    if (!panel.hidden) listar();
  }

  /** Acción de la pantalla flotante (holo_principal → «holo-accion»): ver un medio en grande. */
  function verMedio(id) { abrir({mostrar: [id], disposicion: 'uno'}); }
  /** Abre la galería con esos medios (p. ej. los de una sesión del grafo) y, con `inicio`, ampliado en ese. */
  function verMedios(lista, inicio = null) { abrir({mostrar: [...new Set(lista)], disposicion: inicio ? 'uno' : 'galeria', inicio}); }

  // ================= pruebas (JARVIS_UI_AUTOTEST «!med:<acción>[:arg]») =================
  // abrir, cerrar, cargado[:n], tipo:t, origen:o, fecha:f, buscar:<t>, sig, ant, centro:i, ampliar, visor, video, cerrarvisor,
  // aviso (sin backend), tecla:<key>, mostrando:n, texturas[:n]
  function pasoPrueba(accion, arg) {
    const tecla = (k) => document.dispatchEvent(new KeyboardEvent('keydown', {key: k, bubbles: true}));
    switch (accion) {
      case 'abrir': abrir(); return 600;
      case 'cerrar': cerrar(); return 300;
      case 'cargado': if (cargando || soportado === null) return -1; if (arg && vista.length !== Number(arg)) return -1; log && log(`prueba medios cargado ${vista.length}`); return 300;
      case 'tipo': filtro.tipo = arg; aplicar(); return 600;
      case 'origen': filtro.origen = arg; $('med-origen').value = arg; aplicar(); return 600;
      case 'fecha': filtro.fecha = arg; $('med-fecha').value = arg; aplicar(); return 600;
      case 'buscar': $('med-q').value = arg; filtro.texto = arg; aplicar(); return 600;
      case 'vaciar': $('med-q').value = ''; Object.assign(filtro, {tipo: 'todo', origen: 'todo', fecha: 'todo', texto: ''}); $('med-origen').value = 'todo'; $('med-fecha').value = 'todo'; aplicar(); return 500;
      case 'sig': tecla('ArrowRight'); return 700;
      case 'ant': tecla('ArrowLeft'); return 700;
      case 'centro': g3d?.centrar(Number(arg)); return 700;
      case 'ampliar': if (document.activeElement?.tagName === 'BUTTON') abrirVisor(g3d?.centro() ?? 0); else tecla('Enter'); return 600;   // en un botón, Intro es su clic nativo
      case 'tecla': tecla(arg); return 400;
      case 'visor': { if (vis.hidden || vis.querySelector('.mvis-carga')) return -1; const im = vis.querySelector('img'); if (im && !im.complete) return -1; log && log(`prueba visor listo ${vista[idxVisor]?.medio_id}`); return 300; }
      case 'video': { const v = vis.querySelector('video'); if (!v) return -1; pasoPrueba.tv = (pasoPrueba.tv || 0) + 1;
        if (v.readyState < 1 && pasoPrueba.tv < 40) return -1;   // hasta ~10 s para leer los metadatos (también por el blob)
        pasoPrueba.tv = 0;
        log && log(`prueba video readyState=${v.readyState} error=${v.error?.code ?? 'no'} controles=${v.controls}`); return 300; }
      case 'cerrarvisor': cerrarVisor(); return 400;
      case 'mostrando': if (panel.hidden || panel.dataset.modo !== 'mostrar' || vista.length !== Number(arg)) return -1; log && log(`prueba medios mostrando ${vista.length}`); return 300;
      case 'aviso': if ($('med-vacio').hidden || $('med-vacio').dataset.k !== 'sin-backend') return -1; log && log('prueba medios aviso sin backend'); return 300;
      case 'texturas': if (!g3d || g3d.cargadas() < Number(arg || 1)) return -1; log && log(`prueba medios texturas ${g3d.cargadas()}`); return 300;
      case 'oculto': if (!panel.hidden) return -1; log && log('prueba medios oculto'); return 300;
      default: log && log(`prueba medios: acción desconocida ${accion}`); return 0;
    }
  }

  return {
    evento, conexion, abrir, cerrar, verMedio, verMedios,
    /** Tira de miniaturas reutilizable (detalle de una sesión del grafo, bloque `{"tipo":"medios","medio_ids":[…]}`). */
    tira: (contenedor, medio_ids, opciones = {}) => pintarTiraMedios({contenedor, medio_ids, cmd, abrirGaleria: verMedios, log, ...opciones}),
    abierto: () => !panel.hidden || !vis.hidden,
    prueba: prueba ? pasoPrueba : null,
  };
}

/**
 * Tira de miniaturas a partir de `medio_ids` (p. ej. el bloque `{"tipo":"medios","medio_ids":[…]}` de `memoria.nodo` en v1.15).
 * Pide `medios.obtener` de cada uno (como mucho `max`), pinta botones con la miniatura (o un icono por tipo si no hay) y el título, y al
 * hacer clic abre la galería con todos esos medios, ampliada en el elegido. Devuelve el elemento de la tira.
 * @param o.contenedor  dónde se añade la tira
 * @param o.cmd         comando al bus (enviar_cmd)
 * @param o.abrirGaleria (ids, inicio) → abre la galería (en app.js: medios.verMedios)
 */
export function pintarTiraMedios({contenedor, medio_ids, cmd, abrirGaleria, max = 12, log}) {
  const ids = [...new Set((medio_ids || []).filter((x) => typeof x === 'string'))];
  const tira = h('div', 'med-tira'); tira.setAttribute('role', 'list');
  if (!ids.length) return tira;
  for (const id of ids.slice(0, max)) {
    const b = h('button', 'med-tira-i'); b.type = 'button'; b.setAttribute('role', 'listitem'); b.dataset.id = id;
    b.appendChild(h('span', 'med-tira-ico', '…'));
    b.addEventListener('click', () => abrirGaleria(ids, id));
    tira.appendChild(b);
    cmd('medios.obtener', {medio_id: id}).then((r) => {
      const m = r.medio || {};
      b.textContent = ''; b.dataset.tipo = m.tipo || '';
      if (m.mini) { const im = h('img'); im.src = m.mini; im.alt = ''; im.loading = 'lazy'; b.appendChild(im); }
      else b.appendChild(h('span', 'med-tira-ico', (TIPOS[m.tipo]?.etq || 'Medio').toUpperCase()));
      b.appendChild(h('span', 'med-tira-t', m.titulo || '')); b.title = [m.titulo, subtitulo(m)].filter(Boolean).join(' · ');
    }).catch((e) => { b.disabled = true; b.textContent = ''; b.appendChild(h('span', 'med-tira-ico', 'NO DISPONIBLE')); log && log(`tira medios ${id} error ${codigo(e)}`); });
  }
  if (ids.length > max) { const mas = h('button', 'med-tira-mas', `+${ids.length - max}`); mas.type = 'button'; mas.addEventListener('click', () => abrirGaleria(ids, null)); tira.appendChild(mas); }
  contenedor.appendChild(tira);
  return tira;
}
