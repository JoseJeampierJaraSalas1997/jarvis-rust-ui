#!/usr/bin/env python3
"""Guion de capturas v1.11.1 («manos libres») DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con
GUION=capturas_v1111.py; no usar en la sesión real).

1. Backend nuevo (sesión auto, 44 tomas): perfil → pantalla de inicio → «Prepárate…» (gris) → «Habla ahora» (verde) esperando voz
   → «Repite» sin_voz (ámbar, mensaje humano) → volumen ideal → «Te escuché ✓» (azul) → volumen alto → «Repite» saturada → pausa
   → paso «lejos» (bajo, esperado) → orden variada → lectura con cronómetro → habla libre → grabaciones completas.
2. Backend nuevo con un turno en curso: «Empezar» lo cancela sin «ocupado»; Espacio pausa/reanuda; Esc sale conservando.
3. Backend ANTERIOR (v1.11) con un turno en curso: «ocupado» → aviso suave «Un momento…» + turno.cancelar + reintento; sin
   `esperando` → cae al flujo PTT (un clic por toma).
Capturas con el snapshot de WebKit (`PRE-NN-*.png`). Variables: SOCK, CAP, PRE, BIN, T (las exporta capturas-anidadas.sh).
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


def app(autotest, captura, salida):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", JARVIS_UI_AUTOTEST=autotest, JARVIS_UI_CAPTURA=captura)
    env.pop("JARVIS_UI_SIM", None)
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



PASOS_1 = [
    "!esperar:2500", "!voz", "!esperar:800", "!pal:scroll:fin", "!esperar:300", "!captura:01-perfil-entrenar-con-mi-voz",
    "!pal:intro", "!esperar:400", "!captura:02-pantalla-de-inicio",
    "!pal:empezar", "!captura:03-preparate-gris",
    "!pal:estado:hablar", "!esperar:900", "!captura:04-habla-ahora-esperando-voz",
    "!pal:motivo:sin_voz", "!captura:05-repite-sin-voz",
    "!pal:estado:hablar", "!pal:zona:ideal", "!captura:06-habla-ahora-volumen-ideal",
    "!pal:estado:ok", "!captura:07-te-escuche",
    "!pal:toma:11", "!pal:zona:alto", "!captura:08-volumen-alto",
    "!pal:motivo:saturada", "!captura:09-repite-saturada",
    "!pal:estado:hablar", "!pal:pausar", "!esperar:300", "!captura:10-en-pausa", "!pal:reanudar",
    "!pal:toma:23", "!pal:estado:hablar", "!pal:zona:bajo", "!esperar:200", "!captura:11-paso-lejos-volumen-bajo",
    "!pal:paso:6", "!esperar:400", "!captura:12-orden-variada",
    "!pal:tipo:negativo", "!esperar:2500", "!captura:13-negativo-lectura-cronometro",
    "!pal:paso:8", "!esperar:2000", "!captura:14-negativo-habla-libre",
    "!pal:grabado", "!esperar:400", "!captura:15-grabaciones-completas",
    "!esperar:300", "!captura:fin",
]
PASOS_2 = [
    "!esperar:2500", "hola", "!voz", "!pal:intro", "!pal:empezar", "!pal:modo:auto", "!esperar:200",
    "!captura:20-turno-cancelado-sin-ocupado",
    "!pal:estado:hablar", "!tecla: ", "!esperar:500", "!captura:21-pausa-con-espacio", "!tecla: ",
    "!pal:toma:2", "!pal:estado:hablar", "!tecla:Escape", "!esperar:700", "!pal:scroll:fin", "!esperar:300", "!captura:22-salir-con-esc-conserva",
    "!esperar:300", "!captura:fin",
]
PASOS_3 = [
    "!esperar:2500", "hola", "!voz", "!pal:intro", "!pal:empezar", "!captura:30-un-momento-ocupado",
    "!pal:modo:ptt", "!esperar:300", "!captura:31-backend-anterior-flujo-ptt",
    "!pal:rep", "!pal:rep", "!pal:listo", "!esperar:200", "!captura:32-ptt-tomas",
    "!pal:salir", "!esperar:500", "!captura:fin",
]


def pasada(nombre, pasos, args, salida, seg):
    b = bus(*args)
    p, ruta = app("|".join(pasos), os.path.join(CAP, f"{PRE}.ppm"), salida)
    ok = esperar_log(ruta, f"{PRE}-fin.ppm", seg)
    comprobar(f"autotest {nombre} completo", ok)
    time.sleep(0.5)
    p.terminate(); b.terminate(); p.wait(10); b.wait(10)
    fin = os.path.join(CAP, f"{PRE}-fin.ppm")
    if os.path.exists(fin):
        os.replace(fin, os.path.join(CAP, f".{PRE}-fin-{nombre}.ppm"))
    return open(ruta, errors="replace").read()


def sin_errores_js(n, txt):
    comprobar(f"sin errores JS ({n})", not re.search(r"TypeError|ReferenceError|SyntaxError", txt),
              "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])


def run():
    log("autotest v1.11.1 (palabra «Jarvis»: grabación manos libres)")
    open(os.path.join(CAP, ".bus.log"), "w").close()
    txt = pasada("auto", PASOS_1, ("--escala-auto", "1.5"), "app-v1111-1.log", 600)
    for patron, nombre in ((r"palabra\.grabacion\.iniciar pal-1 pasos=8 total=44", "inicio: 8 pasos, 44 tomas"),
                           (r"palabra: sesión manos libres", "sesión manos libres detectada"),
                           (r"palabra\.grabacion\.esperando paso 1 rep 1/10", "esperando: paso 1 rep 1/10"),
                           (r"palabra\.grabacion\.nivel: medidor activo", "medidor de volumen activo"),
                           (r"muestra paso 1 rep 1 → sin_voz", "sin_voz explicado"),
                           (r"muestra paso 2 rep 2 → saturada", "saturada explicada"),
                           (r"palabra: aviso de volumen alto", "aviso de volumen alto"),
                           (r"palabra\.grabacion\.pausar → pausado=true", "pausa"),
                           (r"palabra\.grabacion\.reanudar → pausado=false", "reanudar"),
                           (r"palabra\.grabacion\.fin positivos=42 negativos_s=70", "fin: 42 positivas y 70 s negativos")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("sin caer a PTT con el backend nuevo", "flujo PTT" not in txt)
    sin_errores_js(1, txt)
    bl = open(os.path.join(CAP, ".bus.log"), errors="replace").read()
    comprobar("bus: modo auto pedido", "palabra.grabacion.iniciar pal-1 modo=auto" in bl)
    comprobar("bus: ningún escucha.ptt en manos libres", "palabra paso" not in bl)
    txt = pasada("turno-y-teclado", PASOS_2, ("--palabra-corta", "--escala-auto", "1.5"), "app-v1111-2.log", 200)
    bl = open(os.path.join(CAP, ".bus.log"), errors="replace").read()
    comprobar("bus nuevo: el turno se cancela al empezar (sin ocupado)", "cancelado para grabar" in bl)
    comprobar("app: ningún reintento por ocupado con el backend nuevo", "reintento" not in txt)
    comprobar("Espacio pausa y reanuda", re.search(r"pausar → pausado=true", txt) and re.search(r"reanudar → pausado=false", txt))
    comprobar("Esc sale conservando", re.search(r"palabra\.grabacion\.cancelar pal-1", txt) and re.search(r"palabra\.grabacion\.cancelar pal-1 \(conserva [1-9]", bl))
    sin_errores_js(2, txt)
    txt = pasada("backend-anterior", PASOS_3, ("--palabra-v111", "--palabra-corta"), "app-v1111-3.log", 200)
    comprobar("ocupado → turno.cancelar y reintento", re.search(r"ocupado → turno\.cancelar y reintento 1", txt))
    comprobar("sin esperando → flujo PTT", re.search(r"sin palabra\.grabacion\.esperando → flujo PTT", txt))
    comprobar("PTT: tomas aceptadas tras caer al flujo anterior", re.search(r"palabra paso 1 rep 1 \(.*\) -> ok",
                                                                         open(os.path.join(CAP, ".bus.log"), errors="replace").read()))
    sin_errores_js(3, txt)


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
