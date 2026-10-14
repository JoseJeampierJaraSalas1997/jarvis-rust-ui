// node tests/v114.test.mjs — textos y utilidades del ejecutor (contrato app-v1 §v1.14)
import assert from 'node:assert/strict';
import {ESTADOS, estadoLegible, quienPide, caducidad, CADUCA_S, limpiarAnsi, anadirLineas, MAX_LINEAS, partirCodigo, textoAccion, hostUrl, ordenar,
  ARMADO_EJECUTOR_MS} from '../dist/ejecutor.js';

// estados de un proceso
for (const e of ['corriendo', 'terminado', 'fallo', 'detenido']) assert.ok(ESTADOS[e], e);
assert.equal(estadoLegible({estado: 'corriendo'}), 'Corriendo');
assert.equal(estadoLegible({estado: 'terminado', codigo: 0}), 'Terminó bien');
assert.equal(estadoLegible({estado: 'terminado'}), 'Terminó bien');
assert.equal(estadoLegible({estado: 'terminado', codigo: 2}), 'Terminó con código 2');
assert.equal(estadoLegible({estado: 'fallo', codigo: 1}), 'Falló (código 1)');
assert.equal(estadoLegible({estado: 'fallo'}), 'Falló');
assert.equal(estadoLegible({estado: 'detenido', codigo: -15}), 'Detenido');
// quién lo pide
const info = (id) => ({desarrollador: {nombre: 'Desarrollador', color: '#0ea5e9', icono: 'codigo'}}[id] || {nombre: id});
assert.deepEqual(quienPide({origen: 'jarvis'}, info), {texto: 'Jarvis', sub: '', color: null, icono: '', esp: false});
assert.equal(quienPide({origen: 'hermes'}, info).sub, 'su agente');
const q = quienPide({origen: 'hermes', especialista: 'desarrollador'}, info);
assert.deepEqual([q.texto, q.sub, q.color, q.esp], ['Desarrollador', 'especialista', '#0ea5e9', true]);
assert.equal(quienPide({origen: 'hermes', especialista: 'ing-qa'}, null).texto, 'ing-qa');
// caducidad: la del backend o 5 min desde que llegó
assert.equal(CADUCA_S, 300);
assert.equal(caducidad({caduca_ts: 2e9}, 1e9), 2e9);
assert.equal(caducidad({}, 1000), 1300);
assert.equal(caducidad({caduca_ts: -3}, 1000), 1300);
assert.ok(ARMADO_EJECUTOR_MS >= 1200, 'Permitir tarda al menos lo mismo que las otras confirmaciones en armarse');
// consola: ANSI fuera, tope de 2000
assert.equal(limpiarAnsi('\x1b[32m✓\x1b[39m built in \x1b[1m1.2s\x1b[22m'), '✓ built in 1.2s');
assert.equal(limpiarAnsi('a\x07b\tc'), 'ab\tc');
assert.equal(limpiarAnsi('\x1b]8;;http://x\x07enlace\x1b]8;;\x07'), 'enlace');
assert.equal(limpiarAnsi(null), '');
const buf = [];
assert.equal(anadirLineas(buf, Array.from({length: 1500}, (_, i) => `l${i}`)), 0);
assert.equal(anadirLineas(buf, Array.from({length: 800}, (_, i) => `m${i}`)), 300);
assert.equal(buf.length, MAX_LINEAS);
assert.equal(MAX_LINEAS, 2000);
assert.equal(buf[0], 'l300');
assert.equal(buf.at(-1), 'm799');
// acciones: `código` como <code>, y el código de salida solo si no está ya en el resumen
assert.deepEqual(partirCodigo('Ejecuté `git status` en `~/p`'), [{t: 'Ejecuté '}, {t: 'git status', code: true}, {t: ' en '}, {t: '~/p', code: true}]);
assert.deepEqual(partirCodigo('sin cerrar `x'), [{t: 'sin cerrar `x'}]);
assert.deepEqual(partirCodigo('<b>no es html</b>'), [{t: '<b>no es html</b>'}]);
assert.deepEqual(textoAccion({tipo: 'app', resumen: 'Abrí Spotify'}), {resumen: 'Abrí Spotify', extra: '', mal: false});
assert.deepEqual(textoAccion({tipo: 'comando', resumen: 'Ejecuté `git status`', codigo: 0}), {resumen: 'Ejecuté `git status`', extra: ' (código 0)', mal: false});
assert.deepEqual(textoAccion({tipo: 'comando', resumen: 'Ejecuté `make` (código 2)', codigo: 2}), {resumen: 'Ejecuté `make` (código 2)', extra: '', mal: true});
assert.equal(textoAccion({resumen: '  '}).resumen, 'Acción del ejecutor');
// URL y orden
assert.equal(hostUrl('http://localhost:5173/'), 'localhost:5173');
assert.equal(hostUrl('https://127.0.0.1:8000/app?x=1'), '127.0.0.1:8000');
const o = ordenar([{id: 'a', estado: 'terminado', t: 9}, {id: 'b', estado: 'corriendo', t: 1}, {id: 'c', estado: 'corriendo', t: 5}, {id: 'd', estado: 'fallo', t: 3}]);
assert.deepEqual(o.map((x) => x.id), ['c', 'b', 'a', 'd']);
console.log('v114.test.mjs: OK');
