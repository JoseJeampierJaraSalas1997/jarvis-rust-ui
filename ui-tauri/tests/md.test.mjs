// Prueba del markdown seguro (dist/md.js) con un DOM mínimo: `node tests/md.test.mjs`.
// Comprueba la estructura y que el HTML crudo del texto queda como texto (nunca como elementos).
import assert from 'node:assert/strict';

class Nodo {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.style = {}; this.className = ''; this.listeners = {}; }
  appendChild(c) { if (c.tagName === '#frag') { this.children.push(...c.children); } else this.children.push(c); return c; }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, f) { this.listeners[k] = f; }
  set textContent(t) { this.children = [new Texto(String(t))]; }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
}
class Texto { constructor(t) { this.tagName = '#text'; this.data = t; } get textContent() { return this.data; } }
globalThis.document = {
  createElement: (t) => new Nodo(t.toUpperCase()),
  createTextNode: (t) => new Texto(t),
  createDocumentFragment: () => new Nodo('#frag'),
};
const {renderMarkdown} = await import('../dist/md.js');

const etiquetas = (n, out = []) => { if (n.tagName && n.tagName !== '#text') out.push(n.tagName); (n.children || []).forEach((c) => etiquetas(c, out)); return out; };
const buscar = (n, pred, out = []) => { if (pred(n)) out.push(n); (n.children || []).forEach((c) => buscar(c, pred, out)); return out; };

// bloque de código con lenguaje, botón Copiar y texto intacto
const f = renderMarkdown('Hola **mundo** y `x = 1`.\n\n```python\ndef f(a):\n    return a < 2 and "<b>"\n```\n\n- uno\n- dos con *énfasis*\n  - anidado\n\n1. primero\n2. segundo');
const t = etiquetas(f);
assert.ok(t.includes('STRONG') && t.includes('CODE') && t.includes('PRE') && t.includes('UL') && t.includes('OL') && t.includes('EM'), t.join(','));
const pre = buscar(f, (n) => n.tagName === 'PRE')[0];
assert.equal(pre.textContent, 'def f(a):\n    return a < 2 and "<b>"');
const btn = buscar(f, (n) => n.tagName === 'BUTTON')[0];
assert.equal(btn.textContent, 'Copiar');
assert.equal(buscar(f, (n) => n.className === 'md-lang')[0].textContent, 'python');
assert.equal(buscar(f, (n) => n.tagName === 'UL').length, 2, 'sublista anidada');

// HTML crudo → texto, nunca elementos
const x = renderMarkdown('<img src=x onerror=alert(1)> <script>alert(1)</script> [a](javascript:alert(1))');
assert.ok(!etiquetas(x).some((e) => ['IMG', 'SCRIPT', 'A'].includes(e)), etiquetas(x).join(','));
assert.ok(x.textContent.includes('<img src=x onerror=alert(1)>'));
const link = buscar(x, (n) => n.className === 'md-link')[0];
assert.ok(link.title.startsWith('javascript:'));   // solo informativo: el span no navega

// bloque sin cerrar (respuesta cortada) y tabla
const y = renderMarkdown('| a | b |\n|---|:-:|\n| 1 | 2 |\n\n```\nsin cerrar');
assert.ok(etiquetas(y).includes('TABLE'));
assert.equal(buscar(y, (n) => n.tagName === 'TD').length, 2);
assert.equal(buscar(y, (n) => n.tagName === 'PRE')[0].textContent, 'sin cerrar');

// títulos, cita, URL suelta, saltos de línea y escapes
const z = renderMarkdown('# Título\n> cita\n\nlínea 1\nlínea 2 https://ejemplo.com/x. \\*no cursiva\\*');
assert.ok(etiquetas(z).includes('BLOCKQUOTE') && etiquetas(z).includes('BR'));
assert.equal(buscar(z, (n) => n.className === 'md-link')[0].textContent, 'https://ejemplo.com/x');
assert.ok(z.textContent.includes('*no cursiva*'));
assert.ok(!etiquetas(z).includes('EM'));
assert.equal(buscar(z, (n) => (n.className || '').startsWith('md-h'))[0].textContent, 'Título');
// v1.8: listas de tareas de las notas de reunión («- [ ]» / «- [x]»)
const tl = renderMarkdown('- [ ] **Carla** — reembolsos\n- [x] Enviar el acta\n- [nota] no es tarea');
const tareas = buscar(tl, (n) => (n.className || '').startsWith('md-tarea'));
assert.equal(tareas.length, 2);
assert.equal(tareas[1].className, 'md-tarea hecha');
assert.equal(tareas[0].children[0].textContent, '☐');
assert.ok(tareas[0].textContent.includes('Carla') && !tareas[0].textContent.includes('[ ]'));
assert.ok(tl.textContent.includes('[nota] no es tarea'));
console.log('md: OK');
