# Sesión 230: las reglas de Firestore de `R9-136` con las piezas (3) y (4) de `R9-126`

Fecha: 2026-12-15. Rama `fix/s230-reglas-lww` (desde `main` = `aba85103`). **Nada se desplegó**: ni reglas, ni datos,
ni un build. Principal Fable 5.2; diseño de sync por delegación de Victor (CONTINUAR §7).

## 0. Cómo se corrió

- **Arnés nuevo** (`f3d036e0` y siguientes): `npm run test:rules` arranca el emulador de Firestore (jar de
  firebase-tools, Java, oculto, puerto libre desde 8791, proyecto `demo-*`) y corre `rules-tests/` con
  `jest.rules.config.js`. Queda **fuera** de `npm test` y de `validate` (pide Java y el jar). Dependencias de
  desarrollo: `@firebase/rules-unit-testing` 5.0.2 y `firebase` 12.17.0 (exactas; el lock no instala nada nuevo).
- **Ola 1, medición sin tocar `src/`** (6 agentes, un carril independiente cada uno): F1 (quién sube un reloj ≤ el
  de la nube), F2 (el motor de hoy ante la negación, 59 filas en jest), F3 (la regla LWW y la pieza 3 con dos
  clientes en el emulador), O1 (payloads reales contra los topes), O2 (operaciones y matriz de abuso), O3 (hechos
  del SDK). Fable los de sync, Opus los mecánicos.
- **Duet D1** (revisión adversaria del borrador y del arnés; no es sync): 13 hallazgos, corridos en su emulador.
- **Ola 2, autores**: E (el motor), S (los sellos de los servicios), R (las pruebas de las reglas finales). **Ola 3**:
  revisores Fable independientes y revert por pieza.

## 1. Lo medido (hechos que no hay que volver a averiguar)

- **El número viaja como entero** (`integerValue`) en RNFB Android y en el SDK web; las reglas comparan int y float
  por valor. Leído en la fuente (O3) y medido en el emulador (F3).
- **Un `set` solo falla de forma definitiva con `permission-denied`** (y `invalid-argument`, `failed-precondition`,
  `not-found`). Cuota agotada, sin red y token vencido los reintenta el SDK sin avisar: el `set` queda pendiente.
  Leído en la fuente del SDK de Android (O3). Corrige a `R9-182`, que ponía «cuota» entre los disparadores de un
  rechazo.
- **Cada `set` es un lote propio del SDK**: la negación de uno no tumba al siguiente (leído, O3; medido en el SDK
  web, F3). Un `writeBatch` sí se niega entero.
- **El orden rechazo → take-back**: leído en la fuente del SDK (rechazo primero) y medido en el SDK web (20/20).
  **Sin medir en Android** (`R9-240`). Tras un reinicio, una escritura que quedó en la cola persistente del SDK y se
  niega llega **solo** como take-back, sin rechazo de promesa (leído, O3).
- **La pieza (3) con dos clientes** (F3, SDK web, 20 corridas por variante): con las reglas vivas W pisa a N y A
  nunca ve N; con la LWW, W se niega, la nube conserva N y A termina en N. Con W y una re-edición W2 más nueva
  pendientes, W se niega y W2 sube.
- **`request.time`** es la hora del servidor, en milisegundos enteros con `toMillis()`.
- **Las reglas no ven App Check** (es «Enforce» por producto).
- **Sin confirmar en la documentación**: si una escritura negada cuenta contra la cuota de escrituras.
- **Las reglas vivas dejan escribir también el doc `users/{uid}` mismo** (`{collection=**}` casa con cero
  segmentos). Medido (O2, Duet).
- **Todos los sellos de una edición eran `Date.now()` a secas** (F1): ninguno leía el reloj de la copia que
  reemplazaba.

## 2. El diseño de las reglas (`firestore.rules.draft`, `2d976f31`)

| Decisión                                                          | Porqué                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LWW en `create` y `update` de las cinco colecciones sincronizadas | Es la pieza (4): la nube deja de aceptar lo que llega último. Con ella se cierra la (3): un push ya entregado al SDK cuando cae la red no lo puede frenar el motor, la regla sí                           |
| `>=`, no `>`                                                      | El reintento de un push cuyo ack se perdió lleva el mismo reloj: con `>` se negaría y terminaría como «cambio perdido»                                                                                    |
| Toda escritura trae `updatedAt` numérico                          | Sin eso, un request sin reloj (o con `null`, o un string) pasaba sobre un doc con reloj y lo dejaba sin él; después pasaba la vieja (cuatro salidas medidas por F3)                                       |
| Un doc de la nube sin reloj numérico no bloquea                   | No se encontró escritor que lo produzca (F1), pero la nube real no se miró: la guarda evita que un doc viejo quede sin poder actualizarse                                                                 |
| Sin tope contra `request.time`                                    | Un aparato con el reloj adelantado más que el margen perdería **todas** sus subidas (8 intentos y descarte). El orden lo arregla el cliente al editar (§3)                                                |
| `memoryStats` y `conflicts` fuera de la LWW                       | El resumen es un `set()` total que se recalcula (bajo LWW quedaría congelado tras un reloj futuro); un registro de conflicto no lleva `updatedAt`                                                         |
| Sin `get()`/`exists()`                                            | Se facturan por escritura, también cuando la regla niega                                                                                                                                                  |
| Un tope mira solo lo que la escritura cambia (`kept`)             | Con `{merge: true}` la regla ve el doc ya fusionado: un doc que superó un tope antes de estas reglas no admitía ni su lápida, y el borrado no llegaba nunca a los otros aparatos (O2 y Duet D1-4, medido) |
| `tags`: 40 000 caracteres entre todas, además de 200              | La cantidad sola dejaba 200 de 5 000                                                                                                                                                                      |
| `conflicts`: lo anidado pasa por los topes de una entidad         | Era la colección con menos control (Duet D1-2)                                                                                                                                                            |
| Sin `keys().hasOnly()` (decisión de la 169, no se reabre)         | `pushOne` escribe con `{merge: true}` para no borrar campos de una versión más nueva. Ver §6: Duet opina que es compatible si las reglas se publican antes que la app                                     |
| `reviewEvents` sigue admitiendo escrituras                        | La app ya no las hace, pero cerrarla no quita superficie (quedan cuatro colecciones) y una entrada vieja en cola se perdería                                                                              |

**Lo que estas reglas no cierran, dicho sin adornos.** Sin lista cerrada de campos, un campo no listado, un mapa o
una lista anidados llevan un doc a ~1 MiB: unas 1 000 escrituras siguen llenando el GiB (medido tres veces: O1, O2,
Duet D1-1). Tampoco la frecuencia (20 000 escrituras válidas y chicas), ni leer docs que no existen en una
colección listada (la app lo hace). **Eso lo cierra App Check**, que no entra en esta sesión. El valor de las reglas
es la lista de colecciones, el nivel único, los campos conocidos y la LWW.

## 3. El diseño del motor y de los sellos

**El problema que la regla crea.** Con la LWW en el servidor, una edición hecha sobre una copia cuyo reloj no está
detrás del de este aparato (el otro aparato adelantado, o el reloj propio que retrocedió) se niega siempre. Medido
(F1, regla emulada en jest): editar o borrar sobre una copia con reloj +10 min daba 8 negaciones, el aviso de
«cambio perdido» y lo local volvía atrás. Es la pieza (2) de `R9-126`, aceptada como hueco en la 222 con la
consecuencia de entonces (divergencia callada); con la regla pasaba a ser pérdida en el aparato que está en hora.

**Decisión: el sello se arregla al editar, no al negarse.** `nextUpdatedAt(prev)` (`src/lib/sync/timeUtils.ts`,
`6438e7a6`) = `max(ahora, reloj de la copia que se reemplaza + 1)`. Con relojes sanos da «ahora», como antes.

- Lo llevan: la edición del usuario en cada servicio (carril S), la lápida de un borrado del usuario y el `now` de
  `resolveConflict` (carril E).
- **No lo llevan** las copias que viajan con su reloj: restaurar, el bulk push, lo aparcado de otra cuenta, lo que
  el motor reconstruye al arrancar. Re-selladas, un respaldo viejo le ganaría a la copia nueva de la nube y se
  reabriría `R9-126`. Por eso `writeEntity` no se cambia a ciegas.
- Descartado: el re-sello reactivo dentro del apply que prototipó F2 (escribe la fila local en medio de una entrega,
  con una carrera contra una edición, y hacía ganar a un respaldo propio más viejo: cambio de política en `R9-243`).
- Consecuencia aceptada: en el aparato del reloj adelantado, mi edición llega a 1 ms de su copia y puede levantar un
  conflicto «mío / suyo». Es ruidoso pero no pierde nada.
- Residuo: recrear un doc sobre una lápida del otro con reloj adelantado (no hay fila local de la que leer el
  reloj). Con la regla, la fila nueva se borra al aplicarse la lápida; se cura cuando el tiempo real pasa ese reloj.

**El motor ante `permission-denied`** (carril E):

1. Solo un error con `code === 'firestore/permission-denied'` entra al camino nuevo. Todo otro error sigue por
   `R9-33` como hoy: el motor sale antes que las reglas y con las reglas vivas no cambia nada.
2. Negada y ya explicada (la opción C sacó la entrada, o una re-edición la reemplazó): el flush sigue con el lote,
   sin `lastError`, sin intento y sin backoff.
3. Negada y esperando: cuando llega una copia del otro más nueva que el payload negado, la entrada sale **sin**
   aviso de pérdida (ganó la versión nueva) y deciden LWW o la ventana de 30 s.
4. Si ninguna entrega la explica (la copia nueva está bajo el piso de la query, o el listener está caído): una
   lectura puntual del doc, una vez por payload negado, con plazo. Si no hay nada más nuevo, `R9-33` (es otra causa:
   tope, colección, token). Cuesta una lectura por negación sin explicar; sin ella esas filas no tienen salida.

## 4. Lo que entró

(Se completa al cierre: commits por carril, pruebas y revert por pieza.)

## 5. Compuertas nuevas antes de publicar las reglas (H2, `detail/LANZAMIENTO.md`)

- **El build con el motor y los sellos nuevos tiene que ser el piso en el campo.** Un cliente viejo ante la
  negación: 8 intentos y aviso falso, y sus ediciones sobre un reloj futuro se pierden.
- **Auditoría de producción** (solo lectura, con el OK de Victor): docs con reloj futuro, docs que superan un tope,
  docs en `users/{uid}` raíz o en subcolecciones (las reglas nuevas los dejan inaccesibles y fuera de «Eliminar
  cuenta»).
- **El orden rechazo / take-back en Android** (`R9-240`): con las reglas nuevas se puede provocar por primera vez.
  Receta candidata, sin armar: un APK debug con `useEmulator` contra el emulador de Firestore de esta sesión.
- `notAnonymous()` sigue escrita y sin usar: se activa después de medir el token tras `linkWithCredential` en un
  aparato (en el emulador de Auth con el SDK web ya dice `google.com`: Duet D1-10).

## 6. Para Victor (no bloquean la sesión)

- **`note` y `tags` no tienen tope en la interfaz.** Una nota de más de 200 000 caracteres o un favorito en más de
  200 colecciones se negarían con las reglas nuevas (hoy el límite real es el MiB de Firestore). Opciones: un
  `maxLength` en la interfaz, o subir el tope de las reglas.
- **`hasOnly` (opinión de Duet D1-1).** Una lista cerrada de campos sería lo único que acota de verdad el tamaño, y
  es compatible con `{merge: true}` si las reglas se publican **antes** que la versión de la app que agrega un
  campo. El costo es de proceso: un despliegue de reglas por cada campo nuevo, y olvidarlo es pérdida de datos.
- **`R9-530`** («Eliminar cuenta» con dos aparatos) sigue para el día de publicar: las reglas de esta sesión no
  llevan marca de borrado.

## 7. Sin medir

- Nada en un aparato ni en la nube real: el orden rechazo / take-back nativo, el `get` del servidor con plazo en
  RNFB, la negación sobre docs reales.
- Si una escritura negada cuenta contra la cuota.
- `size()` de un string en producción (en el emulador cuenta unidades UTF-16).
