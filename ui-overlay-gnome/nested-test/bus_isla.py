#!/usr/bin/env python3
"""Bus-v1 FALSO + guion de prueba de la isla holográfica (solo para GNOME Shell anidado/headless).

Sirve NDJSON en un socket propio (se niega a usar el real bus-v1.sock), espera a que la extensión haga `hola`
y reproduce la secuencia del contrato app-v1 §v1.5: despertar → escuchando → transcripción → pensando →
hablando (oraciones + tts.envelope a 50 Hz con t_mono_ns reales) → fin; luego un rechazado, la prueba de foco
(ventana «Jarvis»), animaciones reducidas, clic y reconexión.
v1.8: simula una reunión de ~2 min (--reunion-s) con transcripción alternada tú/otros, notas que se reemplazan, consejos de
los 5 tipos (dos de prioridad 1 que expanden la isla), una pregunta respondida en silencio (hablada:false) y el fin con acta.
v1.9: atención inmediata — píldora ámbar persistente (sin timeline) hasta resolverse por su fin, por el turno siguiente (pregunta),
por caducidad o con atencion.resuelta; varias a la vez; clic sin app → app-comando; con la ventana «Jarvis» abierta detrás, la
isla la trae al frente (atencion-al-frente). --solo-v19 salta el resto del guion.
v1.10 C: widget de escritorio — visible en reposo sin timeline (solo el reloj de 1/min), botones 🎤 / Reunión / Abrir app con clics
virtuales (el bus falso responde a escucha.ptt, reunion.iniciar y reunion.terminar y registra que llegaron), aprobaciones pendientes,
progreso de estudio y de flujo, plegar a burbuja y desplegar, arrastrar (posición en gsettings), pantalla completa, opacidad y modo
«solo en el escritorio». --solo-v110 hace solo el reposo y el widget (capturas v110-widget-*). En cada paso pide una captura a la sesión anidada
(org.gnome.Shell.Screenshot, sesión D-Bus aislada) y lee el Diagnostico de la extensión (sin textos del usuario).
v1.12: tareas en segundo plano — durante la tarea la isla no muestra nada y el widget enseña la fila «título · fase · mm:ss» (cronómetro
de 1 Hz solo mientras dura); tarea lenta con reintento → fin ok → destello «Tarea lista» en la isla + «✓» en el widget; cancelada, con
error y con tiempo agotado → «✕» sin destello; en reunión, sin destello; durante un turno, el destello espera al final; un
atencion.requerida tarea.fin no abre la píldora ámbar; clic en la fila o en el aviso → app-comando + pedido de abrir el panel de tareas
($XDG_RUNTIME_DIR/jarvis-ui/abrir-panel del runtime TEMPORAL); al reconectar, tarea.listar recupera la tarea en curso.
--solo-v112 hace solo el reposo y esto (capturas v112-*). v1.13: el widget pide equipo.listar y, en la fila de la tarea, dice qué
especialista trabaja (con su color) o quién habla en la mesa; --solo-v113 (capturas v113-isla-*).

Uso (dentro de la sesión aislada, ver probar-isla.sh):
  python3 bus_isla.py --sock RUTA --capturas DIR [--prefijo isla-] [--ventana CMD...]
"""
import argparse, asyncio, json, math, os, shlex, subprocess, sys, time

P = argparse.ArgumentParser()
P.add_argument("--sock", required=True)
P.add_argument("--capturas", required=True)
P.add_argument("--prefijo", default="isla-")
P.add_argument("--ventana-jarvis", default="", help="comando que abre una ventana con título «Jarvis»")
P.add_argument("--clic-marca", default="", help="archivo que crea app-comando al hacer clic")
P.add_argument("--reunion-s", type=float, default=120.0, help="duración de la reunión simulada (s)")
P.add_argument("--solo-v19", action="store_true", help="solo el reposo y la atención inmediata (v1.9)")
P.add_argument("--solo-v110", action="store_true", help="solo el reposo y el widget de escritorio (v1.10 C)")
P.add_argument("--solo-v112", action="store_true", help="solo el reposo y las tareas en segundo plano (v1.12)")
P.add_argument("--solo-v115", action="store_true", help="solo el reposo y la línea de manos libres del widget (v1.15)")
P.add_argument("--solo-v113", action="store_true", help="solo el reposo y el especialista en la fila de tarea del widget (v1.13)")
P.add_argument("--schemas", default="", help="directorio de esquemas de la copia de la extensión (gsettings --schemadir)")
A = P.parse_args()

if os.path.basename(A.sock) == "bus-v1.sock":
    sys.exit("bus_isla: me niego a usar el socket real bus-v1.sock")

clientes = []
subs_hola = []
reunion_activa = {}
comandos = []                       # v1.10: comandos recibidos (nombre, id)
falso = {"grabando": False, "ptt_ocupado": False}
tareas_listado = []                 # v1.12: lo que responde tarea.listar (en_curso)
EQUIPO = [{"id": "investigador", "nombre": "Investigador", "rol": "Investiga en la web y resume con fuentes", "icono": "lupa", "color": "#16a34a", "skills": 2, "estado": "libre"},
          {"id": "marketing", "nombre": "Marketing", "rol": "Campañas, contenidos y posicionamiento", "icono": "megafono", "color": "#db2777", "skills": 3, "estado": "libre"},
          {"id": "analista-aybar", "nombre": "Analista Aybar", "rol": "Analiza la operación de AybarCorp", "icono": "grafico", "color": "#2563eb", "skills": 4, "estado": "libre"}]
conectado = asyncio.Event()
resultados = []


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def gdbus(*args):
    r = subprocess.run(["gdbus", "call", "--session", *args], capture_output=True, text=True, timeout=10)
    return r.stdout.strip() or r.stderr.strip()


def diag():
    out = gdbus("--dest", "local.jarvis.Overlay", "--object-path", "/local/jarvis/Overlay", "--method",
                "org.freedesktop.DBus.Properties.Get", "local.jarvis.Overlay", "Diagnostico")
    try:
        s = out[out.index("'") + 1:out.rindex("'")]
        return json.loads(s)
    except Exception:
        return {"error": out}


def evaluar(js):
    return gdbus("--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell", "--method", "org.gnome.Shell.Eval", js)


def captura(nombre, prefijo=None):
    ruta = os.path.join(A.capturas, f"{A.prefijo if prefijo is None else prefijo}{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    d = diag()
    log(f"captura {nombre}: {'ok' if '(true' in out else out} diag={json.dumps(d)}")
    return d


def cpu_shell():
    """Tiempo de CPU (s) acumulado por el gnome-shell anidado."""
    try:
        pid = subprocess.run(["pgrep", "-f", "^gnome-shell --headless.*jarvis-isla-0"], capture_output=True, text=True).stdout.split()[0]
        campos = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()
        return (int(campos[11]) + int(campos[12])) / os.sysconf("SC_CLK_TCK")
    except Exception:
        return float("nan")


async def medir_cpu(nombre, seg):
    a = cpu_shell(); await asyncio.sleep(seg); b = cpu_shell()
    log(f"CPU gnome-shell anidado ({nombre}, {seg:.0f} s): {100 * (b - a) / seg:.2f} % de un núcleo")


def comprobar(nombre, cond, detalle=""):
    resultados.append((nombre, bool(cond)))
    log(f"{'OK  ' if cond else 'FALLO'} {nombre} {detalle}")


def pub(nombre, datos):
    for c in list(clientes):
        c["seq"] += 1
        linea = json.dumps({"v": 1, "tipo": "evento", "nombre": nombre, "ts": round(time.time(), 6), "seq": c["seq"],
                            "datos": datos}, ensure_ascii=False) + "\n"
        try:
            c["w"].write(linea.encode())
        except Exception:
            pass


async def atender(r, w):
    c = {"w": w, "seq": 0, "hola": False}
    try:
        while True:
            linea = await r.readline()
            if not linea:
                break
            try:
                m = json.loads(linea)
            except Exception:
                continue
            if m.get("tipo") == "cmd" and m.get("nombre") != "hola":
                log(f"cmd {m.get('nombre')} id={m.get('id')}")
            if m.get("nombre") == "hola" and m.get("tipo") == "cmd":
                d = m.get("datos") or {}
                ok = d.get("cliente") and d.get("version")
                w.write((json.dumps({"v": 1, "tipo": "resp" if ok else "error", "nombre": "hola", "ref": m.get("id"),
                                     "datos": {"v": 1, "sesion": "falso", "backend": "bus-isla",
                                               "estado": {"estado": "inactivo", "modo": "wake"}}}) + "\n").encode())
                log(f"hola de {d.get('cliente')} {d.get('version')} subs={d.get('suscribir')}")
                subs_hola[:] = list(d.get("suscribir") or [])
                clientes.append(c)
                conectado.set()
            elif m.get("tipo") == "cmd" and m.get("nombre") in ("escucha.ptt", "reunion.iniciar", "reunion.terminar"):
                responder_cmd(w, m)
            elif m.get("tipo") == "cmd" and m.get("nombre") == "tarea.listar":
                # v1.12: el widget pide las tareas en curso al conectar
                comandos.append(("tarea.listar", m.get("id")))
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": "tarea.listar", "ref": m.get("id"),
                                     "datos": {"en_curso": tareas_listado, "recientes": []}}, ensure_ascii=False) + "\n").encode())
            elif m.get("tipo") == "cmd" and m.get("nombre") == "equipo.listar":
                # v1.13: el widget pide el catálogo del equipo al conectar (nombres y colores)
                comandos.append(("equipo.listar", m.get("id")))
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": "equipo.listar", "ref": m.get("id"),
                                     "datos": {"especialistas": EQUIPO}}, ensure_ascii=False) + "\n").encode())
            elif m.get("tipo") == "cmd" and m.get("nombre") == "conversacion.continua.estado":
                # v1.15: el widget pide el estado de manos libres al conectar
                comandos.append(("conversacion.continua.estado", m.get("id")))
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": "conversacion.continua.estado", "ref": m.get("id"),
                                     "datos": {"activo": True, "preferido": True}}, ensure_ascii=False) + "\n").encode())
            elif m.get("tipo") == "cmd" and m.get("nombre") == "reunion.estado":
                # v1.8: la isla pide el estado de la reunión al conectar
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": "reunion.estado", "ref": m.get("id"),
                                     "datos": reunion_activa or {"activa": False}}, ensure_ascii=False) + "\n").encode())
    finally:
        if c in clientes:
            clientes.remove(c)
        w.close()


def responder_cmd(w, m):
    """v1.10: el bus falso responde a los comandos del widget como el backend real y registra que llegaron."""
    n, ref = m.get("nombre"), m.get("id")
    comandos.append((n, ref))
    log(f"comando recibido: {n} id={ref}")

    def resp(datos, tipo="resp"):
        w.write((json.dumps({"v": 1, "tipo": tipo, "nombre": n, "ref": ref, "datos": datos}, ensure_ascii=False) + "\n").encode())
    if n == "escucha.ptt":
        if falso["ptt_ocupado"]:
            resp({"codigo": "ocupado", "mensaje": "Jarvis está pensando o hablando"}, "error"); return
        falso["grabando"] = not falso["grabando"]
        resp({"grabando": falso["grabando"]})
        pub("estado.cambio", {"estado": "escuchando", "modo": "ptt", "motivo": "grabando"} if falso["grabando"] else {"estado": "inactivo", "modo": "ptt"})
    elif n == "reunion.iniciar":
        if reunion_activa:
            resp({"codigo": "ocupado", "mensaje": "ya hay una reunión"}, "error"); return
        est = {"reunion_id": "r-w" + os.urandom(3).hex(), "activa": True, "titulo": "", "inicio_ts": round(time.time() - 65, 3),
               "fuentes": {"mic": True, "sistema": True}, "aviso_consentimiento": True}
        reunion_activa.update(est)
        resp({"reunion_id": est["reunion_id"]})
        pub("reunion.estado", est)
    elif n == "reunion.terminar":
        if not reunion_activa:
            resp({"codigo": "invalido", "mensaje": "no hay reunión"}, "error"); return
        rid = reunion_activa["reunion_id"]; reunion_activa.clear()
        resp({"acta_ruta": "~/Documentos/Jarvis/Reuniones/acta.md"})
        pub("reunion.estado", {"activa": False})
        pub("reunion.fin", {"reunion_id": rid, "acta_ruta": "~/Documentos/Jarvis/Reuniones/acta.md", "duracion_s": 70, "n_segmentos": 0, "motivo": "usuario"})


async def envelope(tid, idx, dur):
    """tts.envelope a 50 Hz, lotes de 5, con t_mono_ns = instante de reproducción (CLOCK_MONOTONIC)."""
    lat = 40_000_000
    t0 = time.monotonic_ns() + lat
    n = int(dur * 50)
    for k in range(0, n, 5):
        frames = []
        for j in range(k, min(n, k + 5)):
            t = j / 50
            rms = max(0.0, min(1.0, 0.15 + 0.75 * abs(math.sin(t * 7.3)) * abs(math.sin(t * 1.9 + 1))))
            frames.append({"t_mono_ns": t0 + j * 20_000_000, "rms": round(rms, 4)})
        pub("tts.envelope", {"turno_id": tid, "oracion_id": f"{tid}.o{idx}", "hz": 50, "latencia_salida_ns": lat,
                             "frames": frames})
        await asyncio.sleep(0.1)


async def esperar(pred, seg=6.0):
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        d = diag()
        if pred(d):
            return d
        await asyncio.sleep(0.2)
    return diag()


GUION = [("otros", "Empecemos: hoy cerramos la fecha del lanzamiento del módulo de pagos."),
         ("tu", "El backend está listo; falta la integración con la pasarela."),
         ("otros", "¿Y las pruebas con el banco? Quedaron pendientes."),
         ("tu", "Fallaron dos casos de reembolso parcial."),
         ("otros", "Entonces no salimos el quince. Propongo el veintidós."),
         ("tu", "Vale, si alguien se encarga de los reembolsos esta semana."),
         ("otros", "Lo puede ver Carla, pero hay que confirmarlo."),
         ("tu", "¿El presupuesto de la campaña sigue igual?"),
         ("otros", "Marketing pidió un diez por ciento más para redes."),
         ("tu", "Necesito el desglose antes de aprobarlo."),
         ("otros", "¿Definimos el límite diario de transacciones?"),
         ("tu", "Todavía no; riesgos no ha dado fecha."),
         ("otros", "Eso puede bloquear la certificación con el banco."),
         ("tu", "Lo escalo hoy. Ensayo general el lunes a las diez."),
         ("otros", "Perfecto. Producto redacta la comunicación y marketing la envía."),
         ("tu", "Resumo: lanzamiento el veintidós, ensayo el lunes y el límite pendiente.")]


async def reunion_simulada(seg_total):
    """Reunión de ~2 min: transcripción alternada, notas, consejos (p1 expande la isla), pregunta en silencio y fin."""
    rid = "r-" + os.urandom(4).hex()
    ini = time.time()
    t0 = time.monotonic()
    esc = seg_total / 120.0
    est = {"reunion_id": rid, "activa": True, "titulo": "Lanzamiento de pagos", "inicio_ts": round(ini, 3),
           "fuentes": {"mic": True, "sistema": True}, "aviso_consentimiento": True}
    reunion_activa.clear(); reunion_activa.update(est)
    comprobar("hola se suscribe a reunion.*", "reunion.*" in subs_hola, str(subs_hola))
    pub("reunion.estado", est)
    n = {"seg": 0, "cons": 0}

    async def hasta(t):
        await asyncio.sleep(max(0.0, t0 + t * esc - time.monotonic()))

    async def transcribir():
        for k, (h, x) in enumerate(GUION):
            await hasta(3 + k * 7.2)
            n["seg"] += 1
            t = time.time() - ini
            pub("reunion.transcripcion", {"reunion_id": rid, "seg_id": f"s-{n['seg']}", "hablante": h, "texto": x,
                                          "t_ini": round(t, 2), "t_fin": round(t + 3.5, 2)})
            if k in (4, 9, 14):
                pub("reunion.notas", {"reunion_id": rid, "ts": round(time.time(), 3),
                                      "markdown": f"## Temas\n- Lanzamiento del módulo de pagos\n\n## Decisiones\n- Revisión {k // 5 + 1}"})

    def consejo(tipo, texto, p):
        n["cons"] += 1
        pub("reunion.consejo", {"reunion_id": rid, "consejo_id": f"c-{n['cons']}", "tipo": tipo, "texto": texto, "prioridad": p})

    tarea = asyncio.create_task(transcribir())
    await asyncio.sleep(1.2)
    d = captura("13-reunion-compacta")
    comprobar("reunión: píldora pequeña visible", d.get("visible") and d.get("vista") == "mini" and d.get("fase") == "reunion" and d.get("reunion"), json.dumps(d))
    comprobar("reunión: sin timeline (solo reloj de 1 Hz)", not d.get("timeline") and d.get("reloj"), json.dumps(d))
    await medir_cpu("reunión, píldora con reloj", 8)

    await hasta(20)
    consejo("pregunta", "Pregunta qué casos de reembolso parcial fallaron y quién los revisa.", 2)
    await asyncio.sleep(0.8)
    d = diag()
    comprobar("consejo de prioridad 2: la píldora no se expande", d.get("vista") == "mini", json.dumps(d))

    await hasta(32)
    consejo("compromiso", "La corrección de reembolsos no tiene dueño confirmado: confírmalo con Carla antes de cerrar.", 1)
    await asyncio.sleep(0.9)
    d = captura("14-reunion-consejo")
    comprobar("consejo de prioridad 1: la isla se expande", d.get("vista") == "expandida" and d.get("fase") == "consejo", json.dumps(d))
    await asyncio.sleep(4.0)
    d = diag()
    comprobar("consejo: sigue expandido a los ~5 s", d.get("fase") == "consejo")
    d = await esperar(lambda d: d.get("vista") == "mini", 4)
    comprobar("consejo: vuelve a la píldora a los ~6 s", d.get("vista") == "mini" and d.get("fase") == "reunion", json.dumps(d))
    await asyncio.sleep(0.6)   # deja terminar la contracción
    captura("15-reunion-vuelve")

    await hasta(48)
    consejo("dato", "Falta el desglose del 10 % extra de marketing.", 3)
    consejo("aclarar", "Aclara si el 10 % sale del mismo presupuesto.", 2)

    # pregunta por voz durante la reunión: respuesta en silencio (hablada:false), solo texto en la isla
    await hasta(55)
    pub("despertar.detectado", {"turno_id": "t-r1", "frase": "jarvis", "confianza": 0.92})
    pub("turno.inicio", {"turno_id": "t-r1", "activacion": "oneshot"})
    pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
    await asyncio.sleep(1.0)
    pub("estado.cambio", {"estado": "pensando", "modo": "wake", "motivo": "transcribiendo"})
    pub("turno.transcripcion", {"turno_id": "t-r1", "texto": "¿Qué fecha dijeron para el lanzamiento?", "stt_s": 0.4})
    await asyncio.sleep(1.2)
    pub("turno.intencion", {"turno_id": "t-r1", "via": "conversar"})
    pub("turno.oracion", {"turno_id": "t-r1", "idx": 0, "texto": "Propusieron el veintidós, en lugar del quince.", "hablada": False})
    pub("turno.oracion", {"turno_id": "t-r1", "idx": 1, "texto": "Depende de que Carla corrija los reembolsos esta semana.", "hablada": False})
    pub("turno.fin", {"turno_id": "t-r1", "resultado": "ok"})
    pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
    await asyncio.sleep(0.9)
    d = captura("16-reunion-respuesta")
    comprobar("respuesta silenciosa en la isla (expandida, sin envelope)", d.get("vista") == "expandida" and d.get("fase") == "fin", json.dumps(d))
    d = await esperar(lambda d: d.get("fase") == "reunion", 12)
    comprobar("tras la respuesta vuelve a la píldora", d.get("vista") == "mini" and d.get("visible"), json.dumps(d))

    await hasta(80)
    consejo("riesgo", "El límite diario sin definir puede bloquear la certificación con el banco.", 1)
    await asyncio.sleep(0.9)
    captura("17-reunion-riesgo")
    await esperar(lambda d: d.get("fase") == "reunion", 8)

    await tarea
    await hasta(120)
    dur = round(time.monotonic() - t0, 1)
    reunion_activa.clear()
    pub("reunion.fin", {"reunion_id": rid, "acta_ruta": "~/Documentos/Jarvis/Reuniones/2026-10-13-1530-lanzamiento-pagos.md",
                        "duracion_s": dur, "n_segmentos": n["seg"], "motivo": "usuario"})
    pub("reunion.estado", {"activa": False})
    await asyncio.sleep(0.7)
    d = captura("18-reunion-acta")
    comprobar("fin de la reunión: «acta guardada»", d.get("visible") and d.get("fase") == "acta" and not d.get("reunion"), json.dumps(d))
    d = await esperar(lambda d: not d.get("visible"), 6)
    comprobar("tras el acta: oculta, sin timeline, reloj ni temporizadores", not d.get("visible") and not d.get("timeline") and d.get("temporizadores") == [], json.dumps(d))



async def atencion_v19():
    """v1.9: píldora ámbar «Necesito tu aprobación: …» persistente hasta resolverse; sin timeline (consumo de reposo)."""
    for s in ("atencion.*", "archivos.*", "sistema.*", "estudio.*", "delegacion.*"):
        comprobar(f"hola se suscribe a {s}", s in subs_hola, str(subs_hola))
    ahora = time.time()
    pub("archivos.eliminar.solicitud", {"solicitud_id": "elim-1", "nonce": "n", "motivo": "x", "caduca_ts": round(ahora + 600, 3),
                                        "archivos": [{"ruta": "~/Descargas/a.iso", "tipo": "archivo", "tam_bytes": 1}]})
    pub("atencion.requerida", {"tipo": "archivos.eliminar.solicitud", "ref_id": "elim-1", "titulo": "Mover 4 elementos a la Papelera"})
    await asyncio.sleep(0.8)
    d = captura("19-atencion")
    comprobar("atención: píldora ámbar visible, sin timeline", d.get("visible") and d.get("fase") == "atencion" and d.get("vista") == "mini"
              and d.get("ambar") and not d.get("timeline") and d.get("atencion") == 1, json.dumps(d))
    comprobar("atención: solo el temporizador de caducidad", d.get("temporizadores") == ["_tCaduca"], json.dumps(d))
    await medir_cpu("píldora de atención", 6)
    d = diag()
    comprobar("atención: sigue visible (persistente)", d.get("visible") and d.get("fase") == "atencion", json.dumps(d))
    # un turno por encima: la píldora espera y vuelve al acabar
    pub("despertar.detectado", {"turno_id": "t-a1", "frase": "jarvis", "confianza": 0.9})
    pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
    await asyncio.sleep(0.6)
    comprobar("atención: un turno la tapa", diag().get("fase") == "escuchando")
    pub("turno.fin", {"turno_id": "t-a1", "resultado": "vacio", "motivo": "sin_voz"})
    pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
    d = await esperar(lambda d: d.get("fase") == "atencion", 4)
    comprobar("atención: vuelve tras el turno", d.get("visible") and d.get("fase") == "atencion", json.dumps(d))
    # dos a la vez; se resuelven por su fin
    pub("sistema.cambio.solicitud", {"solicitud_id": "sis-1", "nonce": "n", "ajuste": "volumen_salida", "valor_actual": 40, "valor_nuevo": 60,
                                     "caduca_ts": round(time.time() + 600, 3)})
    pub("atencion.requerida", {"tipo": "sistema.cambio.solicitud", "ref_id": "sis-1", "titulo": "Cambiar volumen de salida"})
    await asyncio.sleep(0.6)
    d = captura("20-atencion-dos")
    comprobar("atención: dos pendientes", d.get("atencion") == 2 and d.get("fase") == "atencion", json.dumps(d))
    pub("archivos.eliminar.fin", {"solicitud_id": "elim-1", "eliminados": ["~/Descargas/a.iso"], "fallidos": []})
    await asyncio.sleep(0.4)
    comprobar("atención: su fin resuelve solo esa", diag().get("atencion") == 1)
    pub("sistema.cambio.fin", {"ok": True, "valor": 60})
    d = await esperar(lambda d: not d.get("visible"), 4)
    comprobar("atención: resueltas → oculta sin temporizadores", not d.get("visible") and d.get("temporizadores") == [] and d.get("atencion") == 0, json.dumps(d))
    # pregunta: la cierra el turno siguiente (respuesta por voz)
    pub("turno.pregunta", {"turno_id": "t-p", "pregunta_id": "p-1", "pregunta": "¿Cómo las organizo?", "opciones": ["Por fecha"], "multiple": False, "libre": True})
    pub("atencion.requerida", {"tipo": "turno.pregunta", "ref_id": "p-1", "titulo": "¿Cómo organizo tus descargas?"})
    await asyncio.sleep(0.6)
    captura("21-atencion-pregunta")
    pub("turno.inicio", {"turno_id": "t-q", "activacion": "ptt"})
    pub("turno.fin", {"turno_id": "t-q", "resultado": "cancelado"})
    d = await esperar(lambda d: d.get("atencion") == 0 and not d.get("visible"), 4)
    comprobar("atención: la pregunta se cierra con el turno siguiente", d.get("atencion") == 0, json.dumps(d))
    # caducidad (la de la solicitud)
    pub("estudio.solicitud", {"solicitud_id": "est-1", "nonce": "n", "n_archivos": 1, "bytes": 1, "n_proyectos": 1, "eta_min": 1,
                              "caduca_ts": round(time.time() + 3, 3)})
    pub("atencion.requerida", {"tipo": "estudio.solicitud", "ref_id": "est-1", "titulo": "Estudiar tus carpetas"})
    await asyncio.sleep(0.6)
    comprobar("atención: estudio pendiente", diag().get("fase") == "atencion")
    d = await esperar(lambda d: not d.get("visible"), 6)
    comprobar("atención: caduca sola con la solicitud", not d.get("visible") and d.get("atencion") == 0 and d.get("temporizadores") == [], json.dumps(d))
    # clic sin la app abierta → app-comando
    if A.clic_marca:
        if os.path.exists(A.clic_marca):
            os.unlink(A.clic_marca)
        pub("atencion.requerida", {"tipo": "delegacion.solicitud", "ref_id": "sol-1", "titulo": "Crear la CLI de notas"})
        await asyncio.sleep(0.8)
        js = ("(() => { const Clutter = imports.gi.Clutter; const s = Clutter.get_default_backend().get_default_seat();"
              " const v = s.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);"
              " const m = Main.layoutManager.primaryMonitor; const x = m.x + m.width / 2, y = m.y + Main.panel.height + 20;"
              " const t = GLib.get_monotonic_time();"
              " v.notify_absolute_motion(t, x, y);"
              " v.notify_button(t + 20000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);"
              " v.notify_button(t + 80000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);"
              " return 'clic'; })()")
        log(f"clic virtual: {evaluar(js)}")
        await asyncio.sleep(1.5)
        comprobar("atención: clic sin la app → app-comando", os.path.exists(A.clic_marca))
        comprobar("atención: tras el clic sigue pendiente (hasta resolverse)", diag().get("atencion") == 1)
        pub("atencion.resuelta", {"ref_id": "sol-1"})
        await esperar(lambda d: not d.get("visible"), 4)
    # con la app «Jarvis» abierta pero detrás: la isla la trae al frente
    if A.ventana_jarvis:
        p = subprocess.Popen(shlex.split(A.ventana_jarvis))
        await asyncio.sleep(2.5)
        evaluar("(() => { const w = global.get_window_actors().map(a => a.meta_window).find(w => w.get_title().startsWith('Navegador')); Main.activateWindow(w); return 'ok'; })()")
        await asyncio.sleep(1.0)
        foco = lambda: evaluar("global.display.focus_window ? global.display.focus_window.get_title() : 'ninguna'")
        log("foco antes: " + foco())
        pub("delegacion.solicitud", {"solicitud_id": "sol-2", "nonce": "n", "titulo": "x", "instruccion": "x", "caduca_ts": round(time.time() + 600, 3),
                                     "destino": {"tipo": "nuevo", "ruta": "~/x", "rama": "jarvis/x"}, "permisos": {"permitidos": [], "prohibidos": []}})
        pub("atencion.requerida", {"tipo": "delegacion.solicitud", "ref_id": "sol-2", "titulo": "Crear la CLI de notas"})
        await asyncio.sleep(1.2)
        f = foco()
        d = captura("22-atencion-app-al-frente")
        comprobar("atención: la isla trae la app Jarvis al frente", "Jarvis" in f and not d.get("visible") and d.get("atencion") == 1, f"foco={f} {json.dumps(d)}")
        pub("delegacion.progreso", {"delegacion_id": "d-1", "fase": "inicio"})
        p.terminate(); p.wait(5)
        await esperar(lambda d: not d.get("visible") and d.get("atencion") == 0, 4)


# ---------------- v1.10 C: widget de escritorio ----------------
def wdiag():
    return diag().get("widget") or {}


def gset(clave, valor=None):
    """gsettings de la copia de la extensión (keyfile de la sesión aislada; nunca la sesión real)."""
    base = ["gsettings"] + (["--schemadir", A.schemas] if A.schemas else [])
    args = (["set"] if valor is not None else ["get"]) + ["org.gnome.shell.extensions.jarvis-overlay", clave] + ([str(valor)] if valor is not None else [])
    r = subprocess.run(base + args, capture_output=True, text=True, timeout=10)
    return (r.stdout or r.stderr).strip()


def puntero(pasos):
    """Puntero virtual en la sesión anidada (el mismo dispositivo en todas las llamadas, para que el botón pulsado siga pulsado).
    pasos: [("m", x, y) | ("p",) | ("s",)]. Clutter elige el destino con la posición ACTUAL del puntero al despachar, así que un
    arrastre se hace con varias llamadas (ver arrastrar), no con todos los movimientos de golpe."""
    js = ["(() => { const Clutter = imports.gi.Clutter; const s = Clutter.get_default_backend().get_default_seat();",
          " const v = globalThis.__jarvisPuntero ??= s.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);",
          " let t = GLib.get_monotonic_time();"]
    for p in pasos:
        js.append(" t += 30000;")
        if p[0] == "m":
            js.append(f" v.notify_absolute_motion(t, {p[1]}, {p[2]});")
        else:
            js.append(f" v.notify_button(t, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.{'PRESSED' if p[0] == 'p' else 'RELEASED'});")
    js.append(" return 'ok'; })()")
    return evaluar("".join(js))


async def arrastrar(x0, y0, dx, dy, pasos=10):
    """Pulsar en (x0, y0), mover en `pasos` tramos hasta (x0+dx, y0+dy) con el botón pulsado y soltar."""
    puntero([("m", x0, y0), ("p",)])
    await asyncio.sleep(0.15)
    for k in range(1, pasos + 1):
        puntero([("m", round(x0 + dx * k / pasos), round(y0 + dy * k / pasos))])
        await asyncio.sleep(0.05)
    puntero([("s",)])
    await asyncio.sleep(0.2)


def centro(r):
    return (r[0] + r[2] // 2, r[1] + r[3] // 2)


def clic_boton(nombre):
    r = (wdiag().get("botones") or {}).get(nombre)
    if not r:
        log(f"clic: botón {nombre} no visible"); return False
    x, y = centro(r)
    puntero([("m", x, y), ("p",), ("s",)])
    return True


async def esperar_w(pred, seg=5.0):
    return (await esperar(lambda d: pred(d.get("widget") or {}), seg)).get("widget") or {}


def ventana_nav(accion):
    return evaluar("(() => { const w = global.get_window_actors().map(a => a.meta_window).find(w => w.get_title().startsWith('Navegador'));"
                   f" if (!w) return 'sin ventana'; {accion}; return 'ok'; }})()")


async def widget_v110():
    """v1.10 C: widget de escritorio persistente (además de la isla)."""
    V = "v110-"
    comprobar("hola se suscribe a flujo.*", "flujo.*" in subs_hola, str(subs_hola))
    # 1) reposo: visible, desplegado, sin timeline y solo el reloj (1/min)
    w = await esperar_w(lambda w: w.get("visible") and w.get("estado") == "inactivo", 5)
    captura("widget-reposo", V)
    comprobar("widget: visible en reposo (abajo a la derecha, encima de las ventanas)", w.get("visible") and not w.get("plegado") and w.get("capa") == "encima"
              and w.get("x", 0) + w.get("w", 0) > 1100 and w.get("y", 0) + w.get("h", 0) > 600 and w.get("x", 0) + w.get("w", 0) <= 1280, json.dumps(w))
    comprobar("widget: en reposo sin timeline y solo el reloj", not w.get("timeline") and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))
    comprobar("widget: opacidad por defecto 92 %", w.get("opacidad") == round(255 * 0.92), str(w.get("opacidad")))
    d = diag()
    comprobar("widget: la isla sigue oculta y sin temporizadores en reposo", not d.get("visible") and d.get("temporizadores") == [], json.dumps({k: d.get(k) for k in ("visible", "temporizadores")}))
    await medir_cpu("reposo con el widget visible", 10)

    # 2) turno: estado, orbe animado y último intercambio
    pub("despertar.detectado", {"turno_id": "t-w1", "frase": "jarvis", "confianza": 0.93})
    pub("turno.inicio", {"turno_id": "t-w1", "activacion": "oneshot"})
    pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
    w = await esperar_w(lambda w: w.get("estado") == "escuchando", 3)
    comprobar("widget: escuchando → orbe con timeline", w.get("estado") == "escuchando" and w.get("timeline"), json.dumps(w))
    pub("estado.cambio", {"estado": "pensando", "modo": "wake", "motivo": "transcribiendo"})
    pub("turno.transcripcion", {"turno_id": "t-w1", "texto": "¿Qué tiempo va a hacer mañana en Lima y necesito llevar paraguas para la reunión?", "stt_s": 0.4})
    pub("estado.cambio", {"estado": "hablando", "modo": "wake"})
    pub("turno.oracion", {"turno_id": "t-w1", "idx": 0, "texto": "Mañana en Lima estará nublado por la mañana, con unos 19 grados.", "hablada": True})
    pub("turno.oracion", {"turno_id": "t-w1", "idx": 1, "texto": "Por la tarde puede caer una garúa ligera, así que mejor lleva un paraguas pequeño.", "hablada": True})
    await asyncio.sleep(0.8)
    w = captura("widget-hablando", V)
    comprobar("widget: hablando", w.get("widget", {}).get("estado") == "hablando" and w.get("widget", {}).get("timeline"), json.dumps(w.get("widget")))
    pub("turno.respuesta", {"turno_id": "t-w1", "texto_completo": "Mañana en Lima estará **nublado** por la mañana, con unos 19 grados. Por la tarde puede caer una garúa ligera, así que mejor lleva un paraguas pequeño.", "hablado": "x"})
    pub("turno.fin", {"turno_id": "t-w1", "resultado": "ok"})
    pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
    w = await esperar_w(lambda w: w.get("estado") == "inactivo" and not w.get("timeline"), 3)
    comprobar("widget: al acabar el turno vuelve a inactivo sin timeline", w.get("estado") == "inactivo" and not w.get("timeline"), json.dumps(w))
    await esperar(lambda d: not d.get("visible"), 8)   # la isla se contrae
    captura("widget-expandido", V)

    # 3) botón 🎤 → escucha.ptt (resp grabando:true / false; error ocupado → aviso)
    n0 = len(comandos)
    clic_boton("ptt")
    w = await esperar_w(lambda w: w.get("grabando"), 3)
    comprobar("widget: 🎤 envía escucha.ptt y refleja grabando", any(c[0] == "escucha.ptt" and str(c[1]).startswith("widget-ptt-") for c in comandos[n0:])
              and w.get("grabando") and w.get("estado") == "escuchando", f"{comandos[n0:]} {json.dumps(w)}")
    captura("widget-ptt-grabando", V)
    clic_boton("ptt")
    w = await esperar_w(lambda w: not w.get("grabando"), 3)
    comprobar("widget: segundo 🎤 cierra la grabación", not w.get("grabando") and len([c for c in comandos[n0:] if c[0] == "escucha.ptt"]) == 2, json.dumps(w))
    falso["ptt_ocupado"] = True
    clic_boton("ptt")
    w = await esperar_w(lambda w: w.get("aviso"), 3)
    comprobar("widget: error «ocupado» → aviso breve", w.get("aviso") and "_tWVence" in w.get("temporizadores", []), json.dumps(w))
    captura("widget-ocupado", V)
    falso["ptt_ocupado"] = False
    w = await esperar_w(lambda w: not w.get("aviso"), 4)
    comprobar("widget: el aviso se va solo", not w.get("aviso") and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))

    # 4) botón Reunión → reunion.iniciar / reunion.terminar
    n0 = len(comandos)
    clic_boton("reunion")
    w = await esperar_w(lambda w: w.get("reunion"), 3)
    comprobar("widget: «Reunión» envía reunion.iniciar", any(c[0] == "reunion.iniciar" for c in comandos[n0:]) and w.get("reunion"), f"{comandos[n0:]}")
    comprobar("widget: cronómetro de 1 Hz solo durante la reunión", "_tWCrono" in w.get("temporizadores", []) and not w.get("timeline"), json.dumps(w))
    await asyncio.sleep(1.2)
    captura("widget-reunion", V)
    clic_boton("reunion")
    w = await esperar_w(lambda w: not w.get("reunion"), 3)
    comprobar("widget: «Terminar reunión» envía reunion.terminar", any(c[0] == "reunion.terminar" for c in comandos[n0:]) and not w.get("reunion")
              and "_tWCrono" not in w.get("temporizadores", []), f"{comandos[n0:]} {json.dumps(w)}")
    await esperar(lambda d: not d.get("visible"), 6)   # el «acta guardada» de la isla

    # 5) aprobaciones pendientes (contador ámbar; clic → app)
    pub("atencion.requerida", {"tipo": "archivos.eliminar.solicitud", "ref_id": "w-e1", "titulo": "Mover 4 elementos a la Papelera"})
    pub("atencion.requerida", {"tipo": "delegacion.solicitud", "ref_id": "w-d1", "titulo": "Crear la CLI de notas"})
    w = await esperar_w(lambda w: w.get("pendientes") == 2, 3)
    comprobar("widget: contador de aprobaciones pendientes", w.get("pendientes") == 2 and (w.get("botones") or {}).get("pendientes"), json.dumps(w))
    captura("widget-aprobacion", V)
    if A.clic_marca:
        if os.path.exists(A.clic_marca):
            os.unlink(A.clic_marca)
        clic_boton("pendientes")
        await asyncio.sleep(1.2)
        comprobar("widget: clic en las aprobaciones → abre la app", os.path.exists(A.clic_marca))
    pub("archivos.eliminar.fin", {"solicitud_id": "w-e1", "eliminados": [], "fallidos": []})
    w = await esperar_w(lambda w: w.get("pendientes") == 1, 3)
    comprobar("widget: se resuelve una (queda 1)", w.get("pendientes") == 1, json.dumps(w))

    # 6) plegar a burbuja (con la insignia ámbar) y desplegar
    clic_boton("plegar")
    w = await esperar_w(lambda w: w.get("plegado"), 3)
    comprobar("widget: «–» lo pliega a una burbuja (gsettings)", w.get("plegado") and gset("widget-plegado") == "true" and w.get("w") == 60, json.dumps(w))
    comprobar("widget: plegado en reposo sin reloj ni timeline", w.get("temporizadores") == [] and not w.get("timeline"), json.dumps(w))
    await asyncio.sleep(0.4)
    captura("widget-plegado", V)
    clic_boton("burbuja")
    w = await esperar_w(lambda w: not w.get("plegado"), 3)
    comprobar("widget: clic en la burbuja lo despliega", not w.get("plegado") and gset("widget-plegado") == "false" and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))
    pub("atencion.resuelta", {"ref_id": "w-d1"})
    await esperar_w(lambda w: w.get("pendientes") == 0, 3)
    await esperar(lambda d: not d.get("visible"), 4)

    # 7) progreso de estudio y de flujo (paso N/M); el fin se quita solo
    pub("estudio.progreso", {"fase": "extraccion", "hechos": 42, "total": 100, "pausado": False, "actual": "Documentos/x.md"})
    for paso in ("correo", "agenda", "resumen", "enviar"):
        pub("flujo.progreso", {"ejecucion_id": "ej-1", "flujo": "Cierre del día", "paso_id": paso, "titulo": paso.capitalize(), "estado": "pendiente"})
    pub("flujo.progreso", {"ejecucion_id": "ej-1", "flujo": "Cierre del día", "paso_id": "correo", "titulo": "Correo", "estado": "hecho"})
    pub("flujo.progreso", {"ejecucion_id": "ej-1", "flujo": "Cierre del día", "paso_id": "agenda", "titulo": "Agenda", "estado": "en_curso"})
    w = await esperar_w(lambda w: (w.get("flujo") or {}).get("paso") == 2, 3)
    comprobar("widget: flujo «paso 2/4»", (w.get("flujo") or {}) == {"pasos": 4, "paso": 2, "fin": None}, json.dumps(w))
    comprobar("widget: estudio 42 %", (w.get("estudio") or {}).get("pct") == 42, json.dumps(w))
    captura("widget-flujo", V)
    pub("flujo.fin", {"ejecucion_id": "ej-1", "resultado": "ok", "resumen": "Listo"})
    pub("estudio.fin", {"n_archivos": 10, "n_proyectos": 2, "n_fragmentos": 30, "duracion_s": 60, "resultado": "ok"})
    w = await esperar_w(lambda w: (w.get("flujo") or {}).get("fin") == "ok", 2)
    comprobar("widget: flujo.fin → «terminado» con un temporizador hasta quitarlo", (w.get("flujo") or {}).get("fin") == "ok" and "_tWVence" in w.get("temporizadores", []), json.dumps(w))
    w = await esperar_w(lambda w: not w.get("flujo") and not w.get("estudio"), 8)
    comprobar("widget: flujo y estudio terminados se quitan solos", not w.get("flujo") and not w.get("estudio") and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))

    # 8) arrastrar (botón pulsado + movimiento) → posición en gsettings
    w = wdiag()
    t = w["botones"]["tarjeta"]
    x0, y0 = t[0] + t[2] // 2, t[1] + 26   # cabecera (estado/fecha), fuera de los botones
    await arrastrar(x0, y0, -400, -220)
    await asyncio.sleep(0.5)
    w2 = wdiag()
    gx, gy = gset("widget-x"), gset("widget-y")
    comprobar("widget: arrastrar lo mueve y guarda la posición en gsettings", abs(w2.get("x", 0) - (w["x"] - 400)) <= 2 and abs(w2.get("y", 0) - (w["y"] - 220)) <= 2
              and gx == str(w2.get("x")) and gy == str(w2.get("y")), f"antes=({w['x']},{w['y']}) después=({w2.get('x')},{w2.get('y')}) gsettings=({gx},{gy})")
    captura("widget-arrastrado", V)
    gset("widget-x", 5000); gset("widget-y", 5000)
    w = await esperar_w(lambda w: w.get("x", 0) < 5000, 3)
    comprobar("widget: una posición fuera del monitor se ajusta", w.get("x", 0) + w.get("w", 0) <= 1280 and w.get("y", 0) + w.get("h", 0) <= 720 and w.get("x", 0) > 900, json.dumps(w))
    gset("widget-x", -1); gset("widget-y", -1)
    await asyncio.sleep(0.5)

    # 9) opacidad
    gset("widget-opacidad", 60)
    w = await esperar_w(lambda w: w.get("opacidad") == 153, 3)
    comprobar("widget: opacidad 60 % aplicada", w.get("opacidad") == 153, str(w.get("opacidad")))
    captura("widget-opacidad", V)
    gset("widget-opacidad", 92)

    # 10) pantalla completa → oculto (y vuelve)
    log("pantalla completa: " + ventana_nav("Main.activateWindow(w); w.make_fullscreen()"))
    w = await esperar_w(lambda w: not w.get("visible"), 4)
    comprobar("widget: oculto con una app a pantalla completa", not w.get("visible") and not w.get("temporizadores") and not w.get("timeline"), json.dumps(w))
    captura("widget-pantalla-completa", V)
    ventana_nav("w.unmake_fullscreen()")
    w = await esperar_w(lambda w: w.get("visible"), 4)
    comprobar("widget: vuelve al salir de pantalla completa", w.get("visible") and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))

    # 11) «solo en el escritorio»: bajo las ventanas (se ve al minimizar la app)
    gset("widget-modo", "'escritorio'")
    w = await esperar_w(lambda w: w.get("capa") == "escritorio", 3)
    comprobar("widget: modo escritorio (grupo de fondo, bajo las ventanas)", w.get("capa") == "escritorio" and w.get("visible"), json.dumps(w))
    tapado = evaluar("(() => { const a = Main.layoutManager._backgroundGroup; const wa = global.get_window_actors();"
                     " return String(a.get_parent() === global.window_group && wa.every(x => global.window_group.get_children().indexOf(x) > global.window_group.get_children().indexOf(a))); })()")
    comprobar("widget: en modo escritorio queda por debajo de todas las ventanas", "true" in tapado, tapado)
    captura("widget-escritorio-tapado", V)
    ventana_nav("w.minimize()")
    await asyncio.sleep(1.0)
    captura("widget-escritorio", V)
    ventana_nav("w.unminimize(); Main.activateWindow(w)")
    await asyncio.sleep(0.6)
    gset("widget-modo", "'encima'")
    w = await esperar_w(lambda w: w.get("capa") == "encima", 3)
    comprobar("widget: vuelve a «siempre encima»", w.get("capa") == "encima" and w.get("visible"), json.dumps(w))

    # 12) reducir animaciones: orbe estático aunque haya actividad
    subprocess.run(["gsettings", "set", "org.gnome.desktop.interface", "enable-animations", "false"])
    await asyncio.sleep(0.6)
    pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
    w = await esperar_w(lambda w: w.get("estado") == "escuchando", 3)
    comprobar("widget: con «reducir animaciones» el orbe no anima", w.get("estado") == "escuchando" and not w.get("timeline"), json.dumps(w))
    pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
    pub("turno.fin", {"turno_id": "t-w2", "resultado": "vacio"})
    subprocess.run(["gsettings", "set", "org.gnome.desktop.interface", "enable-animations", "true"])
    await esperar(lambda d: not d.get("visible"), 6)

    # 13) de vuelta al reposo
    w = await esperar_w(lambda w: w.get("estado") == "inactivo" and not w.get("timeline"), 3)
    comprobar("widget: reposo final sin timeline y solo el reloj", w.get("visible") and not w.get("timeline") and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))
    await medir_cpu("reposo final con el widget", 8)


async def equipo_v113():
    """v1.13: en la fila de tarea del widget, el especialista que trabaja (con su color) y, en la mesa, quién habla ahora."""
    V = "v113-isla-"
    comprobar("el widget pide equipo.listar al conectar", any(c[0] == "equipo.listar" and str(c[1]).startswith("widget-equipo-") for c in comandos), str(comandos))
    gset("widget-plegado", "false")
    await esperar(lambda d: not d.get("visible"), 8)
    # 1) consulta: «Investigador · precios de paneles… · web» con su punto verde
    pub("tarea.inicio", {"tarea_id": "k-e1a2b3c4", "titulo": "Investigador: precios de paneles solares en Lima", "tipo": "agente",
                         "via": "consultar_especialista", "especialista": "investigador", "inicio_ts": round(time.time() - 42, 3)})
    pub("tarea.progreso", {"tarea_id": "k-e1a2b3c4", "fase": "herramienta", "herramienta": "web_search", "especialista": "investigador"})
    w = await esperar_w(lambda w: (w.get("tarea") or {}).get("especialista") == "investigador", 3)
    t = w.get("tarea") or {}
    comprobar("consulta: la fila dice qué especialista trabaja, con su color", t.get("fila") and t.get("color") == "#16a34a" and t.get("equipo") == 3, json.dumps(t))
    comprobar("consulta: la isla no muestra nada", not diag().get("visible"))
    await asyncio.sleep(1.2)
    captura("01-widget-especialista-trabajando", V)
    pub("tarea.fin", {"tarea_id": "k-e1a2b3c4", "resultado": "ok", "resumen": "Encontré tres proveedores.", "especialista": "investigador"})
    await esperar_w(lambda w: (w.get("tarea") or {}).get("fin") == "ok", 3)
    # 2) mesa: quién habla ahora (i/n) con su color; la síntesis sin color
    es = ["analista-aybar", "marketing"]
    pub("tarea.inicio", {"tarea_id": "k-m1a2b3c4", "titulo": "Mesa (Analista Aybar, Marketing): ¿lanzamos la preventa?", "tipo": "agente",
                         "via": "mesa_especialistas", "especialistas": es})
    pub("tarea.progreso", {"tarea_id": "k-m1a2b3c4", "fase": "ejecutando", "especialista": "marketing", "especialistas": es, "detalle": "Consultando a Marketing (2/2)"})
    w = await esperar_w(lambda w: (w.get("tarea") or {}).get("especialista") == "marketing", 3)
    t = w.get("tarea") or {}
    comprobar("mesa: habla Marketing (color de Marketing)", t.get("mesa") == 2 and t.get("color") == "#db2777", json.dumps(t))
    await asyncio.sleep(1.2)
    captura("02-widget-mesa-habla", V)
    pub("tarea.progreso", {"tarea_id": "k-m1a2b3c4", "fase": "ejecutando", "especialistas": es, "detalle": "Jarvis prepara la síntesis"})
    w = await esperar_w(lambda w: (w.get("tarea") or {}).get("fila") and not (w.get("tarea") or {}).get("especialista"), 3)
    comprobar("mesa: síntesis (nadie habla, sin color)", (w.get("tarea") or {}).get("color") is None, json.dumps(w.get("tarea")))
    pub("tarea.fin", {"tarea_id": "k-m1a2b3c4", "resultado": "ok", "resumen": "Conviene un piloto.", "especialistas": es})
    w = await esperar_w(lambda w: not (w.get("tarea") or {}).get("fila"), 3)
    comprobar("mesa: al terminar, aviso «✓» y sin fila", (w.get("tarea") or {}).get("fin") == "ok", json.dumps(w.get("tarea")))
    w = await esperar_w(lambda w: not (w.get("tarea") or {}).get("fin"), 10)
    comprobar("reposo final: solo el reloj", w.get("temporizadores") == ["_tWReloj"] and not w.get("timeline"), json.dumps(w))


async def manos_v115():
    """v1.15: línea discreta de manos libres en el widget («● Te escucho siempre», pausa por reunión, apagado)."""
    V = "v115-isla-"
    comprobar("hola se suscribe a conversacion.*", "conversacion.*" in subs_hola, str(subs_hola))
    comprobar("el widget pide conversacion.continua.estado al conectar",
              any(c[0] == "conversacion.continua.estado" and str(c[1]).startswith("widget-continua-") for c in comandos), str(comandos))
    gset("widget-plegado", "false")
    w = await esperar_w(lambda w: w.get("continua") == "● Te escucho siempre", 5)
    comprobar("widget: «● Te escucho siempre» (estado al conectar)", w.get("continua") == "● Te escucho siempre", json.dumps(w))
    comprobar("widget: la isla sigue oculta", not diag().get("visible"))
    await asyncio.sleep(1.0)
    captura("01-widget-te-escucho-siempre", V)
    pub("conversacion.continua.estado", {"activo": False, "preferido": True, "motivo": "reunion"})
    w = await esperar_w(lambda w: w.get("continua") == "● En pausa: reunión", 3)
    comprobar("widget: pausa por reunión", w.get("continua") == "● En pausa: reunión", json.dumps(w))
    await asyncio.sleep(0.8)
    captura("02-widget-pausa-reunion", V)
    pub("conversacion.continua.estado", {"activo": False, "preferido": False, "motivo": "voz"})
    w = await esperar_w(lambda w: w.get("continua") == "", 3)
    comprobar("widget: apagado, sin línea", w.get("continua") == "" and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))


async def tareas_v112():
    """v1.12: tareas en segundo plano en la isla (solo el destello del final) y en el widget (fila en curso + aviso)."""
    V = "v112-isla-"
    comprobar("hola se suscribe a tarea.*", "tarea.*" in subs_hola, str(subs_hola))
    comprobar("el widget pide tarea.listar al conectar", any(c[0] == "tarea.listar" and str(c[1]).startswith("widget-tareas-") for c in comandos), str(comandos))
    pedido = os.path.join(os.environ.get("XDG_RUNTIME_DIR", "/nonexistent"), "jarvis-ui", "abrir-panel")
    assert "jisla-" in pedido, pedido   # runtime TEMPORAL de probar-isla.sh, nunca el real
    gset("widget-plegado", "false")
    await esperar(lambda d: not d.get("visible"), 8)

    # 1) tarea lenta: la isla no se mueve, el widget muestra la fila con cronómetro (1 Hz solo mientras dura)
    t0 = time.time()
    pub("tarea.inicio", {"tarea_id": "k-a1b2c3d4", "titulo": "Investiga los precios de tarjetas gráficas de segunda mano", "tipo": "agente", "inicio_ts": round(t0 - 75, 3)})
    pub("tarea.progreso", {"tarea_id": "k-a1b2c3d4", "fase": "herramienta", "herramienta": "web_search", "detalle": "buscando: rtx 3060"})
    w = await esperar_w(lambda w: (w.get("tarea") or {}).get("fila"), 3)
    d = diag()
    comprobar("tarea en curso: la isla no muestra nada", not d.get("visible") and d.get("fase") == "oculta", json.dumps({k: d.get(k) for k in ("visible", "fase")}))
    comprobar("tarea en curso: fila en el widget + cronómetro 1 Hz", (w.get("tarea") or {}).get("n") == 1 and "_tWCrono" in w.get("temporizadores", [])
              and not w.get("timeline"), json.dumps(w))
    await asyncio.sleep(1.3)
    captura("01-widget-tarea-en-curso", V)
    await medir_cpu("tarea en curso (fila con cronómetro)", 6)
    pub("tarea.progreso", {"tarea_id": "k-a1b2c3d4", "fase": "reintentando", "detalle": "se cortó la conexión; reintento 1 de 1"})
    await asyncio.sleep(0.8)
    captura("02-widget-reintentando", V)
    # clic en la fila → app-comando + pedido del panel de tareas
    if A.clic_marca:
        for f in (A.clic_marca, pedido):
            if os.path.exists(f):
                os.unlink(f)
        clic_boton("tarea")
        await asyncio.sleep(1.2)
        ok_pedido = False
        try:
            j = json.load(open(pedido)); ok_pedido = j.get("panel") == "tareas" and abs(j.get("ts", 0) - time.time()) < 10
        except Exception:
            pass
        comprobar("clic en la fila de tarea → abre la app y pide el panel de tareas", os.path.exists(A.clic_marca) and ok_pedido
                  and diag().get("pedidoPanel") == "tareas")
    # 2) fin ok → destello «Tarea lista» + «✓» en el widget; el cronómetro se va
    pub("tarea.fin", {"tarea_id": "k-a1b2c3d4", "resultado": "ok", "resumen": "Encontré 3 tarjetas por debajo de 300 €.", "texto_completo": "## Tarjetas\n- RTX 3060", "duracion_s": 131})
    pub("atencion.requerida", {"tipo": "tarea.fin", "ref_id": "k-a1b2c3d4", "titulo": "Tarea lista: Investiga los precios"})
    d = await esperar(lambda d: d.get("visible") and d.get("tarea"), 3)
    w = d.get("widget") or {}
    comprobar("fin ok: destello «Tarea lista» en la isla (sin timeline)", d.get("visible") and d.get("fase") == "tarea" and not d.get("timeline"), json.dumps(d))
    comprobar("fin ok: atencion.requerida tarea.fin no abre la píldora ámbar", d.get("atencion") == 0 and not d.get("ambar"), json.dumps(d))
    comprobar("fin ok: «✓» en el widget, sin fila ni cronómetro", (w.get("tarea") or {}).get("fin") == "ok" and not (w.get("tarea") or {}).get("fila")
              and "_tWCrono" not in w.get("temporizadores", []), json.dumps(w))
    await asyncio.sleep(0.4)
    captura("03-tarea-lista-isla-y-widget", V)
    d = await esperar(lambda d: not d.get("visible"), 5)
    comprobar("el destello se va solo (~2,6 s)", not d.get("visible") and d.get("temporizadores") == [], json.dumps(d))
    if A.clic_marca:
        for f in (A.clic_marca, pedido):
            if os.path.exists(f):
                os.unlink(f)
        clic_boton("tareaFin")
        await asyncio.sleep(1.2)
        comprobar("clic en el aviso «✓» → abre la app en el panel de tareas", os.path.exists(A.clic_marca) and os.path.exists(pedido))
    w = await esperar_w(lambda w: not (w.get("tarea") or {}).get("fin"), 10)
    comprobar("el aviso del widget se va solo (~8 s)", not (w.get("tarea") or {}).get("fin") and w.get("temporizadores") == ["_tWReloj"], json.dumps(w))

    # 3) error, tiempo agotado y cancelada: «✕» en el widget, sin destello
    for k, res, nombre in (("k-e1", "error", "04-widget-tarea-error"), ("k-t1", "tiempo_agotado", "05-widget-tarea-tiempo-agotado"), ("k-c1", "cancelada", None)):
        pub("tarea.inicio", {"tarea_id": k, "titulo": "Comparar planes de fibra", "tipo": "agente"})
        pub("tarea.progreso", {"tarea_id": k, "fase": "herramienta", "herramienta": "browser_navigate"})
        await asyncio.sleep(0.6)
        pub("tarea.fin", {"tarea_id": k, "resultado": res, "resumen": "x"})
        w = await esperar_w(lambda w: (w.get("tarea") or {}).get("fin") == "mal", 3)
        d = diag()
        comprobar(f"fin {res}: «✕» en el widget y sin destello en la isla", (w.get("tarea") or {}).get("fin") == "mal" and not d.get("visible"), json.dumps(w.get("tarea")))
        if nombre:
            captura(nombre, V)
    # 4) en reunión: silencio (sin destello)
    pub("reunion.estado", {"reunion_id": "r-t1", "activa": True, "titulo": "", "inicio_ts": round(time.time() - 30, 3), "fuentes": {"mic": True, "sistema": True}})
    await esperar(lambda d: d.get("fase") == "reunion", 3)
    pub("tarea.inicio", {"tarea_id": "k-r1", "titulo": "Resumir los correos", "tipo": "agente"})
    pub("tarea.fin", {"tarea_id": "k-r1", "resultado": "ok", "resumen": "x"})
    await asyncio.sleep(0.8)
    d = diag()
    comprobar("en reunión: sin destello (la píldora de la reunión sigue)", d.get("fase") == "reunion" and not d.get("tarea")
              and ((d.get("widget") or {}).get("tarea") or {}).get("fin") == "ok", json.dumps({k: d.get(k) for k in ("fase", "tarea")}))
    captura("06-en-reunion-sin-destello", V)
    pub("reunion.estado", {"activa": False, "reunion_id": "r-t1"})
    await esperar(lambda d: not d.get("visible"), 4)
    # 5) durante un turno el destello espera al final
    pub("despertar.detectado", {"turno_id": "t-k1", "frase": "jarvis", "confianza": 0.9})
    pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
    await esperar(lambda d: d.get("fase") == "escuchando", 3)
    pub("tarea.inicio", {"tarea_id": "k-p1", "titulo": "Ordenar descargas", "tipo": "agente"})
    pub("tarea.fin", {"tarea_id": "k-p1", "resultado": "ok", "resumen": "x"})
    await asyncio.sleep(0.5)
    comprobar("durante un turno: no lo interrumpe", diag().get("fase") == "escuchando")
    pub("turno.fin", {"turno_id": "t-k1", "resultado": "vacio", "motivo": "sin_voz"})
    pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
    d = await esperar(lambda d: d.get("tarea"), 6)
    comprobar("al acabar el turno: destello «Tarea lista» aplazado", d.get("tarea") and d.get("visible"), json.dumps({k: d.get(k) for k in ("fase", "visible")}))
    captura("07-destello-tras-el-turno", V)
    await esperar(lambda d: not d.get("visible"), 5)
    # 6) al reconectar, tarea.listar recupera la tarea que sigue en marcha
    tareas_listado[:] = [{"tarea_id": "k-z9", "titulo": "Revisar el informe trimestral", "tipo": "agente", "estado": "en_curso", "fase": "redactando",
                          "inicio_ts": round(time.time() - 200, 3)}]
    conectado.clear()
    for c in list(clientes):
        c["w"].close()
    try:
        await asyncio.wait_for(conectado.wait(), 15)
    except asyncio.TimeoutError:
        pass
    w = await esperar_w(lambda w: (w.get("tarea") or {}).get("fila"), 5)
    comprobar("reconexión: tarea.listar recupera la tarea en curso", (w.get("tarea") or {}).get("n") == 1 and "_tWCrono" in w.get("temporizadores", []), json.dumps(w))
    await asyncio.sleep(1.2)
    captura("08-widget-tarea-recuperada", V)
    gset("widget-plegado", "true")
    w = await esperar_w(lambda w: w.get("plegado"), 3)
    comprobar("plegado: sin cronómetro de la tarea", "_tWCrono" not in w.get("temporizadores", []), json.dumps(w))
    gset("widget-plegado", "false")
    tareas_listado.clear()
    pub("tarea.fin", {"tarea_id": "k-z9", "resultado": "cancelada", "resumen": ""})
    w = await esperar_w(lambda w: not (w.get("tarea") or {}).get("fin") and not (w.get("tarea") or {}).get("fila"), 11)
    comprobar("reposo final sin tareas: solo el reloj", w.get("temporizadores") == ["_tWReloj"] and not w.get("timeline"), json.dumps(w))


def montaje_widget():
    """Recorte de la esquina inferior derecha de cada captura v110-widget-*.png en una sola imagen (si hay Pillow)."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return
    import glob
    fs = sorted(f for f in glob.glob(os.path.join(A.capturas, "v110-widget-*.png")) if not f.endswith("montaje.png"))
    if not fs:
        return
    W, H = 420, 440
    cols = 4
    m = Image.new("RGB", (W * cols, (H + 22) * ((len(fs) + cols - 1) // cols)), "#111")
    d = ImageDraw.Draw(m)
    for i, f in enumerate(fs):
        im = Image.open(f)
        x, y = (i % cols) * W, (i // cols) * (H + 22)
        m.paste(im.crop((im.width - W, im.height - H, im.width, im.height)), (x, y + 22))
        d.text((x + 8, y + 5), os.path.basename(f), fill="white")
    m.save(os.path.join(A.capturas, "v110-widget-montaje.png"))


async def servir():
    os.makedirs(os.path.dirname(A.sock), mode=0o700, exist_ok=True)
    if os.path.exists(A.sock):
        os.unlink(A.sock)
    old = os.umask(0o177)
    try:
        srv = await asyncio.start_unix_server(atender, path=A.sock, limit=64 * 1024)
    finally:
        os.umask(old)
    log(f"bus falso en {A.sock}")
    return srv


async def guion():
    srv = await servir()
    try:
        await asyncio.wait_for(conectado.wait(), 30)
    except asyncio.TimeoutError:
        log("la extensión no se conectó en 30 s"); return
    # sin el aviso «modo no seguro» (lo provoca la extensión de prueba) ni la vista de actividades
    evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
    await asyncio.sleep(1.5)

    d = captura("00-reposo")
    comprobar("reposo: isla oculta y sin timers", not d.get("visible") and not d.get("timeline") and d.get("temporizadores") == [], json.dumps(d))

    await medir_cpu("reposo, isla oculta", 10)

    if A.solo_v19 or A.solo_v110 or A.solo_v112 or A.solo_v113 or A.solo_v115:
        if A.solo_v19:
            await atencion_v19()
        if A.solo_v110:
            await widget_v110()
        if A.solo_v112:
            await tareas_v112()
        if A.solo_v113:
            await equipo_v113()
        if A.solo_v115:
            await manos_v115()
        ok = sum(1 for _, b in resultados if b)
        log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
        for n, b in resultados:
            if not b:
                log(f"  falló: {n}")
        srv.close()
        return

    # 1) despertar → escuchando
    pub("despertar.detectado", {"turno_id": "t-1", "frase": "jarvis", "confianza": 0.93, "hablante_ok": True, "latencia_ms": 180})
    pub("turno.inicio", {"turno_id": "t-1", "activacion": "oneshot"})
    pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
    await asyncio.sleep(0.9)
    d = captura("01-escuchando")
    comprobar("escuchando: visible, compacta, animando", d.get("visible") and d.get("vista") == "compacta" and d.get("timeline"))

    await medir_cpu("escuchando, orbe animado", 5)

    # 2) pensando (sin y con transcripción)
    pub("estado.cambio", {"estado": "pensando", "modo": "wake", "motivo": "transcribiendo"})
    await asyncio.sleep(0.8)
    captura("02-pensando")
    pub("turno.transcripcion", {"turno_id": "t-1", "texto": "¿Qué tiempo va a hacer mañana en Lima y necesito llevar paraguas para la reunión de la tarde?", "stt_s": 0.42})
    await asyncio.sleep(0.8)
    d = captura("03-pensando-transcripcion")
    comprobar("pensando con transcripción: vista doble", d.get("vista") == "doble")

    # 3) hablando con envelope
    pub("estado.cambio", {"estado": "hablando", "modo": "wake"})
    oraciones = ["Mañana en Lima estará nublado por la mañana, con unos 19 grados.",
                 "Por la tarde puede caer una garúa ligera, así que mejor lleva un paraguas pequeño."]
    pub("turno.oracion", {"turno_id": "t-1", "idx": 0, "texto": oraciones[0], "hablada": True})
    tarea = asyncio.create_task(envelope("t-1", 0, 2.6))
    await asyncio.sleep(0.9)
    d = captura("04-hablando")
    comprobar("hablando: vista expandida", d.get("vista") == "expandida" and d.get("w", 0) >= 480, f"h={d.get('h')}")
    await tarea
    pub("turno.oracion", {"turno_id": "t-1", "idx": 1, "texto": "```tabla del pronóstico```", "hablada": False})
    pub("turno.oracion", {"turno_id": "t-1", "idx": 2, "texto": oraciones[1], "hablada": True})
    tarea = asyncio.create_task(envelope("t-1", 2, 2.4))
    await asyncio.sleep(1.0)
    captura("05-hablando-2")
    await tarea

    # 4) fin → se contrae a los ~4 s
    pub("turno.fin", {"turno_id": "t-1", "resultado": "ok"})
    pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
    await asyncio.sleep(0.6)
    d = captura("06-fin")
    comprobar("fin: sigue visible con la respuesta", d.get("visible") and d.get("fase") == "fin")
    await asyncio.sleep(2.9)
    d = diag()
    comprobar("fin: aún visible a los 3,5 s", d.get("visible"))
    await asyncio.sleep(0.25)
    captura("07-contrayendose")
    await asyncio.sleep(1.2)
    d = captura("08-oculta-tras-fin")
    comprobar("tras fin: oculta, sin timeline ni temporizadores", not d.get("visible") and not d.get("timeline") and d.get("temporizadores") == [], json.dumps(d))

    # 5) rechazado
    pub("despertar.rechazado", {"motivo": "voz_no_reconocida"})
    await asyncio.sleep(0.5)
    d = captura("09-rechazado")
    comprobar("rechazado: visible, fase rechazado", d.get("visible") and d.get("fase") == "rechazado")
    d = await esperar(lambda d: not d.get("visible"), 4)
    comprobar("rechazado: desaparece solo", not d.get("visible") and d.get("temporizadores") == [])

    # 6) la app Jarvis enfocada → la isla no se muestra
    if A.ventana_jarvis:
        p = subprocess.Popen(shlex.split(A.ventana_jarvis))
        await asyncio.sleep(2.5)
        foco = evaluar("global.display.focus_window ? global.display.focus_window.get_title() : 'ninguna'")
        pub("despertar.detectado", {"turno_id": "t-2", "frase": "jarvis", "confianza": 0.9})
        pub("estado.cambio", {"estado": "escuchando", "modo": "wake", "motivo": "grabando"})
        await asyncio.sleep(0.7)
        d = captura("10-app-jarvis-enfocada")
        comprobar("app Jarvis enfocada: isla no visible", not d.get("visible") and d.get("fase") == "escuchando", f"foco={foco}")
        p.terminate(); p.wait(5)
        await asyncio.sleep(0.5)
        log("foco tras cerrar: " + evaluar("global.display.focus_window ? global.display.focus_window.get_title() : 'ninguna'"))
        d = await esperar(lambda d: d.get("visible"), 4)
        comprobar("al cerrar la app: la isla reaparece (turno en curso)", d.get("visible"))
        pub("turno.fin", {"turno_id": "t-2", "resultado": "vacio", "motivo": "sin_voz"})
        pub("estado.cambio", {"estado": "inactivo", "modo": "wake"})
        await asyncio.sleep(0.4)
        captura("11-vacio")
        await esperar(lambda d: not d.get("visible"), 4)

    # 7) clic → app-comando
    if A.clic_marca:
        pub("despertar.detectado", {"turno_id": "t-3", "frase": "jarvis", "confianza": 0.9})
        await asyncio.sleep(0.8)
        js = ("(() => { const Clutter = imports.gi.Clutter; const s = Clutter.get_default_backend().get_default_seat();"
              " const v = s.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);"
              " const m = Main.layoutManager.primaryMonitor; const x = m.x + m.width / 2, y = m.y + Main.panel.height + 28;"
              " const t = GLib.get_monotonic_time();"
              " v.notify_absolute_motion(t, x, y);"
              " v.notify_button(t + 20000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);"
              " v.notify_button(t + 80000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);"
              " return 'clic'; })()")
        log(f"clic virtual: {evaluar(js)}")
        await asyncio.sleep(1.5)
        comprobar("clic en la isla ejecuta app-comando", os.path.exists(A.clic_marca))
        pub("estado.cambio", {"estado": "inactivo"})
        pub("turno.fin", {"turno_id": "t-3", "resultado": "cancelado"})
        await esperar(lambda d: not d.get("visible"), 6)

    # 8) animaciones reducidas: sin timeline, isla estática
    subprocess.run(["gsettings", "set", "org.gnome.desktop.interface", "enable-animations", "false"])
    await asyncio.sleep(0.8)
    pub("despertar.detectado", {"turno_id": "t-4", "frase": "jarvis", "confianza": 0.9})
    await asyncio.sleep(0.5)
    d = captura("12-reducir-animaciones")
    comprobar("reducir animaciones: visible sin timeline", d.get("visible") and not d.get("timeline") and d.get("animaciones") is False, json.dumps(d))
    pub("turno.fin", {"turno_id": "t-4", "resultado": "cancelado"})
    subprocess.run(["gsettings", "set", "org.gnome.desktop.interface", "enable-animations", "true"])
    await esperar(lambda d: not d.get("visible"), 6)

    # 9) v1.8: reunión de ~2 min (píldora, consejos, respuesta en silencio y acta)
    if A.reunion_s > 0:
        await reunion_simulada(A.reunion_s)

    # 10) v1.9: atención inmediata
    await atencion_v19()

    # 11) v1.10 C: widget de escritorio
    await widget_v110()

    # 11 b) v1.12: tareas en segundo plano
    await tareas_v112()
    await equipo_v113()

    # 12) reconexión: el bus cae y vuelve (el socket se recrea → inotify)
    srv.close()
    for c in list(clientes):
        c["w"].close()
    await srv.wait_closed()
    if os.path.exists(A.sock):
        os.unlink(A.sock)
    await asyncio.sleep(3.0)
    d = diag()
    comprobar("bus caído: extensión desconectada", not d.get("conectado"), json.dumps(d))
    w = d.get("widget") or {}
    comprobar("widget: sin bus → «Sin conexión», sin aprobaciones ni progreso", w.get("estado") == "desconectado" and w.get("pendientes") == 0
              and not w.get("flujo") and not w.get("timeline"), json.dumps(w))
    conectado.clear()
    t0 = time.monotonic()
    srv = await servir()
    try:
        await asyncio.wait_for(conectado.wait(), 35)
        comprobar("reconexión tras recrear el socket", True, f"{time.monotonic() - t0:.2f} s")
    except asyncio.TimeoutError:
        comprobar("reconexión tras recrear el socket", False)
    srv.close()

    ok = sum(1 for _, b in resultados if b)
    log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
    for n, b in resultados:
        if not b:
            log(f"  falló: {n}")


def montaje():
    """Recorte de la franja superior de cada captura en una sola imagen (si hay Pillow)."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return
    import glob
    fs = sorted(f for f in glob.glob(os.path.join(A.capturas, f"{A.prefijo}[0-9]*.png")))
    if not fs:
        return
    W, H = 600, 172
    m = Image.new("RGB", (W * 2, H * ((len(fs) + 1) // 2)), "#111")
    d = ImageDraw.Draw(m)
    for i, f in enumerate(fs):
        im = Image.open(f)
        x0 = (im.width - W) // 2
        x, y = (i % 2) * W, (i // 2) * H
        m.paste(im.crop((x0, 28, x0 + W, 178)), (x, y + 22))
        d.text((x + 8, y + 5), os.path.basename(f), fill="white")
    m.save(os.path.join(A.capturas, f"{A.prefijo}montaje.png"))


asyncio.run(guion())
if not (A.solo_v110 or A.solo_v112 or A.solo_v113 or A.solo_v115):
    montaje()
montaje_widget()
