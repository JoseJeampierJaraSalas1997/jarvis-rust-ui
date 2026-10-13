// Lógica pura del widget de escritorio (contrato app-v1 §v1.10 C). Sin imports de GI: se prueba con Node en tests/widget.test.mjs.
// El widget es persistente (la isla sigue para los avisos efímeros): orbe + estado, fecha y hora, último intercambio, aprobaciones
// pendientes, progreso de estudio / flujo / reunión y botones (🎤 escucha.ptt, Reunión, Abrir app). Plegable a una burbuja.
// Las aprobaciones pendientes y la reunión NO se duplican: se leen del ModeloIsla (la misma lógica que resuelve la píldora ámbar).
// Privacidad: los textos del usuario solo se guardan para pintarlos; nada de aquí escribe en el log.
import {ModeloIsla, interpretar, mmss} from './isla.js';

// Estados que muestra el widget (de `estado.cambio`)
export const ETIQUETA_ESTADO = {inactivo: 'Inactivo', escuchando: 'Escuchando', pensando: 'Pensando', hablando: 'Hablando',
    desconectado: 'Sin conexión'};
/** Estados con actividad: solo en ellos el orbe del widget anima (Clutter.Timeline). */
export const ESTADOS_ACTIVOS = ['escuchando', 'pensando', 'hablando'];

export const MAX_TU = 120, MAX_JARVIS = 84;   // recorte del último intercambio (1 línea / 2 líneas a ~300 px)
export const FLUJO_FIN_MS = 4000, ESTUDIO_FIN_MS = 5000, AVISO_MS = 2600;
const MAX_FLUJOS = 5, MAX_PENDIENTES_CMD = 20;

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const dos = n => String(n).padStart(2, '0');

/** «lun 13 oct · 15:42» (hora local). */
export function fechaHora(d) {
    return `${DIAS[d.getDay()]} ${d.getDate()} ${MESES[d.getMonth()]} · ${dos(d.getHours())}:${dos(d.getMinutes())}`;
}
/** ms hasta el próximo cambio de minuto (+50 ms de margen para no caer justo antes). */
export function msHastaMinuto(d) {
    return 60000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + 50;
}

const limpiar = t => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : '');
/** Recorta a `max` caracteres por el último espacio (si no queda demasiado corto) y añade «…». */
export function recortar(t, max) {
    t = limpiar(t);
    if (t.length <= max) return t;
    let c = t.slice(0, max - 1);
    const esp = c.lastIndexOf(' ');
    if (esp > max * 0.6) c = c.slice(0, esp);
    return c.replace(/[\s,;:.\-–—]+$/, '') + '…';
}
/** Texto de pantalla sin bloques de código ni marcas de Markdown (para `turno.respuesta.texto_completo`). */
export function sinMarkdown(t) {
    if (typeof t !== 'string') return '';
    return limpiar(t.slice(0, 20000).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`([^`]*)`/g, '$1')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
        .replace(/(\*\*|__|\*|_|~~)(\S[^*_~]*?)\1/g, '$2').replace(/\|/g, ' '));
}

/** Estado del widget a partir de un evento `estado` de interpretar(): el «escuchando» de espera (wake/manos libres) es reposo. */
export function estadoWidget(ev) {
    const e = ev.estado;
    if (e === 'escuchando') return (ev.motivo === 'grabando' || ev.modo === 'ptt' || ev.modo === 'oneshot') ? 'escuchando' : 'inactivo';
    return e === 'pensando' || e === 'hablando' ? e : 'inactivo';
}

const FASES_ESTUDIO = {inventario: 'inventario', extraccion: 'extracción', resumen: 'resumen'};
const FIN_FLUJO = {ok: 'terminado', parcial: 'terminado a medias', cancelado: 'cancelado', error: 'con error'};
const FIN_ESTUDIO = {ok: 'Estudio terminado', cancelado: 'Estudio cancelado', error: 'Estudio con errores'};
const ESTADOS_PASO = ['pendiente', 'en_curso', 'esperando_confirmacion', 'hecho', 'error', 'omitido'];

/** Normaliza lo que el widget necesita y la isla no interpreta (flujos, estudio, respuesta completa, resp/error de sus comandos). */
export function interpretarWidget(obj) {
    if (!obj || typeof obj !== 'object' || (obj.v !== undefined && obj.v !== 1)) return null;
    const d = (obj.datos && typeof obj.datos === 'object') ? obj.datos : {};
    if ((obj.tipo === 'resp' || obj.tipo === 'error') && typeof obj.ref === 'string' && obj.ref.startsWith('widget-'))
        return {tipo: 'resp', ref: obj.ref, ok: obj.tipo === 'resp', datos: d, codigo: typeof d.codigo === 'string' ? d.codigo : null};
    if (obj.tipo !== 'evento') return null;
    switch (obj.nombre) {
    case 'flujo.progreso': {
        if (typeof d.ejecucion_id !== 'string' || !d.ejecucion_id || typeof d.paso_id !== 'string' || !d.paso_id) return null;
        return {tipo: 'flujo', id: d.ejecucion_id.slice(0, 100), flujo: recortar(d.flujo, 40), paso: d.paso_id.slice(0, 100),
            titulo: recortar(d.titulo, 60), estado: ESTADOS_PASO.includes(d.estado) ? d.estado : 'en_curso'};
    }
    case 'flujo.fin':
        return typeof d.ejecucion_id === 'string' && d.ejecucion_id
            ? {tipo: 'flujo-fin', id: d.ejecucion_id.slice(0, 100), resultado: FIN_FLUJO[d.resultado] ? d.resultado : 'ok'} : null;
    case 'estudio.progreso': {
        const hechos = Number(d.hechos), total = Number(d.total);
        return {tipo: 'estudio', fase: typeof d.fase === 'string' ? d.fase : '', pausado: d.pausado === true,
            pct: Number.isFinite(hechos) && Number.isFinite(total) && total > 0 ? Math.max(0, Math.min(100, Math.floor(100 * hechos / total))) : null};
    }
    case 'estudio.fin':
        return {tipo: 'estudio-fin', resultado: FIN_ESTUDIO[d.resultado] ? d.resultado : 'ok'};
    case 'turno.respuesta':
        return {tipo: 'respuesta', turnoId: d.turno_id ?? null, texto: sinMarkdown(d.texto_completo)};
    }
    return null;
}

/** «Flujo: <nombre> · paso N/M» (+ estado del paso) de una ejecución seguida por el widget. */
export function textoFlujo(f) {
    if (!f) return '';
    const nombre = f.flujo ? `Flujo: ${f.flujo}` : 'Flujo';
    if (f.fin) return `${nombre} · ${FIN_FLUJO[f.fin]}`;
    const m = f.pasos.length, i = f.actual ? f.pasos.indexOf(f.actual) + 1 : 0;
    if (!i) return `${nombre} · ${m} ${m === 1 ? 'paso' : 'pasos'}`;
    const est = f.estados[f.actual];
    const extra = est === 'esperando_confirmacion' ? ' · espera tu confirmación' : est === 'error' ? ' · error' : '';
    return `${nombre} · paso ${i}/${m}${extra}`;
}
export function textoEstudio(e) {
    if (!e) return '';
    if (e.fin) return FIN_ESTUDIO[e.fin];
    const fase = FASES_ESTUDIO[e.fase] ?? e.fase;
    return `Estudio${fase ? `: ${fase}` : ''}${e.pct !== null ? ` · ${e.pct} %` : ''}${e.pausado ? ' (en pausa)' : ''}`;
}

// Avisos breves cuando un comando del widget falla
const AVISOS = {
    'escucha.ptt': {ocupado: 'Jarvis está ocupado'},
    'reunion.iniciar': {ocupado: 'Ya hay una reunión en curso'},
    'reunion.terminar': {invalido: 'No hay ninguna reunión activa'},
};
const CORTO = {'escucha.ptt': 'ptt', 'reunion.iniciar': 'reunion', 'reunion.terminar': 'reunion'};

export class ModeloWidget {
    /** @param {ModeloIsla} [isla] el modelo de la isla (compartido en la extensión). Sin él crea uno propio y le aplica los eventos. */
    constructor(isla = null) {
        this.isla = isla ?? new ModeloIsla();
        this._propia = !isla;
        this.estado = 'desconectado';
        this.tu = ''; this.jarvis = ''; this.turnoId = null; this._oraciones = [];
        this.flujos = new Map();   // ejecucion_id → {flujo, pasos:[paso_id…], estados:{}, actual, fin, hasta, t}
        this.estudio = null;       // {fase, pct, pausado, fin?, hasta?}
        this.grabando = false;
        this.aviso = null;         // {texto, hasta}
        this._cmd = new Map();     // id → nombre del comando enviado
        this._n = 0;
    }

    get pendientes() { return this.isla.atencion.size; }
    get reunion() { return this.isla.reunion; }
    /** La ejecución de flujo más reciente (o null). */
    get flujo() { let u = null; for (const f of this.flujos.values()) if (!u || f.t >= u.t) u = f; return u; }
    get textoFlujo() { return textoFlujo(this.flujo); }
    get textoEstudio() { return textoEstudio(this.estudio); }
    get activo() { return ESTADOS_ACTIVOS.includes(this.estado); }
    textoReunion(ahoraS) { return this.reunion ? `Reunión ${mmss(this.isla.segundosReunion(ahoraS))}` : ''; }

    /** Comando para el bus con `id` único (widget-ptt-N, widget-reunion-N). */
    comando(nombre, datos = {}) {
        const id = `widget-${CORTO[nombre] ?? 'cmd'}-${++this._n}`;
        this._cmd.set(id, nombre);
        if (this._cmd.size > MAX_PENDIENTES_CMD) this._cmd.delete(this._cmd.keys().next().value);
        return {v: 1, tipo: 'cmd', nombre, id, datos};
    }
    /** Botón «Reunión»: inicia o, si hay una activa, la termina. */
    comandoReunion() { return this.comando(this.reunion ? 'reunion.terminar' : 'reunion.iniciar'); }

    avisar(texto, ahoraMs) { this.aviso = {texto, hasta: ahoraMs + AVISO_MS}; return true; }

    /**
     * Aplica un mensaje del bus. `ev` = interpretar(obj) (la extensión ya lo calculó para la isla).
     * Devuelve true si cambió algo visible del widget.
     */
    mensaje(obj, ev = interpretar(obj), ahoraMs = Date.now()) {
        let c = false;
        if (this._propia && ev) {
            const n = this.pendientes, r = this.isla.reunion;
            this.isla.aplicar(ev.tipo === 'atencion' ? {...ev, ahoraS: ahoraMs / 1000} : ev);
            c = n !== this.pendientes || r !== this.isla.reunion;
        }
        if (ev) c = this._evento(ev) || c;
        const x = interpretarWidget(obj);
        if (x) c = this._extra(x, ahoraMs) || c;
        return c;
    }

    _evento(ev) {
        switch (ev.tipo) {
        case 'hola':
            if (this.estado !== 'desconectado') return false;
            this.estado = 'inactivo'; return true;
        case 'estado': {
            const e = estadoWidget(ev);
            const c = e !== this.estado || (this.grabando && e !== 'escuchando');
            this.estado = e;
            if (e !== 'escuchando') this.grabando = false;
            return c;
        }
        case 'despertar':
            if (this.estado === 'escuchando') return false;
            this.estado = 'escuchando'; return true;
        case 'transcripcion':
            if (!ev.texto) return false;
            if (ev.turnoId !== this.turnoId) { this.turnoId = ev.turnoId; this.jarvis = ''; this._oraciones = []; }
            this.tu = recortar(ev.texto, MAX_TU);
            return true;
        case 'oracion': {
            if (!ev.texto || (ev.hablada === false && !this.reunion)) return false;
            if (ev.turnoId !== this.turnoId) { this.turnoId = ev.turnoId; this.tu = ''; this._oraciones = []; }
            if (ev.idx !== null && ev.idx >= 0 && ev.idx < 200) this._oraciones[ev.idx] = ev.texto; else this._oraciones.push(ev.texto);
            const j = recortar(this._oraciones.filter(Boolean).join(' '), MAX_JARVIS);
            if (j === this.jarvis) return false;
            this.jarvis = j; return true;
        }
        case 'fin':
            if (!this.grabando) return false;
            this.grabando = false; return true;
        }
        return false;
    }

    _extra(x, ahoraMs) {
        switch (x.tipo) {
        case 'resp': {
            const nombre = this._cmd.get(x.ref);
            if (!nombre) return false;
            this._cmd.delete(x.ref);
            if (!x.ok) return this.avisar(AVISOS[nombre]?.[x.codigo] ?? 'No se pudo completar', ahoraMs);
            if (nombre === 'escucha.ptt') { const g = x.datos.grabando === true; const c = g !== this.grabando; this.grabando = g; return c; }
            return false;
        }
        case 'respuesta': {
            if (!x.texto || (x.turnoId && this.turnoId && x.turnoId !== this.turnoId)) return false;
            const j = recortar(x.texto, MAX_JARVIS);
            if (j === this.jarvis) return false;
            this.jarvis = j; return true;
        }
        case 'flujo': {
            let f = this.flujos.get(x.id);
            if (!f) {
                f = {flujo: x.flujo, pasos: [], estados: {}, actual: null, fin: null, hasta: null, t: ahoraMs};
                this.flujos.set(x.id, f);
                if (this.flujos.size > MAX_FLUJOS) this.flujos.delete(this.flujos.keys().next().value);
            }
            if (f.fin) return false;   // una ejecución terminada no revive
            if (x.flujo) f.flujo = x.flujo;
            if (!f.pasos.includes(x.paso)) f.pasos.push(x.paso);
            f.estados[x.paso] = x.estado;
            if (x.estado !== 'pendiente') f.actual = x.paso;
            f.t = ahoraMs;
            return true;
        }
        case 'flujo-fin': {
            const f = this.flujos.get(x.id);
            if (!f || f.fin) return false;
            f.fin = x.resultado; f.hasta = ahoraMs + FLUJO_FIN_MS; f.t = ahoraMs;
            return true;
        }
        case 'estudio':
            this.estudio = {fase: x.fase, pct: x.pct, pausado: x.pausado, fin: null, hasta: null};
            return true;
        case 'estudio-fin':
            this.estudio = {fase: '', pct: null, pausado: false, fin: x.resultado, hasta: ahoraMs + ESTUDIO_FIN_MS};
            return true;
        }
        return false;
    }

    /** Próximo instante (ms) en que algo efímero (fin de flujo/estudio, aviso) debe desaparecer, o null. */
    get proximoVencimiento() {
        let m = null;
        const ver = t => { if (t !== null && t !== undefined && (m === null || t < m)) m = t; };
        for (const f of this.flujos.values()) ver(f.hasta);
        ver(this.estudio?.hasta); ver(this.aviso?.hasta);
        return m;
    }
    /** Quita lo vencido; true si cambió algo visible. */
    caducar(ahoraMs) {
        let c = false;
        for (const [id, f] of this.flujos) if (f.hasta !== null && f.hasta <= ahoraMs) { this.flujos.delete(id); c = true; }
        if (this.estudio?.hasta && this.estudio.hasta <= ahoraMs) { this.estudio = null; c = true; }
        if (this.aviso && this.aviso.hasta <= ahoraMs) { this.aviso = null; c = true; }
        return c;
    }

    /** El bus cayó: sin backend no hay turno, grabación, flujos ni estudio en curso que mostrar. */
    desconectado() {
        this.estado = 'desconectado'; this.grabando = false;
        this.flujos.clear(); this.estudio = null; this._cmd.clear();
        if (this._propia) { this.isla.atencion.clear(); this.isla.caducas.clear(); this.isla.reunion = null; }
    }
}

// ---------- Posición (px lógicos del escenario; Mutter no usa coordenadas negativas) ----------
/** Esquina inferior derecha del área de trabajo. */
export function posicionDefecto(area, w, h, margen = 24) {
    return {x: Math.round(area.x + area.width - w - margen), y: Math.round(area.y + area.height - h - margen)};
}
/** Ajusta un rectángulo para que quede entero dentro del área (si no cabe, pegado a su esquina superior izquierda). */
export function ajustar(x, y, w, h, area) {
    const cl = (v, min, max) => Math.round(Math.max(min, Math.min(v, max)));
    return {x: cl(x, area.x, area.x + area.width - w), y: cl(y, area.y, area.y + area.height - h)};
}
/** Índice del área que contiene el centro del rectángulo; si ninguna, la más cercana; sin áreas, `principal`. */
export function monitorDe(x, y, w, h, areas, principal = 0) {
    const cx = x + w / 2, cy = y + h / 2;
    let mejor = principal, dist = Infinity;
    areas.forEach((a, i) => {
        const dx = Math.max(a.x - cx, 0, cx - (a.x + a.width)), dy = Math.max(a.y - cy, 0, cy - (a.y + a.height));
        const d = dx * dx + dy * dy;
        if (d < dist) { dist = d; mejor = i; }
    });
    return mejor;
}
/** Posición final: la guardada (x, y ≥ 0) ajustada a su monitor, o la de por defecto (-1) en el monitor principal. */
export function colocar(x, y, w, h, areas, principal = 0) {
    if (!areas.length) return {x: Math.max(0, x), y: Math.max(0, y), monitor: principal};
    if (!(x >= 0 && y >= 0)) {
        const a = areas[principal] ?? areas[0];
        return {...ajustar(posicionDefecto(a, w, h).x, posicionDefecto(a, w, h).y, w, h, a), monitor: areas[principal] ? principal : 0};
    }
    const i = monitorDe(x, y, w, h, areas, principal);
    return {...ajustar(x, y, w, h, areas[i]), monitor: i};
}
/** Al plegar/desplegar: conserva la esquina inferior derecha (el widget nace abajo a la derecha). */
export function anclarEsquina(x, y, wAntes, hAntes, wDespues, hDespues) {
    return {x: Math.round(x + wAntes - wDespues), y: Math.round(y + hAntes - hDespues)};
}
