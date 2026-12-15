# Sesión 227: Duet N y O integradas, los cabos de `R9-554`, y la ruta del dinero bajo R8 (2026-12-15)

Principal Opus 5.5 (`high`), Fable de asesor. Rama `fix/s227-licencias` desde `fix/s226-keep` (`4f62683e`; la 226
NO está en `main`: un solo OK de merge para las dos). Agentes locales: 6 de trabajo (A Fable; B, C, D, E, F Opus) y
un lector web. Claude Duet: N (revisora de la 226) y O (lectora: x86_64 frente al AAB ARM); Victor las cargó a mano.
Cortada a pedido de Victor («cerrar en cuanto haya una pausa natural»).

## 1. Decisiones de Victor (AskUserQuestion)

- Duet: «N y O».
- Los dos pedidos «Procesado» del 20/8/2026: «como mejor convenga según advisor» → **no se tocan** («Ofrenda $0.99»
  no lleva «Test»: puede ser dinero real; la donación no da ningún derecho).
- Los 2 Maven: «sin texto si no hay fuente» → **sí había fuente exacta**: entran con texto (§3).
- El recorrido de dinero: «como mejor convenga según advisor» → con compuertas (§5).
- Una donación de prueba: «Sí, y reembolsarla después» — **no hecha** (corte de sesión): queda para la 228.
- Quitar los extras de la cuenta de prueba: «Adelante con quitarlos, doble check con advisor» — **no hecho**: queda
  para la 228 (en RevenueCat, porque en Play ya no se puede, §5).

## 2. Seguridad: la contraseña del keystore de subida salió a Duet

El adjunto `android-app-build.gradle.txt` de la tarea O (copia del `android/app/build.gradle` GENERADO por el
prebuild) llevaba en claro `storePassword`/`keyPassword` de la clave de subida. O lo avisó y no la usó; el `.jks` no
salió. Tapada en la copia local (`_scratch/S227-duet/`); ningún paquete anterior de Duet la llevaba (grep `-l`).
**Para Victor:** borrar ese adjunto del proyecto en Duet y cambiar la contraseña en SU terminal, fuera del chat (copia
del `.jks` antes; `keystore.properties`; el `build.gradle` generado la conserva hasta el próximo prebuild). Regla en
RECETAS: nunca adjuntar `android/app/build.gradle`.

## 3. `R9-554`: los cabos (agente C), arreglados (agente D), revisados (agente E)

Rama `fix/s227-licencias` (11 commits de D y el principal, `bb451062` a `a0607ec3`, más los de F si entran):

- `mc_dotprod.S` de dav1d fuera: todo el archivo está bajo `#if HAVE_DOTPROD` y el `.so` arm64 no tiene ninguna
  instrucción SDOT/UDOT (control: el mismo archivo ensamblado con `HAVE_DOTPROD=1` da 174 + 174).
- `libavif_android.so` es NDK **r27** (`.note.android.ident` = `r27` `12077973`, re-medido acá; control
  `libandroidx.graphics.path` = `r25c`): pasa a la libc++ `d8003a45`; sale `libc++@4c603efb`; los `from` dicen r27.
- cpufeatures: `BSD-2-Clause` con la cabecera de `cpu-features.c` (el NOTICE era el de la raíz de `platform/ndk`;
  decisión mía, reversible).
- ThreadSafeQueue: suma el LICENSE de `juanchopanza/cppblog` en `dd7cc2ad` (origen deducido, dicho en su `note`).
- Los 2 Maven: datastore-preferences-external-protobuf 1.1.7 = protobuf-javalite 4.28.2 reempaquetado (523 de 523
  clases iguales) → LICENSE de protobuf en `9fff46d7`; `org.brotli:dec` 0.1.2 = commit `4363f2d7` por identidad de
  los 15 fuentes → LICENSE de google/brotli. Las 3 URL nuevas re-bajadas acá: 200 y su sha256.
- Pruebas (lo que el agente B mostró desprotegido): la suite `s227-android-licenses-published` sobre el JSON que se
  publica (con el JSON de la 226 cae 2 de 2), validaciones de `in`/`license`/`from`, rótulos repetidos ENTRE
  entradas, un componente que falta cae por afirmación y no por TypeError, el comentario del ícono.
- `a0607ec3`: `androidLicenses.json` regenerado (`--fetch`: el caché de POMs de `node_modules/.cache` ya no estaba):
  273 bibliotecas, 249 con texto, 24 sin, 102 textos; dos corridas iguales; por paquete solo cambian los 7 esperados.
- Revisor E (sin mi lectura): nada que impida integrar; mutaciones propias caen; re-bajó los textos (200, bytes
  iguales); regeneró el JSON igual byte a byte. P3: el lado Maven del JSON sin prueba, el «30» de `scope`, dos
  caídas que no son por afirmación, la `scopeNote` (abajo) → agente F.

## 4. Lo que devolvió Duet N (revisora de la 226), re-verificado acá

Veredicto: nada bloquea el merge en el código.

| hallazgo                                          | qué se hizo                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| M1: eran 4 Maven sin ningún texto, no 2           | válido; los 2 de licencia abierta tienen texto (§3); quedan amazon-appstore-sdk e installreferrer (licencias propietarias) |
| M2: cpufeatures/avif con r25c                     | **descartado**: la nota del binario dice r27 (§3)                                                                          |
| B1: «RGB sin alfa»                                | válido; `assets/icon.png` es RGBA opaco; comentario corregido (`cf1be6aa`)                                                 |
| B2: la prueba de reglas prueba el prebuild, no R8 | cierto; lo que prueba R8 son `seeds`/`configuration` (226 §2)                                                              |
| B3: 6 de 7 reglas son `-keepclassmembers`         | anotado (VISTOS); hoy las clases quedan por otras reglas                                                                   |
| B4, B5, B8, B9, C1                                | docs (VISTOS); B9: `InvalidArgsNumberException` va en `Exceptions.cpp:46-52`                                               |
| B6: la `scopeNote` promete de más                 | junto con cppblog y protobuf → agente F; Victor ve la redacción antes del merge                                            |
| B7: folly sin el MIT de farmhash                  | **descartado**: 0 cadenas `farmhash` en los `.so` (las 3 ABI de AAR y los x86_64 de la app)                                |
| URL                                               | 43 de 48 re-bajadas por N (googlesource bloqueado); acá 48 de 48 en la 226                                                 |

## 5. La ruta del dinero bajo R8 optimizado

**Agente A (Fable, solo lectura; `_scratch/S227-A/informe.md`):** R8 no quitó ni renombró nada de RevenueCat (2692
clases, 22 838 miembros; `-keep class com.revenuecat.** { *; }`); los 73 `@ReactMethod` con su anotación y firma.
Lo que optimize sí cambió es Play Billing por dentro (136 + 254 clases → 44 + 136): lo que Billing busca por
reflexión está protegido (campos proto en `seeds`, los `AtomicReferenceFieldUpdater` reescritos por R8). Los extras
tienen un solo escritor: RevenueCat. `mapping.txt` del APK de la 227 = el de la 226 (`b5a230f5`).

**Los paneles (solo lectura, `_scratch/S227-paneles.md`):** RevenueCat da «Extras» activo a la cuenta de prueba por
`ofrenda_1` del 15/12; **el reembolso de la 226 hecho en Play sin «Quitar el derecho de acceso» no llegó a
RevenueCat**, y Play Console ya no ofrece quitar el acceso de un pedido reembolsado. Transfer Behavior: «Transfer to
new App User ID». Regla: una ofrenda de prueba se reembolsa CON retiro del acceso.

**El AVD** (`Pixel_9_Pro_Prueba`, `s225-antes`, `-no-snapshot-save`; APK `S227-r8/app-release-s227.apk` de
`a0607ec3`, `configuration.txt` `07c95f6c` = la 226; logcat continuo `S227-r8/logcat-s227-todo.txt`):

- Instalación limpia, onboarding, SIN iniciar sesión, ~45 s: Ajustes dice «App extras» (sin extras): los extras
  NO llegaron al anónimo (si el SDK intentó publicar la compra y recibió el mismo error, no se ve: RevenueCat no
  registra en release).
- La hoja de ofrenda con optimizado: los 3 precios (MX$17, 49, 119) y «Restaurar mi ofrenda anterior»
  (`getOfferings` y su mapeo, medidos por primera vez con optimize).
- **«Restaurar»: «We couldn't check for a previous offering. Check your connection and try again.»** en ~1 s;
  logcat: `offeringService: restore failed` con `PaymentPendingError` («The payment for this non-subscription
  product is not complete», código 20).
- Medido con optimizado: el método `restorePurchases` del puente corrió y devolvió el error nativo igual que el
  control; lo que falta es «Restaurar» con ÉXITO.
- **Control** (APK de la 225 con R8 SIN optimizar, mismo estado): el mismo `PaymentPendingError`. **No es R8**: es
  el estado en que Play dejó la compra reembolsada sin retiro (ESPECULATIVO el mecanismo). De pasada: la app le dice
  «revisa tu conexión» a un pago pendiente (VISTOS).
- logcat de la app (3 pids): 0 errores de R8/recursos (con `ClassCastException`, `Known fields are`,
  `SafeAtomicHelper` sumados al patrón: `_scratch/S227-logapp.sh.txt`); 0 ANR.
- **Sin medir:** abrir el pago de Play y cancelarlo, la donación de prueba, «Restaurar» con éxito, la compra de
  ofrenda. AVD apagado; el snapshot sigue intacto.

## 6. Lo que devolvió Duet O (x86_64 frente al AAB ARM), re-verificado acá

- **Premisa equivocada de la tarea (mía):** el AAB NO lo arma EAS; se arma acá (`bundleRelease`, firmado con la clave
  de subida) y Victor lo sube. Las filas de O sobre EAS (credenciales, Crashlytics sin `-x`) no aplican.
- **R8 8.12.14** (`mapping.txt`: `compiler_version: 8.12.14`): según
  developer.android.com/google/play/vitals/code-optimization, Android vitals **ignora** el `r8.json` de R8 anterior
  a 8.12.19 y estima la ofuscación con heurísticas; arreglo: AGP 8.12.3+. Incertidumbre sobre el requisito del
  2027-02-15, no incumplimiento → §8 (decisión de Victor) y LANZAMIENTO.
- **16 KB:** las 21 `.so` arm64 de AAR (incluidas las 8 que O no pudo bajar) tienen LOAD 0x4000 (medido acá en los
  intermedios del build). Las 11 que compila la app no tienen binario ARM: sin medir (el flag está en sus CMake).
- **Zero Tap Sign-In** desde abril de 2027 para apps con inicio de sesión (blog oficial de Android, agosto 2026;
  Restore Credentials API) → LANZAMIENTO (fila nueva; decisión de Victor).
- Firma: las huellas de la clave de firma de apps de Play contra Firebase y `assetlinks.json` → `R9-551`, `R9-550`.
- Símbolos nativos (`debugSymbolLevel`, Crashlytics NDK): no se generan → VISTOS.
- Lo demás de la tabla de O vale tal cual (DEX, reglas, shrink, ícono, widget por densidad e idioma).

## 7. Agentes (medir antes y después)

| agente                       | modelo | resultado                                                                                                         |
| ---------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| A dinero bajo R8             | Fable  | nada roto en RevenueCat; Billing cambió; el guion del recorrido                                                   |
| B revert por pieza de la 226 | Opus   | 59a4b708 sin prueba; 3 pruebas mal enfocadas; validaciones sin prueba                                             |
| C cabos de `R9-554`          | Opus   | mc_dotprod fuera, avif r27, cppblog, cpufeatures BSD-2, los 2 Maven fijables                                      |
| D arreglos                   | Opus   | 10 commits                                                                                                        |
| E revisor de D               | Opus   | nada bloquea; 2 P3 y textos → F                                                                                   |
| F prueba Maven y `scopeNote` | Opus   | 4 commits (`de396405` a `7bc12d0b`): prueba Maven (cae sin el texto de brotli, re-verificado acá), la `scopeNote` |
| lector web                   | —      | confirma las 3 citas de O                                                                                         |

Todos los worktrees nacieron en `main` (`96def972`), no en la rama del principal: el encargo tiene que decir
`git checkout --detach <sha>` (RECETAS).

## 8. La `scopeNote` nueva (agente F; Victor la ve antes del merge)

ES: «Esta es la lista de los componentes que usa la app y la licencia de cada uno: los de JavaScript, a partir de sus dependencias; las bibliotecas nativas de Android, a partir de lo que resuelve el build; y el código C/C++ de terceros que va dentro de ellas. La licencia es la que declara cada componente o, en el código C/C++, la que indican sus archivos. El texto de cada licencia viene del propio paquete cuando lo trae; si no, de un repositorio en una versión concreta (a veces, el aviso de la cabecera de un archivo de código): el del proyecto, el de otro proyecto que trae la copia que se compila, o el del código que reempaqueta o del que se deduce que deriva; o es la copia del texto de Apache 2.0 de otra biblioteca. Cada texto dice de dónde viene; si un componente no tiene texto, se indica en su fila. […]» (exacta en `src/i18n/translations.ts`; la inglesa, equivalente). H4 cae con la nota vieja en cada idioma.

## 9. Cierre

Validate verde sobre `d4a52fb7` (743 suites, 9346 pruebas; lint 0 errores y 95 avisos; prettier limpio), sin
worktrees ni AVD. **Consecuencia para la 228 (asesor):** «Restaurar» falló desde un anónimo SIN extras que ya veía
los 3 precios, así que quitar los extras en RevenueCat probablemente no destraba «Restaurar»: primero, solo lectura
(qué pago ve Play como pendiente: Play Store del AVD, Play Console, los anónimos de hoy en RevenueCat); el «adelante
con quitarlos» de Victor queda en espera de eso; si no sirve, la vía limpia es una segunda cuenta Google.
