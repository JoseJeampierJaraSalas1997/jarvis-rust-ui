// v1.13 — Política de fotogramas de la esfera (consumo de CPU). Con la app abierta en reposo la escena se pintaba a 60 fps sin
// parar (~100 % de un núcleo). Ahora:
//  · ventana oculta o minimizada → 0 (bucle parado; nada se pinta);
//  · sin foco y en reposo (inactivo, pausado, error) → 0: queda el último fotograma, quieto;
//  · reposo con foco → 20 fps (la esfera respira despacio: no necesita más) y, si nadie toca la app (ratón, teclado, rueda) en
//    QUIETO_MS y Jarvis no ha hecho nada, 12 fps («reposo quieto»: la rotación es de 0,05 rad/s, a 12 fps no se nota el paso);
//  · pensando → 30 fps; escuchando / hablando / urgente → 60 (tope de requestAnimationFrame: la voz manda);
//  · «reducir animaciones»: en reposo 0 (imagen fija) y activa como mucho 30; bajo consumo: como mucho 30.
// Un estado activo se pinta aunque la ventana no tenga el foco (Jarvis te contesta mientras miras otra cosa); minimizada u oculta, no.
// La escena añade un margen de «asentamiento» tras cada cambio (para que las transiciones de color terminen) antes de parar.
// Sin dependencias: se prueba con `node tests/v113.test.mjs`.
export const FPS = {activo: 60, pensando: 30, reposo: 20, quieto: 12, rm: 30, low: 30};
export const QUIETO_MS = 30000;
const ACTIVOS = new Set(['listening', 'speaking', 'urgente']);

/** Estado de escena (idle|listening|thinking|speaking|urgente|pausado|error) + ventana → fps objetivo (0 = no pintar). */
export function fpsObjetivo({estado = 'idle', foco = true, visible = true, rm = false, low = false, quieto = false} = {}) {
  if (!visible) return 0;
  const activo = ACTIVOS.has(estado), pensando = estado === 'thinking';
  if (!activo && !pensando) return foco && !rm ? (quieto ? FPS.quieto : FPS.reposo) : 0;
  let f = activo ? FPS.activo : FPS.pensando;
  if (rm) f = Math.min(f, FPS.rm);
  if (low) f = Math.min(f, FPS.low);
  return f;
}

/** Texto corto para el registro de depuración. */
export const describir = (o) => `${o.estado}${o.foco ? '' : ' sin-foco'}${o.visible ? '' : ' oculta'}${o.rm ? ' rm' : ''}${o.low ? ' low' : ''}${o.quieto ? ' quieto' : ''} → ${fpsObjetivo(o)} fps`;
