// v1.14 — Ejecutar: abrir apps, comandos y levantar proyectos (contrato app-v1 §v1.14). «Todo libre salvo lo peligroso»: el backend
// decide qué es peligroso; la app enseña lo que hace y pide el OK solo cuando hace falta.
// · `ejecutor.solicitud {solicitud_id, nonce, comando, carpeta, motivo, origen, especialista?, caduca_ts?}` → tarjeta «Jarvis quiere
//   ejecutar»: quién lo pide (Jarvis, su agente o el especialista con su color), el comando en monoespaciado (copiable), la carpeta y el
//   motivo humano. Permitir / Rechazar → `ejecutor.responder {solicitud_id, nonce, aprobar}` (solicitud.js: clics sintéticos ignorados).
//   Que cueste aprobar por error: «Rechazar» se lleva el foco al aparecer (Intro = rechazar), «Permitir» tarda 2 s en armarse, es el
//   último botón y nunca recibe el foco solo. Cuenta atrás de 5 min (o `caduca_ts` si llega). Con `atencion.resuelta` la tarjeta se
//   pliega a una línea («Permitiste…», «Rechazaste…», «Caducó…», «Respondida desde otro sitio»).
// · Panel «Procesos» (chip en la cabecera, como «Tareas»): `ejecutor.procesos` al conectar y al abrir; `ejecutor.proceso` en vivo
//   (nombre, carpeta, estado de color, código, URL detectada con «Abrir» → `ejecutor.abrir_url {proceso_id}`), «Detener» →
//   `ejecutor.detener`. Al desplegar uno: consola en vivo (`ejecutor.suscribir` / `ejecutor.desuscribir`, eventos `ejecutor.salida`)
//   con autoseguimiento (se suelta si subes) y tope de 2000 líneas. Cerrar el panel o plegar la consola desuscribe.
// · `ejecutor.accion {tipo, resumen, codigo?}` → una línea compacta en la conversación («▸ Abrí Spotify», «▸ Ejecuté `git status`
//   (código 0)»): transparencia sin ruido.
// v1.17: la misma tarjeta para las acciones peligrosas de la web y del escritorio (`origen: web|escritorio`): icono y texto de la acción
//   («Enviar el formulario en aybarsac.com», «Cerrar la ventana de LibreOffice con cambios»), el destino («Chrome · aybarsac.com ·
//   mail.google.com», «Ventana «Informe.odt» (LibreOffice Writer)»), quién lo pidió (`pedido_por`/especialista) y la captura si llega
//   (`medio_id`, por `medios.obtener`). Las acciones libres de web/escritorio/documento/chrome salen como «▸ …»; los pasos de «usar la
//   computadora» (`paso`/`pasos_max`) se agrupan en UNA línea que se actualiza («▸ Paso 3/25 · clic en «Guardar»», con «ver pasos»).
// Todo el texto del backend entra con textContent (los `…` del resumen se pintan como <code> creando nodos, nunca como HTML).
// Las funciones puras se prueban con `node tests/v114.test.mjs`.
import {copiarTexto} from './md.js';
import {iconoSvg} from './especialistas.js';

export const CADUCA_S = 300;            // contrato: la solicitud caduca a los 5 min (→ rechazada)
export const ARMADO_EJECUTOR_MS = 2000; // «Permitir» no responde hasta pasado este tiempo
export const MAX_LINEAS = 2000;         // tope de la consola en vivo

/** Estado de un proceso → etiqueta y clase de color. */
export const ESTADOS = {
  corriendo: {etq: 'Corriendo', e: 'run'},
  terminado: {etq: 'Terminado', e: 'fin'},
  fallo: {etq: 'Falló', e: 'err'},
  detenido: {etq: 'Detenido', e: 'det'},
};
/** «Corriendo», «Terminó bien», «Terminó con código 2», «Falló (código 1)», «Detenido». */
export function estadoLegible(p) {
  const c = Number.isInteger(p?.codigo) ? p.codigo : null;
  switch (p?.estado) {
    case 'corriendo': return 'Corriendo';
    case 'terminado': return c === null || c === 0 ? 'Terminó bien' : `Terminó con código ${c}`;
    case 'fallo': return c === null ? 'Falló' : `Falló (código ${c})`;
    case 'detenido': return 'Detenido';
    default: return String(p?.estado || '—');
  }
}
/** Quién pide el comando: el especialista (nombre y color), el agente de Jarvis (Hermes) o Jarvis. */
export function quienPide(sol, info) {
  if (sol?.especialista) {
    const x = info?.(sol.especialista) || {};
    return {texto: x.nombre || sol.especialista, sub: 'especialista', color: x.color || null, icono: x.icono || '', esp: true};
  }
  if (sol?.origen === 'hermes') return {texto: 'Jarvis', sub: 'su agente', color: null, icono: '', esp: false};
  return {texto: 'Jarvis', sub: '', color: null, icono: '', esp: false};
}
/** Caducidad efectiva en s UNIX: `caduca_ts` si el backend la manda; si no, 5 min desde que llegó. */
export function caducidad(sol, recibidoS) {
  const c = Number(sol?.caduca_ts);
  return Number.isFinite(c) && c > 0 ? c : recibidoS + CADUCA_S;
}
/** Quita secuencias ANSI (colores de npm/vite/cargo) y caracteres de control salvo el tabulador. */
export function limpiarAnsi(s) {
  return String(s ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b[@-_]/g, '')
    .replace(/\r(?!$)/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}
/** Añade líneas a un búfer con tope: devuelve cuántas se descartaron por el principio. */
export function anadirLineas(buf, nuevas, max = MAX_LINEAS) {
  for (const l of nuevas) buf.push(limpiarAnsi(l));
  const sobra = Math.max(0, buf.length - max);
  if (sobra) buf.splice(0, sobra);
  return sobra;
}
/** «Ejecuté `git status`» → [{t:'Ejecuté '}, {t:'git status', code:true}]. Una comilla sin cerrar se queda como texto. */
export function partirCodigo(s) {
  const out = [], txt = String(s ?? '');
  const re = /`([^`]+)`/g;
  let i = 0, m;
  while ((m = re.exec(txt))) {
    if (m.index > i) out.push({t: txt.slice(i, m.index)});
    out.push({t: m[1], code: true});
    i = m.index + m[0].length;
  }
  if (i < txt.length) out.push({t: txt.slice(i)});
  return out;
}
/** Texto de la línea de una acción: el resumen y, si hay código y el resumen no lo dice, « (código N)». */
export function textoAccion(a) {
  const r = String(a?.resumen ?? '').replace(/\s+/g, ' ').trim() || 'Acción del ejecutor';
  const c = Number.isInteger(a?.codigo) ? a.codigo : null;
  const ya = /c[oó]digo\s*-?\d/i.test(r);
  return {resumen: r, extra: c !== null && !ya ? ` (código ${c})` : '', mal: c !== null && c !== 0};
}
/** «http://localhost:5173/» → «localhost:5173». */
export function hostUrl(u) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(String(u || ''));
  return m ? m[1] : String(u || '');
}
/** Orden del panel: corriendo primero; dentro, los más recientes arriba. */
export function ordenar(lista) {
  return [...lista].sort((a, b) => (b.estado === 'corriendo') - (a.estado === 'corriendo') || (b.t || 0) - (a.t || 0));
}

/** v1.17: ¿es una tarjeta de la web o del escritorio? */
export const esAccionPc = (sol) => sol?.origen === 'web' || sol?.origen === 'escritorio';
/** Icono de la acción según su descripción humana (el backend no manda un tipo de acción). */
export function iconoAccion(texto, origen) {
  const t = String(texto || '').toLowerCase();
  if (/\b(pag|compr|tarjeta|checkout)/.test(t)) return 'pagar';
  if (/\b(borr|elimin|archiv|supr|papelera)/.test(t)) return 'borrar';
  if (/\b(descarg)/.test(t)) return 'descargar';
  if (/\b(cerr|ctrl\+w)/.test(t)) return 'cerrar';
  if (/\b(envi|mand|public|coment|respond|submit|formulario)/.test(t)) return 'enviar';
  if (/\b(acept|permit|cookies|t[eé]rminos)/.test(t)) return 'aceptar';
  if (/\b(ajuste|configur|cuenta)/.test(t)) return 'ajuste';
  return origen === 'escritorio' ? 'ventana' : 'clic';
}
/** Encabezado y título de la tarjeta. */
export function tituloTarjeta(sol) {
  if (sol?.origen === 'web') return {k: 'WEB · NECESITA TU OK', t: 'Jarvis quiere actuar en una web'};
  if (sol?.origen === 'escritorio') return {k: 'ESCRITORIO · NECESITA TU OK', t: 'Jarvis quiere actuar en tu escritorio'};
  return {k: 'EJECUTAR · NECESITA TU OK', t: 'Jarvis quiere ejecutar'};
}
/** Quién la pidió en una tarjeta web/escritorio: el especialista, el agente (`pedido_por: hermes`) o Jarvis. */
export function quienPidePc(sol, info) {
  if (sol?.especialista) return quienPide(sol, info);
  return sol?.pedido_por === 'hermes' ? {texto: 'Jarvis', sub: 'su agente', color: null, icono: '', esp: false} : {texto: 'Jarvis', sub: '', color: null, icono: '', esp: false};
}
/** Motivo por defecto (el esquema admite motivo vacío en web/escritorio). */
export const motivoPc = (sol) => String(sol?.motivo || '').trim() || (sol?.origen === 'web' ? 'Es una acción que no se puede deshacer en la página.' : 'Puede cerrar o cambiar algo en tu escritorio.');
/** Prefijo de una línea de acción libre (title) por tipo. */
export const TITULO_ACCION = {app: 'Jarvis abrió una aplicación', abrir: 'Jarvis abrió un archivo, carpeta o enlace', comando: 'Jarvis ejecutó un comando sin pedir permiso (no era peligroso)',
  web: 'Jarvis actuó en tu Chrome (algo que no necesita tu OK)', chrome: 'Jarvis abrió tu Chrome', escritorio: 'Jarvis actuó en tu escritorio (algo que no necesita tu OK)',
  documento: 'Jarvis leyó el documento que tienes abierto'};
/** ¿Este paso continúa la línea agrupada anterior? (mismo bucle: paso mayor, mismo máximo, < 3 min). */
export function continuaPasos(prev, d, ahoraMs) {
  return !!prev && Number.isInteger(d?.paso) && d.paso > prev.paso && (prev.max ?? null) === (d.pasos_max ?? null) && ahoraMs - prev.t < 180000;
}

const ICO = {
  pagar: '<rect x="1.8" y="3.5" width="12.4" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M1.8 6.5h12.4M4.5 10h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  borrar: '<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  descargar: '<path d="M8 2v8M4.5 7L8 10.5 11.5 7M2.5 13.5h11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  cerrar: '<rect x="1.8" y="2.5" width="12.4" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1.8 5.5h12.4M6 8l4 3.5M10 8l-4 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  enviar: '<path d="M2 8l12-5.5L10 14l-2.3-4.4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M7.7 9.6L14 2.5" stroke="currentColor" stroke-width="1.3"/>',
  aceptar: '<rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.8 8.3l2.2 2.2 4.2-4.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  ajuste: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  ventana: '<rect x="1.8" y="2.5" width="12.4" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1.8 5.5h12.4" stroke="currentColor" stroke-width="1.3"/>',
  clic: '<path d="M5 2.5l7.5 5-3.3.8 1.9 3.6-1.6.8-1.9-3.6L5 11.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  globo: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 8h11.2M8 2.2c-2.2 3-2.2 8.6 0 11.6M8 2.2c2.2 3 2.2 8.6 0 11.6" fill="none" stroke="currentColor" stroke-width="1.1"/>',
  term: '<rect x="1.8" y="2.5" width="12.4" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 6.5l2 1.8-2 1.8M8 10.5h3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  carpeta: '<path d="M1.8 4h4.4l1.5 1.6h6.5v7.6H1.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  aviso: '<path d="M8 1.8l6.5 11.5h-13z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.2v3.4M8 11.4v.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  copiar: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10.5H2.5v-8h8V3" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  play: '<path d="M4.5 3l8 5-8 5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  abrir: '<path d="M9.5 2.5h4v4M13.5 2.5L8 8M12 9.5v3.5a.8.8 0 01-.8.8H3.3a.8.8 0 01-.8-.8V4.8a.8.8 0 01.8-.8h3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  consola: '<path d="M3 5l3 3-3 3M7.5 11.5H13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  flecha: '<path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  abajo: '<path d="M8 3v9M4 8.5l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  ok: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  no: '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const codigo = (e) => String(e).split(':')[0].trim();
/** Pinta «texto con `código`» como nodos (nunca innerHTML). */
function conCodigo(el, s) { for (const p of partirCodigo(s)) el.appendChild(p.code ? h('code', null, p.t) : document.createTextNode(p.t)); return el; }

export function iniciarEjecutor({cmd, errorLegible, solicitudes, agregar, logEl, txt, especialista, log, prueba}) {
  const $ = (id) => document.getElementById(id);
  // ======================================= tarjetas de confirmación =======================================
  const tarjetas = new Map();   // solicitud_id → {c, sol, linea, resp}
  let n = 0;

  /** v1.17: la captura de la tarjeta (un medio registrado: la miniatura o el original que sirve el puente por jarvis-medio://). */
  async function captura(fig, id) {
    try {
      const r = await cmd('medios.obtener', {medio_id: id});
      const src = r.medio?.mini || (r.url && String(r.mime || '').startsWith('image/') ? r.url : null);
      if (!src) return;
      fig.querySelector('img').src = src; fig.hidden = false;
      log && log(`ejecutor captura ${id} ok`);
    } catch (e) { log && log(`ejecutor captura ${id} error ${codigo(e)}`); }
  }
  function crearTarjeta(d) {
    if (tarjetas.has(d.solicitud_id)) return;
    const k = ++n, ahora = Date.now() / 1000;
    const sol = {...d, caduca_ts: caducidad(d, ahora)};
    const pc = esAccionPc(sol);
    const q0 = pc ? quienPidePc(sol, especialista) : quienPide(sol, especialista);
    const tt = tituloTarjeta(sol);
    const el = h('article', 'xcard');
    if (pc) el.dataset.origen = sol.origen;
    el.setAttribute('aria-labelledby', `xc${k}-t`);
    el.setAttribute('aria-describedby', `xc${k}-m`);
    el.innerHTML = `
      <header class="dc-h">${svg(pc ? (sol.origen === 'web' ? 'globo' : 'ventana') : 'term')}<span class="dc-k">${tt.k}</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" id="xc${k}-t" tabindex="-1">${tt.t}</h3>
      <p class="xc-quien"><span class="xc-qk">LO PIDE</span><span class="xc-q"><b></b><small></small></span></p>
      ${pc ? `<div class="xc-acc"><span class="xa-ico" aria-hidden="true">${svg(iconoAccion(sol.comando, sol.origen))}</span><span class="xa-t"></span></div>
      <p class="xc-dest">${svg(sol.origen === 'web' ? 'globo' : 'ventana')}<span class="xc-dk">EN</span><span></span></p>
      <figure class="xc-cap" hidden><img alt=""><figcaption>Captura de lo que ve Jarvis</figcaption></figure>`
    : `<div class="xc-cmd"><pre tabindex="0" aria-label="Comando que se ejecutaría"><code></code></pre><button type="button" class="mini xc-cp" title="Copiar el comando">${svg('copiar')}<span>Copiar</span></button></div>
      <p class="xc-dir">${svg('carpeta')}<span class="xc-dk">EN</span><code></code></p>`}
      <p class="xc-mot" id="xc${k}-m">${svg('aviso')}<span><b>Por qué te lo pregunto:</b> <span class="xc-mt"></span></span></p>
      <p class="dc-sello" role="status" hidden></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec so-no xc-no" data-foco-def>${svg('no')}<span>Rechazar</span></button><button type="button" class="btn so-si xc-si">${svg('play')}<span>Permitir</span></button></div>`;
    const q = (s) => el.querySelector(s);
    q('.xc-q b').textContent = q0.texto;
    q('.xc-q small').textContent = q0.sub;
    q('.xc-q small').hidden = !q0.sub;
    if (q0.esp) { const s = q('.xc-q'); s.classList.add('esp'); s.style.setProperty('--ce', q0.color || '#8fb4ff'); s.insertAdjacentHTML('afterbegin', iconoSvg(q0.icono)); }
    if (pc) {
      const dest = sol.destino || sol.carpeta;
      q('.xa-t').textContent = sol.comando;
      q('.xc-dest span:last-child').textContent = dest; q('.xc-dest').title = dest;
      q('.xc-mt').textContent = motivoPc(sol);
      if (sol.medio_id) captura(q('.xc-cap'), sol.medio_id);
    } else {
      q('.xc-cmd code').textContent = sol.comando;
      q('.xc-dir code').textContent = sol.carpeta;
      q('.xc-dir code').title = sol.carpeta;
      q('.xc-mt').textContent = String(sol.motivo || '').trim();
    }
    const cp = q('.xc-cp');
    cp?.addEventListener('click', async () => {
      const antes = document.activeElement;
      const ok = await copiarTexto(sol.comando);
      // el plan B de copiarTexto selecciona un textarea oculto: el foco vuelve a donde estaba (p. ej. «Rechazar»)
      if (antes && antes !== document.activeElement && document.contains(antes)) antes.focus({preventScroll: true});
      cp.lastChild.textContent = ok ? 'Copiado ✓' : 'No se pudo copiar';
      log && log(`ejecutor copiar ${sol.solicitud_id} ok=${ok}`);
      setTimeout(() => { cp.lastChild.textContent = 'Copiar'; }, 1800);
    });
    const t = {sol, linea: null, resp: null, k};
    t.c = solicitudes.nueva({sol, el, nombre: 'ejecutor.responder', campo: 'aprobar', armadoMs: ARMADO_EJECUTOR_MS,
      textos: {si: 'Permitir', enviando: 'Enviando…', sellos: {
        confirmada: [() => pc ? '✓ Permitido — Jarvis lo hace ahora.' : '✓ Permitido — Jarvis lo ejecuta ahora.', 'ok'],
        rechazada: [pc ? 'Rechazado — Jarvis no lo hará y sabrá que dijiste que no.' : 'Rechazado — no se ejecutó nada. Jarvis sabrá que dijiste que no.', 'info'],
        caducada: ['Caducó sin respuesta — no se ejecutó nada (cuenta como rechazado).', 'warn'],
        invalida: ['Esta solicitud ya no es válida (caducó o ya se respondió). No se ejecutó nada.', 'warn'],
        resuelta: ['Ya se respondió desde otro sitio.', 'info']}},
      alResp: (c, r) => { t.resp = r; log && log(`ejecutor.responder ${c.id} aprobar=true → ${JSON.stringify(r).slice(0, 120)}`); },
      alPintar: (c) => {
        if (c.estado === 'rechazada' && !t.logRech) { t.logRech = true; log && log(`ejecutor.responder ${c.id} aprobar=false → rechazada`); }
        if (t.plegarPend && c.estado !== 'enviando') { queueMicrotask(() => plegar(t, t.plegarPend)); return; }
        el.querySelector('.xc-mot').hidden = c.estado !== 'pendiente' && c.estado !== 'enviando';
        if (c.estado === 'caducada' && !t.tPlegar) t.tPlegar = setTimeout(() => plegar(t, 'caducada'), 10000);   // si no llega atencion.resuelta
      }});
    tarjetas.set(sol.solicitud_id, t);
    agregar(el);
    requestAnimationFrame(() => { if (el.offsetHeight > logEl.clientHeight * 0.7) logEl.scrollTop = Math.max(0, el.offsetTop - logEl.offsetTop - 12); });
    // foco por defecto en «Rechazar» (Intro rechaza); no se le quita a quien está escribiendo en la caja
    const escribiendo = document.activeElement === txt && txt.value.trim();
    if (!escribiendo) q('.xc-no').focus({preventScroll: true});
    log && log(`ejecutor.solicitud ${sol.solicitud_id} origen=${sol.origen}${pc ? ` icono=${iconoAccion(sol.comando, sol.origen)} destino=«${(sol.destino || sol.carpeta).slice(0, 60)}» pedido_por=${sol.pedido_por || '-'}` : ''}${sol.especialista ? ' especialista=' + sol.especialista : ''} caduca_en=${Math.round(sol.caduca_ts - ahora)}s${d.caduca_ts ? '' : ' (5 min por defecto)'} foco=${document.activeElement?.classList.contains('xc-no') ? 'Rechazar' : document.activeElement?.id || '-'}`);
  }
  /** La tarjeta se pliega a una línea (atencion.resuelta, o 10 s después de caducar si no llega). */
  function plegar(t, motivo) {
    if (t.linea) return;
    // respondida desde esta tarjeta y la resp aún no llegó (atencion.resuelta puede adelantarse): se pliega al llegar
    if (t.c.estado === 'enviando') { t.plegarPend = motivo || 'pendiente'; return; }
    clearTimeout(t.tPlegar);
    const e = t.c.estado;
    if (e === 'pendiente' || e === 'enviando') { t.c.estado = 'resuelta'; solicitudes.pintar(t.c); }
    const pc = esAccionPc(t.sol);
    const [ico, pre, cls] = e === 'confirmada' ? ['ok', pc ? 'Permitiste' : 'Permitiste ejecutar', 'ok'] : e === 'rechazada' ? ['no', 'Rechazaste', 'no']
      : e === 'caducada' ? ['reloj', 'Caducó sin respuesta (no se ejecutó)', 'cad'] : e === 'invalida' ? ['no', 'Solicitud ya no válida (no se ejecutó)', 'cad']
      : ['term', 'Respondida desde otro sitio', 'otro'];
    const l = h('div', 'xres ' + cls + (pc ? (t.sol.origen === 'web' ? ' web' : ' esc') : ''));
    l.setAttribute('role', 'status');
    l.innerHTML = `${svg(ico)}<span class="xr-t"></span><code></code><small></small>`;
    l.querySelector('.xr-t').textContent = pre + ':';
    l.querySelector('code').textContent = t.sol.comando.split('\n')[0] + (t.sol.comando.includes('\n') ? ' …' : '');
    l.querySelector('code').title = t.sol.comando;
    l.querySelector('small').textContent = pc ? (t.sol.destino || t.sol.carpeta) : t.sol.carpeta;
    const el = t.c.el;
    if (el.contains(document.activeElement)) txt.focus({preventScroll: true});
    el.replaceWith(l);
    t.linea = l;
    log && log(`ejecutor ${t.sol.solicitud_id} plegada (${e}${motivo ? ', ' + motivo : ''})`);
  }

  // ============================================ acciones libres ============================================
  let nAcc = 0, grupo = null;   // v1.17: línea agrupada de los pasos de «usar la computadora» {el, paso, max, t, pasos[]}
  function accion(d) {
    const a = textoAccion(d);
    // v1.17: los pasos del bucle se agrupan en una sola línea que se actualiza (con «ver pasos»)
    if (Number.isInteger(d.paso)) {
      const sinPref = a.resumen.replace(/^Paso\s+\d+(\/\d+)?:\s*/i, '');
      if (continuaPasos(grupo, d, Date.now()) && grupo.el.isConnected) {
        grupo.paso = d.paso; grupo.t = Date.now(); grupo.pasos.push(sinPref);
        pintarGrupo(d, sinPref);
        nAcc++;
        log && log(`ejecutor.accion ${d.tipo} paso ${d.paso}/${d.pasos_max ?? '?'} (agrupado, ${grupo.pasos.length} pasos) «${sinPref}»`);
        return;
      }
      const el = h('div', 'eacc pasos');
      el.setAttribute('role', 'status');
      grupo = {el, paso: d.paso, max: d.pasos_max ?? null, t: Date.now(), pasos: [sinPref], abierto: false};
      pintarGrupo(d, sinPref);
      agregar(el); nAcc++;
      log && log(`ejecutor.accion ${d.tipo} paso ${d.paso}/${d.pasos_max ?? '?'} (nuevo grupo) «${sinPref}»`);
      return;
    }
    const el = h('div', 'eacc' + (a.mal ? ' mal' : ''));
    el.dataset.tipo = d.tipo || '';
    el.setAttribute('role', 'status');
    el.title = TITULO_ACCION[d.tipo] || '';
    el.appendChild(h('span', 'ea-m', '▸'));
    const t = conCodigo(h('span', 'ea-t'), a.resumen);
    if (a.extra) t.appendChild(h('span', 'ea-c', a.extra));
    el.appendChild(t);
    agregar(el); nAcc++;
    log && log(`ejecutor.accion ${d.tipo} «${a.resumen}»${Number.isInteger(d.codigo) ? ' codigo=' + d.codigo : ''}`);
  }
  function pintarGrupo(d, texto) {
    const g = grupo, el = g.el;
    el.dataset.tipo = d.tipo || 'escritorio';
    el.title = 'Jarvis está usando tu PC paso a paso («usar la computadora»)';
    el.textContent = '';
    el.appendChild(h('span', 'ea-m', '▸'));
    el.appendChild(h('span', 'ea-paso', g.max ? `Paso ${g.paso}/${g.max}` : `Paso ${g.paso}`));
    el.appendChild(conCodigo(h('span', 'ea-t'), texto));
    if (g.pasos.length > 1) {
      const b = h('button', 'ea-mas', g.abierto ? 'ocultar pasos' : `ver ${g.pasos.length} pasos`);
      b.type = 'button'; b.setAttribute('aria-expanded', String(g.abierto));
      b.addEventListener('click', () => { g.abierto = !g.abierto; pintarGrupo(d, texto); });
      el.appendChild(b);
      if (g.abierto) { const ol = h('ol'); g.pasos.forEach((p) => ol.appendChild(conCodigo(h('li'), p))); el.appendChild(ol); }
    }
  }

  // ============================================ panel «Procesos» ============================================
  const panel = $('ppro'), btn = $('pro'), velo = $('vvelo'), lista = $('ppro-c');
  const procesos = new Map();   // proceso_id → {d, t, lineas[], li, abierto, suscrito, deteniendo, msg}
  let conectado = false, soportado = null, focoPanel = null, abierto = null, nOrden = 0;
  const corriendo = () => [...procesos.values()].filter((p) => p.d.estado === 'corriendo').length;

  function upsert(d, vivo) {
    let p = procesos.get(d.proceso_id);
    const nuevo = !p;
    if (!p) { p = {d, t: Number(d.inicio) > 0 ? d.inicio * 1000 : Date.now() + (vivo ? 0 : -(++nOrden)), lineas: [], li: null, abierto: false, suscrito: false}; procesos.set(d.proceso_id, p); }
    const antes = nuevo ? null : p.d.estado;
    p.d = {...p.d, ...d};
    if (p.d.estado !== 'corriendo') { p.deteniendo = false; if (!('url' in d)) delete p.d.url; }   // la URL era del proceso vivo
    if (vivo && antes !== p.d.estado) log && log(`ejecutor.proceso ${d.proceso_id} ${antes || 'nuevo'} → ${p.d.estado}${Number.isInteger(d.codigo) ? ' codigo=' + d.codigo : ''}${p.d.url ? ' url=' + p.d.url : ''}`);
    else if (vivo && d.url && nuevo === false) log && log(`ejecutor.proceso ${d.proceso_id} url=${d.url}`);
    return p;
  }
  function pintarChip() {
    const nC = corriendo();
    btn.hidden = !conectado || (soportado !== true && !procesos.size);
    btn.dataset.e = nC ? 'curso' : 'na';
    const nn = btn.querySelector('.pro-n'); nn.textContent = nC ? String(nC) : ''; nn.hidden = !nC;
    btn.setAttribute('aria-label', nC ? `Procesos: ${nC} corriendo` : 'Procesos que levantó Jarvis');
    btn.title = nC ? `${nC} proceso${nC === 1 ? '' : 's'} corriendo` : 'Procesos que levantó Jarvis (servidores de desarrollo, watchers…)';
  }
  function itemDe(p) {
    if (p.li) return p.li;
    const li = h('li', 'xp-i'); li.dataset.id = p.d.proceso_id;
    li.innerHTML = `<div class="xp-it"><span class="xp-punto" aria-hidden="true"></span>
        <div class="xp-tx"><b></b><span class="xp-dir">${svg('carpeta')}<code></code></span><span class="xp-est"><span class="xp-badge"></span><code class="xp-cmd"></code></span></div>
        <div class="xp-acc"><button type="button" class="mini xp-url" hidden>${svg('abrir')}<span class="xp-url-t"></span></button>
        <button type="button" class="mini peligro xp-det" hidden>${svg('stop')}<span>Detener</span></button>
        <button type="button" class="mini xp-con-b" aria-expanded="false">${svg('consola')}<span>Consola</span>${svg('flecha')}</button></div></div>
      <p class="xp-msg" role="status"></p>
      <div class="xp-con" hidden><pre class="xp-pre" role="log" aria-live="off" tabindex="0" aria-label="Salida del proceso"></pre>
        <div class="xp-pie"><small class="xp-nl"></small><button type="button" class="mini xp-seguir" hidden>${svg('abajo')}<span>Ir al final</span></button></div></div>`;
    const q = (s) => li.querySelector(s);
    const id = p.d.proceso_id;
    q('.xp-url').dataset.k = 'u-' + id; q('.xp-det').dataset.k = 'd-' + id; q('.xp-con-b').dataset.k = 'c-' + id;
    q('.xp-url').addEventListener('click', () => abrirUrl(p));
    q('.xp-det').addEventListener('click', () => detener(p));
    q('.xp-con-b').addEventListener('click', () => (p.abierto ? plegarConsola(p) : desplegar(p)));
    const pre = q('.xp-pre');
    pre.addEventListener('scroll', () => { p.siguiendo = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24; q('.xp-seguir').hidden = p.siguiendo; });
    q('.xp-seguir').addEventListener('click', () => { pre.scrollTop = pre.scrollHeight; p.siguiendo = true; q('.xp-seguir').hidden = true; });
    p.li = li; p.siguiendo = true;
    return li;
  }
  function pintarItem(p) {
    const li = itemDe(p), q = (s) => li.querySelector(s), d = p.d, E = ESTADOS[d.estado] || {e: 'fin'};
    li.dataset.e = E.e;
    q('b').textContent = d.nombre || d.comando;
    q('.xp-dir code').textContent = d.carpeta; q('.xp-dir').title = d.carpeta;
    q('.xp-badge').textContent = p.deteniendo ? 'Deteniendo…' : estadoLegible(d);
    q('.xp-cmd').textContent = d.comando; q('.xp-cmd').title = d.comando;
    const u = q('.xp-url');
    u.hidden = !d.url || d.estado !== 'corriendo';
    q('.xp-url-t').textContent = d.url ? `Abrir ${hostUrl(d.url)}` : '';
    u.title = d.url ? `Abrir ${d.url} en el navegador` : '';
    u.disabled = !conectado;
    const det = q('.xp-det');
    det.hidden = d.estado !== 'corriendo';
    det.disabled = !conectado || !!p.deteniendo;
    det.lastChild.textContent = p.deteniendo ? 'Deteniendo…' : 'Detener';
    q('.xp-con-b').setAttribute('aria-expanded', String(!!p.abierto));
    q('.xp-con').hidden = !p.abierto;
    q('.xp-msg').textContent = p.msg || '';
    pintarPie(p);
  }
  function pintarPie(p) {
    if (!p.li) return;
    const nl = p.li.querySelector('.xp-nl');
    nl.textContent = !p.lineas.length ? (p.d.estado === 'corriendo' ? (p.suscrito ? 'Esperando salida…' : '') : 'Sin salida en vivo: el proceso ya no corre.')
      : `${p.lineas.length.toLocaleString('es')} línea${p.lineas.length === 1 ? '' : 's'}${p.recortadas ? ` · se muestran las últimas ${MAX_LINEAS.toLocaleString('es')}` : ''}${p.suscrito ? ' · en vivo' : ''}`;
  }
  function pintarPanel() {
    $('ppro-n').textContent = corriendo() ? `${corriendo()} corriendo` : '';
    const ps = ordenar([...procesos.values()].map((p) => ({p, estado: p.d.estado, t: p.t}))).map((x) => x.p);
    if (!ps.length) {
      const v = h('div', 'dh-vacio xp-vacio');
      v.innerHTML = `${svg('term')}<p>No hay procesos.</p><p>Pídele a Jarvis <b>«levanta el proyecto pagos»</b> o <b>«arranca el servidor de desarrollo»</b>: aquí verás su estado, su dirección y su consola.</p>`;
      if (soportado === false) v.querySelector('p:last-child').textContent = 'Esta versión de Jarvis aún no levanta proyectos.';
      lista.replaceChildren(v); return;
    }
    let ol = lista.querySelector('ol.xp-lista');
    if (!ol) { ol = h('ol', 'xp-lista'); lista.replaceChildren(ol); }
    // reordenar sin recrear: la consola abierta conserva su desplazamiento
    const pre = abierto?.li?.querySelector('.xp-pre'), st = pre?.scrollTop;
    ps.forEach((p, i) => { pintarItem(p); if (ol.children[i] !== p.li) ol.insertBefore(p.li, ol.children[i] || null); });
    while (ol.children.length > ps.length) ol.lastChild.remove();
    if (pre && st != null) pre.scrollTop = p_siguiendo(abierto) ? pre.scrollHeight : st;
  }
  const p_siguiendo = (p) => p?.siguiendo !== false;
  function pintar(p) { pintarChip(); if (!panel.hidden) { if (p && p.li?.isConnected) pintarItem(p); else pintarPanel(); } }

  async function listar() {
    if (!procesos.size && !panel.hidden) lista.replaceChildren(h('p', 'dh-vacio', 'Cargando…'));
    try {
      const r = await cmd('ejecutor.procesos');
      soportado = true;
      for (const d of r.procesos || []) upsert(d, false);
      log && log(`ejecutor.procesos ${(r.procesos || []).length} procesos (${corriendo()} corriendo)`);
      if (!panel.hidden) pintarPanel();
    } catch (e) {
      if (codigo(e) === 'desconocido') soportado = false;
      log && log(`ejecutor.procesos error ${codigo(e)}`);
      if (!panel.hidden) lista.replaceChildren(h('p', 'dh-vacio err', soportado === false ? 'Esta versión de Jarvis aún no levanta proyectos.' : 'No pude cargar los procesos: ' + errorLegible(e)));
    }
    pintarChip();
  }
  async function abrirUrl(p) {
    p.msg = '';
    try { await cmd('ejecutor.abrir_url', {proceso_id: p.d.proceso_id}); log && log(`ejecutor.abrir_url ${p.d.proceso_id}`); }
    catch (e) { p.msg = codigo(e) === 'invalido' ? 'Ese proceso ya no tiene una dirección que abrir.' : 'No se pudo abrir: ' + errorLegible(e); }
    pintar(p);
  }
  async function detener(p) {
    if (p.deteniendo || p.d.estado !== 'corriendo') return;
    p.deteniendo = true; p.msg = ''; pintar(p);
    try { const r = await cmd('ejecutor.detener', {proceso_id: p.d.proceso_id}); log && log(`ejecutor.detener ${p.d.proceso_id} → ${JSON.stringify(r).slice(0, 80)}`); }
    catch (e) { p.deteniendo = false; p.msg = codigo(e) === 'invalido' ? 'Ese proceso ya no está corriendo.' : 'No se pudo detener: ' + errorLegible(e); log && log(`ejecutor.detener ${p.d.proceso_id} error ${codigo(e)}`); }
    pintar(p);
  }
  // ---- consola ----
  function volcar(p) {
    const pre = p.li?.querySelector('.xp-pre'); if (!pre) return;
    pre.textContent = p.lineas.join('\n');
    pre.scrollTop = pre.scrollHeight; p.siguiendo = true;
    p.li.querySelector('.xp-seguir').hidden = true;
  }
  function salida(d) {
    const p = procesos.get(d.proceso_id);
    if (!p) return;
    const pre = p.abierto ? p.li?.querySelector('.xp-pre') : null;
    const seguir = pre ? pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24 : true;
    const nuevas = d.lineas.map(limpiarAnsi);
    const sobra = anadirLineas(p.lineas, nuevas);
    if (sobra) p.recortadas = true;
    if (pre) {
      if (sobra || !pre.firstChild) pre.textContent = p.lineas.join('\n');
      else pre.appendChild(document.createTextNode('\n' + nuevas.join('\n')));
      if (seguir) pre.scrollTop = pre.scrollHeight;
      p.siguiendo = seguir; p.li.querySelector('.xp-seguir').hidden = seguir;
      pintarPie(p);
    }
  }
  async function desplegar(p) {
    if (abierto && abierto !== p) await plegarConsola(abierto);
    p.abierto = true; abierto = p; p.msg = '';
    pintar(p); volcar(p);
    if (p.d.estado !== 'corriendo') { pintarPie(p); log && log(`ejecutor consola ${p.d.proceso_id} (sin vivo: ${p.d.estado})`); return; }
    try {
      const r = await cmd('ejecutor.suscribir', {proceso_id: p.d.proceso_id});
      p.suscrito = p.abierto;
      if (Array.isArray(r?.lineas) && r.lineas.length) { p.lineas = []; anadirLineas(p.lineas, r.lineas); volcar(p); }
      log && log(`ejecutor.suscribir ${p.d.proceso_id} → ${r?.lineas?.length ?? 0} líneas previas`);
      if (!p.abierto) cmd('ejecutor.desuscribir', {proceso_id: p.d.proceso_id}).catch(() => {});
    } catch (e) {
      p.msg = codigo(e) === 'invalido' ? 'Ese proceso ya no está corriendo: no hay salida en vivo.' : 'No pude conectar con la consola: ' + errorLegible(e);
      log && log(`ejecutor.suscribir ${p.d.proceso_id} error ${codigo(e)}`);
    }
    pintar(p);
  }
  async function plegarConsola(p) {
    p.abierto = false; if (abierto === p) abierto = null;
    pintar(p);
    if (!p.suscrito) return;
    p.suscrito = false;
    try { await cmd('ejecutor.desuscribir', {proceso_id: p.d.proceso_id}); log && log(`ejecutor.desuscribir ${p.d.proceso_id}`); }
    catch (e) { log && log(`ejecutor.desuscribir ${p.d.proceso_id} error ${codigo(e)}`); }
  }
  function abrir() {
    if (!panel.hidden) { listar(); return; }
    focoPanel = document.activeElement;
    panel.hidden = false; velo.hidden = false; btn.setAttribute('aria-expanded', 'true');
    pintarPanel();
    $('ppro-x').focus();
    listar();
  }
  function cerrar() {
    if (panel.hidden) return false;
    if (abierto) plegarConsola(abierto);
    panel.hidden = true;
    velo.hidden = ['pflu', 'parts', 'visor', 'ptar', 'pequ'].every((id) => $(id)?.hidden ?? true);
    btn.setAttribute('aria-expanded', 'false');
    (focoPanel && document.contains(focoPanel) ? focoPanel : btn).focus();
    return true;
  }
  btn.addEventListener('click', () => (panel.hidden ? abrir() : cerrar()));
  $('ppro-x').addEventListener('click', cerrar);
  $('ppro-act').addEventListener('click', listar);
  velo.addEventListener('click', () => { if (!panel.hidden) cerrar(); });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrar(); }
    else if (e.key === 'Tab') {
      const f = [...panel.querySelectorAll('button, pre[tabindex]')].filter((x) => x.offsetParent && !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });
  // sin cronómetros: el estado llega del backend en cada cambio (ningún temporizador mientras no pasa nada)

  // ============================================ autotest (JARVIS_UI_AUTOTEST «!eje:<acción>[:arg]») ============================================
  const ultima = () => [...tarjetas.values()].at(-1);
  const itemN = (i) => panel.querySelectorAll('.xp-i')[Number(i) || 0];
  function pasoPrueba(accion, arg) {
    const t = ultima();
    switch (accion) {
      case 'solicitud': return t && !t.linea && t.c.estado === 'pendiente' && performance.now() >= t.c.armado ? 100 : -1;
      case 'nsol': return tarjetas.size >= (Number(arg) || 1) ? 100 : -1;
      // foco por defecto: el botón con foco es «Rechazar» de la última tarjeta
      case 'foco': { const ok = !!t && document.activeElement === t.c.el.querySelector('.xc-no'); log && log(`ejecutor foco por defecto=${ok ? 'Rechazar' : document.activeElement?.className || '-'}`); return 100; }
      case 'ver': { if (!t) return -1; const el = t.linea || t.c.el; logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, el.offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; return 300; }
      case 'fondo': logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = logEl.scrollHeight; logEl.style.scrollBehavior = ''; return 300;
      // equivale al clic del usuario (solo con JARVIS_UI_AUTOTEST)
      case 'permitir': if (!t || t.c.estado !== 'pendiente' || performance.now() < t.c.armado) return -1; solicitudes.confirmar(t.c); return 500;
      case 'rechazar': if (!t || t.c.estado !== 'pendiente') return -1; solicitudes.rechazar(t.c); return 500;
      // Intro sobre el foco por defecto = rechazar (simula la tecla: el botón con foco recibe el «click» de teclado)
      case 'intro': { if (!t || document.activeElement !== t.c.el.querySelector('.xc-no')) return -1; solicitudes.rechazar(t.c); log && log('ejecutor Intro en el foco por defecto → rechazar'); return 500; }
      case 'sintetico': if (!t) return -1; t.c.el.querySelector('.xc-si').click(); setTimeout(() => log && log(`ejecutor clic sintético en Permitir → ${t.c.estado}`), 250); return 400;
      case 'copiar': if (!t || t.linea) return -1; t.c.el.querySelector('.xc-cp').click(); return 300;
      case 'caducada': return t && t.c.estado === 'caducada' ? 100 : -1;
      case 'plegada': return t?.linea ? 100 : -1;
      case 'panel': abrir(); return 700;
      case 'cerrarpanel': cerrar(); return 300;
      case 'procesos': return procesos.size >= (Number(arg) || 1) ? 200 : -1;
      case 'url': return [...procesos.values()].some((p) => p.d.url && p.d.estado === 'corriendo') ? 200 : -1;
      case 'estado': { const [i, e] = String(arg).split(','); const li = itemN(i); return li && procesos.get(li.dataset.id)?.d.estado === e ? 200 : -1; }
      case 'consola': { const li = itemN(arg); if (!li || panel.hidden) return -1; li.querySelector('.xp-con-b').click(); return 600; }
      case 'lineas': {
        if (!abierto || abierto.lineas.length < (Number(arg) || 1)) return -1;
        const pre = abierto.li.querySelector('.xp-pre'), vis = pre.textContent.split('\n').length;
        log && log(`ejecutor consola ${abierto.d.proceso_id} ${abierto.lineas.length} líneas (pintadas ${vis}, siguiendo=${abierto.siguiendo !== false})`);
        return 200;
      }
      case 'subir': {
        const pre = abierto?.li?.querySelector('.xp-pre'); if (!pre) return -1;
        pre.scrollTop = 0; pre.dispatchEvent(new Event('scroll'));
        setTimeout(() => log && log(`ejecutor consola soltada siguiendo=${abierto?.siguiendo} botón «Ir al final»=${!abierto?.li.querySelector('.xp-seguir').hidden}`), 600);
        return 300;
      }
      case 'detener': { const li = itemN(arg); const b = li?.querySelector('.xp-det'); if (!b || b.hidden || panel.hidden) return -1; b.click(); return 400; }
      case 'abrir': { const li = itemN(arg); const b = li?.querySelector('.xp-url'); if (!b || b.hidden || panel.hidden) return -1; b.click(); return 400; }
      case 'accion': return nAcc >= (Number(arg) || 1) ? 200 : -1;
      // v1.17: «!eje:origen:web» (la última tarjeta es de ese origen), «!eje:grupo:n» (la línea agrupada lleva n pasos), «!eje:verpasos»
      case 'origen': return t && t.sol.origen === arg ? 200 : -1;
      case 'grupo': return grupo && grupo.pasos.length >= (Number(arg) || 1) ? 200 : -1;
      case 'verpasos': { const b = grupo?.el.querySelector('.ea-mas'); if (!b) return -1; b.click(); return 300; }
      default: return 0;
    }
  }

  return {
    evento(nombre, d) {
      if (nombre === 'ejecutor.solicitud') crearTarjeta(d);
      else if (nombre === 'ejecutor.proceso') {
        const p = upsert(d, true);
        if (p.abierto && p.d.estado !== 'corriendo') p.suscrito = false;   // el backend deja de mandar salida
        pintarChip(); if (!panel.hidden) pintarPanel();   // reordena (los que corren, arriba) sin perder la consola
      }
      else if (nombre === 'ejecutor.salida') salida(d);
      else if (nombre === 'ejecutor.accion') accion(d);
    },
    /** `atencion.resuelta {ref_id}`: la tarjeta de esa solicitud se pliega a una línea. */
    resuelta(ref) { const t = tarjetas.get(ref); if (t) plegar(t, 'atencion.resuelta'); },
    conexion(v) {
      conectado = v;
      if (v) { listar(); if (abierto?.suscrito) { abierto.suscrito = false; desplegar(abierto); } }
      pintarChip();
      if (!panel.hidden) pintarPanel();
    },
    /** atencion.requerida {tipo:"ejecutor.solicitud", ref_id} → la tarjeta (pendiente). */
    tarjeta: (id) => { const t = tarjetas.get(id); return t && !t.linea ? t.c.el : null; },
    abrir, cerrar,
    abierto: () => !panel.hidden,
    prueba: prueba ? pasoPrueba : null,
  };
}
