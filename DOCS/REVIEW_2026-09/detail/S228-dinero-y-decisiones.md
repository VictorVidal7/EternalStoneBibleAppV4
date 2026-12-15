# Sesión 228: el dinero con R8 optimizado, el código 20, y las decisiones de la 227 (2026-12-15)

Principal Opus 5.5 (`high`), Fable de asesor. Rama `fix/s227-licencias` (lleva la 226), **congelada en código**: esta
sesión solo suma docs. Agentes locales: 3 (código 20 con Fable; AGP/R8 y Zero Tap con Opus), de solo lectura. Por
qué 3: el camino del dinero es serial (un AVD, una cuenta Google, un Chrome) y la rama está congelada; de los 10
abiertos, los que quedan piden AVD, sync, dinero o algo externo. Claude Duet: P (revisora de la 227) y Q (lectora:
R8 y Zero Tap), paquetes en `_scratch/S228-duetP/` y `_scratch/S228-duetQ/`; Victor los carga a mano. Sin respuesta
de Duet al cierre.

## 1. Decisiones de Victor (AskUserQuestion)

1. **Merge (226 + 227):** «Esperar a Duet P (Recomendado)»: merge y push recién con el informe de P re-verificado.
2. **R8 8.12.14 < 8.12.19:** «Mirar Android vitals primero»: Victor mira en Play Console → Android vitals → DEX code
   optimization del release de prueba interna; si pasa el 25 %, se espera a RN 0.87 (AGP 9.2.1).
3. **Zero Tap Sign-In:** «Control el 2027-02-01»: ese día, Firebase Android y react-native-firebase; si no salió el
   soporte nativo, arranca la ruta B (propia) para estar a mediados de marzo.
4. **«Restaurar» con éxito:** «lo que mejor convenga, consultar con advisor si realmente es necesario otra cuenta».
   Asesor: la segunda cuenta no hace falta para dar por buena la 228; lo que faltaba medir era la compra de
   ofrenda. Victor, en otra pregunta: «Sí, ofrenda_2 MX$49» (compra de prueba y reembolso con retiro, y el «Refund»
   del panel de RevenueCat si no ve el reembolso).

## 2. El código 20 de «Restaurar» (agente Fable, `_scratch/S228-codigo20/informe.md`)

**Corrige `S227-integracion.md` §5** («estado en que Play dejó la compra»):

- MEDIDO: el SDK 10.16.1 tiene dos productores de `PaymentPendingError`. El local (`PostReceiptHelper.kt:250-254`,
  `purchaseState == PENDING`, sin red) deja `underlyingErrorMessage` vacío; el del backend (`common/errors.kt:79-85`
  y `:122`, código 7651 `BackendPaymentNotComplete`) lleva el texto del servidor. Las 6 fallas medidas (2 en la 227,
  4 en la 228) traen «The payment for this non-subscription product is not complete.», y esa cadena no está en
  ninguno de los 3 AAR (purchases 10.16.1, hybrid-common 18.30.0, billing 8.3.0; re-medido acá).
- MEDIDO: «Restaurar» publica lo que devuelve `queryPurchasesAsync` y solo informa el resultado de la última compra
  por fecha (`PurchasesOrchestrator.kt:787-810`).
- INFERIDO (fuerte): Google sigue entregando la `ofrenda_1` del 15/12 (reembolsada en la 226 SIN retirar el acceso)
  y el backend de RevenueCat la rechaza con 7651; caso conocido en su foro.
- Solo lectura (§3 de los paneles, `_scratch/S228-paneles.md`): ningún pago pendiente en la Play Store del AVD (7
  ofrendas «Refunded»), en Play Console (9 pedidos; los 2 del 20/8 son de otra cuenta Google) ni en los anónimos
  del 15/12 de RevenueCat.

## 3. El dinero con R8 optimizado (AVD; `_scratch/S228-dinero.md`)

APK `S227-r8/app-release-s227.apk` (sha256 `8dc3438a…`), instalación limpia, logcat continuo
(`_scratch/S228-r8/logcat-s228-todo.txt`). **El snapshot `s225-antes` ya no carga** («incompatible version»): el AVD
arranca en frío con su userdata, y `-no-snapshot-save` no protege nada (RECETAS).

| qué                                                                                                            | resultado                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| donación `donacion_1` MX$34                                                                                    | 4 precios; abrir y cancelar (`responseCode: 1`); compra con la tarjeta de prueba → «Thank you for your generosity»; arranque en frío y el mismo monto → se abre la hoja de Play (**consumida**); pedido `GPA.3378-5830-7321-65881` reembolsado con retiro a los 3 min 45 s (no los 5 del guion: la reapertura ya prueba el consumo) |
| «Refund» del panel de RevenueCat sobre la `ofrenda_1` del 15/12 (el «quitar los extras» de la 227, un intento) | «Refund was successfully applied»; el uid de prueba sin extras. En Play, ningún evento nuevo; «Restaurar» a los 2 y a los 24 min: el mismo 7651                                                                                                                                                                                     |
| compra `ofrenda_2` MX$49 (anónimo)                                                                             | «Thank you for sowing into this work», sin avisos; arranque en frío → «Extras unlocked»                                                                                                                                                                                                                                             |
| reinstalación limpia                                                                                           | «Extras unlocked» solo (restauración automática: `queryPurchases` + POST + alias)                                                                                                                                                                                                                                                   |
| pedido `GPA.3336-9728-9159-38837`                                                                              | Procesado en 1 s; reembolsado con retiro a los **3 min 56 s** (error mío de hora): «Procesado» a los 4 min no prueba del todo el acknowledge (lo indirecto: RevenueCat registró la compra y dio el derecho)                                                                                                                         |
| RevenueCat y los reembolsos de Play                                                                            | NO vio ninguno de los dos a los ~2 min; «Refund» del panel sobre `ofrenda_2` → arranque en frío «App extras»                                                                                                                                                                                                                        |
| logcat de la app                                                                                               | 9 pids, 3202 líneas, 0 errores R8/shrink, 0 ANR                                                                                                                                                                                                                                                                                     |

**Conclusión:** con R8 optimizado, la donación, la compra de ofrenda, el derecho, el arranque en frío y la
restauración automática están MEDIDOS. «Restaurar» con éxito NO: la cuenta Google del AVD tiene la `ofrenda_1` del
15/12 que Google sigue entregando (no es de R8; el puente de `restorePurchases` sí está medido). Para medirlo: una
segunda cuenta Google en el AVD. La donación de la 228 sigue en RevenueCat como compra sin reembolso (sin derecho; no
se tocó desde el panel).

**Regla nueva (RECETAS):** RevenueCat no recibe los reembolsos de Play (¿sin notificaciones en tiempo real de Google
configuradas? sin verificar): un reembolso de prueba lleva también el «Refund» del panel de RevenueCat; y el «Refund»
del panel sobre un pedido YA reembolsado en Play no hace que Google lo suelte.

## 4. AGP y R8 (agente Opus, `_scratch/S228-agp/informe.md`)

MEDIDO: Expo 57.0.12, RN 0.86.2, Gradle 9.3.1, **AGP 8.12.0** (lo fija `@react-native/gradle-plugin`, no Expo),
Kotlin 2.1.20, R8 8.12.14. AGP 8.12.0 a 8.12.2 traen R8 8.12.14; 8.12.3 trae **8.12.22** (8.12.19 no está
publicada). RN 0.86.3 sigue en AGP 8.12.0; RN 0.87 trae AGP 9.2.1. DEX de 17,87 MB: el umbral del 25 % aplica;
estimación por `mapping.txt` ~57 % (el peor, métodos, 37,8 %); la fórmula de Play, desconocida. Vías: fijar R8
8.12.22 en `settings.gradle` por config plugin (la página de Play lo ofrece) o subir AGP (patch-package o plugin);
ninguna probada con build; las dos piden la vuelta de AVD. `android analyze` existe (Android CLI), no instalado.

## 5. Zero Tap Sign-In (agente Opus, `_scratch/S228-zerotap/informe.md`)

CITA: desde el **2027-04-01**, toda app con inicio de sesión (opcional u obligatorio, cualquier proveedor); Google
solo no basta; Play lo mide por la recuperación de la «llave de restauración» (Credential Manager
`RestoreCredentials`). Firebase Auth lo traería nativo «targeting Q1 2027» (dos páginas de Google; nada del lado
de Firebase). Ruta A (esperar a Firebase): 2-3 sesiones; ruta B (módulo + servidor WebAuthn en Functions + custom
token): 6-8, toca sync y dinero. MEDIDO de pasada: `allowBackup="true"` sin reglas (Android respalda SQLite y
AsyncStorage; INFERIDO que viaja la sesión). Ninguna página dice si aplica en Prueba interna.

## 6. Reverificación de URL

`node _scratch/S226-reverificar.cjs.txt` sobre `414e2bdd`: 30 componentes, 46 de 46 archivos OK (la 226: 31 y 48;
la 227 quitó cpufeatures NOTICE, `mc_dotprod.S` y la libc++ `4c603efb`, y sumó cppblog). Los 2 Maven viven en
`scripts/android-license-texts/MANIFEST.json` (este script no lo cubre; la 227 los re-bajó; Duet P los re-baja).

## 7. Agentes

| agente    | modelo | resultado                                                                             |
| --------- | ------ | ------------------------------------------------------------------------------------- |
| código 20 | Fable  | el 7651 del backend, no un PENDING de Play; el discriminador `underlyingErrorMessage` |
| AGP/R8    | Opus   | versiones medidas; R8 8.12.22 por plugin o AGP 8.12.3; mirar vitals primero           |
| Zero Tap  | Opus   | 2027-04-01; rutas A y B; control el 2027-02-01                                        |

«¿Qué les estorbó?»: el worktree no deja escribir en el principal (los informes se copiaron a mano); nace sin
`node_modules` ni `android/`; la premisa del encargo del código 20 («de dónde sale el PENDING») apuntaba al aparato.

## 8. Lo que devolvieron Duet P y Q (al cierre; re-verificado acá lo de P)

**Duet P (revisora de la 227; Opus 5.5; `_scratch/S228-duetP/respuesta-p/`):** nada roto en el código ni en los
textos (88 de 92 referencias re-bajadas byte a byte; googlesource bloqueado allá); las cifras cuadran; las tres
pruebas nuevas caen al revertir su pieza (jest real, 6 mutaciones). Tres hallazgos medios, **los tres sostenidos
acá**:

- **M1:** `cpufeatures@ndk-r27b` (rótulo, versión y commit del texto `0bc34bb2`) contra su `from` «NDK r27 =
  27.0.12077973» (`MANIFEST.json:30-35`); r27b es 27.1. La prueba `s226-native-licenses.test.ts:177-186` fija el
  rótulo viejo.
- **M2:** la 227 quitó el NOTICE Apache-2.0 de cpufeatures diciendo que «era el de la raíz de `platform/ndk`». Medido
  acá (googlesource sí se alcanza), en `0bc34bb2`: `sources/android/cpufeatures/` tiene SU PROPIO `NOTICE` (blob
  `d6c09229`), byte a byte igual al de la raíz (577 bytes, sha256 `c870d52f…`); `Android.mk` compila SOLO
  `cpu-features.c`, y `cpu-features.c` y `cpu-features.h` llevan cabecera BSD-2 (AOSP 2010). Las dos cosas
  son ciertas: el NOTICE está en la carpeta (la frase de la 227 es inexacta) y lo que se compila es BSD-2. **M2 queda
  abierto para la 229:** o se queda `BSD-2-Clause` con esta evidencia escrita en el `note` y el comentario
  corregido, o vuelve el NOTICE por cautela (`BSD-2-Clause AND Apache-2.0`).
- **M3:** la `scopeNote` dice que el C/C++ va «dentro de» las bibliotecas de Android, pero `sqlite@3.50.3` (de
  `expo-sqlite`) y `threadsafequeue@worklets-0.10.1` (de `react-native-worklets`) van en `.so` de paquetes npm
  (`MANIFEST.json:488-509`). Propuesta de P (con jest verde): ES «…las bibliotecas de Android, a partir de lo que
  resuelve el build; y el código C/C++ de terceros que va dentro de los archivos .so de la app.»; EN «…the Android
  libraries, from what the build resolves; and the third-party C/C++ code inside the app's .so files.»

Bajos (B1 a B6): «la licencia que declara cada componente» no cubre los 8 `licenseFrom` ni el npm sin licencia; «si
no tiene texto» deja fuera los 22 «solo aviso»; los textos del paquete no dicen «del paquete»; el comentario de la
prueba de la `scopeNote` promete más de lo que mira; el comentario viejo del generador (B8 de la 226, sigue); la
libc++ `d8003a45` de avif es deducida. Y 9341 pruebas contra las 9346 de la 227 (P no tenía `d4a52fb7`).

**Duet Q (lectora; `_scratch/S228-duetQ/respuesta-q/`):** coincide con los agentes en A (AGP 8.12.0, R8 8.12.14;
sin r8.json leído, Play estima; recomienda `android analyze` primero y luego AGP 8.12.3+ por plugin) y en B (abril
2027, Google solo no basta, el costo grande es el servidor WebAuthn). Diferencia: Q dice que Firebase Auth no lo trae y que no encontró
página oficial de Firebase sobre passkeys o Restore Credentials (`informe-s228q.md:26, :249, :309`); la cita del
agente («targeting Q1 2027», de dos páginas de Google) queda DUDOSA hasta verla. No cambia la fecha de control.

**Consecuencia:** el merge espera a la 229: arreglar M1, M2 y M3 (y los bajos que convengan) en
`fix/s227-licencias`, con sus pruebas vistas fallar, regenerar `androidLicenses.json`, validate, y Victor ve la
`scopeNote` final.

## 9. Cierre

Validate verde sobre `af9258c4` (743 suites, 9346 pruebas; lint 0 errores y 95 avisos; prettier limpio), sin
worktrees ni AVD. El commit de docs que sigue solo toca docs.
