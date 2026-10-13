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
isla la trae al frente (atencion-al-frente). --solo-v19 salta el resto del guion. En cada paso pide una captura a la sesión anidada
(org.gnome.Shell.Screenshot, sesión D-Bus aislada) y lee el Diagnostico de la extensión (sin textos del usuario).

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
A = P.parse_args()

if os.path.basename(A.sock) == "bus-v1.sock":
    sys.exit("bus_isla: me niego a usar el socket real bus-v1.sock")

clientes = []
subs_hola = []
reunion_activa = {}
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


def captura(nombre):
    ruta = os.path.join(A.capturas, f"{A.prefijo}{nombre}.png")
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
            elif m.get("tipo") == "cmd" and m.get("nombre") == "reunion.estado":
                # v1.8: la isla pide el estado de la reunión al conectar
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": "reunion.estado", "ref": m.get("id"),
                                     "datos": reunion_activa or {"activa": False}}, ensure_ascii=False) + "\n").encode())
    finally:
        if c in clientes:
            clientes.remove(c)
        w.close()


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

    if A.solo_v19:
        await atencion_v19()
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

    # 11) reconexión: el bus cae y vuelve (el socket se recrea → inotify)
    srv.close()
    for c in list(clientes):
        c["w"].close()
    await srv.wait_closed()
    if os.path.exists(A.sock):
        os.unlink(A.sock)
    await asyncio.sleep(3.0)
    d = diag()
    comprobar("bus caído: extensión desconectada", not d.get("conectado"), json.dumps(d))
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
montaje()
