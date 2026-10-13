// node tests/v112.test.mjs — textos de las tareas en segundo plano (contrato app-v1 §v1.12)
import assert from 'node:assert/strict';
import {RESULTADOS, infoResultado, faseLegible, textoProgreso, recortar, pareceTecnico, explicacion, duracionDe, haceCuanto, textoChip} from '../dist/tareas.js';

// resultados del contrato (y uno desconocido → error)
for (const r of ['ok', 'error', 'cancelada', 'tiempo_agotado']) assert.ok(RESULTADOS[r], r);
assert.equal(infoResultado('raro').e, 'err');
assert.equal(infoResultado('tiempo_agotado').titulo, 'La tarea se cortó');
// fases: conocidas, desconocidas legibles, vacía
assert.equal(faseLegible('reintentando'), 'Se cortó la conexión: reintentando');
assert.equal(faseLegible('EN_COLA'), 'En cola: empieza cuando termine la anterior');
assert.equal(faseLegible('leyendo_resultados'), 'Leyendo resultados');
assert.equal(faseLegible(''), 'Trabajando');
// progreso: herramienta > fase; en cola manda
assert.equal(textoProgreso({fase: 'herramienta', herramienta: 'web_search'}), 'Buscando en la web…');
assert.equal(textoProgreso({fase: 'herramienta', herramienta: 'file.read_file'}), 'Leyendo archivo…');
assert.equal(textoProgreso({fase: 'redactando', herramienta: ''}), 'Redactando la respuesta');
assert.equal(textoProgreso({estado: 'en_cola', fase: 'en_cola', herramienta: 'web'}), 'En cola: empieza cuando termine la anterior');
// recorte por palabra
assert.equal(recortar('Investigar los precios de las tarjetas gráficas de segunda mano', 30), 'Investigar los precios de las…');
assert.equal(recortar('  corto  ', 30), 'corto');
// lenguaje claro: los errores técnicos no se enseñan tal cual
assert.ok(pareceTecnico('httpx.ReadTimeout: timed out'));
assert.ok(pareceTecnico('Clean EOF, no finish_reason'));
assert.ok(!pareceTecnico('Hermes no pudo abrir la página del banco.'));
assert.equal(explicacion('ok', 'Encontré 3 ofertas por debajo de 300 €.'), 'Encontré 3 ofertas por debajo de 300 €.');
assert.equal(explicacion('ok', ''), 'Terminé la tarea.');
assert.equal(explicacion('error', 'Hermes no pudo abrir la página del banco.'), 'No pude terminarla: Hermes no pudo abrir la página del banco.');
assert.equal(explicacion('error', 'Traceback (most recent call last): KeyError'), 'El agente tuvo un problema y no pude terminarla. Puedes pedírmela otra vez.');
assert.match(explicacion('tiempo_agotado', 'PlazoAgotado tras 180 s'), /dejó de dar señales.*Puedes pedírmela otra vez\.$/);
assert.match(explicacion('tiempo_agotado', 'Llevaba 4 de 6 páginas revisadas.'), /colgada\. Llevaba 4 de 6 páginas revisadas\.$/);
assert.match(explicacion('cancelada', ''), /^La cancelaste/);
// duración: la del backend o fin − inicio
assert.equal(duracionDe({t0: 1000, fin: {t: 61000, duracion_s: null}}), 60);
assert.equal(duracionDe({t0: 1000, fin: {t: 61000, duracion_s: 131}}), 131);
assert.equal(duracionDe({t0: 1000, fin: null}), null);
// «hace…»
const ahora = new Date(2026, 9, 13, 18, 0).getTime();
assert.equal(haceCuanto(ahora - 20e3, ahora), 'hace un momento');
assert.equal(haceCuanto(ahora - 5 * 60e3, ahora), 'hace 5 min');
assert.equal(haceCuanto(ahora - 2 * 3600e3, ahora), 'hace 2 h');
assert.equal(haceCuanto(new Date(2026, 9, 13, 9, 5).getTime(), ahora), 'hoy 09:05');
assert.equal(haceCuanto(new Date(2026, 9, 12, 21, 40).getTime(), ahora), 'ayer 21:40');
assert.equal(haceCuanto(new Date(2026, 9, 1, 8, 0).getTime(), ahora), '1 oct 08:00');
// chip
assert.equal(textoChip(0), 'Tareas'); assert.equal(textoChip(2), 'Tareas 2');
console.log('v112.test: OK');
