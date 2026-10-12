# ui-tauri A+B: build y medición (2026-10-12, 17:58–18:00 PET)
Contexto: jarvis-voz estable (activo desde 17:52:18, NRestarts=0); gemma4:12b-it-qat cargado (llama-server 7786 MiB) + python Jarvis 1096 MiB; VRAM base 8948/12288 MiB.
Frontend = prototipo.html de 3D y Diseño (Three r160 + bloom vendorizados, sin CDN), estado `speaking`, 15 muestras de 1 s por corrida (nvidia-smi 1 Hz, RSS = ui-tauri + hijos WebKit).
Build: release, nice -n 19, OK en 262 s (4m22s; parcialmente incremental tras dos intentos interrumpidos, NO es build en frío); incremental 20 s. Binario ui-tauri 7 375 024 B (7.0 MiB, strip), sim-bus 443 048 B. Paquete .deb/AppImage: NO MEDIDO (no se ejecutó `tauri bundle`; no hay tauri-cli).

| Corrida | Env | FPS med (min) | GPU % med (max) | VRAM total med / max (MiB) | RSS med / max (MiB) |
|---|---|---|---|---|---|
| Wayland 60 | __NV_DISABLE_EXPLICIT_SYNC=1 | 59.8 (47.0) | 24 (49) | 8948 / 8948 | 551 / 563 |
| XWayland 60 | + GDK_BACKEND=x11 | 59.8 (53.0) | 22 (99)* | 9059 / 10691* | 524 / 540 |
| Wayland bajo consumo (?low) | __NV_DISABLE_EXPLICIT_SYNC=1 | 21.9 (4.5) | 32 (41)* | 8948 / 9059 | 538 / 565 |
| XWayland bajo consumo | + GDK_BACKEND=x11 | 21.9 (20.9) | 22 (43) | 8948 / 10691* | 508 / 510 |

\* Contaminado: durante las corridas apareció otro proceso GPU ajeno (`.venv-train/bin/python`, 304 MiB, PID 351643, ya terminado) y picos de VRAM de 9257–10691 MiB no atribuibles a la UI. La VRAM de WebKit NO aparece por proceso en nvidia-smi (contexto gráfico; ui-tauri y WebKitWebProcess sí cargan libs NVIDIA, sin llvmpipe). En Wayland 60 la VRAM total no se movió (delta 0 MiB a resolución de 1 s).
- Bajo consumo: el objetivo era 30 fps y se midieron 21.9 fps de mediana (frame-skip de rAF del prototipo). El GPU % no bajó frente a 60 fps (posible contaminación), así que hay que repetirlo.
- Arrancó sin WEBKIT_DISABLE_DMABUF_RENDERER (no hizo falta). La ventana quedó viva las 4 corridas; no hubo errores en stderr.
- NO MEDIDO: latencia audio→animación (el prototipo de 3D y Diseño no consume el bus; el harness está en bus.html/main.js), transparencia y always-on-top en Wayland/XWayland (no hubo tiempo para revisarlos a mano), rAF parado con ventana oculta, tamaño del paquete, build en frío, ni bevy/egui/slint.

## Repetición limpia (18:00:35–18:01:42 PET)
Antes y durante cada corrida (sondeo a 1 Hz) solo había en la GPU llama-server (gemma4, 7786 MiB) y el python de Jarvis (1096 MiB). Ningún proceso ajeno. 15 muestras de 1 s, estado speaking.

| Corrida | FPS med (min) | GPU % med (max) | VRAM total med / max (MiB) | RSS med / max (MiB) | GPU % base antes de abrir |
|---|---|---|---|---|---|
| Wayland 60 (1.ª tanda, limpia) | 59.8 (47.0) | 24 (49) | 8948 / 8948 | 551 / 563 | 2 |
| XWayland 60 (r2) | 44.8 (36.0) | 19 (28) | 8948 / 8948 | 507 / 512 | 9 |
| Wayland bajo consumo (r2) | 21.9 (20.9) | 13 (54) | 8948 / 8948 | 539 / 542 | 16 |
| XWayland bajo consumo (r2) | 21.9 (20.9) | 26 (47) | 8948 / 8948 | 514 / 516 | 35 |

Notas:
- La UI no sube la VRAM total en ninguna corrida limpia: delta de 0 MiB a resolución de 1 s y granularidad de nvidia-smi. Los picos de la 1.ª tanda eran ajenos.
- XWayland a 60 fps no sostiene 60 fps en la r2 (44.8 de mediana). En la 1.ª tanda, contaminada, dio 59.8: el resultado es inestable.
- El bajo consumo da 21.9 fps, no los 30 fps objetivo. Es un bug de throttle del prototipo: `1000/LOW_FPS-1` con frames de rAF de ~16.7 ms.
- El GPU % es global y la GPU no estaba ociosa antes de cada corrida (columna base). Ese GPU % no es atribuible solo a la UI, y el ahorro del bajo consumo en GPU queda sin demostrar.
