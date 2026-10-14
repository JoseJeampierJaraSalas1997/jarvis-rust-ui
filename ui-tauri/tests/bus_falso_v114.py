"""v1.14 del bus FALSO (contrato app-v1 §v1.14): ejecutar — abrir apps, comandos y levantar proyectos.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). NO ejecuta nada de verdad: ni comandos, ni xdg-open, ni
systemd-run. Las salidas, los códigos y las URL son de mentira.

· «abre Spotify» → ejecutor.accion {tipo:"app", resumen:"Abrí Spotify"}; «abre https://…» / «abre ~/…» → tipo "abrir".
· «ejecuta `git status`» / «corre ls -la» → la política de mentira (parecida a la real, mucho más corta) clasifica:
  - libre → ejecutor.accion {tipo:"comando", resumen:"Ejecuté `…`", codigo:0} y Jarvis lo resume («… que falla» → código 2);
  - peligroso → ejecutor.solicitud {solicitud_id, nonce, comando, carpeta, motivo, origen, especialista?, caduca_ts} + atencion.requerida
    {tipo:"ejecutor.solicitud"}; Jarvis: «Te dejé el comando en pantalla: necesito tu OK.». `ejecutor.responder {solicitud_id, nonce, aprobar}`
    (desconocida, nonce erróneo, ya respondida o caducada → invalido) publica atencion.resuelta y, si se aprobó, ejecutor.accion con el
    resultado; rechazada → «Jeampier lo rechazó» (solo en el registro). Caduca a los 5 min (--caduca-ejecutor S; «… caduca» → 12 s): se
    rechaza sola y publica atencion.resuelta. «… desarrollador …» → origen hermes con especialista "desarrollador"; «… agente …» → hermes.
  - prohibido (sudo, su, pkexec, doas) → no se ofrece: «Eso no lo hago (pide permisos de administrador). Hazlo tú si hace falta.».
· «levanta el proyecto pagos» / «arranca …» → ejecutor.proceso {estado:"corriendo"} y salida de un servidor de desarrollo (con colores ANSI):
  a ~1,5 s detecta la URL (ejecutor.proceso con url). ejecutor.salida (≤ 4 Hz, ≤ 50 líneas) SOLO mientras la app está suscrita
  (`ejecutor.suscribir` responde con la cola: las últimas 50 líneas). «… ruidoso» → 40 líneas cada 0,25 s hasta 2600 (prueba del tope de
  2000). «… que falla» → tras unas líneas, estado fallo con código 1. `ejecutor.detener` → detenido (código -15) a los 0,6 s.
  `ejecutor.procesos` → {procesos:[…]}; `ejecutor.abrir_url {proceso_id}` → {} (de mentira).
· --con-procesos: arranca con 3 procesos (api corriendo con URL, notas-cli terminado y blog fallido).
"""
import asyncio, re, secrets, time

PROHIBIDO = re.compile(r"(^|[;&|]\s*|\s)(sudo|su|pkexec|doas)(\s|$)")
PELIGROSO = [
    (r"(^|\s|/|\\)(rm|rmdir|shred|unlink|truncate)(\s|$)|git clean|-delete\b", "Borra archivos. Con tu OK irán a la Papelera, no se borran del todo."),
    (r"git push", "Publica tus commits en el repositorio remoto: lo verán los demás y no se deshace fácil."),
    (r"git (reset --hard|checkout --|restore|rebase|branch -D|stash drop)", "Deshace cambios de git: podrías perder trabajo sin guardar."),
    (r"\b(pip|pipx|npm|pnpm|yarn|bun|cargo|apt|snap|flatpak|brew)\b.*\b(install|add|remove|uninstall)\b", "Instala o quita programas o paquetes en tu equipo."),
    (r"\b(kill|pkill|killall)\b", "Termina procesos que no levantó Jarvis."),
    (r"\b(systemctl|loginctl|shutdown|reboot|poweroff|gsettings|dconf|crontab)\b", "Cambia la configuración del sistema."),
    (r"curl .*(-X\s*(POST|PUT|DELETE)|\s-d\s|--data|\s-F\s|--upload-file)|\bscp\b|\bssh\b", "Envía datos fuera de tu equipo."),
    (r"(^|[^>2&])>\s*[\w~./-]", "Sobrescribe un archivo que ya existe."),
]
APPS = {"spotify": "Spotify", "firefox": "Firefox", "terminal": "Terminal", "code": "Visual Studio Code", "vscode": "Visual Studio Code",
        "archivos": "Archivos", "nautilus": "Archivos", "calculadora": "Calculadora", "obs": "OBS Studio", "slack": "Slack"}
SALIDA_VITE = ["", "> pagos@0.4.2 dev", "> vite", "", "\x1b[32m\x1b[1mVITE\x1b[22m v5.4.8\x1b[39m  ready in \x1b[1m612\x1b[22m ms", "",
               "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m",
               "  \x1b[32m➜\x1b[39m  \x1b[1mNetwork\x1b[22m: use \x1b[1m--host\x1b[22m to expose"]
RUIDO = ["[vite] hmr update /src/App.tsx", "[vite] page reload src/main.tsx", "GET /api/pagos 200 12ms", "GET /assets/logo.svg 304 1ms",
         "POST /api/reembolsos 201 48ms", "[tsc] Found 0 errors. Watching for file changes."]


def clasificar(cmd):
    """→ (clase, motivo) con una política de mentira parecida a la real (jarvis/ejecutor.py)."""
    if PROHIBIDO.search(" " + cmd):
        return "prohibido", "Pide permisos de administrador (sudo): Jarvis nunca lo usa."
    if re.search(r"\beval\b|\bexec\b|bash -c|sh -c|python3? -c", cmd):
        return "peligroso", "Ejecuta código dentro de una cadena: no puedo saber qué hará."
    for patron, motivo in PELIGROSO:
        if re.search(patron, cmd):
            return "peligroso", motivo
    return "libre", ""


class V114:
    """Estado y comandos v1.14 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v114(self, con_procesos=False, caduca_ejecutor=300.0, escala_proceso=1.0):
        self.ejec_pend, self.ejec_hechas, self.n_ejec = {}, set(), 0
        self.procesos, self.proc_lineas, self.proc_tareas, self.proc_subs, self.n_proc = {}, {}, {}, set(), 0
        self.caduca_ejecutor, self.escala_proceso = caduca_ejecutor, escala_proceso
        if con_procesos:
            ahora = time.time()
            for pid, nom, cmd, dir_, est, cod, url, hace in (
                    ("p-0a1b2c", "api (uvicorn)", "uvicorn app:app --reload", "~/Proyectos/tienda-api", "corriendo", None, "http://127.0.0.1:8000", 1800),
                    ("p-0d0e0f", "notas-cli (cargo test)", "cargo test", "~/Proyectos/notas-cli", "terminado", 0, None, 3600),
                    ("p-1a2b3c", "blog (hugo server)", "hugo server -D", "~/Proyectos/blog", "fallo", 255, None, 7200)):
                p = {"proceso_id": pid, "nombre": nom, "comando": cmd, "carpeta": dir_, "estado": est, "inicio": round(ahora - hace, 3)}
                if cod is not None:
                    p["codigo"] = cod
                if url:
                    p["url"] = url
                self.procesos[pid] = p
                self.proc_lineas[pid] = ([f"INFO:     Uvicorn running on {url} (Press CTRL+C to quit)", "INFO:     Started reloader process [4242]",
                                          "INFO:     Application startup complete."] if url else
                                         ["running 14 tests", "test result: ok. 14 passed; 0 failed"] if cod == 0 else
                                         ["Error: Unable to locate config file or config directory."])
            self.proc_tareas["p-0a1b2c"] = asyncio.ensure_future(self.correr_proceso("p-0a1b2c", "api", ya_arrancado=True))

    # ---------- router ----------
    def router_v114(self, tid, texto):
        low = texto.strip().lower()
        m = re.match(r"^(?:jarvis,?\s*)?(?:abre|ábreme|abreme)\s+(.+?)[.!]?$", low)
        if m and not re.search(r"\b(flujo|panel|artefacto)\b", low):
            return self.turno_abrir(tid, texto.strip()[m.start(1):m.end(1)])
        m = re.match(r"^(?:jarvis,?\s*)?(?:ejecuta|corre|lanza el comando|ejecútame|ejecutame)\s+(.+)$", texto.strip(), re.I)
        if m and not re.search(r"\bflujo\b", low):   # «ejecuta mi flujo …» es de v1.10
            return self.turno_comando(tid, m.group(1), texto)
        if re.match(r"^(?:jarvis,?\s*)?(levanta|arranca|inicia el servidor)", low):
            return self.turno_levantar(tid, texto)
        return None

    async def turno_abrir(self, tid, que):
        try:
            self.set_estado("pensando")
            await asyncio.sleep(0.3)
            q = que.strip(" «»\"'")
            if re.match(r"https?://|~|/", q):
                self.pub("ejecutor.accion", {"tipo": "abrir", "resumen": f"Abrí `{q}`"})
                frase = "Listo, lo abrí."
            else:
                nombre = next((v for k, v in APPS.items() if k in q.lower()), q[:1].upper() + q[1:])
                self.pub("ejecutor.accion", {"tipo": "app", "resumen": f"Abrí {nombre}"})
                frase = f"Abrí {nombre}."
            self.log(f"ejecutor abrir «{q}» (de mentira)")
            await self.decir(tid, frase)
        except asyncio.CancelledError:
            pass

    def comando_de(self, s):
        c = s.strip()
        m = re.search(r"`([^`]+)`", c)
        if m:
            return m.group(1).strip()
        c = re.sub(r"\s+(en|dentro de)\s+~?/?[\w./-]+\s*$", "", c)
        return re.sub(r"\s+(que falla|y caduca|caduca)\s*$", "", c).strip(" «»\"'.")

    async def turno_comando(self, tid, resto, texto):
        try:
            self.set_estado("pensando")
            await asyncio.sleep(0.3)
            cmd = self.comando_de(resto)
            m = re.search(r"\ben\s+(~/[\w./-]+)", texto)
            carpeta = m.group(1) if m else "~/Proyectos/pagos"
            clase, motivo = clasificar(cmd)
            self.log(f"ejecutor clasificar «{cmd}» → {clase}")
            if clase == "prohibido":
                await self.decir(tid, "Eso no lo hago: pide permisos de administrador. Hazlo tú si hace falta.")
                return
            if clase == "libre":
                cod = 2 if "falla" in texto.lower() else 0
                self.pub("ejecutor.accion", {"tipo": "comando", "resumen": f"Ejecuté `{cmd}`", "codigo": cod})
                await self.decir(tid, "Hecho. No hay cambios pendientes." if cod == 0 else f"El comando terminó con código {cod}.")
                return
            self.n_ejec += 1
            low = texto.lower()
            s = {"solicitud_id": f"x-{secrets.token_hex(4)}", "nonce": secrets.token_urlsafe(24), "comando": cmd, "carpeta": carpeta,
                 "motivo": motivo, "tipo": "ejecutar", "origen": "hermes" if ("desarrollador" in low or "agente" in low) else "jarvis",
                 "caduca_ts": round(time.time() + (12.0 if "caduca" in low else self.caduca_ejecutor), 3)}
            if "desarrollador" in low:
                s["especialista"] = "desarrollador"
            self.ejec_pend[s["solicitud_id"]] = s
            self.pub("ejecutor.solicitud", dict(s))
            self.atencion("ejecutor.solicitud", s["solicitud_id"], "Ejecutar: " + cmd[:50])
            # «… caduca»: el backend de mentira tarda 2,5 s en publicar atencion.resuelta (para ver la tarjeta caducada antes de plegarse)
            asyncio.ensure_future(self.caducar_ejecutor(s["solicitud_id"], s["caduca_ts"], 2.5 if "caduca" in low else 0.3))
            await self.decir(tid, "Te dejé el comando en pantalla: necesito tu OK.")
        except asyncio.CancelledError:
            pass

    async def caducar_ejecutor(self, sid, ts, margen=0.3):
        await asyncio.sleep(max(0.0, ts - time.time()) + margen)
        if self.ejec_pend.pop(sid, None):
            self.ejec_hechas.add(sid)
            self.log(f"ejecutor.solicitud {sid}: caducada → rechazada")
            self.pub("atencion.resuelta", {"ref_id": sid})

    # ---------- procesos ----------
    async def turno_levantar(self, tid, texto):
        try:
            self.set_estado("pensando")
            await asyncio.sleep(0.3)
            low = texto.lower()
            m = re.search(r"proyecto\s+([\w-]+)", low)
            proy = m.group(1) if m else ("watcher" if "ruidoso" in low else "pagos")
            self.n_proc += 1
            pid = f"p-{secrets.token_hex(3)}"
            cmd = "npm run dev" if "ruidoso" not in low else "npm run watch"
            p = {"proceso_id": pid, "nombre": f"{proj_nombre(proy)} ({cmd})", "comando": cmd, "carpeta": f"~/Proyectos/{proy}",
                 "estado": "corriendo", "inicio": round(time.time(), 3)}
            self.procesos[pid], self.proc_lineas[pid] = p, []
            self.pub("ejecutor.proceso", dict(p))
            self.proc_tareas[pid] = asyncio.ensure_future(self.correr_proceso(pid, proy, ruidoso="ruidoso" in low, falla="falla" in low))
            await self.decir(tid, f"Levanto {proj_nombre(proy)} en segundo plano. Lo ves en Procesos.")
        except asyncio.CancelledError:
            pass

    def salida(self, pid, lineas):
        buf = self.proc_lineas.setdefault(pid, [])
        buf.extend(lineas)
        del buf[:-3000]
        if pid in self.proc_subs:
            for i in range(0, len(lineas), 50):
                self.pub("ejecutor.salida", {"proceso_id": pid, "lineas": lineas[i:i + 50]})

    def cambiar(self, pid, **campos):
        p = self.procesos.get(pid)
        if not p:
            return
        p.update(campos)
        if p["estado"] != "corriendo":
            p.pop("url", None)
            self.proc_subs.discard(pid)
        self.pub("ejecutor.proceso", dict(p))

    async def correr_proceso(self, pid, proy, ruidoso=False, falla=False, ya_arrancado=False):
        e = self.escala_proceso
        try:
            if not ya_arrancado:
                for i, l in enumerate(SALIDA_VITE):
                    await asyncio.sleep(0.15 * e)
                    self.salida(pid, [l.replace("pagos", proy)])
                    if "Local" in l and not falla:
                        self.cambiar(pid, url="http://localhost:5173/")
                    if falla and i == 4:
                        await asyncio.sleep(0.4 * e)
                        self.salida(pid, ["\x1b[31merror\x1b[39m when starting dev server:", "Error: Port 5173 is already in use",
                                          "    at Server.onError (node_modules/vite/dist/node/chunks/dep-CzJTQ5q7.js:63212:28)"])
                        self.cambiar(pid, estado="fallo", codigo=1)
                        return
            total, k = 0, 0
            while True:
                await asyncio.sleep(0.25 * e)
                if ruidoso:
                    if total >= 2600:
                        await asyncio.sleep(1.0)
                        continue
                    lote = [f"[{total + j:04d}] {RUIDO[(total + j) % len(RUIDO)]}" for j in range(40)]
                    total += 40
                    self.salida(pid, lote)
                else:
                    k += 1
                    if k % 4 == 0:   # ~1 línea por segundo
                        self.salida(pid, [time.strftime("%H:%M:%S") + "  " + RUIDO[(k // 4) % len(RUIDO)]])
        except asyncio.CancelledError:
            pass

    async def detener_proceso(self, pid):
        await asyncio.sleep(0.6)
        t = self.proc_tareas.pop(pid, None)
        if t:
            t.cancel()
        self.salida(pid, ["^C", "Detenido por Jarvis (SIGTERM)."])
        self.cambiar(pid, estado="detenido", codigo=-15)

    # ---------- comandos ----------
    def cmd_v114(self, nombre, d):
        if not nombre.startswith("ejecutor."):
            return None
        if nombre == "ejecutor.responder":
            if not isinstance(d.get("aprobar"), bool) or not d.get("solicitud_id") or not d.get("nonce"):
                return False, ("invalido", "faltan solicitud_id, nonce o aprobar (bool)")
            s = self.ejec_pend.get(d["solicitud_id"])
            if not s:
                return False, ("invalido", "solicitud desconocida, caducada o ya respondida")
            if not secrets.compare_digest(str(d["nonce"]), s["nonce"]):
                return False, ("invalido", "nonce incorrecto")
            del self.ejec_pend[d["solicitud_id"]]
            self.ejec_hechas.add(d["solicitud_id"])
            if time.time() > s["caduca_ts"]:
                return False, ("expirado", "la solicitud caducó")   # como el backend real (error.ejecutor.responder.expirado)
            self.pub("atencion.resuelta", {"ref_id": s["solicitud_id"]})
            if not d["aprobar"]:
                self.log(f"ejecutor.responder {s['solicitud_id']}: Jeampier lo rechazó")
                return True, {"aprobado": False}
            borra = re.search(r"(^|\s)(rm|rmdir|unlink)(\s|$)", s["comando"])
            resumen = f"Moví a la Papelera lo que borraba `{s['comando']}`" if borra else f"Ejecuté `{s['comando']}`"
            asyncio.ensure_future(self.luego(0.5, ("ejecutor.accion", {"tipo": "comando", "resumen": resumen, "codigo": 0})))
            self.log(f"ejecutor.responder {s['solicitud_id']}: aprobado → «{s['comando']}» (de mentira)")
            return True, {"aprobado": True}
        if nombre == "ejecutor.procesos":
            return True, {"procesos": [dict(p) for p in sorted(self.procesos.values(), key=lambda p: -p["inicio"])]}
        pid = d.get("proceso_id")
        p = self.procesos.get(pid) if isinstance(pid, str) else None
        if nombre in ("ejecutor.detener", "ejecutor.suscribir", "ejecutor.desuscribir", "ejecutor.abrir_url") and not p:
            return False, ("invalido", "proceso desconocido")
        if nombre == "ejecutor.detener":
            if p["estado"] != "corriendo":
                return False, ("invalido", "el proceso no está corriendo")
            asyncio.ensure_future(self.detener_proceso(pid))
            return True, {"proceso_id": pid, "detenido": True, "estado": "detenido"}
        if nombre == "ejecutor.suscribir":
            if p["estado"] != "corriendo":
                return False, ("invalido", "el proceso no está corriendo")
            self.proc_subs.add(pid)
            self.log(f"ejecutor.suscribir {pid}")
            return True, {"lineas": self.proc_lineas.get(pid, [])[-50:]}
        if nombre == "ejecutor.desuscribir":
            self.proc_subs.discard(pid)
            self.log(f"ejecutor.desuscribir {pid}")
            return True, {}
        if nombre == "ejecutor.abrir_url":
            if not p.get("url"):
                return False, ("invalido", "el proceso no tiene URL")
            self.log(f"ejecutor.abrir_url {pid} → xdg-open {p['url']} (de mentira)")
            return True, {}
        return False, ("desconocido", "comando no disponible")


def proj_nombre(p):
    return p.replace("-", " ").strip() or "proyecto"


async def probar_v114(j, cmd, hasta, eventos):
    """Autoprueba de la v1.14 (la llama probar() de bus_falso.py)."""
    assert clasificar("git status") == ("libre", "")
    for c in ("rm -rf build", "git push origin main", "pip install requests", "\\rm a", "/bin/rm a", "bash -c 'rm a'", "echo x > notas.txt",
              "curl -X POST https://x.y", "git reset --hard HEAD~1", "kill 4242"):
        assert clasificar(c)[0] == "peligroso", c
    assert clasificar("sudo apt update")[0] == "prohibido"
    assert (await cmd("ejecutor.procesos"))["datos"] == {"procesos": []}

    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # abrir app: sin preguntar
    t = (await cmd("texto.enviar", {"texto": "abre Spotify"}))["datos"]["turno_id"]
    a = (await hasta("ejecutor.accion"))["datos"]
    assert a == {"tipo": "app", "resumen": "Abrí Spotify"}, a
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # comando libre
    t = (await cmd("texto.enviar", {"texto": "ejecuta `git status`"}))["datos"]["turno_id"]
    a = (await hasta("ejecutor.accion", lambda d: d["tipo"] == "comando"))["datos"]
    assert a == {"tipo": "comando", "resumen": "Ejecuté `git status`", "codigo": 0}, a
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # peligroso → solicitud + atención; rechazar
    t = (await cmd("texto.enviar", {"texto": "ejecuta `rm -rf build` en ~/Proyectos/pagos"}))["datos"]["turno_id"]
    s = (await hasta("ejecutor.solicitud"))["datos"]
    assert s["comando"] == "rm -rf build" and s["carpeta"] == "~/Proyectos/pagos" and s["origen"] == "jarvis" and "Papelera" in s["motivo"], s
    assert (await hasta("atencion.requerida", lambda d: d["ref_id"] == s["solicitud_id"]))["datos"]["tipo"] == "ejecutor.solicitud"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    base = {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobar": False}
    assert (await cmd("ejecutor.responder", dict(base, nonce="x")))["datos"]["codigo"] == "invalido"
    assert (await cmd("ejecutor.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"]}))["datos"]["codigo"] == "invalido"
    assert (await cmd("ejecutor.responder", base))["datos"] == {"aprobado": False}
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == s["solicitud_id"])
    assert (await cmd("ejecutor.responder", base))["datos"]["codigo"] == "invalido", "un solo uso"
    # peligroso del especialista → aprobar → acción con el resultado
    t = (await cmd("texto.enviar", {"texto": "ejecuta `git push origin main` (lo pide el desarrollador)"}))["datos"]["turno_id"]
    s = (await hasta("ejecutor.solicitud", lambda d: d["comando"] == "git push origin main"))["datos"]
    assert s["origen"] == "hermes" and s["especialista"] == "desarrollador", s
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("ejecutor.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobar": True}))["datos"] == {"aprobado": True}
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == s["solicitud_id"])
    a = (await hasta("ejecutor.accion", lambda d: "git push" in d["resumen"]))["datos"]
    assert a["codigo"] == 0, a
    # prohibido: ni tarjeta ni acción
    eventos.clear()
    t = (await cmd("texto.enviar", {"texto": "ejecuta sudo apt update"}))["datos"]["turno_id"]
    o = (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"]
    assert o.startswith("Eso no lo hago"), o
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert not any(m["nombre"] in ("ejecutor.solicitud", "ejecutor.accion") for m in eventos)
    # caducidad corta
    j.caduca_ejecutor = 0.4
    t = (await cmd("texto.enviar", {"texto": "ejecuta `git reset --hard HEAD~1`"}))["datos"]["turno_id"]
    s = (await hasta("ejecutor.solicitud", lambda d: "reset" in d["comando"]))["datos"]
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == s["solicitud_id"])
    assert (await cmd("ejecutor.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobar": True}))["datos"]["codigo"] == "invalido"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    j.caduca_ejecutor = 300.0
    # levantar: proceso con URL; la salida solo llega suscrito
    j.escala_proceso = 0.2
    eventos.clear()
    t = (await cmd("texto.enviar", {"texto": "levanta el proyecto pagos"}))["datos"]["turno_id"]
    p = (await hasta("ejecutor.proceso", lambda d: d["estado"] == "corriendo"))["datos"]
    pid = p["proceso_id"]
    assert p["carpeta"] == "~/Proyectos/pagos" and p["comando"] == "npm run dev", p
    await hasta("ejecutor.proceso", lambda d: d["proceso_id"] == pid and d.get("url") == "http://localhost:5173/")
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert not any(m["nombre"] == "ejecutor.salida" for m in eventos), "sin suscripción no hay salida"
    r = (await cmd("ejecutor.suscribir", {"proceso_id": pid}))["datos"]
    assert any("Local" in l for l in r["lineas"]), r
    sal = (await hasta("ejecutor.salida", lambda d: d["proceso_id"] == pid))["datos"]
    assert 1 <= len(sal["lineas"]) <= 50
    ls = (await cmd("ejecutor.procesos"))["datos"]["procesos"]
    assert ls[0]["proceso_id"] == pid and ls[0]["url"] == "http://localhost:5173/", ls
    assert (await cmd("ejecutor.abrir_url", {"proceso_id": pid}))["datos"] == {}
    assert (await cmd("ejecutor.desuscribir", {"proceso_id": pid}))["datos"] == {}
    assert (await cmd("ejecutor.detener", {"proceso_id": pid}))["datos"] == {"proceso_id": pid, "detenido": True, "estado": "detenido"}
    f = (await hasta("ejecutor.proceso", lambda d: d["proceso_id"] == pid and d["estado"] != "corriendo"))["datos"]
    assert f["estado"] == "detenido" and f["codigo"] == -15 and "url" not in f, f
    assert (await cmd("ejecutor.detener", {"proceso_id": pid}))["datos"]["codigo"] == "invalido"
    assert (await cmd("ejecutor.suscribir", {"proceso_id": "p-nada"}))["datos"]["codigo"] == "invalido"
    # uno que falla
    t = (await cmd("texto.enviar", {"texto": "levanta el proyecto blog que falla"}))["datos"]["turno_id"]
    f = (await hasta("ejecutor.proceso", lambda d: d["estado"] == "fallo"))["datos"]
    assert f["codigo"] == 1 and f["carpeta"] == "~/Proyectos/blog", f
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    j.escala_proceso = 1.0
    for x in list(j.proc_tareas.values()):
        x.cancel()
    print("bus_falso v1.14: autoprueba OK (ejecutor: abrir app, comando libre, peligroso rechazado y aprobado con especialista, prohibido, "
          "caducidad, proceso con URL, salida solo suscrito, abrir URL, detener, fallo)")
