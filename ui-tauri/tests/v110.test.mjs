// node tests/v110.test.mjs — lógica pura de la v1.10 (carpetas del estudio y flujos de trabajo), sin DOM
import assert from 'node:assert/strict';
import {totalesSeleccion, etaSeleccion, nombreCarpeta, motivoExclusion, notaCarpeta, cancelado} from '../dist/estudio.js';
import {plantillas, marcadores, frasesDeTexto, validarFlujo, borradorQuemado, nuevoIdPaso, canonico, cuentaPasos, etiquetaAccion, ACCIONES, LIM, ESPERAS} from '../dist/flujos.js';

let n = 0;
const t = (nombre, f) => { f(); n++; };

const CARPETAS = [
  {ruta: 'Documentos', n_archivos: 1240, bytes: 320e6, n_proyectos: 0, seleccionada: true},
  {ruta: 'Proyectos', n_archivos: 800, bytes: 12e6, n_proyectos: 5, seleccionada: true},
  {ruta: 'Descargas', n_archivos: 5100, bytes: 2.1e9, n_proyectos: 1, seleccionada: false},
];
const SOL = {eta_min: 60, carpetas: CARPETAS};

t('totales de lo marcado', () => {
  const s = totalesSeleccion(CARPETAS, new Set(['Documentos', 'Proyectos']));
  assert.deepEqual(s, {n: 2, n_archivos: 2040, bytes: 332e6, n_proyectos: 5});
  assert.deepEqual(totalesSeleccion(CARPETAS, new Set()), {n: 0, n_archivos: 0, bytes: 0, n_proyectos: 0});
  assert.equal(totalesSeleccion(undefined, new Set(['x'])).n, 0);
});
t('ETA de lo marcado: proporcional al peso, nunca mayor que la total', () => {
  const todo = etaSeleccion(SOL, new Set(CARPETAS.map((c) => c.ruta)));
  assert.equal(Math.round(todo), 60);
  const parte = etaSeleccion(SOL, new Set(['Documentos', 'Proyectos']));
  assert.ok(parte > 0 && parte < 60, String(parte));
  // los proyectos pesan más que su nº de archivos
  assert.ok(etaSeleccion(SOL, new Set(['Proyectos'])) > 60 * 800 / 7140);
  assert.equal(etaSeleccion(SOL, new Set()), 0);
  assert.equal(etaSeleccion({eta_min: 42}, new Set()), 42, 'sin carpetas (v1.9) → la del backend');
  assert.ok(etaSeleccion({eta_min: 10, carpetas: [{ruta: 'a', n_archivos: 1}]}, new Set(['a'])) >= 0.5);
});
t('nombres y motivos legibles', () => {
  assert.equal(nombreCarpeta('Documentos'), '~/Documentos');
  assert.equal(nombreCarpeta('.'), '~ (archivos sueltos)');
  assert.match(motivoExclusion('sensibles'), /sensibles/i);
  assert.equal(motivoExclusion('ocultas'), 'Carpetas y archivos ocultos');
  assert.equal(motivoExclusion('raro_nuevo'), 'Raro nuevo');
  assert.equal(motivoExclusion(''), 'Otros');
});

const FLUJO = {nombre: 'Cierre del día', descripcion: 'x', frases: ['cierre del día'],
  parametros: [{nombre: 'fecha', pregunta: '¿Qué día?', tipo: 'fecha'}],
  pasos: [{id: 'p1', titulo: 'Pendientes', accion: 'consultar_conocimiento', instruccion: 'Lo pendiente del {fecha}', confirmar: false},
          {id: 'p2', titulo: 'Informe', accion: 'crear_artefacto', instruccion: 'Resume {resultado.p1}', confirmar: true}]};

t('marcadores de las instrucciones', () => {
  assert.deepEqual(plantillas('Hola {fecha} y { resultado.p1 } {}'), [{tipo: 'param', nombre: 'fecha'}, {tipo: 'resultado', nombre: 'p1'}]);
  assert.deepEqual(plantillas(''), []);
});
t('frases: separadas por ; o líneas, sin repetir', () => {
  assert.deepEqual(frasesDeTexto(' cierre del día ; Cierre del día;; cierra mi día\nfin  de   jornada'), ['cierre del día', 'cierra mi día', 'fin de jornada']);
  assert.deepEqual(frasesDeTexto(''), []);
});
t('marcadores como el backend: {{ }} literales, llaves sueltas o vacías = error', () => {
  assert.deepEqual(marcadores('Busca {tema} y { resultado.p1 }; {{literal}}'), {lista: ['tema', 'resultado.p1'], error: null});
  for (const malo of ['{', '}', 'a { b', '{}', '{ }', 'x}y', '{a{b}']) assert.ok(marcadores(malo).error, malo);
  assert.deepEqual(marcadores(''), {lista: [], error: null});
});
t('validar flujo: lo que el backend rechazaría impide guardar', () => {
  assert.deepEqual(validarFlujo(FLUJO), {errores: [], avisos: []});
  const malo = structuredClone(FLUJO);
  malo.nombre = ' '; malo.pasos[0].instruccion = ''; malo.pasos[1].accion = 'borrar_todo';
  assert.equal(validarFlujo(malo).errores.length, 3);
  const pl = structuredClone(FLUJO);
  pl.pasos[0].instruccion = 'Usa {resultado.p2} y {cliente}';
  const r = validarFlujo(pl);
  assert.equal(r.errores.length, 2, 'resultado de un paso posterior y parámetro inexistente: el backend responde invalido');
  assert.equal(r.avisos.length, 1, '{fecha} ya no se usa en ningún paso');
  assert.equal(validarFlujo({...FLUJO, pasos: [{...FLUJO.pasos[0], instruccion: 'Llave { suelta'}]}).errores.length, 1);
  assert.ok(validarFlujo({...FLUJO, pasos: []}).errores.length);
  assert.ok(validarFlujo({...FLUJO, parametros: [{nombre: 'x', pregunta: '?', tipo: 'opcion', opciones: []}]}).errores.length);
  assert.ok(validarFlujo({...FLUJO, parametros: [{nombre: 'fecha', pregunta: '?', tipo: 'opcion', opciones: ['a', 'b', 'c', 'd', 'e']}]}).errores.length, '2..4 opciones');
  assert.ok(validarFlujo({...FLUJO, nombre: 'x'.repeat(LIM.nombre + 1)}).errores.length);
  assert.ok(validarFlujo({...FLUJO, frases: Array.from({length: 9}, (_, i) => `f${i}`)}).errores.length, '≤ 8 frases');
  const muchos = Array.from({length: LIM.pasos + 1}, (_, i) => ({id: `p${i + 1}`, titulo: 't', accion: 'conversar', instruccion: 'x {fecha}'}));
  assert.ok(validarFlujo({...FLUJO, pasos: muchos}).errores.some((e) => e.includes('Como mucho 20 pasos')));
  assert.ok(validarFlujo({...FLUJO, pasos: [{...FLUJO.pasos[0], instruccion: 'x'.repeat(LIM.instruccion + 1)}]}).errores.length);
});
t('guardar: qué errores del backend queman el borrador', () => {
  assert.ok(borradorQuemado('invalido: ese borrador no existe o el nonce no coincide'));
  assert.ok(borradorQuemado('invalido: el borrador caducó'));
  assert.ok(!borradorQuemado('invalido: pasos[1].accion no permitida'), 'el flujo editado inválido no quema el borrador');
  assert.ok(!borradorQuemado('invalido: flujo.pasos {cliente} no es un parámetro declarado'));
  assert.ok(!borradorQuemado('ocupado: algo'));
  assert.equal(ESPERAS.confirmar.length > 0 && ESPERAS.parametro.length > 0, true);
});
t('estudio: nota de carpeta (solo_raiz, motivo) y fin cancelado del backend real', () => {
  assert.equal(notaCarpeta({ruta: 'Documentos', seleccionada: true, solo_raiz: true}), 'solo los archivos sueltos');
  assert.equal(notaCarpeta({ruta: 'Descargas', seleccionada: false, motivo: 'descargas'}), 'sin marcar: descargas');
  assert.equal(notaCarpeta({ruta: 'Notas', seleccionada: true}), '');
  assert.ok(cancelado({resultado: 'cancelado'}) && cancelado({motivo: 'cancelado'}) && !cancelado({resultado: 'ok'}));
});
t('ids de pasos nuevos y forma canónica', () => {
  assert.equal(nuevoIdPaso(FLUJO.pasos), 'p3');
  assert.equal(nuevoIdPaso([{id: 'p2'}]), 'p3');
  assert.equal(nuevoIdPaso([]), 'p1');
  const c = canonico({...FLUJO, nombre: '  Cierre   del día ', creado: 1, extra: 2});
  assert.equal(c.nombre, 'Cierre del día');
  assert.ok(!('creado' in c) && !('extra' in c));
  assert.equal(JSON.stringify(canonico(FLUJO)), JSON.stringify(canonico(structuredClone(FLUJO))), 'sin editar → igual');
  assert.ok(!('opciones' in c.parametros[0]), 'opciones solo en los de tipo opción');
});
t('progreso de una ejecución', () => {
  const p = [{estado: 'hecho'}, {estado: 'omitido'}, {estado: 'en_curso'}, {estado: 'pendiente'}, {estado: 'pendiente'}];
  assert.deepEqual(cuentaPasos(p), {hechos: 2, total: 5, actual: 3, pc: 40});
  assert.equal(cuentaPasos([{estado: 'hecho'}], 4).total, 4, 'total del evento si es mayor');
  assert.equal(cuentaPasos([{estado: 'hecho'}, {estado: 'esperando_confirmacion'}]).actual, 2);
  assert.deepEqual(cuentaPasos([]), {hechos: 0, total: 0, actual: 0, pc: 0});
});
t('acciones con nombre legible (las 11 del contrato)', () => {
  assert.equal(Object.keys(ACCIONES).length, 11);
  assert.equal(etiquetaAccion('buscar_web'), 'Búsqueda web');
  assert.equal(etiquetaAccion('nueva_via'), 'nueva via');
});
console.log(`v110: ${n} pruebas OK`);
