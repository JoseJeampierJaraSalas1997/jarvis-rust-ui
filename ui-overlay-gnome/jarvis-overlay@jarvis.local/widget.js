// Lógica pura del widget de escritorio (contrato app-v1 §v1.10 C). Sin imports de GI: se prueba con Node en tests/widget.test.mjs.
// El widget es persistente (la isla sigue para los avisos efímeros): orbe + estado, fecha y hora, último intercambio, aprobaciones
// pendientes, progreso de estudio / flujo / reunión y botones (🎤 escucha.ptt, Reunión, Abrir app). Plegable a una burbuja.
// Las aprobaciones pendientes y la reunión NO se duplican: se leen del ModeloIsla (la misma lógica que resuelve la píldora ámbar).
// v1.12: fila compacta de la tarea en segundo plano en curso («Investiga precios de GPU · web · 02:13») y aviso breve al terminar
// («✓ Tarea lista: …» / «✕ La tarea falló: …»); clic en cualquiera de los dos → abre la app en el panel de tareas.
// v1.13: si la tarea es de un especialista (o de una mesa), la fila dice quién trabaja con un punto de su color: «Investigador ·
// precios de paneles… · web · 01:12» / «Mesa: habla Marketing (2/3) · 03:40». Nombres y colores salen de `equipo.listar` (al conectar);
// sin catálogo, el id legible («Ing seguridad»).
// v1.15: manos libres permanente (`conversacion.continua.estado {activo, preferido, motivo?}`, pedido al conectar y por evento): línea
// discreta bajo el estado «● Te escucho siempre» o «En pausa: reunión» (preferido sin activo); apagado, nada.
// v1.19: escucha continua de lo que suena. Línea «● Escuchando lo que suena · <app>» / «Escucha en pausa: reunión» (del EstadoEscucha que
// guarda el ModeloIsla, como la reunión) y un botón alternable «Escucha» → `escucha.continua {activa}` (como «Reunión» / «Terminar
// reunión»). Al conectar pide `escucha.estado`: si el backend no lo conoce, el botón no aparece. Si al encenderla el backend no puede
// (sin monitor de audio), el aviso breve lleva su motivo.
// Privacidad: los textos del usuario solo se guardan para pintarlos; nada de aquí escribe en el log.
import {ModeloIsla, interpretar, mmss, escuchaDe} from './isla.js';

// Estados que muestra el widget (de `estado.cambio`)
export const ETIQUETA_ESTADO = {inactivo: 'Inactivo', escuchando: 'Escuchando', pensando: 'Pensando', hablando: 'Hablando',
    desconectado: 'Sin conexión'};
/** Estados con actividad: solo en ellos el orbe del widget anima (Clutter.Timeline). */
export const ESTADOS_ACTIVOS = ['escuchando', 'pensando', 'hablando'];

export const MAX_TU = 120, MAX_JARVIS = 84;   // recorte del último intercambio (1 línea / 2 líneas a ~300 px)
export const FLUJO_FIN_MS = 4000, ESTUDIO_FIN_MS = 5000, AVISO_MS = 2600;
export const TAREA_FIN_MS = 8000, MAX_TITULO_TAREA = 30;   // v1.12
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
    // v1.12 — tareas en segundo plano
    case 'tarea.inicio': {
        if (typeof d.tarea_id !== 'string' || !d.tarea_id) return null;
        const ts = Number(d.inicio_ts);
        return {tipo: 'tarea', id: d.tarea_id.slice(0, 100), titulo: limpiar(d.titulo).slice(0, 300), inicioTs: Number.isFinite(ts) && ts > 0 ? ts : null, nueva: true,
            enCola: d.en_cola === true, ...equipoDe(d)};
    }
    case 'tarea.progreso':
        if (typeof d.tarea_id !== 'string' || !d.tarea_id || typeof d.fase !== 'string') return null;
        return {tipo: 'tarea', id: d.tarea_id.slice(0, 100), fase: d.fase.slice(0, 80), herramienta: typeof d.herramienta === 'string' ? d.herramienta.slice(0, 120) : '',
            detalle: limpiar(d.detalle).slice(0, 120), ...equipoDe(d)};
    case 'tarea.fin':
        if (typeof d.tarea_id !== 'string' || !d.tarea_id) return null;
        return {tipo: 'tarea-fin', id: d.tarea_id.slice(0, 100), resultado: RES_TAREA[d.resultado] ? d.resultado : 'error'};
    // v1.15 — manos libres permanente
    case 'conversacion.continua.estado':
        return continuaDe(d);
    }
    return null;
}

// v1.15 — manos libres permanente
const PAUSAS_CONTINUA = {reunion: 'En pausa: reunión', palabra: 'En pausa: grabando la palabra', enrolamiento: 'En pausa: grabando tu voz',
    sin_perfil: 'En pausa: falta tu perfil de voz', no_disponible: 'En pausa: no disponible'};
/** `{activo, preferido?, motivo?}` → {tipo:'continua', activo, preferido, motivo} (o null si no trae `activo` bool). */
export function continuaDe(d) {
    if (!d || typeof d.activo !== 'boolean') return null;
    const motivo = typeof d.motivo === 'string' && d.motivo.length <= 40 ? d.motivo : null;
    const preferido = typeof d.preferido === 'boolean' ? d.preferido : (d.activo || !!PAUSAS_CONTINUA[motivo]);
    return {tipo: 'continua', activo: d.activo, preferido, motivo};
}
/** v1.19: línea de la escucha continua: «Escuchando lo que suena · Spotify», «Escucha en pausa: reunión» o '' (apagada). */
export function textoEscucha(e) {
    if (!e?.continua) return '';
    if (e.estado === 'pausada_reunion') return 'Escucha en pausa: reunión';
    return e.app ? `Escuchando lo que suena · ${e.app}` : 'Escuchando lo que suena';
}
/** Texto de la línea del widget: «Te escucho siempre», «En pausa: reunión» o '' (apagado / desconocido). */
export function textoContinua(c) {
    if (!c || !c.preferido) return '';
    return c.activo ? 'Te escucho siempre' : (PAUSAS_CONTINUA[c.motivo] ?? 'Manos libres en pausa');
}

// v1.13 — equipo de especialistas: ids válidos (como el esquema: sin rutas ni mayúsculas) y colores #rrggbb
const ID_ESP = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const idEspecialistaOk = id => typeof id === 'string' && ID_ESP.test(id);
export const colorOk = c => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
/** {esp, esps} de un evento/elemento de tarea (solo los ids válidos; la mesa, de 1 a 4). */
function equipoDe(d) {
    const o = {};
    if (idEspecialistaOk(d.especialista)) o.esp = d.especialista;
    if (Array.isArray(d.especialistas) && d.especialistas.length && d.especialistas.length <= 4 && d.especialistas.every(idEspecialistaOk)) o.esps = d.especialistas.slice();
    if (d.via === 'mesa_especialistas' || d.via === 'consultar_especialista') o.via = d.via;
    return o;
}
/** Nombre legible de un id sin catálogo («ing-seguridad» → «Ing seguridad»). */
export function nombreDeId(id) {
    const s = String(id || '').replace(/[-_]+/g, ' ').trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Especialista';
}

// v1.12 — tareas en segundo plano: fase corta para una fila de ~300 px
const HERR_CORTA = [[/^browser|navegador/, 'navegador'], [/web|search|extract/, 'web'], [/file|patch|archivo/, 'archivos'],
    [/memory|memoria/, 'memoria'], [/skill/, 'skills'], [/vision|captura|pantalla/, 'pantalla'], [/session/, 'historial']];
const FASE_CORTA = {en_cola: 'en cola', iniciando: 'empezando', preparando: 'preparando', pensando: 'pensando', planificando: 'planificando',
    herramienta: 'herramientas', trabajando: 'trabajando', redactando: 'redactando', respondiendo: 'redactando', reintentando: 'reintentando',
    esperando: 'esperando', keepalive: 'trabajando'};
/** Fase corta de una tarea: la herramienta («web», «archivos»…) o la fase («redactando», «reintentando»…). */
export function faseCorta(t) {
    if (!t) return '';
    if (t.estado === 'en_cola') return 'en cola';
    const f = String(t.fase || '').toLowerCase();
    if (f === 'reintentando' || f === 'redactando') return FASE_CORTA[f];
    const h = String(t.herramienta || '').toLowerCase();
    if (h) { for (const [re, txt] of HERR_CORTA) if (re.test(h)) return txt; return recortar(h.split(/[.:/]/).pop().replace(/_/g, ' '), 14); }
    return FASE_CORTA[f] ?? (f ? recortar(f.replace(/_/g, ' '), 14) : 'trabajando');
}
const RES_TAREA = {ok: '✓ Tarea lista', error: '✕ La tarea falló', tiempo_agotado: '✕ La tarea se cortó', cancelada: '✕ Tarea cancelada'};
/** Aviso al terminar: «✓ Tarea lista: Investiga precios…». */
export function textoFinTarea(resultado, titulo) {
    const pre = RES_TAREA[resultado] ?? RES_TAREA.error;
    return titulo ? `${pre}: ${recortar(titulo, MAX_TITULO_TAREA)}` : pre;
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
    'escucha.continua': {},   // v1.19: cualquier error → «No se pudo cambiar la escucha»
};
const CORTO = {'escucha.ptt': 'ptt', 'reunion.iniciar': 'reunion', 'reunion.terminar': 'reunion', 'tarea.listar': 'tareas', 'equipo.listar': 'equipo',
    'conversacion.continua.estado': 'continua', 'escucha.estado': 'escucha', 'escucha.continua': 'escucha'};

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
        this.tareas = new Map();   // v1.12: tarea_id → {titulo, fase, herramienta, estado, t0 (ms)}
        this.tareaFin = null;      // v1.12: {texto, ok, hasta}
        this.equipo = new Map();   // v1.13: id → {nombre, color}
        this.aviso = null;         // {texto, hasta}
        this.continua = null;      // v1.15: {activo, preferido, motivo}
        this.escuchaSoportada = null;   // v1.19: null = aún no se sabe; false = backend sin escucha.* (sin botón)
        this._activaPedida = null;      // v1.19: lo que pidió el botón (para avisar si el backend no pudo)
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
    /** v1.12: la tarea a mostrar: la que trabaja (la más antigua), o la primera en cola. */
    get tarea() {
        let u = null;
        for (const t of this.tareas.values()) if (!u || (u.estado === 'en_cola' && t.estado !== 'en_cola') || (u.estado === t.estado && t.t0 < u.t0)) u = t;
        return u;
    }
    /** v1.13: {nombre, color} de un especialista (catálogo o, sin él, el id legible y sin color). */
    especialista(id) { const e = this.equipo.get(id); return e ?? {nombre: nombreDeId(id), color: null}; }
    /** v1.13: quién trabaja en la tarea: «Investigador» / «Mesa: habla Marketing» (+ color del que trabaja), o null. */
    quienTarea(t) {
        if (!t || (!t.esp && !t.esps)) return null;
        const mesa = !!t.esps && t.via !== 'consultar_especialista';
        if (!mesa) { const e = this.especialista(t.esp ?? t.esps[0]); return {texto: e.nombre, color: e.color}; }
        if (!t.esp) return {texto: /s[ií]ntesis/i.test(t.detalle ?? '') ? 'Mesa: síntesis' : `Mesa de ${t.esps.length}`, color: null};
        const e = this.especialista(t.esp), i = t.esps.indexOf(t.esp) + 1;
        return {texto: `Mesa: habla ${e.nombre}${i > 0 ? ` (${i}/${t.esps.length})` : ''}`, color: e.color};
    }
    /** «Investiga precios de GPU… · web · 02:13» (+ «(+1)» si hay más). */
    textoTarea(ahoraMs) {
        const p = this.partesTarea(ahoraMs);
        return p ? p.texto + (p.crono ? ` · ${p.crono}` : '') + p.extra : '';
    }
    /** Las partes por separado (la vista pinta el cronómetro aparte para que el recorte nunca lo tape). */
    partesTarea(ahoraMs) {
        const t = this.tarea;
        if (!t) return null;
        const crono = t.estado === 'en_cola' ? '' : mmss((ahoraMs - t.t0) / 1000), extra = this.tareas.size > 1 ? ` (+${this.tareas.size - 1})` : '';
        const q = this.quienTarea(t);   // v1.13
        if (q) {
            const titulo = (t.titulo || '').replace(/^[^:]{1,60}:\s*/, '');
            const mesa = q.texto.startsWith('Mesa');
            const texto = t.estado === 'en_cola' ? `${q.texto} · en cola` : mesa ? q.texto : `${q.texto} · ${recortar(titulo || 'consulta', 22)} · ${faseCorta(t)}`;
            return {texto, crono, extra, color: q.color};
        }
        return {texto: `${recortar(t.titulo || 'Tarea', MAX_TITULO_TAREA)} · ${faseCorta(t)}`, crono, extra, color: null};
    }
    /** v1.12: pide las tareas en curso al conectar (una tarea lanzada antes de que el widget existiera). */
    comandoTareas() { return this.comando('tarea.listar'); }
    /** v1.13: pide el catálogo del equipo al conectar (nombres y colores para la fila de la tarea). */
    comandoEquipo() { return this.comando('equipo.listar'); }
    /** v1.15: pide el estado de manos libres al conectar (un backend sin el comando responde error: se ignora). */
    comandoContinua() { return this.comando('conversacion.continua.estado'); }
    get textoContinua() { return textoContinua(this.continua); }
    /** v1.19: el EstadoEscucha lo guarda el ModeloIsla (la píldora «Escuchando» y esta línea leen lo mismo). */
    get escucha() { return this.isla.escucha; }
    get textoEscucha() { return textoEscucha(this.escucha); }
    get escuchaEncendida() { return !!this.escucha?.continua; }
    /** v1.19: pide el estado de la escucha al conectar (un backend sin el comando responde error: sin botón, sin aviso). */
    comandoEstadoEscucha() { return this.comando('escucha.estado'); }
    /** v1.19: botón «Escucha»: la enciende o, si está encendida (aunque en pausa por una reunión), la apaga. */
    comandoEscucha() { this._activaPedida = !this.escuchaEncendida; return this.comando('escucha.continua', {activa: this._activaPedida}); }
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
            const n = this.pendientes, r = this.isla.reunion, es = this.textoEscucha;
            this.isla.aplicar(ev.tipo === 'atencion' ? {...ev, ahoraS: ahoraMs / 1000} : ev);
            c = n !== this.pendientes || r !== this.isla.reunion || es !== this.textoEscucha;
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
            // v1.19: sin escucha.* en el backend, el botón no aparece (sin aviso)
            if (!x.ok && nombre.startsWith('escucha.') && x.codigo === 'desconocido') { this.escuchaSoportada = false; return true; }
            if (!x.ok && nombre === 'escucha.estado') return false;
            if (!x.ok && nombre === 'escucha.continua') return this.avisar(AVISOS[nombre]?.[x.codigo] ?? 'No se pudo cambiar la escucha', ahoraMs);
            if (!x.ok) return ['tarea.listar', 'equipo.listar', 'conversacion.continua.estado'].includes(nombre) ? false : this.avisar(AVISOS[nombre]?.[x.codigo] ?? 'No se pudo completar', ahoraMs);
            if (nombre === 'tarea.listar') return this._listado(x.datos, ahoraMs);
            if (nombre === 'equipo.listar') return this._equipo(x.datos);
            if (nombre === 'conversacion.continua.estado') return this._continua(continuaDe(x.datos));
            if (nombre === 'escucha.ptt') { const g = x.datos.grabando === true; const c = g !== this.grabando; this.grabando = g; return c; }
            // v1.19: el EstadoEscucha ya lo aplicó la isla (interpretar → resp de escucha.estado / escucha.continua); aquí, el botón y el aviso
            if (nombre === 'escucha.estado' || nombre === 'escucha.continua') {
                const e = escuchaDe(x.datos), antes = this.escuchaSoportada;
                if (!e) return false;
                this.escuchaSoportada = true;
                const pedida = nombre === 'escucha.continua' ? this._activaPedida : null;
                this._activaPedida = null;
                if (pedida !== null && e.continua !== pedida) return this.avisar(recortar(x.datos.mensaje, 90) || (pedida ? 'No pude encender la escucha' : 'No pude apagar la escucha'), ahoraMs);
                return antes !== true || nombre === 'escucha.continua';
            }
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
        // v1.12 — tareas en segundo plano
        case 'tarea': {
            let t = this.tareas.get(x.id);
            if (!t) {
                if (!x.nueva && this._terminadas?.has(x.id)) return false;   // un progreso tardío no revive una tarea terminada
                t = {titulo: '', fase: '', herramienta: '', estado: 'en_curso', t0: ahoraMs};
                this.tareas.set(x.id, t);
                if (this.tareas.size > 10) this.tareas.delete(this.tareas.keys().next().value);
            }
            if (x.titulo) t.titulo = x.titulo;
            if (x.inicioTs) t.t0 = x.inicioTs * 1000;
            if (x.enCola) t.estado = 'en_cola';
            // v1.13: quién trabaja (en la mesa, el que habla ahora; sin él y con la lista, la síntesis)
            if (x.via) t.via = x.via;
            if (x.esps) t.esps = x.esps;
            if (x.esp) t.esp = x.esp; else if (x.esps && x.fase !== undefined) t.esp = null;
            if (x.detalle !== undefined) t.detalle = x.detalle;
            if (x.fase !== undefined) {
                const cola = x.fase.toLowerCase() === 'en_cola';
                if (t.estado === 'en_cola' && !cola) t.t0 = ahoraMs;   // el cronómetro cuenta desde que sale de la cola
                t.estado = cola ? 'en_cola' : 'en_curso'; t.fase = x.fase; t.herramienta = x.herramienta;
            }
            return true;
        }
        case 'continua':
            return this._continua(x);
        case 'tarea-fin': {
            const t = this.tareas.get(x.id);
            (this._terminadas ??= new Set()).add(x.id);
            if (this._terminadas.size > 50) this._terminadas.delete(this._terminadas.values().next().value);
            this.tareas.delete(x.id);
            this.tareaFin = {texto: this._textoFinEquipo(t, x.resultado) ?? textoFinTarea(x.resultado, t?.titulo), ok: x.resultado === 'ok', hasta: ahoraMs + TAREA_FIN_MS};
            return true;
        }
        }
        return false;
    }

    /** resp de `tarea.listar`: sustituye las tareas en curso por las del backend. */
    _listado(d, ahoraMs) {
        const lista = Array.isArray(d?.en_curso) ? d.en_curso : [];
        const nuevas = new Map();
        for (const x of lista.slice(0, 10)) {
            if (!x || typeof x.tarea_id !== 'string' || !x.tarea_id) continue;
            const prev = this.tareas.get(x.tarea_id), ts = Number(x.inicio_ts), tr = Number(x.transcurrido_s);
            nuevas.set(x.tarea_id.slice(0, 100), {titulo: limpiar(x.titulo).slice(0, 300) || prev?.titulo || '', fase: typeof x.fase === 'string' ? x.fase : prev?.fase ?? '',
                herramienta: typeof x.herramienta === 'string' ? x.herramienta : '', estado: x.estado === 'en_cola' ? 'en_cola' : 'en_curso', ...equipoDe(x),
                t0: Number.isFinite(ts) && ts > 0 ? ts * 1000 : Number.isFinite(tr) && tr >= 0 ? ahoraMs - tr * 1000 : prev?.t0 ?? ahoraMs});
        }
        const c = nuevas.size !== this.tareas.size || [...nuevas.keys()].some(k => !this.tareas.has(k));
        this.tareas = nuevas;
        return c || nuevas.size > 0;
    }

    /** v1.13: aviso de fin de una consulta o una mesa: «✓ Investigador respondió», «✕ Marketing no pudo responder», «✓ La mesa terminó». */
    _textoFinEquipo(t, resultado) {
        if (!t || (!t.esp && !t.esps)) return null;
        const mesa = !!t.esps && t.via !== 'consultar_especialista';
        const n = mesa ? 'La mesa' : this.especialista(t.esp ?? t.esps[0]).nombre;
        if (resultado === 'ok') return mesa ? '✓ La mesa terminó: síntesis lista' : `✓ ${n} respondió`;
        if (resultado === 'cancelada') return mesa ? '✕ Mesa cancelada' : `✕ Consulta a ${n} cancelada`;
        return mesa ? '✕ La mesa no pudo terminar' : `✕ ${n} no pudo responder`;
    }
    /** v1.13: resp de `equipo.listar` → nombres y colores (los mal formados se ignoran). true si cambió. */
    _equipo(d) {
        const m = new Map();
        for (const e of Array.isArray(d?.especialistas) ? d.especialistas.slice(0, 64) : []) {
            if (!e || !idEspecialistaOk(e.id) || typeof e.nombre !== 'string' || !e.nombre.trim()) continue;
            m.set(e.id, {nombre: limpiar(e.nombre).slice(0, 60), color: colorOk(e.color) ? e.color.toLowerCase() : null});
        }
        const c = m.size !== this.equipo.size || [...m].some(([k, v]) => this.equipo.get(k)?.nombre !== v.nombre || this.equipo.get(k)?.color !== v.color);
        this.equipo = m;
        return c && !!this.tarea;
    }

    /** Próximo instante (ms) en que algo efímero (fin de flujo/estudio, aviso) debe desaparecer, o null. */
    get proximoVencimiento() {
        let m = null;
        const ver = t => { if (t !== null && t !== undefined && (m === null || t < m)) m = t; };
        for (const f of this.flujos.values()) ver(f.hasta);
        ver(this.estudio?.hasta); ver(this.aviso?.hasta); ver(this.tareaFin?.hasta);
        return m;
    }
    /** Quita lo vencido; true si cambió algo visible. */
    caducar(ahoraMs) {
        let c = false;
        for (const [id, f] of this.flujos) if (f.hasta !== null && f.hasta <= ahoraMs) { this.flujos.delete(id); c = true; }
        if (this.estudio?.hasta && this.estudio.hasta <= ahoraMs) { this.estudio = null; c = true; }
        if (this.aviso && this.aviso.hasta <= ahoraMs) { this.aviso = null; c = true; }
        if (this.tareaFin && this.tareaFin.hasta <= ahoraMs) { this.tareaFin = null; c = true; }
        return c;
    }

    /** El bus cayó: sin backend no hay turno, grabación, flujos ni estudio en curso que mostrar. */
    /** v1.15: aplica el estado de manos libres; true si cambió lo que se ve. */
    _continua(c) {
        if (!c) return false;
        const antes = this.textoContinua;
        this.continua = {activo: c.activo, preferido: c.preferido, motivo: c.motivo};
        return antes !== this.textoContinua;
    }
    desconectado() {
        this.estado = 'desconectado'; this.grabando = false; this.continua = null; this._activaPedida = null;
        this.flujos.clear(); this.estudio = null; this._cmd.clear();
        this.tareas.clear(); this.tareaFin = null;   // v1.12: al reconectar se vuelven a pedir con tarea.listar
        if (this._propia) { this.isla.atencion.clear(); this.isla.caducas.clear(); this.isla.reunion = null; this.isla.escucha = null; }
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
