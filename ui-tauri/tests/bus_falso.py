#!/usr/bin/env python3
"""Servidor bus-v1 FALSO para probar la app Jarvis sin backend (contrato F1 + app-v1).

Habla NDJSON en un socket Unix propio (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock) y se niega a usar
el socket real bus-v1.sock. Implementa: hola (suscripción por segmento, sesión), ping, estado.get,
texto.enviar (eco en 3 oraciones), escucha.ptt (alterna; grabaciones < 0,6 s dan turno.fin vacio/sin_voz),
turno.cancelar, y los eventos estado.cambio, turno.inicio/transcripcion/oracion/fin y tts.envelope (50 Hz, lotes de 5).
v1.1 (voz del usuario): perfil.estado/activar/borrar, enrolamiento.iniciar/cancelar y los eventos enrolamiento.frase/fin
y turno.hablante. Durante el enrolamiento, escucha.ptt graba muestras: < 0,4 s → sin_voz, < 1,0 s → muy_corta, la 4.ª
frase falla una vez con inconsistente; el resto se acepta. Con el perfil activo, los turnos de voz alternan verificado /
rechazado (turno.fin resultado "rechazado", motivo "voz_no_reconocida", sin transcripción).
No reproduce audio ni abre el micrófono.

Uso:
  python3 tests/bus_falso.py [--sock RUTA] [--con-perfil] [--sin-modelo]   # servidor (Ctrl+C para salir)
  python3 tests/bus_falso.py --probar           # autoprueba: arranca el servidor y lo ejercita con un cliente
  JARVIS_BUS_SOCK=RUTA ./src-tauri/target/release/ui-tauri
"""
import argparse, asyncio, json, math, os, secrets, signal, sys, time

MAX_LINEA = 64 * 1024
ESTADO_INICIAL = {"estado": "inactivo", "modo": "ptt", "motivo": "arranque"}


def ruta_por_defecto():
    rt = os.environ.get("XDG_RUNTIME_DIR")
    if not rt:
        sys.exit("bus_falso: falta XDG_RUNTIME_DIR (o usa --sock)")
    return os.path.join(rt, "jarvis", "bus-app-test.sock")


def casa(subs, nombre):
    """Suscripción por segmento (contrato F1 §4): 'estado', 'estado.' y 'estado.*' casan estado.cambio; '*' todo."""
    seg = nombre.split(".")
    for p in subs:
        if p == "*":
            return True
        ps = [x for x in p.rstrip("*").rstrip(".").split(".") if x]
        if ps and seg[:len(ps)] == ps:
            return True
    return False


class Cliente:
    def __init__(self, w):
        self.w, self.subs, self.seq, self.hola = w, [], 0, False

    def enviar(self, obj):
        try:
            self.w.write((json.dumps(obj, ensure_ascii=False) + "\n").encode())
        except Exception:
            pass

    def evento(self, nombre, datos):
        if not self.hola or not casa(self.subs, nombre):
            return
        self.seq += 1
        self.enviar({"v": 1, "tipo": "evento", "nombre": nombre, "ts": round(time.time(), 6), "seq": self.seq, "datos": datos})


class Jarvis:
    """Estado de un Jarvis de mentira, compartido por todos los clientes."""

    FRASES = ["Jarvis, ¿qué tengo pendiente para hoy?", "Pon una alarma a las siete y media de la mañana.",
              "Recuérdame llamar a mamá cuando salga del trabajo.", "¿Cuánto tardo en llegar a la oficina con este tráfico?",
              "Apaga las luces del salón y baja un poco la música."]

    def __init__(self, log, con_perfil=False, modelo_ok=True):
        self.clientes, self.estado, self.n, self.tarea, self.turno = set(), dict(ESTADO_INICIAL), 0, None, None
        self.grabando_desde, self.sesion, self.log = None, secrets.token_hex(6), log
        # v1.1: perfil de voz y enrolamiento (umbrales de duración ajustables para la autoprueba)
        self.modelo_ok, self.enr, self.n_enr, self.n_voz = modelo_ok, None, 0, 0
        self.t_vacio, self.t_sin_voz, self.t_corta = 0.6, 0.4, 1.0
        self.perfil = {"existe": con_perfil, "activo": con_perfil, "frases": 5 if con_perfil else 0, "umbral": 0.6 if con_perfil else None}

    def estado_perfil(self):
        return dict(self.perfil, modelo_ok=self.modelo_ok)

    async def luego(self, seg, *eventos):
        await asyncio.sleep(seg)
        for nombre, datos in eventos:
            if nombre == "estado.cambio":
                self.set_estado(datos["estado"], datos.get("motivo", "falso"))
            else:
                self.pub(nombre, datos)

    def ptt_enrolamiento(self):
        e = self.enr
        if self.grabando_desde is None:
            if self.ocupado():
                return False, ("ocupado", "Jarvis está pensando o hablando")
            self.grabando_desde = time.monotonic()
            self.set_estado("escuchando", "grabando")
            return True, {"grabando": True}
        dur, self.grabando_desde = time.monotonic() - self.grabando_desde, None
        i = e["indice"]
        base = {"sesion_id": e["sesion"], "indice": i, "total": 5}
        if dur < self.t_sin_voz:
            fr = dict(base, ok=False, calidad=0.05, motivo="sin_voz")
        elif dur < self.t_corta:
            fr = dict(base, ok=False, calidad=0.31, motivo="muy_corta")
        elif i == 4 and not e["fallo4"]:
            e["fallo4"] = True
            fr = dict(base, ok=False, calidad=0.58, motivo="inconsistente")
        else:
            fr = dict(base, ok=True, calidad=round(0.76 + 0.03 * i, 2))
        evs = [("enrolamiento.frase", fr)]
        if fr["ok"]:
            e["indice"] += 1
            if i == 5:
                self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6}
                self.enr = None
                evs.append(("enrolamiento.fin", {"sesion_id": e["sesion"], "ok": True, "umbral": 0.6}))
        self.log(f"enrolamiento frase {i} ({dur:.1f} s) -> {'ok' if fr['ok'] else fr['motivo']}")
        self.set_estado("pensando", "enrolamiento")
        self.tarea = asyncio.ensure_future(self.luego(0.35, *evs, ("estado.cambio", {"estado": "inactivo", "motivo": "enrolamiento"})))
        return True, {"grabando": False}

    def pub(self, nombre, datos):
        for c in list(self.clientes):
            c.evento(nombre, datos)

    def set_estado(self, e, motivo="falso"):
        self.estado = {"estado": e, "modo": "ptt", "motivo": motivo}
        self.pub("estado.cambio", self.estado)

    def ocupado(self):
        return (self.tarea is not None and not self.tarea.done()) or self.estado["estado"] in ("pensando", "hablando")

    def nuevo_turno(self):
        self.n += 1
        self.turno = f"t-{self.n}"
        return self.turno

    async def responder(self, tid, oraciones):
        try:
            self.set_estado("pensando")
            await asyncio.sleep(0.6)
            self.set_estado("hablando")
            for i, o in enumerate(oraciones):
                self.pub("turno.oracion", {"turno_id": tid, "idx": i, "texto": o})
                await self.envelope(tid, i, 0.5 + 0.03 * len(o))
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass

    async def envelope(self, tid, idx, dur):
        lat = 40_000_000
        t0 = time.monotonic_ns() + lat
        n = int(dur * 50)
        for k in range(0, n, 5):
            frames = []
            for j in range(k, min(n, k + 5)):
                t = j / 50
                rms = max(0.0, min(1.0, 0.18 + 0.32 * abs(math.sin(t * 9.3)) * abs(math.sin(t * 2.1 + 1))))
                frames.append({"t_mono_ns": t0 + j * 20_000_000, "rms": round(rms, 4)})
            self.pub("tts.envelope", {"turno_id": tid, "oracion_id": f"{tid}.o{idx}", "hz": 50, "latencia_salida_ns": lat, "frames": frames})
            await asyncio.sleep(0.1)

    def cmd(self, nombre, d):
        """Devuelve (ok, datos) o (False, (codigo, mensaje))."""
        if nombre == "ping":
            return True, {}
        if nombre == "estado.get":
            return True, self.estado
        if nombre == "perfil.estado":
            return True, self.estado_perfil()
        if nombre == "perfil.activar":
            if not isinstance(d.get("activo"), bool):
                return False, ("invalido", "falta activo (bool)")
            if not self.perfil["existe"]:
                return False, ("invalido", "no hay perfil de voz")
            self.perfil["activo"] = d["activo"]
            return True, {"activo": d["activo"]}
        if nombre == "perfil.borrar":
            borrado = self.perfil["existe"]
            self.perfil = {"existe": False, "activo": False, "frases": 0, "umbral": None}
            return True, {"borrado": borrado}
        if nombre == "enrolamiento.iniciar":
            if not self.modelo_ok:
                return False, ("invalido", "modelo de voz no disponible")
            if self.ocupado() or self.grabando_desde is not None:
                return False, ("ocupado", "hay un turno en curso")
            self.n_enr += 1
            self.enr = {"sesion": f"enr-{self.n_enr}", "indice": 1, "fallo4": False}
            self.log(f"enrolamiento.iniciar {self.enr['sesion']}")
            return True, {"sesion_id": self.enr["sesion"], "total": 5, "frases": self.FRASES}
        if nombre == "enrolamiento.cancelar":
            if self.enr:
                self.log(f"enrolamiento.cancelar {self.enr['sesion']}")
                self.enr = None
                if self.grabando_desde is not None:
                    self.grabando_desde = None
                    self.set_estado("inactivo", "cancelado")
            return True, {}
        if nombre == "escucha.ptt" and self.enr:
            return self.ptt_enrolamiento()
        if nombre == "texto.enviar" and self.enr:
            return False, ("ocupado", "grabación del perfil de voz en curso")
        if nombre == "texto.enviar":
            texto = (d.get("texto") or "").strip() if isinstance(d.get("texto"), str) else ""
            if not (1 <= len(texto) <= 2000):
                return False, ("invalido", "texto vacío o de más de 2000 caracteres")
            if self.ocupado() or self.grabando_desde is not None:
                return False, ("ocupado", "hay un turno en curso")
            tid = self.nuevo_turno()
            self.log(f"texto.enviar -> {tid} ({len(texto)} car.)")
            self.pub("turno.inicio", {"turno_id": tid, "activacion": "texto"})
            self.pub("turno.transcripcion", {"turno_id": tid, "texto": texto, "stt_s": 0})
            corto = texto if len(texto) <= 80 else texto[:80] + "…"
            self.tarea = asyncio.ensure_future(self.responder(tid, [
                f"Has dicho: «{corto}».", "Te respondo desde el bus de pruebas.", "Fin de la respuesta de eco."]))
            return True, {"turno_id": tid}
        if nombre == "escucha.ptt":
            if self.grabando_desde is None:
                if self.ocupado():
                    return False, ("ocupado", "Jarvis está pensando o hablando")
                tid = self.nuevo_turno()
                self.grabando_desde = time.monotonic()
                self.pub("turno.inicio", {"turno_id": tid, "activacion": "ptt"})
                self.set_estado("escuchando", "grabando")
                self.log(f"escucha.ptt abre {tid}")
                return True, {"grabando": True}
            dur, self.grabando_desde, tid = time.monotonic() - self.grabando_desde, None, self.turno
            self.log(f"escucha.ptt cierra {tid} ({dur:.1f} s)")
            verifica = self.perfil["activo"] and self.modelo_ok and dur >= self.t_vacio
            if verifica:
                self.n_voz += 1
            if dur < self.t_vacio:
                self.pub("turno.fin", {"turno_id": tid, "resultado": "vacio", "motivo": "sin_voz"})
                self.set_estado("inactivo")
            elif verifica and self.n_voz % 2 == 0:
                u = self.perfil["umbral"]
                self.log(f"voz no reconocida en {tid}")
                self.pub("turno.hablante", {"turno_id": tid, "verificado": False, "similitud": 0.23, "umbral": u})
                self.pub("turno.fin", {"turno_id": tid, "resultado": "rechazado", "motivo": "voz_no_reconocida"})
                self.set_estado("inactivo")
            else:
                if verifica:
                    self.pub("turno.hablante", {"turno_id": tid, "verificado": True, "similitud": 0.82, "umbral": self.perfil["umbral"]})
                self.set_estado("pensando", "transcribiendo")
                self.pub("turno.transcripcion", {"turno_id": tid, "texto": f"(audio de prueba de {dur:.1f} s)", "stt_s": 0.3})
                self.tarea = asyncio.ensure_future(self.responder(tid, ["Recibí tu audio de prueba.", "Esta respuesta viene del bus falso."]))
            return True, {"grabando": False}
        if nombre == "turno.cancelar" and self.enr:
            activo = self.grabando_desde is not None
            if activo:
                self.grabando_desde = None
                self.set_estado("inactivo", "cancelado")
            return True, {"cancelado": activo}
        if nombre == "turno.cancelar":
            activo = self.ocupado() or self.grabando_desde is not None
            if activo:
                if self.tarea:
                    self.tarea.cancel()
                self.grabando_desde = None
                self.pub("turno.fin", {"turno_id": self.turno, "resultado": "cancelado"})
                self.set_estado("inactivo", "cancelado")
                self.log(f"turno.cancelar {self.turno}")
            return True, {"cancelado": activo}
        return False, ("desconocido", "comando no disponible en el bus falso")

    async def atender(self, r, w):
        c = Cliente(w)
        self.clientes.add(c)
        try:
            limite = time.monotonic() + 5
            while True:
                try:
                    timeout = None if c.hola else max(0.01, limite - time.monotonic())
                    linea = await asyncio.wait_for(r.readline(), timeout)
                except asyncio.TimeoutError:
                    c.enviar({"v": 1, "tipo": "error", "nombre": "hola", "ref": "-", "datos": {"codigo": "invalido", "mensaje": "falta hola"}})
                    break
                except ValueError:  # línea > límite
                    c.enviar({"v": 1, "tipo": "error", "nombre": "invalido", "ref": "-", "datos": {"codigo": "invalido", "mensaje": "línea > 64 KiB"}})
                    break
                if not linea:
                    break
                try:
                    m = json.loads(linea)
                    assert isinstance(m, dict)
                except Exception:
                    c.enviar({"v": 1, "tipo": "error", "nombre": "invalido", "ref": "-", "datos": {"codigo": "invalido", "mensaje": "JSON inválido"}})
                    continue
                nombre, ref, d = m.get("nombre", "invalido"), m.get("id") or "-", m.get("datos") or {}
                err = lambda cod, msg: c.enviar({"v": 1, "tipo": "error", "nombre": nombre, "ref": ref, "datos": {"codigo": cod, "mensaje": msg}})
                if m.get("tipo") != "cmd" or not m.get("id"):
                    err("invalido", "se esperaba cmd con id"); continue
                if m.get("v") != 1:
                    err("v_no_soportada", "v debe ser 1"); continue
                if nombre == "hola":
                    if not d.get("cliente") or not d.get("version"):
                        err("invalido", "hola sin cliente/version"); break
                    c.subs, c.hola = list(d.get("suscribir") or []), True
                    self.log(f"hola de {d.get('cliente')} {d.get('version')} subs={c.subs}")
                    c.enviar({"v": 1, "tipo": "resp", "nombre": "hola", "ref": ref, "ts": round(time.time(), 6),
                              "datos": {"v": 1, "sesion": self.sesion, "backend": "bus-falso", "estado": self.estado}})
                    continue
                if not c.hola:
                    err("invalido", "primero hola"); continue
                ok, res = self.cmd(nombre, d)
                if ok:
                    c.enviar({"v": 1, "tipo": "resp", "nombre": nombre, "ref": ref, "ts": round(time.time(), 6), "datos": res})
                else:
                    err(*res)
                await w.drain()
        finally:
            self.clientes.discard(c)
            w.close()


async def servir(ruta, log, listo=None, **opciones):
    if os.path.basename(ruta) == "bus-v1.sock":
        sys.exit("bus_falso: me niego a usar el socket real bus-v1.sock")
    d = os.path.dirname(ruta)
    os.makedirs(d, mode=0o700, exist_ok=True)
    if os.path.exists(ruta):
        os.unlink(ruta)
    j = Jarvis(log, **opciones)
    old = os.umask(0o177)
    try:
        srv = await asyncio.start_unix_server(j.atender, path=ruta, limit=MAX_LINEA)
    finally:
        os.umask(old)
    log(f"escuchando en {ruta}")
    if listo:
        listo.set_result(j)
    try:
        async with srv:
            await srv.serve_forever()
    finally:
        if os.path.exists(ruta):
            os.unlink(ruta)


async def probar(ruta):
    """Autoprueba del propio servidor con un cliente mínimo."""
    listo = asyncio.get_running_loop().create_future()
    srv = asyncio.ensure_future(servir(ruta, lambda m: None, listo))
    j = await listo
    j.t_vacio, j.t_sin_voz, j.t_corta = 0.15, 0.05, 0.15   # autoprueba rápida: sin esperas de segundos
    r, w = await asyncio.open_unix_connection(ruta)
    n = 0

    async def cmd(nombre, datos=None):
        nonlocal n
        n += 1
        w.write((json.dumps({"v": 1, "tipo": "cmd", "nombre": nombre, "id": f"p{n}", "datos": datos or {}}) + "\n").encode())
        while True:
            m = json.loads(await asyncio.wait_for(r.readline(), 5))
            if m["tipo"] in ("resp", "error") and m["ref"] == f"p{n}":
                return m
            eventos.append(m)

    async def hasta(nombre, pred=lambda d: True):
        while True:
            for m in eventos:
                if m["nombre"] == nombre and pred(m["datos"]):
                    eventos.remove(m)
                    return m
            eventos.append(json.loads(await asyncio.wait_for(r.readline(), 10)))

    eventos = []
    h = await cmd("hola", {"cliente": "autoprueba", "version": "0", "v_soportadas": [1], "suscribir": ["estado.*", "tts.*", "turno.*", "enrolamiento.*"]})
    assert h["tipo"] == "resp" and len(h["datos"]["sesion"]) == 12, h
    assert (await cmd("texto.enviar", {"texto": "   "}))["datos"]["codigo"] == "invalido"
    t = await cmd("texto.enviar", {"texto": "hola"})
    tid = t["datos"]["turno_id"]
    assert (await cmd("texto.enviar", {"texto": "otra"}))["datos"]["codigo"] == "ocupado"
    await hasta("turno.transcripcion", lambda d: d["texto"] == "hola" and d["turno_id"] == tid)
    await hasta("turno.oracion", lambda d: d["idx"] == 2)
    await hasta("tts.envelope")
    await hasta("turno.fin", lambda d: d["resultado"] == "ok")
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is False
    await hasta("turno.fin", lambda d: d["resultado"] == "vacio" and d["motivo"] == "sin_voz")
    await cmd("texto.enviar", {"texto": "corta"})
    assert (await cmd("turno.cancelar"))["datos"]["cancelado"] is True
    await hasta("turno.fin", lambda d: d["resultado"] == "cancelado")
    assert (await cmd("modo.set"))["datos"]["codigo"] == "desconocido"
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # v1.1 — voz del usuario
    eventos.clear()
    assert (await cmd("perfil.estado"))["datos"] == {"existe": False, "activo": False, "frases": 0, "umbral": None, "modelo_ok": True}
    assert (await cmd("perfil.activar", {"activo": True}))["datos"]["codigo"] == "invalido"
    e = (await cmd("enrolamiento.iniciar"))["datos"]
    assert e["total"] == 5 and len(e["frases"]) == 5, e
    ses = e["sesion_id"]
    assert (await cmd("texto.enviar", {"texto": "hola"}))["datos"]["codigo"] == "ocupado"

    async def frase(seg):
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
        await asyncio.sleep(seg)
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is False
        f = (await hasta("enrolamiento.frase"))["datos"]
        assert f["sesion_id"] == ses, f
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
        return f["indice"], f["ok"], f.get("motivo")

    assert await frase(0) == (1, False, "sin_voz")
    assert await frase(0.08) == (1, False, "muy_corta")
    res = [await frase(0.2) for _ in range(6)]
    assert res == [(1, True, None), (2, True, None), (3, True, None), (4, False, "inconsistente"), (4, True, None), (5, True, None)], res
    fin = (await hasta("enrolamiento.fin"))["datos"]
    assert fin == {"sesion_id": ses, "ok": True, "umbral": 0.6}, fin
    p = (await cmd("perfil.estado"))["datos"]
    assert p["existe"] and p["activo"] and p["frases"] == 5, p
    assert not any(m["nombre"].startswith("turno.") for m in eventos), "el enrolamiento no debe abrir turnos"
    # verificación: 1.er turno de voz verificado (hablante antes de la transcripción), 2.º rechazado sin transcripción
    for esperado in (True, False):
        await cmd("escucha.ptt")
        await asyncio.sleep(0.2)
        await cmd("escucha.ptt")
        hb = (await hasta("turno.hablante"))["datos"]
        assert hb["verificado"] is esperado and hb["umbral"] == 0.6, hb
        if esperado:
            tr = (await hasta("turno.transcripcion"))["datos"]
            assert tr["turno_id"] == hb["turno_id"]
            await hasta("turno.fin", lambda d: d["resultado"] == "ok")
        else:
            fn = (await hasta("turno.fin"))["datos"]
            assert fn == {"turno_id": hb["turno_id"], "resultado": "rechazado", "motivo": "voz_no_reconocida"}, fn
            assert not any(m["nombre"] == "turno.transcripcion" and m["datos"]["turno_id"] == hb["turno_id"] for m in eventos)
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    assert (await cmd("perfil.activar", {"activo": False}))["datos"] == {"activo": False}
    await cmd("enrolamiento.iniciar")
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
    assert (await cmd("enrolamiento.cancelar"))["datos"] == {}
    assert (await cmd("perfil.borrar"))["datos"] == {"borrado": True}
    assert (await cmd("perfil.estado"))["datos"]["existe"] is False
    seqs = [m["seq"] for m in eventos if m["tipo"] == "evento"]
    assert seqs == sorted(seqs), "seq debe crecer"
    w.close()
    srv.cancel()
    print("bus_falso: autoprueba OK")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sock", default=None, help="ruta del socket (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock)")
    ap.add_argument("--probar", action="store_true", help="autoprueba del servidor y salir")
    ap.add_argument("--con-perfil", action="store_true", help="arranca con un perfil de voz guardado y activo")
    ap.add_argument("--sin-modelo", action="store_true", help="perfil.estado con modelo_ok:false (reconocimiento no disponible)")
    a = ap.parse_args()
    ruta = a.sock or ruta_por_defecto()
    log = lambda m: print(f"[bus_falso] {m}", file=sys.stderr, flush=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # para que se borre el socket al terminar
    try:
        asyncio.run(probar(ruta + ".probar") if a.probar else servir(ruta, log, con_perfil=a.con_perfil, modelo_ok=not a.sin_modelo))
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        if not a.probar and os.path.exists(ruta) and os.path.basename(ruta) != "bus-v1.sock":
            os.unlink(ruta)


if __name__ == "__main__":
    main()
