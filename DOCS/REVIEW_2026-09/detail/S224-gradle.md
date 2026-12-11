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
- **683 avisos de R8**, todos «Expected stack map table…» o «Invalid stack map table…» en
  `amazon-appstore-sdk-3.0.5.jar` y `play-services-auth-21.5.0`: «In later version of R8, the method may be assumed
  not reachable». Informativos hoy; los de `play-services-auth` caen en las clases de identidad (inicio de sesión con
  Google), por eso el recorrido del AVD hace un inicio de sesión nuevo.
- Las reglas que usó R8: `_scratch/S224-r8/mapping/configuration.txt` (más `seeds.txt` y `usage.txt`). Las de las
  bibliotecas (RevenueCat, Firebase, Reanimated, Worklets, Expo, Glide) llegan como reglas de consumidor; la única
  regla propia es la de Reanimated en `android/app/proguard-rules.pro`, que **no está en git**: el plan tiene que
  llevar las reglas por `expo-build-properties` o un config plugin, no a mano.
