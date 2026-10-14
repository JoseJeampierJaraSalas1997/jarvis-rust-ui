// v1.17 B — Control del escritorio: lógica PURA (sin gi://), la prueba tests/escritorio.test.mjs.
// La parte que toca GNOME (Meta, Clutter, Shell.Screenshot) está en control.js.
//
// Protocolo (contrato app-v1 §«Protocolo v1.17» 2): la extensión se suscribe a `escritorio.orden` y se registra con el cmd
// `escritorio.registrar {version, acciones}`; el backend le publica el evento `escritorio.orden {orden_id:"d-<10 hex>", accion, args,
// plazo_s}` y la extensión responde con el cmd `escritorio.resultado {orden_id, ok, datos?|error?:{codigo, mensaje}}` (plazo 10 s).
// Códigos de error del esquema: no_encontrado, no_soportado, invalido, interno, prohibido, no_permitido. Esc del usuario: cmd
// `pc.cancelar {}` (el mismo «Parar» de la app y el «para» por voz).

export const ACCIONES = ['ventanas', 'enfocar', 'mover', 'minimizar', 'maximizar', 'cerrar', 'teclear', 'atajo', 'clic', 'desplazar', 'captura'];
/** Acciones que inyectan entrada (teclado o puntero): se bloquean con la pantalla bloqueada o un diálogo del shell. */
export const ACCIONES_ENTRADA = new Set(['teclear', 'atajo', 'clic', 'desplazar']);
export const MAX_TEXTO = 2000;            // caracteres por orden `teclear` (contrato: ≤ 2000)
export const MAX_PASOS_DESPLAZAR = 20;     // contrato: pasos de rueda −20…20

// Keysyms X11 / xkbcommon (los mismos valores que Clutter.KEY_*), para no depender de gi en la lógica pura.
export const K = {
    Return: 0xff0d, Tab: 0xff09, BackSpace: 0xff08, Escape: 0xff1b, Delete: 0xffff, Insert: 0xff63,
    Home: 0xff50, Left: 0xff51, Up: 0xff52, Right: 0xff53, Down: 0xff54, Page_Up: 0xff55, Page_Down: 0xff56, End: 0xff57,
    Print: 0xff61, Menu: 0xff67, space: 0x20,
    Shift_L: 0xffe1, Control_L: 0xffe3, Alt_L: 0xffe9, Super_L: 0xffeb,
    F1: 0xffbe,   // F1..F12 = F1 + n-1
};

const NOMBRES_TECLA = {
    enter: K.Return, intro: K.Return, return: K.Return, retorno: K.Return,
    tab: K.Tab, tabulador: K.Tab,
    backspace: K.BackSpace, retroceso: K.BackSpace,
    esc: K.Escape, escape: K.Escape,
    delete: K.Delete, del: K.Delete, supr: K.Delete, suprimir: K.Delete,
    insert: K.Insert, ins: K.Insert, insertar: K.Insert,
    home: K.Home, inicio: K.Home, end: K.End, fin: K.End,
    left: K.Left, izquierda: K.Left, right: K.Right, derecha: K.Right, up: K.Up, arriba: K.Up, down: K.Down, abajo: K.Down,
    pageup: K.Page_Up, repag: K.Page_Up, pgup: K.Page_Up, pagedown: K.Page_Down, avpag: K.Page_Down, pgdn: K.Page_Down,
    space: K.space, espacio: K.space, print: K.Print, impr: K.Print, menu: K.Menu,
    page_up: K.Page_Up, page_down: K.Page_Down, prior: K.Page_Up, next: K.Page_Down, kp_enter: 0xff8d,
    plus: 0x2b, mas: 0x2b, minus: 0x2d, menos: 0x2d,
};
const MODIFICADORES = {
    ctrl: K.Control_L, control: K.Control_L, ctl: K.Control_L,
    shift: K.Shift_L, mayus: K.Shift_L, mayús: K.Shift_L,
    alt: K.Alt_L,
    super: K.Super_L, meta: K.Super_L, win: K.Super_L, logo: K.Super_L,
};

/**
 * Unicode → keysym, la misma regla que xkbcommon/Clutter: Latin-1 imprimible va directo y el resto como 0x01000000 | cp.
 * En el shell se usa `Clutter.unicode_to_keysym` (que además devuelve los keysyms clásicos de la tabla de X11).
 */
export function unicodeAKeysym(cp) {
    if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
    return 0x01000000 | cp;
}

/**
 * Texto → pasos para el teclado virtual: [{tipo:'tecla', keyval} | {tipo:'texto', texto, keyvals}].
 * Los saltos de línea son Return (\r\n cuenta como uno) y \t es Tab; el resto de caracteres de control se rechaza.
 * Los caracteres imprimibles se agrupan en segmentos de texto: control.js los manda por el método de entrada si la ventana
 * tiene un campo de texto con foco (cualquier Unicode, sin depender de la distribución del teclado) o, si no, tecla a tecla
 * con su keyval (mutter pone solo Mayús/AltGr según el nivel de la tecla).
 * @returns {{pasos: object[]}|{error: string}}
 */
export function textoAPasos(texto, u2k = unicodeAKeysym) {
    if (typeof texto !== 'string') return {error: 'texto debe ser una cadena'};
    if (!texto.length) return {error: 'texto vacío'};
    const chars = [...texto.normalize('NFC')];
    if (chars.length > MAX_TEXTO) return {error: `texto demasiado largo (máx. ${MAX_TEXTO} caracteres)`};
    const pasos = [];
    let seg = null;
    const cerrar = () => { if (seg) { pasos.push(seg); seg = null; } };
    for (let i = 0; i < chars.length; i++) {
        const c = chars[i], cp = c.codePointAt(0);
        if (c === '\r') { if (chars[i + 1] !== '\n') { cerrar(); pasos.push({tipo: 'tecla', keyval: K.Return}); } continue; }
        if (c === '\n') { cerrar(); pasos.push({tipo: 'tecla', keyval: K.Return}); continue; }
        if (c === '\t') { cerrar(); pasos.push({tipo: 'tecla', keyval: K.Tab}); continue; }
        if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return {error: `carácter de control no permitido (U+${cp.toString(16).toUpperCase().padStart(4, '0')})`};
        // marcas bidi y de formato invisibles: podrían esconder lo que de verdad se escribe
        if (/[​-‏‪-‮⁦-⁩﻿]/u.test(c)) return {error: 'carácter invisible no permitido'};
        const kv = u2k(cp);
        if (!kv) return {error: `no sé teclear U+${cp.toString(16).toUpperCase()}`};
        seg ??= {tipo: 'texto', texto: '', keyvals: []};
        seg.texto += c; seg.keyvals.push(kv);
    }
    cerrar();
    return {pasos};
}

// ---------------- tecla a tecla: teclas muertas ----------------
// Sin método de entrada, mutter solo puede pulsar keysyms que existan en la distribución activa («No keycode found for keyval»).
// En las distribuciones españolas (latam de Jeampier, es) las vocales acentuadas no tienen tecla propia: se escriben con la tecla
// muerta (´ ¨ ` ^) + la letra. La ñ, ¿, ¡, « » sí tienen tecla.
export const MUERTAS = {0x0301: 0xfe51 /* dead_acute */, 0x0300: 0xfe50 /* dead_grave */, 0x0302: 0xfe52 /* dead_circumflex */,
    0x0308: 0xfe57 /* dead_diaeresis */};
/** Distribuciones (id xkb base, sin variante) donde las vocales acentuadas van con tecla muerta. */
export const DISTRIBUCIONES_MUERTAS = new Set(['latam', 'es']);
const DIRECTAS_ES = new Set([...'ñÑçÇ']);

/** ¿Usa teclas muertas para las vocales acentuadas? `xkbId` = el de la fuente de entrada activa («latam», «es+deadtilde»…). */
export function usaMuertas(xkbId) {
    return DISTRIBUCIONES_MUERTAS.has(String(xkbId || '').split('+')[0]);
}

/**
 * Keyvals para escribir un carácter tecla a tecla con la distribución `xkbId`: el keysym directo o, en distribuciones con
 * teclas muertas, [muerta, letra] para á é í ó ú ü à è… (y sus mayúsculas).
 */
export function keyvalsCaracter(c, u2k = unicodeAKeysym, xkbId = '') {
    if (usaMuertas(xkbId) && !DIRECTAS_ES.has(c)) {
        const d = [...c.normalize('NFD')];
        if (d.length === 2 && MUERTAS[d[1].codePointAt(0)] && /^[A-Za-z]$/.test(d[0]))
            return [MUERTAS[d[1].codePointAt(0)], u2k(d[0].codePointAt(0))];
    }
    return [u2k(c.codePointAt(0))];
}

// mutter elige la PRIMERA tecla que tenga el keysym y en latam «¿» está también en <AE11> nivel 4 (AltGr+Mayús), que mutter no
// alcanza bien (sale «'»). Para esos se pulsa la tecla física (código evdev) con su nivel.
export const EVDEV = {KEY_EQUAL: 13, KEY_LEFTSHIFT: 42};
const FISICAS = {latam: {'¿': {codigo: EVDEV.KEY_EQUAL, mayus: false}, '¡': {codigo: EVDEV.KEY_EQUAL, mayus: true}}};
/** Tecla física para `c` en la distribución `xkbId` (o null): {codigo evdev, mayus}. */
export function teclaFisica(c, xkbId = '') {
    return FISICAS[String(xkbId || '').split('+')[0]]?.[c] ?? null;
}

/** Caracteres que probablemente no estén en ninguna tecla (fuera de Latin-1, salvo €): pueden no llegar tecla a tecla. */
export function dudososTeclaATecla(texto) {
    const s = new Set();
    for (const c of texto) {
        const cp = c.codePointAt(0);
        if (cp > 0xff && cp !== 0x20ac) s.add(c);
    }
    return [...s];
}

/**
 * «ctrl+shift+t», «alt+F4», «super», «ctrl+l», «Enter», «ctrl+plus» → {mods:[keyvals], tecla: keyval|null, texto}.
 * Una sola combinación por orden. Sin tecla principal solo se admite un modificador suelto (p. ej. «super»).
 */
export function parsearAtajo(s, u2k = unicodeAKeysym, nombreAKeyval = null) {
    if (typeof s !== 'string' || !s.trim()) return {error: 'teclas vacías'};
    if (s.length > 64) return {error: 'atajo demasiado largo'};
    // «ctrl++» = ctrl + «+»
    const partes = s.trim().replace(/\+\+$/, '+plus').split('+').map(p => p.trim()).filter(p => p.length);
    const mods = [];
    let tecla = null;
    for (const [i, p] of partes.entries()) {
        const n = p.toLowerCase();
        if (MODIFICADORES[n] !== undefined) {
            if (!mods.includes(MODIFICADORES[n])) mods.push(MODIFICADORES[n]);
            continue;
        }
        if (i !== partes.length - 1) return {error: `«${p}» no es un modificador`};
        let kv = NOMBRES_TECLA[n];
        const f = /^f([1-9]|1[0-2])$/.exec(n);
        if (kv === undefined && f) kv = K.F1 + Number(f[1]) - 1;
        // cualquier otro nombre de Clutter.KEY_* en minúscula (contrato): lo resuelve el shell
        if (kv === undefined && [...p].length > 1 && nombreAKeyval) kv = nombreAKeyval(n) ?? undefined;
        if (kv === undefined && [...p].length === 1) {
            // con modificadores, las letras van en minúscula (ctrl+L = ctrl+l; para mayúscula: ctrl+shift+l)
            const c = mods.length ? p.toLowerCase() : p;
            kv = u2k(c.codePointAt(0));
        }
        if (kv === undefined) return {error: `tecla desconocida «${p}»`};
        tecla = kv;
    }
    if (tecla === null && mods.length !== 1) return {error: 'falta la tecla principal'};
    return {mods, tecla, texto: partes.join('+').toLowerCase()};
}

/** ¿Atajo destructivo? (Ctrl+W, Ctrl+Q, Alt+F4, Supr, Ctrl+Shift+Supr…). El backend lo clasifica; aquí solo se informa. */
export function atajoDestructivo(a) {
    if (!a || a.error) return false;
    const ctrl = a.mods.includes(K.Control_L), alt = a.mods.includes(K.Alt_L);
    if (a.tecla === K.Delete) return true;
    if (ctrl && [0x77, 0x71].includes(a.tecla)) return true;   // ctrl+w, ctrl+q
    if (alt && a.tecla === K.F1 + 3) return true;              // alt+F4
    return false;
}

const RE_ORDEN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const num = v => typeof v === 'number' && Number.isFinite(v);
const ent = v => Number.isInteger(v);
const ERR = (codigo, mensaje) => ({ok: false, error: {codigo, mensaje}});

/**
 * Valida un `escritorio.orden` (los `datos` del evento). Devuelve {ok:true, orden:{orden_id, accion, args}} con los args normalizados,
 * o {ok:false, orden_id?, error:{codigo, mensaje}}.
 */
export function validarOrden(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return ERR('invalido', 'orden sin datos');
    const orden_id = d.orden_id;
    if (typeof orden_id !== 'string' || !RE_ORDEN_ID.test(orden_id)) return ERR('invalido', 'orden_id inválido');
    const fallo = (c, m) => ({...ERR(c, m), orden_id});
    const accion = d.accion;
    if (!ACCIONES.includes(accion)) return fallo('no_soportado', `acción desconocida «${String(accion).slice(0, 40)}»`);
    const a = d.args ?? {};
    if (typeof a !== 'object' || Array.isArray(a)) return fallo('invalido', 'args debe ser un objeto');
    // `id` = Meta.Window.get_id() (entero); se admite también como cadena de dígitos. Internamente, cadena.
    const id = a.id === undefined || a.id === null ? undefined : String(a.id);
    if (id !== undefined && (!/^\d{1,16}$/.test(id) || (typeof a.id !== 'string' && !Number.isSafeInteger(a.id)))) return fallo('invalido', 'id de ventana inválido');
    let args = {};
    switch (accion) {
    case 'ventanas': break;
    case 'enfocar': {
        const app = typeof a.app === 'string' ? a.app.trim() : '', titulo = typeof a.titulo === 'string' ? a.titulo.trim() : '';
        if (id === undefined && !app && !titulo) return fallo('invalido', 'enfocar necesita id, app o titulo');
        args = {id, app: app.slice(0, 120) || undefined, titulo: titulo.slice(0, 200) || undefined};
        break;
    }
    case 'mover': {
        if (id === undefined) return fallo('invalido', 'mover necesita id');
        for (const k of ['x', 'y']) if (a[k] !== undefined && !num(a[k])) return fallo('invalido', `${k} debe ser un número`);
        for (const k of ['ancho', 'alto']) if (a[k] !== undefined && !(num(a[k]) && a[k] >= 50 && a[k] <= 20000)) return fallo('invalido', `${k} fuera de rango`);
        if ([a.x, a.y, a.ancho, a.alto].every(v => v === undefined)) return fallo('invalido', 'mover necesita x, y, ancho o alto');
        args = {id, x: a.x, y: a.y, ancho: a.ancho, alto: a.alto};
        break;
    }
    case 'minimizar': case 'maximizar': case 'cerrar':
        if (id === undefined) return fallo('invalido', `${accion} necesita id`);
        args = {id};
        break;
    case 'teclear': {
        const p = textoAPasos(a.texto);
        if (p.error) return fallo('invalido', p.error);
        args = {texto: a.texto};
        break;
    }
    case 'atajo': {
        const p = parsearAtajo(a.teclas);
        if (p.error) return fallo('invalido', p.error);
        args = {teclas: a.teclas};
        break;
    }
    case 'clic': {
        if (!num(a.x) || !num(a.y)) return fallo('invalido', 'clic necesita x e y');
        const boton = a.boton ?? 'izquierdo';
        const b = {izquierdo: 1, primario: 1, left: 1, 1: 1, medio: 2, central: 2, middle: 2, 2: 2, derecho: 3, secundario: 3, right: 3, 3: 3}[boton];
        if (!b) return fallo('invalido', 'boton debe ser izquierdo, medio o derecho');
        const veces = a.doble === true ? 2 : 1;
        args = {x: a.x, y: a.y, boton: b, veces};
        break;
    }
    case 'desplazar': {
        const dx = a.dx ?? 0, dy = a.dy ?? 0;
        if (!ent(dx) || !ent(dy)) return fallo('invalido', 'dx y dy deben ser enteros (pasos de rueda)');
        if (!dx && !dy) return fallo('invalido', 'desplazar necesita dx o dy');
        if (Math.abs(dx) > MAX_PASOS_DESPLAZAR || Math.abs(dy) > MAX_PASOS_DESPLAZAR) return fallo('invalido', `máximo ${MAX_PASOS_DESPLAZAR} pasos`);
        if ((a.x !== undefined || a.y !== undefined) && !(num(a.x) && num(a.y))) return fallo('invalido', 'x e y van juntos');
        args = {dx, dy, x: a.x, y: a.y};
        break;
    }
    case 'captura': {
        if (a.ruta !== undefined && typeof a.ruta !== 'string') return fallo('invalido', 'ruta debe ser una cadena');
        args = {id, pantalla: id === undefined, ruta: a.ruta};
        break;
    }
    }
    return {ok: true, orden: {orden_id, accion, args}};
}

// ---------------- rutas ----------------
/** Normaliza una ruta absoluta de forma léxica (resuelve «.» y «//»; «..» se rechaza). null si no es válida. */
export function normalizarRuta(ruta) {
    if (typeof ruta !== 'string' || !ruta.startsWith('/') || ruta.includes('\0') || ruta.length > 4096) return null;
    const partes = [];
    for (const p of ruta.split('/')) {
        if (!p || p === '.') continue;
        if (p === '..') return null;
        partes.push(p);
    }
    return '/' + partes.join('/');
}

export const RE_NOMBRE_CAPTURA = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.png$/;

/**
 * La ruta de una captura tiene que ser `<dirCapturas>/<nombre>.png`, directamente (sin subcarpetas), con un nombre simple.
 * Es la comprobación léxica; control.js además comprueba con realpath que la carpeta no es un enlace y crea el archivo
 * con O_EXCL y 0600 (nunca sobrescribe).
 * @returns {{ok:true, ruta:string}|{ok:false, error:string}}
 */
export function validarRutaCaptura(ruta, dirCapturas) {
    const dir = normalizarRuta(dirCapturas);
    if (!dir || dir === '/') return {ok: false, error: 'directorio de capturas inválido'};
    const r = normalizarRuta(ruta);
    if (!r) return {ok: false, error: 'la ruta debe ser absoluta y sin «..»'};
    const i = r.lastIndexOf('/'), padre = r.slice(0, i), nombre = r.slice(i + 1);
    if (padre !== dir) return {ok: false, error: 'la captura tiene que ir en la carpeta de capturas de Jarvis'};
    if (!RE_NOMBRE_CAPTURA.test(nombre)) return {ok: false, error: 'nombre de archivo de captura inválido (solo .png)'};
    return {ok: true, ruta: r};
}

/** Nombre por defecto si el backend no manda ruta. */
export function nombreCaptura(ahoraMs, aleatorio) {
    const d = new Date(ahoraMs), p = n => String(n).padStart(2, '0');
    return `escritorio-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${aleatorio}.png`;
}

// ---------------- ventanas protegidas ----------------
const CLASES_PROTEGIDAS = ['gcr-prompter', 'polkit-gnome-authentication-agent-1', 'polkit-gnome-authentication-agent', 'polkit-kde-authentication-agent-1',
    'pinentry', 'pinentry-gnome3', 'pinentry-gtk', 'pinentry-gtk-2', 'pinentry-qt', 'ssh-askpass', 'gnome-ssh-askpass', 'x11-ssh-askpass', 'ksshaskpass',
    'org.gnome.keyring', 'gnome-keyring-prompt', 'seahorse', 'org.gnome.seahorse.application', 'kwalletd5', 'kwalletd6', 'lxpolkit', 'mate-polkit',
    'org.kde.polkit-kde-authentication-agent-1', 'keepassxc', 'org.keepassxc.keepassxc', '1password', 'bitwarden'];
const RE_TITULO_SECRETO = /contraseña|password|passphrase|frase de paso|\bpin\b|autenticaci[oó]n (requerida|necesaria)|authentication required|authenticate|desbloquea|unlock|keyring|llavero|polkit|sudo/i;
/** Tipos de Meta.WindowType que son diálogos (valores del enum, ver control.js). */
export const TIPOS_DIALOGO = new Set(['DIALOG', 'MODAL_DIALOG']);

/**
 * ¿La ventana enfocada es un diálogo de contraseña, polkit, llavero o gestor de contraseñas? Ahí Jarvis nunca teclea.
 * @param {{wmClass?:string, instancia?:string, appId?:string, titulo?:string, tipo?:string}} v
 */
export function esVentanaProtegida(v) {
    if (!v) return null;
    const ids = [v.wmClass, v.instancia, v.appId].filter(Boolean).map(s => String(s).toLowerCase().replace(/\.desktop$/, ''));
    if (ids.some(i => CLASES_PROTEGIDAS.includes(i) || /polkit|pinentry|askpass|gcr-prompter|keyring|password|keepass/.test(i))) return 'diálogo de contraseña o de permisos';
    if (TIPOS_DIALOGO.has(v.tipo) && RE_TITULO_SECRETO.test(String(v.titulo || ''))) return 'diálogo que pide una contraseña';
    return null;
}

// ---------------- texto que parece un secreto ----------------
function luhn(d) {
    let s = 0, par = false;
    for (let i = d.length - 1; i >= 0; i--) {
        let n = d.charCodeAt(i) - 48;
        if (par) { n *= 2; if (n > 9) n -= 9; }
        s += n; par = !par;
    }
    return s % 10 === 0;
}
/** Último cerrojo en la extensión (el backend ya filtra): números de tarjeta y claves con formato conocido. */
export function pareceSecreto(texto) {
    if (typeof texto !== 'string') return null;
    for (const m of texto.matchAll(/(?:\d[ -]?){13,19}/g)) {
        const d = m[0].replace(/[ -]/g, '');
        if (d.length >= 13 && d.length <= 19 && luhn(d)) return 'parece un número de tarjeta';
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(texto)) return 'parece una clave privada';
    if (/\b(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|nxa_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{20,})\b/.test(texto)) return 'parece una clave API o un token';
    return null;
}

// ---------------- elegir ventana ----------------
const plano = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
/**
 * Elige la ventana para `enfocar` en una lista [{id, app, nombre?, appId?, wmClass?, titulo, …}] (de la de arriba a la de abajo).
 * Por id exacto; si no, por app (id de la app, nombre visible o wm_class; exacto antes que contenido) y título (subcadena, sin
 * mayúsculas ni tildes).
 * @returns {{ventana:object}|{error:{codigo, mensaje}}}
 */
export function elegirVentana(lista, {id, app, titulo} = {}) {
    if (id !== undefined) {
        const v = lista.find(w => String(w.id) === String(id));
        return v ? {ventana: v} : {error: {codigo: 'no_encontrado', mensaje: 'no hay ninguna ventana con ese id'}};
    }
    const a = plano(app), t = plano(titulo);
    const puntos = w => {
        let p = 0;
        if (a) {
            const ids = [w.app, w.nombre, w.appId, w.wmClass].map(plano).map(s => s.replace(/\.desktop$/, ''));
            if (ids.some(s => s === a)) p += 4;
            else if (ids.some(s => s && (s.includes(a) || s.split('.').pop() === a))) p += 2;
            else return 0;
        }
        if (t) {
            const tt = plano(w.titulo);
            if (tt === t) p += 4; else if (tt.includes(t)) p += 2; else return 0;
        }
        return p;
    };
    let mejor = null, pm = 0;
    for (const w of lista) { const p = puntos(w); if (p > pm) { mejor = w; pm = p; } }
    return mejor ? {ventana: mejor} : {error: {codigo: 'no_encontrado', mensaje: 'no encontré esa ventana'}};
}

/** `cerrar` sobre un editor o documento es peligroso (contrato): la extensión no lo decide, solo lo marca en el resultado. */
export function pareceEditor({app, nombre, appId, wmClass, titulo} = {}) {
    const s = [app, nombre, appId, wmClass].map(plano).join(' ');
    return /text-editor|gedit|editor|writer|calc|impress|libreoffice|soffice|code|vscode|kate|sublime|vim|emacs|word|excel|docs|onlyoffice|abiword|gnumeric|inkscape|gimp|krita|blender/.test(s)
        || /^\*|\*$|\(modificado\)|• |●/.test(String(titulo || ''));
}

/** Resultado del cmd `escritorio.resultado`. */
export function resultado(orden_id, ok, x) {
    return ok ? {orden_id, ok: true, datos: x ?? {}} : {orden_id, ok: false, error: x};
}
