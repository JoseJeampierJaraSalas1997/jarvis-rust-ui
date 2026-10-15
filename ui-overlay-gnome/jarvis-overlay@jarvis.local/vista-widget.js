// Widget de escritorio de Jarvis (contrato app-v1 §v1.10 C) — la parte St/Clutter. La lógica pura está en widget.js.
// Tarjeta compacta (orbe, estado, fecha y hora, último intercambio, aprobaciones, progreso, botones) plegable a una burbuja,
// arrastrable (posición en gsettings), «siempre encima» o «solo en el escritorio», oculta con una app a pantalla completa.
// Consumo en reposo ≈ 0: el orbe solo tiene Clutter.Timeline con actividad (escuchando/pensando/hablando y animaciones activas);
// el único temporizador permanente es el reloj, que se despierta una vez por minuto, alineado al cambio de minuto (y solo con la
// tarjeta desplegada y visible). El cronómetro de la reunión (1 Hz) existe solo con reunión + tarjeta desplegada y visible.
// v1.13: en la fila de la tarea, quién trabaja (especialista o mesa) con un punto de su color.
// v1.12: fila de la tarea en segundo plano en curso (título · fase · cronómetro; el mismo temporizador de 1 Hz, solo con una tarea en
// curso y la tarjeta desplegada y visible) y aviso breve al terminar (✓ / ✕). Clic en cualquiera → la app en el panel de tareas.
// v1.19: línea «● Escuchando lo que suena · <app>» bajo la de manos libres, botón alternable «Escucha» (`escucha.continua`, solo si el
// backend la tiene) y, plegado, la burbuja con un aro violeta mientras escucha. Sin temporizadores nuevos.
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Orbe} from './orbe.js';
import {ModeloWidget, ETIQUETA_ESTADO, fechaHora, msHastaMinuto, colocar, anclarEsquina} from './widget.js';

const ANCHO = 300, BURBUJA = 60, ORBE = 44, UMBRAL_ARRASTRE = 5, MARGEN_TEXTO = 2 * 14;
const CLAVES = ['widget-mostrar', 'widget-modo', 'widget-ocultar-pantalla-completa', 'widget-opacidad', 'widget-x', 'widget-y', 'widget-plegado'];

const etiqueta = (clase, props = {}) => {
    const l = new St.Label({style_class: clase, ...props});
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
};

export class VistaWidget {
    /** @param ext la extensión: _s (AjustesSeguros: GSettings con defectos si el esquema está desfasado), _st (St.Settings), _modelo (ModeloIsla), _enviar(), _abrirApp(), _conn, _nivel */
    constructor(ext) {
        this._ext = ext; this._s = ext._s; this._st = ext._st;
        this.modelo = new ModeloWidget(ext._modelo);
        this._plegado = this._s.get_boolean('widget-plegado');
        this._construir();
        this._sigs = CLAVES.map(k => this._s.connect(`changed::${k}`, () => this._ajusteCambiado(k)));
        this._fsSig = global.display.connect('in-fullscreen-changed', () => this._visibilidad());
        this._monSig = Main.layoutManager.connect('monitors-changed', () => { this._reapilar(); this._colocar(); this._visibilidad(); });
        this._animSig = this._st.connect('notify::enable-animations', () => this._sincAnim());
        this._ponerEnCapa();
        this._aplicarOpacidad();
        this._render();
        this._visibilidad();
    }

    destroy() {
        this._sigs?.forEach(id => this._s.disconnect(id)); this._sigs = null;
        if (this._fsSig) global.display.disconnect(this._fsSig); this._fsSig = 0;
        if (this._monSig) Main.layoutManager.disconnect(this._monSig); this._monSig = 0;
        if (this._animSig) this._st.disconnect(this._animSig); this._animSig = 0;
        this._soltarCapa();
        for (const k of ['_tWReloj', '_tWCrono', '_tWVence']) if (this[k]) { GLib.source_remove(this[k]); this[k] = 0; }
        this._grab?.dismiss(); this._grab = null;
        this._tl?.stop(); this._tl = null;
        this.actor?.destroy(); this.actor = null; this._orbeObj = null;
        this.modelo = null; this._ext = null; this._s = null; this._st = null;
    }

    // ================= Construcción =================
    _construir() {
        this.actor = new St.Widget({name: 'jarvis-widget', reactive: true, can_focus: false, visible: false,
            layout_manager: new Clutter.BinLayout()});
        this._orbeObj = new Orbe(ORBE);
        this._orbe = this._orbeObj.actor;

        // --- tarjeta ---
        this._tarjeta = new St.BoxLayout({style_class: 'jarvis-widget', orientation: Clutter.Orientation.VERTICAL,
            width: ANCHO, reactive: true, track_hover: true});
        const cab = new St.BoxLayout({style_class: 'jarvis-widget-cab', x_expand: true});
        this._huecoOrbe = new St.Bin({style_class: 'jarvis-widget-hueco-orbe', width: ORBE, height: ORBE, y_align: Clutter.ActorAlign.CENTER});
        const colCab = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._etqEstado = etiqueta('jarvis-widget-estado');
        this._etqFecha = etiqueta('jarvis-widget-fecha');
        this._etqContinua = etiqueta('jarvis-widget-continua');   // v1.15: «● Te escucho siempre» / «En pausa: reunión»
        this._etqContinua.visible = false;
        this._etqEscucha = etiqueta('jarvis-widget-escucha');      // v1.19: «● Escuchando lo que suena · Spotify» / «Escucha en pausa: reunión»
        this._etqEscucha.visible = false;
        colCab.add_child(this._etqEstado); colCab.add_child(this._etqFecha); colCab.add_child(this._etqContinua); colCab.add_child(this._etqEscucha);
        this._btnPlegar = new St.Button({style_class: 'jarvis-widget-plegar', label: '–', y_align: Clutter.ActorAlign.START,
            accessible_name: 'Plegar el widget'});
        this._btnPlegar.connect('clicked', () => this._s.set_boolean('widget-plegado', true));
        // v1.19: interruptor de la escucha continua (alternable, como «Reunión» / «Terminar reunión»: `checked` lo expone como pulsado). En
        // la cabecera, junto a «–»: en la fila de abajo no cabe un cuarto botón cuando dice «Terminar reunión».
        this._btnEscucha = new St.Button({style_class: 'jarvis-widget-escucha-btn', y_align: Clutter.ActorAlign.START, visible: false,
            accessible_name: 'Escucha continua apagada: encenderla', child: new St.Icon({icon_name: 'audio-headphones-symbolic', icon_size: 14})});
        this._btnEscucha.connect('clicked', () => this._cmd(this.modelo.comandoEscucha()));
        cab.add_child(this._huecoOrbe); cab.add_child(colCab); cab.add_child(this._btnEscucha); cab.add_child(this._btnPlegar);
        this._tarjeta.add_child(cab);

        // último intercambio
        this._sep = new St.Widget({style_class: 'jarvis-widget-sep', x_expand: true});
        this._tarjeta.add_child(this._sep);
        const fila = (quien) => {
            const f = new St.BoxLayout({style_class: 'jarvis-widget-fila', x_expand: true});
            const q = new St.Label({style_class: 'jarvis-widget-quien', text: quien, y_align: Clutter.ActorAlign.START});
            const t = etiqueta('jarvis-widget-texto', {x_expand: true});
            f.add_child(q); f.add_child(t);
            this._tarjeta.add_child(f);
            return [f, t];
        };
        [this._filaTu, this._etqTu] = fila('TÚ');
        [this._filaJarvis, this._etqJarvis] = fila('JARVIS');
        const ct = this._etqJarvis.clutter_text;
        ct.line_wrap = true; ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;   // 2 líneas como mucho (max-height en el CSS)
        this._etqVacio = etiqueta('jarvis-widget-texto tenue', {text: 'Di «Jarvis» o pulsa el micrófono'});
        this._tarjeta.add_child(this._etqVacio);

        // aprobaciones pendientes (ámbar; clic → app)
        this._btnPend = new St.Button({style_class: 'jarvis-widget-pend', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            accessible_name: 'Aprobaciones pendientes: abrir Jarvis'});
        const cajaPend = new St.BoxLayout({style_class: 'jarvis-widget-pend-caja'});
        cajaPend.add_child(new St.Widget({style_class: 'jarvis-widget-punto ambar', y_align: Clutter.ActorAlign.CENTER}));
        this._etqPend = etiqueta('jarvis-widget-pend-texto', {y_align: Clutter.ActorAlign.CENTER});
        cajaPend.add_child(this._etqPend);
        this._btnPend.set_child(cajaPend);
        this._btnPend.connect('clicked', () => this._ext._abrirApp());
        this._tarjeta.add_child(this._btnPend);

        // progreso: flujo, estudio (con barra) y reunión
        this._etqFlujo = etiqueta('jarvis-widget-prog');
        this._tarjeta.add_child(this._etqFlujo);
        this._cajaEstudio = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'jarvis-widget-estudio'});
        this._etqEstudio = etiqueta('jarvis-widget-prog');
        this._barra = new St.Widget({style_class: 'jarvis-widget-barra', x_expand: true, layout_manager: new Clutter.FixedLayout()});
        this._relleno = new St.Widget({style_class: 'jarvis-widget-barra-relleno', height: 3, width: 0});
        this._barra.add_child(this._relleno);
        this._cajaEstudio.add_child(this._etqEstudio); this._cajaEstudio.add_child(this._barra);
        this._tarjeta.add_child(this._cajaEstudio);
        this._filaReunion = new St.BoxLayout({style_class: 'jarvis-widget-reunion'});
        this._filaReunion.add_child(new St.Widget({style_class: 'jarvis-widget-punto rojo', y_align: Clutter.ActorAlign.CENTER}));
        this._etqReunion = etiqueta('jarvis-widget-prog reunion', {y_align: Clutter.ActorAlign.CENTER});
        this._filaReunion.add_child(this._etqReunion);
        this._tarjeta.add_child(this._filaReunion);

        // v1.12: tarea en segundo plano (clic → app en el panel de tareas) y aviso al terminar
        this._btnTarea = new St.Button({style_class: 'jarvis-widget-tarea', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            accessible_name: 'Tarea en segundo plano: abrir el panel de tareas de Jarvis'});
        const cajaTarea = new St.BoxLayout({style_class: 'jarvis-widget-tarea-caja', x_expand: true});   // v1.13: a la izquierda aunque el texto sea corto
        this._puntoTarea = new St.Widget({style_class: 'jarvis-widget-punto tarea', y_align: Clutter.ActorAlign.CENTER});
        cajaTarea.add_child(this._puntoTarea);
        this._etqTarea = etiqueta('jarvis-widget-prog tarea', {y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        cajaTarea.add_child(this._etqTarea);
        this._etqTareaCrono = new St.Label({style_class: 'jarvis-widget-prog tarea crono', y_align: Clutter.ActorAlign.CENTER});
        cajaTarea.add_child(this._etqTareaCrono);
        this._btnTarea.set_child(cajaTarea);
        this._btnTarea.connect('clicked', () => this._ext._abrirApp('tareas'));
        this._tarjeta.add_child(this._btnTarea);
        this._btnTareaFin = new St.Button({style_class: 'jarvis-widget-tarea-fin', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            accessible_name: 'Tarea terminada: ver el resultado en Jarvis'});
        this._etqTareaFin = etiqueta('jarvis-widget-tarea-fin-texto', {x_expand: true});
        this._btnTareaFin.set_child(this._etqTareaFin);
        this._btnTareaFin.connect('clicked', () => this._ext._abrirApp('tareas'));
        this._tarjeta.add_child(this._btnTareaFin);

        // aviso breve (p. ej. «Jarvis está ocupado»)
        this._etqAviso = etiqueta('jarvis-widget-aviso');
        this._tarjeta.add_child(this._etqAviso);

        // botones
        const botones = new St.BoxLayout({style_class: 'jarvis-widget-botones', x_expand: true});
        this._btnPtt = new St.Button({style_class: 'jarvis-widget-boton mic', accessible_name: 'Hablar con Jarvis (pulsar para hablar)',
            child: new St.Icon({icon_name: 'audio-input-microphone-symbolic', icon_size: 16})});
        this._btnPtt.connect('clicked', () => this._cmd(this.modelo.comando('escucha.ptt')));
        this._btnReunion = new St.Button({style_class: 'jarvis-widget-boton', label: 'Reunión', x_expand: true});
        this._btnReunion.connect('clicked', () => this._cmd(this.modelo.comandoReunion()));
        this._btnApp = new St.Button({style_class: 'jarvis-widget-boton', label: 'Abrir app', x_expand: true});
        this._btnApp.connect('clicked', () => this._ext._abrirApp());
        for (const b of [this._btnPtt, this._btnReunion, this._btnApp]) botones.add_child(b);
        this._tarjeta.add_child(botones);

        // --- burbuja (plegado) ---
        // posiciones fijas: el orbe centrado y la insignia ámbar en la esquina superior derecha
        this._burbuja = new St.Widget({style_class: 'jarvis-widget-burbuja', width: BURBUJA, height: BURBUJA, reactive: true, track_hover: true,
            layout_manager: new Clutter.FixedLayout()});
        this._huecoBurbuja = new St.Bin({width: ORBE, height: ORBE, x: (BURBUJA - ORBE) / 2, y: (BURBUJA - ORBE) / 2});
        this._insignia = new St.Label({style_class: 'jarvis-widget-insignia', visible: false});
        this._burbuja.add_child(this._huecoBurbuja); this._burbuja.add_child(this._insignia);

        this.actor.add_child(this._tarjeta); this.actor.add_child(this._burbuja);
        this._colocarOrbe();

        // arrastre propio (GNOME 50 no tiene Clutter.DragAction cómoda); los St.Button paran el evento y no arrastran
        this.actor.connect('button-press-event', (_a, e) => this._pulsar(e));
        this.actor.connect('motion-event', (_a, e) => this._mover(e));
        this.actor.connect('button-release-event', (_a, e) => this._soltar(e));
        this.actor.connect('touch-event', (_a, e) => this._toque(e));
    }

    _colocarOrbe() {
        const hueco = this._plegado ? this._huecoBurbuja : this._huecoOrbe;
        if (this._orbe.get_parent() !== hueco) { this._orbe.get_parent()?.remove_child(this._orbe); hueco.set_child(this._orbe); }
        this._tarjeta.visible = !this._plegado; this._burbuja.visible = this._plegado;
    }

    // ================= Capa: «encima» (sobre las ventanas) o «escritorio» (bajo las ventanas) =================
    // encima: en uiGroup justo por encima de global.window_group → sobre cualquier ventana pero bajo el panel, la vista de
    //   actividades, los menús, los diálogos y las notificaciones (y la isla, que se reapila arriba al mostrarse).
    // escritorio: hijo del grupo de fondos (Main.layoutManager._backgroundGroup, dentro de window_group): las ventanas lo
    //   tapan y se ve sobre el fondo de pantalla. Mutter reordena solo los actores de ventana/fondo: este hijo se queda encima
    //   de los fondos; si se añade un fondo nuevo (cambio de monitor o de fondo de pantalla) se vuelve a subir.
    _ponerEnCapa() {
        const fondo = Main.layoutManager._backgroundGroup;
        const escritorio = this._s.get_string('widget-modo') === 'escritorio' && !!fondo;
        const padre = escritorio ? fondo : Main.layoutManager.uiGroup;
        if (this.actor.get_parent() !== padre) {
            this._soltarCapa();
            padre.add_child(this.actor);
            if (escritorio) this._hijoSig = fondo.connect('child-added', (_p, h) => { if (h !== this.actor) this._reapilar(); });
        }
        this._capa = escritorio ? 'escritorio' : 'encima';
        this._reapilar();
    }
    _soltarCapa() {
        const p = this.actor?.get_parent();
        if (this._hijoSig && Main.layoutManager._backgroundGroup) Main.layoutManager._backgroundGroup.disconnect(this._hijoSig);
        this._hijoSig = 0;
        p?.remove_child(this.actor);
    }
    _reapilar() {
        const p = this.actor?.get_parent();
        if (!p) return;
        if (this._capa === 'encima') p.set_child_above_sibling(this.actor, global.window_group);
        else p.set_child_above_sibling(this.actor, null);
    }

    _aplicarOpacidad() {
        const o = Math.max(30, Math.min(100, this._s.get_int('widget-opacidad')));
        this.actor.opacity = Math.round(255 * o / 100);
    }

    _ajusteCambiado(k) {
        if (!this.actor) return;
        if (k === 'widget-modo') { this._ponerEnCapa(); this._visibilidad(); }
        else if (k === 'widget-opacidad') this._aplicarOpacidad();
        else if (k === 'widget-plegado') this._plegar(this._s.get_boolean('widget-plegado'));
        else if (k === 'widget-x' || k === 'widget-y') { if (!this._arrastrando) this._colocar(); }
        else this._visibilidad();
    }

    // ================= Posición =================
    _tam() {
        if (this._plegado) return [BURBUJA, BURBUJA];
        return [ANCHO, Math.ceil(this._tarjeta.get_preferred_height(ANCHO)[1])];
    }
    _areas() {
        const lm = Main.layoutManager;
        return lm.monitors.map((_m, i) => { const a = lm.getWorkAreaForMonitor(i); return {x: a.x, y: a.y, width: a.width, height: a.height}; });
    }
    _colocar() {
        const [w, h] = this._tam();
        const p = colocar(this._s.get_int('widget-x'), this._s.get_int('widget-y'), w, h, this._areas(), Main.layoutManager.primaryIndex);
        this._monitor = p.monitor;
        this.actor.set_position(p.x, p.y);
    }

    _plegar(v) {
        if (v === this._plegado) return;
        const [w0, h0] = this._tam(), x0 = this.actor.x, y0 = this.actor.y;
        this._plegado = v;
        this._colocarOrbe();
        this._render();
        // con una posición guardada, conserva la esquina inferior derecha (la de por defecto ya está anclada ahí)
        if (this._s.get_int('widget-x') >= 0 && this._s.get_int('widget-y') >= 0) {
            const [w1, h1] = this._tam(), p = anclarEsquina(x0, y0, w0, h0, w1, h1);
            this._guardarPos(Math.max(0, p.x), Math.max(0, p.y));
        }
        this._colocar();
        if (this._st.enable_animations && this.actor.visible) {
            const hijo = v ? this._burbuja : this._tarjeta;
            hijo.opacity = 0; hijo.ease({opacity: 255, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
        this._sincTemporizadores();
    }

    _guardarPos(x, y) {
        this._arrastrando = true;   // evita que changed::widget-x recoloque con widget-y aún sin escribir
        this._s.set_int('widget-x', Math.round(x)); this._s.set_int('widget-y', Math.round(y));
        this._arrastrando = false;
    }

    // ================= Arrastre y clic =================
    _pulsar(e) {
        if (e.get_button() !== Clutter.BUTTON_PRIMARY || this._enBoton(e)) return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        this._pulso = {x, y, ax: this.actor.x, ay: this.actor.y};
        this._arrastrando = false;
        this._grab = global.stage.grab(this.actor);
        return Clutter.EVENT_STOP;
    }
    // Los St.Button de GNOME 50 no paran la propagación de la pulsación: si el widget la capturara (grab) cancelaría su clic
    _enBoton(e) {
        for (let a = global.stage.get_event_actor(e); a && a !== this.actor; a = a.get_parent())
            if (a instanceof St.Button) return true;
        return false;
    }
    _mover(e) {
        if (!this._pulso) return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords(), dx = x - this._pulso.x, dy = y - this._pulso.y;
        if (!this._arrastrando && Math.hypot(dx, dy) < UMBRAL_ARRASTRE) return Clutter.EVENT_STOP;
        this._arrastrando = true;
        const [w, h] = this._tam();
        const p = colocar(Math.max(0, this._pulso.ax + dx), Math.max(0, this._pulso.ay + dy), w, h, this._areas(), Main.layoutManager.primaryIndex);
        this.actor.set_position(p.x, p.y);
        return Clutter.EVENT_STOP;
    }
    _soltar(e) {
        if (!this._pulso) return Clutter.EVENT_PROPAGATE;
        this._grab?.dismiss(); this._grab = null;
        const arrastre = this._arrastrando;
        this._pulso = null;
        if (arrastre) {
            this._guardarPos(this.actor.x, this.actor.y);
            this._colocar(); this._visibilidad();   // puede haber cambiado de monitor (pantalla completa)
        } else if (e.get_button() === Clutter.BUTTON_PRIMARY && this._plegado) {
            this._s.set_boolean('widget-plegado', false);   // clic en la burbuja → desplegar
        }
        this._arrastrando = false;
        return Clutter.EVENT_STOP;
    }
    _toque(e) {
        if (e.type() === Clutter.EventType.TOUCH_END && this._plegado) this._s.set_boolean('widget-plegado', false);
        return Clutter.EVENT_STOP;
    }

    // ================= Comandos =================
    _cmd(obj) {
        if (!this._ext._conn) { this.modelo.avisar('Sin conexión con Jarvis', Date.now()); this._render(); return; }
        this._ext._enviar(obj);
    }

    // ================= Eventos =================
    /** Mensaje del bus (obj crudo + su interpretación para la isla, ya aplicada a ModeloIsla). */
    mensaje(obj, ev) {
        if (!this.modelo || ev?.tipo === 'envelope') return;
        if (this.modelo.mensaje(obj, ev, Date.now())) this._render();
        else this.refrescar();
    }
    /** La isla cambió (atenciones, reunión): repinta si afecta al widget. */
    refrescar() {
        if (!this.modelo) return;
        const r = this.modelo.reunion, firma = `${this.modelo.pendientes}|${r?.id ?? ''}|${r?.inicioTs ?? ''}|${this.modelo.textoEscucha}`;   // v1.19
        if (firma !== this._firma) this._render();
    }
    desconectado() { if (this.modelo) { this.modelo.desconectado(); this._render(); } }
    /** v1.12: al conectar, las tareas que ya estaban en marcha (`tarea.listar`; un backend sin el comando responde error: se ignora). */
    pedirTareas() {
        if (!this.modelo || !this._ext?._conn) return;
        this._ext._enviar(this.modelo.comandoEquipo());   // v1.13: nombres y colores del equipo (un backend sin él responde error: se ignora)
        this._ext._enviar(this.modelo.comandoTareas());
        this._ext._enviar(this.modelo.comandoContinua());   // v1.15: estado de manos libres
        this._ext._enviar(this.modelo.comandoEstadoEscucha());   // v1.19: estado de la escucha (sin escucha.* → error: sin botón)
    }

    /** v1.12: fila de la tarea (título · fase recortados; cronómetro y «(+N)» aparte, siempre visibles). */
    _pintarTarea() {
        const p = this.modelo.partesTarea(Date.now());
        this._btnTarea.visible = !!p;
        if (!p) return;
        this._etqTarea.text = p.texto;
        this._puntoTarea.set_style(p.color ? `background-color: ${p.color};` : null);   // v1.13: color del especialista (validado #rrggbb)
        this._etqTareaCrono.text = [p.crono, p.extra.trim()].filter(Boolean).join(' ');
        this._etqTareaCrono.visible = !!this._etqTareaCrono.text;
    }

    // ================= Pintado =================
    _render() {
        const md = this.modelo;
        if (!md || !this.actor) return;
        const r = md.reunion;
        this._firma = `${md.pendientes}|${r?.id ?? ''}|${r?.inicioTs ?? ''}|${md.textoEscucha}`;
        const n = md.pendientes;
        // burbuja: solo el orbe y la insignia ámbar
        this._insignia.visible = n > 0; this._insignia.text = n > 9 ? '9+' : String(n);
        if (n > 0) { const [, an] = this._insignia.get_preferred_width(-1); this._insignia.set_position(Math.round(BURBUJA - an + 3), -3); }
        this._burbuja.style_class = 'jarvis-widget-burbuja' + (n ? ' ambar' : '') + (md.isla.escuchando ? ' escucha' : '');   // v1.19: plegado, se ve que escucha
        if (!this._plegado) {
            this._etqEstado.text = ETIQUETA_ESTADO[md.estado] ?? 'Inactivo';
            this._etqEstado.style_class = `jarvis-widget-estado ${md.estado}`;
            this._etqFecha.text = fechaHora(new Date());
            const tc = md.textoContinua;   // v1.15
            this._etqContinua.visible = !!tc; this._etqContinua.text = tc ? `● ${tc}` : '';
            this._etqContinua.style_class = 'jarvis-widget-continua' + (md.continua?.activo ? '' : ' pausa');
            const esc = md.textoEscucha;   // v1.19 (no `te`: ya es el del estudio, más abajo en este bloque)
            this._etqEscucha.visible = !!esc; this._etqEscucha.text = esc ? `● ${esc}` : '';
            this._etqEscucha.style_class = 'jarvis-widget-escucha' + (md.isla.escuchando ? '' : ' pausa');
            const on = md.escuchaEncendida;
            this._btnEscucha.visible = md.escuchaSoportada === true && md.estado !== 'desconectado';
            this._btnEscucha.checked = on;
            this._btnEscucha.accessible_name = on ? 'Escucha continua encendida: apagarla' : 'Escucha continua apagada: encenderla';
            this._btnEscucha.style_class = 'jarvis-widget-escucha-btn' + (on ? ' activo' : '');
            this._etqTu.text = md.tu ? `«${md.tu}»` : ''; this._filaTu.visible = !!md.tu;
            this._etqJarvis.text = md.jarvis; this._filaJarvis.visible = !!md.jarvis;
            this._etqVacio.visible = !md.tu && !md.jarvis;
            this._btnPend.visible = n > 0;
            this._etqPend.text = n === 1 ? '1 aprobación pendiente' : `${n} aprobaciones pendientes`;
            const tf = md.textoFlujo; this._etqFlujo.visible = !!tf; this._etqFlujo.text = tf;
            this._etqFlujo.style_class = 'jarvis-widget-prog' + (tf.includes('confirmación') ? ' ambar' : '');
            const te = md.textoEstudio; this._cajaEstudio.visible = !!te; this._etqEstudio.text = te;
            const pct = md.estudio?.fin ? 100 : md.estudio?.pct ?? 0;
            this._relleno.width = Math.round((ANCHO - MARGEN_TEXTO) * pct / 100);
            this._filaReunion.visible = !!r; if (r) this._etqReunion.text = md.textoReunion(GLib.get_real_time() / 1e6);
            this._pintarTarea();   // v1.12
            this._btnTareaFin.visible = !!md.tareaFin; this._etqTareaFin.text = md.tareaFin?.texto ?? '';
            this._btnTareaFin.style_class = 'jarvis-widget-tarea-fin' + (md.tareaFin ? (md.tareaFin.ok ? ' ok' : ' mal') : '');
            this._etqAviso.visible = !!md.aviso; this._etqAviso.text = md.aviso?.texto ?? '';
            this._btnPtt.style_class = 'jarvis-widget-boton mic' + (md.grabando ? ' activo' : '');
            this._btnReunion.label = r ? 'Terminar reunión' : 'Reunión';
            this._btnReunion.style_class = 'jarvis-widget-boton' + (r ? ' rojo' : '');
            this._tarjeta.style_class = 'jarvis-widget' + (md.activo ? ' activo' : '');
        }
        this._colocar();
        this._sincTemporizadores();
    }

    // ================= Visibilidad y temporizadores =================
    _visibilidad() {
        if (!this.actor) return;
        let quiere = this._s.get_boolean('widget-mostrar') && !Main.sessionMode.isLocked;
        if (quiere && this._s.get_boolean('widget-ocultar-pantalla-completa') && this._monitor !== undefined)
            quiere = !global.display.get_monitor_in_fullscreen(this._monitor);
        if (quiere === this.actor.visible) return;
        this.actor.visible = quiere;
        if (quiere) this._render(); else this._sincTemporizadores();
    }

    get _desplegadoVisible() { return !!this.actor?.visible && !this._plegado; }

    _sincTemporizadores() { this._sincReloj(); this._sincCrono(); this._sincVence(); this._sincAnim(); }

    // reloj: un despertar por minuto, alineado al cambio de minuto; solo con la tarjeta desplegada y visible
    _sincReloj() {
        if (!this._desplegadoVisible) { if (this._tWReloj) { GLib.source_remove(this._tWReloj); this._tWReloj = 0; } return; }
        if (this._tWReloj) return;
        this._tWReloj = GLib.timeout_add(GLib.PRIORITY_LOW, msHastaMinuto(new Date()), () => {
            this._tWReloj = 0;
            if (this._desplegadoVisible) this._etqFecha.text = fechaHora(new Date());
            this._sincReloj();
            return GLib.SOURCE_REMOVE;
        });
    }

    // cronómetro de la reunión y de la tarea en segundo plano (v1.12): 1 Hz solo con una de las dos en curso y la tarjeta
    // desplegada y visible
    get _quiereCrono() { return this._desplegadoVisible && (!!this.modelo?.reunion || (!!this.modelo?.tarea && this.modelo.tarea.estado !== 'en_cola')); }
    _sincCrono() {
        const quiere = this._quiereCrono;
        if (quiere && !this._tWCrono) {
            this._tWCrono = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1, () => {
                if (!this._quiereCrono) { this._tWCrono = 0; return GLib.SOURCE_REMOVE; }
                if (this.modelo.reunion) this._etqReunion.text = this.modelo.textoReunion(GLib.get_real_time() / 1e6);
                if (this.modelo.tarea) this._pintarTarea();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!quiere && this._tWCrono) { GLib.source_remove(this._tWCrono); this._tWCrono = 0; }
    }

    // un único temporizador hasta lo próximo efímero que vence (fin de flujo/estudio, aviso)
    _sincVence() {
        if (this._tWVence) { GLib.source_remove(this._tWVence); this._tWVence = 0; }
        const t = this.modelo?.proximoVencimiento;
        if (t === null || t === undefined) return;
        this._tWVence = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(50, Math.min(t - Date.now() + 20, 2 ** 31 - 1)), () => {
            this._tWVence = 0;
            if (this.modelo?.caducar(Date.now())) this._render(); else this._sincVence();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Clutter.Timeline solo con actividad, el widget visible y las animaciones activas
    _sincAnim() {
        const activa = !!this.actor?.visible && !!this._st?.enable_animations && !!this.modelo?.activo;
        if (activa && !this._tl) {
            this._tPrev = GLib.get_monotonic_time();
            this._tl = new Clutter.Timeline({actor: this._orbe, duration: 1000, repeat_count: -1});
            this._tl.connect('new-frame', () => {
                const ahora = GLib.get_monotonic_time(), dt = Math.min(0.1, Math.max(0, (ahora - this._tPrev) / 1e6));
                this._tPrev = ahora;
                this._orbeObj.cuadro(this.modelo.estado, this.modelo.estado === 'hablando' ? (this._ext._nivel || 0) : 0, dt);
            });
            this._tl.start();
        } else if (!activa && this._tl) {
            this._tl.stop(); this._tl = null;
            this._orbeObj.reposo();
        }
    }

    // ================= Diagnóstico (sin textos del usuario) =================
    diagnostico() {
        const rect = a => { if (!a?.visible || !a.get_stage()) return null; const [x, y] = a.get_transformed_position(); const [w, h] = a.get_transformed_size(); return [Math.round(x), Math.round(y), Math.round(w), Math.round(h)]; };
        const md = this.modelo;
        const f = md?.flujo;
        return {visible: !!this.actor?.visible, plegado: this._plegado, x: this.actor?.x, y: this.actor?.y, w: this.actor?.width, h: this.actor?.height,
            capa: this._capa, opacidad: this.actor?.opacity, monitor: this._monitor,
            timeline: !!this._tl, temporizadores: ['_tWReloj', '_tWCrono', '_tWVence'].filter(k => this[k]),
            continua: this._etqContinua?.visible ? this._etqContinua.text : '',   // v1.15
            escucha: {estado: md?.escucha?.estado ?? null, boton: !!this._btnEscucha?.visible, encendida: !!md?.escuchaEncendida},   // v1.19 (sin títulos)
            pendientes: md?.pendientes ?? 0, estado: md?.estado, grabando: !!md?.grabando, aviso: !!md?.aviso,
            flujo: f ? {pasos: f.pasos.length, paso: f.actual ? f.pasos.indexOf(f.actual) + 1 : 0, fin: f.fin} : null,
            estudio: md?.estudio ? {pct: md.estudio.pct, fin: md.estudio.fin, pausado: md.estudio.pausado} : null,
            reunion: !!md?.reunion,
            tarea: md ? {n: md.tareas.size, cola: md.tarea?.estado === 'en_cola', fin: md.tareaFin ? (md.tareaFin.ok ? 'ok' : 'mal') : null,
                fila: !!this._btnTarea?.visible, especialista: md.tarea?.esp ?? null, mesa: md.tarea?.esps?.length ?? 0,
                color: md.partesTarea(Date.now())?.color ?? null, equipo: md.equipo.size} : null,   // v1.12 (sin títulos); v1.13: quién (ids)
            botones: {tarea: rect(this._btnTarea), tareaFin: rect(this._btnTareaFin), ptt: rect(this._btnPtt), reunion: rect(this._btnReunion), app: rect(this._btnApp), plegar: rect(this._btnPlegar),
                pendientes: rect(this._btnPend), burbuja: rect(this._burbuja), tarjeta: rect(this._tarjeta), escucha: rect(this._btnEscucha)}};
    }
}
