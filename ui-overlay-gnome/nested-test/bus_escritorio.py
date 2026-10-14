#!/usr/bin/env python3
"""v1.17 B — bus-v1 FALSO + guion de prueba del control del escritorio (solo para GNOME Shell anidado/headless).

Sirve NDJSON en un socket propio (se niega a usar el real bus-v1.sock), espera el `hola` de la extensión y le manda órdenes de
verdad (`escritorio.orden`), esperando cada `escritorio.resultado`. Abre ventanas GTK4 de prueba (ventana_texto.py) que vuelcan
a un JSON lo que les llega, y comprueba: ventanas, enfocar, teclear (tildes, ñ, mayúsculas, símbolos, €, emoji, saltos de línea)
por el método de entrada y tecla a tecla, atajo, clic, desplazar, mover, minimizar, maximizar, cerrar, captura (pantalla y ventana,
0600, en la carpeta de capturas; rutas fuera rechazadas), seguridad (diálogo de contraseña, diálogo del shell, secretos, bloqueo),
el borde cian, y Esc del usuario → `escritorio.cancelado`. Con --editor prueba también gnome-text-editor (teclear y guardar).

Uso (dentro de la sesión aislada, ver probar-escritorio.sh):
  python3 bus_escritorio.py --sock RUTA --dir DIR_ESTADO --medios DIR_MEDIOS --capturas DIR_PNG
"""
import argparse, asyncio, json, os, stat, struct, subprocess, sys, time

P = argparse.ArgumentParser()
P.add_argument("--sock", required=True)
P.add_argument("--dir", required=True, help="estado temporal (JSON de las ventanas de prueba)")
P.add_argument("--medios", required=True, help="carpeta de medios de Jarvis de la prueba (gsettings medios-dir)")
P.add_argument("--capturas", required=True, help="dónde dejar las capturas de evidencia del guion")
P.add_argument("--editor", action="store_true", help="probar también gnome-text-editor")
P.add_argument("--bloqueo", action="store_true", help="probar también con la pantalla bloqueada (al final)")
P.add_argument("--esquema", default="", help="bus-v1.schema.json del backend: valida cada mensaje en los dos sentidos")
A = P.parse_args()

if os.path.basename(A.sock) == "bus-v1.sock":
    sys.exit("bus_escritorio: me niego a usar el socket real bus-v1.sock")

T = os.path.dirname(os.path.abspath(__file__))
cliente = {"w": None, "seq": 0, "subs": []}
conectado = asyncio.Event()
esperando = {}            # orden_id → Future
cancelados = []           # pc.cancelar recibidos (Esc del usuario)
registros = []            # escritorio.registrar recibidos
invalidos = []            # mensajes que no cumplen el esquema del backend
VALIDADOR = None
if A.esquema and os.path.isfile(A.esquema):
    import jsonschema
    with open(A.esquema, encoding="utf-8") as _f:
        _esq = json.load(_f)
    VALIDADOR = jsonschema.Draft202012Validator(_esq)


def validar(m, sentido):
    if VALIDADOR is None:
        return
    errs = sorted(VALIDADOR.iter_errors(m), key=lambda e: list(e.path))
    if errs:
        invalidos.append((sentido, m.get("nombre"), errs[0].message[:200]))
        log(f"ESQUEMA {sentido} {m.get('tipo')} {m.get('nombre')}: {errs[0].message[:200]}")
resultados = []
procesos = []
n_orden = 0
ACCIONES = ["ventanas", "enfocar", "mover", "minimizar", "maximizar", "cerrar", "teclear", "atajo", "clic", "desplazar", "captura"]


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def comprobar(nombre, cond, detalle=""):
    resultados.append((nombre, bool(cond)))
    log(f"{'OK  ' if cond else 'FALLO'} {nombre} {detalle if not cond else ''}")
    return bool(cond)


def gdbus(*args):
    r = subprocess.run(["gdbus", "call", "--session", *args], capture_output=True, text=True, timeout=15)
    return r.stdout.strip() or r.stderr.strip()


def evaluar(js):
    return gdbus("--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell", "--method", "org.gnome.Shell.Eval", js)


def diag():
    out = gdbus("--dest", "local.jarvis.Overlay", "--object-path", "/local/jarvis/Overlay", "--method",
                "org.freedesktop.DBus.Properties.Get", "local.jarvis.Overlay", "Diagnostico")
    try:
        return json.loads(out[out.index("'") + 1:out.rindex("'")])
    except Exception:
        return {"error": out}


def evidencia(nombre):
    ruta = os.path.join(A.capturas, f"v117-{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    log(f"evidencia {nombre}: {'ok' if '(true' in out else out}")


def png_tam(ruta):
    with open(ruta, "rb") as f:
        cab = f.read(24)
    if cab[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return struct.unpack(">II", cab[16:24])


def enviar(obj, comprobar_esquema=True):
    if comprobar_esquema:
        validar(obj, "bus→ext")
    w = cliente["w"]
    if w is None:
        return
    w.write((json.dumps(obj, ensure_ascii=False) + "\n").encode())


def pub(nombre, datos, comprobar_esquema=True):
    cliente["seq"] += 1
    enviar({"v": 1, "tipo": "evento", "nombre": nombre, "ts": round(time.time(), 6), "seq": cliente["seq"], "datos": datos}, comprobar_esquema)


async def orden(accion, args=None, plazo=10.0, crudo=None):
    """Publica escritorio.orden y espera el escritorio.resultado (plazo del contrato: 10 s)."""
    global n_orden
    n_orden += 1
    oid = "d-" + os.urandom(5).hex()
    fut = asyncio.get_running_loop().create_future()
    esperando[oid] = fut
    datos = crudo if crudo is not None else {"orden_id": oid, "accion": accion, "args": args or {}, "plazo_s": 10}
    if crudo is not None and "orden_id" in crudo:
        esperando[crudo["orden_id"]] = fut
    t0 = time.monotonic()
    # una acción fuera del contrato se manda a propósito (para ver que la extensión la rechaza): no se valida
    pub("escritorio.orden", datos, comprobar_esquema=accion in ACCIONES)
    try:
        r = await asyncio.wait_for(fut, plazo)
    except asyncio.TimeoutError:
        r = {"ok": False, "error": {"codigo": "sin_respuesta"}}
    r["_ms"] = round((time.monotonic() - t0) * 1000)
    return r


async def atender(r, w):
    try:
        while True:
            linea = await r.readline()
            if not linea:
                break
            try:
                m = json.loads(linea)
            except Exception:
                continue
            if m.get("tipo") != "cmd":
                continue
            validar(m, "ext→bus")
            n, ref, d = m.get("nombre"), m.get("id"), m.get("datos") or {}
            if n == "hola":
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": "hola", "ref": ref,
                                     "datos": {"v": 1, "sesion": "falso", "backend": "bus-escritorio",
                                               "estado": {"estado": "inactivo", "modo": "wake"}}}) + "\n").encode())
                cliente.update(w=w, subs=list(d.get("suscribir") or []))
                log(f"hola de {d.get('cliente')} {d.get('version')}")
                conectado.set()
            elif n == "escritorio.resultado":
                f = esperando.pop(d.get("orden_id"), None)
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": n, "ref": ref, "datos": {"aceptado": f is not None}}) + "\n").encode())
                if f and not f.done():
                    f.set_result(d)
            elif n == "escritorio.registrar":
                registros.append(d)
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": n, "ref": ref, "datos": {"plazo_s": 10}}) + "\n").encode())
                log(f"escritorio.registrar {json.dumps(d)}")
            elif n == "pc.cancelar":
                cancelados.append(d)
                w.write((json.dumps({"v": 1, "tipo": "resp", "nombre": n, "ref": ref, "datos": {"cancelado": True}}) + "\n").encode())
                log(f"pc.cancelar {json.dumps(d)}")
            else:
                # el resto (reunion.estado, tarea.listar…) no existe en este bus falso
                w.write((json.dumps({"v": 1, "tipo": "error", "nombre": n, "ref": ref,
                                     "datos": {"codigo": "desconocido", "mensaje": "bus de prueba"}}) + "\n").encode())
    finally:
        if cliente["w"] is w:
            cliente["w"] = None
        w.close()


def abrir_ventana(titulo, salida, *extra):
    env = dict(os.environ)
    p = subprocess.Popen([sys.executable, os.path.join(T, "ventana_texto.py"), "--titulo", titulo, "--salida", salida, *extra],
                         env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    procesos.append(p)
    return p


def leer(salida):
    try:
        with open(salida, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


async def esperar_que(pred, seg=5.0):
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        v = pred()
        if v:
            return v
        await asyncio.sleep(0.15)
    return pred()


async def ventana_por_titulo(titulo, seg=8.0):
    async def buscar():
        r = await orden("ventanas")
        for v in (r.get("datos") or {}).get("ventanas", []):
            if v.get("titulo") == titulo:
                return v
        return None
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        v = await buscar()
        if v:
            return v
        await asyncio.sleep(0.4)
    return None


# una tecla Esc de OTRO dispositivo virtual (como el teclado de Jeampier), por Eval en la sesión anidada
ESC_USUARIO = ("const C = imports.gi.Clutter, G = imports.gi.GLib; global._jarvisPruebaTeclado ??= C.get_default_backend().get_default_seat()"
               ".create_virtual_device(C.InputDeviceType.KEYBOARD_DEVICE); const d = global._jarvisPruebaTeclado;"
               " d.notify_keyval(G.get_monotonic_time(), 0xff1b, C.KeyState.PRESSED); d.notify_keyval(G.get_monotonic_time(), 0xff1b, C.KeyState.RELEASED); true")

TEXTO = "Hola, ¿qué tal? Año ÑANDÚ — café €5 @#$%&/()=?¡ «comillas» ü\nSegunda línea:\tfin 😀"


async def guion():
    os.makedirs(os.path.dirname(A.sock), mode=0o700, exist_ok=True)
    if os.path.exists(A.sock):
        os.unlink(A.sock)
    old = os.umask(0o177)
    try:
        srv = await asyncio.start_unix_server(atender, path=A.sock, limit=1024 * 1024)
    finally:
        os.umask(old)
    log(f"bus falso en {A.sock}")
    try:
        await asyncio.wait_for(conectado.wait(), 40)
    except asyncio.TimeoutError:
        log("la extensión no se conectó en 40 s"); return
    evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
    await asyncio.sleep(1.0)
    comprobar("hola se suscribe a escritorio.orden", "escritorio.orden" in cliente["subs"], str(cliente["subs"]))
    await esperar_que(lambda: registros, 3)
    comprobar("escritorio.registrar con las 11 acciones", registros and len(registros[-1].get("acciones", [])) == 11, str(registros))
    d = diag()
    comprobar("par del socket confiable (mismo uid)", d.get("parConfiable") is True, json.dumps(d.get("control")))
    comprobar("control en reposo: sin indicador", d.get("control", {}).get("activo") is False and d["control"]["indicador"] == 0, json.dumps(d.get("control")))

    # ---------- ventanas de prueba ----------
    sal_im = os.path.join(A.dir, "v-im.json"); sal_kv = os.path.join(A.dir, "v-kv.json")
    abrir_ventana("Prueba Jarvis IM", sal_im)
    abrir_ventana("Prueba Jarvis teclas", sal_kv, "--sin-im")
    v_im = await ventana_por_titulo("Prueba Jarvis IM")
    v_kv = await ventana_por_titulo("Prueba Jarvis teclas")
    await asyncio.sleep(1.5)   # que terminen de mapearse (la última abierta se lleva el foco al aparecer)
    r = await orden("ventanas")
    vs = (r.get("datos") or {}).get("ventanas", [])
    comprobar("ventanas: lista las dos ventanas de prueba", v_im and v_kv, json.dumps(vs, ensure_ascii=False)[:400])
    if not (v_im and v_kv):
        srv.close(); return
    campos = {"id", "app", "titulo", "pid", "enfocada", "minimizada", "espacio"}
    comprobar("ventanas: campos del contrato", all(campos <= set(v) for v in vs), str(vs[0].keys() if vs else ""))
    comprobar("ventanas: pid real", v_im["pid"] == procesos[0].pid, f"{v_im['pid']} vs {procesos[0].pid}")
    comprobar("ventanas: espacio de trabajo 0", v_im["espacio"] == 0, str(v_im["espacio"]))
    comprobar("ventanas: una sola enfocada", sum(1 for v in vs if v["enfocada"]) <= 1)
    log(f"ventanas: {len(vs)} en {r['_ms']} ms")

    # ---------- enfocar + teclear (método de entrada) ----------
    r = await orden("enfocar", {"titulo": "Prueba Jarvis IM"})
    comprobar("enfocar por título → {id}", r.get("ok") and r["datos"]["id"] == v_im["id"], json.dumps(r, ensure_ascii=False))
    comprobar("ventanas: id entero y app = id de la app", isinstance(v_im["id"], int) and isinstance(v_im["app"], str), json.dumps(v_im, ensure_ascii=False))
    await asyncio.sleep(0.6)
    r = await orden("ventanas")
    foco = [v for v in r["datos"]["ventanas"] if v["enfocada"]]
    log("foco según el shell: " + evaluar("global.display.focus_window?.get_title() ?? 'ninguna'"))
    comprobar("enfocar: la ventana queda enfocada", foco and foco[0]["id"] == v_im["id"], json.dumps(foco, ensure_ascii=False))
    d = diag()
    comprobar("indicador visible mientras controla (borde por monitor + aviso)", d["control"]["activo"] and d["control"]["indicador"] >= 2 and d["control"]["esc"], json.dumps(d["control"]))
    evidencia("01-indicador")
    r = await orden("teclear", {"texto": TEXTO})
    texto = (await esperar_que(lambda: leer(sal_im).get("texto") == TEXTO and leer(sal_im), 5)) or leer(sal_im)
    comprobar("teclear (método de entrada): tildes, ñ, mayúsculas, símbolos, €, emoji, \\n y \\t llegan exactos",
              r.get("ok") and texto.get("texto") == TEXTO, f"r={json.dumps(r, ensure_ascii=False)} recibido={texto.get('texto')!r}")
    log(f"teclear IM: {json.dumps(r.get('datos'), ensure_ascii=False)} en {r['_ms']} ms")
    evidencia("02-teclear-im")

    # atajo ctrl+a + teclear reemplaza
    r1 = await orden("atajo", {"teclas": "ctrl+a"})
    r2 = await orden("teclear", {"texto": "Reemplazado ñ"})
    t = await esperar_que(lambda: leer(sal_im).get("texto") == "Reemplazado ñ", 4)
    comprobar("atajo ctrl+a y teclear encima", r1.get("ok") and r2.get("ok") and t, f"{r1} {r2} {leer(sal_im).get('texto')!r}")
    r = await orden("atajo", {"teclas": "ctrl+w"})
    comprobar("atajo destructivo se informa (destructivo:true)", r.get("ok") and r["datos"].get("destructivo") is True, json.dumps(r))

    # ---------- teclear tecla a tecla (sin método de entrada) ----------
    r = await orden("enfocar", {"id": v_kv["id"]})
    await asyncio.sleep(0.6)
    TK = "Hola Mundo! año ÑU á é í ó ú ü ¿? ¡sí! 123 @#"
    r = await orden("teclear", {"texto": TK})
    t = await esperar_que(lambda: leer(sal_kv).get("texto") == TK and leer(sal_kv), 5) or leer(sal_kv)
    comprobar("teclear tecla a tecla (keyvals, distribución latam): texto exacto", r.get("ok") and t.get("texto") == TK,
              f"r={json.dumps(r, ensure_ascii=False)} recibido={t.get('texto')!r}")
    log(f"teclear keyvals: via={r.get('datos', {}).get('via')} recibido={t.get('texto')!r} teclas={t.get('teclas')}")
    TK2 = "€ — «x» 😀"
    await orden("atajo", {"teclas": "ctrl+a"})
    r = await orden("teclear", {"texto": TK2})
    t2 = await esperar_que(lambda: leer(sal_kv).get("texto") == TK2 and leer(sal_kv), 3) or leer(sal_kv)
    log(f"teclear keyvals fuera de la distribución ({TK2!r}): recibido={t2.get('texto')!r} (informativo)")

    # ---------- clic y desplazar ----------
    r = await orden("ventanas")
    vk = next(v for v in r["datos"]["ventanas"] if v["id"] == v_kv["id"])
    cx, cy = vk["x"] + vk["ancho"] // 2, vk["y"] + vk["alto"] - 120
    n0 = len(leer(sal_kv).get("clics", []))
    r = await orden("clic", {"x": cx, "y": cy})
    c = await esperar_que(lambda: len(leer(sal_kv).get("clics", [])) > n0, 3)
    clics = leer(sal_kv).get("clics", [])
    comprobar("clic izquierdo llega a la ventana", r.get("ok") and c and clics[-1][2] == 1, f"{r} {clics[-3:]}")
    r = await orden("clic", {"x": cx, "y": cy, "boton": "derecho"})
    await esperar_que(lambda: leer(sal_kv).get("clics", [])[-1:] and leer(sal_kv)["clics"][-1][2] == 3, 3)
    comprobar("clic derecho (botón 3)", r.get("ok") and leer(sal_kv)["clics"][-1][2] == 3, str(leer(sal_kv).get("clics", [])[-2:]))
    s0 = leer(sal_kv).get("scroll_dy", 0)
    r = await orden("desplazar", {"dy": 3, "x": cx, "y": cy})
    s = await esperar_que(lambda: leer(sal_kv).get("scroll_dy", 0) > s0, 3)
    comprobar("desplazar 3 pasos hacia abajo", r.get("ok") and s, f"{r} dy={leer(sal_kv).get('scroll_dy')}")
    r = await orden("clic", {"x": 99999, "y": 5})
    comprobar("clic fuera de la pantalla → invalido", not r.get("ok") and r["error"]["codigo"] == "invalido", json.dumps(r))

    # ---------- mover / maximizar / minimizar ----------
    r = await orden("mover", {"id": v_kv["id"], "x": 60, "y": 80, "ancho": 700, "alto": 420})
    await asyncio.sleep(0.6)
    r2 = await orden("ventanas")
    vk = next(v for v in r2["datos"]["ventanas"] if v["id"] == v_kv["id"])
    comprobar("mover: posición y tamaño aplicados", r.get("ok") and abs(vk["x"] - 60) <= 2 and abs(vk["y"] - 80) <= 40 and abs(vk["ancho"] - 700) <= 2 and abs(vk["alto"] - 420) <= 2,
              json.dumps(vk, ensure_ascii=False))
    evidencia("03-movida")
    r = await orden("maximizar", {"id": v_kv["id"]})
    await asyncio.sleep(0.6)
    r2 = await orden("ventanas")
    vk = next(v for v in r2["datos"]["ventanas"] if v["id"] == v_kv["id"])
    comprobar("maximizar", r.get("ok") and vk.get("maximizada") and vk["ancho"] >= 1200, json.dumps(vk, ensure_ascii=False))
    r = await orden("minimizar", {"id": v_kv["id"]})
    await asyncio.sleep(0.6)
    r2 = await orden("ventanas")
    vk = next(v for v in r2["datos"]["ventanas"] if v["id"] == v_kv["id"])
    comprobar("minimizar", r.get("ok") and vk["minimizada"], json.dumps(vk, ensure_ascii=False))
    r = await orden("captura", {"id": v_kv["id"]})
    comprobar("captura de ventana minimizada → invalido", not r.get("ok") and r["error"]["codigo"] == "invalido", json.dumps(r, ensure_ascii=False))
    r = await orden("enfocar", {"titulo": "teclas"})
    await asyncio.sleep(0.6)
    r2 = await orden("ventanas")
    vk = next(v for v in r2["datos"]["ventanas"] if v["id"] == v_kv["id"])
    comprobar("enfocar una minimizada la restaura", r.get("ok") and not vk["minimizada"] and vk["enfocada"], json.dumps(r, ensure_ascii=False)[:300])

    # ---------- captura ----------
    capdir = os.path.join(A.medios, "capturas")
    r = await orden("captura", {})
    ruta = (r.get("datos") or {}).get("ruta", "")
    ok = r.get("ok") and os.path.isfile(ruta) and os.path.dirname(ruta) == capdir
    modo = stat.S_IMODE(os.stat(ruta).st_mode) if ok else None
    tam = png_tam(ruta) if ok else None
    comprobar("captura de pantalla: PNG en <medios>/capturas con 0600", ok and modo == 0o600 and tam == (1280, 720),
              f"{json.dumps(r, ensure_ascii=False)} modo={oct(modo or 0)} tam={tam}")
    comprobar("carpeta de capturas 0700", stat.S_IMODE(os.stat(capdir).st_mode) == 0o700, oct(stat.S_IMODE(os.stat(capdir).st_mode)))
    destino = os.path.join(capdir, "prueba-ventana.png")
    r = await orden("captura", {"id": v_im["id"], "ruta": destino})
    tam = png_tam(destino) if os.path.isfile(destino) else None
    comprobar("captura de una ventana a la ruta pedida (0600, tamaño de la ventana)",
              r.get("ok") and tam and tam == (r["datos"]["ancho"], r["datos"]["alto"]) and stat.S_IMODE(os.stat(destino).st_mode) == 0o600,
              f"{json.dumps(r, ensure_ascii=False)} tam={tam}")
    r = await orden("captura", {"id": v_im["id"], "ruta": destino})
    comprobar("captura: nunca sobrescribe", not r.get("ok"), json.dumps(r, ensure_ascii=False))
    for mala in ["/tmp/fuera.png", os.path.join(capdir, "..", "x.png"), os.path.join(A.medios, "x.png"), os.path.join(capdir, "x.jpg"),
                 os.path.join(capdir, "sub", "x.png")]:
        r = await orden("captura", {"ruta": mala})
        comprobar(f"captura rechaza {mala.replace(A.medios, '<medios>')}", not r.get("ok") and r["error"]["codigo"] == "invalido" and not os.path.exists(mala),
                  json.dumps(r, ensure_ascii=False))
    # un enlace simbólico en el lugar del archivo no se sigue
    enlace = os.path.join(capdir, "enlace.png"); objetivo = os.path.join(A.dir, "objetivo.png")
    os.symlink(objetivo, enlace)
    r = await orden("captura", {"ruta": enlace})
    comprobar("captura no sigue un enlace simbólico", not r.get("ok") and not os.path.exists(objetivo), json.dumps(r, ensure_ascii=False))
    os.unlink(enlace)

    # ---------- seguridad ----------
    r = await orden("teclear", {"texto": "mi tarjeta 4111 1111 1111 1111"})
    comprobar("teclear un número de tarjeta → prohibido", not r.get("ok") and r["error"]["codigo"] == "prohibido", json.dumps(r, ensure_ascii=False))
    sal_pw = os.path.join(A.dir, "v-pw.json")
    abrir_ventana("Desbloquear llavero", sal_pw, "--app-id", "org.gnome.keyring.PrompterPrueba")
    v_pw = await ventana_por_titulo("Desbloquear llavero")
    if comprobar("ventana de llavero abierta", v_pw):
        await asyncio.sleep(1.0)
        r = await orden("enfocar", {"id": v_pw["id"]})
        comprobar("enfocar el diálogo de llavero", r.get("ok") and r["datos"]["ventana"]["enfocada"], json.dumps(r, ensure_ascii=False)[:300])
        await asyncio.sleep(0.4)
        r = await orden("teclear", {"texto": "hunter2"})
        await asyncio.sleep(0.5)
        comprobar("teclear en un diálogo de contraseña/llavero → prohibido y no llega nada",
                  not r.get("ok") and r["error"]["codigo"] == "prohibido" and not leer(sal_pw).get("texto"), json.dumps(r, ensure_ascii=False))
        r = await orden("atajo", {"teclas": "ctrl+v"})
        comprobar("atajo en un diálogo de contraseña → prohibido", not r.get("ok") and r["error"]["codigo"] == "prohibido", json.dumps(r, ensure_ascii=False))
        r = await orden("cerrar", {"id": v_pw["id"]})
        comprobar("cerrar una ventana (delete)", r.get("ok"), json.dumps(r, ensure_ascii=False))
        await asyncio.sleep(0.8)
        comprobar("cerrar: la ventana desaparece", not await ventana_por_titulo("Desbloquear llavero", 1.0))
    # diálogo modal del shell («Ejecutar un comando», como el de polkit/llavero del shell)
    evaluar("Main.openRunDialog(); true")
    await asyncio.sleep(0.8)
    r = await orden("teclear", {"texto": "rm -rf"})
    comprobar("teclear con un diálogo del shell abierto → prohibido", not r.get("ok") and r["error"]["codigo"] == "prohibido", json.dumps(r, ensure_ascii=False))
    r = await orden("clic", {"x": 640, "y": 360})
    comprobar("clic con un diálogo del shell abierto → prohibido", not r.get("ok") and r["error"]["codigo"] == "prohibido", json.dumps(r, ensure_ascii=False))
    evaluar("Main.layoutManager.modalDialogGroup.get_children().forEach(c => (c.close ?? c._delegate?.close)?.call(c._delegate ?? c)); true")
    await asyncio.sleep(0.8)

    # ---------- órdenes inválidas ----------
    r = await orden("formatear", {})
    comprobar("acción desconocida → no_soportado", not r.get("ok") and r["error"]["codigo"] == "no_soportado", json.dumps(r, ensure_ascii=False))
    r = await orden("mover", {"id": "999999999", "x": 1, "y": 1})
    comprobar("ventana inexistente → no_encontrado", not r.get("ok") and r["error"]["codigo"] == "no_encontrado", json.dumps(r, ensure_ascii=False))

    # ---------- Esc del usuario ----------
    await orden("enfocar", {"id": v_im["id"]})
    await asyncio.sleep(0.4)
    d = diag()
    comprobar("antes de Esc: control activo con Esc reservada", d["control"]["activo"] and d["control"]["esc"], json.dumps(d["control"]))
    # una tecla Esc de OTRO dispositivo virtual (como el teclado de Jeampier)
    out = evaluar(ESC_USUARIO)
    c = await esperar_que(lambda: cancelados, 3)
    d = diag()
    comprobar("Esc → cmd pc.cancelar y se quita el indicador",
              c and d["control"]["ultimaCancelacion"] == "esc" and not d["control"]["activo"] and d["control"]["indicador"] == 0,
              f"eval={out} cancelados={cancelados} control={json.dumps(d['control'])}")
    r = await orden("teclear", {"texto": "no debería"})
    comprobar("tras Esc, las órdenes inmediatas se rechazan (no_permitido/cancelado)",
              not r.get("ok") and r["error"]["codigo"] == "no_permitido" and r["error"].get("motivo") == "cancelado", json.dumps(r, ensure_ascii=False))
    await asyncio.sleep(4.5)
    r = await orden("ventanas")
    comprobar("pasada la pausa, vuelve a aceptar órdenes", r.get("ok"), json.dumps(r, ensure_ascii=False)[:200])
    # Esc a mitad de un tecleo largo (tecla a tecla): corta el tecleo y la orden responde cancelado
    await orden("enfocar", {"id": v_kv["id"]})
    await asyncio.sleep(0.5)
    await orden("atajo", {"teclas": "ctrl+a"})
    await orden("atajo", {"teclas": "delete"})
    await asyncio.sleep(0.4)
    largo = "abcdefghij" * 200
    t = asyncio.create_task(orden("teclear", {"texto": largo}))
    await asyncio.sleep(0.35)
    evaluar(ESC_USUARIO)
    r = await t
    await asyncio.sleep(0.5)
    n = len(leer(sal_kv).get("texto", ""))
    comprobar("Esc a mitad de teclear: se corta y la orden responde no_permitido/cancelado",
              not r.get("ok") and r["error"].get("motivo") == "cancelado" and 0 < n < len(largo), f"{json.dumps(r, ensure_ascii=False)} tecleados={n}")
    await asyncio.sleep(4.5)
    # Esc inyectada por la propia orden `atajo` NO cancela
    nc = len(cancelados)
    r = await orden("atajo", {"teclas": "esc"})
    await asyncio.sleep(0.5)
    comprobar("atajo «esc» de Jarvis no se toma como cancelación", r.get("ok") and len(cancelados) == nc and diag()["control"]["esc"], json.dumps(r))

    # ---------- gnome-text-editor (opcional) ----------
    if A.editor:
        await editor()

    # ---------- indicador se apaga solo ----------
    await asyncio.sleep(7)
    d = diag()
    comprobar("el aviso se apaga solo ~6 s después de la última orden", not d["control"]["activo"] and d["control"]["indicador"] == 0 and not d["control"]["esc"], json.dumps(d["control"]))

    if A.bloqueo:
        evaluar("Main.screenShield.lock(false); true")
        await asyncio.sleep(2)
        r = await orden("teclear", {"texto": "no"}, plazo=4)
        estado = evaluar("Main.extensionManager.lookup('jarvis-overlay@jarvis.local')?.state")
        # GNOME desactiva las extensiones al bloquear (sin session-modes unlock-dialog): no queda nadie que obedezca
        comprobar("pantalla bloqueada → no se ejecuta nada (bloqueado, o extensión desactivada por GNOME)",
                  not r.get("ok") and (r["error"].get("motivo") == "bloqueado" or r["error"]["codigo"] == "sin_respuesta"), f"{json.dumps(r, ensure_ascii=False)} estado_ext={estado}")
        log(f"bloqueo: {json.dumps(r, ensure_ascii=False)} estado de la extensión={estado}")

    if VALIDADOR is not None:
        comprobar("todos los mensajes cumplen bus-v1.schema.json del backend (en los dos sentidos)", not invalidos, str(invalidos[:5]))
    ok = sum(1 for _, b in resultados if b)
    log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
    for n, b in resultados:
        if not b:
            log(f"  falló: {n}")
    srv.close()


async def editor():
    archivo = os.path.join(A.dir, "nota-editor.txt")
    open(archivo, "w").close()
    p = subprocess.Popen(["gnome-text-editor", "--standalone", "--new-window", archivo], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    procesos.append(p)
    v = None
    for _ in range(30):
        r = await orden("ventanas")
        v = next((x for x in r["datos"]["ventanas"] if "nota-editor" in x["titulo"]), None)
        if v:
            break
        await asyncio.sleep(0.5)
    if not comprobar("gnome-text-editor abierto", v):
        return
    log(f"gnome-text-editor: app={v['app']!r} wm_class={v.get('wm_class')!r}")
    # como el fixture del contrato (evento.escritorio.orden.json): enfocar por id de la app
    r = await orden("enfocar", {"app": "org.gnome.TextEditor"})
    comprobar("enfocar {app:'org.gnome.TextEditor'} (fixture del contrato)", r.get("ok") and r["datos"]["id"] == v["id"], json.dumps(r, ensure_ascii=False)[:300])
    await asyncio.sleep(1.0)
    TE = "Línea con tildes: canción, pingüino, ÑANDÚ, ¿qué? ¡sí!\nSegunda línea €"
    r = await orden("teclear", {"texto": TE})
    await asyncio.sleep(0.5)
    r2 = await orden("atajo", {"teclas": "ctrl+s"})
    contenido = await esperar_que(lambda: open(archivo, encoding="utf-8").read().rstrip("\n") == TE and True, 6)
    real = open(archivo, encoding="utf-8").read()
    comprobar("gnome-text-editor: teclear con tildes + ctrl+s guarda el texto exacto", r.get("ok") and r2.get("ok") and contenido,
              f"via={r.get('datos', {}).get('via')} guardado={real!r}")
    evidencia("04-editor")
    p.terminate()


async def main():
    try:
        await guion()
    finally:
        for p in procesos:
            if p.poll() is None:
                p.terminate()
        for p in procesos:
            try:
                p.wait(3)
            except Exception:
                p.kill()


asyncio.run(main())
