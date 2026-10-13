#!/usr/bin/env python3
"""Servidor bus-v1 FALSO para probar la app Jarvis sin backend (contrato F1 + app-v1).

Habla NDJSON en un socket Unix propio (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock) y se niega a usar
el socket real bus-v1.sock. Implementa: hola (suscripción por segmento, sesión), ping, estado.get,
texto.enviar (eco en 3 oraciones), escucha.ptt (alterna; grabaciones < 0,6 s dan turno.fin vacio/sin_voz),
turno.cancelar, y los eventos estado.cambio, turno.inicio/transcripcion/oracion/fin y tts.envelope (50 Hz, lotes de 5).
No reproduce audio ni abre el micrófono.

Uso:
  python3 tests/bus_falso.py [--sock RUTA]      # servidor (Ctrl+C para salir)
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

    def __init__(self, log):
        self.clientes, self.estado, self.n, self.tarea, self.turno = set(), dict(ESTADO_INICIAL), 0, None, None
        self.grabando_desde, self.sesion, self.log = None, secrets.token_hex(6), log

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
            if dur < 0.6:
                self.pub("turno.fin", {"turno_id": tid, "resultado": "vacio", "motivo": "sin_voz"})
                self.set_estado("inactivo")
            else:
                self.set_estado("pensando", "transcribiendo")
                self.pub("turno.transcripcion", {"turno_id": tid, "texto": f"(audio de prueba de {dur:.1f} s)", "stt_s": 0.3})
                self.tarea = asyncio.ensure_future(self.responder(tid, ["Recibí tu audio de prueba.", "Esta respuesta viene del bus falso."]))
            return True, {"grabando": False}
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


async def servir(ruta, log, listo=None):
    if os.path.basename(ruta) == "bus-v1.sock":
        sys.exit("bus_falso: me niego a usar el socket real bus-v1.sock")
    d = os.path.dirname(ruta)
    os.makedirs(d, mode=0o700, exist_ok=True)
    if os.path.exists(ruta):
        os.unlink(ruta)
    j = Jarvis(log)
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
    await listo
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
    h = await cmd("hola", {"cliente": "autoprueba", "version": "0", "v_soportadas": [1], "suscribir": ["estado.*", "tts.*", "turno.*"]})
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
    seqs = [m["seq"] for m in eventos if m["tipo"] == "evento"]
    assert seqs == sorted(seqs), "seq debe crecer"
    w.close()
    srv.cancel()
    print("bus_falso: autoprueba OK")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sock", default=None, help="ruta del socket (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock)")
    ap.add_argument("--probar", action="store_true", help="autoprueba del servidor y salir")
    a = ap.parse_args()
    ruta = a.sock or ruta_por_defecto()
    log = lambda m: print(f"[bus_falso] {m}", file=sys.stderr, flush=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # para que se borre el socket al terminar
    try:
        asyncio.run(probar(ruta + ".probar") if a.probar else servir(ruta, log))
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        if not a.probar and os.path.exists(ruta) and os.path.basename(ruta) != "bus-v1.sock":
            os.unlink(ruta)


if __name__ == "__main__":
    main()
