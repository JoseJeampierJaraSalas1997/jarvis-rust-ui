"""v1.13 del bus FALSO (contrato app-v1 §v1.13): equipo de especialistas.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No ejecuta nada de verdad, no llama a Hermes ni escribe en disco.

· Catálogo de 13 especialistas (los ids del contrato, con nombre, rol, icono y color). `equipo.listar {}` →
  {"especialistas": [{id, nombre, rol, icono, color, skills, estado libre|trabajando|en_cola, tarea_id?}]}: el que trabaja en la tarea
  en curso → trabajando (en la mesa, el que habla ahora; los que faltan por hablar → en_cola); los de tareas en cola → en_cola.
  --sin-equipo: catálogo vacío; --equipo-desconocido: el comando no existe (backend anterior a v1.13).
· Router (antes que el de v1.12): «@id …», «pregúntale/consulta/pásale/pídele… al/a la/con el X …», «que lo vea/revise el X» →
  `consultar_especialista`; dos o más menciones, o «mesa/reúne/convoca … con X, Y y Z» → `mesa_especialistas` (≤ 4; con 5 → se queda con
  los 4 primeros y lo dice). Nombre que no existe → «No tengo a «X» en el equipo. Tengo a: …» (sin tarea).
  El turno: turno.intencion {via}, «Le paso tu pedido a Investigador. Te aviso cuando responda.» / «Lo consulto con A y B, uno tras otro,
  y te traigo una síntesis.» y turno.fin al momento; la tarea (v1.12) lleva via + especialista / especialistas desde tarea.inicio.
· Consulta: tarea.progreso ejecutando → herramienta (web_search si es el investigador) → redactando → tarea.fin ok con resumen (2 primeras
  oraciones) y texto_completo (markdown). «… que falla» → tarea.fin error «Marketing no pudo responder: el agente devolvió un error.».
· Mesa: por turnos, tarea.progreso {fase:"ejecutando", especialista:<el que habla>, especialistas, detalle:"Consultando a X (i/n)"}; luego
  {detalle:"Jarvis prepara la síntesis"} y tarea.fin con la síntesis (primera frase = recomendación + Acuerdos / Desacuerdos /
  Recomendación) y la respuesta íntegra de cada uno.
· memoria.grafo (--con-equipo): nodos `especialista` (id especialista:<id>, etiqueta, detalle = rol, icono, color) con arista yo→especialista
  «equipo» y, por cada tarea terminada, un nodo `tarea` tarea:<tarea_id> con arista especialista→tarea «tarea» (+ memoria.cambio).
"""
import asyncio, re, time, unicodedata

# (id, nombre, rol, icono, color, skills)
CATALOGO = [
    ("analista-aybar", "Analista Aybar", "Analiza la operación, cartera e indicadores de AybarCorp", "grafico", "#2563eb", 4),
    ("marketing", "Marketing", "Campañas, contenidos y posicionamiento", "megafono", "#db2777", 3),
    ("producto", "Producto", "Prioriza, define requisitos y mide el impacto", "brujula", "#7c3aed", 3),
    ("secretario", "Secretario", "Agenda, correos, recordatorios y actas", "agenda", "#0d9488", 3),
    ("investigador", "Investigador", "Investiga en la web y resume con fuentes", "lupa", "#16a34a", 2),
    ("creativo", "Creativo", "Ideas, nombres, guiones y conceptos visuales", "pincel", "#f59e0b", 2),
    ("desarrollador", "Desarrollador", "Líder técnico: arquitectura y revisión; delega a Claude Code vía Jarvis", "codigo", "#0ea5e9", 5),
    ("ing-frontend", "Ingeniera Frontend", "Interfaces web, accesibilidad y rendimiento en el navegador", "pantalla", "#06b6d4", 3),
    ("ing-backend", "Ingeniero Backend", "APIs, servicios y bases de datos transaccionales", "servidor", "#6366f1", 3),
    ("ing-datos", "Ingeniera de Datos", "Modelos de datos, ETL y calidad de datos", "datos", "#14b8a6", 3),
    ("ing-devops", "Ingeniero DevOps", "Despliegues, CI/CD, nube y monitoreo", "nube", "#64748b", 3),
    ("ing-seguridad", "Ingeniera de Seguridad", "Amenazas, secretos, permisos y cumplimiento", "escudo", "#dc2626", 3),
    ("ing-qa", "Ingeniero QA", "Pruebas, casos límite y criterios de aceptación", "lista", "#84cc16", 2),
]
FRASE_CONSULTA = "Le paso tu pedido a {n}. Te aviso cuando responda."
FRASE_MESA = "Lo consulto con {ns}, uno tras otro, y te traigo una síntesis."
MESA_MAX = 4

RESPUESTAS = {
    "investigador": ("Encontré tres proveedores de paneles solares en Lima con precios entre 3 800 y 5 200 soles por kit de 3 kW. "
                     "El más equilibrado es SolarSur por garantía y soporte.",
                     "## Paneles solares en Lima (kit de 3 kW)\n\n| Proveedor | Precio | Garantía |\n|---|---|---|\n| SolarSur | 4 300 S/ | 10 años |\n"
                     "| EcoLuz | 3 800 S/ | 5 años |\n| Andes Energía | 5 200 S/ | 12 años |\n\n**Recomendación:** SolarSur.\n\n"
                     "> Datos del bus falso: no se consultó ninguna web de verdad.\n"),
    "marketing": ("Lanzaría la preventa con una campaña corta en redes y un correo a la base de interesados. "
                  "El mensaje: precio de lanzamiento por 30 días.",
                  "## Propuesta de Marketing\n\n- Campaña de 3 semanas en Instagram y Facebook.\n- Correo a 2 400 interesados.\n"
                  "- Mensaje: «precio de lanzamiento por 30 días».\n\nRiesgo: saturar a la base si se repite cada mes.\n"),
}


def sin_tildes(s):
    return "".join(c for c in unicodedata.normalize("NFD", s.lower()) if unicodedata.category(c) != "Mn")


def respuesta_de(eid, nombre, rol, pedido):
    if eid in RESPUESTAS:
        return RESPUESTAS[eid]
    r = (f"Desde {nombre.lower()} lo veo viable si se acota el alcance. "
         f"Propongo empezar por lo esencial y medirlo en dos semanas.")
    return r, (f"## {nombre}: mi punto de vista\n\n*{rol}*\n\n1. **Viable** si se acota el alcance.\n2. Empezar por lo esencial.\n"
               f"3. Medir en dos semanas y decidir.\n\nSobre «{pedido[:80]}»: no veo bloqueos graves.\n")


class V113:
    """Estado y comandos v1.13 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v113(self, con_equipo=False, sin_equipo=False, equipo_desconocido=False):
        self.equipo = [] if sin_equipo else [dict(zip(("id", "nombre", "rol", "icono", "color", "skills"), x)) for x in CATALOGO]
        self.equipo_desconocido, self.equipo_grafo = equipo_desconocido, con_equipo
        self.tareas_equipo = []   # (especialista, tarea_id, titulo, resultado) para el grafo
        if con_equipo:
            for e in self.equipo:
                self.nodos.append({"id": f"especialista:{e['id']}", "tipo": "especialista", "etiqueta": e["nombre"], "detalle": e["rol"],
                                   "icono": e["icono"], "color": e["color"]})
                self.aristas.append({"de": "yo", "a": f"especialista:{e['id']}", "tipo": "equipo"})
            for eid, k, tit in (("investigador", "k-0a0b0c0d", "Investigador: precios de paneles solares en Lima"),
                                ("analista-aybar", "k-0e0f1a1b", "Analista Aybar: cartera vencida de septiembre")):
                self.nodos.append({"id": f"tarea:{k}", "tipo": "tarea", "etiqueta": tit, "detalle": "2026-10-13 18:20 · ok"})
                self.aristas.append({"de": f"especialista:{eid}", "a": f"tarea:{k}", "tipo": "tarea"})

    def esp(self, eid):
        return next((e for e in self.equipo if e["id"] == eid), None)

    # ---------- menciones ----------
    def resolver(self, palabra):
        """Nombre aproximado → especialista (id, nombre o palabra del nombre/rol ≥ 4 letras), o None (también si es ambiguo)."""
        p = sin_tildes(palabra).strip(" .,:;¿?¡!").replace(" ", "-")
        for pre in ("el-de-", "la-de-", "el-", "la-", "los-", "de-", "especialista-de-", "especialista-en-"):
            if p.startswith(pre):
                p = p[len(pre):]
        if not p:
            return None
        exactos = [e for e in self.equipo if p in (e["id"], sin_tildes(e["nombre"]).replace(" ", "-"))]
        if exactos:
            return exactos[0]
        cands = [e for e in self.equipo if len(p) >= 4 and any(w.startswith(p) or p.startswith(w) for w in
                 re.split(r"[\s-]+", sin_tildes(e["nombre"]) + " " + e["id"]) if len(w) >= 4 and w not in ("ingeniero", "ingeniera"))]
        return cands[0] if len(cands) == 1 else None

    def menciones(self, texto):
        """→ (especialistas [ids], desconocidos [palabras], pedido, mesa?)"""
        low = texto.strip()
        ids, desc = [], []
        for m in re.finditer(r"@([\w-]+)", low):
            e = self.resolver(m.group(1))
            if not e:
                desc.append(m.group(1))
            elif e["id"] not in ids:
                ids.append(e["id"])
        pedido = re.sub(r"@[\w-]+[,:]?\s*", "", low).strip(" ,:")
        mesa = bool(re.search(r"\b(mesa|re[úu]ne|convoca)\b", sin_tildes(low)))
        if ids and mesa and ":" in low:   # «Mesa con @a, @b y @c: pedido» (lo que manda el panel Equipo)
            pedido = low.split(":", 1)[1].strip() or pedido
        if not ids and not desc:
            m = re.search(r"(?:preg[uú]ntale|consulta|p[aá]sale|p[ií]dele|dile)\s+(?:a la|al|a|con el|con la|con)\s+([\w\- ]+?)(?:[,:]|\s+(?:qu[eé]|si|c[oó]mo|sobre|por|para|cu[aá]l|d[oó]nde)\b)(.*)$", low, re.I)
            if m:
                e = self.resolver(m.group(1))
                if e:
                    ids.append(e["id"])
                else:
                    desc.append(m.group(1).strip())
                pedido = m.group(2).strip(" ,:") or pedido
            if mesa:
                m = re.search(r"\bcon\s+(.+?)(?::|$)(.*)", low, re.I)
                if m:
                    for w in re.split(r",|\by\b", m.group(1)):
                        e = self.resolver(w.strip())
                        if e and e["id"] not in ids:
                            ids.append(e["id"])
                    pedido = m.group(2).strip() or pedido
        return ids, desc, pedido or texto, mesa or len(ids) > 1

    # ---------- turno ----------
    async def turno_equipo(self, tid, texto, ids, desc, pedido, mesa):
        try:
            self.set_estado("pensando")
            via = "mesa_especialistas" if mesa else "consultar_especialista"
            self.pub("turno.intencion", {"turno_id": tid, "via": via})
            await asyncio.sleep(0.35)
            frases = []
            if desc and not ids:
                frases = [f"No tengo a «{desc[0]}» en el equipo.", "Tengo a: " + ", ".join(e["nombre"] for e in self.equipo[:6]) + "…"]
            elif not self.equipo:
                frases = ["Aún no tengo especialistas en el equipo."]
            else:
                extra_frase = None
                if len(ids) > MESA_MAX:
                    ids, extra_frase = ids[:MESA_MAX], f"En una mesa caben {MESA_MAX}: me quedo con los cuatro primeros."
                nombres = [self.esp(i)["nombre"] for i in ids]
                if mesa and len(ids) >= 2:
                    titulo = f"Mesa ({', '.join(nombres)}): {pedido[:80]}"
                    t = self.crear_tarea(tid, pedido, "mesa", extra={"via": via, "especialistas": ids},
                                         titulo=titulo, pasos=self.pasos_mesa(ids, pedido, texto))
                    ns = " y ".join([", ".join(nombres[:-1]), nombres[-1]]) if len(nombres) > 1 else nombres[0]
                    frases = [FRASE_MESA.format(ns=ns)]
                else:
                    e = self.esp(ids[0])
                    titulo = f"{e['nombre']}: {pedido[:80]}"
                    t = self.crear_tarea(tid, pedido, "consulta", extra={"via": "consultar_especialista", "especialista": e["id"]},
                                         titulo=titulo, pasos=self.pasos_consulta(e, pedido, texto))
                    frases = [FRASE_CONSULTA.format(n=e["nombre"])]
                if extra_frase:
                    frases.insert(0, extra_frase)
                if t["estado"] == "en_cola":
                    frases.append("Hay otra tarea en curso: empiezan en cuanto termine.")
            silencio = self.reu is not None
            if not silencio:
                self.set_estado("hablando")
            for i, o in enumerate(frases):
                self.pub("turno.oracion", dict({"turno_id": tid, "idx": i, "texto": o}, **({"hablada": False} if silencio else {})))
                if not silencio:
                    await self.envelope(tid, i, 0.4 + 0.02 * len(o))
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": " ".join(frases), "hablado": "" if silencio else " ".join(frases)})
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass

    def pasos_consulta(self, e, pedido, texto):
        falla = "falla" in sin_tildes(texto)
        p = [(0.5, {"fase": "ejecutando", "especialista": e["id"], "detalle": f"Consultando a {e['nombre']}"})]
        if e["id"] == "investigador":
            p.append((1.6, {"fase": "herramienta", "herramienta": "web_search", "especialista": e["id"], "detalle": "buscando: " + pedido[:40]}))
        p.append((2.0, {"fase": "redactando", "especialista": e["id"]}))
        if falla:
            p.append((1.0, ("fin", "error", f"{e['nombre']} no pudo responder: el agente devolvió un error.", None)))
        else:
            r, t = respuesta_de(e["id"], e["nombre"], e["rol"], pedido)
            p.append((1.8, ("fin", "ok", r, t)))
        return p

    def pasos_mesa(self, ids, pedido, texto):
        p, n = [], len(ids)
        partes = []
        for i, eid in enumerate(ids, 1):
            e = self.esp(eid)
            p.append((0.4 if i == 1 else 2.6, {"fase": "ejecutando", "especialista": eid, "especialistas": ids, "detalle": f"Consultando a {e['nombre']} ({i}/{n})"}))
            r, t = respuesta_de(eid, e["nombre"], e["rol"], pedido)
            partes.append(f"— {e['nombre']} ({e['rol']}):\n{t}")
        p.append((2.6, {"fase": "ejecutando", "especialistas": ids, "detalle": "Jarvis prepara la síntesis"}))
        nombres = [self.esp(i)["nombre"] for i in ids]
        sintesis = ("Conviene hacerlo, empezando con un piloto acotado y medido en dos semanas.\n\n"
                    f"**Acuerdos:** {', '.join(nombres)} ven viable el pedido si se acota el alcance.\n\n"
                    f"**Desacuerdos:** {nombres[0]} pide datos antes de invertir; {nombres[-1]} prefiere moverse ya.\n\n"
                    "**Recomendación:** piloto en un solo proyecto y revisión con cifras al cerrar la quincena.")
        p.append((1.8, ("fin", "ok", "Conviene hacerlo, empezando con un piloto acotado y medido en dos semanas.",
                        sintesis + "\n\n" + "\n\n".join(partes))))
        return p

    def al_terminar_tarea(self, t, resultado):
        eids = t["extra"].get("especialistas") or ([t["extra"]["especialista"]] if t["extra"].get("especialista") else [])
        if not eids:
            return
        if t["extra"].get("especialistas"):
            t["extra"].pop("especialista", None)   # la mesa ya no tiene a nadie hablando
        self.tareas_equipo.insert(0, (eids, t["tarea_id"], t["titulo"], resultado))
        del self.tareas_equipo[30:]
        if self.equipo_grafo:
            k = t["tarea_id"]
            self.nodos.append({"id": f"tarea:{k}", "tipo": "tarea", "etiqueta": t["titulo"], "detalle": time.strftime("%Y-%m-%d %H:%M") + f" · {resultado}"})
            for eid in eids:
                if any(n["id"] == f"especialista:{eid}" for n in self.nodos):
                    self.aristas.append({"de": f"especialista:{eid}", "a": f"tarea:{k}", "tipo": "tarea"})
            self.pub("memoria.cambio", {"motivo": "equipo"})

    def router_v113(self, tid, texto):
        low = sin_tildes(texto)
        if not ("@" in texto or re.search(r"\b(preguntale|consulta con|consulta al|consulta a la|pasale|pidele|dile al|dile a la|mesa con|reune a|convoca a|mesa de especialistas)\b", low)):
            return None
        ids, desc, pedido, mesa = self.menciones(texto)
        if not ids and not desc:
            return None
        self.log(f"router {tid}: {'mesa' if mesa else 'consulta'} {ids or desc}")
        return self.turno_equipo(tid, texto, ids, desc, pedido, mesa)

    # ---------- comandos ----------
    def estados_equipo(self):
        est = {}
        orden = ([self.tarea_activa] if self.tarea_activa else []) + list(self.cola_tareas)
        for i, k in enumerate(orden):
            t = self.tareas.get(k)
            if not t:
                continue
            x = t["extra"]
            todos = x.get("especialistas") or ([x["especialista"]] if x.get("especialista") else [])
            for eid in todos:
                if eid in est:
                    continue
                if i == 0 and t["estado"] == "en_curso":
                    actual = x.get("especialista")
                    if eid == actual:
                        est[eid] = ("trabajando", k)
                    elif x.get("especialistas") and actual and todos.index(eid) > todos.index(actual):
                        est[eid] = ("en_cola", k)
                else:
                    est[eid] = ("en_cola", k)
        return est

    def cmd_v113(self, nombre, d):
        if nombre != "equipo.listar":
            return None
        if self.equipo_desconocido:
            return False, ("desconocido", "comando no disponible")
        est = self.estados_equipo()
        out = []
        for e in self.equipo:
            x = dict(e, estado=est.get(e["id"], ("libre",))[0])
            if e["id"] in est:
                x["tarea_id"] = est[e["id"]][1]
            out.append(x)
        return True, {"especialistas": out}


async def probar_v113(j, cmd, hasta, eventos):
    """Autoprueba de la v1.13 (la llama probar() de bus_falso.py)."""
    j.escala_tarea = 1.5
    eq = (await cmd("equipo.listar"))["datos"]["especialistas"]
    assert len(eq) == 13 and all(e["estado"] == "libre" and re.fullmatch(r"#[0-9a-f]{6}", e["color"]) for e in eq), eq
    assert {e["id"] for e in eq} >= {"analista-aybar", "investigador", "ing-seguridad", "secretario", "producto"}

    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # consulta con @
    t = (await cmd("texto.enviar", {"texto": "@investigador precios de paneles solares en Lima"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "consultar_especialista"
    ini = (await hasta("tarea.inicio", lambda d: d.get("turno_id") == t))["datos"]
    assert ini["especialista"] == "investigador" and ini["via"] == "consultar_especialista" and ini["titulo"].startswith("Investigador: "), ini
    assert (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"] == "Le paso tu pedido a Investigador. Te aviso cuando responda."
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    k = ini["tarea_id"]
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d.get("especialista") == "investigador")
    eq = {e["id"]: e for e in (await cmd("equipo.listar"))["datos"]["especialistas"]}
    assert eq["investigador"]["estado"] == "trabajando" and eq["investigador"]["tarea_id"] == k and eq["marketing"]["estado"] == "libre", eq["investigador"]
    j.escala_tarea = 0.15
    f = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]
    assert f["resultado"] == "ok" and f["especialista"] == "investigador" and f["texto_completo"].startswith("## Paneles"), f
    # mención por nombre aproximado
    t = (await cmd("texto.enviar", {"texto": "Pregúntale a la de seguridad qué opina de guardar las claves en el .env"}))["datos"]["turno_id"]
    ini = (await hasta("tarea.inicio", lambda d: d.get("turno_id") == t))["datos"]
    assert ini["especialista"] == "ing-seguridad", ini
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    await hasta("tarea.fin", lambda d: d["tarea_id"] == ini["tarea_id"])
    # desconocido: sin tarea
    t = (await cmd("texto.enviar", {"texto": "@astronauta ¿cómo está la luna?"}))["datos"]["turno_id"]
    o = (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"]
    assert o == "No tengo a «astronauta» en el equipo.", o
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # mesa: secuencial, quién habla ahora, síntesis
    j.escala_tarea = 1.0
    t = (await cmd("texto.enviar", {"texto": "@analista-aybar @marketing ¿lanzamos la preventa en noviembre?"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "mesa_especialistas"
    ini = (await hasta("tarea.inicio", lambda d: d.get("turno_id") == t))["datos"]
    assert ini["especialistas"] == ["analista-aybar", "marketing"] and ini["titulo"].startswith("Mesa (Analista Aybar, Marketing)"), ini
    o = (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"]
    assert o == "Lo consulto con Analista Aybar y Marketing, uno tras otro, y te traigo una síntesis.", o
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    k = ini["tarea_id"]
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d.get("especialista") == "analista-aybar" and d["detalle"].endswith("(1/2)"))
    eq = {e["id"]: e for e in (await cmd("equipo.listar"))["datos"]["especialistas"]}
    assert (eq["analista-aybar"]["estado"], eq["marketing"]["estado"]) == ("trabajando", "en_cola"), (eq["analista-aybar"], eq["marketing"])
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d.get("especialista") == "marketing" and d["detalle"] == "Consultando a Marketing (2/2)")
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d["detalle"] == "Jarvis prepara la síntesis")
    ls = (await cmd("tarea.listar"))["datos"]
    assert ls["en_curso"][0]["especialistas"] == ["analista-aybar", "marketing"] and ls["en_curso"][0]["via"] == "mesa_especialistas", ls
    f = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]
    assert f["resultado"] == "ok" and f["especialistas"] == ["analista-aybar", "marketing"] and "**Acuerdos:**" in f["texto_completo"] and "— Marketing" in f["texto_completo"], f
    assert "especialista" not in f, f
    re_ = (await cmd("tarea.listar"))["datos"]["recientes"][0]
    assert re_["tarea_id"] == k and re_["via"] == "mesa_especialistas", re_
    # consulta que falla
    t = (await cmd("texto.enviar", {"texto": "@marketing una campaña que falla"}))["datos"]["turno_id"]
    k = (await hasta("tarea.inicio", lambda d: d.get("turno_id") == t))["datos"]["tarea_id"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    f = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]
    assert f["resultado"] == "error" and f["resumen"].startswith("Marketing no pudo responder"), f
    assert all(e["estado"] == "libre" for e in (await cmd("equipo.listar"))["datos"]["especialistas"])
    print("bus_falso v1.13: autoprueba OK (equipo: catálogo de 13, consulta con @ y por nombre, desconocido, mesa secuencial con quién habla y síntesis, estados libre/trabajando/en_cola, error)")
