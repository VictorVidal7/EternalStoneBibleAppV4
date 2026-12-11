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

### 2.2 El plan (para antes del 2027-02-15)

1. Encender R8 en `app.json` con `expo-build-properties` (`android.enableMinifyInReleaseBuilds: true`), no en
   `gradle.properties` (lo genera el prebuild). La regla de Reanimated de `proguard-rules.pro` pasa a
   `extraProguardRules` del mismo plugin (o se comprueba que la regla de consumidor de Reanimated ya la cubre).
2. Recorrido completo en el AVD con un release con R8: dinero (con el OK de Victor), audio, packs, sync con push,
   widget, notificaciones, enlaces. Subir `mapping.txt` a Play con el AAB (los informes de fallos vienen ofuscados).
3. Medir aparte `proguard-android-optimize.txt` (sin `-dontoptimize`) y `shrinkResources`.
4. Memoria: el P90 sale de Android vitals; en el AVD, `dumpsys meminfo` en un recorrido fijo antes y después.
