# Sesión 194f — el emulador: el dinero en vivo y un cierre nativo en el arranque

Medida el 2026-12-01 (de ~16:00Z a ~16:46Z), con Victor presente; Opus 5.5 principal, esfuerzo `high`. Ningún archivo
de la app cambió (modo C). AVD `Pixel_9_Pro_Prueba` (emulator-5554; la cuenta de Google de prueba, uid `QdLy…`, tester
de licencias), APK debug vc74 x86_64 del 2026-11-28 (llave propia; sin cambios nativos desde entonces: `git log` vacío
sobre `package.json`, `android`, `app.json` y `plugins`), y el JS de Metro desde `main` `ff9f3380`. «Pasa» quiere decir
en ESTE AVD, con ESTA cuenta y ESTE build. Evidencia: `_scratch/S194f/` (capturas, `rc-prefs-*.xml`, `logcat-*.txt`,
`metro.log` y `metro2.log`; la bitácora con las horas en `bitacora.md`). Los códigos de canje se leyeron con
`generate-gift-codes.js list` y el panel de RevenueCat con Chrome, los dos con el OK de Victor en el momento.

Nueve agentes de solo lectura prepararon la sesión (A1 Fable; A2 a A9 Opus); la medición fue del orquestador, un solo
AVD, en serie:

- A1: qué se puede forzar sin código (`R9-136`, `R9-719`, `R9-707`/`R9-686`, `R9-695`/`R9-670`).
- A2: las notas (`R9-690`), los diálogos y la hoja (`R9-675`, `R9-676`), lo sin tachar de la ola 4 y el triaje §6.
- A3: lo sin tachar de las olas 5, 5b, 6 y la 198, y `R9-284`/`R9-520` sobre `main`.
- A4: el resto (188b y las olas 1 a 3), en fichas ordenadas.
- A5: el cierre nativo del primer arranque (lanzado durante la sesión): causa, historia y qué medir.
- A6: el dinero (`R9-651` reintento y modo avión, `R9-135` 3A y 3B, `R9-666`, `R9-679`/`R9-680`).
- A7: el andamiaje del cierre (cómo se tacha, el estado de cada id, este esqueleto, el checkpoint).
- A8: lo que dejó la 194e (`R9-711`, `R9-126` 2 a 4, las observaciones menores, la lista de bloqueados).
- A9: el contenido que se verifica sin el aparato (citas, Niños, tarjetas).

Se alcanzó el bloque del dinero (§1) y apareció un hallazgo nativo nuevo (§2, `R9-764`). Lo demás va a la 194g (§3).

**Método, lo que conviene saber para la próxima** (lo de la 194e sigue: `detail/S194e-emulador.md`, «Método»):

- **Las capturas del canje se redactan antes de citarlas.** El código va solo en la terminal; en las capturas, una
  banda negra sobre el campo (`_scratch/S194f/redact.py.txt`: el rectángulo y≈2260–2580 px cubre las dos posiciones
  de la hoja, con y sin teclado). En los documentos, el código va enmascarado: `36CC-····`, `24SU-····`.
- **Metro se puede colgar sin avisar.** Síntoma: la app queda en «Loading from 10.0.2.2:8081…». Para verlo:
  `http://localhost:8081/status` sin respuesta y el log quieto (16:20, quieto desde 16:07). Remedio: matar Metro y
  relanzarlo (`metro2.log` es el segundo).
- **RevenueCat sí escribe por `ReactNativeJS`** en debug, como `[DEBUG] offeringService: [RevenueCat INFO|WARN|ERROR] …`
  (`offeringService.ts:441-445`): se vieron el `ProductAlreadyPurchasedError` y el WARN de
  `allowSharingPlayStoreAccount`. El `logIn`, la compra que sale bien y el canje que sale bien no dejan línea: el
  enlace se lee en `shared_prefs/com_revenuecat_purchases_preferences.xml` (clave `.new`, y el customerInfo).
- **Un `$RCAnonymousID` nuevo sin reinstalar:** cerrar sesión, `force-stop`, respaldar y borrar
  `com_revenuecat_purchases_preferences.xml`, el `transaction_metadata` y los etags (`rc-respaldo-3B/`), y arrancar con
  red.
- **Los temporizadores de JS se pausan con la pantalla de Play encima** (A1: `JavaTimerManager.kt:72-74`, `:140-142`):
  el plazo de 30 s de `purchaseIsSlow` y los `withTimeout` no corren mientras Play está arriba; si ya vencieron,
  disparan al volver. Medido en §1 (`R9-670`).
- **El remontaje de la Activity sale solo con `font_scale`** (o `wm density`, o «No conservar actividades» + HOME +
  volver), no con el tema del sistema ni con el giro: `uiMode` y `orientation` están en `configChanges`. Dicho por A3 y
  A8 leyendo el manifiesto; **no medido** en esta sesión (lo pide `R9-711`, §3).

## 1. Dinero (con Victor; compras de prueba, sin dinero real)

Victor autorizó en el momento un código nuevo, la revocación en el panel y dos compras de prueba (`R9-135` 3A y 3B); los
reembolsos, a su pedido, los hizo el orquestador. Al empezar, la cuenta estaba sin extras (la revocación de la 194e), así
que la hoja de canje no cortaba en el cliente.

| Qué                                                                            | Cómo                                                                                                                                                                            | Resultado                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Evidencia                                                                                                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `R9-651`: reintento del código de la 194e (`36CC-····`, `DELIVERED`, revocado) | la hoja de canje, el mismo código, 16:11:49                                                                                                                                     | **PASA.** Toast de aviso «Este código ya fue canjeado antes.» (entre 3 y 6 s), la hoja sigue abierta, sin extras; `list` sigue `DELIVERED`. Es la **primera medida real de la rama `delivered`** del endpoint (409): el «reintento» de la 194e cortaba en el cliente (con `isPremium` en `true`, `RedeemCodeSheet.tsx:157-165`; lectura de A6)                                                                                                                                                                                                                                                                                                      | `canje-3-r2.png`                                                                                                                 |
| `R9-651`: canje en modo avión                                                  | `create 1` (16:13; `24SU-····`, `available`); modo avión encendido con la hoja abierta y el código escrito; «Canjear» 16:14:54                                                  | **PASA.** Toast rojo «No se pudo canjear el código. Inténtalo de nuevo.» en menos de 3 s; el código queda en el campo y el botón activo; logcat `giftCodeService: network request failed`; `list`: sigue `available` (no `RESERVED`)                                                                                                                                                                                                                                                                                                                                                                                                                | `avion-r1.png`, `logcat-canje-avion.txt`                                                                                         |
| `R9-651`: la red de vuelta                                                     | red encendida 16:15:3x, 6 s de espera sin tocar                                                                                                                                 | Nada automático: sin toast, sigue `available`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `avion-vuelta.png`                                                                                                               |
| `R9-651`: canje con red                                                        | «Canjear» otra vez, 16:16:05                                                                                                                                                    | **PASA.** Toast verde «¡Código canjeado! Ya tienes todo el contenido premium.» (entre 3 y 6 s), la hoja se cierra, extras encendidos; `list`: `DELIVERED` por `QdLy…`. Sin los ~75 s de giro de la 194e                                                                                                                                                                                                                                                                                                                                                                                                                                             | `canje-red-r2.png`, `logcat-canje-red.txt`                                                                                       |
| `R9-651`: revocación en el panel                                               | RevenueCat (producción, Chrome, a pedido de Victor), 16:19Z: «Remove granted entitlement» sobre el `extras` de las 16:16                                                        | Sin diálogo de confirmación. Recargado: los dos otorgamientos «Inactive» (el de hoy y el del 30-11). El historial de hoy tiene **un solo** otorgamiento (16:16): el reintento del `36CC-····` no otorgó. `24SU-····` queda `DELIVERED` (el endpoint no vuelve a otorgar)                                                                                                                                                                                                                                                                                                                                                                            | panel (bitácora); `rc-prefs-2-revocado.xml`, `logcat-frio-revocado.txt`                                                          |
| `R9-135` 3A: cerrar sesión, comprar «como anónimo», entrar con Google          | cerrar sesión 16:23:16; hoja «Una ofrenda voluntaria», MX$49 → Play «Test card, always approves» 16:24:09 (`ofrenda_2`); «Iniciar sesión con Google» 16:25:12; arranque en frío | **Pasa, trivial (lo que predijo A6):** al cerrar sesión, `.new` sigue en `QdLy…` (el SDK nunca sale del uid), así que la compra ya queda en `QdLy…`. «Gracias por sembrar en esta obra» en menos de 15 s; Ajustes «Extras desbloqueados» como anónimo; al entrar, SIN diálogo, los extras siguen, «Sincronizado»; en frío (16:26), siguen. Mide `R9-119`. El cierre de sesión dejó 0 `snapshot error` vivos                                                                                                                                                                                                                                         | `r135a-*.png` (`r135a-8-frio.png`), `rc-prefs-3-anonimo.xml`, `-4-comprado-anon.xml`, `-5-tras-google.xml`, `logcat-r135a-*.txt` |
| `R9-135` 3B: un anónimo de RevenueCat NUEVO                                    | cerrar sesión 16:31:18; `force-stop`; respaldo y borrado de las prefs de RevenueCat (ver «Método»); arranque con red                                                            | `.new` = `$RCAnonymousID:7e17c874…` (nuevo; `original_app_user_id` ese), sin extras; Ajustes «Extras de la app»; la hoja con MX$17/49/119 (la compuerta de montos bien)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `rc-prefs-7-3B-nuevo.xml`, `r135b-0-gate.png`, `r135b-1-ajustes.png`, `r135b-2-hoja.png`                                         |
| `R9-135` 3B: la compra como ese anónimo                                        | MX$49 16:35:43 → Play (test card); 40 s con Play encima; «1-tap buy» 16:36:28                                                                                                   | Play «Payment successful» → «Gracias por sembrar en esta obra»; extras encendidos en el anónimo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `r135b-3-play-40s.png`, `r135b-4-tira.png`, `rc-prefs-8-3B-comprado.xml`, `logcat-r135b-compra.txt`                              |
| **`R9-135` 3B: entrar con Google a un uid que RevenueCat ya conocía**          | «Iniciar sesión con Google» 16:37:42 desde `$RCAnonymousID:7e17c874…`; después HOME y volver; después en frío                                                                   | **NO PASA (el supuesto N).** SIN diálogo, pero los extras **se apagan**: Ajustes «Extras de la app»; `.new` = `QdLy…`; el customerInfo trae `extras` vencido (16:19:46Z, el revocado) y `original_app_user_id` `$RCAnonymousID:80d4…`. Igual tras HOME y en frío (tres lecturas). La compra hecha como anónimo no se une al `logIn` cuando el uid ya existe en RevenueCat (no es por el ajuste del panel, «Transfer to new App User ID»: según la documentación de RevenueCat, un `logIn` desde un anónimo a un uid que ya tiene un alias anónimo —`QdLy…` lo tiene desde la 194e— no une ni transfiere; D6, `_scratch/S194f/d6-r135-diseno.md` §0) | `r135b-5-entrar.png`, `r135b-6-frio.png`, `rc-prefs-9-3B-lectura1.xml`, `-10-3B-lectura2.xml`, `-11-3B-lectura3.xml`             |
| `R9-135` 3B: «Restaurar mi ofrenda anterior»                                   | la hoja, 16:39:46                                                                                                                                                               | En menos de 1,5 s: toast «Extras restaurados. ¡Gracias por tu ofrenda!» y «Gracias por sembrar en esta obra»; `extras` sin vencimiento. Logcat: `[RevenueCat WARN] allowSharingPlayStoreAccount is set to false and restorePurchases has been called. This will 'alias' any app user id's sharing the same receipt`. El arreglo de `R9-135` necesita una restauración silenciosa tras el `logIn` (S146 §6, la rama N)                                                                                                                                                                                                                               | `r135b-7-tira.png`, `rc-prefs-12-3B-restaurado.xml`, `logcat-r135b-restaurar.txt`                                                |
| `R9-670`: lo visto con la pantalla de Play encima                              | la compra de 3B: 40 s con Play arriba antes de pagar                                                                                                                            | La línea de los 30 s salió **después** de pagar: «Procesando… La tienda todavía no ha respondido. Puedes cerrar esta ventana mientras tanto.» + «Cerrar» (~1,5 s) → «Gracias por sembrar en esta obra» (~3 s). El temporizador de JS estuvo en pausa bajo Play (predicción de A1). El cuelgue real (Play que no contesta) no se provocó                                                                                                                                                                                                                                                                                                             | `r135b-4-tira.png`, `r135b-3-play-40s.png`                                                                                       |
| `R9-707`: el mismo nivel ya comprado (la pregunta en vivo de A1 §3.3)          | con la ofrenda restaurada en `QdLy…`; interruptor de desarrollo apagado → la hoja con montos; MX$49 16:41:07                                                                    | Play «Error / You already own this item.» → `ProductAlreadyPurchasedError` (`ITEM_ALREADY_OWNED`) → la hoja restaura sola → «Gracias por sembrar en esta obra»                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `r707-1-*.png`, `r707-2-*.png`, `logcat-r707-mismo.txt`, `logcat-r707-mismo2.txt`                                                |
| `R9-707`: OTRO nivel                                                           | MX$17 desde la misma hoja                                                                                                                                                       | Play abre el pago («MX$17.00 / Test card… / 1-tap buy»); **no se confirmó**, atrás. Respuesta: Play rechaza el mismo nivel y **cobraría** otro                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `r707-3-otro-nivel.png`, `r707-4-atras.png`                                                                                      |

**Los dos reembolsos** (en el panel de RevenueCat, sandbox, a pedido de Victor): ~16:29Z el de 3A (evento de las 16:24,
`ofrenda_2`, MXN 49, `QdLy…`): «Refund» → «Are you sure? … Access to this purchase will be revoked» → confirmado; el
botón queda deshabilitado. ~16:44Z el de 3B (evento de las 16:36, `ofrenda_2`, MXN 49, `$RCAnonymousID:7e17c874…`):
confirmado igual.

**Cómo queda la cuenta** (~16:46Z): en sesión con la cuenta de prueba, `.new` = `QdLy…`, SIN extras («Extras de la
app»; `extras` vencido a las 16:19:46Z) (`rc-prefs-13-final.xml`). Los dos códigos (`36CC-····` y `24SU-····`) quedan
`DELIVERED` con su otorgamiento revocado. Metro y el emulador, bajados; sin worktrees.

## 2. El cierre nativo en el arranque en frío → `R9-764` (P2 provisional)

| Qué                        | Cómo                                                                                                     | Resultado                                                                                                                                                                                                                                                                                                            | Evidencia                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Primer arranque, 16:04:36  | arranque en frío con Metro (que había avisado «Unable to deserialize cloned data», el caché de file-map) | `SIGSEGV` (`SEGV_ACCERR`, «trying to execute non-executable memory») en el hilo `mqt_v_js`, ~2 s después de `Running "main"`; #01 `MountingCoordinator::pullTransaction(bool) const+713`, dentro de `UIManager::completeSurface` (un commit del primer render). La app se cierra sola                                | `logcat-crash1.txt`                                                                                   |
| Segundo arranque, 16:05:44 | relanzar                                                                                                 | Bien                                                                                                                                                                                                                                                                                                                 | `arranque2.png`, `logcat-arranque2.txt`                                                               |
| ¿Pasó antes? (A5)          | los logcats de la S138 y de la 194e                                                                      | **Sí, dos veces en la S138** (2026-11-11, mismo AVD y mismas libs nativas): un tombstone idéntico (mismo frame, mismo pc, mismo Build ID) y un `am_crash` «Native crash» sin stack guardado que el informe de entonces no contó. La 194e: 0 en 16 `Running "main"`. Hoy: 1 de 2 arranques                            | `_scratch/S138-sondas-agente-2/S138-a2-crash-nativo.logcat.txt`, `S138-a2-c9-eventos.logcat.txt:6891` |
| Causa (A5)                 | el `.so` de debug con el mismo Build ID, desensamblado; el código de `node_modules`; issues públicos     | Una carrera de dos hilos en `react-native-screens` **4.26.2**: `NativeProxy.cpp:35-43` crea `RNSScreenRemovalListener` sin lock desde `initialize()` (hilo JS) y `onHostResume()` (hilo UI), y RN queda con un delegate liberado que llama por la vtable. No es el JS de la app, ni Reanimated, ni el caché de Metro | `_scratch/S194f/a5-crash.md` (frames, registros, tiempos)                                             |

**Arreglo aguas arriba:** software-mansion/react-native-screens#4413, publicado en **4.28.0**. El repo tiene 4.26.2
(`~4.26.0`, el pin de Expo SDK 57): subir queda **fuera del pin** (`expo install --check` va a avisar). Opciones, en una
sesión aparte con build nativo (no sale por Metro): (a) subir `react-native-screens` a ≥4.28.0 y probar expo-router 57;
(b) un backport con patch-package de los 4 archivos de 4.28.0 (el repo hoy no usa patch-package); (c) esperar a que Expo
suba el pin. La prueba de regresión no puede ser de jest: es la medición de abajo, antes y después.

**Severidad: P2 provisional, decisión de Victor** (A5 proponía P1; P1 + P2 pasa de 3 a 4). Sube a P1 si Crashlytics o N
arranques en release lo muestran; baja a P3 si release da 0. **Release, sin medir:** el camino de código es el mismo,
pero en debug la ventana es más probable (el bundle tarda ~6 s en bajar de Metro); los informes públicos solo lo vieron
en debug o dev client.

**Qué medir, en orden de valor** (A5 §4):

1. Crashlytics, sin AVD: buscar `pullTransaction` / `MountingCoordinator` (o `SEGV_ACCERR` en `mqt_v_js` si los frames
   salen sin símbolos). Uno solo de release (testers de Prueba interna) zanja si llega a usuarios.
2. Release, N fríos: el APK release arranca en segundos, 200 fríos ≈ 15 min (`am force-stop` + `am start -W`, contar
   con `adb logcat -b crash` o `dumpsys dropbox --print data_app_native_crash`). Un crash con este stack → P1.
3. Debug, N fríos: con la tasa esperada (1/20 a 1/60), 0 en N da un techo del 95 % de ~3/N: hacen falta ≥100 fríos
   (~25–30 min con Metro); 20 no alcanzan.
4. Solo si Victor quiere un build de diagnóstico: un log en `NativeProxy.cpp` con el tid mide la ventana sin esperar al
   crash.

## 3. Lo que no se midió

**Va a la 194g (con Victor; mismas reglas):** `R9-136`; `R9-690`; `R9-675` y `R9-676`; `R9-719`; `R9-695` (la hoja de
donación con Play encima); `R9-711` (la verificación con remontaje por `font_scale`); el canje cortado en vuelo
(`R9-651`, el 2B de A6); las olas 5, 5b, 6 y la 198; `R9-284` y `R9-520`; el resto (188b, olas 1 a 3, la ola 4 sin
dinero, el triaje); el deep link en frío (§4); y `R9-764` (§2).

**BLOQUEADO con este AVD** (detalle por línea de `detail/PENDIENTES-EN-VIVO.md`: `_scratch/S194f/a8-restos194e.md` §4):

- **Dos cuentas de Google** (Victor decidió el 2026-12-01 no agregar una segunda): `R9-705`/`R9-706` con otra cuenta,
  el aviso del dueño desconocido de `R9-268` (es y en), `R9-666`, `R9-679`/`R9-680`, `R9-547`, el 7-3 de la ola 4,
  `R9-156` (Ana y Beto), `R9-598`, `R9-619`, el control de `R9-740`/`R9-741`, y el canje de `R9-651` con otra cuenta.
- **Dos o tres aparatos:** `R9-663` (+ `R9-689`), `R9-211`, `R9-213`, `R9-177`, `R9-126` pieza B y piezas (2) y (3),
  y el carril 2b de la ola 4.
- **Código, inyección o la consola:** `R9-240` (+ `R9-201`), `R9-664`, el tiempo de `isAnonymous()` (`R9-667`), el
  caso de fondo de `R9-705`, `R9-158`/`R9-134`, `R9-692`/`R9-597`, la falla de `R9-740`/`R9-741`, `R9-717`, `R9-126`
  pieza (4), `R9-595` (una escritura en Firestore, solo con el OK de Victor), y `R9-707`/`R9-686` en frío con SOLO la
  segunda consulta fallando (no hay cuándo cortar; A1 §3.2).
- **Un build release** (`R9-417`, y la tasa de `R9-764`) y **una instalación de Play** (`R9-550`, `pm get-app-links`).

## 4. Observaciones menores (sin entrada)

- **Metro colgado** (16:20): `/status` sin respuesta, el log quieto desde 16:07 y la app en «Loading from
  10.0.2.2:8081…». Se mató y se relanzó (`metro2.log`). No es de la app.
- **El deep link en frío** (`eternalbible://verse/Juan/3?verse=16` abre Juan 3 en el v. 1; la 194e §6): no tiene
  entrada. A8 propone un P3 (`[chapter].tsx:1049-1054`: `tryScroll` se rinde a los ~1,45 s sin el offset; también el
  toque del widget, que suele ser en frío) y una receta de ~10 min (`a8-restos194e.md` §3a). **Sin medir hoy.**
- **El alias del anónimo nuevo en el panel:** en el cliente de 3B, el panel lista `$RCAnonymousID:7e17c874…` como alias
  «desde las 16:32» (la hora en que nació, antes de la compra y del `logIn`) y `QdLy…` desde las 16:39 (el restore). Qué
  fecha el panel en cada alias no está claro; no cambia el resultado N de §1.

## Para la 194g

Con Victor y las mismas reglas: `_scratch/S194g-PROMPT.md`. Primero lo que quedó de esta lista (§3), con la cuenta de
prueba SIN extras; la severidad de `R9-764` la mueven release o Crashlytics; la tasa en debug con Metro (≥100 fríos, §2) solo la acota; el arreglo de `R9-135` (la
restauración silenciosa tras el `logIn`) es de código, en una sesión aparte.
