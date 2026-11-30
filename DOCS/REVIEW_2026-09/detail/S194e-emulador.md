# Sesión 194e — el emulador tras la ola 4

Medida el 2026-11-30 (de ~04:00Z a ~05:30Z), con Victor presente; Opus 5.5 principal, esfuerzo `high`. Ningún archivo
de la app cambió (modo C). AVD `Pixel_9_Pro_Prueba` (emulator-5554; la cuenta de Google de prueba, uid
`QdLygjn7MEPGDGBQWgxAIxgrBbw2`, tester de licencias), APK debug vc74 x86_64 del 2026-11-28 18:44 (llave propia; sin
cambios nativos desde entonces), instalado encima con `-r` (datos conservados), y el JS de Metro desde `main`
`bea03d67`. «Pasa» quiere decir en ESTE AVD, con ESTA cuenta y ESTE build. Evidencia: `_scratch/S194e/` (capturas,
dumps, logcats; los tiempos crudos en `compuerta-tiempos.txt`; la bitácora en `bitacora.md`). La nube se leyó con
`_scratch/S194e/fsget.cjs.txt` (GET de solo lectura con el token del CLI de Firebase; OK de Victor en el momento).

Dos agentes Opus de solo lectura prepararon la sesión: la lista por id (qué mide cada entrada, qué bloquea) y las marcas
de logcat del motor, de RevenueCat y de la siembra de notas. La medición fue del orquestador: un solo AVD, en serie.

**Método, lo que conviene saber para la próxima:**

- El APK debug no carga el JS en modo avión («Unable to load script»): «arrancar sin red» = cortar la red apenas sale
  `Running "main"` en logcat (unos 6 s antes de «Inicializando servicios»).
- «Esperando sincronización» en Ajustes es `lastSyncedAt == null` con 0 pendientes: un snapshot del servidor SIN
  cambios no lo fija, así que en reposo no prueba nada. La prueba es editar.
- El motor no registra nada cuando sube bien ni cuando llega el primer snapshot del servidor: la prueba es Ajustes y la
  nube.
- `uiautomator dump` se cuelga mientras gira un indicador (el canje); con el teclado arriba, los botones de las hojas
  suben (p. ej. «GUARDAR NOTA» y «Canjear» a y≈1645). Los modales de logros tapan los toques.
- RevenueCat, al nivel de log por defecto, no registra `logIn` ni el app user id: `R9-686` necesita otro camino (leer
  `shared_prefs/com_revenuecat_purchases_preferences.xml`, clave `.new`).

## 1. La compuerta `fromCache: false` (`R9-126` pieza 1, `R9-198`) — PASA

| Qué                               | Cómo                                                     | Resultado                                                                                                                              | Evidencia                                                                    |
| --------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Reposo tras el arranque           | Ajustes, más de 3 min                                    | «Esperando sincronización» (sin cambios que aplicar: esperado, ver arriba)                                                             | `compuerta-0-esperando.png/.xml`                                             |
| En línea, nota nueva en Juan 3:16 | guardada 04:11:05Z; Ajustes                              | «Sincronizado hace 1 min» a 04:13:22 (la cola se vació entre 04:11:23 y 04:12:22)                                                      | `compuerta-1-ajustes.png/.xml`                                               |
| En línea, segunda edición         | guardada 04:16:12                                        | «Sincronizado hace un momento» en la primera lectura (04:16:45)                                                                        | `compuerta-2-sincronizado.png/.xml`                                          |
| Arranque sin red, editar, volver  | corte 04:20:57; edición 04:21:58; red de vuelta 04:22:30 | «Sin conexión» → «Sin conexión — 1 cambio encolado» → «Sincronizando 1 cambio…» (04:22:44) → «Sincronizado hace un momento» (04:22:47) | `sinred-1-ajustes`, `sinred-3-encolado`, `sinred-4-sincronizado` (.png/.xml) |
| En la nube                        | GET de `users/{uid}/notes/vnote:John:3:16`               | `note` = «S194e compuerta 1 b sinred», `updateTime` 04:22:41.0Z (11 s tras volver la red)                                              | salida de `fsget.cjs.txt` (bitácora)                                         |
| Logcat                            | `logcat-compuerta1.txt`, `logcat-compuerta2-sinred.txt`  | sin «engine.start failed» ni errores del motor; sin red, solo `devtools` y `memoryStatsSync … unavailable` (esperables)                | —                                                                            |

La palanca (quitar `awaitsServer` de `isDue`) no hace falta. `R9-126` sigue abierta por las piezas (2) a (4).

## 2. El carril 2d (`R9-705`, `R9-706`) y el cierre de sesión

| Qué                                | Cómo                                                                           | Resultado                                                                                                                                                                                                      | Evidencia                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Las cuatro colecciones             | subrayado, favorito y tarjeta en Juan 3:17 (antes, las tres vacías en la nube) | local → `updateTime`: subrayado 04:28:29.19 → 04:28:29.77; favorito 04:29:12.05 → 04:29:21.96; tarjeta 04:31:51.78 → 04:31:52.42                                                                               | `col-*.png`, salidas de `fsget`                                                |
| Arranque en frío con datos reales  | servicios 04:35:40; nota nueva en Juan 3:1 guardada 04:37:44                   | en la nube a las 04:37:46.9; sin «engine.start failed». **Salvedad:** la edición fue ~2 min después, no en los primeros segundos                                                                               | `logcat-frio2.txt`, `frio-*.png`                                               |
| Salir y entrar en el mismo proceso | cerrar sesión (queda anónimo) y volver con Google                              | Ajustes sin error de la sesión anterior (`lastError` no tiene lector en pantalla de todos modos). «Otra cuenta» no se pudo: hay UNA sola cuenta de Google en el AVD                                            | `cuenta-*.png`                                                                 |
| **Nuevo, `R9-711` (P3)**           | primer cierre de sesión (04:39:09)                                             | `SyncEngine: snapshot error` (rama VIVA, no «after teardown») `permission-denied` en `highlights` y `notes` a 04:39:19, cuatro toasts rojos de LogBox. El segundo cierre (04:47:42) salió limpio: intermitente | `logcat-cuentas.txt`, `cuenta-2b-logbox-permission.png`, `logcat-cuentas2.txt` |

`R9-706`: ACEPTADO (el criterio del triaje: «si pasa la compuerta, se acepta»). `R9-705`: sigue abierta (el caso de
fondo no se fuerza en el aparato).

## 3. Identidad (`R9-268`) — medido

| Qué                       | Cómo                                                                                     | Resultado                                                                                                                                                                                                                                      | Evidencia                                        |
| ------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Reentrada 1               | la cuenta había entrado con el build ANTERIOR a la 193 (sin `@auth_google_account_uids`) | «¿Migrar este dispositivo? … Tienes 5 cambios locales…»: el caso escrito «cuenta de Google nunca vista aquí» (`AuthContext.tsx:205-214`); «Solo iniciar sesión». Un intento falló por red (`[auth/unknown] … Connection reset`), no por la app | `cuenta-6-tras-entrar.png/.xml`, `rk-dialogo.db` |
| `signIn()` trae `user.id` | RKStorage tras entrar                                                                    | `@auth_google_account_uids` = `{"1000…": "QdLy…"}`                                                                                                                                                                                             | `rk-tras-entrar.db`                              |
| Reentrada 2               | salir y entrar                                                                           | SIN diálogo, directo a «Sincronizado»                                                                                                                                                                                                          | `cuenta-9-reentrada.png/.xml`                    |

Sin medir: el aviso de un botón y el texto largo para OTRA cuenta (en español y en inglés): pide una segunda cuenta de
Google en el AVD.

## 4. Dinero (con Victor; sin dinero real)

Victor autorizó en el momento las compras de prueba, crear un código y revocarlo. Se alcanzó solo el canje.

| Qué                                           | Cómo                                                                                          | Resultado                                                                                                                                                                                                                                                                                             | Evidencia                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `R9-651`: códigos viejos sin entrega conocida | `generate-gift-codes.js list`                                                                 | 2 en «delivery unknown»                                                                                                                                                                                                                                                                               | —                                                          |
| `R9-651`: canje real                          | `create 1` (el código, solo en la terminal; enmascarado aquí: `36CC-····`); canjeado 05:20:04 | `list`: `DELIVERED` con el uid de la cuenta. La app enciende los extras («Extras desbloqueados», «Gracias por tu ofrenda…»), pero el botón siguió girando ~75 s con los extras ya encendidos detrás; logcat no registra nada en el camino feliz y la red del AVD estuvo inestable: causa sin atribuir | `canje-1c-escrito.png`, `canje-2-r*.png`, `canje-3-r*.png` |
| `R9-651`: reintento, misma cuenta             | otra vez el mismo código                                                                      | sin segundo otorgamiento (sigue `DELIVERED`); la hoja se cierra, el premium sigue; el texto no se capturó                                                                                                                                                                                             | `canje-4-*.png`                                            |
| `R9-135`: el enlace                           | `shared_prefs/com_revenuecat_purchases_preferences.xml`                                       | `.new` = el uid (en la 192e: `$RCAnonymousID:80d4…`); el customerInfo de la cuenta tiene `original_app_user_id` = ese anónimo: un `logIn` de este build corrió y fusionó. Cuándo, no se ve (sin log). Entitlements vacíos: la compra de la 192e está reembolsada                                      | `rc-prefs.xml`                                             |

**Revocado después del cierre** (2026-11-30, en el panel de RevenueCat, a pedido de Victor): en producción había UN solo otorgamiento (`extras`, 05:20 UTC), lo que confirma que el reintento no otorgó de nuevo; quedó «Inactive». El mismo panel fecha el enlace de `R9-135`: «Created a new alias QdLy…» a las 04:38 UTC, con la cuenta en sesión y antes del cierre de sesión. **Quedan para la 194f:** el reintento tras revocar; el canje en modo
avión; otra cuenta; las compras de prueba (`R9-135` como anónimo y el paso a Google, `R9-707`/`R9-686`, `R9-695`,
`R9-670`, `R9-666`, `R9-679`/`R9-680`). La cuenta de prueba queda SIN extras.

## 5. Lo que no se midió

`R9-136`, `R9-690`, `R9-675`, `R9-676`, las pantallas y el contenido de «De la ola 4», y los 26 P3 del triaje salvo
`R9-705` y `R9-706`. Bloqueados con este AVD: todo lo de dos cuentas (una sola cuenta de Google), dos o tres aparatos
(`R9-663`, `R9-211`, `R9-213`, `R9-177`), y lo que pide código (`R9-240`, `R9-664`, el tiempo de `isAnonymous()`).

## 6. Observaciones menores (sin entrada)

- El deep link `eternalbible://verse/Juan/3?verse=16` en frío abre Juan 3 en el v. 1 (en caliente va al 16).
- Tras el arranque sin red, «Gestionar versiones» dice «No se pudo cargar el catálogo» (esperable; no re-medido con red).
- El campo del canje recibe bien el código tecla por tecla; un `input text` de una sola vez lo dejó sin guion y el
  botón no respondió (artefacto de adb, no se ve con un teclado real).
