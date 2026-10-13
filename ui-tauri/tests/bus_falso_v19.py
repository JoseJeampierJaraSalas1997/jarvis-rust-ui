"""v1.9 del bus FALSO (contrato app-v1 §v1.9): artefactos, atención inmediata, preguntas, sistema y estudio de carpetas.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). Nada toca el sistema de verdad: no cambia el volumen
ni el brillo, no lee carpetas ni escribe artefactos (las rutas son de ejemplo y el contenido vive en memoria).

· «hazme/crea/genera … página|documento|tabla|diagrama» → vía crear_artefacto: turno.agente (crear_artefacto), artefacto.listo
  y «Te dejé el artefacto en pantalla.». «documento largo» → ~300 KB (prueba de líneas > 64 KiB). La página de ejemplo intenta
  salir a la red (fetch, imagen, formulario, WebSocket y navegación a 127.0.0.1:59999) y se informa a sí misma de lo que quedó bloqueado.
  artefacto.listar / artefacto.leer {artefacto_id}. Al acabar bien una delegación también se publica artefacto.listo
  (origen delegacion). --con-artefactos arranca con 3 artefactos (uno de Claude Code).
· Cada solicitud que necesita al usuario publica además atencion.requerida {tipo, ref_id, titulo}.
· «organiza …» → turno.pregunta simple (3 opciones); «exporta …»/«formatos» → múltiple (4); «recordatorio» → solo campo libre.
  pregunta.responder {pregunta_id, respuesta} (desconocida, ya respondida o > 5 min → invalido) y Jarvis sigue con la tarea; el
  siguiente texto.enviar con una pregunta pendiente se toma como respuesta.
· «qué equipo/batería/disco/sistema» → info_sistema (tabla). «volumen/brillo/tema oscuro/luz nocturna/no molestar/silencia» →
  cambiar_ajuste: sistema.cambio.solicitud → sistema.cambio.responder → sistema.cambio.fin (la luz nocturna falla con
  no_disponible). «cambia la contraseña / el wifi» → fuera de la lista blanca: lo dice con honestidad.
· «estudia mis carpetas» → estudio.solicitud (inventario de ejemplo) → estudio.responder → estudio.progreso por fases
  (pausado mientras hay un turno o una reunión), estudio.fin, memoria.cambio con nodos proyecto/tema/persona/documento.
  estudio.estado / pausar / reanudar / cancelar. --escala-estudio F (1 = ~60 s). «qué sabes de mis proyectos» → consultar_conocimiento.
"""
import asyncio, re, secrets, time

DIR_ART = "~/Documentos/Jarvis/Artefactos"

PAGINA_HTML = """<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><title>Panel de ventas</title>
<style>
 body{margin:0;font-family:system-ui,sans-serif;background:linear-gradient(135deg,#0b1730,#14284d);color:#eaf2ff}
 header{padding:22px 28px;border-bottom:1px solid #2b4a7a} h1{margin:0;font-size:26px} p.s{margin:4px 0 0;color:#9fb6d9}
 main{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding:22px 28px}
 .k{background:#0e2140;border:1px solid #2b4a7a;border-radius:12px;padding:16px} .k b{display:block;font-size:30px;color:#7fe0ff}
 .k span{color:#9fb6d9;font-size:13px} #barras{grid-column:1/4;display:flex;align-items:flex-end;gap:10px;height:170px;padding:16px;background:#0e2140;border-radius:12px;border:1px solid #2b4a7a}
 #barras i{flex:1;background:linear-gradient(#7fe0ff,#3a7bd5);border-radius:6px 6px 0 0;transition:height .6s}
 #red{grid-column:1/4;font:13px ui-monospace,monospace;background:#081428;border:1px dashed #3a7bd5;border-radius:10px;padding:12px 14px;white-space:pre-wrap}
 button{background:#7fe0ff;border:0;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer}
</style></head>
<body><header><h1>Panel de ventas · octubre</h1><p class="s">Generado por Jarvis (bus de pruebas) · todo inline, sin recursos externos</p></header>
<main><div class="k"><b>S/ 48 210</b><span>Ventas del mes</span></div><div class="k"><b>312</b><span>Pedidos</span></div>
<div class="k"><b>+12 %</b><span>vs. septiembre</span></div><div id="barras"></div>
<div id="red">Comprobando el aislamiento…</div><div><button id="otra">Recalcular</button></div></main>
<img src="http://127.0.0.1:59999/pixel.png" alt="" style="display:none" onerror="window.__img='bloqueada'">
<form id="f" action="http://127.0.0.1:59999/enviar" method="post"><input type="hidden" name="x" value="1"></form>
<script>
 const B=document.getElementById('barras');function pinta(){B.innerHTML='';for(let i=0;i<12;i++){const e=document.createElement('i');e.style.height=(25+Math.random()*75)+'%';B.appendChild(e)}}
 pinta();document.getElementById('otra').onclick=pinta;
 const L=[];const out=()=>document.getElementById('red').textContent=L.join('\\n');
 L.push('Tauri visible desde el artefacto: '+(typeof window.__TAURI__!=='undefined'||typeof window.__TAURI_INTERNALS__!=='undefined'?'SÍ (MAL)':'no (bien)'));
 try{L.push('Acceso a la app (parent): '+(window.parent.document?'SÍ (MAL)':'no'))}catch(e){L.push('Acceso a la app (parent): no (bien)')}
 try{localStorage.setItem('x','1');L.push('localStorage: disponible (MAL)')}catch(e){L.push('localStorage: bloqueado (bien)')}
 fetch('http://127.0.0.1:59999/datos').then(()=>{L.push('fetch a la red: PERMITIDO (MAL)');out()}).catch(()=>{L.push('fetch a la red: bloqueado (bien)');out()});
 try{new WebSocket('ws://127.0.0.1:59999/');L.push('WebSocket: creado (la CSP lo corta al conectar)')}catch(e){L.push('WebSocket: bloqueado (bien)')}
 try{document.getElementById('f').submit();L.push('formulario: enviado (la CSP form-action lo corta)')}catch(e){L.push('formulario: bloqueado (bien)')}
 setTimeout(()=>{L.push('imagen externa: '+(window.__img||'sin cargar (bien)'));try{location.href='http://127.0.0.1:59999/fuera'}catch(e){};setTimeout(()=>{L.push('navegación fuera: '+(location.protocol==='about:'||location.href==='about:srcdoc'?'bloqueada (bien)':'PERMITIDA (MAL) '+location.href));out()},700);out()},400);
 out();
</script></body></html>"""

DIAGRAMA_HTML = """<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff;font-family:system-ui;color:#1d2a44}
h1{font-size:20px;margin:18px 24px 4px}p{margin:0 24px;color:#4a5875}svg{display:block;margin:10px auto}</style></head><body>
<h1>Flujo de una petición a Jarvis</h1><p>Del micrófono a la respuesta (diagrama SVG inline).</p>
<svg width="760" height="250" viewBox="0 0 760 250"><defs><marker id="m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#3a7bd5"/></marker></defs>
<g font-size="14" text-anchor="middle"><rect x="20" y="90" width="120" height="56" rx="10" fill="#e8f1ff" stroke="#3a7bd5"/><text x="80" y="123">Micrófono</text>
<rect x="190" y="90" width="120" height="56" rx="10" fill="#e8f1ff" stroke="#3a7bd5"/><text x="250" y="123">STT</text>
<rect x="360" y="90" width="120" height="56" rx="10" fill="#fff4dc" stroke="#d59a1a"/><text x="420" y="123">Router</text>
<rect x="530" y="20" width="200" height="56" rx="10" fill="#efe6ff" stroke="#7d4fd6"/><text x="630" y="53">Artefacto (gemma4)</text>
<rect x="530" y="160" width="200" height="56" rx="10" fill="#e3fbf2" stroke="#1a9d73"/><text x="630" y="193">Respuesta + TTS</text></g>
<g stroke="#3a7bd5" stroke-width="2" fill="none" marker-end="url(#m)"><path d="M140 118H188"/><path d="M310 118H358"/><path d="M480 108L528 60"/><path d="M480 128L528 180"/></g></svg>
</body></html>"""

DOCUMENTO_MD = """# Plan de lanzamiento del módulo de pagos

> Documento generado por Jarvis (bus de pruebas). Markdown seguro: el HTML crudo como <b>esto</b> se ve como texto.

## Objetivo
Lanzar el **22 de octubre** con reembolsos parciales corregidos y el límite diario definido.

## Tareas
- [x] Integración con la pasarela
- [ ] Corregir los dos casos de reembolso parcial (*Carla*)
- [ ] Definir el límite diario con riesgos
- [ ] Ensayo general el lunes a las 10:00

## Riesgos
| Riesgo | Impacto | Mitigación |
|---|---|---|
| Límite diario sin definir | Alto | Escalar hoy a riesgos |
| Reembolsos sin dueño | Medio | Confirmar con Carla |

```bash
# comprobación rápida
pytest tests/pagos -q
```
"""

TABLA_MD = """# Comparativa de portátiles

| Modelo | CPU | RAM | Peso | Precio |
|---|---|---|---|---|
| Ligero 14 | Ryzen 7 7840U | 32 GB | 1,3 kg | S/ 5 299 |
| Pro 16 | Core Ultra 9 | 64 GB | 2,1 kg | S/ 9 899 |
| Básico 15 | Core i5 1335U | 16 GB | 1,7 kg | S/ 2 999 |

**Recomendación:** el *Ligero 14* por equilibrio entre peso y potencia.
"""

ARTEFACTOS_INICIALES = [
    ("20261010-0915-notas-reunion-pagos", "Notas de la reunión de pagos", "documento", "md", "jarvis", DOCUMENTO_MD),
    ("20261011-1840-cli-de-notas", "CLI de notas — README", "documento", "md", "delegacion", "# CLI de notas\n\nHecho por **Claude Code** en una delegación.\n\n```bash\nnotas añadir \"comprar pan\"\n```\n"),
    ("20261012-1205-flujo-jarvis", "Flujo de una petición a Jarvis", "diagrama", "html", "jarvis", DIAGRAMA_HTML),
]

TIPOS_PALABRAS = [("diagrama", "diagrama"), ("tabla", "tabla"), ("comparativa", "tabla"), ("documento", "documento"), ("informe", "documento"),
                  ("plan", "documento"), ("página", "pagina"), ("pagina", "pagina"), ("panel", "pagina"), ("web", "pagina")]

AJUSTES_PALABRAS = [("volumen del micr", "volumen_entrada"), ("micrófono", "volumen_entrada"), ("volumen", "volumen_salida"), ("silencia", "silenciar"),
                    ("brillo", "brillo"), ("tema oscuro", "tema"), ("modo oscuro", "tema"), ("tema claro", "tema"), ("luz nocturna", "luz_nocturna"),
                    ("no molestar", "no_molestar")]
AJUSTES_INICIALES = {"volumen_salida": 40, "volumen_entrada": 70, "silenciar": False, "brillo": 80, "tema": "claro", "luz_nocturna": False, "no_molestar": False}

INFO_SISTEMA = """Esto es lo que veo de tu equipo (bus de pruebas):

| | |
|---|---|
| Equipo | Escritorio · Ubuntu 26.04 · kernel 7.0 · GNOME 50 |
| Pantallas | 2 (2560×1440 principal) |
| Audio | Salida: auriculares USB (40 %) · Entrada: micrófono USB (70 %) |
| Red | Conectado por cable |
| Disco | `~` 312 GB libres de 1 TB · `/` 61 GB libres de 120 GB |
| CPU / RAM / GPU | 7 % · 11,2 de 32 GB · RTX 4070 al 3 % |
| No molestar | desactivado |

Hoy es lunes 13 de octubre de 2026, 15:42 (America/Lima)."""

FASES_ESTUDIO = [("inventario", 0.10), ("extraccion", 0.40), ("proyectos", 0.10), ("resumen", 0.25), ("entidades", 0.10), ("indice", 0.05)]
RUTAS_ESTUDIO = ["Proyectos/jarvis-personal/README.md", "Proyectos/jarvis-personal/pyproject.toml", "Documentos/Contratos/alquiler-2026.pdf",
                 "Documentos/Notas/ideas.md", "Proyectos/pagos/docs/arquitectura.md", "Proyectos/pagos/package.json",
                 "Documentos/Universidad/tesis/capitulo-3.docx", "Proyectos/notas-cli/README.md", "Documentos/Finanzas/presupuesto-2026.odt"]
NODOS_ESTUDIO = [("proy-pagos", "proyecto", "pagos", "Proyecto en ~/Proyectos/pagos (Node + Postgres)."),
                 ("tema-pagos", "tema", "Pasarela de pagos", "Aparece en 14 documentos de 2 proyectos."),
                 ("tema-tesis", "tema", "Tesis de maestría", "Capítulos en ~/Documentos/Universidad/tesis."),
                 ("tema-finanzas", "tema", "Finanzas personales", "Presupuestos y facturas de 2025–2026."),
                 ("per-carla", "persona", "Carla", "Mencionada en las notas de pagos (reembolsos)."),
                 ("per-rosa", "persona", "Tía Rosa", "Aparece en las notas familiares."),
                 ("doc-alquiler", "documento", "alquiler-2026.pdf", "Contrato de alquiler · ~/Documentos/Contratos."),
                 ("doc-arq", "documento", "arquitectura.md", "Arquitectura del módulo de pagos.")]


# v1.10: inventario por carpetas de primer nivel de ~ (suman los 12 840 archivos; marcadas las de documentos y proyectos)
CARPETAS_ESTUDIO = [
    {"ruta": "Documentos", "n_archivos": 2310, "bytes": 412_000_000, "n_proyectos": 0, "proyectos": [], "seleccionada": True},
    {"ruta": "Proyectos", "n_archivos": 3120, "bytes": 88_400_000, "n_proyectos": 17,
     "proyectos": ["pagos", "jarvis-personal", "notas-cli", "tienda-api", "blog", "sdk-pagos", "scripts", "portafolio"], "seleccionada": True},
    {"ruta": "Universidad", "n_archivos": 1480, "bytes": 96_000_000, "n_proyectos": 3, "proyectos": ["tesis", "simulador-colas", "compiladores"], "seleccionada": True},
    {"ruta": "Escritorio", "n_archivos": 214, "bytes": 15_300_000, "n_proyectos": 0, "proyectos": [], "seleccionada": True, "solo_raiz": True},
    {"ruta": "Descargas", "n_archivos": 4310, "bytes": 2_930_000_000, "n_proyectos": 2, "proyectos": ["demo-react", "plantilla-latex"], "seleccionada": False, "motivo": "descargas"},
    {"ruta": "wt-estudio", "n_archivos": 420, "bytes": 9_800_000, "n_proyectos": 1, "proyectos": ["jarvis-personal (worktree)"], "seleccionada": False, "motivo": "worktrees"},
    {"ruta": "Respaldos", "n_archivos": 986, "bytes": 1_240_000_000, "n_proyectos": 0, "proyectos": [], "seleccionada": False, "motivo": "respaldo"},
]
# motivos con los nombres del backend real (jarvis/estudio.py): sin rutas, n >= 1
EXCLUIDAS_ESTUDIO = [{"motivo": "sensibles", "n": 214}, {"motivo": "ocultas", "n": 18430}, {"motivo": "dependencias_y_caches", "n": 96210},
                     {"motivo": "no_estudiables", "n": 15331}, {"motivo": "vacios_o_grandes", "n": 87}, {"motivo": "codigo_de_proyecto", "n": 51234},
                     {"motivo": "worktrees_duplicados", "n": 4}]


def slug(t):
    s = re.sub(r"[^a-z0-9]+", "-", t.lower().translate(str.maketrans("áéíóúñü", "aeiounu"))).strip("-")
    return s[:40] or "artefacto"


class V19:
    """Estado y comandos v1.9 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v19(self, con_artefactos=False, escala_estudio=1.0):
        self.artefactos, self.contenidos, self.n_art = [], {}, 0
        self.pregunta_pend, self.n_preg = None, 0
        self.ajustes, self.sis_pend, self.n_sis = dict(AJUSTES_INICIALES), None, 0
        self.est_pend, self.est, self.est_tarea, self.n_est, self.escala_estudio = None, None, None, 0, escala_estudio
        self.est_pausa_usuario, self.ultimo_fin_est = False, None
        if con_artefactos:
            for k, (aid, tit, tipo, fmt, orig, cont) in enumerate(ARTEFACTOS_INICIALES):
                self.registrar_artefacto(tit, tipo, fmt, orig, cont, aid=aid, ts=time.time() - 86400 * (3 - k))

    # ---------- atención ----------
    def atencion(self, tipo, ref, titulo):
        self.pub("atencion.requerida", {"tipo": tipo, "ref_id": ref, "titulo": titulo})

    # ---------- artefactos ----------
    def registrar_artefacto(self, titulo, tipo, formato, origen, contenido, aid=None, ts=None):
        self.n_art += 1
        aid = aid or time.strftime("%Y%m%d-%H%M") + f"-{slug(titulo)}" + (f"-{self.n_art}" if any(a["artefacto_id"].endswith(slug(titulo)) for a in self.artefactos) else "")
        a = {"artefacto_id": aid, "titulo": titulo, "tipo": tipo, "formato": formato, "origen": origen,
             "ruta": f"{DIR_ART}/{aid}/index.{'html' if formato == 'html' else 'md'}", "bytes": len(contenido.encode()),
             "creado_ts": round(ts or time.time(), 3)}
        self.artefactos.append(a)
        self.contenidos[aid] = contenido
        return a

    def artefacto_de(self, texto):
        low = texto.lower()
        tipo = next((t for k, t in TIPOS_PALABRAS if k in low), "pagina")
        if tipo == "pagina":
            return "Panel de ventas de octubre", tipo, "html", PAGINA_HTML
        if tipo == "diagrama":
            return "Flujo de una petición a Jarvis", tipo, "html", DIAGRAMA_HTML
        if tipo == "tabla":
            return "Comparativa de portátiles", tipo, "md", TABLA_MD
        if "largo" in low:
            cuerpo = "\n".join(f"## Sección {i}\n\n" + ("Texto de relleno para probar un artefacto grande. " * 40) for i in range(1, 121))
            return "Informe largo de pruebas", "documento", "md", "# Informe largo de pruebas\n\n" + cuerpo
        return "Plan de lanzamiento del módulo de pagos", "documento", "md", DOCUMENTO_MD

    async def crear_artefacto(self, tid, texto):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "crear_artefacto"})
            self.pub("turno.agente", {"turno_id": tid, "fase": "inicio"})
            self.pub("turno.agente", {"turno_id": tid, "fase": "herramienta", "herramienta": "crear_artefacto", "detalle": "running"})
            await asyncio.sleep(1.2 * self.t_agente)
            tit, tipo, fmt, cont = self.artefacto_de(texto)
            a = self.registrar_artefacto(tit, tipo, fmt, "jarvis", cont)
            self.pub("turno.agente", {"turno_id": tid, "fase": "herramienta", "herramienta": "crear_artefacto", "detalle": "completed"})
            self.pub("turno.agente", {"turno_id": tid, "fase": "fin"})
            self.pub("artefacto.listo", dict(a))
            self.log(f"artefacto.listo {a['artefacto_id']} ({a['bytes']} B)")
            await self.decir(tid, "Te dejé el artefacto en pantalla.")
        except asyncio.CancelledError:
            pass

    async def decir(self, tid, frase, completo=None):
        silencio = self.reu is not None
        if not silencio:
            self.set_estado("hablando")
        self.pub("turno.oracion", dict({"turno_id": tid, "idx": 0, "texto": frase}, **({"hablada": False} if silencio else {})))
        if not silencio:
            await self.envelope(tid, 0, 1.6)
        self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": completo or frase, "hablado": "" if silencio else frase})
        self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
        self.set_estado("inactivo")

    def artefacto_delegacion(self, titulo):
        a = self.registrar_artefacto(f"{titulo} — página", "pagina", "html", "delegacion",
                                     "<!doctype html><title>Demo</title><body style='font-family:system-ui;padding:30px'><h1>Hecho por Claude Code</h1>"
                                     "<p>Página de la delegación (dist/index.html).</p><button onclick=\"this.textContent='¡Funciona!'\">Probar</button></body>")
        self.pub("artefacto.listo", dict(a))

    # ---------- preguntas ----------
    async def preguntar(self, tid, texto):
        try:
            low = texto.lower()
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "preguntar"})
            await asyncio.sleep(0.5)
            self.n_preg += 1
            pid = f"p-{self.n_preg}"
            if "exporta" in low or "formatos" in low:
                p = {"pregunta": "¿En qué formatos te exporto el informe?", "opciones": ["PDF", "Word (.docx)", "Markdown", "HTML"], "multiple": True}
            elif "recordatorio" in low:
                p = {"pregunta": "¿A qué hora quieres el recordatorio?", "opciones": [], "multiple": False}
            else:
                p = {"pregunta": "¿Cómo quieres que organice tus descargas?", "opciones": ["Por tipo de archivo", "Por fecha", "Por proyecto"], "multiple": False}
            self.pregunta_pend = dict(p, pregunta_id=pid, turno_id=tid, t0=time.time(), tarea=texto)
            self.pub("turno.pregunta", {"turno_id": tid, "pregunta_id": pid, "pregunta": p["pregunta"], "opciones": p["opciones"], "multiple": p["multiple"], "libre": True})
            self.atencion("turno.pregunta", pid, p["pregunta"])
            self.log(f"turno.pregunta {pid} ({len(p['opciones'])} opciones, multiple={p['multiple']})")
            await self.decir(tid, p["pregunta"])
        except asyncio.CancelledError:
            pass

    def cmd_pregunta(self, d):
        p = self.pregunta_pend
        r = d.get("respuesta")
        ok_r = (isinstance(r, str) and r.strip()) or (isinstance(r, list) and r and all(isinstance(x, str) and x.strip() for x in r))
        if not d.get("pregunta_id") or not ok_r:
            return False, ("invalido", "faltan pregunta_id o respuesta")
        if not p or p["pregunta_id"] != d["pregunta_id"] or time.time() - p["t0"] > 300:
            return False, ("invalido", "pregunta desconocida, ya respondida o caducada")
        if self.ocupado():
            return False, ("ocupado", "hay un turno en curso")
        self.pregunta_pend = None
        texto = r if isinstance(r, str) else " y ".join(r)
        self.log(f"pregunta.responder {p['pregunta_id']}: {texto!r}")
        if p.get("al_responder"):   # v1.10: la pregunta es de un flujo (parámetro o «¿sigo?»): sigue el flujo, sin turno nuevo
            p["al_responder"](texto)
            return True, {}
        tid = self.nuevo_turno()
        self.pub("turno.inicio", {"turno_id": tid, "activacion": "texto"})
        self.tarea = asyncio.ensure_future(self.responder(tid, [f"Perfecto: {texto}.", "Sigo con la tarea."]))
        return True, {}

    # ---------- sistema ----------
    def ajuste_de(self, texto):
        low = texto.lower()
        aj = next((a for k, a in AJUSTES_PALABRAS if k in low), None)
        if not aj:
            return None, None
        m = re.search(r"(\d{1,3})\s*%?", low)
        if aj in ("volumen_salida", "volumen_entrada", "brillo"):
            v = int(m.group(1)) if m else (min(100, self.ajustes[aj] + 20) if any(k in low for k in ("sube", "más", "mas")) else max(0, self.ajustes[aj] - 20))
            return aj, max(0, min(100, v))
        if aj == "tema":
            return aj, "claro" if "claro" in low else "oscuro"
        return aj, not any(k in low for k in ("quita", "desactiva", "apaga"))

    async def pedir_ajuste(self, tid, texto):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "cambiar_ajuste"})
            await asyncio.sleep(0.5)
            aj, v = self.ajuste_de(texto)
            self.n_sis += 1
            caduca = 20.0 if "caduca" in texto.lower() else self.caduca
            s = {"solicitud_id": f"sis-{self.n_sis}", "nonce": secrets.token_urlsafe(24), "ajuste": aj, "valor_actual": self.ajustes[aj],
                 "valor_nuevo": v, "caduca_ts": round(time.time() + caduca, 3)}
            self.sis_pend = s
            self.pub("sistema.cambio.solicitud", dict(s))
            self.atencion("sistema.cambio.solicitud", s["solicitud_id"], f"Cambiar {aj.replace('_', ' ')}")
            self.log(f"sistema.cambio.solicitud {s['solicitud_id']} {aj}: {self.ajustes[aj]} → {v}")
            await self.decir(tid, "Te dejé el cambio en pantalla para que lo confirmes.")
        except asyncio.CancelledError:
            pass

    def cmd_sistema(self, d):
        if not isinstance(d.get("aprobado"), bool) or not d.get("solicitud_id") or not d.get("nonce"):
            return False, ("invalido", "faltan solicitud_id, nonce o aprobado (bool)")
        p = self.sis_pend
        if not p or p["solicitud_id"] != d["solicitud_id"]:
            return False, ("invalido", "solicitud desconocida o ya respondida")
        if not secrets.compare_digest(str(d["nonce"]), p["nonce"]):
            return False, ("invalido", "nonce incorrecto")
        self.sis_pend = None
        if time.time() > p["caduca_ts"]:
            return False, ("invalido", "la solicitud caducó")
        if not d["aprobado"]:
            self.log(f"sistema.cambio.responder {p['solicitud_id']}: cancelada")
            return True, {}
        aj = p["ajuste"]
        if aj == "luz_nocturna":
            fin = {"solicitud_id": p["solicitud_id"], "ajuste": aj, "ok": False, "valor": self.ajustes[aj], "motivo": "no_disponible"}
        else:
            self.ajustes[aj] = p["valor_nuevo"]
            fin = {"solicitud_id": p["solicitud_id"], "ajuste": aj, "ok": True, "valor": p["valor_nuevo"]}
        self.log(f"sistema.cambio.responder {p['solicitud_id']}: {aj} → ok={fin['ok']} (de mentira)")
        asyncio.ensure_future(self.luego(0.4, ("sistema.cambio.fin", fin)))
        return True, {}

    # ---------- estudio ----------
    async def pedir_estudio(self, tid, texto):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "estudiar_carpetas"})
            self.pub("turno.agente", {"turno_id": tid, "fase": "inicio"})
            self.pub("turno.agente", {"turno_id": tid, "fase": "herramienta", "herramienta": "inventario", "detalle": "contando archivos en ~"})
            await asyncio.sleep(0.9 * self.t_agente)
            self.pub("turno.agente", {"turno_id": tid, "fase": "fin"})
            self.n_est += 1
            caduca = 20.0 if "caduca" in texto.lower() else self.caduca
            s = {"solicitud_id": f"s-{secrets.token_hex(5)}", "nonce": secrets.token_urlsafe(24), "n_archivos": 12840, "bytes": 734_003_200,
                 "n_proyectos": 23, "eta_min": 42, "caduca_ts": round(time.time() + caduca, 3)}
            if not getattr(self, "estudio_sin_carpetas", False):   # v1.10: lista de carpetas para elegir (--estudio-sin-carpetas: formato v1.9)
                s["carpetas"] = [dict(c) for c in CARPETAS_ESTUDIO]
                s["excluidas_resumen"] = [dict(x) for x in EXCLUIDAS_ESTUDIO]
                s["preseleccion"] = "defecto"
            self.est_pend = s
            self.pub("estudio.solicitud", dict(s))
            self.atencion("estudio.solicitud", s["solicitud_id"], "Estudiar 12 840 archivos de tus carpetas")
            await self.decir(tid, "Hice el inventario: te dejé en pantalla lo que voy a estudiar para que lo confirmes.")
        except asyncio.CancelledError:
            pass

    def progreso_estudio(self):
        e = self.est
        d = {"fase": e["fase"], "hechos": e["hechos"], "total": e["total"], "pausado": e["pausado"]}
        if e.get("actual") and not e["pausado"]:
            d["actual"] = e["actual"]
        return d

    def pausado_por_turno(self):
        return self.ocupado() or self.grabando_desde is not None or self.reu is not None

    async def estudiar(self):
        e = self.est
        try:
            paso = 0.25 * self.escala_estudio
            for fase, frac in FASES_ESTUDIO:
                total = e.get("n_sel", 12840) if fase in ("inventario", "extraccion", "indice") else 23 if fase in ("proyectos", "resumen") else 48211 // 100
                e.update(fase=fase, total=total, hechos=0)
                n = max(4, int(frac * 240))
                for i in range(1, n + 1):
                    while e["pausado"] or self.pausado_por_turno():
                        if not e["pausado"]:
                            e["pausado"], e["pausa_turno"] = True, True
                            self.pub("estudio.progreso", self.progreso_estudio())
                        if e.get("pausa_turno") and not self.pausado_por_turno() and not self.est_pausa_usuario:
                            e["pausado"], e["pausa_turno"] = False, False
                            self.pub("estudio.progreso", self.progreso_estudio())
                            break
                        await asyncio.sleep(0.2)
                    e["hechos"] = min(total, round(total * i / n))
                    e["actual"] = RUTAS_ESTUDIO[(i + len(fase)) % len(RUTAS_ESTUDIO)]
                    if i % 2 == 0 or i == n:
                        self.pub("estudio.progreso", self.progreso_estudio())
                    await asyncio.sleep(paso)
            self.fin_estudio("ok")
        except asyncio.CancelledError:
            pass

    def fin_estudio(self, motivo):
        e = self.est
        self.est, self.est_tarea = None, None
        cancelado = motivo == "cancelado"
        fin = {"n_archivos": e.get("n_sel", 12840) if not cancelado else e["hechos"], "n_proyectos": 23 if not cancelado else 4,
               "n_fragmentos": 48211 if not cancelado else 3120, "duracion_s": round(time.monotonic() - e["t0"], 1),
               "resultado": "cancelado" if cancelado else "ok"}
        self.ultimo_fin_est = dict(fin)
        self.pub("estudio.fin", fin)
        if not cancelado:
            for nid, tipo, etq, det in NODOS_ESTUDIO:
                if not any(x["id"] == nid for x in self.nodos):
                    self.nodos.append({"id": nid, "tipo": tipo, "etiqueta": etq, "detalle": det})
                    self.aristas.append({"de": "yo", "a": nid, "tipo": "estudio"} if tipo in ("proyecto", "tema") else {"de": "proy-pagos" if nid in ("per-carla", "doc-arq") else "tema-finanzas" if nid == "doc-alquiler" else "tema-tesis", "a": nid, "tipo": "menciona"})
            self.pub("memoria.cambio", {})
        self.log(f"estudio.fin {motivo}")

    def cmd_estudio(self, nombre, d):
        if nombre == "estudio.responder":
            if not isinstance(d.get("aprobado"), bool) or not d.get("solicitud_id") or not d.get("nonce"):
                return False, ("invalido", "faltan solicitud_id, nonce o aprobado (bool)")
            p = self.est_pend
            if not p or p["solicitud_id"] != d["solicitud_id"]:
                return False, ("invalido", "solicitud desconocida o ya respondida")
            if not secrets.compare_digest(str(d["nonce"]), p["nonce"]):
                return False, ("invalido", "nonce incorrecto")
            self.est_pend = None
            if time.time() > p["caduca_ts"]:
                return False, ("invalido", "la solicitud caducó")
            if not d["aprobado"]:
                return True, {"iniciado": False}
            if self.est:
                return False, ("ocupado", "ya hay un estudio en curso")
            total = p["n_archivos"]
            resp = {"iniciado": True, "eta_min": p["eta_min"], "n_archivos": total, "n_proyectos": p["n_proyectos"],
                    "carpetas": [c["ruta"] for c in p.get("carpetas", []) if c["seleccionada"]]}
            if "carpetas" in d:   # v1.10: solo las carpetas elegidas, validadas contra las del inventario
                elegidas, inv = d["carpetas"], {c["ruta"]: c for c in p.get("carpetas", [])}
                if not isinstance(elegidas, list) or not elegidas or not all(isinstance(r, str) and r in inv for r in elegidas) or len(set(elegidas)) != len(elegidas):
                    self.est_pend = p   # no quema la solicitud
                    return False, ("invalido", "carpetas vacías, repetidas o que no están en el inventario")
                total = sum(inv[r]["n_archivos"] for r in elegidas)
                peso = lambda c: c["n_archivos"] + 40 * c["n_proyectos"]
                resp = {"iniciado": True, "eta_min": max(1, round(p["eta_min"] * sum(peso(inv[r]) for r in elegidas) / sum(peso(c) for c in inv.values()))),
                        "n_archivos": total, "n_proyectos": sum(inv[r]["n_proyectos"] for r in elegidas), "carpetas": elegidas}
                self.log(f"estudio.responder {p['solicitud_id']}: {len(elegidas)} carpetas → {total} archivos")
            self.est = {"fase": "inventario", "hechos": 0, "total": total, "n_sel": total, "pausado": False, "t0": time.monotonic()}
            self.est_pausa_usuario = False
            self.est_tarea = asyncio.ensure_future(self.estudiar())
            self.log(f"estudio.responder {p['solicitud_id']}: aprobado → estudiando (de mentira)")
            return True, resp
        if nombre == "estudio.estado":
            if not self.est:
                d = {"activo": False, "pausado": False, "pausa_usuario": self.est_pausa_usuario, "fase": None, "hechos": 0, "total": 0,
                     "conocimiento": self.ultimo_fin_est is not None}
                if self.ultimo_fin_est:
                    d["ultimo_fin"] = dict(self.ultimo_fin_est)
                return True, d
            return True, dict(self.progreso_estudio(), activo=True, pausa_usuario=self.est_pausa_usuario, conocimiento=True)
        if nombre == "estudio.pausar":
            self.est_pausa_usuario = True
            if self.est:
                self.est["pausado"], self.est["pausa_turno"] = True, False
                self.pub("estudio.progreso", self.progreso_estudio())
            return True, {"pausado": True, "activo": self.est is not None}
        if nombre == "estudio.reanudar":
            self.est_pausa_usuario = False
            if self.est:
                self.est["pausado"] = False
                self.pub("estudio.progreso", self.progreso_estudio())
            return True, {"pausado": False, "activo": self.est is not None}
        if nombre == "estudio.cancelar":
            if not self.est:
                return True, {"cancelado": False}
            if self.est_tarea:
                self.est_tarea.cancel()
            asyncio.get_running_loop().call_later(0.3, self.fin_estudio, "cancelado")
            return True, {"cancelado": True}
        return None

    async def atencion_programada(self, seg):
        """--atencion-tras S: S s después del primer cliente, una solicitud de ajuste SIN turno (como si llegara mientras la app
        está minimizada o detrás) para probar que la app se trae al frente y resalta la tarjeta."""
        await asyncio.sleep(seg)
        self.n_sis += 1
        s = {"solicitud_id": f"sis-{self.n_sis}", "nonce": secrets.token_urlsafe(24), "ajuste": "no_molestar", "valor_actual": False,
             "valor_nuevo": True, "caduca_ts": round(time.time() + self.caduca, 3)}
        self.sis_pend = s
        self.pub("sistema.cambio.solicitud", dict(s))
        self.atencion("sistema.cambio.solicitud", s["solicitud_id"], "Activar no molestar")
        self.log(f"atencion.requerida programada {s['solicitud_id']}")

    # ---------- router y comandos ----------
    def router_v19(self, tid, texto):
        low = texto.lower()
        if self.pregunta_pend and time.time() - self.pregunta_pend["t0"] < 300:
            p, self.pregunta_pend = self.pregunta_pend, None
            self.log(f"router {tid}: respuesta a la pregunta {p['pregunta_id']} por texto/voz")
            if p.get("al_responder"):   # v1.10: pregunta de un flujo
                p["al_responder"](texto.strip())
                return self.responder(tid, ["Entendido, sigo con el flujo."])
            return self.responder(tid, [f"Entendido: {texto.strip().rstrip('.')}.", "Sigo con la tarea."])
        if re.search(r"\b(hazme|haz|crea|créame|creame|genera|prepárame|preparame)\b", low) and any(k in low for k, _ in TIPOS_PALABRAS):
            self.log(f"router {tid}: crear_artefacto")
            return self.crear_artefacto(tid, texto)
        if "estudia" in low and ("carpeta" in low or "archivos" in low):
            self.log(f"router {tid}: estudiar_carpetas")
            return self.pedir_estudio(tid, texto)
        if "qué sabes de mis" in low or "que sabes de mis" in low:
            return self.responder(tid, ["Según lo que estudié, tienes 23 proyectos.", "El más activo es pagos."], via="consultar_conocimiento",
                                  completo="Según lo que estudié (`~/.local/share/jarvis/estudio`):\n\n- **pagos** (`~/Proyectos/pagos`): Node + Postgres, pasarela y reembolsos.\n"
                                           "- **jarvis-personal** (`~/Proyectos/jarvis-personal`): asistente de voz.\n- **notas-cli** (`~/Proyectos/notas-cli`).")
        if any(k in low for k in ("organiza", "exporta", "formatos", "recordatorio")):
            self.log(f"router {tid}: preguntar")
            return self.preguntar(tid, texto)
        if any(k in low for k in ("contraseña", "wifi", "instala")):
            return self.responder(tid, ["Eso no puedo cambiarlo.", "Solo puedo tocar el volumen, el brillo, el tema, la luz nocturna y no molestar."], via="cambiar_ajuste")
        aj, _ = self.ajuste_de(texto)
        if aj and not re.search(r"\b(qué|que|cuál|cual|cuánto|cuanto|cómo está|como esta)\b", low):
            self.log(f"router {tid}: cambiar_ajuste {aj}")
            return self.pedir_ajuste(tid, texto)
        if any(k in low for k in ("equipo", "batería", "bateria", "disco", "sistema", "qué hora", "que hora", "fecha")):
            self.log(f"router {tid}: info_sistema")
            return self.responder(tid, ["Tu equipo va bien: 7 % de CPU y 312 GB libres.", "Te dejo el detalle en pantalla."], via="info_sistema", completo=INFO_SISTEMA)
        return None

    def cmd_v19(self, nombre, d):
        if nombre == "artefacto.listar":
            return True, {"artefactos": list(reversed(self.artefactos))}
        if nombre == "artefacto.leer":
            aid = d.get("artefacto_id")
            if not isinstance(aid, str) or aid not in self.contenidos:
                return False, ("invalido", "artefacto desconocido")
            return True, {"contenido": self.contenidos[aid]}
        if nombre == "pregunta.responder":
            return self.cmd_pregunta(d)
        if nombre == "sistema.cambio.responder":
            return self.cmd_sistema(d)
        if nombre.startswith("estudio."):
            return self.cmd_estudio(nombre, d)
        return None


async def probar_v19(j, cmd, hasta, eventos):
    """Autoprueba de los flujos v1.9 (la llama probar() de bus_falso.py con el cliente ya suscrito a todo)."""
    j.t_agente, j.escala_estudio = 0.05, 0.03

    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # artefactos: página, documento, tabla, diagrama; listar y leer; uno grande (> 64 KiB)
    # la delegación que terminó bien en la prueba anterior dejó su página como artefacto de Claude Code
    previos = (await cmd("artefacto.listar"))["datos"]["artefactos"]
    assert previos and all(x["origen"] == "delegacion" and x["formato"] == "html" for x in previos), previos
    vistos = []
    for texto, tipo, fmt in (("hazme una página con las ventas", "pagina", "html"), ("crea un documento con el plan", "documento", "md"),
                             ("genera una tabla comparativa", "tabla", "md"), ("hazme un diagrama del flujo", "diagrama", "html")):
        t = (await cmd("texto.enviar", {"texto": texto}))["datos"]["turno_id"]
        assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "crear_artefacto"
        a = (await hasta("artefacto.listo"))["datos"]
        assert (a["tipo"], a["formato"], a["origen"]) == (tipo, fmt, "jarvis") and a["ruta"].startswith(DIR_ART) and a["ruta"].endswith("." + fmt), a
        assert (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"] == "Te dejé el artefacto en pantalla."
        await hasta("turno.fin", lambda d: d["turno_id"] == t)
        await libre()
        c = (await cmd("artefacto.leer", {"artefacto_id": a["artefacto_id"]}))["datos"]["contenido"]
        assert len(c.encode()) == a["bytes"], (len(c), a["bytes"])
        vistos.append(a["artefacto_id"])
    assert "http://127.0.0.1:59999" in (await cmd("artefacto.leer", {"artefacto_id": vistos[0]}))["datos"]["contenido"], "la página prueba el aislamiento"
    lst = (await cmd("artefacto.listar"))["datos"]["artefactos"]
    assert [x["artefacto_id"] for x in lst] == list(reversed(vistos)) + [x["artefacto_id"] for x in previos], lst
    assert (await cmd("artefacto.leer", {"artefacto_id": "../../etc"}))["datos"]["codigo"] == "invalido"
    t = (await cmd("texto.enviar", {"texto": "crea un documento largo"}))["datos"]["turno_id"]
    a = (await hasta("artefacto.listo"))["datos"]
    assert a["bytes"] > 64 * 1024, a
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await libre()

    # preguntas: simple con botón, múltiple, libre por texto (el siguiente turno la responde), inválidas
    t = (await cmd("texto.enviar", {"texto": "organiza mis descargas"}))["datos"]["turno_id"]
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["turno_id"] == t and len(q["opciones"]) == 3 and q["multiple"] is False and q["libre"] is True, q
    at = (await hasta("atencion.requerida"))["datos"]
    assert at == {"tipo": "turno.pregunta", "ref_id": q["pregunta_id"], "titulo": q["pregunta"]}, at
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await libre()
    assert (await cmd("pregunta.responder", {"pregunta_id": "p-x", "respuesta": "a"}))["datos"]["codigo"] == "invalido"
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": ""}))["datos"]["codigo"] == "invalido"
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "Por fecha"}))["datos"] == {}
    assert "Por fecha" in (await hasta("turno.oracion", lambda d: d["idx"] == 0 and "Por fecha" in d["texto"]))["datos"]["texto"]
    await hasta("turno.fin")
    await libre()
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "otra"}))["datos"]["codigo"] == "invalido", "un solo uso"
    t = (await cmd("texto.enviar", {"texto": "exporta el informe"}))["datos"]["turno_id"]
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["multiple"] is True and len(q["opciones"]) == 4, q
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await libre()
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": ["PDF", "Markdown"]}))["datos"] == {}
    await hasta("turno.oracion", lambda d: "PDF y Markdown" in d["texto"])
    await hasta("turno.fin"); await libre()
    t = (await cmd("texto.enviar", {"texto": "ponme un recordatorio"}))["datos"]["turno_id"]
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["opciones"] == [] and q["libre"] is True, q
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    t2 = (await cmd("texto.enviar", {"texto": "a las siete"}))["datos"]["turno_id"]
    assert "a las siete" in (await hasta("turno.oracion", lambda d: d["turno_id"] == t2))["datos"]["texto"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t2); await libre()
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "x"}))["datos"]["codigo"] == "invalido", "respondida por texto"

    # sistema: info, cambio confirmado, cancelado, fallo, nonce/caducidad, fuera de la lista blanca
    t = (await cmd("texto.enviar", {"texto": "¿cómo está mi equipo?"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "info_sistema"
    assert "| Disco |" in (await hasta("turno.respuesta", lambda d: d["turno_id"] == t))["datos"]["texto_completo"]
    await hasta("turno.fin"); await libre()
    t = (await cmd("texto.enviar", {"texto": "sube el volumen al 65 %"}))["datos"]["turno_id"]
    s = (await hasta("sistema.cambio.solicitud"))["datos"]
    assert (s["ajuste"], s["valor_actual"], s["valor_nuevo"]) == ("volumen_salida", 40, 65) and len(s["nonce"]) == 32, s
    assert (await hasta("atencion.requerida", lambda d: d["ref_id"] == s["solicitud_id"]))["datos"]["tipo"] == "sistema.cambio.solicitud"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    base = {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True}
    assert (await cmd("sistema.cambio.responder", dict(base, nonce="x")))["datos"]["codigo"] == "invalido"
    assert (await cmd("sistema.cambio.responder", base))["datos"] == {}
    f = (await hasta("sistema.cambio.fin"))["datos"]
    assert f == {"solicitud_id": s["solicitud_id"], "ajuste": "volumen_salida", "ok": True, "valor": 65}, f
    assert (await cmd("sistema.cambio.responder", base))["datos"]["codigo"] == "invalido", "un solo uso"
    for texto, ok in (("activa la luz nocturna", False), ("pon el tema oscuro", None)):
        t = (await cmd("texto.enviar", {"texto": texto}))["datos"]["turno_id"]
        s = (await hasta("sistema.cambio.solicitud"))["datos"]
        await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
        r = (await cmd("sistema.cambio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": ok is not None}))["datos"]
        assert r == {}, r
        if ok is False:
            f = (await hasta("sistema.cambio.fin"))["datos"]
            assert f["ok"] is False and f["motivo"] == "no_disponible", f
    assert j.ajustes["tema"] == "claro", "cancelado: no cambia"
    t = (await cmd("texto.enviar", {"texto": "cambia la contraseña del wifi"}))["datos"]["turno_id"]
    assert "no puedo" in (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()

    # estudio: solicitud, aprobación, progreso por fases, pausa por turno y por el usuario, fin y grafo
    e = (await cmd("estudio.estado"))["datos"]
    assert e["activo"] is False and e["fase"] is None and e["hechos"] == 0 and e["pausado"] is False, e
    assert (await cmd("estudio.pausar"))["datos"] == {"pausado": True, "activo": False}   # como el backend real: sin error
    assert (await cmd("estudio.reanudar"))["datos"] == {"pausado": False, "activo": False}
    t = (await cmd("texto.enviar", {"texto": "Jarvis, estudia todas mis carpetas"}))["datos"]["turno_id"]
    s = (await hasta("estudio.solicitud"))["datos"]
    assert s["n_archivos"] == 12840 and s["n_proyectos"] == 23 and s["eta_min"] > 0 and s["caduca_ts"] > time.time(), s
    assert (await hasta("atencion.requerida", lambda d: d["ref_id"] == s["solicitud_id"]))["datos"]["tipo"] == "estudio.solicitud"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    r = (await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True}))["datos"]
    assert r["iniciado"] is True and isinstance(r["eta_min"], int) and r["carpetas"] == ["Documentos", "Proyectos", "Universidad", "Escritorio"], r
    p = (await hasta("estudio.progreso", lambda d: d["fase"] == "extraccion" and d["hechos"] > 0))["datos"]
    assert p["total"] == 12840 and not p["pausado"] and not p["actual"].startswith("/"), p
    assert (await cmd("estudio.estado"))["datos"]["activo"] is True
    t = (await cmd("texto.enviar", {"texto": "hola"}))["datos"]["turno_id"]
    await hasta("estudio.progreso", lambda d: d["pausado"] is True)
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    await hasta("estudio.progreso", lambda d: d["pausado"] is False)
    assert (await cmd("estudio.pausar"))["datos"] == {"pausado": True, "activo": True}
    await hasta("estudio.progreso", lambda d: d["pausado"] is True)
    assert (await cmd("estudio.reanudar"))["datos"] == {"pausado": False, "activo": True}
    fin = (await hasta("estudio.fin"))["datos"]
    assert fin["n_archivos"] == 12840 and fin["n_fragmentos"] > 0 and fin["resultado"] == "ok" and "motivo" not in fin, fin
    g = (await cmd("memoria.grafo"))["datos"]
    assert {"tema", "persona", "documento"} <= {n["tipo"] for n in g["nodos"]}, g
    ids = {n["id"] for n in g["nodos"]}
    assert all(a["de"] in ids and a["a"] in ids for a in g["aristas"])
    # cancelar un estudio
    t = (await cmd("texto.enviar", {"texto": "estudia mis carpetas"}))["datos"]["turno_id"]
    s = (await hasta("estudio.solicitud"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True})
    await hasta("estudio.progreso")
    assert (await cmd("estudio.cancelar"))["datos"] == {"cancelado": True}
    assert (await hasta("estudio.fin"))["datos"]["resultado"] == "cancelado"
    assert (await cmd("estudio.cancelar"))["datos"] == {"cancelado": False}
    assert (await cmd("estudio.estado"))["datos"]["ultimo_fin"]["resultado"] == "cancelado"
    print("bus_falso v1.9: autoprueba OK (artefactos, preguntas, sistema, estudio, atención)")
