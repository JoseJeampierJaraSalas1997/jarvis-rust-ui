// Pruebas de los auxiliares de la delegación a Claude Code (dist/deleg.js, v1.4). Uso: node tests/deleg.test.mjs
import assert from 'node:assert/strict';
import {mmss, duracionLegible, slugDeRama, fechaLegible, RESULTADOS} from '../dist/deleg.js';

assert.equal(mmss(0), '00:00');
assert.equal(mmss(9.9), '00:09');
assert.equal(mmss(599), '09:59');
assert.equal(mmss(3725), '1:02:05');
assert.equal(mmss(-5), '00:00');
assert.equal(duracionLegible(42.4), '42 s');
assert.equal(duracionLegible(812.4), '13 min 32 s');
assert.equal(duracionLegible(1800), '30 min');
assert.equal(duracionLegible(7260), '2 h 1 min');
assert.equal(duracionLegible('x'), '0 s');
assert.equal(slugDeRama('jarvis/conversor-monedas-20261013-1015'), 'conversor-monedas');
assert.equal(slugDeRama('jarvis/aybar-front-web-boton-20261012-1105'), 'aybar-front-web-boton');
assert.equal(slugDeRama(''), 'tarea');
assert.equal(fechaLegible(null), '');
assert.match(fechaLegible(Date.now() / 1000), /^hoy \d\d:\d\d$/);
assert.match(fechaLegible((Date.now() - 864e5) / 1000), /^ayer /);
assert.deepEqual(Object.keys(RESULTADOS).sort(), ['cancelada', 'error', 'ok', 'tiempo_agotado']);
console.log('deleg.test: OK');
