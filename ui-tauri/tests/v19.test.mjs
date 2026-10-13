// node tests/v19.test.mjs — lógica pura de la v1.9 (artefactos, preguntas, sistema y estudio), sin DOM
import assert from 'node:assert/strict';
import {prepararHtml, CSP_ARTEFACTO, SANDBOX, carpetaDe, fechaDe, etiquetaTipo, etiquetaOrigen, metaArtefacto, rutaVisible} from '../dist/artefactos.js';
import {textoRespuesta, cierraConTurno, VIGENCIA_S} from '../dist/pregunta.js';
import {etiquetaAjuste, valorLegible, motivoAjuste} from '../dist/sistema.js';
import {porcentaje, etaLegible, rutaCorta, faseLegible, miles} from '../dist/estudio.js';

let n = 0;
const t = (nombre, f) => { f(); n++; };

t('CSP del visor: nada de red', () => {
  for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", "object-src 'none'"]) assert.ok(CSP_ARTEFACTO.includes(d), d);
  assert.ok(!/https?:|\*/.test(CSP_ARTEFACTO), 'ningún origen de red permitido');
  assert.equal(SANDBOX, 'allow-scripts', 'sin allow-same-origin, ni formularios, ni ventanas');
});
t('prepararHtml: la CSP va primero pase lo que pase', () => {
  const casos = ['<!DOCTYPE html><html><head><title>x</title></head><body>hola</body></html>', '<p>sin estructura</p>',
    '﻿  <!doctype html>\n<!-- <head> --><html><head><script>1</script></head></html>', '<html lang="es"><body></body></html>', ''];
  for (const c of casos) {
    const r = prepararHtml(c);
    assert.ok(r.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="' + CSP_ARTEFACTO + '">'), r.slice(0, 120));
    assert.equal((r.match(/<!doctype/gi) || []).length, 1, 'un solo doctype al principio');
  }
  const r = prepararHtml('<head><meta http-equiv="refresh" content="0;url=https://malo.example"><base href="https://malo.example/"><META HTTP-EQUIV=Refresh CONTENT="1"></head>');
  assert.ok(!/refresh/i.test(r.replace(/Content-Security-Policy/, '')) && !/<base/i.test(r), r);
});
t('artefactos: carpeta, fecha, etiquetas', () => {
  assert.equal(carpetaDe('~/Documentos/Jarvis/Artefactos/20261013-1530-x/index.html'), '~/Documentos/Jarvis/Artefactos/20261013-1530-x');
  const f = fechaDe({artefacto_id: '20261013-1530-informe'});
  assert.deepEqual([f.getFullYear(), f.getMonth(), f.getDate(), f.getHours(), f.getMinutes()], [2026, 9, 13, 15, 30]);
  assert.equal(fechaDe({artefacto_id: 'sin-fecha'}), null);
  assert.equal(fechaDe({artefacto_id: 'x', creado_ts: 1760380000}).getTime(), 1760380000000);
  assert.equal(etiquetaTipo('diagrama'), 'Diagrama'); assert.equal(etiquetaTipo('raro'), 'Artefacto');
  assert.equal(etiquetaOrigen('delegacion'), 'Claude Code'); assert.equal(etiquetaOrigen('jarvis'), 'Jarvis');
  assert.equal(rutaVisible('~/Documentos/Jarvis/Artefactos/20261013-0205-panel-de-ventas-de-octubre/index.html'), '~/Documentos/…/20261013-0205-panel-de-ventas-de-octubre/index.html');
  assert.equal(rutaVisible('~/a/b.md'), '~/a/b.md');
  assert.match(metaArtefacto({artefacto_id: 'x', tipo: 'tabla', origen: 'delegacion', bytes: 12000}), /^Tabla · Claude Code · 12 kB$/);
});
t('preguntas: texto de la respuesta y cierre por turno', () => {
  assert.equal(textoRespuesta('  Por fecha '), 'Por fecha');
  assert.equal(textoRespuesta(['PDF', 'Markdown']), 'PDF y Markdown');
  assert.equal(textoRespuesta(['A', 'B', 'C']), 'A, B y C');
  const p = {estado: 'pendiente', turno_id: 't-1', t0: 0};
  assert.equal(cierraConTurno(p, 't-1', 'hola', 1000), false, 'el mismo turno no la responde');
  assert.equal(cierraConTurno(p, 't-2', '  ', 1000), false, 'sin texto no');
  assert.equal(cierraConTurno(p, 't-2', 'por fecha', 1000), true);
  assert.equal(cierraConTurno(p, 't-2', 'por fecha', VIGENCIA_S * 1000 + 1), false, 'pasados 5 min ya no');
  assert.equal(cierraConTurno({...p, estado: 'respondida'}, 't-2', 'x', 1000), false);
});
t('sistema: ajustes y valores legibles', () => {
  assert.equal(etiquetaAjuste('volumen_salida'), 'Volumen de salida');
  assert.equal(etiquetaAjuste('nivel_bateria'), 'Nivel bateria');
  assert.equal(valorLegible('volumen_salida', 65), '65 %');
  assert.equal(valorLegible('brillo', 0.4), '40 %');
  assert.equal(valorLegible('silenciar', true), 'Silenciado');
  assert.equal(valorLegible('no_molestar', false), 'Desactivado');
  assert.equal(valorLegible('tema', 'prefer-dark'), 'Oscuro');
  assert.equal(valorLegible('tema', 'claro'), 'Claro');
  assert.equal(valorLegible('luz_nocturna', 'true'), 'Activada');
  assert.equal(valorLegible('x', null), '—');
  assert.equal(motivoAjuste('no_disponible'), 'no está disponible en este equipo');
  assert.equal(motivoAjuste('otra_cosa'), 'otra cosa');
});
t('estudio: porcentaje, ETA, rutas y fases', () => {
  assert.equal(porcentaje(120, 12840), 0);
  assert.equal(porcentaje(6420, 12840), 50);
  assert.equal(porcentaje(99999, 10), 100);
  assert.equal(porcentaje(1, 0), null);
  assert.equal(etaLegible(42.4), '~42 min'); assert.equal(etaLegible(70), '~1 h 10 min'); assert.equal(etaLegible(120), '~2 h');
  assert.equal(etaLegible(0.3), 'menos de 1 min'); assert.equal(etaLegible(-1), '—');
  assert.equal(rutaCorta('a/b.md'), 'a/b.md');
  const r = rutaCorta('Proyectos/' + 'carpeta-larga/'.repeat(6) + 'README.md', 40);
  assert.ok(r.startsWith('…/') && r.endsWith('README.md') && r.length <= 41, r);
  assert.equal(faseLegible('extraccion'), 'Leyendo archivos'); assert.equal(faseLegible('nueva_fase'), 'Nueva fase');
  assert.equal(miles(12840), (12840).toLocaleString('es'));
});
console.log(`v19.test: ${n} grupos OK`);
