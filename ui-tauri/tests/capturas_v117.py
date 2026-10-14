#!/usr/bin/env python3
"""Guion de capturas v1.17 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v117.py;
no usar en la sesión real). Capturas `PRE-NN-*.png` (snapshot de WebKit de cada ventana) y `PRE-escritorio-*.png` (escritorio anidado).

Pasadas:
1. control total: abrir Chrome con perfil (línea «▸» + «usando tu Chrome»), clic web libre, tarjeta WEB aprobada, tarjeta de ESCRITORIO
   rechazada, «usa la PC … despacio» → indicador «Jarvis está usando tu PC» con «Paso n/25» y pasos agrupados en el chat → «Parar»
   (`pc.cancelar`); el orbe (ventana jarvis-holo en modo mini) en cada estado (reposo, escuchando con el nivel, pensando, hablando con la
   envolvente REAL de tts.envelope, error y pausado), insignias (aprobación pendiente, proceso, manos libres, usando tu PC), frase al
   pasar el ratón, mantener pulsado → PTT, doble clic → app, clic → panel con «usando tu PC» y su «Parar».
2. backend caído: el bus falso se cae solo (--caer-tras) → «Jarvis está apagado» + orbe gris; un clic sintético NO enciende; «Volver a
   encender Jarvis» ejecuta el lanzador FALSO (JARVIS_UI_LANZADOR, nunca el real) con --solo-backend → «Encendiendo…» → reconecta.
3. instancia única: oculta la ventana principal, una segunda instancia la vuelve a mostrar y sale; cerrar la principal (como el usuario,
   desde mutter) cierra también jarvis-holo y termina el proceso; relanzar con un «lanzador» que imita el flock del real: el candado ya
   no bloquea y la segunda instancia muestra la primera.
4. reducir animaciones (JARVIS_UI_REDUCIR_ANIMACIONES=1; además enable-animations=false en el GSettings del shell anidado, que en el
   WebKitGTK headless no llega a prefers-reduced-motion): el orbe no tiene bucle (0 fps) pero cambia con el estado.
Variables: SOCK, CAP, PRE, BIN, T, W (las exporta capturas-anidadas.sh).
"""
import glob, os, re, shutil, signal, subprocess, sys, time

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
W = os.environ.get("W", CAP)
RUN = os.environ["XDG_RUNTIME_DIR"]
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock" and "japp-" in RUN, "solo con el runtime temporal"
resultados = []


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def comprobar(nombre, cond, detalle=""):
    resultados.append((nombre, bool(cond)))
    log(f"{'OK  ' if cond else 'FALLO'} {nombre} {detalle}")


def gdbus(*a):
    r = subprocess.run(["gdbus", "call", "--session", *a], capture_output=True, text=True, timeout=15)
    return r.stdout.strip() or r.stderr.strip()


def evaluar(js):
    return gdbus("--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell", "--method", "org.gnome.Shell.Eval", js)


def pantalla(nombre):
    ruta = os.path.join(CAP, f"{PRE}-escritorio-{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    log(f"captura del escritorio anidado {nombre}: {'ok' if '(true' in out else out}")


def ventanas():
    """[(título, visible)] de las ventanas según mutter."""
    out = evaluar("JSON.stringify(global.get_window_actors().map(a => [a.meta_window.get_title(), a.visible]))")
    return re.findall(r'\["([^"]*)",(true|false)\]', out.replace(" ", "").replace("\\", ""))


def bus(*extra):
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK, *extra], stderr=open(os.path.join(CAP, ".bus.log"), "a"))
    for _ in range(300):
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(autotest, salida, extra_env=None):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", JARVIS_UI_CAPTURA=os.path.join(CAP, f"{PRE}.ppm"), **(extra_env or {}))
    if autotest:
        env["JARVIS_UI_AUTOTEST"] = autotest
    env.pop("JARVIS_UI_SIM", None)
    f = open(os.path.join(CAP, "." + salida), "w")
    return subprocess.Popen(["taskset", "-c", "0,1", BIN], env=env, stderr=f, stdout=f), os.path.join(CAP, "." + salida)


def leer(ruta):
    return open(ruta, errors="replace").read() if os.path.exists(ruta) else ""


def a_png():
    try:
        from PIL import Image
    except ImportError:
        log("sin Pillow: las capturas quedan en PPM"); return
    for f in sorted(glob.glob(os.path.join(CAP, f"{PRE}-*.ppm"))):
        Image.open(f).save(f[:-4] + ".png", optimize=True)
        os.unlink(f)


def correr(nombre, p, ruta, seg, marcas=None, fin=True):
    """Sigue el registro de la app: hace las capturas del escritorio en cada «MARCA x» (y llama a marcas(x)). Devuelve el texto."""
    hechas, limite, ok = set(), time.monotonic() + seg, False
    while time.monotonic() < limite:
        txt = leer(ruta)
        for m in re.findall(r"MARCA ([\w-]+)", txt):
            if m not in hechas:
                hechas.add(m)
                time.sleep(0.6)
                pantalla(m)
                if marcas:
                    marcas(m)
        if fin and f"{PRE}-fin.ppm" in txt:
            ok = True
            break
        if p.poll() is not None:
            break
        time.sleep(0.3)
    if fin:
        comprobar(f"autotest {nombre} completo", ok)
    f = os.path.join(CAP, f"{PRE}-fin.ppm")
    if os.path.exists(f):
        os.replace(f, os.path.join(CAP, f".{PRE}-fin-{nombre}.ppm"))
    return leer(ruta)


def parar(*ps):
    for p in ps:
        if p and p.poll() is None:
            p.terminate()
    for p in ps:
        if p:
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()


def errores_js(txt):
    return "\n".join(l for l in txt.splitlines() if re.search(r"TypeError|ReferenceError|SyntaxError|JS error|promesa rechazada", l))[:800]


# =============================================== 1. control total y orbe ===============================================
ESTADOS_ORBE = [("inactivo", "reposo"), ("pensando", "pensando"), ("error", "error"), ("pausado", "pausado")]
PASOS_1 = [
    "!esperar:2500",
    # Chrome con perfil (acción libre: línea compacta + «usando tu Chrome»)
    "Abre Chrome con mi perfil de aybarsac", "!eje:accion:1", "!pc:que:chrome", "!pc:activo:1", "!esperar:300", "!captura:01-chrome-perfil-usando-tu-chrome", "!libre",
    "En esa página dale clic a Reportes", "!libre", "!esperar:400", "!captura:02-acciones-web-en-el-chat",
    # tarjeta web → Permitir
    "Envía el formulario de vacaciones", "!eje:solicitud", "!eje:origen:web", "!eje:ver", "!esperar:300", "!captura:03-tarjeta-web",
    "!holo:marca:tarjeta-web", "!eje:permitir", "!eje:plegada", "!libre",
    # tarjeta de escritorio → Rechazar
    "Cierra la ventana de LibreOffice", "!eje:solicitud", "!eje:origen:escritorio", "!eje:ver", "!esperar:300", "!captura:04-tarjeta-escritorio",
    "!eje:rechazar", "!eje:plegada", "!libre", "!eje:fondo", "!esperar:300", "!captura:05-tarjetas-plegadas",
    # usar la PC: indicador con paso, pasos agrupados, Parar
    "Usa la PC para poner el tema oscuro despacio", "!libre", "!pc:paso:2", "!pc:que:pc", "!eje:fondo", "!esperar:300",
    "!captura:06-usando-tu-pc-con-parar", "!holo:marca:usando-tu-pc", "!eje:grupo:2", "!eje:verpasos", "!eje:fondo", "!esperar:300", "!captura:07-pasos-agrupados",
    "!pc:parar", "!pc:detenido", "!esperar:300", "!captura:08-parado", "!pc:activo:0",
    # el orbe en cada estado
    "!holo:abrir:mini", "!holo:visible:1", "!esperar:1500", "!holo:vis:reposo", "!holo:captura:10-orbe-reposo", "!holo:marca:orbe-reposo",
    *[x for e, v in ESTADOS_ORBE[1:] for x in (f"!holo:estado:{e}", f"!holo:vis:{v}", "!esperar:900", f"!holo:captura:1{ESTADOS_ORBE.index((e, v))}-orbe-{v}")],
    "!holo:estado:-", "!holo:vis:reposo",
    # escuchando (PTT real por el botón del micrófono) con el nivel
    "!holo:mic", "!holo:vis:escuchando", "!holo:nivel:0.85", "!esperar:500", "!holo:captura:15-orbe-escuchando-nivel", "!holo:mic", "!libre",
    # hablando con la envolvente real
    "Hola Jarvis, cuéntame algo largo", "!holo:vis:hablando", "!esperar:700", "!holo:captura:16-orbe-hablando-envolvente", "!holo:marca:orbe-hablando", "!libre",
    "!holo:fps",
    # insignias: aprobación pendiente, proceso, manos libres y usando tu PC; frase al pasar el ratón
    "Envía el formulario de vacaciones", "!eje:solicitud", "!libre", "Levanta el proyecto pagos", "!libre", "Activa manos libres", "!libre",
    "Usa la PC para poner el tema oscuro despacio", "!libre", "!pc:activo:1",
    "!holo:ins:conf,proc,manos,pc", "!holo:hover:1", "!holo:frase:", "!esperar:500", "!holo:captura:17-orbe-insignias-y-frase", "!holo:marca:orbe-insignias",
    "!holo:hover:0",
    # mantener pulsado → PTT; doble clic → app; clic → panel con «usando tu PC» y Parar
    "!holo:largo", "!libre", "!holo:doble", "!esperar:600", "!holo:clic1", "!esperar:900", "!holo:usando:1", "!holo:captura:18-panel-usando-tu-pc",
    "!holo:parar", "!holo:usando:0", "!esperar:300", "!holo:captura:19-panel-parado",
    "!holo:modo:mini", "!esperar:600", "!captura:fin",
]


def pasada_control():
    b = bus("--escala-pc", "1")
    p, ruta = app("|".join(PASOS_1), "app-v117-1.log")
    txt = correr("control", p, ruta, 600)
    parar(p, b)
    for patron, nombre in (
            (r"ejecutor\.accion chrome «Abrí Chrome con tu perfil aybarsac\.com»", "▸ Abrí Chrome con tu perfil aybarsac.com (línea compacta)"),
            (r"control chrome - «Abrí Chrome", "«Jarvis está usando tu Chrome» al abrir Chrome con perfil"),
            (r"ejecutor\.accion web «Hice clic en \"Reportes\"»", "▸ Hice clic en \"Reportes\""),
            (r"ejecutor\.solicitud x-[0-9a-f]{10} origen=web icono=enviar destino=«Chrome · aybarsac\.com · intranet\.aybarsac\.com» pedido_por=jarvis", "tarjeta web: icono, acción y destino"),
            (r"ejecutor\.responder x-[0-9a-f]{10} aprobar=true", "tarjeta web: Permitir → ejecutor.responder"),
            (r"ejecutor\.accion web «Envié el formulario en aybarsac\.com»", "tras el OK: ▸ Envié el formulario"),
            (r"ejecutor\.solicitud x-[0-9a-f]{10} origen=escritorio icono=cerrar destino=«Ventana «Informe\.odt» \(LibreOffice Writer\)»", "tarjeta de escritorio"),
            (r"aprobar=false → rechazada", "tarjeta de escritorio: Rechazar"),
            (r"control pc Paso 2/25", "«Jarvis está usando tu PC» con «Paso 2/25»"),
            (r"paso 2/25 \(agrupado, 2 pasos\)", "pasos agrupados en una línea"),
            (r"pc\.cancelar → cancelado=true", "Parar → pc.cancelar {cancelado:true}"),
            (r"holo prueba vis:reposo ok", "orbe: reposo"),
            (r"holo prueba vis:pensando ok", "orbe: pensando"),
            (r"holo prueba vis:error ok", "orbe: error (ámbar)"),
            (r"holo orbe ptt \(botón\) grabando=true", "orbe: botón del micrófono → escucha.ptt"),
            (r"holo prueba vis:escuchando ok", "orbe: escuchando (estado real del backend)"),
            (r"holo prueba vis:hablando ok", "orbe: hablando (turno real con tts.envelope)"),
            (r"holo orbe vis=\w+ fps=(30|20|10) rm=false fotogramas=\d{2,}", "orbe animado (bucle a 10–30 fps)"),
            (r"holo prueba ins:conf,proc,manos,pc ok", "insignias: aprobación, proceso, manos libres y usando tu PC"),
            (r"holo prueba frase ok", "frase de Jarvis al pasar el ratón"),
            (r"holo orbe ptt \(mantener pulsado \(prueba\)\) grabando=true", "mantener pulsado → PTT"),
            (r"holo orbe ptt fin \(soltar \(prueba\)\) grabando=false", "soltar → fin del PTT"),
            (r"holo orbe doble clic → app principal", "doble clic → app principal"),
            (r"UI holo → principal \{\"accion\":\"abrir\"\}", "la app principal se trae al frente"),
            (r"holo orbe → panel \(clic\)", "clic → panel"),
            (r"holo prueba usando:1 ok", "panel: «usando tu PC»"),
            (r"holo parar → cancelado=true", "panel: Parar → pc.cancelar")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("sin errores JS (control)", not errores_js(txt), errores_js(txt))


# =============================================== 2. backend caído → Volver a encender ===============================================
PASOS_2 = [
    "!esperar:2500", "!holo:abrir:mini", "!holo:visible:1", "!esperar:800", "!captura:20-conectado",
    "!apagado:visible", "!esperar:600", "!captura:21-jarvis-esta-apagado", "!holo:vis:apagado", "!holo:captura:22-orbe-apagado",
    "!holo:marca:apagado", "!apagado:sintetico", "!esperar:1500",
    "!apagado:encender", "!apagado:encendiendo", "!esperar:900", "!captura:23-encendiendo",
    "!apagado:conectado", "!esperar:900", "!captura:24-jarvis-de-vuelta", "!holo:vis:reposo", "!holo:captura:25-orbe-de-vuelta", "!captura:fin",
]


def pasada_apagado():
    marca, pidf = os.path.join(W, "lanzador-falso.args"), os.path.join(W, "lanzador-falso.pid")
    for f in (marca, pidf):
        if os.path.exists(f):
            os.unlink(f)
    lanz = os.path.join(W, "lanzador-falso.sh")
    with open(lanz, "w") as f:   # NUNCA el lanzador real: anota los argumentos y vuelve a levantar el bus FALSO a los 2,5 s
        f.write(f"""#!/bin/bash
echo "$@" >> '{marca}'
( sleep 2.5; exec {sys.executable} '{os.path.join(T, "bus_falso.py")}' --sock '{SOCK}' ) >/dev/null 2>>'{os.path.join(CAP, ".bus.log")}' &
echo $! > '{pidf}'
""")
    os.chmod(lanz, 0o700)
    b = bus("--caer-tras", "7")
    p, ruta = app("|".join(PASOS_2), "app-v117-2.log", {"JARVIS_UI_LANZADOR": lanz})
    lanzado_antes = []

    def marcas(m):
        if m == "apagado":
            lanzado_antes.append(os.path.exists(marca))
    txt = correr("apagado", p, ruta, 240, marcas)
    parar(p, b)
    if os.path.exists(pidf):
        try:
            os.kill(int(open(pidf).read().strip()), signal.SIGTERM)   # el bus que levantó el lanzador falso (por PID)
        except (ValueError, ProcessLookupError):
            pass
    args = open(marca).read().splitlines() if os.path.exists(marca) else []
    for patron, nombre in ((r"encender: backend apagado \(fallos=\d+, lanzador=true\)", "tras los reintentos: «Jarvis está apagado»"),
                           (r"encender fase \w+ → apagado", "tarjeta «Volver a encender Jarvis»"),
                           (r"holo prueba vis:apagado ok", "orbe gris (apagado)"),
                           (r"encender: clic sintético ignorado", "un clic sintético no enciende nada"),
                           (r"UI encender: lanzado lanzador-falso\.sh --solo-backend", "el botón ejecuta el lanzador con --solo-backend"),
                           (r"encender fase apagado → encendiendo", "«Encendiendo…»"),
                           (r"encender: conectado de nuevo tras \d+ s", "reconecta sola"),
                           (r"holo prueba vis:reposo ok", "el orbe vuelve a reposo")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("nada se lanzó antes del clic (nunca automático)", lanzado_antes == [False], str(lanzado_antes))
    comprobar("el lanzador se ejecutó UNA vez, con --solo-backend", args == ["--solo-backend"], str(args))
    comprobar("sin errores JS (apagado)", not errores_js(txt), errores_js(txt))


# =============================================== 3. instancia única, cerrar y reabrir ===============================================
PASOS_3 = ["!esperar:2500", "!holo:abrir:mini", "!holo:visible:1", "!esperar:900", "!holo:marca:antes",
           "!inst:ocultar", "!inst:visible:0", "!holo:marca:oculta", "!inst:visible:1", "!esperar:600", "!captura:30-reabierta-por-la-segunda-instancia",
           "!holo:marca:reabierta", "!esperar:500", "!holo:marca:cerrar", "!esperar:20000"]


def pasada_instancia():
    b = bus()
    p, ruta = app("|".join(PASOS_3), "app-v117-3.log")
    seg = {}

    def marcas(m):
        if m == "antes":
            seg["antes"] = ventanas()
        if m == "oculta":   # la segunda instancia: pide mostrar y sale
            t0 = time.monotonic()
            q, r2 = app(None, "app-v117-3b.log")
            try:
                seg["codigo"] = q.wait(15)
            except subprocess.TimeoutExpired:
                q.kill(); seg["codigo"] = "colgada"
            seg["dur"] = time.monotonic() - t0
            seg["b"] = leer(r2)
        if m == "cerrar":   # cerrar la principal como el usuario (mutter)
            seg["cerrar"] = evaluar("global.get_window_actors().map(a => a.meta_window).filter(w => w.get_title() === 'Jarvis')"
                                    ".forEach(w => w.delete(global.get_current_time())); true")
            try:
                seg["salio"] = p.wait(10)
            except subprocess.TimeoutExpired:
                seg["salio"] = None
            time.sleep(1.0)
            seg["despues"] = ventanas()
            pantalla("cerrada")
    txt = correr("instancia", p, ruta, 120, marcas, fin=False)
    comprobar("antes: principal y jarvis-holo abiertas", any(t == "Jarvis" for t, _ in seg.get("antes", [])) and any(t == "jarvis-holo" for t, _ in seg.get("antes", [])), str(seg.get("antes")))
    comprobar("segunda instancia: sale enseguida con código 0", seg.get("codigo") == 0 and seg.get("dur", 99) < 8, f"{seg.get('codigo')} {seg.get('dur', 0):.1f} s")
    comprobar("segunda instancia: «ya había una abierta»", "ya había una abierta" in seg.get("b", ""))
    comprobar("la primera muestra su ventana principal", re.search(r"UI instancia: mostrar \(segunda instancia\)", txt))
    comprobar("la ventana principal vuelve a estar visible", "instancia: ventana principal visible=true" in txt)
    comprobar("cerrar la principal termina la app", seg.get("salio") is not None, str(seg.get("salio")))
    comprobar("… y cierra también jarvis-holo", seg.get("antes") and not any(t in ("Jarvis", "jarvis-holo") for t, _ in seg.get("despues", [])), str(seg.get("despues")))
    comprobar("registro «ventana principal cerrada: salgo»", "ventana principal cerrada: salgo" in txt)
    comprobar("el socket de instancia se borra al salir", not os.path.exists(os.path.join(RUN, "jarvis", "ui.sock")))
    comprobar("sin errores JS (instancia)", not errores_js(txt), errores_js(txt))
    parar(p)
    # relanzar con un «lanzador» que imita el flock del real (wt-app/scripts/jarvis-app): el candado ya no bloquea
    lock = os.path.join(RUN, "jarvis-app.lock")
    envoltorio = f'exec 9>"{lock}"; flock -n 9 || exit 0; exec "{BIN}"'
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1")
    env.pop("JARVIS_UI_AUTOTEST", None)
    f1 = open(os.path.join(CAP, ".app-v117-3c.log"), "w")
    a1 = subprocess.Popen(["bash", "-c", envoltorio], env=env, stdout=f1, stderr=f1)
    time.sleep(6)
    libre = subprocess.run(["flock", "-n", lock, "true"]).returncode == 0
    comprobar("con el flock del lanzador: la app suelta el candado", libre and "solté el candado del lanzador" in leer(os.path.join(CAP, ".app-v117-3c.log")))
    f2 = open(os.path.join(CAP, ".app-v117-3d.log"), "w")
    a2 = subprocess.Popen(["bash", "-c", envoltorio], env=env, stdout=f2, stderr=f2)
    try:
        c2 = a2.wait(15)
    except subprocess.TimeoutExpired:
        a2.kill(); c2 = "colgada"
    time.sleep(0.8)
    comprobar("relanzar por el «lanzador» muestra la ventana (no se queda en nada)", c2 == 0 and "ya había una abierta" in leer(os.path.join(CAP, ".app-v117-3d.log"))
              and "mostrar (segunda instancia)" in leer(os.path.join(CAP, ".app-v117-3c.log")), str(c2))
    pantalla("relanzada")
    parar(a1, b)


# =============================================== 4. reducir animaciones ===============================================
PASOS_4 = ["!esperar:2500", "!holo:abrir:mini", "!holo:visible:1", "!esperar:1200", "!holo:fps", "!holo:estado:pensando", "!holo:vis:pensando",
           "!esperar:600", "!holo:fps", "!holo:captura:40-orbe-pensando-reducir-animaciones", "!holo:estado:-", "!captura:fin"]


def pasada_rm():
    kf = os.path.join(os.environ["XDG_CONFIG_HOME"], "glib-2.0", "settings", "keyfile")
    orig = open(kf).read()
    open(kf, "w").write(orig.replace("[org/gnome/desktop/interface]\n", "[org/gnome/desktop/interface]\nenable-animations=false\n", 1))
    try:
        b = bus()
        p, ruta = app("|".join(PASOS_4), "app-v117-4.log", {"JARVIS_UI_REDUCIR_ANIMACIONES": "1"})
        txt = correr("reducir-animaciones", p, ruta, 120)
        parar(p, b)
    finally:
        open(kf, "w").write(orig)
    m = re.findall(r"holo orbe vis=(\w+) fps=(\d+) rm=(true|false) fotogramas=(\d+)", txt)
    comprobar("reducir animaciones: sin bucle (0 fps) y repinta al cambiar de estado", m and all(x[2] == "true" and x[1] == "0" for x in m)
              and m[-1][0] == "pensando" and int(m[-1][3]) > int(m[0][3]), str(m))


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
log("capturas v1.17 (control total, orbe vivo, backend caído, instancia única)")
for paso in (pasada_control, pasada_apagado, pasada_instancia, pasada_rm):
    try:
        paso()
    except Exception as e:   # una pasada rota no impide las demás
        comprobar(f"{paso.__name__} sin excepciones", False, repr(e))
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")) + glob.glob(os.path.join(CAP, ".*.ppm")):
    shutil.move(f, os.path.join(W, os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
