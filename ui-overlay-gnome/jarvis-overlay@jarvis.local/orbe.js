// Orbe holográfico: capas pintadas con Cairo UNA vez (texturas cacheadas) y animadas solo con
// transformaciones de Clutter (giro, escala, opacidad) en la GPU. Por cuadro no se rasteriza nada:
// el coste es el de componer 6 texturas pequeñas.
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Cairo from 'cairo';

const CIAN = [0.0, 0.86, 1.0], AMBAR = [1.0, 0.72, 0.22];
const TAU = 2 * Math.PI;

// Cada capa: función de pintado (cr, cx, cy, R, [r,g,b])
const CAPAS = {
    halo(cr, cx, cy, R, [r, g, b]) {
        const gr = new Cairo.RadialGradient(cx, cy, 0, cx, cy, R);
        gr.addColorStopRGBA(0, r, g, b, 0.42);
        gr.addColorStopRGBA(0.5, r, g, b, 0.12);
        gr.addColorStopRGBA(1, r, g, b, 0);
        cr.setSource(gr); cr.arc(cx, cy, R, 0, TAU); cr.fill();
    },
    exterior(cr, cx, cy, R, [r, g, b]) {   // anillo punteado
        cr.setLineWidth(Math.max(0.6, R * 0.035)); cr.setSourceRGBA(r, g, b, 0.5);
        for (let k = 0; k < 14; k++) {
            const a0 = k * TAU / 14;
            cr.newSubPath(); cr.arc(cx, cy, R * 0.9, a0, a0 + 0.2); cr.stroke();
        }
    },
    interior(cr, cx, cy, R, [r, g, b]) {   // 3 arcos
        cr.setLineWidth(Math.max(0.9, R * 0.06)); cr.setSourceRGBA(r, g, b, 0.9);
        for (let k = 0; k < 3; k++) {
            const a0 = k * TAU / 3;
            cr.newSubPath(); cr.arc(cx, cy, R * 0.7, a0, a0 + 1.35); cr.stroke();
        }
    },
    particulas(cr, cx, cy, R, [r, g, b]) {
        for (let i = 0; i < 9; i++) {
            const ai = i * TAU / 9 + (i % 3) * 0.4;
            const ri = R * (0.5 + 0.38 * ((i * 37 % 10) / 10));
            const si = Math.max(0.6, R * (0.035 + 0.02 * (i % 3)));
            cr.setSourceRGBA(0.6 + r * 0.4, 0.6 + g * 0.4, 1, 0.45 + 0.5 * ((i * 53 % 7) / 7));
            cr.arc(cx + ri * Math.cos(ai), cy + ri * Math.sin(ai), si, 0, TAU); cr.fill();
        }
    },
    onda(cr, cx, cy, R, [r, g, b]) {   // anillo ondulado: al escalarlo/girarlo «respira» con la voz
        cr.setLineWidth(Math.max(0.8, R * 0.05)); cr.setSourceRGBA(r, g, b, 0.8);
        for (let i = 0; i <= 72; i++) {
            const th = i / 72 * TAU, rr = R * (0.52 + 0.07 * Math.sin(5 * th) * Math.sin(3 * th + 1));
            const x = cx + rr * Math.cos(th), y = cy + rr * Math.sin(th);
            if (i === 0) cr.moveTo(x, y); else cr.lineTo(x, y);
        }
        cr.closePath(); cr.stroke();
    },
    nucleo(cr, cx, cy, R, [r, g, b]) {
        const rc = R * 0.34;
        const gr = new Cairo.RadialGradient(cx - rc * 0.3, cy - rc * 0.35, rc * 0.05, cx, cy, rc);
        gr.addColorStopRGBA(0, 1, 1, 1, 0.97);
        gr.addColorStopRGBA(0.4, 0.4 + r * 0.6, 0.4 + g * 0.6, 0.45 + b * 0.55, 0.88);
        gr.addColorStopRGBA(1, r * 0.3, g * 0.45, b * 0.6, 0);
        cr.setSource(gr); cr.arc(cx, cy, rc, 0, TAU); cr.fill();
    },
};

// Velocidad de giro (rad/s) y respiración por fase
const VEL = {escuchando: 1.0, pensando: 0.35, hablando: 0.8, fin: 0.25, rechazado: 0.6, aviso: 0.4};

export class Orbe {
    constructor(tam) {
        this.actor = new St.Widget({style_class: 'jarvis-isla-orbe', width: tam, height: tam,
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
        this._color = CIAN; this._ang = 0; this._t = 0;
        this._capas = {};
        for (const [nombre, pintar] of Object.entries(CAPAS)) {
            const a = new St.DrawingArea({x_expand: true, y_expand: true});
            a.set_pivot_point(0.5, 0.5);
            a.connect('repaint', area => {
                const cr = area.get_context(), [w, h] = area.get_surface_size();
                cr.setOperator(Cairo.Operator.ADD);
                pintar(cr, w / 2, h / 2, Math.min(w, h) / 2, this._color);
                cr.$dispose();
            });
            this.actor.add_child(a);
            this._capas[nombre] = a;
        }
    }

    set ambar(v) {
        const c = v ? AMBAR : CIAN;
        if (c === this._color) return;
        this._color = c;
        for (const a of Object.values(this._capas)) a.queue_repaint();   // una vez, al cambiar de color
    }

    // fase, nivel 0..1 (voz), dt en s. Solo transformaciones: nada se vuelve a pintar.
    cuadro(fase, nivel, dt) {
        this._t += dt;
        const t = this._t, resp = (hz, d = 0) => 0.5 + 0.5 * Math.sin(t * TAU * hz + d);
        let p;
        if (fase === 'hablando' || fase === 'fin') p = Math.max(nivel, fase === 'fin' ? 0.08 * resp(0.4) : 0.05);
        else if (fase === 'escuchando') p = 0.18 + 0.32 * resp(1.1);
        else if (fase === 'pensando') p = 0.12 + 0.25 * resp(0.45);
        else if (fase === 'rechazado') p = 0.3 + 0.4 * resp(2.2);
        else p = 0.15;
        this._ang += dt * (VEL[fase] ?? 0.5) * (1 + nivel * 1.5) * 2.2;
        const g = 180 / Math.PI, c = this._capas;
        c.interior.rotation_angle_z = (this._ang * g) % 360;
        c.exterior.rotation_angle_z = (-this._ang * 0.6 * g) % 360;
        c.particulas.rotation_angle_z = (this._ang * 0.7 * g) % 360;
        c.onda.rotation_angle_z = (this._ang * 1.6 * g) % 360;
        const so = 0.9 + 0.35 * p;
        c.onda.set_scale(so, so); c.onda.opacity = Math.round(120 + 135 * Math.min(1, p * 1.4));
        const sn = 0.8 + 0.4 * p;
        c.nucleo.set_scale(sn, sn);
        const sh = 0.85 + 0.25 * p;
        c.halo.set_scale(sh, sh); c.halo.opacity = Math.round(150 + 105 * Math.min(1, p * 1.5));
        c.interior.set_scale(1 + 0.06 * p, 1 + 0.06 * p);
        c.particulas.opacity = Math.round(170 + 85 * resp(0.7));
    }

    // Pose estática (animaciones reducidas)
    reposo() {
        for (const a of Object.values(this._capas)) { a.rotation_angle_z = 0; a.set_scale(1, 1); a.opacity = 255; }
    }
}
