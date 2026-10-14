#!/usr/bin/env python3
"""Medición de CPU de la app DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=medir_cpu.py;
no usar en la sesión real: abre ventanas).

Mide el CPU (% de UN núcleo: 100 % = un núcleo entero) de la app y de todos sus procesos hijos (WebKitWebProcess, red, GPU…)
leyendo utime+stime de /proc antes y después de cada fase, y aparte el del gnome-shell anidado (lo que cuesta componer los fotogramas
que pinta la app). Fases:
  1. reposo-foco      — conectada al bus falso, inactiva, ventana con foco (primeros 30 s)
  1b. reposo-quieto   — igual, pasados 30 s sin tocar la app
  2. minimizada       — la ventana de Jarvis minimizada (Mutter vía org.gnome.Shell.Eval)
  3. restaurada       — vuelve a primer plano (comprueba que la esfera se reanuda)
  4. reposo-sin-foco  — sin foco (el shell headless no tiene teclado y no manda eventos de foco: en la app nueva lo simula el
                        paso de autotest «!ventana:sinfoco»; la app antigua no tiene ese paso y sigue igual)
  5. conversacion     — JARVIS_UI_SIM=ciclo (turnos en bucle: pensando → hablando → inactivo 2 s), ventana con foco
Con JARVIS_UI_DEBUG=1 la app escribe «FPS n estado=…» cada segundo que pinta: se resume la mediana por fase.
Variables: CAP, PRE, BIN, T, SOCK (las exporta capturas-anidadas.sh); SEG_FASE (s por fase, 20 por defecto).
Salida: tabla en el log y CAP/PRE-cpu.json.
"""
import json, os, re, subprocess, sys, time, statistics as st

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock"
SEG = float(os.environ.get("SEG_FASE", "20"))
HZ = os.sysconf("SC_CLK_TCK")


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def evaluar(js):
    r = subprocess.run(["gdbus", "call", "--session", "--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell", "--method",
                        "org.gnome.Shell.Eval", js], capture_output=True, text=True, timeout=15)
    return r.stdout.strip() or r.stderr.strip()


def hijos():
    m = {}
    for p in os.listdir("/proc"):
        if p.isdigit():
            try:
                s = open(f"/proc/{p}/stat").read()
                m.setdefault(int(s[s.rfind(")") + 2:].split()[1]), []).append(int(p))
            except OSError:
                pass
    return m


def arbol(pid):
    m, out, pila = hijos(), [], [pid]
    while pila:
        p = pila.pop(); out.append(p); pila.extend(m.get(p, []))
    return out


def ticks(pids):
    tot = 0
    for p in pids:
        try:
            s = open(f"/proc/{p}/stat").read()
            f = s[s.rfind(")") + 2:].split()
            tot += int(f[11]) + int(f[12])
        except OSError:
            pass
    return tot


def shell_pid():
    r = subprocess.run(["pgrep", "-n", "-f", "gnome-shell --headless"], capture_output=True, text=True)
    return int(r.stdout.split()[0]) if r.stdout.strip() else None


def medir(nombre, app_pid, ruta_log, seg=SEG):
    pids = arbol(app_pid); sh = shell_pid()
    a0, s0, t0 = ticks(pids), ticks([sh]) if sh else 0, time.monotonic()
    ini = len(open(ruta_log, errors="replace").read())
    time.sleep(seg)
    pids = list(set(pids) | set(arbol(app_pid)))
    a1, s1, t1 = ticks(pids), ticks([sh]) if sh else 0, time.monotonic()
    dt = t1 - t0
    app = 100.0 * (a1 - a0) / HZ / dt
    shell = 100.0 * (s1 - s0) / HZ / dt
    txt = open(ruta_log, errors="replace").read()[ini:]
    fps = [float(x) for x in re.findall(r"FPS ([\d.]+)", txt)]
    r = {"fase": nombre, "app_cpu": round(app, 1), "shell_cpu": round(shell, 1), "fps_med": round(st.median(fps), 1) if fps else 0.0,
         "fps_muestras": len(fps), "procesos": len(pids), "seg": round(dt, 1)}
    log(f"{nombre:16s} app {app:6.1f} %   shell anidado {shell:6.1f} %   fps med {r['fps_med']:5.1f} ({len(fps)} s pintados de {dt:.0f})")
    return r


def bus():
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK], stderr=subprocess.DEVNULL)
    for _ in range(50):
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(extra, salida):
    env = dict(os.environ)
    for k in ("JARVIS_UI_AUTOTEST", "JARVIS_UI_CAPTURA", "JARVIS_UI_SIM"):
        env.pop(k, None)
    env.update(JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", **extra)
    ruta = os.path.join(CAP, "." + salida)
    f = open(ruta, "w")
    return subprocess.Popen([BIN], env=env, stderr=f, stdout=f), ruta


JS_VENTANA = "global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'Jarvis')"
ACTIVAR = f"(() => {{ const w = {JS_VENTANA}; w.activate(global.get_current_time()); return w.has_focus(); }})()"


def esperar_log(ruta, texto, seg=150):
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        if texto in open(ruta, errors="replace").read():
            return True
        time.sleep(0.3)
    return False


def run():
    res = []
    b = bus()
    # el shell headless no tiene teclado: no hay eventos de foco reales; la fase «sin foco» la simula el autotest (!ventana:sinfoco)
    # cuando han pasado las tres primeras fases (el guion espera a verla en el log antes de medir)
    p, ruta = app({"JARVIS_UI_AUTOTEST": "!esperar:105000|!ventana:sinfoco|!esperar:600000"}, "app-cpu-1.log")
    t0 = time.monotonic()
    time.sleep(10)
    log("activar: " + evaluar(ACTIVAR))
    time.sleep(1)
    res.append(medir("reposo-foco", p.pid, ruta, 15))
    time.sleep(max(0, 38 - (time.monotonic() - t0)))   # > 30 s sin tocar la app → «quieto»
    res.append(medir("reposo-quieto", p.pid, ruta))
    log("minimizar: " + evaluar(f"(() => {{ const w = {JS_VENTANA}; w.minimize(); return w.minimized; }})()"))
    time.sleep(3)
    res.append(medir("minimizada", p.pid, ruta))
    log("restaurar: " + evaluar(f"(() => {{ const w = {JS_VENTANA}; w.unminimize(); w.activate(global.get_current_time()); return w.has_focus(); }})()"))
    time.sleep(4)
    res.append(medir("restaurada", p.pid, ruta))
    if not esperar_log(ruta, "ventana sinfoco (simulado)", 90):
        log("aviso: la app no simuló la pérdida de foco (versión sin el paso !ventana); se mide igual")
    time.sleep(3)
    res.append(medir("reposo-sin-foco", p.pid, ruta))
    p.terminate(); p.wait(10); b.terminate(); b.wait(10)
    time.sleep(2)
    p, ruta = app({"JARVIS_UI_SIM": "ciclo"}, "app-cpu-2.log")
    time.sleep(8)
    log("activar: " + evaluar(ACTIVAR))
    time.sleep(2)
    res.append(medir("conversacion", p.pid, ruta))
    p.terminate(); p.wait(10)
    json.dump(res, open(os.path.join(CAP, f"{PRE}-cpu.json"), "w"), indent=1)
    log("RESUMEN CPU (100 % = un núcleo)")
    for r in res:
        log(f"  {r['fase']:16s} app {r['app_cpu']:6.1f} %  shell {r['shell_cpu']:6.1f} %  fps {r['fps_med']:5.1f}")


evaluar("Main.overview.hide(); true")
run()
