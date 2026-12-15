# Sesión 229: M1 a M3 de Duet P sobre la 227 y el merge de la 226 + 227 (2026-12-15)

Principal Opus 5.5 (`high`), Fable de asesor. Rama `fix/s227-licencias` (lleva la 226). Victor pidió «muchísimos
agentes» y «muchísimo Duet». Trabajo real: dos carriles de código que no se pisan (manifiesto nativo y pruebas, por
un lado; `scopeNote`, su prueba y el comentario del generador, por otro). Agentes locales: 3 (M3 y bajos, Opus;
M2 a ciegas, Fable; revisor, Opus). No más, porque todo lo demás choca en los mismos archivos. Claude Duet: S
(autora y lectora de la `scopeNote`, compite con el agente) y R (revisora de los arreglos), paquetes en
`_scratch/S229-duetS/` y `_scratch/S229-duetR/`; Victor los cargó a mano.

## 1. Victor

- **Keystore (§8 de la 228):** «Las dos hechas». Borró el adjunto `android-app-build.gradle.txt` de Duet y cambió la
  contraseña del keystore de subida.

## 2. M1: cpufeatures es el del NDK r27 (`48a86c62`)

- **Medido en la 229:** `git ls-remote https://android.googlesource.com/platform/ndk` da `refs/tags/ndk-r27^{}` =
  `9652d012` (`ndk-r27b^{}` = `0bc34bb2`). El tag existe (la consulta de la 228 volvió vacía; la causa no se midió).
- **Archivos:** en `9652d012`, `cpu-features.c` (`1b8a88eb`), `.h` (`f4989fab`), `NOTICE` (`c870d52f`) y
  `Android.mk` (`31b87682`) son byte a byte los de r27b y los del NDK 27.0.12077973 instalado (y del 27.1). El
  recorte 1-27 sigue en `4102cd5a`.
- **El arreglo:** clave y versión `ndk-r27`, la URL y el archivo con `9652d012` (renombre al 100 %). El JSON solo
  cambia en la versión y el rótulo.
- **La prueba nueva, `__tests__/s229-native-version-from.test.ts`:**
  - La versión `ndk-rNN[x]` es la misma release que nombra el `from`, como token entero (`r27` es prefijo de `r27b`).
  - Sus textos de platform/ndk vienen del commit de ese tag (una tabla con lo medido).
  - Vista fallar: sobre `ad0862f5` cae la del `from`; con la versión nueva y la URL vieja cae la del commit.

## 3. B6: la libc++ de avif, medida en su NDK (`cceb3656`)

El `libc++_shared.so` (sysroot, aarch64) del NDK 27.0.12077973 nombra `llvm-project d8003a45`, igual que el del
27.1.12297006. El `.so` de avif no trae commit propio: la medida es la de su NDK. Solo cambia el comentario de la
prueba.

## 4. M2: cpufeatures sigue `BSD-2-Clause` (`f0562a64`)

- **El asesor primero dijo:** volver el NOTICE «por cautela».
- **Un agente Fable, a ciegas** (sin esa recomendación), dijo: solo BSD-2. Lo compilado es BSD-2; el NOTICE es un
  Apache genérico de 2016 (`89f247e2`, puesto en bloque en tres carpetas); a lo sumo sería `OR`, no `AND`.
- **Con la evidencia del Fable, el asesor cambió:** `AND Apache-2.0` haría falsa la `scopeNote` («la que indican sus
  archivos»), y P pedía volver el NOTICE solo si no había evidencia.
- **Verificado acá, con curl en `9652d012`:** el NDK empaqueta ese NOTICE como aviso del módulo
  (`PackageModule.default_notice_path`, `ndk/builds.py:378-379`; `CpuFeatures` no define otro,
  `ndk/checkbuild.py:1064-1067`). Pero el único fuente C de la carpeta es `cpu-features.c` (con su `.h`), y los dos
  llevan la cabecera BSD-2 de AOSP 2010. Ninguno menciona Apache.
- **La historia de 2016 y 2018 (`89f247e2`, `15b8cae3`)** queda como dato del agente: no la verifiqué.
- **Dónde quedó escrito:** en el `note` del archivo en el manifiesto y en el comentario de la prueba. Se corrigió
  la frase inexacta de la 227, «el de la raíz».
- **Sin prueba nueva:** el dato no cambia.

## 5. M3 y los bajos: la `scopeNote` (`3f7f2452`, `98d504df`, `7e33f60e`, `8f88a86a`)

- **Agente Opus** (`3f7f2452`, `98d504df`): M3 («dentro de los archivos .so de la app»), B1 («(o su paquete
  padre)»), B2, B4 (H4 atada a los datos: `soOnly`, `fromNpm`, `parent`, `noticeOnly`) y B5 (el comentario del
  generador, también la regla 4).
- **Duet S** (`_scratch/S229-duetS/respuesta-s/informe-s229s.md`): una nota más corta y llana (23 palabras por frase
  contra 34), medida cláusula por cláusula contra los tres JSON.
- **Conciliada** (`7e33f60e`): la de Duet S, con dos cambios. Vuelve «que no son de código abierto» y «cuando lo
  hay» en el enlace; sale el conteo frágil «(en un caso, deducido)». La frase de las fuentes de iconos va antes de
  «En lo demás», para que la del título no sea falsa para sus 7 textos sin origen.
- **El revisor local (B1)** vio que la copia de Apache 2.0 no es ni «del paquete» ni «de un repositorio». En
  `8f88a86a` pasa a ser la tercera rama de la misma frase.
- **H4 fija la redacción y mira en los datos:** `undeclared` (un npm con `license: null`) y `apacheCopy` (las 121
  copias, solo a licencias Apache).
- **Vista fallar:**
  - con la nota anterior: 14 cláusulas en `7e33f60e` y `copy` en los dos idiomas en `8f88a86a`;
  - con el dato mutado: cae cada clave.

**La `scopeNote` final** (`src/i18n/translations.ts:4126` y `:10840`, en `85034975`; las dos frases del medio
cambiaron en `772c046a` por el M-a de Duet R, §8). Victor la vio entera en la pregunta del merge:

> Esta lista reúne los componentes de terceros de la app: los paquetes de JavaScript de los que depende, las bibliotecas de Android que lleva, el código C/C++ compilado en ella y sus fuentes de iconos. La licencia es la que declara cada componente (o su paquete padre) o, en el código C/C++, la que indican sus archivos; si no hay ninguna, se lee «Licencia no declarada». Las fuentes de iconos se agregaron a mano, con la licencia y el texto que publica cada proyecto. En lo demás, el texto viene del propio paquete o, si no lo trae, de un repositorio en una versión concreta (el del componente, o el del código del que proviene o se deduce que proviene) o, en algunas licencias Apache 2.0, de la copia que trae otra biblioteca. A veces es la cabecera de un archivo de código. Fuera de las fuentes de iconos, si el texto no es del paquete, su título dice de dónde sale. Si a un componente le falta el texto de su licencia, su fila lo indica. Algunas bibliotecas de Google y de Amazon tienen condiciones propias, que no son de código abierto: se muestran su nombre y, cuando lo hay, un enlace a ellas.

> This list gathers the app’s third-party components: the JavaScript packages it depends on, the Android libraries it carries, the C/C++ code compiled into it and its icon fonts. The license is the one each component (or its parent package) declares or, for the C/C++ code, the one its files indicate; if there is none, it reads “License not declared”. The icon fonts were added by hand, with the license and text each project publishes. For the rest, the text comes from the package itself or, if the package lacks it, from a repository at a specific version (the component’s own, or that of the code it comes from or is deduced to come from) or, for some Apache 2.0 licenses, from the copy another library carries. Sometimes it is the header of a source file. Except for the icon fonts, if a text is not from the package, its title says where it comes from. If a component lacks its license text, its row says so. Some Google and Amazon libraries have their own terms, which are not open source: their name and, when there is one, a link to them are shown.

## 6. URL y revisión

- **URL:** `node _scratch/S226-reverificar.cjs.txt` sobre `cceb3656`: 30 componentes, 46 de 46 archivos OK (con la
  URL nueva de r27). Los Maven no cambian en esta sesión.
- **Revisor Opus local**, sobre `98d504df` y `7e33f60e`, sin mis conclusiones: nada alto ni medio. Contra la fuente
  se sostienen M1, M2 («BSD-2 es correcto»), B6 y el comentario nuevo del generador. Todas sus mutaciones de M1
  caen; H4 cae en cada pieza; `tsc` da 0 errores. Bajos:
  - B1, arreglado en `8f88a86a`;
  - B2, «otro proyecto» cabe en «el código del que proviene»: no es falso;
  - B3, comentarios internos que dicen «native Android libraries» (no se ven en la app): quedan.
- **Duet R:** §8.

## 7. Agentes

| agente            | modelo | resultado                                                             |
| ----------------- | ------ | --------------------------------------------------------------------- |
| scopeNote y bajos | Opus   | `3f7f2452`, `98d504df` (cherry-pick, verificados en su worktree)      |
| M2 a ciegas       | Fable  | solo `BSD-2-Clause`; el NDK empaqueta el NOTICE como aviso del módulo |
| revisor           | Opus   | nada alto ni medio; B1 de la nota (arreglado)                         |

«¿Qué les estorbó?»:

- `cmd //c mklink` falla desde Git Bash (desde PowerShell anda).
- El informe de P no está en el worktree (`_scratch` no versionado).
- Gitiles `+log?format=JSON` da 302 a `google.com/sorry`; un clon sin blobs (`--filter=blob:none`) sirve.
- `ndk-r27` es un tag anotado: se pela con `^{commit}`.
- eslint ignora `build-android-licenses.js`; su `require('https')` de la línea 87 parece sin uso (no tocado).

## 8. Duet R (revisora; Opus 5.5; `_scratch/S229-duetR/respuesta-r/informe-s229r.md`)

Sobre el bundle de `98d504df` y los diffs de `7e33f60e` y `8f88a86a`; 21 mutaciones con jest real, suite completa
744/744 (9348 pasan, 1 saltada solo-Windows). **Nada alto.** M2: «defendible, no lo pude rebatir» (Apache-2.0 §4(d)
obliga a quien distribuye bajo Apache; el titular es el mismo). Lo que se hizo con cada hallazgo:

- **M-a (medio), arreglado en `772c046a`:** «solo el aviso de un archivo» era falso para los recortes que son la
  licencia entera (cpufeatures, dtoa, llvh-md5…) y chocaba con la etiqueta «solo aviso» → «la cabecera de un archivo
  de código» (los 18 `lines` empiezan en la cabecera: 1, 2, 9 o 10). La frase del título, falsa para los 7 textos
  de las fuentes salvo lectura generosa → empieza «Fuera de las fuentes de iconos».
- **B1, arreglado en `85034975`:** la prueba s229 no miraba el build del `from` («NDK r27b = 27.0.12077973» quedaba
  verde): tabla `NDK_BUILD` (Pkg.Revision de los NDK instalados) y prueba nueva, vista fallar.
- **B3 y B4, arreglados en `772c046a`:** regex para «que no son de código abierto» (ES y EN vistas caer) y la
  cabecera; `apacheCopy` usa `isApache2Only` del generador («Apache License 1.1» cae).
- **B7, en `85034975`:** el comentario del generador dice también la cuenta de líneas de un recorte.
- **B2:** los rastros de r27b que quedan son históricos o entradas de prueba de `manifestLabel`: quedan.
- **B5:** `soOnly` solo cae con el JSON editado a mano (el generador ya lo rechaza): queda como red.
- **B6:** la medida existe y es de esta sesión: `grep -a -o "d8003a45[0-9a-f]*"` sobre
  `ndk/27.0.12077973/toolchains/llvm/prebuilt/windows-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so`
  da `d8003a456d14a3deb8054cdaa529ffbf02d9b262` (igual en 27.1.12297006); Duet R no tenía los binarios.
- **B8:** el listado de la carpeta sí está medido (gitiles `?format=JSON` en `9652d012` y el NDK instalado: Android.mk,
  NOTICE, README.md, cpu-features.c, cpu-features.h), y el NOTICE de la raíz en `9652d012` da `c870d52f…` (curl de
  esta sesión). Duet R no los recibió.
- **No tomado ahora:** mostrar el NOTICE como `noticeTexts` sin tocar el SPDX (opción de R «por prudencia»): código
  nuevo sin revisar antes del merge; queda en CONTINUAR §8 como posible.

## 9. Validate y merge

- **Validate** sobre `85034975`, sin worktrees ni Metro: 744 suites y 9350 pruebas; lint 0 errores y 95 avisos;
  prettier limpio (la primera corrida cayó en prettier por este doc sin formatear, no por código).
- **Merge** con el OK de Victor («Merge y push (Recomendado)», con la `scopeNote` entera a la vista):
  `git merge --ff-only fix/s227-licencias`, `main` = `85034975` (48 commits sobre `96def972`), push hecho.
- **CI:** verde sobre `85034975` (run 49630171376): Lint & Type Check, Run Tests 1/2 (372 suites, 4515 + 1 saltada) y 2/2 (372 suites, 4834).
