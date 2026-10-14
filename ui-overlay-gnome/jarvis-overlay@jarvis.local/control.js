// v1.17 B — Control del escritorio desde la extensión (vive en el compositor: Wayland no deja a nadie más hacerlo).
// Recibe `escritorio.orden` del bus de Jarvis (solo por el socket local, con el mismo uid) y responde `escritorio.resultado`
// (contrato app-v1 §«Protocolo v1.17» 2). Al conectar se registra con `escritorio.registrar {version, acciones}`.
// Lógica pura (validación, mapeo de teclas, rutas, ventanas protegidas) en escritorio.js.
// Seguridad: nunca teclea con la pantalla bloqueada, con un diálogo del shell abierto (polkit, llavero, ejecutar) ni en una
// ventana de contraseña; mientras controla, borde cian y aviso «Jarvis está usando tu PC · Esc para parar»; Esc cancela
// (cmd `pc.cancelar`, como el «Parar» de la app: corta el bucle de «usar la computadora»).
// Privacidad: ni textos tecleados ni títulos de ventanas van al log.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import GdkPixbuf from 'gi://GdkPixbuf';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Teclado from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {validarOrden, textoAPasos, parsearAtajo, atajoDestructivo, validarRutaCaptura, nombreCaptura, esVentanaProtegida,
    pareceSecreto, elegirVentana, pareceEditor, resultado, keyvalsCaracter, ACCIONES, dudososTeclaATecla, teclaFisica, EVDEV, ACCIONES_ENTRADA, K} from './escritorio.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');
Gio._promisify(Shell.Screenshot, 'composite_to_stream');

const ACTIVO_MS = 6000;         // el aviso sigue visible este tiempo tras la última orden
const PAUSA_CANCELADO_MS = 4000; // tras Esc, las órdenes que lleguen en este plazo se rechazan
const LOTE_TECLAS = 24;
const PAUSA_TECLA_IM = 80;       // ms antes y después de una tecla entre trozos de texto del método de entrada          // teclas por lote al teclear (entre lotes se cede el bucle principal)
const TIPOS_LISTA = ['NORMAL', 'DIALOG', 'MODAL_DIALOG', 'UTILITY'];

const esperar = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
const nombreTipo = t => Object.keys(Meta.WindowType).find(k => Meta.WindowType[k] === t) ?? String(t);
const ERR = (codigo, mensaje, motivo) => ({codigo, mensaje, ...(motivo ? {motivo} : {})});
// códigos del esquema (bus-v1 `escritorio.resultado.error.codigo`); `motivo` precisa los que no tienen código propio
const BLOQUEADO = () => ERR('no_permitido', 'la pantalla está bloqueada', 'bloqueado');
const CANCELADO = m => ERR('no_permitido', m, 'cancelado');

export class ControlEscritorio {
    /** @param {object} ext la extensión (para `_enviar`, `_s` y el uid del par) */
    constructor(ext) {
        this._ext = ext;
        this._cola = Promise.resolve();
        this._n = 0; this._ultima = null; this._activo = false; this._cancelado = false; this._tCancelado = 0;
        this._ordenEnCurso = null;
        this._seat = Clutter.get_default_backend().get_default_seat();
        this._teclado = this._seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._puntero = this._seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._tracker = Shell.WindowTracker.get_default();
        this._indicador = [];
        this._sigs = [
            [Main.sessionMode, Main.sessionMode.connect('updated', () => { if (Main.sessionMode.isLocked && this._activo) this.cancelar('bloqueo'); })],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => { if (this._activo) this._mostrarIndicador(); })],
            [global.display, global.display.connect('accelerator-activated', (_d, accion) => {
                if (accion && accion === this._accionEsc && !this._inyectandoEsc) this.cancelar('esc');
            })],
        ];
    }

    destroy() {
        this._cancelado = true;
        this._soltarEsc();
        for (const [o, id] of this._sigs) { try { o.disconnect(id); } catch {} }
        this._sigs = [];
        if (this._tActivo) { GLib.source_remove(this._tActivo); this._tActivo = 0; }
        this._quitarIndicador();
        this._teclado = null; this._puntero = null; this._ext = null;
    }

    diagnostico() {
        return {activo: this._activo, ordenes: this._n, ultima: this._ultima, esc: !!this._accionEsc, indicador: this._indicador.length,
            im: !!Main.inputMethod?.currentFocus, cancelado: this._cancelado, ultimaCancelacion: this._ultimaCancelacion ?? null};
    }

    // ================= órdenes =================
    /** `datos` de un evento `escritorio.orden` ya filtrado por la extensión (solo del bus local con nuestro uid). */
    orden(datos) {
        const v = validarOrden(datos);
        if (!v.ok) {
            if (v.orden_id) this._responder(v.orden_id, false, v.error, datos?.accion);
            else console.warn(`[jarvis-overlay] control: orden sin orden_id válido descartada`);
            return;
        }
        // en serie: una orden detrás de otra (teclear es asíncrono)
        this._cola = this._cola.then(() => this._ejecutar(v.orden)).catch(e => console.warn(`[jarvis-overlay] control: ${e.name}`));
    }

    async _ejecutar({orden_id, accion, args}) {
        if (!this._ext) return;
        if (Main.sessionMode.isLocked) { this._responder(orden_id, false, BLOQUEADO(), accion); return; }
        if (this._tCancelado && GLib.get_monotonic_time() < this._tCancelado) {
            this._responder(orden_id, false, CANCELADO('Jeampier pulsó Esc: control del escritorio parado'), accion); return;
        }
        this._cancelado = false; this._tCancelado = 0;
        if (ACCIONES_ENTRADA.has(accion)) {
            const d = this._dialogoShell();
            if (d) { this._responder(orden_id, false, ERR('prohibido', d), accion); return; }
        }
        this._marcarActivo();
        this._ordenEnCurso = orden_id;
        let r;
        try {
            r = await this['_' + accion](args);
        } catch (e) {
            r = {error: ERR('interno', `fallo interno (${e.name})`)};
            console.warn(`[jarvis-overlay] control: ${accion} falló: ${e.name} ${e.stack?.split('\n')[0] ?? ''}`);
        }
        this._ordenEnCurso = null;
        if (this._cancelado && !r.error) r = {error: CANCELADO('cancelado con Esc')};
        if (r.error) this._responder(orden_id, false, r.error, accion);
        else this._responder(orden_id, true, r.datos ?? {}, accion);
        if (!this._cancelado) this._marcarActivo();   // tras Esc el aviso no vuelve por la orden que se estaba cortando
    }

    _responder(orden_id, ok, x, accion) {
        this._n++;
        this._ultima = {accion: accion ?? null, ok, codigo: ok ? null : x?.codigo ?? 'interno', motivo: ok ? null : x?.motivo ?? null};   // sin textos
        this._ext?._enviar({v: 1, tipo: 'cmd', nombre: 'escritorio.resultado', id: `esc-${this._n}`, datos: resultado(orden_id, ok, x)});
    }

    /** cmd `escritorio.registrar`: qué acciones sabe hacer esta extensión (se manda al recibir la respuesta a `hola`). */
    registrar(version) {
        this._ext?._enviar({v: 1, tipo: 'cmd', nombre: 'escritorio.registrar', id: 'isla-esc-registrar', datos: {version: String(version), acciones: [...ACCIONES]}});
    }

    /** Un diálogo modal del shell (polkit, llavero, «ejecutar», apagar…) a la vista: no se inyecta nada. */
    _dialogoShell() {
        const g = Main.layoutManager.modalDialogGroup;
        if (g && g.get_children().some(c => c.visible)) return 'hay un diálogo del sistema abierto (contraseña o permisos): no toco nada';
        return null;
    }

    // ================= ventanas =================
    _ventanasMeta() {
        const ws = global.get_window_actors().map(a => a.meta_window)
            .filter(w => w && !w.is_override_redirect() && !w.is_skip_taskbar() && TIPOS_LISTA.includes(nombreTipo(w.get_window_type())));
        return global.display.sort_windows_by_stacking(ws).reverse();   // la de arriba primero
    }

    _info(w) {
        // contrato: `id` entero estable (Meta.Window.get_id()), `app` = id de la app (org.gnome.TextEditor, google-chrome…)
        const app = this._tracker.get_window_app(w), r = w.get_frame_rect();
        const appId = (app?.get_id() || '').replace(/\.desktop$/, '');
        return {id: Number(w.get_id()), app: appId || w.get_gtk_application_id() || w.get_wm_class() || '', nombre: app?.get_name() || null,
            wm_class: w.get_wm_class() || null, titulo: w.get_title() || '', pid: w.get_pid(),
            enfocada: global.display.focus_window === w || w.has_focus(), minimizada: !!w.minimized, maximizada: !!w.is_maximized?.(),
            espacio: w.is_on_all_workspaces() ? -1 : (w.get_workspace()?.index() ?? null),
            x: r.x, y: r.y, ancho: r.width, alto: r.height, tipo: nombreTipo(w.get_window_type()).toLowerCase()};
    }

    _ventanaPorId(id) {
        return this._ventanasMeta().find(w => String(w.get_id()) === String(id)) ?? null;
    }

    _ventanas() {
        return {datos: {ventanas: this._ventanasMeta().map(w => this._info(w))}};
    }

    async _enfocar(args) {
        const ms = this._ventanasMeta();
        const lista = ms.map(w => { const i = this._info(w); return {...i, wmClass: i.wm_class, _w: w}; });
        const e = elegirVentana(lista, args);
        if (e.error) return {error: e.error};
        const w = e.ventana._w;
        // Se comprueba que el foco llegó: una ventana recién abierta puede quitárselo al mapearse. Un reintento como mucho.
        for (let intento = 0; intento < 2; intento++) {
            Main.activateWindow(w, global.get_current_time());
            for (let i = 0; i < 6 && global.display.focus_window !== w; i++) await esperar(50);
            if (global.display.focus_window === w) break;
        }
        const v = this._info(w);
        if (!v.enfocada) return {error: ERR('interno', 'no pude darle el foco a esa ventana')};
        return {datos: {id: v.id, ventana: v}};
    }

    _conVentana(id, fn) {
        const w = this._ventanaPorId(id);
        if (!w) return {error: ERR('no_encontrado', 'no hay ninguna ventana con ese id')};
        return fn(w);
    }

    _mover({id, x, y, ancho, alto}) {
        return this._conVentana(id, w => {
            if (w.is_fullscreen()) w.unmake_fullscreen();
            if (w.is_maximized?.()) w.unmaximize();
            if (w.minimized) w.unminimize();
            const r = w.get_frame_rect();
            const nx = Math.round(x ?? r.x), ny = Math.round(y ?? r.y), nw = Math.round(ancho ?? r.width), nh = Math.round(alto ?? r.height);
            if (ancho === undefined && alto === undefined) w.move_frame(true, nx, ny);
            else w.move_resize_frame(true, nx, ny, nw, nh);
            return {datos: {ventana: this._info(w)}};
        });
    }

    _minimizar({id}) {
        return this._conVentana(id, w => {
            if (!w.can_minimize()) return {error: ERR('invalido', 'esa ventana no se puede minimizar')};
            w.minimize();
            return {datos: {ventana: this._info(w)}};
        });
    }

    _maximizar({id}) {
        return this._conVentana(id, w => {
            if (!w.can_maximize()) return {error: ERR('invalido', 'esa ventana no se puede maximizar')};
            if (w.minimized) w.unminimize();
            w.maximize();
            return {datos: {ventana: this._info(w)}};
        });
    }

    _cerrar({id}) {
        return this._conVentana(id, w => {
            if (!w.can_close()) return {error: ERR('invalido', 'esa ventana no se puede cerrar')};
            const v = this._info(w);
            w.delete(global.get_current_time());   // como el botón «×»: la app puede preguntar si guarda
            return {datos: {cerrada: true, editor: pareceEditor({app: v.app, nombre: v.nombre, wmClass: v.wm_class, titulo: v.titulo}), id: v.id}};
        });
    }

    // ================= teclado =================
    _ventanaProtegida() {
        const w = global.display.focus_window;
        if (!w) return null;
        const app = this._tracker.get_window_app(w);
        return esVentanaProtegida({wmClass: w.get_wm_class(), instancia: w.get_wm_class_instance(),
            appId: w.get_gtk_application_id() || app?.get_id(), titulo: w.get_title(), tipo: nombreTipo(w.get_window_type())});
    }

    _tecla(kv, presionada) {
        this._teclado?.notify_keyval(GLib.get_monotonic_time(), kv, presionada ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    }
    _pulsar(kv) { this._tecla(kv, true); this._tecla(kv, false); }
    _pulsarFisica({codigo, mayus}) {
        const t = () => GLib.get_monotonic_time(), P = Clutter.KeyState.PRESSED, R = Clutter.KeyState.RELEASED;
        if (mayus) this._teclado?.notify_key(t(), EVDEV.KEY_LEFTSHIFT, P);
        this._teclado?.notify_key(t(), codigo, P); this._teclado?.notify_key(t(), codigo, R);
        if (mayus) this._teclado?.notify_key(t(), EVDEV.KEY_LEFTSHIFT, R);
    }

    async _teclear({texto}) {
        const prot = this._ventanaProtegida();
        if (prot) return {error: ERR('prohibido', `la ventana enfocada es un ${prot}: Jarvis nunca escribe ahí`)};
        const sec = pareceSecreto(texto);
        if (sec) return {error: ERR('prohibido', `${sec}: Jarvis no escribe secretos`)};
        const p = textoAPasos(texto, cp => Clutter.unicode_to_keysym(cp));
        if (p.error) return {error: ERR('invalido', p.error)};
        let n = 0, via = new Set(), dudosos = [];
        let xkb = '';
        try { xkb = Teclado.getInputSourceManager().currentSource?.xkbId ?? ''; } catch {}
        for (const paso of p.pasos) {
            if (this._cancelado) break;
            if (paso.tipo === 'tecla') {
                // Las teclas virtuales pasan por el hilo de entrada de mutter y el texto del método de entrada va directo por
                // text-input: sin una pausa a cada lado, un Intro puede llegar después del texto que lo sigue.
                const im = !!Main.inputMethod?.currentFocus;
                if (im) await esperar(PAUSA_TECLA_IM);
                this._pulsar(paso.keyval); n++; via.add('teclas');
                await esperar(im ? PAUSA_TECLA_IM : 8);
                continue;
            }
            // Con un campo de texto enfocado (text-input de Wayland) se confirma el texto por el método de entrada, igual que el
            // teclado en pantalla de GNOME: vale para cualquier Unicode y no depende de la distribución del teclado.
            if (Main.inputMethod?.currentFocus) {
                Main.inputMethod.commit(paso.texto); n += [...paso.texto].length; via.add('metodo_entrada');
                await esperar(8);
                continue;
            }
            // Tecla a tecla (apps sin text-input: XWayland, Chrome sin IME de Wayland…): con teclas muertas en latam/es
            const chars = [...paso.texto];
            for (let i = 0; i < chars.length; i++) {
                if (this._cancelado) break;
                const f = teclaFisica(chars[i], xkb);
                if (f) this._pulsarFisica(f);
                else for (const kv of keyvalsCaracter(chars[i], cp => Clutter.unicode_to_keysym(cp), xkb)) this._pulsar(kv);
                n++;
                if ((i + 1) % LOTE_TECLAS === 0) await esperar(10);
            }
            dudosos.push(...dudososTeclaATecla(paso.texto));
            via.add('teclas');
            await esperar(8);
        }
        // `dudosos`: caracteres que tecla a tecla pueden no llegar si la distribución no los tiene (no se sabe desde aquí)
        return {datos: {caracteres: n, via: [...via], ...(dudosos.length ? {dudosos: [...new Set(dudosos)].length} : {})}};
    }

    /** «kp_add», «audiomute»… → Clutter.KEY_* (sin distinguir mayúsculas; si hay KEY_a y KEY_A, la minúscula). */
    _keyvalPorNombre(n) {
        if (!this._nombresTeclas) {
            this._nombresTeclas = new Map();
            for (const k of Object.keys(Clutter)) {
                if (!k.startsWith('KEY_')) continue;
                const nom = k.slice(4), low = nom.toLowerCase();
                if (!this._nombresTeclas.has(low) || nom === low) this._nombresTeclas.set(low, Clutter[k]);
            }
        }
        return this._nombresTeclas.get(n) ?? null;
    }

    async _atajo({teclas}) {
        const a = parsearAtajo(teclas, cp => Clutter.unicode_to_keysym(cp), n => this._keyvalPorNombre(n));
        if (a.error) return {error: ERR('invalido', a.error)};
        // un atajo puede escribir (p. ej. ctrl+v pega): en una ventana de contraseña tampoco
        const prot = this._ventanaProtegida();
        if (prot) return {error: ERR('prohibido', `la ventana enfocada es un ${prot}: Jarvis no actúa ahí`)};
        const esc = a.tecla === K.Escape;
        if (esc) { this._inyectandoEsc = true; this._soltarEsc(); }   // nuestra propia Esc no cancela
        try {
            for (const m of a.mods) this._tecla(m, true);
            if (a.tecla !== null) this._pulsar(a.tecla);
            for (const m of [...a.mods].reverse()) this._tecla(m, false);
            await esperar(60);
        } finally {
            if (esc) { this._inyectandoEsc = false; if (this._activo) this._agarrarEsc(); }
        }
        return {datos: {teclas: a.texto, destructivo: atajoDestructivo(a)}};
    }

    // ================= puntero =================
    async _clic({x, y, boton, veces}) {
        if (!(x >= 0 && y >= 0 && x < global.stage.width && y < global.stage.height)) return {error: ERR('invalido', 'el punto está fuera de la pantalla')};
        const t = () => GLib.get_monotonic_time();
        this._puntero.notify_absolute_motion(t(), x, y);
        await esperar(30);
        // ¿hay una ventana protegida bajo el puntero? (p. ej. el botón «Autenticar» de un diálogo de contraseña)
        const w = this._ventanaEn(x, y);
        if (w) {
            const app = this._tracker.get_window_app(w);
            const prot = esVentanaProtegida({wmClass: w.get_wm_class(), instancia: w.get_wm_class_instance(),
                appId: w.get_gtk_application_id() || app?.get_id(), titulo: w.get_title(), tipo: nombreTipo(w.get_window_type())});
            if (prot) return {error: ERR('prohibido', `ahí hay un ${prot}: Jarvis no hace clic ahí`)};
        }
        for (let i = 0; i < veces; i++) {
            this._puntero.notify_button(t(), boton, Clutter.ButtonState.PRESSED);
            await esperar(15);
            this._puntero.notify_button(t(), boton, Clutter.ButtonState.RELEASED);
            if (i + 1 < veces) await esperar(60);
        }
        return {datos: {x, y, boton: ['', 'izquierdo', 'medio', 'derecho'][boton], ventana: w ? Number(w.get_id()) : null}};
    }

    _ventanaEn(x, y) {
        for (const w of this._ventanasMeta()) {
            if (w.minimized || !w.showing_on_its_workspace?.()) continue;
            const r = w.get_frame_rect();
            if (x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height) return w;
        }
        return null;
    }

    async _desplazar({dx, dy, x, y}) {
        const t = () => GLib.get_monotonic_time();
        if (x !== undefined) { this._puntero.notify_absolute_motion(t(), x, y); await esperar(30); }
        // Pasos discretos de rueda (dy > 0 = hacia abajo): todas las apps los entienden igual. Un scroll continuo con fuente
        // «rueda» se interpreta distinto según el toolkit.
        const pasos = [];
        for (let i = 0; i < Math.abs(dy); i++) pasos.push(dy > 0 ? Clutter.ScrollDirection.DOWN : Clutter.ScrollDirection.UP);
        for (let i = 0; i < Math.abs(dx); i++) pasos.push(dx > 0 ? Clutter.ScrollDirection.RIGHT : Clutter.ScrollDirection.LEFT);
        for (const d of pasos) {
            if (this._cancelado) break;
            this._puntero.notify_discrete_scroll(t(), d, Clutter.ScrollSource.WHEEL);
            await esperar(16);
        }
        return {datos: {dx, dy}};
    }

    // ================= captura =================
    _dirMedios() {
        const s = this._ext?._s?.get_string('medios-dir')?.trim();
        return s || GLib.build_filenamev([GLib.get_user_data_dir(), 'jarvis', 'medios']);
    }

    /** La carpeta de capturas existe (0700), es nuestra y no es un enlace simbólico; ni ella ni la de medios. */
    _prepararDirCapturas() {
        const medios = this._dirMedios(), dir = GLib.build_filenamev([medios, 'capturas']);
        GLib.mkdir_with_parents(dir, 0o700);
        const uid = new Gio.Credentials().get_unix_user();
        for (const p of [medios, dir]) {
            const i = Gio.File.new_for_path(p).query_info('standard::type,standard::is-symlink,unix::uid,unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            if (i.get_is_symlink() || i.get_file_type() !== Gio.FileType.DIRECTORY) throw new Error(`${p} no es una carpeta normal`);
            if (i.get_attribute_uint32('unix::uid') !== uid) throw new Error(`${p} no es del usuario`);
        }
        const f = Gio.File.new_for_path(dir), modo = f.query_info('unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null).get_attribute_uint32('unix::mode');
        if (modo & 0o077) f.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        return dir;
    }

    async _captura({id, pantalla, ruta}) {
        let dir;
        try { dir = this._prepararDirCapturas(); } catch (e) { return {error: ERR('invalido', `carpeta de capturas no válida: ${e.message}`)}; }
        const aleatorio = GLib.uuid_string_random().slice(0, 8);
        const destino = ruta ?? GLib.build_filenamev([dir, nombreCaptura(Date.now(), aleatorio)]);
        const v = validarRutaCaptura(destino, dir);
        if (!v.ok) return {error: ERR('invalido', v.error)};
        let w = null;
        if (!pantalla) {
            w = this._ventanaPorId(id);
            if (!w) return {error: ERR('no_encontrado', 'no hay ninguna ventana con ese id')};
            if (w.minimized) return {error: ERR('invalido', 'la ventana está minimizada')};
        }
        const file = Gio.File.new_for_path(v.ruta);
        let stream;
        // PRIVATE = 0600; create() falla si ya existe (nunca sobrescribe ni sigue un enlace)
        try { stream = file.create(Gio.FileCreateFlags.PRIVATE, null); } catch (e) {
            return {error: ERR('invalido', e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS) ? 'ya existe un archivo con ese nombre' : 'no pude crear el archivo de la captura')};
        }
        let ancho = 0, alto = 0;
        try {
            if (pantalla) {
                this._ocultarIndicadorTemporal(true);
                await esperar(50);   // un cuadro sin el borde cian
                try { await new Shell.Screenshot().screenshot(false, stream); } finally { this._ocultarIndicadorTemporal(false); }
            } else {
                const actor = w.get_compositor_private();
                const content = actor.paint_to_content(null);
                const tex = content.get_texture();
                const pb = await Shell.Screenshot.composite_to_stream(tex, 0, 0, -1, -1, 1, null, 0, 0, 1, stream);
                if (pb) { ancho = pb.get_width(); alto = pb.get_height(); }
            }
            stream.close(null);
        } catch (e) {
            try { stream.close(null); } catch {}
            try { file.delete(null); } catch {}
            console.warn(`[jarvis-overlay] control: captura falló: ${e.name}`);
            return {error: ERR('interno', 'no pude hacer la captura')};
        }
        try { file.set_attribute_uint32('unix::mode', 0o600, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null); } catch {}
        if (!ancho) { try { const [, w2, h2] = GdkPixbuf.Pixbuf.get_file_info(v.ruta); ancho = w2; alto = h2; } catch {} }
        let bytes = null;
        try { bytes = file.query_info('standard::size', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null).get_size(); } catch {}
        return {datos: {ruta: v.ruta, ancho, alto, bytes, ventana: w ? Number(w.get_id()) : null, pantalla: !!pantalla}};
    }

    // ================= indicador y Esc =================
    _marcarActivo() {
        if (!this._activo) {
            this._activo = true;
            this._mostrarIndicador();
            this._agarrarEsc();
            console.log('[jarvis-overlay] control: Jarvis controla el escritorio (Esc para parar)');
        }
        if (this._tActivo) GLib.source_remove(this._tActivo);
        this._tActivo = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ACTIVO_MS, () => {
            this._tActivo = 0;
            if (this._ordenEnCurso) return GLib.SOURCE_CONTINUE;
            this._desactivar();
            return GLib.SOURCE_REMOVE;
        });
    }

    _desactivar() {
        if (this._tActivo) { GLib.source_remove(this._tActivo); this._tActivo = 0; }
        if (!this._activo) return;
        this._activo = false;
        this._soltarEsc();
        this._quitarIndicador();
    }

    /**
     * Esc (o la pantalla bloqueada): para lo que esté en curso (la orden en vuelo responde no_permitido/cancelado), quita el aviso,
     * rechaza órdenes unos segundos y manda `pc.cancelar` (el «Parar» de la app: corta el bucle de «usar la computadora»).
     */
    cancelar(motivo = 'esc') {
        this._cancelado = true;
        this._tCancelado = GLib.get_monotonic_time() + PAUSA_CANCELADO_MS * 1000;
        this._ultimaCancelacion = motivo;
        this._desactivar();
        console.log(`[jarvis-overlay] control: cancelado (${motivo})`);
        this._ext?._enviar({v: 1, tipo: 'cmd', nombre: 'pc.cancelar', id: `isla-pc-cancelar-${++this._n}`, datos: {}});
    }

    /** Fin explícito desde el backend (evento `escritorio.fin`/`escritorio.estado {activo:false}`): quita el aviso ya. */
    fin() { this._desactivar(); }

    _agarrarEsc() {
        if (this._accionEsc) return;
        const a = global.display.grab_accelerator('Escape', Meta.KeyBindingFlags.NONE);
        if (!a || a === Meta.KeyBindingAction.NONE) { console.warn('[jarvis-overlay] control: no pude reservar Esc'); return; }
        this._accionEsc = a;
        this._nombreEsc = Meta.external_binding_name_for_action(a);
        Main.wm.allowKeybinding(this._nombreEsc, Shell.ActionMode.ALL);
    }

    _soltarEsc() {
        if (!this._accionEsc) return;
        try { global.display.ungrab_accelerator(this._accionEsc); } catch {}
        try { Main.wm.allowKeybinding(this._nombreEsc, Shell.ActionMode.NONE); } catch {}
        this._accionEsc = 0; this._nombreEsc = null;
    }

    _mostrarIndicador() {
        this._quitarIndicador();
        for (const m of Main.layoutManager.monitors) {
            const b = new St.Widget({style_class: 'jarvis-control-borde', reactive: false, can_focus: false,
                x: m.x, y: m.y, width: m.width, height: m.height});
            Main.layoutManager.uiGroup.add_child(b);
            this._indicador.push(b);
        }
        const m = Main.layoutManager.primaryMonitor;
        const aviso = new St.Label({style_class: 'jarvis-control-aviso', reactive: false, text: 'Jarvis está usando tu PC · Esc para parar'});
        Main.layoutManager.uiGroup.add_child(aviso);
        const [, nat] = aviso.get_preferred_width(-1), [, h] = aviso.get_preferred_height(-1);
        aviso.set_position(Math.round(m.x + (m.width - nat) / 2), Math.round(m.y + m.height - h - 56));
        this._indicador.push(aviso);
        for (const a of this._indicador) {
            Main.layoutManager.uiGroup.set_child_above_sibling(a, null);
            a.opacity = 0;
            a.ease({opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    _ocultarIndicadorTemporal(ocultar) {
        for (const a of this._indicador) a.visible = !ocultar;
    }

    _quitarIndicador() {
        for (const a of this._indicador) a.destroy();
        this._indicador = [];
    }
}
