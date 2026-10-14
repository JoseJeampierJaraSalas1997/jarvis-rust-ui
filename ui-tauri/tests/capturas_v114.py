#!/usr/bin/env python3
"""Guion de capturas v1.14 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v114.py;
no usar en la sesión real).

La app con el autotest recorre el ejecutor: dos acciones libres en la conversación («▸ Abrí Spotify», «▸ Ejecuté `git status`
(código 0)»); una tarjeta peligrosa (`rm -rf build`) con el foco por defecto en «Rechazar», un clic sintético en «Permitir» que no hace
nada, Intro (rechazar) y la tarjeta plegada; la tarjeta de un especialista (`git push`, Desarrollador) que se permite → plegada y la acción
con el resultado; una que caduca (12 s) y se pliega con atencion.resuelta; el panel «Procesos» (3 de --con-procesos + el que se levanta)
con la URL detectada, la consola en vivo, «Abrir», «Detener». Mientras la tarjeta peligrosa espera se captura el escritorio anidado
(la isla con «Necesito tu aprobación: Ejecutar: …»). Segunda pasada: un proceso ruidoso que pasa de 2000 líneas (tope de la consola),
soltar el autoseguimiento y cerrar el panel (desuscribe).
Capturas: snapshot de WebKit (`PRE-NN-*.png`) y escritorio anidado (`PRE-isla-*.png`). Variables: SOCK, CAP, PRE, BIN, T.
"""
import glob, os, re, subprocess, sys, time

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock"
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
    ruta = os.path.join(CAP, f"{PRE}-{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    ok = "(true" in out
    log(f"captura del escritorio anidado {nombre}: {'ok' if ok else out}")
    return ok


def bus(*extra):
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK, *extra], stderr=open(os.path.join(CAP, ".bus.log"), "a"))
    for _ in range(50):
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(autotest, captura, salida):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", JARVIS_UI_AUTOTEST=autotest, JARVIS_UI_CAPTURA=captura)
    env.pop("JARVIS_UI_SIM", None)
    f = open(os.path.join(CAP, "." + salida), "w")
    return subprocess.Popen([BIN], env=env, stderr=f, stdout=f), os.path.join(CAP, "." + salida)


def esperar_log(ruta, texto, seg):
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        try:
            if re.search(texto, open(ruta, errors="replace").read()):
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


PASOS_1 = [
    "!esperar:2500", "!eje:procesos:3",
    "abre Spotify", "!libre", "!eje:accion:1",
    "ejecuta `git status`", "!libre", "!eje:accion:2", "!esperar:300", "!captura:01-acciones-libres",
    # peligroso: foco por defecto en Rechazar, clic sintético ignorado, Intro rechaza
    "ejecuta `rm -rf build` en ~/Proyectos/pagos", "!eje:solicitud", "!eje:foco", "!eje:ver", "!esperar:300", "!captura:02-tarjeta-peligrosa",
    "!esperar:3000",   # el guion captura la isla mientras tanto
    "!eje:sintetico", "!eje:solicitud", "!eje:copiar", "!esperar:400", "!eje:foco", "!captura:03-tras-clic-sintetico-y-copiar",
    "!eje:intro", "!eje:plegada", "!eje:fondo", "!esperar:300", "!captura:04-rechazada-plegada",
    # de un especialista: permitir → plegada + acción con el resultado
    "ejecuta `git push origin main` (lo pide el desarrollador)", "!eje:solicitud", "!eje:ver", "!esperar:300", "!captura:05-tarjeta-especialista",
    "!eje:permitir", "!eje:plegada", "!eje:accion:3", "!eje:fondo", "!esperar:400", "!captura:06-permitida-y-accion",
    # caduca (12 s): sello «Caducó…» y luego plegada por atencion.resuelta
    "ejecuta `git reset --hard HEAD~1` y caduca", "!eje:solicitud", "!eje:caducada", "!eje:ver", "!esperar:200", "!captura:07-caducada",
    "!eje:plegada", "!eje:fondo", "!esperar:300", "!captura:08-caducada-plegada",
    # procesos
    "levanta el proyecto pagos", "!libre", "!eje:procesos:4", "!eje:url", "!eje:panel", "!esperar:500", "!captura:09-panel-procesos",
    "!eje:consola:0", "!eje:lineas:10", "!esperar:2600", "!eje:lineas:12", "!captura:10-consola-en-vivo",
    "!eje:abrir:0", "!esperar:300",
    "!eje:detener:0", "!eje:estado:1,detenido", "!esperar:500", "!captura:11-proceso-detenido",
    "!eje:cerrarpanel", "!eje:fondo", "!esperar:300", "!captura:fin",
]
PASOS_2 = [
    "!esperar:2500", "levanta el watcher ruidoso", "!libre", "!eje:panel", "!eje:consola:0", "!eje:lineas:2000", "!esperar:1500",
    "!eje:lineas:2000", "!captura:20-consola-tope-2000", "!eje:subir", "!esperar:900", "!captura:21-consola-sin-seguir",
    "!eje:cerrarpanel", "!esperar:500", "!captura:fin",
]


def pasada(nombre, pasos, args, salida, seg, durante=None):
    b = bus(*args)
    p, ruta = app("|".join(pasos), os.path.join(CAP, f"{PRE}.ppm"), salida)
    if durante:
        durante(ruta)
    ok = esperar_log(ruta, re.escape(f"{PRE}-fin.ppm"), seg)
    comprobar(f"autotest {nombre} completo", ok)
    time.sleep(0.5)
    p.terminate(); b.terminate(); p.wait(10); b.wait(10)
    fin = os.path.join(CAP, f"{PRE}-fin.ppm")
    if os.path.exists(fin):
        os.replace(fin, os.path.join(CAP, f".{PRE}-fin-{nombre}.ppm"))
    return open(ruta, errors="replace").read()


def isla(ruta):
    """Mientras la tarjeta peligrosa espera: la isla del escritorio anidado muestra la píldora de aprobación."""
    if esperar_log(ruta, r"ejecutor foco por defecto", 120):
        time.sleep(1.2)
        comprobar("captura de la isla con la aprobación pendiente", pantalla("isla-aprobacion"))
        txt = evaluar("(() => { const t = []; const w = (a) => { if (a.text !== undefined && a.text) t.push(a.text); a.get_children?.().forEach(w); }; "
                      "w(Main.layoutManager.uiGroup); return t.join(' | '); })()")
        # la píldora de la isla («Necesito tu aprobación: Ejecutar: …») o, con la app al frente, el widget («1 aprobación pendiente»)
        comprobar("la isla / el widget muestran la aprobación pendiente", "aprobaci" in txt, re.findall(r"[^|]*aprobaci[^|]*", txt)[:2])


def run():
    log("autotest v1.14 (ejecutor)")
    txt = pasada("ejecutor", PASOS_1, ("--con-procesos", "--con-equipo"), "app-v114-1.log", 420, durante=isla)
    for patron, nombre in (
            (r"ejecutor\.procesos 3 procesos \(1 corriendo\)", "carga inicial con ejecutor.procesos"),
            (r"ejecutor\.accion app «Abrí Spotify»", "acción libre: abrir app en el chat"),
            (r"ejecutor\.accion comando «Ejecuté `git status`» codigo=0", "acción libre: comando con código"),
            (r"ejecutor\.solicitud x-\w+ origen=jarvis caduca_en=\d+s foco=Rechazar", "tarjeta: aparece con el foco en Rechazar"),
            (r"ejecutor foco por defecto=Rechazar", "foco por defecto en Rechazar"),
            (r"ejecutor clic sintético en Permitir → pendiente", "un clic sintético no aprueba"),
            (r"ejecutor copiar x-\w+", "copiar el comando"),
            (r"ejecutor Intro en el foco por defecto → rechazar", "Intro rechaza"),
            (r"ejecutor\.responder x-\w+ aprobar=false → rechazada", "rechazar → ejecutor.responder aprobar:false"),
            (r"ejecutor x-\w+ plegada \(rechazada, atencion\.resuelta\)", "rechazada: se pliega con atencion.resuelta"),
            (r"origen=hermes especialista=desarrollador", "tarjeta del especialista"),
            (r"ejecutor\.responder x-\w+ aprobar=true", "permitir → ejecutor.responder aprobar:true"),
            (r"ejecutor x-\w+ plegada \(confirmada", "permitida: se pliega"),
            (r"ejecutor\.accion comando «Ejecuté `git push origin main`» codigo=0", "acción con el resultado tras aprobar"),
            (r"ejecutor\.responder x-\w+ caducada", "caduca en la app"),
            (r"ejecutor x-\w+ plegada \(caducada, atencion\.resuelta\)", "caducada: se pliega con atencion.resuelta"),
            (r"ejecutor\.proceso p-\w+ nuevo → corriendo", "proceso nuevo en vivo"),
            (r"ejecutor\.proceso p-\w+ url=http://localhost:5173/", "URL detectada"),
            (r"ejecutor\.suscribir p-\w+ → \d+ líneas previas", "consola: suscribir con la cola previa"),
            (r"ejecutor consola p-\w+ (1[2-9]|[2-9]\d|\d{3,}) líneas \(pintadas \d+, siguiendo=true\)", "consola en vivo con autoseguimiento"),
            (r"ejecutor\.abrir_url p-\w+", "Abrir la URL"),
            (r"ejecutor\.detener p-\w+", "Detener"),
            (r"ejecutor\.proceso p-\w+ corriendo → detenido codigo=-15", "detenido en vivo")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("el foco sigue en Rechazar tras el clic sintético y Copiar", len(re.findall(r"ejecutor foco por defecto=Rechazar", txt)) >= 2)
    comprobar("sin errores JS (1)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt), "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])
    txt = pasada("ruidoso", PASOS_2, (), "app-v114-2.log", 200)
    comprobar("tope de 2000 líneas en la consola", re.search(r"ejecutor consola p-\w+ 2000 líneas \(pintadas 2000, siguiendo=true\)", txt))
    comprobar("soltar el autoseguimiento al subir (sigue llegando salida)", re.search(r"ejecutor consola soltada siguiendo=false botón «Ir al final»=true", txt))
    comprobar("cerrar el panel desuscribe", re.search(r"ejecutor\.desuscribir p-\w+", txt))
    comprobar("sin errores JS (2)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))
    bl = open(os.path.join(CAP, ".bus.log"), errors="replace").read()
    comprobar("el bus recibió abrir_url (de mentira)", "ejecutor.abrir_url" in bl and "de mentira" in bl)
    comprobar("el bus: Jeampier lo rechazó", "Jeampier lo rechazó" in bl)


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
run()
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")) + glob.glob(os.path.join(CAP, ".*.ppm")):
    os.replace(f, os.path.join(os.environ.get("W", CAP), os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
