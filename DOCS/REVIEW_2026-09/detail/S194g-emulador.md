# Sesión 194g — el emulador: la sync verificada, la Mesa, los diálogos y un arranque que pesa

Medida el 2026-12-01 (de ~17:25Z a ~19:48Z), con Victor presente; Opus 5.5 principal, esfuerzo `high`. Ningún archivo
de la app cambió (modo C). AVD `Pixel_9_Pro_Prueba` (emulator-5554; la cuenta de Google de prueba, uid `QdLy…`, tester
de licencias), APK debug vc74 x86_64 del 2026-11-28 (sin cambios nativos desde entonces: `git log` vacío sobre
`android`, `ios`, `app.json`, `package*.json`, `patches` y `plugins`), y el JS de Metro desde `main` `8e7a1f61` (la
194f-b se mergeó y se pusheó al empezar, con el OK de Victor). «Pasa» quiere decir en ESTE AVD, con ESTA cuenta y ESTE
build. Evidencia: `_scratch/S194g/` (capturas, logcats, `bitacora.md` con las horas). La nube se leyó con
`_scratch/S194e/fsget.cjs.txt` (solo GET; OK de Victor para toda la sesión) y Crashlytics con Chrome (OK en el momento).

Cuatro agentes lectores (Opus `high`, sin AVD) destilaron de las fichas de la 194f un guion por tramo:
`_scratch/S194g/g1-tramo23.md` a `g4-tramo8.md`. La medición fue del orquestador, un solo AVD, en serie. Victor eligió el
alcance a mitad de sesión: tramos 1 a 5 enteros y, del resto, el dinero sin compra, los respaldos y el disco lleno, el
deep link en frío y el reloj.

**Método, lo que conviene saber para la próxima** (lo de la 194e y la 194f sigue):

- **`font_scale` remonta la Activity en este build** (medido: rootTag 11, 21, 31… en el mismo pid). Cada cambio de
  escala es un remontaje: el interruptor de premium de desarrollo se apaga con él.
- **Con el teclado arriba, un swipe en la mitad de abajo de la pantalla escribe con el «glide typing» de Gboard**
  (metió « GT» diez veces en un campo de la Mesa). Bajar el teclado antes, o hacer el swipe arriba de y≈1800.
- **Con el disco lleno, `uiautomator dump` no anda** (escribe en `/sdcard`): las ayudas que buscan por texto (`tapt`,
  `center`) fallan en silencio. Tomar las coordenadas antes de llenar y trabajar con capturas.
- **Un deep link en caliente a veces cae en Inicio o en Ajustes en el primer intento** (3 veces hoy); el segundo abre.
  Comprobar la pantalla antes de seguir con los toques.
- **El shell de adb no puede mover el reloj** (`cmd time_detector` pide `SUGGEST_MANUAL_TIME_AND_ZONE`): fecha y hora por
  la UI de Ajustes del sistema (el selector de hora en modo texto), con `settings put global auto_time 0` antes y `1`
  después.
- **Del archivo de Firebase Auth no sale el uid anónimo sin tocar el token:** `FIREBASE_USER` está codificado; solo se
  leyeron los nombres de las claves.
- **Metro se colgó otra vez** (17:27, app en «Reloading...», `/status` sin respuesta): se mató y se relanzó
  (`metro2.log`).

## 1. `R9-764` en Crashlytics (solo lectura) — no sube a P1

El issue SIGSEGV («trying to execute non-executable memory», `libreactnative.so` sin símbolos, BuildId `0d9dcea9…`,
más `libhermesvm.so`) tiene, en 90 días, 3 eventos y 2 usuarios, todos en `Sdk_gphone64_x86_64` con Android 16:
3.2.61 (73) el 10-nov, dos, y 3.2.62 (74) el 1-dic a las 16:04:36Z (el de la 194f). Ninguno en un aparato real ni en la
Prueba interna. **Sigue P2 provisional**; la tasa en release sigue sin medir (la miden los N arranques de la sesión del
arreglo). En unos 20 arranques en frío de debug de hoy no saltó. La otra issue de 90 días, `SoLoaderDSONotFoundError`
en `MainApplication.onCreate` (41 eventos, 7 usuarios, todos un OnePlus 8 Pro con Android 11, a principios de
septiembre). Es la firma del crash de producción de la sesión 45, pero los 41 eventos dicen 3.2.62 (74), el build que
lleva la mitigación SoLoader/ABI, en un aparato ARM real; la memoria de la sesión 62 dejaba «verificar que no hay
crash de SoLoader» pendiente. No hay eventos después de septiembre. Queda para Victor (`CONTINUAR.md` §8).

## 2. `R9-711` — el arreglo de la 198 PASA

- Control sin remontaje (pid 15531, solo rootTag 1): cerrar sesión → 30 s → 0 `[ERROR] SyncEngine: snapshot error |`,
  0 `snapshot error after teardown`, 0 `engine.start failed` (`logcat-r711-c0.txt`).
- Tres ciclos: `font_scale` 1.1 → 1.0 (dos `Running "main"` nuevos con el mismo pid y rootTag ≠ 1: 11/21, 71/81,
  91/101), Ajustes, cerrar sesión → 30 s → 0, 0 y 0 en los tres (`logcat-r711-c1..c3.txt`); entre ciclo y ciclo,
  entrar con Google, sin diálogo. El ciclo 1 llevaba cinco remontajes en el mismo proceso.
- La edición al recrear: «GUARDAR NOTA» y `font_scale` 1.1 en el mismo comando (rootTag 31) → la nota nueva
  `vnote:John:3:17` «S194g-711-a» en la nube (era 404). La variante con 0,4 s entre el cambio y el toque: el remontaje
  deja la app en Inicio y el toque cae ahí; el disco y la nube siguen en «-a»: se pierde el texto sin guardar, no es
  `R9-761` (no hay fila en el disco).
- Con esto se tacha «El motor huérfano» de la 198. El giro y el tema del sistema no recrean en este build (leído del
  manifiesto); no hizo falta «No conservar actividades».

## 3. La Mesa de la ola 6 (`R9-719` A y `R9-721`) — EN PARTE

Con el interruptor «Extras desbloqueados (solo desarrollo)»; el banco estaba vacío y se creó `S194g-ilus`.

- Juan 3:16-17: «S194g719AAA» en Contexto → banco → tocar la ilustración → de vuelta, Contexto con AAA y Aplicación con
  la ilustración, igual en `@prep_notes:<uid>` (`r719-vuelta.png`). La inserción va siempre a «Aplicación»
  (`illustrations/index.tsx:111`; la ficha a1 §2 decía otra cosa).
- Mover el pasaje CON un guardado pendiente (la ventana de 700 ms) no se pudo a mano: teclear devuelve el scroll al
  cursor y el toque al «+» cae en otro lado (tres intentos, con flings incluidos). Sin guardado pendiente: 16-17 → 16-18,
  teclear → 16-18 en pantalla y en disco; volver a 16-17 → pantalla = disco.
- Historial: «input text H; input tap Historial» en el mismo comando → al volver, la H en pantalla y en disco
  (`r719-hist.png`).
- Juan 5:1-3 vacío, «Narrativo» y teclear enseguida → «Tensión del relato» a la vista y en disco
  `narrative {"context":"S194g719c"}` (`mesa-narrativa.png`).

## 4. `R9-690` — el arranque con 2000 notas NO PASA en el peor caso

Paso 0: `@sync_first_push_done:<uid>` valía `'skip'`, no `'2'` (sin lista de reintento; `@notes_verse_key_v1` = `'1'`).
Victor decidió seguir: `'skip'` corta antes de toda subida (`SyncEngine.ts:5053`).

| Arranque en frío                   | Creating tables → Database initialized | Running main → Services initialized |
| ---------------------------------- | -------------------------------------- | ----------------------------------- |
| Control ×3 (3 notas)               | 0,42 / 0,29 / 0,31 s                   | 5,96 / 5,31 / 5,91 s                |
| 2000 sembradas sin coincidencia ×3 | 6,06 / 6,07 / 6,05 s                   | 11,07 / 11,12 / 11,07 s             |

En los tres arranques sembrados: «📝 Notes: version filled for 0 (0 shared by several versions), 2000 left unknown»,
sin `⚠️`: las 2000 quedan «unknown» y se reintentan en cada arranque (unos 5,7 s más, siempre). Notas abre con «2003
Notas guardadas»; Inicio usable. Los tres ids de muestra dan 404 en la nube; la cola, vacía. Limpieza: borradas las
2000 (quedan 3, como antes); el arranque siguiente, sin `📝` y con 0,3 s. Debug con Metro en un AVD x86: en un teléfono
release el número será otro, pero la forma (un costo fijo en cada arranque) no. El caso «coinciden» no se corrió.
**La marca de la 197 se deja; reabrir o aceptar es de Victor** (`CONTINUAR.md` §8).

## 5. `R9-675` y `R9-676`

- **`R9-675` PASA y se cierra** (el código es `dd2be798` de la 193). «Seguir aquí» a 1,0: el texto ocupa 459 px de un
  botón de 468 (en la 192e, 245), entero (`r675-seguir-1.0.png`); a 2,0, entero. A 2,0 también «Seguir editando» (dos
  líneas, entero), «Importar y reemplazar», «Eliminar cuenta» (con el mensaje largo; CANCELADO) y «Cerrar sesión»,
  con los botones dentro de la pantalla. A 1,0, todos en una línea salvo «Importar y reemplazar» (dos, entero). En
  inglés: a 2,0 «Stay here», «Keep editing», «Import and replace» y «Delete account»; a 1,0 «Stay here»
  (`r675-botones-en.png`). «Cambiar a 365 días» no se midió (opcional).
- **`R9-676`:** a 2,0 en la pantalla del AVD (952 dp), «MX$119.00» en una línea, la lista asoma 547 px (182 dp) y los
  montos, las leyendas y «Restaurar mi ofrenda anterior» se ven sin desplazar (`r676-2.0.png`); a 1,0, 915 px. Con
  `wm size 1280x2400` (unos 800 dp): a 2,0 asoma 137 px (46 dp), solo el título «Esto es lo que se desbloquea:» y media
  línea de «Mesa de preparación» (`r676-2.0-corta.png`); a 1,0, 505 px. Es un dato para Victor (el criterio de 49 dp
  era para 952 dp). «Procesando…» con «Cerrar» a 2,0 no se midió (pide abrir el pago).

## 6. `R9-136` A — nada escribe como anónimo (sin la nube del anónimo)

Cerrar sesión a las 18:30:37. Como anónimo, una nota «S194g-136-anon» y un resaltado verde en Juan 3:18; HOME y
volver. La cola del disco: dos entradas, AMBAS con el uid del dueño `QdLy…` (`notes vnote:John:3:18`, `highlights
John:3:18`); ninguna con el anónimo; `@local_store_owner_uid` = `QdLy…`. Desde el cierre, 0 líneas `SyncEngine` o
`permission-denied` (`logcat-r136a.txt`). `memoryStats` no se ejercitó: no se hizo ninguna tarjeta, repaso ni
favorito, así que el 0 de `memoryStatsSync` no prueba nada. La nube del dueño, antes de entrar: 404. Al entrar con
Google (sin diálogo), la nota sube a la nube del dueño (18:34:50Z): es el diseño de `R9-38`. El uid anónimo no se leyó
(§Método), así que `users/{anónimo}` no se miró: A queda en parte. Nota y resaltado, borrados desde la app (lápidas).
B, C y D siguen bloqueados.

## 7. El dinero sin compra (`R9-695` y `R9-670`)

- **`R9-695`** (hoja «Donación»): MX$34 → Play «Test card, always approves» 40 s → atrás → `PurchaseCancelledError` y la
  hoja vuelve a los montos. MX$34 → Play → `am force-stop com.android.vending` → «Procesando…» → toast rojo «No se pudo
  completar la donación. Inténtalo de nuevo.» y los montos en un segundo (`StoreProblemError`; `r695-7-tira.png`). No
  se cuelga: aceptar o no lo decide Victor.
- **`R9-670`** (hoja de ofrenda): MX$17 → Play → matar Play → `StoreProblemError` y vuelven los montos. El cuelgue real
  de `purchasePackage` no se provoca así.
- Nunca se tocó «1-tap buy». Ningún código de canje nuevo.

## 8. Respaldos (`R9-742`, `R9-754` y `R9-714`)

Archivos hechos desde el respaldo limpio de las 17:31:56 (`respaldo-limpio.json`).

- `b742` (`@together_groups` = 'null', `@custom_plans` = '[null]'), en español → toast naranja «Copia importada, pero
  algunos datos no se pudieron restaurar. El resto de tu información no se vio afectada.» y diálogo «Restauración
  parcial» («Una parte de tu copia no se pudo restaurar; el resto sí se importó…»), sin clave cruda; logcat
  `Backup import completed with partial failures`, `failedSections` con las dos claves; en el disco, las dos claves como
  en el limpio. `b754` (`@custom_plans` = '[{"id":"x"}]') → el mismo diálogo, `failedSections` con `local:@custom_plans`.
  En inglés y la pantalla del plan tras importar: sin medir.
- `b714` (la nota `vnote:John:3:16` con `book: "Juan"`) → en el disco `John`; editarla («… S194g-714») y guardar → disco
  y nube con `John`, sin `UNIQUE constraint`.

## 9. Disco lleno, con la app ya cargada

`fallocate` y `dd` en `/data/local/tmp` hasta 0 KB libres (19:25:35); ningún arranque en frío con el disco lleno.

- Editor de un resaltado (Juan 3:17), nota «S194gA9» → «Guardar» → toast rojo «No se pudo guardar. Tu nota sigue aquí:
  cópiala antes de cancelar.» con el editor abierto y el texto a la vista; logcat `Error saving highlight` (database or
  disk is full) (`a9-full-tira.png`). Es el aviso de `R9-415`.
- Una nota del lector (Juan 3:16, «… DISCO») se guardó con el disco lleno: SQLite tuvo sitio (disco y nube 19:26:35).
- Liberado a las 19:29; la app siguió viva. El mazo (`R9-596`/`R9-597`), los planes (`R9-697`, `R9-698`, `R9-725`),
  `R9-642` y `R9-519` no se midieron (tiempo).

## 10. El deep link en frío — no se abre el id

`force-stop` + `am start -W -a android.intent.action.VIEW -d "eternalbible://verse/{Juan|John}/3?verse=16"`
(LaunchState COLD), «Chapter loaded successfully» + 3 s: **6 de 6 válidos con el v. 16 a la vista** (bounds
`[72,796][1208,1176]`; cuatro «Juan», dos «John»; `dl-frio-*.png`). Una corrida se descartó (Metro tardó en cargar).
Lo de la 194e §6 no se reproduce: el P3 que proponía A8 no se abre.

## 11. El reloj en el 2026-12-05 (`R9-505` y Dan–Beerseba)

Recordatorio de oración encendido a las 21:00 (estaba apagado). Reloj a sáb 2026-12-05 20:58 GMT por la UI (zona GMT,
sin tocar). Arranque en frío → `Prayer reminders scheduled` {scheduled: 14, hour: 21}. Inicio: «¿Sabías qué? Hoy · De
Dan a Beerseba» (`c1-inicio.png`). Alarma `RTC_WAKEUP` a las 21:00 con ventana de 1 min 7 s; a las 21:01:08, la
notificación «🙏 Él te escucha / Echando toda vuestra ansiedad sobre él, porque él tiene cuidado de vosotros (1 Pedro
5:7).», entera al desplegar (`c1-notif-top.png`). No se editó nada con el reloj movido. De vuelta a automático (AVD =
PC, zona GMT, cola vacía, ninguna fecha futura en notas ni resaltados); el recordatorio, apagado otra vez. En inglés,
B8 y B15: sin medir.

## 12. Lo que no se midió

- De los tramos 6 a 8 de los guiones: `R9-651` 2B y `R9-684` (piden códigos nuevos), las pantallas de las olas 5, 5b, 6
  y la 198 (7A, 7B), `R9-659`, `R9-520`, `R9-284`, `R9-720`, la letra 2,0 de 7E (`R9-640`, F1, `R9-635`, `R9-712`), el
  disco lleno del mazo y de los planes, todo a4 menos lo de arriba, a2 §4-5, a9 con pantalla, B8 y B15. Los guiones
  siguen sirviendo: `_scratch/S194g/g3-tramo67.md` y `g4-tramo8.md`.
- Lo destructivo (`pm clear`, instalar desde Play, «Eliminar cuenta») no se corrió.
- BLOQUEADO como en la 194f (dos cuentas, dos aparatos, código, release, Play): `_scratch/S194f/a8-restos194e.md` §4.

## 13. Observaciones menores (sin entrada)

- A 2,0, la cabecera del lector parte «Siguient/e» (`b2.png`).
- Deep links en caliente que caen en la pantalla actual al primer intento (§Método).
- Tras el reloj y el reimport, Inicio mostró la racha en «1 día» (antes 2) y «Continuar Leyendo» en Juan 2:1 al 0 %
  (antes Juan 3:1, 77 %) (`estado-final.png`): puede ser el salto al 5-dic o el reimport; sin investigar.
- En la nube de la cuenta de prueba queda la nota `vnote:John:3:17` «S194g-711-a» (el respaldo limpio no la tiene y el
  import no borra la nube).

## Estado final del aparato

**Ojo: lo local no persiste.** El AVD arranca del snapshot `default_boot` del 2026-11-30 05:32Z (el fin de la 194e;
`emulator.log`: «Loading snapshot 'default_boot'»; se lanzó con `-no-snapshot-save`), igual que en la 194f. La
próxima sesión va a encontrar el estado local del fin de la 194e, no el de abajo; lo de la nube sí queda (la nota
`vnote:John:3:17` «S194g-711-a», las lápidas de 3:18, y 3:16 con el texto del limpio), y el motor lo va a bajar.
Al cerrar la 194g quedó así: en sesión con la cuenta de prueba, sin extras (el interruptor de desarrollo apagado), `.new` = `QdLy…`, letra 1,0,
tamaño y densidad por defecto, español, hora automática, recordatorios apagados, respaldo limpio reimportado («Datos
restaurados»: notas 3:1 y 3:16, un favorito). En Descargas queda `s194g-limpio.json`. Metro y el emulador, bajados.
