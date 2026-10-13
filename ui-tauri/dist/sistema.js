// v1.9 — Ajustes del sistema con confirmación (contrato app-v1 §v1.9 C).
// · `sistema.cambio.solicitud` → tarjeta «Jarvis quiere cambiar un ajuste»: ajuste, valor actual → nuevo, cuenta atrás y
//   Confirmar / Cancelar (anti-clic accidental: solicitud.js). Confirmar → `sistema.cambio.responder {solicitud_id, nonce, aprobado}`.
// · `sistema.cambio.fin {ok, valor}` (o la `resp` de responder si ya trae `ok`) → resultado en la misma tarjeta y una línea de
//   resultado en la conversación («✓ Volumen de salida: 60 %» / «No se pudo cambiar…» con el motivo).
// La consulta (`info_sistema`) no necesita UI propia: es una vía más del router (etiqueta «Sistema» en app.js).
// Todo el texto del backend entra con textContent; nunca como HTML.

export const AJUSTES = {
  volumen_salida: {etq: 'Volumen de salida', ico: 'vol', unidad: '%'},
  volumen_entrada: {etq: 'Volumen del micrófono', ico: 'mic', unidad: '%'},
  silenciar: {etq: 'Silenciar el sonido', ico: 'mute', si: 'Silenciado', no: 'Con sonido'},
  brillo: {etq: 'Brillo de la pantalla', ico: 'sol', unidad: '%'},
  tema: {etq: 'Tema', ico: 'tema'},
  luz_nocturna: {etq: 'Luz nocturna', ico: 'luna', si: 'Activada', no: 'Desactivada'},
  no_molestar: {etq: 'No molestar', ico: 'campana', si: 'Activado', no: 'Desactivado'},
};
const VALORES_TEXTO = {oscuro: 'Oscuro', dark: 'Oscuro', 'prefer-dark': 'Oscuro', claro: 'Claro', light: 'Claro', default: 'Claro', 'prefer-light': 'Claro'};
/** Nombre legible de un ajuste (uno desconocido: «nivel_bateria» → «Nivel bateria»). */
export function etiquetaAjuste(a) {
  if (AJUSTES[a]) return AJUSTES[a].etq;
  const s = String(a || 'ajuste').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** Valor legible: porcentajes (0..1 o 0..100), booleanos según el ajuste, tema, «—» si se desconoce. */
export function valorLegible(ajuste, v) {
  const A = AJUSTES[ajuste] || {};
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? (A.si || 'Sí') : (A.no || 'No');
  if (typeof v === 'number') {
    if (A.unidad === '%') { const p = v <= 1 && !Number.isInteger(v) ? v * 100 : v; return `${Math.round(p)} %`; }
    return v.toLocaleString('es');
  }
  const s = String(v).trim();
  if (VALORES_TEXTO[s.toLowerCase()]) return VALORES_TEXTO[s.toLowerCase()];
  if (/^(true|false)$/i.test(s)) return valorLegible(ajuste, s.toLowerCase() === 'true');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const MOTIVOS = {fuera_de_lista: 'ese ajuste no está permitido', no_disponible: 'no está disponible en este equipo', sin_permiso: 'sin permiso',
  error: 'el sistema devolvió un error', tiempo_agotado: 'se agotó el tiempo', invalido: 'valor no válido'};
export const motivoAjuste = (m) => MOTIVOS[String(m || '').toLowerCase()] || (m ? String(m).replace(/_/g, ' ') : '');

const ICO = {
  vol: '<path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M10.5 5.5q1.6 2.5 0 5M12.5 3.8q3 4.2 0 8.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  mic: '<rect x="6" y="1.8" width="4" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 7.5a4.5 4.5 0 009 0M8 12v2.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  mute: '<path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M10.5 6l4 4M14.5 6l-4 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  sol: '<circle cx="8" cy="8" r="2.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M3.4 12.6l1.3-1.3M11.3 4.7l1.3-1.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  tema: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 2.2a5.8 5.8 0 010 11.6z" fill="currentColor"/>',
  luna: '<path d="M12.8 10.2A5.6 5.6 0 015.8 3.2a5.6 5.6 0 107 7z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  campana: '<path d="M4 11V7.5a4 4 0 018 0V11l1 1.2H3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2.5 2.5l11 11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  ajuste: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  flecha: '<path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  ok: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k] || ICO.ajuste}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

export function iniciarSistema({solicitudes, agregar, logEl, log, prueba}) {
  const tarjetas = new Map();   // solicitud_id → {c, sol, res, resEl}
  let n = 0;

  function crearTarjeta(sol) {
    if (tarjetas.has(sol.solicitud_id)) return;
    const k = ++n, A = AJUSTES[sol.ajuste] || {};
    const el = h('article', 'scard');
    el.setAttribute('aria-labelledby', `sc${k}-t`);
    el.innerHTML = `
      <header class="dc-h">${svg('ajuste')}<span class="dc-k">SISTEMA · CONFIRMACIÓN</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" id="sc${k}-t" tabindex="-1">Jarvis quiere cambiar un ajuste del sistema</h3>
      <div class="sc-cambio"><span class="sc-aj">${svg(A.ico)}<b></b></span>
        <span class="sc-v"><span class="sc-de" title="Valor actual"></span>${svg('flecha')}<span class="sc-a" title="Valor nuevo"></span></span></div>
      <p class="dc-sello" role="status" hidden></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec so-no">Cancelar</button><button type="button" class="btn so-si sc-si">${svg('ok')}<span>Confirmar</span></button></div>`;
    el.querySelector('.sc-aj b').textContent = etiquetaAjuste(sol.ajuste);
    el.querySelector('.sc-de').textContent = valorLegible(sol.ajuste, sol.valor_actual);
    el.querySelector('.sc-a').textContent = valorLegible(sol.ajuste, sol.valor_nuevo);
    const t = {sol, res: null, resEl: null};
    const nuevo = valorLegible(sol.ajuste, sol.valor_nuevo);
    t.c = solicitudes.nueva({sol, el, nombre: 'sistema.cambio.responder',
      textos: {si: 'Confirmar', enviando: 'Aplicando…', sellos: {
        confirmada: [() => t.res ? (t.res.ok ? `✓ Hecho — ${etiquetaAjuste(sol.ajuste)}: ${valorLegible(sol.ajuste, t.res.valor ?? sol.valor_nuevo)}.`
          : `No se pudo cambiar${t.res.motivo ? ` (${motivoAjuste(t.res.motivo)})` : ''}.`) : `✓ Confirmado — aplicando «${nuevo}»…`, 'ok'],
        rechazada: ['Cancelado — no se cambió nada.', 'info'],
        caducada: ['Caducada — no se cambió nada. Si aún lo quieres, pídeselo de nuevo a Jarvis.', 'warn'],
        invalida: ['Esta solicitud ya no es válida (caducó o ya se respondió). No se cambió nada.', 'warn']}},
      alResp: (c, r) => { if (typeof r.ok === 'boolean') resultado({...r, solicitud_id: c.id}); },
      alPintar: (c) => { if (t.res && !t.res.ok) c.el.querySelector('.dc-sello').dataset.t = 'warn'; }});
    tarjetas.set(sol.solicitud_id, t);
    agregar(el);
    log && log(`sistema.cambio.solicitud ${sol.solicitud_id} ${sol.ajuste}`);
  }
  // sistema.cambio.fin puede no traer solicitud_id: se asigna a la última confirmada sin resultado
  function resultado(f) {
    let t = f.solicitud_id ? tarjetas.get(f.solicitud_id) : null;
    if (!t) t = [...tarjetas.values()].reverse().find((x) => !x.res && ['confirmada', 'enviando'].includes(x.c.estado));
    if (t?.res) return;
    const ajuste = t?.sol.ajuste || f.ajuste;
    if (t) { t.res = f; if (t.c.estado === 'enviando' || t.c.estado === 'pendiente') t.c.estado = 'confirmada'; solicitudes.pintar(t.c); }
    const el = h('div', 'aviso sres' + (f.ok ? ' ok' : ''));
    el.setAttribute('role', 'status');
    el.innerHTML = svg(f.ok ? 'ok' : AJUSTES[ajuste]?.ico) + '<span></span>';
    el.lastChild.textContent = f.ok ? `${etiquetaAjuste(ajuste)}: ${valorLegible(ajuste, f.valor ?? t?.sol.valor_nuevo)}`
      : `No se pudo cambiar ${etiquetaAjuste(ajuste).toLowerCase()}${f.motivo ? ` — ${motivoAjuste(f.motivo)}` : ''}`;
    if (t) t.resEl = el;
    agregar(el);
    log && log(`sistema.cambio.fin ok=${f.ok}`);
  }

  const ultima = () => [...tarjetas.values()].at(-1);
  function pasoPrueba(accion) {
    const t = ultima();
    switch (accion) {
      case 'solicitud': return t && t.c.estado === 'pendiente' && performance.now() >= t.c.armado ? 100 : -1;
      case 'sintetico': if (!t) return -1; t.c.el.querySelector('.so-si').click(); setTimeout(() => log && log(`sistema clic sintético → ${t.c.estado}`), 250); return 400;
      // equivale al clic del usuario (solo con JARVIS_UI_AUTOTEST)
      case 'confirmar': if (!t || t.c.estado !== 'pendiente' || performance.now() < t.c.armado) return -1; solicitudes.confirmar(t.c); return 500;
      case 'cancelar': if (!t) return -1; solicitudes.rechazar(t.c); return 400;
      case 'fin': return t?.resEl ? 100 : -1;
      case 'ver': if (!t) return -1; logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, t.c.el.offsetTop - logEl.offsetTop - 12); logEl.style.scrollBehavior = ''; return 300;
      default: return 0;
    }
  }
  return {
    evento(nombre, d) {
      if (nombre === 'sistema.cambio.solicitud') crearTarjeta(d);
      else if (nombre === 'sistema.cambio.fin') resultado(d);
    },
    tarjeta: (id) => tarjetas.get(id)?.c.el || null,
    prueba: prueba ? pasoPrueba : null,
  };
}
