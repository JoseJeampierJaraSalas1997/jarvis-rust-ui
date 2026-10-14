// v1.16 — Pantalla flotante de Jarvis (ventana Tauri «holo», título `jarvis-holo`): lógica pura (la prueban tests/holo.test.mjs).
// En GNOME Wayland una app no puede ponerse «siempre encima» ni en todos los escritorios (xdg-shell no lo permite y mutter ignora
// el always_on_top de GTK): la extensión reconoce la ventana y llama a `make_above()` y `stick()`. Wayland tampoco deja a la app saber
// ni elegir su posición: la extensión la recuerda (`<config>/jarvis-ui/holo-pos.json`) y la restaura al volver a aparecer.

export const TITULO_HOLO = 'jarvis-holo';

/** ¿Es la ventana holo? Por título exacto, o por wm_class/instancia `jarvis-holo` (si algún día se pone por ventana). */
export function esHolo({titulo, wmClass, instancia} = {}) {
    const t = String(titulo || '').trim().toLowerCase();
    return t === TITULO_HOLO || [wmClass, instancia].some(x => String(x || '').toLowerCase() === TITULO_HOLO);
}

/** Posición guardada → {x, y} dentro del área de trabajo (con margen), o null si no hay o no es válida. */
export function posicionValida(json, area, tam) {
    let p;
    try { p = typeof json === 'string' ? JSON.parse(json) : json; } catch { return null; }
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    const w = Math.max(1, tam?.w || 1), h = Math.max(1, tam?.h || 1), m = 8;
    const x = Math.round(Math.min(Math.max(p.x, area.x - w + 48), area.x + area.w - 48));
    const y = Math.round(Math.min(Math.max(p.y, area.y), area.y + area.h - Math.min(h, 48) - m));
    return {x, y};
}

/** Posición por defecto: abajo a la derecha del área de trabajo. */
export function posicionInicial(area, tam) {
    return {x: area.x + area.w - tam.w - 24, y: area.y + area.h - tam.h - 24};
}
