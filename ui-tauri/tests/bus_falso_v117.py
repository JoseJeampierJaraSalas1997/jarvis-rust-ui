"""v1.17 del bus FALSO (contrato app-v1 §v1.17, «Protocolo v1.17»): control total — tu Chrome, tu escritorio, el documento activo.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). NO toca nada real: ni Chrome, ni ventanas, ni el teclado.
Los mensajes tienen la forma de los fixtures reales (`wt-control/jarvis/ipc/schema/fixtures/validos/*`).

· «abre Chrome con mi perfil de aybarsac» → vía `abrir_chrome` + `ejecutor.accion {tipo:"chrome", resumen:"Abrí Chrome con tu perfil aybarsac.com"}`.
· «en esa página dale clic a Reportes» / «haz clic en …» → vía `controlar_web` + dos `ejecutor.accion {tipo:"web"}` («Leí la página …»,
  «Hice clic en "Reportes"»).
· «envía el formulario …» → vía `controlar_web` + `ejecutor.solicitud {origen:"web", tipo:"web", destino, pedido_por, comando:"Enviar el
  formulario en aybarsac.com", carpeta = destino}` + `atencion.requerida`. «cierra la ventana de LibreOffice» → lo mismo con
  `origen:"escritorio"` («Cerrar la ventana de LibreOffice con cambios», «Ventana «Informe.odt» (LibreOffice Writer)»). `ejecutor.responder`
  de estas: aprobar → `ejecutor.accion` web/escritorio con lo hecho; rechazar → nada; siempre `atencion.resuelta`.
· «usa la PC para …» / «usa la computadora …» → vía `usar_pc`; en segundo plano, pasos `ejecutor.accion {tipo, resumen:"Paso n/25: …",
  paso, pasos_max:25}` cada 1,5 s (×--escala-pc; «… despacio» → cada 4 s, 12 pasos) y uno web por medio; «… con OK» → en el paso 3 deja una
  tarjeta web y espera la respuesta. `pc.cancelar {}` → `{cancelado}` (corta el bucle y retira sus tarjetas con `atencion.resuelta`).
· «mira este documento» → vía `documento_activo` + `ejecutor.accion {tipo:"documento"}`.
· `web.clientes` → un Chrome «aybarsac.com» enfocado; `escritorio.estado` → extensión y AT-SPI con sus acciones.
· --sin-v117: `pc.cancelar`, `web.clientes` y `escritorio.estado` no existen (backend anterior).
· --caer-tras S: S s después del primer `hola`, el «backend» se cae: borra el socket, corta las conexiones y el proceso sale (como cuando el
  «Detener» del dock apagó jarvis-voz). Para probar «Jarvis está apagado» → «Volver a encender Jarvis» con un lanzador falso.
"""
import asyncio, os, re, secrets, time

PASOS_PC = ["Miro qué ventanas hay abiertas", "Enfoco «Editor de texto»", "Abro el menú principal", "Clic en «Preferencias»",
            "Clic en la pestaña «Apariencia»", "Elijo el tema «Oscuro»", "Cierro las preferencias", "Compruebo que quedó en oscuro",
            "Vuelvo a la ventana anterior", "Leo el título de la ventana", "Reviso la barra de estado", "Listo: tema oscuro activado"]


class V117:
    """Estado y comandos v1.17 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v117(self, sin_v117=False, caer_tras=0.0, escala_pc=1.0):
        self.sin_v117, self.caer_tras, self.escala_pc = sin_v117, caer_tras, escala_pc
        self.pc_tarea, self.pc_sols, self.pc_ok, self.ruta_sock = None, set(), None, None

    # ---------- el backend se cae (--caer-tras) ----------
    def al_hola_v117(self):
        if self.caer_tras > 0:
            seg, self.caer_tras = self.caer_tras, 0
            asyncio.ensure_future(self.caer(seg))

    async def caer(self, seg):
        await asyncio.sleep(seg)
        self.log(f"--caer-tras: el backend se cae ({len(self.clientes)} clientes)")
        if self.ruta_sock and os.path.exists(self.ruta_sock):
            os.unlink(self.ruta_sock)
        for c in list(self.clientes):
            try:
                c.w.close()
            except Exception:
                pass
        await asyncio.sleep(0.2)
        os._exit(0)

    # ---------- router ----------
    def router_v117(self, tid, texto):
        low = texto.strip().lower()
        if re.search(r"\bchrome\b", low) and re.search(r"\b(abre|ábreme|abreme|abrir)\b", low):
            m = re.search(r"perfil(?: de)?\s+([\w.-]+)", low)
            return self.turno_chrome(tid, (m.group(1) if m else "personal").rstrip("."))
        if re.search(r"\b(env[ií]a|envía|manda)\b.*\bformulario\b", low):
            return self.turno_peligroso(tid, "web", "Enviar el formulario en aybarsac.com", "Chrome · aybarsac.com · intranet.aybarsac.com",
                                        "Envía un formulario: no se puede deshacer", "controlar_web")
        if re.search(r"\bcierra\b.*\b(libreoffice|informe|ventana)\b", low):
            return self.turno_peligroso(tid, "escritorio", "Cerrar la ventana de LibreOffice con cambios", "Ventana «Informe.odt» (LibreOffice Writer)",
                                        "Puede tener trabajo sin guardar", "controlar_web")
        if re.search(r"(dale clic|haz clic|pulsa|clic en)\b", low):
            m = re.search(r"(?:dale clic a|haz clic en|pulsa|clic en)\s+[«\"']?([^»\"'.]+)", texto, re.I)
            return self.turno_web(tid, (m.group(1).strip() if m else "Reportes")[:60])
        if re.search(r"\busa (la )?(pc|computadora|compu)\b", low):
            return self.turno_usar_pc(tid, low)
        if re.search(r"\b(mira|lee|resume)\b.*\bdocumento\b", low):
            return self.turno_documento(tid)
        return None

    async def turno_chrome(self, tid, perfil):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "abrir_chrome"})
            await asyncio.sleep(0.3)
            nombre = "aybarsac.com" if "aybar" in perfil else perfil
            self.pub("ejecutor.accion", {"tipo": "chrome", "resumen": f"Abrí Chrome con tu perfil {nombre}"})
            self.log(f"abrir_chrome perfil={nombre} (de mentira)")
            await self.decir(tid, f"Listo, abrí Chrome con tu perfil {nombre}.")
        except asyncio.CancelledError:
            pass

    async def turno_web(self, tid, que):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "controlar_web"})
            await asyncio.sleep(0.3)
            self.pub("ejecutor.accion", {"tipo": "web", "resumen": "Leí la página «Panel — intranet.aybarsac.com»"})
            await asyncio.sleep(0.4)
            self.pub("ejecutor.accion", {"tipo": "web", "resumen": f"Hice clic en \"{que}\""})
            await self.decir(tid, f"Hecho: hice clic en {que}.")
        except asyncio.CancelledError:
            pass

    def nueva_solicitud_pc(self, origen, comando, destino, motivo, pedido_por="jarvis"):
        s = {"solicitud_id": f"x-{secrets.token_hex(5)}", "nonce": secrets.token_urlsafe(24), "comando": comando, "carpeta": destino,
             "destino": destino, "motivo": motivo, "origen": origen, "tipo": origen, "pedido_por": pedido_por,
             "caduca_ts": round(time.time() + self.caduca_ejecutor, 3)}
        self.ejec_pend[s["solicitud_id"]] = s
        self.pub("ejecutor.solicitud", dict(s))
        self.atencion("ejecutor.solicitud", s["solicitud_id"], ("Web: " if origen == "web" else "Escritorio: ") + comando[:50])
        asyncio.ensure_future(self.caducar_ejecutor(s["solicitud_id"], s["caduca_ts"]))
        return s

    async def turno_peligroso(self, tid, origen, comando, destino, motivo, via):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": via})
            await asyncio.sleep(0.3)
            self.pub("ejecutor.accion", {"tipo": origen, "resumen": "Leí la página «Solicitud de vacaciones — intranet.aybarsac.com»" if origen == "web"
                                         else "Miré las ventanas abiertas"})
            self.nueva_solicitud_pc(origen, comando, destino, motivo)
            await self.decir(tid, "Eso necesita tu OK: te lo dejé en pantalla.")
        except asyncio.CancelledError:
            pass

    async def turno_documento(self, tid):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "documento_activo"})
            await asyncio.sleep(0.3)
            self.pub("ejecutor.accion", {"tipo": "documento", "resumen": "Leí «Informe.odt» (LibreOffice Writer), 3 páginas"})
            await self.decir(tid, "Es el informe trimestral: ventas arriba un 12 % y dos pendientes de cobranza.")
        except asyncio.CancelledError:
            pass

    async def turno_usar_pc(self, tid, low):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "usar_pc"})
            await asyncio.sleep(0.3)
            if self.pc_tarea and not self.pc_tarea.done():
                await self.decir(tid, "Ya estoy usando la PC: di «para» si quieres que lo deje.")
                return
            despacio = "despacio" in low
            self.pc_tarea = asyncio.ensure_future(self.bucle_pc(12 if despacio else 6, (4.0 if despacio else 1.5) * self.escala_pc, "con ok" in low))
            await self.decir(tid, "Me pongo con ello. Te aviso al terminar.")
        except asyncio.CancelledError:
            pass

    async def bucle_pc(self, n, cada, con_ok):
        inicio = time.time()
        try:
            for i in range(1, n + 1):
                await asyncio.sleep(cada)
                if con_ok and i == 3:
                    s = self.nueva_solicitud_pc("web", "Clic en el botón «Guardar cambios»", "Chrome · aybarsac.com · intranet.aybarsac.com",
                                                "Guarda cambios en tu cuenta")
                    self.pc_sols.add(s["solicitud_id"])
                    self.pc_ok = asyncio.get_running_loop().create_future()
                    aprobado = await self.pc_ok
                    if not aprobado:
                        self.pub("ejecutor.accion", {"tipo": "escritorio", "resumen": f"Paso {i}/25: lo dejé (no lo aprobaste)", "paso": i, "pasos_max": 25})
                        return
                tipo = "web" if i % 3 == 0 else "escritorio"
                texto = PASOS_PC[(i - 1) % len(PASOS_PC)] if i < n else "Listo"
                self.pub("ejecutor.accion", {"tipo": tipo, "resumen": f"Paso {i}/25: {texto}", "paso": i, "pasos_max": 25})
            self.log(f"usar_pc: hecho en {time.time() - inicio:.1f} s")
        except asyncio.CancelledError:
            self.log("usar_pc: cancelado")
            raise

    # ---------- comandos ----------
    def cmd_v117(self, nombre, d):
        if nombre == "ejecutor.responder":
            s = self.ejec_pend.get(d.get("solicitud_id")) if isinstance(d.get("solicitud_id"), str) else None
            if not s or s.get("origen") not in ("web", "escritorio"):
                return None   # las de v1.14 las responde bus_falso_v114.py
            if not isinstance(d.get("aprobar"), bool) or not secrets.compare_digest(str(d.get("nonce") or ""), s["nonce"]):
                return False, ("invalido", "nonce o aprobar inválidos")
            del self.ejec_pend[s["solicitud_id"]]
            self.ejec_hechas.add(s["solicitud_id"])
            self.pub("atencion.resuelta", {"ref_id": s["solicitud_id"]})
            if s["solicitud_id"] in self.pc_sols and self.pc_ok and not self.pc_ok.done():
                self.pc_ok.set_result(d["aprobar"])
            if d["aprobar"]:
                hecho = {"Enviar el formulario en aybarsac.com": "Envié el formulario en aybarsac.com",
                         "Cerrar la ventana de LibreOffice con cambios": "Cerré la ventana de LibreOffice (guardaste antes)"}.get(s["comando"], "Hecho: " + s["comando"])
                asyncio.ensure_future(self.luego(0.5, ("ejecutor.accion", {"tipo": s["origen"], "resumen": hecho})))
            self.log(f"ejecutor.responder {s['solicitud_id']} ({s['origen']}): aprobar={d['aprobar']}")
            return True, {"aprobado": d["aprobar"]}
        if nombre not in ("pc.cancelar", "web.clientes", "escritorio.estado"):
            return None
        if self.sin_v117:
            return False, ("desconocido", f"comando desconocido: {nombre}")
        if nombre == "pc.cancelar":
            cancelado = bool(self.pc_tarea and not self.pc_tarea.done())
            if cancelado:
                self.pc_tarea.cancel()
            for sid in list(self.pc_sols):
                if self.ejec_pend.pop(sid, None):
                    self.pub("atencion.resuelta", {"ref_id": sid})
            self.pc_sols.clear()
            if self.pc_ok and not self.pc_ok.done():
                self.pc_ok.cancel()
            self.log(f"pc.cancelar → cancelado={cancelado}")
            return True, {"cancelado": cancelado}
        if nombre == "web.clientes":
            return True, {"clientes": [{"cliente_id": "chrome:Profile 2", "perfil": "Profile 2", "nombre": "aybarsac.com", "enfocada": True,
                                        "pestana": {"id": 1834, "url": "https://intranet.aybarsac.com/panel", "titulo": "Panel"}}]}
        return True, {"extension": True, "atspi": True, "acciones": ["ventanas", "enfocar", "mover", "minimizar", "maximizar", "cerrar",
                                                                       "teclear", "atajo", "clic", "desplazar", "captura"]}


async def probar_v117(j, cmd, hasta, eventos):
    """Autoprueba de la v1.17 (la llama probar() de bus_falso.py)."""
    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # abrir Chrome con el perfil
    t = (await cmd("texto.enviar", {"texto": "Abre Chrome con mi perfil de aybarsac"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "abrir_chrome"
    a = (await hasta("ejecutor.accion", lambda d: d["tipo"] == "chrome"))["datos"]
    assert a == {"tipo": "chrome", "resumen": "Abrí Chrome con tu perfil aybarsac.com"}, a
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # clic libre en la web
    t = (await cmd("texto.enviar", {"texto": "En esa página dale clic a Reportes"}))["datos"]["turno_id"]
    a = (await hasta("ejecutor.accion", lambda d: d["tipo"] == "web" and "clic" in d["resumen"]))["datos"]
    assert a["resumen"] == 'Hice clic en "Reportes"', a
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # tarjeta web: forma del fixture real
    t = (await cmd("texto.enviar", {"texto": "Envía el formulario de vacaciones"}))["datos"]["turno_id"]
    s = (await hasta("ejecutor.solicitud", lambda d: d["origen"] == "web"))["datos"]
    assert s["tipo"] == "web" and s["destino"] == s["carpeta"] and s["pedido_por"] == "jarvis" and re.fullmatch(r"x-[0-9a-f]{10}", s["solicitud_id"]), s
    assert (await hasta("atencion.requerida", lambda d: d["ref_id"] == s["solicitud_id"]))["datos"]["tipo"] == "ejecutor.solicitud"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("ejecutor.responder", {"solicitud_id": s["solicitud_id"], "nonce": "x", "aprobar": True}))["datos"]["codigo"] == "invalido"
    assert (await cmd("ejecutor.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobar": True}))["datos"] == {"aprobado": True}
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == s["solicitud_id"])
    assert (await hasta("ejecutor.accion", lambda d: d["tipo"] == "web" and d["resumen"].startswith("Envié")))["datos"]
    # tarjeta de escritorio, rechazada
    t = (await cmd("texto.enviar", {"texto": "Cierra la ventana de LibreOffice"}))["datos"]["turno_id"]
    s = (await hasta("ejecutor.solicitud", lambda d: d["origen"] == "escritorio"))["datos"]
    assert s["destino"] == "Ventana «Informe.odt» (LibreOffice Writer)" and s["comando"] == "Cerrar la ventana de LibreOffice con cambios", s
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("ejecutor.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobar": False}))["datos"] == {"aprobado": False}
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == s["solicitud_id"])
    # usar la PC: pasos con paso/pasos_max; pc.cancelar lo corta y retira su tarjeta
    j.escala_pc = 0.1
    t = (await cmd("texto.enviar", {"texto": "Usa la PC para poner el tema oscuro con OK"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "usar_pc"
    p = (await hasta("ejecutor.accion", lambda d: d.get("paso") == 1))["datos"]
    assert p["pasos_max"] == 25 and p["resumen"].startswith("Paso 1/25: "), p
    s = (await hasta("ejecutor.solicitud", lambda d: d["origen"] == "web"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("pc.cancelar"))["datos"] == {"cancelado": True}
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == s["solicitud_id"])
    assert (await cmd("pc.cancelar"))["datos"] == {"cancelado": False}
    # documento activo
    t = (await cmd("texto.enviar", {"texto": "Mira este documento"}))["datos"]["turno_id"]
    assert (await hasta("ejecutor.accion", lambda d: d["tipo"] == "documento"))["datos"]["resumen"].startswith("Leí «Informe.odt»")
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # web.clientes y escritorio.estado
    c = (await cmd("web.clientes"))["datos"]["clientes"]
    assert c[0]["cliente_id"] == "chrome:Profile 2" and c[0]["enfocada"] is True, c
    assert (await cmd("escritorio.estado"))["datos"]["extension"] is True
    j.sin_v117 = True
    assert (await cmd("pc.cancelar"))["datos"]["codigo"] == "desconocido"
    j.sin_v117, j.escala_pc = False, 1.0
    print("bus_falso v1.17: autoprueba OK (abrir Chrome con perfil, clic web libre, tarjeta web aprobada, tarjeta de escritorio rechazada, "
          "usar la PC con pasos + tarjeta + Parar, documento activo, web.clientes, escritorio.estado, backend anterior)")


def probar_caida(bus_py, ruta):
    """--caer-tras: el bus falso se cae solo (socket borrado, conexión cortada, proceso terminado). Síncrona (subproceso)."""
    import json, socket, subprocess, sys
    if os.path.exists(ruta):
        os.unlink(ruta)
    p = subprocess.Popen([sys.executable, bus_py, "--sock", ruta, "--caer-tras", "0.6"], stderr=subprocess.DEVNULL)
    for _ in range(100):
        if os.path.exists(ruta):
            break
        time.sleep(0.05)
    s = socket.socket(socket.AF_UNIX)
    s.connect(ruta)
    s.sendall((json.dumps({"v": 1, "tipo": "cmd", "nombre": "hola", "id": "h1", "datos": {"cliente": "prueba", "version": "0", "v_soportadas": [1], "suscribir": []}}) + "\n").encode())
    f = s.makefile("rb")
    assert json.loads(f.readline())["tipo"] == "resp"
    s.settimeout(5)
    assert f.readline() == b"", "la conexión debía cortarse"
    assert p.wait(5) == 0 and not os.path.exists(ruta), "el proceso debía salir y borrar el socket"
    try:
        socket.socket(socket.AF_UNIX).connect(ruta)
        raise AssertionError("no debía poder conectarse")
    except (FileNotFoundError, ConnectionRefusedError):
        pass
    print("bus_falso v1.17: backend caído OK (--caer-tras: socket borrado, conexión cortada, proceso terminado)")
