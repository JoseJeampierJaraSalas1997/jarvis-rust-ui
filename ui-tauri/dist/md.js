// Markdown SEGURO para las respuestas de Jarvis (`turno.respuesta.texto_completo`, contrato app-v1 §v1.2).
// Construye el DOM con createElement/textContent: el HTML crudo del texto se muestra como texto, nunca se interpreta.
// Soporta: párrafos (los saltos de línea se respetan), # títulos, listas (- * + y 1.; «- [ ]» tareas), anidadas por sangría,
// > citas, ``` bloques de código (con lenguaje, scroll horizontal y botón «Copiar»), tablas | a | b |, ---,
// y en línea `código`, **negrita**, *cursiva*, ~~tachado~~, [enlace](url) y URLs sueltas.
// Los enlaces NO navegan (la webview no debe salir de la app): se muestran con la URL en el title.

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEAD = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TSEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const h = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const sangria = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
const esInicio = (l, sig) => FENCE.test(l) || HEAD.test(l) || HR.test(l) || QUOTE.test(l) || ITEM.test(l) || (l.includes('|') && sig != null && TSEP.test(sig));

export function renderMarkdown(texto) {
  const f = document.createDocumentFragment();
  bloques(String(texto ?? '').replace(/\r\n?/g, '\n').split('\n'), f);
  return f;
}

function bloques(L, padre) {
  let i = 0;
  while (i < L.length) {
    const l = L[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(FENCE))) {                       // bloque de código (sin cerrar → hasta el final)
      const marca = m[1], cod = [];
      const ind = sangria(l);
      i++;
      while (i < L.length && !(L[i].trim().startsWith(marca[0].repeat(marca.length)) && /^\s*(`{3,}|~{3,})\s*$/.test(L[i]))) {
        cod.push(L[i].slice(Math.min(ind, sangria(L[i])))); i++;
      }
      i++;
      padre.appendChild(bloqueCodigo(cod.join('\n'), m[2]));
      continue;
    }
    if ((m = l.match(HEAD))) { const n = Math.min(m[1].length, 4); const e = h('div', `md-h md-h${n}`); e.setAttribute('role', 'heading'); e.setAttribute('aria-level', String(n + 1)); enLinea(m[2], e); padre.appendChild(e); i++; continue; }
    if (HR.test(l)) { padre.appendChild(h('hr', 'md-hr')); i++; continue; }
    if (QUOTE.test(l)) {
      const q = [];
      while (i < L.length && L[i].trim() && QUOTE.test(L[i])) q.push(L[i++].replace(QUOTE, ''));
      const e = h('blockquote', 'md-cita'); bloques(q, e); padre.appendChild(e); continue;
    }
    if ((m = l.match(ITEM))) { i = lista(L, i, padre); continue; }
    if (l.includes('|') && i + 1 < L.length && TSEP.test(L[i + 1])) { i = tabla(L, i, padre); continue; }
    // párrafo
    const p = [l.trim()];
    i++;
    while (i < L.length && L[i].trim() && !esInicio(L[i], L[i + 1])) p.push(L[i++].trim());
    const e = h('p', 'md-p'); enLinea(p.join('\n'), e); padre.appendChild(e);
  }
}

function lista(L, i, padre) {
  const m0 = L[i].match(ITEM);
  const base = sangria(L[i]), ord = /\d/.test(m0[2]);
  const ul = h(ord ? 'ol' : 'ul', 'md-lista');
  if (ord && parseInt(m0[2], 10) !== 1) ul.start = parseInt(m0[2], 10);
  while (i < L.length) {
    const m = L[i].match(ITEM);
    if (!m || sangria(L[i]) !== base || /\d/.test(m[2]) !== ord) break;
    const cont = [m[3]];
    const indCont = base + m[2].length + 1;
    i++;
    while (i < L.length) {
      const l = L[i];
      if (!l.trim()) {                                   // línea en blanco: sigue si lo siguiente está sangrado
        if (i + 1 < L.length && L[i + 1].trim() && sangria(L[i + 1]) > base) { cont.push(''); i++; continue; }
        break;
      }
      if (sangria(l) > base) { cont.push(l.slice(Math.min(indCont, sangria(l)))); i++; continue; }
      if (ITEM.test(l) || esInicio(l, L[i + 1])) break;
      cont.push(l.trim()); i++;                           // continuación perezosa
    }
    const li = h('li');
    // lista de tareas «- [ ] …» / «- [x] …» (notas de reunión, v1.8): casilla visual no editable
    const t = /^\[([ xX])\]\s+/.exec(cont[0]);
    if (t) {
      cont[0] = cont[0].slice(t[0].length);
      li.className = 'md-tarea' + (t[1] === ' ' ? '' : ' hecha');
      const c = h('span', 'md-casilla'); c.textContent = t[1] === ' ' ? '☐' : '☑'; c.setAttribute('aria-label', t[1] === ' ' ? 'pendiente' : 'hecha');
      li.appendChild(c);
    }
    const resto = cont.slice(1);
    if (!resto.some((x) => !x.trim() || esInicio(x))) enLinea(cont.join('\n'), li);   // ítem simple (salto = <br>)
    else { enLinea(cont[0], li); bloques(resto, li); }                                 // ítem con bloques (sublista, código…)
    ul.appendChild(li);
    if (i < L.length && !L[i].trim() && i + 1 < L.length && ITEM.test(L[i + 1]) && sangria(L[i + 1]) === base) i++;
  }
  padre.appendChild(ul);
  return i;
}

function celdas(l) {
  let s = l.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out = []; let cur = '';
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') { cur += '|'; k++; continue; }
    if (s[k] === '|') { out.push(cur.trim()); cur = ''; continue; }
    cur += s[k];
  }
  out.push(cur.trim());
  return out;
}
function tabla(L, i, padre) {
  const cab = celdas(L[i]);
  const al = celdas(L[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
  const caja = h('div', 'md-tabla'), t = h('table'), th = h('thead'), tr = h('tr');
  cab.forEach((c, k) => { const e = h('th'); if (al[k]) e.style.textAlign = al[k]; enLinea(c, e); tr.appendChild(e); });
  th.appendChild(tr); t.appendChild(th);
  const tb = h('tbody');
  i += 2;
  while (i < L.length && L[i].trim() && L[i].includes('|')) {
    const fila = h('tr');
    celdas(L[i]).slice(0, Math.max(cab.length, 1)).forEach((c, k) => { const e = h('td'); if (al[k]) e.style.textAlign = al[k]; enLinea(c, e); fila.appendChild(e); });
    tb.appendChild(fila); i++;
  }
  t.appendChild(tb); caja.appendChild(t); padre.appendChild(caja);
  return i;
}

export async function copiarTexto(txt) {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(txt); return true; } } catch { /* sigue con el plan B */ }
  const ta = h('textarea'); ta.value = txt; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function bloqueCodigo(codigo, lang) {
  const caja = h('div', 'md-code');
  const cab = h('div', 'md-code-h');
  cab.appendChild(h('span', 'md-lang', (lang || 'código').replace(/[^\w+#.-]/g, '').slice(0, 20) || 'código'));
  const b = h('button', 'md-copiar', 'Copiar');
  b.type = 'button';
  b.setAttribute('aria-label', 'Copiar el código' + (lang ? ` (${lang})` : ''));
  b.addEventListener('click', async () => {
    const ok = await copiarTexto(codigo);
    b.textContent = ok ? 'Copiado ✓' : 'No se pudo copiar';
    b.classList.toggle('ok', ok);
    clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = 'Copiar'; b.classList.remove('ok'); }, 1800);
  });
  cab.appendChild(b);
  const pre = h('pre'); pre.tabIndex = 0; pre.setAttribute('aria-label', 'Bloque de código' + (lang ? ` ${lang}` : ''));
  pre.appendChild(h('code', null, codigo));
  caja.append(cab, pre);
  return caja;
}

// ---------- en línea ----------
const URL_RE = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"»”)]/;
function enLinea(s, padre) {
  let buf = '';
  const flush = () => { if (buf) { padre.appendChild(document.createTextNode(buf)); buf = ''; } };
  let k = 0;
  while (k < s.length) {
    const c = s[k];
    if (c === '\n') { flush(); padre.appendChild(h('br')); k++; continue; }
    if (c === '\\' && k + 1 < s.length && /[\\`*_{}\[\]()#+\-.!|~>]/.test(s[k + 1])) { buf += s[k + 1]; k += 2; continue; }
    if (c === '`') {
      let n = 1; while (s[k + n] === '`') n++;
      const marca = '`'.repeat(n);
      let j = s.indexOf(marca, k + n);
      while (j !== -1 && s[j + n] === '`') j = s.indexOf(marca, j + n + 1);
      if (j !== -1) { flush(); padre.appendChild(h('code', 'md-c', s.slice(k + n, j).replace(/^ (.+) $/, '$1'))); k = j + n; continue; }
      buf += marca; k += n; continue;
    }
    if ((c === '*' || c === '_') && s[k + 1] === c) {
      const j = s.indexOf(c + c, k + 2);
      if (j > k + 2) { flush(); const e = h('strong'); enLinea(s.slice(k + 2, j), e); padre.appendChild(e); k = j + 2; continue; }
    }
    if (c === '*' || c === '_') {
      const antes = k === 0 ? ' ' : s[k - 1];
      if (c === '*' || !/[\p{L}\p{N}]/u.test(antes)) {
        let j = k + 1;
        while ((j = s.indexOf(c, j)) !== -1 && (s[j + 1] === c || s[j - 1] === ' ' || (c === '_' && /[\p{L}\p{N}]/u.test(s[j + 1] || '')))) j++;
        if (j > k + 1 && s[k + 1] !== ' ') { flush(); const e = h('em'); enLinea(s.slice(k + 1, j), e); padre.appendChild(e); k = j + 1; continue; }
      }
    }
    if (c === '~' && s[k + 1] === '~') {
      const j = s.indexOf('~~', k + 2);
      if (j > k + 2) { flush(); const e = h('del'); enLinea(s.slice(k + 2, j), e); padre.appendChild(e); k = j + 2; continue; }
    }
    if (c === '[') {
      const m = s.slice(k).match(/^\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
      if (m) { flush(); padre.appendChild(enlace(m[1], m[2])); k += m[0].length; continue; }
    }
    if ((c === 'h') && (k === 0 || /[\s(«"']/.test(s[k - 1]))) {
      const m = s.slice(k).match(URL_RE);
      if (m) { flush(); padre.appendChild(enlace(null, m[0])); k += m[0].length; continue; }
    }
    buf += c; k++;
  }
  flush();
}
function enlace(txt, url) {
  const e = h('span', 'md-link');
  if (txt) enLinea(txt, e); else e.textContent = url;
  e.title = url;
  return e;
}
