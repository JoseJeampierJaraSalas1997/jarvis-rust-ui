// node tests/barra.test.mjs — cabecera «Prioridades + Más» (dist/barra.js): qué paneles caben en la barra y cuáles pasan al menú «⋯ Más».
// A la izquierda, siempre visibles, el estado y los interruptores; detrás, los paneles por orden de prioridad. Lo que no cabe va a «Más»,
// salvo lo activo (reunión en curso, flujo en marcha, tareas en curso…), que siempre queda a la vista mientras haya sitio.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {repartirBarra, importancia, indiceMenu, textoMas, ORDEN_PANELES} from '../dist/barra.js';

const P = (id, ancho, imp = '') => ({id, ancho, importancia: imp});
const ids = (r) => [r.dentro, r.mas];

// ---------- todo cabe: una fila, sin «Más» ----------
let r = repartirBarra({paneles: [P('des', 100), P('reu', 90), P('arts', 110)], disponible: 400, hueco: 8, anchoMas: 70});
assert.deepEqual(ids(r), [['des', 'reu', 'arts'], []]);
assert.equal(r.punto, '');
assert.equal(r.extra, false, 'sin extra que mostrar');
// el límite exacto cabe: 3 paneles → 2 huecos
r = repartirBarra({paneles: [P('a', 100), P('b', 100), P('c', 100)], disponible: 316, hueco: 8, anchoMas: 70});
assert.deepEqual(ids(r), [['a', 'b', 'c'], []], '100+8+100+8+100 = 316 cabe justo');
r = repartirBarra({paneles: [P('a', 100), P('b', 100), P('c', 100)], disponible: 315, hueco: 8, anchoMas: 70});
assert.equal(r.mas.length > 0, true, 'un píxel menos ya no cabe');
// medidas fraccionarias del navegador: medio píxel de tolerancia
r = repartirBarra({paneles: [P('a', 100.4), P('b', 99.9)], disponible: 208, hueco: 8, anchoMas: 70});
assert.deepEqual(ids(r), [['a', 'b'], []]);

// ---------- la chuleta de atajos (extra) solo si cabe todo sin «Más» ----------
r = repartirBarra({paneles: [P('a', 100), P('b', 100)], disponible: 500, hueco: 8, anchoMas: 70, anchoExtra: 250});
assert.deepEqual([r.dentro, r.extra], [['a', 'b'], true], '208 + 8 + 250 = 466 ≤ 500');
r = repartirBarra({paneles: [P('a', 100), P('b', 100)], disponible: 400, hueco: 8, anchoMas: 70, anchoExtra: 250});
assert.deepEqual([r.dentro, r.mas, r.extra], [['a', 'b'], [], false], 'la chuleta cede su sitio a los paneles');
r = repartirBarra({paneles: [], disponible: 300, hueco: 8, anchoMas: 70, anchoExtra: 250});
assert.deepEqual([r.dentro, r.mas, r.extra, r.punto], [[], [], true, ''], 'sin paneles: solo la chuleta');
r = repartirBarra({paneles: [], disponible: 100, hueco: 8, anchoMas: 70, anchoExtra: 250});
assert.equal(r.extra, false);

// ---------- no cabe: «Más» al final, se reserva su ancho, y salen los de menos prioridad ----------
const siete = [P('des', 110), P('reu', 100), P('arts', 120), P('med', 95), P('holob', 105), P('flu', 90), P('equ', 95)];
r = repartirBarra({paneles: siete, disponible: 600, hueco: 8, anchoMas: 72});
// libre para paneles = 600 − 72 = 528; cada panel cuesta ancho + 8: 118 + 108 + 128 + 103 = 457; +113 (holob) = 570 > 528
assert.deepEqual(ids(r), [['des', 'reu', 'arts', 'med'], ['holob', 'flu', 'equ']]);
assert.equal(r.punto, '');
// prioridad estricta: un panel estrecho de menos prioridad no se cuela por delante de uno ancho que no cupo
r = repartirBarra({paneles: [P('a', 100), P('ancho', 300), P('b', 40)], disponible: 400, hueco: 8, anchoMas: 70});
assert.deepEqual(ids(r), [['a'], ['ancho', 'b']], '«Más» siempre es la cola de la lista de prioridad');
// sin sitio para nada: todo a «Más»
r = repartirBarra({paneles: [P('a', 100), P('b', 100)], disponible: 80, hueco: 8, anchoMas: 72});
assert.deepEqual(ids(r), [[], ['a', 'b']]);
r = repartirBarra({paneles: [P('a', 100)], disponible: 0, hueco: 8, anchoMas: 72});
assert.deepEqual(ids(r), [[], ['a']]);
// sin paneles visibles no hay «Más»
r = repartirBarra({paneles: [], disponible: 0, hueco: 8, anchoMas: 72});
assert.deepEqual([r.dentro, r.mas, r.punto], [[], [], '']);

// ---------- lo activo nunca se esconde en «Más» ----------
// las tareas en curso (última prioridad) se quedan; cede su sitio un panel inactivo de más prioridad
r = repartirBarra({paneles: [...siete, P('tar', 105, 'activo')], disponible: 600, hueco: 8, anchoMas: 72});
assert.ok(r.dentro.includes('tar'), 'tareas en curso, a la vista');
assert.deepEqual(r.dentro, ['des', 'reu', 'arts', 'tar'], 'en su orden de prioridad (el mismo de la barra)');
assert.deepEqual(r.mas, ['med', 'holob', 'flu', 'equ']);
assert.equal(r.punto, '', 'no hay nada activo escondido');
// reunión en curso + flujo en marcha + tareas en curso a la vez (la vista de referencia, ~1280 px)
const ref = [P('des', 112), P('reu', 136, 'activo'), P('arts', 120), P('med', 92), P('holob', 104), P('flu', 86), P('flub', 98, 'activo'),
  P('equ', 92), P('tar', 108, 'activo'), P('pro', 104), P('navb', 250)];
r = repartirBarra({paneles: ref, disponible: 470, hueco: 8, anchoMas: 74});
assert.deepEqual(r.dentro, ['reu', 'flub', 'tar'], 'lo activo primero; no queda sitio para Desarrollo (112 + 8)');
assert.deepEqual(r.mas, ['des', 'arts', 'med', 'holob', 'flu', 'equ', 'pro', 'navb']);
assert.equal(r.punto, '');
r = repartirBarra({paneles: ref, disponible: 600, hueco: 8, anchoMas: 74});
assert.deepEqual(r.dentro, ['des', 'reu', 'flub', 'tar'], 'con más sitio entra Desarrollo, y luego por prioridad');
// último recurso: si ni lo activo cabe (ventana mínima), lo activo de menos prioridad va a «Más» y «Más» lleva el punto
r = repartirBarra({paneles: ref, disponible: 330, hueco: 8, anchoMas: 74});
assert.deepEqual(r.dentro, ['reu', 'flub'], 'las tareas (108 + 8) ya no caben en los 6 px que quedan');
assert.deepEqual(r.mas, ['des', 'arts', 'med', 'holob', 'flu', 'equ', 'tar', 'pro', 'navb']);
assert.equal(r.punto, 'activo');
// entre lo activo sí se aprovecha el hueco: si uno ancho no cabe, entra el siguiente que quepa
r = repartirBarra({paneles: [P('a', 100, 'activo'), P('b', 200, 'activo'), P('c', 50, 'activo')], disponible: 238, hueco: 8, anchoMas: 72});
assert.deepEqual([r.dentro, r.mas, r.punto], [['a', 'c'], ['b'], 'activo']);
// algo con novedades (tareas terminadas sin ver) escondido → punto «aviso»; un activo escondido manda
r = repartirBarra({paneles: [P('a', 100), P('b', 100), P('tar', 100, 'aviso')], disponible: 260, hueco: 8, anchoMas: 72});
assert.deepEqual([r.dentro, r.mas, r.punto], [['a'], ['b', 'tar'], 'aviso']);
r = repartirBarra({paneles: [P('a', 100, 'aviso'), P('b', 200, 'activo'), P('c', 200, 'activo')], disponible: 300, hueco: 8, anchoMas: 72});
assert.deepEqual([r.dentro, r.punto], [['b'], 'activo']);
// ---------- compactar la izquierda (la palabra «JARVIS», `ahorro`) solo si lo activo y «Más» no caben ----------
// 1280 px: zona de 431 px; reunión + flujo + tareas en curso (136 + 110 + 116 + 3·8) + «Más» (75) = 461 → sin la palabra (+87) caben
const tres = [P('des', 113), P('reu', 136, 'activo'), P('arts', 113), P('flub', 110, 'activo'), P('tar', 116, 'activo'), P('navb', 250)];
r = repartirBarra({paneles: tres, disponible: 431, hueco: 8, anchoMas: 75, ahorro: 87});
assert.deepEqual([r.dentro, r.punto, r.compacta], [['reu', 'flub', 'tar'], '', true], 'lo activo, a la vista gracias a la compactación');
r = repartirBarra({paneles: tres, disponible: 431, hueco: 8, anchoMas: 75});
assert.deepEqual([r.dentro, r.punto, r.compacta], [['reu', 'flub'], 'activo', false], 'sin ahorro posible, lo activo de menos prioridad cae a «Más»');
// en reposo no se compacta: la marca se queda y lo que no cabe va a «Más»
const quieto = tres.map((p) => ({...p, importancia: ''}));
r = repartirBarra({paneles: quieto, disponible: 431, hueco: 8, anchoMas: 75, ahorro: 87});
assert.deepEqual([r.dentro, r.compacta], [['des', 'reu'], false]);
// cabe lo activo sin compactar: no se compacta (y el sitio extra no se usa para lo inactivo)
r = repartirBarra({paneles: tres, disponible: 600, hueco: 8, anchoMas: 75, ahorro: 87});
assert.deepEqual([r.dentro, r.compacta], [['des', 'reu', 'flub', 'tar'], false]);
// ventana mínima: si ni «Más» cabe, se compacta para que quepa
r = repartirBarra({paneles: quieto, disponible: 41, hueco: 8, anchoMas: 75, ahorro: 87});
assert.deepEqual([r.dentro, r.mas.length, r.compacta], [[], 6, true]);
// si al compactar cabe todo, no hace falta «Más»
r = repartirBarra({paneles: [P('reu', 136, 'activo')], disponible: 100, hueco: 8, anchoMas: 75, ahorro: 87});
assert.deepEqual([r.dentro, r.mas, r.compacta], [['reu'], [], true]);
// la decisión no depende de si ya estaba compacta (se calcula con el ancho sin compactar): sin vaivén
assert.equal(repartirBarra({paneles: [P('a', 100)], disponible: 300, hueco: 8, anchoMas: 75, ahorro: 87}).compacta, false);

// entradas raras: sin ancho (aún sin medir) cuenta como 0; nada de NaN
r = repartirBarra({paneles: [P('a', NaN), P('b', 100)], disponible: 100, hueco: 8, anchoMas: 72});
assert.deepEqual(ids(r), [['a', 'b'], []]);

// ---------- qué cuenta como activo (nunca a «Más») y como aviso (punto en «Más») ----------
assert.equal(importancia('reu', 'si'), 'activo', 'reunión en curso');
assert.equal(importancia('reu', 'cerrando'), 'activo', 'escribiendo el acta');
assert.equal(importancia('reu', 'no'), '');
assert.equal(importancia('flub', 'curso'), 'activo', 'flujo en marcha');
assert.equal(importancia('flub', 'espera'), 'activo', 'flujo esperando tu respuesta');
assert.equal(importancia('flub', 'ok'), 'aviso', 'flujo terminado: resultado por ver');
assert.equal(importancia('tar', 'curso'), 'activo', 'tareas en curso');
assert.equal(importancia('tar', 'nuevo'), 'aviso', 'resultados sin ver');
assert.equal(importancia('tar', 'na'), '');
assert.equal(importancia('des', 'curso'), 'activo', 'Claude Code trabajando');
assert.equal(importancia('des', 'ok'), 'aviso');
assert.equal(importancia('estu', 'curso'), 'activo');
assert.equal(importancia('estu', 'pausa'), 'activo');
assert.equal(importancia('estu', 'ok'), 'aviso');
assert.equal(importancia('equ', 'curso'), 'activo', 'especialistas trabajando');
assert.equal(importancia('equ', 'cola'), 'aviso');
assert.equal(importancia('pro', 'curso'), 'activo', 'procesos vivos');
assert.equal(importancia('holob', 'on'), 'activo', 'pantalla flotante a la vista');
assert.equal(importancia('holob', 'mini'), 'activo');
assert.equal(importancia('holob', 'auto'), '');
assert.equal(importancia('arts', undefined), '');
assert.equal(importancia('navb', 'aprende'), '', 'el indicador de navegación es un estado, no una actividad');
assert.equal(importancia('raro', 'curso'), '');

// ---------- teclado del menú: flechas con vuelta, Inicio/Fin ----------
assert.equal(indiceMenu(-1, 4, 'ArrowDown'), 0);
assert.equal(indiceMenu(0, 4, 'ArrowDown'), 1);
assert.equal(indiceMenu(3, 4, 'ArrowDown'), 0, 'del último vuelve al primero');
assert.equal(indiceMenu(0, 4, 'ArrowUp'), 3, 'del primero va al último');
assert.equal(indiceMenu(-1, 4, 'ArrowUp'), 3);
assert.equal(indiceMenu(2, 4, 'Home'), 0);
assert.equal(indiceMenu(1, 4, 'End'), 3);
assert.equal(indiceMenu(1, 4, 'x'), 1);
assert.equal(indiceMenu(0, 0, 'ArrowDown'), -1, 'menú vacío');

// ---------- nombre accesible y title de «Más» ----------
assert.deepEqual(textoMas([]), {etiqueta: 'Más paneles', title: 'Más paneles'});
let t = textoMas([{nombre: 'Flujos'}, {nombre: 'Equipo'}]);
assert.equal(t.etiqueta, 'Más paneles (2)');
assert.equal(t.title, 'Más paneles: Flujos, Equipo');
t = textoMas([{nombre: 'Flujos'}, {nombre: 'Tareas', importancia: 'activo'}, {nombre: 'Equipo', importancia: 'aviso'}]);
assert.equal(t.etiqueta, 'Más paneles (3). En curso: Tareas. Con novedades: Equipo');
assert.equal(t.title, 'Más paneles: Flujos, Tareas, Equipo. En curso: Tareas. Con novedades: Equipo');

// ---------- la cabecera de index.html: fijos a la izquierda, paneles en orden de prioridad y el botón «Más» ----------
const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const hdr = html.match(/<header id="hdr">([\s\S]*?)<\/header>/)[1];
const idsEn = (s) => [...s.matchAll(/<(?:div|button)[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);
const [fijos, zona] = hdr.split(/<div id="hdr-zona"[^>]*>/);
assert.ok(zona, 'los paneles van en #hdr-zona');
assert.deepEqual(idsEn(fijos), ['estado', 'conn', 'manos', 'escb', 'voz'], 'a la izquierda, siempre visibles, el estado y los interruptores');
assert.deepEqual(ORDEN_PANELES, ['des', 'reu', 'arts', 'med', 'holob', 'flu', 'flub', 'estu', 'equ', 'tar', 'pro', 'navb']);
assert.deepEqual(idsEn(zona).filter((x) => ORDEN_PANELES.includes(x)), ORDEN_PANELES, 'los paneles, en el orden de prioridad');
const mas = zona.match(/<button[^>]*id="hdr-mas"[^>]*>/)?.[0] || '';
assert.match(mas, /aria-haspopup="menu"/);
assert.match(mas, /aria-expanded="false"/);
assert.match(mas, /aria-controls="hdr-mas-menu"/);
assert.match(zona, /<div id="hdr-mas-menu" role="menu"[^>]*hidden/);
for (const id of ORDEN_PANELES) assert.match(zona, new RegExp(`id="${id}"[^>]*data-nombre="[^"]+"`), `${id} con data-nombre (para el title de «Más»)`);
assert.match(html, /<link rel="stylesheet" href="barra\.css">/);
// lo de antes que escondía textos o la chuleta por ancho ya no hace falta (ahora decide la barra)
const css = ['v19', 'v110', 'v112', 'v113', 'v114', 'v116', 'v118'].map((v) => readFileSync(new URL(`../dist/${v}.css`, import.meta.url), 'utf8')).join('\n');
assert.doesNotMatch(css, /@media \(max-width:\d+px\)\{[^}]*(#arts>span|#flu>span|\.tar-l|\.equ-l|\.pro-l|\.med-l|\.holob-l|\.navb-l|#hdr \.atajo)/);

console.log('barra.test: OK (reparto por prioridad con «Más», lo activo a la vista, punto, chuleta, teclado del menú, title y cabecera)');
