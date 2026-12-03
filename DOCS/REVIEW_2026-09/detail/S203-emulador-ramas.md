# Sesión 203: el emulador tras la ola 9 y las dos ramas aparte (dinero y reconexión)

Rama `fix/s203-ramas-aparte` desde `main` = `e8ff7c85` (2026-12-02; CI verde, run 47002221019). Opus 5.5 principal
(`high`). A mitad de sesión Victor pidió «todo lo que convenga con Fable; lo que no, con Opus»: autores y revisores de
dinero y sync con Fable; el emulador y la UI con Opus.

**Resultado:** las dos ramas aparte, medidas y unidas sobre `main` (merges `e5fb3d00` y `de7bde25`). Con el merge,
**P1 + P2 = 3** (`R9-126`, `R9-136`, `R9-803`): cierra `R9-135` (P1 y P2 sobre B, con B2). 6 hallazgos nuevos
(`R9-810`..`R9-815`, P3, abiertos): **35 abiertos de 815**. La compuerta de la reconexión pasó salvo una corrida de E6 (cuenta como pasada por delegación, §7); esa falla de una
corrida de E6 es de la base (`R9-810`, medida con `main` en el aparato). Merge a `main` y push por la delegación de Victor (§7).

## 0. Cómo se corrió

- Las dos ramas trajeron `main` con un ensayo de merge previo, sin conflictos: `828c2169` (dinero) y `2d2ee0d0`
  (reconexión). Reglas de agentes: `_scratch/S203-agente-reglas.md`, `S203-revisor-reglas.md` y
  `S203-emu-reglas.md.txt`; informes en orden: `_scratch/S203-informes.md`; los enteros en
  `_scratch/S203-sondas/*-parcial.md` y `_scratch/S203-sondas-emu{1,2,3}/`.
- Autores (Agent, `isolation: "worktree"`, Fable `high`): dD4 (B2), dS4 (investigación de E6), dS5 (la ronda de
  revS2), dD4b (la ronda de revD2). Cada commit de arreglo verificado con `tools/revert-pieza.cjs.txt`: `bfafbbd5`
  (4 rojas) y `881a6642` (2 rojas); el mutante de la bandera de revD2 sobre `639bcfc3`, re-medido por el orquestador:
  4 de 295 rojas. `881a6642` es, línea por línea, el prototipo medido por revS2 (`revS2-prototipo-failed.patch.txt`;
  solo cambian comentarios): sin segunda revisión.
- Revisores por el crédito de la Console (`claude --bare -p`, `_scratch/S203-sdk.sh.txt`, Fable): revS2 11,27 USD y
  120 turnos; revD2 10,32 USD y 82 turnos. **Total 21,59 USD** (quedaban ~41 de 100; vence 2026-12-29).
- Agentes de emulador (Opus `high`, `Medium_Phone` = emulator-5556, anónimo): emu1, emu2, emu3.
- El orquestador midió la compuerta y el dinero en `Pixel_9_Pro_Prueba` (emulator-5554, cuenta de prueba), con logs
  temporales sin commitear (`[R126]`, `[D135]`, `[M761]`, `[BUNDLE]`; scripts en `_scratch/S203-*log.cjs.txt`). N2
  («el otro aparato») escrito por REST con el OK de Victor (una vez): solo `users/{uid de prueba}/notes/{id}`, campos
  `note` y `updatedAt` (`_scratch/S203-fsput.cjs.txt`).
- Ensayo de la unión (worktree desechable): 58 suites de sync, respaldo, cuentas y offering, 1580/1580.
- Incidencia: Metro se degradó a las ~3 h (`/status` en 9,8 s) y sirvió un bundle viejo; se reinició y se agregó un
  log con el sha del bundle. La corrida de atribución de las 04:14 UTC se descartó y se repitió con el bundle
  verificado (§2).

## 1. Lo que entra (rama `fix/s203-ramas-aparte`)

| rama                       | commits de la 203                                                                     | revisor                                        |
| -------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `fix/s202-r9135-p1p2`      | merge de `main` `828c2169`; B2 `bfafbbd5`; ronda 2 `5816728b`, `a4ee2ec0`, `639bcfc3` | revD2: lista para el aparato; lo pedido, hecho |
| `fix/s202-r126-reconexion` | merge de `main` `2d2ee0d0`; `881a6642`, `cf0e0253`, `76cffce5`                        | revS2: lista para la compuerta; nada bloquea   |

- **B2** (`bfafbbd5`, lo que Victor decidió): en `requestLogIn`, una respuesta con extras entregada con el `logIn` en
  vuelo cuenta como «el anónimo tenía extras». revD2 corrió la sonda de 54 filas de revD en las dos puntas: cambia
  solo la fila 24 (base: dos cobros y extras apagados; B2: un cobro, restore como la cuenta, extras). Ningún camino
  nuevo cobra. La fila 5 por la puerta de B2: `R9-814`. La ronda 2 (dD4b): `heldLogIn` entrega el aviso antes de
  contestar (el mutante «la bandera en vez del contador» ahora cae), la prueba T3c (`nobodyMovedIt` aflojado al mismo
  uid) y 5 comentarios.
- **La ronda de revS2** (dS5): `881a6642`, la marca `failed` en `attachListener` (un `fromCache: true` de un listener
  que ya falló no vuelve a retener la cola; abierto por `de58da3a`); `cf0e0253`, S10, S4, S9 y S3b como pruebas (cada
  una cae con su mutación: M5, N2, M4/N1b, N4); `76cffce5`, el doc de `awaitsServer` y el comentario de la línea de
  `311344f2`.

## 2. La compuerta de la reconexión (`R9-126`) en el emulador

Criterio de revS: falla si un `cache=true` posterior al servidor no trae `cache=false` en 60 s con una escritura
confirmada en ese rato. Bitácora con los milisegundos: `_scratch/S203-sondas/e-bitacora.txt`; log:
`logcat-r126.txt`. El parche: E1 a E4 sobre `2d2ee0d0`; E5 y E6c sobre `76cffce5` (con `881a6642`; el log de E5
muestra `caughtUp=false` en el `cache=false` que sigue al `true`: la guarda sigue funcionando).

| paso                          | base (`main`)                                                            | parche                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E1 corte largo (60 s)         | —                                                                        | `cache=true` al instante; W en cola; al volver, `cache=false cambios=1` y la cola 1→0 SIN push; nube N2, pantalla N2, «Sincronizado»                   |
| E2 corte de 3 s               | —                                                                        | `cache=true` a 1,0 s; `cache=false` 2 s tras volver                                                                                                    |
| E3 wifi sin internet          | W `set` al instante; sube 50 s tras volver internet: **nube W sobre N2** | W retenida ~2 min sin push; `cache=false cambios=1` 32 s tras `reach=true`: **nube N2**                                                                |
| E4 `true` en línea            | —                                                                        | las 4 colecciones `true` juntas y `false` a los 75 ms; nota nueva: push a 54 ms; nota vieja: 48 ms                                                     |
| E5 reposo                     | —                                                                        | 30 min al frente sin eventos; en segundo plano `true` a los 6 s, sin `false` hasta volver (2,8 s); `force-idle` sin eventos; sin escrituras en el rato |
| E6 proceso muerto, nota nueva | —                                                                        | frío: caché (la original, más vieja que W) y servidor (N2): 0 push, 0 conflictos, nube N2                                                              |

- **E3 no es el E3 puro de revS:** sin root ni admin, el estado «wifi sin internet» se armó con un DNS privado
  inválido más un corte de 3 s en modo avión (el `net=false` sí apareció; el `cache=true` vino del corte). Distingue
  base de parche igual.
- **E6, la corrida que falló** (tras E1, nota Juan 3:16): «conflict detected» dos veces y push de W: nube W sobre N2.
  dS4 (Fable) lo reprodujo en jest con el motor de la base y el de la rama (24 de 25 filas iguales): la ventana de
  30 s toma la copia del otro que llega de la caché del arranque como «suya» (W quedó a 6,6 s del sello futuro de la N2
  de E1), y un conflicto nunca frena el push (`R9-161`/`R9-199`). **Medido en el aparato con `main`** (bundle
  verificado `[BUNDLE] e8ff7c85`, nota Juan 3:20, W a +11 s del sello de N): conflicto dos veces, push de W, nube W.
  Es `R9-810` (P3), de la base. Las corridas E6p2, E6b y E6base pasaron por LWW de la copia vieja (`R9-811`), no por
  la espera: no midieron la compuerta; E6c (nota nueva, W 87 s después de la original) sí.
- **La reconexión y `R9-810`:** el código del parche no está en el camino del conflicto, pero dS4 (fila A5) midió que
  tras una reconexión el parche SIEMPRE termina con la copia del otro aplicada, mientras que la base solo cuando el
  snapshot le gana a NetInfo (si no, sube W en el mismo E1, que es `R9-126`). O sea: tras un corte, el parche deja al
  teléfono en la precondición de `R9-810` más seguido que la base.
- **E5 sí dio un `true` en línea sin `false`:** en segundo plano las 4 colecciones quedaron en `cache=true net=true`
  10 minutos, y solo volver al frente lo cerró. Nada se escribió en ese rato: si la base confirma una escritura ahí,
  no está medido. Con el parche, una escritura retenida sube al volver (2,8 s) o en el arranque siguiente.
- Quedan conflictos de prueba en Ajustes de la cuenta de prueba (notas Juan 3:20 y 3:21).
- **No medido:** E4 con un respaldo restaurado con cuenta; una escritura hecha con la app en segundo plano (E5).
- **Para publicar** (además de E1 a E6): **E7**, volver de 10 min en segundo plano y editar enseguida (la edición
  sube tras el `cache=false`, sin pisar una N2 del otro); **E8**, una escritura hecha con la app en segundo plano (un
  aviso, el widget) y lo que hace al volver.

## 3. Dinero (`R9-135`) en el AVD

Estado de la cuenta de prueba al empezar (caché de RevenueCat del AVD, 02:27 UTC): SDK en la cuenta, sin extras
activos (el promocional venció el 2026-12-01), sin compras, alias anónimo `80d4…` (N).

- **El hueco:** caché de RevenueCat borrado y modo avión al «Running main»: P1 lee, la lectura cae, no enlaza
  («initialize failed» por la red, previo). Frío siguiente con red: P1 `logIn` en 1,37 s, sin restore (el anónimo no
  tenía extras); SDK en la cuenta.
- **5b con N en frío** (compra de prueba con el OK de Victor en el momento): con `main` y el caché borrado, el SDK en
  un anónimo nuevo (`a99c…`) con la cuenta en sesión; MX$17 (`ofrenda_1`, tarjeta de prueba) como anónimo: extras.
  Con P1+B2, en frío: el `logIn` vuelve sin extras en 1,57 s; el restore silencioso del primer segundo **contesta**
  en 1,6 s con los extras; el anónimo queda alias de la cuenta (panel de RevenueCat). **Parpadeo:** 1,69 s con los
  extras apagados, entre la respuesta del `logIn` y la del restore. El frío siguiente: sin `logIn`, extras.
- **Reembolso:** panel de RevenueCat, evento `8cec35bc` (03:18 UTC), «Refund» de MXN 17; verificado: «Was issued a
  refund», sin entitlements, total USD 0. Caché del AVD tras el reembolso (03:23 UTC): sin compras.
- 5b ejercitó P1 y el restore (`anonTenia=true`), no la condición propia de B2, que queda en jest.
- **No medido:** el `logIn` de P1 con la red cortada (revD #6); la fila 6 (pide una cuenta de Google nueva).

## 4. Lo NO medido de la 201 y lo de la 202 (UI)

| id                 | resultado                                                                                                                                            | quién       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `R9-799`           | pasa: el inmersivo pasa a 3:17 con la voz y se queda en Romanos; con «Auto» no retrocede; «Atrás» lo cierra con un toque (tarda 1,5-3,5 s con audio) | emu1        |
| `R9-771`           | pasa: la fila que suena sigue a la voz; el inmersivo abre en la que suena; con Romanos no hay fila marcada                                           | emu1        |
| `R9-798`           | «Pausar» al arrancar y el toque que pausa, pasan; W1: dos «Attempting to speak» a 3 ms (el residuo; se oye una vez)                                  | emu1        |
| `R9-794`           | pasa en sepia: la fila con 10 935 px rojos; la palabra encendida en la tinta del texto                                                               | emu2        |
| `R9-773`           | no se puede provocar: ningún versículo trae «palabra + espacio + dígitos»                                                                            | emu2        |
| `R9-789`           | pasa en es y en (intro y guía con «(cf. Lucas 24:27)»; Jn 5:39 recortada y entre comillas; `finishedBody` en inglés)                                 | emu2        |
| `R9-774`           | pasa en español (4 textos literales); en inglés pide WEB como versión: no medido                                                                     | emu2        |
| `R9-772`           | se sostiene: con WEB la voz va a Ro 14:24; Hch 8:37 → 8:38                                                                                           | emu3        |
| `R9-778`           | se sostiene (texto = `translations.ts` 5012)                                                                                                         | emu3        |
| `R9-770`           | se sostiene en 1 de 3 intentos (el refresh en vuelo no se pudo probar)                                                                               | emu3        |
| `R9-761`/`R9-781`  | con `font_scale` el motor viejo se desmonta 113 ms antes de que monte el nuevo: nunca dos montados (sostiene la opción 0)                            | orquestador |
| `R9-777`, `R9-765` | no medidos (presupuesto)                                                                                                                             | —           |

## 5. Hallazgos nuevos (cada uno con su entrada en `BUGS.md`)

`R9-810` (sync, el conflicto falso de la ventana de 30 s al arrancar con la caché; previo; dS4 propuso P3 con
argumento para P2: queda P3 por la delegación de sync, porque pide edición sin red a menos de 30 s de la copia del
otro más la muerte del proceso, y el conflicto se ve en Ajustes), `R9-811` (sync, LWW con el reloj del otro
adelantado), `R9-812` (sync, el re-flush tras un push fallido), `R9-813` (dinero, B2 no mira de quién eran los
extras; no medido en el aparato), `R9-814` (dinero, la fila 5 con sus dos puertas por B2; decide Victor) y `R9-815`
(audio, pausar y volver a «Audio» arranca en el versículo 1).

## 6. Decidido por delegación (reversible)

- **`R9-135` se marca arreglado** con el merge: las filas 1 y 2 las aceptó Victor; la 3 es previa; la 5 y sus puertas
  por B2 pasan a `R9-814`, que decide Victor.
- **`R9-126` sigue abierto:** la pieza 3 (el push en vuelo al caer) no está cubierta.
- **`R9-810` queda P3** (§5).
- **Sin segunda revisión de `881a6642`**: es el prototipo medido por revS2.

## 7. Para Victor: CONTESTADO POR DELEGACIÓN

Victor (2026-12-02): «de lo que me preguntas, lo dejo a la mejor consideración del advisor». Lo decidió el asesor, con
su porqué en `CONTINUAR.md` §8; Victor puede cambiarlo (el merge se puede revertir):

1. **La compuerta tuvo una falla (E6, una corrida de cuatro): cuenta como pasada.** La falla es de la base
   (`R9-810`); que el parche deje esa precondición más seguido es el parche aplicando la copia del otro, donde la base
   pierde N2; el `true` de E5 en segundo plano no es la fila dañina. Lo no medido bloquea publicar, no el merge.
2. **Merge a `main` y push** de `fix/s203-ramas-aparte`: sí (P1 + P2 de 4 a 3). Nada se publica.
3. **`R9-814`: la línea de `R9-684` entra, en la 204**, con su prueba vista fallar; solo jest.
