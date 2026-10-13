// Pruebas de los auxiliares de «eliminar con confirmación» (dist/archivos.js, v1.7). Uso: node tests/archivos.test.mjs
import assert from 'node:assert/strict';
import {tamLegible, elementos, resumenLista, motivoFallo, partirRuta} from '../dist/archivos.js';

assert.equal(tamLegible(0), '0 B');
assert.equal(tamLegible(812), '812 B');
assert.equal(tamLegible(4200), '4,2 kB');
assert.equal(tamLegible(182734), '183 kB');
assert.equal(tamLegible(48312004), '48 MB');
assert.equal(tamLegible(6114656256), '6,1 GB');
assert.equal(tamLegible(999999), '1 MB');
assert.equal(tamLegible(-1), '—');
assert.equal(tamLegible('x'), '—');
assert.equal(elementos(1), '1 elemento');
assert.equal(elementos(37), '37 elementos');
assert.equal(elementos(0), '0 elementos');
assert.equal(resumenLista([{tipo: 'archivo', tam_bytes: 1000}, {tipo: 'carpeta', tam_bytes: 2000, n_items: 3}, {tipo: 'archivo', tam_bytes: 0}]),
  '2 archivos y 1 carpeta · 3 kB en total');
assert.equal(resumenLista([{tipo: 'carpeta', tam_bytes: 5}]), '1 carpeta · 5 B en total');
assert.equal(motivoFallo('no_existe'), 'ya no existe');
assert.equal(motivoFallo('sensible'), 'ruta protegida: Jarvis nunca la toca');
assert.equal(motivoFallo('fuera_de_casa'), 'está fuera de tu carpeta personal');
assert.equal(motivoFallo('otro_motivo'), 'otro motivo');
assert.equal(motivoFallo(''), 'sin detalle');
assert.deepEqual(partirRuta('~/Descargas/a.iso'), {dir: '~/Descargas/', nombre: 'a.iso'});
assert.deepEqual(partirRuta('~/Proyectos/vieja/'), {dir: '~/Proyectos/', nombre: 'vieja'});
assert.deepEqual(partirRuta('suelto'), {dir: '', nombre: 'suelto'});
console.log('archivos.test: OK');
