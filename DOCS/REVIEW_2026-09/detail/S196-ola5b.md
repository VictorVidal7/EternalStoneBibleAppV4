# Sesión 196: la ola 5b (lo decidido al cerrar la 195)

Rama `fix/s196-ola5b` desde `main` = `49c2d555` (2026-11-30). Opus 5.5 principal, `high`. Todos los agentes Opus 5.5
`high`, con `isolation: "worktree"` (Victor: «sólo los que vayan con Opus, Fable por lo pronto no»). Lo que se arregla
lo decidió el orquestador por delegación de Victor (`CONTINUAR.md` §8, «CONTESTADO POR DELEGACIÓN», 2026-11-30).

Cierran: `R9-724` (la parte b; la a se aceptó), `R9-726`, `R9-715`; se suman a su marca `R9-644` y `R9-499`. Nuevos:
`R9-728`, `R9-729` y `R9-730` (P3). P1 + P2 = 4 (`R9-126`, `R9-135`, `R9-136`, `R9-663`); 50 abiertos de 730.

## 0. Cómo se corrió

- **Las reglas corregidas antes de lanzar** (`_scratch/S196-agente-reglas.md`, `S196-revisor-reglas.md`): sondas y
  scripts con `.txt` al final (en la 195, 13 `.cjs` sueltos tumbaron el primer `validate`), y el revisor escribe su
  avance en SU worktree (el aislamiento rechaza el principal, también con `cp`). El bucle de copia
  (`S196-copia.sh.txt`) trajo todo a `_scratch/S196-sondas/`. Funcionó: ningún agente intentó escribir en el principal.
- **Cinco carriles a la vez** (D1 a D5, sin archivos compartidos, medido con `uniq -d` sobre los diffs). Victor pidió
  pausar tras los carriles y dio el OK para seguir con revisores y correcciones.
- **Cuatro revisores** (A: D1+D2; B, de contenido: D3; C: D4+D5; D: la corrección D1x). Cuatro correcciones apiladas:
  D1x (el hueco de D1 y H1-H4 del revisor A), D1y, D4x y D5x (solo prueba: los huecos que midieron los revisores D y C).
  En total, 14 agentes Opus `high`, nunca más de 5 a la vez.
- **«Verla fallar»** (`_scratch/S196-verla-fallar.tsv`): todo commit con producción sale en 0 (su prueba cae sin él);
  los de solo prueba caen con las mutaciones que dice su mensaje.
- **El merge**: `--no-ff`, de a una, sin conflictos: D2 `42c7ef7c`, D3 `3eabc6f0`, D4 `a9b439a7`, D5 `7eb6ee10`; D1 con D1x y D1y
  `d14a470d` (el HEAD del código). A `main` con el OK de Victor: merge `a52558fa` (`--no-ff`), push el 2026-11-30, CI
  verde (run 46531694672). Cierre en la 196b: las 12 `worktree-agent-*`, sus worktrees y `fix/s196-ola5b`, borrados.

## 1. D1, `R9-724` (b): el cargador web — `95c1e80a`, `12eaeb16`, `13b76fd1`

- `95c1e80a`: en `data-loader.web.ts`, un pack con la bandera abajo que no llega (`WebPackFetchError`,
  `WebPackMismatchError`: nada escrito) se saltea si no es la versión que se lee (`@bible_version` si es RVR1960/WEB;
  sin elección, `@app_language`: en → WEB, es → RVR1960); si es la que se lee o no se sabe (nada guardado, KJV…),
  error como antes. `packLoadedKey` intacta. Un fallo al deserializar o insertar sigue en error.
- **El hueco** (lo vio el propio D1, por lectura; D1x lo MIDIÓ): el pack salteado dejaba sus filas a medias y WEB
  seguía ofrecida (`bundled`): `getChapter` servía texto mezclado como entero. Rompía «nunca texto a medias».
- `12eaeb16` (D1x): al saltear, el cargador BORRA las filas de esa versión de la base web (es caché: el arranque
  siguiente con red la reimporta) y la aparta por esta carga de página (lista con suscripción); `useBibleVersion.tsx`
  la saca de `availableVersions`; una importación posterior la devuelve. Si el borrado falla, error. Firma gemela vacía
  en `data-loader.ts` (nativo) por `tsc` y `webNativeModuleParity`. H3 del revisor A («Restablecer datos» en la misma
  sesión) no se alcanza en web: `settings.web.tsx` no monta `DataSettings` (revisor D); el caso de la prueba es una
  re-inicialización en la misma carga de página, lo que hace «Reintentar». Suma las filas H1 (deserializar/insertar ⇒ error) y H2 (KJV elegida ⇒ error) y corrige los
  comentarios de H4.
- Revisor A (sobre `95c1e80a`): nada bloquea; H1-H4. Revisor D (sobre `12eaeb16`): nada bloquea; midió con
  sql.js y el esquema web real que el `DELETE` no toca datos del usuario (0 triggers, 0 claves foráneas; notas,
  favoritos, subrayados y KJV intactos) y que en web solo el lector `.web.tsx` sirve texto (ante un capítulo vacío
  dice `couldNotLoadChapters`). Dos huecos de prueba (el `DELETE` que falla ⇒ error; `markSetAside(false)` sin
  manifiesto) y un comentario falso: D1y, ver abajo. Nuevo: `R9-730`.
- `13b76fd1` (D1y, solo prueba): el borrado que falla ⇒ error sin apartar nada; la re-inicialización sin manifiesto
  devuelve WEB al instante; la baja de la suscripción; el comentario falso de «Restablecer datos» corregido (el
  mensaje de `12eaeb16` lo repite: no se reescribe la historia).
- Nuevo `R9-730` (revisor D): con WEB apartada y el lector en español, pasar la interfaz a inglés deja RVR1960 sin
  aviso.
- Visto y no arreglado: `installedVersionIds` del provider no se relee tras el borrado (solo lo usa ManageVersions, para
  packs no `bundled`).

## 2. D2, `R9-644`: Océano claro — `1b0e082d`

- `primaryDark` de `ocean.light` a `#075985`. 24 parejas medidas con el tema real en 4,5 o más (tabla en
  `_scratch/S196-sondas/d2-parcial.md`).
- **Desviación aceptada:** la regla era «todo en 4,5 o no se commitea». Cuatro parejas fuera del tema siguen bajo 4,5:
  el enlace dentro de un versículo resaltado azul/morado/rosa/rojo (4,32/3,17/3,39/3,51; antes 3,39/2,48/2,66/2,76).
  El orquestador lo acepta: la regla era para no meter regresiones, todas mejoran, y el resaltado es un color fijo del
  usuario, no un fondo del tema. Va a `R9-728`. Victor puede cambiarlo (revertir es un commit).
- Revisor A: nada bloquea; leyó todo `git grep primaryDark` (con `.web.tsx`): nadie pone tinta oscura sobre él.

## 3. D3, `R9-726`: Niños — `cbaf79e9`

- La respuesta correcta en inglés de `david-goliath-q2`: «In the name of the LORD of Armies». Medido antes de
  escribir contra `assets/bible-seed.db`, fila 38766 (WEB, 1 Samuel 17:45): subcadena exacta, byte a byte. Solo esa
  línea; español, opciones y `correctIndex` iguales.
- Revisor B (contenido): nada bloquea; midió la fila por su cuenta; «LORD of hosts» ya no queda en código. Nota: la
  prueba pide subcadena, así que una respuesta recortada pasaría. No se corrige (decisión del orquestador: la cadena
  está medida entera y cualquier cambio a esa línea pasa por revisor de contenido).

## 4. D4, `R9-499`: el diario de oración — `e8d8556a`, `bfaaf777`

- Al editar, cambiar solo el tipo cuenta como escrito; tipo devuelto al de origen cierra sin preguntar (como
  `R9-563`); al agregar, el tipo no cuenta. Reusa «¿Descartar lo escrito?».
- `bfaaf777` (D4x): el caso de agregar, que el revisor C midió sin cubrir.
- Visto: «¿Descartar lo escrito?» suena raro cuando solo cambió el tipo (un texto propio iría en `translations.ts`).
  Cosmético; sin número.

## 5. D5, `R9-715`: la barra de estado — `4b644e79`, `8f43a51e`

- `src/components/ThemedStatusBar.tsx` (foco + `isDark`; `darkBackground` para el escenario oscuro del púlpito) en
  16 archivos, 22 renders; Inicio lo usa. No global en `app/_layout.tsx`. Decisiones del carril: el render principal
  de Logros (su `SafeAreaView` sin `edges` pinta `colors.background` arriba), fondo del tema en las cargas de
  `badges.tsx` y `version-comparison.tsx`, `useFocusEffect` vacío en el mock de 14 pruebas.
- Guarda estática `themedStatusBarEveryLightScreen.test.ts`: lista explícita + regla que atrapa una pantalla nueva;
  `KNOWN_UNCOVERED` con tres cargas (`R9-729`).
- `8f43a51e` (D5x): el púlpito real con escenario oscuro, y el esqueleto de Inicio (el revisor C midió ambos sin
  cubrir; el comentario de la guarda decía lo contrario).
- Revisor C: nada bloquea; ninguna cabecera oscura queda con íconos oscuros.

## 6. `npm run validate`

Una vez, sobre `d14a470d`: **VERDE.** tsc 0 errores; eslint 0 errores y 93 avisos (los de siempre); prettier limpio;
jest 585 suites, 6910 pruebas, todas pasan (`_scratch/S196-validate.out.txt`). Ningún script suelto en `_scratch`
tumbó el lint esta vez (las sondas, con `.txt`).

**CI en `main`** (merge `a52558fa`): run 46531694672, verde en Linux (node 24.22.3): Lint & Type Check, Run Tests
(585 suites; 6909 pasan y 1 saltada, de 6910) y Dependency Report.
