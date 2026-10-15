# Jarvis Isla — extensión GNOME Shell 50 (`jarvis-overlay@jarvis.local`)

Una «isla holográfica» al estilo de la Dynamic Island del iPhone. Aparece arriba al centro, justo bajo el panel superior, encima de cualquier app, cuando dices «Jarvis». Implementa el contrato `wt-app/docs/ipc/contrato-app-v1.md` §v1.5, el estado compacto de reunión de §v1.8, la atención inmediata de §v1.9 y el **widget de escritorio** de §v1.10 C (ver más abajo).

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

## Widget de escritorio (v1.10 C)

Además de la isla (que sigue igual para los avisos efímeros) hay un **widget persistente** tipo widget de celular, por defecto abajo a la
derecha del monitor principal (sobre el área de trabajo):

- **Tarjeta** de 300 px (negro translúcido, borde y brillo cian sutiles, como la isla) con:
  - el **orbe** (`orbe.js`, 44 px) y el **estado** (Escuchando / Pensando / Hablando / Inactivo, de `estado.cambio`; «Sin conexión» si
    el bus cae). Como en la isla, el «escuchando» de espera del modo wake/manos libres (sin `motivo:"grabando"`) cuenta como Inactivo;
  - **fecha y hora** «lun 13 oct · 15:42» (se actualiza una vez por minuto, alineada al cambio de minuto);
  - **último intercambio**: «TÚ» = `turno.transcripcion` (1 línea) y «JARVIS» = `turno.oracion` habladas (o todas en reunión) y, al
    final, `turno.respuesta.texto_completo` sin código ni Markdown (2 líneas). Ambos con elipsis;
  - **aprobaciones pendientes**: contador ámbar «2 aprobaciones pendientes». Sale del **mismo `ModeloIsla`** que la píldora ámbar
    (`atencion.requerida` y todo lo que la resuelve: `atencion.resuelta`, los `*.fin`, el turno siguiente, la caducidad…). Clic → enfoca o
    abre la app (`_abrirApp`);
  - **progreso**: «Flujo: Cierre del día · paso 2/4» (`flujo.progreso`: cuenta los `paso_id` vistos por `ejecucion_id`; N = posición del
    último paso que no está `pendiente`; «· espera tu confirmación» en ámbar; `flujo.fin` → «terminado» y se quita a los 4 s), «Estudio:
    extracción · 42 %» con una barra (`estudio.progreso`; `estudio.fin` → «Estudio terminado» 5 s) y «● Reunión 03:12» (`reunion.estado`);
  - **botones**: micrófono (`escucha.ptt {}`; se pone rojo mientras la `resp` dice `grabando:true`), «Reunión» / «Terminar reunión»
    (`reunion.iniciar {}` / `reunion.terminar {}`) y «Abrir app». Los comandos van por el socket de la extensión con `id` único
    (`widget-ptt-N`, `widget-reunion-N`); un `error` con ese `ref` muestra un aviso breve (`ocupado` → «Jarvis está ocupado» /
    «Ya hay una reunión en curso»). Sin bus: «Sin conexión con Jarvis».
- **Plegable** con «–» a una **burbuja** de 60 px con el orbe (y una insignia ámbar con el número de aprobaciones); clic en la burbuja → se
  despliega. Al plegar o desplegar conserva la esquina inferior derecha.
- **Arrastrable** con el botón principal (press/motion/release propios + `global.stage.grab`; los botones no arrastran). La posición se
  guarda en `widget-x`/`widget-y` (-1 = por defecto) y siempre se ajusta para no salirse del área de trabajo de su monitor (también con
  `monitors-changed`; si el monitor desaparece, vuelve al más cercano).
- **Dónde se ve** (`widget-modo`):
  - `encima` (por defecto): en `uiGroup` justo por encima de `global.window_group` → sobre cualquier ventana, pero por debajo del panel, la
    vista de actividades, los menús, los diálogos, las notificaciones y la isla.
  - `escritorio`: hijo del grupo de fondos (`Main.layoutManager._backgroundGroup`, dentro de `window_group`) → las ventanas lo tapan y se
    ve sobre el fondo de pantalla (al minimizar o mover las ventanas). Es lo más simple y robusto: no hay que vigilar ventanas; Mutter solo
    reordena actores de ventana y de fondo, así que el widget se queda encima de los fondos (si se añade un fondo nuevo —cambio de monitor
    o de fondo de pantalla— se vuelve a subir). Es la misma técnica que usan las extensiones de reloj de escritorio.
- **Pantalla completa** (`widget-ocultar-pantalla-completa`, activada): se oculta mientras su monitor está a pantalla completa
  (`global.display` `in-fullscreen-changed` + `get_monitor_in_fullscreen`).
- **Opacidad** (`widget-opacidad`, 30–100, 92 %).
- **Consumo en reposo ≈ 0**: el orbe del widget solo tiene `Clutter.Timeline` con actividad (escuchando/pensando/hablando) y las
  animaciones activas; con «reducir animaciones» queda estático. El único temporizador permanente es el reloj (un despertar por minuto,
  `PRIORITY_LOW`) y solo con la tarjeta desplegada y visible (plegado u oculto: ninguno). El cronómetro de la reunión (1 Hz) existe solo con
  una reunión y la tarjeta desplegada y visible; los fines de flujo/estudio y los avisos usan un único temporizador de un disparo.
- **Privacidad**: los textos solo se pintan; ni el widget ni la extensión los escriben en el log (los errores se registran sin su mensaje).
  `Diagnostico.widget` no lleva textos. Al bloquear la pantalla GNOME desactiva la extensión (no declara `session-modes`), así que el widget
  tampoco aparece en la pantalla de bloqueo.

## Tareas en segundo plano (v1.12)

- **Isla**: mientras una tarea del agente trabaja en segundo plano **no muestra nada**. Al `tarea.fin` con resultado `ok`, un **destello
  breve «Tarea lista»** (fase `tarea`, píldora compacta ~2,6 s, orbe estático, sin timeline), una sola vez por `tarea_id`. En reunión **no
  destella** (silencio, como la voz del backend). Si hay un turno en curso, el destello espera a que acabe. Error, cancelada y tiempo
  agotado no destellan. Un `atencion.requerida {tipo:"tarea.fin"}` **no** abre la píldora ámbar (no hay nada que aprobar): cuenta como el
  mismo destello.
- **Widget**: fila compacta de la tarea en curso «Investiga los precios de… · web · 02:13» (título recortado, fase corta —la herramienta:
  web, navegador, archivos, memoria…, o reintentando / redactando / en cola— y cronómetro; «(+1)» si hay más). El cronómetro comparte el
  temporizador de 1 Hz de la reunión y solo existe con una tarea en curso y la tarjeta desplegada y visible. Al terminar, aviso breve
  (~8 s) «✓ Tarea lista: …» (verde) o «✕ La tarea falló / se cortó / Tarea cancelada: …» (rojo). Al conectar el widget pide
  `tarea.listar` (un backend sin el comando responde error y se ignora, sin aviso).
- **Clic** en la fila o en el aviso → `_abrirApp('tareas')`: escribe `$XDG_RUNTIME_DIR/jarvis-ui/abrir-panel` = `{"panel":"tareas","ts"}` y
  enfoca o lanza la app, que abre su panel de tareas al arrancar o al ganar el foco (`pedido_panel` de la app; caduca a los 30 s).
- Prueba anidada: `nested-test/probar-isla.sh DIR --solo-v112` (capturas `v112-isla-*`).

## Equipo de especialistas (v1.13)

- **Widget**: si la tarea en curso es de un especialista, la fila dice quién trabaja con un **punto de su color**: «Investigador · precios
  de paneles… · web · 01:12»; en una mesa, quién habla ahora: «Mesa: habla Marketing (2/3)» (y «Mesa: síntesis» al final, sin color). El
  aviso de fin: «✓ Investigador respondió», «✕ Marketing no pudo responder», «✓ La mesa terminó: síntesis lista». Nombres y colores salen de
  `equipo.listar`, que el widget pide al conectar junto a `tarea.listar` (un backend sin él responde error: se ignora; sin catálogo, el id
  legible). Ids y colores se validan (`^[a-z0-9][a-z0-9_-]{0,63}$`, `#rrggbb`); `Diagnostico.widget.tarea` lleva solo ids y color.
- La isla no cambia: la consulta y la mesa son tareas v1.12 (destello «Tarea lista» al terminar bien).
- Prueba anidada: `nested-test/probar-isla.sh DIR --solo-v113` (capturas `v113-isla-*`).

## Ejecutar (v1.14)

- Un comando peligroso del ejecutor (`ejecutor.solicitud` + `atencion.requerida {tipo:"ejecutor.solicitud"}`) abre la misma píldora ámbar
  que v1.7/v1.9: «Necesito tu aprobación: Ejecutar: rm -rf build». Se cierra con `atencion.resuelta` (se aprobó o rechazó en la app, o el
  backend la dio por caducada) o al caducar: `caduca_ts` si el backend lo manda; si no, 5 min desde que llega (`CADUCA_EJECUTOR_S`), también
  si la atención llega antes que la solicitud. La isla no aprueba nada: hay que ir a la tarjeta de la app. `hola` suscribe solo
  `ejecutor.solicitud` (ni la salida de los procesos ni las acciones libres llegan a la extensión). Prueba: `node --test tests/isla.test.mjs`.
## Manos libres permanente (v1.15)

- **Widget**: bajo la fecha, una línea discreta «● Te escucho siempre» (verde) o «● En pausa: reunión» (coral) según
  `conversacion.continua.estado {activo, preferido, motivo?}`; apagado, nada. El widget lo pide al conectar (`conversacion.continua.estado`;
  un backend sin el comando responde error: se ignora) y la extensión se suscribe a `conversacion.*`. Sin temporizadores nuevos.
- La isla no cambia (es efímera; el indicador persistente es el widget).
- Prueba anidada: `nested-test/probar-isla.sh DIR --solo-v115` (capturas `v115-isla-*`).

## Escucha lo que yo escucho (v1.19)

- **Isla**: mientras `escucha.estado` diga `escuchando`, el reposo es una píldora pequeña **«● Escuchando · Google Chrome»** (fase `escucha`,
  punto verde fijo, borde violeta; sin timeline ni temporizadores). Es el indicador de que Jarvis oye lo que suena (también en llamadas), así
  que se ve aunque `auto-mostrar` esté apagado. Prioridad: atención > reunión > escucha (en reunión la escucha va `pausada_reunion` y manda la
  píldora de la reunión); un turno la tapa y vuelve al acabar; el atajo la oculta y la vuelve a mostrar. Clic → la app. Sin bus, se quita.
- **Widget**: línea «● Escuchando lo que suena · Spotify» / «Escucha en pausa: reunión» bajo la de manos libres y un **interruptor con
  auriculares** en la cabecera, junto a «–» (violeta encendido, `checked`; en la fila de abajo no cabe un cuarto botón cuando dice «Terminar
  reunión») → `escucha.continua {activa}` con `id` `widget-escucha-N`. Al conectar pide `escucha.estado`: un
  backend sin `escucha.*` responde `desconocido` y el botón no aparece. Si al encenderla el backend no puede (sin monitor de audio:
  `motivo:"no_disponible"`), el aviso breve lleva su `mensaje`. Plegado, la burbuja lleva un aro violeta mientras escucha.
- La extensión solo se suscribe a `escucha.estado` (ni tarjetas ni pistas llegan al shell). `escucha.ptt` (micrófono) no cambia.
- Pruebas: `node --test tests/escucha.test.mjs` (con los fixtures de `../wt-escucha` si están). No probado en el shell anidado.

## Pantalla flotante de la app (v1.16)

La app crea una segunda ventana, `holo` (título **`jarvis-holo`**): transparente, sin decoración, fuera de la barra de tareas. En X11
Tauri la pone siempre encima y en todos los escritorios; **en GNOME Wayland no**: xdg-shell no tiene «siempre encima» ni «en todos los
escritorios», mutter ignora el `always_on_top` de GTK y una app no puede saber ni elegir dónde queda su ventana. Lo hace la extensión
(`holo.js` + `_iniciarHolo` en `extension.js`):
- reconoce la ventana por **título** `jarvis-holo` (o `wm_class`/instancia, si algún día se pone por ventana: hoy Tauri comparte el
  `app_id` `ui-tauri` de la principal), en `window-created` y, como el título puede llegar tarde, en `notify::title` y `shown`;
- llama a **`make_above()`** y **`stick()`** (y de nuevo cada vez que la ventana se vuelve a mostrar: ocultarla la desmapea y mutter crea otra
  MetaWindow);
- **recuerda la posición** (`position-changed` → `~/.config/jarvis-ui/holo-pos.json`, 0,6 s después de soltarla) y la restaura con
  `move_frame` al volver a aparecer (la primera vez se intenta abajo a la derecha del área de trabajo, pero en el shell anidado mutter
  la coloca él mismo al mapearla: la primera posición la decide mutter; desde ahí se respeta la que dejes);
- la isla y el atajo «enfocar Jarvis» ignoran esa ventana (`_esJarvis` la excluye: no es «la app»).

**No se instala sola**: copia `jarvis-overlay@jarvis.local` a `~/.local/share/gnome-shell/extensions/` y reinicia la sesión (Wayland).
Sin la extensión la pantalla flotante funciona igual, pero es una ventana normal: queda debajo de la que tenga el foco y solo en su escritorio.

**Clic a través (modo orbe atenuado)**: sí es posible en Wayland. La app llama a `set_ignore_cursor_events(true)`, que tao implementa con
`gdk_window_input_shape_combine_region` (región de entrada de 1×1 px) → `wl_surface.set_input_region`, que mutter respeta: los clics pasan a
la ventana de debajo. Se activa solo con la pantalla en modo orbe y atenuada (20 s sin actividad); cualquier actividad de Jarvis (turno,
medios, proceso, confirmación) la despierta y vuelve a recibir clics. En modo completo atenuada sigue recibiendo el ratón (pasar por encima
la devuelve a opaca). Límite: con el orbe atenuado no puedes hacerle clic (hay que esperar a que Jarvis hable, usar «ponte en pantalla» o el
botón «Pantalla» de la app); la región es toda la ventana (no un círculo).

Pruebas: `node --test tests/holo.test.mjs` (reconocimiento y posición). En el shell anidado (`ui-tauri/tests/capturas_v116.py`) se comprueba
con `Shell.Eval` que mutter tiene la ventana `jarvis-holo` con `is_above()` y `is_on_all_workspaces()` a `true`.

## Control del escritorio (v1.17 B)

La extensión vive en el compositor, así que es la única pieza que en GNOME Wayland puede listar y mover ventanas, teclear y hacer clic
por Jarvis. Lo hacen `control.js` (la parte de GNOME) y `escritorio.js` (lógica pura, probada con Node). Protocolo del contrato
(`docs/ipc/contrato-app-v1.md`, «Protocolo v1.17», apartado 2; esquema y fixtures en `jarvis/ipc/schema/` de la rama del backend):

1. En el `hola`, la extensión se suscribe a **`escritorio.orden`**. Cuando el backend acepta el `hola`, manda el cmd
   **`escritorio.registrar {version, acciones}`** con las 11 acciones (→ resp `{plazo_s}`).
2. El backend publica el **evento `escritorio.orden {orden_id:"d-<10 hex>", accion, args, plazo_s}`**, solo a esta conexión.
3. La extensión responde con el **cmd `escritorio.resultado {orden_id, ok, datos?|error?:{codigo, mensaje, motivo?}}`**
   (→ resp `{aceptado}`). Las órdenes se ejecutan en serie.

| `accion` | `args` | `datos` (si `ok`) | Cómo |
|---|---|---|---|
| `ventanas` | `{}` | `{ventanas:[{id, app, titulo, pid, enfocada, minimizada, espacio, …}]}` | ventanas normales y diálogos de `global.get_window_actors()`, de la de arriba a la de abajo. `id` = `Meta.Window.get_id()` (entero), `app` = id de la app (`Shell.WindowTracker`, p. ej. `org.gnome.TextEditor`). Extra: `nombre`, `wm_class`, `maximizada`, `x`, `y`, `ancho`, `alto`, `tipo` |
| `enfocar` | `{id}` / `{app}` / `{titulo}` | `{id, ventana}` | `Main.activateWindow` (también la desminimiza); comprueba que el foco llegó (un reintento) o responde `interno`. `app` por id, nombre visible o `wm_class`; `titulo` por subcadena, sin mayúsculas ni tildes |
| `mover` | `{id, x, y, ancho, alto}` | `{ventana}` | `move_resize_frame` (antes la desmaximiza o la saca de pantalla completa) |
| `minimizar` / `maximizar` | `{id}` | `{ventana}` | `minimize()` / `maximize()` |
| `cerrar` | `{id}` | `{cerrada, editor}` | `delete(global.get_current_time())`, como el botón «×» (la app puede preguntar si guarda). Lo peligroso lo decide el backend antes |
| `teclear` | `{texto}` (≤ 2000) | `{caracteres, via, dudosos?}` | ver abajo |
| `atajo` | `{teclas:"ctrl+l"}` | `{teclas, destructivo}` | `ctrl`/`alt`/`shift`/`super` + una tecla: letras, `f1`–`f12`, nombres en inglés o español (`enter`/`intro`, `esc`, `supr`, `avpag`…) y cualquier `Clutter.KEY_*` en minúscula |
| `clic` | `{x, y, boton?, doble?}` | `{x, y, boton, ventana}` | puntero virtual: `notify_absolute_motion` + `notify_button` (píxeles lógicos) |
| `desplazar` | `{dx, dy, x?, y?}` (−20…20) | `{dx, dy}` | pasos de rueda con `notify_discrete_scroll` (dy > 0 = abajo) |
| `captura` | `{ruta, id?}` | `{ruta, ancho, alto, bytes}` | sin `id`, `Shell.Screenshot.screenshot` (pantalla entera, sin el borde cian); con `id`, el actor de la ventana (`paint_to_content` + `composite_to_stream`), sin enfocarla |

**Teclear.** Dispositivos virtuales de Clutter (`seat.create_virtual_device(KEYBOARD_DEVICE)` y `POINTER_DEVICE`):
- Si la ventana tiene un campo de texto con el método de entrada de Wayland (text-input: GTK, GNOME, Qt…), el texto se confirma con
  `Main.inputMethod.commit()`, igual que el teclado en pantalla de GNOME. Así llega cualquier Unicode (tildes, ñ, «», €, —, emoji), sin
  depender de la distribución del teclado. `\n` y `\t` se pulsan como Intro y Tab, con 80 ms a cada lado: sin esa pausa, un Intro
  podía llegar después del texto que lo sigue.
- Si no (XWayland, Chrome sin IME de Wayland…), se teclea tecla a tecla con `notify_keyval` y `Clutter.unicode_to_keysym`. Mutter añade
  Mayús o AltGr según el nivel, pero solo pulsa keysyms que existan en la distribución activa. En **latam** y **es**, á é í ó ú ü (y à,
  â…) van como tecla muerta + letra; en latam, «¿» y «¡» se pulsan por su tecla física (mutter escogía otra con nivel 4 y salía «'»).
  `dudosos` cuenta los caracteres fuera de Latin-1 (salvo €) que pueden no llegar por esta vía.
- El texto se normaliza a NFC. No se admiten caracteres de control ni invisibles (bidi, ancho cero).

**Seguridad en la extensión** (además de la política del backend):
- **Solo el bus de Jarvis.** Las órdenes solo se aceptan como *evento* de la conexión al socket local. Además, el par del socket tiene
  que tener **nuestro mismo uid** (`SO_PEERCRED` con `Gio.Socket.get_credentials`). La interfaz D-Bus `local.jarvis.Overlay` no expone
  nada de esto.
- **No teclea en ventanas de contraseña.** `teclear` y `atajo` se rechazan (`prohibido`) si la ventana enfocada es de contraseña,
  polkit o llavero: `wm_class`/app-id `gcr-prompter`, `polkit-*-authentication-agent*`, `pinentry*`, `*askpass*`, `*keyring*`,
  KeePassXC, 1Password o Bitwarden, o un diálogo (`Meta.WindowType` DIALOG/MODAL_DIALOG) cuyo título pide una contraseña. `clic` se
  rechaza si cae sobre una de esas ventanas.
- **Ni con un diálogo del shell.** Con un diálogo modal del propio shell a la vista (polkit y llavero de GNOME, «Ejecutar un comando»,
  apagar), se rechazan todas las acciones de entrada: `teclear`, `atajo`, `clic` y `desplazar`.
- **Ni secretos.** `teclear` también rechaza lo que parece un secreto: números de tarjeta (Luhn), claves privadas y tokens conocidos.
- **Pantalla bloqueada.** Si llegara una orden con la pantalla bloqueada, se responde `no_permitido` (`motivo:"bloqueado"`). En la
  práctica GNOME **desactiva la extensión al bloquear** (no declara `unlock-dialog`), así que no queda nadie que obedezca y el backend
  agota su plazo (`tiempo`).
- **Indicador visible.** Mientras Jarvis controla (desde la primera orden hasta 6 s después de la última), hay un **borde cian sutil**
  en cada monitor y abajo al centro la píldora **«Jarvis está usando tu PC · Esc para parar»**. Ninguno de los dos recibe clics.
- **Esc para parar.** Mientras dura el control, la extensión reserva **Esc** (`global.display.grab_accelerator`). Al pulsarla:
  - se para lo que esté en curso (la orden en vuelo responde `no_permitido` con `motivo:"cancelado"`);
  - se quita el aviso;
  - se rechazan las órdenes de los 4 s siguientes;
  - se manda el cmd **`pc.cancelar {}`**, el mismo «Parar» de la app y el «para» por voz, que corta el bucle de «usar la computadora».

  Una Esc que manda el propio Jarvis (`atajo "esc"`) no cancela. Al bloquear la pantalla también se cancela.
- **Capturas.** La ruta tiene que ser `<medios>/capturas/<nombre>.png`, directamente en esa carpeta y con un nombre simple, sin `..`.
  `<medios>` es la clave `medios-dir`; si está vacía, `$XDG_DATA_HOME/jarvis/medios`, la del backend.
  - La carpeta se crea con 0700 si no existe, y tiene que ser del usuario y no un enlace simbólico.
  - El archivo se crea con `G_FILE_CREATE_PRIVATE` (**0600**), nunca se sobrescribe y no sigue enlaces.
  - Sin `ruta`, se usa `escritorio-<fecha>-<aleatorio>.png`.
- **Privacidad.** Ni los textos tecleados ni los títulos de ventanas van al log. `Diagnostico` solo dice si está activo, cuántas
  órdenes van, la última acción y su código, si Esc está reservada y si hay método de entrada.

Clave GSettings nueva: `medios-dir` (s, `''`).

**Pruebas:**
- `node --test tests/escritorio.test.mjs` cubre:
  - el mapeo de teclas: tildes, ñ, mayúsculas, símbolos, €, emoji, NFD, teclas muertas en latam/es y teclas físicas;
  - los atajos y su análisis;
  - la validación de órdenes con las 11 acciones y sus rechazos;
  - las rutas de captura;
  - las ventanas protegidas, los secretos y la elección de ventana;
  - los fixtures del contrato, si la rama del backend está en `../wt-control`.
- `nested-test/probar-escritorio.sh [DIR] [--editor] [--bloqueo]` prueba en el shell anidado, aislado como `probar-isla.sh`, con la
  distribución latam y una carpeta de medios temporal. El bus falso `bus_escritorio.py` manda órdenes de verdad y valida cada mensaje,
  en los dos sentidos, contra `bus-v1.schema.json` del backend (`ESQUEMA_BUS=…`). Las ventanas GTK4 de prueba (`ventana_texto.py`)
  vuelcan a un JSON lo que les llega. Comprueba:
  - `ventanas`, `enfocar` (por título, por id, por app y una minimizada), `mover`, `maximizar`, `minimizar` y `cerrar`;
  - `teclear` por el método de entrada (texto con tildes, ñ, ¿¡, «», €, —, emoji, saltos de línea y tabuladores, exacto) y tecla a tecla
    (latam: «Hola Mundo! año ÑU á é í ó ú ü ¿? ¡sí! 123 @#», exacto);
  - `atajo` (`ctrl+a`; `ctrl+w` marcado como destructivo), `clic` izquierdo y derecho, y `desplazar`;
  - `captura` de la pantalla (1280×720) y de una ventana: 0600 y carpeta 0700. Rechaza rutas fuera, con `..`, en subcarpetas o con otra
    extensión, no sobrescribe y no sigue un enlace;
  - los rechazos de seguridad: el diálogo de llavero, el diálogo del shell y un número de tarjeta;
  - la Esc del usuario (desde otro teclado virtual) → `pc.cancelar`, también a mitad de un tecleo largo (que se corta), sin que la Esc de
    Jarvis cancele;
  - que el aviso se apaga solo;
  - con `--editor`, **gnome-text-editor** de verdad: teclear con tildes + `ctrl+s` guarda el texto exacto;
  - con `--bloqueo`, que con la pantalla bloqueada no se ejecuta nada.

  Resultado: **59/59 OK** (dos pasadas seguidas). El log del shell queda sin textos tecleados.

## Diseño técnico

- `isla.js`: lógica pura (normaliza los eventos bus-v1 y gestiona la máquina de fases). Se prueba con Node: `node --test tests/*.test.mjs`.
- `holo.js` (v1.16): reconocer la ventana `jarvis-holo` y colocarla (lógica pura).
- `escritorio.js` / `control.js` (v1.17 B): control del escritorio (lógica pura / GNOME). Ver «Control del escritorio».
- `widget.js` (v1.10): lógica pura del widget — eventos extra (`flujo.*`, `estudio.*`, `turno.respuesta`, `resp`/`error` de sus comandos),
  `ModeloWidget` (estado, último intercambio, flujos, estudio, comandos con `id` único, vencimientos; lee las aprobaciones y la reunión del
  `ModeloIsla` compartido), fecha/hora en español, recorte con elipsis, posición por defecto y ajuste al monitor. Test: `tests/widget.test.mjs`.
- `vista-widget.js` (v1.10): la parte St/Clutter del widget (tarjeta, burbuja, arrastre, capas, temporizadores).
- `ajustes.js`: GSettings tolerante a un esquema desfasado. Cada clave se comprueba con `settings_schema.has_key()`; si el esquema cargado no la tiene
  (JS nuevo con el `gschemas.compiled` de antes), se usa su valor por defecto y lo escrito queda en memoria, en vez de tumbar `enable()`
  con «GSettings key … not found» (14/10, `widget-plegado`). Las preferencias se saltan las filas de las claves que falten. Tests:
  `tests/ajustes.test.mjs` (defectos = esquema XML, claves usadas) y `tests/sintaxis.test.mjs` (todos los módulos parsean).
- `orbe.js`: el orbe tiene 6 capas (halo, anillo punteado, arcos, partículas, onda y núcleo) pintadas con Cairo **una sola vez**. Por cuadro solo cambian el giro, la escala y la opacidad de las capas (transformaciones de Clutter en la GPU), así que no se rasteriza nada en cada frame.
- `extension.js`: actor `St` en `Main.layoutManager.uiGroup` (por encima de las ventanas). Usa un `Clutter.Timeline` ligado al reloj de cuadros del compositor, que **solo existe mientras la isla está visible**, y `ease()` para las transiciones (respeta solo «reducir animaciones»).
- **Bus**: cliente NDJSON de `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock` (`hola` con `suscribir: estado.*, tts.*, turno.*, despertar.*, reunion.*`; desde v1.9, `atencion.*, delegacion.*, archivos.*, sistema.*, estudio.*` para saber cuándo se resuelve una solicitud; desde v1.10, `flujo.*` para el widget;
  tras la respuesta a `hola` manda `reunion.estado {}`; un backend sin v1.8 responde con error y se ignora).
  - Reconexión con *backoff* de 0,25 s a 30 s. El backoff vuelve a 0,25 s solo cuando llega la respuesta a `hola`, así que un servidor que acepta y cierra la conexión no provoca un bucle rápido de reconexiones.
  - Además vigila la ruta del socket con inotify (`Gio.FileMonitor`): en cuanto el backend crea el socket, reconecta en unos 0,15 s, sin sondear.
  - Si el bus cae a mitad de un turno, la isla se cierra con normalidad.
- **Fallback D-Bus** `local.jarvis.Overlay` (`/local/jarvis/Overlay`): métodos `SetEstado(s)`, `SetRms(d)` (solo si no hay socket), `Mostrar(b)` y `Alternar()`, y propiedades `Estado`, `FuenteActiva` y `Diagnostico`.
- **Atajo** `atajo` (por defecto `<Super>space`): muestra u oculta la isla. No se registra si choca con otro atajo (fuente de entrada o IBus) salvo que actives `forzar-atajo`.

Claves GSettings (`org.gnome.shell.extensions.jarvis-overlay`): `atajo`, `forzar-atajo`, `auto-mostrar`, `ocultar-tras-ms` (4000), `socket-ruta`, `app-comando`, `atencion-al-frente` (v1.9, `true`), `medios-dir` (v1.17, `''` = `$XDG_DATA_HOME/jarvis/medios`) y, para el widget (v1.10):

| Clave | Tipo | Defecto | Qué hace |
|---|---|---|---|
| `widget-mostrar` | b | `true` | Muestra el widget |
| `widget-modo` | s | `'encima'` | `encima` (sobre las ventanas) o `escritorio` (bajo las ventanas, sobre el fondo) |
| `widget-ocultar-pantalla-completa` | b | `true` | Lo oculta mientras su monitor está a pantalla completa |
| `widget-opacidad` | i (30–100) | `92` | Opacidad en % |
| `widget-x`, `widget-y` | i | `-1` | Posición (px lógicos); -1 = abajo a la derecha del monitor principal |
| `widget-plegado` | b | `false` | Plegado a la burbuja |

Todas están en las preferencias (`gnome-extensions prefs jarvis-overlay@jarvis.local`, grupo «Widget de escritorio», con un botón para restablecer la posición). Las claves `tamano` y `posicion` del prototipo anterior ya no existen.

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
  - v1.10 C: el widget — visible en reposo sin timeline y solo con el reloj (CPU medida), estado y orbe animado durante un turno, último
    intercambio, clics virtuales en el micrófono (el bus falso recibe `escucha.ptt`, responde `grabando` y luego `ocupado` → aviso), en
    «Reunión» / «Terminar reunión» (`reunion.iniciar` / `reunion.terminar`, cronómetro de 1 Hz solo durante la reunión), aprobaciones
    pendientes (contador; clic → `app-comando`), plegar con «–» y desplegar con clic en la burbuja, progreso de estudio y de flujo (y su fin
    que se quita solo), arrastre con el botón pulsado (posición comprobada con `gsettings --schemadir` de la copia), ajuste de una posición
    fuera del monitor, opacidad, pantalla completa (`make_fullscreen()` por `Eval`), modo «solo en el escritorio» y «reducir animaciones».
    `nested-test/probar-isla.sh DIR --solo-v110` hace solo el reposo y el widget (capturas `v110-widget-*.png` y `v110-widget-montaje.png`);
  - caída y vuelta del bus (el widget pasa a «Sin conexión»).
- **Salida**: deja capturas `isla-NN-*.png` e `isla-montaje.png` (y `v110-widget-*.png` / `v110-widget-montaje.png` del widget), mide la CPU del shell anidado y comprueba que el log del shell no contiene textos del turno. Resultado actual: **81/81 comprobaciones OK** (solo el widget, `--solo-v110`: **36/36**). Montaje de referencia: `nested-test/capturas/isla-montaje.png`.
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

- **No hay instalador versionado**: son estos pasos a mano. Compila siempre los esquemas sobre la copia instalada (`glib-compile-schemas "$DEST/schemas"`)
  y cierra sesión: hasta entonces GNOME sigue con el código y el esquema que cargó al entrar. Si el esquema cargado no tiene una clave que
  el JS pide, la extensión arranca con su valor por defecto y lo dice en el journal (`el esquema cargado no tiene la clave …`).
- **Si `~/.local/.../jarvis-overlay@jarvis.local` es un enlace simbólico** a otro worktree (p. ej. `~/jarvis-personal/rust-bench/...`), el paso 2 lo sustituye por una copia de esta rama. Si prefieres un enlace: `ln -sfn "$PWD/jarvis-overlay@jarvis.local" "$DEST"`. Recuerda volver a compilar los esquemas y cerrar sesión.
- **Comprobaciones rápidas**:
  - `gdbus call --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay --method org.freedesktop.DBus.Properties.Get local.jarvis.Overlay Diagnostico` muestra la fase, si está conectada al bus y si hay timers (en reposo: `"timeline":false,"temporizadores":[]`).
  - Errores: `journalctl --user -b -g jarvis-overlay` (no contiene textos del usuario).
- **Para que aparezca al decir «Jarvis»**, el backend debe correr con el bus (`JARVIS_BUS_V1=1`, lo hace `scripts/jarvis-app`) y con el despertar por voz de la rama `app/despertar`. Sin `despertar.detectado`, la isla se abre igualmente con PTT/oneshot (`estado.cambio` `escuchando`/`grabando`).

## Limitaciones conocidas

- v1.17 B (control del escritorio):
  - **Tecla a tecla** (apps sin método de entrada de Wayland: XWayland, Chrome sin `--enable-wayland-ime`) solo llega lo que tenga
    tecla en la distribución activa. En latam: «—» y los emoji no llegan; sí €, «», ñ, ¿¡ y las vocales acentuadas. Mutter avisa con
    «No keycode found for keyval» en el journal, pero la extensión no puede saberlo: lo resume `dudosos`. Las teclas muertas solo
    están para latam y es; otras distribuciones con vocales acentuadas por tecla muerta (pt, us+intl…) usan el keysym directo.
  - El texto por el método de entrada va al campo con foco de la ventana enfocada. Si la ventana acaba de abrirse, conviene `enfocar`
    antes: la última ventana mapeada se lleva el foco al aparecer.
  - `captura` de una ventana usa su actor: sin sombras de otras ventanas encima, pero sin el cursor. Una ventana minimizada no se puede
    capturar (`invalido`).
  - Con la pantalla bloqueada GNOME desactiva la extensión: el backend recibe `tiempo`, no un error explícito.
  - Esc se reserva solo mientras dura el control (hasta 6 s después de la última orden): en ese rato, una Esc del usuario para a Jarvis
    y no le llega a la app.
  - El aviso «Esc para parar» sale en el monitor principal; el borde, en todos.

- v1.10 (widget):
  - El modo `escritorio` usa `Main.layoutManager._backgroundGroup` (privado de GNOME Shell; si desapareciera, el widget cae a `encima`).
    En ese modo, con ventanas maximizadas no se ve hasta minimizarlas, y no aparece en la vista de actividades.
  - Con el modo `encima` el widget puede tapar una parte de una app (por eso es arrastrable, plegable y con opacidad).
  - El progreso de flujo cuenta los pasos que el backend ha publicado: si no publica todos como `pendiente` al empezar, M crece a medida
    que avanzan los pasos.
  - El orbe del widget en «hablando» sigue el nivel de voz de la isla (`tts.envelope`) solo mientras la isla está visible; si está oculta
    (p. ej. con la app Jarvis enfocada), gira sin pulso de voz.
  - El arrastre es con el ratón (o el panel táctil); con pantalla táctil solo se pliega/despliega con un toque.
  - En la prueba anidada, Clutter elige el destino de un evento con la posición actual del puntero, así que el arrastre se simula con
    varias llamadas `Eval` (no hace falta en uso real).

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
  | Reposo con el widget visible (v1.10: solo el reloj de 1/min) | ≈ 0,1–0,6 % |
  | Reunión con la píldora y el widget desplegado (dos relojes de 1 Hz) | ≈ 0,5 % |

  En el hardware real (GPU dedicada) debería ser menor. Antes de pasar a capas cacheadas, el orbe con Cairo por cuadro costaba ≈ 11 %.
