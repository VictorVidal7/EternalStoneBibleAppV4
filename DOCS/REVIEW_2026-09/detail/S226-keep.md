# Sesión 226: las reglas `-keep` de optimize, los textos del C/C++ de los `.so` y la pantalla de licencias (2026-12-14)

Principal Opus 5.5 (`high`), Fable de asesor. Rama `fix/s226-keep` desde `main` = `96def972` (CI verde, 369 + 368).
Agentes locales: 9 (8 Opus, 1 Fable). Claude Duet: I y K (autores), M (lector); Victor las cargó a mano.

## 1. Decisiones de Victor (AskUserQuestion)

- Optimize se queda, con la regla de `mHybridData` (recomendada).
- Build y pantalla de licencias: «si se puede todo, de una vez todo», con el asesor. El asesor: todo sí salvo R2 de la D
  (`TaskInterface`/`reload`, solo el inspector de depuración: descartada con ese porqué).
- Los 20 npm sin fuente en la versión exacta: quedan sin texto.
- El ícono de la notificación (hallazgo de esta sesión): la silueta monocroma (`2d03a128`).
- **El reembolso de la compra de prueba lo hice yo, a pedido de Victor** («Favor de proceder con el reembolso tú»):
  Play Console, pedido `GPA.3301-3434-6071-76485` (Test: Offering, `ofrenda_1`, MXN 17.00, 15 dic 01:19 UTC) →
  «Reembolsado», 100 %, motivo por defecto, **sin** «Quitar el derecho de acceso» (la cuenta conserva los extras).
  Quedan dos pedidos «Procesado» del 20/8/2026 sin tocar: «Test: Donación $1.99» (MXN 34) y «Ofrenda $0.99» (MXN 17,
  sin el prefijo «Test»): para Victor.

## 2. Las reglas `-keep` (`5e73f1a6`, `8a6219c1`)

`app.json` → `expo-build-properties`: `enableShrinkResourcesInReleaseBuilds: true` y `extraProguardRules` con 7 reglas:

| miembro                                                      | lo arma C++ en                    | sin la regla                                  | fuente                     |
| ------------------------------------------------------------ | --------------------------------- | --------------------------------------------- | -------------------------- |
| `WorkletNativeRuntime.mHybridData`                           | fbjni (`cthis()`)                 | quitado (optimizado), renombrado (sin optim.) | Duet D (R1); agente Fable  |
| `JavaScriptEvaluateException(String,String)`                 | `JavaScriptRuntime.cpp`           | quitado en los dos                            | agente de R8 de la 225     |
| `InvalidConvertibleException(String)` (expo-sqlite)          | `NativeStatementBinding.cpp:167`  | quitado en los dos                            | agente de R8 de la 225     |
| `JavascriptException(String)` (RN)                           | `JMessageQueueThread.cpp:38-42`   | incrustado: sin `<init>` (solo optimizado)    | agente Fable (binarios)    |
| `InvalidArgsNumberException(int,int,int)`                    | `Exceptions.cpp:46-51`            | incrustado (solo optimizado)                  | Fable y el revisor, aparte |
| `UnexpectedException(String)`                                | `Exceptions.cpp:40`               | hoy sobrevive porque Kotlin también lo llama  | revisor (cinturón)         |
| `SQLiteErrorException(String)` (cada error nativo de SQLite) | `expo-sqlite/.../Exceptions.h:36` | ídem                                          | revisor (cinturón)         |

- `JavascriptException` es el que importa: sin él, un error de JS que escapa de la cola llega a Crashlytics como
  `NoSuchMethodError`, sin el mensaje ni la pila. **`usage.txt` no ve los incrustados**: hay que mirar el DEX/mapping.
- Prueba `s226-r8-keep-rules` (el `expo-build-properties` real sobre la plantilla real de Expo con las props de
  `app.json`): cae sin cada tanda (2 de 2; luego 1 de 2 sin las dos de la segunda).
- Builds (x86_64, `-x uploadCrashlyticsMappingFileRelease`): las 7 en `configuration.txt` y en `seeds.txt` (build2);
  DEX 17 869 952 (2 archivos), APK 86 363 441. Salidas en `_scratch/S226-r8/build1..3/`.
- Prebuild (dos veces): solo cambió lo esperado (`proguard-rules.pro`, `gradle.properties`; después los 5
  `notification_icon.png`); `debug.keystore` restaurado.

## 3. Lo que miraron los agentes (re-verificado acá donde se dice)

- **Fable, JNI desde los binarios** (`_scratch/S226-l3/informe-l3.md`): 189 clases nombradas desde C++, 654 métodos
  `native`, 27 `Java_…`, 44 campos `HybridData`. R1 y R2 ya estaban rotos SIN optimizar (renombrados). N1/N2 nuevos
  (arriba). Confirmado acá en el mapping del build1.
- **161 enum desarmados**: dos lecturas independientes coinciden, ninguno en riesgo: el agente local por los binarios
  (`_scratch/S226-lb/`: 0 nombres en `.so`, bundle, resto del APK; `valueOf` reescrito por R8, comprobado con dexdump)
  y Duet M por las fuentes publicadas (`S226-duet/respuesta-m/`).
- **`shrinkResources`** (`_scratch/S226-la/`): 931 recursos y 128 archivos fuera, todos internos de bibliotecas;
  modo seguro (`getIdentifier present: true`); `raw/keep.xml` protege los 55 assets del JS; notificación, widget,
  splash, Firebase y Billing siguen. Sin reglas nuevas.
- **Revisor del commit** (`5e73f1a6`): sintaxis y alcance correctos; encontró `InvalidArgsNumberException` por su
  cuenta y los dos «cinturón».

## 4. El recorrido en el AVD (`Pixel_9_Pro_Prueba`)

Snapshot `s225-antes`, `-no-snapshot-save`; release instalado sobre desinstalación; logcat continuo desde ANTES del
primer arranque, sin `logcat -c` (`S226-r8/logcat-s226-todo.txt`; filtro por todos los pids de la app:
`_scratch/S226-logapp.sh.txt`). Build1 (3 reglas + shrink), luego build2 (7 reglas) y build3 (ícono) con `install -r`.

- Onboarding, lector (Juan 3), audio (resalta palabra a palabra; pausa), enlace `verse/John/3?verse=16`, inicio de
  sesión con Google («Sincronizado hace un momento»; los extras vuelven solos), hoja de donación (4 precios, sin
  donar), licencias (971 componentes), widget (colocado desde el launcher: «VERSE OF THE DAY», Hebrews 12:2; el toque
  abre Hebreos 12).
- **Una notificación llegando, medida por primera vez:** «Versículo del día» a las 06:00; `cmd alarm set-time` (sí
  funciona sin root) a 06:59 → a las 07:00 llegó «📖 Versículo del día · Hebreos 12:2» con el texto. El ícono chico
  era un cuadro blanco (PNG RGB sin alfa, igual byte a byte que en la 225: no es R8) → `2d03a128`; con build3 y el
  día siguiente: «Hebreos 13:5» con la «ES» sobre el círculo. Reloj devuelto a la hora real.
- logcat de la app: 0 `FATAL`, `NoSuchMethod*`, `NoSuchField*`, `ClassNotFound`, `NoClassDefFound`,
  `Resources$NotFoundException`, `UnsatisfiedLink`; 0 ANR.
- **Sin medir:** «Restaurar» (solo aparece en la hoja de ofrenda sin extras; la cuenta los tiene), la compra con
  optimizado (ídem).

## 5. Licencias (`R9-554`)

- **Duet I** (autor; `a84599d9`, `dff6d37c`): `manifestTexts` (una función para las dos listas) acepta `files: [...]`;
  `fb-dotslash` 0.5.8 con MIT y Apache; Bolts 1.4.0 con su `PATENTS`; manifiesto nuevo
  `scripts/native-license-texts/MANIFEST.json` (30 componentes C/C++, 23 textos, solo raw de GitHub). Revisor (Opus,
  sin mi lectura): las 27 URL dan 200 y el sha256 del manifiesto y del archivo; 4 P3 → al agente de huecos.
- **Agente de huecos** (Opus; `5d522a1d` a `a91959f9`, re-verificados acá: `git log` en su worktree y cherry-pick):
  un archivo puede ser un **recorte exacto** de un fuente (`lines`, `sourceSha256`; decisión mía, reversible, a la
  pregunta de Duet I: dtoa, ConvertUTF, MD5, regex, regstrlcpy, divsufsort, ThreadSafeQueue y SQLite solo tienen el
  aviso en la cabecera); el rótulo conserva la ruta bajo la raíz (icu ya no se lee como mini_chromium); solo lo que
  llevan los `.so` ARM (fuera `dav1d-x86inc`; dav1d = `1.4.2-15-g2355eeb`, la del binario; libyuv = 1895, la del
  binario; el zlib del Neon de libjpeg-turbo; libc++ estática en 8 `.so` + la de avif, NDK r25c); `cpufeatures`;
  LSS (googlesource, base64 decodificado); giflib (sourceforge); aviso si el `from` de un componente deja el build.
  `000d5c9a` (acá): `cpufeatures` solo en `libavif_android.so` (el v7a de webp no lo lleva: 0 cadenas).
- **Verificación de los textos** (agente L1): los 51 sha256 del informe D re-bajados, 51 coinciden; 25 archivos nuevos.
  **ARM** (agente L2): los mismos `.so` en las tres ABI; en ARM entran el Neon de libjpeg-turbo (zlib), el asm de
  dav1d y cpufeatures.
- **Duet K** (autor; `903397c1`, `c467476b`, `bf709f41`): H5 («solo aviso»), H6 (`licenseUrl` como enlace solo
  `https:`, `licenseFrom`), `nativeIn`/`nativeFrom`. Revisor (Opus): 4 bajos → `fc249672` (acá): H4 (la `scopeNote`
  nueva, abajo), el enlace con el área táctil de 48 dp (medía ~23), «Licencia indicada por el paquete padre…», y las
  pruebas que faltaban (Glide con dos URL, un `# Sesión 226: las reglas `-keep`de optimize, los textos del C/C++ de los`.so` y la pantalla de licencias (2026-12-14)

Principal Opus 5.5 (`high`), Fable de asesor. Rama `fix/s226-keep` desde `main` = `96def972` (CI verde, 369 + 368).
Agentes locales: 9 (8 Opus, 1 Fable). Claude Duet: I y K (autores), M (lector); Victor las cargó a mano.

## 1. Decisiones de Victor (AskUserQuestion)

- Optimize se queda, con la regla de `mHybridData` (recomendada).
- Build y pantalla de licencias: «si se puede todo, de una vez todo», con el asesor. El asesor: todo sí salvo R2 de la D
  (`TaskInterface`/`reload`, solo el inspector de depuración: descartada con ese porqué).
- Los 20 npm sin fuente en la versión exacta: quedan sin texto.
- El ícono de la notificación (hallazgo de esta sesión): la silueta monocroma (`2d03a128`).
- **El reembolso de la compra de prueba lo hice yo, a pedido de Victor** («Favor de proceder con el reembolso tú»):
  Play Console, pedido `GPA.3301-3434-6071-76485` (Test: Offering, `ofrenda_1`, MXN 17.00, 15 dic 01:19 UTC) →
  «Reembolsado», 100 %, motivo por defecto, **sin** «Quitar el derecho de acceso» (la cuenta conserva los extras).
  Quedan dos pedidos «Procesado» del 20/8/2026 sin tocar: «Test: Donación $1.99» (MXN 34) y «Ofrenda $0.99» (MXN 17,
  sin el prefijo «Test»): para Victor.

## 2. Las reglas `-keep` (`5e73f1a6`, `8a6219c1`)

`app.json` → `expo-build-properties`: `enableShrinkResourcesInReleaseBuilds: true` y `extraProguardRules` con 7 reglas:

| miembro                                                      | lo arma C++ en                    | sin la regla                                  | fuente                     |
| ------------------------------------------------------------ | --------------------------------- | --------------------------------------------- | -------------------------- |
| `WorkletNativeRuntime.mHybridData`                           | fbjni (`cthis()`)                 | quitado (optimizado), renombrado (sin optim.) | Duet D (R1); agente Fable  |
| `JavaScriptEvaluateException(String,String)`                 | `JavaScriptRuntime.cpp`           | quitado en los dos                            | agente de R8 de la 225     |
| `InvalidConvertibleException(String)` (expo-sqlite)          | `NativeStatementBinding.cpp:167`  | quitado en los dos                            | agente de R8 de la 225     |
| `JavascriptException(String)` (RN)                           | `JMessageQueueThread.cpp:38-42`   | incrustado: sin `<init>` (solo optimizado)    | agente Fable (binarios)    |
| `InvalidArgsNumberException(int,int,int)`                    | `Exceptions.cpp:46-51`            | incrustado (solo optimizado)                  | Fable y el revisor, aparte |
| `UnexpectedException(String)`                                | `Exceptions.cpp:40`               | hoy sobrevive porque Kotlin también lo llama  | revisor (cinturón)         |
| `SQLiteErrorException(String)` (cada error nativo de SQLite) | `expo-sqlite/.../Exceptions.h:36` | ídem                                          | revisor (cinturón)         |

- `JavascriptException` es el que importa: sin él, un error de JS que escapa de la cola llega a Crashlytics como
  `NoSuchMethodError`, sin el mensaje ni la pila. **`usage.txt` no ve los incrustados**: hay que mirar el DEX/mapping.
- Prueba `s226-r8-keep-rules` (el `expo-build-properties` real sobre la plantilla real de Expo con las props de
  `app.json`): cae sin cada tanda (2 de 2; luego 1 de 2 sin las dos de la segunda).
- Builds (x86_64, `-x uploadCrashlyticsMappingFileRelease`): las 7 en `configuration.txt` y en `seeds.txt` (build2);
  DEX 17 869 952 (2 archivos), APK 86 363 441. Salidas en `_scratch/S226-r8/build1..3/`.
- Prebuild (dos veces): solo cambió lo esperado (`proguard-rules.pro`, `gradle.properties`; después los 5
  `notification_icon.png`); `debug.keystore` restaurado.

## 3. Lo que miraron los agentes (re-verificado acá donde se dice)

- **Fable, JNI desde los binarios** (`_scratch/S226-l3/informe-l3.md`): 189 clases nombradas desde C++, 654 métodos
  `native`, 27 `Java_…`, 44 campos `HybridData`. R1 y R2 ya estaban rotos SIN optimizar (renombrados). N1/N2 nuevos
  (arriba). Confirmado acá en el mapping del build1.
- **161 enum desarmados**: dos lecturas independientes coinciden, ninguno en riesgo: el agente local por los binarios
  (`_scratch/S226-lb/`: 0 nombres en `.so`, bundle, resto del APK; `valueOf` reescrito por R8, comprobado con dexdump)
  y Duet M por las fuentes publicadas (`S226-duet/respuesta-m/`).
- **`shrinkResources`** (`_scratch/S226-la/`): 931 recursos y 128 archivos fuera, todos internos de bibliotecas;
  modo seguro (`getIdentifier present: true`); `raw/keep.xml` protege los 55 assets del JS; notificación, widget,
  splash, Firebase y Billing siguen. Sin reglas nuevas.
- **Revisor del commit** (`5e73f1a6`): sintaxis y alcance correctos; encontró `InvalidArgsNumberException` por su
  cuenta y los dos «cinturón».

## 4. El recorrido en el AVD (`Pixel_9_Pro_Prueba`)

Snapshot `s225-antes`, `-no-snapshot-save`; release instalado sobre desinstalación; logcat continuo desde ANTES del
primer arranque, sin `logcat -c` (`S226-r8/logcat-s226-todo.txt`; filtro por todos los pids de la app:
`_scratch/S226-logapp.sh.txt`). Build1 (3 reglas + shrink), luego build2 (7 reglas) y build3 (ícono) con `install -r`.

- Onboarding, lector (Juan 3), audio (resalta palabra a palabra; pausa), enlace `verse/John/3?verse=16`, inicio de
  sesión con Google («Sincronizado hace un momento»; los extras vuelven solos), hoja de donación (4 precios, sin
  donar), licencias (971 componentes), widget (colocado desde el launcher: «VERSE OF THE DAY», Hebrews 12:2; el toque
  abre Hebreos 12).
- **Una notificación llegando, medida por primera vez:** «Versículo del día» a las 06:00; `cmd alarm set-time` (sí
  funciona sin root) a 06:59 → a las 07:00 llegó «📖 Versículo del día · Hebreos 12:2» con el texto. El ícono chico
  era un cuadro blanco (PNG RGB sin alfa, igual byte a byte que en la 225: no es R8) → `2d03a128`; con build3 y el
  día siguiente: «Hebreos 13:5» con la «ES» sobre el círculo. Reloj devuelto a la hora real.
- logcat de la app: 0 `FATAL`, `NoSuchMethod*`, `NoSuchField*`, `ClassNotFound`, `NoClassDefFound`,
  `Resources$NotFoundException`, `UnsatisfiedLink`; 0 ANR.
- **Sin medir:** «Restaurar» (solo aparece en la hoja de ofrenda sin extras; la cuenta los tiene), la compra con
  optimizado (ídem).

## 5. Licencias (`R9-554`)

en los datos, los 48 dp, H4): cada una cae sin su pieza.

- `59a4b708`: `androidLicenses.json` regenerado sobre el build de la 226: 274 (243 Maven + 31 C/C++, los 31 con
  texto), 248 con texto, 102 textos (eran 57); solo cambia Bolts; ningún texto viejo cambia; dos corridas, mismo
  contenido. En el AVD (build4): 1002 componentes, la nota nueva, `sqlite 3.50.3` con «Código C/C++ incluido en
  libexpo-sqlite.so (de expo-sqlite 57.0.1)» y su recorte; Glide con sus dos URL como texto; log 0 errores.
- **Duet M** (lector) y el agente local: los 161 enum, sin riesgo (§3).
- Quedan sin texto 20 npm (decisión de Victor) y 2 Maven sin versión fijable (de la 225).

**La `scopeNote` nueva** (H4; Victor la ve antes del merge): «Esta es la lista de los componentes que usa la app y la
licencia que declara cada uno: los de JavaScript, a partir de sus dependencias; las bibliotecas nativas de Android, a
partir de lo que resuelve el build; y el código C/C++ de terceros que va dentro de ellas. El texto de cada licencia
viene del propio paquete cuando lo trae; si no, del repositorio del proyecto en esa misma versión (a veces, el aviso
de la cabecera de su código), o es la copia del texto de Apache 2.0 de otra biblioteca: cada texto dice de dónde
viene. […] se indica su nombre y, cuando la hay, la página donde se pueden leer.»

## 6. Agentes de la sesión (medir antes y después)

| agente                 | modelo | resultado                                                |
| ---------------------- | ------ | -------------------------------------------------------- |
| L1 textos de licencia  | Opus   | 51/51 sha256; 25 archivos nuevos (huecos)                |
| L2 ARM contra x86_64   | Opus   | 3 componentes que faltaban para ARM                      |
| L3 JNI desde binarios  | Fable  | N1 y N2 (reglas nuevas); R1/R2 rotos también sin optim.  |
| LA `shrinkResources`   | Opus   | nada en riesgo (confirmó)                                |
| LB 161 enum            | Opus   | nada en riesgo (confirmó)                                |
| C revisor del commit   | Opus   | `InvalidArgsNumberException` (mismo que L3) + 2 cinturón |
| revisor de I           | Opus   | 4 P3 (rótulos, ABI, zlib, libc++)                        |
| revisor de K           | Opus   | 4 bajos (pruebas, 48 dp, redacción)                      |
| N2 huecos de los `.so` | Opus   | 6 commits: los 31 componentes con texto                  |

Victor, tras un video sobre las reglas de prompting de Anthropic: agentes «los que hagan falta» (memoria
`essb-agentes-y-duet-al-maximo`).
