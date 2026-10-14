// v1.9 — Artefactos (contrato app-v1 §v1.9 A): páginas, documentos, tablas y diagramas que genera Jarvis (o una delegación a
// Claude Code) en ~/Documentos/Jarvis/Artefactos/….
// · `artefacto.listo` → tarjeta en la conversación: tipo, título, origen («Jarvis» / «Claude Code»), tamaño, ruta, una vista
//   previa y «Ver en grande», «Abrir carpeta» (copia la ruta de la carpeta) y «Copiar» (el contenido).
// · Visor grande (modal): HTML en un <iframe sandbox="allow-scripts"> SIN allow-same-origin (origen opaco: no ve la app, ni
//   Tauri, ni cookies), cargado por srcdoc con una CSP que bloquea toda la red (solo inline y data:); Markdown con md.js (DOM
//   seguro). Las navegaciones del iframe fuera de la app las corta además el núcleo (guardia de navegación en main.rs).
// · Cabecera «Artefactos» → panel con `artefacto.listar` (filtro por título) y el visor al pulsar uno.
// El contenido se pide con `artefacto.leer {artefacto_id}` (≤ 2 MB) y se guarda en memoria mientras la app está abierta.
import {renderMarkdown, copiarTexto} from './md.js';
import {tamLegible} from './archivos.js';
import {fechaLegible} from './deleg.js';

/** CSP del visor: nada de red (ni fetch/XHR/WebSocket, ni recursos externos, ni formularios); solo scripts/estilos inline y data:. */
export const CSP_ARTEFACTO = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; " +
  "media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; " +
  "form-action 'none'; base-uri 'none'; manifest-src 'none'";
/** Atributo sandbox del iframe: scripts sí; mismo origen, formularios, ventanas emergentes y navegación de la app, no. */
export const SANDBOX = 'allow-scripts';

/** Prepara el HTML de un artefacto para el srcdoc: la CSP va SIEMPRE como primer elemento del documento (antes de cualquier
 *  contenido, aunque el artefacto traiga comentarios o un <head> raro); se quitan <meta http-equiv=refresh> y <base>. */
export function prepararHtml(html) {
  let s = String(html ?? '');
  s = s.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi, '');
  s = s.replace(/<base\b[^>]*>/gi, '');
  s = s.replace(/^﻿?\s*<!doctype[^>]*>/i, '');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${CSP_ARTEFACTO}"><meta charset="utf-8">` + s;
}
export const TIPOS = {
  pagina: {etq: 'Página', ico: '<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 5.5h12" stroke="currentColor" stroke-width="1.3"/><circle cx="4" cy="4" r=".6" fill="currentColor"/><circle cx="5.8" cy="4" r=".6" fill="currentColor"/>'},
  documento: {etq: 'Documento', ico: '<path d="M4 1.8h5.2L12.5 5v9.2H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6 8h4.5M6 10.5h4.5M6 5.5h2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>'},
  tabla: {etq: 'Tabla', ico: '<rect x="2" y="2.5" width="12" height="11" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 6h12M2 9.5h12M6.5 2.5v11" stroke="currentColor" stroke-width="1.1"/>'},
  diagrama: {etq: 'Diagrama', ico: '<rect x="1.8" y="2" width="4.6" height="3.4" rx=".8" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="9.6" y="10.6" width="4.6" height="3.4" rx=".8" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="9.6" y="2" width="4.6" height="3.4" rx=".8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6.4 3.7h3.2M12 5.4v5.2" stroke="currentColor" stroke-width="1.2"/>'},
};
export const etiquetaTipo = (t) => TIPOS[t]?.etq || 'Artefacto';
export const etiquetaOrigen = (o) => (o === 'delegacion' ? 'Claude Code' : 'Jarvis');
/** Carpeta del artefacto (lo que copia «Abrir carpeta»). */
export function carpetaDe(ruta) { const s = String(ruta || ''); const i = s.lastIndexOf('/'); return i > 0 ? s.slice(0, i) : s; }
/** Ruta corta para la tarjeta: «~/Documentos/…/20261013-1530-informe/index.html» (la completa va en el title). */
export function rutaVisible(ruta, max = 64) {
  const s = String(ruta || '');
  if (s.length <= max) return s;
  const p = s.split('/'), fin = p.slice(-2).join('/'), ini = p.slice(0, 2).join('/');
  return `${ini}/…/${fin}`.length < s.length ? `${ini}/…/${fin}` : s;
}
/** Fecha del artefacto: `creado_ts` o el prefijo `AAAAMMDD-HHMM` del id (hora local); null si no hay. */
export function fechaDe(a) {
  if (Number(a?.creado_ts) > 0) return new Date(a.creado_ts * 1000);
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(String(a?.artefacto_id || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return isNaN(d) ? null : d;
}
/** «Página · Claude Code · hoy 15:30 · 12 kB». */
export function metaArtefacto(a) {
  const f = fechaDe(a);
  return [etiquetaTipo(a.tipo), etiquetaOrigen(a.origen), f ? fechaLegible(f.getTime() / 1000) : '', tamLegible(a.bytes)].filter(Boolean).join(' · ');
}

const ICO = {
  grande: '<path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  carpeta: '<path d="M1.8 4h4.4l1.5 1.6h6.5v7.6H1.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  copiar: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10.5H2.5v-8h8V3" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  codigo: '<path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  escudo: '<path d="M8 1.8l5 2v4c0 3-2.2 5.3-5 6.4-2.8-1.1-5-3.4-5-6.4v-4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M5.8 8.2l1.6 1.6 3-3.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k] || TIPOS[k]?.ico || TIPOS.documento.ico}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
function marco(contenido, clase) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', SANDBOX);
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.setAttribute('loading', 'lazy');
  f.className = clase;
  if (clase === 'af-mini') f.setAttribute('scrolling', 'no');   // miniatura: sin barras
  f.title = 'Artefacto (aislado: sin acceso a la red ni a la app)';
  f.srcdoc = prepararHtml(contenido);
  return f;
}
async function botonCopiar(b, texto, ok = 'Copiado ✓') {
  const lbl = b.querySelector('span'), antes = lbl.textContent;
  const r = await copiarTexto(texto);
  lbl.textContent = r ? ok : 'No se pudo copiar';
  setTimeout(() => { lbl.textContent = antes; }, 1800);
}

export function iniciarArtefactos({cmd, errorLegible, agregar, logEl, log, prueba}) {
  const $ = (id) => document.getElementById(id);
  const artefactos = new Map();   // id → metadatos
  const contenidos = new Map();   // id → texto (o promesa)
  const tarjetas = new Map();     // id → elemento
  let enVisor = null, focoAntes = null, focoPanel = null, ultimaLista = null;

  function leer(id) {
    if (!contenidos.has(id)) {
      const p = cmd('artefacto.leer', {artefacto_id: id}).then((r) => { contenidos.set(id, r.contenido); return r.contenido; })
        .catch((e) => { contenidos.delete(id); throw e; });
      contenidos.set(id, p);
    }
    return Promise.resolve(contenidos.get(id));
  }
  const errorLectura = (e) => (String(e).split(':')[0].trim() === 'desconocido' ? 'Esta versión de Jarvis aún no puede abrir artefactos.' : 'No pude abrir el artefacto: ' + errorLegible(e));

  // ---------- tarjeta en la conversación ----------
  function crearTarjeta(a) {
    artefactos.set(a.artefacto_id, a);
    if (tarjetas.has(a.artefacto_id)) return;
    const el = h('article', 'afcard');
    el.dataset.f = a.formato; el.dataset.o = a.origen;
    el.innerHTML = `<header class="dc-h">${svg(a.tipo)}<span class="dc-k"></span><span class="af-orig"></span></header>
      <h3 class="dc-t" tabindex="-1"></h3>
      <button type="button" class="af-prev" aria-label="Ver en grande"><span class="af-cargando">Cargando…</span></button>
      <p class="af-meta"><code class="af-ruta"></code><span class="af-tam"></span></p>
      <div class="af-acc"><button type="button" class="mini prim af-ver">${svg('grande')}<span>Ver en grande</span></button>
        <button type="button" class="mini af-dir" title="Copia la ruta de la carpeta para abrirla en Archivos">${svg('carpeta')}<span>Abrir carpeta</span></button>
        <button type="button" class="mini af-cp" title="Copia el contenido del artefacto">${svg('copiar')}<span>Copiar</span></button></div>`;
    const q = (s) => el.querySelector(s);
    q('.dc-k').textContent = `ARTEFACTO · ${etiquetaTipo(a.tipo).toUpperCase()}`;
    q('.af-orig').textContent = etiquetaOrigen(a.origen);
    q('.af-orig').title = a.origen === 'delegacion' ? 'Lo generó Claude Code en una delegación de desarrollo' : 'Lo generó Jarvis';
    q('.dc-t').textContent = a.titulo;
    q('.af-ruta').textContent = rutaVisible(a.ruta); q('.af-ruta').title = a.ruta;
    q('.af-tam').textContent = tamLegible(a.bytes);
    q('.af-ver').addEventListener('click', () => abrirVisor(a.artefacto_id));
    q('.af-prev').addEventListener('click', () => abrirVisor(a.artefacto_id));
    q('.af-dir').addEventListener('click', () => botonCopiar(q('.af-dir'), carpetaDe(a.ruta), 'Ruta copiada ✓'));
    q('.af-cp').addEventListener('click', async () => { try { botonCopiar(q('.af-cp'), await leer(a.artefacto_id)); } catch (e) { q('.af-cp span').textContent = 'No disponible'; } });
    tarjetas.set(a.artefacto_id, el);
    agregar(el);
    vistaPrevia(a, q('.af-prev'));
    log && log(`artefacto.listo ${a.artefacto_id} ${a.formato} ${a.origen} ${a.bytes} B`);
  }
  async function vistaPrevia(a, caja) {
    try {
      const t = await leer(a.artefacto_id);
      caja.replaceChildren();
      if (a.formato === 'html') caja.appendChild(marco(t, 'af-mini'));
      else { const d = h('div', 'af-md md'); d.appendChild(renderMarkdown(t.slice(0, 4000))); caja.appendChild(d); }
      caja.appendChild(h('span', 'af-lupa', 'Ver en grande'));
    } catch (e) { caja.replaceChildren(h('span', 'af-cargando err', errorLectura(e))); }
  }

  // ---------- visor ----------
  const visor = $('visor'), velo = $('vvelo');
  async function abrirVisor(id) {
    const a = artefactos.get(id); if (!a) return;
    if (visor.hidden) focoAntes = document.activeElement;
    enVisor = a;
    $('vi-t').textContent = a.titulo;
    $('vi-meta').textContent = metaArtefacto(a);
    $('vi-ruta').textContent = a.ruta; $('vi-ruta').title = a.ruta;
    $('vi-cod').hidden = a.formato !== 'html'; $('vi-cod').setAttribute('aria-pressed', 'false');
    $('vi-cod').lastChild.textContent = 'Código';
    $('vi-segura').hidden = a.formato !== 'html';
    const c = $('vi-c'); c.dataset.f = a.formato; c.replaceChildren(h('p', 'af-cargando', 'Cargando…'));
    visor.hidden = false; velo.hidden = false;
    $('vi-x').focus();
    try { pintarVisor(await leer(id), false); }
    catch (e) { if (enVisor === a) c.replaceChildren(h('p', 'af-cargando err', errorLectura(e))); }
    log && log(`visor ${id}`);
  }
  function pintarVisor(t, codigo) {
    const c = $('vi-c'), a = enVisor; if (!a) return;
    c.scrollTop = 0;
    if (codigo) { const pre = h('pre', 'vi-fuente'); pre.textContent = t; pre.tabIndex = 0; c.replaceChildren(pre); }
    else if (a.formato === 'html') c.replaceChildren(marco(t, 'vi-marco'));
    else { const d = h('div', 'md vi-md'); d.appendChild(renderMarkdown(t)); c.replaceChildren(d); }
  }
  function cerrarVisor() {
    if (visor.hidden) return false;
    visor.hidden = true; velo.hidden = !$('parts').hidden ? false : true;
    $('vi-c').replaceChildren();   // descarga el iframe (para sus scripts)
    enVisor = null;
    (focoAntes && document.contains(focoAntes) ? focoAntes : document.getElementById('txt')).focus();
    return true;
  }
  $('vi-x').addEventListener('click', cerrarVisor);
  $('vi-dir').addEventListener('click', () => enVisor && botonCopiar($('vi-dir'), carpetaDe(enVisor.ruta), 'Ruta copiada ✓'));
  $('vi-cp').addEventListener('click', async () => { if (enVisor) botonCopiar($('vi-cp'), await leer(enVisor.artefacto_id)); });
  $('vi-cod').addEventListener('click', async () => {
    if (!enVisor) return;
    const b = $('vi-cod'), on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on)); b.lastChild.textContent = on ? 'Vista' : 'Código';
    pintarVisor(await leer(enVisor.artefacto_id), on);
  });
  velo.addEventListener('click', () => { if (!visor.hidden) cerrarVisor(); else cerrarPanel(); });
  function trampa(dlg, e, cerrar) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrar(); }
    else if (e.key === 'Tab') {
      const f = [...dlg.querySelectorAll('button, input, iframe, pre[tabindex], [tabindex="0"]')].filter((x) => x.offsetParent && !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  }
  visor.addEventListener('keydown', (e) => trampa(visor, e, cerrarVisor));

  // ---------- panel «Artefactos» ----------
  const panel = $('parts'), btn = $('arts');
  async function listar() {
    const c = $('parts-c');
    if (!ultimaLista) c.replaceChildren(h('p', 'dh-vacio', 'Cargando…'));
    try {
      const r = await cmd('artefacto.listar');
      ultimaLista = r.artefactos;
      for (const a of r.artefactos) artefactos.set(a.artefacto_id, {...artefactos.get(a.artefacto_id), ...a});
      pintarLista();
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      c.replaceChildren(h('p', 'dh-vacio err', cod === 'desconocido' ? 'Esta versión de Jarvis aún no genera artefactos.' : 'No pude cargar los artefactos: ' + errorLegible(e)));
    }
  }
  function pintarLista() {
    const c = $('parts-c'), f = $('parts-f').value.trim().toLowerCase();
    const l = (ultimaLista || []).filter((a) => !f || a.titulo.toLowerCase().includes(f) || etiquetaTipo(a.tipo).toLowerCase().includes(f));
    $('parts-n').textContent = ultimaLista ? `${ultimaLista.length}` : '';
    if (!ultimaLista?.length) {
      const p = h('p', 'dh-vacio');
      p.innerHTML = 'Aún no hay artefactos.<br>Pídele a Jarvis <b>«hazme una página con…»</b>, <b>«un documento sobre…»</b>, una tabla o un diagrama.';
      c.replaceChildren(p); return;
    }
    if (!l.length) { c.replaceChildren(h('p', 'dh-vacio', 'Ningún artefacto coincide con el filtro.')); return; }
    const ol = h('ol', 'pa-lista');
    for (const a of l) {
      const li = h('li'), b = h('button', 'pa-i'); b.type = 'button';
      b.dataset.o = a.origen;
      b.innerHTML = `${svg(a.tipo)}<span class="pa-t"><b></b><small></small></span><span class="pa-o"></span>`;
      b.querySelector('b').textContent = a.titulo;
      b.querySelector('small').textContent = metaArtefacto(a);
      b.querySelector('.pa-o').textContent = etiquetaOrigen(a.origen);
      b.title = a.ruta;
      b.addEventListener('click', () => abrirVisor(a.artefacto_id));
      li.appendChild(b); ol.appendChild(li);
    }
    c.replaceChildren(ol);
  }
  function abrirPanel() {
    if (!panel.hidden) return;
    focoPanel = document.activeElement;
    panel.hidden = false; velo.hidden = false; btn.setAttribute('aria-expanded', 'true');
    $('parts-x').focus();
    listar();
  }
  function cerrarPanel() {
    if (panel.hidden) return false;
    panel.hidden = true; velo.hidden = visor.hidden; btn.setAttribute('aria-expanded', 'false');
    (focoPanel && document.contains(focoPanel) ? focoPanel : btn).focus();
    return true;
  }
  btn.addEventListener('click', () => (panel.hidden ? abrirPanel() : cerrarPanel()));
  $('parts-x').addEventListener('click', cerrarPanel);
  $('parts-act').addEventListener('click', listar);
  $('parts-f').addEventListener('input', pintarLista);
  panel.addEventListener('keydown', (e) => { if (!visor.hidden) return; trampa(panel, e, cerrarPanel); });

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  function pasoPrueba(accion, arg) {
    const ult = [...tarjetas.keys()].at(-1);
    switch (accion) {
      case 'listo': return ult && typeof contenidos.get(ult) === 'string' ? 300 : -1;
      case 'ver': if (!ult) return -1; logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, tarjetas.get(ult).offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; return 300;
      case 'abrir': if (!ult) return -1; abrirVisor(arg && artefactos.has(arg) ? arg : ult); return 1500;
      case 'codigo': $('vi-cod').click(); return 500;
      case 'cerrar': cerrarVisor(); return 300;
      case 'panel': abrirPanel(); return 800;
      case 'cerrarpanel': cerrarPanel(); return 300;
      case 'n': return tarjetas.size >= Number(arg || 1) ? 100 : -1;
      default: return 0;
    }
  }
  /** v1.18: abre un artefacto por id desde otro sitio (el informe de un análisis en Tareas o en el núcleo). Si aún no se conoce, pide
   *  `artefacto.listar` una vez. Devuelve true si lo abrió; false si Jarvis no lo tiene (el visor no se abre). */
  async function ver(id) {
    if (!id) return false;
    if (!artefactos.has(id)) {
      try { const r = await cmd('artefacto.listar'); ultimaLista = r.artefactos; for (const a of r.artefactos) artefactos.set(a.artefacto_id, {...artefactos.get(a.artefacto_id), ...a}); }
      catch (e) { log && log(`artefacto ver ${id}: listar error ${String(e).split(':')[0]}`); return false; }
    }
    if (!artefactos.has(id)) { log && log(`artefacto ver ${id}: no está`); return false; }
    await abrirVisor(id);
    return true;
  }
  return {
    evento(nombre, d) { if (nombre === 'artefacto.listo') crearTarjeta(d); },
    ver,
    visorAbierto: () => !visor.hidden,
    conexion() {},
    tarjeta: (id) => tarjetas.get(id) || null,
    abierto: () => !visor.hidden || !panel.hidden,
    cerrar: () => cerrarVisor() || cerrarPanel(),
    prueba: prueba ? pasoPrueba : null,
  };
}
