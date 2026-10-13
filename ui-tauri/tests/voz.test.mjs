// node tests/voz.test.mjs — formato de la seguridad calibrada del perfil de voz (contrato app-v1 §v1.3)
import assert from 'node:assert/strict';
import {textoSeguridad, textoTasa} from '../dist/voz.js';

// seguridad = (1 − FAR)·100, sin redondear hacia arriba
assert.equal(textoSeguridad(0.004), '99,6 %');
assert.equal(textoSeguridad(0.0149), '98,5 %');
assert.equal(textoSeguridad(0), '≥ 99,9 %');
assert.equal(textoSeguridad(0.0004), '≥ 99,9 %');
// sin calibración (perfil v1 / backend v1.1) o valores fuera de rango → nada que mostrar
for (const x of [null, undefined, '', 1.5, -0.1, 'alto']) assert.equal(textoSeguridad(x), null, String(x));
// FRR aproximado y FAR exacto
assert.equal(textoTasa(0.031), '~3 %');
assert.equal(textoTasa(0.002), 'menos del 1 %');
assert.equal(textoTasa(0.002, true, true), '< 1 %');
assert.equal(textoTasa(0.004, false), '0,4 %');
assert.equal(textoTasa(null), null);
console.log('voz.test: OK');
