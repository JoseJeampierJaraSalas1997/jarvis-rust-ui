// v1.9 — «Jarvis, estudia todas mis carpetas» (contrato app-v1 §v1.9 D).
// · `estudio.solicitud {n_archivos, bytes, n_proyectos, eta_min, caduca_ts}` → tarjeta con el inventario (archivos, tamaño,
//   proyectos, tiempo estimado), qué se excluye y el aviso de privacidad (todo local); «Empezar a estudiar» con el mismo
//   anti-clic accidental que las demás confirmaciones (solicitud.js) → `estudio.responder {solicitud_id, nonce, aprobado}`.
// · `estudio.progreso {fase, hechos, total, actual?, pausado}` → panel HUD abajo a la izquierda: fase, barra, %, ruta actual,
//   «En pausa» (mientras hablas o hay una reunión, o porque lo pausaste) y Pausar / Reanudar / Cancelar (con confirmación).
//   La cabecera muestra «Estudio 42 %» (clic: muestra u oculta el panel).
// · `estudio.fin {n_archivos, n_proyectos, n_fragmentos, duracion_s}` → el panel pasa a ✓ y en la conversación queda el resumen.
// · Al conectar se pide `estudio.estado` para recuperar un estudio en curso.
import {tamLegible} from './archivos.js';
import {duracionLegible} from './deleg.js';

export const FASES = {
  inventario: 'Haciendo el inventario', extraccion: 'Leyendo archivos', extrayendo: 'Leyendo archivos', texto: 'Leyendo archivos',
  proyectos: 'Detectando proyectos', resumen: 'Resumiendo con gemma4', resumiendo: 'Resumiendo con gemma4', resumenes: 'Resumiendo con gemma4',
  entidades: 'Extrayendo temas y personas', indice: 'Indexando', indexando: 'Indexando', fichas: 'Escribiendo las fichas', fin: 'Terminando',
};
export const faseLegible = (f) => FASES[f] || (f ? String(f).charAt(0).toUpperCase() + String(f).slice(1).replace(/_/g, ' ') : 'Estudiando');
/** Porcentaje entero (0..100); sin total → null (indeterminado). */
export function porcentaje(hechos, total) {
  const h = Number(hechos), t = Number(total);
  if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(h)) return null;
  return Math.max(0, Math.min(100, Math.floor((h / t) * 100)));
}
/** «~25 min», «~1 h 10 min», «menos de 1 min». */
export function etaLegible(min) {
  const m = Number(min);
  if (!Number.isFinite(m) || m < 0) return '—';
  if (m < 1) return 'menos de 1 min';
  const r = Math.round(m);
  return r < 60 ? `~${r} min` : `~${Math.floor(r / 60)} h${r % 60 ? ` ${r % 60} min` : ''}`;
}
/** Número con separador de miles: 12.840. */
export const miles = (n) => Math.max(0, Math.floor(Number(n) || 0)).toLocaleString('es');
/** Ruta relativa recortada por la izquierda para que se vea el archivo: «…/jarvis/src/README.md». */
export function rutaCorta(r, max = 56) {
  const s = String(r || '');
  if (s.length <= max) return s;
  const corte = s.slice(s.length - max + 1), i = corte.indexOf('/');
  return '…' + (i >= 0 && i < 20 ? corte.slice(i) : corte);
}

const ICO = {
  cerebro: '<path d="M6 2.5a2.2 2.2 0 00-3.4 2.3A2.3 2.3 0 002 9a2.3 2.3 0 002.6 3.3A2 2 0 008 13V3.4A1.7 1.7 0 006 2.5zM10 2.5a2.2 2.2 0 013.4 2.3A2.3 2.3 0 0114 9a2.3 2.3 0 01-2.6 3.3A2 2 0 018 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  candado: '<rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  play: '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>',
  pausa: '<rect x="4" y="3.5" width="2.6" height="9" rx=".8" fill="currentColor"/><rect x="9.4" y="3.5" width="2.6" height="9" rx=".8" fill="currentColor"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>',
  ok: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  x: '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

export function iniciarEstudio({cmd, errorLegible, solicitudes, agregar, logEl, log, prueba, alCambiar}) {
  const $ = (id) => document.getElementById(id);
  const panel = $('estudio'), btn = $('estu');
  const tarjetas = new Map();
  let prog = null;            // último estudio.progreso (o estado recuperado)
  let fin = null, tFin = 0, oculto = false, confirmando = false, msg = '', conectado = false;

  // ---------- solicitud ----------
  function crearTarjeta(sol) {
    if (tarjetas.has(sol.solicitud_id)) return;
    const el = h('article', 'ecard');
    el.innerHTML = `
      <header class="dc-h">${svg('cerebro')}<span class="dc-k">ESTUDIO DE CARPETAS · CONFIRMACIÓN</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" tabindex="-1">Jarvis quiere estudiar tus carpetas</h3>
      <dl class="ec-num">
        <div><dt>Archivos</dt><dd class="ec-a"></dd></div><div><dt>Tamaño</dt><dd class="ec-b"></dd></div>
        <div><dt>Proyectos</dt><dd class="ec-p"></dd></div><div><dt>Tiempo estimado</dt><dd class="ec-t"></dd></div></dl>
      <p class="ec-ex">Solo lee documentos y código (md, txt, pdf, docx, odt, README, manifiestos…). Excluye carpetas sensibles, ocultas, cachés,
        <code>node_modules</code>, <code>.git</code>, entornos virtuales, compilados, binarios, multimedia y archivos de más de 5 MB.</p>
      <p class="ec-priv">${svg('candado')}<span><b>Todo se queda en esta PC.</b> Lo resume gemma4 en local, en segundo plano y con prioridad baja (se pausa mientras hablas o hay una reunión). Los fragmentos que parecen secretos se descartan.</span></p>
      <p class="dc-sello" role="status" hidden></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec so-no">Cancelar</button><button type="button" class="btn so-si ec-si">${svg('play')}<span>Empezar a estudiar</span></button></div>`;
    el.querySelector('.ec-a').textContent = miles(sol.n_archivos);
    el.querySelector('.ec-b').textContent = tamLegible(sol.bytes);
    el.querySelector('.ec-p').textContent = miles(sol.n_proyectos);
    el.querySelector('.ec-t').textContent = etaLegible(sol.eta_min);
    const c = solicitudes.nueva({sol, el, nombre: 'estudio.responder',
      textos: {si: 'Empezar a estudiar', enviando: 'Empezando…', sellos: {
        confirmada: ['✓ Confirmado — Jarvis está estudiando tus carpetas en segundo plano (abajo a la izquierda).', 'ok'],
        rechazada: ['Cancelado — no se leyó nada.', 'info'],
        caducada: ['Caducada — no se leyó nada. Si aún lo quieres, pídeselo de nuevo a Jarvis.', 'warn'],
        invalida: ['Esta solicitud ya no es válida (caducó o ya se respondió). No se leyó nada.', 'warn']}},
      alResp: () => { if (!prog) progreso({fase: 'inventario', hechos: 0, total: sol.n_archivos, pausado: false}); }});
    tarjetas.set(sol.solicitud_id, c);
    agregar(el);
    log && log(`estudio.solicitud ${sol.solicitud_id} archivos=${sol.n_archivos} proyectos=${sol.n_proyectos}`);
  }

  // ---------- progreso ----------
  function progreso(p) {
    if (fin && !p.reanudado) { fin = null; clearTimeout(tFin); }
    if (!prog) { oculto = false; prog = {...p, t0: Date.now(), h0: p.hechos}; }
    else prog = {...prog, ...p};
    pintar();
  }
  function terminar(f) {
    fin = f; confirmando = false; msg = '';
    pintar();
    const el = h('article', 'eres');
    el.innerHTML = `<header class="dc-h">${svg('cerebro')}<span class="dc-k">ESTUDIO DE CARPETAS</span><span class="dr-badge"></span></header>
      <h3 class="dc-t" tabindex="-1"></h3><dl class="ec-num"><div><dt>Archivos</dt><dd></dd></div><div><dt>Proyectos</dt><dd></dd></div>
      <div><dt>Fragmentos</dt><dd></dd></div><div><dt>Duración</dt><dd></dd></div></dl><p class="ec-uso"></p>`;
    const cancel = f.motivo === 'cancelado';
    el.dataset.r = cancel ? 'can' : 'ok';
    el.querySelector('.dr-badge').textContent = cancel ? '■ CANCELADO' : '✓ TERMINADO';
    el.querySelector('.dc-t').textContent = cancel ? 'Estudio cancelado: guardé lo que ya había aprendido' : 'Terminé de estudiar tus carpetas';
    const dd = el.querySelectorAll('dd');
    dd[0].textContent = miles(f.n_archivos); dd[1].textContent = miles(f.n_proyectos); dd[2].textContent = miles(f.n_fragmentos); dd[3].textContent = duracionLegible(f.duracion_s);
    el.querySelector('.ec-uso').textContent = 'Pregúntame por tus proyectos o documentos («¿qué hace mi proyecto de pagos?», «¿dónde guardé el contrato de alquiler?»): respondo citando las rutas. Los temas, personas y documentos ya están en el grafo.';
    agregar(el);
    tFin = setTimeout(() => { prog = null; fin = null; pintar(); }, 20000);
    log && log(`estudio.fin archivos=${f.n_archivos} proyectos=${f.n_proyectos} fragmentos=${f.n_fragmentos}`);
  }
  function pintar() {
    const activo = !!prog || !!fin;
    btn.hidden = !activo;
    panel.hidden = !activo || oculto;
    // la leyenda del grafo (abajo a la izquierda) sube para no quedar debajo del panel
    document.body.classList.toggle('con-estudio', !panel.hidden);
    if (!panel.hidden) requestAnimationFrame(() => document.body.style.setProperty('--estudio-h', panel.offsetHeight + 'px'));
    alCambiar && alCambiar();
    if (!activo) return;
    const pc = prog ? porcentaje(prog.hechos, prog.total) : 100;
    const est = fin ? (fin.motivo === 'cancelado' ? 'can' : 'ok') : prog.pausado ? 'pausa' : 'curso';
    panel.dataset.e = est; btn.dataset.e = est;
    btn.querySelector('.ebt').textContent = fin ? (est === 'ok' ? '✓' : '■') : pc == null ? '…' : `${pc} %`;
    btn.setAttribute('aria-expanded', String(!panel.hidden));
    btn.setAttribute('aria-label', fin ? 'Estudio de carpetas terminado' : `Estudio de carpetas: ${pc ?? 0} %${prog.pausado ? ', en pausa' : ''}`);
    $('es-k').textContent = fin ? (est === 'ok' ? 'ESTUDIO TERMINADO' : 'ESTUDIO CANCELADO') : prog.pausado ? 'ESTUDIO EN PAUSA' : 'ESTUDIANDO TUS CARPETAS';
    $('es-fase').textContent = fin ? `${miles(fin.n_archivos)} archivos · ${miles(fin.n_proyectos)} proyectos · ${miles(fin.n_fragmentos)} fragmentos` : faseLegible(prog.fase);
    const barra = $('es-barra');
    barra.classList.toggle('indet', !fin && pc == null);
    barra.firstElementChild.style.width = `${fin ? 100 : pc ?? 0}%`;
    barra.setAttribute('aria-valuenow', String(fin ? 100 : pc ?? 0));
    barra.setAttribute('aria-valuetext', fin ? 'terminado' : pc == null ? 'calculando' : `${pc} %`);
    $('es-pc').textContent = fin ? '100 %' : pc == null ? '' : `${pc} %`;
    $('es-n').textContent = fin ? duracionLegible(fin.duracion_s) : prog.total ? `${miles(prog.hechos)} de ${miles(prog.total)}` : miles(prog.hechos);
    const act = $('es-act');
    act.hidden = !!fin || !prog.actual;
    act.textContent = prog?.actual ? rutaCorta(prog.actual) : '';
    act.title = prog?.actual || '';
    $('es-pausa').hidden = !!fin || !prog.pausado;
    const acc = $('es-acc');
    acc.hidden = !!fin || confirmando;
    $('es-conf').hidden = !!fin || !confirmando;
    const pb = $('es-pp');
    pb.innerHTML = prog?.pausado ? `${svg('play')}<span>Reanudar</span>` : `${svg('pausa')}<span>Pausar</span>`;
    pb.disabled = !conectado; $('es-stop').disabled = !conectado;
    $('es-msg').textContent = msg;
    $('es-cerrar').hidden = !fin;
  }
  async function accion(nombre) {
    msg = '';
    try {
      await cmd(nombre);
      if (nombre === 'estudio.pausar' && prog) prog.pausado = true;
      if (nombre === 'estudio.reanudar' && prog) prog.pausado = false;
      // el backend cierra con estudio.fin (motivo cancelado); si no llega, el panel se retira igual
      if (nombre === 'estudio.cancelar') { confirmando = false; setTimeout(() => { if (prog && !fin) { prog = null; pintar(); } }, 4000); }
      log && log(`${nombre} ok`);
    } catch (e) { msg = errorLegible(e); log && log(`${nombre} error ${String(e).split(':')[0]}`); }
    pintar();
  }
  async function recuperar() {
    try {
      const r = await cmd('estudio.estado');
      if (r.activo) progreso({fase: r.fase, hechos: r.hechos, total: r.total, actual: r.actual, pausado: r.pausado});
    } catch (e) { /* backend sin v1.9: nada que recuperar */ }
  }
  $('es-pp').addEventListener('click', () => accion(prog?.pausado ? 'estudio.reanudar' : 'estudio.pausar'));
  $('es-stop').addEventListener('click', () => { confirmando = true; pintar(); $('es-no').focus(); });
  $('es-no').addEventListener('click', () => { confirmando = false; pintar(); $('es-stop').focus(); });
  $('es-si').addEventListener('click', (e) => { if (e.isTrusted) accion('estudio.cancelar'); });
  $('es-min').addEventListener('click', () => { oculto = true; pintar(); btn.focus(); });
  $('es-cerrar').addEventListener('click', () => { clearTimeout(tFin); prog = null; fin = null; pintar(); });
  btn.addEventListener('click', () => { oculto = !oculto; pintar(); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && confirmando) { e.preventDefault(); e.stopPropagation(); confirmando = false; pintar(); } });

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  const ultima = () => [...tarjetas.values()].at(-1);
  function pasoPrueba(a) {
    const c = ultima();
    switch (a) {
      case 'solicitud': return c && c.estado === 'pendiente' && performance.now() >= c.armado ? 100 : -1;
      case 'confirmar': if (!c || c.estado !== 'pendiente' || performance.now() < c.armado) return -1; solicitudes.confirmar(c); return 500;
      case 'cancelar': if (!c) return -1; solicitudes.rechazar(c); return 400;
      case 'progreso': return prog && prog.hechos > 0 ? 100 : -1;
      case 'mitad': return prog && porcentaje(prog.hechos, prog.total) >= 40 ? 100 : -1;
      case 'pausado': return prog?.pausado ? 100 : -1;
      case 'pausar': accion('estudio.pausar'); return 600;
      case 'reanudar': accion('estudio.reanudar'); return 600;
      case 'detener': $('es-stop').click(); return 300;
      case 'detener-si': accion('estudio.cancelar'); return 600;
      case 'fin': return fin ? 100 : -1;
      default: return 0;
    }
  }
  return {
    evento(nombre, d) {
      if (nombre === 'estudio.solicitud') crearTarjeta(d);
      else if (nombre === 'estudio.progreso') progreso(d);
      else if (nombre === 'estudio.fin') terminar(d);
    },
    conexion(v) { conectado = v; if (v) recuperar(); pintar(); },
    tarjeta: (id) => tarjetas.get(id)?.el || null,
    obstaculos: () => (panel.hidden ? [] : [panel.getBoundingClientRect()]),
    prueba: prueba ? pasoPrueba : null,
  };
}
