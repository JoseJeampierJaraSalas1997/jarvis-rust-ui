# Jarvis Isla — extensión GNOME Shell 50 (`jarvis-overlay@jarvis.local`)

Una «isla holográfica» al estilo de la Dynamic Island del iPhone. Aparece arriba al centro, justo bajo el panel superior, encima de cualquier app, cuando dices «Jarvis». Implementa el contrato `wt-app/docs/ipc/contrato-app-v1.md` §v1.5, el estado compacto de reunión de §v1.8 y la atención inmediata de §v1.9.

| Fase | Qué se ve | Cuándo |
|---|---|---|
| reposo | nada (actor oculto: sin temporizadores ni timeline) | por defecto |
| escuchando | píldora negra compacta con un orbe cian que late y el texto «Te escucho…» | `despertar.detectado`, o `estado.cambio` → `escuchando` con `motivo:"grabando"` (o en modo ptt/oneshot) |
| pensando | el orbe gira más lento y «respira»; «Pensando…». Si llega `turno.transcripcion`, se ve en una línea, con elipsis | `estado.cambio` → `pensando` |
| hablando | la isla se expande (ancho y alto con un *ease-out-back* de 320 ms, con un rebote leve tipo spring) y muestra la respuesta hablada (`turno.oracion` con `hablada:true`, o sin el campo). El orbe se mueve con `tts.envelope`, sincronizado por `t_mono_ns` | `estado.cambio` → `hablando` |
| fin | mantiene la respuesta unos 4 s (`ocultar-tras-ms`) y luego se contrae y se desvanece. Con `turno.fin` `vacio`: «No te escuché» durante 1,4 s | `turno.fin` / `estado.cambio` → `inactivo` |
| rechazado | destello ámbar «No reconocí tu voz» durante 1,8 s | `despertar.rechazado` (`voz_no_reconocida`) o `turno.fin` `rechazado` |
| reunión (v1.8) | píldora pequeña «● Reunión · mm:ss» (punto rojo fijo, sin orbe) mientras dure la reunión; es el reposo en vez de ocultarse | `reunion.estado` `activa:true` (o la `resp` de `reunion.estado`, que la isla pide al conectar) |
| consejo (v1.8) | se expande ~6 s con «CONSEJO · RIESGO» y el texto (ámbar en riesgo / compromiso sin dueño), sin sonido, y vuelve a la píldora | `reunion.consejo` de prioridad 1 (las 2–3 no la tocan; nunca encima de un turno) |
| acta (v1.8) | «Acta guardada · 42:10» unos 3,5 s y se oculta | `reunion.fin` |
| atención (v1.9) | píldora **ámbar** persistente «Necesito tu aprobación: Mover 4 elementos a la Papelera» («Tengo una pregunta: …» para las preguntas; «(2)» si hay varias), con un punto ámbar fijo y sin orbe. Va por delante de la píldora de la reunión; un turno la tapa y vuelve al acabar. Se muestra aunque `auto-mostrar` esté apagado | `atencion.requerida` hasta que se resuelve: `atencion.resuelta {ref_id}`, `archivos.eliminar.fin` (por `solicitud_id`), `sistema.cambio.fin`, `delegacion.progreso/fin`, `estudio.progreso/fin`, el turno siguiente si era una pregunta, o la caducidad (`caduca_ts` de su solicitud; si no se conoce, 10 min; preguntas, 5 min) |

- **Clic** en la isla: si la app Jarvis ya está abierta (minimizada o detrás) la **enfoca** (`Main.activateWindow`); si no, la abre (`~/jarvis-personal/wt-app/scripts/jarvis-app`, se cambia con la clave `app-comando`). En la píldora de atención el clic no la resuelve: sigue hasta que respondas.
- **Atención al frente** (v1.9, clave `atencion-al-frente`, activada por defecto): con una solicitud nueva, si la app Jarvis está abierta pero minimizada o detrás, la isla la trae al frente. En Wayland una app no puede quitarse el minimizado ni tomar el foco por sí misma (su `request_user_attention` solo deja el aviso «Jarvis está listo»), así que lo hace el shell. Si no quieres que te cambie de ventana, desactívala: queda solo la píldora ámbar.
- **No se muestra** mientras la ventana enfocada sea la app Jarvis (`wm_class`/app-id `ui-tauri` o `local.jarvis.app`, o título «Jarvis»). Si cambias a otra ventana a mitad de un turno, la isla reaparece.
- En manos libres o wake, el `escuchando` «de espera» (sin `motivo:"grabando"`) **no** abre la isla. Un `baja_confianza` tampoco.
- **Reducir animaciones** (Accesibilidad → «Reducir animación», `enable-animations=false`): sin timeline; el orbe queda estático y los cambios de tamaño son instantáneos.
- **Reunión** (v1.8): las preguntas durante la reunión se responden en silencio (`turno.oracion` con `hablada:false`); la isla las
  muestra como texto («JARVIS · EN SILENCIO») y las deja ~9 s antes de volver a la píldora. Fuera de una reunión las oraciones no
  habladas (código, tablas) se siguen ignorando. La transcripción y las notas de la reunión no se pintan en la isla. Consumo: la
  píldora no tiene timeline (el orbe no anima); solo un temporizador de 1 Hz para el cronómetro, que existe únicamente con la píldora
  visible. Si el bus cae, la píldora se quita (al reconectar se vuelve a pedir `reunion.estado`).
- **Privacidad**: la transcripción y la respuesta solo se pintan; nunca van al log. La propiedad D-Bus `Diagnostico` no incluye textos. Como no declara `session-modes`, GNOME desactiva la extensión al bloquear la pantalla, así que la isla nunca aparece sobre la pantalla de bloqueo.

## Diseño técnico

- `isla.js`: lógica pura (normaliza los eventos bus-v1 y gestiona la máquina de fases). Se prueba con Node: `node --test tests/*.test.mjs`.
- `orbe.js`: el orbe tiene 6 capas (halo, anillo punteado, arcos, partículas, onda y núcleo) pintadas con Cairo **una sola vez**. Por cuadro solo cambian el giro, la escala y la opacidad de las capas (transformaciones de Clutter en la GPU), así que no se rasteriza nada en cada frame.
- `extension.js`: actor `St` en `Main.layoutManager.uiGroup` (por encima de las ventanas). Usa un `Clutter.Timeline` ligado al reloj de cuadros del compositor, que **solo existe mientras la isla está visible**, y `ease()` para las transiciones (respeta solo «reducir animaciones»).
- **Bus**: cliente NDJSON de `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock` (`hola` con `suscribir: estado.*, tts.*, turno.*, despertar.*, reunion.*` y, desde v1.9, `atencion.*, delegacion.*, archivos.*, sistema.*, estudio.*` para saber cuándo se resuelve una solicitud;
  tras la respuesta a `hola` manda `reunion.estado {}`; un backend sin v1.8 responde con error y se ignora).
  - Reconexión con *backoff* de 0,25 s a 30 s. El backoff vuelve a 0,25 s solo cuando llega la respuesta a `hola`, así que un servidor que acepta y cierra la conexión no provoca un bucle rápido de reconexiones.
  - Además vigila la ruta del socket con inotify (`Gio.FileMonitor`): en cuanto el backend crea el socket, reconecta en unos 0,15 s, sin sondear.
  - Si el bus cae a mitad de un turno, la isla se cierra con normalidad.
- **Fallback D-Bus** `local.jarvis.Overlay` (`/local/jarvis/Overlay`): métodos `SetEstado(s)`, `SetRms(d)` (solo si no hay socket), `Mostrar(b)` y `Alternar()`, y propiedades `Estado`, `FuenteActiva` y `Diagnostico`.
- **Atajo** `atajo` (por defecto `<Super>space`): muestra u oculta la isla. No se registra si choca con otro atajo (fuente de entrada o IBus) salvo que actives `forzar-atajo`.

Claves GSettings (`org.gnome.shell.extensions.jarvis-overlay`): `atajo`, `forzar-atajo`, `auto-mostrar`, `ocultar-tras-ms` (4000), `socket-ruta`, `app-comando`, `atencion-al-frente` (v1.9, `true`). Las claves `tamano` y `posicion` del prototipo anterior ya no existen.

## Prueba en GNOME Shell anidado (no toca la sesión real)

```bash
nested-test/probar-isla.sh [DIR_CAPTURAS]     # ISLA_TMP=dir para el estado temporal
```

- **Aislamiento**: arranca `gnome-shell --headless --virtual-monitor 1280x720` con todo esto propio:
  - sesión D-Bus (`dbus-run-session`);
  - `XDG_*` y GSettings (keyfile);
  - una **copia** de la extensión;
  - un runtime en `$XDG_RUNTIME_DIR/jisla-XXXXXX` (se borra al terminar).
- **Bus falso**: `nested-test/bus_isla.py` se niega a usar `bus-v1.sock`.
- **Ventanas**: abre una ventana GTK de fondo (`ventana.py`) y reproduce la secuencia completa: despertar → escuchando → pensando → transcripción → hablando con envelope a 50 Hz → fin → contracción. Después prueba:
  - rechazado;
  - la app «Jarvis» enfocada;
  - turno vacío;
  - clic (con un puntero virtual);
  - reducir animaciones;
  - v1.8: una reunión de ~2 min (`--reunion-s`): transcripción alternada tú/otros, notas, consejos de los 5 tipos (prioridad 2 → sigue
    la píldora; dos de prioridad 1 → se expande ~6 s y vuelve), una pregunta respondida en silencio y el fin con acta;
  - v1.9: atención inmediata — píldora ámbar sin timeline (solo el temporizador de caducidad), persistente, tapada por un turno y de
    vuelta al acabar, dos a la vez, resuelta por su fin, por el turno siguiente (pregunta), por caducidad y con `atencion.resuelta`; clic sin
    app → `app-comando`; con la ventana «Jarvis» detrás, la isla la trae al frente. `nested-test/probar-isla.sh DIR --solo-v19` hace solo esto;
  - caída y vuelta del bus.
- **Salida**: deja capturas `isla-NN-*.png` y `isla-montaje.png`, mide la CPU del shell anidado y comprueba que el log del shell no contiene textos del turno. Resultado actual: **26/26 comprobaciones OK**. Montaje de referencia: `nested-test/capturas/isla-montaje.png`.
- Para las capturas y el `Eval` se activa `unsafe_mode` con una extensión que **solo existe dentro del entorno temporal de la prueba**.

## Instalar o actualizar en tu sesión real (hazlo tú; Wayland exige cerrar sesión)

En Wayland, GNOME Shell no puede recargar el código de una extensión ya cargada. Hay que **cerrar sesión y volver a entrar**.

```bash
cd ~/jarvis-personal/rust-bench-app/ui-overlay-gnome
# 1) (opcional) comprueba la lógica
node --test tests/*.test.mjs
# 2) copia la extensión (sustituye a la versión instalada)
DEST=~/.local/share/gnome-shell/extensions/jarvis-overlay@jarvis.local
rm -rf "$DEST" && cp -r jarvis-overlay@jarvis.local "$DEST"
glib-compile-schemas "$DEST/schemas"
# 3) cierra sesión y vuelve a entrar (Wayland). Después:
gnome-extensions enable jarvis-overlay@jarvis.local     # si no estaba habilitada
gnome-extensions info jarvis-overlay@jarvis.local       # State: ACTIVE
# 4) (opcional) limpia claves viejas del prototipo
gsettings --schemadir "$DEST/schemas" reset-recursively org.gnome.shell.extensions.jarvis-overlay
```

- **Si `~/.local/.../jarvis-overlay@jarvis.local` es un enlace simbólico** a otro worktree (p. ej. `~/jarvis-personal/rust-bench/...`), el paso 2 lo sustituye por una copia de esta rama. Si prefieres un enlace: `ln -sfn "$PWD/jarvis-overlay@jarvis.local" "$DEST"`. Recuerda volver a compilar los esquemas y cerrar sesión.
- **Comprobaciones rápidas**:
  - `gdbus call --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay --method org.freedesktop.DBus.Properties.Get local.jarvis.Overlay Diagnostico` muestra la fase, si está conectada al bus y si hay timers (en reposo: `"timeline":false,"temporizadores":[]`).
  - Errores: `journalctl --user -b -g jarvis-overlay` (no contiene textos del usuario).
- **Para que aparezca al decir «Jarvis»**, el backend debe correr con el bus (`JARVIS_BUS_V1=1`, lo hace `scripts/jarvis-app`) y con el despertar por voz de la rama `app/despertar`. Sin `despertar.detectado`, la isla se abre igualmente con PTT/oneshot (`estado.cambio` `escuchando`/`grabando`).

## Limitaciones conocidas

- Solo aparece en el **monitor principal**.
- v1.9: sin `atencion.resuelta` en el backend, una delegación, un estudio o un ajuste que el usuario **cancela** en la app no emiten ningún
  evento (`aprobado:false` → `{}`), así que la píldora sigue hasta su caducidad (10 min). Recomendado: que el backend publique
  `atencion.resuelta {ref_id}` al responder cualquier solicitud (la isla ya lo entiende). Si el bus cae, se olvidan las pendientes.
- v1.8: un consejo de prioridad 1 que llega mientras hay un turno en pantalla (escuchando, pensando o la respuesta) no se muestra en la isla; sigue en el panel de la app. El cronómetro de la píldora usa `inicio_ts` (reloj de pared del backend).
- En «escuchando» el orbe late con un pulso sintético: el bus no publica el nivel del micrófono (solo `tts.envelope` mientras habla).
- La respuesta muestra como mucho unos 170 caracteres. Si es más larga, se ve el final, con «…» delante.
- Con una app a pantalla completa la isla también aparece encima (como en el iPhone).
- La detección de la app Jarvis depende del `wm_class`/app-id `ui-tauri` o del título «Jarvis». Si el empaquetado de Tauri cambia el app-id, añádelo a `APP_JARVIS` en `extension.js`.
- **CPU medida en el shell headless**:

  | Situación | CPU |
  |---|---|
  | Reposo | ≈ 0,1–0,7 % de un núcleo, igual que sin la extensión |
  | Isla animada | ≈ 4–7 %, incluido el reloj de cuadros a 60 Hz del propio shell |
  | Píldora de reunión (reloj de 1 Hz, sin timeline) | ≈ 0,4 %, igual que en reposo |

  En el hardware real (GPU dedicada) debería ser menor. Antes de pasar a capas cacheadas, el orbe con Cairo por cuadro costaba ≈ 11 %.
