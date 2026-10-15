// Jarvis Overlay — «isla holográfica» estilo Dynamic Island (GNOME Shell 50, ESM, Wayland).
// Píldora negra arriba al centro (bajo el panel) con un orbe holográfico cian; se expande al hablar.
// Datos: bus-v1 (Unix socket NDJSON, contrato app-v1 §v1.5) con fallback D-Bus local.jarvis.Overlay.
// v1.8: durante una reunión, píldora pequeña «● Reunión · mm:ss» (sin timeline: solo un reloj de 1 Hz); un consejo de
// prioridad 1 la expande ~6 s y las respuestas silenciosas se leen en la isla.
// v1.9: atención inmediata — píldora ámbar persistente «Necesito tu aprobación: …» (sin timeline; solo un temporizador hasta la
// caducidad de la solicitud) hasta que se resuelve; clic → enfoca la ventana de Jarvis (o abre la app si no está abierta).
// v1.10 C: widget de escritorio persistente (vista-widget.js + widget.js): orbe, estado, fecha y hora, último intercambio,
// aprobaciones, progreso de estudio/flujo/reunión y botones (escucha.ptt, reunión, abrir app); plegable y arrastrable.
// v1.12: tareas en segundo plano — la isla no muestra nada durante la tarea; al terminar bien, destello «Tarea lista» (no en
// reunión). El widget muestra la tarea en curso y un aviso al terminar; clic → la app en el panel de tareas (pedido_panel).
// v1.16: pantalla flotante — la ventana `jarvis-holo` de la app (Tauri) se pone siempre encima (`make_above`) y en todos los
// escritorios (`stick`), y su posición se recuerda (Wayland no deja hacerlo a la app). Ver holo.js.
// v1.17 B: control del escritorio — el backend manda `escritorio.orden` por el bus y la extensión (que vive en el compositor) lista,
// enfoca, mueve, minimiza, maximiza y cierra ventanas, teclea, hace atajos, clics y desplaza, y captura; responde `escritorio.resultado`.
// Solo acepta órdenes del socket local con el mismo uid; nunca teclea con la pantalla bloqueada ni en diálogos de contraseña; borde
// cian y aviso mientras controla; Esc cancela (cmd `pc.cancelar`). Al conectar: cmd `escritorio.registrar`. Ver control.js y escritorio.js.
// v1.19: escucha continua de lo que suena — mientras `escucha.estado` diga `escuchando`, la isla en reposo es la píldora «● Escuchando ·
// <app>» (sin timeline ni temporizadores; se ve aunque «auto-mostrar» esté apagado: es el indicador de que Jarvis oye). El widget tiene
// la línea y el botón alternable «Escucha» (`escucha.continua`). La extensión solo se suscribe a `escucha.estado`.
// Privacidad: los textos del usuario solo se pintan; nunca se escriben en el log.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import Pango from 'gi://Pango';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import {ModeloIsla, interpretar, colaTexto, rmsAhora, DURACION, TIPOS_CONSEJO, mmss} from './isla.js';
import {Orbe} from './orbe.js';
import {VistaWidget} from './vista-widget.js';
import {esHolo, posicionValida, posicionInicial} from './holo.js';
import {ControlEscritorio} from './control.js';
import {AjustesSeguros} from './ajustes.js';

const DBUS_XML = `<node><interface name="local.jarvis.Overlay">
  <method name="SetEstado"><arg type="s" direction="in" name="estado"/></method>
  <method name="SetRms"><arg type="d" direction="in" name="rms"/></method>
  <method name="Mostrar"><arg type="b" direction="in" name="visible"/></method>
  <method name="Alternar"/>
  <property name="Estado" type="s" access="read"/>
  <property name="FuenteActiva" type="s" access="read"/>
  <property name="Diagnostico" type="s" access="read"/>
</interface></node>`;

// Geometría (px lógicos)
const ALTO_COMPACTA = 44, ALTO_DOBLE = 60, ANCHO_DOBLE = 420, ANCHO_EXPANDIDA = 500, ALTO_MAX = 156;
const ALTO_MINI = 30, PUNTO = 8, PAD_MINI = 12;   // v1.8: píldora de la reunión
const ALTO_ATENCION = 34, ANCHO_ATENCION = 560;      // v1.9: píldora de atención
const ORBE_PEQ = 30, ORBE_GRANDE = 40, PAD_IZQ = 8, HUECO = 10, PAD_DER = 20, PAD_V = 12;
const MARGEN_PANEL = 6, HOLGURA = 14;   // borde (2 px) + redondeo de la medida de Pango
// Movimiento: «spring» = EASE_OUT_BACK (rebote leve) para crecer; contracción sin rebote
const T_MORPH = 320, T_SALIDA = 260;

const APP_JARVIS = ['ui-tauri', 'local.jarvis.app', 'jarvis'];

export default class JarvisOverlay extends Extension {
    enable() {
        // GSettings a través de AjustesSeguros: con un esquema desfasado (Wayland no recarga la extensión sin cerrar sesión) una clave
        // que falte da su valor por defecto en vez de tumbar enable() (14/10: `widget-plegado`). Ver ajustes.js.
        let s = null;
        try { s = this.getSettings(); } catch (e) { console.warn(`[jarvis-overlay] sin esquema GSettings (${e.message}): valores por defecto`); }
        this._s = new AjustesSeguros(s);
        this._modelo = new ModeloIsla();
        this._cola = []; this._nivel = 0; this._nivelObj = 0; this._tPrev = 0; this._tUltEnv = 0;
        this._fuente = 'ninguna'; this._mostrada = false; this._vista = null;
        this._st = St.Settings.get();
        this._construir();
        this._widget = new VistaWidget(this);   // v1.10 C
        this._conectarAtajo();
        this._exportarDbus();
        this._backoff = 250; this._conectarBus(); this._vigilarSocket();
        this._sigs = [this._s.connect('changed::atajo', () => this._conectarAtajo()),
            this._s.connect('changed::forzar-atajo', () => this._conectarAtajo()),
            this._s.connect('changed::socket-ruta', () => { this._vigilarSocket(); this._reconectar(0); })];
        this._monSig = Main.layoutManager.connect('monitors-changed', () => this._recolocar());
        this._focoSig = global.display.connect('notify::focus-window', () => this._actualizarVisibilidad());
        this._animSig = this._st.connect('notify::enable-animations', () => this._sincronizarAnimacion());
        this._iniciarHolo();   // v1.16
        try { this._control = new ControlEscritorio(this); } catch (e) { this._control = null; console.warn(`[jarvis-overlay] control: no disponible (${e.name})`); }   // v1.17 B
    }

    disable() {
        this._sigs?.forEach(id => this._s.disconnect(id)); this._sigs = null;
        if (this._monSig) Main.layoutManager.disconnect(this._monSig); this._monSig = 0;
        if (this._focoSig) global.display.disconnect(this._focoSig); this._focoSig = 0;
        if (this._animSig) this._st.disconnect(this._animSig); this._animSig = 0;
        this._pararHolo();
        this._control?.destroy(); this._control = null;   // v1.17 B
        if (this._atajoActivo) Main.wm.removeKeybinding('atajo'); this._atajoActivo = false;
        for (const k of ['_tSalida', '_tReco', '_tReloj', '_tCaduca']) if (this[k]) { GLib.source_remove(this[k]); this[k] = 0; }
        this._monitor?.cancel(); this._monitor = null;
        this._cerrarBus();
        if (this._dbus) { this._dbus.unexport(); this._dbus = null; }
        if (this._nombreId) { Gio.bus_unown_name(this._nombreId); this._nombreId = 0; }
        this._tl?.stop(); this._tl = null;
        this._widget?.destroy(); this._widget = null;
        this._isla?.destroy(); this._orbeObj = null; this._isla = null;
        this._modelo = null; this._cola = null; this._s = null; this._st = null;
    }

    // ================= UI =================
    _construir() {
        this._isla = new St.Widget({name: 'jarvis-isla', style_class: 'jarvis-isla', reactive: true, track_hover: true,
            can_focus: false, visible: false, opacity: 0, layout_manager: new Clutter.BinLayout()});
        this._isla.set_pivot_point(0.5, 0);
        // el recorte va en la fila (no en la isla): así la sombra/brillo no se corta en las esquinas
        const fila = new St.BoxLayout({style_class: 'jarvis-isla-fila', x_expand: true, y_expand: true,
            y_align: Clutter.ActorAlign.FILL, clip_to_allocation: true});
        this._orbeObj = new Orbe(ORBE_PEQ);
        this._orbe = this._orbeObj.actor;
        // v1.8: punto rojo de «grabando» de la píldora de la reunión (estático: no consume)
        this._punto = new St.Widget({style_class: 'jarvis-isla-punto', width: PUNTO, height: PUNTO, visible: false,
            y_align: Clutter.ActorAlign.CENTER});
        const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
            y_expand: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'jarvis-isla-col'});
        this._etqEstado = new St.Label({style_class: 'jarvis-isla-estado', y_align: Clutter.ActorAlign.CENTER});
        this._etqTexto = new St.Label({style_class: 'jarvis-isla-texto', visible: false});
        for (const l of [this._etqEstado, this._etqTexto]) l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        col.add_child(this._etqEstado); col.add_child(this._etqTexto);
        fila.add_child(this._punto); fila.add_child(this._orbe); fila.add_child(col);
        this._isla.add_child(fila);

        // clic (ratón o toque) → abrir la app. GNOME 50 ya no tiene Clutter.ClickAction.
        this._isla.connect('button-press-event', () => { this._pulsada = true; return Clutter.EVENT_STOP; });
        this._isla.connect('button-release-event', (_a, e) => {
            const ok = this._pulsada && e.get_button() === Clutter.BUTTON_PRIMARY; this._pulsada = false;
            if (ok) this._abrirApp();
            return Clutter.EVENT_STOP;
        });
        this._isla.connect('touch-event', (_a, e) => {
            if (e.type() === Clutter.EventType.TOUCH_END) this._abrirApp();
            return Clutter.EVENT_STOP;
        });
        this._isla.connect('leave-event', () => { this._pulsada = false; return Clutter.EVENT_PROPAGATE; });
        this._isla.connect('notify::hover', () => {
            if (!this._mostrada) return;
            const s = this._isla.hover ? 1.03 : 1;
            this._isla.ease({scale_x: s, scale_y: s, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        });

        Main.layoutManager.uiGroup.add_child(this._isla);   // sobre window_group: encima de cualquier ventana
    }

    _monitorPrincipal() { return Main.layoutManager.primaryMonitor; }

    _yIsla() {
        const m = this._monitorPrincipal();
        const panel = Main.panel?.visible ? Main.panel.height : 0;
        return m.y + panel + MARGEN_PANEL;
    }

    // Qué se ve según la fase: {vista, estado, texto, ambar}
    _contenido() {
        const md = this._modelo, tr = md.transcripcion, resp = md.respuesta;
        switch (md.fase) {
        case 'escuchando':
            return tr ? {vista: 'doble', estado: 'TE ESCUCHO', texto: `«${tr}»`} : {vista: 'compacta', estado: 'Te escucho…'};
        case 'pensando':
            // v1.8: en reunión la respuesta no se habla; llega como texto mientras «piensa»
            if (resp && md.reunion) return {vista: 'expandida', estado: 'JARVIS · EN SILENCIO', texto: colaTexto(resp)};
            return tr ? {vista: 'doble', estado: 'PENSANDO…', texto: `«${tr}»`} : {vista: 'compacta', estado: 'Pensando…'};
        case 'hablando':
            if (resp) return {vista: 'expandida', estado: 'JARVIS', texto: colaTexto(resp)};
            return tr ? {vista: 'doble', estado: 'RESPONDIENDO…', texto: `«${tr}»`} : {vista: 'compacta', estado: 'Respondiendo…'};
        case 'fin':
            if (md.vacio && !resp) return {vista: 'compacta', estado: 'No te escuché'};
            if (resp) return {vista: 'expandida', estado: md.reunion ? 'JARVIS · EN SILENCIO' : 'JARVIS', texto: colaTexto(resp)};
            return tr ? {vista: 'doble', estado: 'JARVIS', texto: `«${tr}»`} : {vista: 'compacta', estado: 'Listo'};
        case 'rechazado':
            return {vista: 'compacta', estado: 'No reconocí tu voz', ambar: true};
        case 'aviso':
            return {vista: 'compacta', estado: 'Jarvis en espera'};
        // v1.12 — una tarea en segundo plano terminó bien
        case 'tarea':
            return {vista: 'compacta', estado: 'Tarea lista'};
        // v1.8 — reunión
        case 'reunion':
            return {vista: 'mini', estado: this._textoReunion()};
        case 'consejo': {
            const c = md.consejo || {};
            return {vista: 'expandida', estado: `CONSEJO · ${TIPOS_CONSEJO[c.clase] || 'PREGUNTA'}`, texto: colaTexto(c.texto || ''),
                ambar: c.clase === 'riesgo' || c.clase === 'compromiso'};
        }
        case 'acta': {
            const a = md.actaFin || {};
            return {vista: 'compacta', estado: a.acta ? `Acta guardada${a.duracion != null ? ` · ${mmss(a.duracion)}` : ''}` : 'Reunión terminada'};
        }
        // v1.9 — una solicitud espera al usuario
        case 'atencion':
            return {vista: 'mini', estado: md.textoAtencion, ambar: true};
        // v1.19 — la escucha continua está oyendo lo que suena
        case 'escucha':
            return {vista: 'mini', estado: md.textoEscucha, escucha: true};
        }
        return null;
    }

    _textoReunion() {
        const md = this._modelo;
        if (md.reunion && !md.reunion.inicioTs) md.reunion.inicioTs = GLib.get_real_time() / 1e6;
        return `Reunión · ${mmss(md.segundosReunion(GLib.get_real_time() / 1e6))}`;
    }

    // Reloj de 1 Hz de la píldora: solo existe con la píldora visible (cambia el texto sin animar)
    _sincronizarReloj() {
        const quiere = this._mostrada && this._modelo?.fase === 'reunion';
        if (quiere && !this._tReloj) {
            this._tReloj = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                if (!this._modelo || this._modelo.fase !== 'reunion' || !this._mostrada) { this._tReloj = 0; return GLib.SOURCE_REMOVE; }
                const t = this._textoReunion(), largo = this._etqEstado.text.length;
                this._etqEstado.text = t;
                if (t.length !== largo) this._render(false);   // 59:59 → 1:00:00: vuelve a medir
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!quiere && this._tReloj) { GLib.source_remove(this._tReloj); this._tReloj = 0; }
    }

    _ponerTexto(l, t) {
        if (l.text === t) return;
        l.remove_transition('opacity');
        l.opacity = 0; l.text = t;
        l.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    // Calcula el tamaño objetivo midiendo los textos ya puestos
    _medir(c) {
        const m = this._monitorPrincipal(), maxW = Math.max(240, m.width - 32);
        const orbe = c.vista === 'expandida' ? ORBE_GRANDE : ORBE_PEQ;
        if (c.vista === 'mini') {
            const [, nat] = this._etqEstado.get_preferred_width(-1);
            const tope = c.ambar ? Math.min(maxW, ANCHO_ATENCION) : maxW;   // v1.9: el título largo se recorta con «…»
            return {w: Math.min(tope, Math.ceil(PAD_MINI + PUNTO + HUECO + nat + PAD_MINI + HOLGURA)), h: c.ambar ? ALTO_ATENCION : ALTO_MINI, orbe};
        }
        const fijo = PAD_IZQ + orbe + HUECO + PAD_DER;
        if (c.vista === 'compacta') {
            const [, nat] = this._etqEstado.get_preferred_width(-1);
            return {w: Math.min(maxW, Math.max(150, Math.ceil(fijo + nat + HOLGURA))), h: ALTO_COMPACTA, orbe};
        }
        if (c.vista === 'doble') {
            const [, nat] = this._etqTexto.get_preferred_width(-1);
            return {w: Math.min(maxW, Math.max(240, Math.min(ANCHO_DOBLE, Math.ceil(fijo + nat + HOLGURA)))), h: ALTO_DOBLE, orbe};
        }
        const w = Math.min(maxW, ANCHO_EXPANDIDA);
        const [, hEst] = this._etqEstado.get_preferred_height(w - fijo);
        const [, hTxt] = this._etqTexto.get_preferred_height(w - fijo);
        return {w, h: Math.min(ALTO_MAX, Math.max(ALTO_DOBLE, Math.ceil(2 * PAD_V + hEst + hTxt + 2))), orbe};
    }

    _render(animar = true) {
        const c = this._contenido();
        if (!c || !this._mostrada) return;
        const exp = c.vista === 'expandida', mini = c.vista === 'mini';
        this._isla.style_class = 'jarvis-isla' + (c.ambar ? ' ambar' : '') + (c.escucha ? ' escucha' : '') + (exp ? ' expandida' : '') + (mini ? ' mini' : '');
        this._etqEstado.style_class = 'jarvis-isla-estado' + (c.vista === 'compacta' ? '' : mini ? ' mini' : ' pequena');
        this._punto.visible = mini; this._orbe.visible = !mini;
        this._ponerTexto(this._etqEstado, c.estado);
        const ct = this._etqTexto.clutter_text;
        ct.line_wrap = exp; ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        ct.ellipsize = exp ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
        this._etqTexto.visible = !!c.texto;
        if (c.texto) this._ponerTexto(this._etqTexto, c.texto);
        // con «reducir animaciones», los cambios de tamaño son instantáneos
        if (!this._st.enable_animations) animar = false;

        const g = this._medir(c), m = this._monitorPrincipal();
        const x = Math.round(m.x + (m.width - g.w) / 2), y = this._yIsla();
        const crece = g.w > this._isla.width + 1 || g.h > this._isla.height + 1;
        const d = animar ? T_MORPH : 0;
        const modo = crece ? Clutter.AnimationMode.EASE_OUT_BACK : Clutter.AnimationMode.EASE_OUT_CUBIC;
        this._isla.ease({x, y, width: g.w, height: g.h, duration: d, mode: modo});
        if (!mini) this._orbe.ease({width: g.orbe, height: g.orbe, duration: d, mode: modo});
        this._vista = c.vista;
        this._orbeObj.ambar = !!c.ambar;
        this._sincronizarAnimacion(); this._sincronizarReloj();
    }

    _recolocar() { if (this._mostrada) this._render(false); }

    _esJarvis(w) {
        if (!w) return false;
        if (this._esHoloW(w)) return false;   // v1.16: la pantalla flotante no es «la app» (ni para enfocarla ni para ocultar la isla)
        const ids = [w.get_wm_class(), w.get_wm_class_instance(), w.get_gtk_application_id(), w.get_sandboxed_app_id?.()]
            .filter(Boolean).map(s => s.toLowerCase());
        return ids.some(i => APP_JARVIS.includes(i)) || w.get_title() === 'Jarvis';
    }

    // ---------------- v1.16: pantalla flotante (jarvis-holo) ----------------
    _esHoloW(w) {
        try { return esHolo({titulo: w.get_title(), wmClass: w.get_wm_class(), instancia: w.get_wm_class_instance()}); } catch { return false; }
    }
    _iniciarHolo() {
        this._holoVistas = new Map();   // MetaWindow → [señales]
        this._holoColocadas = new WeakSet();   // ya colocadas (una vez por ventana mapeada)
        this._holoRuta = GLib.build_filenamev([GLib.get_user_config_dir(), 'jarvis-ui', 'holo-pos.json']);
        this._holoSig = global.display.connect('window-created', (_d, w) => this._vigilarHolo(w));
        for (const a of global.get_window_actors()) this._vigilarHolo(a.meta_window);
    }
    _pararHolo() {
        if (this._holoSig) global.display.disconnect(this._holoSig); this._holoSig = 0;
        for (const [w, sigs] of this._holoVistas || []) sigs.forEach(id => { try { w.disconnect(id); } catch {} });
        this._holoVistas = null;
        if (this._tHoloPos) { GLib.source_remove(this._tHoloPos); this._tHoloPos = 0; }
    }
    // El título puede llegar después de crearse la ventana: se vigila `notify::title` hasta reconocerla.
    _vigilarHolo(w) {
        if (!w || this._holoVistas?.has(w)) return;
        const sigs = [];
        this._holoVistas.set(w, sigs);
        // en un idle: recién creada aún no está en la pila de mutter (make_above daría «stack_position >= 0» en el log)
        const probar = () => { if (this._esHoloW(w)) GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { if (this._holoVistas?.has(w)) this._aplicarHolo(w); return GLib.SOURCE_REMOVE; }); };
        sigs.push(w.connect('notify::title', probar));
        sigs.push(w.connect('shown', probar));
        sigs.push(w.connect('position-changed', () => { if (this._esHoloW(w)) this._guardarPosHolo(w); }));
        sigs.push(w.connect('unmanaged', () => { this._holoVistas?.delete(w); }));
        probar();
    }
    _aplicarHolo(w) {
        if (!w.is_above()) w.make_above();
        if (!w.is_on_all_workspaces()) w.stick();
        if (this._holoColocadas.has(w)) return;
        this._holoColocadas.add(w);
        const wa = w.get_work_area_current_monitor(), f = w.get_frame_rect();
        const r = {width: f.width > 40 ? f.width : 420, height: f.height > 40 ? f.height : 540};   // aún sin tamaño: el de la app
        const area = {x: wa.x, y: wa.y, w: wa.width, h: wa.height};
        let pos = null;
        try { const [ok, b] = GLib.file_get_contents(this._holoRuta); if (ok) pos = posicionValida(new TextDecoder().decode(b), area, {w: r.width, h: r.height}); } catch {}
        pos = pos || posicionInicial(area, {w: r.width, h: r.height});
        w.move_frame(true, pos.x, pos.y);
        console.log(`[jarvis-overlay] holo: siempre encima + en todos los escritorios (above=${w.is_above()} stick=${w.is_on_all_workspaces()}) en ${pos.x},${pos.y}`);
    }
    _guardarPosHolo(w) {
        if (this._tHoloPos) GLib.source_remove(this._tHoloPos);
        this._tHoloPos = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
            this._tHoloPos = 0;
            try {
                const r = w.get_frame_rect();
                GLib.mkdir_with_parents(GLib.path_get_dirname(this._holoRuta), 0o700);
                GLib.file_set_contents(this._holoRuta, JSON.stringify({x: r.x, y: r.y}));
            } catch (e) { console.log(`[jarvis-overlay] holo: no pude guardar la posición: ${e.message}`); }
            return GLib.SOURCE_REMOVE;
        });
    }

    _appEnfocada() { return this._esJarvis(global.display.focus_window); }

    // v1.9: ventana de la app Jarvis ya abierta (para enfocarla en vez de lanzar otra instancia)
    _ventanaJarvis() {
        for (const a of global.get_window_actors()) if (this._esJarvis(a.meta_window)) return a.meta_window;
        return null;
    }

    _actualizarVisibilidad(animar = true) {
        if (!this._isla) return;
        this._widget?.refrescar();   // v1.10: el widget lee las aprobaciones y la reunión del mismo modelo
        // v1.9: la píldora de atención se muestra siempre (es una petición del usuario pendiente), aunque auto-mostrar esté apagado;
        // v1.19: la de la escucha también (es el indicador de que Jarvis oye lo que suena)
        const quiere = this._modelo.fase !== 'oculta' && (this._s.get_boolean('auto-mostrar') || ['aviso', 'atencion', 'escucha'].includes(this._modelo.fase));
        const puede = !Main.sessionMode.isLocked && !this._appEnfocada();
        if (quiere && puede) this._mostrarIsla(animar);
        else this._ocultarIsla(animar && puede);
    }

    _mostrarIsla(animar) {
        if (!this._mostrada) {
            this._mostrada = true;
            const m = this._monitorPrincipal(), y = this._yIsla();
            this._isla.remove_all_transitions();
            Main.layoutManager.uiGroup.set_child_above_sibling(this._isla, null);
            // nace como una gota pequeña y se estira (morph)
            this._isla.set_position(Math.round(m.x + (m.width - 84) / 2), y);
            this._isla.set_size(84, 34);
            this._isla.set_scale(0.9, 0.9); this._isla.opacity = 0;
            this._isla.show();
            this._isla.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: animar ? 220 : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            this._sincronizarAnimacion();
        }
        this._render(animar);
    }

    _ocultarIsla(animar) {
        if (!this._mostrada) return;
        this._mostrada = false; this._vista = null;
        const m = this._monitorPrincipal(), w = 96;
        this._isla.remove_all_transitions();
        const fin = () => {
            if (this._mostrada || !this._isla) return;
            this._isla.hide();
            this._sincronizarAnimacion(); this._sincronizarReloj();
        };
        if (!animar) { this._isla.opacity = 0; fin(); return; }
        this._isla.ease({x: Math.round(m.x + (m.width - w) / 2), width: w, height: 32, opacity: 0, scale_x: 0.92, scale_y: 0.92,
            duration: T_SALIDA, mode: Clutter.AnimationMode.EASE_IN_CUBIC, onStopped: fin});
    }

    // Timeline sincronizado con el reloj de cuadros del compositor; solo existe con la isla visible
    _sincronizarAnimacion() {
        // v1.8: la píldora de la reunión y el «acta guardada» no animan el orbe (consumo bajo durante horas)
        const activa = this._mostrada && this._st.enable_animations && !['reunion', 'acta', 'atencion', 'tarea', 'escucha'].includes(this._modelo?.fase);
        if (activa && !this._tl) {
            this._tPrev = GLib.get_monotonic_time();
            this._tl = new Clutter.Timeline({actor: this._orbe, duration: 1000, repeat_count: -1});
            this._tl.connect('new-frame', () => this._cuadro());
            this._tl.start();
        } else if (!activa && this._tl) {
            this._tl.stop(); this._tl = null;
            this._nivel = 0; this._cola.length = 0;
            this._orbeObj.reposo();
        }
    }

    _cuadro() {
        const ahora = GLib.get_monotonic_time();
        const dt = Math.min(0.1, Math.max(0, (ahora - this._tPrev) / 1e6)); this._tPrev = ahora;
        const fase = this._modelo.fase;
        const r = rmsAhora(this._cola, ahora);
        if (r !== null) { this._nivelObj = r; this._tUltEnv = ahora; }
        if (ahora - this._tUltEnv > 250000 || (fase !== 'hablando' && fase !== 'fin')) this._nivelObj = 0;
        // ataque rápido (~30 ms) / caída suave (~150 ms), independiente de los Hz del monitor
        const tau = this._nivelObj > this._nivel ? 0.03 : 0.15;
        this._nivel += (this._nivelObj - this._nivel) * (1 - Math.exp(-dt / tau));
        this._orbeObj.cuadro(fase, this._nivel, dt);
    }

    // ================= Lógica =================
    _aplicar(ev) {
        if (!ev || !this._modelo) return;
        if (ev.tipo === 'envelope') {
            if (!this._tl) return;   // oculta o sin animaciones: se descarta (no se acumula nada)
            for (const f of ev.frames) this._cola.push(f);
            if (this._cola.length > 200) this._cola.splice(0, this._cola.length - 200);
            return;
        }
        if (ev.tipo === 'hola-error') { this._cerrarBus(); this._fuente = 'dbus'; this._reconectar(); return; }
        if (ev.tipo === 'hola' || (ev.inicial && ev.tipo !== 'reunion' && ev.tipo !== 'escucha')) {   // foto inicial: no abre la isla (v1.8 reunión y v1.19 escucha sí)
            this._backoff = 250;
            // v1.8: pide el estado de la reunión para recuperar una en curso (un backend antiguo responde con error: se ignora)
            if (ev.tipo === 'hola' || ev.tipo === 'estado') {
                this._enviar({v: 1, tipo: 'cmd', nombre: 'reunion.estado', id: 'isla-reunion-1', datos: {}});
                this._widget?.pedirTareas();   // v1.12: tareas que ya estaban en marcha
            }
            return;
        }
        const antes = this._modelo.fase;
        if (ev.tipo === 'atencion') ev.ahoraS = GLib.get_real_time() / 1e6;
        const nueva = ev.tipo === 'atencion' && !this._modelo.atencion.has(ev.ref), nAntes = this._modelo.atencion.size;
        const cambio = this._modelo.aplicar(ev);
        if (ev.tipo.startsWith('atencion') || this._modelo.atencion.size !== nAntes) this._programarCaducidad();
        if (nueva) this._traerJarvis();
        if (!cambio) return;
        // un consejo nuevo reinicia sus 6 s aunque ya estuviera expandida con otro
        if (this._modelo.fase !== antes || ev.tipo === 'consejo') this._programarSalida();
        this._actualizarVisibilidad();
    }

    _programarSalida() {
        if (this._tSalida) { GLib.source_remove(this._tSalida); this._tSalida = 0; }
        const f = this._modelo.fase;
        let ms = 0;
        const fin = this._s.get_int('ocultar-tras-ms') || DURACION.fin;
        // v1.8: en reunión la respuesta (silenciosa, solo texto) se queda más para poder leerla
        if (f === 'fin') ms = this._modelo.vacio ? DURACION.finVacio : (this._modelo.reunion ? Math.max(fin, DURACION.finReunion) : fin);
        else if (f === 'rechazado') ms = DURACION.rechazado;
        else if (f === 'aviso') ms = DURACION.aviso;
        else if (f === 'consejo') ms = DURACION.consejo;
        else if (f === 'acta') ms = DURACION.acta;
        else if (f === 'tarea') ms = DURACION.tarea;   // v1.12
        if (!ms) return;
        this._tSalida = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._tSalida = 0;
            this._modelo.descansar();
            if (this._modelo.fase === 'tarea') this._programarSalida();   // v1.12: destello aplazado tras el turno
            this._actualizarVisibilidad();
            return GLib.SOURCE_REMOVE;
        });
    }

    // v1.9: una solicitud nueva espera al usuario → si la app está abierta pero minimizada o detrás, la activa el shell (en Wayland
    // la app no puede quitarse el minimizado ni tomar el foco por sí misma; su request_user_attention solo deja un aviso)
    _traerJarvis() {
        if (!this._s.get_boolean('atencion-al-frente') || Main.sessionMode.isLocked) return;
        const w = this._ventanaJarvis();
        if (!w || (global.display.focus_window === w && !w.minimized)) return;
        Main.activateWindow(w);
    }

    // v1.9: un único temporizador hasta la próxima caducidad de una solicitud pendiente
    _programarCaducidad() {
        if (this._tCaduca) { GLib.source_remove(this._tCaduca); this._tCaduca = 0; }
        const ts = this._modelo?.proximaCaducidad;
        if (ts === null || ts === undefined) return;
        const ms = Math.max(200, Math.ceil((ts - GLib.get_real_time() / 1e6) * 1000) + 50);
        this._tCaduca = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.min(ms, 2 ** 31 - 1), () => {
            this._tCaduca = 0;
            if (this._modelo?.caducar(GLib.get_real_time() / 1e6)) this._actualizarVisibilidad();
            this._programarCaducidad();
            return GLib.SOURCE_REMOVE;
        });
    }

    _alternar() {
        if (this._mostrada) {
            if (this._tSalida) { GLib.source_remove(this._tSalida); this._tSalida = 0; }
            this._modelo.fase = 'oculta'; this._modelo.reiniciar();
        } else if (this._modelo.fase === 'oculta' && this._modelo.reunion) {
            this._modelo.fase = 'reunion';   // v1.8: el atajo vuelve a mostrar la píldora de la reunión
        } else if (this._modelo.fase === 'oculta' && this._modelo.escuchando) {
            this._modelo.fase = 'escucha';   // v1.19: y la de la escucha
        } else if (this._modelo.fase === 'oculta') {
            this._modelo.fase = 'aviso'; this._programarSalida();
        }
        this._actualizarVisibilidad();
    }

    _abrirApp(panel = null) {
        // v1.12: pedir a la app que abra un panel (p. ej. «tareas») al arrancar o al ganar el foco: $XDG_RUNTIME_DIR/jarvis-ui/abrir-panel
        if (panel) this._pedirPanel(panel);
        // v1.9: si la app ya está abierta (p. ej. minimizada o detrás), se enfoca; el lanzador no abre una segunda instancia
        const w = this._ventanaJarvis();
        if (w) { Main.activateWindow(w); return; }
        let argv;
        const cmd = this._s.get_string('app-comando').trim();
        try {
            argv = cmd ? GLib.shell_parse_argv(cmd)[1]
                : [GLib.build_filenamev([GLib.get_home_dir(), 'jarvis-personal', 'wt-app', 'scripts', 'jarvis-app'])];
        } catch (e) { console.warn('[jarvis-overlay] app-comando inválido'); return; }
        Util.spawn(argv);
    }

    // v1.12: pedido de panel para la app (lo lee y borra `pedido_panel` en main.rs; caduca a los 30 s). No es el socket del bus.
    _pedirPanel(panel) {
        try {
            const dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'jarvis-ui']);
            GLib.mkdir_with_parents(dir, 0o700);
            GLib.file_set_contents(GLib.build_filenamev([dir, 'abrir-panel']), JSON.stringify({panel, ts: GLib.get_real_time() / 1e6}));
            this._ultimoPedido = panel;
        } catch (e) { console.warn('[jarvis-overlay] no se pudo pedir el panel a la app'); }
    }

    // ================= Atajo =================
    _conflictos(accels) {
        const norm = a => a.toLowerCase().replace(/\s/g, '');
        const objetivo = new Set(accels.map(norm)), hall = [];
        const revisar = (schema, key, etiqueta, path = null) => {
            try {
                const src = Gio.SettingsSchemaSource.get_default(); if (!src.lookup(schema, true)) return;
                const g = path ? new Gio.Settings({schema_id: schema, path}) : new Gio.Settings({schema_id: schema});
                const v = g.get_value(key).deepUnpack(); const arr = Array.isArray(v) ? v : [v];
                for (const a of arr) if (objetivo.has(norm(a))) hall.push(`${etiqueta} (${a})`);
            } catch (e) { /* esquema ausente */ }
        };
        for (const k of ['switch-input-source', 'switch-input-source-backward'])
            revisar('org.gnome.desktop.wm.keybindings', k, `wm.keybindings ${k}`);
        revisar('org.freedesktop.ibus.general.hotkey', 'triggers', 'IBus triggers');
        try {
            const mk = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.media-keys'});
            for (const p of mk.get_strv('custom-keybindings'))
                revisar('org.gnome.settings-daemon.plugins.media-keys.custom-keybinding', 'binding', `atajo personalizado ${p}`, p);
        } catch (e) {}
        return hall;
    }

    _conectarAtajo() {
        if (this._atajoActivo) { Main.wm.removeKeybinding('atajo'); this._atajoActivo = false; }
        // mutter lee la clave con la API de C, que no la comprueba: con un esquema que no la tenga, ni se intenta
        if (!this._s.tiene('atajo')) { console.warn("[jarvis-overlay] atajo NO registrado: el esquema cargado no tiene la clave 'atajo'"); return; }
        const accels = this._s.get_strv('atajo'); if (!accels.length) return;
        const c = this._conflictos(accels);
        if (c.length && !this._s.get_boolean('forzar-atajo')) {
            console.warn(`[jarvis-overlay] atajo ${accels} NO registrado: choca con ${c.join(', ')}. Cambia 'atajo' o activa 'forzar-atajo'.`);
            return;
        }
        Main.wm.addKeybinding('atajo', this._s.crudo, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.ALL, () => this._alternar());
        this._atajoActivo = true;
    }

    // ================= Bus-v1 (Unix socket NDJSON) =================
    _ruta() {
        const r = this._s.get_string('socket-ruta');
        return r || GLib.build_filenamev([GLib.get_user_runtime_dir(), 'jarvis', 'bus-v1.sock']);
    }

    // inotify sobre la ruta del socket: reconecta en cuanto el backend lo crea (sin sondear)
    _vigilarSocket() {
        this._monitor?.cancel(); this._monitor = null;
        try {
            this._monitor = Gio.File.new_for_path(this._ruta()).monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connect('changed', (_m, _f, _o, tipo) => {
                if (!this._conn && !this._conectando && tipo === Gio.FileMonitorEvent.CREATED) {
                    this._backoff = 250; this._reconectar(150);
                }
            });
        } catch (e) { this._monitor = null; }
    }

    _conectarBus() {
        this._tReco = 0;
        if (this._conn || this._conectando) return;
        this._conectando = true;
        const cli = new Gio.SocketClient();   // sin «timeout»: también cortaría las lecturas en reposo
        const cancel = this._cancel = new Gio.Cancellable();
        cli.connect_async(Gio.UnixSocketAddress.new(this._ruta()), cancel, (c, res) => {
            this._conectando = false;
            if (cancel.is_cancelled()) return;
            try { this._conn = c.connect_finish(res); } catch (e) { this._fuente = 'dbus'; this._reconectar(); return; }
            // v1.17 B: las órdenes de escritorio solo valen si al otro lado del socket está un proceso de nuestro mismo usuario
            this._parConfiable = false;
            try {
                const par = this._conn.get_socket().get_credentials();
                this._parConfiable = par.get_unix_user() === new Gio.Credentials().get_unix_user();
            } catch (e) { /* sin SO_PEERCRED: no se aceptan órdenes */ }
            this._fuente = 'socket';   // el backoff se reinicia al recibir la respuesta a «hola»
            const hola = JSON.stringify({v: 1, tipo: 'cmd', nombre: 'hola', id: 'isla-hola-1', datos: {cliente: 'gnome-isla',
                version: '7', v_soportadas: [1], suscribir: ['estado.*', 'tts.*', 'turno.*', 'despertar.*', 'reunion.*',
                    // v1.9: atención inmediata y los eventos que la resuelven
                    'atencion.*', 'delegacion.*', 'archivos.*', 'sistema.*', 'estudio.*',
                    // v1.10: progreso de los flujos de trabajo para el widget
                    'flujo.*',
                    // v1.12: tareas en segundo plano (fila del widget y destello «Tarea lista» de la isla)
                    'tarea.*',
                    // v1.14: comando peligroso del ejecutor (caducidad de la píldora de aprobación)
                    'ejecutor.solicitud',
                    // v1.15: manos libres permanente (línea «Te escucho siempre» del widget)
                    'conversacion.*',
                    // v1.19: escucha continua (píldora «Escuchando» y botón del widget); solo el estado, no las tarjetas
                    'escucha.estado',
                    // v1.17 B: control del escritorio (el backend manda las órdenes solo a esta conexión)
                    'escritorio.orden']}}) + '\n';
            this._conn.get_output_stream().write_bytes_async(new GLib.Bytes(new TextEncoder().encode(hola)), GLib.PRIORITY_DEFAULT, cancel,
                (o, r) => { try { o.write_bytes_finish(r); } catch (e) { /* lo detecta la lectura */ } });
            this._in = new Gio.DataInputStream({base_stream: this._conn.get_input_stream()});
            this._leer(cancel);
        });
    }

    // v1.12: cola de escritura — un GOutputStream no admite dos escrituras asíncronas a la vez (la segunda falla con «operación
    // pendiente»), y al conectar se mandan seguidos reunion.estado y tarea.listar
    _enviar(obj) {
        if (!this._conn || !this._cancel) return;
        (this._colaEnvio ??= []).push(JSON.stringify(obj) + '\n');
        if (!this._escribiendo) this._escribirSiguiente(this._conn, this._cancel);
    }
    _escribirSiguiente(conn, cancel) {
        const linea = this._colaEnvio?.shift();
        if (linea === undefined || conn !== this._conn || cancel.is_cancelled()) { this._escribiendo = false; return; }
        this._escribiendo = true;
        conn.get_output_stream().write_bytes_async(new GLib.Bytes(new TextEncoder().encode(linea)), GLib.PRIORITY_DEFAULT, cancel,
            (o, r) => { try { o.write_bytes_finish(r); } catch (e) { /* lo detecta la lectura */ } this._escribirSiguiente(conn, cancel); });
    }

    _leer(cancel) {
        if (!this._in || cancel.is_cancelled()) return;
        this._in.read_line_async(GLib.PRIORITY_DEFAULT, cancel, (s, res) => {
            if (cancel.is_cancelled()) return;
            let linea;
            try { [linea] = s.read_line_finish_utf8(res); } catch (e) { linea = null; }
            if (linea === null) { this._perdida(); return; }
            if (linea.length <= 65536) {
                let obj = null;
                try { obj = JSON.parse(linea); } catch (e) { /* línea inválida: se ignora */ }
                // v1.17 B: al aceptar el `hola`, la extensión se registra como la que controla el escritorio
                if (obj && obj.tipo === 'resp' && obj.nombre === 'hola' && this._parConfiable) this._control?.registrar(this.metadata?.version ?? 7);
                // v1.17 B: órdenes de escritorio — solo eventos de este socket con el par de nuestro uid; nunca van a la isla ni al widget
                if (obj && obj.tipo === 'evento' && typeof obj.nombre === 'string' && obj.nombre.startsWith('escritorio.')) {
                    try { this._escritorio(obj); } catch (e) { console.warn(`[jarvis-overlay] control: ${e.name}`); }
                    obj = null;
                }
                if (obj) {   // (sin el mensaje del error en el log: podría llevar textos del usuario)
                    const ev = interpretar(obj);
                    try { this._aplicar(ev); } catch (e) { console.warn(`[jarvis-overlay] isla: ${e.name} ${e.stack?.split('\n')[0] ?? ''}`); }
                    try { this._widget?.mensaje(obj, ev); } catch (e) { console.warn(`[jarvis-overlay] widget: ${e.name} ${e.stack?.split('\n')[0] ?? ''}`); }
                }
            }
            this._leer(cancel);
        });
    }

    // v1.17 B
    _escritorio(obj) {
        if (!this._control) return;
        if (!this._parConfiable) { console.warn('[jarvis-overlay] control: orden de un par no confiable, descartada'); return; }
        const d = obj.datos && typeof obj.datos === 'object' ? obj.datos : {};
        if (obj.nombre === 'escritorio.orden') this._control.orden(d);
        else if (obj.nombre === 'escritorio.fin' || (obj.nombre === 'escritorio.estado' && d.activo === false)) this._control.fin();
    }

    _perdida() {
        this._cerrarBus(); this._fuente = 'dbus';
        this._widget?.desconectado();
        this._control?.fin();   // v1.17 B: sin backend no hay control
        // el backend cayó a mitad de un turno: cerrar la isla con normalidad
        if (this._modelo?.enTurno) this._aplicar({tipo: 'fin', resultado: 'error'});
        // sin backend no hay reunión que mostrar (al reconectar se pide reunion.estado)
        if (this._modelo?.reunion) this._aplicar({tipo: 'reunion', activa: false, id: null});
        // v1.19: sin backend nadie escucha (al reconectar el widget vuelve a pedir escucha.estado)
        if (this._modelo?.escucha) this._aplicar({tipo: 'escucha', continua: false, estado: 'apagada', app: '', motivo: null});
        // v1.9: las solicitudes pendientes viven en el backend: sin él no hay nada que aprobar
        if (this._modelo?.atencion.size) { this._modelo.atencion.clear(); this._modelo.caducas.clear(); if (this._modelo.fase === 'atencion') this._modelo.descansar(); this._programarCaducidad(); this._actualizarVisibilidad(); }
        this._reconectar();
    }

    _cerrarBus() {
        this._cancel?.cancel(); this._cancel = null; this._conectando = false;
        try { this._conn?.close(null); } catch (e) {}
        this._conn = null; this._in = null; this._colaEnvio = []; this._escribiendo = false;
    }

    _reconectar(ms) {
        if (!this._s) return;
        if (this._tReco) GLib.source_remove(this._tReco);
        if (ms === 0) this._cerrarBus();
        const t = ms ?? this._backoff;
        if (ms === undefined) this._backoff = Math.min(this._backoff * 2, 30000);   // 0,25 s … 30 s (+ inotify)
        this._tReco = GLib.timeout_add(GLib.PRIORITY_DEFAULT, t, () => { this._conectarBus(); return GLib.SOURCE_REMOVE; });
    }

    // ================= Fallback D-Bus (sesión): local.jarvis.Overlay =================
    _exportarDbus() {
        const self = this;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_XML, {
            SetEstado(e) {
                if (self._fuente !== 'socket') {
                    const ev = {tipo: 'estado', estado: e, motivo: e === 'escuchando' ? 'grabando' : undefined};
                    self._aplicar(ev); self._widget?.mensaje(null, ev);
                }
            },
            SetRms(r) {
                if (self._fuente !== 'socket') self._aplicar({tipo: 'envelope', frames: [{t: null, rms: Math.min(1, Math.max(0, r))}]});
            },
            Mostrar(v) { if (v !== self._mostrada) self._alternar(); },
            Alternar() { self._alternar(); },
            get Estado() { return self._modelo?.fase ?? 'oculta'; },
            get FuenteActiva() { return self._fuente; },
            // sin textos del usuario
            get Diagnostico() {
                return JSON.stringify({fase: self._modelo?.fase, visible: !!self._isla?.visible, mostrada: self._mostrada,
                    vista: self._vista, timeline: !!self._tl, temporizadores: ['_tSalida', '_tReco', '_tReloj', '_tCaduca'].filter(k => self[k]),
                    atencion: self._modelo?.atencion.size ?? 0, ambar: !!self._isla?.has_style_class_name?.('ambar'),
                    reunion: !!self._modelo?.reunion, reloj: !!self._tReloj, consejo: self._modelo?.fase === 'consejo',
                    tarea: self._modelo?.fase === 'tarea', pedidoPanel: self._ultimoPedido ?? null,   // v1.12
                    escucha: self._modelo?.escucha?.estado ?? null,   // v1.19 (sin títulos)
                    fuente: self._fuente, conectado: !!self._conn, animaciones: self._st?.enable_animations,
                    w: self._isla?.width, h: self._isla?.height,
                    widget: self._widget?.diagnostico() ?? null,   // v1.10 C
                    control: self._control?.diagnostico() ?? null, parConfiable: !!self._parConfiable});   // v1.17 B
            },
        });
        this._dbus.export(Gio.DBus.session, '/local/jarvis/Overlay');
        this._nombreId = Gio.bus_own_name(Gio.BusType.SESSION, 'local.jarvis.Overlay', Gio.BusNameOwnerFlags.NONE, null, null, null);
    }
}
