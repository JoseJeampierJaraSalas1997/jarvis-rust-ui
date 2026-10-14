// Lógica pura de la isla holográfica (sin imports de GI: se prueba con Node en tests/isla.test.mjs).
// Contrato: wt-app/docs/ipc/contrato-app-v1.md (v1 + v1.5 «Isla holográfica» + v1.8 «Acompañante de reuniones»).
// v1.8: mientras dura una reunión la isla no se oculta: vuelve a la píldora «● Reunión · mm:ss» (fase `reunion`); un consejo
// de prioridad 1 la expande ~6 s (fase `consejo`) y las respuestas silenciosas (`hablada:false`) se leen como texto.
// v1.9: atención inmediata. Con `atencion.requerida {tipo, ref_id, titulo}` la isla muestra una píldora ámbar persistente
// «Necesito tu aprobación: <título>» (fase `atencion`, sin timeline) hasta que la solicitud se resuelve: `atencion.resuelta`, el
// fin de esa solicitud (`archivos.eliminar.fin`, `sistema.cambio.fin`, `delegacion.progreso/fin`, `estudio.progreso/fin`), el turno
// siguiente si era una pregunta, o su caducidad (`caduca_ts` de la solicitud; 10 min por defecto, 5 min las preguntas).
// v1.12: tareas en segundo plano. La isla no muestra nada mientras una tarea trabaja; al `tarea.fin` con resultado ok, un destello
// breve «Tarea lista» (fase `tarea`, ~2,6 s, sin timeline). En reunión no destella (silencio); si hay un turno en curso, el destello
// espera a que acabe. `atencion.requerida {tipo:"tarea.fin"}` NO abre la píldora ámbar (no hay nada que aprobar): cuenta como ese
// mismo destello (una vez por tarea_id).
// v1.14: un comando peligroso del ejecutor (`ejecutor.solicitud`, con `atencion.requerida {tipo:"ejecutor.solicitud"}`) abre la misma
// píldora ámbar; se cierra con `atencion.resuelta` o al caducar (`caduca_ts` si llega; si no, 5 min, como dice el contrato).
// v1.19: escucha continua de lo que suena. Mientras `escucha.estado` diga `escuchando`, el reposo es una píldora pequeña «● Escuchando ·
// <app>» (fase `escucha`, punto fijo, sin timeline ni temporizadores): el indicador que tiene que verse siempre (también en llamadas).
// Va por debajo de la atención y de la reunión (en reunión la escucha se pausa: `pausada_reunion`) y la tapa cualquier turno.

export const FASES = ['oculta', 'escuchando', 'pensando', 'hablando', 'fin', 'rechazado', 'aviso', 'reunion', 'consejo', 'acta', 'atencion', 'tarea', 'escucha'];

// v1.9 — atención inmediata
export const CADUCA_ATENCION_S = 600;   // si no se conoce la caducidad de la solicitud
export const CADUCA_PREGUNTA_S = 300;   // el backend toma el turno siguiente como respuesta durante 5 min
export const CADUCA_EJECUTOR_S = 300;   // v1.14: un comando peligroso sin respuesta se rechaza solo a los 5 min
export const MAX_TITULO_ATENCION = 60;
/** `delegacion.solicitud` → `delegacion`, `archivos.eliminar.solicitud` → `archivos`, `turno.pregunta` → `pregunta`. */
export function claseAtencion(tipo) {
    const t = String(tipo || '').trim();
    return t === 'turno.pregunta' || t === 'pregunta' ? 'pregunta' : t.split('.')[0];
}
/** Texto de la píldora: «Necesito tu aprobación: Crear la CLI de notas», «Tengo una pregunta: …»; con varias, «(2)». */
export function textoAtencion(lista) {
    if (!lista.length) return '';
    const u = lista[lista.length - 1];
    const pre = u.clase === 'pregunta' ? 'Tengo una pregunta' : 'Necesito tu aprobación';
    const n = lista.length > 1 ? ` (${lista.length})` : '';
    return u.titulo ? `${pre}${n}: ${u.titulo}` : `${pre}${n}`;
}
const corta = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);

// Cuánto dura cada fase «de salida» antes de contraerse (ms). En reunión se vuelve a la píldora, no se oculta.
export const DURACION = {fin: 4000, finVacio: 1400, rechazado: 1800, aviso: 2500, consejo: 6000, finReunion: 9000, acta: 3500, tarea: 2600};

// Tipos de consejo (contrato §v1.8) → etiqueta corta en mayúsculas para la isla
export const TIPOS_CONSEJO = {pregunta: 'PREGUNTA', riesgo: 'RIESGO', aclarar: 'ACLARAR', dato: 'DATO QUE FALTA', compromiso: 'COMPROMISO SIN DUEÑO'};

// «mm:ss» (o «h:mm:ss») de una duración en segundos
export function mmss(seg) {
    seg = Math.max(0, Math.floor(Number(seg) || 0));
    const dos = n => String(Math.floor(n)).padStart(2, '0');
    const h = Math.floor(seg / 3600);
    return h ? `${h}:${dos(seg / 60 % 60)}:${dos(seg % 60)}` : `${dos(seg / 60)}:${dos(seg % 60)}`;
}

// v1.19 — escucha continua
const ESTADOS_ESCUCHA = ['apagada', 'escuchando', 'pausada_reunion'];
/** `EstadoEscucha` → {tipo:'escucha', continua, estado, app, motivo} (o null si no es válido: `estado` apagada ⇔ `continua` false). */
export function escuchaDe(d) {
    if (!d || typeof d.continua !== 'boolean' || !ESTADOS_ESCUCHA.includes(d.estado) || d.continua !== (d.estado !== 'apagada')) return null;
    const app = typeof d.sonando?.app === 'string' ? d.sonando.app.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    return {tipo: 'escucha', continua: d.continua, estado: d.estado, app, motivo: typeof d.motivo === 'string' ? d.motivo.slice(0, 40) : null};
}
/** Texto de la píldora: «Escuchando · Spotify». */
export const textoEscuchaIsla = (e) => (e?.app ? `Escuchando · ${e.app}` : 'Escuchando');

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
    // v1.19: la resp de `escucha.estado` (la pide el widget al conectar) y la de `escucha.continua` (su botón) traen el EstadoEscucha
    if (obj.tipo === 'resp' && (n === 'escucha.estado' || n === 'escucha.continua')) { const e = escuchaDe(d); return e && {...e, inicial: true}; }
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
    // v1.9 — atención inmediata y lo que la resuelve
    case 'atencion.requerida': {
        const ref = typeof d.ref_id === 'string' ? d.ref_id.trim().slice(0, 200) : '';
        if (!ref) return null;
        // v1.12: una tarea terminada que conviene mirar no es una aprobación pendiente: destello «Tarea lista», sin píldora ámbar
        if (claseAtencion(d.tipo) === 'tarea') return {tipo: 'tarea-fin', id: ref, resultado: 'ok'};
        return {tipo: 'atencion', ref, clase: claseAtencion(d.tipo), titulo: corta(limpiar(d.titulo), MAX_TITULO_ATENCION)};
    }
    case 'atencion.resuelta':
        return typeof d.ref_id === 'string' && d.ref_id ? {tipo: 'atencion-fin', ref: d.ref_id} : null;
    case 'delegacion.solicitud': case 'archivos.eliminar.solicitud': case 'sistema.cambio.solicitud': case 'estudio.solicitud': {
        const ts = Number(d.caduca_ts);
        return typeof d.solicitud_id === 'string' && Number.isFinite(ts) && ts > 0 ? {tipo: 'atencion-caduca', ref: d.solicitud_id, caducaTs: ts} : null;
    }
    case 'ejecutor.solicitud': {   // v1.14: `caduca_ts` es aditivo; sin él, 5 min desde que llega
        const ts = Number(d.caduca_ts);
        if (typeof d.solicitud_id !== 'string' || !d.solicitud_id) return null;
        return {tipo: 'atencion-caduca', ref: d.solicitud_id, caducaTs: Number.isFinite(ts) && ts > 0 ? ts : Date.now() / 1000 + CADUCA_EJECUTOR_S};
    }
    case 'turno.pregunta':
        return typeof d.pregunta_id === 'string' ? {tipo: 'atencion-pregunta', ref: d.pregunta_id, turnoId: d.turno_id ?? null} : null;
    case 'archivos.eliminar.fin':
        return typeof d.solicitud_id === 'string' ? {tipo: 'atencion-fin', ref: d.solicitud_id} : null;
    case 'sistema.cambio.fin':
        return {tipo: 'atencion-fin', ref: typeof d.solicitud_id === 'string' ? d.solicitud_id : null, clase: 'sistema'};
    case 'delegacion.progreso': case 'delegacion.fin':
        return {tipo: 'atencion-fin', ref: null, clase: 'delegacion'};
    case 'estudio.progreso': case 'estudio.fin':
        return {tipo: 'atencion-fin', ref: null, clase: 'estudio'};
    // v1.12 — tareas en segundo plano: solo importa el fin (durante la tarea la isla no muestra nada)
    case 'tarea.fin':
        return typeof d.tarea_id === 'string' && d.tarea_id ? {tipo: 'tarea-fin', id: d.tarea_id.slice(0, 100), resultado: String(d.resultado || '')} : null;
    // v1.19 — escucha continua (solo el estado: las tarjetas y las pistas no son de la isla)
    case 'escucha.estado':
        return escuchaDe(d);
    case 'rms':
        return typeof d.rms === 'number' ? {tipo: 'envelope', frames: [{t: null, rms: Math.min(1, Math.max(0, d.rms))}]} : null;
    }
    return null;
}

// Estado de la isla. `aplicar(ev)` devuelve true si cambió algo visible.
export class ModeloIsla {
    constructor() {
        this.reiniciar(); this.fase = 'oculta'; this.vacio = false; this.reunion = null; this.consejo = null; this.actaFin = null;
        this.atencion = new Map();    // v1.9: ref_id → {clase, titulo, caducaTs, turnoId}
        this.caducas = new Map();     // ref_id → caduca_ts de la solicitud (puede llegar antes o después del aviso)
        this.turnosPregunta = new Map();   // pregunta_id → turno_id (turno.pregunta puede llegar antes o después del aviso)
        this.tareasAvisadas = new Set();   // v1.12: tarea_id ya anunciadas («Tarea lista» una sola vez por tarea)
        this.tareaPendiente = false;       // v1.12: destello aplazado hasta que acabe el turno en curso
        this.escucha = null;               // v1.19: {continua, estado, app, motivo} del último escucha.estado
    }

    // Fase de reposo: la píldora de atención (v1.9) si hay algo pendiente; si no, la de la reunión; si no, la de la escucha (v1.19); si no, oculta
    get reposo() { return this.atencion.size ? 'atencion' : this.reunion ? 'reunion' : this.escuchando ? 'escucha' : 'oculta'; }
    /** v1.19: ¿la escucha continua está oyendo ahora (no apagada ni en pausa por una reunión)? */
    get escuchando() { return this.escucha?.estado === 'escuchando'; }
    get textoEscucha() { return textoEscuchaIsla(this.escucha); }

    // v1.9: solicitudes pendientes, de la más antigua a la más reciente
    get pendientes() { return [...this.atencion.values()]; }
    get textoAtencion() { return textoAtencion(this.pendientes); }

    // Quita lo caducado; true si cambió algo visible
    caducar(ahoraS) {
        let c = false;
        for (const [ref, a] of this.atencion) if (a.caducaTs <= ahoraS) { this.atencion.delete(ref); c = true; }
        for (const [ref, ts] of this.caducas) if (ts <= ahoraS) this.caducas.delete(ref);
        for (const ref of this.turnosPregunta.keys()) if (!this.atencion.has(ref) && this.turnosPregunta.size > 20) this.turnosPregunta.delete(ref);
        return c && this._trasResolver();
    }
    // Próxima caducidad (s UNIX) o null
    get proximaCaducidad() { let m = null; for (const a of this.atencion.values()) if (m === null || a.caducaTs < m) m = a.caducaTs; return m; }

    _trasResolver() {
        if (this.fase === 'atencion') { this.fase = this.reposo; return true; }
        return false;
    }
    _resolver(pred) {
        let c = false;
        for (const [ref, a] of this.atencion) if (pred(ref, a)) { this.atencion.delete(ref); c = true; }
        return c && (this._trasResolver() || this.fase === 'atencion');
    }
    // turno nuevo: responde (por voz o texto) a las preguntas pendientes de otro turno
    _turnoNuevo(turnoId) {
        if (!turnoId) return false;
        return this._resolver((_r, a) => a.clase === 'pregunta' && a.turnoId && a.turnoId !== turnoId);
    }

    // Vuelve al reposo (al acabar una fase de salida). v1.12: si una tarea terminó durante el turno, ahora toca su destello.
    descansar() {
        this.fase = this.reposo; this.reiniciar(); this.consejo = null; this.actaFin = null;
        if (this.tareaPendiente) { this.tareaPendiente = false; if (!this.reunion && ['oculta', 'atencion'].includes(this.fase)) this.fase = 'tarea'; }
    }

    // Segundos de reunión hasta `ahoraS` (segundos UNIX)
    segundosReunion(ahoraS) { return this.reunion?.inicioTs ? Math.max(0, ahoraS - this.reunion.inicioTs) : 0; }

    reiniciar(turnoId = null) {
        this.turnoId = turnoId; this.transcripcion = ''; this.oraciones = []; this.vacio = false;
    }

    get respuesta() { return this.oraciones.filter(Boolean).join(' '); }

    get enTurno() { return ['escuchando', 'pensando', 'hablando'].includes(this.fase); }

    // Fases en las que la isla está «libre» (puede abrir un turno o un consejo encima)
    get libre() { return ['oculta', 'reunion', 'fin', 'rechazado', 'aviso', 'consejo', 'acta', 'atencion', 'tarea', 'escucha'].includes(this.fase); }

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
        case 'inicio': {
            const resp = this._turnoNuevo(ev.turnoId);
            if (ev.turnoId !== this.turnoId) {
                this.reiniciar(ev.turnoId);
                return this.fase !== 'oculta' || resp;
            }
            return resp;
        }
        case 'transcripcion':
            this._turnoNuevo(ev.turnoId);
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
            if (['oculta', 'rechazado', 'reunion', 'consejo', 'acta', 'atencion', 'tarea', 'escucha'].includes(this.fase)) return false;
            this.vacio = ev.resultado === 'vacio';
            return this._a('fin');
        case 'estado':
            return this._estado(ev);
        case 'reunion':
            if (ev.activa) {
                const nueva = this.reunion?.id !== ev.id;
                this.reunion = {id: ev.id, titulo: ev.titulo, inicioTs: ev.inicioTs ?? this.reunion?.inicioTs ?? null, sistema: ev.sistema};
                if (this.fase === 'oculta' || this.fase === 'escucha') { this.fase = 'reunion'; return true; }
                return nueva && this.fase === 'reunion';
            }
            if (!this.reunion || (ev.id && ev.id !== this.reunion.id)) return false;
            this.reunion = null;
            if (this.fase === 'reunion' || this.fase === 'consejo') { this.descansar(); return true; }
            return false;
        case 'consejo':
            // solo la prioridad 1 expande la isla, y nunca encima de un turno en curso
            if (!this.reunion || (ev.id && ev.id !== this.reunion.id) || ev.prioridad !== 1) return false;
            if (!['reunion', 'consejo', 'oculta', 'atencion', 'escucha'].includes(this.fase)) return false;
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
        // v1.9 — atención inmediata
        case 'atencion': {
            const ahora = ev.ahoraS ?? Date.now() / 1000;
            const prev = this.atencion.get(ev.ref);
            const caducaTs = this.caducas.get(ev.ref) ?? prev?.caducaTs ?? ahora + (ev.clase === 'pregunta' ? CADUCA_PREGUNTA_S : ev.clase === 'ejecutor' ? CADUCA_EJECUTOR_S : CADUCA_ATENCION_S);
            this.atencion.delete(ev.ref);   // la más reciente, al final
            this.atencion.set(ev.ref, {clase: ev.clase, titulo: ev.titulo, caducaTs, turnoId: prev?.turnoId ?? this.turnosPregunta.get(ev.ref) ?? null});
            if (['oculta', 'reunion', 'tarea', 'escucha'].includes(this.fase)) { this.fase = 'atencion'; return true; }
            return this.fase === 'atencion';   // durante un turno se verá al acabar (descansar → reposo)
        }
        case 'atencion-caduca': {
            this.caducas.set(ev.ref, ev.caducaTs);
            const a = this.atencion.get(ev.ref);
            if (a) a.caducaTs = ev.caducaTs;
            return false;
        }
        case 'atencion-pregunta': {
            if (ev.turnoId) { this.turnosPregunta.set(ev.ref, ev.turnoId); if (this.turnosPregunta.size > 50) this.turnosPregunta.delete(this.turnosPregunta.keys().next().value); }
            const a = this.atencion.get(ev.ref);
            if (a && ev.turnoId) a.turnoId = ev.turnoId;
            return false;
        }
        case 'atencion-fin':
            if (ev.ref) { this.caducas.delete(ev.ref); return this._resolver((ref) => ref === ev.ref); }
            return this._resolver((_r, a) => a.clase === ev.clase);
        // v1.12 — «Tarea lista» (solo resultado ok; una vez por tarea; nunca en reunión ni encima de un turno)
        case 'tarea-fin':
            if (ev.resultado !== 'ok' || this.tareasAvisadas.has(ev.id)) return false;
            this.tareasAvisadas.add(ev.id);
            if (this.tareasAvisadas.size > 50) this.tareasAvisadas.delete(this.tareasAvisadas.values().next().value);
            if (this.reunion) return false;   // en reunión, en silencio: ni voz ni destello
            if (this.enTurno || ['fin', 'rechazado', 'consejo', 'acta', 'aviso'].includes(this.fase)) { this.tareaPendiente = true; return false; }
            return this._a('tarea') || true;
        // v1.19 — escucha continua: la píldora «Escuchando» es el reposo mientras oye
        case 'escucha': {
            const antes = this.textoEscucha, oia = this.escuchando;
            this.escucha = {continua: ev.continua, estado: ev.estado, app: ev.app, motivo: ev.motivo};
            if (this.escuchando && this.fase === 'oculta') { this.fase = 'escucha'; return true; }
            if (!this.escuchando && this.fase === 'escucha') { this.fase = this.reposo; return true; }
            return this.fase === 'escucha' && (antes !== this.textoEscucha || oia !== this.escuchando);
        }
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
