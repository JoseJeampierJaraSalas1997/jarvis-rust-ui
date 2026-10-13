// v1.9 — Preguntas de Jarvis (contrato app-v1 §v1.9 B).
// · `turno.pregunta {turno_id, pregunta_id, pregunta, opciones[≤4], multiple, libre}` → tarjeta bajo la burbuja de Jarvis:
//   la pregunta, las opciones como botones (simple: un clic responde; múltiple: se marcan y «Responder») y un campo libre.
// · Respuesta: `pregunta.responder {pregunta_id, respuesta: str|[str]}`. `invalido` → «Esta pregunta ya no está pendiente».
// · También se responde por voz o escribiendo en la caja normal: el siguiente turno (transcripción de OTRO turno, < 5 min) la
//   cierra con «Respondiste: …» (el backend la toma como respuesta).
// Las opciones solo responden a clics reales (isTrusted); nada se envía solo. Todo el texto entra con textContent.

export const VIGENCIA_S = 300;   // el backend toma el turno siguiente como respuesta si llega antes de 5 min

/** Texto de la respuesta para mostrarla: «Documentos» o «Documentos y Descargas» / «A, B y C». */
export function textoRespuesta(r) {
  if (!Array.isArray(r)) return String(r ?? '').trim();
  const v = r.map((x) => String(x).trim()).filter(Boolean);
  return v.length <= 1 ? (v[0] || '') : `${v.slice(0, -1).join(', ')} y ${v.at(-1)}`;
}
/** ¿Cierra la pregunta un turno nuevo? Solo otro turno, con texto, y dentro de la vigencia. */
export function cierraConTurno(p, turnoId, texto, ahoraMs = Date.now()) {
  return p.estado === 'pendiente' && turnoId !== p.turno_id && !!String(texto || '').trim() && (ahoraMs - p.t0) / 1000 < VIGENCIA_S;
}

const ICO = {
  pregunta: '<circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.1 6.2a2 2 0 113 1.7c-.7.4-1.1.8-1.1 1.6M8 11.4v.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  ok: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  enviar: '<path d="M2.5 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

export function iniciarPreguntas({cmd, errorLegible, agregar, insertarTras, log, prueba}) {
  const preguntas = new Map();   // pregunta_id → p
  let conectado = false, n = 0;

  function crear(d) {
    if (preguntas.has(d.pregunta_id)) return;
    const k = ++n;
    const p = {...d, estado: 'pendiente', t0: Date.now(), elegidas: new Set(), msg: ''};
    const el = p.el = h('article', 'qcard');
    el.setAttribute('aria-labelledby', `qc${k}-t`);
    el.innerHTML = `<header class="dc-h">${svg('pregunta')}<span class="dc-k">PREGUNTA DE JARVIS</span><span class="qc-modo"></span></header>
      <h3 class="dc-t" id="qc${k}-t" tabindex="-1"></h3>
      <div class="qc-ops" role="group"></div>
      <form class="qc-libre" autocomplete="off"><input type="text" maxlength="2000" aria-label="Respuesta libre"><button type="submit" class="mini prim">${svg('enviar')}<span>Responder</span></button></form>
      <div class="qc-pie"><button type="button" class="btn prim qc-env" hidden>${svg('ok')}<span>Responder</span></button><p class="dc-msg" role="status" aria-live="polite"></p></div>
      <p class="dc-sello" role="status" hidden></p>`;
    const q = (s) => el.querySelector(s);
    q('.dc-t').textContent = d.pregunta;
    if (d.origen === 'flujo') { q('.dc-k').textContent = 'PREGUNTA DEL FLUJO'; el.dataset.origen = 'flujo'; }   // v1.10 B: parámetro o «¿sigo?» de un flujo
    q('.qc-ops').setAttribute('aria-labelledby', `qc${k}-t`);
    q('.qc-modo').textContent = d.opciones.length ? (d.multiple ? 'ELIGE UNA O VARIAS' : 'ELIGE UNA') : '';
    for (const o of d.opciones) {
      const b = h('button', 'qc-op'); b.type = 'button';
      b.innerHTML = `<i aria-hidden="true"></i><span></span>`;
      b.lastChild.textContent = o;
      if (d.multiple) b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', (e) => {
        if (!e.isTrusted || p.estado !== 'pendiente') return;
        if (d.multiple) { p.elegidas.has(o) ? p.elegidas.delete(o) : p.elegidas.add(o); pintar(p); }
        else responder(p, o);
      });
      q('.qc-ops').appendChild(b);
    }
    if (!d.opciones.length) q('.qc-ops').remove();
    const inp = q('.qc-libre input');
    inp.placeholder = d.opciones.length ? 'Otra respuesta…' : 'Escribe tu respuesta…';
    if (!d.libre) q('.qc-libre').remove();
    else q('.qc-libre').addEventListener('submit', (e) => { e.preventDefault(); const t = inp.value.trim(); if (t) responder(p, t); });
    inp?.addEventListener('input', () => pintar(p));
    q('.qc-env').hidden = !d.multiple;
    q('.qc-env').addEventListener('click', (e) => { if (!e.isTrusted || !p.elegidas.size) return; responder(p, d.opciones.filter((o) => p.elegidas.has(o))); });
    preguntas.set(d.pregunta_id, p);
    (insertarTras ? insertarTras(d.turno_id, el) : agregar(el));
    pintar(p);
    log && log(`turno.pregunta ${d.pregunta_id} opciones=${d.opciones.length} multiple=${d.multiple}`);
  }
  function pintar(p) {
    const el = p.el, q = (s) => el.querySelector(s), pend = p.estado === 'pendiente';
    el.dataset.e = p.estado;
    for (const b of el.querySelectorAll('.qc-op')) {
      const o = b.lastChild.textContent;
      b.disabled = !pend || !conectado;
      if (p.multiple) b.setAttribute('aria-pressed', String(p.elegidas.has(o)));
      b.classList.toggle('elegida', p.elegidas.has(o) || (Array.isArray(p.respuesta) ? p.respuesta.includes(o) : p.respuesta === o));
    }
    const inp = q('.qc-libre input');
    if (inp) { inp.disabled = !pend || !conectado; q('.qc-libre button').disabled = !pend || !conectado || !inp.value.trim(); }
    const env = q('.qc-env'); env.disabled = !pend || !conectado || !p.elegidas.size;
    env.lastChild.textContent = p.elegidas.size > 1 ? `Responder (${p.elegidas.size})` : 'Responder';
    const msg = q('.dc-msg');
    msg.textContent = p.msg || (!conectado && pend ? 'Sin conexión con Jarvis.' : '');
    msg.dataset.t = p.msg ? 'err' : 'info';
    const sello = q('.dc-sello');
    const s = p.estado === 'respondida' ? [`✓ ${p.porVoz ? 'Respondiste en la conversación' : 'Respondiste'}: ${textoRespuesta(p.respuesta)}`, 'ok']
      : p.estado === 'enviando' ? ['Enviando tu respuesta…', 'info']
      : p.estado === 'invalida' ? ['Esta pregunta ya no está pendiente (caducó o ya se respondió).', 'warn'] : null;
    sello.hidden = !s;
    if (s) { sello.textContent = s[0]; sello.dataset.t = s[1]; }
    q('.qc-pie').hidden = !pend;
    const lib = q('.qc-libre'); if (lib) lib.hidden = !pend;
  }
  async function responder(p, respuesta) {
    if (p.estado !== 'pendiente' || !conectado) return false;
    p.estado = 'enviando'; p.msg = ''; p.respuesta = respuesta; pintar(p);
    try {
      await cmd('pregunta.responder', {pregunta_id: p.pregunta_id, respuesta});
      p.estado = 'respondida';
      log && log(`pregunta.responder ${p.pregunta_id} ok`);
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'invalido') p.estado = 'invalida';
      else { p.estado = 'pendiente'; p.msg = errorLegible(e); p.respuesta = undefined; }
      log && log(`pregunta.responder ${p.pregunta_id} error ${cod}`);
    }
    pintar(p);
    return p.estado === 'respondida';
  }
  // el usuario respondió hablando (o escribiendo en la caja normal): el siguiente turno cierra la pregunta pendiente
  function turnoNuevo(turnoId, texto) {
    for (const p of preguntas.values()) {
      if (!cierraConTurno(p, turnoId, texto)) continue;
      p.estado = 'respondida'; p.respuesta = String(texto).trim(); p.porVoz = true;
      pintar(p);
      log && log(`turno.pregunta ${p.pregunta_id} respondida con el turno ${turnoId}`);
    }
  }

  const ultima = () => [...preguntas.values()].at(-1);
  function pasoPrueba(accion, arg) {
    const p = ultima();
    switch (accion) {
      case 'pregunta': return p && p.estado === 'pendiente' ? 100 : -1;
      // equivalen al clic del usuario (solo con JARVIS_UI_AUTOTEST)
      case 'opcion': { if (!p || p.estado !== 'pendiente') return -1; const o = p.opciones[Number(arg) || 0]; if (p.multiple) { p.elegidas.has(o) ? p.elegidas.delete(o) : p.elegidas.add(o); pintar(p); } else responder(p, o); return 300; }
      case 'enviar': if (!p || !p.elegidas.size) return -1; responder(p, p.opciones.filter((o) => p.elegidas.has(o))); return 400;
      case 'libre': if (!p) return -1; responder(p, arg || 'respuesta libre'); return 400;
      case 'escribir': { const i = p?.el.querySelector('.qc-libre input'); if (!i) return -1; i.value = arg; pintar(p); return 200; }
      case 'respondida': return p && p.estado === 'respondida' ? 100 : -1;
      case 'sintetico': if (!p) return -1; p.el.querySelector('.qc-op')?.click(); setTimeout(() => log && log(`pregunta clic sintético → ${p.estado}`), 250); return 400;
      default: return 0;
    }
  }
  return {
    evento(d) { crear(d); },
    turnoNuevo,
    conexion(c) { conectado = c; for (const p of preguntas.values()) pintar(p); },
    tarjeta: (id) => preguntas.get(id)?.el || null,
    prueba: prueba ? pasoPrueba : null,
  };
}
