// v1.4 — Delegar desarrollo a Claude Code (contrato app-v1 §v1.4).
// · Tarjeta de confirmación en la conversación al llegar `delegacion.solicitud` (nodo de acción Confirmar/Cancelar):
//   título, instrucción en markdown (editable), destino (proyecto nuevo o repo existente con selector de `proyectos.listar`),
//   rama, permisos plegables y cuenta atrás. NADA se ejecuta hasta un clic real en «Confirmar» (o Enter con el foco puesto
//   en ese botón): los clics sintéticos (`isTrusted:false`) se ignoran, el botón tarda 1,2 s en armarse y nunca recibe el
//   foco automáticamente. Al caducar, la tarjeta queda deshabilitada.
// · Tira HUD «en curso» (fase, herramienta y detalle de `delegacion.progreso`, cronómetro, Detener con confirmación →
//   `delegacion.cancelar`) y, con `delegacion.fin`, la tarjeta de resultado (resumen en markdown, rama, ruta, commits).
// · Panel «Desarrollo» (cabecera) con `delegacion.listar`.
// Todo el texto del backend entra con textContent o por el markdown seguro (md.js); nunca como HTML.
import {renderMarkdown, copiarTexto} from './md.js';

const ARMADO_MS = 1200;          // el botón Confirmar no responde hasta pasado este tiempo (evita clics/Enter arrastrados)
const AVISO_CADUCA_S = 60;       // la cuenta atrás se pone en ámbar
const TIRA_FIN_MS = 15000;       // la tira muestra el resultado este tiempo antes de ocultarse
export const RESULTADOS = {
  ok:             {etq: 'Terminada',      ico: '✓', clase: 'ok'},
  error:          {etq: 'Error',          ico: '✕', clase: 'err'},
  cancelada:      {etq: 'Cancelada',      ico: '■', clase: 'can'},
  tiempo_agotado: {etq: 'Tiempo agotado', ico: '⧗', clase: 'err'},
};
const HERR = {Read: 'Leyendo', Edit: 'Editando', MultiEdit: 'Editando', Write: 'Escribiendo', Glob: 'Buscando archivos', Grep: 'Buscando en el código',
  WebSearch: 'Buscando en la web', WebFetch: 'Leyendo una página', TodoWrite: 'Planificando', Bash: 'Ejecutando', Task: 'Delegando una subtarea'};
const FASES = {inicio: 'Arrancando Claude Code…', texto: 'Pensando…', fin: 'Cerrando…'};

const ICO = {
  codigo: '<path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4M9 2.5l-2 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  editar: '<path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  copiar: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10.5H2.5v-8h8V3" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  candado: '<rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  rama: '<circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="5.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.1v5.8M11.5 7.1c0 2.6-7 1.6-7 3.8" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  carpeta: '<path d="M2 4.5h4l1.4 1.5H14v6.5H2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  reloj: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
};
const svg = (k, cls = '') => `<svg ${cls ? `class="${cls}" ` : ''}viewBox="0 0 16 16" aria-hidden="true">${ICO[k]}</svg>`;
function h(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
const dos = (n) => String(Math.floor(n)).padStart(2, '0');
export function mmss(seg) { seg = Math.max(0, Math.floor(seg)); const hh = Math.floor(seg / 3600); return hh ? `${hh}:${dos(seg / 60 % 60)}:${dos(seg % 60)}` : `${dos(seg / 60)}:${dos(seg % 60)}`; }
export function duracionLegible(s) {
  s = Math.max(0, Math.round(Number(s) || 0));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
/// `jarvis/<slug>-<AAAAMMDD-HHMM>` → slug (para mostrar la ruta si el usuario cambia el destino).
export function slugDeRama(r) { return String(r || '').replace(/^jarvis\//, '').replace(/-\d{8}-\d{4}$/, '') || 'tarea'; }
export function fechaLegible(f) {
  const d = typeof f === 'number' ? new Date(f * 1000) : new Date(f);
  if (!f || isNaN(d)) return '';
  const hoy = new Date(), ayer = new Date(Date.now() - 864e5);
  const hora = d.toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
  if (d.toDateString() === hoy.toDateString()) return `hoy ${hora}`;
  if (d.toDateString() === ayer.toDateString()) return `ayer ${hora}`;
  return d.toLocaleDateString('es', {day: 'numeric', month: 'short'}) + ' ' + hora;
}

export function iniciarDeleg({cmd, errorLegible, agregar, logEl, debug, log, alCambiarTira, prueba}) {
  const $ = (id) => document.getElementById(id);
  const tarjetas = new Map();     // solicitud_id → tarjeta
  let n = 0, curso = null, proyectos = null, pidiendoProy = null, conectado = false, tFinTira = 0, ultimoListado = null;
  const resultados = new Map();   // delegacion_id → tarjeta de resultado (para no duplicarla)

  // ---------- proyectos (selector de repo existente) ----------
  function cargarProyectos(forzar) {
    if (proyectos && !forzar) return Promise.resolve(proyectos);
    if (pidiendoProy) return pidiendoProy;
    pidiendoProy = cmd('proyectos.listar').then((r) => { proyectos = r.proyectos || []; return proyectos; })
      .catch((e) => { log && log(`proyectos.listar error ${e}`); throw e; })
      .finally(() => { pidiendoProy = null; });
    return pidiendoProy;
  }

  // ---------- tarjeta de solicitud ----------
  function crearTarjeta(sol) {
    if (tarjetas.has(sol.solicitud_id)) return;
    const k = ++n;
    const c = {sol, id: sol.solicitud_id, k, estado: 'pendiente', instr: sol.instruccion, editando: false,
      tipo: sol.destino.tipo, repo: sol.destino.tipo === 'existente' ? (sol.destino.repo || null) : null,
      armado: performance.now() + ARMADO_MS, msg: '', msgTipo: ''};
    const el = c.el = h('article', 'dcard');
    el.setAttribute('aria-labelledby', `dc${k}-t`);
    el.innerHTML = `
      <header class="dc-h">${svg('codigo')}<span class="dc-k">DELEGAR A CLAUDE CODE</span><span class="dc-reloj" role="timer" aria-live="off">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" id="dc${k}-t" tabindex="-1"></h3>
      <p class="dc-sub">Jarvis preparó esta tarea de desarrollo. Revísala: <b>no se ejecuta nada hasta que pulses Confirmar.</b></p>
      <p class="dc-sello" role="status" hidden></p>
      <section class="dc-sec dc-ins">
        <div class="dc-sh"><span>INSTRUCCIÓN</span><i class="dc-ed" hidden>EDITADA</i><button type="button" class="mini dc-editar">${svg('editar')}<span>Editar</span></button></div>
        <div class="dc-md md" tabindex="0" aria-label="Instrucción para Claude Code"></div>
        <div class="dc-edit" hidden>
          <textarea class="dc-ta" spellcheck="true" aria-label="Editar la instrucción para Claude Code" maxlength="20000"></textarea>
          <div class="dc-eacc"><small class="dc-cont"></small><button type="button" class="mini dc-desc">Descartar cambios</button><button type="button" class="mini prim dc-listo">Listo</button></div>
        </div>
      </section>
      <fieldset class="dc-sec dc-dest"><legend>DESTINO</legend>
        <label class="dc-op"><input type="radio" name="dst${k}" value="nuevo"><span><b>Proyecto nuevo</b><small class="dc-op-n"></small></span></label>
        <label class="dc-op"><input type="radio" name="dst${k}" value="existente"><span><b>Repo existente</b><small class="dc-op-e"></small></span></label>
        <div class="dc-repos" hidden>
          <input type="search" class="dc-filtro" placeholder="Filtrar repos…" aria-label="Filtrar repos" autocomplete="off">
          <div class="dc-lista" role="radiogroup" aria-label="Repo existente donde trabajará Claude Code"></div>
          <p class="dc-rmsg" role="status"></p>
        </div>
      </fieldset>
      <dl class="dc-meta"><dt>${svg('rama')}Rama</dt><dd><code class="dc-rama"></code></dd><dt>${svg('carpeta')}Directorio</dt><dd><code class="dc-ruta"></code><small class="dc-desde" hidden></small></dd></dl>
      <details class="dc-perm"><summary><span>PERMISOS</span><small class="dc-perm-r"></small></summary>
        <div class="dc-perm-c"><div><b>Permitidos</b><ul class="dc-chips ok"></ul></div><div><b>Prohibidos</b><ul class="dc-chips no"></ul></div></div></details>
      <p class="dc-nota">${svg('candado')}<span>Trabaja solo en ese directorio y hace commits en la rama. Nunca hace push ni merge.</span></p>
      <div class="dc-acc"><p class="dc-msg" role="status" aria-live="polite"></p><button type="button" class="btn sec dc-no">Cancelar</button><button type="button" class="btn prim dc-si">${svg('codigo')}<span>Confirmar</span></button></div>`;
    const q = (s) => el.querySelector(s);
    q('.dc-t').textContent = sol.titulo;
    q('.dc-rama').textContent = sol.destino.rama;
    // permisos
    q('.dc-perm-r').textContent = `${sol.permisos.permitidos.length} permitidos · ${sol.permisos.prohibidos.length} prohibidos`;
    for (const [cl, lista] of [['.dc-chips.ok', sol.permisos.permitidos], ['.dc-chips.no', sol.permisos.prohibidos]]) {
      const ul = q(cl);
      for (const p of lista) { const li = h('li'); li.appendChild(h('code', null, p)); ul.appendChild(li); }
      if (!lista.length) ul.appendChild(h('li', 'vacio', '—'));
    }
    pintarInstr(c);
    // destino
    for (const r of el.querySelectorAll(`input[name=dst${k}]`)) {
      r.checked = r.value === c.tipo;
      r.addEventListener('change', () => { if (r.checked) elegirTipo(c, r.value); });
    }
    q('.dc-filtro').addEventListener('input', () => pintarRepos(c));
    q('.dc-filtro').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    // edición
    q('.dc-editar').addEventListener('click', () => editar(c, true));
    q('.dc-listo').addEventListener('click', () => terminarEdicion(c, true));
    q('.dc-desc').addEventListener('click', () => terminarEdicion(c, false));
    const ta = q('.dc-ta');
    ta.addEventListener('input', () => contar(c));
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); terminarEdicion(c, false); q('.dc-editar').focus(); }
      e.stopPropagation();   // Ctrl+Espacio, Esc, etc. no llegan a los atajos globales mientras se edita
    });
    // acciones: Confirmar SOLO con un clic real (o Enter/Espacio con el foco en el botón, que el navegador convierte en clic real)
    q('.dc-si').addEventListener('click', (e) => { if (!e.isTrusted) return; confirmar(c); });
    q('.dc-no').addEventListener('click', (e) => { if (!e.isTrusted) return; rechazar(c); });
    tarjetas.set(c.id, c);
    agregar(el);
    if (c.tipo === 'existente') elegirTipo(c, 'existente', true); else pintarDestino(c);
    pintar(c);
    setTimeout(() => pintar(c), ARMADO_MS + 30);
    // tarjeta alta: se lee desde su inicio
    requestAnimationFrame(() => { if (el.offsetHeight > logEl.clientHeight * 0.7) logEl.scrollTop = Math.max(0, el.offsetTop - logEl.offsetTop - 12); });
    log && log(`delegacion.solicitud ${c.id} destino=${c.tipo} caduca_en=${Math.round(restante(c))}s`);
  }
  const restante = (c) => c.sol.caduca_ts - Date.now() / 1000;
  function pintarInstr(c) {
    const md = c.el.querySelector('.dc-md');
    md.replaceChildren(renderMarkdown(c.instr));
    c.el.querySelector('.dc-ed').hidden = c.instr.trim() === c.sol.instruccion.trim();
  }
  function contar(c) {
    const ta = c.el.querySelector('.dc-ta'), m = ta.value.length;
    const cont = c.el.querySelector('.dc-cont');
    cont.textContent = `${m.toLocaleString('es')} / 20 000`;
    cont.classList.toggle('mal', !ta.value.trim());
    c.el.querySelector('.dc-listo').disabled = !ta.value.trim();
  }
  function editar(c, foco) {
    if (c.estado !== 'pendiente' || c.editando) return;
    c.editando = true;
    const ta = c.el.querySelector('.dc-ta');
    ta.value = c.instr;
    c.el.querySelector('.dc-edit').hidden = false;
    c.el.querySelector('.dc-md').hidden = true;
    c.el.querySelector('.dc-editar').hidden = true;
    ta.style.height = Math.min(Math.max(220, ta.scrollHeight + 4), Math.round(innerHeight * 0.5)) + 'px';
    contar(c);
    if (foco) { ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0; }
  }
  function terminarEdicion(c, guardar) {
    if (!c.editando) return;
    const v = c.el.querySelector('.dc-ta').value;
    if (guardar && v.trim()) c.instr = v;
    c.editando = false;
    c.el.querySelector('.dc-edit').hidden = true;
    c.el.querySelector('.dc-md').hidden = false;
    c.el.querySelector('.dc-editar').hidden = c.estado !== 'pendiente';
    pintarInstr(c);
  }
  async function elegirTipo(c, tipo, inicial) {
    c.tipo = tipo;
    for (const r of c.el.querySelectorAll(`input[name=dst${c.k}]`)) r.checked = r.value === tipo;
    const box = c.el.querySelector('.dc-repos');
    box.hidden = tipo !== 'existente';
    pintarDestino(c);
    if (tipo !== 'existente') { pintar(c); return; }
    const msg = c.el.querySelector('.dc-rmsg');
    if (!proyectos) { msg.textContent = 'Buscando tus repos…'; msg.className = 'dc-rmsg'; }
    try { await cargarProyectos(); }
    catch (e) { msg.textContent = 'No pude listar tus repos: ' + errorLegible(e); msg.className = 'dc-rmsg err'; pintar(c); return; }
    // preselección: el repo que propuso Jarvis (por ruta o nombre)
    if (inicial && c.repo) {
      const p = proyectos.find((x) => x.ruta === c.repo || x.nombre === c.repo || c.repo.endsWith('/' + x.nombre));
      if (p) c.repo = p.ruta;
    }
    pintarRepos(c);
    pintarDestino(c);
    pintar(c);
  }
  function pintarRepos(c) {
    const lista = c.el.querySelector('.dc-lista'), msg = c.el.querySelector('.dc-rmsg');
    const f = c.el.querySelector('.dc-filtro').value.trim().toLowerCase();
    const todos = proyectos || [];
    const vis = todos.filter((p) => !f || p.nombre.toLowerCase().includes(f) || p.ruta.toLowerCase().includes(f));
    lista.replaceChildren();
    for (const p of vis) {
      const lab = h('label', 'dc-repo');
      const r = h('input'); r.type = 'radio'; r.name = `repo${c.k}`; r.value = p.ruta; r.checked = c.repo === p.ruta;
      r.disabled = c.estado !== 'pendiente';
      r.addEventListener('change', () => { if (r.checked) { c.repo = p.ruta; pintarDestino(c); pintar(c); } });
      const nom = h('span', 'dc-rn', p.nombre), ruta = h('code', null, p.ruta), tag = h('i', 'tag t-' + p.tipo, p.tipo === 'jarvis' ? 'jarvis' : 'repo');
      tag.title = p.tipo === 'jarvis' ? 'Proyecto creado por Jarvis (~/jarvis-proyectos)' : 'Repo git de tu carpeta personal';
      lab.append(r, nom, tag, ruta);
      lista.appendChild(lab);
    }
    // el elegido siempre visible aunque el filtro no lo incluya
    if (c.repo && !vis.some((p) => p.ruta === c.repo)) {
      const p = todos.find((x) => x.ruta === c.repo);
      if (p) { const s = h('p', 'dc-rsel'); s.textContent = `Elegido: ${p.nombre}`; lista.prepend(s); }
    }
    msg.className = 'dc-rmsg';
    msg.textContent = !todos.length ? 'No encontré repos git en tu carpeta personal.'
      : !vis.length ? 'Ningún repo coincide con el filtro.' : `${vis.length} de ${todos.length} repos`;
    const sel = lista.querySelector('input:checked');
    if (sel && c.estado === 'pendiente') requestAnimationFrame(() => { const l = sel.closest('label'); lista.scrollTop = Math.max(0, l.offsetTop - lista.offsetTop - 40); });
  }
  // texto de cada opción y del directorio según el destino elegido
  function pintarDestino(c) {
    const s = c.sol, slug = slugDeRama(s.destino.rama), q = (x) => c.el.querySelector(x);
    const rutaNuevo = s.destino.tipo === 'nuevo' ? s.destino.ruta : `~/jarvis-proyectos/${slug}`;
    q('.dc-op-n').textContent = `Se crea en ${rutaNuevo} con git init`;
    q('.dc-op-e').textContent = 'En un worktree aislado: tu copia de trabajo no se toca';
    let ruta;
    if (c.tipo === 'nuevo') ruta = rutaNuevo;
    else if (s.destino.tipo === 'existente' && c.repo === (proyectos?.find((p) => p.ruta === s.destino.repo || p.nombre === s.destino.repo)?.ruta ?? s.destino.repo)) ruta = s.destino.ruta;
    else ruta = `~/jarvis-personal/delegaciones/${slug}`;
    const repo = c.tipo === 'existente' ? (proyectos?.find((p) => p.ruta === c.repo)?.ruta || c.repo) : null;
    q('.dc-ruta').textContent = c.tipo === 'existente' && !repo ? 'elige un repo' : ruta;
    q('.dc-ruta').classList.toggle('falta', c.tipo === 'existente' && !repo);
    const desde = q('.dc-desde');
    desde.hidden = !(c.tipo === 'existente' && repo);
    desde.textContent = repo ? `worktree desde ${repo}` : '';
  }
  function pintar(c) {
    const el = c.el, q = (x) => el.querySelector(x), pend = c.estado === 'pendiente';
    el.dataset.e = c.estado;
    const r = restante(c);
    const reloj = q('.dc-reloj');
    reloj.hidden = !pend && c.estado !== 'enviando';
    reloj.lastChild.textContent = r > 0 ? `caduca en ${mmss(r)}` : 'caducada';
    reloj.classList.toggle('urg', r <= AVISO_CADUCA_S);
    reloj.title = 'La solicitud caduca a las ' + new Date(c.sol.caduca_ts * 1000).toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
    const armado = performance.now() >= c.armado;
    const faltaRepo = c.tipo === 'existente' && !c.repo;
    const si = q('.dc-si');
    si.disabled = !pend || !conectado || !armado || faltaRepo;
    si.lastChild.textContent = c.estado === 'enviando' ? 'Confirmando…' : 'Confirmar';
    q('.dc-no').disabled = !pend || !conectado;
    q('.dc-editar').hidden = !pend || c.editando;
    for (const i of el.querySelectorAll('input, .dc-ta, .dc-listo, .dc-desc')) i.disabled = !pend;
    const SELLOS = {
      confirmada: ['✓ Confirmada — Claude Code está trabajando en ella.', 'ok'],
      rechazada: ['Cancelada — no se ejecutó nada.', 'info'],
      caducada: ['Caducada — no se ejecutó nada. Si aún la quieres, pídesela de nuevo a Jarvis.', 'warn'],
      invalida: ['Esta solicitud ya no es válida (caducó o ya se respondió). No se ejecutó nada.', 'warn'],
    };
    const sello = q('.dc-sello'), se = SELLOS[c.estado];
    sello.hidden = !se;
    if (se) { sello.textContent = se[0]; sello.dataset.t = se[1]; }
    q('.dc-sub').hidden = !!se;
    q('.dc-acc').hidden = !!se;
    q('.dc-dest').classList.toggle('cerrado', !pend && c.estado !== 'enviando');
    const msg = q('.dc-msg');
    msg.textContent = c.msg || (faltaRepo && pend ? 'Elige el repo donde trabajará.' : (!conectado && pend ? 'Sin conexión con Jarvis.' : ''));
    msg.dataset.t = c.msg ? c.msgTipo : 'info';
  }
  function caducar(c) {
    if (c.estado !== 'pendiente') return;
    terminarEdicion(c, true);
    c.estado = 'caducada'; c.msg = '';
    pintar(c);
    log && log(`delegacion.solicitud ${c.id} caducada`);
  }
  async function confirmar(c) {
    if (c.estado !== 'pendiente' || !conectado || performance.now() < c.armado) return false;
    if (restante(c) <= 0) { caducar(c); return false; }
    if (c.editando) terminarEdicion(c, true);
    const instr = c.instr;
    if (!instr.trim()) { c.msg = 'La instrucción no puede quedar vacía.'; c.msgTipo = 'err'; pintar(c); return false; }
    if (c.tipo === 'existente' && !c.repo) { pintar(c); return false; }
    const datos = {solicitud_id: c.sol.solicitud_id, nonce: c.sol.nonce, aprobado: true};
    if (instr.trim() !== c.sol.instruccion.trim()) datos.instruccion = instr;
    const orig = c.sol.destino;
    const cambio = c.tipo !== orig.tipo || (c.tipo === 'existente' && c.repo !== (proyectos?.find((p) => p.ruta === orig.repo || p.nombre === orig.repo)?.ruta ?? orig.repo));
    if (cambio) datos.destino = c.tipo === 'existente' ? {tipo: 'existente', repo: c.repo} : {tipo: 'nuevo'};
    c.estado = 'enviando'; c.msg = ''; pintar(c);
    try {
      const r = await cmd('delegacion.responder', datos);
      c.estado = 'confirmada'; pintar(c);
      const ruta = c.el.querySelector('.dc-ruta').textContent;
      empezarCurso({delegacion_id: r?.delegacion_id || null, titulo: c.sol.titulo, rama: c.sol.destino.rama, ruta, inicio_ts: Date.now() / 1000});
      log && log(`delegacion.responder ${c.id} aprobado editada=${!!datos.instruccion} destino=${datos.destino ? JSON.stringify(datos.destino) : 'igual'} → ${r?.delegacion_id || '-'}`);
      return true;
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'invalido') { c.estado = restante(c) <= 0 ? 'caducada' : 'invalida'; c.msg = ''; }
      else { c.estado = 'pendiente'; c.msg = cod === 'ocupado' ? 'Ya hay una delegación en curso: espera a que termine o detenla.' : errorLegible(e); c.msgTipo = 'err'; }
      pintar(c);
      log && log(`delegacion.responder ${c.id} error ${cod}`);
      return false;
    }
  }
  async function rechazar(c) {
    if (c.estado !== 'pendiente' || !conectado) return;
    terminarEdicion(c, false);
    c.estado = 'enviando'; pintar(c);
    try { await cmd('delegacion.responder', {solicitud_id: c.sol.solicitud_id, nonce: c.sol.nonce, aprobado: false}); c.estado = 'rechazada'; }
    catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'invalido') c.estado = restante(c) <= 0 ? 'caducada' : 'invalida';
      else { c.estado = 'pendiente'; c.msg = errorLegible(e); c.msgTipo = 'err'; }
    }
    pintar(c);
  }

  // ---------- tira «en curso» ----------
  const tira = $('dtira');
  function empezarCurso(e) {
    clearTimeout(tFinTira);
    const prev = curso && !curso.fin && (!e.delegacion_id || curso.id === e.delegacion_id || !curso.id) ? curso : null;
    curso = {id: e.delegacion_id || prev?.id || null, titulo: e.titulo || prev?.titulo || 'Delegación en curso', rama: e.rama || prev?.rama || '',
      ruta: e.ruta || e.destino?.ruta || prev?.ruta || '', t0: (Number(e.inicio_ts) || Date.now() / 1000) * 1000,
      fase: e.fase || prev?.fase || 'inicio', herramienta: e.herramienta ?? prev?.herramienta ?? null, detalle: e.detalle ?? prev?.detalle ?? null,
      pasos: prev?.pasos || [], fin: null, confirmando: false};
    if (prev) curso.t0 = Math.min(curso.t0, prev.t0);
    $('dt-tit').textContent = curso.titulo;
    $('dt-rama').textContent = curso.rama;
    $('dt-rama').title = curso.ruta ? `Directorio: ${curso.ruta}` : '';
    $('dt-conf').hidden = true;
    $('dt-msg').textContent = '';
    pintarTira();
  }
  function progreso(d) {
    if (curso?.fin && curso.id === d.delegacion_id) return;            // progreso rezagado de una que ya terminó
    if (!curso || curso.fin || (curso.id && curso.id !== d.delegacion_id)) empezarCurso({delegacion_id: d.delegacion_id});
    curso.id = curso.id || d.delegacion_id;
    // la herramienta anterior pasa al rastro (las 3 últimas, atenuadas)
    if (curso.herramienta) { curso.pasos.push({h: curso.herramienta, d: curso.detalle}); if (curso.pasos.length > 3) curso.pasos.shift(); }
    curso.fase = d.fase;
    curso.herramienta = d.fase === 'herramienta' ? (d.herramienta || '?') : null;
    curso.detalle = d.detalle || null;
    pintarTira();
  }
  function pintarTira() {
    const vis = !!curso;
    if (tira.hidden === vis) { tira.hidden = !vis; alCambiarTira && alCambiarTira(); }
    pintarBoton();
    if (!curso) return;
    tira.dataset.r = curso.fin ? (RESULTADOS[curso.fin.resultado]?.clase || 'err') : 'curso';
    const herr = $('dt-herr'), txt = $('dt-txt'), det = $('dt-det');
    if (curso.fin) {
      const R = RESULTADOS[curso.fin.resultado] || RESULTADOS.error;
      $('dt-k').textContent = `CLAUDE CODE · ${R.etq.toUpperCase()}`;
      herr.hidden = true;
      txt.textContent = `${R.ico} ${R.etq} · ${curso.fin.commits.length} commit${curso.fin.commits.length === 1 ? '' : 's'} · ${curso.fin.archivos_cambiados} archivo${curso.fin.archivos_cambiados === 1 ? '' : 's'}`;
      det.hidden = true;
      $('dt-crono').textContent = mmss(curso.fin.duracion_s);
      $('dt-stop').hidden = true; $('dt-ver').hidden = !resultados.has(curso.fin.delegacion_id); $('dt-x').hidden = false;
      $('dt-pasos').replaceChildren();
      return;
    }
    $('dt-k').textContent = 'CLAUDE CODE · DESARROLLANDO';
    $('dt-stop').hidden = curso.confirmando; $('dt-ver').hidden = true; $('dt-x').hidden = true;
    $('dt-stop').disabled = !conectado || !curso.id;
    const hh = curso.herramienta;
    herr.hidden = !hh; herr.textContent = hh || '';
    txt.textContent = hh ? (HERR[hh] || `Usando ${hh}`) + '…' : (FASES[curso.fase] || 'Trabajando…');
    det.hidden = !curso.detalle; det.textContent = curso.detalle || '';
    det.title = curso.detalle || '';
    const ol = $('dt-pasos'); ol.replaceChildren();
    for (const p of curso.pasos) { const li = h('li'); li.appendChild(h('code', null, p.h)); if (p.d) li.appendChild(h('span', null, p.d)); ol.appendChild(li); }
    reloj();
  }
  function reloj() { if (curso && !curso.fin) $('dt-crono').textContent = mmss((Date.now() - curso.t0) / 1000); pintarBoton(); }
  function terminar(f) {
    if (curso?.fin && curso.id === f.delegacion_id) return;            // fin repetido
    if (!curso || curso.fin || (curso.id && curso.id !== f.delegacion_id)) empezarCurso({delegacion_id: f.delegacion_id, rama: f.rama, ruta: f.ruta});
    curso.id = f.delegacion_id; curso.fin = f; curso.confirmando = false;
    $('dt-conf').hidden = true;
    tarjetaResultado(f, curso.titulo === 'Delegación en curso' ? null : curso.titulo);
    pintarTira();
    clearTimeout(tFinTira);
    tFinTira = setTimeout(cerrarTira, TIRA_FIN_MS);
    if (!$('pdes').hidden) listar();
    log && log(`delegacion.fin ${f.delegacion_id} ${f.resultado} commits=${f.commits.length} archivos=${f.archivos_cambiados}`);
  }
  function cerrarTira() { clearTimeout(tFinTira); if (curso && !curso.fin) return; curso = null; pintarTira(); }
  function pedirDetener() {
    if (!curso || curso.fin || !curso.id) return;
    curso.confirmando = true; $('dt-conf').hidden = false; $('dt-stop').hidden = true;
    $('dt-no').focus();
  }
  async function detener() {
    if (!curso || curso.fin || !curso.id) return;
    $('dt-si').disabled = true;
    try {
      const r = await cmd('delegacion.cancelar', {delegacion_id: curso.id});
      $('dt-msg').textContent = r?.cancelada ? 'Deteniendo…' : 'Ya había terminado.';
    } catch (e) { $('dt-msg').textContent = errorLegible(e); }
    finally { $('dt-si').disabled = false; if (curso) { curso.confirmando = false; $('dt-conf').hidden = true; pintarTira(); } }
  }
  $('dt-stop').addEventListener('click', pedirDetener);
  $('dt-no').addEventListener('click', () => { if (curso) curso.confirmando = false; $('dt-conf').hidden = true; pintarTira(); $('dt-stop').focus(); });
  $('dt-si').addEventListener('click', (e) => { if (e.isTrusted) detener(); });
  $('dt-x').addEventListener('click', cerrarTira);
  $('dt-ver').addEventListener('click', () => { const r = curso?.fin && resultados.get(curso.fin.delegacion_id); if (r) { r.scrollIntoView({block: 'start', behavior: 'smooth'}); r.querySelector('h3')?.focus({preventScroll: true}); } });
  tira.addEventListener('keydown', (e) => { if (e.key === 'Escape' && curso?.confirmando) { e.preventDefault(); e.stopPropagation(); $('dt-no').click(); } });

  // ---------- tarjeta de resultado ----------
  function tarjetaResultado(f, titulo) {
    if (resultados.has(f.delegacion_id)) return resultados.get(f.delegacion_id);
    const R = RESULTADOS[f.resultado] || RESULTADOS.error;
    const el = h('article', 'dres');
    el.dataset.r = R.clase;
    el.innerHTML = `<header class="dc-h">${svg('codigo')}<span class="dc-k">CLAUDE CODE</span><span class="dr-badge"></span><span class="dr-dur">${svg('reloj')}<span></span></span></header>
      <h3 class="dc-t" tabindex="-1"></h3><div class="dr-res md"></div>
      <dl class="dc-meta"><dt>${svg('rama')}Rama</dt><dd><code class="dr-rama"></code></dd><dt>${svg('carpeta')}Ruta</dt><dd class="dr-rutad"><code class="dr-ruta"></code><button type="button" class="mini dr-cp">${svg('copiar')}<span>Copiar ruta</span></button></dd></dl>
      <div class="dr-commits"><b class="dr-cn"></b><ul></ul></div>`;
    const q = (s) => el.querySelector(s);
    q('.dr-badge').textContent = `${R.ico} ${R.etq.toUpperCase()}`;
    q('.dr-dur').lastChild.textContent = duracionLegible(f.duracion_s);
    q('.dc-t').textContent = titulo || 'Delegación a Claude Code';
    if (f.resumen.trim()) q('.dr-res').appendChild(renderMarkdown(f.resumen)); else q('.dr-res').remove();
    q('.dr-rama').textContent = f.rama || '—';
    q('.dr-ruta').textContent = f.ruta || '—';
    const cp = q('.dr-cp');
    cp.hidden = !f.ruta;
    cp.addEventListener('click', async () => { const ok = await copiarTexto(f.ruta); cp.lastChild.textContent = ok ? 'Copiada ✓' : 'No se pudo copiar'; setTimeout(() => { cp.lastChild.textContent = 'Copiar ruta'; }, 1800); });
    q('.dr-cn').textContent = `${f.commits.length} commit${f.commits.length === 1 ? '' : 's'} · ${f.archivos_cambiados} archivo${f.archivos_cambiados === 1 ? '' : 's'} cambiado${f.archivos_cambiados === 1 ? '' : 's'}`;
    const ul = q('.dr-commits ul');
    for (const cm of f.commits.slice(0, 30)) { const li = h('li'); li.appendChild(h('code', null, cm.sha.slice(0, 7))); li.lastChild.title = cm.sha; li.appendChild(h('span', null, cm.mensaje)); ul.appendChild(li); }
    if (f.commits.length > 30) ul.appendChild(h('li', 'mas', `y ${f.commits.length - 30} más`));
    if (!f.commits.length) ul.remove();
    resultados.set(f.delegacion_id, el);
    agregar(el);
    requestAnimationFrame(() => { if (el.offsetHeight > logEl.clientHeight * 0.7) logEl.scrollTop = Math.max(0, el.offsetTop - logEl.offsetTop - 12); });
    return el;
  }

  // ---------- botón de cabecera y panel «Desarrollo» ----------
  const btn = $('des'), dlg = $('pdes'), velo = $('dvelo');
  let focoAntes = null;
  function pintarBoton() {
    const e = curso ? (curso.fin ? (RESULTADOS[curso.fin.resultado]?.clase || 'err') : 'curso') : 'na';
    btn.dataset.e = e;
    const t = btn.querySelector('.dest');
    t.hidden = e === 'na';
    t.textContent = e === 'curso' ? mmss((Date.now() - curso.t0) / 1000) : (curso?.fin ? RESULTADOS[curso.fin.resultado]?.etq || '' : '');
    btn.setAttribute('aria-label', e === 'curso' ? `Desarrollo: Claude Code trabajando (${t.textContent})` : 'Desarrollo: historial de delegaciones a Claude Code');
  }
  async function listar() {
    const c = $('pdes-c');
    if (!ultimoListado) c.replaceChildren(h('p', 'dh-vacio', 'Cargando…'));
    try {
      const r = await cmd('delegacion.listar');
      ultimoListado = r;
      if (r.en_curso && (!curso || curso.fin)) empezarCurso(r.en_curso);
      pintarListado(r);
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      c.replaceChildren(h('p', 'dh-vacio err', cod === 'desconocido' ? 'Esta versión de Jarvis aún no admite delegar desarrollo.' : 'No pude cargar el historial: ' + errorLegible(e)));
    }
  }
  function pintarListado(r) {
    const c = $('pdes-c'); c.replaceChildren();
    if (r.en_curso) {
      const e = r.en_curso, b = h('div', 'dh-curso');
      b.innerHTML = `<span class="dt-giro" aria-hidden="true"></span><div><small>EN CURSO</small><b></b><span></span></div>`;
      b.querySelector('b').textContent = e.titulo || e.delegacion_id;
      b.querySelector('span:last-child').textContent = [e.herramienta, e.detalle].filter(Boolean).join(' · ') || 'Trabajando…';
      c.appendChild(b);
    }
    if (!r.historial.length) {
      const p = h('p', 'dh-vacio');
      p.innerHTML = 'Aún no has delegado ningún desarrollo.<br>Pídeselo a Jarvis: <b>«desarróllame …»</b>. Siempre te pedirá confirmación.';
      c.appendChild(p);
      return;
    }
    const ol = h('ol', 'dh-lista');
    for (const it of r.historial) {
      const R = RESULTADOS[it.resultado] || RESULTADOS.error;
      const li = h('li', 'dh-i');
      li.dataset.r = R.clase;
      li.innerHTML = `<div class="dh-1"><span class="dr-badge"></span><b class="dh-t"></b><time></time></div><div class="dh-2"><span class="dh-dest"></span><code class="dh-rama"></code></div>`;
      li.querySelector('.dr-badge').textContent = `${R.ico} ${R.etq}`;
      li.querySelector('.dh-t').textContent = it.titulo || it.delegacion_id;
      li.querySelector('time').textContent = fechaLegible(it.fecha);
      const de = it.destino || {};
      li.querySelector('.dh-dest').textContent = (de.tipo === 'existente' ? 'Repo existente · ' : de.tipo === 'nuevo' ? 'Proyecto nuevo · ' : '') + (de.repo || de.ruta || '');
      li.querySelector('.dh-rama').textContent = it.rama || '';
      const extra = [];
      if (Array.isArray(it.commits)) extra.push(`${it.commits.length} commit${it.commits.length === 1 ? '' : 's'}`);
      if (it.resumen?.trim() || extra.length) {
        const d = h('details', 'dh-det'), s = h('summary', null, 'Resumen' + (extra.length ? ' · ' + extra.join(' · ') : ''));
        d.appendChild(s);
        const md = h('div', 'md'); md.appendChild(renderMarkdown(it.resumen || ''));
        d.appendChild(md);
        if (Array.isArray(it.commits) && it.commits.length) {
          const ul = h('ul', 'dh-commits');
          for (const cm of it.commits.slice(0, 20)) { const x = h('li'); x.appendChild(h('code', null, String(cm.sha).slice(0, 7))); x.appendChild(h('span', null, cm.mensaje)); ul.appendChild(x); }
          d.appendChild(ul);
        }
        li.appendChild(d);
      }
      ol.appendChild(li);
    }
    c.appendChild(ol);
  }
  function abrir() {
    if (!dlg.hidden) return;
    focoAntes = document.activeElement;
    dlg.hidden = false; velo.hidden = false; btn.setAttribute('aria-expanded', 'true');
    $('pdes-x').focus();
    listar();
  }
  function cerrar() {
    if (dlg.hidden) return false;
    dlg.hidden = true; velo.hidden = true; btn.setAttribute('aria-expanded', 'false');
    (focoAntes && document.contains(focoAntes) ? focoAntes : btn).focus();
    return true;
  }
  btn.addEventListener('click', () => (dlg.hidden ? abrir() : cerrar()));
  $('pdes-x').addEventListener('click', cerrar);
  $('pdes-act').addEventListener('click', listar);
  velo.addEventListener('click', cerrar);
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrar(); }
    else if (e.key === 'Tab') {
      const f = [...dlg.querySelectorAll('button, summary, [tabindex="0"]')].filter((x) => x.offsetParent);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)?.focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
    }
  });

  // ---------- reloj común (cuenta atrás y cronómetro) ----------
  setInterval(() => {
    for (const c of tarjetas.values()) {
      if (c.estado !== 'pendiente') continue;
      if (restante(c) <= 0) caducar(c); else pintar(c);
    }
    reloj();
  }, 1000);

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  const ultima = () => [...tarjetas.values()].at(-1);
  function pasoPrueba(accion, arg) {
    const c = ultima();
    switch (accion) {
      case 'solicitud': return c && c.estado === 'pendiente' && performance.now() >= c.armado ? 100 : -1;   // espera a que llegue (y se arme)
      case 'editar': if (!c) return -1; editar(c, true); c.el.scrollIntoView({block: 'start'}); return 300;
      case 'escribir': { if (!c?.editando) return -1; const ta = c.el.querySelector('.dc-ta'); ta.value = ta.value.replace(/\n## Reglas/, `\n${arg}\n\n## Reglas`); contar(c); ta.focus(); const i = ta.value.indexOf(arg); ta.setSelectionRange(i, i + arg.length); ta.scrollTop = Math.max(0, ta.scrollHeight * (i / ta.value.length) - 80); return 300; }
      case 'listo': if (!c) return -1; terminarEdicion(c, true); return 200;
      case 'existente': if (!c) return -1; elegirTipo(c, 'existente'); return 600;
      case 'nuevo': if (!c) return -1; elegirTipo(c, 'nuevo'); return 300;
      case 'filtro': if (!c) return -1; c.el.querySelector('.dc-filtro').value = arg || ''; pintarRepos(c); return 200;
      case 'repo': { if (!c || !proyectos) return -1; const p = proyectos[Number(arg) || 0]; if (p) { c.repo = p.ruta; pintarRepos(c); pintarDestino(c); pintar(c); } return 300; }
      case 'permisos': if (!c) return -1; c.el.querySelector('.dc-perm').open = arg !== '0'; return 200;
      case 'ver': {   // desplaza el panel a la tarjeta: inicio, «fin» o una sección («destino», «perm»)
        if (!c) return -1;
        const el = arg === 'destino' ? c.el.querySelector('.dc-dest') : arg === 'perm' ? c.el.querySelector('.dc-perm') : c.el;
        const top = arg === 'fin' ? c.el.offsetTop + c.el.offsetHeight - logEl.clientHeight + 12 : el.getBoundingClientRect().top - logEl.getBoundingClientRect().top + logEl.scrollTop - 12;
        logEl.style.scrollBehavior = 'auto'; logEl.scrollTop = Math.max(0, top); logEl.style.scrollBehavior = '';
        return 300;
      }
      // prueba de extremo a extremo: equivale al clic del usuario (este camino solo existe con JARVIS_UI_AUTOTEST)
      case 'confirmar': if (!c || c.estado !== 'pendiente' || performance.now() < c.armado) return -1; confirmar(c); return 500;
      case 'cancelar': if (!c) return -1; rechazar(c); return 400;
      case 'caducada': return c && c.estado === 'caducada' ? 100 : -1;
      case 'progreso': return curso && !curso.fin && curso.herramienta && (!arg || curso.pasos.length >= Number(arg)) ? 100 : -1;
      case 'detener': if (!curso || curso.fin) return -1; pedirDetener(); return 300;
      case 'detener-si': if (!curso?.confirmando) return -1; detener(); return 400;
      case 'fin': return curso?.fin ? 100 : -1;
      case 'resultado': { const r = curso?.fin && resultados.get(curso.fin.delegacion_id); if (!r) return -1; logEl.scrollTop = Math.max(0, r.offsetTop - logEl.offsetTop - 12); return 300; }
      case 'cerrartira': cerrarTira(); return 300;
      default: return 0;
    }
  }

  return {
    evento(nombre, d) {
      if (nombre === 'delegacion.solicitud') crearTarjeta(d);
      else if (nombre === 'delegacion.progreso') progreso(d);
      else if (nombre === 'delegacion.fin') terminar(d);
    },
    conexion(c) {
      conectado = c;
      for (const t of tarjetas.values()) pintar(t);
      if (curso) pintarTira();
      if (c) {
        proyectos = null;
        // recupera una delegación en curso (p. ej. si la app se abrió con Claude Code ya trabajando)
        cmd('delegacion.listar').then((r) => { ultimoListado = r; if (r.en_curso && (!curso || curso.fin)) empezarCurso(r.en_curso); }).catch(() => {});
      }
    },
    abrir, cerrar, abierto: () => !dlg.hidden,
    tarjeta: (id) => tarjetas.get(id)?.el || null,   // v1.9: atención inmediata
    obstaculos: () => (tira.hidden ? [] : [tira.getBoundingClientRect()]),
    reservaArriba: () => (tira.hidden ? 0 : Math.max(0, tira.getBoundingClientRect().bottom - 56 + 6)),
    prueba: prueba ? pasoPrueba : null,
  };
}
