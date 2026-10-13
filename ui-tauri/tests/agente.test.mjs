// Pruebas de los textos del agente y de la marca de visión (dist/agente.js, v1.6/v1.7). Uso: node tests/agente.test.mjs
import assert from 'node:assert/strict';
import {textoHerramienta, etiquetaHerramienta, familia, estadoDetalle, detalleLegible, nombreBase, marcaVision, INICIO_VIA} from '../dist/agente.js';

// archivos de Hermes
assert.equal(textoHerramienta('read_file'), 'Leyendo archivo…');
assert.equal(textoHerramienta('write_file'), 'Escribiendo archivo…');
assert.equal(textoHerramienta('patch'), 'Editando archivo…');
assert.equal(textoHerramienta('search_files'), 'Buscando archivos…');
assert.equal(textoHerramienta('file.read_file'), 'Leyendo archivo…', 'con prefijo del conjunto');
assert.equal(etiquetaHerramienta('read_file'), 'archivo · leer');
assert.equal(familia('patch'), 'archivo');
// navegador
assert.equal(textoHerramienta('browser_navigate'), 'Navegando…');
assert.equal(textoHerramienta('browser_snapshot'), 'Leyendo la página…');
assert.equal(textoHerramienta('browser_click'), 'Haciendo clic en la página…');
assert.equal(textoHerramienta('browser.navigate'), 'Navegando…');
assert.equal(textoHerramienta('browser_algo_nuevo'), 'Usando el navegador…');
assert.equal(etiquetaHerramienta('browser_navigate'), 'navegador · abrir');
assert.equal(familia('browser_click'), 'navegador');
assert.equal(nombreBase('browser:click'), 'browser_click');
// visión
assert.equal(textoHerramienta('captura_pantalla'), 'Capturando tu pantalla…');
assert.equal(textoHerramienta('leer_ventana'), 'Leyendo la ventana activa…');
assert.equal(familia('leer_ventana'), 'vision');
assert.equal(INICIO_VIA.ver_pantalla, 'Mirando tu pantalla…');
// v1.2 y desconocidas
assert.equal(textoHerramienta('web'), 'Buscando en la web…');
assert.equal(textoHerramienta('memory_add'), 'Guardando en la memoria…');
assert.equal(textoHerramienta('cosa_rara'), 'Usando «cosa rara»…');
assert.equal(textoHerramienta(''), 'Trabajando…');
// estados y detalles
assert.equal(estadoDetalle('running'), 'curso');
assert.equal(estadoDetalle('completed'), 'ok');
assert.equal(estadoDetalle('denegado'), 'mal');
assert.equal(estadoDetalle('omitido_secreto'), 'mal');
assert.equal(estadoDetalle('leyendo 3 resultados'), 'nada');
assert.equal(estadoDetalle(null), 'nada');
assert.equal(detalleLegible('denegado'), 'permiso denegado');
assert.equal(detalleLegible('tiempo_agotado'), 'se agotó el tiempo');
assert.equal(detalleLegible('buscando: clima'), 'buscando: clima');
// marca de visión
assert.deepEqual(marcaVision({fuente: 'portal', ancho: 1568, alto: 441, app: 'Firefox', url_host: 'github.com'}).texto, 'Vio tu pantalla · Firefox · github.com · 1568×441');
const m = marcaVision({fuente: 'atspi', ancho: 0, alto: 0, app: 'Firefox', url_host: 'es.wikipedia.org'});
assert.equal(m.texto, 'Leyó la ventana · Firefox · es.wikipedia.org · solo texto');
assert.equal(m.soloTexto, true);
assert.equal(marcaVision({fuente: 'portal', ancho: 1920, alto: 1080}).texto, 'Vio tu pantalla · 1920×1080');
assert.match(marcaVision({fuente: 'portal', ancho: 10, alto: 10}).titulo, /no se guarda/);
assert.equal(marcaVision(null), null);
console.log('agente.test: OK');
