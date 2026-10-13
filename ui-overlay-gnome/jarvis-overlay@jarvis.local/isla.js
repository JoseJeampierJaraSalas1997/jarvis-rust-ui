// Lógica pura de la isla holográfica (sin imports de GI: se prueba con Node en tests/isla.test.mjs).
// Contrato: wt-app/docs/ipc/contrato-app-v1.md (v1 + v1.5 «Isla holográfica» + v1.8 «Acompañante de reuniones»).
// v1.8: mientras dura una reunión la isla no se oculta: vuelve a la píldora «● Reunión · mm:ss» (fase `reunion`); un consejo
// de prioridad 1 la expande ~6 s (fase `consejo`) y las respuestas silenciosas (`hablada:false`) se leen como texto.

export const FASES = ['oculta', 'escuchando', 'pensando', 'hablando', 'fin', 'rechazado', 'aviso', 'reunion', 'consejo', 'acta'];

// Cuánto dura cada fase «de salida» antes de contraerse (ms). En reunión se vuelve a la píldora, no se oculta.
export const DURACION = {fin: 4000, finVacio: 1400, rechazado: 1800, aviso: 2500, consejo: 6000, finReunion: 9000, acta: 3500};

// Tipos de consejo (contrato §v1.8) → etiqueta corta en mayúsculas para la isla
export const TIPOS_CONSEJO = {pregunta: 'PREGUNTA', riesgo: 'RIESGO', aclarar: 'ACLARAR', dato: 'DATO QUE FALTA', compromiso: 'COMPROMISO SIN DUEÑO'};

// «mm:ss» (o «h:mm:ss») de una duración en segundos
export function mmss(seg) {
    seg = Math.max(0, Math.floor(Number(seg) || 0));
    const dos = n => String(Math.floor(n)).padStart(2, '0');
    const h = Math.floor(seg / 3600);
    return h ? `${h}:${dos(seg / 60 % 60)}:${dos(seg % 60)}` : `${dos(seg / 60)}:${dos(seg % 60)}`;
}

const LIM_TEXTO = 2000;
const limpiar = t => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().slice(0, LIM_TEXTO) : '');

// Normaliza un mensaje bus-v1 (o alias del fallback) a un evento interno, o null si no interesa.
export function interpretar(obj) {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.v !== undefined && obj.v !== 1) return null;
    const n = obj.nombre ?? obj.type ?? obj.event;
    const d = (obj.datos && typeof obj.datos === 'object') ? obj.datos : (obj.data ?? obj);
    if (obj.tipo === 'resp' && n === 'hola') {
        const e = d?.estado;
        return e && typeof e.estado === 'string' ? {tipo: 'estado', estado: e.estado, modo: e.modo, motivo: e.motivo, inicial: true} : {tipo: 'hola'};
    }
    if (obj.tipo === 'error' && n === 'hola') return {tipo: 'hola-error'};
    // v1.8: la isla pide `reunion.estado` al conectar para recuperar una reunión en curso
    if (obj.tipo === 'resp' && n === 'reunion.estado') { const e = interpretar({v: 1, tipo: 'evento', nombre: n, datos: d}); return e && {...e, inicial: true}; }
    if (obj.tipo !== undefined && obj.tipo !== 'evento') return null;
    switch (n) {
    case 'estado.cambio': case 'state_changed': {
        const e = d.estado ?? d.state;
        return typeof e === 'string' ? {tipo: 'estado', estado: e, modo: d.modo, motivo: d.motivo} : null;
    }
    case 'despertar.detectado':
        return {tipo: 'despertar', turnoId: d.turno_id ?? null};
    case 'despertar.rechazado':
        return {tipo: 'rechazo', motivo: d.motivo ?? 'voz_no_reconocida'};
    case 'turno.inicio':
        return {tipo: 'inicio', turnoId: d.turno_id ?? null, activacion: d.activacion};
    case 'turno.transcripcion':
        return {tipo: 'transcripcion', turnoId: d.turno_id ?? null, texto: limpiar(d.texto)};
    case 'turno.oracion':
        // v1.2+: `hablada` dice si fue a TTS. Sin el campo (backend < v1.2) todas se hablaban. Las no habladas solo
        // se muestran durante una reunión (v1.8: modo silencioso; fuera de ella son código/tablas que no caben aquí).
        return {tipo: 'oracion', turnoId: d.turno_id ?? null, idx: Number.isInteger(d.idx) ? d.idx : null, texto: limpiar(d.texto),
            hablada: d.hablada !== false};
    case 'turno.fin':
        return {tipo: 'fin', turnoId: d.turno_id ?? null, resultado: d.resultado ?? 'ok', motivo: d.motivo};
    case 'tts.envelope': {
        if (!Array.isArray(d.frames)) return null;
        const frames = [];
        for (const f of d.frames.slice(0, 64)) {
            if (f && typeof f.rms === 'number' && Number.isFinite(f.rms))
                frames.push({t: typeof f.t_mono_ns === 'number' ? f.t_mono_ns / 1000 : null, rms: Math.min(1, Math.max(0, f.rms))});
        }
        return frames.length ? {tipo: 'envelope', frames} : null;
    }
    // v1.8 — acompañante de reuniones (la isla solo usa el estado, los consejos y el fin; la transcripción y las notas no)
    case 'reunion.estado':
        if (d.activa === true) {
            if (typeof d.reunion_id !== 'string' || !d.reunion_id) return null;
            const ts = Number(d.inicio_ts);
            return {tipo: 'reunion', activa: true, id: d.reunion_id, titulo: limpiar(d.titulo).slice(0, 120),
                inicioTs: Number.isFinite(ts) && ts > 0 ? ts : null, sistema: d.fuentes?.sistema !== false};
        }
        return d.activa === false ? {tipo: 'reunion', activa: false, id: typeof d.reunion_id === 'string' ? d.reunion_id : null} : null;
    case 'reunion.consejo': {
        const p = Number(d.prioridad), texto = limpiar(d.texto).slice(0, 300);
        if (!texto || !Number.isInteger(p) || p < 1 || p > 3) return null;
        return {tipo: 'consejo', id: typeof d.reunion_id === 'string' ? d.reunion_id : null, consejoId: d.consejo_id ?? null,
            clase: TIPOS_CONSEJO[d.tipo] ? d.tipo : 'pregunta', texto, prioridad: p};
    }
    case 'reunion.fin':
        return {tipo: 'reunion-fin', id: typeof d.reunion_id === 'string' ? d.reunion_id : null,
            duracion: Number.isFinite(Number(d.duracion_s)) ? Number(d.duracion_s) : null, acta: typeof d.acta_ruta === 'string' && !!d.acta_ruta.trim()};
    case 'rms':
        return typeof d.rms === 'number' ? {tipo: 'envelope', frames: [{t: null, rms: Math.min(1, Math.max(0, d.rms))}]} : null;
    }
    return null;
}

// Estado de la isla. `aplicar(ev)` devuelve true si cambió algo visible.
export class ModeloIsla {
    constructor() { this.reiniciar(); this.fase = 'oculta'; this.vacio = false; this.reunion = null; this.consejo = null; this.actaFin = null; }

    // Fase de reposo: la píldora de la reunión si hay una en curso; si no, oculta
    get reposo() { return this.reunion ? 'reunion' : 'oculta'; }

    // Vuelve al reposo (al acabar una fase de salida)
    descansar() { this.fase = this.reposo; this.reiniciar(); this.consejo = null; this.actaFin = null; }

    // Segundos de reunión hasta `ahoraS` (segundos UNIX)
    segundosReunion(ahoraS) { return this.reunion?.inicioTs ? Math.max(0, ahoraS - this.reunion.inicioTs) : 0; }

    reiniciar(turnoId = null) {
        this.turnoId = turnoId; this.transcripcion = ''; this.oraciones = []; this.vacio = false;
    }

    get respuesta() { return this.oraciones.filter(Boolean).join(' '); }

    get enTurno() { return ['escuchando', 'pensando', 'hablando'].includes(this.fase); }

    // Fases en las que la isla está «libre» (puede abrir un turno o un consejo encima)
    get libre() { return ['oculta', 'reunion', 'fin', 'rechazado', 'aviso', 'consejo', 'acta'].includes(this.fase); }

    _a(fase) { const c = this.fase !== fase; this.fase = fase; return c; }

    aplicar(ev) {
        if (!ev) return false;
        switch (ev.tipo) {
        case 'despertar':
            if (this.fase === 'hablando') return false;   // half-duplex: no debería ocurrir
            this.reiniciar(ev.turnoId);
            this.fase = 'escuchando';
            return true;
        case 'rechazo':
            if (ev.motivo !== 'voz_no_reconocida' || this.fase === 'hablando' || this.fase === 'pensando') return false;
            this.reiniciar();
            this.fase = 'rechazado';
            return true;
        case 'inicio':
            if (ev.turnoId !== this.turnoId) {
                this.reiniciar(ev.turnoId);
                return this.fase !== 'oculta';
            }
            return false;
        case 'transcripcion':
            if (!this._mismoTurno(ev)) return false;
            this.transcripcion = ev.texto;
            return this.fase !== 'oculta';
        case 'oracion':
            if (!ev.texto || (ev.hablada === false && !this.reunion)) return false;
            if (!this._mismoTurno(ev)) return false;
            if (ev.idx !== null && ev.idx >= 0 && ev.idx < 200) this.oraciones[ev.idx] = ev.texto;
            else this.oraciones.push(ev.texto);
            return this.fase !== 'oculta';
        case 'fin':
            if (ev.resultado === 'rechazado') { this.reiniciar(); return this._a('rechazado') || true; }
            if (['oculta', 'rechazado', 'reunion', 'consejo', 'acta'].includes(this.fase)) return false;
            this.vacio = ev.resultado === 'vacio';
            return this._a('fin');
        case 'estado':
            return this._estado(ev);
        case 'reunion':
            if (ev.activa) {
                const nueva = this.reunion?.id !== ev.id;
                this.reunion = {id: ev.id, titulo: ev.titulo, inicioTs: ev.inicioTs ?? this.reunion?.inicioTs ?? null, sistema: ev.sistema};
                if (this.fase === 'oculta') { this.fase = 'reunion'; return true; }
                return nueva && this.fase === 'reunion';
            }
            if (!this.reunion || (ev.id && ev.id !== this.reunion.id)) return false;
            this.reunion = null;
            if (this.fase === 'reunion' || this.fase === 'consejo') { this.descansar(); return true; }
            return false;
        case 'consejo':
            // solo la prioridad 1 expande la isla, y nunca encima de un turno en curso
            if (!this.reunion || (ev.id && ev.id !== this.reunion.id) || ev.prioridad !== 1) return false;
            if (!['reunion', 'consejo', 'oculta'].includes(this.fase)) return false;
            this.consejo = {clase: ev.clase, texto: ev.texto, id: ev.consejoId};
            this.fase = 'consejo';
            return true;
        case 'reunion-fin':
            if (!this.reunion || (ev.id && ev.id !== this.reunion.id)) return false;
            this.reunion = null; this.consejo = null;
            if (this.enTurno) return false;   // el turno sigue; al acabar se ocultará
            this.reiniciar();
            this.actaFin = {duracion: ev.duracion, acta: ev.acta};
            this.fase = 'acta';
            return true;
        }
        return false;
    }

    _mismoTurno(ev) {
        if (ev.turnoId && this.turnoId && ev.turnoId !== this.turnoId) {
            // turno nuevo sin turno.inicio (p. ej. cliente que se conectó a mitad): adoptarlo
            this.reiniciar(ev.turnoId);
        } else if (ev.turnoId && !this.turnoId) {
            this.turnoId = ev.turnoId;
        }
        return true;
    }

    _estado(ev) {
        const e = ev.estado;
        if (e === 'escuchando') {
            // En manos libres / wake, «escuchando» sin motivo es la espera normal: no abre la isla.
            const grabando = ev.motivo === 'grabando' || ev.modo === 'ptt' || ev.modo === 'oneshot';
            if (grabando) {
                if (this.libre) this.reiniciar();
                return this._a('escuchando');
            }
            if (this.fase === 'pensando' || this.fase === 'hablando') return this._a('fin');
            return false;
        }
        if (e === 'pensando') { if (this.libre && this.fase !== 'fin') this.reiniciar(this.turnoId); return this._a('pensando'); }
        if (e === 'hablando') return this._a('hablando');
        if (e === 'inactivo' || e === 'error' || e === 'pausado') {
            if (this.enTurno) return this._a('fin');
            return false;
        }
        return false;
    }
}

// Texto mostrado: la cola de la respuesta si es muy larga (lo último que dijo es lo relevante)
export function colaTexto(t, max = 170) {
    if (!t || t.length <= max) return t ?? '';
    const corte = t.slice(t.length - max);
    const esp = corte.indexOf(' ');
    return '…' + (esp > 0 && esp < 25 ? corte.slice(esp + 1) : corte);
}

// Elige el RMS del envelope que toca reproducir ahora (t en µs CLOCK_MONOTONIC). Consume la cola.
export function rmsAhora(cola, ahoraUs) {
    let r = null;
    while (cola.length) {
        const f = cola[0];
        // sin marca de tiempo o marca absurda (> 2 s en el futuro): aplicar ya
        if (f.t === null || f.t - ahoraUs > 2e6 || f.t <= ahoraUs) { r = f.rms; cola.shift(); continue; }
        break;
    }
    return r;
}
