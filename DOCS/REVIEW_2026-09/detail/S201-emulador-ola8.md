# Sesión 201: el emulador tras la ola 7 y la ola 8 (lo que Victor contestó, `R9-764`, 3B de `R9-135`, los P3 de la 200)

Rama `fix/s201-ola8` desde `main` = `097a2e52` (2026-12-02). Opus 5.5 principal (`high`). Victor contestó en el chat
cuatro preguntas (§3): el contenido de la 200, 3B de `R9-135`, Crashlytics y «Más agentes» (los carriles de sync y de
dinero). Dos agentes de emulador (emu y emu2, `emulator-5556`) y los N arranques de `R9-764` (`emulator-5554`, el
orquestador). Cinco carriles de arreglo (notificaciones, lector y audio, contenido, dinero y sync; siete autores: dN2,
dN3, dL2, dC5, dC6, dD2 y dS2) con `isolation: "worktree"` y un revisor por carril, con rondas de corrección hasta que
el revisor no bloqueó.

**Resultado:** **P1 + P2 = 3** (`R9-126`, `R9-135`, `R9-136`); 26 abiertos de 794. Cierran 8 abiertos: `R9-779`, `R9-780`, `R9-782`, `R9-783`,
`R9-785`, `R9-684`, `R9-709` (arreglados) y `R9-784` (aceptado por Victor). 8 hallazgos nuevos: 5 P3 arreglados en la
sesión (`R9-787`..`R9-791`) y 3 P3 abiertos (`R9-792`..`R9-794`). `R9-135`: la compuerta 3B PASÓ en el AVD; sigue
abierta por las piezas P1 y P2 de la 146 (§5). `R9-707` y `R9-781` no entraron (§4). `R9-764`: lo escribe el
orquestador (§2.4). «Arreglado» es «en el código, con su prueba vista fallar»; lo medido en el aparato es lo de la §2.
Nada mergeado a `main`: el merge y el push, con el OK de Victor.

## 0. Cómo se corrió

- Reglas: `_scratch/S201-agente-reglas.md` y `S201-revisor-reglas.md` (base `097a2e52`); bucle de copia
  `S201-copia.sh.txt` → `_scratch/S201-sondas/`; los informes resumidos, en orden, en `_scratch/S201-informes.md`; los
  enteros, en `_scratch/S201-sondas/*-parcial.md` (dN2, dN3, dL2, dC5, dC6, dD2, dS2, revN2, revL2, revC5, revD2b,
  revS2, emu, emu2). `R9-764`: `_scratch/S201-764/` (builds, `resumen.txt` por corrida, `crashlytics.md`).
- Integración: `merge --no-ff` de a uno en `fix/s201-ola8`, en este orden: notificaciones (`b7baa60c`), lector y audio
  (`6c9ed6fa`), contenido (`f7fadf8c`), dinero (`3705ed8b`) y sync (`f6f52653`).
- Bloquearon con regresión medida y se corrigió antes del merge: revD2b (`daa722b4`, la fila E2: ana, beto y ana con
  ana cobrada sin activar daba `error`, montos y un toque cobraba; la base, aviso y 0 cobros) → `4ed3829d`; revS2,
  primera pasada (`73f286a2`: el aviso asentaba por id y perdía el R3 del otro) → `f8f583c7`; revS2, segunda pasada
  (`248bc6ef`: el motor avisado pisaba el retenido del nuevo en disco) → `b329af08`.
- Worktrees extra que crearon los revisores a mano (quitar al cerrar): `.claude/worktrees/agent-revC5-pasada2`,
  `.claude/worktrees/agent-revD2b-pasada2` y `.claude/worktrees/agent-revS2-pasada2`.
- Metro (emu2): colgado a las 17:44-17:51Z durante el bucle de fríos de `emulator-5554`; emu2 lo mató a las 17:51:55Z
  y quedó el que relanzó el orquestador. La compra de 3B fue después, con ese Metro.

## 1. Lo que entró en `fix/s201-ola8`

| carril         | ids                                                       | commits                                                                                                                      | revisor                                                  |
| -------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| dN2            | `R9-779` (solo prueba)                                    | `985d95b8`; merge `b7baa60c`                                                                                                 | revN2: nada bloquea                                      |
| dN3 (3 rondas) | `R9-787`, `R9-788`                                        | `10247f1c`; `ab64ce87`, `ed10a780`; `49ddda5e`; merge `b7baa60c`                                                             | revN2 (dos pasadas): nada bloquea                        |
| dL2 (2 rondas) | `R9-783`, `R9-785`                                        | `06561dd4`, `614e195a`, `e57d6a69`; `a0c491cd`; merge `6c9ed6fa`                                                             | revL2: nada bloquea; su hueco M4, en `a0c491cd`          |
| dC5            | los 9 puntos de Victor (§3)                               | `4e58dc38`, `b27536e9`, `6cb3f946`, `614f80ad`, `ab8870f0`; merge `f7fadf8c`                                                 | revC5: nada bloquea (21 de 21 mutaciones caen)           |
| dC6 (2 rondas) | `R9-789`                                                  | `51217d51`; `2f18f212`; merge `f7fadf8c`                                                                                     | revC5, segunda pasada: nada bloquea (16 de 17)           |
| dD2 (2 rondas) | `R9-684`, `R9-709`; `R9-707` no entra                     | `daa722b4`, `dff391ac`; `4ed3829d`, `607666bd`; merge `3705ed8b`                                                             | revD2b: bloqueó `daa722b4`; segunda pasada, nada bloquea |
| dS2 (3 rondas) | `R9-780`, `R9-782`, `R9-790`, `R9-791`; `R9-781` no entra | `2199bd19`, `0fa5769b`, `73f286a2`, `2bbaab08`; `f8f583c7`, `8dba41ca`, `248bc6ef`; `b329af08`, `d3168e92`; merge `f6f52653` | revS2: bloqueó dos veces; tercera pasada, nada bloquea   |

Por carril (las tablas enteras, en cada `*-parcial.md`):

- **dN2 (`R9-779`):** 24 casos; con M2 caen 18 de 24, y las 7 suites que ya había quedan verdes (174 de 174). La
  parte 2 (el ON y el OFF solapados), medida: viva desde código, cortada por la pantalla salvo el caso B (ON y OFF
  dentro de un mismo `act`), que va a PENDIENTES. Vio `R9-787`.
- **dN3 (`R9-787`, `R9-788`):** el ON que falla cancela su tipo dentro de su tarea; `refresh*` con OFF relee la clave
  cruda en la cola y cancela si no es `'true'`. Ronda 2 (revN2): la prueba del 2.º ON drena la cola y `R9-788` (la
  lectura caída dentro de la cola ya no borra la ventana de alguien en ON). Ronda 3: la guarda `!prefs.enabled`, con
  caso (mutación R6). Las 9 suites de notificaciones: 246 de 246.
- **dL2 (`R9-783`, `R9-785`):** el capítulo entero por conteo exacto en su versión; el anuncio del marcador con el
  versículo al que va la voz; el caso de libro de la guarda de `R9-786`. revL2 midió el productor real (réplica SQL,
  2378 capítulos, 0 «no entero»). Las 30 suites del lector: 203 verdes.
- **dC5 (los 9 puntos):** solo `translations.ts` y `citasLiteralesS193.test.ts`. Cada commit con `git apply -R` y la
  prueba en rojo (4, 7, 4, 1 y 7 rojas). revC5: las 64 líneas cambiadas caen en los 9 puntos; fuera de las comillas
  nada cambió; 22 suites, 346 verdes.
- **dC6 (`R9-789`):** Sal 119:105 en 4 lugares y, del barrido, 2 Ti 3:16 en, 2 Co 13:14 en, Mt 4:4, Jn 8:31 y He
  4:16 (ronda 2, con `prayerReminderCopy.ts` concedido). La guarda nueva: 11 citas por idioma, sin excepciones.
- **dD2 (`R9-684`, `R9-709`):** los tres seguían vivos en `097a2e52` tras la opción B (medido). `R9-684`, con la
  guarda de revD2b (`lastKnownUnlocked === true`); `R9-709`, la espera de `settleSessionLink` antes de la segunda
  pregunta. revD2b, segunda pasada: E y E2 vuelven a la base; 0 cobros en los tres caminos de la hoja. 14 suites de
  offering: 543 de 543.
- **dS2 (`R9-780`, `R9-782`, `R9-790`, `R9-791`):** 111 suites del área, 1888 verdes al final. revS2: sondas A a G.

**Hallazgos nuevos** (cada uno con su entrada en `BUGS.md`):

- Arreglados en la sesión (P3): `R9-787` (dN2: un ON que falla a mitad deja avisos con el interruptor en OFF),
  `R9-788` (revN2 #2: la lectura caída dentro de la cola del refresh), `R9-789` (revC5: Sal 119:105 y los versículos
  fijos de la interfaz no literales), `R9-790` (revS2 #2: la dirección inversa de `R9-782`) y `R9-791` (revS2,
  segunda pasada, P2: el `resolveConflict` del motor viejo pisa el retenido del nuevo).
- Abiertos (P3): `R9-792` (revD2b: lo que deja la regla de `R9-684`, las filas C y D; dinero, decide Victor),
  `R9-793` (revS2: la mutación m8b de `R9-782`, sin caso) y `R9-794` (emu2: la letra roja se pierde con el karaoke
  activo; puede ser de diseño).

**Vistos y no arreglados, sin entrada** (a `detail/PENDIENTES-EN-VIVO.md`, «De la sesión 201»): por lectura, el
conteo de `R9-783` que falla no se reintenta (dL2); el ON repetido que falla queda en ON con 0 avisos (dN3; la
pantalla no ofrece el camino, dN2); si falla el guardado después de programar, la ventana queda hasta el próximo
refresh (dN3); `restoreAfterLogIn` sin el chequeo de `R9-684` (dD2; revD2b lo midió igual que la base); el JSDoc de
`extrasAnswers` justifica contar antes del dedupe con el listener (revD2b, menor); `FALLBACK_VERSE` del widget,
literal y sin guarda (dC6); el «…» de un carácter dentro de citas fuera de los planes (dC5: `prophecies.finishedBody`
es, Niños es y en, el quiz es y en; en Niños es la convención que fija su prueba). Las dos citas dudosas de dC6, en el
§5.

## 2. Lo medido en el emulador

### 2.1 emu (`emulator-5556`, APK debug vc74 de `main` `097a2e52`, Metro del principal; horas UTC)

| qué                                              | hora                | veredicto     | lo medido                                                                                                                                                                                   |
| ------------------------------------------------ | ------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R9-690`, control sin sembrar                    | 16:49:44            | —             | «Creating database tables» → «Database initialized»: 0,572 s                                                                                                                                |
| `R9-690`, sembrado 1.º                           | 16:50:57            | PASA          | 7,937 s; «2000 left unknown»; 2000 filas en `note_version_misses`                                                                                                                           |
| `R9-690`, sembrado 2.º y 3.º                     | 16:51:48 y 16:52:27 | PASA          | 0,752 s y 0,708 s (+0,1-0,2 s sobre el control del mismo rato; el otro emulador corría su bucle de fríos); no consultan ninguna                                                             |
| `R9-690`, limpio                                 | 16:53:23            | PASA          | 0,490 s; `note_version_misses` en 0 (las marcas huérfanas se borran solas); `@sync_queue_v1 = []`                                                                                           |
| `R9-772`, ida y vuelta sonando                   | 17:04:05            | PASA          | RVR1960 16:25 → WEB: «speak Romans 14:24»; 14:24 → RVR1960: «speak Romanos 16:25». Extra: 16:26 ↔ 14:25                                                                                     |
| `R9-772`, en pausa                               | 17:03:47            | PASA          | WEB 14:24 en pausa → RVR1960: re-sync a 16:25, `wasPlaying false`                                                                                                                           |
| `R9-772`, frío con WEB                           | 17:13:17            | PASA          | «Restoring audio player on cold start {verses:26, index:23}» → mini reproductor «Romanos 14:24 · 24/26». La restauración en frío es solo premium (se encendió el interruptor de desarrollo) |
| `R9-775`, dos toques a 0,6 s de abrir el modal   | 17:17:25            | PASA          | una sola pantalla «Crear un devocional»; un «Atrás» vuelve a Ajustes. A 0,3 s el modal todavía no acepta toques                                                                             |
| `R9-775`, reabrir y un toque                     | 17:21:49            | PASA          | navega                                                                                                                                                                                      |
| `R9-753`, el portapapeles                        | 17:23-17:26         | PASA          | «Copiar» Juan 3:16 (WEB) → toast; pegado en Buscar: «… but have eternal life." — John 3:16 (WEB)»                                                                                           |
| `R9-771`, `R9-773`                               | —                   | NO MEDIDO     | `R9-771` pedía un favorito en la cuenta de prueba; `R9-773`, Sepia con candado (los extras no estaban)                                                                                      |
| `R9-770`, `R9-778`, `R9-774`, `R9-777`, `R9-765` | —                   | NO MEDIDO     | presupuesto de llamadas agotado                                                                                                                                                             |
| SIGSEGV `MountingCoordinator::pullTransaction`   | 16:48-17:32         | 0 de 11 fríos | buffer crash: solo un aborto de Bluetooth del sistema (16:45:54)                                                                                                                            |

Observaciones de emu (a PENDIENTES): ~1 s tras un re-sync sonando, el botón del mini reproductor dice «Reproducir
audio» y un toque reinicia el mismo versículo (17:04:44, una vez); «Atrás» desde Ajustes a veces vuelve al lector y a
veces a la Biblioteca; en debug, la barra de LogBox (WARN de `ExpoSpeech.getVoices`) tapa la barra de pestañas.

### 2.2 emu2 (`emulator-5556`, APK debug 3.2.62 de `main` `097a2e52`, Metro del principal; horas UTC)

| qué                                                  | hora                         | veredicto    | lo medido                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------- | ---------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `R9-135` 3B, el anónimo nuevo                        | 17:53:01                     | —            | `.new` = `$RCAnonymousID:ee84db86639c4de8bb40385b9459d923`, sin extras; la hoja con MX$17 / MX$49 / MX$119                                                                                                                                                                                       |
| `R9-135` 3B, la compra                               | 17:55:19                     | —            | `ofrenda_1`, MXN 17, `is_sandbox: true`, pedido `GPA.3330-3671-0644-33797`; «Gracias por sembrar en esta obra» a las 17:55:55                                                                                                                                                                    |
| `R9-135` 3B, entrar con Google                       | 17:56:58-17:57:18            | PASA         | sin diálogo; logcat 17:57:18.527 el WARN de `restorePurchases`, 17:57:18.600 `Purchase history retrieved productIds: [ofrenda_1]`, sin tocar «Restaurar»                                                                                                                                         |
| `R9-135` 3B, las tres lecturas                       | 17:57:37, 17:58:06, 17:58:24 | PASA         | extras sin vencimiento tras entrar, tras HOME y en frío (`request_date` 17:58:34Z, del servidor); en el frío, 0 líneas de restore                                                                                                                                                                |
| `R9-773`, apilada, fila leída                        | 18:00-18:03                  | PASA         | sigla «WEB» `#6B4420` sobre `#EFE0C0`: 6,508:1; texto acompañante `#6E5A3E`: 5,037:1 (antes del arreglo, `primary` sobre ese fondo: 4,4979:1)                                                                                                                                                    |
| `R9-773`, columnas, fila leída                       | 18:00-18:03                  | PASA         | sigla 6,508:1; acompañante 8,264:1. «El enlace»: no hubo una referencia enlazada a la vista: NO MEDIDO                                                                                                                                                                                           |
| `R9-771`, la lista sigue al cambiar de versión       | 18:13:12                     | PASA         | lista [Juan 3:16, Juan 3:17, Romanos 8:28] de Favoritos (dos agregados con autorización y borrados al final), sonando Romanos 8:28; el botón de intercambio del lector → sigue «Romanos 8:28 · 3/3», 0 «Re-syncing». Control: el mismo botón con la cola de capítulo SÍ re-sincroniza (18:26:25) |
| `R9-771`, la fila marcada es la que suena            | 18:07:54, 18:11:15           | PASA         | sonando 3:17, el altavoz y el karaoke en 3:17, no en 3:16 (la del enlace)                                                                                                                                                                                                                        |
| `R9-771`, ninguna fila sonando Romanos; el inmersivo | 18:11-18:13                  | NO MEDIDO    | la UI va ~1 s atrás; el inmersivo pudo abrir con el primer toque (3:17) o con el segundo (ya sonando Romanos): no se distingue                                                                                                                                                                   |
| `R9-772`, el salto a un marcador en 16:25 con WEB    | 18:17:19                     | PASA         | «Bookmark jump {chapter:16, verse:25}» → «Loading new chapter… Romans 14:1» → «speak Romans 14:24»                                                                                                                                                                                               |
| `R9-772`, «Continuar escuchando»                     | 18:16:03                     | NO MEDIDO    | la tarjeta dice «Romans 14:24 · 24/26»; el toque reanudó la cola que el frío ya había cargado: no distingue del frío; el aviso no se vio                                                                                                                                                         |
| `R9-679`, `R9-680`, `R9-686`                         | —                            | NO MEDIDO    | piden otra compra que tarde, dos cuentas de Google en el AVD, o un log nativo en `RNPurchasesModule` (código)                                                                                                                                                                                    |
| SIGSEGV `pullTransaction`                            | 17:53-18:21                  | 0 de 4 fríos | buffer crash vacío al final                                                                                                                                                                                                                                                                      |

Observaciones de emu2: el karaoke activo pinta la fila sin letra roja (medido con píxeles: `R9-794`); el inmersivo no
sigue a la voz (abierto en 3:16, siguió en 3:16 sonando 3:17) y «Atrás» no lo cierra al primer toque (a PENDIENTES:
el aparato iba lento). El interruptor «Extras desbloqueados (solo desarrollo)» es `value={isPremium}`: muestra el
estado real (por eso emu lo vio «apagarse solo»).

**El reembolso de 3B** (el orquestador, en Chrome, con el OK de Victor): `GPA.3330-3671-0644-33797`, 100 %, MXN
17.00, «Quitar el derecho de acceso» marcado, 18:30:03Z → «Reembolsado / This order was refunded».

**`R9-753`, el APK** (sonda del carril de docs, `unzip -p` de los `classes*.dex`): en `app-release-despues.apk` y
`app-debug-despues.apk` (`_scratch/S201-764/`) no hay ninguna clase `com/reactnativecommunity/slider` ni
`com/reactnativecommunity/clipboard`; están `com/reactnativecommunity/asyncstorage` y `netinfo` (control: los módulos
de la comunidad conservan su nombre también en release) y `expo/modules/clipboard`. PASA. Los recursos
`m3_slider_*` del APK son de Material, no del módulo.

### 2.3 Crashlytics (solo lectura, con el OK de Victor; `_scratch/S201-764/crashlytics.md`)

Últimos 30 días (3 nov – 2 dic): 4 eventos, 2 usuarios, en 2 problemas abiertos. El SIGSEGV (`efa47ac9…`): 3
eventos, 2 usuarios, 3.2.61 (73) ×2 y 3.2.62 (74) ×1, todos Google con Android 16; el último, en un emulador
(`Sdk_gphone64_x86_64`), el 1 de diciembre. «trying to execute non-executable memory»; la pila no tiene símbolos
(`libreactnative.so` / `libhermesvm.so`, sin BuildId), así que no se lee `pullTransaction`, pero es la firma del
arranque de `R9-764` en el AVD. Ningún evento de un aparato real. El otro problema (okhttp `SocketTimeoutException` a
`10.0.2.2:8081`) es Metro en debug, no la app. Conclusión (`crashlytics.md`): Crashlytics no muestra el SIGSEGV en
aparatos reales, así que no lo sube a P1.

### 2.4 `R9-764`

**Sesión 201, los N arranques en frío (MEDIDO): ⬇️ a P3 por la regla de Victor («baja a P3 si release da 0»); la
entrada sigue ABIERTA: el crash no se reprodujo, así que el antes y el después no discriminan.** Builds x86_64 del
mismo árbol (`097a2e52`): «antes» = el parche revertido en `node_modules` (desvío: no es un build de `388b0abe`; así
solo cambia el parche), «después» = con el parche; `.cxx` y `build` de screens borrados; `librnscreens.so` distinto
entre los dos y solo el de después trae `clearListener` (el parche compilado). Conteo de `pullTransaction` en
`logcat -b crash`: **sin el parche, 0 en 370** (release 200 en un clon de solo lectura de `Pixel_9_Pro`; debug 100
con el JS cargado verificado en 95; debug 30 en `Pixel_9_Pro_Prueba`, el AVD de la 194f, JS en 30; y un control con el APK debug VIEJO que tenía ese AVD, sin el parche como el de la 194f, `app-debug-prueba-viejo.apk`: 0 en 40, JS en 40); **con el parche,
0 en ~300** (release ~185 válidos de 200, debug 100 con JS en 96, y 15 de los agentes de emulador). Una primera
tanda de debug sin el parche (0 en 100) no cuenta: Metro se colgó a mitad. Los otros cierres vistos son del sistema
del emulador (Bluetooth, `DeadSystemException`), no de la app. Crashlytics (OK de Victor, solo lectura): 3 eventos
del SIGSEGV en 30 días, todos de emulador, ninguno de un aparato real. Lo que falta para cerrarla: un control
positivo (reproducir el crash sin el parche) o un build de diagnóstico con el log de `NativeProxy` (a5, punto 5).
Salidas: `_scratch/S201-764/`. Detalle: `detail/S201-emulador-ola8.md` §2.4.

**El desvío del build «antes».** El mensaje de la sesión pedía el «antes» de un build de `388b0abe`. No salió de ahí:
es `main` con el parche revertido en `node_modules` (`_scratch/S201-764/build.sh.txt`: `git apply -R
patches/react-native-screens+4.26.2.patch`, borrar `.cxx` y `build` de `react-native-screens/android`, `assembleDebug`
y `assembleRelease` con `-PreactNativeArchitectures=x86_64`, y volver a aplicar el parche). Porqué: así entre el
«antes» y el «después» solo cambia el parche. `librnscreens.so` (sha256): antes, debug `90db8dfe…` y release
`1f8c222d…`; después, debug `b7a70648…` y release `f10a28a1…`.

## 3. Lo que Victor decidió hoy (2026-12-02, cuatro respuestas en el chat)

1. **Contenido: «todas las recomendadas».** Los 9 puntos que aplicó dC5 (sus mensajes de commit los numeran): (1)
   Josué 1:9 de Luz diaria (en), entre comillas y literal WEB; (2) las mayúsculas del verso poético de RVR1960 se
   copian dentro de la cita (5 citas, es); (3) «Él sana» con tilde (Sal 147:3); (4) `psalms-103-2` (es) por resta;
   (5) «only born Son» en `gods-costly-gift` (en); (6) los 40 títulos de parábolas y milagros, e «I Am», sin
   comillas; (7) He 12:2 sin repetir su rótulo; (8) la oración de Luz diaria wisdom[4], sin comillas; (9) los
   recortes, «...». Los «dejar»: `R9-784` F-1 y F-2 (aceptado). El resto de la lista del §5 de la 200 que no está en
   los 9 («santo», Daniel y Lamentaciones, `hos-13-14`, `james-1-2`, `1peter-3-15`, isa-40-3, `galatians-6-9`): DEJAR, por decisión de Victor en el chat (2026-12-02, «Todas las recomendadas»): hos-13-14 (ninguna salida literal encaja), james-1-2 («various temptations», el literal WEB), 1peter-3-15, isa-40-3 (la asimetría es/en), «santo» (Gn 2:3), Daniel «es el título», Lamentaciones en frase propia y galatians-6-9 (es) como quedó en la 200.
2. **3B de `R9-135`: sí**, con una compra de prueba; el reembolso lo hace el orquestador por Chrome (hecho, §2.2).
3. **Crashlytics, solo lectura: sí** (hecho, §2.3).
4. **«Más agentes»: sync (`R9-780`, `R9-781`, `R9-782`) y dinero (`R9-684`, `R9-707`, `R9-709`).** Es la
   autorización escrita de esos dos carriles: el dinero es «nunca por defecto» (§7) y el trabajo nuevo de sync pide
   preguntar (§7, «Sync en la ola 6»). revD2b lo pidió por escrito (su regla 4).

## 4. Decidido por delegación en esta sesión (reversible)

Del orquestador sobre el informe de su revisor, salvo donde dice «carril de docs».

- **`R9-781`: la opción 0 POR AHORA** (delegación de diseño de sync), atada a un dato que falta: nadie midió en el
  aparato que dos motores estén montados a la vez (la línea de `R9-761` con `font_scale` en PENDIENTES). Porqué: R
  cuesta 60-100 líneas y dos reglas nuevas (orden por `updatedAt` y propiedad de la cola); F está cerrada por
  `R9-761`; b1 cambia la regla de `R9-761` y b2 trae dos escritores de la cola. Si la medida muestra los dos motores
  montados, se elige entre R y b1. Las opciones con su costo, en la entrada.
- **`R9-707` no entra.** La regla candidata («esa compra da `error`») solo corre el cobro un toque (el toque 2 cobra
  a quien pagó). La variante `alreadyOwned` es una regla nueva: a Victor (§5). Sigue como la dejó Victor el
  2026-11-29.
- **`R9-779`, la parte 2:** nada mientras no tenga camino (lo decidido en la 200); dN2 lo midió: el caso B a
  PENDIENTES.
- **Las decisiones menores de los autores que su revisor aceptó:**
  - dN3: la limpieza va dentro de la tarea del ON, con `cancelNotificationsByType` (encolar desde la tarea se
    colgaría); la pieza 2 relee la clave cruda dentro de la cola (con la lectura de afuera, un ON en vuelo perdía su
    ventana; con el getter, una lectura caída borraba la de alguien en ON); `schedule*Now` sin tocar. `R9-788`: una
    lectura cruda más en vez de cambiar los getters (los usa la pantalla).
  - dL2: el conteo exacto y no numérico (BSB Mr 9); se lee al encolar, con clave; sin conteo, la lista queda lista;
    el anuncio, «libro cap:vers», sin claves nuevas.
  - dC5: `psalms-103-2` sin pronombre (el texto exacto del punto 4; alternativa de una línea: «... Él es quien
    perdona…»); «I Am» sin comillas solo en inglés («Yo soy» es literal RVR); wisdom[4] (es) pierde el punto tras
    «?»; «Tú fundaste» conserva la mayúscula de apertura; en los recortes cae la coma («Noé... preparó»); la
    tolerancia de «Él» es estrecha (`literalEl`: palabra entera, solo es, una dirección, lista fija). El mensaje de
    `b27536e9` dice «cuatro de las cinco»: inexacto; las cinco venían en minúscula desde antes de la 200.
  - dC6: Mt 4:4 conserva la referencia a Mateo y copia su literal (§5); «God’s» con el apóstrofo curvo de la base; la
    coma de la base en `loadingVerse` (en).
  - dD2: el descarte de `R9-684` sigue el precedente de `R9-666` (`error`); solo en la dirección «sin extras»; cuenta
    por orden de entrega (se equivoca hacia conservar: `R9-792`). `R9-709`: una señal propia que nunca aborta, e
    ignora el booleano de `settleSessionLink`.
  - dS2: `R9-780` mira cualquier reloj confirmado del doc (cubre mi lápida); `R9-782` asienta solo la misma versión
    (el costo de la sonda E, aceptado); `R9-790` con `mountedEngines`; `R9-791`, la misma guarda que `b329af08`.
- **Carril de docs:** las filas C y D de revD2b van en una sola entrada (`R9-792`, la misma regla); las dos citas
  dudosas de dC6 no se numeran: son defecto solo con la regla extendida de dC6, que va a Victor (§5), como la 200 hizo
  con los #2 a #5 de revLV; lo «por lectura» y lo visto una vez, a PENDIENTES. `R9-753` del APK lo midió el carril de
  docs (§2.2), no emu.

## 5. Para Victor (una lista)

1. **Merge a `main` y push** de `fix/s201-ola8` (con este commit de docs), y después el CI.
2. **`R9-135`: las piezas P1 y P2 de la 146 NO quedan superadas por la opción B.** Recomendación: una rama aparte con
   P1 y P2 sobre B, si Victor quiere que entren; con B ya no le quitan los extras a quien pagó con el supuesto N
   (salvo un hueco, abajo). Es decisión suya (dinero): P1 y P2 cambian de quién es el premium en cada arranque (D6
   §4.3). Por fila de la matriz de `detail/S146-arreglos-premium.md` §6, leído en el código de `f6f52653` y en las
   pruebas de la 199:
   - **5b y 5c** (cuenta en sesión, la compra bajo el id anónimo, arranque en frío): HOY dan extras porque en frío no
     se llama a `logIn` (lo fijan «sin nada pendiente, la cuenta que llego antes de initialize() NO se enlaza» y su
     hermana, `__tests__/offeringService.test.ts:1310` y `:1338`): el SDK se queda en el anónimo, que tiene la
     compra. B no cambia esas filas: no corre ningún `logIn`. Lo que B cambia es la columna N SI entra P1. P1 llamaría
     a `logIn` al terminar `initialize()`, donde hoy corre `retryPendingLink`, después de la primera lectura; esa
     lectura deja `lastKnownUnlocked` en `true`, se cumplen las cuatro condiciones y el restore silencioso devuelve
     los extras (D6 §2: «los heredan sin código extra»). **El hueco:** si esa primera lectura falla (sin red y sin
     caché, `R9-594`) y el listener del SDK no entregó nada antes, `lastKnownUnlocked` queda en `null` (solo lo asigna
     `handleCustomerInfo`; no se siembra del disco), B no dispara y con N las filas 5b y 5c quedan sin extras hasta
     «Restaurar» (D6 §2, «lo que no cubre»). Por lectura: ninguna prueba commiteada corre P1 con B.
   - **6, en la misma sesión** (compró como anónimo y `linkWithCredential` sale bien): HOY extras, porque
     `linkUpgradedUser` no llama a `logIn` con el SDK en un `$RCAnonymousID` (`R9-580`). Con P2 el `logIn` pasa por
     `requestLogIn`; el uid es nuevo para RevenueCat (un anónimo de Firebase nunca se enlaza, `R9-119`), así que por la
     documentación se une (U, la fila 1 de la tabla de D6 §0); si no, B lo cubre ((a) es `true` tras la compra). Por
     lectura.
   - **8 de la matriz de la 146 §8** (comprar como anónimo y entrar a una cuenta que ya había): es el camino de 3B.
     Con N daba sin extras; con B, extras: **medido hoy**.
   - **6, «en OTRO aparato inicia sesión con esa cuenta»** (hoy sin extras), en dos: (i) con la MISMA cuenta de Play,
     el segundo aparato arranca en un anónimo nuevo y, por `C15`, la instalación nueva publica la compra de Play bajo
     ese anónimo (medido en la 115, no en la 201); al entrar es la forma de 3B y B la cubre (medido hoy con la compra
     hecha en el mismo aparato; la pata `C15` no se midió). (ii) con OTRA cuenta de Play, el uid no tiene la compra,
     porque el primer aparato nunca enlazó (sin P1 ni P2 no hay `logIn` desde el anónimo): B no puede dispararse en
     el segundo (su anónimo no tiene extras, falta (a)) y «Restaurar» no sirve (otra cuenta de Play). **Sigue sin
     extras.** Solo P1 o P2 lo cambian (P2 en el momento de pasar a Google; P1 en el próximo arranque en frío del
     primer aparato): con U, por la unión; con N, por el alias que hace el restore de B en el primer aparato (el que la
     194f vio en el panel tras «Restaurar»). Es la promesa de la §7 («la cuenta lo lleva a otros
     aparatos»), que hoy no se cumple para quien compró antes de crear su cuenta (S146 §3b).
   - **La raíz de la entrada** (S151, A3: una cuenta vuelve en frío sin pendiente y sin enlazar, con el SDK en el id de
     OTRA cuenta): B no la toca; no hay `logIn`, y su condición (b) pide el SDK en un anónimo. Solo P1.
   - **Si entran:** las pruebas que fijan «no se enlaza» (cinco en la 146; entre ellas `:1310` y `:1338`) cambian a
     sabiendas; casos nuevos de 5b, 5c y 6 con N cubiertos por B; decidir el hueco de la primera lectura caída
     (aceptarlo, o que P1 lea antes de enlazar); y medir 6 en el AVD, que pide una cuenta de Google NUEVA para
     Firebase (bloqueado: el AVD tiene una sola). **Si no entran:** `R9-135` queda abierta con la raíz y «otro
     aparato con otra cuenta de Play» sin extras, o Victor la acepta con ese residuo.
3. **`R9-707`: la regla `alreadyOwned`.** En la carrera de `R9-707`, contestar «ya comprado» desde la foto anónima
   descartada afirmaría una compra que esa respuesta no confirma: sin medir. ¿Se prueba esa regla nueva, o el residuo
   sigue aceptado como el 2026-11-29?
4. **Lo que dC6 hizo más allá de los 9 puntos (`R9-789`):**
   - extendió la regla a los versículos con referencia SIN comillas (los recordatorios de devoción y de oración, la
     carga): ahora también son el literal;
   - `donation.thankYouVerse` (en) cambió en la hoja de donación: «God’s love, and the fellowship of the Holy Spirit
     be with you all» (WEB 2 Co 13:14);
   - Mt 4:4: el texto viejo era el de Lucas 4:4 con la referencia a Mateo; se dejó la referencia y se copió el literal
     de Mateo. Alternativa, una línea por idioma: la referencia a Lucas 4:4 (es: solo la tilde de «sólo»; 74 letras);
   - el recordatorio de Mt 4:4 queda en 94 letras (es) y 100 (en); el máximo anterior era 90. Desplegado se lee
     entero; plegado se corta en un renglón, como antes (`BigTextStyle`). Solo se ve en el aparato;
   - con la regla extendida quedan dos dudosas, medidas y sin tocar: `prophecies.finishedBody` (en), «Search the
     Scriptures… they are the ones that testify of Me (John 5:39)», sin comillas y no literal (WEB: «You search the
     Scriptures, … these are they which testify about me»; el es es literal por trozos); y «Toda la Escritura habla de
     Él (Lucas 24:27)» (`christConnections.cardSubtitle`, `prophecies.intro`, la intro del plan profético), una
     paráfrasis: Lc 24:27 no lo dice así. Si la regla extendida queda, son las siguientes.
5. **`R9-764`:** ⬇️ a P3 por la regla de Victor (release sin el parche: 0 en 200); sigue abierto: el crash no se reprodujo en ningún arranque (sin el parche 0 en 370, con el parche 0 en ~300; Crashlytics: solo emuladores), así que el antes y el después no discriminan. Para cerrarlo falta un control positivo o un build de diagnóstico con el log de NativeProxy.
6. **Con su entrada, para decidir:** `R9-792` (dinero: extras que quedan prestados o a una reembolsada hasta la
   lectura siguiente; no cobra) y `R9-794` (la letra roja con el karaoke: ¿diseño o arreglo?).

## 6. Lo que NO entró

| qué                               | ids                          | por qué no                                                                                             |
| --------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| el residuo del motor viejo        | `R9-781`                     | la opción 0, atada a la medida de los dos motores montados (§4)                                        |
| el residuo de X1                  | `R9-707`                     | la regla candidata solo corre el cobro un toque; `alreadyOwned` es regla nueva (§5)                    |
| las piezas P1 y P2 de la 146      | `R9-135`                     | decisión de Victor (§5)                                                                                |
| el dinero que espera al emulador  | `R9-679`, `R9-680`, `R9-686` | otra compra que tarde y dos cuentas de Google; o un log nativo (código)                                |
| fuera de la sesión por su mensaje | `R9-205`, `R9-738`, `R9-520` | `_scratch/S201-PROMPT.md` («NO»)                                                                       |
| lo no medido en el aparato        | ver PENDIENTES               | `R9-771` (inmersivo, Romanos), `R9-772` («Continuar escuchando»), `R9-773` (el enlace), y lo de la 200 |
