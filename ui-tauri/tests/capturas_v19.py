#!/usr/bin/env python3
"""Guion de capturas v1.9 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh; no usar en la sesión real).

A) La app con el autotest recorre artefactos, preguntas, sistema y estudio y guarda capturas (snapshot de WebKit).
B) Atención inmediata: la app se minimiza dentro del shell anidado, el bus falso publica una solicitud sin turno
   (--atencion-tras) y se comprueba que la ventana vuelve (des-minimizada, enfocada) y que la tarjeta se resalta.
Variables: SOCK, CAP, PRE, BIN, T (las exporta capturas-anidadas.sh). WAYLAND_DISPLAY apunta al shell anidado.
"""
import glob, json, os, socket, subprocess, sys, threading, time

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock"
VENTANA = os.path.join(T, "..", "..", "ui-overlay-gnome", "nested-test", "ventana.py")
resultados = []

# «red» de mentira: un servidor en 127.0.0.1:59999 que cuenta conexiones. La página de ejemplo intenta fetch, imagen,
# WebSocket, formulario y navegación hacia él: si el aislamiento funciona, NO le llega ninguna.
conexiones_red = []
def escuchar_red():
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 59999)); srv.listen(16)
    while True:
        c, a = srv.accept()
        try:
            conexiones_red.append(c.recv(200).split(b"\r\n")[0].decode(errors="replace"))
        except Exception:
            conexiones_red.append("?")
        c.close()
threading.Thread(target=escuchar_red, daemon=True).start()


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
    ruta = os.path.join(CAP, f"{PRE}-{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    log(f"captura del escritorio anidado {nombre}: {'ok' if '(true' in out else out}")


def bus(*extra):
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK, *extra], stderr=open(os.path.join(CAP, ".bus.log"), "a"))
    for _ in range(50):
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(autotest=None, captura=None, salida="app.log"):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1")
    env.pop("JARVIS_UI_SIM", None)
    if autotest:
        env["JARVIS_UI_AUTOTEST"] = autotest
    if captura:
        env["JARVIS_UI_CAPTURA"] = captura
    f = open(os.path.join(CAP, "." + salida), "w")
    return subprocess.Popen([BIN], env=env, stderr=f, stdout=f), os.path.join(CAP, "." + salida)


def esperar_log(ruta, texto, seg):
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        try:
            if texto in open(ruta, errors="replace").read():
                return True
        except FileNotFoundError:
            pass
        time.sleep(0.3)
    return False


def a_png():
    try:
        from PIL import Image
    except ImportError:
        log("sin Pillow: las capturas quedan en PPM"); return
    for f in sorted(glob.glob(os.path.join(CAP, f"{PRE}-*.ppm"))):
        Image.open(f).save(f[:-4] + ".png", optimize=True)
        os.unlink(f)


PASOS_A = "|".join([
    "!esperar:2500",
    # A — artefactos: página (con su prueba de aislamiento), código, documento markdown y panel
    "hazme una página con las ventas", "!art:listo", "!libre", "!art:ver", "!captura:01-artefacto-tarjeta",
    "!art:abrir", "!esperar:2500", "!captura:02-visor-html-aislado", "!art:codigo", "!captura:03-visor-codigo", "!art:cerrar",
    "crea un documento con el plan de lanzamiento", "!art:listo", "!libre", "!art:abrir", "!captura:04-visor-markdown", "!art:cerrar",
    "!art:panel", "!captura:05-panel-artefactos", "!art:cerrarpanel",
    # B — preguntas: simple (botón), múltiple y libre
    "organiza mis descargas", "!preg:pregunta", "!libre", "!captura:06-pregunta-simple", "!preg:sintetico", "!preg:opcion:1", "!preg:respondida", "!libre",
    "!captura:07-pregunta-respondida",
    "exporta el informe", "!preg:pregunta", "!libre", "!preg:opcion:0", "!preg:opcion:2", "!captura:08-pregunta-multiple", "!preg:enviar", "!libre",
    "ponme un recordatorio", "!preg:pregunta", "!libre", "a las siete y media", "!libre", "!captura:09-pregunta-por-texto",
    # C — sistema: consulta y cambio con confirmación
    "¿cómo está mi equipo?", "!libre", "!captura:10-info-sistema",
    "sube el volumen al 65 %", "!sis:solicitud", "!libre", "!aten", "!captura:11-sistema-confirmar", "!sis:sintetico", "!sis:confirmar", "!sis:fin",
    "!esperar:500", "!captura:12-sistema-hecho",
    "activa la luz nocturna", "!sis:solicitud", "!libre", "!sis:confirmar", "!sis:fin", "!esperar:500", "!captura:13-sistema-fallo",
    # D — estudio: solicitud, progreso, pausa, fin y grafo con los tipos nuevos
    "Jarvis, estudia todas mis carpetas", "!est:solicitud", "!libre", "!captura:14-estudio-solicitud", "!est:confirmar", "!est:mitad",
    "!captura:15-estudio-progreso", "!est:pausar", "!captura:16-estudio-pausa", "!est:reanudar", "!est:fin", "!esperar:2500",
    "!captura:17-estudio-fin-grafo", "!esperar:500", "!captura:fin",
])


def run_a():
    log("A) autotest de la app (artefactos, preguntas, sistema, estudio)")
    b = bus("--con-artefactos", "--escala-estudio", "0.35")
    p, ruta = app(PASOS_A, os.path.join(CAP, f"{PRE}.ppm"), "app-a.log")
    ok = esperar_log(ruta, f"{PRE}-fin.ppm", 300)
    comprobar("autotest A completo", ok)
    time.sleep(0.5)
    p.terminate(); b.terminate(); p.wait(10); b.wait(10)
    txt = open(ruta, errors="replace").read()
    for patron, nombre in (("artefacto.listo", "artefacto recibido"), ("visor ", "visor abierto"),
                           ("pregunta clic sintético → pendiente", "pregunta: clic sintético ignorado"),
                           ("pregunta.responder p-1 ok", "pregunta respondida con botón"),
                           ("respondida con el turno", "pregunta cerrada por el turno siguiente"),
                           ("sistema clic sintético → pendiente", "sistema: clic sintético ignorado"),
                           ("sistema.cambio.responder sis-1 aprobado", "sistema: confirmado con clic"),
                           ("sistema.cambio.fin ok=true", "sistema: resultado ok"), ("sistema.cambio.fin ok=false", "sistema: fallo mostrado"),
                           ("estudio.responder est-1 aprobado", "estudio confirmado"), ("estudio.pausar ok", "estudio pausado"),
                           ("estudio.fin archivos=12840", "estudio terminado"), ("tarjeta resaltada", "atención: tarjeta resaltada"),
                           ("traer_al_frente", "atención: traer al frente")):
        comprobar(nombre, patron in txt)
    bloq = [l for l in txt.splitlines() if "navegación BLOQUEADA" in l]
    log("navegaciones bloqueadas por el núcleo: " + ("; ".join(bloq[:5]) or "ninguna"))
    comprobar("aislamiento: ninguna petición del artefacto llegó a la red (127.0.0.1:59999)", not conexiones_red, "; ".join(conexiones_red[:5]))
    comprobar("sin errores JS", "TypeError" not in txt and "ReferenceError" not in txt and "SyntaxError" not in txt,
              "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])


def run_b():
    log("B) atención inmediata con la app minimizada")
    b = bus("--atencion-tras", "9")
    fondo = subprocess.Popen([sys.executable, VENTANA, "Navegador — página de ejemplo"], stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    time.sleep(1.5)
    p, ruta = app(salida="app-b.log")
    esperar_log(ruta, "conectado a", 15)
    time.sleep(3.0)
    js_ventana = "global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'Jarvis')"
    log("minimizar: " + evaluar(f"(() => {{ const w = {js_ventana}; if (!w) return 'sin ventana'; w.minimize(); return 'ok'; }})()"))
    time.sleep(1.0)
    estado = lambda: evaluar(f"(() => {{ const w = {js_ventana}; const f = global.display.focus_window; return JSON.stringify({{min: w ? w.minimized : null, foco: f ? f.get_title() : null}}); }})()")
    antes = estado()
    log("antes: " + antes)
    pantalla("18-app-minimizada")
    comprobar("app minimizada antes del aviso", '"min":true' in antes.replace("\\", ""), antes)
    ok = esperar_log(ruta, "tarjeta resaltada", 20)
    time.sleep(1.2)
    despues = estado()
    log("después: " + despues)
    pantalla("19-app-al-frente")
    comprobar("atencion.requerida → tarjeta resaltada", ok)
    d = despues.replace("\\", "")
    comprobar("la ventana ya no está minimizada (la isla la activó)", '"min":false' in d, despues)
    comprobar("la ventana de Jarvis tiene el foco (en el shell anidado)", '"foco":"Jarvis"' in d, despues)
    diag = gdbus("--dest", "local.jarvis.Overlay", "--object-path", "/local/jarvis/Overlay", "--method",
                 "org.freedesktop.DBus.Properties.Get", "local.jarvis.Overlay", "Diagnostico")
    log("isla: " + diag)
    comprobar("isla: atención pendiente registrada (oculta porque Jarvis tiene el foco)", '\\"atencion\\":1' in diag or '"atencion":1' in diag.replace("\\", ""), diag)
    # el usuario cambia a otra ventana sin responder: la píldora ámbar aparece
    evaluar("(() => { const w = global.get_window_actors().map(a => a.meta_window).find(w => w.get_title().startsWith('Navegador')); Main.activateWindow(w); return 'ok'; })()")
    time.sleep(1.2)
    diag = gdbus("--dest", "local.jarvis.Overlay", "--object-path", "/local/jarvis/Overlay", "--method",
                 "org.freedesktop.DBus.Properties.Get", "local.jarvis.Overlay", "Diagnostico").replace("\\", "")
    comprobar("isla: píldora ámbar visible al cambiar de ventana", '"fase":"atencion"' in diag and '"visible":true' in diag and '"timeline":false' in diag, diag)
    pantalla("20-isla-atencion")
    p.terminate(); b.terminate(); fondo.terminate()
    for x in (p, b, fondo):
        x.wait(10)


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
run_a()
run_b()
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")):
    os.replace(f, os.path.join(os.environ.get("W", CAP), os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
