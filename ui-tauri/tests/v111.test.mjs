// node tests/v111.test.mjs — textos de la palabra «Jarvis» propia (contrato app-v1 §v1.11)
import assert from 'node:assert/strict';
import {textoRecall, textoFalsos, nombreFase, normProgreso, agruparPasos, motivoMuestra, segs, MIN_RECALL, MAX_FALSOS_H} from '../dist/palabra.js';

// recall en lenguaje claro
assert.deepEqual(textoRecall(0.92), {corto: '92 %', claro: 'Te responde 92 de cada 100 veces que dices «Jarvis»'});
assert.equal(textoRecall(1).claro, 'Te respondió todas las veces que dijiste «Jarvis» en la prueba');
for (const x of [null, undefined, '', -0.1, 1.2, 'alto']) assert.equal(textoRecall(x), null, String(x));
// falsas alarmas por hora
assert.equal(textoFalsos(0).claro, 'Ninguna activación por error en las horas de conversación de prueba');
assert.equal(textoFalsos(0.22).claro, 'Se activaría por error ~1 vez cada 5 horas de conversación');
assert.equal(textoFalsos(0.22).corto, '0,22 / h');
assert.equal(textoFalsos(0.5).claro, 'Se activaría por error ~1 vez cada 2 horas de conversación');
assert.equal(textoFalsos(0.9).claro, 'Se activaría por error ~1 vez por hora de conversación');
assert.equal(textoFalsos(1.4).claro, 'Se activaría por error ~1,4 veces por hora de conversación');
assert.equal(textoFalsos(10.1).corto, '10,1 / h');
for (const x of [null, '', -1, 'x']) assert.equal(textoFalsos(x), null, String(x));
// criterio de activable del contrato
assert.equal(MIN_RECALL, 0.85); assert.equal(MAX_FALSOS_H, 0.5);
// fases y progreso
assert.equal(nombreFase('aumentos'), 'Creando variaciones (ruido, eco, distancia)');
assert.equal(nombreFase('calibrando_umbral'), 'Calibrando umbral');
assert.equal(nombreFase(''), 'Entrenando');
assert.equal(normProgreso(0.4), 0.4); assert.equal(normProgreso(40), 0.4); assert.equal(normProgreso(-2), 0); assert.equal(normProgreso('x'), 0);
// pasos agrupados por tipo (orden de aparición, cada tipo una vez)
const g = agruparPasos([{indice: 1, tipo: 'positivo'}, {indice: 2, tipo: 'positivo'}, {indice: 3, tipo: 'negativo'}, {indice: 4, tipo: 'negativo'}]);
assert.deepEqual(g.map((x) => [x.tipo, x.pasos.map((p) => p.indice)]), [['positivo', [1, 2]], ['negativo', [3, 4]]]);
assert.deepEqual(agruparPasos([]), []);
// motivos de repetición
assert.deepEqual(motivoMuestra('dijo_jarvis', 'negativo'), ['se oyó «Jarvis»', 'En este paso no digas «Jarvis»: lee el texto tal cual.']);
assert.equal(motivoMuestra('sin_voz', 'positivo')[0], 'no se oyó voz');
assert.equal(motivoMuestra('raro', 'negativo')[0], 'no se pudo usar la grabación');
assert.equal(segs(70), '1 min 10 s'); assert.equal(segs(40), '40 s'); assert.equal(segs(120), '2 min');
console.log('v111.test: OK');
