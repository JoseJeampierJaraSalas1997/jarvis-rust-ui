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
v1.2 (cerebro): memoria.grafo (--grafo vacio|ejemplo|grande: solo «yo», 8 nodos o 60 nodos de ejemplo) y memoria.cambio;
texto.enviar pasa por un router falso que publica turno.intencion: «recuerda que …» → recordar (añade un dato al grafo y
emite memoria.cambio), «busca …»/«web» → buscar_web (turno.agente inicio/herramienta/fin durante ~4 s), «código» → respuesta
con un bloque de código; el resto → conversar (eco). Todos los turnos acaban con turno.respuesta (texto_completo + hablado).
v1.3 (enrolamiento largo calibrado): enrolamiento.iniciar devuelve 8 pasos en 3 fases (5 «frase», 2 «parrafo», 1 «libre»)
con min_voz_s; enrolamiento.frase añade fase y segmentos; en «parrafo»/«libre» (escala de pruebas) < 0,4 s → sin_voz y
< 2,0 s → muy_corta (equivale a los 15 s de voz del backend). enrolamiento.fin añade far_estimado 0,004, frr_estimado 0,031
e impostores 99; turno.hablante añade confianza; perfil.estado añade far_estimado, frr_estimado, version_enrolamiento y
recomendado_reenrolar. --perfil-v1 arranca con un perfil antiguo (5 frases, recomendado_reenrolar:true) y --enrol-v1 imita un
backend v1.1 (frases en vez de pasos, sin calibración ni confianza).
No reproduce audio ni abre el micrófono.

Uso:
  python3 tests/bus_falso.py [--sock RUTA] [--con-perfil | --perfil-v1] [--enrol-v1] [--sin-modelo] [--grafo vacio|ejemplo|grande]
  python3 tests/bus_falso.py --probar           # autoprueba: arranca el servidor y lo ejercita con un cliente
  JARVIS_BUS_SOCK=RUTA ./src-tauri/target/release/ui-tauri
"""
import argparse, asyncio, json, math, os, secrets, signal, sys, time

MAX_LINEA = 64 * 1024
ESTADO_INICIAL = {"estado": "inactivo", "modo": "ptt", "motivo": "arranque"}


RESPUESTA_CODIGO = """Aquí tienes una función en **Python** que cuenta las palabras de un texto:

```python
from collections import Counter

def contar_palabras(texto: str) -> dict[str, int]:
    \"\"\"Devuelve cuántas veces aparece cada palabra (sin distinguir mayúsculas).\"\"\"
    palabras = [p.strip('.,;:¡!¿?"()').lower() for p in texto.split()]
    return dict(Counter(p for p in palabras if p))

print(contar_palabras("Hola Jarvis, hola mundo"))  # {'hola': 2, 'jarvis': 1, 'mundo': 1}
```

Notas:
- `Counter` hace el conteo en una sola pasada.
- Si quieres ignorar *stopwords*, filtra la lista antes de contar.
- Para textos enormes conviene leer el archivo por líneas: `for linea in open(ruta, encoding="utf-8")`."""


def grafo_inicial(tipo):
    """Grafo de memoria de ejemplo (contrato app-v1 §v1.2). vacio = solo «yo»; ejemplo = 8 nodos; grande = 60 nodos."""
    yo = {"id": "yo", "tipo": "yo", "etiqueta": "Jeampier", "detalle": "Tú: el núcleo de lo que Jarvis sabe."}
    if tipo == "vacio":
        return [yo], []
    if tipo == "ejemplo":
        nodos = [yo,
                 {"id": "u-1", "tipo": "dato", "etiqueta": "Vive en Lima", "detalle": "Jeampier vive en Lima (Perú)."},
                 {"id": "u-2", "tipo": "dato", "etiqueta": "Café bien cargado", "detalle": "Por las mañanas toma el café bien cargado, sin azúcar."},
                 {"id": "u-3", "tipo": "dato", "etiqueta": "Trabaja en AybarCorp", "detalle": "Trabaja en AybarCorp, en el área de tecnología y datos."},
                 {"id": "s-1", "tipo": "skill", "etiqueta": "resumen-diario", "detalle": "Resume la agenda y los pendientes del día."},
                 {"id": "s-2", "tipo": "skill", "etiqueta": "busqueda-web", "detalle": "Busca en la web y cita las fuentes."},
                 {"id": "h-1", "tipo": "sesion", "etiqueta": "Plan de la app Jarvis", "detalle": "Sesión del 10 de octubre."},
                 {"id": "p-1", "tipo": "proyecto", "etiqueta": "Jarvis", "detalle": "Asistente de voz personal (backend Python + app Tauri)."}]
        aristas = [{"de": "yo", "a": x, "tipo": "sabe"} for x in ("u-1", "u-2", "u-3")] + \
                  [{"de": "yo", "a": "s-1", "tipo": "usa"}, {"de": "yo", "a": "s-2", "tipo": "usa"}, {"de": "yo", "a": "p-1", "tipo": "trabaja_en"},
                   {"de": "h-1", "a": "p-1", "tipo": "sobre"}, {"de": "u-3", "a": "p-1", "tipo": "relacionado"}]
        return nodos, aristas
    datos = ["Vive en Lima", "Café bien cargado", "Trabaja en AybarCorp", "Prefiere respuestas breves", "Usa Ubuntu con GNOME",
             "Su mamá se llama Rosa", "Juega fútbol los sábados", "Alérgico a los mariscos", "Habla español e inglés",
             "Cumpleaños el 14 de marzo", "Le gusta el rock en español", "Va en bici al trabajo", "Teclado mecánico, switches marrones",
             "Lee ciencia ficción", "Su perro se llama Toby", "Desayuna pan con palta", "Hincha de Alianza Lima",
             "Prefiere el modo oscuro", "Aprende Rust", "Toma té por la tarde", "Usa el editor Zed", "Viaja a Cusco en diciembre",
             "Odia las reuniones largas", "Duerme a las 11 p. m.", "Su hermana vive en Arequipa", "Quiere aprender piano"]
    skills = ["resumen-diario", "busqueda-web", "redactar-correo", "plan-semanal", "explicar-codigo", "traducir", "recetas",
              "finanzas-personales", "revisar-pr", "clima", "noticias-tech", "recordatorios", "lista-compras", "aprender-rust"]
    sesiones = ["Plan de la app Jarvis", "Viaje a Cusco", "Revisión del bus IPC", "Presupuesto de octubre", "Receta de lomo saltado",
                "Ideas para el cumpleaños", "Depurar el VAD", "Comparar laptops", "Rutina de ejercicio", "Migración a Rust",
                "Correo al proveedor", "Notas de la reunión de datos"]
    proyectos = ["Jarvis", "Modelo de datos AybarCorp", "Web pública Aybar", "Maqueta 3D Tigo", "Finanzas personales", "Bici eléctrica", "Blog personal"]
    nodos, aristas = [yo], []
    for i, e in enumerate(datos):
        nodos.append({"id": f"u-{i}", "tipo": "dato", "etiqueta": e, "detalle": f"{e}. (Entrada {i + 1} de USER.md)"})
        aristas.append({"de": "yo", "a": f"u-{i}", "tipo": "sabe"})
    for i, e in enumerate(skills):
        nodos.append({"id": f"s-{i}", "tipo": "skill", "etiqueta": e, "detalle": f"Skill «{e}» (SKILL.md)."})
        aristas.append({"de": "yo", "a": f"s-{i}", "tipo": "usa"})
    for i, e in enumerate(proyectos):
        nodos.append({"id": f"p-{i}", "tipo": "proyecto", "etiqueta": e, "detalle": f"Proyecto: {e}."})
        aristas.append({"de": "yo", "a": f"p-{i}", "tipo": "trabaja_en"})
    for i, e in enumerate(sesiones):
        nodos.append({"id": f"h-{i}", "tipo": "sesion", "etiqueta": e, "detalle": f"Sesión de Hermes: {e} (solo el título)."})
        aristas.append({"de": f"h-{i}", "a": f"p-{i % len(proyectos)}", "tipo": "sobre"})
    aristas += [{"de": "u-2", "a": "p-1", "tipo": "relacionado"}, {"de": "u-18", "a": "p-0", "tipo": "relacionado"},
                {"de": "s-4", "a": "p-0", "tipo": "usada_en"}, {"de": "s-7", "a": "p-4", "tipo": "usada_en"}]
    assert len(nodos) == 60, len(nodos)
    return nodos, aristas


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

    PARRAFOS = [
        "Esta mañana salí temprano de casa porque tenía una reunión en San Isidro. Pasé por la panadería de la esquina, compré "
        "unos panes con chicharrón y un jugo de papaya, y tomé un taxi por la Vía Expresa. El chofer me contó que su hija acababa "
        "de ingresar a la universidad y que estaba feliz, aunque algo preocupado por las pensiones. Llegué justo a tiempo, con el "
        "celular casi sin batería.",
        "Para el fin de semana quiero organizar un almuerzo con la familia en Chorrillos. La idea es preparar un cebiche de "
        "pescado fresco, un arroz con mariscos y, de postre, una mazamorra morada con arroz con leche. Hay que avisarle a mi "
        "hermano con tiempo, porque siempre llega tarde, y buscar una mesa grande por si viene la tía Rosa con los chicos. "
        "Después podríamos caminar por el malecón al atardecer.",
    ]
    CONSIGNA_LIBRE = "Cuéntame qué hiciste hoy o en qué estás trabajando."
    CALIBRACION = {"far_estimado": 0.004, "frr_estimado": 0.031, "impostores": 99}

    def pasos(self):
        p = [{"fase": "frase", "texto": f, "min_voz_s": 1.0} for f in self.FRASES]
        p += [{"fase": "parrafo", "texto": t, "min_voz_s": 15.0} for t in self.PARRAFOS]
        p.append({"fase": "libre", "texto": self.CONSIGNA_LIBRE, "min_voz_s": 15.0})
        return [dict(x, indice=k + 1) for k, x in enumerate(p)]

    def perfil_v2(self):
        return {"existe": True, "activo": True, "frases": 8, "umbral": 0.52, "version_enrolamiento": 2,
                "far_estimado": self.CALIBRACION["far_estimado"], "frr_estimado": self.CALIBRACION["frr_estimado"],
                "recomendado_reenrolar": False}

    def perfil_vacio(self):
        if self.enrol_v1:
            return {"existe": False, "activo": False, "frases": 0, "umbral": None}
        return {"existe": False, "activo": False, "frases": 0, "umbral": None, "version_enrolamiento": None,
                "far_estimado": None, "frr_estimado": None, "recomendado_reenrolar": False}

    def __init__(self, log, con_perfil=False, modelo_ok=True, grafo="ejemplo", perfil_v1=False, enrol_v1=False):
        self.clientes, self.estado, self.n, self.tarea, self.turno = set(), dict(ESTADO_INICIAL), 0, None, None
        self.grabando_desde, self.sesion, self.log = None, secrets.token_hex(6), log
        # v1.1: perfil de voz y enrolamiento (umbrales de duración ajustables para la autoprueba)
        self.modelo_ok, self.enr, self.n_enr, self.n_voz = modelo_ok, None, 0, 0
        self.t_vacio, self.t_sin_voz, self.t_corta, self.t_largo = 0.6, 0.4, 1.0, 2.0
        self.enrol_v1 = enrol_v1
        self.nodos, self.aristas = grafo_inicial(grafo)
        self.t_agente = 1.0   # escala de los tiempos del agente (la autoprueba la acorta)
        if perfil_v1:   # perfil del método anterior: sin calibración, el backend v1.3 recomienda reenrolar
            self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6}
            if not enrol_v1:
                self.perfil.update(version_enrolamiento=1, far_estimado=None, frr_estimado=None, recomendado_reenrolar=True)
        elif con_perfil:
            self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6} if enrol_v1 else self.perfil_v2()
        else:
            self.perfil = self.perfil_vacio()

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
        i, total = e["indice"], e["total"]
        fase = "frase" if i <= 5 else "parrafo" if i <= 7 else "libre"
        base = {"sesion_id": e["sesion"], "indice": i, "total": total}
        if not self.enrol_v1:
            base["fase"] = fase
        largo = fase != "frase"
        # ventanas de 3 s con salto de 1,5 s (en escala de pruebas: 1 s de grabación ≈ 7,5 s de voz)
        seg = 1 if not largo else max(0, int((dur * 7.5 - 3) / 1.5) + 1)
        if dur < self.t_sin_voz:
            fr = dict(base, ok=False, calidad=0.05, motivo="sin_voz")
        elif dur < (self.t_largo if largo else self.t_corta):
            fr = dict(base, ok=False, calidad=0.31, motivo="muy_corta")
        elif i == 4 and not e["fallo4"]:
            e["fallo4"] = True
            fr = dict(base, ok=False, calidad=0.58, motivo="inconsistente")
        else:
            fr = dict(base, ok=True, calidad=round(min(0.98, 0.72 + 0.03 * i), 2))
        if not self.enrol_v1:
            fr["segmentos"] = seg if fr.get("motivo") != "sin_voz" else 0
        evs = [("enrolamiento.frase", fr)]
        if fr["ok"]:
            e["indice"] += 1
            if i == total:
                self.enr = None
                if self.enrol_v1:
                    self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6}
                    evs.append(("enrolamiento.fin", {"sesion_id": e["sesion"], "ok": True, "umbral": 0.6}))
                else:
                    self.perfil = self.perfil_v2()
                    evs.append(("enrolamiento.fin", dict({"sesion_id": e["sesion"], "ok": True, "umbral": 0.52}, **self.CALIBRACION)))
        self.log(f"enrolamiento paso {i} {fase} ({dur:.1f} s) -> {'ok' if fr['ok'] else fr['motivo']}")
        self.set_estado("pensando", "enrolamiento")
        self.tarea = asyncio.ensure_future(self.luego(0.8 if largo else 0.35, *evs, ("estado.cambio", {"estado": "inactivo", "motivo": "enrolamiento"})))
        return True, {"grabando": False}

    def hablante(self, tid, ok, sim, umbral, confianza):
        d = {"turno_id": tid, "verificado": ok, "similitud": sim, "umbral": umbral}
        if not self.enrol_v1:
            d["confianza"] = confianza
        return d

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

    async def responder(self, tid, oraciones, completo=None, via="conversar", agente=(), espera=None, nuevo=None):
        """agente: [(segundos, datos de turno.agente)]; espera: frase hablada mientras trabaja; nuevo: dato a recordar."""
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": via})
            idx = 0
            if agente:
                if espera:
                    self.pub("turno.oracion", {"turno_id": tid, "idx": 0, "texto": espera})
                    idx = 1
                self.pub("turno.agente", {"turno_id": tid, "fase": "inicio"})
                for seg, d in agente:
                    await asyncio.sleep(seg * self.t_agente)
                    self.pub("turno.agente", dict(d, turno_id=tid, fase="herramienta"))
                await asyncio.sleep(1.0 * self.t_agente)
                if nuevo:
                    k = len(self.nodos)
                    self.nodos.append({"id": f"u-n{k}", "tipo": "dato", "etiqueta": nuevo[:40], "detalle": nuevo})
                    self.aristas.append({"de": "yo", "a": f"u-n{k}", "tipo": "sabe"})
                    self.pub("memoria.cambio", {})
                self.pub("turno.agente", {"turno_id": tid, "fase": "fin"})
            else:
                await asyncio.sleep(0.6)
            self.set_estado("hablando")
            for i, o in enumerate(oraciones):
                self.pub("turno.oracion", {"turno_id": tid, "idx": idx + i, "texto": o})
                await self.envelope(tid, idx + i, 0.5 + 0.03 * len(o))
            hablado = " ".join(([espera] if agente and espera else []) + list(oraciones))
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": completo or " ".join(oraciones), "hablado": hablado})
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

    def router(self, tid, texto):
        """Router falso (v1.2): devuelve la corrutina que responde según la vía."""
        low = texto.lower()
        if low.startswith("recuerda que"):
            dato = texto[12:].strip().rstrip(".") or "algo"
            self.log(f"router {tid}: recordar")
            return self.responder(tid, ["Listo, lo recordaré."], via="recordar",
                                  agente=[(0.4, {"herramienta": "memory", "detalle": "guardando un dato nuevo"})], nuevo=dato)
        if "busca" in low or "web" in low:
            self.log(f"router {tid}: buscar_web")
            return self.responder(tid, ["Encontré tres resultados relevantes.", "Te dejo el resumen en pantalla."], via="buscar_web",
                                  espera="Un momento, lo busco.",
                                  agente=[(0.5, {"herramienta": "web", "detalle": "buscando: " + texto[:60]}),
                                          (1.5, {"herramienta": "web", "detalle": "leyendo 3 resultados"}),
                                          (1.0, {"herramienta": "session_search"})],
                                  completo="Esto es lo que encontré:\n\n1. **Fuente uno** — resumen breve de la primera página.\n"
                                           "2. **Fuente dos** — datos complementarios: https://ejemplo.org/articulo\n"
                                           "3. **Fuente tres** — una opinión distinta.\n\n> Resultado del bus falso: no se consultó la web de verdad.")
        if "código" in low or "codigo" in low or "script" in low:
            self.log(f"router {tid}: conversar (código)")
            return self.responder(tid, ["Te escribí una función en Python que cuenta palabras.", "La tienes completa en pantalla."],
                                  completo=RESPUESTA_CODIGO)
        corto = texto if len(texto) <= 80 else texto[:80] + "…"
        return self.responder(tid, [f"Has dicho: «{corto}».", "Te respondo desde el bus de pruebas.", "Fin de la respuesta de eco."])

    def cmd(self, nombre, d):
        """Devuelve (ok, datos) o (False, (codigo, mensaje))."""
        if nombre == "ping":
            return True, {}
        if nombre == "memoria.grafo":
            return True, {"nodos": self.nodos, "aristas": self.aristas, "actualizado": round(time.time(), 3)}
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
            self.perfil = self.perfil_vacio()
            return True, {"borrado": borrado}
        if nombre == "enrolamiento.iniciar":
            if not self.modelo_ok:
                return False, ("invalido", "modelo de voz no disponible")
            if self.ocupado() or self.grabando_desde is not None:
                return False, ("ocupado", "hay un turno en curso")
            self.n_enr += 1
            total = 5 if self.enrol_v1 else 8
            self.enr = {"sesion": f"enr-{self.n_enr}", "indice": 1, "fallo4": False, "total": total}
            self.log(f"enrolamiento.iniciar {self.enr['sesion']} ({'v1' if self.enrol_v1 else 'v2'})")
            if self.enrol_v1:
                return True, {"sesion_id": self.enr["sesion"], "total": 5, "frases": self.FRASES}
            return True, {"sesion_id": self.enr["sesion"], "total": 8, "pasos": self.pasos()}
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
            self.tarea = asyncio.ensure_future(self.router(tid, texto))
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
                self.pub("turno.hablante", self.hablante(tid, False, 0.23, u, 0.01))
                self.pub("turno.fin", {"turno_id": tid, "resultado": "rechazado", "motivo": "voz_no_reconocida"})
                self.set_estado("inactivo")
            else:
                if verifica:
                    self.pub("turno.hablante", self.hablante(tid, True, 0.82, self.perfil["umbral"], 0.996))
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
    j.t_vacio, j.t_sin_voz, j.t_corta, j.t_largo = 0.15, 0.05, 0.15, 0.3   # autoprueba rápida: sin esperas de segundos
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
    h = await cmd("hola", {"cliente": "autoprueba", "version": "0", "v_soportadas": [1], "suscribir": ["estado.*", "tts.*", "turno.*", "enrolamiento.*", "memoria.*"]})
    assert h["tipo"] == "resp" and len(h["datos"]["sesion"]) == 12, h
    assert (await cmd("texto.enviar", {"texto": "   "}))["datos"]["codigo"] == "invalido"
    t = await cmd("texto.enviar", {"texto": "hola"})
    tid = t["datos"]["turno_id"]
    assert (await cmd("texto.enviar", {"texto": "otra"}))["datos"]["codigo"] == "ocupado"
    await hasta("turno.transcripcion", lambda d: d["texto"] == "hola" and d["turno_id"] == tid)
    await hasta("turno.intencion", lambda d: d["turno_id"] == tid and d["via"] == "conversar")
    await hasta("turno.oracion", lambda d: d["idx"] == 2)
    await hasta("tts.envelope")
    await hasta("turno.respuesta", lambda d: d["turno_id"] == tid and d["texto_completo"].startswith("Has dicho"))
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

    # v1.2 — cerebro: grafo, recordar (memoria.cambio + nodo nuevo), búsqueda web con progreso y código
    j.t_agente = 0.05
    g = (await cmd("memoria.grafo"))["datos"]
    assert len(g["nodos"]) == 8 and g["nodos"][0]["tipo"] == "yo" and g["actualizado"] > 0, g
    ids = {n["id"] for n in g["nodos"]}
    assert all(a["de"] in ids and a["a"] in ids for a in g["aristas"])
    t = (await cmd("texto.enviar", {"texto": "Recuerda que mi color favorito es el azul."}))["datos"]["turno_id"]
    await hasta("turno.intencion", lambda d: d["turno_id"] == t and d["via"] == "recordar")
    await hasta("turno.agente", lambda d: d["fase"] == "herramienta" and d["herramienta"] == "memory")
    await hasta("memoria.cambio")
    await hasta("turno.agente", lambda d: d["fase"] == "fin")
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    g = (await cmd("memoria.grafo"))["datos"]
    assert len(g["nodos"]) == 9 and g["nodos"][-1]["detalle"] == "mi color favorito es el azul", g["nodos"][-1]
    t = (await cmd("texto.enviar", {"texto": "busca en la web el clima de Lima"}))["datos"]["turno_id"]
    await hasta("turno.intencion", lambda d: d["via"] == "buscar_web")
    await hasta("turno.oracion", lambda d: d["turno_id"] == t and d["idx"] == 0 and d["texto"] == "Un momento, lo busco.")
    await hasta("turno.agente", lambda d: d["fase"] == "inicio")
    await hasta("turno.agente", lambda d: d.get("herramienta") == "web")
    await hasta("turno.agente", lambda d: d["fase"] == "fin")
    rr = (await hasta("turno.respuesta", lambda d: d["turno_id"] == t))["datos"]
    assert rr["hablado"].startswith("Un momento") and "1. **Fuente uno**" in rr["texto_completo"], rr
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
    t = (await cmd("texto.enviar", {"texto": "escríbeme código para contar palabras"}))["datos"]["turno_id"]
    rr = (await hasta("turno.respuesta", lambda d: d["turno_id"] == t))["datos"]
    assert "```python" in rr["texto_completo"] and "```" not in rr["hablado"], rr
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
    await asyncio.sleep(0.05)
    for tipo, n in (("vacio", 1), ("grande", 60)):
        nodos, aristas = grafo_inicial(tipo)
        ids = {x["id"] for x in nodos}
        assert len(nodos) == n and len(ids) == n and all(a["de"] in ids and a["a"] in ids for a in aristas), tipo

    # v1.1 — voz del usuario
    eventos.clear()
    p0 = (await cmd("perfil.estado"))["datos"]
    assert (p0["existe"], p0["far_estimado"], p0["recomendado_reenrolar"], p0["modelo_ok"]) == (False, None, False, True), p0
    assert (await cmd("perfil.activar", {"activo": True}))["datos"]["codigo"] == "invalido"
    e = (await cmd("enrolamiento.iniciar"))["datos"]
    assert e["total"] == 8 and [x["fase"] for x in e["pasos"]] == ["frase"] * 5 + ["parrafo"] * 2 + ["libre"], e
    assert [x["indice"] for x in e["pasos"]] == list(range(1, 9)) and all(x["texto"] and x["min_voz_s"] > 0 for x in e["pasos"])
    ses = e["sesion_id"]
    assert (await cmd("texto.enviar", {"texto": "hola"}))["datos"]["codigo"] == "ocupado"

    async def frase(seg):
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
        await asyncio.sleep(seg)
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is False
        f = (await hasta("enrolamiento.frase"))["datos"]
        assert f["sesion_id"] == ses and f["total"] == 8 and "fase" in f and "segmentos" in f, f
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
        return f["indice"], f["ok"], f.get("motivo")

    assert await frase(0) == (1, False, "sin_voz")
    assert await frase(0.08) == (1, False, "muy_corta")
    res = [await frase(0.2) for _ in range(6)]
    assert res == [(1, True, None), (2, True, None), (3, True, None), (4, False, "inconsistente"), (4, True, None), (5, True, None)], res
    assert await frase(0.2) == (6, False, "muy_corta"), "un párrafo necesita más voz que una frase"
    res = [await frase(0.35) for _ in range(3)]
    assert res == [(6, True, None), (7, True, None), (8, True, None)], res
    fin = (await hasta("enrolamiento.fin"))["datos"]
    assert fin == {"sesion_id": ses, "ok": True, "umbral": 0.52, "far_estimado": 0.004, "frr_estimado": 0.031, "impostores": 99}, fin
    p = (await cmd("perfil.estado"))["datos"]
    assert p["existe"] and p["activo"] and p["version_enrolamiento"] == 2 and p["far_estimado"] == 0.004 and not p["recomendado_reenrolar"], p
    assert not any(m["nombre"].startswith("turno.") for m in eventos), "el enrolamiento no debe abrir turnos"
    # verificación: 1.er turno de voz verificado (hablante antes de la transcripción), 2.º rechazado sin transcripción
    for esperado in (True, False):
        await cmd("escucha.ptt")
        await asyncio.sleep(0.2)
        await cmd("escucha.ptt")
        hb = (await hasta("turno.hablante"))["datos"]
        assert hb["verificado"] is esperado and hb["umbral"] == 0.52 and 0 <= hb["confianza"] <= 1, hb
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
    # compatibilidad: backend v1.1 (frases, sin calibración) y perfil antiguo con aviso de reenrolar
    for opciones, esperado in (({"enrol_v1": True}, "v1"), ({"perfil_v1": True}, "reenrolar")):
        listo = asyncio.get_running_loop().create_future()
        ruta2 = ruta + "." + esperado
        srv = asyncio.ensure_future(servir(ruta2, lambda m: None, listo, **opciones))
        await listo
        r, w = await asyncio.open_unix_connection(ruta2)
        await cmd("hola", {"cliente": "autoprueba", "version": "0", "v_soportadas": [1], "suscribir": ["enrolamiento.*"]})
        if esperado == "v1":
            e = (await cmd("enrolamiento.iniciar"))["datos"]
            assert e["total"] == 5 and len(e["frases"]) == 5 and "pasos" not in e, e
            assert "far_estimado" not in (await cmd("perfil.estado"))["datos"]
        else:
            p = (await cmd("perfil.estado"))["datos"]
            assert p["existe"] and p["version_enrolamiento"] == 1 and p["recomendado_reenrolar"] is True and p["far_estimado"] is None, p
        w.close()
        srv.cancel()
    print("bus_falso: autoprueba OK")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sock", default=None, help="ruta del socket (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock)")
    ap.add_argument("--probar", action="store_true", help="autoprueba del servidor y salir")
    ap.add_argument("--con-perfil", action="store_true", help="arranca con un perfil de voz guardado y activo")
    ap.add_argument("--perfil-v1", action="store_true", help="arranca con un perfil antiguo de 5 frases (recomendado_reenrolar)")
    ap.add_argument("--enrol-v1", action="store_true", help="imita un backend v1.1: frases en vez de pasos, sin calibración")
    ap.add_argument("--sin-modelo", action="store_true", help="perfil.estado con modelo_ok:false (reconocimiento no disponible)")
    ap.add_argument("--grafo", choices=["vacio", "ejemplo", "grande"], default="ejemplo", help="memoria.grafo inicial (solo «yo», 8 o 60 nodos)")
    a = ap.parse_args()
    ruta = a.sock or ruta_por_defecto()
    log = lambda m: print(f"[bus_falso] {m}", file=sys.stderr, flush=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # para que se borre el socket al terminar
    try:
        asyncio.run(probar(ruta + ".probar") if a.probar else servir(ruta, log, con_perfil=a.con_perfil, modelo_ok=not a.sin_modelo, grafo=a.grafo,
                                                                          perfil_v1=a.perfil_v1, enrol_v1=a.enrol_v1))
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        if not a.probar and os.path.exists(ruta) and os.path.basename(ruta) != "bus-v1.sock":
            os.unlink(ruta)


if __name__ == "__main__":
    main()
