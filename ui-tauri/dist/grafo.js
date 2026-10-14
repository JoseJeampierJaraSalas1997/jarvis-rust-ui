// Grafo REAL de memoria (contrato app-v1 §v1.2): pide `memoria.grafo` al conectar y en cada `memoria.cambio`,
// se lo pasa a la escena 3D y dibuja en el DOM lo que tiene que ser legible: etiquetas (sin solaparse: las que
// no caben se ocultan y aparecen al pasar el ratón), «yo», leyenda por tipo, texto de grafo vacío y el
// tooltip/panel con el `detalle` del nodo (hover = vista previa, clic = fijado; Esc o clic fuera lo cierra).
// Todo el texto del backend entra con textContent (nunca HTML).
// v1.13: nodos `especialista` (equipo de especialistas) con el color y el icono de cada uno (validados en Rust) y entrada «Equipo» en la
// leyenda; sus tareas recientes son nodos `tarea` enlazados a él.
// v1.15: con `centro` (nodo.js), el clic en un nodo ya no abre el tooltip fijado: el centro del grafo se transforma en el panel con su
// detalle (`memoria.nodo`); el nodo y sus relacionados se resaltan y, mientras el panel está abierto, el hover solo resalta (sin tooltip).
import {iconoSvg, colorDe} from './especialistas.js';

export const TIPOS = {
  yo:       {nombre: 'Tú',       plural: 'Tú',        col: '#E6FBFF', forma: 'yo'},
  dato:     {nombre: 'Dato',     plural: 'Datos',     col: '#00E5B0', forma: 'circulo'},
  skill:    {nombre: 'Skill',    plural: 'Skills',    col: '#FFC24A', forma: 'rombo'},
  sesion:   {nombre: 'Sesión',   plural: 'Sesiones',  col: '#6FA8FF', forma: 'cuadro'},
  proyecto: {nombre: 'Proyecto', plural: 'Proyectos', col: '#B48CFF', forma: 'hex'},
  tarea:    {nombre: 'Tarea',    plural: 'Tareas',    col: '#FF8A5B', forma: 'tri'},   // v1.4: delegaciones a Claude Code
  // v1.9: lo que aprendió el estudio de carpetas
  tema:      {nombre: 'Tema',      plural: 'Temas',      col: '#FF6FB5', forma: 'estrella'},
  persona:   {nombre: 'Persona',   plural: 'Personas',   col: '#9BE36B', forma: 'persona'},
  documento: {nombre: 'Documento', plural: 'Documentos', col: '#C9D6DF', forma: 'doc'},
  especialista: {nombre: 'Especialista', plural: 'Equipo', col: '#8FB4FF', forma: 'equipo'},   // v1.13 (cada uno con su color)
  pagina:    {nombre: 'Página',    plural: 'Páginas',    col: '#4FC8FF', forma: 'globo'},   // v1.18: lo que navegas (sus temas: `tema`)
};
const NUEVOS_V19 = ['tema', 'persona', 'documento', 'especialista', 'pagina'];
const ORDEN_LEY = ['dato', 'skill', 'sesion', 'proyecto', 'tarea', 'tema', 'pagina', 'persona', 'documento', 'especialista'];
// prioridad para mostrar etiqueta cuando no caben todas
const PRIO = {especialista: 0, proyecto: 0, tarea: 1, tema: 2, persona: 3, dato: 4, documento: 5, pagina: 5, skill: 6, sesion: 7};
/** Color de un nodo: el suyo (especialista) o el de su tipo. */
const colNodo = (n) => (n?.tipo === 'especialista' && n.color ? colorDe(n.color) : TIPOS[n?.tipo]?.col || '#9FC3CF');
const MAX_ETQ = 26;

export function icono(forma, col) {
  const f = {
    circulo: '<circle cx="6" cy="6" r="4"/>',
    rombo: '<path d="M6 1.5L10.5 6 6 10.5 1.5 6z"/>',
    cuadro: '<rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1"/>',
    hex: '<path d="M6 1l4.3 2.5v5L6 11 1.7 8.5v-5z"/>',
    tri: '<path d="M6 1.3L10.8 10H1.2z"/>',
    estrella: '<path d="M6 .9l1.5 3.3 3.6.4-2.7 2.4.8 3.6L6 8.8l-3.2 1.8.8-3.6L.9 4.6l3.6-.4z"/>',
    persona: '<circle cx="6" cy="3.6" r="2.3"/><path d="M1.6 11a4.4 4.4 0 018.8 0z"/>',
    doc: '<path d="M2.6 1h4.6l2.2 2.2V11H2.6z"/>',
    yo: '<circle cx="6" cy="6" r="4.5" fill="none" stroke-width="1.4"/><circle cx="6" cy="6" r="1.8"/>',
    globo: '<circle cx="6" cy="6" r="4.6" fill="none" stroke-width="1.3"/><path d="M1.6 6h8.8M6 1.4c-1.7 2.4-1.7 6.8 0 9.2M6 1.4c1.7 2.4 1.7 6.8 0 9.2" fill="none" stroke-width="1"/>',
    equipo: '<circle cx="4" cy="4" r="1.9"/><circle cx="8.6" cy="4.4" r="1.5"/><path d="M.6 10.8a3.4 3.4 0 016.8 0zM6.6 10.8c.2-1.9 1.2-3 2.6-3s2.3 1 2.4 3z"/>',
  }[forma];
  return `<svg class="gico" viewBox="0 0 12 12" aria-hidden="true" fill="${col}" stroke="${col}">${f}</svg>`;
}
const corta = (s) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > MAX_ETQ ? s.slice(0, MAX_ETQ - 1).trimEnd() + '…' : s; };

export function iniciarGrafo({escena, cmd, panel, debug, log, obstaculos, centro: pc}) {
  const $ = (id) => document.getElementById(id);
  const capa = $('gcapa'), tip = $('gtip'), ley = $('gley'), vacio = $('gvacio'), resumen = $('gres');
  let g = null;                 // grafo normalizado (nodos, aristas, actualizado)
  let porId = new Map(), vecinos = new Map(), etq = new Map();
  let yoEl = null, hover = null, fijado = null, pidiendo = false, otraVez = false, tPedir = 0, disponible = true;

  // ---------- datos ----------
  async function cargar() {
    if (pidiendo) { otraVez = true; return; }
    pidiendo = true;
    try {
      const r = await cmd('memoria.grafo');
      disponible = true;
      poner(r);
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      if (cod === 'desconocido') { disponible = false; poner(null); }   // backend sin v1.2: sin grafo
      log && log(`memoria.grafo error ${cod}`);
    } finally {
      pidiendo = false;
      if (otraVez) { otraVez = false; cargar(); }
    }
  }
  function pedir(ms = 250) { clearTimeout(tPedir); tPedir = setTimeout(cargar, ms); }

  function poner(nuevo) {
    g = nuevo && Array.isArray(nuevo.nodos) ? nuevo : null;
    porId = new Map(); vecinos = new Map();
    for (const n of g?.nodos || []) { porId.set(n.id, n); vecinos.set(n.id, []); }
    for (const a of g?.aristas || []) {
      if (porId.has(a.de) && porId.has(a.a)) { vecinos.get(a.de).push(a.a); vecinos.get(a.a).push(a.de); }
    }
    if (hover && !porId.has(hover)) hover = null;
    if (fijado && !porId.has(fijado) && !pc?.abierto()) { fijado = null; }
    // etiquetas DOM (una por nodo distinto de «yo»), reutilizando las existentes
    const vivos = new Set();
    for (const n of g?.nodos || []) {
      if (n.tipo === 'yo') continue;
      vivos.add(n.id);
      let el = etq.get(n.id);
      if (!el) { el = document.createElement('div'); capa.appendChild(el); etq.set(n.id, el); el._w = 0; }
      const t = corta(n.etiqueta);
      if (n.tipo === 'especialista') {   // v1.13: icono + nombre en su color
        const k = `${n.icono || ''}|${t}`;
        if (el._k !== k) { el.innerHTML = iconoSvg(n.icono) + '<span></span>'; el.lastChild.textContent = t; el._k = k; el._w = 0; }
      } else if (el.textContent !== t || el._k) { el.textContent = t; el._k = null; el._w = 0; }
      el.className = 'gl t-' + n.tipo;
      el.style.setProperty('--c', colNodo(n));
    }
    for (const [id, el] of etq) if (!vivos.has(id)) { el.remove(); etq.delete(id); }
    const yo = g?.nodos.find((n) => n.tipo === 'yo');
    if (yo) {
      if (!yoEl) { yoEl = document.createElement('div'); yoEl.className = 'gl gyo'; capa.appendChild(yoEl); }
      yoEl.textContent = corta(yo.etiqueta || 'Tú');
    } else if (yoEl) { yoEl.remove(); yoEl = null; }
    pintarLeyenda();
    escena.setGrafo(g);        // la escena llama a colocar() tras el encuadre
    if (pc?.abierto()) { escena.resaltar(fijado, pc.relacionados()); ocultarTip(); return; }
    if (fijado || hover) mostrarTip(fijado || hover);
    else ocultarTip();
  }

  function pintarLeyenda() {
    const otros = (g?.nodos || []).filter((n) => n.tipo !== 'yo');
    const vacioG = !!g && otros.length === 0;
    vacio.hidden = !vacioG;
    ley.hidden = !g || otros.length === 0;
    if (!g) { resumen.textContent = disponible ? '' : 'Grafo de memoria no disponible en esta versión de Jarvis.'; return; }
    const cuenta = {}; for (const n of otros) cuenta[n.tipo] = (cuenta[n.tipo] || 0) + 1;
    ley.innerHTML = '<b>LO QUE SÉ</b>';
    for (const t of ORDEN_LEY) {
      if (NUEVOS_V19.includes(t) && !cuenta[t]) continue;   // v1.9: tema/persona/documento solo aparecen tras el estudio
      const fila = document.createElement('span');
      fila.className = 'gley-f' + (cuenta[t] ? '' : ' cero');
      fila.innerHTML = icono(TIPOS[t].forma, TIPOS[t].col) + '<span></span><i></i>';
      fila.children[1].textContent = TIPOS[t].plural;
      fila.children[2].textContent = cuenta[t] || 0;
      ley.appendChild(fila);
    }
    const ts = Number(g.actualizado);
    if (ts > 0) {
      const s = document.createElement('small');
      s.textContent = 'actualizado ' + new Date(ts * 1000).toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
      ley.appendChild(s);
    }
    resumen.textContent = vacioG ? 'Memoria: aún no hay datos guardados sobre ti.'
      : 'Memoria: ' + ORDEN_LEY.filter((t) => cuenta[t]).map((t) => `${cuenta[t]} ${(cuenta[t] === 1 ? TIPOS[t].nombre : TIPOS[t].plural).toLowerCase()}`).join(', ') + '.';
  }

  // ---------- colocación de etiquetas (greedy por prioridad, sin solapes) ----------
  let pos = [], centro = {x: 0, y: 0, r: 0};
  const solapa = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  function colocar() {
    if (!g) { pos = []; return; }
    pos = escena.posiciones();
    centro = escena.centro();
    const limDer = (panel.getBoundingClientRect().left || innerWidth) - 10;
    const lr = ley.hidden ? null : ley.getBoundingClientRect();
    const ocupado = [];
    if (lr) ocupado.push({x: lr.left - 6, y: lr.top - 6, w: lr.width + 12, h: lr.height + 12});
    for (const o of (obstaculos && obstaculos()) || []) ocupado.push({x: o.left - 6, y: o.top - 6, w: o.width + 12, h: o.height + 12});
    const cr = pc?.rect();   // v1.15: el panel del centro tapa las etiquetas que caen debajo
    if (cr) ocupado.push({x: cr.left - 4, y: cr.top - 4, w: cr.width + 8, h: cr.height + 8});
    // «yo»: debajo del núcleo (v1.15: oculto mientras el panel del centro ocupa la esfera)
    if (yoEl) yoEl.classList.toggle('off', !!pc?.abierto());
    if (yoEl && !pc?.abierto()) {
      const w = yoEl.offsetWidth, h = yoEl.offsetHeight;
      const r = {x: centro.x - w / 2, y: centro.y + 14, w, h};
      yoEl.style.transform = `translate(${Math.round(r.x)}px,${Math.round(r.y)}px)`;
      ocupado.push(r);
    }
    if (!vacio.hidden) {
      vacio.style.left = Math.round(centro.x) + 'px';
      vacio.style.top = Math.round(Math.min(innerHeight - 70, centro.y + centro.r + 34)) + 'px';
    }
    // los puntos de los nodos también son obstáculos
    for (const p of pos) if (p.tipo !== 'yo') ocupado.push({x: p.x - 7, y: p.y - 7, w: 14, h: 14, id: p.id});
    const foco = fijado || hover;
    const orden = pos.filter((p) => p.tipo !== 'yo').map((p, i) => ({p, i, k: p.id === foco ? -10 : (foco && vecinos.get(foco)?.includes(p.id) ? -5 : PRIO[p.tipo] ?? 4)}))
      .sort((a, b) => a.k - b.k || (vecinos.get(b.p.id)?.length || 0) - (vecinos.get(a.p.id)?.length || 0) || a.i - b.i);
    for (const {p} of orden) {
      const el = etq.get(p.id); if (!el) continue;
      if (!el._w) { el._w = el.offsetWidth; el._h = el.offsetHeight; }
      const w = el._w, h = el._h, dx = p.x - centro.x, dy = p.y - centro.y, gap = 9;
      const der = {x: p.x + gap, y: p.y - h / 2, w, h}, izq = {x: p.x - gap - w, y: p.y - h / 2, w, h};
      const arr = {x: p.x - w / 2, y: p.y - gap - h, w, h}, aba = {x: p.x - w / 2, y: p.y + gap, w, h};
      const lado = dx >= 0 ? [der, izq] : [izq, der];
      const cands = Math.abs(dx) < Math.abs(dy) * 0.45 ? (dy < 0 ? [arr, ...lado, aba] : [aba, ...lado, arr]) : [...lado, dy < 0 ? arr : aba];
      let ok = null;
      for (const r of cands) {
        if (r.x < 8 || r.y < 62 || r.x + r.w > limDer || r.y + r.h > innerHeight - 8) continue;
        // sin invadir la esfera (se lee mal sobre las partículas)
        const cx = Math.max(r.x, Math.min(centro.x, r.x + r.w)), cy = Math.max(r.y, Math.min(centro.y, r.y + r.h));
        if (Math.hypot(cx - centro.x, cy - centro.y) < centro.r * 0.92) continue;
        if (ocupado.some((o) => o.id !== p.id && solapa(r, o))) continue;
        ok = r; break;
      }
      if (ok || (p.id === foco && !cr)) {
        const r = ok || der;
        el.style.transform = `translate(${Math.round(r.x)}px,${Math.round(r.y)}px)`;
        el.classList.remove('off');
        ocupado.push(r);
      } else el.classList.add('off');
      el.classList.toggle('foco', p.id === foco);
      el.classList.toggle('tenue', !!foco && p.id !== foco && !vecinos.get(foco)?.includes(p.id));
    }
    if (pc?.abierto()) return;
    if (fijado || hover) mostrarTip(fijado || hover, true);
  }

  // ---------- hover / clic / tooltip ----------
  function nodoEn(x, y) {
    let mejor = null, md = 1e9;
    for (const p of pos) {
      const d = Math.hypot(p.x - x, p.y - y);
      const lim = p.tipo === 'yo' ? 26 : 15;
      if (d < lim && d < md) { md = d; mejor = p.id; }
    }
    if (mejor) return mejor;
    for (const [id, el] of etq) {
      if (el.classList.contains('off')) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return id;
    }
    return null;
  }
  function setHover(id) {
    if (id === hover) return;
    hover = id;
    document.body.classList.toggle('sobre-nodo', !!hover);
    if (pc?.abierto()) { escena.resaltar(hover || fijado, hover ? null : pc.relacionados()); colocar(); return; }
    escena.resaltar(fijado || hover);
    colocar();
    if (fijado || hover) mostrarTip(fijado || hover); else ocultarTip();
  }
  function mostrarTip(id, soloPos) {
    const n = porId.get(id); if (!n) return ocultarTip();
    const T = TIPOS[n.tipo] || TIPOS.dato;
    if (!soloPos || tip.dataset.id !== id) {
      tip.dataset.id = id;
      tip.style.setProperty('--c', colNodo(n));
      tip.innerHTML = `<div class="gt-h">${n.tipo === 'especialista' ? iconoSvg(n.icono, 'gico').replace('<svg ', `<svg style="color:${colNodo(n)}" `) : icono(T.forma, T.col)}<span class="gt-tipo"></span><button type="button" class="x gt-x" aria-label="Cerrar detalle del nodo (Esc)" title="Cerrar (Esc)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div><div class="gt-t"></div><div class="gt-d"></div><div class="gt-v"></div>`;
      tip.querySelector('.gt-tipo').textContent = n.tipo === 'yo' ? 'Tú · núcleo' : T.nombre;
      tip.querySelector('.gt-t').textContent = n.etiqueta || '—';
      const d = tip.querySelector('.gt-d');
      if (n.detalle && n.detalle.trim() && n.detalle.trim() !== (n.etiqueta || '').trim()) d.textContent = n.detalle; else d.remove();
      const v = vecinos.get(id) || [];
      const vv = tip.querySelector('.gt-v');
      if (v.length) {
        const nombres = v.slice(0, 5).map((x) => corta(porId.get(x)?.etiqueta));
        vv.textContent = 'Conectado con: ' + nombres.join(' · ') + (v.length > 5 ? ` y ${v.length - 5} más` : '');
      } else vv.remove();
      tip.querySelector('.gt-x').addEventListener('click', () => soltar());
      tip.setAttribute('aria-label', `Detalle: ${T.nombre} ${n.etiqueta || ''}`);
    }
    tip.classList.toggle('fijo', fijado === id);
    tip.hidden = false;
    const p = pos.find((q) => q.id === id); if (!p) return;
    const w = tip.offsetWidth, h = tip.offsetHeight, limDer = (panel.getBoundingClientRect().left || innerWidth) - 12;
    // candidatos: al lado (hacia fuera primero), debajo, encima; el elegido no tapa el nodo ni su etiqueta
    const le = etq.get(id), lr = le && !le.classList.contains('off') ? le.getBoundingClientRect() : null;
    const evitar = [{x: p.x - 10, y: p.y - 10, w: 20, h: 20}];
    if (lr) evitar.push({x: lr.left - 4, y: lr.top - 4, w: lr.width + 8, h: lr.height + 8});
    const cx = Math.max(12, Math.min(limDer - w, p.x - w / 2)), cy = Math.max(64, Math.min(innerHeight - h - 12, p.y - 24));
    const fuera = p.x >= centro.x;
    const cands = [
      {x: fuera ? p.x + 18 : p.x - 18 - w, y: cy}, {x: fuera ? p.x - 18 - w : p.x + 18, y: cy},
      {x: cx, y: p.y + 20}, {x: cx, y: p.y - 20 - h},
      {x: cx, y: (lr ? lr.bottom : p.y) + 10}, {x: cx, y: (lr ? lr.top : p.y) - 10 - h},
    ];
    const cabe = (r) => r.x >= 12 && r.x + w <= limDer && r.y >= 64 && r.y + h <= innerHeight - 12;
    const elegido = cands.find((r) => cabe(r) && !evitar.some((o) => solapa({x: r.x, y: r.y, w, h}, o))) || cands.find(cabe) || {x: cx, y: cy};
    const x = elegido.x, y = elegido.y;
    tip.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
  }
  function ocultarTip() { tip.hidden = true; tip.dataset.id = ''; }
  function fijar(id) {
    if (!porId.has(id)) return false;
    fijado = id;
    if (pc) { ocultarTip(); pc.abrir(id, porId.get(id), (vecinos.get(id) || []).map((x) => porId.get(x)).filter(Boolean)); escena.resaltar(id, pc.relacionados()); colocar(); return true; }
    escena.resaltar(id); colocar(); mostrarTip(id);
    return true;
  }
  /** v1.15: el panel del centro abrió un nodo que no está en el grafo (relacionado fuera del grafo) o cambió sus relacionados. */
  function marcar(id) {
    fijado = id && porId.has(id) ? id : null;
    escena.resaltar(fijado, pc?.relacionados()); colocar();
  }
  function soltar() {
    const habia = !!fijado || !!pc?.abierto();
    if (!habia) return false;
    fijado = null;
    if (pc?.abierto()) pc.cerrar();
    escena.resaltar(hover); colocar();
    if (hover && !pc) mostrarTip(hover); else ocultarTip();
    return true;
  }
  const enEscena = (e) => e.target.tagName === 'CANVAS' || e.target === document.body || e.target.id === 'escena';
  addEventListener('mousemove', (e) => { if (!g) return; setHover(enEscena(e) ? nodoEn(e.clientX, e.clientY) : null); });
  addEventListener('mousedown', (e) => {
    if (!g || !enEscena(e)) return;
    const id = nodoEn(e.clientX, e.clientY);
    if (id) { if (fijado === id) soltar(); else fijar(id); }
    else soltar();
    if (pc?.abierto() || id) e.preventDefault();   // v1.15: el clic en la escena no le quita el foco al panel del centro
  });
  document.addEventListener('mouseleave', () => setHover(null));

  return {
    conexion(c) { if (c) pedir(0); },
    evento(nombre) { if (nombre === 'memoria.cambio') pedir(250); },
    colocar, fijar, soltar, marcar, recargar: () => pedir(0),
    fijado: () => !!fijado || !!pc?.abierto(),
    /** v1.15: nodo del grafo (o undefined), vecinos y si está */
    nodo: (id) => porId.get(id),
    vecinosDe: (id) => (vecinos.get(id) || []).map((x) => porId.get(x)).filter(Boolean),
    primero: (tipo) => g?.nodos.find((n) => n.tipo === tipo)?.id || null,
    n: () => (g?.nodos.length || 0),
  };
}
