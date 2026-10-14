// node tests/v115.test.mjs — centro del grafo funcional y manos libres permanente (contrato app-v1 §v1.15)
import assert from 'node:assert/strict';
import {modeloDesdeGrafo, accionesDe, textoPreguntar, textoAbrir, textoContinuar, fechaLegible, rectPanel, faseNarracion, nombreTipo,
  ACCIONES, ACTIVACIONES_SIN_USUARIO} from '../dist/nodo.js';
import {vistaManos, encendido, avisoCambio, errorSet, PAUSAS, AVISO_PRIMERA_VEZ} from '../dist/manos.js';

// ---------- respaldo sin backend v1.15: lo que ya trae el nodo del grafo ----------
const n = {id: 'sesion:api-0001', tipo: 'sesion', etiqueta: 'Resumen de noticias', detalle: '2026-10-12 21:09'};
const vec = [{id: 'yo', tipo: 'yo', etiqueta: 'Yo'}, {id: 'proyecto:0', tipo: 'proyecto', etiqueta: 'jarvis'}, null];
let m = modeloDesdeGrafo(n, vec);
assert.equal(m.titulo, 'Resumen de noticias');
assert.equal(m.parcial, true);
assert.deepEqual(m.bloques, [{tipo: 'texto', texto: '2026-10-12 21:09'}]);
assert.deepEqual(m.relacionados, [{id: 'proyecto:0', tipo: 'proyecto', etiqueta: 'jarvis'}], 'sin «yo» ni nulos');
assert.deepEqual(accionesDe(m).map((a) => a.tipo), ['preguntar'], 'sin backend solo se puede preguntar');
// detalle igual a la etiqueta: no se repite
assert.deepEqual(modeloDesdeGrafo({id: 'd', tipo: 'dato', etiqueta: 'Vive en Lima', detalle: ' Vive  en Lima '}).bloques, []);
assert.equal(modeloDesdeGrafo({id: 'x', tipo: 'skill', etiqueta: '  '}).titulo, 'Skill');

// ---------- acciones: orden fijo, solo las conocidas, narrar opcional ----------
const det = {id: 'skill:a', tipo: 'skill', titulo: 'arxiv', acciones: [{tipo: 'abrir', ruta: '~/.hermes/skills/arxiv/SKILL.md'}, 'continuar', {tipo: 'volar'}, {tipo: 'narrar'}, 'preguntar']};
assert.deepEqual(accionesDe(det).map((a) => a.tipo), ['narrar', 'preguntar', 'abrir', 'continuar']);
assert.deepEqual(accionesDe(det, {narrar: false}).map((a) => a.tipo), ['preguntar', 'abrir', 'continuar']);
assert.equal(ACCIONES.narrar, 'Escúchalo');
assert.equal(ACCIONES.preguntar, 'Preguntar sobre esto');

// ---------- textos que la app pone en la caja o le pide a Jarvis ----------
assert.equal(textoPreguntar({tipo: 'sesion', titulo: 'Plan de la app Jarvis'}), 'Sobre la sesión «Plan de la app Jarvis»: ');
assert.equal(textoPreguntar({tipo: 'yo', titulo: 'Jeampier'}), 'Sobre lo que sabes de mí: ');
assert.match(textoPreguntar({tipo: 'tarea', titulo: 'x'.repeat(200)}), /^Sobre la tarea «x{79}…»: $/);
assert.equal(textoAbrir(det, accionesDe(det)[2]), 'Abre ~/.hermes/skills/arxiv/SKILL.md');
assert.equal(textoAbrir({tipo: 'proyecto', titulo: 'Jarvis', ruta: '~/jarvis'}, {tipo: 'abrir'}), 'Abre ~/jarvis');
assert.equal(textoAbrir({tipo: 'proyecto', titulo: 'Jarvis'}, {tipo: 'abrir'}), 'Abre el proyecto «Jarvis»');
assert.equal(textoContinuar({tipo: 'sesion', titulo: 'Viaje a Cusco'}), 'Continuemos la conversación «Viaje a Cusco»: ');
// contexto del backend (acción preguntar): se usa tal cual
assert.equal(textoPreguntar({tipo: 'sesion', titulo: 'x'}, {tipo: 'preguntar', contexto: 'Sobre «Revisar el presupuesto de la app»'}), 'Sobre «Revisar el presupuesto de la app»: ');
assert.equal(textoPreguntar({tipo: 'sesion', titulo: 'x'}, {tipo: 'preguntar', contexto: 'Sobre «x»: '}), 'Sobre «x»: ');
assert.equal(nombreTipo('yo'), 'Tú');
assert.equal(nombreTipo('raro'), 'Nodo');

// ---------- fecha ----------
assert.match(fechaLegible(1760308800), /2025/);
assert.equal(fechaLegible('2026-10-12 21:09'), '2026-10-12 21:09');
assert.equal(fechaLegible(null), '');
assert.equal(fechaLegible(-3), '');

// ---------- rectángulo del panel: centrado en la esfera, legible y sin salirse ----------
let r = rectPanel({x: 490, y: 480, r: 211}, 1440, 900, 964);
assert.equal(r.w, Math.round(211 * 2.3));
assert.ok(r.h >= 320 && r.top >= 64 && r.top + r.h <= 900 - 12, JSON.stringify(r));
assert.ok(r.left >= 12 && r.left + r.w <= 964 - 16, JSON.stringify(r));
assert.equal(r.x, r.left + r.w / 2);
r = rectPanel({x: 300, y: 420, r: 90}, 1000, 700, 560);   // esfera pequeña: tamaño mínimo legible, dentro del hueco
assert.ok(r.w >= 340 && r.h >= 320 && r.left + r.w <= 560 - 16 + 1 && r.left >= 12, JSON.stringify(r));
r = rectPanel({x: 500, y: 450, r: 400}, 1400, 900, 1000);   // esfera enorme: topes
assert.ok(r.w <= 600 && r.h <= 680, JSON.stringify(r));

// ---------- narración: pedir → preparando → hablando → fin; detener / error / cancelado → nada ----------
let f = 'nada';
for (const [ev, esp] of [[{t: 'pedir'}, 'pidiendo'], [{t: 'estado', estado: 'pensando'}, 'pidiendo'], [{t: 'resp'}, 'preparando'],
  [{t: 'estado', estado: 'pensando'}, 'preparando'], [{t: 'estado', estado: 'hablando'}, 'hablando'], [{t: 'estado', estado: 'hablando'}, 'hablando'],
  [{t: 'estado', estado: 'inactivo'}, 'fin'], [{t: 'fin', resultado: 'ok'}, 'fin']]) {
  f = faseNarracion(f, ev); assert.equal(f, esp, JSON.stringify(ev));
}
assert.equal(faseNarracion('hablando', {t: 'fin', resultado: 'ok'}), 'fin');
assert.equal(faseNarracion('hablando', {t: 'fin', resultado: 'cancelado'}), 'nada');
assert.equal(faseNarracion('preparando', {t: 'detener'}), 'nada');
assert.equal(faseNarracion('pidiendo', {t: 'error'}), 'nada');
assert.equal(faseNarracion('nada', {t: 'estado', estado: 'hablando'}), 'nada', 'otra respuesta hablada no enciende la onda');
assert.equal(faseNarracion('hablando', {t: 'resp'}), 'hablando', 'la resp puede llegar tarde');
assert.ok(ACTIVACIONES_SIN_USUARIO.includes('narrar') && ACTIVACIONES_SIN_USUARIO.includes('flujo') && !ACTIVACIONES_SIN_USUARIO.includes('texto'));

// ---------- manos libres ----------
assert.equal(vistaManos(null).modo, 'na');
assert.equal(vistaManos({activo: false}).modo, 'off');
assert.deepEqual([vistaManos({activo: true}).modo, vistaManos({activo: true}).indicador], ['on', 'Te escucho siempre']);
assert.equal(vistaManos({activo: false, motivo: 'reunion'}).modo, 'pausa');
assert.equal(vistaManos({activo: false, preferido: true, motivo: 'reunion'}).indicador, 'En pausa: estás en una reunión');
assert.equal(vistaManos({activo: false, preferido: true, motivo: 'sin_perfil'}).indicador, 'En pausa: primero graba tu voz en Mi voz');
assert.equal(vistaManos({activo: false, preferido: true, motivo: 'palabra'}).modo, 'pausa');
assert.equal(vistaManos({activo: false, preferido: true}).indicador, 'En pausa');
assert.equal(vistaManos({activo: false, preferido: false, motivo: 'reunion'}).modo, 'off', 'apagado: una reunión no lo pausa');
assert.equal(vistaManos({activo: true, preferido: true}).modo, 'on');
assert.equal(vistaManos({activo: false, preferido: false, motivo: 'voz'}).modo, 'off');
assert.equal(vistaManos({activo: false, motivo: 'usuario'}).modo, 'off');
for (const k of ['reunion', 'palabra', 'enrolamiento', 'sin_perfil', 'no_disponible']) assert.match(PAUSAS[k], /^En pausa: /);
assert.equal(encendido({activo: false}), false);
assert.equal(encendido(null), false);
assert.equal(avisoCambio({activo: true}, {activo: false, motivo: 'reunion'}), 'Manos libres en pausa: empezó una reunión.');
assert.equal(avisoCambio({activo: false, preferido: true, motivo: 'reunion'}, {activo: true, preferido: true}), 'Terminó la reunión: vuelvo a escucharte siempre.');
assert.equal(avisoCambio({activo: true, preferido: true}, {activo: false, preferido: false, motivo: 'voz'}), 'Manos libres apagado: me pediste silencio.');
assert.equal(avisoCambio({activo: false, preferido: false}, {activo: false, preferido: false, motivo: 'reunion'}), null);
assert.equal(errorSet('invalido: necesito tu perfil de voz activo para escucharte siempre'), 'Primero graba tu voz en Mi voz: así sé que eres tú cuando te escucho siempre.');
assert.equal(errorSet('timeout: sin respuesta'), null);
assert.equal(encendido({activo: false, preferido: true, motivo: 'reunion'}), true);
assert.equal(avisoCambio({activo: false}, {activo: true}), null, 'el botón no avisa en la conversación');
assert.equal(avisoCambio(null, {activo: true}), null);
assert.equal(AVISO_PRIMERA_VEZ, 'Te escucharé siempre y solo responderé a tu voz cuando me hables a mí. En reuniones me pauso solo. Di «Jarvis, silencio» para apagarlo.');

console.log('v1.15: OK (detalle de nodo: respaldo, acciones, textos, fecha, rectángulo, narración; manos libres: vista, pausa, avisos)');
