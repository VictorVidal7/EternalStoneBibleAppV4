# Sesión 206: el emulador para lo no medido de la 205, dos carriles que salieron de ahí y la lista de decisiones

Rama `fix/s206-ola12` desde `main` = `35f63859` (2026-12-03; CI verde, run 47215506347). Opus 5.5 principal
(`medium`). Victor pidió «muchos agentes»: 9 agentes de emulador (emu1 a emu9), 2 carriles con autor (dI2, dA; dos
rondas cada uno), 1 agente de lectura de código, 1 agente de la lista de decisiones (todos Opus `high`, en worktree) y
2 revisores Opus por la Console.

**Resultado:** **P1 + P2 = 2** (`R9-126`, `R9-136`); **30 abiertos de 825**. Cierra `R9-822` (nuevo, del emulador:
el enlace que pausa); `R9-821` vuelve a cerrarse (con letra grande fallaba: ronda 2 medida); se miden en el aparato
`R9-816`, `R9-817`, `R9-819`, `R9-803` (columnas) y `R9-807` (inglés). Nuevos abiertos: `R9-823`, `R9-824` (revB) y
`R9-825` (por lectura). `npm run validate` verde sobre `c064b440`: 649 suites, 8267 pruebas, 0 errores (93 avisos,
igual que la 205). El merge a `main` y el push, con el OK de Victor.

## 0. Cómo se corrió

- Reglas: `_scratch/S206-emu-reglas.md.txt`, `S206-agente-reglas.md`, `S206-revisor-reglas.md` (las de la 205 con la
  base nueva). Informes enteros: `_scratch/S206-sondas-emu{1..9}/emu*-informe.md` y `_scratch/S206-sondas/*-parcial.md`.
- Dos emuladores (techo 2, sin jest en el principal): `Medium_Phone` (emulator-5556, 1080 px ≈ 411 dp) y
  `Pixel_9_Pro` (emulator-5558, 1280×2856), con el APK debug del 2 de diciembre (después de los últimos cambios
  nativos, del 1). El Pixel_9_Pro tenía un APK de septiembre con otra firma: desinstalado del AVD e instalado el
  actual. Metro desde el principal: en `main` para emu1 a emu5, en `fix/s206-ola12` para emu6 a emu9.
- `R9-816`: un `throw` temporal en `changeHour` (sin commitear; `git checkout` y `git status` limpio después).
- Cada commit de arreglo, con `tools/revert-pieza.cjs.txt` en el worktree de su autor: `44e8743f`, `c8283358` y
  `7f43e2e5` salen 0; las rondas 2, rojas sin su pieza por `git apply -R` (`dI2-r2-*`, `dA-r2a-roja`, `dA-r2b-roja`).
- Revisores (`claude --bare -p`, `_scratch/S206-sdk.sh.txt`, Opus con tope): revA 2,10 USD (ronda 1 de dA), revB 1,08
  (ronda 2). **Total 3,18 USD** (quedan ~0,9 de 100; vence 2026-12-29). dI2 no tuvo revisor (6 líneas, leído por el
  orquestador; medido en el aparato).
- Ruido: Android mató la app una vez mientras la Play Store actualizaba WebView (emu2); el interruptor «Extras
  desbloqueados (solo desarrollo)» vuelve APAGADO tras cada arranque en frío (reproducible); Metro con los worktrees
  dentro del árbol rebundleó solo varias veces.

## 1. El emulador

| punto                              | agente | resultado                                                                                                                                                            |
| ---------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R9-818`                           | emu2   | **no alcanzable en el AVD**: la ventana de carga dura ~0,5 s y un toque a «Inmersivo» en ella se pierde; queda en jest                                               |
| `R9-819`                           | emu2   | se sostiene (gratis, «bound» desde «Audio»: la pausa calla; nada arranca ni reanuda)                                                                                 |
| `R9-817`                           | emu3   | se sostiene (dos toques a 25..191 ms: un solo arranque)                                                                                                              |
| la lista que se para por el enlace | emu3   | **nuevo: `R9-822`** (cualquier enlace con la app al frente pausa; capítulo o lista; navegar dentro no); causa confirmada (onNewIntent → background/active)           |
| `R9-821` inglés y letra grande     | emu1   | inglés 1.0 y 1.3 se sostiene; **español 1.3 gratis falla** («Avance / automát…») → carril dI2                                                                        |
| `R9-803` en columnas               | emu4   | se sostiene (noche, sepia `#4a3b28`, Océano)                                                                                                                         |
| `R9-807` en inglés                 | emu4   | se sostiene (texto exacto)                                                                                                                                           |
| «Cristo en este pasaje» en español | emu4   | diseño: la tarjeta sigue el idioma de la versión bíblica (`christLangForVersion`), no el de la interfaz                                                              |
| `R9-816`                           | emu5   | se sostiene (diario y oración: OFF, aviso encima del modal, hora nueva guardada, 0 avisos del tipo)                                                                  |
| dI2 ronda 1                        | emu6   | falla: parte la palabra a 1.3 y achica a 1.0                                                                                                                         |
| dA ronda 1                         | emu7   | falla: un enlace en el ~1 s tras cada fin de versículo pausa; HOME en ese hueco deja sonar ~0,75 s                                                                   |
| dI2 ronda 2                        | emu8   | se sostiene (es 1.3 gratis y premium, es 1.0 igual que la 205, en 1.3); a 1.5 «automá…»                                                                              |
| dA ronda 2                         | emu9   | se sostiene (6 de 6 enlaces dirigidos; HOME calla en la palabra siguiente; 0 ms fuera con el siguiente pedido; HOME y volver queda en pausa; pantalla apagada calla) |

Sin medir: `R9-808` (la Luz diaria no trajo «cf.»; no hubo presupuesto), los otros 4 tipos de `R9-816`.

## 2. Lo que entró

| carril | id       | commits                                                                        | revisor                   |
| ------ | -------- | ------------------------------------------------------------------------------ | ------------------------- |
| dI2    | `R9-821` | `44e8743f` (ronda 1), `b8923b4c` (ronda 2, la reemplaza)                       | sin revisor (6 líneas)    |
| dA     | `R9-822` | `c8283358`, `7f43e2e5`, `4a099f52`, `39114e9b`; ronda 2 `b1f17589`, `db943d40` | revA y revB: nada bloquea |

Merges en `fix/s206-ola12`: `620bc898`, `2b002c0f`, `3ed40c50`, `c064b440`. Qué hace cada uno: la marca de la sesión
206 en `BUGS.md`.

## 3. Decidido en esta sesión (reversible; `CONTINUAR.md` §8)

- **`R9-822`, la forma** (orquestador): sin reloj; el motor ocupado desde el pedido; 'background' arma, 'active'
  desarma, el próximo callback del motor asienta. **Cambia el diseño de `R9-426`** en tres puntos: en Android el
  corte llega en la palabra siguiente (medido: 51 a 564 ms) y no en el acto; HOME y volver antes de esa palabra (menos
  de ~0,5 s) sigue sonando; con un motor sin eventos de palabra el versículo termina fuera. Es el precio de que un
  enlace no pause: para la cola de JS las dos secuencias son iguales. Reversible (revertir los seis commits).
- **`R9-821`, ronda 2** (orquestador): tope de crecimiento 1.1 solo en la etiqueta de «Auto» con el par; «Escuchando»
  y «Escuchar» siguen la escala entera. A 1.5 se corta; acotar la pausa sería una decisión de accesibilidad.
- **Sin entrada:** tras asentar la pausa por `onDone`, ▶ repite el versículo terminado (igual que la base: sonda de
  dA en `35f63859`); el premium en Juan 3 tras «Cerrar reproductor» sigue «bound» (un solo botón; emu8, por lectura
  `listening = isPremium && audioBound`, probablemente a propósito).

## 4. Hallazgos nuevos

`R9-822` (cerrado), `R9-823` y `R9-824` (revB, P3, abiertos; `R9-824` previo), `R9-825` (por lectura, P3, abierto).

## 5. Para Victor

1. El merge de `fix/s206-ola12` a `main` y el push.
2. La lista de decisiones de los abiertos (`_scratch/S206-decisiones.md`; presentada en el chat): 12 piden su
   decisión, 10 esperan algo externo, 6 tienen dueño.
3. Si el cambio del diseño de `R9-426` (§3) le parece mal: se revierte.

## 6. No medido (a `detail/PENDIENTES-EN-VIVO.md`)

`R9-808`; `R9-816` en los otros 4 tipos; `R9-822` con otros intents (widget, aviso tocado) e iOS; `R9-821` en iOS;
`R9-825` (un enlace en el hueco entre capítulos).
