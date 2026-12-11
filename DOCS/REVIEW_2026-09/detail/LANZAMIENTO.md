# Lista de lanzamiento

Nació en la sesión 222 (decisión de Victor 5 de la 221: la etiqueta **Lanzamiento** del criterio de «terminado»).
Cada fila es un hallazgo marcado `➡️ LANZAMIENTO en la sesión 222` en `BUGS.md` o una compuerta de `RECETAS.md`.
La única fecha dura es la de Play (2027-02-15); lo demás va por hito. Nada de esto se despliega ni se toca en una
consola sin el OK de Victor, paso por paso (no se tocan Vercel, Firebase, Pages ni el dinero real sin él).

Hitos:

- **H1, antes de salir de la Prueba interna** (prueba cerrada o producción).
- **H2, el día que se publiquen reglas de Firestore** (`firestore.rules.draft`, hoy sin publicar: `firebase.json` no lo
  apunta).
- **H3, en la primera instalación desde Play** (prueba cerrada o producción).

## Con fecha

| Qué                                                                                                                                                                                                                                                        | Quién                                                             | Cuándo         | ¿Bloquea?              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------- | ---------------------- |
| Requisitos de Play: R8 encendido y memoria bajo el P90 de Android vitals (CONTINUAR §9). Medido en la 224: DEX de 62,9 a 25,4 MB con R8 (`-P`, sin versionar); falta encenderlo en `app.json` y el recorrido completo (plan: `detail/S224-gradle.md` §2.2) | el principal con Fable de asesor (encargo de Victor); build y AVD | **2027-02-15** | Sí: Play limita la app |

## Hallazgos

| Id             | Qué                                                                                                                                                                                                     | Quién                                | Hito   | ¿Bloquea?                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------ | ------------------------------------------------------ |
| `R9-136` (P2)  | App Check con Play Integrity (monitoreo, luego «Enforce»; pide `@react-native-firebase/app-check` y build nativo) y las reglas del borrador (lista de colecciones, topes)                               | el principal + Victor en la consola  | H1, H2 | Sí: una cuenta gratis puede agotar la cuota compartida |
| `R9-126` (P2)  | Las piezas (3) (un push en vuelo al caer la red) y (4) (sin LWW en las reglas) van con las reglas de `R9-136`. La (2) (reloj del otro aparato adelantado más de 30 s) quedó aceptada como hueco         | el principal                         | H2     | Sí, con `R9-136`                                       |
| `R9-530`       | «Eliminar cuenta» con dos aparatos abiertos: marca de borrado en las reglas, limpieza del servidor, o cambiar el texto del diálogo                                                                      | Victor decide la forma; el principal | H2     | No por sí solo; el diálogo promete borrar              |
| `R9-203`       | Re-mirar la lápida rechazada antes de publicar reglas con validación; también el `permission-denied` de una escritura vieja que el motor lee como conflicto (`R9-126`, S197)                            | el principal                         | H2     | No: hoy no puede pasar                                 |
| `R9-550`       | `adb shell pm get-app-links com.eternalstonebible.app` en una instalación de Play (el archivo ya está desplegado, 192e)                                                                                 | Victor instala; el principal lee     | H3     | No: sin verificar, el enlace pasa por el navegador     |
| `R9-551`       | El cliente OAuth de Android en Google Cloud; volver a bajar `google-services.json` sin `5e8f…` (`:21`)                                                                                                  | Victor en la consola; el principal   | H1     | No                                                     |
| `R9-554`       | Hechos: fuentes Entypo y Font Awesome (223), las 268 bibliotecas Maven (224, `e0d04ffe`). Falta: 41 MIT/BSD/Go sin texto, 24 de condiciones propias solo nombradas, 11 fuentes de iconos sin texto (§8) | el principal; Victor decide (§8)     | H1     | Sí: cada copia distribuida la incumple                 |
| `R9-1` (aviso) | ✅ Aceptado en la 224 (Victor): `decode-uri-component` (high) se va con la subida a Expo 58; el `overrides` a secas rompe (0.5.1 es solo ESM)                                                           | —                                    | —      | No                                                     |

## Compuertas antes de publicar un build (de `RECETAS.md`, «Publicar»)

- Nada con los plazos de `R9-620` sin desplegar antes `vercel/gift-code-redeem` (§7, autorización durable).
- La hoja de ofrenda en el emulador con la cuenta de prueba (`R9-135`; las conductas de dinero de la 207, la 210 y la
  211, §8).
- La compuerta E1 a E8 de `R9-126` (`detail/S203-emulador-ramas.md` §2) con todo build que lleve la reconexión.
- Tras cambiar una dependencia nativa: `assembleRelease` y `node scripts/build-android-licenses.js --fetch`
  (`src/data/androidLicenses.json` no tiene compuerta en jest; `R9-554`, la 224).
- `firebase deploy` siempre con `--only` (hosting o functions): sin él publica también las reglas (`R9-4`).
- Lo que sigue en `detail/PENDIENTES-EN-VIVO.md` (las entradas `📱 EN VIVO`: `R9-832`, `R9-284`, `R9-633`, `R9-177`,
  `R9-240`).

## Fuera de la revisión (CONTINUAR §9, no son hallazgos)

El lanzamiento público en Play (la puerta de Google de 12 testers × 14 días; sin empezar), la licencia NLT, el
registro IMPI.
