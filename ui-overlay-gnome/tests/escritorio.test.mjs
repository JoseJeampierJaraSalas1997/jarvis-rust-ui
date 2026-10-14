// node --test tests/escritorio.test.mjs — v1.17 B: lógica pura del control del escritorio (sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {textoAPasos, parsearAtajo, atajoDestructivo, validarOrden, validarRutaCaptura, normalizarRuta, nombreCaptura, esVentanaProtegida,
    pareceSecreto, elegirVentana, pareceEditor, resultado, unicodeAKeysym, K, MAX_TEXTO, ACCIONES} from '../jarvis-overlay@jarvis.local/escritorio.js';

test('unicode → keysym: Latin-1 directo y el resto 0x01000000|cp', () => {
    assert.equal(unicodeAKeysym('a'.codePointAt(0)), 0x61);
    assert.equal(unicodeAKeysym('A'.codePointAt(0)), 0x41);
    assert.equal(unicodeAKeysym('ñ'.codePointAt(0)), 0xf1);
    assert.equal(unicodeAKeysym('Ñ'.codePointAt(0)), 0xd1);
    assert.equal(unicodeAKeysym('á'.codePointAt(0)), 0xe1);
    assert.equal(unicodeAKeysym('¿'.codePointAt(0)), 0xbf);
    assert.equal(unicodeAKeysym('€'.codePointAt(0)), 0x10020ac);
    assert.equal(unicodeAKeysym('😀'.codePointAt(0)), 0x101f600);
});

test('texto con tildes, ñ, mayúsculas y símbolos → un segmento con un keyval por carácter', () => {
    const r = textoAPasos('Hola, ¿qué tal? Año ÑANDÚ €5 @#');
    assert.equal(r.pasos.length, 1);
    const s = r.pasos[0];
    assert.equal(s.tipo, 'texto');
    assert.equal(s.texto, 'Hola, ¿qué tal? Año ÑANDÚ €5 @#');
    assert.equal(s.keyvals.length, [...s.texto].length);
    assert.equal(s.keyvals[0], 0x48);                 // H
    assert.equal(s.keyvals[6], 0xbf);                 // ¿
    assert.ok(s.keyvals.includes(0xe9));              // é
    assert.ok(s.keyvals.includes(0xd1));              // Ñ
    assert.ok(s.keyvals.includes(0xda));              // Ú
    assert.ok(s.keyvals.includes(0x10020ac));         // €
});

test('texto en NFD se normaliza a NFC (una tecla por letra acentuada)', () => {
    const r = textoAPasos('qué');   // «qué» descompuesto
    assert.equal(r.pasos[0].texto, 'qué');
    assert.deepEqual(r.pasos[0].keyvals, [0x71, 0x75, 0xe9]);
});

test('saltos de línea y tabuladores son teclas; \\r\\n cuenta una vez', () => {
    const r = textoAPasos('uno\r\ndos\tfin\n');
    assert.deepEqual(r.pasos.map(p => p.tipo === 'tecla' ? p.keyval : p.texto), ['uno', K.Return, 'dos', K.Tab, 'fin', K.Return]);
    assert.deepEqual(textoAPasos('a\rb').pasos.map(p => p.tipo === 'tecla' ? p.keyval : p.texto), ['a', K.Return, 'b']);
});

test('emojis y astrales: un paso por punto de código', () => {
    const r = textoAPasos('ok 😀');
    assert.equal(r.pasos[0].keyvals.length, 4);
});

test('rechaza control, invisibles, vacío y demasiado largo', () => {
    assert.match(textoAPasos('a\u0007b').error, /control/);
    assert.match(textoAPasos('a\u001bb').error, /control/);
    assert.match(textoAPasos('a‮b').error, /invisible/);
    assert.match(textoAPasos('a​b').error, /invisible/);
    assert.match(textoAPasos('').error, /vacío/);
    assert.match(textoAPasos(42).error, /cadena/);
    assert.match(textoAPasos('x'.repeat(MAX_TEXTO + 1)).error, /largo/);
    assert.ok(textoAPasos('x'.repeat(MAX_TEXTO)).pasos);
});

test('usa la función de keysym que se le pase (Clutter.unicode_to_keysym en el shell)', () => {
    const r = textoAPasos('ab', cp => cp + 1000);
    assert.deepEqual(r.pasos[0].keyvals, [0x61 + 1000, 0x62 + 1000]);
    assert.match(textoAPasos('a', () => 0).error, /no sé teclear/);
});

test('atajos: modificadores, nombres de tecla en español e inglés, F1-F12', () => {
    assert.deepEqual(parsearAtajo('ctrl+l'), {mods: [K.Control_L], tecla: 0x6c, texto: 'ctrl+l'});
    assert.deepEqual(parsearAtajo('Ctrl+Shift+T').mods, [K.Control_L, K.Shift_L]);
    assert.equal(parsearAtajo('Ctrl+Shift+T').tecla, 0x74, 'con modificadores la letra va en minúscula');
    assert.equal(parsearAtajo('alt+F4').tecla, K.F1 + 3);
    assert.equal(parsearAtajo('f12').tecla, K.F1 + 11);
    assert.equal(parsearAtajo('Enter').tecla, K.Return);
    assert.equal(parsearAtajo('intro').tecla, K.Return);
    assert.equal(parsearAtajo('esc').tecla, K.Escape);
    assert.equal(parsearAtajo('supr').tecla, K.Delete);
    assert.equal(parsearAtajo('ctrl+avpag').tecla, K.Page_Down);
    assert.equal(parsearAtajo('ctrl++').tecla, 0x2b);
    assert.equal(parsearAtajo('ctrl+ñ').tecla, 0xf1);
    assert.deepEqual(parsearAtajo('super'), {mods: [K.Super_L], tecla: null, texto: 'super'});
    assert.equal(parsearAtajo('A').tecla, 0x41, 'sin modificadores se respeta la mayúscula');
    assert.deepEqual(parsearAtajo(' ctrl + c ').mods, [K.Control_L]);
});

test('atajos inválidos', () => {
    assert.match(parsearAtajo('').error, /vacías/);
    assert.match(parsearAtajo('ctrl+shift').error, /principal/);
    assert.match(parsearAtajo('ctrl+hola').error, /desconocida/);
    assert.match(parsearAtajo('a+ctrl').error, /modificador/);
    assert.match(parsearAtajo('ctrl+' + 'x'.repeat(80)).error, /largo/);
    assert.match(parsearAtajo(null).error, /vacías/);
});

test('atajos destructivos', () => {
    assert.ok(atajoDestructivo(parsearAtajo('ctrl+w')));
    assert.ok(atajoDestructivo(parsearAtajo('ctrl+q')));
    assert.ok(atajoDestructivo(parsearAtajo('alt+f4')));
    assert.ok(atajoDestructivo(parsearAtajo('supr')));
    assert.ok(!atajoDestructivo(parsearAtajo('ctrl+l')));
    assert.ok(!atajoDestructivo(parsearAtajo('ctrl+t')));
});

test('validarOrden: acepta las 11 acciones del contrato con sus args', () => {
    const ok = (accion, args) => { const r = validarOrden({orden_id: 'o-1', accion, args}); assert.ok(r.ok, `${accion}: ${JSON.stringify(r.error)}`); return r.orden; };
    assert.equal(ACCIONES.length, 11);
    ok('ventanas', {});
    assert.equal(validarOrden({orden_id: 'o-1', accion: 'ventanas'}).ok, true, 'args opcionales');
    assert.deepEqual(ok('enfocar', {app: ' Firefox '}).args, {id: undefined, app: 'Firefox', titulo: undefined});
    assert.equal(ok('enfocar', {id: 123456}).args.id, '123456', 'id entero (Meta.Window.get_id()) → cadena interna');
    assert.equal(ok('enfocar', {id: '42'}).args.id, '42');
    assert.equal(ok('desplazar', {dy: -20}).args.dy, -20);
    ok('mover', {id: '7', x: 10, y: 20, ancho: 800, alto: 600});
    ok('mover', {id: '7', x: 10, y: 20});
    ok('minimizar', {id: '7'}); ok('maximizar', {id: '7'}); ok('cerrar', {id: '7'});
    ok('teclear', {texto: 'Hola ñandú'});
    ok('atajo', {teclas: 'ctrl+l'});
    assert.deepEqual(ok('clic', {x: 10, y: 20}).args, {x: 10, y: 20, boton: 1, veces: 1});
    assert.equal(ok('clic', {x: 10, y: 20, boton: 'derecho'}).args.boton, 3);
    assert.equal(ok('clic', {x: 10, y: 20, doble: true}).args.veces, 2);
    assert.deepEqual(ok('desplazar', {dy: 3}).args, {dx: 0, dy: 3, x: undefined, y: undefined});
    assert.deepEqual(ok('captura', {}).args, {id: undefined, pantalla: true, ruta: undefined});
    assert.deepEqual(ok('captura', {id: '9', ruta: '/x/y.png'}).args, {id: '9', pantalla: false, ruta: '/x/y.png'});
});

test('validarOrden: rechazos con orden_id para poder responder', () => {
    const mal = (d, codigo, re) => { const r = validarOrden(d); assert.equal(r.ok, false); assert.equal(r.error.codigo, codigo); if (re) assert.match(r.error.mensaje, re); return r; };
    mal(null, 'invalido'); mal([], 'invalido');
    assert.equal(mal({accion: 'ventanas'}, 'invalido', /orden_id/).orden_id, undefined);
    mal({orden_id: '../x', accion: 'ventanas'}, 'invalido', /orden_id/);
    assert.equal(mal({orden_id: 'o-2', accion: 'formatear'}, 'no_soportado').orden_id, 'o-2');
    mal({orden_id: 'o', accion: 'enfocar', args: {}}, 'invalido', /id, app o titulo/);
    mal({orden_id: 'o', accion: 'enfocar', args: {id: 'abc'}}, 'invalido', /id de ventana/);
    mal({orden_id: 'o', accion: 'mover', args: {x: 1}}, 'invalido', /id/);
    mal({orden_id: 'o', accion: 'mover', args: {id: '1'}}, 'invalido');
    mal({orden_id: 'o', accion: 'mover', args: {id: '1', ancho: 10}}, 'invalido', /rango/);
    mal({orden_id: 'o', accion: 'mover', args: {id: '1', x: 'a'}}, 'invalido');
    mal({orden_id: 'o', accion: 'cerrar', args: {}}, 'invalido');
    mal({orden_id: 'o', accion: 'teclear', args: {texto: ''}}, 'invalido');
    mal({orden_id: 'o', accion: 'teclear', args: {texto: 'a\u0000'}}, 'invalido');
    mal({orden_id: 'o', accion: 'atajo', args: {teclas: 'ctrl+zz'}}, 'invalido');
    mal({orden_id: 'o', accion: 'clic', args: {x: 1}}, 'invalido');
    mal({orden_id: 'o', accion: 'clic', args: {x: 1, y: 2, boton: 'pie'}}, 'invalido');
    mal({orden_id: 'o', accion: 'desplazar', args: {}}, 'invalido');
    mal({orden_id: 'o', accion: 'desplazar', args: {dy: 1.5}}, 'invalido');
    mal({orden_id: 'o', accion: 'desplazar', args: {dy: 21}}, 'invalido', /20/);
    mal({orden_id: 'o', accion: 'enfocar', args: {id: 1.5}}, 'invalido');
    mal({orden_id: 'o', accion: 'enfocar', args: {id: -3}}, 'invalido');
    mal({orden_id: 'o', accion: 'desplazar', args: {dy: 1, x: 5}}, 'invalido');
    mal({orden_id: 'o', accion: 'captura', args: {ruta: 5}}, 'invalido');
    mal({orden_id: 'o', accion: 'ventanas', args: 'x'}, 'invalido');
});

test('rutas: normalización léxica', () => {
    assert.equal(normalizarRuta('/a//b/./c'), '/a/b/c');
    assert.equal(normalizarRuta('/a/../b'), null);
    assert.equal(normalizarRuta('a/b'), null);
    assert.equal(normalizarRuta('/a\0b'), null);
    assert.equal(normalizarRuta(null), null);
});

test('rutas de captura: solo <medios>/capturas/<nombre>.png', () => {
    const dir = '/home/j/.local/share/jarvis/medios/capturas';
    assert.deepEqual(validarRutaCaptura(`${dir}/c-1.png`, dir), {ok: true, ruta: `${dir}/c-1.png`});
    assert.deepEqual(validarRutaCaptura(`${dir}//./c-1.png`, dir + '/'), {ok: true, ruta: `${dir}/c-1.png`});
    const mal = (r, re) => { const v = validarRutaCaptura(r, dir); assert.equal(v.ok, false, r); assert.match(v.error, re); };
    mal(`${dir}/../c.png`, /absoluta y sin/);
    mal(`${dir}/sub/c.png`, /carpeta de capturas/);
    mal('/tmp/c.png', /carpeta de capturas/);
    mal('/home/j/.local/share/jarvis/medios/c.png', /carpeta de capturas/);
    mal(`${dir}x/c.png`, /carpeta de capturas/);
    mal(`${dir}/c.jpg`, /\.png/);
    mal(`${dir}/.oculta.png`, /nombre/);
    mal(`${dir}/con espacio.png`, /nombre/);
    mal(`${dir}/c.png.sh`, /nombre/);
    mal('capturas/c.png', /absoluta/);
    assert.equal(validarRutaCaptura(`${dir}/c.png`, '/').ok, false, 'la raíz no vale como carpeta');
    assert.equal(validarRutaCaptura(`${dir}/c.png`, 'relativa').ok, false);
});

test('nombre por defecto de la captura', () => {
    const n = nombreCaptura(new Date(2026, 9, 14, 9, 5, 7).getTime(), 'ab12cd34');
    assert.equal(n, 'escritorio-20261014-090507-ab12cd34.png');
    assert.ok(validarRutaCaptura(`/m/capturas/${n}`, '/m/capturas').ok);
});

test('ventanas protegidas: contraseña, polkit, llavero', () => {
    assert.ok(esVentanaProtegida({wmClass: 'Gcr-prompter'}));
    assert.ok(esVentanaProtegida({wmClass: 'polkit-gnome-authentication-agent-1'}));
    assert.ok(esVentanaProtegida({appId: 'org.gnome.keyring.SystemPrompter'}));
    assert.ok(esVentanaProtegida({wmClass: 'Pinentry-gtk-2'}));
    assert.ok(esVentanaProtegida({wmClass: 'ssh-askpass'}));
    assert.ok(esVentanaProtegida({appId: 'org.keepassxc.KeePassXC.desktop'}));
    assert.ok(esVentanaProtegida({wmClass: 'zenity', tipo: 'DIALOG', titulo: 'Introduce la contraseña'}));
    assert.ok(esVentanaProtegida({wmClass: 'x', tipo: 'MODAL_DIALOG', titulo: 'Authentication Required'}));
    assert.equal(esVentanaProtegida({wmClass: 'firefox', tipo: 'NORMAL', titulo: 'Cambiar contraseña — Firefox'}), null, 'una web normal no se bloquea por el título');
    assert.equal(esVentanaProtegida({wmClass: 'org.gnome.TextEditor', tipo: 'NORMAL', titulo: 'notas.txt'}), null);
    assert.equal(esVentanaProtegida(null), null);
});

test('texto que parece un secreto', () => {
    assert.match(pareceSecreto('mi tarjeta 4111 1111 1111 1111 vence'), /tarjeta/);
    assert.match(pareceSecreto('4111-1111-1111-1111'), /tarjeta/);
    assert.equal(pareceSecreto('pedido 1234567890123'), null, 'un número largo que no pasa Luhn no es tarjeta');
    assert.match(pareceSecreto('token ghp_' + 'a'.repeat(36)), /API/);
    // ejemplos ficticios armados por partes (example/placeholder: así el escáner de secretos no los confunde con claves reales)
    assert.match(pareceSecreto('AKIA' + 'ABCDEFGHIJKLMNOP'), /API/);
    assert.match(pareceSecreto('sk-ant-' + 'x'.repeat(30)), /API/);
    assert.match(pareceSecreto('-----BEGIN OPENSSH ' + 'PRIVATE KEY-----'), /privada/);
    assert.equal(pareceSecreto('Hola, ¿qué tal? Año 2026'), null);
    assert.equal(pareceSecreto(5), null);
});

test('elegir ventana para enfocar', () => {
    const lista = [
        {id: 10, app: 'org.gnome.TextEditor', nombre: 'Editor de texto', wmClass: 'org.gnome.TextEditor', titulo: 'notas.txt'},
        {id: 11, app: 'firefox', nombre: 'Firefox', wmClass: 'firefox', titulo: 'Correo — Mozilla Firefox'},
        {id: 12, app: 'firefox', nombre: 'Firefox', wmClass: 'firefox', titulo: 'Aybar — Mozilla Firefox'},
    ];
    assert.equal(elegirVentana(lista, {id: '12'}).ventana.id, 12);
    assert.equal(elegirVentana(lista, {app: 'org.gnome.TextEditor'}).ventana.id, 10, 'por id de la app (fixture del contrato)');
    assert.equal(elegirVentana(lista, {id: 99}).error.codigo, 'no_encontrado');
    assert.equal(elegirVentana(lista, {app: 'firefox'}).ventana.id, 11, 'la más reciente primero');
    assert.equal(elegirVentana(lista, {app: 'firefox', titulo: 'aybar'}).ventana.id, 12);
    assert.equal(elegirVentana(lista, {titulo: 'Notas'}).ventana.id, 10);
    assert.equal(elegirVentana(lista, {app: 'texteditor'}).ventana.id, 10, 'por la última parte del app id');
    assert.equal(elegirVentana(lista, {app: 'editor de texto'}).ventana.id, 10);
    assert.equal(elegirVentana(lista, {app: 'éditor'}).ventana.id, 10, 'sin tildes');
    assert.equal(elegirVentana(lista, {app: 'chrome'}).error.codigo, 'no_encontrado');
});

test('cerrar: marca editores y documentos', () => {
    assert.ok(pareceEditor({app: 'org.gnome.TextEditor'}));
    assert.ok(pareceEditor({wmClass: 'libreoffice-writer'}));
    assert.ok(pareceEditor({app: 'Archivos', titulo: '*sin guardar'}));
    assert.ok(!pareceEditor({app: 'Archivos', wmClass: 'org.gnome.Nautilus', titulo: 'Descargas'}));
});

test('forma de escritorio.resultado', () => {
    assert.deepEqual(resultado('o-1', true, {a: 1}), {orden_id: 'o-1', ok: true, datos: {a: 1}});
    assert.deepEqual(resultado('o-1', true), {orden_id: 'o-1', ok: true, datos: {}});
    assert.deepEqual(resultado('o-1', false, {codigo: 'prohibido', mensaje: 'x'}), {orden_id: 'o-1', ok: false, error: {codigo: 'prohibido', mensaje: 'x'}});
});

test('tecla a tecla en latam/es: vocales acentuadas con tecla muerta; ñ, ¿, « directas', async () => {
    const {keyvalsCaracter, usaMuertas, dudososTeclaATecla, MUERTAS} = await import('../jarvis-overlay@jarvis.local/escritorio.js');
    assert.ok(usaMuertas('latam')); assert.ok(usaMuertas('es+deadtilde')); assert.ok(!usaMuertas('us')); assert.ok(!usaMuertas(''));
    assert.deepEqual(keyvalsCaracter('á', undefined, 'latam'), [0xfe51, 0x61]);
    assert.deepEqual(keyvalsCaracter('Ú', undefined, 'latam'), [0xfe51, 0x55]);
    assert.deepEqual(keyvalsCaracter('ü', undefined, 'es'), [0xfe57, 0x75]);
    assert.deepEqual(keyvalsCaracter('è', undefined, 'es'), [0xfe50, 0x65]);
    assert.deepEqual(keyvalsCaracter('ô', undefined, 'es'), [0xfe52, 0x6f]);
    assert.deepEqual(keyvalsCaracter('ñ', undefined, 'latam'), [0xf1]);
    assert.deepEqual(keyvalsCaracter('Ñ', undefined, 'latam'), [0xd1]);
    assert.deepEqual(keyvalsCaracter('¿', undefined, 'latam'), [0xbf]);
    assert.deepEqual(keyvalsCaracter('a', undefined, 'latam'), [0x61]);
    assert.deepEqual(keyvalsCaracter('á', undefined, 'us'), [0xe1], 'en otras distribuciones, el keysym directo');
    assert.equal(Object.keys(MUERTAS).length, 4);
    assert.deepEqual(dudososTeclaATecla('año € — 😀 «x»'), ['—', '😀']);
});

test('latam: ¿ y ¡ por tecla física (mutter elegiría <AE11> nivel 4)', async () => {
    const {teclaFisica, EVDEV} = await import('../jarvis-overlay@jarvis.local/escritorio.js');
    assert.deepEqual(teclaFisica('¿', 'latam'), {codigo: EVDEV.KEY_EQUAL, mayus: false});
    assert.deepEqual(teclaFisica('¡', 'latam'), {codigo: EVDEV.KEY_EQUAL, mayus: true});
    assert.equal(teclaFisica('¿', 'es'), null);
    assert.equal(teclaFisica('a', 'latam'), null);
});

test('atajos: nombres de Clutter.KEY_* en minúscula (contrato) vía el resolutor del shell', () => {
    const shell = n => ({kp_add: 0xffab, audiomute: 0x1008ff12}[n] ?? null);
    assert.equal(parsearAtajo('return').tecla, K.Return);
    assert.equal(parsearAtajo('escape').tecla, K.Escape);
    assert.equal(parsearAtajo('delete').tecla, K.Delete);
    assert.equal(parsearAtajo('page_down').tecla, K.Page_Down);
    assert.equal(parsearAtajo('ctrl+kp_add', undefined, shell).tecla, 0xffab);
    assert.equal(parsearAtajo('audiomute', undefined, shell).tecla, 0x1008ff12);
    assert.match(parsearAtajo('ctrl+nada', undefined, shell).error, /desconocida/);
});

test('fixtures del contrato v1.17 (wt-control) se validan y se aceptan', async () => {
    const {readFileSync, existsSync} = await import('node:fs');
    const dir = new URL('../../../wt-control/jarvis/ipc/schema/fixtures/validos/', import.meta.url);
    const f = new URL('evento.escritorio.orden.json', dir);
    if (!existsSync(f)) return;   // la rama del backend no está al lado: se salta
    for (const n of ['evento.escritorio.orden.json', 'evento.escritorio.orden.captura.json']) {
        const m = JSON.parse(readFileSync(new URL(n, dir), 'utf8'));
        const v = validarOrden(m.datos);
        assert.ok(v.ok, `${n}: ${JSON.stringify(v.error)}`);
    }
    const cap = JSON.parse(readFileSync(new URL('evento.escritorio.orden.captura.json', dir), 'utf8')).datos.args.ruta;
    assert.ok(validarRutaCaptura(cap, '/home/jeampier/.local/share/jarvis/medios/capturas').ok, 'la ruta de captura del fixture está en <medios>/capturas');
    const reg = JSON.parse(readFileSync(new URL('cmd.escritorio.registrar.json', dir), 'utf8')).datos.acciones;
    assert.deepEqual([...reg].sort(), [...ACCIONES].sort(), 'mismas acciones que el contrato');
});
