# Recetas vigentes

Lo mecánico de cada sesión, en menos de 3 KB. Las reglas: `CONTINUAR.md` §5 y `REGLAS.md`.

## Qué queda abierto

`node DOCS/REVIEW_2026-09/tools/validar-estado.cjs.txt` (`--corto`: solo el conteo). Al cerrar un hallazgo:
`✅ ARREGLADO` y el sha en su entrada de `BUGS.md`, y `node DOCS/REVIEW_2026-09/tools/estado.cjs.txt tsv`.

## Línea de comandos (Git Bash en Windows)

- Sin barras invertidas, acentos graves ni heredocs: scripts y mensajes en `.txt` con Write; `git commit -F`.
- Un argumento que empieza con `/` se vuelve ruta: `MSYS_NO_PATHCONV=1` (no en el destino local de `adb pull`).
- `TZ=` no llega a jest desde Bash: desde PowerShell. `execSync` se come el `^`, y `cmd.exe` parte un `-t` con `|`.
- PowerShell y Python escriben CRLF, y `git apply` lo rechaza.

## Revert por pieza (toda prueba de un arreglo)

Escribí la prueba; revertí solo la pieza; `npx jest <ruta>`; leé que cae por la razón correcta; restaurá; `git diff`
vacío. Con el productor real, no un mock de fábrica. Si no es testeable en jest, decilo en el commit.
Sobre un commit hecho: `node DOCS/REVIEW_2026-09/tools/revert-pieza.cjs.txt <sha> [prueba] [--solo a,b]` (sale 0
solo con rojo y `git diff` vacío). Arranque y cierre: `tools/sesion.cjs.txt arranque [ids]` y `cierre [sha]`.
Desde la 230: `revert-pieza` no sirvió en un worktree ni con commits apilados sobre la misma pieza (lo anotó el
cierre de la 230; sin re-medir en la 231, y su cabecera describe un camino para lo apilado): ahí, el revert por
pieza a mano.
Desde la 233: `_scratch/S233-mut/revert-pieza.cjs.txt` (anda desde un worktree de agente; prueba primero el diff
inverso, que deja intactos los commits apilados, y avisa «ARRASTRA» si tuvo que usar el archivo del padre) y
`mutar.cjs.txt` (un mutante por texto exacto, o `--lista` JSON; MUERTO solo por aserción). Uso en su cabecera. En
la práctica, el más fiable sobre commits apilados: `git show <sha> -- src app | git apply -R`. Un commit que CREA
un archivo que otros importan no se revierte solo: se cubre con mutantes. Los verificadores de la 233 corrieron uno
por número, en tandas de 4 o 5 con `--maxWorkers=2`.
Informes de agentes a disco (el chat largo se resume): `node _scratch/S233-informes/extraer.cjs.txt <carpeta
subagents de la sesión> <destino> <id>=<nombre>...` (el último mensaje largo de cada transcript).
Desde la 234: `_scratch` está en `.gitignore`: no pedir informes «commiteados» (obliga a `git add -f` y lint-staged
imprime FAILED); el agente deja el informe sin commitear en la raíz de su worktree y el principal lo copia. Jest sin
TTY no marca ✓/✕ por fila con varios archivos: un corredor de mutantes lee `--json` (o `--verbose`), nunca el texto.
El arnés de Firestore emulado (~1 000 líneas) va copiado en cada sonda: falta uno compartido; el de s233 escribe la
copia local sin el motor (`applyRemoteNote`) y esconde el camino `over`/marca (dio un «motor 0» que era del arnés).
En ese arnés, `__fireError` sigue entregando después del error y `__kill` no: un oyente caído se mide con `__kill`.
Desde la 237c: el WIP de `_scratch` con `git add -f` se cuela en los commits de código que vienen después: al traerlos,
`git cherry-pick -n <sha>`, `git rm -r --cached DOCS/REVIEW_2026-09/_scratch` y `git commit -C <sha>` (o pedir el WIP al
final, en un commit aparte). Mutantes de bucles: `timeout` delante de jest (uno sin tope colgó la suite). `--json` de
jest marca `passed` un `it.failing` que falla. No mover la rama del checkout principal mientras un carril de AVD
mide con su Metro (Fast Refresh se come toques). `validate` corre `format:check` sobre `DOCS/`: no dejar un `.md` a
medio escribir mientras corre. El bundle de Duet con dos commits: `_scratch/S237c-bundle.sh.txt <anterior> <nuevo>
<destino>`; con un índice temporal, `git rm --cached` sin `-f` falla si la base no es HEAD, y dentro de `$(...)` el
`set -e` no corta (el de la 236 tiene el mismo defecto): el de la 237c usa `-f` y aborta si queda `DOCS/`.
Desde la 237d: una medida de TIEMPO en el AVD (el pintado) se compara solo en corridas contiguas y alternadas
(A/B/A) de la misma sesión: entre sesiones el mismo pintado varió de 33 a 55 s (en la 237d, rama contra `main` dio
52 contra 33 s en una sesión y 40-46 contra 45-48 s en otra; la causa no se conoce). Para medir `main` con el Metro del principal: `git checkout --detach <main>` en el
principal (sin commits en esa ventana) y un testigo del bundle con md5 (`_scratch/S237d-avd/testigo.sh.txt`). El
arnés del pintado: `_scratch/S237d-avd/pintar.sh.txt <etiqueta> <N>` (en `main`, antes de D28, los logros salen en
un cuadro con «¡Genial!» que tapa el lector: lo cierra). El `desc` de «Resaltar» lleva un glifo de ícono (U+F27E)
delante de la coma. `screenrecord` desde Git Bash necesita `MSYS_NO_PATHCONV=1` (convierte `/sdcard`).
Desde la 237e: antes de medir TIEMPO en el AVD, mirar los procesos de Windows (un juego abierto usó 2-4 núcleos
durante el pintado). En release, el pintado de 49 versículos tarda ~10 s (en debug, 40-55). En jest, el mock de RN
trae `fontScale: 2`: lo que dependa de la letra fija `Dimensions.set` en la prueba. `uiautomator` no vuelca mientras
hay un toast ni en Logros con logros desbloqueados: capturas en ráfaga. Un worktree de AVD con `node_modules` y
`android/` no se borra con `git worktree remove` («Filename too long»): `robocopy <vacío> <dir> /MIR` y después
`Remove-Item`.
Desde la 238: `AsyncStorage.getItem` ya es un mock: tras `mockImplementation`, reponer la que tenía
(`getMockImplementation()`), no `mockRestore` (lo deja sin implementación para las filas siguientes). No correr
jest entero en segundo plano mientras otro comando hace `git stash` de `src/` (el revert por pieza): la corrida
queda contaminada. Una «muerte de verdad» en jest: la foto del disco (`multiGet` de todas las claves) ANTES de
`stop()`, y reponerla después (`stop()` escribe lo que una muerte no). Pedirle al verificador las filas de
CONDUCTA: un mutante que cae solo por la forma del dato cuenta como vivo.

**El orden del puente en jest (desde la 241; `R9-240`).** En nativo la respuesta de un `set` adelanta a snapshots
levantados antes (`detail/S230-reglas-lww.md` §19 y §20); el mock de `__tests__/SyncEngine.test.ts` lo modela:

- En una prueba: `mockSnapshotLine = []` retiene cada entrega del listener (eco, reversión, ack, un cambio disparado,
  el primer snapshot) como se levantó; las respuestas del `set` pasan por fuera. `mockReleaseSnapshots(n?)` suelta
  desde la cabeza, en orden; al final, `mockSnapshotLine = null`. Cada sonda, con su control en el orden del mock.
- El archivo ENTERO en ese orden (la matriz de vecinos de un cambio del motor):
  `SYNC_MOCK_SNAPSHOT_LAG=3 npx jest __tests__/SyncEngine.test.ts --silent`, antes y después, y comparar qué cae.
  Sobre la 241 caen 9 de 492, y es lo esperado: la familia «una escritura mía bajo el piso», sin productor hoy:
  `R9-190` (la primera), `R9-243` («con el doc en conflicto, W1 sube…»), `R9-245` ×2, `R9-248`, `R9-251`, y tres
  filas de la 241 que fijan la columna del orden del mock: «fila HUECO (d) con su productor», «fila HUECO (b′) y
  (d) sobre la forma de R9-190» y «revisor, fila HUECO (espejo)» (la del `removed`).
  Una caída que no esté en esa lista es un vecino roto en nativo. Es un piso: el modo vacía la fila en cada
  `flush()` de la prueba; lo que pide retener un snapshot entre dos pasos se escribe con `mockSnapshotLine`.
- Cada cambio del mock trae `doc.metadata.hasPendingWrites` (por doc, del momento en que se levantó; un `removed`,
  nunca). El motor lo lee en `noteArrived`; el envoltorio lo pasa (`firestoreWrapContract.test.ts` lo vigila, porque
  las pruebas del motor sustituyen el envoltorio entero).
- Quien toque el sello de un restore o deje viajar una escritura con su reloj viejo: correr la suite con lag. Una
  escritura propia bajo el piso de la query hace volver esa familia en nativo.

## Pruebas de reglas (desde la 230)

`npm run test:rules` corre `rules-tests/` contra el emulador de Firestore (`scripts/test-rules.cjs`; `demo-*`, nada
toca el proyecto real). Pide Java 21 o más y el jar del emulador de `firebase-tools` 15.27.0 (versión exacta). Queda
fuera de `npm test` y de `validate`; desde la 231 tiene su job de CI (`rules`, en cada push). 262 pruebas (desde la 232), unos
80 s. Dos corridas a la vez no se cruzan (puerto libre desde 8791 y `RULES_RUN_ID`); si eligen el mismo puerto, la
que pierde sale con 2 y pide correr de nuevo. Los mutantes, de a uno.

Desde la 231 (lanzador de Duet D5): sale **0** solo si corrieron pruebas y pasaron, **1** si alguna falló y **2** si
no se probó nada (`-t` sin coincidencias, un archivo que no casa, el emulador que no arranca): un corredor de
mutantes no cuenta el 2 como mutante muerto. Contra un mutante del borrador:
`npm run test:rules -- --mutant <ruta desde la raíz> [args de jest]`; la salida dice arriba y abajo contra qué
archivo corrió. `RULES_DRAFT_MUTANT` heredada del entorno se rechaza (sale 2). Un SIGKILL al lanzador deja el
emulador vivo: la limpieza a mano está en la cabecera del lanzador. Las señales, sin probar en Windows. Lo que se
mide ahí: `detail/S230-reglas-lww.md`.

Desde la 232: `f3PendingWrite` ya no espera plazos (espera a lo que pasa); los mutantes de la 232 están en
`_scratch/S232-mut/` (un `.rules` por mutante, hecho con `sed` sobre el borrador; `diff` contra él dice qué cambia).
Una fila nueva se ve fallar con su mutante (`--mutant`), no revirtiendo: si ningún mutante la distingue de las
viejas, decirlo. Con Duet como autor de pruebas: en jest, una nota de 200 000 caracteres llena la salida si una
aserción compara textos (comparar largos); y la suite entera de jest en su máquina se queda sin memoria (por
archivos).

## La auditoría de producción (desde la 239)

`scripts/auditoria-firestore.cjs` (cabecera: uso, fases, costo, qué sale). Solo lectura: lista blanca de tres URL
(`:runQuery`, `:runAggregationQuery`, `:listCollectionIds`), sin redirecciones; la credencial SÍ puede escribir
(`cli` y la clave del Admin SDK de `scripts/`). Con el emulador: `--emulador <host:puerto> --proyecto demo-*`;
su prueba, `npm run test:rules -- rules-tests/auditoria.rules.test.ts` (siembra por REST con `Bearer owner`
para fijar el tipo del número; el oráculo crea cada payload con el borrador). **Producción, solo con el sí de
Victor, paso por paso:** `--produccion --proyecto eternal-stone-bible-app-5ad27 --credencial <la elegida> --fase
conteo` (1 lectura cada 1000 docs; es la sonda); después `--fase barrido --max-lecturas <conteo + ~10 % + 2>
--salida _scratch/S239-auditoria`. El archivo lleva las rutas (uid): no pegarlo en el chat; stdout y stderr solo
cuentas. Cortado (código 3 o 1): `--desde <ultimo del archivo>`. Plan Spark: la cuota diaria de lecturas es
compartida con los usuarios. La 239 (2026-12-17): conteo 87 (1 lectura), barrido 88 lecturas, 0 hallazgos; stdout
y stderr a archivos, y al chat solo el resumen.

## Checkpoint de docs

`_scratch/S143-checkpoint.sh.txt`, copiado con el número de la sesión. La rama (`docs/review-sN-*`) se crea en el
principal; `git worktree add --detach /c/projects/essb-docs-sN <rama>`; los docs se editan en el worktree;
`bash <script> <etiqueta> <mensaje.txt>` lleva el parche, corre prettier y commitea. Después:
`git worktree remove`, y `NODE_ENV=development npm run validate` en primer plano, sin Metro ni worktrees.
En toda parada (cierre o corte): `tools/esfuerzo.cjs.txt <nivel>` es el último comando, y el mensaje dice el nivel.

## Merge y CI

Con el OK de Victor: `git merge --ff-only <rama>` y `git push origin main`. El CI, en el log: `_scratch/S43-cred.txt`
con Write (`protocol=https`, `host=github.com` y una línea vacía); `bash _scratch/S116-ci.sh.txt <sha completo>`
(usa `S39-runid.cjs.txt` y `S38-ci.cjs.txt`, solo GET); borrar `S43-cred.txt`. La rama se borra cuando
`git cherry -v main <rama>` sale vacío.

## Emulador

**Un orden del SDK nativo contra los emuladores (desde la 240; `R9-240`).** `_scratch/S240/`: `infra.cjs.txt` (el
jar de Firestore en 8792 con un archivo de reglas bajo el project id REAL de la app, un proxy 8793 con `/hold`,
`/lat` y `/rules` en 8794), el emulador de Auth (`node node_modules/firebase-tools/lib/bin/firebase.js
emulators:start --only auth --project demo-s240` desde una carpeta con un `firebase.json` que solo declara `auth`),
y la sonda (`sonda.js.txt`) copiada a la raíz como entrada de Metro (`package.json` "main"; Metro no ve `DOCS/`) SOLO
mientras se mide: reemplaza la app, conecta los emuladores antes de todo y aborta si el token no es `alg: none` o si
un centinela sembrado por REST no llega. AVD en `-read-only` (cambiar el APK ahí se descarta; `pm clear` antes de
cada corrida). `clasificar.cjs.txt` (con controles que tienen que salir marcados) y `tiempos.cjs.txt` sobre logcat.
Al terminar: `git checkout package.json`, borrar `s240-sonda.js`, apagar todo; `git status` limpio. La latencia del
proxy no sirve para la escucha (queda en caché).

APK debug en un AVD, nunca el teléfono de Victor; no más de 2 emuladores. Ayudas: `_scratch/S141-ui.sh.txt` (`dump`,
`tap`, `seq`, `leer`, `frio`, `burst`, `link`). Coordenadas físicas (1280×2856) sacadas de `uiautomator dump`, no a
ojo; rutas con `eternalbible://`; el estado real se lee del disco (`leer`); un toast, con `burst` antes del toque.
La receta larga: la memoria `reference_essb-device-testing-and-automation`.

Prebuild (225): `npx expo prebuild --platform android --no-install` vacía `android/` aunque no lleve
`--clean`. Antes: `./gradlew --stop` (un daemon vivo deja `android/` a medio borrar con `EBUSY`), una copia sin
carpetas de build (`tar --exclude=...`), y después restaurar `app/debug.keystore` y `debug.keystore.plantilla` y
comparar con `diff -r`. Builds de release locales con `-x uploadCrashlyticsMappingFileRelease` (si no, suben el mapeo
a Crashlytics). Medidas: `_scratch/S225-medir.sh.txt` (`frio` iguala el dexopt; `mem`, `gfx`, `log-start`/`log-check`).
Desde la 226: logcat continuo desde ANTES del primer arranque (`adb logcat -v threadtime > archivo &`, sin
`logcat -c`) y `_scratch/S226-logapp.sh.txt` (todas las pids de la app, errores de R8 y recursos, ANR). Una
notificación sin esperar: `adb shell cmd alarm set-time <ms>` (funciona sin root; la ventana es inexacta, +1 h: ir
al final de la ventana) y devolver la hora real con `set-time $(( $(date +%s) * 1000 ))`. `usage.txt` no ve lo que R8
INCRUSTA: buscar el `<init>` en `mapping.txt`/DEX. Agentes: apuntarlos a copias en `_scratch` (un rebuild vacía
`android/app/build/outputs`) y cerrar cada encargo con «¿qué te estorbó?».

- Desde la 227: el worktree de un agente nace en `main`, no en la rama del principal: el encargo dice
  `git checkout --detach <sha>`; un junction a `node_modules` se quita con `rmdir`, nunca `rm -rf`. Desde la 234:
  los worktrees no traen `node_modules`, pero jest resuelve subiendo al del principal: el encargo dice «NO crees
  junction». Si hay uno, al limpiar va PRIMERO `cmd /c rmdir <worktree>\node_modules`: `git worktree remove
--force` sigue el junction y en la 234 borró parte del `node_modules` del principal (se reparó con `npm ci`). lint-staged usa la pila
  de `git stash`, compartida entre worktrees (riesgo con agentes en paralelo que commitean a la vez); 6 agentes con
  jest a la vez no dieron cortes. A Duet: los `.part` del bundle se adjuntan en el MISMO envío que la TAREA (en la
  234 llegaron después y Victor tuvo que mandarlos en un segundo paso); RNTL no calcula layout (Duet simuló con
  `yoga-layout` fuera del repo). A Duet NUNCA
  `android/app/build.gradle` (lleva la contraseña del keystore). Una ofrenda de prueba se reembolsa CON «Quitar el
  derecho de acceso» (después Play ya no lo ofrece).
- Desde la 228: `s225-antes` ya NO carga («incompatible version»): el AVD arranca en frío con su userdata y
  `-no-snapshot-save` no protege nada. RevenueCat no ve los reembolsos de Play: un reembolso de prueba lleva también
  el «Refund» del panel de RevenueCat (que no hace soltar a Google un pedido ya reembolsado). El código 20 de
  «Restaurar» con texto del servidor en `underlyingErrorMessage` es el 7651 del backend, no un pago pendiente.
- Desde la 235:
  - **Sin red con Metro vivo:** cortar SOLO el DNS (`settings put global private_dns_specifier no-existe.invalid` y
    `private_dns_mode hostname`; al final, `settings delete` de los dos). `svc wifi disable` tira la pantalla roja: el
    dev client no llega a Metro y cae al bundle de assets. Ojo: cortado ANTES del arranque, el SDK sabe desde el
    principio que no hay red (no es el caso «sin red y el SDK sin notarlo»).
  - **El portapapeles del emulador es el de Windows:** las capturas muestran en la barra de Gboard lo que Victor
    copió (enlaces, rutas). No usar Ctrl+C con textos de prueba, revisar las capturas antes de mandarlas a Duet o
    fuera, y avisarle a Victor si quedó un texto grande en su portapapeles.
  - **Inicio no deja dormir a `uiautomator`:** con Inicio a la vista y racha de 1 o más, el `dump` sale viejo o falla
    (el pulso de la racha, `StatsCard`; deducido en AVD-E); guiarse por capturas, o ir por enlace (`eternalbible://…`). Los popups de logros se comen toques.
  - **Con la cuenta de Victor (`Pixel_9_Pro_Prueba`):** trae la app de Play; el APK debug no entra encima (otra
    firma). Solo en un arranque `-read-only` y después de COMPROBAR que descarta (una marca en `/sdcard` que no
    sobrevive a `emu kill` + arranque). El SHA-1 del keystore debug (`keytool -exportcert … | sha1sum`; el `-list`
    localizado muestra el SHA-256 con la etiqueta «SHA1») tiene que estar en `firebase apps:android:sha:list`.
    Importar con cuenta REEMPLAZA la sección en la nube: antes, ensayo en jest del archivo exacto
    (`__tests__/s235-ensayo-respaldo-minimo.test.ts`: una sección, las demás AUSENTES; `[]` y `null` vacían).
  - **`_scratch` no se versiona:** una prueba no lee de ahí (pasa local y falla en CI): `__tests__/fixtures/`.
  - **Agentes en worktree:** no pueden correr `git -C <principal>`; `git show <rama>:<ruta>` desde su worktree sí.
    `git add -f` de `_scratch` hace que lint-staged imprima «FAILED», pero el commit entra (mirar `git show --stat`).
    Una variante temporal de JS para medir (Metro sirve el principal): la aplica y la revierte el principal, de a una,
    con un script `aplicar`/`revertir` (`_scratch/S235-avd/variante-textinput.sh.txt`).
  - **Toda prueba nueva que simula `expo-router`** se corre junto con `__tests__/routerMockIsStable.test.ts` (`R9-159`:
    un `mockRouter` fijo fuera de la fábrica). Dos sesiones seguidas (234 y 235) el `validate` del cierre salió rojo
    por eso; las suites del autor y del revisor no lo ven.
  - **Metro se puede colgar** (node al 100 %, `/status` sin respuesta): matar el PID que escucha en 8081, arrancarlo de
    nuevo y avisar a los agentes de emulador que recarguen y repitan lo medido en esa ventana. En la 236 se colgó
    cada ~50 min, y antes de colgarse tarda 20-60 s en servir el bundle.
- Desde la 236:
  - **Un arnés que manda un enlace no espera un tiempo fijo:** el `relanzar` de la 235 lo mandaba a los 10 s; con
    Metro lento llegó antes de `Running "main"` y abrió el lector SIN Inicio (una base inválida que parecía «el bug ya
    no está»). Esperar `ReactNativeJS: Running "main"` del pid nuevo en el logcat, y después Inicio pintado (o
    ~15 s si `uiautomator` no lo vuelca); dejar un testigo de la condición en cada corrida (la CPU del hilo principal
    con la app quieta). El arnés arreglado: `_scratch/S236-avd-954/` (`relanzar.sh.txt`, `lote.sh.txt`).
  - **`uiautomator` y la racha:** con Inicio a la vista y racha de 1 o más, el `dump` no termina («could not get idle
    state») y un dump colgado hace morir a los siguientes (`UiAutomationService … already registered!`: matar el
    uiautomator colgado). Sigue con D19 (el pulso se ve). Confirmar Inicio por captura, o ir por enlace.
  - **Build de release desde un worktree con RN 0.86:** además de `subst W:`, la precarga
    `NODE_OPTIONS=--require=<ruta>/w-realpath.cjs.txt` (`_scratch/S236-release/`): el autolinking de Expo hace
    `realpath` y devuelve la ruta larga `C:\…`, y el codegen falla con «different roots». Antes de recompilar,
    `gradlew --stop` y borrar `android/build/generated/autolinking`. Sin `keystore.properties` el release sale
    firmado con la clave de debug (no se toca `build.gradle`). Al final, `gradlew --stop` y `subst W: /d`.
  - **Cortar la red de UNA app sin que lo note** (para H2): `cmd connectivity set-chain3-enabled true` y DESPUÉS
    `set-package-networking-enabled false <paquete>`; deshacer con `true` y `set-chain3-enabled false`. Al revés,
    Android destruye los sockets del uid en 3 ms. El selector de archivos manda la app a segundo plano y a los 6-8 s
    Android le destruye los sockets: el corte va después del selector (`_scratch/S236-prep-h2/informe.md`).
  - **`renderRouter` y Reanimated:** `expo-router/testing-library` vuelve a simular Reanimated al importarse y gana
    sobre un `jest.mock` local: con `renderRouter`, Reanimated se espía (`jest.spyOn` del objeto del módulo), no se
    simula. En Reanimated 4.5.1 asignar `.value` ya cancela la animación anterior (`valueSetter.ts`) y
    `useSharedValue` cancela al desmontar: con un mock fiel, «la prueba de desmontar falla sin el arreglo» no se
    cumple, y esos mutantes son equivalentes.
  - **Suites que montan Inicio:** usar `__tests__/helpers/homeHarness.tsx` como PRIMER import; lo que varía, con
    `jest.mock(x, () => require('./helpers/homeHarness').fabrica())` (la cabecera lo explica).
  - **Jest en Windows** marca `√` y `×`, no `✓` y `✕`: un script que lea el texto no las encuentra (leer `--json`).
    `--testPathPatterns` (plural) no existe en Jest 29.7: corre la suite entera.

## Publicar

Desde la 191: nada con los plazos de `R9-620` sin desplegar antes `vercel/gift-code-redeem` (§7, autorización durable) y mirar la hoja
de ofrenda en el emulador.

Desde la 192 (`R9-4`): `firebase.json` tiene la sección `firestore`, así que un `firebase deploy` sin `--only` publica
también las reglas. Desplegar siempre con `--only` (hosting o functions). Nada del dinero de la ola 3 se publica sin
mirar la hoja de ofrenda en el emulador con la cuenta de prueba (`R9-135`).

Desde la 203 (`R9-126`): ningún build con la reconexión se publica sin repetir en el AVD de prueba la compuerta
E1 a E8 de `detail/S203-emulador-ramas.md` §2 (log `[R126]` temporal; cada paso con una nota nueva).
