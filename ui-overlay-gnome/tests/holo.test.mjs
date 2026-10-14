// node --test tests/holo.test.mjs — v1.16: reconocer la ventana jarvis-holo y su posición (sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {esHolo, posicionValida, posicionInicial, TITULO_HOLO} from '../jarvis-overlay@jarvis.local/holo.js';

test('reconoce la pantalla flotante por título o wm_class', () => {
    assert.equal(TITULO_HOLO, 'jarvis-holo');
    assert.ok(esHolo({titulo: 'jarvis-holo', wmClass: 'ui-tauri'}));
    assert.ok(esHolo({titulo: ' Jarvis-Holo '}));
    assert.ok(esHolo({titulo: 'otra', wmClass: 'jarvis-holo'}));
    assert.ok(!esHolo({titulo: 'Jarvis', wmClass: 'ui-tauri'}), 'la ventana principal no');
    assert.ok(!esHolo({titulo: 'jarvis-holo — Firefox'}));
    assert.ok(!esHolo({}));
});

test('posición guardada dentro del área de trabajo', () => {
    const area = {x: 0, y: 32, w: 1440, h: 868}, tam = {w: 420, h: 540};
    assert.deepEqual(posicionValida('{"x":900,"y":300}', area, tam), {x: 900, y: 300});
    assert.deepEqual(posicionValida({x: 5000, y: -50}, area, tam), {x: 1392, y: 32}, 'fuera de pantalla → se acerca al borde');
    assert.equal(posicionValida('roto', area, tam), null);
    assert.equal(posicionValida('{"x":"a","y":1}', area, tam), null);
    assert.deepEqual(posicionInicial(area, tam), {x: 996, y: 336});
});
