// node tests/v116.test.mjs — galería multimedia y pantalla flotante (contrato app-v1 §v1.16): lógica pura de mediosutil.js
import assert from 'node:assert/strict';
import {pasaFiltro, filtrar, contarTipos, origenesDe, fechaLegible, posArco, indicePorTecla, subtitulo, dominio, debeAparecer,
  estadoVisual, ATENUAR_MS, barrasOnda, procesoLegible, textoConfirmaciones, ACTIVIDAD_HOLO} from '../dist/mediosutil.js';

const AHORA = new Date(2026, 9, 13, 18, 0, 0).getTime();   // 13 oct 2026 18:00 local
const h = (horas) => (AHORA - horas * 3600000) / 1000;
const M = [
  {medio_id: 'm-0000000000000001', tipo: 'captura', origen: 'vision', titulo: 'Pantalla: GitHub jarvis-personal', ts: h(1)},
  {medio_id: 'm-0000000000000002', tipo: 'imagen', origen: 'archivo', titulo: 'Plano Los Olivos', nombre: 'plano.png', ts: h(30)},
  {medio_id: 'm-0000000000000003', tipo: 'video', origen: 'archivo', titulo: 'Demo de la app', ts: h(3)},
  {medio_id: 'm-0000000000000004', tipo: 'web', origen: 'busqueda', titulo: 'Paneles solares', url: 'https://www.solarsur.pe/x', ts: h(24 * 5)},
  {medio_id: 'm-0000000000000005', tipo: 'imagen', origen: 'conversacion', titulo: 'Pizarra de la reunión', ts: h(24 * 40)},
];

// ---------- filtros ----------
assert.deepEqual(filtrar(M, {}, AHORA).map((m) => m.medio_id.at(-1)), ['1', '3', '2', '4', '5'], 'más nuevo primero');
assert.deepEqual(filtrar(M, {tipo: 'imagen'}, AHORA).map((m) => m.medio_id.at(-1)), ['2', '5']);
assert.deepEqual(filtrar(M, {origen: 'archivo'}, AHORA).map((m) => m.tipo), ['video', 'imagen']);
assert.deepEqual(filtrar(M, {fecha: 'hoy'}, AHORA).map((m) => m.medio_id.at(-1)), ['1', '3']);
assert.deepEqual(filtrar(M, {fecha: 'ayer'}, AHORA).map((m) => m.medio_id.at(-1)), ['2']);
assert.deepEqual(filtrar(M, {fecha: 'semana'}, AHORA).map((m) => m.medio_id.at(-1)), ['1', '3', '2', '4']);
assert.deepEqual(filtrar(M, {fecha: 'mes'}, AHORA).length, 4);
assert.deepEqual(filtrar(M, {texto: 'reunion'}, AHORA).map((m) => m.medio_id.at(-1)), ['5'], 'sin tildes');
assert.deepEqual(filtrar(M, {texto: 'solarsur'}, AHORA).map((m) => m.medio_id.at(-1)), ['4'], 'también por la URL');
assert.deepEqual(filtrar(M, {texto: 'tu pantalla'}, AHORA).map((m) => m.medio_id.at(-1)), ['1'], 'también por el origen legible');
assert.deepEqual(filtrar(M, {texto: 'plano olivos'}, AHORA).length, 1, 'todas las palabras');
assert.deepEqual(filtrar(M, {tipo: 'video', fecha: 'ayer'}, AHORA), []);
assert.deepEqual(filtrar(M, {tipo: 'imagen'}, AHORA, ['m-0000000000000004', 'm-x', 'm-0000000000000001']).map((m) => m.medio_id.at(-1)), ['4', '1'],
  'medios.mostrar: esos ids, en su orden (sin filtros)');
assert.ok(pasaFiltro(M[0], {tipo: 'todo', origen: 'todo', fecha: 'todo', texto: ''}, AHORA));
assert.deepEqual(contarTipos(M), {todo: 5, imagen: 2, video: 1, captura: 1, web: 1});
assert.deepEqual(origenesDe(M), ['vision', 'archivo', 'busqueda', 'conversacion']);

// ---------- textos ----------
assert.match(fechaLegible(h(1), AHORA), /^hoy 17:00$/);
assert.match(fechaLegible(h(30), AHORA), /^ayer 12:00$/);
assert.ok(!/^hoy|^ayer/.test(fechaLegible(h(24 * 5), AHORA)));
assert.equal(fechaLegible(0, AHORA), '');
assert.match(subtitulo(M[0], AHORA), /^Captura · Tu pantalla · hoy 17:00$/);
assert.equal(dominio('https://www.solarsur.pe/x'), 'solarsur.pe');
assert.equal(dominio('no es url'), '');

// ---------- carrusel en arco ----------
const c = posArco(3, 3);
assert.deepEqual([c.x, c.z, c.rotY, c.escala, c.opacidad, c.visible], [0, 0, -0, 1, 1, true], 'la del centro, delante y entera');
const d1 = posArco(4, 3), i1 = posArco(2, 3);
assert.ok(d1.x > 0 && i1.x < 0 && Math.abs(d1.x + i1.x) < 1e-9, 'simétrico');
assert.ok(d1.z < 0 && d1.escala < 1 && d1.opacidad < 1, 'las de los lados, detrás y más pequeñas');
assert.ok(d1.rotY < 0 && i1.rotY > 0, 'giradas hacia el centro');
assert.equal(posArco(9, 3).visible, false, 'las lejanas no se pintan');
assert.ok(posArco(3.5, 3).x > 0, 'centro fraccionario durante la animación');
assert.equal(indicePorTecla(0, 5, 'ArrowRight'), 1);
assert.equal(indicePorTecla(0, 5, 'ArrowLeft'), 0, 'acotado');
assert.equal(indicePorTecla(4, 5, 'ArrowRight'), 4);
assert.equal(indicePorTecla(1, 20, 'PageDown'), 6);
assert.equal(indicePorTecla(7, 20, 'Home'), 0);
assert.equal(indicePorTecla(7, 20, 'End'), 19);
assert.equal(indicePorTecla(0, 5, 'a'), null);
assert.equal(indicePorTecla(0, 0, 'ArrowRight'), null);

// ---------- pantalla flotante ----------
const base = {continua: true, auto: true, visible: false, cerradaEnTurno: false};
assert.equal(debeAparecer(base, 'turno.inicio'), true, 'manos libres + auto: aparece sola al responder');
assert.equal(debeAparecer(base, 'turno.oracion'), true);
assert.equal(debeAparecer(base, 'medios.mostrar'), true);
assert.equal(debeAparecer(base, 'tts.envelope'), false);
assert.equal(debeAparecer({...base, continua: false}, 'turno.inicio'), false, 'sin modo continuo: solo cuando se pide');
assert.equal(debeAparecer({...base, auto: false}, 'turno.inicio'), false, 'holo.auto apagado');
assert.equal(debeAparecer({...base, visible: true}, 'turno.inicio'), false);
assert.equal(debeAparecer({...base, cerradaEnTurno: true}, 'turno.oracion'), false, 'la cerraste en este turno: no vuelve');
assert.equal(ATENUAR_MS, 20000);
assert.deepEqual(estadoVisual({modo: 'completo', ultActividad: 0, ahora: 19999}), {atenuada: false, clicATraves: false});
assert.deepEqual(estadoVisual({modo: 'completo', ultActividad: 0, ahora: 20000}), {atenuada: true, clicATraves: false}, 'completo: atenuada pero recibe clics');
assert.deepEqual(estadoVisual({modo: 'mini', ultActividad: 0, ahora: 20000}), {atenuada: true, clicATraves: false}, 'v1.17: el orbe atenuado sigue recibiendo clics');
assert.deepEqual(estadoVisual({modo: 'mini', ultActividad: 0, ahora: 20000, orbeFantasma: true}), {atenuada: true, clicATraves: true}, 'orbe fantasma: clic a través (v1.16)');
assert.deepEqual(estadoVisual({modo: 'mini', ultActividad: 0, ahora: 60000, hover: true}), {atenuada: false, clicATraves: false});
assert.ok(ACTIVIDAD_HOLO.includes('turno.oracion') && !ACTIVIDAD_HOLO.includes('tts.envelope'));
const b = barrasOnda([0.1, 0.5, 0.9], 8);
assert.equal(b.length, 8);
assert.ok(b.every((x) => x >= 0.04 && x <= 1));
assert.ok(b[7] > b[0]);
assert.deepEqual(procesoLegible({nombre: 'tienda-web', estado: 'corriendo', url: 'http://localhost:5173/'}), {nombre: 'tienda-web', estado: 'En marcha', url: 'localhost:5173', ok: true});
assert.equal(procesoLegible({comando: 'npm run dev', estado: 'fallo', url: 'javascript:x'}).url, '');
assert.equal(procesoLegible({}).nombre, 'Proceso');
assert.equal(textoConfirmaciones(0), '');
assert.equal(textoConfirmaciones(1), '1 confirmación pendiente');
assert.equal(textoConfirmaciones(3), '3 confirmaciones pendientes');
console.log('v116.test.mjs OK');
