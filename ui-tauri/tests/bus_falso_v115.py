"""v1.15 del bus FALSO (contrato app-v1 §v1.15): centro del grafo funcional y manos libres permanente.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No lee state.db ni SKILL.md de verdad, no habla ni escucha.

A. `memoria.nodo {id}` → `{id, tipo, titulo, subtitulo?, fecha?, resumen?, bloques, relacionados, acciones}` armado con lo que hay en el
   grafo falso: sesión = conversación de ejemplo (usuario / Jarvis / herramientas en una línea; la 1.ª sesión, 36 turnos para probar el
   scroll), tarea = petición + resumen + commits + archivos (las delegaciones de --con-historial), skill = su SKILL.md (descripción y
   pasos), proyecto = ruta + git log + sesiones y tareas relacionadas, dato / persona / documento / tema = la ficha, especialista = rol y
   tareas, yo = lo que Jarvis sabe. Id inexistente → error `invalido`. Relacionados = vecinos del grafo.
   `memoria.nodo.narrar {id}` → `{id, turno_id}` y un turno propio (activación `narrar`): pensando ~1 s («gemma4»), evento
   `memoria.nodo.narracion {id, texto}`, hablando (turno.oracion + tts.envelope) y turno.fin. Cancela lo que estuviera hablando (prioridad)
   y se corta con `turno.cancelar`.
B. `conversacion.continua.set {activo}` → `{activo, preferido, motivo?}` + evento `conversacion.continua.estado` igual (formas del backend
   real, rama app/manos-libres-grafo); `conversacion.continua.estado {}` (cmd) → el estado. Encendido, una reunión (reunion.iniciar o
   «acompáñame en la reunión») lo pausa → {activo:false, preferido:true, motivo:"reunion"} y al terminar vuelve → {activo:true,
   preferido:true}. «Jarvis, silencio» / «deja de escuchar» → {activo:false, preferido:false, motivo:"voz"}. «interrumpe» (texto, solo
   pruebas) publica `conversacion.continua.interrupcion {turno_id}`.
   --continua-activa: arranca encendido; --continua-sin-perfil: encender → `invalido` «necesito tu perfil de voz activo…»;
   --sin-v115: backend anterior (memoria.nodo y conversacion.* → desconocido).
   Acciones como objetos {tipo, etiqueta, contexto?/ruta?/sesion_id?}, fecha «AAAA-MM-DD HH:MM», narración con activación `narracion`.
"""
import asyncio, time

ETIQUETAS = {"narrar": "Cuéntamelo", "preguntar": "Preguntar sobre esto", "abrir": "Abrir", "continuar": "Continuar la conversación"}


def fecha(ts):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ts))

ACCIONES = {
    "sesion": ["narrar", "preguntar", "continuar"],
    "tarea": ["narrar", "preguntar", "abrir"],
    "skill": ["narrar", "preguntar", "abrir"],
    "proyecto": ["narrar", "preguntar", "abrir"],
    "especialista": ["narrar", "preguntar"],
    "yo": ["narrar", "preguntar"],
}
CONVERSACION_LARGA = [
    ("usuario", "Jarvis, quiero planear la app de escritorio: que el grafo de memoria sirva para algo más que mirar."),
    ("jarvis", "Buena idea. Hoy el centro es solo una animación. Podemos convertirlo en un panel con el detalle de cada nodo."),
    ("herramienta", "herramienta: archivo leído docs/ipc/contrato-app-v1.md"),
    ("usuario", "¿Qué mostrarías en una sesión?"),
    ("jarvis", "La conversación en burbujas, como aquí, con las herramientas en una línea discreta para que no estorben."),
    ("herramienta", "herramienta: búsqueda en sesiones «grafo de memoria»"),
    ("usuario", "¿Y en una tarea?"),
    ("jarvis", "Lo que pediste, el resumen del resultado, los commits y los archivos que cambiaron."),
    ("usuario", "Me gusta. Que además me lo cuente en voz alta."),
    ("jarvis", "Hecho: un botón «Escúchalo» que resume en tres a seis frases qué se hizo, el resultado y lo pendiente."),
    ("herramienta", "herramienta: archivo editado ui-tauri/dist/grafo.js"),
    ("usuario", "¿Se puede navegar de un nodo a otro?"),
    ("jarvis", "Sí, con chips de relacionados debajo del detalle. Al pulsarlos, el centro cambia a ese nodo."),
]


def conversacion_de(etiqueta, larga):
    if larga:
        turnos = []
        for i in range(3):
            for rol, texto in CONVERSACION_LARGA:
                turnos.append((rol, texto if i == 0 else f"{texto} (vuelta {i + 1})"))
        return turnos[:36]
    return [("usuario", f"Hablemos de «{etiqueta}»."),
            ("jarvis", f"Claro. Sobre «{etiqueta}» tengo lo que hablamos la última vez."),
            ("herramienta", "herramienta: búsqueda en sesiones «" + etiqueta[:30] + "»"),
            ("usuario", "¿Qué quedó pendiente?"),
            ("jarvis", "Quedó revisar los números y confirmar la fecha con el equipo.")]


class V115:
    """Estado y comandos v1.15 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v115(self, continua_activa=False, sin_v115=False, continua_sin_perfil=False):
        self.continua, self.continua_motivo, self.sin_v115 = bool(continua_activa), None, sin_v115
        self.continua_sin_perfil = continua_sin_perfil
        self.continua_pausada = False
        self.narr = None   # (nodo_id, turno_id) de la narración en curso
        # la reunión pausa el modo continuo: se envuelven iniciar/terminar (instancia) sin tocar bus_falso.py
        ini, fin = self.iniciar_reunion, self.terminar_reunion

        def iniciar_reunion(*a, **k):
            r = ini(*a, **k)
            if self.continua and not self.continua_pausada:
                self.continua_pausada = True
                self.pub_continua(False, "reunion")
            return r

        def terminar_reunion(*a, **k):
            r = fin(*a, **k)
            if self.continua_pausada:
                self.continua_pausada = False
                self.pub_continua(True)
            return r
        self.iniciar_reunion, self.terminar_reunion = iniciar_reunion, terminar_reunion

    # ---------------- B. manos libres permanente ----------------
    def estado_continua(self):
        if self.continua_pausada:
            return {"activo": False, "preferido": True, "motivo": "reunion"}
        d = {"activo": self.continua, "preferido": self.continua}
        if self.continua_motivo and not self.continua:
            d["motivo"] = self.continua_motivo
        return d

    def pub_continua(self, activo, motivo=None):
        d = {"activo": activo, "preferido": self.continua}
        if motivo and not activo:
            d["motivo"] = motivo
        self.continua_motivo = motivo
        self.log(f"conversacion.continua.estado {d}")
        self.pub("conversacion.continua.estado", d)

    def router_v115(self, tid, texto):
        low = texto.lower()
        if self.sin_v115 or not (self.continua or self.continua_pausada):
            return None
        if low.strip(" .!") == "interrumpe":   # solo pruebas: como si hablara encima de Jarvis
            self.pub("conversacion.continua.interrupcion", {"turno_id": f"t-{self.n}"})
            return self.responder(tid, ["Te escucho."])
        if ("jarvis" in low and "silencio" in low) or "deja de escuchar" in low:
            self.log(f"router {tid}: silencio (manos libres)")
            self.continua, self.continua_pausada = False, False
            self.pub_continua(False, "voz")
            return self.responder(tid, ["Listo, dejo de escucharte. Vuelve a activarme con el botón Manos libres."])
        return None

    # ---------------- A. detalle de nodo ----------------
    def vecinos(self, nid):
        out = []
        for a in self.aristas:
            o = a["a"] if a["de"] == nid else a["de"] if a["a"] == nid else None
            if o and o != nid and o not in out:
                out.append(o)
        return out

    def detalle_nodo(self, nid):
        n = next((x for x in self.nodos if x["id"] == nid), None)
        if not n:
            return None
        t, et = n["tipo"], n["etiqueta"]
        rel = [{"id": x["id"], "tipo": x["tipo"], "etiqueta": x["etiqueta"]} for v in self.vecinos(nid)
               for x in self.nodos if x["id"] == v and x["tipo"] != "yo"]
        d = {"id": nid, "tipo": t, "titulo": et, "bloques": [], "relacionados": rel[:30],
             "acciones": list(ACCIONES.get(t, ["narrar", "preguntar"]))}
        d["acciones"] = [{"tipo": a, "etiqueta": ETIQUETAS[a]} if isinstance(a, str) else a for a in d["acciones"]]
        ahora = time.time()
        if t == "sesion":
            sesiones = [x["id"] for x in self.nodos if x["tipo"] == "sesion"]
            larga = bool(sesiones) and sesiones[0] == nid
            turnos = conversacion_de(et, larga)
            d.update(subtitulo=f"Sesión de Hermes · {len(turnos)} mensajes", fecha=round(ahora - 86400 * 2, 3),
                     resumen=("Planeamos que el centro del grafo muestre el detalle de cada nodo y lo cuente en voz alta." if larga
                              else f"Conversación sobre «{et}»."))
            d["bloques"].append({"tipo": "conversacion", "turnos": [{"rol": r, "texto": x, "ts": round(ahora - 86400 * 2 + i * 40, 3)}
                                                                    for i, (r, x) in enumerate(turnos)]})
        elif t == "tarea":
            h = next((e for e in getattr(self, "historial", []) if "tarea-" + e["delegacion_id"] == nid), None)
            if h:
                d.update(subtitulo=f"Delegada a Claude Code · {h['resultado']} · rama {h['rama']}", fecha=h["fecha"], resumen=h["resumen"])
                d["bloques"] += [{"tipo": "texto", "texto": f"**Petición:** {h['titulo']}.\n\nDestino: `{h['destino'].get('ruta', '')}`"}]
                if h.get("commits"):
                    d["bloques"].append({"tipo": "commits", "items": [dict(c) for c in h["commits"]]})
                d["bloques"].append({"tipo": "archivos", "rutas": [h["destino"].get("ruta", "~") + f for f in ("/README.md", "/src/main.py", "/tests/test_main.py")]})
                d["acciones"] = ["narrar", "preguntar", {"tipo": "abrir", "ruta": h["destino"].get("ruta", "~")}]
            else:
                d.update(subtitulo="Tarea en segundo plano", resumen=n.get("detalle") or et)
                d["bloques"].append({"tipo": "texto", "texto": n.get("detalle") or et})
                d["acciones"] = ["narrar", "preguntar"]
        elif t == "skill":
            ruta = f"~/.hermes/skills/{et}/SKILL.md"
            d.update(subtitulo="Skill de Hermes", resumen=n.get("detalle") or "")
            d["bloques"] += [{"tipo": "texto", "texto": f"## {et}\n\n{n.get('detalle') or ''}\n\nSe activa cuando le pides a Jarvis algo de este tema."},
                             {"tipo": "lista", "titulo": "Pasos", "items": ["Entender lo que pides y el contexto.", "Buscar los datos necesarios.",
                                                                            "Redactar la respuesta en español, breve.", "Citar las fuentes si las hay."]},
                             {"tipo": "archivos", "rutas": [ruta]}]
            d["acciones"] = ["narrar", "preguntar", {"tipo": "abrir", "ruta": ruta}]
        elif t == "proyecto":
            ruta = "~/jarvis-personal/" + et.lower().replace(" ", "-")
            d.update(subtitulo=ruta, resumen=n.get("detalle") or et, ruta=ruta)
            d["bloques"] += [{"tipo": "commits", "items": [{"sha": f"{0xabc1230 + i * 4099:07x}", "mensaje": m} for i, m in enumerate(
                ["Centro del grafo funcional", "Manos libres permanente", "Equipo de especialistas", "Tareas en segundo plano", "Consumo de la esfera"])]},
                {"tipo": "lista", "titulo": "Relacionado", "items": [x["etiqueta"] for x in rel[:6]] or ["(sin sesiones ni tareas)"]}]
            d["acciones"] = ["narrar", "preguntar", {"tipo": "abrir", "ruta": ruta}]
        elif t == "especialista":
            d.update(subtitulo=n.get("detalle") or "Especialista", resumen=f"{et}: {n.get('detalle') or ''}")
            d["bloques"].append({"tipo": "lista", "titulo": "Tareas recientes", "items": [x["etiqueta"] for x in rel if x["tipo"] == "tarea"] or ["Aún sin tareas."]})
        elif t == "yo":
            datos = [x["etiqueta"] for x in self.nodos if x["tipo"] == "dato"]
            d.update(titulo=et or "Tú", subtitulo="Lo que Jarvis sabe de ti", resumen=f"Sé {len(datos)} cosas de ti.")
            d["bloques"].append({"tipo": "lista", "titulo": "Lo que sé", "items": datos[:40] or ["Aún nada."]})
            d["relacionados"] = []
        else:   # dato, persona, documento, tema: la ficha
            d.update(subtitulo={"dato": "Dato de USER.md", "persona": "Persona", "documento": "Documento", "tema": "Tema del estudio"}.get(t, t))
            d["bloques"].append({"tipo": "texto", "texto": n.get("detalle") or et})
        acc = []
        for a in d["acciones"]:
            a = {"tipo": a} if isinstance(a, str) else dict(a)
            a.setdefault("etiqueta", ETIQUETAS[a["tipo"]])
            if a["tipo"] == "preguntar":
                a["contexto"] = f"Sobre «{d['titulo']}»"
            if a["tipo"] == "continuar":
                a["sesion_id"] = nid.split(":", 1)[-1]
            acc.append(a)
        d["acciones"] = acc
        if isinstance(d.get("fecha"), (int, float)):
            d["fecha"] = fecha(d["fecha"])
        return d

    def narracion_de(self, d):
        t = d["tipo"]
        if t == "sesion":
            return ("En esa sesión planeamos que el centro del grafo deje de ser solo una animación. "
                    "Acordamos mostrar la conversación, las tareas y las skills en un panel, y contarlo en voz alta. "
                    "Quedó pendiente probarlo con tus sesiones reales.")
        if t == "tarea":
            return (f"La tarea fue «{d['titulo']}». {d.get('resumen', '').split('.')[0]}. "
                    "Puedes abrir la carpeta para revisarlo.")
        if t == "skill":
            return f"La skill {d['titulo']} sirve para esto: {d.get('resumen') or 'te ayuda con un tema concreto'}. Se activa sola cuando lo pides."
        return f"Te cuento sobre {d['titulo']}. Es un {t} que tengo guardado. No hay nada pendiente."

    async def turno_narrar(self, tid, d):
        try:
            self.pub("turno.inicio", {"turno_id": tid, "activacion": "narracion"})
            self.set_estado("pensando", "narrar")
            await asyncio.sleep(1.0 * self.t_agente)
            texto = self.narracion_de(d)
            self.pub("memoria.nodo.narracion", {"id": d["id"], "texto": texto, "turno_id": tid})
            self.set_estado("hablando")
            oraciones = [o.strip() + "." for o in texto.split(". ") if o.strip()]
            oraciones = [o[:-1] if o.endswith("..") else o for o in oraciones]
            for i, o in enumerate(oraciones):
                self.pub("turno.oracion", {"turno_id": tid, "idx": i, "texto": o})
                await self.envelope(tid, i, 0.8 + 0.035 * len(o))
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": texto, "hablado": texto})
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass
        finally:
            self.narr = None

    def cmd_v115(self, nombre, d):
        if not (nombre.startswith("memoria.nodo") or nombre.startswith("conversacion.continua")):
            return None
        if self.sin_v115:
            return False, ("desconocido", f"comando desconocido: {nombre}")
        if nombre == "conversacion.continua.estado":
            return True, self.estado_continua()
        if nombre == "conversacion.continua.set":
            if not isinstance(d.get("activo"), bool):
                return False, ("invalido", "falta activo (bool)")
            if d["activo"] and self.continua_sin_perfil:
                return False, ("invalido", "necesito tu perfil de voz activo para escucharte siempre")
            self.continua = d["activo"]
            if self.continua and self.reu:
                self.continua_pausada = True
                self.pub_continua(False, "reunion")
                return True, self.estado_continua()
            self.continua_pausada = False
            self.pub_continua(self.continua, None if self.continua else "usuario")
            return True, self.estado_continua()
        nid = d.get("id")
        if not isinstance(nid, str) or not nid:
            return False, ("invalido", "falta id")
        det = self.detalle_nodo(nid)
        if det is None:
            return False, ("invalido", f"nodo desconocido: {nid}")
        if nombre == "memoria.nodo":
            self.log(f"memoria.nodo {nid} → {det['tipo']} ({len(det['bloques'])} bloques)")
            return True, det
        if nombre == "memoria.nodo.narrar":
            if self.grabando_desde is not None:
                return False, ("ocupado", "estás hablando")
            if self.tarea and not self.tarea.done():   # prioridad: cancela lo que esté hablando
                self.tarea.cancel()
                if self.turno:
                    self.pub("turno.fin", {"turno_id": self.turno, "resultado": "cancelado"})
            tid = self.nuevo_turno()
            self.narr = (nid, tid)
            self.log(f"memoria.nodo.narrar {nid} → {tid}")
            self.tarea = asyncio.ensure_future(self.turno_narrar(tid, det))
            return True, {"id": nid, "turno_id": tid}
        return False, ("desconocido", f"comando desconocido: {nombre}")


async def probar_v115(j, cmd, hasta, eventos):
    """Autoprueba de la v1.15 (la llama probar() de bus_falso.py)."""
    j.t_agente = 0.2
    g = (await cmd("memoria.grafo"))["datos"]
    ses = next(n["id"] for n in g["nodos"] if n["tipo"] == "sesion")
    r = (await cmd("memoria.nodo", {"id": ses}))["datos"]
    assert r["tipo"] == "sesion" and r["bloques"][0]["tipo"] == "conversacion" and len(r["bloques"][0]["turnos"]) >= 5, r
    assert {t["rol"] for t in r["bloques"][0]["turnos"]} == {"usuario", "jarvis", "herramienta"}
    tipos = [a["tipo"] for a in r["acciones"]]
    assert "continuar" in tipos and "narrar" in tipos and all(a["etiqueta"] for a in r["acciones"]), r["acciones"]
    assert len(r["fecha"]) == 16 and r["fecha"][4] == "-", r["fecha"]
    sk = next(n["id"] for n in g["nodos"] if n["tipo"] == "skill")
    r = (await cmd("memoria.nodo", {"id": sk}))["datos"]
    assert [b["tipo"] for b in r["bloques"]] == ["texto", "lista", "archivos"] and r["acciones"][2]["tipo"] == "abrir", r
    assert (await cmd("memoria.nodo", {"id": "no-existe"}))["datos"]["codigo"] == "invalido"
    assert (await cmd("memoria.nodo", {}))["datos"]["codigo"] == "invalido"
    # narrar: turno propio, narración, hablando y fin
    n = (await cmd("memoria.nodo.narrar", {"id": ses}))["datos"]
    assert n["id"] == ses and n["turno_id"].startswith("t-"), n
    assert (await hasta("turno.inicio", lambda d: d["turno_id"] == n["turno_id"]))["datos"]["activacion"] == "narracion"
    nar = (await hasta("memoria.nodo.narracion"))["datos"]
    assert nar["id"] == ses and nar["turno_id"] == n["turno_id"] and nar["texto"].count(".") >= 3, nar
    await hasta("estado.cambio", lambda d: d["estado"] == "hablando")
    await hasta("turno.fin", lambda d: d["turno_id"] == n["turno_id"] and d["resultado"] == "ok")
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    # narrar y cortar con turno.cancelar
    n = (await cmd("memoria.nodo.narrar", {"id": sk}))["datos"]
    await hasta("memoria.nodo.narracion")
    assert (await cmd("turno.cancelar"))["datos"]["cancelado"] is True
    await hasta("turno.fin", lambda d: d["turno_id"] == n["turno_id"] and d["resultado"] == "cancelado")
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    # manos libres: set, estado, pausa por reunión, «Jarvis, silencio»
    assert (await cmd("conversacion.continua.estado"))["datos"] == {"activo": False, "preferido": False}
    assert (await cmd("conversacion.continua.set", {"activo": "si"}))["datos"]["codigo"] == "invalido"
    assert (await cmd("conversacion.continua.set", {"activo": True}))["datos"] == {"activo": True, "preferido": True}
    assert (await hasta("conversacion.continua.estado"))["datos"] == {"activo": True, "preferido": True}
    rid = (await cmd("reunion.iniciar", {"titulo": "Prueba"}))["datos"]["reunion_id"]
    pausa = {"activo": False, "preferido": True, "motivo": "reunion"}
    assert rid and (await hasta("conversacion.continua.estado"))["datos"] == pausa
    assert (await cmd("conversacion.continua.estado"))["datos"] == pausa
    await cmd("reunion.terminar")
    assert (await hasta("conversacion.continua.estado"))["datos"] == {"activo": True, "preferido": True}
    await hasta("reunion.fin")
    t = (await cmd("texto.enviar", {"texto": "Jarvis, silencio"}))["datos"]["turno_id"]
    apagado = {"activo": False, "preferido": False, "motivo": "voz"}
    assert (await hasta("conversacion.continua.estado"))["datos"] == apagado
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    assert (await cmd("conversacion.continua.estado"))["datos"] == apagado
    j.continua_sin_perfil = True
    e = (await cmd("conversacion.continua.set", {"activo": True}))["datos"]
    assert e["codigo"] == "invalido" and "perfil" in e["mensaje"], e
    j.continua_sin_perfil = False
    j.t_agente = 1.0
    print("bus_falso v1.15: autoprueba OK (memoria.nodo de sesión y skill, nodo desconocido, narrar y cortarlo, manos libres: set, estado, pausa por reunión, «Jarvis, silencio»)")
