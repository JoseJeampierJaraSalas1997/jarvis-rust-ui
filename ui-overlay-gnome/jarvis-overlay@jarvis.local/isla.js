// Lógica pura de la isla holográfica (sin imports de GI: se prueba con Node en tests/isla.test.mjs).
// Contrato: wt-app/docs/ipc/contrato-app-v1.md (v1 + v1.5 «Isla holográfica»).

export const FASES = ['oculta', 'escuchando', 'pensando', 'hablando', 'fin', 'rechazado', 'aviso'];

// Cuánto dura cada fase «de salida» antes de contraerse (ms)
export const DURACION = {fin: 4000, finVacio: 1400, rechazado: 1800, aviso: 2500};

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
        // v1.2+: `hablada` dice si fue a TTS. Sin el campo (backend < v1.2) todas se hablaban.
        if (d.hablada === false) return null;
        return {tipo: 'oracion', turnoId: d.turno_id ?? null, idx: Number.isInteger(d.idx) ? d.idx : null, texto: limpiar(d.texto)};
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
    case 'rms':
        return typeof d.rms === 'number' ? {tipo: 'envelope', frames: [{t: null, rms: Math.min(1, Math.max(0, d.rms))}]} : null;
    }
    return null;
}

// Estado de la isla. `aplicar(ev)` devuelve true si cambió algo visible.
export class ModeloIsla {
    constructor() { this.reiniciar(); this.fase = 'oculta'; this.vacio = false; }

    reiniciar(turnoId = null) {
        this.turnoId = turnoId; this.transcripcion = ''; this.oraciones = []; this.vacio = false;
    }

    get respuesta() { return this.oraciones.filter(Boolean).join(' '); }

    get enTurno() { return ['escuchando', 'pensando', 'hablando'].includes(this.fase); }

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
            if (!this._mismoTurno(ev) || !ev.texto) return false;
            if (ev.idx !== null && ev.idx >= 0 && ev.idx < 200) this.oraciones[ev.idx] = ev.texto;
            else this.oraciones.push(ev.texto);
            return this.fase !== 'oculta';
        case 'fin':
            if (ev.resultado === 'rechazado') { this.reiniciar(); return this._a('rechazado') || true; }
            if (this.fase === 'oculta' || this.fase === 'rechazado') return false;
            this.vacio = ev.resultado === 'vacio';
            return this._a('fin');
        case 'estado':
            return this._estado(ev);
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
                if (this.fase === 'fin' || this.fase === 'rechazado' || this.fase === 'oculta' || this.fase === 'aviso') this.reiniciar();
                return this._a('escuchando');
            }
            if (this.fase === 'pensando' || this.fase === 'hablando') return this._a('fin');
            return false;
        }
        if (e === 'pensando') return this._a('pensando');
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
