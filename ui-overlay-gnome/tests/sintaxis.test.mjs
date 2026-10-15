// node --test tests/sintaxis.test.mjs — todos los módulos de la extensión se pueden analizar. Si uno no parsea, GNOME Shell no carga la
// extensión entera (y en Wayland no se ve hasta el siguiente inicio de sesión). Solo análisis: los imports de GI no se resuelven.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const DIR = new URL('../jarvis-overlay@jarvis.local/', import.meta.url);

test('cada .js de la extensión es un módulo ES válido', () => {
    const js = readdirSync(DIR).filter(f => f.endsWith('.js'));
    assert.ok(js.includes('extension.js') && js.includes('vista-widget.js'), js.join(' '));
    for (const f of js) {
        const r = spawnSync(process.execPath, ['--input-type=module', '--check'], {input: readFileSync(new URL(f, DIR)), encoding: 'utf8'});
        assert.equal(r.status, 0, `${f}: ${r.stderr.split('\n').filter(l => l.trim() && !/^\s+at |^Node\.js/.test(l)).join(' | ')}`);
    }
});
