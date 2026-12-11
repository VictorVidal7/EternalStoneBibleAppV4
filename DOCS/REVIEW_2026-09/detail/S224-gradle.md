# Sesión 224: Gradle y emulador (2026-12-10)

Principal Opus 5.5 (`high`), Fable de asesor (encargo de Victor para los requisitos de Play). Sin agentes. Rama
`fix/s224-gradle` desde `main` = `969c6979` (la 223, mergeada al arrancar con el OK de Victor; CI verde, run
48717122574, 365 + 364 suites).

## 1. Decisiones de Victor (§7, «Decidido por Victor en la 224»)

- El merge de la 223 y arrancar hoy (jueves), sin esperar al lunes.
- `scopeNote`: se agrega una frase por las fuentes de iconos; la de los nativos se reescribe al entrar la lista Maven.
- `R9-1`: aceptado hasta Expo 58. El `overrides` a secas rompe: `decode-uri-component` 0.5.1 tiene `"type": "module"`
  y `exports.default`, y `query-string` 7.1.3 hace `require('decode-uri-component')` y lo llama como función
  (`node_modules/query-string/index.js:3`).

## 2. R8, la medida inicial (Play 2027-02-15)

**Dónde se construyó.** En el `android/` del principal, no en un worktree: `android/` no está en git (un worktree no lo
tiene y pediría prebuild), un release empaqueta el JS y Expo no resuelve la entrada sin `node_modules` dentro del
worktree, y un build limpio fallaba en CMake en esta máquina (memoria del emulador). El precedente es la 201
(`assembleRelease` en el principal). Nada versionado cambia: R8 se enciende con `-P`, sin tocar `app.json` ni hacer
prebuild. Los artefactos viejos quedaron aparte (`_scratch/S224-r8/viejo/`).

| build     | comando (desde `android/`)                                                                                | tiempo     | DEX (bytes, 7 → 4 archivos) | APK (bytes) |
| --------- | --------------------------------------------------------------------------------------------------------- | ---------- | --------------------------- | ----------- |
| 1, sin R8 | `./gradlew assembleRelease -PreactNativeArchitectures=x86_64 -Pandroid.enableMinifyInReleaseBuilds=false` | 2 min 27 s | 62 913 836                  | 99 751 723  |
| 2, con R8 | igual con `=true` y `-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m`                           | 2 min 13 s | 25 439 660                  | 87 220 410  |

- El DEX baja un **59,6 %** (es tamaño de DEX, medido con `unzip -l`; la «cobertura» que pide Play no sale de este
  build y no se afirma). El DEX del build 1 es idéntico byte a byte en tamaño al del APK del 2026-12-02.
- `shrinkResources` quedó apagado a propósito, para que una rotura se pueda atribuir a R8.
- **R8 corrió con `-dontoptimize`**: viene de `proguard-android.txt` (`build.gradle:124`, `getDefaultProguardFile(
"proguard-android.txt")`). Encoge y ofusca; no optimiza. Cambiarlo a `proguard-android-optimize.txt` es un paso del
  plan, con su propia medida.
- **Sin clases faltantes** (no hay `missing_rules.txt`; con AGP 8 una clase faltante hace fallar el build).
- **704 avisos de R8** (`grep -c "R8:"`: 683 en Amazon y 21 en `play-services-auth`), todos «Expected stack map table…» o «Invalid stack map table…» en
  `amazon-appstore-sdk-3.0.5.jar` y `play-services-auth-21.5.0`: «In later version of R8, the method may be assumed
  not reachable». Informativos hoy; los de `play-services-auth` caen en las clases de identidad (inicio de sesión con
  Google), por eso el recorrido del AVD hace un inicio de sesión nuevo.
- Las reglas que usó R8: `_scratch/S224-r8/mapping/configuration.txt` (más `seeds.txt` y `usage.txt`). Las de las
  bibliotecas (RevenueCat, Firebase, Reanimated, Worklets, Expo, Glide) llegan como reglas de consumidor; la única
  regla propia es la de Reanimated en `android/app/proguard-rules.pro`, que **no está en git**: el plan tiene que
  llevar las reglas por `expo-build-properties` o un config plugin, no a mano.

### 2.1 El recorrido en el AVD (`Pixel_9_Pro_Prueba`, emulator-5554, cuenta de prueba)

Antes: snapshot `s224-antes` (tenía el debug del 2026-12-02, firma de depuración). `install -r` del release lo rechazó
(`INSTALL_FAILED_UPDATE_INCOMPATIBLE`: el release firma con la llave de subida), así que se desinstaló. Al final se
volvió al snapshot (un `snapshot load` en caliente dejó el AVD «offline»; arrancado en frío con `-snapshot s224-antes`,
vuelve el debug del 2026-12-02). Logs y capturas: `_scratch/S224-r8/` (`logcat-*.txt`, `meminfo-*.txt`, `a*.png`,
`b*.png`).

| paso                                                             | control, sin R8                                                                                         | con R8 (`install -r` sobre el control, mismos datos)                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| arranque                                                         | onboarding de 5 pasos completo, inicio con el versículo del día                                         | arranque en frío: 1847, 2152 y 1988 ms (`am start -W`); el primero tras instalar, 3313                      |
| lector                                                           | Hebreos 10 con su barra (Audio, Inmersivo, Foco, Doble, Aa)                                             | Hebreos 10, igual                                                                                           |
| sync                                                             | inicio de sesión con Google (`signInWithCredential:onComplete:success`), «Sincronizado hace un momento» | **cerrar sesión e iniciar de nuevo**: `success`, «Sincronizado hace un momento»                             |
| memoria (`dumpsys meminfo`, en Ajustes tras el inicio de sesión) | TOTAL PSS 343 988 KB (Dalvik 33 692)                                                                    | TOTAL PSS 319 168 KB (Dalvik 17 856)                                                                        |
| logcat de la app                                                 | 0 `FATAL`/`ClassNotFound`/`NoSuchMethod`/`NoSuchField`                                                  | 0 de la app (pid 7303); 2 `NoSuchMethodException: hdeu.getScopes` de procesos de Play services (7901, 7792) |

- El arranque del control no se midió igual (un solo `am start` tras instalar, 612 ms, con el onboarding): **no hay
  comparación de arranque**. La memoria es una foto de un momento, no el P90 de Play.
- **Sin medir con R8:** el dinero (hoja de ofrenda y compra; pide el OK de Victor), el audio, los packs, un push de
  sync (solo se vio la bajada tras el inicio de sesión), el widget y las notificaciones. Se miran antes de publicar
  un build con R8.
- El inicio de sesión con Google funciona con la llave de SUBIDA instalada a mano (el SHA-1 está registrado).
- **La cuenta:** `vic7vidal7@…`, uid `QdLygjn7MEPGDGBQWgxAIxgrBbw2`, la cuenta de Google de PRUEBA (tester de licencias;
  `detail/S194e-emulador.md`). Lo que pudo subir a la nube: con una instalación nueva (sin favoritos, notas ni
  resaltados locales) y «Ya hay datos en tu cuenta» resuelto por el motor, a lo sumo la posición de lectura y
  preferencias del onboarding (idioma español, RVR1960, tema por defecto). El snapshot no deshace la nube; no se
  leyó Firestore para confirmarlo.

### 2.2 El plan (para antes del 2027-02-15)

1. Encender R8 en `app.json` con `expo-build-properties` (`android.enableMinifyInReleaseBuilds: true`), no en
   `gradle.properties` (lo genera el prebuild). La regla de Reanimated de `proguard-rules.pro` pasa a
   `extraProguardRules` del mismo plugin (o se comprueba que la regla de consumidor de Reanimated ya la cubre).
2. Recorrido completo en el AVD con un release con R8: dinero (con el OK de Victor), audio, packs, sync con push,
   widget, notificaciones, enlaces. Subir `mapping.txt` a Play con el AAB (los informes de fallos vienen ofuscados).
3. Medir aparte `proguard-android-optimize.txt` (sin `-dontoptimize`) y `shrinkResources`.
4. Memoria: el P90 sale de Android vitals; en el AVD, `dumpsys meminfo` en un recorrido fijo antes y después.

## 3. `R9-554`, Maven/Android (`e0d04ffe`)

**El grafo.** El bloque `<package>` (el classpath de EMPAQUETADO, no el de compilación) de
`android/app/build/intermediates/incremental/lintVitalAnalyzeRelease/release-artifact-dependencies.xml`. Gradle no lo
reescribió en el build de hoy (la tarea quedó al día: es del 2026-12-02), así que se cotejó con
`./gradlew :app:dependencies --configuration releaseRuntimeClasspath` de hoy (`_scratch/S224-lic/deps-hoy.txt`): las
268 coordenadas están; las diferencias son de forma (módulos KMP que se resuelven a su variante `-android`/`-jvm`,
BOMs, y la sustitución `com.facebook.react:hermes-android` → `com.facebook.hermes:hermes-android`). Los 21 módulos
nativos locales (`:@@:`) son paquetes npm y ya están en la lista JS (el generador falla si uno falta). Los dos
`devDependencies` que la 197 vio compilados (slider y clipboard) ya no están en el grafo.

**Las licencias.** Gradle no guarda los `.pom` en su caché (0 de 929 artefactos): el generador los baja con `--fetch`
de los mismos repositorios (Google Maven, Maven Central, JitPack) a `node_modules/.cache/android-licenses/poms`, o los
lee del `local-maven-repo` de Expo. Las 268 tienen licencia en su pom (8 por un pom padre: `licenseFrom`), copiada
literal y con su `<url>` (`licenseUrl`).

**Los textos, solo de archivos.** (1) los del `.aar`/`.jar` (y sus jars anidados); (2) si no hay, los del paquete npm
dueño del `local-maven-repo`; (3) si no hay y la licencia es Apache 2.0, el texto de Apache 2.0 copiado de una
biblioteca del grafo (`LICENSE.txt (Apache License 2.0, copia de androidx.activity:activity-compose:1.11.0)`).
El `third_party_licenses.txt` de los SDK de Google (hasta 868 KB cada uno, 8,8 MB en total) se parte por los offsets
de su `.json` y va a «Aviso», un bloque por texto distinto con los nombres de los componentes: son las licencias de lo
que el SDK trae, no sus condiciones. Un `LICENSE` idéntico byte a byte a ese `.txt` no se repite. El JSON pesa 1,1 MB.

**Resultado (medido en el JSON):** 268 bibliotecas; 203 con texto de licencia; 41 MIT/BSD/Go sin archivo de texto
(Fresco 24, React Native, Hermes, Yoga, RevenueCat 3, Expo router y ui, protobuf, re2j, bolts, avif, brotli, pika,
infer, animal-sniffer, datastore-protobuf); 24 con condiciones propias que no son de código abierto (Google 23:
`Android Software Development Kit License`, `Play Core…`, `Play Integrity…`; Amazon 1: `Program Materials License`),
nombradas, sin texto. **No cubre** el código C/C++ que viaja dentro de los `.so` de React Native.

**La receta, probada:** `node scripts/build-android-licenses.js --fetch --poms <carpeta vacía> --out <tmp>` bajó 252
poms y dio un JSON idéntico byte a byte al del commit. **Sin compuerta automática:** el JSON no se puede recalcular en
jest (pide `android/` y la caché de Gradle); queda como compuerta en `detail/LANZAMIENTO.md` (regenerar tras cambiar
una dependencia nativa).

**En el dispositivo** (AVD Prueba, el debug del 2026-12-02 con el JS de Metro de esta rama): «985 componentes» (4 +
713 + 268) y el `scopeNote` nuevo; `com.google.firebase:firebase-auth` (19 bloques, uno de 331 KB) abre en ~4 s y se
desplaza hasta abajo sin ANR ni caída, pero `gfxinfo` dio un percentil 99 de GPU de 4950 ms (algún cuadro de ~5 s,
probablemente al pintar el bloque gigante): partir los bloques largos o virtualizarlos es una mejora posible, no
medida en release. `androidx.core:core` muestra su `LICENSE.txt`; `com.facebook.fresco:fresco`, «MIT · Sin texto en el
paquete». Capturas: `_scratch/S224-r8/c*.png`.

**Prueba:** `__tests__/s224-r9-554-maven.test.tsx` (10 casos: el bloque `<package>`, los dos nombres de autolinking,
el pom padre, el corte por bytes, la consistencia del JSON, los avisos de Google en «Aviso», y la pantalla). Revert
por pieza de la pantalla: caen 3 (el conteo, `androidx.core:core` y `play-services-base`); `git diff` vacío.
