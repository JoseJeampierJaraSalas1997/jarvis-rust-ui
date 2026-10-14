// node tests/v111.test.mjs — textos de la palabra «Jarvis» propia (contrato app-v1 §v1.11)
import assert from 'node:assert/strict';
import {textoRecall, textoFalsos, nombreFase, normProgreso, agruparPasos, motivoMuestra, segs, MIN_RECALL, MAX_FALSOS_H,
  MENSAJES_MOTIVO, mensajeToma, NIVEL, posNivel, zonaNivel, avisoNivel, pasoBajito, fraseToma, ESPERA_AUTO_MS} from '../dist/palabra.js';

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

// ---------- v1.11.1: manos libres ----------
// mensajes humanos del contrato; el `mensaje` del backend manda
assert.equal(MENSAJES_MOTIVO.sin_voz, 'No te oí. Habla cuando el círculo esté verde.');
assert.equal(MENSAJES_MOTIVO.saturada, 'Muy fuerte: aléjate un poco del micrófono o habla más suave.');
assert.equal(mensajeToma({motivo: 'saturada'}, 'positivo'), MENSAJES_MOTIVO.saturada);
assert.equal(mensajeToma({motivo: 'saturada', mensaje: '  Más bajito, por favor.  '}, 'positivo'), 'Más bajito, por favor.');
assert.equal(mensajeToma({motivo: 'muy_corta'}, 'negativo'), 'Muy corto: sigue leyendo hasta el final del texto.');
assert.equal(mensajeToma({motivo: 'nuevo_motivo'}, 'positivo'), 'No pude usar esa toma. Repítela.');
assert.equal(mensajeToma({}, 'negativo'), 'No pude usar esa lectura. Vuelve a leer el texto.');
for (const m of ['sin_voz', 'saturada', 'muy_corta', 'muy_larga', 'ruido']) assert.ok(!/_/.test(mensajeToma({motivo: m}, 'positivo')), m);
// medidor: −60..0 dBFS; zona ideal −36..−6
assert.deepEqual(NIVEL, {piso: -60, bajo: -36, alto: -6});
assert.equal(posNivel(-60), 0); assert.equal(posNivel(0), 1); assert.equal(posNivel(-30), 0.5); assert.equal(posNivel(-120), 0); assert.equal(posNivel(3), 1); assert.equal(posNivel('x'), 0);
assert.equal(zonaNivel(-20, true), 'ideal'); assert.equal(zonaNivel(-40, true), 'bajo'); assert.equal(zonaNivel(-2, true), 'alto');
assert.equal(zonaNivel(-2, false), 'alto', 'saturar sin voz también es alto'); assert.equal(zonaNivel(-50, false), 'silencio'); assert.equal(zonaNivel(null, true), 'silencio');
// avisos con tendencia (sin parpadeo por un solo fotograma)
assert.deepEqual(avisoNivel([]), ['silencio', '']);
assert.deepEqual(avisoNivel(['silencio', 'silencio', 'ideal']), ['ideal', '']);
assert.equal(avisoNivel(['ideal', 'ideal', 'ideal'])[0], 'ideal');
assert.equal(avisoNivel(['ideal', 'alto', 'ideal', 'alto'])[1], 'Demasiado alto: aléjate un poco o habla más suave');
assert.equal(avisoNivel(['bajo', 'bajo', 'bajo', 'bajo', 'silencio'])[1], 'Muy bajo: acércate un poco o habla con tu voz normal');
assert.equal(avisoNivel(['bajo', 'bajo', 'bajo', 'bajo'], true)[1], 'Bajito, como pide este paso');
assert.equal(avisoNivel(['bajo', 'ideal', 'ideal', 'ideal'])[0], 'ideal');
assert.ok(pasoBajito('Bajito, casi susurrando')); assert.ok(pasoBajito('Aléjate ~2 m del micrófono')); assert.ok(!pasoBajito('Rápido, sin pausa')); assert.ok(!pasoBajito(null));
// órdenes: una por repetición
const ord = 'Jarvis, apaga la luz · ¿qué hora es? · pon música';
assert.equal(fraseToma(ord, 1), 'Jarvis, apaga la luz'); assert.equal(fraseToma(ord, 2), 'Jarvis, ¿qué hora es?'); assert.equal(fraseToma(ord, 4), 'Jarvis, apaga la luz');
assert.equal(fraseToma('Hola Jarvis', 3), 'Hola Jarvis'); assert.equal(fraseToma('Jarvis, pon música', 2), 'Jarvis, pon música'); assert.equal(fraseToma('', 1), '');
// backend real: paso «orden» con `textos` y consejos «Aléjate unos 2 metros» / subtipo
assert.equal(fraseToma('Jarvis, <orden>', 2, ['Jarvis, ¿qué hora es?', 'Jarvis, abre el correo.']), 'Jarvis, abre el correo.');
assert.equal(fraseToma('Jarvis, <orden>', 3, ['Jarvis, ¿qué hora es?', 'Jarvis, abre el correo.']), 'Jarvis, ¿qué hora es?');
assert.ok(pasoBajito('Aléjate unos 2 metros del micrófono y dilo normal.')); assert.ok(pasoBajito('', 'lejos')); assert.ok(pasoBajito('', 'bajito'));
assert.ok(!pasoBajito('Dilo rápido, como cuando tienes prisa.', 'rapido'));
assert.ok(ESPERA_AUTO_MS > 3000 && ESPERA_AUTO_MS < 10000, 'esperar al backend (≤ 3 s cancelando un turno) antes de caer al flujo PTT');
console.log('v111.test: OK');
