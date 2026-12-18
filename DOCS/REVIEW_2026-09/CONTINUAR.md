# ▶️ Continuar la revisión profunda 2026-09

> **Qué es este archivo (desde la sesión 143, 2026-11-12).** Las reglas, los hechos y las decisiones que siguen
> rigiendo, y por dónde seguir. No lleva el estado de git ni la historia de las sesiones: eso está en git, en
> `detail/` y en `historial/`. **Qué queda abierto se pregunta con un comando, no se lee en prosa:**
> `node DOCS/REVIEW_2026-09/tools/validar-estado.cjs.txt` (el conteo por severidad y la lista de abiertos, de
> `ESTADO.tsv`). La frontera es la fase de ARREGLOS, con Fable 5.2 como principal (§7), en el orden de la §4.

## 1. Qué leer (arranque liviano)

Leé solo esto, en este orden:

1. El mensaje de la sesión (`_scratch/S<N>-PROMPT*.md`): manda sobre este archivo.
2. El estado generado: el validador de arriba (con `--corto`, solo el conteo).
3. El detalle de la sesión anterior (`detail/S<N-1>-*.md`) y las entradas de `BUGS.md` que la sesión va a tocar
   (`grep -n` del id y un rango corto con `sed -n`).
4. `RECETAS.md` (no más de 3 KB): la línea de comandos, el revert por pieza, el checkpoint, el CI y el emulador.
5. De este archivo, la §4 y la §5.

No leas enteros `BUGS.md`, `REGLAS.md`, `historial/` ni las memorias largas
(`feedback_essb-regression-test-must-fail-first`, `reference_essb-device-testing-and-automation`,
`project_essb-master-backlog`): `grep` y rangos cortos.

Dónde está cada cosa:

- `ESTADO.tsv` y `tools/`: el estado de cada hallazgo, su generador, su validador y los veredictos de la 142.
- `BUGS.md`: las entradas. Es la fuente: la marca `✅ ARREGLADO` va en la entrada, y el TSV se regenera.
- `detail/`: un detalle por fila o por sesión.
- `INDEX.md`: el ledger de las filas (Modos A a D).
- `REGLAS.md`: las 295 reglas completas (la §5 de antes). `RECETAS.md`: lo mecánico.
- `historial/`: lo que la 143 sacó de este archivo y de `INDEX.md`, movido tal cual. No rige: es registro.
- `REVIEW_PROMPT.md`: el charter.

## 2. Git: cómo se comprueba el estado (no se escribe aquí)

- El estado de git no se escribe en los docs: se pregunta. `git fetch`, `git log -1 origin/main`,
  `git status -sb`, `git worktree list`, `git branch --list "docs/*" "fix/*"`.
- Una rama por sesión (`docs/review-sN-*` o `fix/sN-*`), creada en el principal. Los docs se editan en un worktree
  aparte y el script de checkpoint lleva el parche (`RECETAS.md`).
- **No se mergea ni se pushea sin el OK de Victor**, pedido en esa sesión. Con el OK: fast-forward, push, el CI
  verificado en el log, y la rama borrada tras `git cherry`.
- `npm run validate` con `NODE_ENV=development`, en primer plano, sin worktrees ni Metro vivos. La referencia al
  cierre de la 142: 377 suites, 4709 pruebas, 70 advertencias de eslint y ningún error.

## 3. Dónde va la revisión

**138 filas** en el ledger: Modo A 46 · Modo B 11 · Modo C 71 · Modo D 10.
**Cerradas: 55** (todo el Modo B P0 + las 12 filas del Modo A P0, `A12` en la 114; 5 del Modo C P0 en la
115: `C6`, `C15`, `C16`, `C39`, `C56`; `A13` en la 116; `A14`, `A15` y `A16` en la 117; `A17` y `A18` en la
118; `A19` en la 119; `A20` y `A21` en la 120; `A22` y `A23` en la 121; `A24` y `A25` en la 122; `A26` y `A27`
en la 123; `A28` y `A29` en la 124; `A30` y `A31` en la 125; `A33` en la 126; `A32` y `A34` en la 127; `A35` y
`A36` en la 128; `A37` y `A38` en la 129; `A39` y `A40` en la 130; `A41` y `A42` en la 131; `A43` y `A44` en la 134;
`A45` y `A46` en la 135; `B6` a `B10` en la 136: **62**, contadas en `INDEX.md` en la 136 — el Modo A y el Modo B,
enteros; `C1a` y `C26b` en la 137; `C27a`, `C42a` y `C43a` en la 138: **67**, contadas en `INDEX.md` en la 138).
**Pendientes: 71** (61 del Modo C, entre ellas `C20a` EN CURSO y `C26a`, `C54` y `C55` «sin medir», que esperan una
cuenta de Google de PRUEBA, y las 10 del Modo D). Esto cuenta filas REVISADAS; los arreglos no mueven ninguna fila, porque
arreglar no es revisar — mueven el conteo de P0 ABIERTOS de la sección P0 de `BUGS.md`, que
tras la sesión 21 son **5** (`R9-36`, `R9-38`, `R9-39`, `R9-124`, `R9-125`). **No re-derives ese número contando
arreglos** — ver la nota al principio de esa sección.

| Sesión | Qué se hizo                                                   | Commit              |
| ------ | ------------------------------------------------------------- | ------------------- |
| 1      | Solo el inventario (charter §5)                               | `18a3ffa`           |
| 2      | Modo B P0 completo: `B1`, `B1b`, `B2`–`B5`                    | `2f32aa9`           |
| 2      | Este prompt + correcciones al charter                         | `8b64c11`           |
| 2      | `R9-7` resuelto: `functions/` documentada                     | `af64ce1`           |
| 3      | `A1` (premium/RevenueCat) — `R9-9`, `R9-10`                   | `299a76c`           |
| 3      | `A2`, `A3`, `A5`, `A6`, `A7` — `R9-11`..`R9-32`               | `b5a9afa`           |
| 3      | Cierre de la sesión 3 + las 2 preguntas abiertas              | `6ac10e3`/`894deb5` |
| 4      | `A4` (`SyncEngine`) — se cortó a mitad del checkpoint         | `f791749`           |
| 5      | `A4` verificada + campo `R9-40`..`R9-43`                      | `f791749`           |
| 6      | `A8`–`A11` por fan-out — `R9-44`..`R9-64`; `A12` a medias     | `f791749`           |
| 6      | Re-verificados a mano los 6 P0 nuevos                         | `c184a1c`/`9939e76` |
| 7      | **ARREGLOS**: 7 P0 de pérdida de datos                        | `7f8e666`           |
| 8      | Revisión del diff de la 7 + merge y push a `main`             | `8fe24f1`           |
| 8      | **ARREGLOS**: `R9-46` + mezcla entre cuentas                  | `b3d73e1`→`e75eca3` |
| 9      | Revisión del diff de la 8: **2 defectos reales** + merge      | `3e780c6`→`d800a24` |
| 9      | **ARREGLOS**: `R9-33`, `R9-34`, `R9-35`                       | `0a4f0fc`→`c41c9cb` |
| 10     | Revisión del diff de la 9: **1 prueba ciega** + merge         | `2bfa126`→`daad3a9` |
| 10     | **ARREGLOS**: `R9-9` + `R9-10`, dinero; merge + push          | `bb3b25b`→`f9e184a` |
| 11     | **ARREGLOS**: `R9-11` + `R9-65` + la prueba de `R9-28`        | `261c053`→`952d456` |
| 12     | **ARREGLOS**: `R9-13` + `R9-15` + `R9-14` (bloque web)        | mergeado a `main`   |
| 13     | Revisión del diff de la 12: **6 defectos** + arreglos         | mergeado a `main`   |
| 14     | Revisión del diff de la 13: **5 defectos** + arreglos         | mergeado a `main`   |
| 15     | Revisión del diff de la 14: **5 defectos** + arreglos         | mergeado a `main`   |
| 16     | Revisión del diff de la 15: **5 defectos** + `main` en rojo   | mergeado a `main`   |
| 17     | Revisión del diff de la 16: **10 defectos** + arreglos        | mergeado a `main`   |
| 18     | Revisión del diff de la 17: **5 defectos** + arreglos         | mergeado a `main`   |
| 19     | Revisión del diff de la 18, y de los de la 10 y 11 (Opus 5.5) | `ac9c7fd`           |
| 20     | **ARREGLOS**: `R9-102`..`R9-105` (Opus 5.5)                   | `8ea93b6`→`00f69c4` |
| 21     | Doble check, puntos 1 y 2: `R9-124`..`R9-142` (Opus 5.5)      | `f294333`           |
| 22     | Doble check, puntos 3 y 4: `R9-143`..`R9-152` (Opus 5.5)      | rama de la 21       |

**Balance por modo.** El Modo B P0 salió **limpio**: 0 vulnerabilidades alcanzables, 0
secretos filtrados jamás (5558/5558 blobs), 0 paths abiertos en Firestore. Sus 8 hallazgos
son endurecimiento, no bugs.

**El Modo A P0 salió lo contrario: 52 hallazgos, 21 de ellos P0 reales.** Los más graves,
por orden de daño irreversible:

- **Pérdida de datos al respaldar/restaurar:** `R9-49` (un fallo transitorio de SQLite
  produce un respaldo vacío **sin marca**, y al importarlo **borra la racha y los ledgers**;
  canal distinto y peor que `R9-27`), `R9-27`/`R9-28`, `R9-53`.
- **Pérdida de prosa escrita a mano:** `R9-47` (dos toques al stepper de la Mesa **borran o
  pisan un sermón**), `R9-44` (recolorear un subrayado **borra su nota**), `R9-46` (una copia
  remota vieja pisa la nota nueva en cada arranque en frío).
- **Fuga o mezcla entre cuentas:** `R9-22`/`R9-23`, `R9-48` (el historial de A se escribe
  dentro de la cuenta de B y **sobrescribe** su agregado).
- **Sync que descarta o se para en silencio:** `R9-33`, `R9-35`, `R9-45` (una lápida que no
  se limpia deja un subrayado **borrado para siempre** en todo otro dispositivo).
- **Dinero:** `R9-9` (premium que sobrevive al reembolso).
- **Web:** `R9-13` (el lector crashea — **no llegó a estar en producción**; bloqueaba el
  próximo deploy web). **✅ Cerrado en la sesión 12 y verificado en un navegador de verdad,
  así que el deploy web ya no está bloqueado.**

**Los cuatro ejes donde están, y donde conviene seguir buscando.** Las tres compuertas
verdes (`tsc`, jest, CI) comparten puntos ciegos:

1. **La resolución de módulos por plataforma** — `tsc` y jest resuelven siempre al archivo
   nativo.
2. **La dirección inversa** de cada flujo — quitar acceso, restaurar, borrar, descompletar,
   cambiar de cuenta.
3. **Las listas de strings enumeradas a mano**, que se quedan atrás al añadir un miembro.
4. **El horario de verano** (nuevo en la sesión 6) — ninguna prueba fija `TZ` y la máquina
   está en una zona sin DST, así que la suite **no puede** ver esa clase de bug.

Y un quinto patrón, más fino, que salió de `A8`: **`{merge:true}` hace que un campo opcional
sea imposible de desasignar por sync**, así que cualquier omisión local se convierte en
divergencia permanente con la nube (`R9-44`, `R9-45`, `R9-50` son la misma raíz).

## 4. Por dónde seguir

**Desde el 2026-11-26 rige el método rápido de la §7** (re-triaje de los P2, carriles disjuntos, olas de agentes).
**La 189 hizo el re-triaje** (`detail/S189-retriaje-p2.md`): de 70 P2 leídos, ninguno ya arreglado, 24 bajadas
a P3 (aprobadas por Victor y aplicadas: P1 + P2 = 50), 6 que esperan a Victor y 40 P2 reales en 12 carriles y
4 olas. **La 190 hizo la ola 1** (`detail/S190-ola1.md`, rama `fix/s190-ola1`): carriles Toasts, Sync, y Mesa y
búsqueda, más Sonnet en `R9-601`. 6 P2 cerrados (P1 + P2 = 43); `R9-430` y `R9-474` EN PARTE por sus familias
(pregunta en la §8); 9 P3 nuevos (`R9-641` a `R9-649`); lo vivo, en `detail/PENDIENTES-EN-VIVO.md`. **La 191 hizo la
ola 2 ampliada** (`detail/S191-ola2.md`, ocho carriles: 3b, 4, 5, 6, 8, 9, 10 y 11; cierre en la 191b): hallazgos
cerrados (41), entre ellos `R9-430` y `R9-474` con sus familias; EN PARTE `R9-158`, `R9-558`, `R9-477`, `R9-542` y `R9-642`;
no entró `R9-585`. `R9-562` sube a P1 (§7). Once nuevos (`R9-650` a `R9-660`): seis P2 (`R9-650` a `R9-654`, todavía sin carril, y
`R9-658`, en el carril 17) y cinco P3. **La 192 hizo la ola 3** (`detail/S192-ola3.md`, 18 carriles y 5 correcciones,
once revisores Fable; cierre en la 192b): de los 23 P1 + P2 cierran 14; EN PARTE `R9-126` (P1, opción B), `R9-412`,
`R9-558`, `R9-136`, `R9-63`, `R9-416`, `R9-450`, `R9-554` y `R9-550`; aceptados por delegación `R9-296`, `R9-308`,
`R9-347`, `R9-61` y `R9-297`. Trece nuevos (`R9-661` a `R9-673`): nueve P2 (`R9-661` a `R9-669`) y cuatro P3.
**P1 + P2 = 18, y P1 = 0** (Victor aceptó bajar `R9-126` a P2 el mismo día; `R9-198` viaja con él). **La 192e midió en el emulador** (`detail/S192e-emulador.md`; cierre en la 192f): las olas 1 a 3 se
sostienen donde se midieron; `R9-419` hecho en Play Console; `R9-550` desplegado (falta `pm get-app-links`); el dinero,
cumplido EN PARTE (lo sin medir, en `detail/PENDIENTES-EN-VIVO.md`); tres P3 nuevos (`R9-674` a `R9-676`). 95 abiertos
de 676. **La 193 hizo la ola 4** (`detail/S193-ola4.md`; cuatro chats, 193 a 193d; cierre en la 193e): 13 carriles y 6
correcciones, ocho revisores Fable; en `main` desde el 2026-11-29 (`85f038f6`, CI verde, run `46323147648`) y el
handler del canje desplegado (`dpl_9S5ECqacMVq296fqR4bFbfDxEVc5`; rollback `dpl_7YGrEdTDNyVRSz6c4oAKqNwLVkF8`).
**P1 + P2 = 4** (`R9-126`, `R9-135`, `R9-136`, `R9-663`); 104 abiertos de 710 (34 nuevos, todos P3: `R9-677` a
`R9-710`). Nada se midió en vivo: solo jest; «arreglado» es «en el código, con su prueba vista fallar».
**La 194 hizo el TRIAJE de los 101 P3** (`detail/S194-triaje-p3.md`; seis agentes de solo lectura, sin código): 37 a
la ola 5 en 12 carriles, 14 aceptados y 6 fusionados (aplicados), 26 esperan al emulador, 4 algo externo y 14 en una
lista para Victor, que contestó el mismo día (§7): acepta 8 y cierra `R9-682`, aprueba el borrador de contenido (4 más
a la ola 5, carril C11) y sube `R9-499` y `R9-691` a P2; `R9-702` sigue P3 (por lectura, el camino entre cuentas no
existe con la Mesa enfocada) y va a la ola 5. **P1 + P2 = 6** (`R9-126`, `R9-135`, `R9-136`, `R9-663`, `R9-499`,
`R9-691`); 75 abiertos de 710.

**Lo siguiente (§7, «Cómo se baja de acá a cero»), en este orden:**

1. ~~**La 194: TRIAJE de los P3 abiertos.**~~ Hecha (`detail/S194-triaje-p3.md`).
2. ~~**La 194e: EMULADOR, con Victor**~~ Hecha EN PARTE el 2026-11-30 (`detail/S194e-emulador.md`): **la compuerta de
   `fromCache: false` PASA** (en línea, sin red y volviendo, las cuatro colecciones; Firestore leído), `R9-268`
   medido, el canje real en parte (`R9-651`: `DELIVERED`), la observación de `R9-135` (el `logIn` ya fusiona el
   anónimo), `R9-706` aceptado y un P3 nuevo (`R9-711`, el cierre de sesión). P1 + P2 = 6; 75 abiertos de 711.
   ~~**Sigue la 194f** (`_scratch/S194f-PROMPT.md`, con Victor): el reintento tras revocar (el código ya se revocó), el canje en
   modo avión, las compras de prueba (`R9-135`, `R9-707`/`R9-686`, la hoja colgada), `R9-136`, `R9-690`, `R9-675` y lo
   que queda sin tachar en `detail/PENDIENTES-EN-VIVO.md`. Puede ir antes o después de la ola 5.~~ Hecha EN PARTE el
   2026-12-01: ítem 8.
3. ~~**La ola 5**~~ Hecha en la 195 (`detail/S195-ola5.md`; dos chats, el primero cortado por el límite de uso): 15
   carriles, el arnés en seis y 18 correcciones, 14 revisores y un sondeador; 18 ramas de código mergeadas en
   `fix/s195-ola5` (HEAD del código `119e8924`) y de ahí en `main` (`7ca1873f`, push el 2026-11-30 por la delegación de Victor, CI verde en Linux); `npm run validate` sobre ese HEAD, verde (581 suites, 6867
   pruebas). **P1 + P2 = 4** (`R9-126`, `R9-135`, `R9-136`, `R9-663`; cerraron `R9-499` y `R9-691`); 50 abiertos de
   727 (16 nuevos: `R9-712` y `R9-713`, P2, arreglados en la ola; `R9-714` a `R9-727`, P3). Nada medido en aparato
   (`detail/PENDIENTES-EN-VIVO.md`, «De la ola 5»). **Sigue:** la ola chica de lo decidido por delegación (§8; `_scratch/S196-PROMPT.md`) y la 194f (emulador), en el orden que Victor prefiera (hechas: la 196, ítem 4; la 194f, EN PARTE, ítem 8).
4. ~~**La ola 5b**~~ Hecha en la 196 (`detail/S196-ola5b.md`; 2026-11-30): cinco carriles, cuatro correcciones y cuatro
   revisores, los 14 agentes Opus `high` (Victor: «Fable por lo pronto no»). Cierran `R9-724` (b; la a, aceptada),
   `R9-726` y `R9-715`; `R9-644` y `R9-499` suman lo que quedaba. Nuevos, P3: `R9-728` (el enlace sobre un resaltado),
   `R9-729` (tres cargas sin barra) y `R9-730` (web: la versión apartada y el cambio de idioma). **P1 + P2 = 4**; 50
   abiertos de 730. En `main` (merge `a52558fa`, HEAD del código `d14a470d`; push con el OK de Victor, CI verde en
   Linux: run 46531694672, 585 suites, 6909 pruebas y 1 saltada). Cierre en la 196b (ramas y worktrees borrados).
   Lo vivo: `detail/PENDIENTES-EN-VIVO.md`, «De la ola 5b».
5. ~~**La ola 6**~~ Hecha en la 197 (`detail/S197-ola6.md`; 2026-11-30, el mismo chat que la 196b): unos 70 agentes
   Opus `high` a pedido de Victor (y Victor levantó para esta ola la regla «sync solo por un P2»). Cierran el P2
   `R9-663` (con `R9-689`) y 24 P3; 23 hallazgos nuevos (`R9-731`..`R9-753`), entre ellos cuatro P2 abiertos de los
   barridos y sondas (`R9-740`..`R9-743`). **P1 + P2 = 7**; 45 abiertos de 753. En `fix/s197-ola6` (HEAD del código
   `fdd4685a`; `npm run validate` verde: 594 suites, 7018 pruebas); el merge a `main` y el push, con el OK de Victor.
   **Diez ramas listas NO entraron** (cinco bloqueadas por su revisor, cinco sin revisor): §3 del detalle.
6. ~~**La 198**~~ Hecha (`detail/S198-ola6-fin.md`; 2026-11-30/12-01): unos 30 agentes Opus `high` (el revisor de Jx,
   Fable, con el OK de Victor). Cierran los cuatro P2 de la 197 (`R9-740`..`R9-743`), uno nuevo (`R9-754`), `R9-711` y
   `R9-720`; 10 nuevos (`R9-754`..`R9-763`). **P1 + P2 = 3** (`R9-126`, `R9-135`, `R9-136`); 46 abiertos de 763. En
   `fix/s198-ola6` (HEAD del código `a7d7eb3c`; `npm run validate` verde: 603 suites, 7131 pruebas). **La ola 6 NO
   quedó terminada:** no entraron la pila de sync S6c + S5c + S6d (`R9-705`, `R9-595`; dos piezas medidas por su
   revisor), L1c (`R9-284`, bloqueada) ni L2c (`R9-520`, por decisión); Jx se descartó (solo el comentario). §3 del
   detalle.
7. **Sigue, en el orden que Victor elija:** ~~la 194f (emulador, con Victor; `_scratch/S194f-PROMPT.md`)~~ (hecha EN
   PARTE: ítem 8) o la 199 (`_scratch/S199-PROMPT.md`: las dos piezas de la pila de sync y su revisor, L1c y la rama
   `cb83b838`, P743c). `R9-284` y `R9-520` esperan además al emulador (no se midieron en la 194f: van a la 194g).
8. ~~**La 194f: EMULADOR, con Victor**~~ Hecha EN PARTE el 2026-12-01 (`detail/S194f-emulador.md`): **el dinero,
   en parte.** `R9-651` medido en vivo salvo otra cuenta, el corte en vuelo y lo del servidor (el reintento del código revocado: «Este código ya fue
   canjeado antes.», sin extras; en modo avión, error y el código sigue `available`; con red, `DELIVERED`).
   `R9-135`, **resultado N**: la compra hecha como anónimo nuevo (las preferencias de RevenueCat borradas, como en una instalación nueva) NO se une al `logIn` a un uid que
   RevenueCat ya conocía (los extras se apagan) y «Restaurar» la recupera, así que su arreglo (S146 §6, rama N) pide
   una restauración silenciosa tras el `logIn`; con la sesión cerrada en el mismo aparato el uid de RevenueCat no
   cambia y los extras quedan (`R9-119`). `R9-707`: Play rechaza el mismo nivel («You already own this item»; la hoja
   restaura sola) y cobraría otro (se abrió el pago de MX$17; no se confirmó). `R9-670`: la línea de los 30 s sale
   después de pagar (el temporizador de JS se pausa bajo la pantalla de Play). Un crash nativo al arrancar (SIGSEGV
   de `react-native-screens` 4.26.2, 1 de 2 arranques; ya pasó en la S138) abre `R9-764`, **P2 provisional** por
   decisión de Victor. Las dos compras de prueba, reembolsadas, y el código canjeado hoy, revocado (§8).
   **P1 + P2 = 4** (`R9-126`, `R9-135`, `R9-136`, `R9-764`); 47 abiertos de 764 (48 de 765 tras abrir `R9-765`, las citas, por delegación al cierre). **Sigue la 194g**
   (`_scratch/S194g-PROMPT.md`, con Victor; mismas reglas): lo no medido, `R9-136`, `R9-690`, `R9-675`, `R9-676`,
   `R9-719`, `R9-695`, `R9-711` (el remontaje por `font_scale`), `R9-284` y `R9-520`, el deep link en frío (A8
   propone un P3, sin medir), las olas 5, 5b, 6 y la 198, y el resto de `detail/PENDIENTES-EN-VIVO.md` (188b, olas 1
   a 3, la ola 4 sin dinero, el triaje). Lo de dos cuentas queda BLOQUEADO (no hay segunda cuenta de Google). La 194g
   o la 199 (ítem 7), en el orden que Victor elija. (La 194g: hecha EN PARTE, ítem 9.)
9. ~~**La 194g: EMULADOR, con Victor**~~ Hecha EN PARTE el 2026-12-01 (`detail/S194g-emulador.md`; cuatro agentes
   lectores hicieron los guiones por tramo, `_scratch/S194g/g1..g4`). **`R9-711` PASA** (control y 3 ciclos con
   remontaje por `font_scale`, 0 `snapshot error`; la edición al recrear llega a la nube). **La Mesa de la ola 6, EN PARTE**
   (`R9-719`, `R9-721`: el banco, Historial y «narrativa» bien; mover CON un guardado pendiente, la ventana de
   `R9-719`, no se acierta a mano). **`R9-690` NO PASA en el peor caso:** con
   2000 notas sin coincidencia, unos 5,7 s más en CADA arranque en frío (Victor la reabrió como P3). **`R9-675` se
   cierra** (los diálogos a 1,0 y 2,0, en español e inglés). `R9-676` a 2,0 pasa en 952 dp (182 dp de lista); a unos
   800 dp asoma 46 dp (§8). `R9-136` A, en parte: la cola del anónimo va al dueño y no hay líneas de sync con su uid (la nube
   del anónimo no se pudo leer y `memoryStats` no se ejercitó). Sin compra: `R9-695` y `R9-670` no se cuelgan al matar Play (error de tienda y montos); `R9-695`, aceptado por Victor. Respaldos:
   `R9-742`/`R9-754` (en español) y `R9-714` pasan. Disco lleno: el aviso de `R9-415` pasa. El deep link en frío, 6 de
   6 bien: no se abre el P3. Con el reloj en el 5-dic, la notificación de 1 Pedro 5:7 y Dan–Beerseba salen bien.
   Crashlytics: `R9-764` solo en emuladores, sigue P2 provisional. **P1 + P2 = 4** (`R9-126`, `R9-135`, `R9-136`,
   `R9-764`); 47 abiertos de 765 (`R9-690` reabierta, `R9-675` y `R9-695` cerradas). Sin medir: los tramos 6 a 8 casi enteros (`_scratch/S194g/g3-tramo67.md` y
   `g4-tramo8.md` siguen sirviendo) y lo destructivo. **Sigue, en el orden que Victor elija:** ~~la 199
   (`_scratch/S199-PROMPT.md`)~~ (hecha: ítem 10), la sesión de arreglos de `R9-764` y `R9-135` (decididos por
   delegación, §8; `R9-135` entró en la 199, EN PARTE), o una 194h con lo que queda de los guiones g3 y g4.
10. ~~**La 199: la ola 6b**~~ Hecha (`detail/S199-ola6b.md`; 2026-12-01): unos 50 agentes Opus `high`, hasta 11 a la
    vez; Victor pidió más agentes y dio OK a abrir los grupos que pedían permiso. **La ola 6 queda terminada salvo L2c**
    (`R9-520`: Victor dijo NO): entraron la pila de sync (`R9-705`, `R9-595`, y `R9-255` por la clase), L1c y L1R
    (`R9-284`, EN PARTE: espera al emulador) y P743c (`R9-758`); además el barrido de la 197 (`R9-744`..`R9-752`), los
    P3 de la 198 (`R9-755`..`R9-758`, `R9-762`, `R9-763`), `R9-737`, `R9-765` (las citas, con su barrido), `R9-330`
    (EN PARTE) y `R9-135` (EN PARTE: el restore silencioso de la opción B está en el código; faltan 3B en el AVD y las
    piezas P1 y P2 de la 146, §8). 13 nuevos (`R9-766`..`R9-778`: cuatro arreglados, uno aceptado, ocho abiertos).
    **P1 + P2 = 4** (`R9-126`, `R9-135`, `R9-136`, `R9-764`); 36 abiertos de 778. En `fix/s199-ola6b` (HEAD del código
    `f8c37855`; `npm run validate` verde: 624 suites, 7502 pruebas); el merge a `main` y el push, con el OK de Victor.
    No entraron (§3 del detalle): L2c, `R9-753` (legal: A/B/C para Victor), el dinero que espera al emulador
    (`R9-679`, `R9-680`, `R9-686`), los P3 de sync viejos y `R9-764`. **Sigue, en el orden que Victor elija:** la
    sesión de `R9-764` (el backport #4637 con patch-package, build nativo y N arranques, §8) con 3B de `R9-135` en el
    AVD (compra de prueba y reembolso, con su OK); una 194h (lo de los guiones g3 y g4, y lo vivo de la 199 en
    `detail/PENDIENTES-EN-VIVO.md`); o una ola de los P3 abiertos (los de sync viejos piden su OK). (La 200 hizo el
    backport y la ola de los P3: ítem 11.)
11. ~~**La 200: la ola 7**~~ Hecha (`detail/S200-ola7.md`; 2026-12-01): Opus `high` con agentes Opus `high` (revisor
    por carril; Victor pidió más agentes y se abrió una ola extra). Victor contestó la lista de la 199 (§8): `R9-753`
    C; `R9-774`/`R9-777` sí, con la revisión del asesor; Comforter y Harmagedon sí; Salmos 102/142 sin comillas.
    **Cierran 11:** `R9-211`, `R9-213`, `R9-761` (Q2 y P1b; el residuo, `R9-781`), `R9-770`, `R9-771`, `R9-773`,
    `R9-774`, `R9-777`, `R9-778`, `R9-690` (la medida en el AVD, a PENDIENTES) y `R9-753` (pide build nativo). **EN
    PARTE:** `R9-764` (el backport #4637 con patch-package entró con la condición cumplida; su prueba son los N
    arranques en frío: sigue P2), `R9-775` (el doble toque; queda el enlace profundo sin productor). Abiertos con viñeta: `R9-205` (dirección B,
    medida primero: §4 del detalle), `R9-203` y `R9-738` (propuesta medida, criterio de aceptación sin decidir). `R9-772`
    (la doxología) cierra con el carril LV (merge `a21abde8`, tres pasadas de su revisor). 8 nuevos: 7 P3 abiertos
    (`R9-779`..`R9-785`) y `R9-786` (P2 previo, arreglado en la sesión). **P1 + P2 = 4** (`R9-126`, `R9-135`,
    `R9-136`, `R9-764`); **31 abiertos de 786**. En `fix/s200-ola7`; `npm run validate`, del orquestador; el merge a `main` y el push, con
    el OK de Victor. **Sigue, en el orden que Victor elija:** una sesión de emulador (los N arranques de `R9-764` con
    un build nativo limpio, que también saca `R9-753` del APK; `R9-690`; 3B de `R9-135` con su OK; lo vivo de la 199
    y la 200 en `detail/PENDIENTES-EN-VIVO.md`); `R9-205` por la dirección B, medida primero; o las preguntas de
    contenido del §5 del detalle. Antes del próximo deploy web: la condición de `R9-750` y el GET de `web.sqlite`.
    (La 201 hizo la sesión de emulador y la ola 8: ítem 12.)
12. ~~**La 201: el emulador y la ola 8**~~ Hecha (`detail/S201-emulador-ola8.md`; 2026-12-02): Opus `high`, con dos
    agentes de emulador y cinco carriles de arreglo con revisor. Victor contestó cuatro preguntas (§7): el contenido de
    la 200 («todas las recomendadas»: los 9 puntos, y `R9-784` aceptado), 3B sí, Crashlytics solo lectura, y «Más
    agentes» para sync y dinero. **En el AVD:** 3B de `R9-135` PASA (el restore silencioso tras entrar; la compra de
    prueba, reembolsada); pasan `R9-690`, `R9-772` (ida y vuelta, frío y el salto al marcador), `R9-775`, `R9-753` (el
    portapapeles y el APK), `R9-771` (la lista sigue; la fila marcada es la que suena) y `R9-773` (la sigla y el
    acompañante); lo no medido, en `detail/PENDIENTES-EN-VIVO.md`. `R9-764`: ⬇️ a P3 por la regla de Victor (release sin el parche: 0 en 200); sigue abierto: el crash no se reprodujo en ningún arranque (sin el parche 0 en 370, con el parche 0 en ~300; Crashlytics: solo emuladores), así que el antes y el después no discriminan. Para cerrarlo falta un control positivo o un build de diagnóstico con el log de NativeProxy.
    **Cierran 8:** `R9-779`, `R9-780`, `R9-782`, `R9-783`, `R9-785`, `R9-684`, `R9-709` y `R9-784` (aceptado). 8
    nuevos: `R9-787`..`R9-791` (P3, arreglados en la sesión) y `R9-792`..`R9-794` (P3 abiertos). No entraron `R9-781`
    (la opción 0 hasta medir los dos motores montados) ni `R9-707` (la regla candidata solo corre el cobro un toque).
    **P1 + P2 = 3** (`R9-126`, `R9-135`, `R9-136`); 26 abiertos de 794. En `fix/s201-ola8`; el merge a `main` y el
    push, con el OK de Victor. **Para Victor** (§5 del detalle): las piezas P1 y P2 de `R9-135` (la opción B no las
    supera), la regla `alreadyOwned` de `R9-707`, lo que dC6 hizo más allá de los 9 puntos (Mt 4:4, la hoja de
    donación, la regla extendida), `R9-792` (dinero) y `R9-794` (la letra roja con el karaoke). (La 202 hizo la ola
    9: ítem 13.)
13. ~~**La 202: la ola 9**~~ Hecha (`detail/S202-ola9.md`; 2026-12-02): Fable `high` principal, siete autores Opus
    `high` en worktree y un revisor por carril (revN por el Max; los otros ocho por el crédito de la Console con
    `claude --bare -p`, 58,58 USD). Victor contestó la lista de la 201 (§7): `R9-135` P1 y P2 en rama aparte; Mt 4:4
    como quedó; la regla extendida queda y se arreglan las dos dudosas; `R9-794` y el sync nuevo entran; `R9-792` y
    `R9-707` aceptados. **Cierran 4:** `R9-793`, `R9-794`, `R9-792` y `R9-707`. 15 nuevos: `R9-795`..`R9-801` (P3,
    arreglados en la sesión; `R9-798` con un residuo a PENDIENTES) y `R9-802`..`R9-809` (abiertos; `R9-803` es P2
    propuesto: la letra roja sobre un resaltado). **P1 + P2 = 4** (`R9-126`, `R9-135`, `R9-136`, `R9-803`); 30
    abiertos de 809. En `fix/s202-ola9` (10 merges sobre `ed8261a4`); el merge a `main` y el push, con el OK de Victor.
    **Aparte, sin mergear:** el dinero (`fix/s202-r9135-p1p2` = `66aafed5`; revD: lista para medirse en el aparato, no
    para publicarse sin decidir las filas 2 y 4) y la reconexión de `R9-126` (`fix/s202-r126-reconexion` = `30cbafdd`;
    revS: entra con compuerta de emulador antes de publicar; el orquestador: espera al emulador). El emulador (paso 3
    del mensaje) no se hizo. **Sigue, en el orden que Victor elija:** contestar el §5 del detalle (el merge; la
    reconexión; A y B2 de dinero; `R9-803`; la palabra encendida del karaoke; `R9-804`, `R9-807`, `R9-808`); una sesión
    de emulador (lo NO medido de la 201 y de la 202 en `detail/PENDIENTES-EN-VIVO.md`, la compuerta E1 a E6 de la
    reconexión si entra, y P1/P2 en el AVD con una compra de prueba y el OK de Victor).
14. ~~**La 203: el emulador y las dos ramas aparte**~~ Hecha (`detail/S203-emulador-ramas.md`; 2026-12-02): Opus `high`
    principal; Fable en los autores y revisores de dinero y sync (lo pidió Victor: «lo que convenga con Fable»), Opus
    en el emulador. Dinero: B2 (`bfafbbd5`) y la ronda de revD2; el hueco y 5b con N en frío pasan en el AVD (compra de
    prueba reembolsada; parpadeo 1,7 s). Reconexión: la ronda de revS2 (`881a6642` y dos más) y la compuerta E1 a E6
    pasan salvo una corrida de E6, que falló por `R9-810` (de la base, medido con `main`; cuenta como pasada por delegación, §8). Unidas en
    `fix/s203-ramas-aparte` (`e5fb3d00`, `de7bde25`). **Cierra `R9-135`**; 6 nuevos (`R9-810`..`R9-815`, P3). **P1 + P2
    = 3** (`R9-126`, `R9-136`, `R9-803`); 35 abiertos de 815. Merge a `main` y push por la delegación de Victor (§8); `R9-814` (la línea de `R9-684`) entra en la 204. **Sigue la 204** (la ola 10, Fable principal): `R9-803`, `R9-807`
    (borrador), `R9-808`, y lo abierto que no pide decisión (`R9-802`, `R9-805`, `R9-806`).
15. ~~**La 204: la ola 10**~~ Hecha (`detail/S204-ola10.md`; 2026-12-03): Fable `high` principal; seis carriles (cuatro
    autores Fable, dos Opus) y cuatro revisores Opus por la Console (8,50 USD; quedan ~10,5). **Cierran** `R9-803` (el
    P2: las palabras de Jesús en `onHighlight` sobre un resaltado), `R9-802`, `R9-805`, `R9-806`, `R9-808` y `R9-814`
    (el prototipo de revD2, sin segunda revisión). `R9-807`: borrador escrito, espera a Victor. 5 nuevos
    (`R9-816`..`R9-820`, P3, previos). **P1 + P2 = 2** (`R9-126`, `R9-136`); 34 abiertos de 820. En `fix/s204-ola10`,
    `validate` verde (645 suites, 8146 pruebas); el merge a `main` y el push, con el OK de Victor. **Sigue la 205**
    (`_scratch/S205-PROMPT.md`): el emulador para la ola 10 y una ola 11 corta con los P3 nuevos que no piden decisión
    (`R9-816`, `R9-817`, `R9-818`, `R9-820`, y `R9-815` si no es diseño).
16. ~~**La 205: el emulador para la ola 10 y la ola 11**~~ Hecha (`detail/S205-ola11.md`; 2026-12-03): Opus `high`
    principal; tres carriles Opus, tres agentes de emulador Opus y tres revisores Opus por la Console (6,46 USD;
    quedan ~4,1). En el aparato, la ola 10 se sostiene (`R9-803`, `R9-805`, `R9-806`); `R9-815` es diseño (aceptado);
    `R9-808` sin medir (el día no lo trae). **Cierran** `R9-807` (opción A, por delegación), `R9-816`, `R9-817`,
    `R9-818`, `R9-819` (gratis: solo pausa, por delegación), `R9-820` (con la ronda 2 de revN) y `R9-821` (nuevo, del
    emulador: la fila «Auto» y pausa no entraba en 411 dp; medido arreglado en el aparato). **P1 + P2 = 2** (`R9-126`,
    `R9-136`); 27 abiertos de 821. En `fix/s205-ola11`; el merge a `main` y el push, con el OK de Victor. **Sigue la
    206** (`_scratch/S206-PROMPT.md`): una sesión corta de emulador para lo no medido de la 205 y la lista de
    decisiones de los P3 que quedan (sync, dinero y el karaoke), para Victor.
17. ~~**La 206: el emulador para lo no medido de la 205**~~ Hecha (`detail/S206-emulador.md`; 2026-12-03/04): Opus
    `medium` principal; 9 agentes de emulador, 2 carriles (dos rondas cada uno), lectura de código y la lista de
    decisiones (Opus `high`); revA y revB por la Console (3,18 USD; quedan ~0,9). En el aparato se sostienen
    `R9-803` (columnas), `R9-807` (en), `R9-816`, `R9-817` y `R9-819`; `R9-818` no se alcanza en el AVD. **Cierran**
    `R9-822` (nuevo: un enlace con la app al frente pausaba el audio; cambia el diseño de `R9-426`, §8) y `R9-821`
    otra vez (con letra grande). Nuevos abiertos `R9-823` a `R9-825` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 30
    abiertos de 825. En `fix/s206-ola12`; el merge y el push, con el OK de Victor. La lista de decisiones:
    `_scratch/S206-decisiones.md` (sus respuestas, en §7 cuando lleguen). **Sigue la 207** (`_scratch/S207-PROMPT.md`).
18. ~~**La 207 (y la 207b): la ola 12**~~ Hecha (`detail/S207-ola12.md`; 2026-12-03/04): la 207 cortada por el límite
    con 10 ramas; la 207b (Opus `high`, pocos agentes: dM2v, revS2 y revM3 Fable, emu1 y emu2) las cerró. **Cierran**
    `R9-205`, `R9-503`, `R9-738`, `R9-804` (en el aparato, 9 de 9), `R9-809` (con la variante: la venta sin leer ni
    enlazar se niega sin cobrar, §8), `R9-810`, `R9-811`, `R9-813`, `R9-823` y `R9-824` (en el aparato, 4 de 4);
    aceptados `R9-812`, `R9-520` y `R9-764`; `R9-825` EN PARTE. Nuevos `R9-826` a `R9-845` (P3; `R9-827` ya cerrado). **P1 + P2
    = 2** (`R9-126`, `R9-136`); 36 abiertos de 845. En `main` (`f6912c80`, CI verde). ~~**Sigue la 208**~~.
19. ~~**La 208: la ola 13 chica**~~ Hecha (`detail/S208-ola13.md`; 2026-12-07): dos agentes Opus (dinero y sync), solo
    pruebas y comentarios. **Cierran** `R9-836`, `R9-837`, `R9-838` y `R9-841`; `R9-842` EN PARTE (los comentarios; la
    conducta sigue abierta). Nuevo `R9-846` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 33 abiertos de 846. En
    `fix/s208-ola13` (`validate` verde, 655 suites, 8442 pruebas); en `main` (`b0eda7aa`). ~~**Sigue la 209**~~.
20. ~~**La 209: la ola 14**~~ Hecha (`detail/S209-ola14.md`; 2026-12-07): tres carriles Opus de código (audio,
    `R9-830`, `R9-775`), uno de solo lectura y tres revisores Opus. **Cierran** `R9-775`, `R9-828`, `R9-829`,
    `R9-830` y `R9-845`; `R9-831` aceptado (la marca que faltaba). `R9-826` y `R9-825` no entraron (chocan con lo
    decidido). Nuevos `R9-847` a `R9-851` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 32 abiertos de 851. La lista
    para Victor (sync, dinero y los dos de audio): `_scratch/S209-lista-victor.md`; no se aplica nada sin sus
    respuestas. En `fix/s209-ola14` (`validate` verde, 657 suites, 8469 pruebas); el merge y el push, con el OK de Victor. ~~**Sigue la 210**~~.
21. ~~**La 210: la ola 15**~~ Hecha (`detail/S210-ola15.md`; 2026-12-07 y 08): las respuestas de la 209 por
    delegación al advisor y los P3 tranquilos; ocho carriles (dos Fable: sync y dinero) y siete revisores.
    **Cierran** `R9-834`, `R9-835`, `R9-839`, `R9-846`, `R9-847`, `R9-848`, `R9-849`, `R9-850` y `R9-851`;
    aceptados `R9-825` (el resto), `R9-826`, `R9-833` y `R9-842`. `R9-840` se intentó y se quitó (sigue abierto).
    Nuevos `R9-852` a `R9-858` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 26 abiertos de 858. Pregunta nueva `R9-843`
    y la conducta de dinero en la §8. En `fix/s210-ola15` (`validate` verde, 662 suites, 8523 pruebas); el merge y el push, con el OK de Victor.
    En `main` desde la 211 (`32287acc`, CI verde, run `48164830569`). ~~**Sigue la 211**~~.
22. ~~**La 211: la ola 16**~~ Hecha (`detail/S211-ola16.md`; 2026-12-08): cinco carriles (cuatro Fable: tres de sync
    y uno de dinero; uno Opus de audio) y cinco revisores, cada uno con su ronda 2. **Cierran** `R9-843` (Victor:
    arreglar), `R9-852`, `R9-853`, `R9-854` y `R9-855`; `R9-857` EN PARTE (la (a)). Nuevos `R9-859` a `R9-872`
    (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 35 abiertos de 872. La conducta de dinero nueva y lo decidido por el
    orquestador, en la §8. En `fix/s211-ola16` (`validate` verde, 666 suites, 8595 pruebas); en `main` con su OK. ~~**Sigue la 212**~~.
23. ~~**La 212: la ola 17**~~ Hecha (`detail/S212-ola17.md`; 2026-12-08): nueve carriles (ocho autores Opus y uno que
    midió `R9-867`), un revisor por carril y las rondas que pidieron (Fable cortado por el límite de 5 h; con el OK de
    Victor, revisores de sync y dinero en Opus `high`). **Cierran** `R9-859`, `R9-860`, `R9-861`, `R9-863`, `R9-864`,
    `R9-865`, `R9-866`, `R9-869` (V1, Victor), `R9-870`, `R9-871` y `R9-872`; `R9-868` EN PARTE. Nuevos `R9-873` a
    `R9-887` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 39 abiertos de 887, y 36 tras aceptar Victor `R9-862`, `R9-881` y `R9-887`. Lo decidido por el orquestador y lo que
    espera a Victor, en la §8. En `fix/s212-ola17` (`validate` verde, 679 suites, 8794 pruebas); en `main` con su OK (`c4e1ce7f`, CI verde, run `48233122931`). ~~**Sigue la 213**~~.
24. ~~**La 213: la ola 18**~~ Hecha (`detail/S213-ola18.md`; 2026-12-08 y 09): ocho carriles (seis autores Opus y dos
    que midieron sync, con d5b y d6b desde sus parches), un revisor por carril y sus rondas; a mitad, Victor pidió no
    lanzar más agentes. **Cierran** `R9-867` (Victor: «Bloquear + avisar»), `R9-868`, `R9-873`, `R9-874`, `R9-875`,
    `R9-876`, `R9-877`, `R9-879`, `R9-885` y `R9-886`; `R9-884` EN PARTE; aceptados por Victor `R9-878`, `R9-882` y
    el resto de `R9-883` (arreglada la misma cuenta). `R9-880` NO entra (revS6 lo bloqueó). Nuevos `R9-888` a `R9-894`
    (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 30 abiertos de 894. Validate verde sobre `df918b6a` (689 suites, 8870
    pruebas, lint 0 errores y 93 avisos). En `main` con su OK (`363d4cde`, CI verde, run `48377537386`). ~~**Sigue la 214**~~.
25. ~~**La 214: la ola 19**~~ Hecha (`detail/S214-ola19.md`; 2026-12-09): cinco carriles (tres autores y dos que
    midieron), autores nuevos desde parches (d2b, d4b, d5b), un revisor por carril y sus rondas; todos Opus `high`.
    **Cierran** `R9-880`, `R9-888` (Victor: «Entrar el parche C»), `R9-889`, `R9-890`, `R9-891` (la galería entra en
    la cadena por versículo), `R9-892` y `R9-894`; aceptado por Victor `R9-893`. Nuevos `R9-895` a `R9-902` (P3).
    **P1 + P2 = 2** (`R9-126`, `R9-136`); 30 abiertos de 902. Validate verde sobre `88703720` (698 suites, 8931 pruebas, lint 0 errores y 93 avisos). En `main` con su OK (`79cbc3e5`, CI verde, run `48404377101`).
    ~~**Sigue la 215**~~.
26. ~~**La 215: la ola 20**~~ Hecha (`detail/S215-ola20.md`; 2026-12-09): cinco carriles (tres autores y dos que
    midieron), autores nuevos desde parches (d4b, d2c), un revisor por carril y sus rondas; todos Opus `high`.
    **Cierran** `R9-895`, `R9-896`, `R9-898`, `R9-899`, `R9-900`, `R9-901` y `R9-902` (no se reproduce); aceptado
    por Victor `R9-897`. Nuevos `R9-903` y `R9-904` (arreglados) y `R9-905` a `R9-912` (P3). **P1 + P2 = 2**
    (`R9-126`, `R9-136`); 30 abiertos de 912. Validate verde sobre `d0c0bf7b` (707 suites, 9000
    pruebas, lint 0 errores y 93 avisos). En `main` con su OK (`3dc17b82`, CI verde, run `48435743299`).
    ~~**Sigue la 216**~~.
27. ~~**La 216: la ola 21**~~ Hecha (`detail/S216-ola21.md`; 2026-12-09): cinco carriles, todos autores que midieron
    primero, un revisor por carril y sus rondas; todos Opus `high`. **Cierran** `R9-905`, `R9-906`, `R9-907`,
    `R9-908` (el orden «retiro y después arranque»), `R9-909` y `R9-910`; `R9-911` EN PARTE; `R9-912` intentado dos
    veces y retirado, aceptado por Victor. Nuevos `R9-913` a `R9-916` (P3). **P1 + P2 = 2** (`R9-126`,
    `R9-136`); 27 abiertos de 916. Validate verde sobre `07d4de08` (715 suites, 9076 pruebas, lint 0 errores y 93 avisos). En `main` con su OK (`bdfad020`, CI verde, run `48464220157`: 358 + 357 suites, 4377 + 4699 pruebas y 1 omitida). ~~**Sigue la 217**~~.
28. ~~**La 217: la ola 22**~~ Hecha (`detail/S217-ola22.md`; 2026-12-09): cuatro carriles, todos autores que midieron
    primero, un revisor por carril y sus rondas; todos Opus `high`. **Cierran** `R9-914`, `R9-915` y `R9-916`;
    `R9-913` intentado y no entró; Victor lo aceptó como HUECO de la base, y también el nuevo `R9-917`. Nuevo abierto
    `R9-918` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 24 abiertos de 918. Validate verde sobre `0dc36e10` (719 suites, 9108 pruebas, lint 0 errores y 93 avisos).
    En `main` con su OK (`54dc39e5`, CI verde, run `48476618966`: 360 + 359 suites, 4389 + 4719 pruebas y 1 omitida). ~~**Sigue la 218**~~.
29. ~~**La 218: la ola 23**~~ Hecha (`detail/S218-ola23.md`; 2026-12-09): un carril, un autor que midió primero y su
    revisor con una ronda; los dos Opus `high`. **Cierra** `R9-918`. Nuevo abierto `R9-919` (P3). **P1 + P2 = 2**
    (`R9-126`, `R9-136`); 24 abiertos de 919. Validate verde sobre `b97ee2ba` (720 suites, 9116 pruebas, lint 0 errores y 93 avisos). En `main` con su OK (`11a42f66`, CI verde, run `48490518795`: 360 + 360 suites, 4389 + 4727 pruebas y 1 omitida).
    ~~**Sigue la 219**~~.
30. ~~**La 219: la ola 24**~~ Hecha (`detail/S219-ola24.md`; 2026-12-10): un autor que arregló (d1) y dos que midieron
    sin arreglar (d2a, d2b), los tres Opus `high`; el revisor de d1 en Claude Duet (decisión de Victor 1, §7), con
    una ronda del orquestador. **Cierran** `R9-919` y `R9-920` (nuevo). Nuevos abiertos `R9-921`, `R9-922` y `R9-923`
    (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 25 abiertos de 923 (`R9-921`, aceptado por Victor como hueco). Validate verde sobre `d251d9de` (721 suites, 9123 pruebas, lint 0 errores y 93 avisos). En `main` con su OK (`689646b9`, CI verde, run `48635864524`: 361 + 360 suites, 4395 + 4727 pruebas y 1 omitida).
    ~~**Sigue la 220**~~.
31. ~~**La 220: la ola 25**~~ Hecha (`detail/S220-ola25.md`; 2026-12-10): dos autores Opus `high` (d1 arregló
    favoritos, d2 midió los «sin número») y un revisor Opus (revA); Claude Duet como autor de `R9-924`, para medir y
    para el borrador de Play (decisión de Victor 2, §7). **Cierra** `R9-924` (nuevo). `R9-922` y `R9-923`, aceptados
    como hueco (decisión de Victor 3). Nuevos abiertos `R9-925`, `R9-926` y `R9-927` (P3). **P1 + P2 = 2** (`R9-126`,
    `R9-136`); 26 abiertos de 927. Validate: verde (722 suites, 9129 pruebas; 93 avisos). Merge y push con el OK de Victor: `d87005fc`, CI verde, run `48658009585`.
    ~~**Sigue la 221**~~.
32. ~~**La 221: la ola 26**~~ Hecha (`detail/S221-ola26.md`; 2026-12-10): un autor Opus `high` de sync (d1) y su
    revisor Opus (revA, dos rondas); Claude Duet como autor de la parte del lector de `R9-884`, de `R9-928` y de
    `R9-929`, para medir y como lectura extra del diff de sync (decisiones de Victor 2 y 3, §7). **Cierran** `R9-928` (P2,
    nuevo) y `R9-929` (nuevo); `R9-884` sigue EN PARTE con el lector arreglado. `R9-927`, intentado sin
    entrar (§8). Nuevos abiertos `R9-930` a `R9-934` (P3). **P1 + P2 = 2** (`R9-126`, `R9-136`); 27 abiertos de 934 (tras aceptar `R9-927`, `R9-933` y `R9-934`, decisión 6). `R9-926` entró y se revirtió (`dcd2532b`): la lectura
    extra de Duet midió una celda peor sin red; aceptado por delegación (§7). Producción: solo el lector.
    Validate verde (725 suites, 9155 pruebas; lint 0 errores y 93 avisos). Merge y push con el OK de Victor: `c3f9f4cd`, CI verde, run `48692916072` (363 + 362 suites, 4406 + 4748 pruebas y 1 omitida).
    ~~**Sigue la 222**~~.
33. ~~**La 222: la sesión de decisión**~~ Hecha (`detail/S222-decision.md`; 2026-12-10): sin agentes; Opus `high` con
    Fable de asesor. Cada abierto que no es del lector, a una etiqueta (decisiones de Victor 1 a 6, §7): **Aceptado** 13
    (`R9-781`, `R9-840`, `R9-844`, `R9-911`, `R9-925`, `R9-884`, `R9-679`, `R9-680`, `R9-686`, `R9-856`, `R9-857`,
    `R9-858`, y `R9-330` por delegación); **Lanzamiento** 8 + Play (`detail/LANZAMIENTO.md`); **En vivo** 5. El
    validador muestra la etiqueta y «sin etiqueta». Claude Duet, autor del lector (`R9-930` a `R9-932`): los tres ARREGLADOS (`c7434ffe`, `1711a06c`, `587e6c93`; revert por pieza y vecinos del
    orquestador). **«Sin etiqueta: 0»: la revisión está terminada por el criterio de la 221.**
    **P1 + P2 = 2** (`R9-126`, `R9-136`: Lanzamiento); 11 abiertos y 2 sin verificar de 934, todos con etiqueta (8 Lanzamiento, 5 En vivo). Validate: tsc, lint (0 errores, 93 avisos) y formato verdes; jest, la 1.ª corrida roja por
    `s221-r9-884` (+5 ms, reloj real; sola 3 de 3), la 2.ª verde (728 suites, 9171 pruebas). Merge y push con el OK de
    Victor: `89450922`, CI verde, run `48707223360` (364 + 364 suites, 4410 + 4760 pruebas y 1 omitida).
    ~~**Sigue la 223**~~.
34. ~~**La 223: paquete de Claude Duet**~~ Hecha (`detail/S223-duet.md`; 2026-12-10/11): sin agentes; Opus `medium`, Fable
    de asesor una vez. Rama `fix/s223-duet`: `226c851e` (la prueba intermitente `s221-r9-884`: `Date.now` clavado
    hasta el toque; los mismos cuatro rojos sin `6c37e3e8`) y `a3f79ee9` (`R9-554`: Entypo+ y Font Awesome 4/5/6 en
    «Licencias de terceros», textos byte a byte de la fuente oficial). `R9-1` MEDIDO sin commit: el fix a secas no
    cambia nada (ERESOLVE) y al bundle solo entra `decode-uri-component` (high). `R9-1` y `R9-554` siguen
    `➡️ LANZAMIENTO`. **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0». Validate verde (729 suites, 9174 pruebas; lint 0 errores y 93 avisos; la 884 pasó a la primera).
    ~~**Sigue la 224**~~ (`_scratch/S224-PROMPT.md`). Mergeada al arrancar la 224 con el OK de Victor: `969c6979`,
    CI verde (run 48717122574, 365 + 364 suites).
35. ~~**La 224: Gradle y emulador**~~ Hecha (`detail/S224-gradle.md`; 2026-12-10, jueves, con el OK de Victor para no
    esperar al lunes): sin agentes; Opus `high`, Fable de asesor. Rama `fix/s224-gradle`: `3dfc4eee` y `812791a0`
    (docs: decisiones y R8), `e0d04ffe` (`R9-554` Maven: 268 bibliotecas en «Licencias de terceros», generador
    `scripts/build-android-licenses.js`, `scopeNote` nuevo). `R9-1` ACEPTADO (Victor). **R8 medido:** DEX de
    62,9 MB a 25,4 MB (−59,6 %) con `-dontoptimize`; arranque, lector y sync (inicio de sesión nuevo) bien en el AVD.
    `R9-554` sigue EN PARTE (`➡️ LANZAMIENTO`). **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0».
    Validate verde sobre `6ecda05f` (730 suites, 9184 pruebas; lint 0 errores y 93 avisos).
    En `main` con el OK de Victor: `fc41fd53` (ff, push), CI verde (run 48723816570, 365 + 365 suites); rama borrada.
    **Sigue la 225** (`_scratch/S225-PROMPT.md`; con Claude Duet en paralelo: §1b del prompt).

36. ~~**La 225: R8 encendido y el recorrido completo**~~ Hecha (`detail/S225-r8.md`; 2026-12-14): Opus `high`, Fable
    de asesor; 4 agentes (riesgos de R8, dinero con R8 en Fable, scripts de medida, URLs de licencias) y Claude Duet
    con ocho tareas (A a H; Victor las cargó a mano: Chrome no abre `claude.ai/duet`). Rama `fix/s225-r8`:
    `6a76ba7c` (subtítulo), `db980aab` (R8 en `app.json`), A (`e2c15b61`, `7e3db8f8`), `f6eee1fd`, F (`ef0934c7`
    a `cb22eecb`), C (`acf96190` R8 optimizado por plugin, `052afc30` rótulo del widget), E (`e75c7e8f` a
    `98b5d9a3`), `d99693af`. DEX 62,9 → 25,4 → 17,9 MB. Recorrido con R8 en el AVD: arranque A/B igualado (356 contra
    367 ms), lector, audio, pack, enlace, widget, sync con push, compra de prueba MX$17, licencias en release; 0
    errores. `R9-554` sigue EN PARTE (`➡️ LANZAMIENTO`). **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0».
    Duet D, G y H devueltas e integradas (§8 del detalle): el 25 % de Play es por métrica; 82 de 103 npm con texto.
    Validate verde sobre `94be2c6d`, con la H (737 suites, 9297 pruebas; lint 0 errores).
    En `main` con el OK de Victor: `4a7f80e8` (ff, push), CI verde (run 49453874223, 369 + 368 suites); rama borrada.
    **Sigue la 226** (`_scratch/S226-PROMPT.md`: integrar D, G y H; las decisiones de §8).
37. ~~**La 226: las reglas `-keep` de optimize y los textos del C/C++ de los `.so`**~~ Hecha
    (`detail/S226-keep.md`; 2026-12-14): Opus `high`, Fable de asesor; 9 agentes (uno Fable) y Claude Duet I, K y M (la N, revisora, preparada sin cargar al cierre).
    Rama `fix/s226-keep`: 7 reglas `-keep` y `shrinkResources` en `app.json` (`5e73f1a6`, `8a6219c1`); el ícono de la
    notificación (`2d03a128`, `R9-935` nuevo y arreglado); `R9-554`: Duet I y K, los 31 componentes C/C++ con texto,
    H4 a H6, `androidLicenses.json` regenerado (`a84599d9` a `59a4b708`). AVD: una notificación llegando (primera
    vez; `cmd alarm set-time` sin root), widget, lector, audio, enlace, sync, licencias; 0 errores. Reembolso de la
    compra de prueba hecho en Play Console a pedido de Victor. **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0».
    Validate verde sobre `50f954ee` (742 suites, 9340 pruebas; lint 0 errores y 95 avisos). Los 48 textos del manifiesto
    nativo re-bajados acá contra su URL (`_scratch/S226-reverificar.cjs.txt`): 48 de 48.
    **Sigue la 227** (`_scratch/S227-PROMPT.md`: la revisión de Duet N y lo que queda de R8).
38. ~~**La 227: Duet N y O integradas, los cabos de `R9-554` y el dinero bajo R8**~~ Hecha EN PARTE
    (`detail/S227-integracion.md`; 2026-12-15; cortada por Victor en una pausa): Opus `high`, Fable de asesor; 6
    agentes (A Fable) y Duet N y O. Rama `fix/s227-licencias` sobre `fix/s226-keep`: mc_dotprod fuera, avif r27,
    cpufeatures BSD-2, ThreadSafeQueue con cppblog, los 2 Maven con texto, pruebas sobre el JSON publicado,
    `androidLicenses.json` regenerado (`a0607ec3`). N: nada bloquea (M2 y B7 descartados con medida). O: R8 8.12.14
    < 8.12.19 (Android vitals ignora `r8.json`), 16 KB de las `.so` de AAR bien, Zero Tap Sign-In (abril 2027). AVD:
    hoja de ofrenda con optimizado; «Restaurar» = `PaymentPendingError` también sin optimizar (no R8).
    ⚠️ La contraseña del keystore de subida salió a Duet en un adjunto (§8). **P1 + P2 = 2**; «sin etiqueta: 0». Validate verde
    sobre `d4a52fb7` (743 suites, 9346 pruebas; lint 0 errores y 95 avisos).
    **Sigue la 228** (`_scratch/S228-PROMPT.md`).
39. ~~**La 228: el dinero con R8 optimizado, el código 20 y las decisiones de la 227**~~ Hecha
    (`detail/S228-dinero-y-decisiones.md`; 2026-12-15): Opus `high`, Fable de asesor; 3 agentes de solo lectura
    (código 20 Fable; AGP y Zero Tap Opus) y Duet P (revisora de la 227) y Q (lectora). P: 3 medios sostenidos acá (cpufeatures r27 contra r27b; su NOTICE Apache-2.0 está en SU carpeta, aunque lo compilado es BSD-2; la scopeNote omite el C/C++ de .so de npm): el merge espera a la 229. Rama
    sin código nuevo (solo docs). Dinero con optimizado MEDIDO: donación (compra, consumo, cancelación, reembolso),
    compra de `ofrenda_2`, derecho, arranque en frío, restauración automática; 0 errores R8. El código 20 de
    «Restaurar» es el 7651 del backend (la `ofrenda_1` del 15/12 que Google sigue entregando), no un pago pendiente;
    «Restaurar» con éxito sin medir (pide otra cuenta Google; no es de R8). Victor: el merge espera a Duet P; R8: mirar
    Android vitals primero; Zero Tap: control el 2027-02-01. **P1 + P2 = 2**; «sin etiqueta: 0».
    **Sigue la 229** (`_scratch/S229-PROMPT.md`: M1 a M3 de Duet P y el merge).
40. ~~**La 229: M1 a M3 de Duet P y el merge de la 226 + 227**~~ Hecha (`detail/S229-licencias-merge.md`;
    2026-12-15): Opus `high`, Fable de asesor; 3 agentes (`scopeNote` y bajos Opus; M2 a ciegas Fable; revisor Opus) y
    Duet S (autora de la `scopeNote`) y R (revisora). M1: cpufeatures `ndk-r27` (`9652d012`, tag medido) con prueba de
    versión, build y commit contra su `from`; M2: sigue `BSD-2-Clause` (evidencia en el `note`); la `scopeNote`
    conciliada (agente + Duet S) y corregida por los dos revisores. **Merge `--ff-only` con el OK de Victor: `main` =
    `85034975`**, push hecho, CI verde (run 49630171376); `R9-554` ✅. Victor: keystore resuelto (adjunto borrado, contraseña cambiada). Validate
    verde (744 suites, 9350 pruebas). **P1 + P2 = 2**; «sin etiqueta: 0».
    ~~**Sigue la 230**~~ (`_scratch/S230-PROMPT.md`).
41. ~~**La 230: las reglas con LWW de `R9-136` y las piezas (3) y (4) de `R9-126`**~~ Hecha EN PARTE
    (`detail/S230-reglas-lww.md`; 2026-12-15; cortada por el límite, la §4 del detalle se completó en la 231):
    principal Fable 5.2. Ola 1, medición sin tocar `src/` (F1, F2, F3, O1, O2, O3); Duet D1 (el borrador y el arnés);
    ola 2, autores E (el motor), S (los sellos) y R (las pruebas de las reglas); ola 3, revisores Fable revA (las
    reglas) y revB (el motor y los sellos): «no bloquea». Rama `fix/s230-reglas-lww` desde `aba85103`: el arnés
    `npm run test:rules` (emulador de Firestore, fuera de `validate`), `firestore.rules.draft` con LWW, reloj sano y
    topes que no bloquean una lápida, `nextUpdatedAt` en resaltados, favoritos, tarjetas y notas, y el motor ante
    `permission-denied` en cinco piezas. `R9-203` re-medido (F2). Nada publicado.
42. ~~**La 231: el triaje de Duet D2 y D3, las decisiones y el cierre de docs de la 230**~~ Hecha
    (`detail/S230-reglas-lww.md` §6 y §8; 2026-12-15): principal Fable 5.2 `high`; agentes P1 y P2 (Fable `high`) y
    docs (Opus `medium`). Carriles P1 (la negación) y P2 (los sellos): cada hallazgo
    de D2 corrido en jest contra `6d0359b5` y fijado como HUECO (`7827f779`, `71dee3b2`; sin tocar `src/`). D3:
    acortar unas etiquetas fuera de tope (`22ad41f0`), el encabezado del borrador (`edd3ab1e`), M04 muere
    (`35374d39`), `firebase-tools` exacto (`b0c41b20`). El detalle de la 230 completo (`5e3c9862`). Nuevos:
    `R9-936` a `R9-947` (`R9-937` aceptado; los demás `➡️ LANZAMIENTO`, H2).
    **El motor no se tocó en la 231.** Rama: 55 commits sobre `aba85103` hasta `5e3c9862`; `npm run test:rules` 249
    de 249; `NODE_ENV=development npm run validate` exit 0, 754 suites, 9 550 de 9 550 (medido en `71dee3b2`).
    **Nada publicado.** Mergeada a `main` y pusheada al cierre (`4704cdd8`; Victor: «Push de la rama; merge si el
    CI sale verde»; run `49722867884`, los 5 jobs verdes). Duet D5 (autor) volvió y entró: el lanzador sale 2 si no
    se probó nada, `--mutant` en vez de la variable heredada, corta con las señales, y el job de CI `rules`, que
    corrió ahí por primera vez (249 de 249). Duet D4 (revisor de las reglas finales) volvió tras el merge: 82
    mutantes sin vivos que no sean equivalentes, y dos números más, `R9-946` y `R9-947` (compuerta H2); D6 (lector
    de estos docs), listo para cargar. **P1 + P2 = 2** (`R9-126`, `R9-136`); 20 abiertos y 2 sin verificar de 947,
    todos con etiqueta (17 Lanzamiento, 5 En vivo); «sin etiqueta: 0».
    **Sigue la 232** (`_scratch/S232-PROMPT.md`; principal Opus, sin Fable: Victor, 2026-12-15, el uso semanal de
    Fable iba en 72 % el martes y hasta el lunes 21 va solo lo indispensable): lo que no es sync (Duet D6, D7 y D8;
    las filas de pruebas de reglas que faltan; `R9-945`). **Después, la 233** (`_scratch/S233-PROMPT.md`; Fable,
    desde el lunes 2026-12-21): arreglar en el motor `R9-936`, `R9-938` a `R9-944` y `R9-946`, con revisores Fable.
    Ningún build desde `main` hasta la 233.
43. ~~**La 232: lo que no es sync de la 231 (Duet D6, D7 y D8)**~~ Hecha (`detail/S230-reglas-lww.md` §9; 2026-12-16):
    principal Opus 5.5 `high`, sin agentes; asesor Fable dos veces (Victor lo puso con `/advisor fable`). El código
    de Duet (Opus 5.5), revisado acá línea por línea; el principal sumó dos filas de prueba y un tipo (`7a9dd660`, `d1fb13c9`). D6 (lector de los docs de la 231): lo cierto, corregido
    (`b141c7cf`: el plan de vuelta atrás publica una copia de las 9 líneas vivas, `R9-946` en el piso de build, App
    Check en las compuertas). D7 (autor, `99eaee3e`): las filas de reglas que faltaban, `R9-947` fijado como está
    hoy, y `f3PendingWrite` sin plazos (10 de 10 seguidas); cada fila vista fallar con su mutante. D8 (autor,
    `1b112999`): `R9-945` ✅, el tope en la interfaz (en jest; el AVD no: su APK debug era de 2026-09 y la app guarda
    archivos de Firebase Auth; queda en PENDIENTES-EN-VIVO). D9 (revisor independiente de D7 y D8) y D10 (lector de estos docs): armados, para cargar en la 233. **El motor no se tocó.**
    `npm run test:rules` 262 de 262. Jest: 759 archivos de prueba en `d8097c61`; la cuenta de 9 591 de 9 591 está
    solo en `_scratch/S233-PROMPT.md`, sin el sha en que se midió. **Nada publicado.** **P1 + P2 = 2** (`R9-126`, `R9-136`); 19 abiertos y 2 sin
    verificar de 947, todos con etiqueta (16 Lanzamiento, 5 En vivo); «sin etiqueta: 0».
    **Sigue la 233** (`_scratch/S233-PROMPT.md`; Fable, desde el lunes 2026-12-21): los arreglos del motor
    (`R9-936`, `R9-938` a `R9-944`, `R9-946`), lo que pide sync de `detail/VISTOS-SIN-NUMERO.md` (232) y el triaje de
    D9 si volvió. Ningún build desde `main` hasta que los arreglos de la 233 estén mergeados.
44. ~~**La 233: los arreglos del motor (sellos y negación)**~~ Hecha y MERGEADA a `main` (`eded93fc`, con el OK de Victor; CI run `49872257599`, 5 jobs verdes, `rules` 268 de
    268; la rama se borró; detalle
    en `detail/S230-reglas-lww.md` §10; 2026-12-16): principal Opus 5.5 `high`, asesor Fable pocas veces, unos 30
    agentes Opus (carriles A a G de autor, un verificador por número con revert y mutación, lectores, docs) y UN
    revisor Fable (8 puntos, «no bloquea»; vio una regresión de `R9-938`, arreglada en `861d0b6c`). Duet: D9 y D10
    (de la 232) triados y lo cierto arreglado; D11 y D12, lecturas adversarias del motor, triadas. ✅ `R9-936`,
    `R9-938` a `R9-944` (`R9-939` en tres rondas), `R9-948` (nuevo: el pliegue de notas) y `R9-950` (nuevo: dos
    motores montados, anterior a la 233); `R9-945` con los arreglos de D9. `R9-946`: opción A (el candidato,
    descartado por lo medido; decide la auditoría, que corre ANTES de cortar el build piso). Nuevos ➡️:
    `R9-949` (Victor: «que el respaldo gane igual», próxima sesión de sync), `R9-951` (el relevo al revés) y
    `R9-952` (lo que pasa los topes sin la interfaz, atado a la auditoría). Jest entero en `f5c9c5da`: 762 suites,
    9 730 de 9 730; `npm run test:rules` 268 de 268. **Nada publicado.** **P1 + P2 = 3** (`R9-126`, `R9-136` y `R9-953`, nuevo: las hojas sin scroll, visto en el AVD); 16
    abiertos y 2 sin verificar de 954, todos con etiqueta; «sin etiqueta: 0». El AVD (`R9-945` en vivo, sin cuenta,
    nada llegó a Firebase): visto lectio y colecciones; lo demás, no alcanzable por `R9-953` y `R9-954` (el editor
    se cerró solo con una nota de 200 000).
    **Sigue:** la 234 (`_scratch/S234-PROMPT.md`):
    `R9-949` y `R9-951` en el motor, con revisión; y, sin sync (Duet de autor), `R9-953` y `R9-954`.
45. ~~**La 234: el restore («el respaldo gana igual»), el relevo al revés y los VISTOS de borrado**~~ Hecha en la rama
    `fix/s234-restore` (sobre `main` `b015a970`; último commit de código `bc77f5fd`; **mergeada a `main`** (`ab185e3e`, con el OK de Victor; CI verde, run `49921923275`: 388 + 388 suites, reglas 268); detalle en
    `detail/S230-reglas-lww.md` §11; 2026-12-16): principal Opus 5.5, agentes Opus (M1 a M4 midieron el restore antes
    de escribir, autores por número, un verificador por número con revert y mutación) y UN revisor Fable («no
    bloquea»; su H1, el oyente caído que contaba como «confirmado», arreglado en `df221388`). Duet: D13 (autor de
    `R9-953`, lector de `R9-954`) y D14 (lector del restore). ✅ `R9-949` (la espera a la nube con plazo de 15 s, el
    piso por doc, el sello por doc, las lápidas del pliegue con su piso y el aviso), `R9-951` (sin sesión, preguntar
    a los motores del dueño), `R9-953` (las hojas con tope y scroll), la ronda 4 de `R9-939` (los dos VISTOS de
    borrado de la 233) y `R9-955` (nuevo, P2: el sello del alta de nota antes del `await intend`). Nuevo ➡️:
    `R9-956` (el viejo desmontado antes de leer al dueño; con `R9-781`). Jest entero en `7e97e0e1`: 771 suites, 9 829
    de 9 829; en el cierre, `NODE_ENV=development npm run validate`: 776 suites, 9 846 de 9 846; reglas 268, sin cambios. **Nada publicado.**
    **P1 + P2 = 2** (`R9-126`, `R9-136`); 14 abiertos y 2 sin verificar de 956, todos con etiqueta; «sin etiqueta:
    0». **Sigue:** **la 235 abre con el AVD**
    (`detail/PENDIENTES-EN-VIVO.md`, 234): `R9-953` F1 y F2, `R9-954` (Perfetto con el plan de D13), lo de `R9-945`
    que no se alcanzó y la espera de 15 s de `R9-949` en el aparato (con cuenta: decidir con Victor cuál).
46. ~~**La 235: lo en vivo de la 234 en el AVD y Duet D15 a D17**~~ Hecha en la rama `fix/s235-en-vivo` (sobre `main`
    `4b12f470`; último commit de código `fac25cb2`; `validate` verde: 780 suites, 9 888; MERGEADA: `dc5a3aa2`, CI verde run 49966209316; detalle en `detail/S230-reglas-lww.md` §12;
    2026-12-16): principal Opus 5.5, asesor Fable (pocas veces), agentes Opus (5 carriles de AVD, una sonda de
    VISTOS, el ensayo del respaldo, el revisor de D16, el triaje de D15, dos de docs). En vivo (MEDIDO): `R9-953`
    general bien; F2 ✅ (Duet D16, `ee4c700a`, visto: chips a la vista con teclado); F1 P3 (no se da en 360×800 dp;
    decidido arreglar con D18); `R9-945` todo visto; `R9-954`: una tecla con 100 000+ y la pantalla de Inicio montada
    (el brillo de `ShimmerCard`, CONFIRMADO; el markdown no es la causa); `R9-949` con la cuenta del AVD: sin red,
    «Conectando…» ~16-18 s y el aviso visto (con red, un piso). Nuevos ➡️: `R9-957`, `R9-958` (sync, P3) y
    `R9-959` (Inicio anima oculto, CPU). D15: 0 ciertos nuevos; D17: 20 de docs, aplicados. Reglas 268; jest de la
    base 776 suites, 9 846. **Nada publicado.** **Sigue:** el OK de Victor para mergear (§8); la 236 con Duet D18
    (F1) y D19 («Pausar Inicio oculto»), su revisión y lo en vivo; la sesión de sync (`R9-957`, `R9-958`, con
    Fable desde el lunes 2026-12-21).
47. **La 236: Duet D18 y D19 de vuelta, lo en vivo, y una segunda tanda chica sin sync** Hecha en la rama
    `fix/s236-inicio-y-f1` (sobre `main` `7d80555a`; último commit de código `637f461b`, en la 237; **MERGEADA**
    con el OK de Victor: `main` = `0c2e7068`, CI verde run 50103590738, rama borrada; detalle en
    `detail/S230-reglas-lww.md` §13; 2026-12-16 y 17, terminada en la 237): principal Opus 5.5 `high`, asesor Fable pocas veces, agentes Opus
    (AVD en debug y en release, inventario, geometría, triaje, los revisores de D18, D19, D21, D22, D23 y `28105c19`). Duet D18 a D24 de autor o lector.
    ✅ `R9-954` y `R9-959` («Pausar Inicio oculto», D19, `e3f18b27`; MEDIDO: con Inicio montado y una tecla, 6 de 6
    vivas contra 6 de 6 SIGABRT de la base del mismo día; 0 commits por cuadro con Inicio oculto en debug y en
    release; `R9-959` P3 confirmada en release, ~7 puntos de un núcleo), F1 de `R9-953` (D18, `5ed3f59f`; VISTO: a
    767 dp la X cierra al primer toque). Sin número: el lector de la 221 y su regresión D20-A (encontrada por el
    lector adversario D20 y arreglada antes del merge), la cabecera a letra 2,0 (194g), las pruebas de licencias
    (227), el aviso de lectio (`R9-945`), el arnés de Inicio (D21) y el barrido latente de `ShimmerEffect` (D22). H2
    de `R9-949`: preparado y no corrido (la app sin sesión en el AVD de la cuenta; Victor: «Dejarlo para otra
    sesión»). Reglas 268; jest de la base 780 suites, 9 888; `validate` del cierre (sobre `95dc72d7`): verde, 789 suites, 9 949. **Nada publicado.** **P1 + P2 = 3** (`R9-126`,
    `R9-136` y, desde la 237, `R9-960`); 16 abiertos y 2 sin verificar de 960, todos con etiqueta; «sin etiqueta: 0».
    Segunda vuelta de Duet, antes del cierre: D23 (`f9f807a8`, `c73eeade`, `22c33407`; el salto de la hoja al
    reabrir, mejorado y no eliminado: VISTOS 236) y D24 (lector adversario de la segunda tanda: una regresión más del
    resaltado, D24-A, y B, anterior; arreglados en `28105c19`, pruebas `8a9118f9`; `CAP_NOTICE_MS` a
    `syncedFieldCaps`, `1015e690`). En la 237, el revisor independiente de `28105c19`: «acepto con cambios»; R7
    (P2, regresión del arreglo de D24-B en la rama: el ✕ borraba una selección hecha durante sus lecturas)
    arreglado en `637f461b`, pruebas `66dc24d0`; R8 (P3, anterior) a VISTOS 236; Victor: «Arreglarlo». `validate` sobre `637f461b`: verde, 790 suites,
    9 957. La cabecera y el aviso de lectio: sí (Victor, con el asesor). Duet D25: 0 regresiones de la rama y
    `R9-960` (P2, anterior: el «Eliminar» del diálogo del ✕ quita otra selección); D26: 16 hallazgos de docs,
    aplicados. Victor: «Merge y push». **Sigue:** la 237c (`_scratch/S237c-PROMPT.md`): `R9-960` y R8 (con revisor),
    el arnés de D27, y lo que Victor eligió de D28 (C+D+E) y D29 (tope 1,2; «Badges»); la sesión de sync (`R9-957`, `R9-958`, con Fable desde el lunes 2026-12-21); H2 y la
    cuenta del AVD, en la próxima sesión con el AVD (`detail/PENDIENTES-EN-VIVO.md`, 236).
48. **La 237c: `R9-960` y R8, el arnés de D27, los logros (D28) y las pestañas (D29)** Hecha en la rama
    `fix/s237c-lector-y-pestanas` (sobre `main` `6e18cf4c`; último commit de código `03f55623`; sin mergear;
    detalle en `detail/S230-reglas-lww.md` §14; 2026-12-17): principal Opus 5.5 `high`, asesor Fable tres veces,
    agentes Opus (dos autores, tres revisores, una migración, un carril de AVD, un autor del final). ✅ `R9-960`
    (`53b8cdea`; revisor: «acepto»). Sin número: R8 (`0a2be7fe`; el revisor encontró dos regresiones P3 del propio
    R8 y las arregló, `b46ab161`, `50af04ac`), D28 C + D + E (el logro es un toast que espera su turno, varios en
    uno, el lector no avisa tapado; el revisor encontró «Ver» muerto desde una pestaña, P2 de la rama, arreglado
    `c6b6ff7f`; «Ver» de un logro abre su detalle, `28d9faca`; las ventanas del reproductor tapan, `03f55623`), D29
    (tope 1,2 en la etiqueta, `395c0625`) y «Badges». El arnés de D27 (revisor: «acepto»; la suite de D25 migrada,
    `ecc60af0`). VISTO en el AVD: logros A1-A4, A6-A8, pestañas enteras a 2,0 en 360 y 427 dp; nuevos en VISTOS
    237c (el toast bajo la barra de estado, 3 nombres a 2,0, 49 versículos en 62 s). `validate` (por partes; jest con 4 workers): verde, 798 suites, 10 005; reglas 268.
    **Nada publicado.** **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0». **Sigue:** Duet D30 (lector
    adversario de la rama, `_scratch/S237c-duet/D30/`) y la 237d (`_scratch/S237d-PROMPT.md`); lo de Victor (§8, 237c); el OK de merge; la sesión de sync
    (`R9-957`, `R9-958`), la 238, con Fable desde el lunes 2026-12-21.
49. **La 237d: Duet D30 de vuelta, el AVD corto y lo que D30 encontró** En la misma rama (punta de código `3ae33349`;
    mergeada en `1ef0d0fc`, CI verde (run 50164504306); detalle en `detail/S230-reglas-lww.md` §15; 2026-12-17): principal Opus 5.5 `high`, asesor Fable
    seis veces, agentes Opus (un carril de AVD en dos fases, un autor, un revisor). D30: 5 hallazgos bajos; D30-1
    (la relectura que falla despinta, de la rama) `cbe10940`, D30-2 (anterior) `796f9ab8`, D30-5 (doble vibración)
    `5f1c8e55`; revisor: «acepto», guardas `3ae33349`. AVD: «Ver», las ventanas del reproductor y 2 logros a 2,0,
    VISTOS; el pintado de 49 versículos no es de la rama (corridas contiguas). Victor: «Awards», «y N más»,
    toasts con inset (rama siguiente), ✕ sí, A5 como E. `validate` (por partes): verde, 802 suites, 10 018; reglas 268. **Nada
    publicado.** **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0». **Sigue:** la 237e (`_scratch/S237e-PROMPT.md`): la rama
    siguiente de aspecto, su AVD y el pintado en release; la 238 (sync, con Fable desde el lunes 2026-12-21).
50. **La 237e: la rama chica de aspecto y su AVD** (`fix/s237e-aspecto`, punta de código `8253f200`; mergeada en
    `1f7de09c`, CI verde (run 50192136448); detalle en
    `detail/S230-reglas-lww.md` §16; 2026-12-17): principal Opus 5.5 `high`, asesor Fable dos veces, agentes Opus (un
    revisor de `Toast.tsx`, dos carriles de AVD). «Awards»; «y N más» y, por Victor, solo la cuenta desde letra 1,5;
    los toasts con el inset real (VISTO bajo la barra, también dentro de un Modal); la tarjeta sin vibrar (VISTO); el
    detalle de un logro bloqueado con texto verdadero (Victor; VISTO). El pintado en release: de golpe y ~10 s en
    `main` de antes y en la rama (con un juego abierto en Windows). `validate` (por partes): verde, 806 suites,
    10 048; reglas 268. **Nada publicado.** **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0». **Sigue:** la
    238 (sync, `R9-957` y `R9-958`, con Fable desde el lunes 2026-12-21 a las 6 PM; `_scratch/S238-PROMPT.md`).
51. **La 238: la sesión de sync** (`fix/s238-sync`, sobre `main` `bdb0144d`; punta de código `32a4ea43`; **MERGEADA**
    con el OK de Victor: `main` = `74dec9b4`, CI verde (run 50210038982; 808 suites, reglas 268), rama borrada; detalle en `detail/S230-reglas-lww.md` §17; 2026-12-17, por decisión de Victor y no el lunes 21):
    principal Fable 5.2 `high`, asesor Fable dos veces, dos verificadores Opus con mutantes. ✅ `R9-957`
    (`0df8351e`: `ownClock` suma `ownStamps`) y ✅ `R9-958` (`0e6623cb`: un borrado anunciado sin poder leer la
    fila deja `deleteSeen` con la marca de la copia del otro, capturada AL ANUNCIAR; el diseño, decidido por el
    principal, en §17). MEDIDO antes de diseñar: `R9-958` era más ancho (basta un borrado sin lectura) y tenía un
    caso inverso sin número (la copia que llega después del anuncio: el arranque sellaba por encima del camino vivo y
    borraba una copia que nadie vio); el mismo arreglo lo cierra. Los dos verificadores: «acepto con cambios», solo
    pruebas (14 y 31 mutantes; 19 filas suyas). Residuos P3 medidos y sin número (VISTOS 238): dos motores, el
    parpadeo de arranque, lecturas fallidas del disco. `validate` (por partes): verde, 808 suites,
    10 109; reglas 268, sin cambios. **Nada publicado.** **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta:
    0». **Sigue:** la 239 (`_scratch/S239-PROMPT.md`): preparar la auditoría
    de producción (H2, solo lectura; nada se lee de producción sin el sí de Victor).
52. **La 239: el guion de la auditoría de producción** (`fix/s239-auditoria`, sobre `main` `9074ac68`; punta de
    código `79c89be9`; **MERGEADA** con el OK de Victor (ff): `main` = `26cabf5c`, CI verde (run 50217545612;
    reglas 436), rama borrada; detalle en `detail/S230-reglas-lww.md` §18; 2026-12-17): principal Opus 5.5
    `high`, asesor Fable dos veces, un revisor Opus. `scripts/auditoria-firestore.cjs` (conteo y barrido; una
    consulta sin tipo acotada a `users`, lista blanca de tres URL de lectura, tope duro de lecturas, `--desde`
    para seguir, rutas solo en el archivo) y `rules-tests/auditoria.rules.test.ts` (168 filas; el oráculo del
    borrador). El revisor: nada bloquea; cuatro arreglos hechos (H1 a H4). **Con el sí de Victor, en producción (solo
    lectura, `cli`): conteo 87 docs (1 lectura), barrido COMPLETO (88 lecturas, 4 usuarios): 0 hallazgos.** Los
    tres (`R9-946`, `R9-947`, `R9-952`) siguen ➡️ LANZAMIENTO: la auditoría se repite antes del build piso y al
    publicar. Duet D31 preparado (`_scratch/S239-duet/D31/`), sin cargar (el asesor: no hace falta ahora). `validate` por partes: verde (808 suites, 10 109; sin cambios en `src/`); reglas 436 de 436 (268 + 168).
    **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0». **Sigue:** la 240 (`_scratch/S240-PROMPT.md`): `R9-240` en nativo (el orden rechazo / take-back y
    ack / copia del otro, con un debug contra el emulador de Firestore), compuerta H2.
53. **La 240: `R9-240` medido en nativo** (`fix/s240-r9-240`, sobre `main` `3cf822a3`; **MERGEADA** con el OK de Victor (ff):
    `main` = `6d4cd3e1`, CI verde (run 50229628460; reglas 436), rama borrada; solo docs y `_scratch/S240/`;
    nada de `src/`; detalle en `detail/S230-reglas-lww.md` §19; 2026-12-17): principal Opus 5.5 `high`, asesor
    Fable dos veces; sin agentes ni Duet (un AVD, en serie). Una sonda que reemplaza la app en el APK debug, contra
    los emuladores de Firestore (el borrador bajo el id real) y de Auth, con un proxy que retiene el tráfico; nada de
    producción. **El orden NO es el del mock:** (a) la copia del otro después del ack, 0 de 110 al revés; (b) el
    rechazo antes que la reversión, 0 de 240 al revés; pero (b′) con 300 docs o más en la vista el eco de la
    escritura rechazada llega ENTRE los dos (hasta 20 de 20) y consume la anotación de `R9-243`; (c) el eco de W1
    después del ack de W2, 2 de 20 con 1500 docs; (d) con las reglas vivas, el `removed` de mi eco bajo el piso
    después de su ack, 17 de 20. El mecanismo: RNFirebase serializa cada snapshot entero en un hilo por listener y
    la respuesta del `set` lo adelanta. Las tasas son con el emulador en localhost; con ~120 ms de ida y vuelta
    (latencia en el proxy, solo lo local vale) (b′) y (c) dieron 0 de 40 cada uno. ¿Productor en el motor de hoy
    para (d) y para (b′) con reversión `removed`? Sin leer: paso 0 de la 241. `R9-240` sigue abierto, ahora
    verificado, ➡️ LANZAMIENTO; `R9-243` lleva nota; nada numerado hasta medir el daño en el motor. `validate` por
    partes: verde (808 suites, 10 109; sin cambios en `src/`); reglas 436 de 436. **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0».
    **Sigue:** la 241 (`_scratch/S241-PROMPT.md`): la sesión de sync de `R9-240` con Fable (lunes 21 desde las 6 PM,
    o antes con el OK de Victor).
54. **La 241: la sesión de sync de `R9-240`** (`fix/s241-r9-240`, sobre `main` `1722bfca`; SIN mergear: espera el OK
    de Victor; detalle en `detail/S230-reglas-lww.md` §20; 2026-12-18): principal Fable 5.2 `high` (Victor: «Seguir
    con Fable ahora»), asesor Fable tres veces, cuatro lectores Opus al arrancar (los productores, la fuente del
    puente, las entradas viejas) y un revisor de sync Fable; Duet no (todo es sync). **Paso 0:** (c) tiene productor;
    el orden de (b′) también (un campo sobre el tope, con el borrador), pero su daño pide un reloj mío bajo el piso
    con un conflicto retenido, que hoy nadie produce; (d), solo una entrada vieja de la cola con las reglas vivas.
    **Paso 1:** el mock entrega ahora en el orden del puente (`mockSnapshotLine`; el archivo entero con
    `SYNC_MOCK_SNAPSHOT_LAG=3`, `RECETAS.md`); medido: (c) da «w2 mío | w1 mío» y, tras reiniciar, «w3 mío | w2 mío»;
    con (b′) y (d) sobre sus productores, lo visible no cambia. **Paso 2:** el envoltorio pasa el `hasPendingWrites`
    de cada doc (`08c5d127`) y `noteArrived` toma por mía una entrega `added`/`modified` que lo trae (`e83368c3`);
    cada prueba vista caer sin su pieza; con lag, `R9-189` y `R9-209` pasan también. (b′) y (d): sin arreglo, tres
    filas HUECO y VISTOS. **El revisor: «acepto» los tres commits**, 7 mutantes (uno equivalente), y **midió tres
    filas más, todo sobre el piso: `R9-961`** (una copia levantada antes de mi escritura que llega tras su ack retira
    su sello: «lo mío contra lo mío», o con keepTheirs el teléfono y la nube en versiones distintas, en silencio; P3,
    ventana angosta, abierto, ➡️ LANZAMIENTO: decide Victor, §8). `R9-240`: ✅ arreglado. `validate` por partes:
    verde (808 suites, 10 121; reglas 436 de 436). **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0». **Sigue:** el OK de
    merge de Victor y su decisión sobre `R9-961`; la 242 (`_scratch/S242-PROMPT.md`).

Lo de abajo es el registro de antes.

**Qué queda:** `node DOCS/REVIEW_2026-09/tools/validar-estado.cjs.txt`. Al cierre de la 142: 274 abiertos de 573
(ningún P0, 20 P1, 92 P2, 161 P3 y el aviso `R9-1`), 2 sin verificar que piden emulador (`R9-177`, `R9-240`), 285
arreglados y 12 aceptados. De los abiertos, 113 son de `R9-1`..`R9-409` (los 20 P1); la lista por severidad y área
está en `detail/S142-conciliacion.md` §3.

**Lo siguiente: la fase de ARREGLOS**, una tanda por sesión, en un chat nuevo, en la terminal, con Fable 5.2 como
principal y sin agentes. El mensaje de la primera está en `_scratch/S144-PROMPT-arreglos.md`. Cada tanda: la entrada
leída entera, la reproducción con el productor real, la prueba vista fallar sin el arreglo, la matriz de vecinos y
el `grep` de quién consume el valor (§5). Al cerrar un hallazgo: `✅ ARREGLADO` con el sha en su entrada, y el TSV
regenerado.

**El orden de las tandas (decidido por Claude el 2026-11-12, por delegación de Victor: «mis decisiones las dejo a
tu mejor consideración»; Victor puede cambiarlo cuando quiera).** El criterio: primero los P1, que son todos
viejos; entre ellos, el dinero, después lo que pierde datos en silencio, después lo que bloquea el lanzamiento, y
al final lo visible y lo barato. Los P2 viejos entran en la tanda de su área; no abren tandas propias.

- **Tanda V1 — dinero (4 P1).** `R9-16` (`restore()` confunde «sin compra» con «falló la red»), `R9-17`
  (`purchaseUnlock` da `success` sin mirar el entitlement), `R9-18` (el pago pendiente, OXXO o SPEI, se muestra
  como fallo) y `R9-19` (`DonationSheet` sin `alreadyOwned`). Con ellos, del mismo servicio: `R9-135` (P2). Va
  primero porque le pasa a quien paga, y porque es un solo archivo de servicio y dos hojas. Su revisión de diff va
  aparte. `R9-119` no entra: de quién es el premium sigue en la §8; solo se corrige el docstring que miente.
  **Hecha en la sesión 144** (`detail/S144-arreglos-dinero.md`), sin medir en vivo; su revisión es la 145.
  `R9-135` reproduce y no entró: su arreglo cambia de quién es el premium.
- **Tanda V1b — de quién es el premium (2 P2, decididos en la §7).** `R9-119` (el anónimo que nace tras cerrar
  sesión ya no se enlaza a RevenueCat) y `R9-135` (el enlace de una cuenta que llegó antes de `initialize()`, o
  cuyo `logIn` falló, se reintenta). Va en la sesión 146, antes de la V2, junto con lo que deje la revisión de la
  145: es el mismo servicio, y así los dos diffs de dinero se cierran seguidos. Con el `AuthProvider` y el
  servicio reales; la matriz: cerrar sesión con y sin premium, otra cuenta en el mismo aparato, el canje de un
  código siendo anónimo, el arranque en frío, y «Eliminar cuenta» (se mide; no está decidido).
  **Hecha en la sesión 146** (`detail/S146-arreglos-premium.md`), sin medir en vivo; su revisión es la 147, y la V2
  pasa a la 148. `R9-119`, arreglado. **`R9-135`, EN PARTE, y sigue abierto:** entró el reintento de un `logIn` que
  falla al cambiar de cuenta; la raíz (enlazar al terminar `initialize()`) y el enlace tras pasar de anónimo a
  Google NO entraron, y esperan la medición con la cuenta de Google de prueba (§7). Con ella entraron `R9-574`,
  `R9-579` y `R9-578`; `R9-575`, `R9-576` y `R9-577` (P3) siguen abiertos. «Eliminar cuenta» quedó medido y pasa
  a la tanda V4.
- **Lo que dejó la revisión de la 147: `R9-580` (P2) va PRIMERO en la 148, antes de la V2.** Es una regresión de
  `R9-119`: la compra de una cuenta nueva nacida del anónimo tras un cierre de sesión queda en la cuenta que
  salió. Su arreglo es la segunda pieza pendiente de `R9-135`, acotada (enlazar tras el `linkWithCredential` solo
  si RevenueCat no está en un `$RCAnonymousID`): da igual con los dos supuestos y no espera la cuenta de prueba.
  Con él, del mismo archivo: `R9-581`, `R9-582`, `R9-583` y las pruebas de `R9-584` (P3).
  `detail/S147-revision-del-diff-s146.md`.
  **Hecha en la sesión 148** (`detail/S148-arreglos-r9-580.md`), sin medir en vivo: `R9-580`, `R9-581` y `R9-583`
  arreglados. **`R9-582` y `R9-584` siguen abiertos:** la 149 revisa este diff, y después van ellos, antes de la V2.
  **Revisada en la sesión 149** (`detail/S149-revision-del-diff-s148.md`): los tres arreglos se sostienen; tres
  hallazgos nuevos (P3): `R9-589` y `R9-590` van con `R9-582`, y `R9-591` con `R9-584`.
  **Hecha en la sesión 150** (`detail/S150-arreglos-r9-582.md`), sin medir en vivo: `R9-582`, `R9-589` y `R9-590`
  arreglados. **La 151 revisa este diff; después van `R9-584` con `R9-591` (las pruebas) y la V2.**
  **Revisada en la sesión 151** (`detail/S151-revision-del-diff-s150.md`): los tres arreglos se sostienen en lo que
  fijan sus pruebas; dos hallazgos nuevos (P3): `R9-592` (el canje con la sesión cambiando, que reabre las filas de
  `R9-582`) y `R9-593` (la compra con el `logIn` en vuelo). **La 152: `R9-584` con `R9-591` (las pruebas) y, si cabe,
  `R9-592` (el mismo archivo); después, la V2.** `R9-593` va con la pieza abierta de `R9-135`.
  **Hecha en la sesión 152** (`detail/S152-arreglos-pruebas.md`), con 6 agentes, sin medir en vivo: `R9-584`,
  `R9-591` y `R9-592` arreglados; un hallazgo nuevo, `R9-594` (P3). **La 153 revisa este diff; después, la V2.**
  **Revisada en la sesión 153** (`detail/S153-revision-del-diff-s152.md`), sin agentes: se sostiene; ningún hallazgo
  nuevo; dos frases de `R9-594` corregidas. **La 154: la V2.**
- **Tanda V2 — sync que pierde en silencio (4 P1).** `R9-128` (un apply remoto que falla y el cursor avanza), con
  `R9-132` (P2, la misma forma en subrayados); `R9-37` (el listener huérfano); `R9-127` (el `skipNextBulkPush` sin
  uid); y `R9-126` (el push con reloj viejo), que es de diseño: se mide y se propone antes de escribirlo, y si no
  cabe, lleva su propia sesión.
  **Hecha EN PARTE en la sesión 154** (`detail/S154-arreglos-v2.md`), con 8 agentes, sin medir en vivo: `R9-128` y
  `R9-132` (`5296512b`) y `R9-37` (`253f0a9d`) arreglados, en `fix/s154-v2`. **`R9-127` sigue abierto:** el diff del
  agente 6 no entró (quita el skip de `deleteAccount`, la única red del camino de borrado). **`R9-126`, medido y
  propuesto** (opciones C, E, B, R y T). **La 155: `R9-127`** con el diseño del §5 del detalle (armar el skip solo si
  la limpieza y el borrado salieron bien, y que un «Migrar» explícito suelte el pendiente; antes, medir los dos
  casos sin pregunta con HEAD y con el diff del agente 6), **y la revisión del diff de la 154.** Después, `R9-126`
  opción C en su propia sesión (y E detrás); la B espera la decisión de la §8; la R va con la V4 (`R9-4`).
  **Hecha en la sesión 155** (`detail/S155-revision-y-r9-127.md`), sin agentes, sin medir en vivo: la 154,
  revisada (se sostiene); `R9-127` arreglado (`9757b8dc`). Dos hallazgos nuevos (P3): `R9-595` (un `apply*` que
  falla siempre clava el piso) y `R9-596` (el upsert de `memoryCards` resuelve antes del disco). **La V2 queda
  completa salvo `R9-126`.** **La 156: `R9-126` opción C, sola** (Victor, 2026-11-17). La revisión del diff de la
  155 va después.
  **Hecha en la sesión 156** (`detail/S156-r9-126-opcion-c.md`), con 5 agentes, sin medir en vivo: la opción C
  (`46ad0e93`, en `fix/s156-r9-126`), con la guarda de la cola sin leer y ampliada a los borrados. `R9-126` sigue
  abierto por E, B y R. **La 157: la revisión de los diffs de la 155 y la 156.** Después, la E.
  **Hecha en la sesión 157** (`detail/S157-revision-155-156.md`), con 5 agentes, sin medir en vivo: los dos
  diffs se sostienen sobre lo apilado (16 piezas y la matriz de vecinos, otra vez); C no rompe el push en vuelo ni
  los conflictos. Un hallazgo nuevo, anterior a los dos: `R9-597` (P3), con la tanda siguiente. **La 158: la E.**
  **Hecha en la sesión 158** (`detail/S158-r9-126-opcion-e.md`), con 3 agentes, sin medir en vivo: la E
  (`2e9b042b`, en `fix/s158-r9-126-e`), con el filtro de relojes y el envoltorio de `firestore.ts`. `R9-126` sigue
  abierto por B (§8), R (con la V4) y el push en vuelo. **La 159: la revisión del diff de la 158.** Después, la V3.
  **Hecha en la sesión 159** (`detail/S159-revision-del-diff-s158.md`), con 3 agentes, sin medir en vivo: la E se
  sostiene (piezas y matriz iguales; el envoltorio, medido con RNFB real). Dos nuevos (P3): `R9-598` y `R9-599`,
  con la próxima tanda de sync. **La 160: la V3.**
  **Hecha en parte en la 160** (`detail/S160-v3-arreglos.md`), sin agentes, sin medir en vivo: `R9-129` y `R9-131`
  (`501bb70a`), `R9-60` y `R9-117` (`90f67a46`), en `fix/s160-v3`. La raíz de `R9-30` tiene guarda (47 claves en
  `PENDING_R9_30`). **La 161: `R9-52` y después `R9-30`**, con el diseño del detalle §5 (de `R9-30`, la tanda 1).
  **Hecha en parte en la 161** (`detail/S161-v3-arreglos.md`), con 5 agentes, sin medir en vivo: `R9-52` en parte
  (las notas y la autoevaluación; quedan los `save*` de los bancos) y la tanda 1 de `R9-30` (13 claves), en
  `fix/s161-v3`. Nuevos: `R9-600` (P2) y `R9-601` (P3). **La 162: la tanda 2 de `R9-30` (la Mesa:
  `@prep_illustrations`, `@prep_self_review`, `@sermon_notes`) y los bancos de `R9-52`, con `R9-600`.**
  **Hecha en la 162** salvo `R9-30` (`detail/S162-v3-arreglos.md`), con 3 agentes, sin medir en vivo:
  `R9-52` y `R9-600`, cerrados; la tanda 2 de `R9-30` (ilustraciones y autoevaluación), en `fix/s162-v3`.
  `@sermon_notes` no es de la Mesa: va con las claves que no son de la Mesa. **La 163: la tanda 3 de `R9-30`
  (`@custom_plans`, `@together_groups`) y medir los borradores de la Mesa ante una restauración (detalle §5).**
  **Hecha en la 163** (`detail/S163-v3-arreglos.md`), sin agentes, sin medir en vivo: la tanda 3 de `R9-30` y
  `R9-602` (la Mesa relee con la señal), en `fix/s163-v3`. **La 164: la tanda 4 de `R9-30`, las claves de
  contenido que no son preferencias (`@sermon_notes`, `@devotional_draft`, audio, compartir, metas,
  `lastReadPosition`); detalle §6.**
  **Hecha en la 164** (`detail/S164-v3-arreglos.md`), con 3 agentes, sin medir en vivo: las 9 claves, en
  `fix/s164-v3`; `@sermon_notes` pasa tal cual y `lastReadPosition` va a `EXCLUDED`. **La 165: las 21
  preferencias de `PENDING_R9_30`, con la recomendación de `detail/S160-v3-arreglos.md` §5, y la promesa de
  `translations.ts:4176` al cerrar `R9-30`; detalle S164 §6.**
  **Hecha en la 165** (`detail/S165-v3-arreglos.md`), con 3 agentes, sin medir en vivo: las 21 preferencias,
  en `fix/s165-v3`; `R9-30` cerrado y la V3 completa. **La 166: la revisión del diff de la 165 (respaldo,
  audio y arranque: con emulador, por la regla de riesgo de abajo); después, la V4.**
  **Hecha en la 166: la revisión** (`detail/S166-revision-v3.md`), con 3 agentes y con emulador: los arreglos se
  sostienen salvo lo anotado; importar cambia idioma, versión y contraste en vivo sin reiniciar. Nuevos: `R9-603`,
  `R9-604` y `R9-605` (P2), y de `R9-606` a `R9-611` (P3); sumas a `R9-410` y `R9-439`. Con P2 nuevos, la regla
  «Según el riesgo» pide arreglos. **La 167: los arreglos de la revisión de la 166 (los 3 P2 y los P3 del mismo
  archivo), y después la V4.**
  **Hecha en la 167** (`detail/S167-arreglos-revision-166.md`), con 3 agentes, sin medir en vivo: de `R9-603` a
  `R9-611` cerrados, en `fix/s167`; nuevo `R9-612` (P3). **La 168: la revisión del diff de la 167 (audio y
  arranque: con emulador, por la regla «Según el riesgo»); después, la V4** (Victor, 2026-11-18).
  **Hecha en la 168** (`detail/S168-revision-del-diff-s167.md`), con 3 agentes y con emulador: los arreglos se
  sostienen; nuevos `R9-613` y `R9-614` (P3); suma a `R9-558`. Sin P2 nuevos: **la 169 es la V4.**
  **Hecha en la 169** (`detail/S169-tanda-v4.md`), con 3 agentes, sin nube ni emulador: `R9-25`, `R9-29` y
  `R9-24` cerrados en `fix/s169-v4`; nuevo `R9-615` (P3). `R9-136` y `R9-4`: propuesta en el §4 del detalle, sin
  aplicar. **La 170: la revisión del diff de la 169 (borrado de la cuenta y cola del sync).**
  **Hecha en la 170** (`detail/S170-revision-del-diff-s169.md`), con 3 agentes y con emulador: los arreglos se
  sostienen; nuevos de `R9-616` a `R9-619` (P3); suma a `R9-25`. Sin P2 nuevos: **la 171 es la V5.**
  **Hecha en la 171** (`detail/S171-tanda-v5.md`), sin agentes ni emulador: `R9-41`, `R9-40`, `R9-54`, `R9-55` y
  `R9-64` cerrados en `fix/s171-v5`; nuevo `R9-620` (P2, el resto de `R9-40`). `R9-51`: el diseño de la migración en el
  §3 del detalle, sin código. **La 172: la revisión del diff de la 171 (el tema y los planes, con emulador).**
  **Hecha en la 172** (`detail/S172-revision-del-diff-s171.md`; cortada, la cerró la 172b), sin agentes y con
  emulador: los arreglos se sostienen; nuevos `R9-621` y `R9-622` (P3) y `R9-623` (P2: un lector montado re-tilda un
  día destildado, por `R9-465`); suma a `R9-465`. Con un P2 nuevo, la regla «Según el riesgo» pide arreglos: **la 173
  arregla `R9-623` con `R9-465`** (y `R9-622` si cabe); **`R9-51`, la 174.**
  **Hecha en la 173** (`detail/S173-arreglos-revision-s172.md`; cortada, la cerró la 173b), sin agentes y con
  emulador: `R9-623` y `R9-465` cerrados (`41a2a356`: el `value` de Toast estable y el temporizador del lector con
  un ref) y `R9-622` decidido (`2b126e75`: queda el sello más viejo). Tocó el lector y el Toast, no datos guardados:
  **la 174 es `R9-51` con el diseño del §3 de la 171** (OK de Victor).
  **Hecha en la 174** (`detail/S174-r9-51-notas.md`; cortada, la cerró la 174b), sin agentes y con emulador:
  `R9-51` cerrado en `fix/s174` (`29c956ac`): el id de una nota es el versículo, un plegado que no pierde texto (al
  arrancar, en el adaptador y en el import) y un candado de notas. Toca datos guardados y el sync: **la 175: la
  revisión del diff de la 174, con emulador.**
  **Hecha en la 175** (`detail/S175-revision-del-diff-s174.md`), sin agentes y con emulador: el arreglo se sostiene;
  nuevos de `R9-624` a `R9-627` (P3). Sin P2 nuevos, pero el plegado corre una vez por aparato y `R9-625` borra texto
  que después no vuelve: **la 176 arregla `R9-625` y `R9-624`** (y `R9-627` si cabe; `R9-626`, arreglar o aceptar),
  antes de que un build con `29c956ac` llegue a un aparato con notas reales. **Después, la V6.**
  **Hecha en la 176** (`detail/S176-arreglos-revision-s175.md`), en `fix/s176` (`4d5e4777`), con emulador: `R9-625`,
  `R9-624` y `R9-627` arreglados; `R9-626` aceptado. **Revisada en la 177**
  (`detail/S177-revision-del-diff-s176.md`), con emulador: el diff se sostiene, sin hallazgos nuevos. **La 178: la
  V6**, tras el merge de `fix/s176`, `docs/review-s176` y `docs/review-s177` con el OK de Victor.
- **Tanda V3 — respaldo y la Mesa (4 P1).** `R9-129` (`getAllReviewEvents` se traga su error) con su prueba,
  `R9-131`; `R9-30` (el respaldo omite contenido del usuario), con `R9-60` y `R9-117` (P2, la misma raíz: listas
  enumeradas a mano); y `R9-52` (la Mesa reporta como éxito una escritura que falló).
- **Tanda V4 — cuenta y cuota, antes de lanzar (3 P1).** `R9-25` (`deleteAllCloudData` sin lotes), `R9-29` (el
  import sube un `reviewEvents` por evento) y `R9-24`: del diálogo se corrige el texto, para que no prometa un
  borrado que no existe; agregar la acción de borrar lo local queda en la §8. `R9-136` (la cuota compartida, App
  Check y las reglas) y `R9-4` (versionar las reglas) tocan la consola de Firebase: piden el OK de Victor aparte.
  **Hecha en la 169:** los tres P1 cerrados; la propuesta de `R9-136` y `R9-4`, paso por paso, en
  `detail/S169-tanda-v4.md` §4, espera el OK de Victor.
- **Tanda V5 — lector y planes (4 P1).** `R9-41` (Crepúsculo: derivar la oscuridad de la paleta), `R9-40` (el
  timeout del catálogo), `R9-54` (descompletar un día), con `R9-55` y `R9-64` (P2, el mismo archivo), y `R9-51`
  (dos notas para un versículo), que pide diseñar la migración antes de escribirla.
  **Hecha en la 171:** cerrados los P1 `R9-41`, `R9-40` y `R9-54`, y los P2 `R9-55` y `R9-64`. `R9-51` queda abierto con
  su diseño (`detail/S171-tanda-v5.md` §3): lo escribe una sesión propia, con revisión de diff con emulador detrás.
- **Tanda V6 — CI y repo (1 P1, barata).** `R9-107` (leer el workflow con un parser YAML), con `R9-2` (el
  `.gitignore` de un repo público), `R9-5` y `R9-6`. `R9-118` (Codecov) sigue en la §8.
  **Hecha en la 178** (`detail/S178-tanda-v6.md`), sin agentes ni emulador, en `fix/s178` (`324d98a8` y
  `36d63241`): los cuatro cerrados. `R9-107`: el escáner lee el workflow con `yaml` (devDependency directa nueva, ya
  instalada). `R9-2`: `.env*`, sin tocar nada de Victor. `R9-5`: por el renombre, porque `npm audit` sale 1 hoy en
  todos los niveles (62 avisos; la remediación es `R9-1`, sesión propia). `R9-6`: `contents: read` y Codecov en el
  sha de `@v4`. **La 179: la revisión del diff de la 178**, tras el merge con el OK de Victor; el CI real se mide
  después del merge.
  **Revisada en la 179** (`detail/S179-revision-del-diff-s178.md`), sin agentes ni emulador, sobre main
  (`eb0945a6`, mergeado y pusheado): se sostiene. El CI real está verde (el job nuevo con su nombre, `Contents: read`
  y Codecov desde el sha), y cada pieza revertida hace caer su prueba. Nuevos, todos P3, vecinos de sus compuertas:
  de `R9-628` a `R9-632` (dos son anteriores a la 178). Hay una suma a `R9-118`: el sha no fija el CLI `latest` de
  Codecov. Como son P3 de CI y pruebas, no abren tanda. **La V6 queda completa. La 180: los cuatro P3 de la 141
  (`R9-570` a `R9-573`), antes de la tanda 2.** Hecha: ver «Antes de la tanda 2», abajo.
- **Después, las tandas 2 a 9 de abajo** (los P2 de `R9-410` en adelante), con los cuatro P3 de la 141 delante de la
  tanda 2. Los P2 viejos que quedan entran así: `R9-31`, `R9-32` y `R9-53`, con la tanda 2; `R9-163`, `R9-164`,
  `R9-12`, `R9-58` y `R9-167`, con la 3; `R9-63`, con la 4; `R9-56`, con la 5; `R9-42`, `R9-43` y `R9-57`, con la
  9; `R9-61` y `R9-62` (memoria), tras la 7; `R9-173` (el lector web: decidido en la sesión 25 y sin hacer), con
  la 8. `R9-20` y `R9-21` (el endpoint de canje) piden redesplegar en Vercel:
  con el OK de Victor. `R9-26`, `R9-134` y `R9-158`, con la V4 si caben; `R9-158` espera decisión (§8).
- **Los P2 y P3 de pruebas, de CI y de build** (`R9-114`, `R9-116`, `R9-137`..`R9-141`, `R9-144`, `R9-110`..`R9-113`,
  `R9-3`, `R9-8` y los P3 de esas áreas) no abren tanda: se pagan al tocar el archivo. Los del ciclo de las pruebas
  de la Mesa (`R9-296`..`R9-347`) no se reabren (§7).
- **Según el riesgo:** revisión de diff aparte y con emulador para datos, sync, dinero, audio y arranque; para la
  interfaz y los P3, una cada dos o tres tandas. Una revisión que solo encuentra P3 no abre su propia sesión de
  arreglos: esos P3 van con la tanda siguiente.

**Las tandas siguientes de la fase de arreglos (PROPUESTA de la 140; el orden lo decide Victor).** Los 45 P2 de
`R9-410`..`R9-568`, agrupados por raíz o por área, datos y sync primero; después los P3. Cada tanda de arreglos lleva
detrás su revisión de diff. Agrupados por el título y las primeras líneas de cada entrada: la raíz se confirma al
leer la entrada entera en su tanda, y si dos resultan la misma, van en un commit.

- **Antes de la tanda 2 — lo que encontró la 141 (4, P3):** `R9-570` (los recordatorios duplicados: serializar la
  reprogramación), `R9-571` y `R9-572` (la ✕ que no pliega, y su prueba con el proveedor real) y `R9-573` («al
  final del libro» en una lista). Son vecinos de la tanda 1: van primero para no dejar una regresión abierta.
  **Hecha en la 180** (`detail/S180-arreglos-p3-de-la-141.md`), sin agentes, en `fix/s180` (`ec99241a`, `4f4c24e3`,
  `dd758313` y `62ee160c`): los cuatro cerrados. `R9-570`: una cola por tipo de recordatorio; en vivo, 14 alarmas
  (26 sin la cola). `R9-571`: la ✕ pliega a través del ref, y con eso el efecto de `R9-427` pasa a hacer falta.
  `R9-572`: la prueba con el proveedor real, vista roja. `R9-573`: «Fin del libro» no se ofrece sobre una lista, y
  uno arrastrado vence al final de la lista, sin textos nuevos. **La 181: la revisión del diff de la 180** (el audio
  y el arranque, con emulador), tras el merge con el OK de Victor.
  **Revisada en la 181** (`detail/S181-revision-del-diff-s180.md`, en tres partes; las dos primeras cortadas por
  límite de llamadas), sin agentes, con emulador en solo lectura y sin cambios de código: se sostiene. En vivo, 28
  alarmas en frío, tras dos cambios de versión y al apagar y encender rápido; la ✕ pliega sonando; «Fin del libro»
  no se ofrece sobre una lista y uno arrastrado para al final. Con la repetición quedó leído, sin medir en vivo.
  Nuevos, P3 y de antes de la 180: `R9-633` (un panel trabado visto una vez, sin reproducir en seis intentos),
  `R9-634` (la pastilla «0m») y `R9-635` («Fin del capítulo» sobre un día de plan). `R9-464` quedó confirmado en
  vivo. Los tres nuevos no abren tanda: entran con la próxima de audio. **La 182: la tanda 2.**

- **Tanda 2 — datos locales: lecturas que fallan y pisan, respaldo y reset (7).** `R9-413`, `R9-414` y `R9-421` (una
  lectura que rechaza al montar deja los valores por defecto y la escritura siguiente los vuelca al disco;
  `sepiaGrandfathered` es del mismo store); `R9-411` y `R9-410` (`importBackup` escribe sin validar la forma: un
  respaldo roto tira Home o el tema en cada arranque); `R9-560` (los toasts del respaldo, detrás del modal «Datos»);
  `R9-558` (el reset de la Biblia pierde las versiones descargadas; con `R9-569` y `R9-559`, P3, que son del mismo
  camino: pide decidir qué promete el diálogo, en los dos idiomas). Nota de la 141: `R9-569` no daña (las
  empaquetadas están siempre disponibles); la red puede escribir la clave cuando la base respondió y el pack no
  está, no cuando la lectura falló, y eso cura además las siete pantallas y quita la ventana que hace
  repetirse a `R9-570`.
  **Hecha EN PARTE en la 182** (`detail/S182-arreglos-tanda-2-parte-1.md`), sin agentes ni emulador, en `fix/s182`
  (`621793fd`, `457a6494`, `69d3d052` y `fdc69e7c`), cortada por forma: `R9-413` y `R9-414` (un arreglo común: nada
  se escribe hasta releer), `R9-421` (la vía del respaldo, sin cerrar: decide Victor si el heredado viaja), `R9-636`
  (nuevo, P3: «Restablecer» quitaba Sepia) y `R9-411` arreglados. `R9-569` y `R9-559` dependen de `R9-558` y quedan
  con él. **La 183: el resto** (`R9-560` con emulador, y los P2 viejos `R9-31`, `R9-32` y `R9-53`), tras el merge
  con el OK de Victor; después, la revisión del diff de la 182 y la 183.
  **Parte 2 en la 183** (`detail/S183-arreglos-tanda-2-parte-2.md`), sin agentes, en `fix/s183`, mergeada
  (`d991b711` y `9095ffbf`), cortada a ~95 llamadas: `R9-560` arreglado y medido en vivo; `R9-32`, la caché
  arreglada. `R9-637` (P3, nuevo, por lectura): los otros 22 modales sin `ToastHost`. Lo que promete el respaldo,
  decidido (§7). **Queda, para la 184:** el aviso de `R9-32` (lo cierra), `R9-31` (medir cuándo vuelve lo borrado,
  el diálogo con sesión y la transacción exclusiva) y `R9-53` (la propuesta de su entrada); después, la revisión
  del diff de la 182 y la 183 con emulador (a la 185 si no entra). `R9-410` y `R9-558` (con `R9-569` y `R9-559`)
  siguen sin sesión.
  **Parte 3 en la 184** (`detail/S184-arreglos-tanda-2-parte-3.md`), sin agentes ni emulador, en `fix/s184` (sin
  mergear): `R9-32` cerrado (el aviso); `R9-31`, el texto del diálogo (medido cuándo vuelve lo borrado), sigue
  abierto por la transacción exclusiva (en el aparato); `R9-53`, la propuesta subcuenta: sin arreglo, decide Victor.
  **Queda, para la 186** (la 185 es el triaje): la revisión del diff de la 182, la 183 y la 184 con emulador, el
  toast de `R9-32` en vivo y la exclusiva de `R9-31`.
  **Revisión en la 186 y la 186b** (`detail/S186-revision-del-diff-y-r9-31.md`; la 186 cortada a ~100 llamadas y
  sin commits), emulador en solo lectura, sin cambios de código: se sostiene, salvo dos. `R9-32` visto en vivo;
  `R9-31` medido en sus tres variantes (la exclusiva sola es peor que hoy; por defecto, aceptar; en su entrada);
  `R9-411` REABIERTO (P2: un `completedDays` que no es arreglo tumba Home, va con `R9-410`); `R9-638` nuevo (P3, el
  aviso del export cortado con letra grande, lote D). **Sigue la 187:** la tanda P2 3.
- **Tanda 3 — sync, y texto del usuario que se pierde sin aviso (7).** `R9-518` (la migración de marcadores duplica
  favoritos en la cuenta); `R9-415` (`saveEditor` de resaltados sin `try`); `R9-473` (un solo debounce para todas las
  secciones de la Mesa); `R9-497` («Reabrir» borra el testimonio); `R9-498` (la oración del paseo, cortada a 1000);
  `R9-511` (el devocional recortado, y «Compartir» borra el borrador); `R9-562` (la ✕ del selector de colores borra
  el subrayado con su nota: **su severidad es una decisión abierta de Victor, §8**).
  **Hecha en la 187 y la 187b** (`detail/S187-arreglos-tanda-3.md`), sin agentes ni emulador, en `fix/s187` (mergeada
  con el OK de Victor: `main` = `e4289cb2`, CI verde): los seis arreglados (`62d3cd94`, `0f0b7340`, `24606b9c`, `fd148c48`, `0883587a`, `9c939a05` y `1e1c5ccf`). Las
  decisiones visibles (N entradas del paseo, «Compartir» que frena, el piso del `maxLength`), tomadas en la 187c por
  delegación (§7). `R9-639` (nuevo, P3, por lectura): vecino de `R9-518`. `R9-640` (P3, A, lote D): el estudio de
  la Mesa compartido con una nota cortada. `R9-562` sigue fuera (§8).
  **La 188, cortada** (`detail/S188-revision-del-diff-s187.md`): el diff leído; en vivo, el devocional de `R9-511`
  (frena, el borrador sigue, `maxLength` 0 bloquea al teclear). Por lectura: el toast de `R9-415` sale detrás del
  editor (`R9-637`), y el paseo deja «(2/2)» arriba. **Lo de la 188b pasa a los pendientes en vivo del método rápido (§7, punto 6)**: pegar,
  el aviso a 2,0 y en español, el paseo, «Reabrir», la Mesa y el toast de `R9-415`, en vivo.
- **Tanda 4 — planes propios y Juntos (5).** `R9-507`, `R9-508` y `R9-509` (el constructor: el plan viejo tras
  guardar, la vista previa que no es lo que se guarda, el renombre que rearma los días y mueve el progreso);
  `R9-512` y `R9-506` (invitar con la duración elegida; pegar el mensaje entero).
- **Tanda 5 — audio, y la versión elegida que no llega a todos lados (7).** `R9-426` (los huecos del audio: el vecino
  de `R9-425`) y `R9-423` (la voz sigue en la versión anterior); `R9-430` (la búsqueda con los resultados de la
  versión anterior); `R9-436` (el estudio de palabra en RVR1960 con la interfaz en inglés); `R9-533` (la comparación
  guardada de otro pasaje); `R9-475` y `R9-496` (gemelos: «Memorizar» duplica la carta con una versión en español).
  De paso, las siete pantallas que leen `@bible_version` directo (`R9-525`, P3; el agravante de `R9-424`).
- **Tanda 6 — búsqueda (4).** `R9-428` («fe» no busca), `R9-429` («Probar otra búsqueda»), `R9-431` (el resaltado no
  sigue lo que encontró la búsqueda) y `R9-568` (los buscadores de libros sin tilde: `foldDiacritics` en tres
  filtros).
- **Tanda 7 — carreras y estado viejo en pantalla (6).** `R9-435` y `R9-476` (gemelos: el pack de originales termina
  de bajar sobre otro versículo u otro pasaje); `R9-432` (el quiz al cambiar de categoría); `R9-437` y `R9-438` (Home:
  el corazón del versículo del día, «Continuar leyendo»); `R9-464` (Favoritos relee la base en bucle).
- **Tanda 8 — robustez: crash y navegación (4).** `R9-412` (un solo boundary nativo, y «Reintentar» en bucle);
  `R9-417` (en release, las promesas rechazadas no llegan a Crashlytics); `R9-467` (una colección con «%» en el
  nombre tira la app); `R9-457` (un enlace compartido abierto en frío queda sin nada debajo).
- **Tanda 9 — interfaz visible (4).** `R9-418` (la hoja de ofrenda se sale por arriba), `R9-454` (los toasts
  ilegibles en oscuro y en alto contraste), `R9-561` (la hoja de nota bajo el teclado) y `R9-450` (el PDF «Guía de
  discusión», solo en español). Se ven en el emulador: su revisión de diff, con capturas.
- **Fuera de las tandas (1):** `R9-477` (el pack de originales descarta 235 palabras): el arreglo del build es
  código, pero republicarlo toca Pages y pide el OK de Victor aparte.
- **Después, los P3** (103 de `R9-410`..`R9-568`, más `R9-569`; los cuatro de la 141 van antes de la tanda 2): por área, en el mismo orden (datos y sync, audio y
  versión, búsqueda, pantallas, interfaz y accesibilidad), y al final los de pruebas, docs y dependencias. Varios caen
  solos con su tanda P2 (`R9-559` y `R9-569` con la 2; `R9-525` con la 5; lo que suma a `R9-524` es una sola raíz).
  **Desde el 2026-11-25, antes van por el triaje de la §7** (la 185, solo docs): lo que quede en A sigue este
  orden; los lotes D van con agentes en paralelo.
  **Triaje hecho en la 185** (`detail/S185-triaje-p3.md`): de 174 P3 triageados, 68 B y 22 C cerrados (90); quedan
  99 P3 abiertos: 29 A, 28 D, 23 E (más los 15 del «NO»), y 4 pruebas sin revert visto. **Una pregunta para Victor**
  (§5 del detalle): las seis pruebas de la Mesa, D o B.
- **El orden que queda, desde la 188** (la tanda 3 hecha en la 187 y la 187b; la 188 revisa su diff con
  emulador; `R9-562` espera su severidad, §8):
  1. **Los P2, por tanda** (4 a 9). **No son disjuntas** (medido sobre los archivos que nombran sus entradas, no los
     que tocará el arreglo): `[chapter].tsx` en 3, 5 y 7; `search.tsx` en 5 y 6; `FavoritesContext.tsx` en 3 y 7;
     `highlights.tsx` en 3 y 9; `app/_layout.tsx` en 3 y 8; `prophecies/index.tsx` en 5 y 7; `translations.ts` en 4,
     6 y 9. Olas posibles con agentes en paralelo: 4, 6 y 9 (con `translations.ts` en serie); 5 y
     8; la 7 al final. Cada P2 sigue con su sesión de revisión de diff (§7, regla 4). De la tanda 2 quedan `R9-410` y
     `R9-411` (los dos del import, una sesión corta), `R9-558` (con `R9-569` y `R9-559`) y `R9-31` (§2.1 del
     detalle de la 186).
  2. **Los lotes D en paralelo**, siete por zona de archivos (§6 del detalle), un agente por lote, cada commit con su
     revert por pieza y sin sesión de revisión. El lote del lector (`[chapter].tsx`) no corre a la vez que las tandas
     P2 3, 5 y 7.
  3. **Los A largos, por área:** sync (`R9-198`, `R9-201` a `R9-213`, `R9-595` a `R9-598`, `R9-122` punto 3, `R9-156`
     ítem 7), Conflictos (`R9-469` con `R9-546`, `R9-545`), favoritos y notas (`R9-145`, `R9-466`, `R9-519`,
     `R9-520`, `R9-284`), borradores (`R9-499` y `R9-563` con `R9-57`), texto bíblico (`R9-489`, `R9-491`, `R9-503`
     con `R9-535` y `R9-538`), y los sueltos (`R9-159`, `R9-168`, `R9-173`).
  4. **Sin revert visto** (`R9-152`, `R9-171`, `R9-297`, `R9-305`): correr el revert que nombra su entrada; si la
     prueba cae, B.
- **Al terminar la fase:** Opus 5.5 como principal con Fable de asesor, y las filas C P1 que faltan (`C17`, `C23`:
  `_scratch/POSTARREGLOS-PROMPT-C17-C23.md`). Las filas de cuenta siguen esperando la cuenta de Google de PRUEBA.

## 5. Reglas que ya costaron caro: el resumen

Las 301 reglas completas, cada una con la sesión y el hallazgo que la pagó, están en `REGLAS.md` (275 movidas tal
cual en la 143, tres de la 145, cuatro de la 146, cuatro de la 147, una de la 148, una de la 149, una de la 150, una de la 151, una de la 152, una de la 153, una de la 155, una de la 156, una de la 157, dos de la 158, dos de la 159 y dos de la 160). Ninguna se retiró. Antes de una tarea, buscá ahí las de su tema con `grep -n`. Este es el resumen, por
tema:

- **Terminar (decisión de Victor 5 de la 221, manda sobre lo demás).** La meta es publicar, no cero abiertos. La
  revisión cierra cuando cada abierto es **Aceptado** (hueco con su línea), **Lanzamiento** (sale a una lista con
  fecha: App Check, enlaces de Android, OAuth, licencias, Play) o **En vivo** (sesión de emulador). Un P3 de ventana
  angosta en sync o dinero NO recibe carril de agentes: se lee y va a la decisión de Victor con su peor caso. Un P3
  visto de pasada NO se numera: va a `detail/VISTOS-SIN-NUMERO.md`. Se numera (y se atiende) solo: lo que el propio
  arreglo empeora, toda pérdida de datos, y lo de camino común (P2 o más; así salió `R9-928`). «Nunca peor que la
  base» y la prueba vista fallar sin el arreglo NO cambian.
- **Alcance y permisos.** Se hace lo que pide el mensaje de la sesión y nada más. Un mensaje de Victor a mitad de
  turno va al frente. No se mergea ni se pushea sin su OK. Nunca `npm audit fix --force`. La nube no es una opción.
  Los agentes los pide Victor: con `isolation: "worktree"` en todos, 3 o 4 a la vez, con los «ya reportado» por
  número, sin crear ni borrar carpetas; y lo portante de su informe se re-verifica con una sonda propia.
- **Una prueba de un arreglo no vale hasta verla FALLAR sin el arreglo.** Revert de la pieza, correr, leer que cae
  por la razón correcta, restaurar, diff. Un revert mal hecho se ve igual que una prueba que no discrimina. Con el
  productor real: un mock de fábrica puede dejar la prueba verde con y sin el arreglo.
- **Un arreglo abre vecinos.** Puede crear el caso que su premisa niega, quitarle el caso a otra prueba del mismo
  diff, o despertar a quien reacciona al valor que cambia. Antes del commit: la matriz de vecinos en una sonda,
  `grep` de quién consume el valor, y, tras apilar arreglos, la matriz entera otra vez. El arreglo va donde el dato
  todavía es cierto, no donde la entrada lo propuso.
- **Medir, no leer.** Una sonda ejecutable vale más que una lectura, también para verificar un informe. Un «por
  lectura», un «benigno», un «sin daño» y una hipótesis escrita en una decisión son riesgos sin medir. La
  consecuencia de un hallazgo se mide donde el dato se consume. Antes de afirmar un estado, `git log`; antes de
  creerle a un conteo, mirar qué se extrajo. Se mide después de formatear. Excepción, solo para P3: el triaje de
  la §7 (regla 2).
- **Controles y sondas.** Un control se fuerza, se lee entero y se corre también contra un cambio BUENO de su
  superficie. Una pieza que no se aplicó da «sin daño». Una sonda puede romper lo que mide, o dejar de mostrar el
  daño por un arreglo hermano. Las sondas ejecutables se borran al cerrar, o salen de `testMatch`.
- **Mocks y SDK.** Un mock con factoría literal sustituye la superficie, no la comprueba; uno de contexto estable
  tapa lo que el provider real no estabiliza; el de Reanimated no guarda valores. La navegación se mide con
  `renderRouter`; lo que suena, con el motor real; una propiedad del SDK, en nativo y leyendo el envoltorio propio.
- **Sync, cuentas y respaldo.** Quién más escribe en ese lugar mientras el caso espera; qué pasa sin copia local,
  sin sesión, con la cuenta que cambió y con el proceso que murió; lo que `stop()` limpia, `start()` no lo vuelve a
  limpiar; un estado solo en memoria protege mientras vive el proceso.
- **Pruebas de orden y de carreras (la Mesa y el respaldo).** Son más de cien reglas, de las sesiones 55 a 113. El
  ciclo está cerrado por decisión de Victor (§7): no se reabre. Si un arreglo toca `prepAccount` o el turno del
  respaldo, leé antes las de `REGLAS.md` que nombran ese archivo.
- **Interfaz y Modo C.** Un tema se mide como fondo; un toast, con una ráfaga de capturas arrancada antes del
  toque; lo que se publica, en el build y no en `app.json`; la web, con `npx expo export --platform web` servido.
  El emulador llega a pasar «Preparing…» antes de dárselo a un agente. Nunca el teléfono de Victor.
- **Entorno (Windows y Git Bash).** Está en `RECETAS.md`: sin barras invertidas ni acentos graves en la línea de
  comandos, CRLF de PowerShell y de Python, `TZ` desde PowerShell, `execSync` y `cmd.exe`, 31 workers de jest,
  `git branch -f` y nunca `git reset --hard` con cambios sin commitear.
- **Docs.** Prettier manda sobre los docs. El checkpoint se escribe completo en el momento. El estado va en la
  marca de la entrada y en `ESTADO.tsv`, no en prosa. La memoria se actualiza al cerrar.

## 6. Hechos duros que ya no hay que volver a averiguar

- **Modo C, medido en la 141: el audio SÍ se puede medir en el emulador.** En la instancia de solo lectura del
  `Pixel_9_Pro` el TTS dispara `onStart` y `onDone` (sin sonido): el reproductor aparece, la narración avanza
  versículo a versículo y el fin de capítulo ocurre (Salmo 117, dos versículos, ~12 s). Mientras suena, `uiautomator
dump` falla («could not get idle state»): pausar antes, o usar capturas y logcat. `adb` no inyecta dos punteros.
  `screenrecord --size 640x1428` + `ffmpeg` (está en el PATH) dan la animación cuadro a cuadro
  (`_scratch/S141-427-video.sh.txt`). Las alarmas de los recordatorios: `dumpsys alarm`, y el almacén de
  expo-notifications en `shared_prefs` (`_scratch/S141-store.cjs.txt`). El permiso de notificaciones se da con
  `pm grant … POST_NOTIFICATIONS`.
- **Modo C, lo que cambió en las sesiones 137 y 138:** el pagefile es FIJO de 8 GB y el commit total ~40 GB: con
  Metro entran **2** emuladores (25,1 GB libres antes del primero, 17,3 antes del segundo); el 3.er agente va en
  segunda ola sobre el emulador que se libera, con `pm clear` hecho por el orquestador. **Tras el `pm clear` de la 138,
  la instancia del agente 3 arrancó FREE** (Ajustes → Extras: «Unlock with premium»), no premium como en la 115 y la
  137; la del agente 2 midió en premium: leé el estado en Ajustes → Extras antes de medir algo con gating. La base
  `bible.db` va en modo journal (sin `-wal`); la copia por `run-as cat` vale entera. La recarga tras el reset de la
  Biblia tarda 6-17 s con Metro en caché (los 8+ min de la 137 eran el primer empaquetado).
- **Modo C: lo que costó la sesión 115** (el entorno entero, en `detail/C15-hoja-ofrenda.md`):
  - **El techo de emuladores es la memoria COMPROMETIDA, no la libre:** cada instancia de `Pixel_9_Pro`
    compromete ~6,4 GB (con `-memory 1536` también) y el total es ~52 GB. **4 a la vez como máximo** (con
    Metro); con 7 se agotó: Metro sirvió un bundle roto («Compiling JS failed … ';' expected»; arreglo:
    matar Metro y `--clear`), un emulador murió, adb se cayó y Bash no podía hacer fork. Arrancalas de a una:
    tres a la vez dejaron dos trabadas (~450 MB, sin llegar a adb).
  - **Instancias de solo lectura:** `emulator -avd Pixel_9_Pro -port <p> -read-only -no-snapshot-save
-no-boot-anim -no-audio`, con el APK debug vc73 ya instalado (sin cambios nativos desde vc73); `pm clear`
    de la app = onboarding y cuenta anónima nueva; nada queda en el AVD al apagar. La primera carga tras
    `pm clear` tarda de 1 a 5 min en «Preparing...»: en debug, `bible-seed.db` (21,8 MB) baja de Metro
    (`nativeSeedAssets.ts:37-40`).
  - **Metro ve los clones del mismo AVD como UN dispositivo** (mismo `device=`): el depurador de Hermes por
    CDP no sirve con varios a la vez (`R9-417` quedó sin medir por eso). Para CDP, un solo emulador.
  - **La cuenta de Google del AVD es la REAL de Victor (`victorvdu@gmail.com`) y ya tiene la ofrenda.** Tocar
    un nivel de la hoja de ofrenda hace que Play responda «You already own this item» y la app restaura sola
    (`OfferingSheet.tsx:125-138`): el derecho pasa al uid del emulador. Desde la restauración de la 115, cada
    instalación nueva con esa cuenta arranca premium. Nunca iniciar sesión con Google en la app con esa
    cuenta (sus datos reales).
  - **Con la cuenta anónima, el sync y el canje no existen** (`SyncEngineContext.tsx:93`,
    `settings.tsx:541`, `redeem.ts:148`): `C26a`, `C54` y `C55` necesitan una cuenta de Google de PRUEBA que
    Victor agregue a una instancia (Ajustes del sistema → Cuentas).
  - **El toggle premium de dev no sobrevive a un arranque en frío:** RevenueCat responde y gana
    (`PremiumContext.tsx:74-85`, el diseño de `R9-9`/`R9-10`). Para medir free tras un arranque en frío con
    la cuenta que ya tiene la ofrenda, no hay forma desde la UI.
  - **`scripts/device2.js`** (el 2.o dispositivo por firebase-admin) tiene como uid por defecto la cuenta REAL
    de Victor: siempre `--uid=` explícito.
  - Las compras se paran en el diálogo de Play (con «Test card, always approves» para la donación); nunca se
    confirman sin el OK de Victor.
- **El repo de GitHub es PÚBLICO** (`VictorVidal7/EternalStoneBibleAppV4`). Cualquier cosa
  commiteada es material publicado.
- **0 secretos de GitHub Actions** en el repo y `default_workflow_permissions: "read"` → el
  radio de daño de un hallazgo de CI es casi nulo.
- **Las reglas de Firestore NO están versionadas** (no hay `firestore.rules`, ni sección en
  `firebase.json`). Son correctas (default-deny + `request.auth.uid == uid`) y su texto vivo
  está **capturado íntegro** en `detail/B4-reglas-firestore-storage.md`.
- **Todas las rutas Firestore del cliente van bajo `users/{uid}/`.** `giftCodes` es de raíz
  y está deliberadamente **fuera** de las reglas → ningún cliente puede enumerar códigos.
  **Está bien así.**
- **Hay 5 adaptadores de sync, no 3:** `notes`, `highlights`, `reviewEvents`
  (`registerOfflineAdapters.ts:17-19`), **`favorites`** (`FavoritesContext.tsx:228`) y
  **`memoryDeck`** (`MemoryDeckContext.tsx:267`). Y **8 colecciones Firestore**, enumeradas en
  `deleteAccountData.ts:22-43`.
- **La racha, el progreso de lectura, los planes y los logros NO viajan entre dispositivos.**
  No hay colección ni adaptador para ellos: el único camino es el respaldo manual. La app lo
  dice con honestidad en el diálogo de importar (`translations.ts:4168`) y **no** en el
  anzuelo de inicio de sesión (`:3877`, «Inicia sesión para sincronizar tus datos entre
  dispositivos»). Alinear ese copy es decisión de producto de Victor, no un bug.
- **La app llama al backend de Vercel** (`giftCodeService.ts:44` →
  `essb-gift-redeem.vercel.app/api/redeem`). **`functions/` NO está desplegada, y es a
  propósito** — Cloud Functions exige plan Blaze. **No propongas borrarla** (`R9-7`).
- **Firebase Storage no se usa.** **`TogetherContext` no toca Firestore** (los grupos de
  "Juntos" son locales).
- **`/android` está gitignoreado.** La contraseña del keystore de release vive fuera de git
  y **nunca entró al historial** (verificado sobre los 5558 blobs).
- **CI corre Node 24** desde la sesión 16 (antes 20, y eso es `R9-82`: `node:sqlite` no existe
  antes de 22, así que `buildWebPacks.test.js` no CARGABA en CI y su compuerta nunca se
  ejecutó). La máquina de Victor tiene **24.11.1** y `package.json` ya declara
  `engines.node: ">=22"`. **La suite entera se verificó verde en 22.23.2 y en 24.11.1, y roja
  en 20.20.2.** Para correrla en otra versión sin instalar nada:
  `$N=$(npx --yes node@22 -e "process.stdout.write(process.execPath)"); & $N ./node_modules/jest/bin/jest.js`.
- **`tsc` y jest resuelven SIEMPRE al archivo nativo**, nunca al `.web`. Las 14 parejas
  `*.web.*` solo están cubiertas donde alguien escribió a mano un `jest.mock` que redirige
  (patrón en `webStubProviders.test.tsx:516-532`; la pareja de `MemoryDeckContext` **sí** lo
  tiene y salió limpia). **Cualquier divergencia de API entre una pareja web/native sin ese
  mock es invisible para las tres compuertas.**
- **La suite es CIEGA al horario de verano.** Ninguna prueba fija `TZ`. La máquina de Victor
  está en `America/Mexico_City`, **que abolió el DST en 2022**, y el CI en **UTC** (medido en el
  log en la sesión 22; antes aquí decía que en Ciudad de México). Ninguna de las dos zonas tiene
  cambio de hora.
- **`_scratch/` está gitignoreado pero NO jest-ignoreado** (ver §5).
- **El último deploy web es del 2026-08-13.** La regresión de `R9-13` entró el 2026-08-18,
  **5 días DESPUÉS**, así que el sitio vivo está sano y el bug está solo **armado**.
  Trátalo como bloqueante de release.
- **El recipe del token de `firebase-tools` generaliza a la API de Hosting**, no solo a la de
  Rules. Ver `reference_essb-firebase-cli-token-for-rules-api`.
- **La ofrenda desbloquea premium PARA SIEMPRE** (confirmado por Victor, 2026-09-03). El
  `GRANT_DURATION = 'lifetime'` del backend de canje es correcto y un código regalado concede
  exactamente lo mismo que una compra.
- **Ningún `fetch` de la app tiene timeout** — los 6 call sites (`R9-40`).
- **`@prep_notes` es UNA sola clave JSON con todos los sermones**, y
  `AsyncStorage_db_size_in_MB` no está configurado → rige el techo de **6 MB por defecto de
  Android** para toda la base de AsyncStorage, compartido con progreso, mazo, ilustraciones y
  series.
- **La Mesa no vive en `src/features/prep/`** (esa carpeta está **vacía**): los stores están
  en `src/features/study/` y las pantallas en `app/features/prep/`.
- **El gating premium de la Mesa solo OCULTA, nunca borra** (verificado en `A9`): un
  ex-premium conserva todo su trabajo y mantiene la salida gratuita «copiar esquema». No
  busques ahí un P0 de dinero.
- **El intervalo del SRS está acotado en [1, 48] días por construcción** (probado en `A10`):
  no hay desbordamiento posible, ni `NaN`, ni negativos, ni con 20 fallos ni con 200 aciertos
  encadenados.
- **El arreglo del "anillo morado" (clave de día LOCAL) está aplicado completo** en los 4
  caminos de escritura de racha y en toda la aritmética de fechas de `A10` y `A11`. Cero
  `toISOString().split('T')[0]` disfrazado de local.

## 7. Decisiones de Victor que NO hay que volver a preguntarle

- **La 241: Victor, al arrancar (AskUserQuestion, 2026-12-18): «Seguir con Fable ahora»** (el prompt decía «desde
  el lunes 21 a las 6 PM; antes, con su OK»): principal Fable `high`, agentes Opus salvo UN revisor de sync Fable al
  final, el asesor contado. **Lo demás, por el principal** (la delegación del diseño técnico de sync). Detalle:
  `detail/S230-reglas-lww.md` §20.
  1. De `R9-240` se arregla (c), dentro de la entrada (sin número nuevo); la entrada se cierra.
  2. (b′) y (d) no se arreglan (sin productor con daño visible): filas HUECO y VISTOS.
  3. `R9-961` se numera (la regla del prompt de la 241: «pérdida o “lo mío contra lo mío” medido») y no se arregla
     en la 241: P3 de ventana angosta en sync, a la decisión de Victor (§8).
  4. El merge de `fix/s241-r9-240` espera su OK.

- **La 240: Victor, en el chat de la 240 (2026-12-17): «Adelante estimado»** = merge y push de `fix/s240-r9-240`
  (hecho: `main` = `6d4cd3e1`, CI verde). **Lo demás, por el principal** (la delegación del diseño técnico de sync).
  Detalle: `detail/S230-reglas-lww.md` §19.
  1. `R9-240` pasa de «sin verificar» a abierto, con ➡️ LANZAMIENTO (la compuerta H2 ya lo listaba).
  2. No se numera nada nuevo hasta medir el daño en el motor (b′, c y d son lectura del motor sobre un orden medido).
  3. `R9-243` y `R9-182` no se cierran por medición; `R9-243` lleva la nota de la 240 y no se reabre.

- **Decidido por Victor en la 239** (en el chat de la 239, 2026-12-17; AskUserQuestion). Detalle: `detail/S230-reglas-lww.md` §18.
  1. **La auditoría de producción, paso 1 (el conteo): «Sí, con la CLI»** (su sesión de `firebase-tools`).
  2. **El tope del barrido: «Hasta 20 % de la cuota»** diaria de Spark; preguntarle igual con el número.
  3. **Duet D31: «consultar con advisor»**: el asesor, con el conteo (87 docs), dijo que el barrido no lo espera
     (repetirlo cuesta ~90 lecturas). Queda opcional (§8).
  4. **El barrido: «Sí, correlo»** (tope 100, `cli`). Y **merge y push** de `fix/s239-auditoria` al cierre.

- **Decidido por Victor en la 238** (en el chat de la 238, 2026-12-17; AskUserQuestion). Manda sobre `BUGS.md`.
  Detalle: `detail/S230-reglas-lww.md` §17.
  1. **La sesión de sync, hoy y no el lunes 21:** el prompt decía «no antes del lunes 2026-12-21 a las 6 PM» (el cupo
     de Fable). Victor: «opción 2 [seguir ahora con Fable] sin agentes a menos que sean Opus con advisor estimado».
     Se hizo con el principal Fable, dos verificadores Opus y el asesor contado (dos veces). La lectura de «con
     advisor estimado» como «el asesor, contado» es del principal.
  2. **Por el principal** (la delegación del diseño técnico de sync; no cambia reglas ni el contrato del servidor):
     el diseño de `R9-958`, la marca capturada al anunciar (§17).
  3. **Los residuos medidos por los verificadores: «Sin número»** (AskUserQuestion). Los cinco huecos P3 angostos
     (`R9-958` con dos motores, `R9-958` sin sesión, la marca en disco de una copia que nunca se aplicó, `R9-957`
     en el parpadeo de arranque, la tabla o el set de retenidos ilegibles) quedan como residuos en la entrada de su
     hallazgo y en VISTOS 238, con su fila HUECO. No se reabre.
  4. **Merge y push** de `fix/s238-sync`.

- **Decidido por Victor en la 237e** (en el chat de la 237e, 2026-12-17; AskUserQuestion). Manda sobre `BUGS.md`.
  Detalle: `detail/S230-reglas-lww.md` §16.
  1. **El aviso de varios logros a letra grande: solo la cuenta** (desde letra 1,5, «🏅 ¡3 logros desbloqueados!»; a
     letra normal, 2 nombres y «y N más»). Por §7.2 de la 237d: a 2,0 en 360 dp se cortaban los dos nombres.
  2. **El detalle de un logro BLOQUEADO: arreglar el texto en esta rama** («Logro bloqueado», «Vale +N puntos»,
     «Cerrar»; antes «¡Logro Desbloqueado!» y «Has ganado»). Solo el texto.
  3. **Merge y push** de `fix/s237e-aspecto` con todo verde.

- **Decidido por Victor en la 237d** (en el chat de la 237d, 2026-12-17; AskUserQuestion). Manda sobre `BUGS.md`.
  Lo de aspecto va junto a la rama SIGUIENTE (chica, de aspecto, medida en el AVD a letra 2,0), no a
  `fix/s237c-lector-y-pestanas`.
  1. **La pestaña en inglés: «Awards»** (antes «Badges»; con el asesor: el choque con «Badges and Titles» se arregla en
     la palabra de la pestaña). Adentro, igual («Badges and Titles», «My Badges»); en español, sin cambios.
  2. **El aviso de varios logros: la cuenta + 2 nombres + «y N más»** («¡3 logros desbloqueados! A, B y 1 más»). Si
     a letra 2,0 ya se cortan DOS nombres, vuelve a Victor antes de hacerlo.
  3. **Los toasts bajo la barra de estado** (anterior, `Toast.tsx`, `top: 20` sin insets): **sí, en la rama
     siguiente**, con el inset real.
  4. **El diálogo del ✕ de `R9-960`: sí a los dos cambios** (se cierra al cambiar de capítulo o versión; no se abre si
     el capítulo cambió mientras el ✕ leía).
  5. **A5 (un logro con el lector en otra pestaña): dejarlo como pide E** (el aviso sale al volver al lector; si no
     vuelve, no sale y el logro queda en la pestaña). D30-4 proponía soltarlo al cambiar de pestaña: no.
  6. **La tarjeta de la lista de Logros abre el detalle SIN vibrar** («consultar con advisor»; con el asesor: vibra
     solo el logro nuevo, el aviso y la celebración de `newUnlocks`; sin vibración de reemplazo). Rama siguiente.
  7. **Merge y push** de `fix/s237c-lector-y-pestanas` (`main` = `1ef0d0fc`).

- **Decidido por Victor en la 237 y la 237c** (en los chats de la 237 y la 237c, 2026-12-17; AskUserQuestion). Manda
  sobre `BUGS.md`. Detalle: `detail/S230-reglas-lww.md` §14.
  1. **Logros (D28): C + D + E.** Un aviso chico con el `ToastProvider` (no tapa ni se come toques; al tocarlo abre el
     logro), varios logros en uno, y el lector no avisa sin foco o con una hoja abierta. No: los logros de capítulos
     siguen sin aviso (H7); no se conserva el cuadro grande.
  2. **Pestañas (D29): tope 1,2** en la etiqueta (la política `compact`); **«Badges»** en la pestaña en inglés.
  3. **R8: «Arreglarlo»**, con un contador de escrituras, sin tocar el servicio.
  4. **Duet de la 237c: «Sí, lo cargo»** (el lector adversario de la rama, D30, antes del merge).

- **Decidido por Victor en la 236** (en el chat de la 236, 2026-12-16; AskUserQuestion). Manda sobre `BUGS.md`.
  Detalle: `detail/S230-reglas-lww.md` §13.
  1. **Duet de autor para D18 (F1 de `R9-953`) y D19 («Pausar Inicio oculto», `R9-954` y `R9-959`).**
  2. **H2 de `R9-949` con su cuenta del AVD:** primero un sí al corte por DNS (la preparación mostró que no puede
     medir H2; no se corrió); después «sí, H2 con el corte por app» (por uid, en el orden que no destruye los
     sockets). Con la app sin sesión en ese AVD: «Dejarlo para otra sesión».
  3. **Por el asesor (Victor: «consultar con advisor», varias veces; adoptado en lo técnico):** la sesión de sync de
     `R9-957` y `R9-958`, a la 237. Para sumar alcance en una sesión: de autor solo lo ya visto o medido, en un
     archivo sin nadie en vuelo y sin sync, dinero ni cuenta; un lector adversario por tanda; el aspecto lo elige
     Victor.
  4. **Del aspecto:** la cabecera del lector a letra 2,0 y el aviso de lectio (texto más corto y 7 s) se le muestran
     a Victor antes del merge (§8, 236).

- **Decidido por Victor en la 234** (en el chat de la 234, 2026-12-16; AskUserQuestion). Manda sobre `BUGS.md`.
  Detalle: `detail/S230-reglas-lww.md` §11.
  1. **Lo que entra en la sesión:** los tres VISTOS de sync de la 233 (D12-F2, el empate «borrado anunciado ANTES de
     mi edición», el sello antes del `await intend`), además de `R9-949` y `R9-951`.
  2. **Un revisor Fable al final**, con el cupo confirmado.
  3. **`R9-949`, el caso que nada del teléfono conoce:** «esperar a la nube + aviso». Antes de restaurar con cuenta,
     «Conectando con tu cuenta…» hasta el primer snapshot del servidor (plazo 15 s, 0 lecturas); si vence o no hay
     sesión, restaura igual y avisa en el diálogo de reiniciar.
  4. **Lo en vivo del AVD** (`R9-953`, F1 y F2 de la revisión de D13, lo pendiente de `R9-945`, `R9-954`): a la 235.
  - **Decidido por el principal**, por la delegación técnica de sync (con su porqué, §11 del doc de la 230): el piso
    de cada doc = `max(newestKnownClock, la fila local que el import reemplaza)`; el sello por doc
    `max(reloj del restore, piso + 1)`, sin correr la escalera; un piso insano no se usa; la espera mira solo las
    colecciones que el restore encola y no confirma con un oyente caído ni sin adaptador. `R9-956`, ➡️ con
    `R9-781`.

- **Decidido por Victor en la 235** (en el chat de la 235, 2026-12-16; AskUserQuestion). Manda sobre `BUGS.md`.
  Detalle: `detail/S230-reglas-lww.md` §12.
  1. **`R9-949` en vivo con su cuenta del AVD:** solo en un arranque `-read-only` (comprobado que descarta), la app
     de Play desinstalada en ese arranque; ninguna sección estaba vacía y eligió resaltados (1 fila S235 en Salmo
     117:2, ensayada antes en jest: 1 escritura, 0 lápidas), borrada al final.
  2. **`R9-956`:** hueco aceptado por ahora (sigue ➡️ con `R9-781`).
  3. **`R9-954`:** «Pausar Inicio oculto» (las animaciones de Inicio se detienen cuando Inicio no está enfocado),
     en la 236 con Duet D19.
  4. **Por el asesor (Victor: «consultar con advisor»):** F1 de `R9-953` se arregla (la hoja nunca pasa del overlay;
     el mínimo del campo baja con teclado en pantalla baja; Duet D18); los VISTOS de sync: `R9-957` (V1) y `R9-958`
     (el «primer borrado retirado») con número y ➡️ a la sesión de sync; V2 queda VISTO. «Muchos agentes»: unos 4 a
     la vez (2 emuladores, un Metro, un escritor por archivo); el resto, a Duet y a la sesión siguiente.

- **Decidido por Victor en la 233** (en el chat de la 233, 2026-12-16). Manda sobre `BUGS.md`. Detalle:
  `detail/S230-reglas-lww.md` §10.
  1. **`R9-949`** (restaurar con cuenta ante una copia de la nube con el reloj adelantado; AskUserQuestion): «Que el
     respaldo gane igual». Sellar lo restaurado por encima de lo que el motor conoce del doc; va a la próxima sesión
     de sync, con su revisión; compuerta H2 hasta entonces.
  2. **El revisor Fable de la 233** (AskUserQuestion): «Sí, lanzalo», con el cupo de la semana.
  3. **Agentes:** «Hay que mandar muchísimos agentes si es necesario para avanzar más» (repetido varias veces en la
     sesión, siempre «consultar con advisor»).
  4. **La prueba en vivo de `R9-945` en el AVD:** «Sí al AVD después de integrar».
  5. **La consecuencia de `R9-943`** (editar con un conflicto a la vista sube por encima de «lo suyo»; si se
     reinicia sin resolver, el conflicto no vuelve y R2 se va): «R9-943 aceptado». No se reabre.
  6. **El merge y push de `fix/s233-sellos`:** «Merge y push».

- **Decidido por Victor en la 231** (en el chat de la 231, 2026-12-15; AskUserQuestion). Manda sobre `BUGS.md`.
  Detalle: `detail/S230-reglas-lww.md` §6 y §8.
  1. **`hasOnly`** (opinión de Duet D1-1): «No se reabre». El tamaño lo cierra App Check.
  2. **`note` y `tags` sin tope en la interfaz** (`R9-945`): «Tope en la interfaz», en el mismo número que las
     reglas (200 000 caracteres; 200 colecciones), antes de publicarlas.
  3. **Un job de CI para `npm run test:rules`:** «Sí, en cada push». Lo escribió Duet (D5); entró en la 231.
  4. **`R9-937`** (el empate del «+1»): aceptado.
  5. **`R9-936`** (recrear tras una lápida adelantada, ajena o propia): compuerta antes de publicar las reglas.
  6. **`R9-938`, `R9-939` y `R9-940`** (la familia del sello de la lápida): «compuerta, los tres».
  - **Decidido por el principal** (delegación del diseño técnico de sync, del lado conservador): `R9-941` a
    `R9-944` también son compuerta antes de publicar las reglas.

- **Decidido por Victor en la 229** (en el chat de la 229, 2026-12-15; AskUserQuestion). Manda sobre `BUGS.md`.
  1. **Keystore:** «Las dos hechas» (borró el adjunto de Duet y cambió la contraseña de la clave de subida).
  2. **Merge (226 + 227 + 229):** «Merge y push (Recomendado)», con la `scopeNote` final entera a la vista
     (`detail/S229-licencias-merge.md` §5): `main` = `85034975`.

- **Decidido por Victor en la 228** (en el chat de la 228, 2026-12-15; AskUserQuestion). Manda sobre `BUGS.md`.
  1. **Merge (226 + 227):** «Esperar a Duet P»: merge y push recién con el informe de P re-verificado.
  2. **R8 8.12.14 < 8.12.19:** «Mirar Android vitals primero» (DEX code optimization del release de prueba interna;
     si pasa el 25 %, se espera a RN 0.87).
  3. **Zero Tap Sign-In:** «Control el 2027-02-01» (si Firebase no lo sacó, ruta B propia).
  4. **«Restaurar» con éxito:** «lo que mejor convenga, consultar con advisor» → no hace falta otra cuenta para la
     228; y «Sí, ofrenda_2 MX$49» (compra de prueba, reembolso con retiro y el «Refund» de RevenueCat): hechos.

- **Decidido por Victor en la 227** (en el chat de la 227, 2026-12-15; AskUserQuestion). Manda sobre `BUGS.md`.
  1. **Duet:** «N y O».
  2. **Los dos pedidos del 20/8/2026:** «como mejor convenga según advisor» → no se tocan (uno sin «Test»).
  3. **Los 2 Maven:** «sin texto si no hay fuente» → había fuente exacta: entraron con texto.
  4. **El recorrido de dinero:** «como mejor convenga según advisor» → con compuertas (`detail/S227-integracion.md` §5).
  5. **Una donación de prueba** («Sí, y reembolsarla después»): `donacion_1`, MXN 34, tarjeta de prueba; sin hacer.
  6. **Quitar los extras de la cuenta de prueba** («Adelante con quitarlos, doble check con advisor»): en el panel de
     RevenueCat (en Play ya no se puede); sin hacer.
  7. **Cerrar en una pausa natural** («para continuar más tarde»).

- **Decidido por Victor en la 226** (en el chat de la 226, 2026-12-14; AskUserQuestion). Manda sobre `BUGS.md`.
  1. **Optimize se queda** («Queda + regla keep (Recommended)»), con la regla de `mHybridData`.
  2. **Build y pantalla de licencias:** «Si se puede todo, de una vez todo», revisado con el asesor: `shrinkResources`,
     el mapeo a Crashlytics se deja, las reglas `-keep`, Bolts `PATENTS`, H4, H5, H6 y `fb-dotslash`. R2 de la D
     (`TaskInterface`) NO: solo el inspector de depuración.
  3. **Los 20 npm sin fuente en la versión exacta** («Dejar sin texto (Recommended)»).
  4. **El reembolso** («Favor de proceder con el reembolso tú»): hecho en Play Console, sin quitar el acceso.
  5. **El ícono de la notificación** («Silueta del libro (Recommended)»; salió la «ES» del logo, que no es un libro).
  6. **Agentes «los que hagan falta»** (tras un video sobre las reglas de prompting de Anthropic): reemplaza
     «muchísimos»; memoria `essb-agentes-y-duet-al-maximo`.

  7. **`R9-554` (a)** («Sí, bajarlos (Recommended)»): el LICENSE de su repo en la versión exacta, byte a byte con
     sha256; Duet busca las URLs y el principal los re-baja con `curl`.
  8. **`R9-554` (b)** («Licencias y avisos» (Recommended)): el subtítulo de la pantalla, en los dos idiomas.
  9. **`R9-554` (c)** («Sí, en la misma tarea (Recommended)»): las 11 fuentes de iconos.
  10. **La compra de prueba con R8** («Sí, compra de prueba»): una, en el AVD con la cuenta de prueba.
  11. **Duet extra** (multiselección): C/C++ de los `.so`, el plugin «optimize», el rótulo del widget, revisar lo de
      hoy, y «Si hay más, de una vez por favor, consultar con advisor».

- **Decidido por Victor en la 224** (en el chat de la 224, 2026-12-10; AskUserQuestion). Manda sobre `BUGS.md`.
  1. **El merge de la 223** («Merge + push ahora (Recommended)»): `main` = `969c6979`, CI verde (run 48717122574,
     365 + 364 suites). Y arrancar la 224 el jueves 2026-12-10, sin esperar al lunes («Sí, arrancar hoy»).
  2. **`scopeNote`** («Agregar la frase (Recommended)»): una frase por las fuentes de iconos, en los dos idiomas;
     la de los nativos de Android se reescribe al entrar la lista de Maven.
  3. **`R9-1`** («Aceptarlo hasta Expo 58 (Recommended)»): aceptado; se va con la subida de Expo. El `overrides` a
     secas rompe (0.5.1 es solo ESM y `query-string` 7 lo pide con `require`).

- **Decidido por Victor en la 222** (en el chat de la 222, 2026-12-10; fuente: `_scratch/S222-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`. Sesión de decisión, sin agentes; la tabla se revisó con el asesor.
  1. **Sync, los seis P3 angostos, Aceptado** (AskUserQuestion, «Aceptar los seis (Recommended)»; informado de que
     `R9-781`, `R9-911` y `R9-884` son pérdida de datos): `R9-781`, `R9-840`, `R9-844`, `R9-911`, `R9-925`, `R9-884`.
  2. **Dinero que paga sin recibir en su cuenta, Aceptado** (AskUserQuestion, «Aceptar los tres (Recommended)»;
     informado de que la recuperación con «Restaurar» está sin medir): `R9-679`, `R9-857` (b), `R9-858`.
  3. **Dinero sin cobro, Aceptado; `R9-832`, En vivo** (AskUserQuestion, «Aceptar los cuatro; 832 En vivo
     (Recommended)»): `R9-680`, `R9-686`, `R9-856`, `R9-857` (c).
  4. **Las marcas** (AskUserQuestion, «Así, sin etiqueta = 0 (Recommended)»): `➡️ LANZAMIENTO en la sesión N` o
     `📱 EN VIVO en la sesión N` en la entrada; el estado sigue `abierto` en `ESTADO.tsv`; el validador muestra la
     etiqueta y cuenta «sin etiqueta» (tiene que dar 0 para terminar).
  5. **Lanzamiento y En vivo** (AskUserQuestion, «De acuerdo (Recommended)»): Lanzamiento `R9-136`, `R9-126` (piezas 3
     y 4 con las reglas; la 2, aceptada como hueco), `R9-530`, `R9-203`, `R9-550`, `R9-551`, `R9-554`, `R9-1` y Play
     2027-02-15 (`detail/LANZAMIENTO.md`); En vivo `R9-832`, `R9-284`, `R9-633`, `R9-177`, `R9-240`.
  6. **`R9-330`, Aceptado — Decidido por delegación** (Victor: «consultar con advisor y que decida por favor»; decidió
     el asesor): manda el criterio de la 221; no borra nada, la 199 lo mejoró, el ciclo de la Mesa está cerrado.
     Reversible. Para revertir: en la rama del link la ventana es un viaje de red (`updateProfile`), no milisegundos.
     **Supera la de 2026-10-13 («queda PENDIENTE»).**
  7. **Claude Duet autor de `R9-930`, `R9-931` y `R9-932`** (AskUserQuestion, «Lo lanzo ahora (Recommended)»).
  8. **El merge y el push de `fix/s222-ola27`: sí** (AskUserQuestion, «Sí, merge y push (Recommended)», informado de
     `[chapter].tsx` +68/−24 de Duet, de la conducta nueva del autor y de la prueba intermitente): `89450922`, CI verde
     (run `48707223360`).
  9. **Hasta el lunes 2026-12-14 por la tarde, todo lo que se pueda a Duet** (al elegir la 223: «me estoy acercando al
     límite semanal … las próximas sesiones sean para ir entregando trabajo a Duet, todo lo que se pueda, y ya el lunes
     en la tarde … continuar la dinámica normal»). Sin agentes de Claude Code hasta entonces; R8 y lo que pide build o
     AVD espera al lunes (Duet no compila Android).

- **Decidido por Victor en la 221** (en el chat de la 221, 2026-12-10; fuente: `_scratch/S221-orq-notas.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **Límite del plan: 90% semanal** (AskUserQuestion, «Marca 90%»). Con eso, el orquestador decidió un autor Opus
     `high` (sync) y su revisor, nada más en terminal.
  2. **Claude Duet, además de autor de la parte del lector de `R9-884`** (AskUserQuestion, multiSelect, las tres):
     medir los dos «por lectura» del lector de la 220 §3; medir en la base los vecinos de `R9-926`/`R9-927`; una
     lectura extra del diff de sync (no cuenta como revisor de sync).
  3. **Duet AUTOR de `R9-928` (P2) y `R9-929`** (AskUserQuestion, «Autor de los dos (Recommended)»): un clon, dos
     commits. Hecho: `1e358be5`, `1123f94f`.
  4. **`R9-926` entra solo, con el duplicado en la galería aceptado** (AskUserQuestion, «Entra la mitad
     (Recommended)»): la toma de la canónica (`R9-927`) quedó fuera por celdas peores; con A sola, tras una reentrega
     la galería muestra dos filas iguales y el inicio cuenta 2 donde la base tenía una fila invisible en el lector.
     **Superada por la 7.**
  5. **El criterio de «terminado»** (AskUserQuestion, «Sí, adoptarlo (Recommended)», tras revisarlo con el asesor a
     pedido de Victor: «avanzar más rápido sin perder eficacia»): ver CONTINUAR §5, la primera viñeta. La 222 es la
     sesión de decisión, sin agentes; Duet sigue de autor en el lector en paralelo.
  6. **Subrayados anteriores al Sprint 58 en la nube: solo Victor y testers** (AskUserQuestion, «Solo yo y testers»;
     el Sprint 58 es `ad782e24`, 2026-06-01): `R9-927`, `R9-933` y `R9-934` pasan a Aceptado.
  7. **`R9-926` sale de la ola y se acepta — Decidido por delegación** (Victor: «consultar con advisor y que decida
     por mí por favor estimado»; decidió el asesor): la lectura extra de Duet midió X1s y X2s, una celda peor que la
     base sin red. Revert `dcd2532b`. Reversible (`_scratch/S221-pieza-A.patch.txt`).

- **Decidido por Victor en la 220** (en el chat de la 220, 2026-12-10; fuente: `_scratch/S220-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **Agentes: 2 autores + revisor** (AskUserQuestion, «2 autores + revisor (Recommended)»), preguntado por el
     límite del plan (87% semanal al mediodía de la 219).
  2. **Claude Duet en la 220: las cuatro opciones** (AskUserQuestion, multiSelect, tras consultar al asesor): (a) 2.º
     revisor de d1 (se cayó: la pieza de d1 no entró); (b) Duet como AUTOR en el lector, en lo que no sea sync ni
     dinero (amplía la 4 de la 219: vuelve un parche, revert por pieza y revisión acá); (c) medir huecos y abiertos;
     (d) el borrador de Play 2027-02-15. Hecho: `R9-924` por Duet; mediciones y borrador en `detail/S220-ola25.md`.
  3. **`R9-922` y `R9-923`: sacar y aceptar como hueco** (AskUserQuestion, «Sacar y aceptar hueco (Recommended)»):
     las tres variantes medidas dejan alguna celda peor que la base; como `R9-912`, `R9-913` y `R9-921`.
  4. **El merge y el push de `fix/s220-ola25`: sí** (AskUserQuestion al cierre, informado de `[chapter].tsx` +5,
     autor Claude Duet, verificado acá): en `main` como `d87005fc`, CI verde (run `48658009585`).

- **Decidido por Victor en la 219** (en el chat de la 219, 2026-12-10; fuente: `_scratch/S219-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **Claude Duet: probar la revisión de d1 (`R9-919`) en Duet** (AskUserQuestion, «Sí, probar con d1
     (Recommended)»), informado de que el límite semanal del plan estaba en 87% y de que el crédito de Duet cubre sus
     tareas, no las sesiones de Claude Code que Duet arranca. Hecho: nada bloquea, un hallazgo re-verificado (§2 de
     `detail/S219-ola24.md`).
  2. **El merge y el push de `fix/s219-ola24`: sí** (AskUserQuestion al cierre, informado de `[chapter].tsx` +32/−5,
     de «Libro no encontrado» sin botón de volver y del revisor Duet sin modelo visible).
  3. **`R9-921`: aceptar como hueco** (AskUserQuestion, «Aceptar como hueco (Recommended)»): como `R9-912`, `R9-913` y
     `R9-917`, no se suma código a sync por un P3.
  4. **Claude Duet como revisor de las olas siguientes, salvo sync y dinero** (AskUserQuestion, «Sí, en lo que no sea
     sync/dinero (Recommended)»): el orquestador arma el bundle de git (no zip; modelo: `_scratch/S219-duet/`) y las
     instrucciones, Victor los pega en Duet y trae el informe, el orquestador lo re-verifica. Sync y dinero siguen con
     revisor en terminal. El crédito vence el 2027-01-08 y no cubre las sesiones de Claude Code que Duet arranca.

- **Decidido por Victor en la 218** (en el chat de la 218, 2026-12-10; fuente: `_scratch/S218-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **El merge y el push de `fix/s218-ola23`: sí** (AskUserQuestion al cierre, informado de que solo cambia el lector,
     `[chapter].tsx` +17/−2, y de que tras una carga fallida el lector queda sin filas, también en un cambio de versión).
  2. **Borrar `worktree-agent-ac7457733c9dfffd6`** (d6b de la 213; `R9-880` ya en `main` desde la 214): sí. La de
     `R9-520` (`worktree-agent-abae27ed8830982c8`) se queda.

- **Decidido por Victor en la 217** (en el chat de la 217, 2026-12-09; fuente: `_scratch/S217-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **`R9-913` y `R9-917`: aceptar como hueco** (AskUserQuestion, «Aceptar como hueco (Recommended)»): como
     `R9-912` y `R9-881`, no se suma más código a sync por un P3 de ventana de milisegundos. Las variantes V0 y V1 de
     revS1, sin entrar, en `_scratch/S217-sondas/revS1-v0.patch.txt` y `revS1-v1.patch.txt`.
  2. **El merge y el push de `fix/s217-ola22`: sí** (AskUserQuestion al cierre, informado de `SyncEngine.ts` +29,
     favoritos +36, el lector +12/−12 y del corazón sin favorito que ya no guarda): en `main` como `54dc39e5`, CI verde
     (run `48476618966`).

- **Decidido por Victor en la 216** (en el chat de la 216, 2026-12-09; fuente: `_scratch/S216-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **`R9-912`: aceptar como está** (AskUserQuestion, «Aceptar como está (Recommended)»): como `R9-893`, no se suma
     más código a sync por un P3; queda como HUECO de la base. Los dos intentos de la 216, en
     `_scratch/S216-sondas/orq-912-*`.
  2. **El merge y el push de `fix/s216-ola21`: sí** (AskUserQuestion al cierre, informado de SyncEngine +98/−1 e
     intents +29/−1).

- **Decidido por Victor en la 215** (en el chat de la 215, 2026-12-09; fuente: `_scratch/S215-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **`R9-897`: aceptar como está** (AskUserQuestion, «Aceptar como está (Recommended)»): una donación hecha
     mientras la app enlaza la cuenta queda anotada en RevenueCat a la cuenta anterior; un cobro, sin extras, la app
     no guarda donaciones. Las opciones A y B de d5 quedan en `_scratch/S215-sondas/d5-R9-897-*.patch.txt`.
  2. **El merge y el push de `fix/s215-ola20`: sí** (AskUserQuestion al cierre, informado de las ~65 líneas de
     `R9-899` en sync y de que `57c169b6` lo revisó el orquestador): en `main` como `3dc17b82`, CI verde.

- **Decidido por Victor en la 214** (en el chat de la 214, 2026-12-09; fuente: `_scratch/S214-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **`R9-888`: «Entrar el parche C»** (AskUserQuestion): el monto y «Restaurar» esperan a que se decida el enlace
     de la sesión durante la primera lectura de `initialize()`, con el plazo de 30 s de quien llama. Costo aceptado:
     un «Timed out» si una llamada del SDK cuelga más de 30 s. Hecho en la 214 (d5b).
  2. **`R9-893`: aceptar como está** (dos borrados, nada se pierde; no se suma código a sync por un P3).
  3. **`R9-888`, el resto (A1): incluido en el costo aceptado** (el SDK ya en la cuenta y `getAppUserID()` colgada
     para siempre: «Timed out» a los 30 s, nada mal cobrado, el segundo toque cobra).
  4. **Los requisitos de Google Play del 2027-02-15 (R8/DEX y memoria P90):** los hace el principal con Fable de
     asesor; un agente Fable solo si es muy necesario (§9).
  5. **El merge y el push de `fix/s214-ola19`: sí** (AskUserQuestion al cierre): en `main` como `79cbc3e5`, CI verde.

- **Decidido por Victor en la 213** (en el chat de la 213, 2026-12-08 y 09; fuente: `_scratch/S213-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **`R9-867`: «Bloquear + avisar»** (AskUserQuestion). Notas: la hoja no deja borrar ni guardar mientras otro
     guardado espera. Favoritos: `updateFavorite` rechaza sin fila y la pantalla avisa. Hecho en la 213 (d2, d3).
  2. **Sin más agentes en la 213** (2026-12-09): los que estaban en vuelo terminaron; lo que pidan va a la 214. Es un
     pedido de esa sesión, no una regla fija.
  3. **`R9-878`: aceptar como está** (gana la edición que esperaba y el dato revive; nada del usuario se pierde).
  4. **`R9-882`: aceptar** (inalcanzable desde la interfaz).
  5. **`R9-883`, el resto: aceptar** (el `withdraw` sin sesión queda como la base).
  6. **El merge y el push de `fix/s213-ola18`: sí** (AskUserQuestion, en la 213b, 2026-12-09). En `main` como
     `363d4cde`, CI verde (run `48377537386`).

- **Decidido por Victor en la 212** (en el chat de la 212, 2026-12-08; fuente: `_scratch/S212-decisiones-victor.md`).
  Manda sobre la entrada de `BUGS.md`.
  1. **Revisores tras el corte por límite de uso: Opus `high`.** Los revisores Fable de sync y dinero que cortó el
     límite de 5 h se relanzaron con Opus `high` («sí por favor»). Fable como asesor de un subagente no se puede
     elegir. Rige para lo que quede de esta tanda (hasta el 2026-12-14).
  2. **`R9-869`: la variante V1** (AskUserQuestion, «Variante V1 (Recommended)»): en la rama vacía de
     `getAppUserID()` queda el aviso y, si `isAnonymous()` contestó «no anónimo» de verdad, P1 pide el logIn de la
     cuenta en sesión. Nunca cobra al anónimo ni a otra cuenta; niega E8 (`isAnonymous()` mudo) hasta que conteste;
     si el logIn cae dos veces, «Restaurar» da error. Hecho en la 212 (`0b09d425`), con revisor. Las negativas que
     aparecieron después (E8r y otras) no estaban en la pregunta: `R9-887`, §8.
  3. **El merge y el push de `fix/s212-ola17`: sí** (al cierre de la 212). Cubre la conducta de dinero de `R9-869` V1 y `R9-870` (§8, «De la 212»).
  4. **`R9-887`: aceptar las negativas** (ante la duda se niega sin cobrar; con la red de vuelta, cobra a la cuenta).
  5. **`R9-881`: aceptar como la base** (nunca peor que la base).
  6. **`R9-862`: aceptar.**

- **Decidido por Victor en la 211** (en el chat de la 211, 2026-12-08, AskUserQuestion; fuente:
  `_scratch/S211-decisiones-victor.md`). Manda sobre la entrada de `BUGS.md`.
  1. **El merge y el push de `fix/s210-ola15`: sí.** Hecho (`main` = `32287acc`, CI verde). Cubre la conducta de
     dinero de la 210 (`R9-835`, `R9-834`).
  2. **`R9-843`: arreglar** (sync, autor y revisor Fable, solo jest). Hecho en la 211 (carril d5).
  3. **El merge y el push de `fix/s211-ola16`: sí** (al cierre de la 211). Cubre la conducta de dinero de `R9-857`
     (a) y `R9-853` (§8, «De la 211»).
  4. **`R9-869` y `R9-870`: arreglar las dos** (dinero; en la 212, autor Opus y revisor Fable por la cuota de Fable
     hasta el 2026-12-14).

- **Decidido por Victor en la 206** (contestado en el chat de la 207, 2026-12-03: «Todas las recomendadas», una
  pregunta con los 12 ítems de `_scratch/S206-decisiones.md`). Manda sobre la entrada de `BUGS.md`. Fuente:
  `_scratch/S207-decisiones-victor.md`.
  1. **`R9-810`: A, arreglar.** La idea ya probada en jest (`_scratch/S203-sondas/dS4-prototipo.patch.txt`): la
     entrada de la cola lleva el reloj de la copia editada; una entrega con ese reloj y esa escritura en cola se ignora.
  2. **`R9-811`: B, con `R9-810`.** El mismo dato (el reloj de la copia editada) cierra también la LWW contra la copia
     que el usuario ya editó.
  3. **`R9-812`: A, aceptar.** Sin código: la demora de hasta 60 s no pierde nada.
  4. **`R9-813`: A, guardar.** B2 hace el restore silencioso solo si los extras son de ESTA cuenta.
  5. **`R9-809`: A, leer siempre antes de enlazar.** También en los `linkUser` siguientes (evento de auth, canje), no
     solo en el camino de P1.
  6. **La palabra encendida del karaoke (sin id): A, dejar como está.** Medida en 40 combinaciones; sin código. Ya no
     es una pregunta abierta.
  7. **`R9-804`: B, respetar la opción.** El inmersivo pinta letra roja cuando «Palabras de Cristo» está encendida,
     con los colores del tema (sin colores fijos).
  8. **`R9-205`: A, hacerla, medida primero.** La dirección B de la 200: una intención en disco antes de lo local
     (colección, id, borrado, última copia) que el arranque resuelve con `getLocal`; medir la sonda primero.
  9. **`R9-738`: A, dar por bueno con el cierre real y unir.** La aceptación es la muerte real (S2dm), no S2d; unir
     `_scratch/S200-sondas/dS-738-propuesta.patch.txt`, cerrando ANTES el hueco del borrado (`R9-262`).
  10. **`R9-520`: A, aceptar.** Sin código; L2c no se toca.
  11. **`R9-503`: A, marcas por versión en esos 2 lugares.** `scripturePrayers.ts` (Jonás 2) y `theology.ts` (2 Co
      13:14), con la referencia correcta para RV1909; nada más de la familia.
  12. **`R9-764`: A, aceptar con el parche.** Sin código; se reabre si Crashlytics vuelve.
  - Además, en la 207: **`R9-823`, `R9-824` y `R9-825` entran en la 207** (arreglar). El merge y el push de
    `fix/s206-ola12` se hicieron con su OK el 2026-12-03.

- **Por delegación de Victor al advisor (la 209, 2026-12-07; reversibles; solo estas, no regla permanente).** Victor:
  «Y respecto a todo lo que depende de mi respuesta, favor de consultarlo con advisor». Contesta la lista
  `_scratch/S209-lista-victor.md`. Fuente: `_scratch/S209-decisiones-victor.md`. Aplicadas en la 210
  (`detail/S210-ola15.md`). Su «ok» del mismo día cubrió el merge y el push de `fix/s209-ola14`, nada más.
  1. **Sync, un carril con autor y revisor Fable, solo jest:** `R9-839` se arregla (`over` = `intent.before` si
     coincide con la marca); `R9-840`, en commit propio después, y si el revisor lo bloquea o sale de `intents.ts`, se
     quita y queda abierto; `R9-846` se mide, y se arregla solo si se reproduce y cabe en `queueFor` (si no, se acepta
     con la sonda); `R9-842` (la conducta) se acepta, con la marca recién con `R9-839` mergeado; `R9-843` y `R9-844`,
     solo sondas: si alguna pierde filas, es una pregunta nueva para Victor (esta delegación no cubre esos arreglos).
  2. **Dinero:** `R9-835` se arregla con un plazo (al vencer, no enlazar y no cobrar, con una prueba que lo fija;
     conducta de dinero: §8); `R9-834` se mide y, si se reproduce, se arregla con `unreadLinkUid`; `R9-832` queda
     abierto y sin tocar (pide una compra de prueba en el AVD con la cuenta de Victor: su OK y su presencia);
     `R9-833` se acepta, sin texto nuevo.
  3. **Audio:** `R9-826` se acepta como resto de `R9-822`; `R9-825`, el resto aceptado.

- **Por delegación de Victor al advisor (la 207, 2026-12-03; reversibles; solo estas, no regla permanente).** Victor:
  «lo que me toca decidir lo dejo a consideración del advisor»; el OK del merge sigue siendo suyo. Fuente:
  `_scratch/S207-decisiones-victor.md`. Aplicadas en la 207b (`detail/S207-ola12.md` §2).
  1. **`R9-804`, la tinta:** rojo solo donde llega al umbral contra todo el degradado bajo el texto; donde no, la
     tinta del texto; sin colores nuevos. Medido en el aparato antes del merge.
  2. **La B de `R9-135` (condición (a) `anonHadExtras`):** no se toca en la 207; P3 abierto (`R9-832`). Si entra, rama
     aparte con la compuerta del AVD.
  3. **El límite de `R9-813`:** aceptado porque ninguna compra queda apagada sin camino de vuelta (`R9-831`).
  4. **`R9-825`:** entra EN PARTE y la entrada queda abierta.
  5. **`R9-503`:** los 2 lugares cierran la entrada; lo demás de la familia, sin hacer por decisión.
  6. **`R9-809`, la variante de revM2** (de la 207b, con la misma delegación): entra como commit aparte (`19df99eb`)
     porque pasó una ronda de revisión (revM3). Conducta nueva de dinero (§8).

- **Las respuestas de Victor del 2026-12-02 (la 202, una pregunta con cuatro ítems).** Detalle:
  `detail/S202-ola9.md` §3.
  1. **`R9-135` P1 y P2: «Rama aparte».** Sobre la opción B, en su rama, con revisor Fable; cambian a sabiendas las
     pruebas «no se enlaza»; el hueco de la primera lectura caída: P1 lee antes de enlazar. NO entra a `main` con la
     ola: merge aparte, después de medirla en el AVD (hecho en `fix/s202-r9135-p1p2`).
  2. **Mt 4:4: «Mateo, como quedó».**
  3. **La regla extendida de dC6 (versículos con referencia y sin comillas, también literales) queda, y las dos
     dudosas se arreglan:** Jn 5:39 (en) al literal WEB (quedó recortada y entre comillas, como el español); «Toda la
     Escritura habla de Él» queda frase propia con «cf. Lucas 24:27», es y en (hecho por dC7).
  4. **Entran `R9-794` (arreglar la letra roja con el karaoke) y el sync nuevo** (`R9-793`, solo prueba; la pieza de
     reconexión de `R9-126`, con revisor Fable). **`R9-792`: aceptado. `R9-707`: sigue aceptado como el 2026-11-29**
     (la regla `alreadyOwned` no se prueba).
  - Además, a mitad de la sesión: **los revisores pueden ir por el crédito de la Console** (100 USD promocionales,
    `claude --bare -p` con `_scratch/S202-sdk.sh.txt`), y el orquestador creó la llave en el navegador con su OK
    (`~/.claude/essb-console-key.txt`, 30 días).
  - **Al cierre de la 202 (2026-12-02, una pregunta con cuatro ítems):** merge y push de `fix/s202-ola9`, sí. **La
    reconexión de `R9-126` entra en la 203, tras medir** (segunda pasada de revisor sobre la forma commiteada y la
    compuerta de emulador; rama `fix/s202-r126-reconexion`). **Dinero, `R9-135`: solo el prototipo B2** entra a
    `fix/s202-r9135-p1p2` antes de medir en el AVD; el A no (la fila 2 queda como residuo aceptado). **Para la próxima
    ola: `R9-803`** (sobre un resaltado, las palabras de Jesús en `onHighlight`, también en reposo) **y el contenido**
    (`R9-808`, «cf.» en las 7 aplicaciones de Luz diaria; `R9-807`, borrador de `whyBody` en inglés para su
    aprobación). La palabra encendida del karaoke y `R9-804` NO se marcaron: quedan abiertos, sin tocar.

- **Las cuatro respuestas de Victor del 2026-12-02 (la 201, en el chat).** Detalle: `detail/S201-emulador-ola8.md` §3.
  1. **Contenido de la 200: «todas las recomendadas».** Los 9 puntos (Josué 1:9 de Luz diaria en inglés, literal WEB;
     las mayúsculas del verso poético de RVR1960 se copian dentro de la cita; «Él sana» con tilde; `psalms-103-2` por
     resta; «only born Son»; los 40 títulos de los planes e «I Am» sin comillas; He 12:2 sin repetir el rótulo;
     wisdom[4] sin comillas; los recortes, «...»), hechos por dC5. Los «dejar»: `R9-784` F-1 y F-2 (aceptado). El resto
     de la lista de la 200: DEJAR, por decisión de Victor en el chat (2026-12-02, «Todas las recomendadas»): hos-13-14 (ninguna salida literal encaja), james-1-2 («various temptations», el literal WEB), 1peter-3-15, isa-40-3 (la asimetría es/en), «santo» (Gn 2:3), Daniel «es el título», Lamentaciones en frase propia y galatians-6-9 (es) como quedó en la 200.
  2. **3B de `R9-135`: sí**, con una compra de prueba; el reembolso lo hace el orquestador por Chrome (hecho).
  3. **Crashlytics, solo lectura: sí** (hecho).
  4. **«Más agentes»: sync (`R9-780`, `R9-781`, `R9-782`) y dinero (`R9-684`, `R9-707`, `R9-709`).** Es la autorización
     escrita de esos dos carriles en la 201 (el dinero es «nunca por defecto»; para trabajo nuevo de sync, preguntar).

- **Sync en la ola 6 (Victor, 2026-11-30, S197):** la regla del 2026-11-29 («sync no se toca más salvo por un P2 o
  por lo que mida el emulador») se LEVANTÓ para la ola 6 a pedido de Victor («Sí, todos»), con revisor por carril.
  Para la 198 y la 199 siguió levantada solo para terminar las ramas de la ola 6 (`detail/S197-ola6.md` §3; la pila
  entró en la 199); para trabajo nuevo de sync, preguntar. **L2c (`R9-520`) no entró en la 199: Victor dijo NO**
  (espera además al emulador). Victor pide «muchísimos agentes Opus»: el tope duro es 20 a la vez
  (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`); el techo sin corte por uso, 11.

- **El método rápido (Victor, 2026-11-26, tras la 188: «hay que aplicar todo… avanzar muchísimo mejor y con un
  método súper óptimo»; diseñado con el asesor).** Por qué: la tanda 3 costó cinco sesiones para seis P2; el ritmo
  era menos de un P2 por sesión, y cada revisión registraba uno o dos nuevos. Manda sobre el orden de tandas de la
  §4 y sobre «una tanda por sesión».
  1. **Un número.** El final de la fase es 0 P1 y 0 P2: todo mensaje final da primero P1 + P2 (74 al cierre de la
     188); el total de abiertos va después.
  2. **Re-triaje de los P2 (la 189, solo lectura).** Cada P2 abierto cae en una clase: **ya arreglado** por trabajo
     posterior (se cierra solo con una sonda o un sha, nunca por lectura; sobre todo los 37 viejos fuera de tanda,
     `R9-3` a `R9-167`, `R9-558`, `R9-620`); **no es A** según la regla 1 del triaje (se propone bajarlo a P3;
     Victor aprueba la lista; lo que toca A(1) o A(2) sigue P2; esto corrige severidades viejas, no arregla nada);
     **espera a Victor** (un solo mensaje, cada uno con la respuesta recomendada); **P2 real**, repartido en
     carriles disjuntos por los archivos que nombra su entrada. Los carriles reemplazan las tandas 4 a 9.
  3. **Olas, no tandas.** Cada ola: 3 o 4 agentes con `isolation: "worktree"`, un carril cada uno (carriles P2 y
     lotes D mezclados). Cada agente corre solo sus pruebas con `--maxWorkers` bajo; el orquestador corre el
     validate una vez por ola. Un merge y un CI por ola.
  4. **«Verla fallar primero», con un script.** Toma un sha y una ruta de prueba, pone los archivos de producción
     del padre, corre jest esperando rojo, restaura y comprueba el `diff` vacío. El orquestador verifica cada commit
     de agente con una llamada.
  5. **La revisión, dentro de la ola.** Un agente de solo lectura que no escribió el carril lee su diff antes del
     merge (consumidores, vecinos, la matriz de la §5). Sin sesión de revisión aparte.
  6. **Lo vivo, en lote.** Cada arreglo anota lo «no medible en jest» en un solo archivo de pendientes en vivo; una
     sesión de emulador cada dos olas. Lo que quedó de la 188b va ahí; nada de eso bloquea.
  7. **La clase del toast, con una guarda y no con una lista.** Una prueba de jest que cae si un archivo tiene
     `<Modal` y `useToast` sin `ToastHost`, y medir si subir el `numberOfLines` por defecto de `Toast.tsx` es
     seguro. El `ToastHost` del editor de resaltados (`R9-415`) va primero en el primer lote D; no se gasta una
     sesión en reproducirlo.
  8. **Menos gasto fijo.** Un script de arranque (estado, conteos, las entradas que nombra el mensaje) y uno de
     cierre (TSV, validador, checkpoint, validate). El detalle en prosa, solo para hallazgos.

  No se promete un ritmo: la estimación sale de la clasificación de la 189. **Las tres respuestas de Victor
  (2026-11-26, «de acuerdo», sobre la recomendación hecha con el asesor):**
  - **Agentes** (superado en el modelo y en el tamaño de la ola por «Olas con Max», abajo, 2026-11-27). Opus 5.5
    para todo lo que decide (clasificar, arreglar, revisar); Fable no (sin margen). En la
    primera ola, Sonnet 5.5 en un solo lote D, a prueba: si el script de verla fallar y el revisor lo aprueban,
    queda para los lotes simples. La 189: 4 de solo lectura, y el orquestador lee TODA bajada propuesta. Las olas:
    3 que escriben y 1 revisor; a 4 o 5 si la primera sale sin caídas por carga ni conflictos. Una sola ola grande
    por ventana de 5 h (la 129 se cortó entera en la segunda). Agentes × `--maxWorkers` por debajo de 32 núcleos.
    `translations.ts` lo tocan casi todos: las ramas se mergean de a una.
  - **Decisiones por defecto.** Una decisión técnica o de interfaz, reversible en el código, escrita en esta §7 con
    su porqué y «Victor puede cambiarlo», rige si Victor arranca la sesión siguiente sin objetar. Nunca por
    defecto: merge y push, la lista de bajadas de P2, dinero o premium, contenido teológico o bíblico, lo legal,
    borrar datos de la nube o de cuentas, lo que vive fuera del repo. Se revisa al lanzar (hoy es prueba interna).
  - **Validate de un checkpoint de docs.** Si `git diff --quiet <último sha con CI verde> HEAD -- . ':!DOCS'` sale
    vacío, basta `npx prettier --check "DOCS/REVIEW_2026-09/**/*.md"` y el validador de estado; si cambió código,
    el validate entero. El CI tras el push sigue siendo el control.
  - **Decisiones por defecto de la ola 1 (la 190; Victor puede cambiarlas).**
    - **Sonnet 5.5 queda para lotes D simples**, con el grep de consumidores a cargo del revisor. No va a lotes donde
      el valor devuelto alimenta un estado o una pantalla. Por qué: en `R9-601` el arreglo y la prueba salieron
      bien, pero no miró qué hacían los llamadores con lo devuelto (`R9-641`).
    - **La tinta del aviso (`R9-454`) cambia también el modo claro:** cada variante usa la tinta del tema que más
      contrasta. Por qué: una regla para todos los temas, sin colores fijos; success y warning en claro ganan contraste.
    - **`R9-164`:** un retenido sin copia en la nube se suelta y la copia local se queda; con la lectura fallida,
      sigue retenido para el enganche siguiente. Por qué: es el trato de la rama en vivo de `R9-160` (nunca borrar,
      soltar), y un `deleteAccount` fallido no puede borrar filas del teléfono.
    - **`R9-167`:** abrir la Mesa y tocar un botón sin editar ya no escribe ni sube la entrada en «editado más
      recientemente». Por qué: abrir no es editar; reescribir todo era lo que pisaba la ilustración.
    - **`R9-430`:** la búsqueda rehecha por el cambio de versión es silenciosa: no cuenta para logros ni entra al
      historial. Por qué: la búsqueda no es nueva, solo cambia de versión.
    - **El tope por defecto del aviso (`R9-638`) pasa de 2 a 6 líneas en toda la app.** Por qué: con 2 se cortaban 15
      de 138 textos a escala 1,0 y 65 a 2,0 (modelo de ajuste del agente, calibrado con las capturas de la 186; no
      medido en vivo). Con 6, 0 a 1,0 y 8 a 2,0. Un aviso largo tapa más arriba: pendientes en vivo.
    - **`R9-601`:** ante una lectura fallida, el store no escribe y devuelve vacío, sin relanzar al llamador. Por qué:
      los cuatro llamadores no tienen `.catch`; relanzar daría un rechazo sin manejar. La pantalla vacía: `R9-641`.
  - **Olas con Max (Victor, 2026-11-27: contrató Max x5).** Fable 5.2 vuelve para lo que decide: los carriles de
    datos y de cuentas, los revisores, y como principal en las sesiones de ola. El resto de los agentes, Opus 5.5. El
    cierre de una ola, con Opus 5.5 y esfuerzo `medium`. Medido en la 191: 8 que escriben y 4 revisores Fable
    agotaron la ventana de 5 h en unas 2 h. Por eso: los que escriben en una ventana (dos lotes de 4), y los
    revisores en la siguiente, de a dos. Todo agente escribe su avance en disco desde el principio. Victor no quiere
    gastar los reinicios gratis de la ventana sin decirlo él.
  - **Decisiones por defecto de la ola 2 (la 191; Victor puede cambiarlas).** Las de dinero no van aquí (abajo).
    - **Lector (`R9-57`):** la guarda del atrás va en `onRequestClose` de la hoja (el atrás lo recibe el Modal, S138).
      Borrar manda una lápida con confirmación, como Notas. «Sucio» es el borrador recortado distinto del texto con
      que abrió. El salto por chip sigue guardando y cerrando sin preguntar. Por qué: el mismo trato que Notas.
    - **`R9-566`:** sin claves nuevas; un color fuera de la paleta se nombra por su hex. Por qué: no hay nombre.
    - **`R9-525`:** las cinco pantallas leen la versión del proveedor también al montar. Sin elección guardada usan
      la del proveedor, no RVR1960; la recarga muestra el spinner completo; «Memorizar» en la Luz diaria archiva la
      versión del texto en pantalla. Por qué: una sola fuente de la versión.
    - **`R9-482`:** la guarda no se limpia tras el éxito. Por qué: limpiarla reabre el hueco durante la salida.
    - **`R9-648`:** el debounce se empuja (flush), no se cancela. Por qué: cancelar perdería un pendiente de otro
      pasaje.
    - **`R9-508`:** pasado el tope, bloquear y avisar en vez de recortar; los topes no suben. Por qué: una app vieja
      no decodificaría un paquete más grande.
    - **`R9-509`:** solo cambiar el nombre conserva los días; cambiar ritmo o pasajes rearma el plan. Por qué: el
      plan es otro. Su costo, el progreso por número de día, es `R9-653` (P2).
    - **`R9-512`:** la clave del enlace es `n` y `v` no sube (una app vieja la ignora y lee la duración por
      defecto); el código lleva la duración como 4.ª parte, solo unida con guion (una app vieja lo rechaza). Una
      palabra detrás del código lo invalida, sin caer a la duración por defecto. Por qué: con la duración por
      defecto, enlace y código son los de antes. Alternativa (revisor B, H2): subir `v` solo cuando viaja `n`.
    - **`R9-510`:** un valor bajo el mínimo espera al blur; uno sobre el máximo se acota. **`R9-542`:** el texto
      visible es el label y la acción va al hint. Por qué: lo que se oye coincide con lo que se ve.
    - **`R9-558`:** el reset conserva los packs y borra solo las versiones que vienen con la app; ya no repara un
      pack corrupto (Quitar y Descargar); el diálogo cambió en los dos idiomas. Por qué: no pierde nada descargado.
    - **`R9-470`:** se salta todo nombre heredado del prototipo, no una lista de tres. **`R9-557`:** «nada
      restaurado» va en un toast de error, sin diálogo; no se rechaza por `app.package`. **`R9-529`:** sin retener
      escrituras durante la relectura. Por qué: lo mínimo que cierra cada uno.
    - **El mazo (`R9-475`, `R9-496`):** el arreglo va en el contexto; las cartas viejas con nombre en español no se
      renombran. Por qué: su clave es el id del documento en la nube.
    - **`R9-456`:** un velo de la tinta oscura del tema al 40 % bajo la fila; las etiquetas pierden su alfa de 0,75.
      Por qué: elegir solo la tinta no alcanzaba (la oscura falla en 64 de 65 degradados); con 35 %, forest de mañana
      da 4,45.
    - **`R9-426`:** el corte del avanzador mira solo señales positivas (oculto, pausado o sonando), y un arranque
      directo abre una corrida nueva. Su resto es `R9-654`. **`R9-477`:** el script expone `parseStep` y corre
      `main()` solo como script.
    - **Cuentas y sync:** `R9-158`, el reclamo fallido vive en memoria (el disco es lo que falló; el resto, en su
      entrada); `R9-134`, el sembrado sigue sin estricto (medido inocuo); `R9-26`, el rearme se mueve, no se duplica
      (duplicado dejaba pasar un segundo `signInAnonymously`); `R9-646`, la regla va antes de la rama de la escritura
      en cola (el trato de `R9-164`); `R9-645`, saltar en vez de leer en paralelo (no cambia el orden de ninguna
      lectura; su costo es `R9-657`).
    - **El dinero (carril 8) no rige por defecto** (arriba, «Nunca por defecto»): queda en el código y Victor lo ve
      antes de publicar. `R9-20`, el regex laxo (A-Z0-9, como `formatCodeInput`); `R9-620`, los plazos (20, 15 y 30 s;
      packs sin tope total); `R9-576`, la guarda no se suelta al cerrar (soltarla puede cobrar dos veces); `R9-418`,
      lo que toca el dinero queda fuera del scroll. El «re-grant permanente» y el significado de `redeemed` siguen
      abiertos en `R9-651` (§8).
  - **Decididas por Victor el 2026-11-27.** **`R9-21`: un código reservado no se libera nunca** (pregunta directa en
    el chat). Un código cuyo grant fue rechazado queda atado a la cuenta que lo intentó; esa cuenta reintenta y lo
    recibe; otra cuenta, 409. **Liberarlo a mano:** tras comprobar en RevenueCat que esa cuenta no tiene el
    entitlement, en `giftCodes/<código>` poner `redeemed: false`, y `redeemedByUid` y `redeemedAt` en `null`.
  - **Decididas por el orquestador con la delegación de Victor del 2026-11-27** («del cuello de botella lo dejo a tu
    mejor criterio»; Victor puede cambiarlas):
    - **`R9-126`, opción B: «a la cuenta».** Restaurar un respaldo lleva lo restaurado a la cuenta (el import
      reestampa `updatedAt`). Por qué: era la recomendación de la 154 (`detail/S154-arreglos-v2.md` §6); el usuario
      que restaura espera verlo en sus otros aparatos.
    - **`R9-410` y `R9-411` entran en la 192.**
    - **`R9-562` pasa a P1** y entra en la 192. Por qué: pierde texto que el usuario escribió (la nota), sin
      confirmar ni deshacer. No es P0 porque media un gesto de quitar; `R9-44`, el mismo dato, fue P0 en la 6.
  - **Decididas por el orquestador con la delegación de Victor del 2026-11-27, al cerrar la 191** («con respecto a lo
    que me espera a mí, lo dejo a tu mejor criterio»; Victor puede cambiarlas):
    - **`R9-477`, la regla del corchete: se acepta, acotada al griego.** Por qué: es la referencia inglesa que trae la
      propia fuente, y el revisor D la comprobó en los 38 grupos contra la semilla, en RVR1960 y en WEB. No se
      inventa ni se mueve ninguna palabra. La 192 (carril 17) la acota a `lang === 'G'`, corrige el comentario,
      reconstruye el pack y mide (sin aborto, `total` 235 más alto, ninguna clave duplicada). Republicarlo en Pages va
      por la autorización durable (abajo, punto 2), con sus condiciones (`R9-483`: deja viejos los packs instalados).
    - **El corazón de Home avisa al quitar un favorito** (un toast, como el del lector; `R9-658`). Por qué: quita la
      categoría y las colecciones con el favorito, y el mismo gesto en el lector ya avisa. Carril 17. **Corregido en el
      cierre de la 191:** la nota que se lleva es la etiqueta que el usuario escribió en un marcador migrado, y el
      toast no la salva; `R9-658` sube a P2 y el carril 17 decide confirmar o deshacer cuando hay nota.
    - **El par de cartas ya duplicado en el mazo: no se borra nada de la nube** (`R9-659`). Las dos cartas se tratan
      como una al leer (la misma identidad de versículo). Por qué: borrar un documento de la nube nunca va por
      defecto, y no se pierde carta. P3, sin carril todavía.
    - **El orden de publicación es regla** (`RECETAS.md`, «Publicar»): ninguna versión de la app con los plazos de
      `R9-620` se publica sin desplegar antes `vercel/gift-code-redeem` y sin mirar la hoja de ofrenda en el
      emulador. El despliegue va por la autorización durable
      (abajo, punto 1), con su comprobación previa.
    - **La cuenta de Google de prueba (`R9-135`) la crea la sesión de emulador con Victor presente** (Victor,
      2026-11-28: «también ocupo que me ayudes con eso»). Victor dicta nombre y fecha de nacimiento, y da el número y
      el SMS en ese momento; la contraseña la teclea él en el navegador. Ni la contraseña ni el número pasan a un
      archivo, a la memoria ni a un commit.
  - **Autorización durable de Victor (2026-11-27: «yo te doy la autorización para lo de las credenciales y todo»).**
    Cuatro acciones hacia afuera, y solo esas, cada una con su condición. Reemplaza, para ellas, el «cada paso en vivo
    pide el OK de Victor» de la 189. Fuera de la lista rigen las reglas de siempre: merge y push con su OK, nada con
    dinero real, no borrar datos, colecciones ni cuentas, nunca su teléfono.
    1. **Desplegar `vercel/gift-code-redeem` en producción**, tras el merge a `main` con CI verde, y solo si antes pasa
       esta comprobación (una sonda de jest sin commitear): el cliente VIEJO (`git show
b54ac0fa:src/lib/offering/giftCodeService.ts`) contra el handler NUEVO da lo mismo que hoy en canje bueno,
       código inexistente, código ya canjeado por otro y código mal formado. Si una celda empeora para el usuario, no
       se despliega y se le dice. Desde `vercel/gift-code-redeem`, `npx vercel --prod` (enlazado en
       `.vercel/project.json`; sin sesión, Victor corre `! npx vercel login`). Sin tocar variables de entorno. Después,
       una llamada de humo con un código MAL FORMADO y sin token (400 o 401), nunca un código real. Se anotan la URL y
       el id del despliegue anterior, para `npx vercel rollback`.
    2. **Republicar el pack de originales en Pages**, solo reconstruido y MEDIDO (sin aborto, `total` 235 más alto,
       ninguna clave duplicada, 2 Co 13:13-14 y Fil 1:16-17 con palabras), tras leer ENTERA la memoria
       `reference_essb-github-pages-pack-publishing` y la entrada `R9-483`. Si deja sin originales a quien ya tiene el
       pack instalado, se para y se le pregunta.
    3. **La consola de Firebase, para `R9-4` y `R9-136`:** leer las reglas vivas y versionarlas; App Check SOLO en
       monitoreo; un cambio de reglas se publica solo tras pasar contra la app real en el emulador, con el release
       anterior anotado. Nunca «enforce» de App Check ni reglas más estrictas sin esa medida.
    4. **La cuenta de Google de prueba (`R9-135`):** la crea la sesión de emulador con Victor presente (arriba); con
       ella, tester de licencias en Play Console, la cuenta en el AVD y la medición. Sin compras con dinero real.

- **El flujo de trabajo, desde la sesión 153 (Victor, 2026-11-16: «apliquemos todo lo que nos convenga», tras el
  video de los 7 principios de Karpathy; el análisis está en `detail/S152-arreglos-pruebas.md` §10).**
  - **Esfuerzo por tipo de sesión.** `high` para arreglos y revisiones. `medium` para lo mecánico: un cierre, un
    checkpoint, un merge, un `S1NN-CIERRE-PROMPT`, la memoria. **Lo pone el orquestador** (Victor, 2026-11-16: «que
    tú seas quien modifica el esfuerzo»): al cerrar cada sesión, tras escribir el mensaje siguiente, corre
    `node DOCS/REVIEW_2026-09/tools/esfuerzo.cjs.txt <nivel>` con el nivel de la sesión siguiente, y el mensaje lo
    dice. Vale desde el chat siguiente (no cambia el chat en curso); el statusline lo muestra al arrancar. Si algo
    falla dos veces con `medium`, el orquestador lo dice y pone `high` para el chat siguiente. El esfuerzo pesa poco
    en el costo (la salida es el 13 %, medido en la 141): el ahorro grande es el contexto y los agentes.
    En TODA parada, también un corte por ~100 llamadas con un CIERRE-PROMPT, `esfuerzo.cjs.txt` es el último
    comando antes del mensaje final, y ese mensaje dice el nivel que quedó (se pasó en la 168 al cortar).
    **Y el MODELO también (Victor, 2026-11-28: «el modelo y el effort deberían quedar configurados en automático»):**
    `esfuerzo.cjs.txt <nivel> <opus|fable>` escribe además `model` en `~/.claude/settings.json`. Se pasa SIEMPRE el
    2.º argumento, con el modelo de la sesión siguiente (olas y arreglos: `fable`; cierres, emulador y docs: `opus`,
    o lo que diga su prompt), y el mensaje final dice los dos.
  - **El mensaje de la sesión, corto.** Lleva el objetivo, el alcance, el estado esperado de git y lo que NO va. Las
    reglas fijas viven en `CONTINUAR.md` §5, `RECETAS.md` y `REGLAS.md`, y no se copian al mensaje. El modelo:
    `_scratch/S153-PROMPT.md`.
  - **Los informes, cortos.** Frases de 20 palabras o menos, voz activa, una idea por frase. Una tabla o un
    diagrama antes que tres párrafos. Vale para el mensaje final a Victor, la bitácora de `INDEX.md` y el
    encabezado de una entrada de `BUGS.md`. El detalle de una sesión puede ser largo, pero cada frase sigue la regla.
  - **Agentes: el modelo y el esfuerzo los elige el orquestador** (Victor, 2026-11-16: «automáticamente
    seleccionar el modelo de los agentes»). Cuántos, los sigue pidiendo Victor. Esta es la instrucción explícita
    que pide la herramienta para fijar `model` y `effort` en cada llamada:
    - diseña o escribe pruebas, arreglos o sondas nuevas, o busca romper lo integrado: el modelo principal y el
      esfuerzo de la sesión; puede ir como `fork` (hereda el contexto, el modelo y el esfuerzo);
    - solo corre scripts dados y compara salidas (una matriz, una re-medición, un checkpoint): `model: "sonnet"`,
      `effort: "medium"`, `general-purpose` con las reglas completas en un archivo (un `fork` ignora `model`);
    - solo localiza código o archivos: `Explore`, `model: "sonnet"`, `effort: "low"`.
      Ante la duda, el modelo principal. Lo que un script puede filtrar se filtra sin IA. El mensaje final a Victor
      dice qué modelo y esfuerzo llevó cada agente.
  - **El banco propio: `BANCO.md`** (escrito en la 152, siete tareas con la respuesta conocida, cada una un error
    real de la IA en esta revisión). Sirve para comparar un esfuerzo o un modelo con otro antes de cambiar un
    defecto de arriba. Se corre cuando Victor lo pide. **El orquestador se lo recomienda** al cerrar una sesión si se
    cumple uno de los momentos de su sección «Cuándo recomendarlo» (un modelo nuevo, un defecto que se quiere bajar,
    un agente barato que se equivocó dos veces, la cuota que no alcanza, una tanda grande nueva).

- **El triaje de los P3 y la entrada de hallazgos nuevos (Victor, 2026-11-25: «adelante con las reglas que
  necesitan mi OK», con el criterio revisado por el asesor y por un agente Fable sobre 26 P3 reales).** Por qué:
  desde la 142 se arreglaron 66 hallazgos y entraron 64, casi todos P3 de las revisiones de diff. Saldo neto: −4 en
  40 sesiones. El final de la fase sigue siendo 0 P1 y 0 P2 abiertos; el triaje no lo acorta, quita el ruido.
  - **Regla 1, el criterio.** Cada P3 abierto cae en un grupo:
    - **A, se arregla.** (1) Pierde, altera, resucita o deja distinto entre aparatos, o con la nube, algo que el
      usuario escribió o borró; puntos y estadísticas derivadas no cuentan. (2) Dice «guardado», «restaurado»,
      «pagado» o «borrado» cuando no lo está, o muestra mal un texto o una cita bíblica. (3) Tira la app o la deja
      sin salida. (4) Deja un contenido o una acción inalcanzable (lector de pantalla, texto grande, contraste).
      (5) Expone datos o credenciales. (6) Contradice una decisión de esta §7 o una regla fija: el premium no quita
      lo gratis, el cuidado teológico, la fidelidad bíblica.
    - **B, aceptado.** Lo que no cae en A. Se cierra con la marca `✅ ACEPTADO en la sesión N (triaje)`, seguida de
      la cláusula y una frase. Pruebas y CI van a B solo con un revert visto: el que ya documenta la entrada, o uno
      que corre el orquestador (revert, jest, restaurar, `git diff` vacío). Si la puerta no atrapa y protege un
      A(1), van a D.
    - **C, fusionado.** «Familia de» o «raíz de» otro abierto; «vecino de» no es fusión. Se cierra en el que queda,
      que recibe la consecuencia en su entrada. Una fusión hacia uno que espera a Victor hereda la espera.
    - **D, lote.** Es una parte de A, no de B: lo que no cae en A no entra a D, aunque sea barato. Un A con arreglo
      corto, en archivos propios y prueba simple; también una frontera con arreglo propuesto y sonda hecha. Lo
      reparten agentes en paralelo; cada commit, con su revert por pieza. Ejemplo: `R9-637` es D solo para los
      modales donde el toast tapado es un aviso de A(2) (un error al guardar, pagar o restaurar); los demás, B.
    - **E, espera al dueño.** Lo decide Victor o vive fuera del repo (consola, legal). Sigue abierto, sin tocar. Además
      de los del «NO» de cada mensaje, la muestra de Fable marcó como E a `R9-490`, `R9-505`, `R9-522`, `R9-523`,
      `R9-527`, `R9-551`, `R9-419` y `R9-554` (los ocho, P3 abiertos en `ESTADO.tsv`); la 185 lo confirma.
    - **Precedencia:** E, después C, después A (D si es corto), y B al final.
    - **En la duda entre A y B, va a B**, salvo que toque A(1) o A(2): una divergencia silenciosa nadie la reporta,
      así que no se acepta esperando que alguien la reabra.
  - **Regla 2, una excepción a «medir, no leer» (§5).** Un P3 hallado por lectura, sin daño medido y fuera de A, se
    acepta cuando medirlo cuesta más que el riesgo.
  - **Regla 3, la entrada.** Una revisión de diff mira lo que el diff cambió. Un P3 nuevo, del diff o anterior a él, se registra solo si cae en A. El resto va en una línea del detalle,
    sin entrada.
  - **Regla 4, qué diff se revisa.** Solo el de un arreglo P1 o P2. Un arreglo P3 (también los lotes D) se verifica
    con su revert por pieza y el validate, sin sesión de revisión.
  - **La sesión de triaje (`_scratch/S185-PROMPT.md`).** Seis agentes de solo lectura, dos por familia (pruebas y
    CI; sync, dinero y respaldo; pantallas), que no se ven entre sí. Cada uno devuelve un TSV: id, grupo, cláusula,
    frase citada de la entrada y marca de frontera, calibrado con los 14 aceptados de `ESTADO.tsv`. El orquestador
    lee los desacuerdos, toda frontera (Fable espera unas 40) y todo B que nombre pérdida, texto falso o crash. La
    lista de aceptados va en el detalle, y Victor la ve antes del merge. Estimación de Fable: quedan unos 73
    abiertos de 189 (de 53 a 93, según dónde caiga la frontera).

- **Las seis preguntas de la 189 (decididas por delegación de Victor, 2026-11-26: «De acuerdo a las 6 … qué
  advisor decida»; Victor puede cambiarlo).** El detalle: `detail/S189-retriaje-p2.md` §5.
  - `R9-31`: la transacción no exclusiva queda, ACEPTADO (la exclusiva sola midió peor; pierde solo un rollback).
  - `R9-118`: se quita el step de Codecov (`count: 0`; un verde que no mide confunde). Carril 13.
  - `R9-158`: fallar cerrado (preguntar), con el fallo de escritura de `claimLocalStore`. Carril 9.
  - `R9-4`: versionar las reglas vivas tal cual; solo GET, nunca desplegar. Carril 13, fuera de la ola 1.
  - `R9-136`: dirección aprobada (borrador de la 169 §4, App Check en monitoreo); cada paso en vivo, con el OK de
    Victor. No se fusiona con `R9-4`.
  - `R9-135`: sin cambios; espera la cuenta de Google de prueba (pendientes en vivo).

- **`R9-498` y `R9-511`: cómo se guarda lo que no entra (decidido por Claude en la 187c, por delegación de Victor
  del 2026-11-26: «lo dejo a tu mejor criterio»; Victor puede cambiarlo).** El detalle: `detail/S187-arreglos-tanda-3.md` §1, §2 y §6.
  - **`R9-498`: el paseo «Orar la Escritura» se guarda en N entradas del diario** («Título (1/2)», «(2/2)»),
    partidas por versículo entero. Por qué: la otra salida (cajas con tope) dejaba ~19 caracteres por versículo en
    el Salmo 102, y subir el tope del diario no sirve (`parseOne` corta a 1000 al leer). Quién lo ve: el contador y
    el vacío del diario y `PrayerCard` (`requests.length`). Mirado en la 187c: el registro de días de oración
    (`recordTodayPrayer`) es por día, no por entrada; el diario no tiene sync por documento ni logros por entrada;
    viaja en el respaldo (`@prayer_requests_v1`) como cualquier entrada. **Sin medir:** el orden en que quedan en
    el diario (la 188, en vivo).
  - **`R9-511`: si el paquete del devocional recortaría texto, «Compartir» se frena** (toast con cuánto sobra, el
    borrador sigue) en vez de compartir y avisar. Por qué: con la hoja del sistema abierta el toast no se ve,
    Android no dice si la hoja se canceló, y lo recortado entraría en «Tus devocionales» y en «Reenviar».
  - **`R9-511`: el `maxLength` de una caja nunca baja de su propio texto.** Por qué: si un tope menor cortara un
    borrador viejo ya pasado, sería la pérdida que el arreglo viene a quitar. **Sin medir (hipótesis):** que el
    nativo no recorte al bajar el tope, y que `maxLength` 0 bloquee y no se lea como «sin límite» (la 188).
  - **Triaje de lo visto (reglas 1 y 3):** `makeStudyBundle` es A(1): `R9-640`. Cancelar la hoja en el camino
    normal es B (lo compartido queda entero en «Tus devocionales»). Con ~43 notas llenas, las cajas siguientes no
    dejan escribir y no hay contador del total: B (no pierde ni altera nada; es el tope del enlace), una línea en
    el detalle; un contador iría al backlog de ideas.
- **`R9-32` y `R9-31`: qué promete el respaldo (decidido por Claude en la sesión 183, por delegación de Victor del
  2026-11-25).** El detalle: `detail/S183-arreglos-tanda-2-parte-2.md` §2 y §3.
  - **`R9-32`: (a), un aviso neutro al volver de la hoja de Exportar.** Un `toast.info` tras `exportBackup` sin
    secciones degradadas (con degradadas sigue el aviso parcial): «Copia lista. Solo queda guardada donde la hayas
    enviado (Drive, Descargas…).»; en inglés, «Backup ready. It's only kept wherever you sent it (Drive,
    Downloads…).». Por qué: `shareAsync` no sabe si un destino guardó el archivo. El daño que nombra `R9-32` es la
    creencia falsa, y (a) la quita igual en Android e iOS, con una línea en los dos idiomas y sin flujo nativo nuevo
    que medir. En el chat se había recomendado (b). (b), guardar con el selector de carpetas del sistema (SAF), solo
    existe en Android (en iOS la hoja ya trae «Guardar en Archivos») y es una función, no un arreglo: va al backlog
    de ideas. Se implementa en la 184, y con eso `R9-32` se cierra.
  - **`R9-31`: el restore no borra en la nube.** Reemplaza los datos de ESTE aparato, y el diálogo lo dice. Por qué:
    la asimetría de lo irreversible. Un borrado de más en la nube alcanza a todos los aparatos de la cuenta y no hay
    copia en la nube para deshacerlo: un respaldo viejo borraría lo que se creó después en otro teléfono. Un elemento
    de más que vuelve se borra a mano. Lo que queda del bug es la mentira: «reemplaza tus datos» con sesión iniciada
    no es cierto para la cuenta. La 184 mide cuándo vuelve lo borrado y escribe el texto exacto, en los dos idiomas.

- **El premium es de quien dio la ofrenda: en el aparato donde estuvo, no se pierde al cerrar sesión, y la cuenta
  lo lleva a otros aparatos (`R9-119`; decidido por Claude el 2026-11-12, por delegación de Victor: «lo dejo a tu
  mejor consideración»; Victor puede cambiarlo).** La regla, en una línea: **un usuario anónimo nunca le cambia el
  dueño a RevenueCat; solo lo cambia una cuenta que inició sesión.**
  - **Por qué.** Es lo que la app ya prometía: «la ofrenda desbloquea premium PARA SIEMPRE» (abajo), y los dos
    docstrings originales decían que al cerrar sesión la ofrenda «stays unlocked on this device»; lo que falla es
    el código, no la intención. La compra es de la cuenta de la tienda del aparato, no de la cuenta de la app. Y es
    el patrón que la app ya usa: el anónimo no es dueño de nada (`setPrepAccount` y `claimLocalStore`, solo con
    cuenta).
  - **Lo que no cambia.** Iniciar sesión en otro aparato trae el premium. Iniciar sesión con OTRA cuenta en el
    mismo aparato muestra lo de esa cuenta. Un código de regalo se concede al uid de la CUENTA que lo canjea, y
    `giftCodeService` lo sigue enlazando él mismo. **Un anónimo no puede canjear** (corregido en la 147): el
    servidor rechaza el token anónimo y la hoja solo existe con cuenta (`R9-583`).
  - **Lo que se acepta.** Un aparato donde quien dio la ofrenda inició sesión una vez se queda con los extras tras
    cerrar sesión, aunque la compra se haya hecho en otro. Es una ofrenda voluntaria y la app completa es
    gratuita; el error que NO se acepta es el contrario, quitárselo a quien pagó. La alternativa exacta (cerrar la
    sesión de RevenueCat y restaurar en silencio desde la tienda) depende de la configuración de transferencias
    del panel de RevenueCat y puede quitarle el premium a quien paga y tiene dos aparatos.
  - **Lo que también se acepta, escrito en la 147:** con RevenueCat quieto en la cuenta que salió, lo que un
    anónimo compre después queda en el cliente de esa cuenta (el anónimo no es dueño de nada). Lo que NO se
    acepta es que le pase a una cuenta NUEVA creada por link: es `R9-580`.
  - **Cómo se hace: la tanda V1b (§4).** `AuthContext` deja de enlazar al anónimo que nace tras cerrar sesión, y
    `R9-135` se arregla con la misma regla: el uid de una cuenta que llegó antes de `initialize()` se enlaza al
    terminar, y un `logIn` que falló se reintenta. Con su reproducción, su prueba vista fallar y su revisión.
  - **A medir en esa tanda, sin decidir:** qué queda en RevenueCat tras «Eliminar cuenta» (con la regla, el
    aparato seguiría con el uid borrado como dueño). Si la V1b no lo cierra, va con la tanda V4 (cuenta).
    **Medido en la 146:** el aparato sigue con los extras y RevenueCat sigue respondiendo por el uid borrado,
    también tras un arranque en frío; el cliente con ese uid sigue existiendo en RevenueCat. Va con la V4.
  - **La regla, reescrita en la sesión 146 (decidido por Claude por delegación, 2026-11-12; Victor puede
    cambiarlo): el ENLACE automático (el `logIn` de RevenueCat) nunca lo dispara un anónimo; una RESTAURACIÓN no es
    un enlace, y vale para cualquiera, anónimo incluido.** Por qué: una restauración solo trae lo que es de la
    cuenta de la TIENDA del aparato, y quien la pide tiene esa cuenta en la mano; es la única manera de recuperar
    los extras para quien nunca inició sesión, y negársela sería quitárselo a quien pagó. Valen igual los tres
    caminos que restauran (el enlace, «ya comprado» en la ofrenda y «ya comprado» en la donación). Lo que la regla
    no puede prometer: que restaurar en un aparato no se lo saque a otro; eso lo decide el ajuste de
    transferencias del panel de RevenueCat, sin medir.
  - **`R9-579`, decidido con lo anterior:** la restauración de «ya comprado» en la donación se conserva; cuando es
    ella la que desbloquea los extras, la hoja lo dice (`offering.restoreSuccess`).
  - **Solo se commitea lo que es seguro con los DOS supuestos sobre RevenueCat (decidido por Claude por delegación
    de Victor, 2026-11-12, al cerrar la 145: «lo dejo a tu mejor consideración»; Victor puede cambiarlo).** Lo que
    no está medido: qué hace `logIn(uid)` con las compras hechas bajo el id anónimo de RevenueCat (las une al uid,
    o responde sin ellas). Si con el supuesto malo una pieza le quita los extras a quien pagó, esa pieza no se
    commitea: queda escrita y medida en el detalle, y su entrada sigue abierta. Por qué: es el mismo criterio de
    la decisión de arriba (el error que no se acepta es quitárselo a quien pagó); el daño de `R9-135` es bajo (el
    premium lo pagó alguien en ese aparato) y el del supuesto malo es alto (le pasa, al actualizar, a cada persona
    que ya dio la ofrenda); y el estado de hoy tras un arranque en frío, RevenueCat en su id anónimo, es el que
    tienen todos los que ya pagaron.
  - **Qué quedó esperando la medición con la cuenta de Google de prueba (sesión 146):** enlazar al terminar
    `initialize()` a la cuenta que llegó antes (la raíz de `R9-135`), y enlazar tras pasar de anónimo a Google con
    `linkWithCredential`. Hasta entonces, «la cuenta lo lleva a otros aparatos» no se cumple para quien compró con
    RevenueCat en su id anónimo: en el otro aparato hay que restaurar. Las dos piezas, su matriz con los dos
    supuestos y qué hay que medir: `detail/S146-arreglos-premium.md` §6.
- **Los textos de dinero de la sesión 144 quedan como están** (Victor, 2026-11-12, los dejó a consideración de
  Claude). Están en los dos idiomas en `detail/S144-arreglos-dinero.md` §8, y la 145 los revisa.
- **La fase de ARREGLOS va con Fable 5.2 como modelo principal, decidido por Victor el 2026-11-11 (al empezar la
  sesión 140).** Toda la fase, con sus revisiones de diff, va con Fable 5.2 como principal. Al terminarla se vuelve a
  Opus 5.5 como principal con Fable de asesor, y a las filas C P1 que faltan (`C17`, `C23`), con
  `_scratch/POSTARREGLOS-PROMPT-C17-C23.md`.
  - **Empieza en la 140** (la tanda 1, los tres P1: `detail/S140-arreglos-p1.md`); la 141 revisa su diff, también con
    Fable como principal y con emulador. El orden de las tandas siguientes está PROPUESTO en la §4 y lo decide Victor.
  - **Si se sigue re-revisando con Fable lo decide Victor:** no se propone. Los pilotos de re-revisión fueron la 132
    y la 133 (`A7`, `B4`), fuera de la serie.
  - **Desde la sesión 148, Opus 5.5 como principal mientras Victor no tenga margen de Fable (Victor, 2026-11-13:
    «ya tendría que usar Opus 5.5 porque ya no tengo casi margen»).** Cuando vuelva el margen, lo decide él.
  - **Los agentes los pide Victor:** si no los pide, la sesión va sin agentes. La nube sigue sin ser una opción.
  - **En una tanda de arreglos:** un commit por hallazgo, cada prueba vista FALLAR sin el arreglo (revert, correr,
    restaurar, `diff` del revert), el vecino cubierto o escrito como costo conocido, y lo nuevo que aparezca se
    registra y no se arregla salvo que sea la raíz común. La verificación en vivo va en la sesión que revisa el diff.

- **El ciclo de las pruebas de la Mesa se CIERRA con la sesión 112, decidido por Victor el 2026-10-27
  (tras la 111).** La 112 fue la última vuelta de revisión de `__tests__/prepAccount.test.ts` y
  `__tests__/backupPrepTurn.test.ts`.
  - **Por qué:** el ciclo revisión ↔ arreglo no converge. Las revisiones de la 102 a la 110 trajeron 4, 7,
    8, 5 y 11 nuevos, casi todos P3 de las pruebas, sin P0 y con `src/` casi quieto desde la 107: cada
    diseño de control tiene su cambio bueno que cae, y cada arreglo trae sus costos (`R9-401`..`R9-405`).
    Seguir gasta la cuota sin bajar el riesgo de la app.
  - **El corte:** si la 112 no encuentra nada con daño medido (en la app, o en una prueba-sonda que muestre
    pérdida o mezcla de datos), lo que encuentre queda como costo conocido, junto con `R9-401`..`R9-405`, y
    no hay una 113 de arreglos de estas pruebas. Si algo tiene daño medido, la 113 arregla SOLO eso, sin
    abrir otra revisión del ciclo. No se propone otra vuelta salvo que Victor la pida.
  - **Lo siguiente, en este orden, sin mezclar modos en una sesión (charter §3):** `A12` (Modo A, P0, «EN
    CURSO»: superficies de crash), en la terminal. Después, en una sesión aparte con emulador (Modo C: la
    receta de `reference_essb-device-testing-and-automation`, APK debug, nunca el teléfono de Victor), las
    filas C P0 de dinero y gating: `C15` (ofrenda), `C39` (donación), `C55` (canje de gift-code), `C16` y
    `C56` (gating premium), y `C6`, `C54`. Después, las P1/P2 (`A13`+, `B6`–`B10`) en tandas, una fila por
    agente.
  - **Lo que resultó en la 112:** tres verdes falsos con daño medido en una prueba-sonda (`R9-406`,
    `R9-407`, `R9-408`; ninguno lo abrió la 111: son gemelas de arreglos viejos en otro camino), así que
    la 113 arregla SOLO esos tres. `R9-409` (frases) y las notas «Medido en la 112» de `R9-396`, `R9-402`,
    `R9-403` y `R9-404` quedan como costo conocido, con `R9-401`..`R9-405`. `A12` va en la 114, en un chat
    nuevo (sin mezclar los arreglos con el Modo A). Detalle: `detail/S112-revision-del-diff-s111.md`.
  - **El cierre, en la 113 (2026-10-27): arreglado lo que tenía daño, el resto costo conocido.** La 113
    arregló `R9-406`, `R9-407` y `R9-408` (seis commits de pruebas, cada prueba nueva vista caer con su
    regresión y pasar con el código bueno), sin abrir otra revisión, y no hay una 114 que revise su diff.
    Lo que midió de más quedó escrito sin número en `R9-408` (dos costos del arreglo, sin daño). **El ciclo
    de las pruebas de la Mesa está CERRADO:** `R9-401`..`R9-405`, `R9-409`, las notas «Medido en la 112» y
    los costos de la 113 no se arreglan, y no se propone otra vuelta salvo que Victor la pida. Detalle:
    `detail/S113-arreglo-de-s112.md`.
  - **`A12`, cerrada en la 114 (2026-10-28):** los tres hilos cerraron con ocho nuevos (`R9-410`..`R9-417`),
    ninguno P0. El único disparador de un crash de arranque es un respaldo fabricado (`R9-410`). Con eso se
    cierra el Modo A P0. **Lo siguiente:** el Modo C P0 de dinero y gating, con emulador (la 115,
    `_scratch/S115-PROMPT.md`); después, las P1/P2 (`A13`+, `B6`–`B10`) en tandas, una fila por agente.
    Detalle: `detail/A12-superficies-crash.md`.
  - **El Modo C P0 de dinero y gating, medido en la 115 (2026-10-28):** cinco nuevos (`R9-418`..`R9-422`),
    ninguno P0. **Decidido por Victor en la sesión:** las compras paran en el diálogo de Play; «Restaurar»
    una sola vez (ocurrió sola, por `alreadyOwned`); `C55` y `C54` quedan «sin medir» antes que iniciar
    sesión con su cuenta. **Lo siguiente:** las P1/P2 (`A13`+, `B6`–`B10`) en tandas, una fila por agente (la
    116, `_scratch/S116-PROMPT.md`). Detalle: `detail/C15-hoja-ofrenda.md` y vecinos.
  - **La primera tanda del Modo A P1, en la 116 (2026-11-02):** `A13`, `A14` y `A15`, un agente por fila;
    cuatro nuevos (`R9-423`..`R9-426`), ninguno P0. `A13` cerrada; `A14` y `A15` siguen EN CURSO por el
    alcance que no se recorrió (en sus detalles). **Lo siguiente:** el resto de `A14` y `A15`, y `A16`+, en
    tandas (la 117, `_scratch/S117-PROMPT.md`). Detalle: `detail/A13-lector-capitulo.md` y vecinos.
  - **La segunda tanda, en la 117 (2026-11-02), SIN agentes (lo pidió Victor):** `A14` y `A15` cerradas,
    `A16` hecha; cinco nuevos (`R9-427`..`R9-431`), ninguno P0. **Lo siguiente:** `A17`+ por el orden del
    índice (la 118, `_scratch/S118-PROMPT.md`). Detalle: `detail/A16-busqueda.md` y vecinos.
  - **La tercera tanda, en la 118 (2026-11-02), sin agentes:** `A17` y `A18` cerradas; cinco nuevos
    (`R9-432`..`R9-436`), ninguno P0. `A19` no se empezó (mejor entera que a medias). **Lo siguiente:** `A19`+
    por el orden del índice (la 119, `_scratch/S119-PROMPT.md`). Detalle: `detail/A17-quiz.md` y
    `detail/A18-word-study.md`.
  - **La cuarta tanda, en la 119 (2026-11-02), en el mismo chat que la 118 (Victor: «continúa»), sin
    agentes:** `A19` cerrada; dos nuevos (`R9-437`, `R9-438`, P2), ninguno P0. **Lo siguiente:** `A20`+ por el
    orden del índice (la 120, `_scratch/S120-PROMPT.md`). Detalle: `detail/A19-home.md`.
  - **La quinta tanda, en la 120 (2026-11-02/03), con 2 agentes a pedido de Victor (solo midieron):** `A20`
    cerrada (🐛) y `A21` (✅); tres nuevos (`R9-439`..`R9-441`, P3), ninguno P0. **Lo siguiente:** `A22`+ por
    el orden del índice (la 121, `_scratch/S121-PROMPT.md`). Detalle: `detail/A20-ajustes.md` y
    `detail/A21-onboarding.md`.
  - **La sexta tanda, en la 121 (2026-11-03), con 3 agentes a pedido de Victor (solo midieron):** `A22` y
    `A23` cerradas (🐛); siete nuevos (`R9-442`..`R9-448`, P3) y una nota en `R9-416`, ninguno P0. **Lo
    siguiente:** `A24`+ por el orden del índice (la 122, `_scratch/S122-PROMPT.md`). Detalle:
    `detail/A22-compartir.md` y `detail/A23-logros.md`.
  - **La séptima tanda, en la 122 (2026-11-03), en el mismo chat que la 121, con 3 agentes a pedido de Victor
    (solo midieron):** `A24` y `A25` cerradas (🐛); ocho nuevos (`R9-449`..`R9-456`, dos P2) y un camino sin
    medir en `R9-439`, ninguno P0. **Lo siguiente:** `A26`+ por el orden del índice (la 123,
    `_scratch/S123-PROMPT.md`). Detalle: `detail/A24-i18n.md` y `detail/A25-theming.md`.
  - **La octava tanda, en la 123 (2026-11-03), en un chat nuevo, sin agentes:** `A26` y `A27` cerradas (🐛);
    cinco nuevos (`R9-457`..`R9-461`, uno P2), ninguno P0. **Lo siguiente:** `A28`+ por el orden del índice
    (la 124, `_scratch/S124-PROMPT.md`). Detalle: `detail/A26-navegacion.md` y `detail/A27-deep-links.md`.
  - **La novena tanda, en la 124 (2026-11-03), en el mismo chat que la 123, con 3 agentes a pedido de Victor
    (solo midieron):** `A28` y `A29` cerradas (🐛); cinco nuevos (`R9-462`..`R9-466`, uno P2), ninguno P0. **Lo
    siguiente:** `A30`+ por el orden del índice (la 125, `_scratch/S125-PROMPT.md`). Detalle:
    `detail/A28-hooks.md` y `detail/A29-contexts.md`.
  - **La décima tanda, en la 125 (2026-11-03), en un chat nuevo, con 8 agentes a pedido de Victor (solo
    midieron):** `A30` y `A31` cerradas (🐛), las últimas P1 del Modo A; seis nuevos (`R9-467`..`R9-472`, uno P2),
    ninguno P0. **Lo siguiente:** `A32`+ (P2) por el orden del índice (la 126, `_scratch/S126-PROMPT.md`).
    Detalle: `detail/A30-seguridad-tipos.md` y `detail/A31-codigo-muerto.md`.
  - **La primera tanda del Modo A P2, en la 126 (2026-11-03), en el mismo chat que la 125, con 2 agentes a
    pedido de Victor (solo midieron):** `A32` 🐛 EN CURSO y `A33` cerrada (🐛); tres nuevos (`R9-473`..`R9-475`,
    dos P2), ninguno P0. **Lo siguiente:** terminar `A32` y seguir con `A34`+ (la 127, `_scratch/S127-PROMPT.md`).
    Detalle: `detail/A32-mesa-altitud.md` y `detail/A33-profecias.md`.
  - **La segunda tanda del Modo A P2, en la 127 (2026-11-03), en un chat nuevo, con 6 agentes a pedido de Victor
    (solo midieron):** `A32` y `A34` cerradas (🐛); trece nuevos (`R9-476`..`R9-488`, dos P2), ninguno P0. **Lo
    siguiente:** `A35`+ por el orden del índice (la 128, `_scratch/S128-PROMPT.md`). Detalle:
    `detail/A32-mesa-altitud.md` y `detail/A34-journeys-camino.md`.
  - **La tercera tanda del Modo A P2, en la 128 (2026-11-04), en un chat nuevo, con 8 agentes a pedido de Victor
    (solo midieron):** `A35` y `A36` cerradas (🐛); diecisiete nuevos (`R9-489`..`R9-505`, tres P2), ninguno P0.
    **Lo siguiente:** `A37`+ por el orden del índice (la 129, `_scratch/S129-PROMPT.md`). Detalle:
    `detail/A35-ninos.md` y `detail/A36-oracion-lectio.md`.
  - **La cuarta tanda del Modo A P2, en la 129 (2026-11-04), en el mismo chat que la 128, con 8 agentes a pedido de
    Victor (solo midieron; relanzados tras un corte por el límite):** `A37` y `A38` cerradas (🐛), `A39` EN CURSO;
    dieciocho nuevos (`R9-506`..`R9-523`, siete P2), ninguno P0. **Lo siguiente:** terminar `A39` y seguir con
    `A40` (la 130, `_scratch/S130-PROMPT.md`). Detalle: `detail/A37-planes-juntos.md`, `detail/A38-widgets.md`,
    `detail/A39-timeline-facts-colecciones.md`.
  - **La quinta tanda del Modo A P2, en la 130 (2026-11-04), en un chat nuevo, SIN agentes (lo pidió Victor):**
    `A39` y `A40` cerradas (🐛); tres nuevos (`R9-524`..`R9-526`, P3), ninguno P0, más una suma a `R9-524` y una
    corrección de `R9-424`. **Lo siguiente:** `A41` y `A42` (la 131, `_scratch/S131-PROMPT.md`). Detalle:
    `detail/A39-timeline-facts-colecciones.md` y `detail/A40-devocional-luz-guiada.md`.
  - **La sexta tanda del Modo A P2, en la 131 (2026-11-04), en el MISMO chat que la 130, SIN agentes (lo pidió
    Victor):** `A41` y `A42` cerradas (🐛); dos nuevos (`R9-527`, `R9-528`, P3), ninguno P0, más notas a `R9-503` y
    `R9-525`. **Lo siguiente:** `A43` y `A44` (la 132, `_scratch/S132-PROMPT.md`). Detalle:
    `detail/A41-teologia-diccionario.md` y `detail/A42-sermones-share-faith.md`.
- **Superada en la 222 (§7, la 6: `R9-330` Aceptado por delegación).** **`R9-330` queda PENDIENTE, decidido el 2026-10-13 (tras la sesión 95), con la recomendación de
  Claude («sigamos tu recomendación»).** Es la edición pedida sin cuenta detrás de la adopción, que
  queda partida entre dos Mesas. Hay un diseño por entrada medido como prototipo (`porEntradaAuto`,
  agente 3 de la 95). Es parcial: cubre notas y autoevaluación, no series ni ilustraciones, y deja
  la ventana entre la adopción y `setPrepAccount`. No se revisa ni se propone salvo que Victor lo
  pida. (La 113 vio, sin revisarlo, otro camino hasta esa ventana: la cola de escrituras de un store;
  anotado en la entrada.) **La 199 lo abrió** dentro de los grupos que Victor dejó abrir: EN PARTE por clave (ver la
  entrada y `detail/S199-ola6b.md`).
- **`R9-370`, decidido el 2026-10-20 (tras la sesión 105) por el orquestador de la 105, con la
  delegación de Victor («lo dejo a tu mejor criterio»): opción (a).** Sin dueño registrado, la
  migración toma como dueña la cuenta del ÚLTIMO estado que llegó antes de terminar el trabajo del
  primer estado (la misma regla que ya siguen las claves, `R9-337`), no la del primero.
  - **Por qué:** la entrada partida nace de que las dos reglas difieren. Con un primer estado nulo al
    restaurar la sesión (§5, sesión 57), ese nulo es pasajero, y una Mesa sin dueño registrado no dice
    de quién es: «el primero» tampoco era un dato. La opción (b) (no marcar la migración hasta un
    estado con cuenta) dejaría sin migrar a quien de verdad no inicia sesión.
  - **Lo implementa la 107** en `src/` (con la cabecera de `migrateLegacyPrep` y la de `prepKey`), con
    su prueba vista FALLAR sin el arreglo (`duenoDurante` hecha prueba). Antes, que mida la hipótesis:
    los casos con dueño registrado, nulo→nulo (un usuario que de verdad está sin sesión), y las de
    `R9-331`, `R9-337` y `R9-344`, igual que hoy.
  - **IMPLEMENTADO en la sesión 107** (`a0323d7`): sin dueño registrado, la Mesa de antes se mueve tras
    leer la nota de devoluciones y antes de la primera (`moveUnownedPrep`), con la cuenta de ese momento.
    No al pie de la letra («antes de terminar el trabajo»): moverla tras las devoluciones se llevaba la
    Mesa devuelta de otra cuenta. **El corte**, escrito en las cabeceras: un estado que llega mientras se
    devuelve se lleva las claves y no la Mesa de antes (por lectura, sin medir). Ver la entrada de
    `R9-370`.
- **`R9-59` y `R9-38`, decididos el 2026-10-03 (tras la sesión 51), con la recomendación de
  Claude:**
  - **La Mesa de preparación (`@prep_notes`, `@prep_series`, `@prep_illustrations`,
    `@prep_self_review`) se guarda por cuenta** (la opción (b) de la sesión 22). Cada uno ve solo
    lo suyo en un teléfono compartido, y cerrar sesión no borra nada. Se corrige también la frase
    de `prepNotes.ts` («theirs alone»). Progreso y logros siguen por aparato, como hoy: la decisión
    es para la Mesa.
  - **`R9-38`:** si vuelve a entrar la misma cuenta, se sube lo editado con la sesión cerrada. Si
    entra otra, se le pregunta antes, como la pregunta del dueño anterior (`R9-166`).
  - **El cómo es técnico y está delegado:** qué pasa con los datos de la Mesa sin dueño de
    antes, con el respaldo exportado, y con qué se registra lo editado sin sesión. Sin repetir el
    bulk push entero (`R9-126`). Se decide midiendo, y se deja escrito.
  - **IMPLEMENTADOS en la sesión 53** (`ea182dc`, `a85df96`): el cómo está en las entradas de
    `R9-38` y `R9-59`, en `SyncEngine.queueWrite` y en `src/features/study/prepAccount.ts`.

- **Decidido el 2026-10-07, tras la 73, con la recomendación de Claude** (escrito en la 74, también
  en las entradas):
  - **La corrección de la 71 en `R9-289` va SIN número.**
  - **El arreglo de `R9-296`, cuando toque, PUEDE llevar un export solo para pruebas en
    `src/features/study/prepAccount.ts`** (el gancho que cuenta los pedidos que esperan el turno,
    como `__resetPrepAccountForTests`). Sin él, ninguna ventana de vueltas distingue «espera el
    turno» de «es lenta».
  - **IMPLEMENTADO en la sesión 87** (`9d3f489`): `__prepTurnWaitingForTests()`. Lo lee la prueba
    de `R9-292` en los dos casos `pedidaAntes` (`R9-319`); el caso `durante` de `R9-296` sigue
    abierto. La 88 encontró que cuenta pedidos de cualquiera (`R9-320`). El arreglo medido
    (`porClave`) le pasa a `oneAtATime` qué espera: es el mismo export, con un argumento, pero hay
    que decírselo a Victor al arreglarlo.
  - **Con un argumento desde la sesión 89** (`538b1bc`, `R9-320`), como lo pidió Victor en el
    mensaje de la 89: `oneAtATime` recibe una etiqueta (`prepWrite`, su clave), y
    `__prepTurnWaitingForTests(clave)` cuenta los que esperan con esa clave. No tocó nada más de la
    app. Para el caso `durante` con la unión haría falta etiquetar también las uniones.

- **Las 2 preguntas que dejó abierta la sesión 3 están RESPONDIDAS** (ofrenda = premium para
  siempre; `R9-13` no está en producción). No las vuelvas a plantear.
- **Los 4 hallazgos de campo `R9-40`..`R9-43` NO se arreglan todavía** — quedan registrados
  y se atacan junto con los P0 en la sesión de arreglos (preguntado explícitamente el
  2026-09-07).
- **`R9-42`, cómo arreglarlo cuando toque: repartir los 2 px.**
  `left: -(fontSizes.sm + spacing['0.5'])` → `-(fontSizes.sm + 1)`, o sea −16 → −15, 1 px por
  lado. Descartó ampliar el canalón y achicar el ícono. **Ya está decidido.**
- **Fan-out: Victor lo pide explícitamente cuando lo quiere** ("manda al menos 3 agentes",
  sesión 6). No lo asumas por defecto.
- **Severidades de la sesión 25:** `R9-160` y `R9-166` son P0 y `R9-161` es P1, como se
  propusieron. **`R9-173`:** extender la opción (b) de `R9-109` al fallo de red y al 404 de un
  navegador con texto (decisión delegada al orquestador). La prioridad es baja.
- **Crédito de la nube:** se acabó el 2026-09-24. Desde la sesión 26 se trabaja solo en la
  terminal, y la nube no se propone salvo que Victor la pida.
- **El diseño de `R9-124` (sesión 26):** si el doc de un `removed` todavía existe, NO se suelta a
  ciegas del conjunto no asentado. Pasa por `applyRemoteChange` y se retiene o se suelta según lo
  que resulte, para que un conflicto pendiente conserve su marca (lo aprobó Victor antes del
  arreglo).
- **`R9-181` (sesión 27, delegado al orquestador «a su mejor criterio»): la (b), acotada a los
  docs con la marca.** La rama retenida vuelve a detectar el conflicto también ante una re-entrega
  MÁS VIEJA con campos distintos. Los docs sin marca siguen como `R9-126`. El porqué está en la
  entrada de `R9-181`.
- **`R9-192` (delegado al orquestador al cerrar la 30, 2026-09-29): se integran P2 y P3 de A2.** El
  conflicto tiene que mostrar lo que la nube tiene de verdad; tras reiniciar ya lo hace, y P2/P3
  hacen que la sesión diga lo mismo. HX-push queda descartado (resucita un doc que el otro borró de
  verdad). Con P3, el `fromRead ||` de la marca es equivalente y se quita (medido en la 31).
  **Integrado en la 32; con los sellos de `R9-193`, P3 resultó equivalente y se quitó (`R9-196`).**
- **`R9-193` (delegado igual): los «sellos propios» persistidos, unificados con `R9-190`.** Un solo
  mecanismo responde «¿esta copia es mía?», y los sellos reemplazan a `ownAcked`. Dheld y F se
  quedan solo si una prueba las ve caer (en la 31: Dheld y Dwin fuera, `Fsettle`/`Fresolve`
  dentro). La ventana de caída se cierra con la cola y la tabla de sellos en un solo `multiSet`: la
  31 midió que el sello en la entrada de la cola, solo, no alcanza. Con la tabla ilegible, se
  muestra el conflicto (elegido por el orquestador por la delegación, como `R9-191`). **Integrado
  en la 32.**
- **`+Y` para `R9-194` (delegado al orquestador tras el merge de la 31, 2026-09-30): se acepta.**
  `recentAcked` no responde «¿es mía?»: solo pasa el reloj de la última escritura tomada de un doc
  SIN conflicto a `own` de la entrada NUEVA siguiente de ese doc, que es lo persistido. La
  respuesta sigue siendo una sola (`isOwnCopy` sobre lo persistido), la clave lleva el uid, y si
  el proceso muere antes de la entrada siguiente no hay nada en cola que pueda dar el fantasma.
  Integrado en la 32 (`e7d7fb8`), con comentario.
- **Cuando avise del límite de uso de 5 h, la prioridad es volcar a disco y commitear, no
  terminar de verificar.** Es lo que se decidió en la sesión 6 y por eso existe la deuda de
  re-verificación del `⛔` de arriba: fue un intercambio consciente, no un olvido.

- **Las dos delegaciones de Victor del 2026-11-28 (la sesión 192c; Victor puede cambiar cualquiera).** Entera en
  `_scratch/S192c-decisiones-E.md`. Primera: «Lo dejo todo a tu mejor recomendación con máximo nivel de pensamiento»,
  sobre las 23 E del triaje 185 y `R9-504`. Segunda: «Todos esos puntos los dejo a tu mejor consideración», sobre el
  resumen de la 192c. NO cubren el merge ni el push (siguen con su OK) ni `R9-135`. El criterio: la regla 1 del
  triaje; con contenido bíblico, solo texto LITERAL de una versión que la app trae, medido en los dos idiomas.
  - **Contenido (carril 21):** `R9-505` (1 Pe 5:7 literal: RVR1960 y WEB; la redacción vieja era BSB, no NIV, y no se
    atribuye), `R9-527` (Sal 90:2 en WEB), `R9-523` (cada cita entre comillas, literal; Dan–Beerseba con el número
    medido; `ararat-mountains` no se toca), `R9-490` (la escena 1 pregunta lo de Lc 10:25, versión larga), `R9-504`
    (el Salmo 51 se MUEVE a «Otras oraciones del AT»), `R9-539` y `R9-540` (lo citado es literal o pierde las
    comillas; las tres afirmaciones desmentidas se quitan). Los dos dudosos de `book-intros` (Judas 24-25, Mal 4:5):
    la propuesta del 21 usa solo palabras de los versículos, así que entra en la ola 4.
  - **La Mesa:** `R9-299`, `R9-300`, `R9-301` se arreglan solo con pruebas (tope: lo nuevo sobre esas pruebas no abre
    número); `R9-296`, `R9-308`, `R9-347` ACEPTADOS (B, costo conocido); `R9-297` ACEPTADO (cae con su revert);
    `R9-305` sigue abierta (no tiene revert que medir); `R9-330` sigue abierta sin arreglo (toca A(1); ventana de
    milisegundos) y deja de contar como espera a Victor.
  - **Premium sin esperar `R9-135`:** `R9-593` y `R9-594` se arreglan (A(2)). UNA sola política para la espera del
    `logIn`: sin el `logIn` de la cuenta en sesión resuelto (vence o falla) NO se cobra ni se restaura: `error`, y el
    usuario reintenta. Porqué: cobrar o restaurar bajo la cuenta anterior es el daño de `R9-593`; un error que se
    reintenta no le quita nada a nadie.
  - **El criterio de dinero:** un cambio de dinero entra SOLO si su revisor no encuentra un camino donde quien pagó
    queda sin extras, se cobra sin dar, o un plazo suelta una guarda con una operación viva. Si lo encuentra, se
    corrige antes del merge o ese commit no entra. (Así entraron `R9-585` y `R9-655` del 17, corregidos por el 26.)
  - **Diseño:** `R9-547` se arregla ya (A(5)); `R9-522` la línea de tiempo recuerda el récord; `R9-532` GUARDA las 17
    semanas que la tira muestra (84 → 119 días); `R9-146` borrar un plan propio borra su progreso (ola 4, con
    `R9-653`); `R9-268` no se le pregunta «¿Migrar?» a una cuenta que ya subió lo suyo en este teléfono (ola 4);
    `R9-259` FUSIONADO en `R9-126`; `R9-61` ACEPTADO (si alguien cablea `resetDeck`, pide diálogo y el OK de Victor).
  - **Fuera del repo:** `R9-550` el archivo ya; desplegar solo tras la huella confirmada por Victor; `R9-551` con
    Victor (keystore de debug propio antes de borrar el `5e8f…`); `R9-419` los productos pasan a «Donación»;
    `R9-530` sigue abierta y viaja con `R9-136`; `R9-554` lista generada y pantalla antes de salir de la Prueba
    interna (la pantalla no afirma estar completa).
  - **El resto de `R9-655`:** el «Cerrar» de la hoja cuando `purchasePackage` no vuelve es un hallazgo P3 (A(3)) para la
    ola 4: cierra la hoja SIN soltar la guarda; una respuesta tardía se sigue aplicando y avisa. El diseño lo revisa
    el revisor de dinero.
  - **`R9-158`, pieza (3):** no se arregla (no alcanzable en producción, medido; arreglarla dejaba sin puerta las
    pruebas de `R9-127`).
- **Decididas por el orquestador en la 192d con esas delegaciones (Victor puede cambiarlas).**
  - **`R9-501`:** volver a guardar ACTUALIZA la entrada del diario de esta visita, y nunca pisa una que el usuario
    editó a mano entre dos guardados (crea otra con todo lo guardado). Porqué: el revisor B midió dos entradas
    iguales; y lo que el usuario cambió no se pierde.
  - **La política única de dinero aplicada a la ventana del arranque (N1, FIX-B, FIX-C):** comprar y restaurar leen el
    pendiente del disco sin esperar al `getCustomerInfo` del arranque, dentro de los 30 s (si SecureStore no contesta:
    `error`, sin cobrar); la lectura del arranque no pisa a un `logIn` que CONTESTÓ BIEN (la versión del revisor H, no
    «se pidió», que reabría `R9-9`), ni a una compra o un restore que aplicaron algo (una compra cancelada o un restore
    fallido no cuentan). Cambia a sabiendas la fila `E1` de la sonda 148.
  - **`R9-585`:** la lista fija `ofrenda_1..3` se mira ANTES de pedir la oferta, y un nivel nuevo hay que sumarlo a la
    lista antes de quitarlo de la oferta. Porqué: con `getOfferings` colgado, quien pagó oye `notActivated` enseguida,
    no `error` a los 30 s. Victor confirma en Play Console que nunca se vendió otro id (S192e).
  - **`R9-450`:** el cable entró aunque la guía en inglés quede con preguntas en español (las nueve preguntas: §8).
    Porqué: el pie y las etiquetas ya salen en el idioma de la interfaz; esperar al texto dejaba todo en español.
- **Método (aprendido en la 192).** Los agentes de un chat NO responden por id en el chat siguiente (`SendMessage`: «No
  transcript found»): una corrección va con un agente NUEVO, `isolation: "worktree"`, que hace `git reset --hard <HEAD
del carril>` en su rama, y se mergea la rama NUEVA (contiene la vieja). Dentro del mismo chat, un agente se puede
  pausar con `TaskStop` y reanudar con `SendMessage`.
- **Decisiones por defecto de la ola 3 (la 192; Victor puede cambiarlas).** Las de dinero, contenido bíblico y lo legal
  van marcadas ⚠️: quedan en el código, pero Victor las ve antes de publicar. La línea entre corchetes es la de
  `_scratch/S192-informes.md`.
  - **`R9-562` y `R9-658` (16): confirmar en vez de deshacer.** Deshacer con cuenta escribiría sobre una lápida ya
    encolada, y `addFavorite` crearía un id nuevo. [23]
  - **`R9-658`: la categoría del favorito no cuenta como pérdida.** Todo favorito tiene una y nadie la edita. [25]
  - **Los diálogos citan la nota recortada a 80 caracteres; con varios versículos, un solo diálogo dice cuántos.** La
    etiqueta no se ve en otra pantalla. [26]
  - **La papelera de Favoritos también nombra nota y colecciones.** Tenía el mismo hueco que la galería. [28]
  - **`R9-564`: el chip guarda solo si el borrador cambió.** Sin tocar, cada toque subía una escritura (medido). [29]
  - **`R9-533` (12a): libro y capítulo como estado del componente, no `router.replace`.** La ruta no lleva las
    versiones ni los versículos. [89]
  - **`R9-416`: los stores siguen rechazando y el aviso va en los llamadores.** Devolver `[]` vaciaría la lista. [90]
  - **`R9-451`: la vista previa del widget sigue el idioma del TELÉFONO; el respaldo es Juan 3:16 en esa versión.**
    Así se parece al widget real. [91]
  - **`R9-412` (7): sin botón «borrar datos» en el fallback.** En nativo no hay borrado local, y sin cuenta lo local es
    la única copia. [142]
  - **`R9-412` (7b): el fallback de la raíz registra «Unhandled render error caught by RootErrorFallback», con
    `component` y `action`.** Misma forma que el de adentro, distinguible en Crashlytics. [1912]
  - **`R9-436`: los nombres de libro siguen a la misma versión que los fragmentos.** Una versión por pantalla. [143]
  - **`R9-558` (b): la red de seguridad no escribe `@bible_version`.** Dos pruebas fijan que la elección se conserva
    en disco (S167). [144]
  - **`R9-461`: un param repetido se rechaza (queda ausente).** Lo que no es string se rechaza. [145]
  - **`R9-440`: el ícono pasa a la nube tachada sin conexión. `R9-542`: el label une lo visible con «. ».** Lo que se
    ve y lo que se oye coinciden. [146]
  - **`R9-126` B (14): se reestampa solo con cuenta; se conserva el orden del archivo; suben solo las secciones que el
    import escribió; no se encola si la cuenta de la cola cambió (`queueAccount()`).** Sin cuenta, el primer inicio
    subía el respaldo viejo sobre lo nuevo de la nube; una sección degradada volvía por LWW; el respaldo de Ana subía
    a Beto. [208-212]
  - **`R9-455` (12b): cambia solo la tinta de los chips; `BadgeTranslationHelper` pasa a import estático.** No hace
    falta oscurecer los degradados; jest no corre `import()` y el helper ya estaba en el bundle. [266] [270]
  - **`R9-500`: «Cerrar sin guardar» y «Terminar» salen sin preguntar; el atrás a mitad del paseo retrocede un
    versículo.** El botón ya lo dice. [267]
  - **`R9-501` (12c): si las partes bajan, se quitan solo las sobrantes de esta visita que nadie tocó; un versículo
    vaciado conserva su texto guardado; marcar «respondida» no cuenta como edición.** Lo mínimo sin tocar lo
    ajeno. [1985]
  - **`R9-118` (13): una regla general (un step que se traga su fallo tiene que decir «report»), no prohibir
    Codecov.** Si Codecov vuelve con token y `fail_ci_if_error: true`, pasa. Límite medido por el revisor C: sin la
    línea o con `False` queda verde. [304] [1381]
  - **`R9-4`: la prueba fija el sha de las reglas vivas; solo cambia tras publicar y volver a leerlas.** Es copia byte
    a byte de lo publicado. [307]
  - **`R9-136`: el borrador queda atado por prueba a `USER_DATA_COLLECTIONS`.** Una colección nueva no puede quedar
    fuera sin que caiga. [308]
  - **`R9-428` (18): un chip busca con menos de 3 letras; lo escrito sigue pidiendo 3.** Cambiar «fe» es
    contenido. [348]
  - **`R9-431`: «God's» o «self-control» se resaltan como un solo tramo.** Es la frase que buscó el FTS. [351]
  - **`R9-568`: cada buscador de libros usa `foldDiacritics`, sin helper nuevo.** Como notas y subrayados. [352]
  - **`R9-639` (20): de una copia en caché no se junta ni se borra nada.** Un borrado en la nube no se decide con una
    lectura que no vino del servidor. [427]
  - **`R9-62`: las claves de racha viven para siempre; una racha rehecha no vuelve a celebrar «3 días».** Re-celebrar
    pide tocar `useMemoryGoal.ts`. [429]
  - **`R9-63`: la prueba fija `Europe/Madrid` en el proceso real; el `afterAll` devuelve la zona o hace caer el
    archivo.** Ni México ni el CI (UTC) tienen cambio de hora. [432]
  - **`R9-638`: sin tope explícito para «Copia lista».** La cuenta da 5 o 6 líneas, dentro del tope de 6. [435]
  - **`R9-656` (17 y 17b): si la versión cambia durante la lectura, el avanzador relee en la versión nueva; la recarga
    del mismo capítulo gana al avance solo si cambió `contentVersionId`.** Si no, narra la vieja con la etiqueta de la
    nueva; es el dato con el que el lector dispara el re-sync. [508] [1939]
  - **`R9-477`: una fila hebrea con corchete aborta el build.** Su sentido en TAHOT no se sabe. [512]
  - **`R9-654`: el segundo plano en el hueco entre capítulos descarta el avance.** Igual que la pausa. [513]
  - **`R9-410` (15): un `colorTheme` desconocido va a `failedSections`; `BackupService` importa `isColorTheme`.** El
    criterio de `R9-411` y `R9-650`; una sola regla. [574] [577]
  - **`R9-411`: con UNA entrada mala falla toda la sección de progreso; la hidratación es más angosta que el import.**
    Escribir el resto pisaba el progreso del aparato y decía «restaurado». [578] [580]
  - **`R9-650`: el fallo de «lado a lado» se reporta como `readerPreferences`; `appTheme` reporta los dos nombres.** El
    export no sabe cuál de las dos claves falló. [584]
  - **Mesa (22): las tres pruebas en un archivo nuevo, con el control `claveAna`.** Prueba que el respaldo
    escribió. [643]
  - **`R9-111` (19): la copia del manifiesto en `out` se COMPARA, no se excluye por nombre; `R9-113`: el preflight no
    es el rename de ida y vuelta; `R9-112`: HALFWAY con los bytes iguales al manifiesto dice «IS coherent».** Una
    copia vieja fijaría otros bytes; el rename dejaba pasar a un holder (medido); antes decía «Do NOT upload» con
    bytes idénticos. [703-705]
  - **`R9-171`: `dailyVerseHistory.test.ts` no se tocó.** Su rojo en Madrid es el bug real de `R9-172`. [706]
  - **`R9-158` (14b y 14c): la marca del reclamo se escribe antes y no se borra; con las dos claves distintas el motor
    no nombra dueño; un solo texto para el dueño desconocido; el reintento no sale si empezó un reclamo posterior.**
    Borrar es otra escritura que puede fallar; no se sabe cuál es la vieja; el viejo caería encima. [768-772] [2486]
  - **`R9-657`: una sola ronda; el doc que venció no se relee, y se espera a TODAS las vencidas del lote.** Encadenadas
    vuelven N plazos de cadena ocupada. [773]
  - **`R9-547` (23): un efecto limpia el borrador de «Combinar».** Cubre `dropConflict`, `stop()` y resolver desde
    otra pantalla. [936]
  - **`R9-522`: `best` es la primera racha en llegar al largo máximo, dentro de `@devotion_log`; la tarjeta de racha
    NO usa `best`.** Un empate no mueve el récord; la tarjeta sigue «dentro de lo retenido». [937] [938]
  - **`R9-615` (25): el listener se cierra dejando de registrar el adapter.** Nadie lee esa colección; volver es una
    línea. [1219]
  - **`R9-450`: el idioma del PDF es el de la INTERFAZ (`language` de `useLanguage`, no `bookLang`).** El pie y las
    etiquetas ya salen de `t`. [1220]
  - ⚠️ **Contenido (21; revisor K: nada bloquea):** `R9-505` conserva la mayúscula inicial de la cita; `R9-523` en
    inglés WEB, lo ya literal de KJV o BSB no se tocó, Dan–Beerseba = 9 en las seis versiones; `R9-504` el 51 va entre
    Nehemías y Daniel; `R9-490` «heredar» y la frase puente de Lc 10:26-27; `R9-539` en inglés WEB; `R9-540` «una y
    otra vez» en lugar del número (7 en RVR1960, 5 en WEB). [1766-1779]
  - ⚠️ **Legal (24, licencias):** producción = el lockfile sin `dev` ni `devOptional` (805 entradas), fuera los 11
    `lightningcss-<plataforma>`; la licencia es el campo del lockfile y el script no escribe si `node_modules` no
    coincide; la compuerta compara nombre, versión y licencia, y los textos por hash; el JSON se carga al abrir la
    pantalla. La nota de alcance (`scopeNote`) es texto legal por defecto: §8. [852-865]
  - ⚠️ **Dinero (17, 26 y 26b):** `R9-655` plazo de 30 s (restore vencido = `error`; reintento de cuenta vencido =
    `error` sin cobrar; relectura vencida tras cobrar = `notActivated`), y `purchasePackage` y `purchaseDonation` SIN
    plazo (volver antes suelta la guarda con una compra viva); `R9-594` el orden de `initialize()` no cambia; `R9-593`
    un pendiente cuyo reintento falla ya no sigue a la tienda (antes cobraba en la cuenta anterior), comprar espera
    30 s en total y restaurar 30 + 30 (peor caso 60 s), `purchaseDonation` no espera; si el restore esperado
    desbloqueó los extras, `alreadyOwned` sin cobrar; N2: un restore sigue «vivo» hasta que su respuesta queda
    APLICADA; N1: un enlace anotado en memoria no se pisa con lo viejo del disco; el punto 4 del revisor D no se
    agranda (la espera de `restore()` va antes de `restorePurchases`). [510-511] [1864-1880] [2582-2590] [2731-2737]
- **Las cuatro delegaciones de Victor del 2026-11-28 (la sesión 193; «Lo dejo a tu mejor consideración»; Victor puede
  cambiar cualquiera).** Fuente: `_scratch/S193-estado.md`.
  - ⚠️ **`R9-651`, celda 15:** un código ENTREGADO no vuelve a dar el grant (campo `granted`, escrito tras el grant).
    Los códigos viejos sin el campo, como hoy (a favor del usuario). El handler se despliega tras el merge, por la
    autorización durable (punto 1), con su comprobación.
  - ⚠️ **K1 (2 Timoteo, `R9-673`):** RVR1960 literal, «quitó la muerte y sacó a luz la vida y la inmortalidad»
    (`c7c65821`).
  - **`R9-412`, la salida cuando lanza el inicio:** NO «borrar datos locales»; una salida que no destruye nada («Ir a
    Ajustes», `6e87078c`).
  - ⚠️ **Las nueve preguntas en inglés (`R9-450`):** APROBADAS por Victor el 2026-11-28; el texto exacto, en
    `_scratch/S193-nueve-preguntas-borrador.md` (`2cd76bff`).
  - Aparte, el mismo día («Lo dejo a tu mejor criterio»): **`R9-146`, un respaldo anterior a `R9-30` con progreso y sin
    el plan** se descarta al reimportar (día 1, sin aviso). Porqué: la guarda no distingue «borrado» de «restaurado
    sin plan» sin una lista de lápidas.
- **Las ocho delegaciones del 2026-11-29 (la 193b; Victor: «las decisiones que se esperan de mí las dejo en tus
  manos»; Victor puede cambiar cualquiera).** Fuente: `_scratch/S193-estado.md`, «Decisiones delegadas el 2026-11-29».
  1. ⚠️ **La corrección de dinero del carril 3 lleva D2, D3, D7 y D10; D4 y D5 no** (quedan como `R9-679` y `R9-680`).
     Porqué: en jest no se sabe a qué cliente va el recibo, y descartar una compra cobrada es peor que el defecto.
  2. ⚠️ **`ad187157` (`R9-666`) NO entra sin la corrección de D2 revisada.** Si no cierra el camino, sale del merge y
     `R9-666` sigue abierto.
  3. ⚠️ **Desplegar `vercel/gift-code-redeem`: SÍ**, por la autorización durable, tras el merge con CI verde y con el
     carril 11 en el mismo merge. La celda 04 («No encontramos ese código» → «Código inválido») se ACEPTA. Antes:
     anotar el despliegue de hoy (rollback), preguntarle a Victor el dato de las revocaciones a mano (§8), y no crear
     códigos con el script nuevo hasta desplegar (`R9-682`).
  4. ⚠️ **Jonás en el pack RV1909 (`jonah-3`, `jonah-4`): P3, ola 5.** El texto y la referencia son los verdaderos de
     RV1909; falla el ancla. Las 4 cajas de packs que terminan en «:» o «;»: ACEPTADO, sin número. (Fue viñeta en
     `R9-503`, que ya lo decía.)
  5. ⚠️ **Las citas de Niños que no son subcadena exacta: UN hallazgo P3, familia `R9-523`, ola 5 (`R9-677`).** Las 3
     que difieren solo en la puntuación final: ACEPTADAS. Las 11 se arreglan RESTANDO, nunca redactando; el borrador
     lo ve Victor antes del merge (§8).
  6. **`@auth_google_account_uids` se queda como la dejó el carril 1** (no se borra al cerrar sesión). El texto de
     privacidad publicado se lee en el cierre; si afirma que cerrar sesión borra esos datos, se propone UNA línea
     (borrador).
  7. **Las correcciones opcionales entran:** 6b (6-1 solo si respeta `R9-146`: lo respetó) y la prueba de la caja de
     Niños (8b). 9-1: P3, ola 5 (fue viñeta en `R9-649`, que ya lo decía).
  8. **`R9-146`, el respaldo viejo sin el plan:** sigue como el 2026-11-28 (se descarta al reimportar).
- **Decididas por el orquestador en la 193c (Victor puede cambiarlas).**
  - **El carril 2c entra** (I-1 + I-2, I-5 + I-6), por analogía con la delegada 7. Se desvió del revisor I:
    `withdraw` no espera al push en vuelo; decide por cómo terminó (por lectura: la espera caería dentro de la
    transacción del import, y un `set()` puede no volver, `R9-104`). Lo mira el revisor I2.
  - **El 2b ENTRA al merge (diseño técnico de sync, delegado), con la medida de `fromCache: false` en el emulador como
    COMPUERTA antes de publicar cualquier build** (`detail/PENDIENTES-EN-VIVO.md`, primer punto de la ola 4). Porqué:
    el revisor no encontró pérdida, falla a la vista («Sincronizando…») y la palanca es una línea de `isDue`.
  - ⚠️ **Dinero (delegada 2): UNA ronda más con la dirección 3 del revisor D2** (tras descartar, reintentar el restore
    una vez como el cliente de ahora; carril 13). La 2 no: decide de quién es la foto del anónimo (`R9-135`). Si no
    cierra: salen `ad187157` y `eaa2a03a`, y `R9-666` sigue abierto. Aceptar el residuo es de Victor.
  - **I-3 e I-4: hallazgos nuevos, ola 5** (`R9-687`, `R9-688`), para Victor (§8).
- **Decidido en la 193d (2026-11-29).**
  - ⚠️ **Dinero, de Victor (preguntado una vez, con la medida): ACEPTA el residuo R1 (`R9-707`) y el dinero de la ola
    entra.** El revisor D3 no bloqueó el carril 13. R1: en el caso X1, si la segunda consulta a la tienda falla, la
    compra sigue y cobra a quien ya pagó (regla de `R9-655`; una vez por instalación como máximo). No se abre otra
    ronda. Se mide en el emulador con la cuenta de prueba.
  - **El carril 2d entra** (2b-1 y 2b-2), con su desvío: `start()` ya no espera la limpieza de `reviewEvents` (sin
    plazo). Revisor I2: nada bloquea. `R9-705` y `R9-706` (regresiones angostas del 2b, por la letra P2) NO llevan
    carril: esperan al emulador (orquestador, diseño técnico de sync; Victor puede cambiarlo).
  - **`5e8f…` ya no está en Firebase** (medido con `apps:android:sha:list`: 4 huellas). No se borró nada en la 193d.
  - **Merge y push de la ola 4: OK de Victor (2026-11-29).** `main` = `85f038f6`; CI verde (run `46323147648`).
  - ⚠️ **El dato de RevenueCat para el handler, DELEGADO por Victor («te lo encargo… de acuerdo a tu mejor
    consideración»). Decidido: se desplegó SIN tocar ningún `giftCodes/<código>`.** Porqué: un código viejo sin el
    campo `granted` se comporta con el handler nuevo igual que antes (su dueño que reintenta lo vuelve a recibir), así
    que el despliegue no empeora nada aunque Victor haya revocado alguno a mano; marcar códigos a ciegas sería escribir
    en Firestore fuera de las cuatro acciones y podría dejar sin extras a quien canjeó bien. **Si Victor recuerda
    haber revocado alguno:** primero `granted: true` (tipo boolean) en ese `giftCodes/<código>` y después la
    revocación; la receta entera está en `_scratch/S193-informes.md`, carril 10, §5.
  - **`vercel/gift-code-redeem` DESPLEGADO el 2026-11-29:** `dpl_9S5ECqacMVq296fqR4bFbfDxEVc5`; el anterior, para el
    rollback, `dpl_7YGrEdTDNyVRSz6c4oAKqNwLVkF8`. Comprobación 7 de 7; humo 400. Ya se pueden crear códigos con el
    script nuevo (`R9-682` pedía desplegar antes).
- **Hecho en la 193e (2026-11-29, cierre de la ola 4).**
  - **Delegada 6, el texto de privacidad publicado (`https://eternalstonebible.github.io/privacidad/`, leído el
    2026-11-29; igual a `_pages_pub` `70463fb` salvo los fines de línea): NO se toca.** No afirma que cerrar sesión
    borre del teléfono los datos de la cuenta; dice lo contrario: «El contenido que quede guardado localmente en ese
    dispositivo no se borra automáticamente (igual que al cerrar sesión)», y en inglés igual. La clave
    `@auth_google_account_uids` queda dentro de eso.
  - **Ramas borradas** (`git cherry` vacío y `git branch -d`): las 29 `worktree-agent-*`, `s193-base-c5`,
    `s193-base-c11` y `fix/s193-ola4`.
- **Cómo se baja de acá a cero (delegación de Victor del 2026-11-29, la 193d: «lo dejo a tu mejor consideración»;
  Victor puede cambiarlo).** Porqué: en sync y dinero cada arreglo revisado abre casi tantos hallazgos como cierra (la
  ola 4 cerró lo grave y dejó el total plano).
  1. **La meta no es 0 abiertos: es 0 en P1 + P2 y todo P3 con destino decidido** (arreglar, aceptar o esperar algo
     externo).
  2. **Triaje de los P3 ANTES de la ola 5**, hecho por el orquestador con su porqué escrito: aceptar lo angosto donde
     nadie pierde nada y se cura solo; fusionar por familia. Lo que nunca va por defecto (dinero, contenido bíblico o
     teológico, lo legal, borrar datos) se le lleva a Victor en UNA lista, no de a uno.
  3. **La ola 5 es de áreas tranquilas** (pantallas, contenido, pruebas, textos): P3 que no abren vecinos.
  4. **Sync y dinero no se tocan más salvo por un P2** o por lo que mida el emulador. Sus hallazgos nuevos quedan
     numerados y esperan esa medida.
  5. **Una sesión de emulador después de la ola 4:** la compuerta de `fromCache: false` (antes de publicar), `R9-135`,
     `R9-136`, `R9-679`, `R9-680`, `R9-686`, `R9-690` y lo de `detail/PENDIENTES-EN-VIVO.md`.
- **Decidido en la 194 (2026-11-29, el triaje de los P3; orquestador, por la delegación de «Cómo se baja de acá a
  cero»; Victor puede cambiarlo).** Detalle y porqués: `detail/S194-triaje-p3.md`.
  - ⚠️ **De Victor (preguntado una vez, con el costo de cada una; cuatro respuestas):**
    - **Severidades:** `R9-499` y `R9-691` suben a P2 (A(1) y A(2) con un camino de todos los días); `R9-702` sigue
      P3.
    - **«Aceptar todos»:** `R9-688` (absorbe `R9-687`; costo aceptado: con el dueño desconocido, si entra otra
      persona y elige «Migrar», un borrado ajeno más nuevo le borra el subrayado, la tarjeta o la nota de ese
      versículo), `R9-693`, `R9-53`, y de dinero `R9-681`, `R9-685`, `R9-710` y `R9-683`. `R9-682` se cierra como sin
      objeto (el handler ya está desplegado).
    - **Contenido, «Apruebo las recomendaciones»:** la opción A de las 11 citas de Niños (`R9-677`), con «CRISTO»
      literal de RVR1960; Jonás 2:2 en la caja de `jonah-4` (`R9-678`); «Nunca» / «Never» (`R9-491`); el pack RV1909
      NO se renumera (`R9-503`); `scopeNote` de «Licencias de terceros» aprobada como está (`R9-554`, que sigue abierta
      por Maven y las fuentes de iconos, antes de salir de la Prueba interna). Se escribe en la ola 5, carril C11.
    - **Merge y push de `docs/review-s194`:** OK.
  - **Del orquestador: aceptados (14) y fusionados (6), con la marca en su entrada.** Ninguno toca dinero, contenido
    bíblico, lo legal ni borrar datos de un usuario.
  - **Un «ya arreglado» no se cierra por lectura ni con un `grep`:** `R9-145`, `R9-616` y `R9-439` van a la ola 5
    como prueba que lo fije, vista fallar, y ahí se cierran.
  - **En sync no se acepta lo que se apoya en algo sin medir:** `R9-203` (con `R9-202`) espera a las reglas de
    `R9-136`; `R9-595`, `R9-284` y `R9-520` esperan al emulador; `R9-692` pide antes una sonda de jest.
  - **La ola 5 no depende de la 194e** (no toca el motor de sync, la identidad, el respaldo ni el dinero; sus
    carriles C9 y C10 son de solo prueba o comentario). La compuerta de `fromCache: false` sigue bloqueando publicar.
  - **`R9-466`** se arregla con un `Set` de «guardando», no con el índice UNIQUE de su entrada (una migración que
    tiraría en silencio un favorito remoto con el mismo versículo). **`R9-635`**, por el nombre («Fin de la lista»),
    no en el motor.
- **Decidido en la 195 (2026-11-30, la ola 5; Victor puede cambiar cualquiera).** Detalle: `detail/S195-ola5.md`;
  fuentes: `_scratch/S195-estado.md` y `_scratch/S195-informes.md`.
  - **De Victor, sobre cómo correrla:** «No hay que mandar más agentes, vamos al 73 %» (el primer chat no lanzó el lote
    2); en la continuación, «mandar todos los agentes Opus planeados; por ahora NO los de Fable», y después «hay que
    mandar más Opus»: C8, C10 y C11, planeados con Fable, corrieron con Opus, y todas las correcciones también. Los
    Fable, solo con su OK: los revisores E y F («mandar 2 agentes Fable»), I («1 agente Fable y varios Opus») y N («si
    hay contexto, mandá el agente Fable»). Hasta 11 agentes a la vez.
  - **Del orquestador, por la delegación de Victor del 2026-11-30 («la decisión mía la dejo a tu mejor
    consideración»):**
    - **`R9-697`, la lista de planes ilegible:** una lectura que RECHAZA sigue rechazando el guardado (la lista puede
      estar sana); un contenido ILEGIBLE (JSON roto, o que parsea y no es lista) se aparta tal cual en una clave de
      rescate en el primer guardado (no se borra nada) y se sigue con lista vacía (`7b52dfe6`). Porqué: la base
      escribía encima y perdía lo ilegible; la rama de C3 rechazaba guardar para siempre (revisor E).
    - **`R9-659`: gana la carta repasada por ÚLTIMA vez.** Porqué, medido por el revisor F (`revF-politica-*.json`):
      repasa 1 o 2 veces de más y deja de mostrar «dominada» 8 a 11 días, pero nunca esconde un fallo y el progreso
      converge a una clave; «la más avanzada» no baja lo mostrado, pero esconde un fallo (3 o 4 repasos menos) y
      reparte el progreso entre las dos claves para siempre. En un mazo de memoria repasar de más no daña; no repasar
      lo olvidado sí.
    - **La tecla que cae entre el aviso de cambio de cuenta y el render se pinta y se DESCARTA:** excepción aceptada a
      «una tecla nunca se descarta» (`R9-702`; H3 del revisor H, 2 del revisor I). Porqué: dura un render, pasa solo si
      la sesión cambia mientras se teclea, y guardarla pide una escritura con cuenta explícita en `prepAccount` (más
      riesgo en código de cuentas que el daño).
  - **Del orquestador (diseño técnico, delegado):**
    - **El rescate de planes no viaja en el respaldo** (`@custom_plans_unreadable` en `EXCLUDED` de
      `backupKeyCoverage`, `80159cad`). Porqué: restaurado en otro aparato no devuelve nada, y mientras existe apaga la
      lápida de `R9-146`.
    - **`trackUnhandledRejections` es solo nativa:** va a `ALLOWED_NATIVE_ONLY` de la paridad web, no a un gemelo
      vacío (`27dedf12`). Porqué: sin Hermes no hace nada, y el navegador reporta los rechazos solo.
    - **`R9-173` se corrigió ANTES del merge aunque el revisor F lo dejó P3** (`e6633155`). Porqué: tras un
      `insertVerses` cortado, el 404 siguiente abría el lector con texto bíblico MEZCLADO (la base iba al error).
    - **El espejo de `R9-713` (`R9-719`) no se arregla en esta ola.** Porqué: el arreglo obvio (que el foco respete
      `edited`) rompe lo del banco (revisor N, mutación N7).
    - **`R9-712` y `R9-713` entraron a la ola** (P2 y ya en la base; los midieron el sondeador y el revisor H): la
      primera con su carril (CN1), la segunda en la corrección de la Mesa (C1d).
    - **Cómo se corrió:** cada corrección de un revisor, una rama encima de la del carril (se mergea la última); un
      ensayo de merge en un worktree desechable antes del de verdad (su única roja la corrigió C2z); `R9-159` partido
      en seis (C12a a C12c sobre `dec430a5`, C12d sobre la Mesa, C12e tras el merge, y C12f al final, con la guarda
      `__tests__/routerMockIsStable.test.ts`). Lección: una sonda de agente se guarda como `.cjs.txt`, nunca `.cjs`
      (eslint no mira `.gitignore`, y 13 scripts sueltos en `_scratch` tumbaron el primer `npm run validate`).
  - **Decisiones por defecto de los carriles (Victor puede cambiarlas).** La de contenido bíblico va marcada ⚠️.
    - **C1:** `R9-702`: la recarga usa el spinner de primera apertura (si falla, se ve el error y no las notas de la
      otra cuenta; `R9-723`).
    - **C1:** `R9-702`: el pendiente se EMPUJA a la cuenta que se va (regla de `R9-648`); por eso el aviso tiene dos
      momentos.
    - **C1:** `R9-702`: `flushDrafts` devuelve `false` en la ventana: la Mesa no navega mientras recarga.
    - **C1:** `R9-700`: las dos piezas (no releer en un cambio de premium, y empujar antes de releer en un foco real).
    - **C1b:** `R9-649`: cambia solo la etiqueta; la caída es la lengua de la interfaz; la lengua se calcula al pintar.
    - **C1b:** `R9-640`: el toast de 4 líneas y 5 s nombra los dos topes (4 000 por sección, 20 000 en total); sin
      `maxLength` en las cajas.
    - **C1b:** `R9-43`: sin `marginTop` en `compareVerseBlock` (duplicaría el espacio entre versículos).
    - **C1c:** `R9-168`: un solo estado `{key, sections}`; una tecla en la ventana no se pinta en el pasaje que llegó
      y se guarda bajo el suyo (`R9-648`).
    - **C1d:** `R9-713`: `edited` se decide dentro del updater; el load igual pone la plantilla.
    - **C1d:** la casilla de autoevaluación usa la cuenta del estado; un contador de toques evita pisar una casilla; la
      autoevaluación se lee después de las notas.
    - **C2:** `R9-691`: con hueco, «Juan 3:16,18» (la notación de `buildPassageReference`); lo guardado sigue `R9-56`.
    - **C2x:** `R9-691`: la hoja excluye un chip cuyos versículos caen todos en la nota; uno que se sale sigue siendo
      chip; otro formato de referencia no excluye nada.
    - **C2:** `R9-621`: sin estilo global en `app/_layout.tsx`; el lector monta su `StatusBar` solo enfocado.
    - **CR:** `R9-621`: Inicio manda tras su primer foco; sin foco desmonta su `StatusBar` y las demás pantallas
      vuelven al blanco por defecto.
    - **C2:** `R9-417`: tope de 20 por sesión; solo con `HermesInternal.hasPromise()`; en `__DEV__` no se toca LogBox.
      C2x: un texto fijo para un rechazo inconvertible.
    - **CR:** `R9-438`: el % en el render, no un ref. `R9-432`: un contador nuevo (`roundKey`), no `roundNum`.
    - **C3:** `R9-697`: una lectura fallida se reintenta una vez y rechaza; las escrituras van en fila. `R9-698`: la
      memoria cambia después del disco; eliminar conserva el orden de `R9-146`.
    - **C3y:** una clave por rescate (`_2`, `_3`…) con el crudo tal cual, que nunca se lee; `''` y `null` literal son
      «sin planes»; al releer tras un respaldo, lo restaurado manda (`R9-30`); `loaded` falso mientras exista un
      rescate.
    - **C4:** las colecciones, una por línea en «Combinar»; un puntaje vacío o fuera de 1..5 no se guarda (aviso); un
      texto opcional vaciado, `null`; el libro en el idioma de la interfaz; sin muestra del color.
    - **C4y:** una remota sin firma dice «Juan 3:16»; la regla de `remoteQuote` se copió en `quoteVouched`, sin tocar
      sync.
    - **C5:** `R9-466`: el `Set` se suelta tras el render; el segundo toque vuelve sin hacer nada, sin toast. `R9-519`:
      los chips siguen `fav.tags`; el mismo chip tocado dos veces rápido queda apagado. `R9-696`: se codifican todos
      los puntos del nombre.
    - **C5z y C5w:** «Crear» sigue vaciando el campo y lo devuelve si falla (solo en la hoja del mismo favorito); un
      toast por escritura que falla, aunque la hoja esté en otro versículo o cerrada, sin nombrar el versículo.
    - **C6:** `R9-644`: solo `primary` e `info` (`primaryDark` ya era `#0369a1`). `R9-642`: la guarda fija la lista de
      los 12 modales de compartir.
    - **C7:** `R9-499`: cambiar solo el tipo de una petición no cuenta como escrito (§8). `R9-635`: «End of the list»
      (el texto del reproductor); sobre una lista, un «Fin del libro» armado antes dice «terminar la lista».
    - **C8:** `R9-659`: al quitar, primero la clave exacta; una carta nunca repasada pierde ante una con repasos.
      `R9-173`: abrir el pack descargado no se perdona. C8x: se reusa `packLoadedKey` (sin clave nueva); las ventanas
      sin red van al error (lo conservador; `R9-724`).
    - **C9:** `R9-694` cierra sin prueba nueva; el residuo de `R9-145`, fijado como hoy en un caso rotulado
      (`R9-714`); `R9-704` suma el orden «el motor arranca antes».
    - **C10:** `R9-122`: el paso intermedio mira la caché en disco. `R9-305`: no se drena la cola de la Mesa en el
      `afterEach`.
    - ⚠️ **C11:** `R9-503`: la etiqueta de la caja usa los números de RV1909 (§8); solo las tres anclas que usa una
      escena.
    - **CN1:** `R9-712`: una corrida sin `verse_end` se muestra como hoy; si los prefijos y `verse_end` no calzan, gana
      lo de hoy («nunca inventar una cita»).
- **Decisiones por defecto de la ola 4 (la 193; Victor puede cambiarlas).** Las de dinero y contenido bíblico van
  marcadas ⚠️. Fuente: `_scratch/S193-informes.md`, la sección de cada carril.
  - **Carril 1:** `R9-664` (a): lo retenido lo decide la respuesta al «Migrar», no la marca (DESVÍO; ninguna clave
    dice cuál es la vieja).
  - **Carril 1:** `R9-664`: sin «Migrar», lo retenido se suelta en el `start()` siguiente; las filas siguen en el
    teléfono (`R9-693`).
  - **Carril 1:** `R9-664`: la marca ilegible dos veces también retiene (la fila 6 del revisor C).
  - **Carril 1:** `R9-665`: dueño desconocido = ninguno registrado; la Mesa va a la cuenta en sesión o queda «sin
    cuenta» (cambia el caso C del revisor G).
  - **Carril 1:** `R9-665`: una sola lectura (`multiGet`), para no mover el turno contado de `R9-383`.
  - **Carril 1:** `R9-268`: la cuenta se reconoce por su id de Google (`@auth_google_account_uids`); sin él se pregunta
    como siempre.
  - **Carril 1:** `R9-268`: vale también el flag `'skip'` (ahí «Migrar» tampoco sube nada).
  - **Carril 1:** `R9-268`: al dueño que vuelve no se le dice nada; el aviso de un botón es solo para otra cuenta.
  - **Carril 1:** `R9-268`: a la otra cuenta se le encola el skip de «Solo iniciar sesión» (`'2'` → `'skip'`).
  - **Carril 1:** `R9-268`: con el dueño desconocido se sigue preguntando (ahí «Migrar» decide lo retenido).
  - **Carril 1:** `R9-268`: el skip vale «para cualquiera menos la esperada» (`queueSkipNextBulkPush(null, except)`).
  - **Carril 1:** textos nuevos: una frase más en `migrationBodyUnknownOwner`, y `migrationNotAddedTitle` /
    `migrationNotAddedBody`.
  - **Carril 2:** `R9-668`: encolar antes del commit, no «sellar al encolar» (un solo reloj y una sola escritura).
  - **Carril 2:** `R9-668`: si la cuenta de la cola cambió, o la cola no llega al disco, el import se rechaza.
  - **Carril 2:** `R9-668`: el motor no sube nada mientras un import escribe (`flush()` espera a `release()`).
  - **Carril 2:** `R9-668`: si la sesión cambia a Beto mientras el import escribe, lo restaurado queda para Ana.
  - **Carril 2:** `R9-669`: pausar el motor, no `INSERT OR REPLACE` (un `OR REPLACE` taparía a otro escritor).
  - **Carril 2:** `R9-669`: el import espera a los cambios que se estaban aplicando (solo operaciones locales).
  - **Carril 2:** `R9-663`: la regla es «no para la copia del otro», no «solo pendientes» (DESVÍO; falla hacia
    preguntar).
  - **Carril 2:** `R9-663`: la marca vive en memoria, no en disco (deja el residual del reinicio).
  - **Carril 2:** `R9-663`: «quedarme con lo suyo» también marca.
  - **Carril 4:** `R9-661`: el reproductor sigue sin toast al quitar; mazo y práctica, el de siempre; el atrás lo maneja
    el Modal.
  - **Carril 4:** `R9-662`: codificar dos veces, no pasar un id (las colecciones son etiquetas, sin id).
  - **Carril 4:** `R9-672`: el arreglo va en el botón de `NoteEditorModal`, con el mismo «cambió» del chip.
  - **Carril 5:** `R9-56`: `verse_end` solo para una corrida de dos o más versículos seguidos; con huecos, sin rango.
  - **Carril 5:** `R9-56`: una cita igual en dos versiones del mismo idioma toma la primera del catálogo (pregunta 2,
    §8).
  - **Carril 5:** `R9-56`: el relleno corre en cada arranque, sin bandera, no sube nada ni toca `updated_at`
    (`R9-690`).
  - **Carril 5:** `R9-56`: `quoteSig` (firma FNV-1a del texto) en el doc, contra el `{merge: true}` de un aparato
    viejo.
  - **Carril 5:** `R9-56`: una nota sin versión no manda el trío (excepción deliberada al contrato de `sanitize.ts`).
  - **Carril 5:** `R9-56`: la búsqueda mira la referencia mostrada y el libro en el idioma de lectura.
  - **Carril 5:** `R9-56`: lectio usa `selectedVersion.id`; una versión que el catálogo no conoce se guarda igual.
  - **Carril 5:** `R9-56`: `BACKUP_FORMAT_VERSION` no se movió, y el import no llama al relleno.
  - **Carril 6:** `R9-146`: las banderas de capítulo leído no se borran con el plan (historia del lector, `R9-54`).
  - **Carril 6:** `R9-146`: la lápida es «un plan que no está en la lista llega sin progreso», al llegar; sin barrido.
  - **Carril 6:** `R9-146`: con la lista sin leer no se borra nada al llegar; un respaldo con plan y progreso los trae
    juntos.
  - **Carril 6:** `R9-146`: `R9-622` queda para un gemelo que sigue en la lista; uno borrado no se hereda.
  - **Carril 6:** `R9-653`: progreso por capítulo; si algo se desmarca, un diálogo con la cuenta antes de guardar.
  - **Carril 6:** `R9-652`: dos botones en la tarjeta, no un diálogo; el título nombra los días propios.
  - **Carril 6b:** 6-2 (`R9-653`): un día marcado idéntico conserva su marca, salvo que el orden simple desmarque
    menos.
  - **Carril 6b:** 6-1 (`R9-146`): tres escrituras (copia, lista, borrar el viejo); `keepSource` es opcional.
  - **Carril 7:** `R9-412`: `unstable_settings` no va a la web (es `R9-457`); «Ir a Ajustes» y no «Ir a la Biblia».
  - **Carril 7:** `R9-412`: en la web, «Ir a la Biblia» no se envolvió en `try` (sin provider faltante alcanzable,
    `R9-68`).
  - **Carril 7:** `R9-558`: la Mesa sin param sigue un cambio de versión del lector (cambia la premisa de `R9-647`).
  - **Carril 7:** `R9-558`: recargar el mismo pasaje conserva notas, plantilla y autoevaluación en pantalla.
  - **Carril 7:** `R9-558`: sin elección guardada, la versión del lector (interfaz en inglés → WEB), no RVR1960 fijo.
  - **Carril 7:** `R9-558`: se quitó el `catch` de `R9-474` en el púlpito (ya no hay lectura del disco).
  - **Carril 7b:** 7-1: el re-read de foco con otra clave invalida «ya apliqué estas notas».
  - **Carril 7b:** 7-3: la autoevaluación se relee en `load()`; la plantilla no se repone tras el cambio de premium.
  - ⚠️ **Carril 8:** Números: son dos palabras («Los», «marcados»), no una.
  - ⚠️ **Carril 8:** Dan–Beerseba: se quitan las comillas, no se pasa a la literal; en inglés también, por simetría.
  - ⚠️ **Carril 8:** Malaquías: solo cambia `context`; su `christ` (Juan el Bautista con Mt 11:10) no se toca.
  - ⚠️ **Carril 8:** `R9-489`: «el rango entero» = los versículos que la escena ancla, sin rellenar los saltos.
  - **Carril 8:** `R9-489`: la referencia, en el idioma del texto; un versículo, sin número; cruce de capítulo, «2:1».
  - **Carril 8:** `R9-489`: si falta un versículo en la versión, la referencia nombra solo los que se muestran.
  - ⚠️ **Carril 8:** `R9-489`: el samaritano 1 ancla cinco versículos (25 a 29); el tope de 3 sigue para las otras 54.
  - **Carril 8:** `R9-450`: el campo se llama `promptsEn`; las pruebas de citas son de subcadena exacta.
  - **Carril 8b:** la etiqueta se ancla con `formatKidsSceneRefLabel`; el barrido cubre las 55 escenas.
  - **Carril 2b:** esperar al primer snapshot del SERVIDOR, no solo al enganche, y sin plazo.
  - **Carril 2b:** con el listener en error, lo encolado sube como antes; sin adapter no espera.
  - **Carril 2b:** lo del otro a menos de 30 s de una edición en cola es ahora un conflicto.
  - **Carril 2b:** la guarda de `R9-245` va en el mismo commit.
  - **Carril 2c:** el intento fallido viaja con la entrada repuesta; `landed` también tras
    `stop()`.
  - **Carril 2c:** la entrada del respaldo se reconoce por su payload, no por su objeto.
  - ⚠️ **Carril 3:** `R9-666`: la señal es «un `logIn` CONTESTÓ para otro uid»; el descarte da
    `error`.
  - ⚠️ **Carril 3:** `R9-667`: sin `logIn` (`$RCAnonymousID`), la tienda se llama como antes;
    sin plazo propio.
  - ⚠️ **Carril 3:** `R9-670`: el «Cerrar» a los 30 s; el toast tardío, solo el título; el aviso,
    una apertura.
  - ⚠️ **Carril 3:** `R9-670`: tras un plazo vencido el canje sigue `success`; el plazo, en el
    servicio.
  - **Carril 9:** M7: la prueba cubre el lector y la función pura.
  - **Carril 9:** `R9-674`: `christLangForVersion`, como la Mesa (fuera del catálogo da inglés:
    `R9-649`).
  - **Carril 9:** `R9-675`: se mantienen `adjustsFontSizeToFit`, dos líneas y 0,8; solo se suma
    el ancho.
  - ⚠️ **Carril 9:** `R9-676`: el monto a 18 dp fijos; sin `minHeight` en el scroll (`R9-418`).
  - ⚠️ **Carril 10:** la celda nueva contesta 409 `already_redeemed`; solo `true` booleano es
    entregado.
  - ⚠️ **Carril 10:** el reclamo reescribe `granted: false`; la marca exige la cuenta dueña.
  - ⚠️ **Carril 10:** plazo del grant, 8 s; `revoke` sigue sin borrar un reservado (sin
    `--force`).
  - **Carril 10:** `functions/src/index.ts`, solo el cartel; el script se abre con
    `require.main`.
  - ⚠️ **Carril 11:** ante un 409 con entitlement, `redeemCode.alreadyPremiumToast`, sin clave
    nueva, y cierra.
  - ⚠️ **Carril 11:** sin entitlement tras un plazo vencido, el aviso de hoy, no
    `notConfirmedToast`.
  - ⚠️ **Carril 11:** la relectura va siempre tras un 409; un solo bloque de enlace para los dos.
  - ⚠️ **Carril 12:** D2: el cambio de cuenta en frío lo dice el SDK (`getAppUserID()`), sin
    esperarlo.
  - ⚠️ **Carril 12:** D2: sin palabra del SDK, o con `$RCAnonymousID`, se descarta como antes.
  - ⚠️ **Carril 12:** D2: el descarte se suelta para toda respuesta del mismo cliente
    (`R9-684`).
  - ⚠️ **Carril 12:** D7: `alreadyOwned` solo si los extras llegaron, o un `logIn` se aplicó, en
    la espera.
  - **Carril 12:** D10: cambió la prueba nombrada y sumó una hermana con el camino viejo.

- **Decidido en la 196 (2026-11-30, la ola 5b; Victor puede cambiar cualquiera).** Detalle: `detail/S196-ola5b.md`.
  - **De Victor, sobre cómo correrla:** «Hay que mandar agentes pero sólo los que vayan con Opus, Fable por lo pronto
    no»; tras los cinco carriles, «por lo pronto sólo hay que dejar esos agentes» (pausa), y luego el OK para los
    revisores y las correcciones.
  - **D2 (`R9-644`): se acepta el commit aunque cuatro parejas quedan bajo 4,5.** Son el enlace dentro de un versículo
    resaltado (color fijo del usuario, no fondo del tema), ya fallaban y todas mejoran; van a `R9-728`. La regla «todo
    en 4,5 o no se commitea» era para no meter regresiones.
  - **D1 (`R9-724` b): el pack salteado se BORRA de la base web y se aparta por la carga de página.** Es caché de texto
    bíblico (el revisor D midió: sin triggers ni claves foráneas; los datos del usuario, intactos) y es la única forma
    de que ninguna vista sirva texto a medias; el arranque siguiente con red lo reimporta.
  - **D3 (`R9-726`): la prueba pide subcadena del versículo, no la cadena entera.** No se endurece: la cadena está
    medida byte a byte y cualquier cambio a esa línea pasa por revisor de contenido.
  - **D4 (`R9-499`): al agregar, el tipo no cuenta**; se reusa «¿Descartar lo escrito?» sin claves nuevas.
  - **D5 (`R9-715`): `darkBackground` para el escenario del púlpito; el render principal de Logros entra** (su
    `SafeAreaView` pinta claro arriba); tres cargas quedan anotadas en la guarda (`R9-729`).

## 8. Decisiones abiertas para Victor (no son bugs)

- **De la 241** (ver `detail/S230-reglas-lww.md` §20).
  - **El OK de merge y push** de `fix/s241-r9-240` (ff sobre `main` `1722bfca`; el ensayo y el CI, al dar el OK).
  - **`R9-961`: ¿arreglarlo antes del build piso, o aceptarlo?** En nativo, con cientos de docs en la vista (la
    primera sesión de un aparato), si el otro aparato escribe un doc y yo lo edito con menos de ~1 s de diferencia,
    su copia puede llegar a JS después del ack de mi edición. **Peor caso (MEDIDO en jest, sin medir en nativo):** un
    conflicto «lo mío contra lo mío» más adelante, o, si elijo «lo suyo» en el conflicto de ese momento, el teléfono
    queda con su versión y la nube con la mía, sin aviso, hasta la próxima edición del doc. No se borra nada.
    **Recomiendo arreglarlo en UNA sesión de sync con Fable y revisor antes del build piso** (el arreglo posible,
    «ack esperando su eco», cubre también (d) de `R9-240` y deja de depender de que ninguna escritura propia viaje
    bajo el piso); aceptarlo también es defendible (dos aparatos editando el mismo doc en el mismo segundo).
  - **El fuzz del revisor** (VISTOS 241) deja local ≠ nube en 50 a 60 de 200 casos, igual en los dos órdenes, sin
    investigar: va en esa misma sesión, primero (puede ser del fuzz).

- **De la 240** (ver `detail/S230-reglas-lww.md` §19).
  - ~~**El OK de merge y push**~~ Victor: «Adelante» (§7); `main` = `6d4cd3e1`, CI verde (run 50229628460).
  - ~~**Cuándo la 241**~~ Hecha el 2026-12-18 con su OK (§7, §4.54). Lo de abajo, como quedó escrito en la 240:
    (la sesión de sync de `R9-240`, con Fable de principal): el lunes 21 desde las 6 PM (el cupo de
    Fable), o antes con su OK. No es urgente para la app de hoy: (b′) solo muerde con las reglas nuevas, que no se
    publican sin esa sesión (H2); (c) es P3 con las reglas vivas y la vista grande (primera sesión de cada
    aparato); (d), sin productor confirmado en el motor de hoy.
  - **El peor caso (LEÍDO, sin medir en el motor):** un reloj mío retirado de más, y entonces un respaldo propio pasa
    por «del otro»: un conflicto «lo mío contra lo mío», o con keepTheirs, el respaldo se pierde (el daño de
    `R9-216`). Eso mide primero la 241.

- **De la 239** (ver `detail/S230-reglas-lww.md` §18).
  - ~~**La auditoría de producción, conteo y barrido**~~ Victor: sí, con `cli`, tope 20 % de la cuota (§7). 0 hallazgos.
  - **Duet D31, opcional** (sembrador adversario del guion, `_scratch/S239-duet/D31/`): vale cargarlo si el borrador
    cambia antes de publicar, o si una auditoría trae `tags:sinMedir` o tipos raros.

- **De la 238** (ver `detail/S230-reglas-lww.md` §17).
  - ~~**El OK de merge y push**~~ Victor: «Merge y push» (§7); `main` = `74dec9b4`, CI verde (run 50210038982; 808 suites, reglas 268).
  - ~~**Los residuos medidos por los verificadores**~~ Victor: «Sin número» (§7). Lo que decía: (P3 angostos de sync; hoy, sin número: en la entrada de su
    hallazgo y en VISTOS 238, como el HUECO B de `R9-951`): ¿se numera alguno? Los tres con pérdida callada
    medida: `R9-958` con dos motores montados (iría con `R9-781`, como `R9-956`), `R9-957` en el parpadeo de
    arranque, y la tabla o el set de retenidos ilegibles al arrancar (la familia de `R9-208`).

- **De la 237e** (ver `detail/S230-reglas-lww.md` §16; capturas en `_scratch/S237e-avd/` y `_scratch/S237e-avd2/`).
  - ~~**El aviso a letra 2,0 y el detalle de un bloqueado**~~ Victor: solo la cuenta desde 1,5; el texto, en la rama (§7).
  - ~~**El OK de merge y push**~~ Victor: «Sí, merge y push»; `main` = `1f7de09c`, CI verde (run 50192136448).
  - **Aspecto, para decidir (no bloquea; DEDUCIDO por una sonda, §16):** a letra 1,0 en 360 dp el aviso de 3 logros
    entra con el par medido (el del Salmo 119), pero ~90 % de los pares del catálogo son más largos: en inglés casi
    cualquier otro trío pierde «and N more». Salidas: bajar el umbral de la cuenta (hoy 1,5) o más líneas para este
    aviso. En otra rama.
  - **Aspecto, para mirar (no bloquea):** a letra 2,0 el aviso de logros parte las palabras («desbloq / ueados»,
    «achieve / ments»): «Ver» y la ✕ dejan angosta la columna del texto (`a5-tres-es-360-f2-recorte.png`). Para el
    mismo logro, la tarjeta dice «RARO» y el detalle «ORO» (dos escalas). Las voces con `PAUSA=1`: el mini
    reproductor con la fila contraída dentro del marco expandido (`b-r2voces-pausa-reproductor-recorte.png`).

- **De la 237d** (ver `detail/S230-reglas-lww.md` §15).
  - ~~**El OK de merge y push**~~ Victor: «Merge y push»; `main` = `1ef0d0fc`, CI verde (run 50164504306).
  - ~~**La tarjeta de la lista de logros que vibra**~~ Victor, con el asesor: sin vibrar, en la rama siguiente (§7).

- **De la 237c** (ver `detail/S230-reglas-lww.md` §14).
  - ~~**Cargar Duet D30** (`_scratch/S237c-duet/D30/`)~~ De vuelta en la 237d (§15; `_scratch/S237c-duet/D30-vuelta/`).
  - ~~**El OK de merge y push**~~ Pasa a la 237d.
  - ~~**Aspecto, para mirar**~~ Victor (237d, §7): «Awards» en la pestaña en inglés; «y N más»; los toasts con el
    inset, en la rama siguiente; sí a los dos cambios del ✕; A5, como pide E (D30-4, no). Lo que sigue es el texto de la 237c.
  - **Aspecto, para mirar (con captura en `_scratch/S237c-avd/`):** «Badges» abre «My Achievements», que adentro
    enlaza a «Badges and Titles» / «My Badges» (dos cosas llamadas «badges»); un aviso de 3 logros a letra 2,0 se
    corta («…Estudiante Di…»; opción: la cuenta, dos nombres y «y N más»); todos los toasts quedan bajo la barra de
    estado (anterior); el diálogo del ✕ ahora se cierra al cambiar de capítulo y no se abre si el capítulo cambió
    mientras leía (lo agregó el autor; el revisor, correcto).
  - **A5, para que lo sepa:** el aviso retenido sale al volver al lector; si no se vuelve, no sale (el logro queda en
    la pestaña). Es lo que pide E.

- **De la 236** (ver `detail/S230-reglas-lww.md` §13).
  - ~~**Ver dos cambios de aspecto antes del merge**~~ (la cabecera a letra 2,0 y el aviso de lectio): **sí a los
    dos** en la 237 (Victor, con el asesor: la cabecera es mejor que el solape de antes y los ~13,6 dp a 320 dp de
    D24-C son por cálculo; el aviso cortado a mitad de la instrucción era peor que perder el total y el máximo).
    Capturas: `_scratch/S236-avd-chequeo/cab-comparacion-f2.png`, `_scratch/S236-avd-F1-d18/lx-es-toast.png`.
  - ~~**Antes del merge: un revisor independiente de `handleApplyHighlight` (`28105c19`)**~~ Leído en la 237
    (`_scratch/S236-rev-D24fix/revision.md`): «acepto con cambios»; R7 (P2) arreglado en `637f461b`, pruebas
    `66dc24d0`; `validate` verde, 790 suites, 9 957.
  - ~~**Antes del merge: Duet D25 y D26**~~ De vuelta en la 237 (`_scratch/S237-duet/D25-vuelta/`, `D26-vuelta/`):
    D25, 0 regresiones de la rama y `R9-960` (P2, anterior); D26, 16 hallazgos de docs, aplicados.
  - ~~**Duet D27, D28 y D29 (no bloquean el merge):** D27, autor de un arnés compartido para las pruebas del
    resaltado (solo `__tests__/`); D28, diagnóstico del cuadro de los logros (VISTOS 236; el comportamiento lo elige
    Victor); D29, diagnóstico de la barra de pestañas a letra 2,0 (el aspecto lo elige Victor). Terminados en Duet
    (237): traer de Descargas sus informes y parches y aplicarlos en una rama nueva después del merge.~~ Aplicados
    en la 237c (§14).
  - ~~**Para decisión de Victor: R8**~~ Victor (237): «Arreglarlo», con `R9-960` en la rama de después del merge.
  - ~~**El OK de merge y push de `fix/s236-inicio-y-f1`**~~ Victor (237): «Merge y push»; el aviso de lectio, «Sí, va el
    nuevo». `main` = `0c2e7068`, CI verde (run 50103590738). Mergear no publica nada: las reglas siguen en el borrador.
  - ~~**D28 y D29: el comportamiento y el aspecto**~~ Victor (237): logros, **C + D + E** (aviso chico con el
    `ToastProvider` que no tapa ni se come toques; varios logros en uno; el lector no avisa sin foco o con una hoja
    abierta); pestañas, **tope 1,2** en la etiqueta (la política `compact`); la pestaña en inglés, **«Badges»** (antes
    «Achievements», que se corta a letra normal en 360 dp). Se hacen en la 237c.

- **De la 234** (ver `detail/S230-reglas-lww.md` §11).
  - ~~El OK de merge y push de `fix/s234-restore`~~: **Victor: «Merge y push»** (2026-12-16); `main` = `ab185e3e`,
    CI verde. Mergear no publica nada: las reglas siguen en el borrador.
  - **El aspecto de la hoja de notas del lector en un teléfono bajo** (`R9-953`, F1; anterior al parche): con el
    teclado, `minHeight: 450` gana al tope y el título y la X salen por arriba. Salidas, que cambian el aspecto:
    quitar el `minHeight` con el teclado arriba; un mínimo en porcentaje (`'50%'`, nunca pasa el tope); o
    `min(450, 0,92 × el alto del overlay)`. ~~Primero medirlo en el AVD (la 235)~~: medido (P3); decidido arreglar
    con D18 (§7, 235).

- **De la 235** (ver `detail/S230-reglas-lww.md` §12).
  - ~~El OK de merge y push de `fix/s235-en-vivo`~~: **Victor: «adelante»** (2026-12-16); `main` = `dc5a3aa2`, CI
    verde (run 49966209316). Mergear no publica nada: las reglas siguen en el borrador.
  - ~~**Cargar en Duet D18 y D19** (`_scratch/S236-duet/`, base `essb-base-fac25cb2`): cada una, pegar su `TAREA` y
    adjuntar en el mismo envío su `INSTRUCCIONES`, sus informes y los 3 `.part` de `base/`.~~ Cargadas y de vuelta
    en la 236.
  - ~~**F1 es P3 (medido después de decidir):** en 360×800 dp no se da; el asesor sigue recomendando D18 (la X queda
    muerta en pantallas de menos de ~765 dp, y el borde con teclados más altos no se midió). Victor puede no cargar
    D18.~~ Victor cargó D18; F1 arreglado en la 236.

- **De la 233** (ver `detail/S230-reglas-lww.md` §10).
  - ~~**El OK de merge y push de `fix/s233-sellos`**~~ Dado (2026-12-16; sobre `main` = `d8097c61`). Mergear no publica nada: las reglas
    siguen en el borrador; levanta la compuerta «ningún build desde `main`». El build PISO del día de publicar las reglas pide además `R9-949`, `R9-951` y la auditoría (`R9-946`, `R9-947`, `R9-952`).
  - Diseño de la interfaz (Duet D9, sin número): `maxLength={40}` en el nombre de una colección corta en silencio un
    pegado más largo en Android.

- **De la 230 y la 231** (ver `detail/S230-reglas-lww.md`).
  - ~~El OK de merge y push de `fix/s230-reglas-lww`~~ Dado al cierre de la 231 (`4704cdd8`). Mergear no publicó
    las reglas (`firebase.json` no apunta el borrador); el motor y los sellos nuevos van en el próximo build que
    salga de `main`: ninguno antes de los arreglos de la 232 (`detail/LANZAMIENTO.md`).
  - **Publicar las reglas es OTRA decisión**, después de las compuertas H2 (`detail/LANZAMIENTO.md`; el detalle,
    §5 del doc de la 230). Cada paso en la consola, con el OK de Victor.

- **De la 229** (ver `detail/S229-licencias-merge.md`).
  - **Posible, sin pedir:** mostrar el NOTICE Apache-2.0 de la carpeta de cpufeatures como «aviso» (`noticeTexts`)
    sin tocar el SPDX (opción «por prudencia» de Duet R, §8); no hace falta: tres lecturas sostienen BSD-2 sola.

- **De la 228** (ver `detail/S228-dinero-y-decisiones.md`).
  - ~~**Duet P y Q volvieron**~~: la 229 arregló M1, M2 y M3 de P y Victor dio el merge (`85034975`).
  - **Para Victor:** Play Console → Android vitals → DEX code optimization del release de prueba interna (el número
    que decide R8 8.12.22 o esperar a RN 0.87).
  - ~~**Sin respuesta:** el adjunto de Duet y la contraseña del keystore~~: las dos hechas (229, §7).
  - **«Restaurar» con éxito** sin medir: una segunda cuenta Google en el AVD (la agrega Victor) cuando quiera.
  - **RevenueCat no recibe los reembolsos de Play** (¿faltan las notificaciones en tiempo real de Google en el
    proyecto? sin verificar): decidir si se configuran antes de publicar.
  - **El AVD** quedó apagado con el APK de la 227 instalado (anónimo, sin extras); `s225-antes` ya no carga.

- **De la 227** (ver `detail/S227-integracion.md`).
  - ~~**La contraseña del keystore de subida**~~ (resuelto en la 229: adjunto borrado, contraseña cambiada) salió a Duet (adjunto `android-app-build.gradle.txt` de la tarea O,
    copia del `build.gradle` generado). Para Victor: borrar ese adjunto en Duet y cambiar la contraseña en SU terminal,
    fuera del chat, con copia del `.jks` antes (y `keystore.properties`).
  - ~~**Para Victor:** UN merge y push~~ (hecho en la 229, `85034975`) de `fix/s227-licencias` (lleva la 226 adentro): producción = lo de la 226 (§ «De la
    226») más los manifiestos y datos de licencias y la `scopeNote` nueva (agente F, `3d11d1f2` y `7bc12d0b`: Victor la ve antes del merge; texto en `detail/S227-integracion.md` §8).
  - ~~**R8 8.12.14 < 8.12.19**~~ y ~~**Zero Tap Sign-In**~~: decididos en la 228 (§7).
  - ~~**La donación de prueba** y **quitar los extras en RevenueCat**~~: hechos en la 228 (el «Refund» del panel quitó
    los extras; no destrabó «Restaurar»: el 7651 del backend, `detail/S228-dinero-y-decisiones.md` §2-3).
  - **Decidido por mí (reversible):** cpufeatures como `BSD-2-Clause` con la cabecera de `cpu-features.c`. Corregido
    en la 229: el NOTICE no era «el de la raíz», sino uno propio de la carpeta (igual byte a byte); queda BSD-2 por
    lo que se compila (`detail/S229-licencias-merge.md` §4).
  - ~~**El AVD** quedó apagado con el APK de CONTROL de la 225~~ (la 228 reinstaló el de la 227).

- **De la 226** (ver `detail/S226-keep.md`).
  - ~~**Para Victor:** el merge y el push de `fix/s226-keep`~~ (hecho en la 229 dentro de `fix/s227-licencias`, `85034975`). Producción: `app.json` (7 reglas `-keep`,
    `shrinkResources`, el ícono de la notificación), `assets/notification-icon.png`, la pantalla de licencias y sus
    textos (`translations.ts`: la `scopeNote` nueva, abajo en el detalle §5), los datos de licencias y sus
    generadores. Sync y dinero sin cambios de código.
  - **Play Console:** dos pedidos «Procesado» del 20/8/2026 sin tocar: «Test: Donación $1.99» (MXN 34) y «Ofrenda
    $0.99» (MXN 17, sin el prefijo «Test»). ¿Se reembolsan?
  - **`R9-554`:** 2 Maven sin versión fijable (`datastore-preferences-external-protobuf` 1.1.7, `brotli dec` 0.1.2):
    ¿quedan sin texto, como los 20 npm?
  - **`R9-554`, textos que solo nombran la licencia:** el NOTICE de `cpufeatures` remite a la Apache-2.0 y la
    cabecera de ThreadSafeQueue solo nombra la BSD-2 (el LICENSE de `juanchopanza/cppblog` está, sin usar, en el
    informe del agente). Quizá sobra `mc_dotprod.S` en dav1d. La libc++ estática se verificó en x86_64 (ARM por el
    agente L2).
  - **Decidido por mí (reversible):** los recortes de cabecera (`lines`, `sourceSha256`; a la pregunta de Duet I),
    zstd como BSD (Duet I), libyuv con el commit `679e851f` (1895, la del binario; mismo texto en todo el rango), las
    dos reglas «cinturón» (`UnexpectedException`, `SQLiteErrorException`), el ícono con la «ES» del logo (Victor eligió
    «silueta del libro»: el logo no tiene libro; confirmarlo con el merge), y R2 de la D fuera (asesor).
  - **El AVD** quedó con el release de la 226 instalado, el widget y el permiso de notificaciones (se apagó sin
    volver a `s225-antes`; el snapshot sigue intacto: arrancar con `-snapshot s225-antes`).
  - **Todo se midió en un APK x86_64**, no en el AAB ARM que se publica.
  - **Sigue sin medir con R8:** «Restaurar» desde la hoja y la compra con optimizado (la cuenta de prueba tiene los
    extras; pide quitar el acceso del pedido reembolsado o una cuenta sin extras).

- **De la 225** (ver `detail/S225-r8.md` §7). **CONTESTADO en la 226** (§7, «Decidido por Victor en la 226»).
  - ~~**Para Victor:** el merge y el push de `fix/s225-r8`.~~ **CONTESTADO:** en `main` (`4a7f80e8`, CI verde). Producción: `app.json` (R8 y el plugin optimize),
    `plugins/` (`with-r8-optimize.js` nuevo; `with-verse-widget.js` en dos idiomas), el lector
    (`app/(tabs)/verse/[book]/[chapter].tsx`, 4 arreglos de Duet), `translations.ts` (el subtítulo), los datos de
    licencias y su generador. Sync y dinero sin cambios de código.
  - **Reembolsar la compra de prueba** (MX$17, cuenta de prueba) en Play Console.
  - **Optimize**: ¿se queda en el merge (`acf96190`) o espera el recorrido con dinero (pide el reembolso o el OK para
    una donación de prueba)?
  - **`shrinkResources`**: −324 KB, sin roturas vistas: ¿se enciende?
  - **El mapeo a Crashlytics** en cada build con R8: ¿se deja?
  - **Pantalla de licencias** (Duet B: H4, H5, H6): la `scopeNote` dice «el texto que trae» y 121 son copias de
    Apache 2.0; los SDK de Google con avisos dicen «sin texto en el paquete»; `licenseUrl` no se muestra.
  - **Bolts `PATENTS`**, y **dos reglas `-keep`** propuestas (constructores que llama C++, hoy inalcanzables).
  - **Decidido por el autor (reversible):** la F sacó `expo-router` y `@expo/ui` del manifiesto de Android (quedan sin
    texto en la lista JS hasta la tarea H). La E cambió el caso «medido» de `s221-r9-928` a «vuelve». El rótulo del
    widget en inglés: «VERSE OF THE DAY».

- **De la 224** (ver `detail/S224-gradle.md`). **CONTESTADO en la 224:** el merge (`fc41fd53`, CI verde).
  - ~~**Para Victor:** el merge y el push de `fix/s224-gradle`.~~ Producción: `app/features/third-party-licenses.tsx`
    (suma la lista de Android), el dato nuevo `src/data/androidLicenses.json` (1,1 MB, se carga solo al abrir la
    pantalla) y `scopeNote` en `translations.ts`. Sync, dinero y el build sin cambios (R8 se midió con `-P`, nada
    versionado).
  - **`R9-554`, lo que falta:** (a) 41 bibliotecas MIT/BSD/Go sin texto en el artefacto (Fresco 24, React Native,
    Hermes, RevenueCat 3…): ¿bajar el `LICENSE` de su repositorio en la versión exacta, byte a byte y con sha256,
    como se hizo con las fuentes? (b) El subtítulo «Software de código abierto» sobre 24 filas de condiciones propias
    (Google 23, Amazon 1): ¿se deja, o pasa a «Licencias y avisos»? (c) Las 11 fuentes de iconos sin texto.
  - **Decidido por el autor (reversible):** `scopeNote` dice además que algunas bibliotecas de Google y de Amazon
    tienen condiciones propias que no son de código abierto. La copia del texto de Apache 2.0 de una biblioteca del
    mismo grafo para las que no lo traen (dice de cuál). Los avisos de Google, en «Aviso», agrupados por texto. Se
    quita revirtiendo `e0d04ffe`.
  - **R8:** el plan (`detail/S224-gradle.md` §2.2) pide un recorrido completo con R8 que incluye el dinero: la compra
    de prueba con la cuenta de prueba necesita su OK.

- **De la 223** (ver `detail/S223-duet.md`). **CONTESTADO en la 224:** el merge, `scopeNote` y `R9-1` (§7).
  - **Para Victor:** el merge y el push de `fix/s223-duet`. Producción: `app/features/third-party-licenses.tsx` y el
    dato nuevo `src/data/iconFontLicenses.json` (autor Claude Duet, revisado por el orquestador: textos byte a byte,
    revert por pieza, vecinos); una prueba (`s221-r9-884`). Sync, dinero y `translations.ts` sin cambios.
  - **`scopeNote`** (aprobada en la 194): ahora la lista trae también las fuentes de iconos copiadas a mano, y la nota
    dice «generada a partir de sus dependencias». ¿Se deja o se le agrega una frase? (el texto, en los dos idiomas).
  - **`R9-1`:** lo único vulnerable que entra al bundle es `decode-uri-component` (high, DoS con `%` mal formado, vía
    `expo-router` → `query-string`). Opciones: subir `expo-router` a 58 (mayor, con build y AVD), un `overrides`
    del paquete (medir que `query-string` lo acepte), o aceptarlo hasta la próxima subida de Expo.
  - **Decidido por el autor (reversible):** las fuentes PRIMERO en la lista; Entypo+ sin versión; textos con su salto
    final (byte a byte). Se quita revirtiendo `a3f79ee9`.

- **De la 222** (ver `detail/S222-decision.md`). **CONTESTADO en la 222:** las etiquetas de los 26 abiertos que no son
  del lector, el merge y la 223 con Duet (§7).
  - **Para Victor:** el merge y el push de `fix/s222-ola27`. Solo docs y el validador (`tools/validar-estado.cjs.txt`:
    la etiqueta y «sin etiqueta»), y en producción solo el lector: `[chapter].tsx` +68/−24 de Claude Duet (`R9-930`,
    `R9-931`, `R9-932`), revisado por el orquestador. Sync, `SyncEngine.ts`, dinero y `translations.ts` sin cambios.
  - **Decidido por el autor (reversible; Duet, por lectura del diff):** un cambio solo de `?strongs` reinicia
    `arrivalDismissedRef` (tras un arrastre, un cambio de versión posterior vuelve a saltar; en la base no); quitar
    `?verse` apaga el Foco de llegada; un `?verse` nuevo sin `?strongs` borra el chip. Se quita revirtiendo `587e6c93`,
    `1711a06c` y `c7434ffe`.
  - **Riesgo de CI:** `s221-r9-884` (+5 ms) depende del reloj real y cae a veces en la corrida grande (Duet midió 4 de 7
    en la base; acá, 1 de 2 con la rama). Si cae en el CI, se clava `Date.now` en ese caso (la 223, punto 0).
  - Lo que queda está en `detail/LANZAMIENTO.md` (con fecha: Play 2027-02-15) y en `detail/PENDIENTES-EN-VIVO.md` (la
    sesión de emulador: `R9-832` con Victor presente, `R9-284`, `R9-633`, `R9-177`, `R9-240`).

- **De la 221** (ver `detail/S221-ola26.md` §2 y §4). **CONTESTADO en la 221:** el merge, y `R9-926`, `R9-927`, `R9-933` y `R9-934` aceptados (§7).
  - **El merge y el push de `fix/s221-ola26`.** Producción: el lector, `[chapter].tsx` (`R9-884`, `R9-928`, `R9-929`;
    autor Claude Duet, verificado acá). Sync (`R9-926`, revertido), `SyncEngine.ts`, dinero, favoritos y
    `translations.ts` sin cambios.
  - **CONTESTADO en la 221 (decisión 6, §7): `R9-927`, `R9-933` y `R9-934` aceptados.** Lo de abajo queda como registro.
  - **`R9-927`** (la copia «Génesis» después de migrar duplica la fila; P3): dos variantes dejaron celdas peores que
    la base (§4 del detalle); cerrarlo pide una API del motor (la cola en disco sin leer, `theirsApplied` del id
    canónico). Opciones: aceptarlo como hueco (como `R9-912`, `R9-913`, `R9-921`); una ola de sync que toque
    `SyncEngine.ts` (desde el 2026-12-14, autor y revisor Fable); o que el LECTOR lea por nombre canónico (las dos
    variantes atacaron la escritura; cubriría también `R9-934` sin tocar el motor, pero con dos filas del mismo
    versículo hay que definir cuál gana). La 222 mide esa lectura; la recomendación queda en suspenso hasta esa medida.
  - **Decidido por el autor o el orquestador (reversible):** `R9-928` P2; el comportamiento de `R9-929`; `R9-926` sacado
    por delegación (§7, 7); los carriles de Duet revisados por el orquestador; `R9-930` a `R9-933` numerados sin
    entrar.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD);
    `R9-925` (sync P3, sin carril).

- **De la 220** (ver `detail/S220-ola25.md` §2). **CONTESTADO en la 220:** el merge (§7).
  - **El merge y el push de `fix/s220-ola25`.** Producción: solo el lector, `[chapter].tsx` +5 (`R9-924`: una línea
    y su comentario; autor Claude Duet, verificado acá). Sync, dinero, favoritos y `translations.ts` sin cambios.
  - **Decidido por el autor o el orquestador (reversible):** la pieza de d1 no entra (una celda peor que la base);
    X1c sin número propio (en `R9-923`); el residuo de `R9-884` en su entrada; `R9-925` a `R9-927` numerados sin
    entrar (sync o subrayados P3); `queueRestored` sin `forwardWrites`, `couldNotFind`, los nombres de los packs y el
    lector web medidos como «no es bug»; Foco revisado por el orquestador.

- **De la 219** (ver `detail/S219-ola24.md` §2). **CONTESTADO en la 219:** el merge, `R9-921` aceptado y Duet como revisor salvo sync y dinero (§7).
  - **El merge y el push de `fix/s219-ola24`.** Producción: solo el lector, `[chapter].tsx` +32/−5 (`R9-919`,
    `R9-920` y un comentario); además, el comentario de una prueba (`s215-r9-903`). Sync, dinero y `translations.ts`
    sin cambios.
  - **`R9-921`** (lo importado sin sesión tras borrar la cuenta dueña no sube a otra cuenta con bulk push hecho; P3):
    el arreglo toca `BackupService` y la identidad. Recomendación del orquestador: aceptarlo como hueco, como
    `R9-912`, `R9-913` y `R9-917` (no se suma código a sync por un P3).
  - **Claude Duet como revisor de las olas siguientes** (el crédito vence el 2027-01-08).
  - **Decidido por el autor o el orquestador (reversible):** «Libro no encontrado» sin botón de volver; `R9-920` se
    numera y entra arreglado; `R9-922` y `R9-923` quedan para la 220 con el candidato de d2a; cuatro «sin número» medidos
    como «no es bug».
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 218** (ver `detail/S218-ola23.md` §2). **CONTESTADO en la 218:** el merge y el borrado de la rama de la 213 (§7).
  - **El merge y el push de `fix/s218-ola23`.** Producción: solo el lector, `[chapter].tsx` +17/−2 (`R9-918` y un
    comentario). Sync, dinero y `translations.ts` sin cambios.
  - **Decidido por el autor o el orquestador (reversible):** tras una carga fallida el lector queda sin filas
    (también en un cambio de versión fallido del mismo capítulo); el caso H de `s217-r9-914` se retira; `R9-919` se
    numera P3 y queda para la 219.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 217** (ver `detail/S217-ola22.md` §2). **CONTESTADO en la 217:** `R9-913` y `R9-917`, aceptados, y el merge (§7).
  - **El merge y el push de `fix/s217-ola22`:** sí (§7). Producción: `SyncEngine.ts` +29 (`R9-916`, solo
    `applyRemoteChangeNow`), `FavoritesContext.tsx` +36 (`R9-915`), el lector +12/−12 (`R9-914`). `intents.ts` sin
    cambios.
  - **Decidido por el orquestador (reversible):** `R9-913` no entra (el candidato abría X13 y X14, peores que la
    base; lección de `R9-912`) y queda como HUECO de la base; `R9-917` se numera P3 (como `R9-881`); en `R9-914`
    el corazón sin favorito ya no guarda nada y el caso del corazón de `s215-r9-900` se retira; `R9-915` entra con
    ≈20 líneas (nunca peor, revF lo juzgó proporcionado).
  - **Pregunta nueva (P3): `R9-913` y `R9-917`.** Contestada: aceptados como hueco (§7). ¿Se aceptan como HUECO de la base (como `R9-912` y `R9-881`), o
    entra en una ola la variante V1 de revS1 (V0 cambia el join de `add` sobre una intención `kept`, `R9-895`;
    cierra los dos, ninguna fila peor en 39 filas y el barrido d4 (la batería de d1 con V0 o V1 NO se corrió: falta
    antes de entrar); tumba por forma `s212-r9-865` y `s215-r9-895` N1c, y los dos HUECOS)? `R9-917` es dato de una
    cuenta escrito en la nube de otra. Parches: `_scratch/S217-sondas/revS1-v0.patch.txt`, `revS1-v1.patch.txt`.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 216** (ver `detail/S216-ola21.md` §2). **CONTESTADO en la 216:** `R9-912`, aceptado, y el merge (§7).
  - **El merge y el push de `fix/s216-ola21`:** sí (§7); en `main` como `bdfad020`, CI verde (run `48464220157`). Producción: `SyncEngine.ts` +98/−1 (`R9-911`, ~87
    con comentarios; `R9-906`, ~11), `intents.ts` +29/−1 (`R9-908`), el lector +33/−7, favoritos +24/−4 y
    subrayados +7/−1.
  - **Decidido por el orquestador (reversible):** `R9-912` sale de la ola (dos intentos: el primero hacía ganar a la
    copia sobre el borrado del usuario; el segundo, «gana el borrado», perdía escrituras del usuario durante el
    borrado de la fila); `R9-911` entra EN PARTE sin retener la entrada; en `R9-910` (P4) el «Guardar» tras el
    borrado lento deja B con el aviso; `R9-905`, gana el `created_at` leído; `R9-907` relee la carga sin tope.
  - **Pregunta nueva (P3): `R9-912`.** Contestada: aceptado (§7).
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 215** (ver `detail/S215-ola20.md` §2). **CONTESTADO en la 215:** `R9-897`, aceptado, y el merge (§7).
  - **El merge y el push de `fix/s215-ola20`:** sí (§7); en `main` como `3dc17b82`, CI verde (run `48435743299`).
  - **Decidido por el orquestador (reversible):** `R9-902` se cierra como no reproducible (artefacto del reloj de
    jest) y su gemelo vivo entra como `R9-903`; `R9-899` entra con una API nueva en sync (`intendOrWithdraw`, ~65
    líneas; se quita revirtiendo `8d0483d7`); en `R9-895` el `null` de un borrado no pasa a una edición (N1b vuelve
    a la base); en `R9-896` la lectura de la fila no ocupa la cadena y el camino directo queda como la base
    (`R9-911`); en `R9-901` la hoja reabierta y sin tocar se pone al día con lo guardado; `R9-904`, la edición de la
    galería gana el doc entero; `R9-907` no bloquea `R9-903`.
  - **Preguntas nuevas (P3):** ninguna.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 214** (ver `detail/S214-ola19.md` §2). **CONTESTADO en la 214:** `R9-888` (parche C y su resto) y `R9-893`
  (§7).
  - **El merge y el push de `fix/s214-ola19`:** sí (§7); en `main` como `79cbc3e5`, CI verde (run `48404377101`).
    Conducta de dinero nueva: la de `R9-888`, decidida por Victor, medida solo en jest.
  - **Decidido por el orquestador (reversible):** `R9-880` entra con la marca `copied` (nunca peor que la base);
    la galería entra en la cadena por versículo (`R9-891`; revierte la exclusión de la 212) y, con un paso del lector
    colgado, «Guardar» en la galería no responde (la regla de `R9-866`); la carrera de `getAppUserID()` en `R9-888`;
    `R9-894` entra sin `R9-893`.
  - **Preguntas nuevas (P3):** `R9-897` es de dinero (la donación no espera el enlace; no da extras): medir antes de
    proponer.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 213** (ver `detail/S213-ola18.md` §2). **CONTESTADO en la 213:** `R9-867`, `R9-878`, `R9-882` y el resto de
  `R9-883` (§7); el merge y el push, sí (§7, en la 213b).
  - **Decidido por el orquestador (reversible):** `R9-879` y la misma cuenta de `R9-883` se arreglan (nunca peor que
    la base); `R9-880` no entra (revS6 midió C5 peor que la base; se mide en la 214 la propuesta de revS6); el
    bloqueo del diálogo de `R9-874` (decidido por el carril, no por Victor); el camino de la X de la nota queda con
    aviso; `R9-884` acepta la pregunta de conflicto del otro aparato; la galería sigue fuera de la cadena (`R9-891`).
  - **Preguntas nuevas (P3):** ninguna por ahora. `R9-888` es de dinero: se mide en la 214 antes de proponer.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`; `R9-840`, `R9-844` y `R9-832` (compra de prueba en el AVD).

- **De la 212** (ver `detail/S212-ola17.md` §2). **CONTESTADO al cierre de la 212:** el merge y el push, sí; `R9-887`, `R9-881` y `R9-862`, aceptados (§7). `R9-867`, contestado en la 213 (§7).
  - **Conducta de dinero nueva (`R9-869` V1, decidida; `R9-870`, decidido arreglar):** el reintento del aviso vuelve
    a preguntar en quién está el SDK y cobra a la cuenta si lo dice y no se pidió ningún logIn mientras tanto (K3,
    K7 ahora cobran o restauran a la cuenta); en la rama vacía, nada al anónimo ni a otra cuenta (E1 a E4, E9, E10,
    E16, C2, C5, Va, Vb, Vc, Vf ahora bien). **Negativas nuevas frente a `main` (`R9-887`, pregunta):** E8r y X1 (con
    las lecturas caídas, se niega hasta que vuelve la red aunque `isAnonymous()` ya contestó), Vg, A6-V1, H5, R1/R2
    (un logIn que nunca contesta). Nunca se cobra a otra cuenta. ¿Se aceptan, o se busca que E8r/X1 cobren cuando
    `isAnonymous()` contesta? **No se publica sin mirar la hoja de ofrenda en el emulador.** Se quita revirtiendo
    `be0e2529`, `0b09d425`, `5a266b4c` y `4d2566ed` (y sus pruebas).
  - **Decidido por el orquestador (reversible):**
    - `R9-861` se arregla (devuelve una marca local, no sube nada nuevo); `R9-862` no (se recomienda aceptarlo).
    - `R9-865`, «nunca peor que la base»: a tiempo, la intención rescatada de A sobrevive al arranque de otra cuenta
      con la nota `kept`; pasado el plazo, la conducta de la base. Tabla en `detail/S212-ola17.md` §2.
    - `R9-866`: una cadena por versículo en `HighlightService` (sin plazo: un SQL colgado frena solo ese versículo).
    - `R9-870` ronda 3: A6 cerrado en la dirección conservadora (negar como `main`).
  - **Preguntas nuevas (P3):**
    - `R9-862`: ¿se acepta? (dos lecturas fallidas de la cola; «lo mío» es lo que el usuario escribió).
    - `R9-867`: ¿aceptar, bloquear el orden (notas) o que `updateFavorite` rechace sin fila? (solo con el disco
      colgado más de 3 s).
    - `R9-881` (cruza cuentas, previo): pasado el plazo del arranque de otra cuenta, o con el disco que rechaza su
      escritura, la copia de B sube a A; ninguna variante evita a la vez esa fuga y la pérdida del espejo. ¿Se acepta
      como la base, o se prefiere perder la edición de A (d4b) antes que subir la copia de B?
    - `R9-887`: arriba.
  - Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`.

- **De la 211** (ver `detail/S211-ola16.md` §2). **CONTESTADO al cierre de la 211:** el merge y el push de
  `fix/s211-ola16`, hechos con su OK; `R9-869` y `R9-870`, arreglar (§7).
  - **Conducta nueva de dinero (`R9-857` (a); la regla de `R9-834`, delegación de la 209):** en un frío con la
    cuenta en sesión y `getAppUserID()` que rechaza o no contesta en 30 s, P1 deja el aviso: el monto siguiente
    lee (si nada se leyó) y enlaza antes de cobrar, o se niega sin cobrar (la base cobraba al anónimo, o a la cuenta
    que salió). Negativas nuevas donde la base cobraba bien, todas con el SDK ya en la cuenta: lecturas caídas (I2;
    K3, ver `R9-870`), `isAnonymous()` mudo hasta que conteste o llegue un evento de auth (K4), y el logIn de más
    caído, que queda anotado y se reintenta (K9). Sigue yendo al anónimo, como en la base, un monto tocado antes de
    vencer P1 tras un `linkUser` cuyo logIn cayó (K13), o con la sesión que pasó por `null` (K2). «Restaurar» en
    la ventana del reintento de una compra que cae da `error` sin tienda (K7). **No se publica sin mirar la hoja de
    ofrenda en el emulador.** Se quita revirtiendo `40fc6bd6` y `2554d73f`.
  - **Decidido por el orquestador (reversible):** `R9-853` entra aunque toca `settleIntents` (salía de «local a esa
    rama»): con un rescate diferido, el listener espera a la entrada hasta 10 s; sin él, nada cambia (medido). Reversible, pero
    no sale con `git revert 6f01bc49` (conflicto con `R9-854`); se quita a mano sobre la punta con `_scratch/S211-quitar-853.cjs.txt` (la espera y `madeOver` en la rama diferida), más la variable `behind` (tsc) y el bloque «R9-853» con los casos P1 de la prueba: ensayado el 2026-12-08, caen solo esos 8 de `s211-r9-853-854-diferida` y las otras 665 suites quedan verdes (`_scratch/S211-quitar-853.out.txt`); R3 vuelve a vivir sin prueba. Costos aceptados: `R9-852` lleva el callado con ▶ de `R9-850` a todo cambio de
    versión con audio; `R9-843`, los toques del mismo doc con el disco mudo esperan al anterior (menos de 3 s).
  - **Preguntas nuevas (dinero, P3):** `R9-869` (`getAppUserID()` vacío: ¿se deja el aviso también ahí, sabiendo que
    es la misma rama de «el SDK ya está en la cuenta»?) y `R9-870` (¿el reintento vuelve a preguntar en quién está
    el SDK?). Siguen `R9-856`, `R9-858` y (b) y (c) de `R9-857`.

- **De la 210** (ver `detail/S210-ola15.md` §2). **CONTESTADO en la 211 (2026-12-08):** el merge y el push de
  `fix/s210-ola15`, hechos con su OK; `R9-843`, arreglar (§7, «Decidido por Victor en la 211»).
  - **Conducta nueva de dinero (`R9-835`, `R9-834`; por delegación, decisiones 6 y 7):** `linkUser` espera
    `isAnonymous()` como mucho 30 s; al vencer no enlaza ni cobra, y mientras el SDK siga mudo la venta de esa cuenta
    se niega al momento (sin leer, sin logIn, sin tienda); cuando contesta, la venta siguiente lee, enlaza y cobra a la
    cuenta. En un frío con las dos lecturas caídas y la cuenta en sesión, la venta lee y enlaza antes de cobrar, o se
    niega (la base cobraba al anónimo). «Restaurar», el restore silencioso y `notePendingLink`, como antes. **No se
    publica sin mirar la hoja de ofrenda en el emulador.** Se quita revirtiendo `350ba398`, `c5f59790` y `3db5f543`.
  - **A sabiendas (P3 abiertos):** `R9-856` (tras el plazo, «Restaurar» restaura como la cuenta que recordaba el SDK
    y quien entró ve esos extras; sin cobro) y `R9-858` (si la cuenta cierra sesión durante la espera, al vencer el
    monto sale como el anónimo, como ya pasa en la base con la lectura previa).
  - **Pregunta nueva, `R9-843` (sync, pérdida de datos medida; CONTESTADA en la 211: arreglar, hecho):** con la clave de las intenciones colgada más de 3 s
    y tres toques seguidos, se pierde la última edición (la nota vuelve a la segunda) o gana un borrado anterior (un
    subrayado borrado vuelve, o un cambio de color queda borrado). ¿Se arregla (en sync, con revisor Fable) o se
    acepta (el disco tiene que tardar más de 3 s)?
  - **Decidido por el orquestador (reversible):** `R9-840` se quitó (el revisor lo bloqueó: la lápida rescatada borra
    un doc vivo de otro aparato con el reloj atrasado o el listener caído; es lo mismo que una lápida sin red); «Ir a
    Ajustes» de prep (`R9-848`) queda como está, y d7 SÍ arregló insignias y el recorrido vacío (`87f86787`; cambia el atrás desde Logros: ya no reabre insignias; se quita revirtiendo ese commit); en `R9-847` y `R9-850`, los costos aceptados de la marca.

- **De la 207** (ver `detail/S207-ola12.md` §3). **Para Victor:** el merge y el push de `fix/s207-ola12`. **Conducta
  nueva de dinero (`R9-809`, `19df99eb`): la venta se niega, sin cobrar, si no se pudo leer ni enlazar; se quita
  revirtiendo un commit.** Opcional: que «Restaurar» reintente el enlace como la compra (hoy, sin enlazar, da
  `notFound` con la red de vuelta; tocar un monto sí restaura).

- **Decidido por el orquestador en la 209** (reversible; Victor puede cambiarlo): ver `detail/S209-ola14.md` §2.
  `R9-828`: con HOME en la ida y vuelta del `Speech.stop`, next, previous o tocar un versículo piden el versículo y
  lo paran en su onStart (antes pausaban en el acto; sale como mucho el arranque, 16 a 26 ms); un enlace en esa
  ventana ya no pausa. `R9-775`: `+native-intent` lee la pila con el store interno de expo-router, sin medir en
  Metro: compuerta antes de cualquier build (PENDIENTES). **Para Victor:** el merge y el push de `fix/s209-ola14`
  y la lista de `_scratch/S209-lista-victor.md`.

- **Decidido por el orquestador en la 206** (reversible; Victor puede cambiarlo): ver `detail/S206-emulador.md` §3.
  `R9-822`: un enlace con la app al frente ya no pausa el audio, y por eso la pausa del segundo plano real (`R9-426`)
  llega en la palabra siguiente (no en el acto), y HOME y volver en menos de ~0,5 s sigue sonando. `R9-821`: la
  etiqueta «Auto» del par deja de crecer a 1.1× la escala. **CONTESTADO en la 207 (2026-12-03):** el merge y el push
  de `fix/s206-ola12`, hechos con su OK; la lista de `_scratch/S206-decisiones.md` (12 ítems), contestada: ver §7,
  «Decidido por Victor en la 206».

- **Decidido por el orquestador en la 205** (reversible; Victor puede cambiarlo): ver `detail/S205-ola11.md` §3
  (`R9-816`: una hora que cae deja el recordatorio en OFF, como el ON caído, con la hora nueva guardada; `R9-815` es
  diseño, medido: se acepta sin código; `R9-821`: el par «Auto» y pausa con el ícono encima del texto, también el
  «Escuchar» del premium; `R9-820`: la ronda 2 que midió su revisor). **Para Victor:** el merge y el push de
  `fix/s205-ola11`. Siguen de antes: la palabra encendida del karaoke, `R9-804` y `R9-810`..`R9-813`.
  **CONTESTADO en la 207 (2026-12-03):** los de antes, en la lista de la 206 (§7, «Decidido por Victor en la 206»).

- **CONTESTADO POR DELEGACIÓN (Victor, 2026-12-03, tras el merge de la 204: «de lo que espera mi respuesta, dejo que
  respondas tú conforme a lo que mejor convenga»).** Lo decidió el orquestador de la 204 (Fable), revisado con el
  asesor; Victor puede cambiar cualquiera. Entró en la 205 (`detail/S205-ola11.md`):
  1. **`R9-807`: la opción A, y deja de ser borrador.** `prophecies.whyBody` en inglés pasa a «…(Luke 24:27, 44), and
     He said of those same Scriptures, "these are they which testify about me" (John 5:39).» Por qué: A solo quita lo
     que WEB no dice (la invitación atribuida al versículo) y no agrega nada; las dos citas siguen siendo subcadenas
     exactas de WEB. B suma una frase de aplicación propia: es generar contenido, y la regla es restar.
  2. **`R9-819`: sí, pero solo pausa.** Un usuario gratis ve en el inmersivo un control de PAUSA mientras algo suena o
     arranca (una lista o el capítulo). Por qué: pausar ya es gratis en el mini y en el lector (`togglePlayPause` del
     mini y el «Pausar» del lector no miran `isPremium`; premium solo limita la velocidad y el scrubber), y el
     inmersivo suprime el mini, así que el gratis se quedaba sin forma de callar la voz sin cerrar. No abre nada de
     premium: sin «Escuchar», sin reanudar, sin scrubber y sin karaoke desde el inmersivo; `autoScrollDeadForFree` no
     se toca.
  3. **`dailyLight.applyByTheme.courage[4]` en español: se deja como está** («…(cf. Josué 1:9)»). Por qué: Victor ya
     nombró esa cadena entre las 7 que llevan «cf.» (`R9-808`, 2026-12-02); el literal de RVR1960 de Josué 1:9 no
     contiene «Esfuérzate y sé valiente», así que igualarla al inglés pediría una redacción nueva u otra referencia:
     generar, no restar. La asimetría es/en queda, como en `isa-40-3`.

- **Decidido por delegación en la 204** (reversible; Victor puede cambiarlo): ver `detail/S204-ola10.md` §3 (`R9-805`:
  el inmersivo hace lo que el lector en el mismo estado, y «arrancando» cuenta como sonando; `R9-806`: tras una falla,
  un aviso y la fila muestra lo guardado, con el texto de `notifications.enableFailed`; `R9-802`: se aceptan los dos
  cambios fuera de G y G1 que su revisor midió mejores que la base). **Para Victor** (lista entera en el §5 del
  detalle): el merge y el push de `fix/s204-ola10`; `R9-807` (el borrador: opción A, B u otra frase); `R9-819` (¿un
  usuario gratis debería poder pausar desde el inmersivo?); `dailyLight.applyByTheme.courage[4]` en español (se lee
  como cita y lleva «cf.»; el inglés usa el literal: ¿se igualan?). Siguen de antes: la palabra encendida del karaoke
  y `R9-804`. **CONTESTADO en la 207 (2026-12-03):** el karaoke se deja como está (A) y `R9-804` respeta la opción (B); ver §7, «Decidido por Victor en la 206».

- **Decidido por delegación en la 202** (reversible; Victor puede cambiarlo): ver `detail/S202-ola9.md` §4 (`R9-802`
  queda abierto: el parche rompe H3; la fila encendida con resaltado queda en `onHighlight` y el reposo va a Victor
  como `R9-803`; la palabra encendida con la tinta del texto; «Siguiente» ×2 en el inmersivo como conducta decidida;
  Jn 5:39 (en) recortada y entre comillas; la reconexión de `R9-126` no entra hasta medir, y revS lo contradice; las
  decisiones menores de los autores que su revisor aceptó). **CONTESTADO al cierre de la 202 (§7):** el merge, la
  reconexión (en la 203, tras medir), dinero (solo B2), `R9-803` y el contenido (`R9-807`, `R9-808`) para la próxima
  ola. **Siguen abiertos para Victor:** la palabra encendida del karaoke (tinta del texto, o rojo con solo subrayado) y
  `R9-804` (el inmersivo sin letra roja). **Lo que se le llevó** (lista entera en el §5 del detalle): el
  merge y el push de `fix/s202-ola9`; la reconexión de `R9-126` (entra con compuerta de emulador antes de publicar, o
  espera al emulador); dinero, `R9-135`: A (fila 2) y B2 (fila 4) antes de medir P1/P2 en el AVD (con `R9-809` al
  lado); `R9-803` (la letra roja sobre un resaltado, P2 propuesto); la palabra encendida del karaoke (tinta del texto,
  o rojo con solo subrayado); `R9-804` (el inmersivo sin letra roja); `R9-807` (`prophecies.whyBody` en inglés);
  `R9-808` (Luz diaria con la regla extendida). **CONTESTADO en la 207 (2026-12-03):** el karaoke se deja como está (A) y `R9-804` respeta la opción (B); ver §7, «Decidido por Victor en la 206». De la lista de la 201 quedan **CONTESTADOS (Victor, 2026-12-02)**, en
  el §7: las piezas P1 y P2 de `R9-135`, la regla `alreadyOwned` de `R9-707`, lo que dC6 hizo más allá de los 9 puntos
  (Mt 4:4 y la regla extendida con sus dos dudosas), `R9-792` y `R9-794`.

- **Decidido por delegación en la 201** (reversible; Victor puede cambiarlo): ver `detail/S201-emulador-ola8.md` §4
  (`R9-781` con la opción 0 hasta medir en el aparato los dos motores montados; `R9-707` no entra; las decisiones
  menores de los autores que su revisor aceptó; las filas C y D de revD2b en `R9-792`; las dos citas dudosas de dC6,
  sin número). **Para Victor** (lista entera en el §5 del detalle): el merge y el push; las piezas P1 y P2 de `R9-135`
  (la opción B no las supera); la regla `alreadyOwned` de `R9-707`; lo que dC6 hizo más allá de los 9 puntos (la regla
  extendida a versículos con referencia sin comillas, `donation.thankYouVerse`, Mt 4:4 con su alternativa Lucas 4:4,
  el recordatorio de 94/100 letras); `R9-764` (⬇️ a P3 por la regla de Victor (release sin el parche: 0 en 200); sigue abierto: el crash no se reprodujo en ningún arranque (sin el parche 0 en 370, con el parche 0 en ~300; Crashlytics: solo emuladores), así que el antes y el después no discriminan. Para cerrarlo falta un control positivo o un build de diagnóstico con el log de NativeProxy.); `R9-792` y `R9-794`.
  ~~Los 9 puntos de contenido de la 200, `R9-784` y el OK para 3B~~ **CONTESTADOS (Victor, 2026-12-02)**: §7; el
  resto de la lista de contenido de la 200: DEJAR, por decisión de Victor en el chat (2026-12-02, «Todas las recomendadas»): hos-13-14 (ninguna salida literal encaja), james-1-2 («various temptations», el literal WEB), 1peter-3-15, isa-40-3 (la asimetría es/en), «santo» (Gn 2:3), Daniel «es el título», Lamentaciones en frase propia y galatians-6-9 (es) como quedó en la 200.

- **Decidido por delegación en la 200** (reversible; Victor puede cambiarlo): ver `detail/S200-ola7.md` §4 (`R9-205`
  por la dirección B, medida primero; `R9-761` con la opción (b) de dQ2, sin reenvío al motor desmontado; `R9-738` no
  entra por la regla de corte; `R9-690` limpia las marcas huérfanas en cada pasada; `R9-775` deja abierto el enlace
  profundo; `R9-764` sigue P2 hasta los N arranques; `R9-772` cierra con LV (`R9-786`, P2 previo, también); Fil 4:13 por resta con dos puntos; las decisiones de contenido del
  asesor: Hosanna y «Abba, Father» revertidos, los 16 de dC1 → 1, los recortes #7, #8, #15 y #16; los títulos de los
  Salmos sin comillas). **Para Victor** (lista entera en el §5 del detalle): el merge y el push; las preguntas de
  contenido (Josué 1:9 de Luz diaria en inglés, `hos-13-14`, las mayúsculas poéticas y «El» sin tilde con
  `psalms-103-2`, `james-1-2`, «only born», `1peter-3-15`, isa-40-3, los 40 títulos entre comillas de los planes, He
  12:2 con su rótulo, Luz diaria wisdom[4], «santo»); `R9-135` (3B y P1/P2, sigue de la 199); antes del próximo deploy
  web, la condición de `R9-750` y el GET de `web.sqlite`. Informativo: `C15` (sigue de la 199).

- **Decidido por delegación en la 199** (reversible; Victor puede cambiarlo): ver `detail/S199-ola6b.md` §4 (la forma
  de la pila y su costo #2, RP3-R aceptado como `R9-768`, la ronda con corte de revPila2, el cherry-pick de L1R, «Borrar
  todas» gana, L1c S1/S2/S4/H3, «con borrador» gana lo restaurado, D2 de los devocionales apilados, «pueden subirse»,
  el arreglo (b) de las notificaciones, `R9-744` cierra con su límite, `R9-255` pasa a arreglado y `R9-135` queda EN
  PARTE). **Para Victor** (lista entera en el §5 del detalle): el merge y el push; ~~`R9-753` (A, B o C)~~
  **CONTESTADO (Victor, 2026-12-01, en la 200): C** (hecho, `990943fc`); ~~`R9-774` y `R9-777` (¿se reescriben las
  citas no literales?)~~ **CONTESTADO: sí, con la revisión del asesor** (hecho en la 200); ~~«Comforter»,
  «Harmagedon»~~ **CONTESTADO: sí** (hecho, `26fe3e14`), «santo», Daniel (sin contestar: siguen); ~~los títulos de los
  Salmos 102 y 142~~ **CONTESTADO: «revisar con advisor y avanzar»** (hecho sin comillas, `63fb2fd8`); el OK para 3B
  de `R9-135` en el AVD y si las piezas P1 y P2 de la 146 se hacen; antes del próximo deploy web, la condición de
  `R9-750`. Informativo: por `C15`, Beto se lleva la ofrenda de Ana con un solo nivel.

- **Decidido por delegación en la 197** (reversible; Victor puede cambiarlo): ver `detail/S197-ola6.md` §4
  (`R9-727` radios, `R9-717`, `R9-663` marcas en disco, `R9-692` dueño por disco y `AuthContext`, `R9-735`, `R9-720`,
  `R9-705`, las propuestas de `R9-126` y dónde va `R9-205`). Para Victor, sin urgencia: ~~la severidad de `R9-750`
  (letra roja web sobre texto viejo: P3 o P2 por fidelidad)~~ (arreglado en la 199: ya no hace falta) y ~~`R9-753`
  (dos licencias; legal: en la 199, A, B o C)~~ (CONTESTADO en la 200: C, hecho).

- **De la 194g (emulador, 2026-12-01), lo que espera a Victor** (detalle: `detail/S194g-emulador.md`):
  1. ~~**`R9-690`: reabrir o aceptar.**~~ **CONTESTADO (Victor, 2026-12-01): reabrir como P3** (hecho en la 194g). Medido en el aparato: con 2000 notas sin versión y sin coincidencia exacta, cada
     arranque en frío suma unos 5,7 s (debug, AVD x86; las 2000 quedan «unknown» y se reintentan siempre). El arreglo de
     la 197 no lo quita. Opciones: reabrirla como P3 (por ejemplo, no reintentar las «unknown» en cada arranque) o
     aceptarla (pocos usuarios tendrán miles de notas viejas sin coincidencia). La marca de cierre se dejó como estaba.
  2. ~~**`R9-695`: ¿aceptar?**~~ **CONTESTADO (Victor, 2026-12-01): aceptar** (hecho en la 194g). Sin compra, matar Play con la hoja de donación en «Procesando…» devuelve un error de
     tienda y los montos en un segundo; no se colgó. El triaje decía «si no aparece, aceptar».
  3. **`R9-676`: ¿basta en pantallas de unos 800 dp?** A 2,0 en 952 dp la lista asoma 182 dp; en unos 800 dp asoma 46 dp
     (el título y media línea del primer extra). El criterio de 49 dp se escribió para 952 dp.
  4. **El crash de SoLoader en Crashlytics:** 41 eventos y 7 usuarios de `SoLoaderDSONotFoundError` en
     `MainApplication.onCreate`, todos en 3.2.62 (74), el build con la mitigación SoLoader/ABI, en un OnePlus 8 Pro con
     Android 11, a principios de septiembre; ninguno después. ¿Era un aparato del informe previo al lanzamiento con
     un APK viejo, o la mitigación no alcanzó? (la memoria de la sesión 62 lo dejaba pendiente de verificar).
  5. **Tres observaciones sin entrada:** a 2,0 la cabecera del lector parte «Siguient/e»; un deep link en caliente a
     veces cae en la pantalla actual al primer intento; tras el salto del reloj y el reimport, Inicio mostró la racha
     en 1 día y «Continuar Leyendo» en Juan 2:1. ¿Se reproducen en una sesión que las mire, o se dejan?

- **CONTESTADO POR DELEGACIÓN (Victor, 2026-12-02, al cerrar la 203: «de lo que me preguntas, lo dejo a la mejor
  consideración del advisor»).** Lo decidió el asesor; Victor puede cambiar cualquiera (el merge se puede revertir):
  1. **La compuerta de la reconexión (`R9-126`) cuenta como pasada.** Por qué: la falla de una corrida de E6 no dice
     nada del parche (la misma secuencia con `main` y el bundle verificado da lo mismo; dS4 da filas iguales en los
     dos motores; E6c con nota nueva pasó). Que tras un corte el parche deje la precondición de `R9-810` más seguido es
     el parche haciendo lo suyo (aplicó la copia del otro); en esa misma situación la base pierde N2 (E3 con `main`).
     El `true` en segundo plano de E5 no es la fila dañina (nadie edita con la app en segundo plano, la cola está en
     disco y el `false` llegó 2,8 s tras volver). Lo no medido bloquea PUBLICAR, no el merge: dos pasos más en la
     compuerta de `detail/S203-emulador-ramas.md` §2.
  2. **Merge a `main` y push de `fix/s203-ramas-aparte`.** Solo este merge y este push: nada se publica.
  3. **`R9-814`: la línea de `R9-684` en `restoreAfterLogIn` entra, en la 204** (no en este merge). Por qué entra:
     cierra un cobro doble que la base también tiene (`P2f`), es la guarda que `R9-684` ya aplica a los otros dos
     llamadores, y solo puede descartar una respuesta que vuelve SIN extras (el camino que 5b midió no cambia). Por qué
     no ahora: es código de dinero sin revisar y la rama ya está validada; B2 sin la línea ya es mejor que la base
     (balance de revD2). Cómo: el prototipo medido de revD2, con su prueba vista fallar; si lo commiteado es igual al
     prototipo, ese diff vale por la segunda revisión (como `881a6642`); solo jest, sin otra compra.

- **CONTESTADO POR DELEGACIÓN (Victor, 2026-12-01, al cerrar la 194f: «de lo que me toca decidir lo dejo a tu mejor
  consideración, hay que consultarlo con advisor»).** Consultado con el asesor. Victor puede cambiar cualquiera; nada
  de esto se escribe ni se publica en la 194f (modo C):
  1. **`R9-764`: el arreglo va por (b), el backport oficial de software-mansion/react-native-screens#4637 con
     patch-package** (D5). Por qué: es el cambio más chico que trae el arreglo de aguas arriba, se queda dentro de lo
     que valida Expo 57 y se deshace borrando un archivo. **Condición:** la sesión del arreglo vuelve a bajar el diff,
     lo prueba en seco sobre 4.26.2 y compara los 4 archivos con el tarball de 4.28.0 (lo de D5 son búsquedas web de
     un agente); si no calza, el plan B es (a), subir a 4.28.0 exacta con `expo.install.exclude`. La severidad no se
     toca: **P2 provisional** con la regla de Victor. Los N arranques en frío (debug y release, antes y después) van a
     esa sesión: son su prueba de regresión. **En la 200:** entró (b) con la condición cumplida (`bdf49bbd`: aplica
     limpio sobre 4.26.2 y los 4 archivos quedan byte a byte iguales a 4.28.0); faltan los N arranques en frío en el
     emulador, y `R9-764` sigue abierto (EN PARTE, P2). **En la 201:** ⬇️ a P3 por la regla de Victor (release sin el parche: 0 en 200); sigue abierto: el crash no se reprodujo en ningún arranque (sin el parche 0 en 370, con el parche 0 en ~300; Crashlytics: solo emuladores), así que el antes y el después no discriminan. Para cerrarlo falta un control positivo o un build de diagnóstico con el log de NativeProxy.
  2. **`R9-135`: el arreglo va por la opción B de D6**: un `restorePurchases()` silencioso dentro de `requestLogIn`,
     solo con las cuatro condiciones juntas (el anónimo tenía extras, el SDK seguía en ese anónimo, el `logIn` no los
     trajo, la cuenta sigue en sesión). Por qué: es la única llamada medida que devuelve los extras en este estado (la
     194f, 3B), y además cierra el cobro de OTRO nivel tras entrar (`R9-707`). El ajuste del panel NO se toca. **Lo
     que se acepta, dicho llano:** en una cuenta de Play compartida, una restauración sin toque puede pasar la compra
     de otra cuenta a la que entra, igual que hoy el botón «Restaurar». **Compuerta:** las pruebas T1-T11 de D6
     (`_scratch/S194f/d6-r135-diseno.md`) en rojo primero; después, 3B otra vez en el AVD (una compra de prueba y su
     reembolso, con OK de Victor en el momento); Victor lo ve antes de publicar un build. Las piezas P1 y P2 de la
     146 siguen fuera (no se preguntó por ellas). **En la 199:** el código entró con sus pruebas vistas fallar
     (`0da0e210`, `85b3a948`); falta 3B en el AVD, y `R9-135` sigue abierto (EN PARTE) también por P1 y P2. **En la
     201:** 3B PASÓ en el AVD (la compra como anónimo nuevo y entrar con Google: el restore silencioso en logcat, los
     extras siguen tras entrar, HOME y frío; reembolsada; `detail/S201-emulador-ola8.md` §2.2). Siguen P1 y P2: la
     opción B no las supera (la raíz y «otro aparato con otra cuenta de Play» siguen sin extras); la recomendación, en
     el §5 del detalle.
  3. **Las citas que no calzan: se aplica la regla que ya existe, sin redactar texto nuevo.** Lo que va entre
     comillas lleva el texto literal de la versión que la app trae, copiado de `assets/bible-seed.db` y comprobado en
     los dos idiomas: cubre los puntos 1 a 4 de arriba; queda `R9-765` (P3) para la sesión de arreglos, con la prueba
     de citas extendida y en rojo primero. **El punto 5** (los títulos de los Salmos 102 y 142) no tiene fuente en el
     repo: no se decide de memoria y **queda para Victor** (confirmar contra una RVR1960 impresa). **En la 199:**
     `R9-765` arreglado, con un barrido de Datos y «Sobre este libro»; lo que quedó, en `R9-774` y `R9-777`. **En la
     200:** el punto 5, CONTESTADO por Victor («revisar con advisor y avanzar»): los títulos van sin comillas
     (`63fb2fd8`), así que no hace falta la impresa; `R9-774` y `R9-777`, arreglados.

- **De la 194f (emulador, 2026-12-01), lo que esperaba a Victor** (detalle: `detail/S194f-emulador.md`; los puntos 1 a 3,
  contestados arriba por delegación, salvo el 5 de las citas, que Victor contestó en la 200):
  1. **`R9-764`, el crash nativo al arrancar** (SIGSEGV en `MountingCoordinator::pullTransaction`, hilo `mqt_v_js`;
     1 de 2 arranques en la 194f, y ya pasó en la S138). Victor lo dejó **P2 provisional**: sube a P1 si Crashlytics
     o N arranques en release lo muestran; baja a P3 si release da 0. Es un bug de `react-native-screens` 4.26.2,
     arreglado aguas arriba en 4.28.0 (PR software-mansion/react-native-screens#4413). **Falta decidir el arreglo:**
     (a) subir `react-native-screens` a ≥ 4.28.0, fuera del pin `~4.26` de Expo 57 (`expo install --check` va a
     avisar; probar expo-router); (b) llevar los cuatro archivos de 4.28.0 con patch-package (hoy el repo no lo usa:
     ni `patches/` ni `postinstall`); o (c) esperar a que Expo suba el pin. Lo leyó A5 (`_scratch/S194f/a5-crash.md`). D5
     (`_scratch/S194f/d5-r764-opciones.md`) recomienda (b) con el backport oficial a v4 (PR #4637: aplica limpio sobre
     4.26.2, +77/−11, idéntico a 4.28.0); (c) es en la práctica migrar a SDK 58 (ningún parche de Expo 57 sube el
     pin); antes, Crashlytics; medir release en el AVD pide compilar con `-PreactNativeArchitectures=x86_64`.
  2. **`R9-135`, el arreglo de la rama N** (S146 §6). Medido en la 194f: la compra hecha como anónimo nuevo NO se une
     al `logIn` a un uid que RevenueCat ya conocía (los extras se apagan, también en frío) y «Restaurar mi ofrenda
     anterior» la recupera en menos de 1,5 s. Lo que toca decidir: una restauración silenciosa tras el `logIn`
     (dinero). D6 (`_scratch/S194f/d6-r135-diseno.md`) recomienda la opción B: un `restorePurchases()` silencioso
     dentro de `requestLogIn`, solo si el anónimo tenía extras, el SDK seguía en ese anónimo, el `logIn` no los trajo
     y la cuenta sigue en sesión; cierra además el cobro de OTRO nivel tras entrar (`R9-707`). La causa no es el
     panel: un `logIn` a un uid con alias anónimo no une (documentación de RevenueCat); no tocar el ajuste del panel.
  3. ⚠️ **Cinco citas que no calzan con su versión (contenido bíblico; aquí no se propone texto).** Las vio A9 sin el
     aparato, contra `assets/bible-seed.db` (`_scratch/S194f/a9-contenido.md`, «Resumen para el orquestador»);
     ninguna tiene entrada y son de la familia `R9-523`/`R9-539`:
     1. 1 Reyes, «Sobre este libro», `christ` (es): «mayor que Salomón» (Mt 12:42); RVR1960 dice «más que Salomón»
        (`src/constants/book-intros.ts:293`).
     2. Lamentaciones, `christ` (es): «nuevas cada mañana» (3:22-23); RVR1960 «Nuevas son cada mañana» (`:632`).
     3. Lucas, `christ` (en): «came to seek and to save the lost» (19:10); WEB «to seek and to save that which was
        lost» (`:1055`).
     4. Datos, las filacterias (Dt 6:8): es «como señal» (RVR1960 «como una señal»); en «as a sign» y «as frontlets»
        (WEB «for a sign» y «for frontlets») (`translations.ts:3236`, `:9938`).
     5. Los títulos de los Salmos 102 y 142 citados en «Orar la Escritura» (`translations.ts:3853`, `:3858`): de
        memoria, sin fuente en el repo (los títulos no están en la base); a confirmar con una RVR1960 impresa. **CONTESTADO
        (Victor, 2026-12-01, en la 200): «revisar con advisor y avanzar»**: sin comillas (`63fb2fd8`).
  4. ~~**Los reembolsos de las dos compras de prueba y la revocación del código canjeado en la 194f**~~ (hechos por
     Claude el 2026-12-01 en el panel de RevenueCat, a pedido de Victor): el `extras` del código canjeado a las
     16:16Z, revocado («Remove granted entitlement»); las dos compras sandbox de `ofrenda_2` (MXN 49, 16:24Z y
     16:36Z), reembolsadas. La cuenta de prueba queda sin extras, en sesión.

- **CONTESTADO POR DELEGACIÓN (Victor, 2026-11-30, al cerrar la 195: «Todo lo que espera de mí lo dejo a tu mejor
  consideración»).** Lo decidió el orquestador; cada punto lleva su porqué y Victor puede cambiarlo. Las siete
  preguntas de abajo quedan como registro de lo que se preguntaba; ninguna espera ya.
  - **El merge de `fix/s195-ola5` a `main` y el push: SÍ.** Mismo criterio con que Victor aprobó las olas 3 y 4:
    `npm run validate` verde, cada commit visto fallar, 14 revisores sin nada bloqueando, y lo que no se midió en
    aparato anotado en `PENDIENTES-EN-VIVO.md`. El push solo dispara el CI (`.github/workflows/ci.yml`): no publica
    nada.
  - **1, `R9-692`: no se toca ahora.** Es sync e identidad (regla 4 de la §7) y nada se pierde del teléfono. Queda
    abierta para una ola de sync con emulador, con este rumbo: B3 tiene que PREGUNTAR como los demás casos (nunca un
    `'skip'` mudo), y «Solo iniciar sesión» conserva su sentido (lo local queda local), diciéndolo en el diálogo.
  - **2, `R9-724`:** (a) se ACEPTA (un corte de milisegundos; se cura en el arranque siguiente con red; es el precio
    de no dar por bueno texto a medias). (b) se ARREGLA: un pack opcional a medias no puede tumbar la versión que está
    entera; se saltea ese pack y el lector abre con las demás; solo va a la pantalla de error si la versión a medias
    es la que se está leyendo.
  - **3, `R9-726` (contenido bíblico): se aplica la regla que Victor ya aprobó para `R9-677`, literal de la versión
    que la app trae.** La opción del quiz en inglés pasa a decir «In the name of the LORD of Armies», como la escena
    y como WEB (1 Samuel 17:45), medido contra `assets/bible-seed.db` antes de escribir. No se redacta nada: es la
    misma cadena de WEB. El español («En el nombre de Jehová de los ejércitos») ya es RVR1960 y no cambia.
  - **4, `R9-499`: cambiar SOLO el tipo de una petición cuenta como escrito** y pregunta antes de descartar, igual
    que su gemelo `R9-563` con la categoría.
  - **5, `R9-644`: `primaryDark` de Océano claro pasa a `#075985` (sky-800)**, midiendo el contraste de lo que lleve
    encima, para que los degradados `[primary, primaryDark]` vuelvan a tener dos tonos.
  - **6, `R9-503`: la etiqueta de Jonás con RV1909 se queda** con los números de esa edición. Es la referencia
    verdadera de ese texto; mostrar «Jonás 1:17» sobre un versículo que RV1909 numera 2:1 sería citar mal esa Biblia.
  - **7, `R9-715`: un `StatusBar` por pantalla, con UN componente compartido** (enfocado y según el tema de la app,
    como el de Inicio), en las 8 pantallas y sus estados de paso. No uno global: las cabeceras de degradado son
    oscuras y piden lo contrario (decisión de C2 que se mantiene).
  - **8, `R9-719`: queda P3**, como `R9-168` cuando solo salía por construcción. Se mide en el emulador (194f) si la
    relectura de foco puede llegar después de la carga; si puede, sube a P2. **No se midió en la 194f; va a la
    194g.** Por lectura (A1 de la 194f, `_scratch/S194f/a1-forzar.md` §2): el orden SÍ puede darse, en un solo camino
    (mover el pasaje con un guardado pendiente: la relectura espera ese guardado y la carga se le adelanta, por una
    lectura de AsyncStorage), y el arreglo de la 197 (`32e1aa20`) lo cubre. La entrada ya está cerrada: subirla a P2
    no mueve la cuenta.
  - Los arreglos de 2 (b), 3, 4, 5 y 7 son código: van en una ola chica (`_scratch/S196-PROMPT.md`), con jest y
    revisor; el 3, con revisor de contenido. **Hechos en la 196** (`detail/S196-ola5b.md`, rama `fix/s196-ola5b`).

- **De la ola 5 (sesión 195), lo que esperaba a Victor** (detalle: `detail/S195-ola5.md`):
  1. **`R9-692`, la lista de reintento del dueño tras un `'skip'`.** Medido (C9, 11 casos): con «Migrar», suben las
     12 filas; con «Solo iniciar sesión» (o el aviso de otra cuenta), 10 de 12 no suben nunca si no se editan, y la
     lista queda en disco sin leerse. Al dueño reconocido con su almacén no se le pisa nada; al dueño reconocido con el
     dueño del almacén desconocido, sí (D4). B3 (tras borrar otra cuenta en el mismo proceso, con la cuenta de lo local
     fallida) pasa sin pregunta ni aviso. ¿Se queda así (suben al editarse), o la lista del dueño sobrevive al
     `'skip'`? Lo segundo es código de sync.
  2. **`R9-724`, el cargador web sin red tras un corte** (revisor K, medido). (a) Un corte antes de la primera fila o
     tras la última: sin red, pantalla de error (antes, el lector con el texto entero). (b) Con WEB a medias y RVR1960
     entera: sin red, todo el lector va a error y RVR1960 tampoco abre (antes abría, con WEB mezclado). ¿Se queda así
     (nunca sobre texto a medias), o se prefiere abrir lo que está entero?
  3. ⚠️ **`R9-726`, la cita del quiz de David y Goliat (contenido bíblico).** La escena en inglés de `david-goliath-4`
     cita ahora «LORD of Armies» (WEB, la opción A aprobada); la respuesta correcta de `david-goliath-q2` sigue «In the
     name of the LORD of hosts». ¿Qué hacer con la respuesta? Aquí no se propone texto.
  4. **`R9-499`: ¿cambiar SOLO el tipo de una petición editada cuenta como escrito?** Hoy no: cierra sin preguntar (el
     diálogo habla de lo escrito). El gemelo `R9-563` sí cuenta el cambio de categoría.
  5. **`R9-644`: los degradados `[primary, primaryDark]` de Océano claro quedaron de un tono** (`primary` pasó a
     `#0369a1`, que ya era `primaryDark`; estudio, Inicio, colecciones). ¿`#075985` (sky-800) en `primaryDark`? (C6,
     por lectura.)
  6. ⚠️ **`R9-503`: con RV1909, la caja de Jonás de Niños muestra los números de esa edición** («Jonás 2:1» bajo el pez
     de `jonah-3`; «Jonás 2:2-3; 3:1-2» en `jonah-4`), la referencia verdadera de RV1909 (C11; el revisor G: decisión
     del dueño). ¿Se queda así?
  7. **`R9-715`, las pantallas claras sin `StatusBar`** (8 pantallas y unos 10 estados de paso, medido por el
     sondeador). ¿Un `StatusBar` por pantalla, o uno global?
  - **Lo que sigue:** el merge de `fix/s195-ola5` a `main` y el push, hechos en la misma 195 por la delegación de
    arriba (`R9-159` ya cerró con C12f y `npm run validate` pasó sobre `119e8924`); después, la ola chica de lo
    decidido (`_scratch/S196-PROMPT.md`) y la 194f (el resto del emulador, `_scratch/S194f-PROMPT.md`), en el orden
    que Victor prefiera. (Hechas: la 196, y la 194f EN PARTE el 2026-12-01; sigue la 194g, §4 ítem 8.)

- ~~**Del triaje de los P3 (sesión 194): UNA lista de 15 puntos** (`detail/S194-triaje-p3.md` §8, y el borrador de
  contenido en su §9).~~ **Contestada por Victor el 2026-11-29 y aplicada (§7, «Decidido en la 194»).** Con eso quedan
  contestadas, de la lista de la ola 4 de abajo, las viñetas de `R9-687` y `R9-688` y la del borrador de `R9-677`.
  Queda sin preguntar: la posible cita 12 de Niños (`good-samaritan-1` en inglés, literal de BSB y no de WEB).
- **De la ola 4 (sesión 193), lo que espera a Victor:**
  - **Las notas viejas sin versión (`R9-56`, carril 5, `_scratch/S193-sondas/c5-parcial.md` §7).** Quedan sin
    versión, y se pintan como hoy, cuando la cita no es letra por letra el texto de una versión instalada (un pack que
    el aparato no tiene, o un texto que cambió). **Pregunta 1:** ¿las dejamos así (se arreglan solas si se instala esa
    versión), o la app pregunta «¿en qué versión escribiste esta nota?»? **Pregunta 2:** una cita igual en dos
    versiones del mismo idioma («Jesus wept.», KJV y WEB) se guarda como la primera del catálogo: ¿vale, o preferís
    que quede sin versión?
  - **La cuenta borrada en otro teléfono y vuelta a crear con el mismo Google (`R9-268`, carril 1; revisor I):**
    entra sin pregunta ni aviso, el bulk push se salta, el flag queda en `skip` y no se le vuelve a preguntar. Falla
    cerrado, pero en silencio. ¿Se queda así?
  - **`R9-687` (I-3) y `R9-688` (I-4):** lo retenido puede subir a la cuenta de otro «Migrar»; y sube sin comparar
    relojes, lápidas incluidas (con el 2b, solo lo retenido más nuevo que la nube). P3 por probabilidad; por la
    letra, P2.
  - ~~**Cambiar la contraseña de la cuenta de prueba**~~ (hecho por Victor antes de la 194e).
  - ~~**El código canjeado en la 194e deja premium en la cuenta de prueba**~~ (`R9-651`): revocado el 2026-11-30 en el
    panel de RevenueCat, a pedido de Victor. La cuenta de prueba queda sin extras; ~~el reintento tras revocar, en la 194f~~ (medido en la
    194f: «Este código ya fue canjeado antes.», sin extras; el código sigue `DELIVERED`).
  - ⚠️ **Los textos nuevos de dinero, antes de publicar (carril 3 §5, `_scratch/S193-informes.md`):**
    `offering.purchaseSlowMessage`, `offering.purchaseLateSuccess` y `redeemCode.notConfirmedToast`, en es y en. Y la
    propuesta para «Pago pendiente… no hace falta volver a pagar», que no se tocó. El carril 11 suma: `notConfirmedToast`
    no dice que reintentar sirva, y ahora sirve.
  - ⚠️ ~~**El borrador de las 11 citas de Niños (`R9-677`, delegada 5):** antes y después, cada una RESTANDO; lo ve
    Victor antes del merge de su arreglo (ola 5).~~ Aprobado en la 194 y escrito en la ola 5 (`78bacac7`, la opción A);
    el revisor G: nada bloquea. Lo nuevo que abrió va arriba, en la ola 5 (`R9-726`).

- **De la 192e (emulador), lo que espera a Victor:** ~~tocar «Borrar» en el diálogo de Firebase que quedó abierto con
  `5e8f…`~~ **HECHO, medido en la 193d (2026-11-29):** `firebase apps:android:sha:list` da 4 huellas y `5e8f…` ya no
  está (quedan `399e8f7e…`, `422e9b37…`, la propia `76c3d16f…` y una SHA-256); en la 193d no se borró nada, solo se
  listó. (`R9-551`; la llave propia vive solo en `android/app/debug.keystore`, copia en `keystores/essb-debug.jks`: un
  `expo prebuild --clean` la pisa.) Sigue esperando (la contraseña de la cuenta de prueba, arriba en la ola 4): `adb shell pm
get-app-links` en una instalación de Play (`R9-550`) y `R9-136` (los dos sin medir en la 194f; `R9-136` va a la 194g). El pedido de prueba de `ofrenda_2` (29/11 02:56 UTC)
  ya se reembolsó, con el derecho quitado (2026-11-28, con el OK de Victor): la cuenta de prueba puede volver a comprar.
- **De la ola 3 (sesión 192), lo que espera a Victor:**
  - **`R9-412`, la salida de datos:** cuando lanza el inicio (un dato que tumba Home), el fallback no tiene salida útil.
    ¿Se agrega «borrar datos locales» al fallback? Por defecto no (en nativo no hay borrado local y sin cuenta lo local
    es la única copia). **Decidido el 2026-11-28 (delegación, §7): no; «Ir a Ajustes», arreglado en la 193
    (`6e87078c`).**
  - **«Licencias de terceros», la nota de alcance:** `scopeNote` es texto legal redactado por defecto; nombra solo el
    faltante de Android y calla las fuentes de iconos (`R9-555`). ¿Se aprueba o se cambia la frase?
  - **2 Timoteo en `book-intros` (K1, `R9-673`):** el español no cita «y la inmortalidad»; la propuesta es la RVR1960
    literal «quitó la muerte y sacó a luz la vida y la inmortalidad». Va junto con la propuesta del carril 21 para
    Judas y Malaquías (solo palabras de los versículos: entra en la ola 4 salvo que Victor diga otra cosa).
    **Decidido el 2026-11-28 (delegación, §7): la RVR1960 literal; arreglado en la 193 (`c7c65821`, y Judas y
    Malaquías en `547446d0`).**
  - **Las nueve preguntas de la guía de discusión en inglés (`R9-450`):** hoy existen solo en español; con la interfaz
    en inglés la guía sale con títulos en inglés y preguntas en español. Pide el texto (contenido). **Aprobadas por
    Victor el 2026-11-28; arreglado en la 193 (`2cd76bff`).**
  - ~~**¿Sigue P1 `R9-126`?** Tras la opción B queda abierto: la entrada en cola que sube antes del primer snapshot
    (también sin respaldo), el reloj del otro adelantado más de 30 s, un push en vuelo, las reglas, y restaurar sin
    sesión si el otro edita en el medio. **Recomendado: bajarlo a P2.** Lo que queda pide fallas de orden o de reloj
    y no es el camino común de restaurar; sus piezas nuevas ya tienen entradas P2 (`R9-663`, `R9-668`, `R9-669`).
    Con eso, P1 = 0.~~ **Aceptado por Victor el 2026-11-28: baja a P2.**
  - ~~**¿Sube `R9-198` a P2?** El carril 14 midió su divergencia (una edición en cola sube al arrancar antes del primer
    snapshot: la nube y este aparato con la vieja, el otro con la nueva). Por la regla 1 toca A(1); es la pieza (1) de
    lo que sigue abierto de `R9-126`. Subirlo también pediría revisar otros P3 que tocan A(1) y que el
    triaje 185 dejó en P3. **Recomendado: que viaje con `R9-126`** (si `R9-126` baja a P2, el arreglo de esa pieza va
    con él).~~ **Aceptado por Victor el 2026-11-28: viaja con `R9-126`.**
  - **Con él presente, en la sesión de emulador (S192e):** el SMS de la cuenta de prueba (`R9-135`); `R9-419` (los
    productos a «Donación», 5 min); `R9-551` (keystore de debug propio antes de borrar el `5e8f…`); la huella de
    `R9-550` (Play Console, Integridad); y confirmar en Play Console que nunca se vendió otro id de ofrenda que
    `ofrenda_1..3` (`R9-585`).
- **Lo que pide a Victor en persona (sesión 191):** estar presente cuando la sesión de emulador cree la cuenta de
  Google de prueba (`R9-135`: dicta nombre y fecha, da el número y el SMS, teclea la contraseña), y un
  `! npx vercel login` si la CLI no tiene sesión. El resto de lo de afuera va por la autorización durable (§7).
- **`R9-651`, celda 15 (dinero, sesión 191):** un código canjeado cuyo entitlement Victor revocó a mano en RevenueCat,
  ¿vuelve a dar premium a su cuenta si reintenta? Hoy sí (el «re-grant permanente» de `84c79ab9`); antes daba 409.
  **Recomendado: no.** Revocar es una decisión de Victor y el reintento la deshace. El arreglo: un campo «entregado»
  tras el grant, que además deja al script distinguir reservado de entregado. **Decidido el 2026-11-28 (delegación,
  §7): no vuelve a dar el grant; el arreglo, en los carriles 10 y 11 de la 193: en `main` y desplegado el 2026-11-29.**

- **El tope de cuota del piso de no asentados (`R9-39`, sesión 24):** mientras un conflicto siga
  sin resolver, cada enganche de esa colección vuelve a leer desde su piso. ¿Se le pone un tope,
  por ejemplo un aviso si un conflicto lleva N días pendiente? **Medido en la 25:** con 300 docs,
  en un año son 300 928 lecturas contra 3 647. Ojo: un aviso no cubre `R9-164`, un retenido sin
  conflicto visible.
- ~~**`R9-158`:** si no se puede leer el marcador del dueño del almacén, ¿se pregunta (fallar
  cerrado) o se sigue sin preguntar, como hoy? Desde la 25 está medido (suben las 12 notas), y va
  junto con su gemelo: `claimLocalStore` también se traga el fallo al ESCRIBIR el marcador.~~ **Decidido en la 189: fallar cerrado (§7).**
- ~~**`R9-59`:** ¿«device-local» debe significar también «visible para cualquiera que use el
  aparato»?~~ **Decidido el 2026-10-03:** la Mesa, por cuenta (ver la §7).
- **El diario de oración, ¿por cuenta o por aparato? (sesión 128, nota en `R9-59`):** hoy es del aparato
  («DEVICE-LOCAL»), y en un teléfono compartido la cuenta siguiente ve las peticiones de la anterior; la decisión
  de la Mesa no lo alcanza. Ninguna copy promete privacidad por cuenta. Y **la cita en inglés del recordatorio de
  oración (`R9-505`)**: ~~¿se cambia por WEB/KJV o se atribuye?~~ **Decidido en la 192 (delegación, §7): WEB literal; la redacción vieja era BSB.**
- **La severidad de `R9-511` (sesión 129):** el devocional largo se comparte recortado y «Compartir» borra el
  borrador: se pierde texto escrito. Va como P2 (como `R9-498` y `R9-473`); ¿se sube? Y **`R9-522`**: ¿la línea de
  tiempo debe recordar el récord de racha de devoción más allá de los 400 días de retención del registro? **Decidido en la 192 (delegación, §7): sí, arreglado (`d51345cf`).**
- **Tres de la sesión 135:** la severidad de **`R9-547`** (va P3 porque la cadena entre cuentas es muy improbable;
  el daño, si ocurre, es de privacidad: la nota de una cuenta en la nube de otra); la **retención de
  `users/{uid}/conflicts`** (sin TTL ni limpieza, con tres copias del texto del usuario por registro: `R9-544`, sin
  síntoma en la app); y los **dos dudosos de `book-intros`** (Judas v.24 «Aquel poderoso para guardaros…: Cristo»,
  cuando el v.25 dice «al único y sabio Dios»; Malaquías 4:5 «Juan el Bautista», cuando el versículo dice «Elías»:
  anotados en `R9-539`, sin severizar). **Decididos en la 192 (delegación, §7):** `R9-547` arreglado; los dos dudosos entran en la ola 4 con la propuesta del carril 21 (solo palabras de los versículos).
- **Una de la sesión 136:** la severidad de **`R9-551`** (va P3 porque la cadena es muy improbable: una app falsa
  con el paquete de la app, firmada con el keystore de debug PÚBLICO de la plantilla e instalada por fuera de Play,
  que no convive con la real; el daño, si ocurre, es de privacidad: la sesión de Firebase del usuario, con sus notas
  y su diario de oración). Y, ligado: si el desarrollo sigue usando ese keystore para el inicio de sesión en el
  emulador, o se crea uno propio (la propuesta de `R9-551`). **Decidido en la 192 (delegación, §7): uno propio, en la sesión de emulador con Victor.**
- **`R9-268` (sesión 53):** a una cuenta que ya hizo su bulk push en este teléfono se le pregunta
  «¿Migrar?», y «Migrar» no sube nada. ¿No se le pregunta (y se le dice que los datos locales no se
  migran), o se migra solo lo que falta en su nube? Repetir el push entero no es una opción
  (`R9-126`). **Decidido en la 192 (delegación, §7): no se le pregunta; se le dice que los datos locales no se suman (ola 4).**
- ~~**La severidad de `R9-269` (sesión 54):** ¿P1, o P0 por ser pérdida de datos?~~ **Decidido
  P1** por el orquestador con la delegación de Victor («como mejor convenga», 2026-10-03): hace
  falta el mismo pasaje en las dos Mesas. Se arregla primero en la 55.
- **El anzuelo de inicio de sesión** promete sincronizar "tus datos" cuando la racha, el
  progreso y los logros no viajan. ¿Se califica el copy?
- **Tres que dejó a la vista la conciliación (sesión 142); las tandas de la §4 no las deciden** (la cuarta,
  `R9-119`, de quién es el premium, y los textos de dinero de la 144 ya están decididos: §7):
  - **`R9-24`, borrar lo que hay en el aparato:** no existe ninguna acción que borre el contenido local. La tanda
    V4 corrige el texto del diálogo de «Eliminar cuenta»; ¿se agrega además esa acción?
  - ~~**`R9-118`, Codecov:** el step sale verde sin haber recibido nada nunca. ¿Se le da un token (un secreto) o se
    quita el step? Recomendación de Claude: quitarlo; un verde que no mide confunde.~~ **Decidido en la 189: quitarlo (§7).**
  - **`R9-136`, la cuota compartida de Firestore:** la entrada lo llama bloqueante antes del lanzamiento. Las
    mitigaciones (App Check, y un tope y la lista de colecciones en las reglas) tocan la consola de Firebase.
    **La 189 aprobó la dirección (§7);** desde el 2026-11-27, los pasos van por la autorización durable (§7, punto 3).

## 9. Abierto, sin relación con la revisión

**Requisitos de Google Play con plazo 2027-02-15** (correo del 2026-12-09, reenviado por Victor en la 214): las
apps con más de 10 MB de DEX necesitan 25 % de cobertura de R8 (el último bundle, `app-release.aab` del 2026-09-02,
tiene unos 63 MB de DEX y R8 apagado: `android.enableMinifyInReleaseBuilds` sin poner, `build.gradle:69`), y la
memoria (RSS anónima + swap y bitmaps) bajo el P90 de Android vitals. **Encargo de Victor:** los dos los hace el
principal con Fable de asesor; un agente Fable solo si es muy necesario. Encender R8 con `expo-build-properties`,
las reglas que falten (RevenueCat, Firebase, Reanimated, SQLite), build release y recorrido en el AVD. Los sellos de
gobierno (la otra novedad del correo) no aplican.

De `essb-master-backlog` — **no** son hallazgos de esta revisión, no los registres como
tales: lanzamiento público en Play Store (Track 2, bloqueado por la puerta de Google de 12
testers × 14 días; Victor dijo "hablémoslo" y **sigue sin empezar**) · licencia NLT/Tyndale
sin respuesta · registro de marca IMPI · mapa geográfico real para "Rutas bíblicas"
(diferido a propósito). **Ya NO está abierto el merge de `chore/release-3.2.62`:** se
mergeó en `19fee16` y la rama se borró — `main` lleva `3.2.62` / `versionCode 74`
(verificado contra `git log` el 2026-09-14). Si alguna memoria dice lo contrario, miente.
