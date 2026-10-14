// node tests/v118.test.mjs — funciones puras de la v1.18: sección «Navegación» e indicador (navegacion.js), análisis en segundo plano
// en el panel de tareas (tareas.js) y el detalle de una página / el informe de un análisis en el núcleo (nodo.js).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MODOS, DIAS, dominioVisible, inicial, tonoDominio, faviconOk, rangoDia, horaVisita, esDeHoy, temasDe, filtrar, fusionar, quitar,
  partesFragmento, indicador, nombrePerfil, textoAbrir, textoOlvidadas, inicioDia} from '../dist/navegacion.js';
import {esAnalisis, paginasDe, avanceAnalisis, faseLegible} from '../dist/tareas.js';
import {urlDePagina, informeDeNodo} from '../dist/nodo.js';

// fixtures REALES del backend v1.18 (wt-nav) si están
const FX = process.env.JARVIS_FIXTURES || new URL('../../../wt-nav/jarvis/ipc/schema/fixtures/validos/', import.meta.url).pathname;
const fx = (n) => { try { return JSON.parse(readFileSync(FX + '/' + n, 'utf8')).datos; } catch { return null; } };
const lista = fx('resp.navegacion.lista.json');
const est = fx('resp.navegacion.estado.json') || {perfiles: [{perfil: 'Default', nombre: 'Jeampier', conectado: true, modo: 'automatico', paginas: 41},
  {perfil: 'Profile 2', nombre: 'aybarsac.com', conectado: false, modo: 'desconocido', paginas: 0}], paginas: 41, hoy: 7, pendientes_resumen: 2};
const etapa = fx('evento.tarea.progreso.etapa.json') || {tarea_id: 'k-0a1b2c3d4e5f', fase: 'etapa', etapa: 'Recorriendo páginas', etapa_n: 2, etapas: 4, progreso: 0.35, detalle: 'Página 21/60: Contratos'};
const nodoPag = fx('resp.memoria.nodo.pagina.json');
console.log(lista ? 'con fixtures reales v1.18 (' + FX + ')' : 'AVISO: sin fixtures reales; uso copias');

const AHORA = new Date(2026, 9, 14, 15, 30).getTime();   // 14/10/2026 15:30 hora local
const ts = (dias, h, m = 0) => new Date(2026, 9, 14 - dias, h, m).getTime() / 1000;
const P = (id, o = {}) => ({pagina_id: id, url: `https://${o.dominio || 'docs.rs'}/x`, titulo: o.titulo || id, dominio: o.dominio || 'docs.rs', perfil: o.perfil || 'Default',
  ultima_vez: o.ultima_vez ?? ts(0, 10), visitas: 1, resumen: o.resumen ?? 'r', temas: o.temas || []});

// ---------- favicon / inicial / color ----------
assert.equal(inicial({dominio: 'www.github.com'}), 'G');
assert.equal(inicial({dominio: '', titulo: '¿Ñandú?'}), 'Ñ');
assert.equal(inicial({}), '·');
assert.equal(dominioVisible({dominio: 'www.sunat.gob.pe'}), 'sunat.gob.pe');
assert.equal(dominioVisible({url: 'https://www.ejemplo.com/a'}), 'ejemplo.com');
assert.equal(tonoDominio('docs.rs'), tonoDominio('docs.rs'), 'estable');
assert.ok(tonoDominio('docs.rs') >= 0 && tonoDominio('docs.rs') < 360);
assert.notEqual(tonoDominio('docs.rs'), tonoDominio('github.com'));
assert.ok(faviconOk('https://docs.rs/favicon.ico') && faviconOk('data:image/png;base64,iVBORw0KGgo='));
for (const f of ['http://x.com/f.ico', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'https://x.com/"onerror=1', null, 3]) assert.equal(faviconOk(f), false, String(f));

// ---------- días y horas ----------
assert.deepEqual(rangoDia('todo', AHORA), {});
assert.deepEqual(rangoDia('hoy', AHORA), {desde: inicioDia(AHORA) / 1000});
assert.deepEqual(rangoDia('ayer', AHORA), {desde: ts(1, 0), hasta: ts(0, 0)});
assert.equal(rangoDia('semana', AHORA).desde, ts(6, 0));
assert.equal(horaVisita(ts(0, 10, 13), AHORA), '10:13');
assert.equal(horaVisita(ts(1, 9, 5), AHORA), 'ayer 09:05');
assert.match(horaVisita(ts(3, 18, 40), AHORA), /^(dom|lun|mar|mié|jue|vie|sáb) 18:40$/);
assert.equal(horaVisita(ts(20, 8, 0), AHORA), '24 sep 08:00');
assert.equal(horaVisita(0, AHORA), '');
assert.ok(esDeHoy({ultima_vez: ts(0, 0, 1)}, AHORA) && !esDeHoy({ultima_vez: ts(1, 23, 59)}, AHORA));
assert.deepEqual(Object.keys(DIAS), ['todo', 'hoy', 'ayer', 'semana', 'mes']);
assert.deepEqual(Object.keys(MODOS), ['automatico', 'manual', 'apagado']);

// ---------- temas, filtros, fusionar, quitar ----------
const ps = [P('p-1', {temas: ['Python', 'sqlite']}), P('p-2', {temas: ['python'], ultima_vez: ts(1, 9), perfil: 'Profile 2'}), P('p-3', {temas: ['rust'], ultima_vez: ts(5, 9), dominio: 'github.com'})];
assert.deepEqual(temasDe(ps), [{tema: 'Python', n: 2}, {tema: 'rust', n: 1}, {tema: 'sqlite', n: 1}], 'por frecuencia, sin distinguir mayúsculas');
assert.deepEqual(filtrar(ps, {tema: 'PYTHON'}, AHORA).map((p) => p.pagina_id), ['p-1', 'p-2']);
assert.deepEqual(filtrar(ps, {dia: 'ayer'}, AHORA).map((p) => p.pagina_id), ['p-2']);
assert.deepEqual(filtrar(ps, {dia: 'hoy', perfil: 'todo'}, AHORA).map((p) => p.pagina_id), ['p-1']);
assert.deepEqual(filtrar(ps, {perfil: 'Profile 2'}, AHORA).map((p) => p.pagina_id), ['p-2']);
let r = fusionar(ps, P('p-9', {ultima_vez: ts(0, 15)}));
assert.ok(r.nueva && r.lista[0].pagina_id === 'p-9' && r.lista.length === 4, 'la nueva va primero');
r = fusionar(r.lista, {...P('p-9', {ultima_vez: ts(0, 15)}), resumen: 'ya resumida', temas: ['web']});
assert.ok(!r.nueva && r.lista.length === 4 && r.lista[0].resumen === 'ya resumida', 'actualizada: misma fila');
const conFrag = fusionar([{...P('p-1'), fragmento: 'a [b] c'}], P('p-1')).lista[0];
assert.equal(conFrag.fragmento, 'a [b] c', 'el evento (sin fragmento) no borra el de la búsqueda');
assert.deepEqual(quitar(ps, {pagina_ids: ['p-1']}).map((p) => p.pagina_id), ['p-2', 'p-3']);
assert.deepEqual(quitar(ps, {pagina_id: 'p-2'}).map((p) => p.pagina_id), ['p-1', 'p-3']);
assert.deepEqual(quitar(ps, {dominio: 'www.GitHub.com'}).map((p) => p.pagina_id), ['p-1', 'p-2']);
assert.deepEqual(quitar(ps, {todo: true}), []);

// ---------- fragmento, textos ----------
assert.deepEqual(partesFragmento('…abre una [transacción] implícita…'), [{t: '…abre una ', marca: false}, {t: 'transacción', marca: true}, {t: ' implícita…', marca: false}]);
assert.deepEqual(partesFragmento('sin marca'), [{t: 'sin marca', marca: false}]);
assert.deepEqual(partesFragmento('<b>x</b> [y]').map((x) => x.t), ['<b>x</b> ', 'y'], 'texto tal cual (se pinta con textContent)');
if (lista) {
  const p = lista.paginas[0];
  assert.equal(partesFragmento(p.fragmento).find((x) => x.marca).t, 'transacción');
  assert.equal(nombrePerfil(p), 'Jeampier');
  assert.equal(textoAbrir(p), 'Abre https://docs.python.org/3/library/sqlite3.html');
  assert.equal(inicial(p), 'D');
}
assert.equal(textoAbrir({titulo: 'x'}), '');
assert.equal(textoOlvidadas(1, 'pagina'), 'Olvidé la página.');
assert.equal(textoOlvidadas(3, 'dominio'), 'Olvidé 3 páginas de ese sitio.');
assert.equal(textoOlvidadas(41, 'todo'), 'Olvidé todo: 41 páginas.');
assert.equal(textoOlvidadas(0, 'pagina'), 'Esa página ya no estaba.');

// ---------- indicador de la cabecera ----------
let i = indicador({perfiles: est.perfiles.map((p) => ({...p, modo: p.modo === 'desconocido' ? null : p.modo})), paginas: est.paginas, hoy: est.hoy});
assert.deepEqual([i.texto, i.corto, i.e], [`Aprendiendo de tu navegación · ${est.hoy} hoy`, `${est.hoy} hoy`, 'aprende']);
assert.match(i.title, /Jarvis conoce 41 páginas/);
i = indicador({perfiles: [{perfil: 'A', modo: 'manual'}, {perfil: 'B', modo: 'apagado'}], hoy: 0});
assert.deepEqual([i.texto, i.e], ['Navegación · 0 hoy (manual)', 'manual']);
i = indicador({perfiles: [{perfil: 'A', modo: 'apagado'}], hoy: 3});
assert.deepEqual([i.texto, i.e], ['Navegación apagada', 'apagado']);
i = indicador({perfiles: [], paginas: 0, hoy: 0});
assert.deepEqual([i.texto, i.e], ['Navegación', 'sin']);
assert.equal(indicador(null), null);

// ---------- tareas.js: análisis en segundo plano ----------
assert.ok(esAnalisis({tipo: 'analisis'}) && esAnalisis({via: 'analizar_segundo_plano'}) && !esAnalisis({tipo: 'agente'}));
assert.deepEqual(paginasDe(etapa.detalle), {n: 21, max: 60, modulo: 'Contratos'});
assert.deepEqual(paginasDe('Páginas 3 de 12 · Lotes'), {n: 3, max: 12, modulo: 'Lotes'});
assert.equal(paginasDe('Redactando el informe'), null);
let a = avanceAnalisis({etapa: etapa.etapa, etapaN: etapa.etapa_n, etapas: etapa.etapas, progreso: etapa.progreso, detalle: etapa.detalle});
assert.deepEqual([a.etapa, a.pct, a.extra], ['Etapa 2/4 · Recorriendo páginas', 35, 'Páginas 21/60 · Módulo: Contratos']);
a = avanceAnalisis({pausada: true});
assert.deepEqual([a.etapa, a.pct, a.pausada], ['En pausa', null, true]);
assert.equal(avanceAnalisis({progreso: 1.7}).pct, 100, 'se recorta a 100');
assert.equal(faseLegible('etapa'), 'Analizando');
assert.equal(faseLegible('pausada'), 'En pausa');

// ---------- nodo.js: página e informe ----------
const nodo = nodoPag || {id: 'pagina:p-0123456789abcdef', tipo: 'pagina', acciones: [{tipo: 'abrir', ruta: 'https://docs.python.org/3/library/sqlite3.html'}, {tipo: 'narrar'}]};
assert.equal(urlDePagina(nodo), 'https://docs.python.org/3/library/sqlite3.html');
assert.equal(urlDePagina({tipo: 'pagina', acciones: [{tipo: 'abrir', ruta: '/home/x'}]}), null, 'solo http/https');
assert.equal(urlDePagina({tipo: 'sesion', acciones: [{tipo: 'abrir', ruta: 'https://a.com'}]}), null);
assert.equal(informeDeNodo({tipo: 'tarea', id: 'tarea:k-0a1b2c3d4e5f', artefacto_id: 'a-1'}), 'a-1');
assert.equal(informeDeNodo({tipo: 'tarea', id: 'tarea:k-0a1b2c3d4e5f'}, (k) => (k === 'k-0a1b2c3d4e5f' ? 'a-2' : null)), 'a-2');
assert.equal(informeDeNodo({tipo: 'tarea', id: 'tarea:d-3f9a1c2b7d'}, () => 'a-3'), null, 'una delegación no tiene informe');
assert.equal(informeDeNodo({tipo: 'pagina', artefacto_id: 'a-1'}), null);

console.log('v1.18: OK (navegación: favicon/inicial, días, temas, filtros, en vivo, olvidar, indicador; análisis: etapas, páginas, pausa; nodo página e informe)');
