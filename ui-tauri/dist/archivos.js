// v1.7 — Eliminar archivos solo con confirmación (contrato app-v1 §v1.7).
// · Al llegar `archivos.eliminar.solicitud` aparece en la conversación una tarjeta roja/ámbar con el motivo, la lista de
//   archivos y carpetas (ruta, tipo, tamaño legible, nº de elementos), el aviso «Se moverán a la Papelera (puedes
//   recuperarlos)» y la cuenta atrás. NADA se mueve hasta un clic real en «Mover a la Papelera» (o Enter/Espacio con el foco
//   puesto en ese botón): los clics sintéticos (`isTrusted:false`) se ignoran, el botón tarda 1,2 s en armarse y nunca recibe
//   el foco automáticamente (mismo patrón que la delegación, deleg.js). Cancelar → `aprobado:false`.
// · `archivos.eliminar.responder` → `{eliminados, fallidos}`; el evento `archivos.eliminar.fin` trae lo mismo. Con el primero
//   que llegue se pinta la tarjeta de resultado (eliminados / fallidos con motivo legible); el otro no la duplica.
// Todo el texto del backend entra con textContent; nunca como HTML.
import {mmss} from './deleg.js';

const ARMADO_MS = 1200;          // el botón «Mover a la Papelera» no responde hasta pasado este tiempo
const AVISO_CADUCA_S = 60;       // la cuenta atrás se pone en ámbar
const MAX_VISIBLES = 8;          // filas visibles antes de «Ver los N restantes»

/** Tamaño legible en unidades SI como Archivos de GNOME: 0 B, 812 B, 4,2 kB, 13 MB, 1,5 GB. */
export function tamLegible(b) {
  const n = Number(b);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return `${Math.round(n)} B`;
  const u = ['kB', 'MB', 'GB', 'TB'];
  let x = n, i = -1;
  do { x /= 1000; i++; } while (x >= 999.5 && i < u.length - 1);
  const dec = x < 10 ? 1 : 0;
  return `${x.toLocaleString('es', {minimumFractionDigits: 0, maximumFractionDigits: dec})} ${u[i]}`;
}
/** «1 elemento», «37 elementos», «1.204 elementos». */
export function elementos(n) {
  const k = Math.max(0, Math.floor(Number(n) || 0));
  return `${k.toLocaleString('es')} elemento${k === 1 ? '' : 's'}`;
}
/** Resumen del total: «3 elementos · 2 archivos y 1 carpeta · 48 MB». */
export function resumenLista(archivos) {
  const nA = archivos.filter((a) => a.tipo !== 'carpeta').length, nC = archivos.length - nA;
  const partes = [];
  if (nA) partes.push(`${nA} archivo${nA === 1 ? '' : 's'}`);
  if (nC) partes.push(`${nC} carpeta${nC === 1 ? '' : 's'}`);
  const total = archivos.reduce((s, a) => s + (Number(a.tam_bytes) || 0), 0);
  return `${partes.join(' y ')} · ${tamLegible(total)} en total`;
}
const MOTIVOS_FALLO = {
  sensible: 'ruta protegida: Jarvis nunca la toca', ruta_sensible: 'ruta protegida: Jarvis nunca la toca', protegida: 'ruta protegida: Jarvis nunca la toca',
  fuera_de_casa: 'está fuera de tu carpeta personal', fuera_de_home: 'está fuera de tu carpeta personal', fuera: 'está fuera de tu carpeta personal',
  no_existe: 'ya no existe', inexistente: 'ya no existe', permiso: 'sin permiso para moverla', sin_permiso: 'sin permiso para moverla',
  papelera_no_disponible: 'la Papelera no está disponible en esa unidad', gio_error: 'la Papelera devolvió un error', error: 'error al moverla a la Papelera',
  tiempo_agotado: 'se agotó el tiempo', cancelado: 'cancelado',
};
export const motivoFallo = (m) => MOTIVOS_FALLO[String(m || '').toLowerCase()] || (m ? String(m).replace(/_/g, ' ') : 'sin detalle');
/** Último componente de una ruta (para la fila) y el directorio que la contiene. */
export function partirRuta(r) {
  const s = String(r || '').replace(/\/+$/, '');
  const i = s.lastIndexOf('/');
  return i < 0 ? {dir: '', nombre: s} : {dir: s.slice(0, i + 1), nombre: s.slice(i + 1)};
}

const ICO = {
  papelera: '<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9M6.6 7v4.5M9.4 7v4.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  archivo: '<path d="M4 1.8h5.2L12.5 5v9.2H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9 2v3.3h3.3" fill="none" stroke="currentColor" stroke-width="1.2"/>',
  carpeta: '<path d="M1.8 4h4.4l1.5 1.6h6.5v7.6H1.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  recuperar: '<path d="M3 6.5A5.2 5.2 0 1 1 3.4 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M2.6 3v3.6h3.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

export function iniciarArchivos({cmd, errorLegible, agregar, logEl, log, prueba}) {
  const tarjetas = new Map();     // solicitud_id → tarjeta
  let n = 0, conectado = false;

  function crearTarjeta(sol) {
    if (tarjetas.has(sol.solicitud_id)) return;
    const k = ++n;
    const c = {sol, id: sol.solicitud_id, k, estado: 'pendiente', armado: performance.now() + ARMADO_MS, msg: '', msgTipo: '', res: null};
    const el = c.el = h('article', 'acard');
    el.setAttribute('aria-labelledby', `ac${k}-t`);
    el.setAttribute('aria-describedby', `ac${k}-av`);
    const nEl = sol.archivos.length;
    el.innerHTML = `
      <header class="dc-h">${svg('papelera')}<span class="dc-k">ELIMINAR · CONFIRMACIÓN</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" id="ac${k}-t" tabindex="-1"></h3>
      <p class="ac-mot"></p>
      <p class="ac-av" id="ac${k}-av">${svg('recuperar')}<span><b>Se moverán a la Papelera (puedes recuperarlos).</b> No se borra nada definitivamente y nada se mueve hasta que pulses el botón.</span></p>
      <p class="dc-sello" role="status" hidden></p>
      <section class="dc-sec"><div class="dc-sh"><span>QUÉ SE MUEVE</span><small class="ac-tot"></small></div>
        <ul class="ac-lista" aria-label="Archivos y carpetas que se moverán a la Papelera"></ul></section>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec ac-no">Cancelar</button><button type="button" class="btn ac-si">${svg('papelera')}<span>Mover a la Papelera</span></button></div>`;
    const q = (s) => el.querySelector(s);
    q('.dc-t').textContent = nEl === 1 ? `Jarvis quiere mover 1 ${sol.archivos[0].tipo === 'carpeta' ? 'carpeta' : 'archivo'} a la Papelera`
      : `Jarvis quiere mover ${nEl} elementos a la Papelera`;
    const mot = q('.ac-mot');
    if (sol.motivo.trim()) { mot.appendChild(h('span', 'ac-mk', 'MOTIVO')); mot.appendChild(document.createTextNode(sol.motivo.trim())); } else mot.remove();
    q('.ac-tot').textContent = resumenLista(sol.archivos);
    pintarLista(c, false);
    q('.ac-si').addEventListener('click', (e) => { if (!e.isTrusted) return; confirmar(c); });
    q('.ac-no').addEventListener('click', (e) => { if (!e.isTrusted) return; rechazar(c); });
    tarjetas.set(c.id, c);
    agregar(el);
    pintar(c);
    setTimeout(() => pintar(c), ARMADO_MS + 30);
    requestAnimationFrame(() => { if (el.offsetHeight > logEl.clientHeight * 0.7) logEl.scrollTop = Math.max(0, el.offsetTop - logEl.offsetTop - 12); });
    log && log(`archivos.eliminar.solicitud ${c.id} n=${nEl} caduca_en=${Math.round(restante(c))}s`);
  }
  function fila(a) {
    const li = h('li', 'ac-f');
    li.dataset.t = a.tipo;
    li.innerHTML = `${svg(a.tipo === 'carpeta' ? 'carpeta' : 'archivo')}<span class="ac-r"><b></b><code></code></span><span class="ac-m"><i class="tag"></i><small></small></span>`;
    const {dir, nombre} = partirRuta(a.ruta);
    li.querySelector('b').textContent = nombre + (a.tipo === 'carpeta' ? '/' : '');
    li.querySelector('code').textContent = dir || a.ruta;
    li.querySelector('.ac-r').title = a.ruta;
    li.querySelector('.tag').textContent = a.tipo === 'carpeta' ? 'carpeta' : 'archivo';
    li.querySelector('small').textContent = a.tipo === 'carpeta' && a.n_items != null ? `${tamLegible(a.tam_bytes)} · ${elementos(a.n_items)}` : tamLegible(a.tam_bytes);
    return li;
  }
  function pintarLista(c, todas) {
    const ul = c.el.querySelector('.ac-lista');
    ul.replaceChildren();
    const lista = c.sol.archivos, vis = todas ? lista : lista.slice(0, MAX_VISIBLES);
    for (const a of vis) ul.appendChild(fila(a));
    if (vis.length < lista.length) {
      const li = h('li', 'ac-mas'), b = h('button', 'mini', `Ver los ${lista.length - vis.length} restantes`);
      b.type = 'button';
      b.addEventListener('click', () => { pintarLista(c, true); ul.querySelectorAll('.ac-f')[MAX_VISIBLES]?.scrollIntoView({block: 'nearest'}); });
      li.appendChild(b); ul.appendChild(li);
    }
  }
  const restante = (c) => c.sol.caduca_ts - Date.now() / 1000;
  const SELLOS = {
    confirmada: ['✓ Confirmado — ', 'ok'],
    rechazada: ['Cancelado — no se movió nada.', 'info'],
    caducada: ['Caducada — no se movió nada. Si aún quieres eliminarlos, pídeselo de nuevo a Jarvis.', 'warn'],
    invalida: ['Esta solicitud ya no es válida (caducó o ya se respondió). No se movió nada.', 'warn'],
  };
  function pintar(c) {
    const el = c.el, q = (x) => el.querySelector(x), pend = c.estado === 'pendiente';
    el.dataset.e = c.estado;
    const r = restante(c), reloj = q('.dc-reloj');
    reloj.hidden = !pend && c.estado !== 'enviando';
    reloj.lastChild.textContent = r > 0 ? `caduca en ${mmss(r)}` : 'caducada';
    reloj.classList.toggle('urg', r <= AVISO_CADUCA_S);
    reloj.title = 'La solicitud caduca a las ' + new Date(c.sol.caduca_ts * 1000).toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
    const armado = performance.now() >= c.armado;
    const si = q('.ac-si');
    si.disabled = !pend || !conectado || !armado;
    si.lastChild.textContent = c.estado === 'enviando' ? 'Moviendo…' : 'Mover a la Papelera';
    q('.ac-no').disabled = !pend || !conectado;
    const sello = q('.dc-sello'), se = SELLOS[c.estado];
    sello.hidden = !se;
    if (se) {
      sello.dataset.t = se[1];
      sello.textContent = c.estado !== 'confirmada' ? se[0] : se[0] + (c.res ? textoResultado(c.res) : 'moviendo a la Papelera…');
    }
    q('.dc-acc').hidden = !!se;
    q('.ac-av').hidden = !!se;
    q('.dc-sh span').textContent = pend || c.estado === 'enviando' ? 'QUÉ SE MUEVE' : 'LO QUE PIDIÓ JARVIS';
    const msg = q('.dc-msg');
    msg.textContent = c.msg || (!conectado && pend ? 'Sin conexión con Jarvis.' : '');
    msg.dataset.t = c.msg ? c.msgTipo : 'info';
  }
  function textoResultado(res) {
    const e = res.eliminados.length, f = res.fallidos.length;
    if (!f) return `${e === 1 ? 'se movió 1 elemento' : `se movieron ${e} elementos`} a la Papelera.`;
    if (!e) return 'no se pudo mover nada (ver abajo).';
    return `${e} a la Papelera, ${f} no se pudo${f === 1 ? '' : 'ron'} mover (ver abajo).`;
  }
  function caducar(c) {
    if (c.estado !== 'pendiente') return;
    c.estado = 'caducada'; c.msg = '';
    pintar(c);
    log && log(`archivos.eliminar.solicitud ${c.id} caducada`);
  }
  async function confirmar(c) {
    if (c.estado !== 'pendiente' || !conectado || performance.now() < c.armado) return false;
    if (restante(c) <= 0) { caducar(c); return false; }
    c.estado = 'enviando'; c.msg = ''; pintar(c);
    try {
      const r = await cmd('archivos.eliminar.responder', {solicitud_id: c.sol.solicitud_id, nonce: c.sol.nonce, aprobado: true});
      c.estado = 'confirmada';
      if (r && Array.isArray(r.eliminados)) resultado({solicitud_id: c.id, eliminados: r.eliminados, fallidos: r.fallidos || []});
      pintar(c);
      log && log(`archivos.eliminar.responder ${c.id} aprobado → eliminados=${r?.eliminados?.length ?? '-'} fallidos=${r?.fallidos?.length ?? '-'}`);
      return true;
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'invalido') { c.estado = restante(c) <= 0 ? 'caducada' : 'invalida'; c.msg = ''; }
      else { c.estado = 'pendiente'; c.msg = errorLegible(e); c.msgTipo = 'err'; }
      pintar(c);
      log && log(`archivos.eliminar.responder ${c.id} error ${cod}`);
      return false;
    }
  }
  async function rechazar(c) {
    if (c.estado !== 'pendiente' || !conectado) return;
    c.estado = 'enviando'; pintar(c);
    try { await cmd('archivos.eliminar.responder', {solicitud_id: c.sol.solicitud_id, nonce: c.sol.nonce, aprobado: false}); c.estado = 'rechazada'; }
    catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'invalido') c.estado = restante(c) <= 0 ? 'caducada' : 'invalida';
      else { c.estado = 'pendiente'; c.msg = errorLegible(e); c.msgTipo = 'err'; }
    }
    pintar(c);
    log && log(`archivos.eliminar.responder ${c.id} cancelado → ${c.estado}`);
  }

  // ---------- resultado ----------
  function resultado(f) {
    const c = tarjetas.get(f.solicitud_id);
    if (c?.resEl) return c.resEl;
    if (c) { c.res = f; if (c.estado === 'enviando' || c.estado === 'pendiente') c.estado = 'confirmada'; pintar(c); }
    const e = f.eliminados.length, nf = f.fallidos.length;
    const el = h('article', 'ares');
    el.dataset.r = !nf ? 'ok' : !e ? 'err' : 'mix';
    el.innerHTML = `<header class="dc-h">${svg('papelera')}<span class="dc-k">PAPELERA</span><span class="dr-badge"></span></header>
      <h3 class="dc-t" tabindex="-1"></h3><div class="ar-ok"><b></b><ul></ul></div><div class="ar-mal"><b></b><ul></ul></div>
      <p class="ac-av">${svg('recuperar')}<span>Puedes recuperarlos desde la Papelera de Archivos (clic derecho → Restaurar).</span></p>`;
    const q = (s) => el.querySelector(s);
    q('.dr-badge').textContent = !nf ? '✓ HECHO' : !e ? '✕ SIN CAMBIOS' : '◐ PARCIAL';
    q('.dc-t').textContent = !e ? 'No se movió nada a la Papelera' : e === 1 ? 'Se movió 1 elemento a la Papelera' : `Se movieron ${e} elementos a la Papelera`;
    const tipo = (r) => c?.sol.archivos.find((a) => a.ruta === r)?.tipo;
    if (e) {
      q('.ar-ok b').textContent = 'EN LA PAPELERA';
      for (const r of f.eliminados.slice(0, 50)) { const li = h('li'); li.innerHTML = svg(tipo(r) === 'carpeta' ? 'carpeta' : 'archivo'); li.appendChild(h('code', null, r)); q('.ar-ok ul').appendChild(li); }
      if (e > 50) q('.ar-ok ul').appendChild(h('li', 'mas', `y ${e - 50} más`));
    } else q('.ar-ok').remove();
    if (nf) {
      q('.ar-mal b').textContent = nf === 1 ? 'NO SE PUDO MOVER' : `NO SE PUDIERON MOVER (${nf})`;
      for (const x of f.fallidos.slice(0, 50)) { const li = h('li'); li.innerHTML = svg(tipo(x.ruta) === 'carpeta' ? 'carpeta' : 'archivo'); li.appendChild(h('code', null, x.ruta)); li.appendChild(h('span', null, motivoFallo(x.motivo))); li.lastChild.title = String(x.motivo || ''); q('.ar-mal ul').appendChild(li); }
    } else q('.ar-mal').remove();
    if (!e) q('.ac-av').remove();
    if (c) c.resEl = el;
    agregar(el);
    log && log(`archivos.eliminar.fin ${f.solicitud_id} eliminados=${e} fallidos=${nf}`);
    return el;
  }

  // ---------- cuenta atrás ----------
  setInterval(() => {
    for (const c of tarjetas.values()) {
      if (c.estado !== 'pendiente') continue;
      if (restante(c) <= 0) caducar(c); else pintar(c);
    }
  }, 1000);

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  const ultima = () => [...tarjetas.values()].at(-1);
  function pasoPrueba(accion) {
    const c = ultima();
    switch (accion) {
      case 'solicitud': return c && c.estado === 'pendiente' && performance.now() >= c.armado ? 100 : -1;
      case 'ver': if (!c) return -1; logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, c.el.offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; return 300;
      // equivale al clic del usuario (este camino solo existe con JARVIS_UI_AUTOTEST)
      case 'confirmar': if (!c || c.estado !== 'pendiente' || performance.now() < c.armado) return -1; confirmar(c); return 500;
      case 'cancelar': if (!c) return -1; rechazar(c); return 400;
      case 'caducada': return c && c.estado === 'caducada' ? 100 : -1;
      // un clic sintético (isTrusted:false) NO debe mover nada: la tarjeta sigue pendiente
      case 'sintetico': if (!c) return -1; c.el.querySelector('.ac-si').click(); setTimeout(() => log && log(`archivos clic sintético → ${c.estado}`), 250); return 400;
      case 'fin': return c?.resEl ? 100 : -1;
      case 'resultado': { if (!c?.resEl) return -1; const r = c.resEl; logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, r.offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; return 300; }
      default: return 0;
    }
  }

  return {
    evento(nombre, d) {
      if (nombre === 'archivos.eliminar.solicitud') crearTarjeta(d);
      else if (nombre === 'archivos.eliminar.fin') resultado(d);
    },
    conexion(c) { conectado = c; for (const t of tarjetas.values()) pintar(t); },
    tarjeta: (id) => tarjetas.get(id)?.el || null,   // v1.9: atención inmediata
    prueba: prueba ? pasoPrueba : null,
  };
}
