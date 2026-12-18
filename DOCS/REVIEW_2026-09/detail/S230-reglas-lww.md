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

## 2. El diseño de las reglas (`firestore.rules.draft`, `2d976f31`; cambios de `3654c684`, `ec7a3b2d` y `22ad41f0`)

| Decisión                                                          | Porqué                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LWW en `create` y `update` de las cinco colecciones sincronizadas | Es la pieza (4): la nube deja de aceptar lo que llega último. Con ella se cierra la (3): un push ya entregado al SDK cuando cae la red no lo puede frenar el motor, la regla sí                                                                                                                   |
| `>=`, no `>`                                                      | El reintento de un push cuyo ack se perdió lleva el mismo reloj: con `>` se negaría y terminaría como «cambio perdido»                                                                                                                                                                            |
| Todo doc que QUEDA tiene un `updatedAt` sano                      | Sin eso, un request con `null` o un string pasaba sobre un doc con reloj y lo dejaba sin él; después pasaba la vieja (cuatro salidas medidas por F3). La regla ve el doc ya fusionado: un merge que no manda reloj hereda el de la nube y pasa (Duet D3-4; la app sube siempre el payload entero) |
| Reloj sano (`saneClock`, `ec7a3b2d`): número, de 0 a 1e14         | `NaN`, `Infinity` y 1e308 son `number`: con `NaN` en la nube ninguna escritura volvía a pasar, ni la lápida (revA y Duet D3-1 y D3-2, medido). 1e14 (año 5138) y no «antes de 2100»: ningún tope que un reloj de aparato adelantado pueda cruzar. Un reloj de la nube que no es sano no bloquea   |
| Un doc de la nube sin reloj numérico no bloquea                   | No se encontró escritor que lo produzca (F1), pero la nube real no se miró: la guarda evita que un doc viejo quede sin poder actualizarse                                                                                                                                                         |
| Sin tope contra `request.time`                                    | Un aparato con el reloj adelantado más que el margen perdería **todas** sus subidas (8 intentos y descarte). El orden lo arregla el cliente al editar (§3)                                                                                                                                        |
| `memoryStats` y `conflicts` fuera de la LWW                       | El resumen es un `set()` total que se recalcula (bajo LWW quedaría congelado tras un reloj futuro); un registro de conflicto no lleva `updatedAt`                                                                                                                                                 |
| Sin `get()`/`exists()`                                            | Se facturan por escritura, también cuando la regla niega                                                                                                                                                                                                                                          |
| Un tope mira solo lo que la escritura cambia (`kept`)             | Con `{merge: true}` la regla ve el doc ya fusionado: un doc que superó un tope antes de estas reglas no admitía ni su lápida, y el borrado no llegaba nunca a los otros aparatos (O2 y Duet D1-4, medido)                                                                                         |
| Un texto o unas etiquetas ya fuera de tope se pueden ACORTAR      | Una nota de 250 000 caracteres de la nube no admitía bajar a 240 000, ni su lápida con la copia local ya acortada (revA H4, `ec7a3b2d`). En `tags` (sesión 231, `22ad41f0`): ni la cantidad ni los caracteres suben, y al menos uno baja. Solo en el primer nivel                                 |
| La cuenta de 64 campos admite la lápida de un doc viejo más ancho | `d.size() <= resource.data.size()` contaba las claves que la lápida AGREGA: un doc de más de 64 campos sin `deleted` / `deletedAt` no admitía su lápida. Pasa también lo que solo agrega `updatedAt`, `deleted` y `deletedAt` (`addedKeys().hasOnly`, carril R, `3654c684`)                       |
| `tags`: 40 000 caracteres entre todas, además de 200              | La cantidad sola dejaba 200 de 5 000                                                                                                                                                                                                                                                              |
| `conflicts`: lo anidado pasa por los topes de una entidad         | Era la colección con menos control (Duet D1-2)                                                                                                                                                                                                                                                    |
| Sin `keys().hasOnly()` (decisión de la 169, no se reabre)         | `pushOne` escribe con `{merge: true}` para no borrar campos de una versión más nueva. Ver §6: Duet opina que es compatible si las reglas se publican antes que la app                                                                                                                             |
| `reviewEvents` sigue admitiendo escrituras                        | La app ya no las hace, pero cerrarla no quita superficie (quedan cuatro colecciones) y una entrada vieja en cola se perdería                                                                                                                                                                      |

**Lo que estas reglas no cierran, dicho sin adornos.** Sin lista cerrada de campos, un campo no listado, un mapa o
una lista anidados llevan un doc a ~1 MiB: unas 1 000 escrituras siguen llenando el GiB (medido tres veces: O1, O2,
Duet D1-1). Tampoco la frecuencia (20 000 escrituras válidas y chicas), ni leer docs que no existen en una
colección listada (la app lo hace). **Eso lo cierra App Check**, que no entra en esta sesión. El valor de las reglas
es la lista de colecciones, el nivel único, los campos conocidos y la LWW.

**Lo que la LWW no cierra** (Duet D3-4 y D3-10, medido; sin `get()` no se cierra, y está dicho en el encabezado del
borrador): `delete()` y volver a crear con un reloj viejo, en dos peticiones (un lote y una transacción sí se
niegan), y un merge o un `update()` que no manda reloj. Un doc de 64 campos no admite un campo nuevo de una
versión más nueva de la app (D3-11): es el costo de no tener lista cerrada.

## 3. El diseño del motor y de los sellos

**El problema que la regla crea.** Con la LWW en el servidor, una edición hecha sobre una copia cuyo reloj no está
detrás del de este aparato (el otro aparato adelantado, o el reloj propio que retrocedió) se niega siempre. Medido
(F1, regla emulada en jest): editar o borrar sobre una copia con reloj +10 min daba 8 negaciones, el aviso de
«cambio perdido» y lo local volvía atrás. Es la pieza (2) de `R9-126`, aceptada como hueco en la 222 con la
consecuencia de entonces (divergencia callada); con la regla pasaba a ser pérdida en el aparato que está en hora.

**Decisión: el sello se arregla al editar, no al negarse.** `nextUpdatedAt(prev)` (`src/lib/sync/timeUtils.ts`,
`6438e7a6`) = «reloj de la copia que se reemplaza + 1» si ese reloj es un número finito y no queda atrás de
«ahora»; si no, «ahora» (`NaN`, infinitos y lo que no es número dan «ahora»; Duet D6-12). Con relojes sanos da
«ahora», como antes. Sobre un reloj de 1e14 − 1 o más da uno que `saneClock` niega: `R9-946`.

- Lo llevan: la edición del usuario en cada servicio (carril S), la lápida de un borrado del usuario y el `now` de
  `resolveConflict` (carril E).
- **Desde la 233 (§10):** las altas y las ediciones de la persona sellan con `nextUserStamp`
  (`src/lib/sync/userStamp.ts`): un paso por delante de lo que el motor conoce del doc (`newestKnownClock`: la
  fila, las marcas, «lo suyo» de un conflicto pendiente y las lápidas adelantadas que recibió, `tombstonesAhead`),
  no solo de la fila (`R9-936`, `R9-943`). La fila que escribe el pliegue de notas, sobre la más nueva del grupo
  (`foldClock`, `R9-948`). Con dos motores montados, la lápida toma también lo que conoce el motor al que va
  (`forwardTarget`, `R9-950`).
- **No lo llevan** las copias que viajan con su reloj: restaurar (sin cuenta; con cuenta, ver abajo), el bulk push,
  lo aparcado de otra cuenta, lo que el motor reconstruye al arrancar. Re-selladas, un respaldo viejo le ganaría a
  la copia nueva de la nube y se reabriría `R9-126`. Por eso `writeEntity` no se cambia a ciegas.
- **Corregido en la 233 (el inventario de sellos, por lectura): restaurar CON cuenta sí se re-sella.** Cuando el
  motor dice qué cuenta tomaría la cola (`queueAccount`), `BackupService.ts` re-sella TODA fila restaurada
  (favoritos, notas, resaltados y tarjetas, no solo sus lápidas) antes de escribirla y encolarla: `restoreClocks`,
  la más nueva en `top = max(Date.now(), lastRestoreTop + 1)` (`nextRestoreClocks`) y las demás escalonadas por
  debajo, en el orden de sus relojes del archivo. Es la opción B de
  `R9-126` («el respaldo gana»), y hasta la 233 no miraba ninguna copia de la nube (desde la 234, la viñeta
  siguiente). Sin cuenta, las filas conservan los relojes del
  archivo. Lo que no re-sella es el motor: `queueRestored` → `writeEntity` sube la copia con el reloj que recibe
  (las filas CONTROL de `R9-940`). Con una copia de la nube adelantada y la LWW, el restore pierde el doc sin
  aviso (medido en la 233): `R9-949`. Victor decidió «que el respaldo gane igual» (2026-12-16): sellar lo
  restaurado por encima de lo que el motor conoce del doc, en la próxima sesión de sync; es un cambio de esta
  política.
- **Desde la 234 (§11): el respaldo gana igual, con un piso por doc y la espera.** Con cuenta, `importBackup`
  primero espera a la nube (`awaitServerCaughtUp`: el primer snapshot del servidor de cada colección a la que el
  restore encola filas; plazo 15 s, 0 lecturas; un oyente caído o una colección sin adaptador no cuentan como
  confirmados; sin sesión da «sin confirmar» antes de mirar la lista, y avisa aunque no encole nada: VISTOS 235,
  Duet D17-18), toma el freno (`holdRemoteChanges`) y lee el piso de cada doc: `max(newestKnownClock, reloj de la
fila local que el import reemplaza)` (notas: también el de su `vnote:`). El sello de cada doc es
  `max(reloj de restoreClocks, piso + 1)`: solo sube el doc que lo necesita, la escalera de `restoreClocks` no se
  corre (un doc adelantado arrastraría todo el respaldo al futuro). Un piso que no es sano (no finito, ≤ 0 o
  `piso + 1 ≥ 1e14`) no se usa (`R9-946`). Las lápidas del pliegue viajan con `data: {updatedAt: piso}`: filas y
  lápidas ganan sobre la misma fuente. Si la espera vence o no hay sesión, restaura igual y avisa
  (`cloudUnconfirmed`, un párrafo en el diálogo de reiniciar). Sin cuenta nada cambia: las filas conservan los
  relojes del archivo. El motor sigue sin re-sellar (`writeEntity`, `batchEntity` para copias, el bulk push, lo
  aparcado): el re-sello es de `BackupService`, sobre lo que el motor y la fila conocen. Consecuencias aceptadas:
  lo que el otro aparato escribe durante o después del import gana por su reloj; un doc subido salta arriba en las
  listas por reloj; en el otro aparato, lo restaurado llega 1 ms por encima de su copia y puede levantar un
  conflicto «mío / suyo». Sin sesión, y sin un motor montado del dueño con sesión, no hay fuente para la lápida
  adelantada (con uno, la da `R9-951`); para el conflicto pendiente no hay ninguna (M1): queda el aviso (Duet
  D17-11).
- Descartado: el re-sello reactivo dentro del apply que prototipó F2 (escribe la fila local en medio de una entrega,
  con una carrera contra una edición, y hacía ganar a un respaldo propio más viejo: cambio de política en `R9-243`).
- Consecuencia aceptada: en el aparato del reloj adelantado, mi edición llega a 1 ms de su copia y puede levantar un
  conflicto «mío / suyo». Es ruidoso pero no pierde nada.
- Residuo: entre el arranque y la primera entrega del oyente, una lápida ajena adelantada no se conoce (`R9-936`,
  S233). Sin sesión, la puerta da 0, salvo que haya motores montados de la cuenta de la tienda (desde la 234,
  `R9-951`: `newestKnownClock` y la lápida de `queueDelete` les preguntan; el viejo desmontado antes de que el nuevo
  lea al dueño queda en `R9-956`).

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

## 4. Lo que entró (rama `fix/s230-reglas-lww`, sobre `aba85103`)

| Pieza                        | Commits                                                                            | Qué                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El arnés                     | `f3d036e0`, `b35fa82d`, `6979c32d`, `bdb66613`, `ceb91f72`, `e3571044`             | `npm run test:rules`, el emulador oculto, `RULES_DRAFT_MUTANT`; `firebase-tools` con versión exacta (`b0c41b20`, sesión 231); el lanzador endurecido y el job `rules` del CI (`e34f17a8`, Duet D5)                                                                                                   |
| La medición (ola 1)          | O2 `f85d7cdf`, `249a64f1`; O1 `6c924347`; F3 `9318468c`, `03c55f09`                | Operaciones y matriz de abuso, los payloads reales contra los topes, la LWW con dos clientes en el emulador                                                                                                                                                                                          |
| Las reglas                   | `2d976f31`, `3654c684`, `ec7a3b2d`, `22ad41f0`, `edd3ab1e`                         | El borrador (§2). Sin publicar                                                                                                                                                                                                                                                                       |
| Las pruebas de las reglas    | carril R `57aa84d6` a `96fbce55`; R2 `6d0359b5`; sesión 231 `22ad41f0`, `35374d39` | 9 suites, **249 de 249** en el emulador. Mutación: R2, 125 mutantes y 8 vivos, todos equivalentes (de su lista; la corrida no tiene commit propio, y el M04 de Duet D3 era otro mutante, vivo hasta `35374d39`); la rama de `tagsOk`, 14 y 4 equivalentes; los 8 de Duet D3, 7 mueren y M63 equivale |
| Los sellos (carril S)        | `6438e7a6`, `57df29cc`, `b952df50`, `2d9400f6`, `769085a2` a `298aaf6b`            | `nextUpdatedAt` en resaltados, favoritos, tarjetas y notas                                                                                                                                                                                                                                           |
| El motor (carril E)          | `4abb9a4d` a `a8cd8533`                                                            | La negación en cinco piezas (§3), el sello de la lápida (`newestClockOf`) y de `resolveConflict` (`stampOver`)                                                                                                                                                                                       |
| Las pruebas del motor        | E2 `fa91d945` a `17af122e`; revB `36592149`                                        | 39 pruebas más; toda mutación no equivalente de la lista del carril V cae por aserción. Las sondas del revisor B, como pruebas                                                                                                                                                                       |
| Las sondas de Duet D2 (S231) | P1 `7827f779`; P2 `71dee3b2`                                                       | 24 y 33 filas que fijan como HUECO lo que D2 leyó y resultó cierto (§8). Sin tocar `src/`                                                                                                                                                                                                            |

Revisores: dos Fable independientes (revA, las reglas; revB, el motor y los sellos): «no bloquea». Duet: D1 (el
borrador y el arnés, 13 hallazgos), D2 (segunda lectura del motor; no cuenta como revisor de sync) y D3 (las
reglas finales, 14 hallazgos); en la 231, D4 (las reglas finales otra vez, 7 hallazgos) y D5 (autor del lanzador
y del job de CI, revisado acá). En `src/`: 6 archivos, 614 líneas más y 25 menos (`SyncEngine.ts`, 504).

Números del cierre (sesión 231): `npm run test:rules` 249 de 249; `NODE_ENV=development npm run validate` exit 0,
754 suites, 9 550 de 9 550 (medido en `71dee3b2`; en `4704cdd8`, el CI verde; repetido en `af27f046` en la 232).
**Nada se publicó**: ni reglas, ni datos, ni un build. La rama se mergeó a `main` al
cierre de la 231 (`4704cdd8`, con el OK de Victor y el CI verde).

## 5. Compuertas nuevas antes de publicar las reglas (H2, `detail/LANZAMIENTO.md`)

- **El build con el motor y los sellos nuevos tiene que ser el piso en el campo.** Un cliente viejo ante la
  negación: 8 intentos y aviso falso, y sus ediciones sobre un reloj futuro se pierden.
- **Auditoría de producción** (solo lectura, con el OK de Victor): docs con reloj futuro, docs que superan un tope,
  docs en `users/{uid}` raíz o en subcolecciones (las reglas nuevas los dejan inaccesibles y fuera de «Eliminar
  cuenta»). Entre ellos, los docs viejos con **ids anidados** (`memoryCards/Genesis/1/1`: el id con barras es una
  ruta de más niveles, fuera del alcance del cliente con las reglas nuevas; lo anotó el principal de la 230).
- **El orden rechazo / take-back en Android** (`R9-240`): con las reglas nuevas se puede provocar por primera vez.
  Receta candidata, sin armar: un APK debug con `useEmulator` contra el emulador de Firestore de esta sesión.
- `notAnonymous()` sigue escrita y sin usar: se activa después de medir el token tras `linkWithCredential` en un
  aparato (en el emulador de Auth con el SDK web ya dice `google.com`: Duet D1-10).
- **La auditoría cuenta además** (Duet D3): relojes que no son sanos (`NaN`, infinitos, negativos, 1e14 o más; no
  bloquean, pero dicen qué escritor los produjo) y los sanos desde 1e14 − 1 hasta 1e14 sin llegar (`R9-946`: la
  regla no los bloquea, pero la app ya no puede editar ni borrar ese doc; Duet D10-9), registros de `conflicts` con una versión ANIDADA fuera de tope
  (`kept` y «acortar» no valen en lo anidado: ese registro no se puede volver a escribir, D3-9), y docs de
  `bookmarks` que alguna versión vieja todavía escriba.
- **El piso de build es posterior a la versión que dejó de escribir `bookmarks`** (D3-14): las reglas nuevas solo
  la dejan leer y borrar.
- **El canario de `size()`, al publicar** (revA): en el emulador `size()` de un string cuenta unidades UTF-16,
  como `.length` en JS (100 000 caracteres astrales pasan en `text`, 200 000 no); que producción cuente igual no se
  pudo verificar (§7). La forma del canario no está decidida; candidata: una escritura de prueba con caracteres
  fuera del plano básico a un carácter del tope, con una cuenta de prueba.
- **El tope de `note` y de `tags` en la interfaz** (decisión de Victor, sesión 231): la interfaz corta en el mismo
  número que las reglas (200 000 caracteres; 200 colecciones) antes de publicarlas. Hecho en la 232 (`1b112999`, Duet D8; `R9-945`).
- **Ningún build desde `main` antes de los arreglos de la 233.** `R9-939` (c) muerde con las reglas de HOY (la
  lápida queda bajo la copia, medido; que el otro aparato la ignore está medido para (a) e inferido para (c), sin
  fila propia; Duet D10-17) y lo trae el sello nuevo (como `R9-937`, que Victor aceptó; lo arregla `c8248f8e`, en la
  rama de la 233); y el build que lleve el motor y los sellos es el piso del
  día de publicar: tiene que llevar también los arreglos de `R9-936`, `R9-938` a
  `R9-944`, y el de `R9-947` si se elige el arreglo en la app (Duet D6-2). **Sesión 233 (§10):** los arreglos de
  `R9-936` y de `R9-938` a `R9-944`, más `R9-948` y `R9-950`, están en la rama de la sesión (`fix/s233-sellos`),
  con su verificación de cierre hecha, salvo `R9-950` (sin carril de verificación: sus filas, vistas fallar por el
  carril y por Duet D12, y el revisor de sync); el empate de la
  unión de `R9-939`, cerrado por la ronda 2. `R9-946` ya no va en el build (opción A, abajo). **Sigue: ningún build
  desde `main` hasta mergear esa rama.** Y el build piso del día de publicar lleva además los arreglos de `R9-949`
  (abajo) y `R9-951` (el relevo al revés), y la decisión de `R9-952` con la auditoría. **Mergeada a `main` al
  cierre de la 233 (`eded93fc`).** **Sesión 234 (§11):** los arreglos de `R9-949`, `R9-951`, `R9-955`, la ronda 4
  de `R9-939` y `R9-953` están en `main` desde `ab185e3e` (merge de `fix/s234-restore`, CI verde); el build piso los lleva.
  **Sesión 238 (§17):** los arreglos de `R9-957` y `R9-958` (rama `fix/s238-sync`); en `main` desde `74dec9b4` (CI verde); el build piso los lleva también.
- **Restaurar con cuenta ante la nube adelantada (`R9-949`, sesión 233).** Con la LWW, el restore pierde el doc
  sin aviso. Victor decidió «que el respaldo gane igual» (AskUserQuestion, 2026-12-16): sellar lo restaurado por
  encima de lo que el motor conoce del doc. Va a la próxima sesión de sync; hasta entonces, compuerta H2.
  **Cerrada en la 234** (§3 y §11): la espera, el piso por doc y el aviso. Queda en vivo (la 235): la latencia real
  del primer snapshot frente al plazo de 15 s.
- **El sello sobre un reloj que no es sano (`R9-946`): opción A, sesión 233.** Sin arreglo en la app (el candidato,
  descartado por lo medido); lo decide la auditoría de producción, como `R9-947`, y **la auditoría tiene que correr
  ANTES de cortar el build piso**. Si encuentra algún reloj de 1e14 − 1 o más: reparar ese doc en la nube, o la
  opción B (el sello y el LWW de entrada, juntos) con un piso nuevo.
- **Qué se hace con un doc que ya estaba fuera de tope (`R9-947`)**, con el resultado de la auditoría. El detalle
  de los dos, en §8, §10 y en `BUGS.md`.
- **App Check, al menos en monitoreo** (paso 5 de `detail/S169-tanda-v4.md` §4; el encabezado del borrador lo
  pide antes de publicar; Duet D6-6): `R9-136`.
- **Un plan de vuelta atrás** (D3): si las reglas nuevas niegan en masa, se vuelven a publicar las vivas de hoy
  (las 9 líneas). **Ojo (Duet D6-1):** al publicar, el borrador pasa a `firestore.rules`; antes hay que copiar las
  9 líneas a un archivo propio (p. ej. `firestore.rules.prev`, con su sha en `__tests__/firestoreRules.test.ts`) y
  el plan publica ESE archivo (copiarlo sobre `firestore.rules`, o apuntar `firebase.json` a él, y
  `firebase deploy --only firestore:rules`; `firebase.json` publica `firestore.rules`; Duet D10-19).
  Lo decide y lo hace Victor; el motor trata una negación sin explicar como `R9-33` (8 intentos y aviso), así que
  lo negado en esa ventana se pierde con aviso.

## 6. Decidido por Victor en la sesión 231 (AskUserQuestion, 2026-12-15)

- **`note` y `tags` sin tope en la interfaz: «Tope en la interfaz».** Una nota de más de 200 000 caracteres o un
  favorito en más de 200 colecciones se negarían con las reglas nuevas (hoy el límite real es el MiB de
  Firestore). Queda de compuerta (§5); construido en la 232 (`1b112999`, Duet D8; §9).
- **Un job de CI para `npm run test:rules`: «Sí, en cada push».** Corre siempre porque `payloadsReales` importa
  código de la app. Lo escribió Duet (D5, Opus 5.5) con el lanzador endurecido (D3-7, D3-8 y D3-13) y se revisó
  acá: cada conducta nueva vista fallar con el lanzador de antes, en Windows; las señales, solo en su Linux.
- **`hasOnly` (opinión de Duet D1-1): «No se reabre».** Una lista cerrada de campos sería lo único que acota de
  verdad el tamaño, y es compatible con `{merge: true}` si las reglas se publican **antes** que la versión de la
  app que agrega un campo. El costo es de proceso: un despliegue de reglas por cada campo nuevo, y olvidarlo es
  pérdida de datos. El tamaño lo cierra App Check.
- **`R9-530`** («Eliminar cuenta» con dos aparatos) sigue para el día de publicar: las reglas de esta sesión no
  llevan marca de borrado.

## 7. Sin medir

- Nada en un aparato ni en la nube real: el orden rechazo / take-back nativo, el `get` del servidor con plazo en
  RNFB, la negación sobre docs reales.
- Si una escritura negada cuenta contra la cuota.
- `size()` de un string en producción (en el emulador cuenta unidades UTF-16): el canario del §5.
- ~~El job de CI de `npm run test:rules`~~: corrió en el primer push (run `49722867884`, 249 de 249, Java 21).

## 8. Sesión 231: el triaje de Duet D2 y D3, corrido

Los informes están en `_scratch/S230-duet/D2-vuelta/` y `D3-vuelta/`. Nada de D2 se dio por cierto por lectura:
dos carriles (P1, la negación; P2, los sellos) armaron cada secuencia en jest contra `6d0359b5`.

**D3 (las reglas).** D3-1 y D3-2 ya estaban (`saneClock`); D3-3 y D3-6 también (`RULES_RUN_ID`). D3-4 y D3-10:
texto corregido (§2 y el encabezado del borrador). D3-5: de sus 8 mutantes no equivalentes, 6 ya morían, M63 es
equivalente (un string en `tags` da error en `join` y el error niega) y M04 seguía vivo: lo mata una fila nueva
de `colecciones` (`35374d39`). D3-9 y D3-14: diseño, con su compuerta (§5). D3-11: diseño (§6, `hasOnly`), sin compuerta; lo fija la fila «a
new field does not» de `kept` (sobre 70 campos: la misma rama). D3-12: versión exacta. D3-8 y D3-13 (el lanzador):
los arregló Duet D5, junto al job de CI; D3-7, en parte: SIGINT y SIGTERM en Linux; con SIGKILL el emulador queda
vivo (la limpieza a mano, en RECETAS) y en Windows las señales están sin probar (Duet D6-16).

**D2 (el motor y los sellos).** Todo pide un aparato con la hora adelantada, o el oyente caído.

| D2  | Veredicto, corrido                                                                                                                                                                                                                        | Con las reglas de hoy                                                                                                                                  | Lo trae la 230             | Número y destino                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ------------------------------------ |
| H1  | Cierto: la lectura puntual de una negada mueve el cursor; con el oyente caído, un doc del otro queda bajo el piso tras reiniciar, sin aviso                                                                                               | No por esa puerta. El mismo salto por `resolveConflict` (keepMine) ya pasa en main                                                                     | Sí (`readDenied`)          | `R9-941`, compuerta H2               |
| H2  | Cierto (es revB H2): dos aparatos sellan «reloj + 1» sobre la misma copia adelantada y quedan distintos sin conflicto                                                                                                                     | Sí                                                                                                                                                     | Sí (el sello)              | `R9-937`, ACEPTADO por Victor        |
| H3  | El paso es cierto, el desenlace no: con el oyente vivo el take-back trae la copia. Con el oyente caído: borrado aquí, vivo en la nube, hasta reiniciar                                                                                    | No                                                                                                                                                     | Sí                         | `R9-942`, compuerta H2               |
| H4  | Cierto: la lápida que `settleIntents` reconstruye lleva `intent.at`. (a) y (b) son anteriores; (c), sobre mi edición sellada «+1», es nueva                                                                                               | Sí: (a) y (c), el otro ignora el borrado ((c) inferido, sin fila propia); (b), se deshace aquí sin aviso (sonda «HUECO D2-H4 (b)», el orden del arnés) | Solo (c)                   | `R9-939`, compuerta H2               |
| H5  | Cierto el sello. Con LWW: 8 negadas contra la lápida PROPIA, aviso, y lo recreado se va                                                                                                                                                   | No si el otro escuchaba (la 230 lo mejora)                                                                                                             | Con LWW, sí en su forma    | `R9-936` (con revB H1), compuerta H2 |
| H6  | Cierto: las lápidas en lote (`pushNotesFold`, el import de un respaldo) salen con el reloj de ahora                                                                                                                                       | Sí, angosto                                                                                                                                            | No                         | `R9-940`, compuerta H2               |
| H7  | Cierto el sello y la salida sin aviso; falso que se pierda al reiniciar con LWW (el conflicto vuelve con «mío» al día). Cierta la mitad keepTheirs: se va la edición que la tarjeta no mostraba (sonda «keepTheirs después»; VISTOS, 231) | Sí: pisa «lo suyo» en la nube con reloj menor                                                                                                          | El sello no; la salida, sí | `R9-943`, compuerta H2               |
| B1  | Cierto como conducta, sin pérdida callada: una negada por otra causa y más vieja que una copia del otro sale sin aviso                                                                                                                    | Solo si hay una negación                                                                                                                               | Sí                         | Sin número (`VISTOS-SIN-NUMERO.md`)  |
| B2  | Cierto: `firestoreFn()` está fuera del `try` de `readDenied`; un rechazo sin manejar, y la lectura queda gastada                                                                                                                          | En teoría                                                                                                                                              | Sí                         | `R9-944`, compuerta H2               |
| B3  | **Falso**: el flush que `flushAgain` relanza arma su lote con `isDue`                                                                                                                                                                     | —                                                                                                                                                      | —                          | —                                    |
| B4  | Por lectura: la carrera lectura / escritura es anterior, y perderla da el «ahora» de antes; con LWW, sin medir (D2: negada y explicada)                                                                                                   | Igual que antes                                                                                                                                        | No                         | Sin número                           |

Desde la 233 esas sondas tienen otro nombre y fijan el arreglo (§10): H4, «R9-939 (a)», «(b)» y «(c)» (en (b) la
copia ya no deshace el borrado); H6, «R9-940 D2-H6, …»; H1, «ARREGLADO R9-941 …»; H3, «ARREGLADO R9-942 …»; B2,
«ARREGLADO R9-944 (D2-B2)». La tabla queda como la midió la 231.

**Duet D4 (las reglas finales; volvió al cierre de la 231, ya mergeada la rama).** 82 mutantes en su emulador:
sobreviven los equivalentes y M04, que acá ya muere desde `35374d39` (D4 no dice contra qué commit corrió;
probablemente la suite de antes). Las dos ramas de
«acortar» y `saneClock`, atacadas en secuencias: sin trinquete, y ningún `||` convierte un error en «permite».
Nuevo: `R9-946` (D4-1, re-medido acá: `nextUpdatedAt` sobre un reloj de 1e14 − 1 o más da un reloj que
`saneClock` niega) y `R9-947` (D4-2, D4-3 y D4-5: a un doc que ya estaba fuera de tope se le niega la lápida con
una copia más larga o distinta, la errata del mismo largo y crecer; y, B6, restaurar un respaldo como alta sobre un
doc borrado), los dos compuerta H2. D4-4, D4-6 y D4-7, sin
número (`VISTOS-SIN-NUMERO.md`). Informe: `_scratch/S231-duet/D4-vuelta/`.

**Decisiones de Victor (AskUserQuestion, 2026-12-15).** Recrear tras una lápida adelantada, ajena o propia
(`R9-936`): compuerta antes de publicar las reglas. El empate del «+1» (`R9-937`): aceptado. La familia del sello
de la lápida (`R9-938`, el defecto de E2 de las filas 9b y 9c; `R9-939`; `R9-940`): compuerta, los tres. Decidido
por el principal, por la delegación del diseño técnico de sync (CONTINUAR §7) y del lado conservador: `R9-941` a
`R9-944` son compuerta también. **El motor no se tocó en la 231**: cualquier cambio invalida las dos revisiones
Fable y la mutación de cierre de E2; los arreglos van juntos a una sesión propia de sync, con revisores.

Arreglos candidatos, de los carriles (sin escribir): `R9-939`, `settleIntents` con
`nextUpdatedAt(intent.before, intent.at)`; `R9-940`, `queueWrites` y `queueRestored` con
`nextUpdatedAt(newestClockOf(...))`; `R9-936` y `R9-943`, sellar el alta sin fila y la edición con conflicto
pendiente sobre `newestClockOf`; `R9-941`, que la copia de `readDenied` no sume al cursor (y el `advanceCursor`
de `resolveConflict` con el oyente caído); `R9-942`, `settleDenied` después del corte `R9-738`; `R9-944`, el
`firestoreFn()` dentro del `try`. Lo que entró y lo descartado, en §10.

## 9. Sesión 232: Duet D6, D7 y D8 (Opus; sin tocar el motor)

- **D6** (lector de los docs de la 231): 25 hallazgos; lo cierto, corregido en `b141c7cf` (el plan de vuelta atrás
  publica una COPIA de las 9 líneas vivas, `R9-946` en el piso de build, App Check en §5, la fórmula de
  `nextUpdatedAt`, `R9-939` (b)). Fueron a VISTOS (232): D6-23 y D6-24. Sin decidir: D6-17 (si la mitad
  keepTheirs de H7, una edición que se pierde, lleva número; es sync). D6-15, cierto en parte: la fila «a new field
  does not» de `kept` ya existía (§8). Informe: `_scratch/S232-duet/D6-vuelta/`.
- **D7** (autor de pruebas de reglas, `99eaee3e`): 13 filas nuevas (262 de 262). Las de `R9-947` en `kept` FIJAN la
  conducta de hoy; los mutantes «lápida libre» en `strOk` y en `tagsOk` (S4, T1) solo los matan ellas: si se
  decide arreglar `R9-947` en las reglas, son las que se dan vuelta a propósito. Las otras 9 (−0, 1.5, 2^53,
  `operaciones` y las dos de `null`) mueren con mutantes que ya mataban filas viejas: fijan un contrato, no cubren
  una rama nueva (D7). Cada una de las 13, vista caer acá con su mutante (los logs, en `_scratch/S232-mut/`).
  `f3PendingWrite` sin plazos (D4-6): la devolución del SDK llega en dos formas (medido en 30 repeticiones) y las
  dos se aceptan; 10 de 10 seguidas en Windows (acá, sin log guardado; D7, en su máquina: 25 de 25 sin carga, y 24
  de 25 con carga, la otra por el puerto); queda una red de 20 s (`SAFETY_MS`); el mutante sin LWW sigue muriendo
  ahí. Mutantes: `_scratch/S232-mut/`.
- **D8** (autor de `R9-945`, `1b112999`): el tope en la interfaz (ver `BUGS.md`). Sin `maxLength` a propósito.
- **D9** (revisor independiente de D7 y D8): armado al cierre de la 232 (`_scratch/S232-duet/D9/`), para cargar en la 233 con D10 (lector de los docs).

## 10. Sesión 233: los arreglos del motor

Fecha: 2026-12-16. Ningún informe dice haber desplegado algo. Cada carril trabajó en su worktree (sobre `d8097c61`
o sobre la rama ya avanzada); sus commits están en la rama de la sesión, `fix/s233-sellos` (el último de código,
`f5c9c5da`). Los shas de abajo son los integrados; los de los informes son de los worktrees. Informes:
`_scratch/S233-informes/` (los carriles, las verificaciones `verif-*.md`, el inventario de sellos, el lector de dos
motores y el revisor de sync); Duet: `_scratch/S233-duet/D11-vuelta/` y `D12-vuelta/`; evidencia de revertir de B
y D: `_scratch/S233-evid/`. El detalle de cada número, en `BUGS.md`.

**Lo que entró, por carril.** «Después»: los arreglos angostos que siguieron a la verificación, al revisor de sync y
a Duet D12.

| Carril  | Número             | Commits                                                                                      | Qué                                                                                                                                                                                                                                                 |
| ------- | ------------------ | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A       | `R9-939`           | `c8248f8e`; ronda 2 `65bb923c`; ronda 3 `0778b837` (después)                                 | La lápida que `settleIntents` reconstruye: sobre `before` (ronda 1); sobre `deleteSeen`, en disco, la fila que leyó el anuncio del borrado (ronda 2); con `deleteSeen` null, la hora del anuncio (ronda 3)                                          |
| A       | `R9-938`           | `738ed2b6`; `86cb2678` (9g); `861d0b6c` (después, el revisor)                                | `WriteIntent.seen` (en memoria); `queueDelete` sella sobre `max(newestClockOf, seen)`; solo un anuncio de borrado pone `seen`                                                                                                                       |
| B       | `R9-940`           | `6e43b10d`                                                                                   | `batchEntity` en `queueWrites` y `queueRestored`; el pliegue pasa el reloj de cada fila que borra (`NotesFold.removedClocks`)                                                                                                                       |
| C       | `R9-936`, `R9-943` | `23109f50` (la puerta), `0f54a059` (`R9-936`), `1a0a3af4` (`R9-943`), `2414f110` (el relevo) | Las altas y las ediciones de la persona sellan con `nextUserStamp`, sobre `newestKnownClock` (lo que el motor conoce del doc, «lo suyo» de un conflicto y las lápidas adelantadas de `tombstonesAhead`, en los motores montados de la misma cuenta) |
| D       | `R9-941`           | `d59f4cea`                                                                                   | La copia de `readDenied` no mueve el cursor (`pointRead`); el avance de `resolveConflict` no corre con el oyente caído (`ServerSync.down`)                                                                                                          |
| D       | `R9-942`           | `422a8660`                                                                                   | El corte de `R9-738` se mira antes de `settleDenied`                                                                                                                                                                                                |
| D       | `R9-944`           | `0a0318aa`                                                                                   | `firestoreFn()` dentro del `try` de `readDenied`                                                                                                                                                                                                    |
| E       | `R9-946`           | `2c91e77e`, `a020de72`, `40b822c5`                                                           | Solo mediciones (jest con `lwwOk` entera y filas de reglas en el emulador); sin arreglo                                                                                                                                                             |
| E       | —                  | `793374c4`                                                                                   | La cabecera de `timeUtils.ts`, contra el código de hoy (Duet D6-24)                                                                                                                                                                                 |
| F       | `R9-948`           | sondas `ce28bea4`; `ac236574`, `46ac56ce`; `1fc681fb` y `f5c9c5da` (después)                 | `foldClock`: la fila que escribe el pliegue, un paso por delante de la más nueva del grupo (en milisegundos, sin los relojes fuera del rango de `Date`)                                                                                             |
| F       | `R9-949`           | sondas `ce28bea4`, `46ac56ce`                                                                | Solo mediciones (N3, N2 y el control de B); sin arreglo: decisión de Victor                                                                                                                                                                         |
| G       | `R9-950`           | sonda `b95370e3`; `72032986`                                                                 | `forwardTarget`: con dos motores, la lápida toma también lo que conoce el motor al que va                                                                                                                                                           |
| G       | — (D11-F4)         | `54e4b743`                                                                                   | La lectura puntual con el oyente caído no toca `lastError` ni `lastSyncedAt` (en `R9-941`)                                                                                                                                                          |
| D9      | `R9-945`           | `e3b2c6af` a `4ce0c6ed` (7)                                                                  | El triaje de Duet D9 (en `R9-945`)                                                                                                                                                                                                                  |
| Revisor | —                  | `df8a029d`                                                                                   | Dos filas verdes «HUECO S233-revF»: el relevo al revés, medido (en `R9-950`)                                                                                                                                                                        |

**Las verificaciones de cierre** (revert por pieza y mutantes; cada mutante vivo y no equivalente, muerto por una
fila nueva vista fallar con él). MEDIDO.

- `R9-938` y `R9-939` (ronda 1): sobre `738ed2b6`; filas `6dcef94a` y `86cb2678`.
- `R9-940`, `R9-941`, `R9-942` y `R9-944`: sobre `0a0318aa`; filas `9dbdc997` (`R9-941`) y `2412f666` (`R9-942`);
  `R9-940` y `R9-944`, sin filas nuevas.
- `R9-936` y `R9-943`: sobre `2414f110`; filas `81b2bcb5` (la poda de `tombstoneAheadOf`, el relevo que no pregunta a
  otra cuenta y el VISTO del milisegundo igual).
- `R9-939` (ronda 2) y `R9-948`: sobre `46ac56ce`; filas `98a73dd5` y `8e68fe01`. De aquí salieron la regresión del
  reloj fuera del rango de `Date` (`1fc681fb`) y el caso de `deleteSeen` null (`0778b837`).
- `R9-950`: sin carril de verificación. Sus filas, vistas fallar por el carril G (5 de 6 antes del arreglo, también
  con el `src/lib/sync` de `d8097c61`) y por Duet D12.

**Duet** (lectores independientes, Opus 5.5; sin push ni despliegue).

- **D9** (revisor de D7 y D8, armado en la 232): 10 hallazgos; 7 ciertos y arreglados (`R9-945`), D9-7 y D9-9 sin
  cambio, D9-10 y lo de la cadena de sync a VISTOS.
- **D10** (lector de los docs de la 232): triaje en `1f806457`, aplicado en `cfa9f69c`.
- **D11** (lectura adversaria de los 10 primeros parches del motor): F1, `R9-949`; F2, la ronda 2 de `R9-939`; F3,
  `R9-950`; F4, `54e4b743` (en `R9-941`); F5, sin hueco (los tres mutantes ya mueren: `none.down = true` con la fila
  «SIN OYENTE» de `9dbdc997`, y las dos ramas de `seen` con 9e, «intención NUEVA» y la fila d de `R9-950`; D11 las
  daba por equivalentes); F6, costo conocido de `R9-944` (VISTOS).
- **D12** (segunda lectura, los 36 parches): D11-F2, F3 y F4, cerrados con filas que fallan al revertir. F1, la
  consecuencia de `R9-943` (pendiente de diseño); F2 y F3, VISTOS; F4, `f5c9c5da` (`R9-948`); F5, VISTOS.

**El revisor de sync** (Fable, sobre `81b2bcb5`; `_scratch/S233-informes/revisor-fable.md`): **«no bloquea el
merge».** No encontró ninguna pérdida nueva en silencio, salvo la del punto 1.

1. `seen` por doc: regresión de `R9-938`, angosta. Arreglada en `861d0b6c`.
2. `R9-943`, el keepMine implícito: aceptable; la decisión de fondo no es de esta sesión.
3. El arranque frente al camino vivo: bien. El empate «borrado anunciado ANTES de mi edición», a VISTOS.
4. `R9-942` con el oyente vivo: bien.
5. `queueRestored` sella antes de leer la cola: lado conservador; opcional, junto con `R9-949`.
6. `tombstonesAhead`, `mountedEngines` y `forwardTarget`: bien entre sí. El relevo al revés, medido (`df8a029d`, en
   `R9-950`).
7. La puerta `nextUserStamp`: solo la llaman acciones de la persona. Detalle sin número (VISTOS): en `[chapter].tsx`,
   `lectio.tsx` y `addCard` el sello se toma antes del `await intend`.
8. Lo que nadie miró: nada que bloquee.

**Lo descartado, con su porqué.**

- `R9-946`: el candidato `prev + 1 < 1e14` (zona 2: pierde el texto; zona 3: diverge callado con las reglas de
  hoy) y el tope `min(prev + 1, 1e14 − 1)` (callado, y el mismo reloj para contenidos distintos). Medido.
- `R9-938`: que `IntentLog.add` no herede `copied` de una intención que no es `live`: cierra 9b y no 9d. Medido.
- `R9-941`: recortar el avance de `resolveConflict` al reloj de «lo suyo»: si «lo suyo» lo trajo la lectura, X
  queda bajo el piso igual (fila «la union»).
- `R9-942`: condicionar el arreglo al oyente caído: deja la premisa falsa del corte y la ventana en que el oyente
  cae después del corte.
- `R9-940`: leer la fila local de id viejo en el import: en un aparato ya plegado no existe (medido sobre SQLite).
- `R9-936`: el mapa de lápidas adelantadas a nivel de módulo: rompió `s212 R9-866` (una lápida «+1 ms» sobrevivía
  entre filas con el reloj falso). Quedó por motor, y la puerta recorre `mountedEngines`.
- `R9-939`, ronda 2: `max(before, deleteSeen)`: con `rebase`, `before` ya vale FUT y la copia que llega después del
  anuncio seguía tapada. Medido.
- `R9-950`: reusar `newestKnownClock`: da 0 sin sesión (el caso del viejo desmontado) y no incluye `seen` ni
  `lastKnown`.
- D11-F4: tocar `lastError` solo con `!pointRead`: con el oyente vivo, el error de una negada ya explicada quedaba
  puesto sin causa (cae `s230 d2`).
- D9-2: releer la fila en todo guardado de la galería: caían 11 filas de s214, s215 y s216.

**Estado.** ✅ ARREGLADO: `R9-936` y `R9-938` a `R9-944` (más D11-F4, sin número), `R9-948` y `R9-950`. `R9-945`,
del triaje de D9. `R9-946`, opción A (§5). `R9-947`, sin cambios. `R9-949`, ➡️ LANZAMIENTO, decidido por Victor. Nuevos al cierre, ➡️ LANZAMIENTO: `R9-951` (el relevo al revés,
antes dentro de `R9-950`) y `R9-952` (lo que pasa los topes sin la interfaz: el pliegue, el import, el editor de
fusión; antes en VISTOS). Sin mutación ni lectura ajena (posteriores al revisor y a D12): `861d0b6c` (`seen` solo
en un borrado, el arreglo que pidió el revisor) y `f5c9c5da` (D12-F4); los vio fallar el principal. Los arreglos
de D9 (`d28b454b`, `1177c940`, `4ce0c6ed`): leídos por el principal, sin otro revisor.

**Lo que queda.**

- `R9-949`: «que el respaldo gane igual» (sellar lo restaurado por encima de lo que el motor conoce del doc), en la
  próxima sesión de sync; compuerta H2 hasta entonces (§5). Con él va el residuo del import de `R9-940` (D11-F1).
- `R9-943`, la consecuencia: editar con el conflicto a la vista es un keepMine implícito, y al reiniciar sin
  resolver el conflicto no vuelve. El revisor lo juzgó aceptable para la 233. **Aceptado por Victor** (2026-12-16): queda
  como está.
- `R9-936`, el residuo: del arranque a la primera entrega del oyente; sin sesión la puerta da 0.
- `R9-951` (antes dentro de `R9-950`), el relevo al revés (`HUECO S233-revF`, `df8a029d`): la lápida y la puerta. P3 bajo (dos árboles
  montados, `R9-781`); un solo arreglo para los dos, en la próxima sesión de sync.
- `R9-946`, `R9-947` y `R9-952`: la auditoría de producción, ANTES de cortar el build piso (§5).
- `R9-948`: solo `foldClock` pasó a milisegundos; la fila «más nueva» (su texto, y la rama de textos iguales) se
  sigue eligiendo por el texto del reloj (`mergeVerseNotes`), como antes de la 233.
- D6-17 (§9): sin decidir (sync).
- Sin número (`detail/VISTOS-SIN-NUMERO.md`, 233): el empate «borrado anunciado ANTES de mi edición» y D12-F2
  (`R9-939`); D12-F3 y el milisegundo igual (`tombstonesAhead`); D12-F5 (filas que prueban la puerta y no el
  servicio); D11-F6 (`R9-944`); el sello antes del `await intend` (el revisor); lo de diseño de D9; el relevo para
  `seen` (S1 queda en `R9-950`; S2, arreglado por `R9-950`) e `IntentLog.write`.
- El merge: **ningún build desde `main` hasta mergear `fix/s233-sellos`** (§5).

## 11. Sesión 234: el restore («el respaldo gana igual»), el relevo al revés y los VISTOS de borrado

Fecha: 2026-12-16. Rama `fix/s234-restore`, desde `main` `b015a970`; el último commit de código, `bc77f5fd`. Nada
se desplegó ni se pusheó. Principal Opus 5.5; agentes Opus (cuatro medidores M1 a M4, autores por número, un
verificador por número, el revisor de D13) y UN revisor Fable al final (decisión de Victor). Los shas de abajo son
los integrados; los de los informes son de los worktrees. Informes: `_scratch/S234-informes/` (13); diseño de
`R9-949`: `_scratch/S234/DISENO-R9-949.md`; Duet: `_scratch/S234-duet/D13-vuelta/` y `D14-vuelta/`; evidencia de
`R9-951`: `_scratch/S234-evid/`. El detalle de cada número, en `BUGS.md`.

**Decidido por Victor** (AskUserQuestion; CONTINUAR §7): entran los tres VISTOS de sync de la 233 (D12-F2, el
empate «borrado anunciado ANTES de mi edición», el sello antes del `await intend`); un revisor Fable al final;
`R9-949`, para el caso que nada del teléfono conoce: «esperar a la nube + aviso»; lo en vivo del AVD, a la 235.
**Decidido por el principal** (la delegación técnica de sync, con su porqué): el piso de cada doc, el sello por doc
sin correr la escalera, el piso insano que no se usa y la espera que no confirma con un oyente caído (§3).

**Lo que entró, por número.**

| Número            | Commits                                                                                                                                   | Qué                                                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R9-949`          | `67cbef4e`, `be8bd53f`, `df221388` (el revisor); filas `550f1077`, `c1b0f8e6`, `34edf56f`, `1d44328f`, `7e97e0e1`, `495f73e1`, `bc77f5fd` | La espera (`awaitServerCaughtUp`), el freno antes del sello, el piso por doc, el sello por doc, las lápidas del pliegue con su piso y el aviso en Ajustes (`cloudUnconfirmed`); las sondas M2 a M4 convertidas |
| `R9-951`          | `1f4ac32e`; filas del verificador `23c62152`, `d7058f43`                                                                                  | Sin sesión, la lápida (`restamp`, en la cadena de `enqueue`) y la puerta (`newestKnownClock`) preguntan a los motores montados del dueño de la tienda (`ownerEngines`)                                         |
| `R9-939`, ronda 4 | sondas `0c461fd1`; `7adf96bd`, `23b42b6c`; filas `73727fc4`, `047cd972`; verificador `cae29bff`                                           | D12-F2 (`newestRow` de `deleteSeen` y `before`) y el borrado anunciado ANTES de mi edición (`ownClock`: `recentAcked` y la cola en disco, posteriores al anuncio)                                              |
| `R9-955` (nuevo)  | sondas `f7665841`, `9fad097d`; `86b2be75`, `1621708a` (el revisor)                                                                        | El alta de una nota en el lector y la lectio se sella después del `await intend`, con el «ahora» de ese turno                                                                                                  |
| `R9-953`          | `cbc29567` (Duet D13, autor); `11cd7c74` (el revisor Opus, pruebas)                                                                       | Tope de altura y scroll en `NoteEditorModal`, el editor de la galería y `AddToCollectionSheet`; `__tests__/helpers/sheetHeight.ts`                                                                             |
| `R9-956` (nuevo)  | fila verde «HUECO S234-verif (A)» (`d7058f43`)                                                                                            | Solo medido: el viejo desmontado antes de que el nuevo lea al dueño; ➡️ LANZAMIENTO con `R9-781`                                                                                                               |
| `R9-954`          | —                                                                                                                                         | Duet D13 lo leyó: la medida del texto no baja con el tope; el plan de medición, a la 235                                                                                                                       |

**Lo medido antes de escribir `R9-949`** (M1 a M4, agentes Opus; las sondas `s234-sonda-m{2,3,4}`, convertidas al
arreglo después). M1: ni el motor ni la fila local alcanzan solos; `newestClockOf` no ve `tombstonesAhead`. M2:
filas y lápidas del pliegue tienen que sellarse sobre la misma fuente; `removedClocks` dentro del import con cuenta
vale el reloj de la restauración. M3: favoritos, resaltados y el mazo se portan como las notas; la ventana entre el
sello y el freno, medida. M4: antes de la primera entrega del oyente y sin sesión, el doc restaurado se pierde sin
aviso; esperar `caughtUp` cuesta 0 lecturas (medido con 1 001 notas). Duet D14 (lector del restore) leyó lo mismo
por otro lado (D14-1 a D14-9).

**Las verificaciones de tercero** (revert por pieza y mutantes; cada mutante vivo y no equivalente, muerto por una
fila nueva vista fallar con él). MEDIDO.

- `R9-949` (sobre `7e97e0e1`; filas `495f73e1`): cumple el diseño; con todo `src/` revertido caen 66 filas; 30
  mutantes: 25 muertos con lo que había, 3 muertos con filas nuevas, 2 equivalentes. `R9-668` y `R9-669` en pie.
  Hallazgos solo P3 (H1 la cita del pliegue, H2 el orden por reloj, H3 el aviso sin sesión sale en el acto, H4 dos
  piezas con fila solo estructural). H1 y H2, en los residuos de `R9-949` (BUGS); H3, también ahí desde la 235: es
  lo decidido («si no hay sesión, restaura igual y avisa»; Duet D17-15); H4, en VISTOS (234).
- `R9-951` (sobre `1f4ac32e`; filas `23c62152`, `d7058f43`): no bloquea; 14 mutantes, 4 muertos con filas nuevas, 3
  equivalentes, uno inocuo. HUECO A (`R9-956`) y HUECO B (en `R9-951`), fijados en verde.
- `R9-939` ronda 4 y `R9-955` (sobre `047cd972`; filas `cae29bff`): los dos ACEPTADO. Ronda 4: 13 mutantes, 3
  muertos con filas nuevas (otra cuenta en `ownClock`, el máximo con `deletedOver`), uno equivalente en la práctica.
  `R9-955`: 4 mutantes, todos muertos sin filas nuevas.
- `R9-953` (el revisor Opus de D13): «acepto con cambios»; 17 mutantes, 8 vivos muertos por `11cd7c74`, uno vivo que
  pide pantalla (F1).

**Duet** (Opus 5.5; sin push ni despliegue).

- **D13** (autor, `R9-953` y `R9-954`): correcto; el parche se aplicó tal cual. `R9-954`, sin commit (lectura y plan
  de medición). Victor tuvo que adjuntar el bundle en un segundo envío (RECETAS).
- **D14** (lector del restore, antes de escribir `R9-949`): correcto. D14-1, D14-5, D14-6 y D14-8, cubiertos por el
  arreglo; D14-2 y D14-3, por el aviso; D14-4, D14-7 y D14-9, la política aceptada (lo del otro aparato después
  gana; el orden por reloj; lo de más).

**El revisor de sync** (Fable, sobre `7e97e0e1`; `_scratch/S234-informes/revisor-fable-S234.md`): **«no bloquea
el merge».**

- **H1.** P2, MEDIDO: el oyente caído (o una colección sin adaptador) contaba como «la nube confirmó»: el restore
  ni esperaba ni avisaba. Arreglado en `df221388` (y la espera mira solo las colecciones que el restore encola, con
  sesión; sin sesión da «sin confirmar» antes de mirar la lista: VISTOS 235, Duet D17-18).
- **H2.** P3, POR LECTURA: sin red y el SDK todavía sin notarlo, la espera contesta «confirmado». Residuo, sin
  arreglo barato.
- **H3.** P3, POR LECTURA: el «ahora» del sello de la nota nueva se leía antes del `await`. Arreglado en `1621708a`
  (`R9-955`).
- **H4.** Las pruebas: 36 mutantes y el revert de las dos pantallas (38 corridas): 32 muertos (los dos reverts
  entre ellos) y 6 vivos, equivalentes o sin daño (dos en el filtro `> intent.at`: el empate del milisegundo, en
  VISTOS 234 desde la 235). La cuenta, del informe del revisor; Duet D17-1 la vio no cerrar como estaba escrita.
- **H5.** Comentarios que contradecían la política nueva (`newestKnownClock`, `batchEntity`, `userStamp.ts`,
  `timeUtils.ts`, la fila HUECO B). Arreglados en `df221388`. Los dos «HUECO S234-verif» necesitaban entrada:
  `R9-956` y la de `R9-951`.
- **H6.** P3, anterior a la 234: dos motores montados y un import; el freno y la espera son del motor de
  `getSyncEngine()`. Residuo (lado conservador: «sin confirmar»).

**Lo descartado, con su porqué.**

- `R9-949`, correr toda la escalera de `restoreClocks` sobre el piso más alto: un doc adelantado arrastraría todo el
  respaldo al futuro (D14-7, D14-8). Solo `newestClockOf`: no ve las lápidas adelantadas (D14-1). Solo la fila
  local: no ve lo que el motor sabe sin fila (M1). `removedClocks` como reloj de las lápidas del pliegue dentro del
  import con cuenta: es el reloj de la restauración (M2). Un toast aparte para el aviso: los toasts se pisan; va en
  el diálogo de reiniciar. Usar `awaitsServer` tal cual para la espera: es la pregunta de la cola y contesta «sí»
  con el oyente caído (el revisor, H1). Armar las lápidas del pliegue después de `hydrateQueue` (el opcional del
  revisor de la 233): no se hizo; con un piso usable la lápida lleva el piso en `data` y no depende de la cola
  leída, y sin piso usable sigue en el lado conservador (por lectura; Duet D17-16).
- `R9-951`: leer al dueño al montar el motor (`revive`): quedaría en medio de `claimLocalStore`, y podía quedar en
  `HELD` hasta `start()`. Anotar `tombstonesAhead` en el motor destino: medido redundante (el eco la anota).
- `R9-939`, ronda 4: el cierre propuesto en la 233 («`deleteSeen` un paso más arriba al unirse una edición»): no
  alcanza el caso en hora (el reloj de mi edición no se conoce al anunciarla). La mitad de D12-F2 sobre `withdraw`:
  la puerta no se da (medido). Sin el filtro `> intent.at`: cambiaba el reloj de una lápida propia duplicada
  (`s214-r9-891`).
- `R9-955`: mover el sello de `addCard` a `queueAdds`: no alcanzaría (el motor anota `tombstonesAhead` después de
  `getLocal`, que espera la misma carga).
- `R9-953`: la primera forma de Duet (cada parte cede con su propio scroll): la simulación de Yoga dejaba en cero el
  pasaje y los chips con una nota larga, y «Guardar» medio fuera con el teclado.
- `R9-954`: ningún commit; no hay una causa clara ni un cambio chico seguro.

**Corridas.** Jest entero en `7e97e0e1`: 771 suites, 9 829 de 9 829 (base `b015a970`: 762 / 9 730); `tsc` limpio.
Después entraron `11cd7c74`, `df221388`, `1621708a`, `495f73e1` y `bc77f5fd` (más filas), cada uno con sus suites
y las vecinas; la suite entera sobre `bc77f5fd`, sin corrida registrada en los insumos. Duet D17 la corrió en la
235: una suite roja, `routerMockIsStable` (el guardián `R9-159`), por el router nuevo en cada llamada de
`noteEditorModalSheetHeight` (`R9-953`). Lo de `bc77f5fd` lo resolvió `293bb22a`, antes del merge. Jest entero sobre
`4b12f470` (la 235): 776 suites, 9 846, verdes. `npm run test:rules`: 268, sin cambios de reglas en esta sesión.

**Estado.** ✅ ARREGLADO: `R9-949`, `R9-951`, `R9-953`, `R9-955` (nuevo) y la ronda 4 de `R9-939`. Nuevo ➡️
LANZAMIENTO: `R9-955` (ya arreglado; va en el build piso; D17-2) y `R9-956`. `R9-954`, abierto (📱 EN VIVO, 235). `R9-945`, sin cambio (lo en vivo, 235). Sin lectura
ajena después del revisor: `df221388` (el arreglo de H1 es el candidato que el revisor probó, más la colección sin
adaptador y el filtro de colecciones) y `1621708a` (H3); los vio fallar el principal. En la 235 la espera tuvo
lectura ajena: Duet D17 la leyó sobre `bc77f5fd` y no halló nada mal, y Duet D15 con su triaje no dio ningún cierto
nuevo (su triaje, un agente Opus; §12; Duet D17-7).

**Lo que queda.**

- ~~En vivo, la 235 (`detail/PENDIENTES-EN-VIVO.md`, 234): `R9-953` F1 y F2, `R9-954`, lo de `R9-945` que no se
  alcanzó y la espera de 15 s de `R9-949` vista en el aparato~~: hecho en la 235 (§12).
- `R9-953` F1: el aspecto de la hoja en un teléfono bajo, de Victor (CONTINUAR §8). Decidido en la 235: arreglar,
  con Duet D18 en la 236 (§12).
- `R9-949`, los residuos P3 (BUGS): sin red y sin snapshot `fromCache`; dos motores y un import; sin sesión; lo que
  el otro escribe durante el import; el orden por reloj; la cita del pliegue. El CONTROL S233 B, que cambió de
  reloj: renombrarlo o separar la aserción de reloj (sin hacer).
- `R9-956`: con `R9-781`.
- Sin número (`detail/VISTOS-SIN-NUMERO.md`, 234): mi lápida adelantada acusada a FUT + 2; `overOf(queued)` en el
  camino vivo y no en el arranque; el empate del milisegundo en `ownClock` (`> intent.at`; anotado en la 235, Duet
  D17-9); M2 E2 (un conflicto de antes del import sobrevive al restore; reescrito en la 235, V2); el conflicto
  pendiente tras `stop()` en disco que ningún piso lee; D14-3. Numerados en la 235: el borrado sin lectura con una
  intención nueva (`R9-958`) y `ownClock` sin `ownStamps` (`R9-957`).
- `R9-946`, `R9-947` y `R9-952`: la auditoría de producción, ANTES de cortar el build piso (§5).
- ~~El merge de `fix/s234-restore`~~: hecho, `ab185e3e` (Victor: «Merge y push»; CI verde, run `49921923275`).

## 12. Sesión 235: lo en vivo de la 234, Duet D15 a D17 y dos VISTOS de sync

Fecha: 2026-12-16. Rama `fix/s235-en-vivo`, desde `main` `4b12f470`; el último commit de pruebas, `c8025e1c`. Nada
se desplegó ni se pusheó. Principal Opus 5.5; el asesor Fable, pocas veces; agentes Opus (la sonda de VISTOS, el
triaje de D15, el revisor de D16, tres carriles de AVD). El único cambio de `src/` es `ee4c700a` (F2); sin cambios
de reglas. El detalle de cada número, en `BUGS.md`; la evidencia, en `_scratch/S235-*`.

**Lo que entró.**

| Qué                           | Commits                                                                      | Para qué                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `R9-953` F2                   | `ee4c700a` (Duet D16, autor); `7b92e68b` (filas del revisor)                 | El tope del campo de nota, contra el alto real del overlay: `max(160, round(0,35 × min(ventana, overlay)))` |
| La sonda de VISTOS            | `42c9c8c6`, `4bf59b97` (`s235-sonda-vistos`, 9 filas)                        | V1 (`R9-957`) y V2 (sigue VISTO), medidos con control                                                       |
| El triaje de D15              | `f07941a6`, `0459affe`, `cc5a028f`, `ee8d55fe` (`s235-d15-triaje`, 17 filas) | Las 4 sondas de Duet y 13 filas propias: controles y momentos                                               |
| El ensayo del respaldo mínimo | `7788b377`, `770660ea`, `c8025e1c` (`s235-ensayo-respaldo-minimo`, 9 filas)  | Antes de restaurar en el aparato con la cuenta de Victor: 1 escritura, 0 lápidas                            |

**Lo medido** (el AVD; VISTO salvo donde dice).

- `R9-949`, con la cuenta Google del AVD, de Victor (cada paso aprobado por él; un archivo con 1 resaltado): con
  red, «Datos restaurados» en ~1,4 s, sin llegar a verse «Conectando…» (un PISO: el oyente ya al día); sin red (el
  DNS cortado), «Conectando con tu cuenta…» ~16-18 s y el párrafo del aviso en el diálogo de reiniciar. El estado
  final de la nube, deducido (cola vacía y cursor), no leído.
- `R9-953`: lo general bien en las tres hojas; F2 resuelto en el aparato (a 952 dp con teclado, campo 333 → 216 y
  franja 19 → 136; a 767 dp, 268 → 160 y 0 → 76); F1 visto (a 767 dp la X queda bajo la barra de estado y no
  responde; umbral ~470 dp sobre el teclado, deducido).
- `R9-945`: lo que faltaba, bien; el toast de lectio de D9-1, cortado al final (el número sí se ve).
- `R9-954`: lo dispara una tecla con 100 000+, no el cierre; la carrera es contra un commit de Fabric por cuadro
  que viene de Inicio montado; sin Inicio o sin animaciones, 0 cierres. Con `TextInput` normal muere igual: el
  markdown no es la causa. De ahí `R9-959`: Inicio oculto cuesta 15-22 % del hilo principal (debug, emulador).
- En jest: V1 (`R9-957`; pérdida callada con las reglas de hoy, con aviso con la LWW) y V2 (sin pérdida callada; la
  nube queda con el respaldo, no con «la nota más nueva»; la causa: nadie en el restore retira el conflicto).

**Duet** (Opus 5.5; sin push ni despliegue).

- **D15** (lector adversario del restore de la 234): 6 hallazgos; el triaje, 0 ciertos nuevos. D15-1 y D15-3,
  diseño; D15-2, ya conocido (D14-4); D15-4 y D15-5, falsos por lectura; D15-6, falso como lo describe, con un
  residuo P3 bajo (VISTOS 235).
- **D16** (autor de F2): el arreglo, correcto. El revisor Opus, «acepto con cambios»: 16 mutantes propios, 15
  muertos (el vivo es F1, a propósito); sin el arreglo caen 5 de 7 filas. Los archivos de mutantes que trajo eran
  de otra tarea (`R9-949`), y su commit llama «emulador» a números de una simulación de Yoga.
- **D17** (lector de los docs de cierre de la 234): 20 hallazgos de documentos. Los que caen en `BUGS.md`, la §3,
  la §11 y VISTOS, aplicados en la 235; los de `LANZAMIENTO.md` y `PENDIENTES-EN-VIVO.md`, en esos archivos. D17-6 (la suite roja sobre `bc77f5fd`) ya lo había resuelto
  `293bb22a`, en `main`. D17-1: la cuenta de mutantes del revisor Fable (§11, H4). D17-12 (separar Fable H2 en el
  aparato): no se separó.

**Decidido.**

- **Por Victor, consultando al asesor:** numerar V1 (`R9-957`, P3; el arreglo en la sesión de sync con
  verificador; no es compuerta H2 porque con la LWW pasa a pérdida con aviso) y el «primer borrado retirado» de la
  234 (`R9-958`, P3; pérdida callada medida, D17-8; cerrarlo pide diseño). V2 sigue VISTO: no hay pérdida callada,
  solo una pregunta vieja que la persona puede contestar. F1: arreglar (la hoja nunca pasa del overlay; el mínimo
  del campo baja con teclado en una pantalla baja), con Duet D18 en la 236.
- **Por Victor:** `R9-956`, «Hueco aceptado por ahora» (sigue con `R9-781`). `R9-954` y `R9-959`: «Pausar Inicio
  oculto» (las animaciones de Inicio se detienen cuando no está enfocado), con Duet D19 en la 236: quita la
  condición del cierre medida en las A/B y el gasto de CPU.

**Lo descartado, con su porqué.**

- `R9-954`, cambiar `MarkdownTextInput` por un `TextInput` normal: medido, muere igual y a los mismos segundos.
- D15-1, contar «caído después de ponerse al día» como confirmado: apagaría el único aviso de una pérdida real
  (fila «D15-a DISEÑO»).
- Fijar en una prueba el `minHeight: 450` de la hoja (el revisor de D16): congelaría un valor de F1.
- Cortar la red con `svc wifi disable` para la prueba sin red: el dev client no llega a Metro y cae a la pantalla
  roja; se cortó solo el DNS.

**Corridas.** Base: `npm run test:rules` 268/268; Jest entero sobre `4b12f470`: 776 suites, 9 846, verdes. En la
rama, cada commit con sus suites (el revisor de D16: 37 archivos, 362 pruebas; `tsc` limpio). `NODE_ENV=development
npm run validate` sobre `3054897b`: ROJO, 1 de 780 (`routerMockIsStable`, `R9-159`: la prueba nueva
`noteEditorModalFieldCapKeyboard` daba un router nuevo por llamada, el mismo tropiezo de la 234); arreglado en
`fac25cb2`, y `validate` sobre `fac25cb2`: verde, 780 suites, 9 888; reglas 268/268. La base de Duet de la 236 se
rearmó desde `fac25cb2`.

**Estado.** ✅ ARREGLADO: F2 de `R9-953`. Nuevos ➡️ LANZAMIENTO: `R9-957`, `R9-958` y `R9-959`. ➡️ LANZAMIENTO en
la 235: `R9-954` («Pausar Inicio oculto»), `R9-956` (con `R9-781`) y F1 de `R9-953` (D18). `R9-945` y `R9-949`: lo
en vivo, hecho.

**Lo que queda.**

- La 236: Duet D18 (F1) y D19 («Pausar Inicio oculto»), cada uno con su revisión y lo en vivo.
- La severidad de F1: P3, medida (AVD-D: en 360×800 dp no se da; el umbral, pantallas de menos de ~765 dp). La de `R9-959`, en un build de
  release.
- `R9-957`, en la sesión de sync con verificador; `R9-958`, con diseño.
- Sin número (VISTOS 235): V2; el residuo de D15-6; el aviso sin sesión aunque no encole nada (D17-18); el cuadro de
  ~0,3 s al reabrir.
- El residuo de Fable H2 (`R9-949`), sin separar en el aparato.
- El merge de `fix/s235-en-vivo`.

## 13. Sesión 236: Duet D18 y D19 de vuelta, lo en vivo, y una segunda tanda chica sin sync

Fecha: 2026-12-16 y 17 (terminada en la 237). Rama `fix/s236-inicio-y-f1`, desde `main` `7d80555a`; el último
commit de código, `637f461b` (en la 237; en la 236, `1015e690`). Nada se desplegó ni se pusheó. Principal Opus 5.5 `high`; el asesor Fable,
pocas veces (Victor: «consultar con advisor»); agentes Opus (cuatro carriles de AVD y uno de release, un
inventario y una geometría de solo lectura, la preparación de H2, un triaje, los revisores de D18, D19, D21, D22 y D23 y el de `28105c19`, docs). Sin cambios de
`src/lib/sync/`, de servicios ni de reglas. El detalle de cada número, en `BUGS.md`; la evidencia, en
`_scratch/S236-*`.

**Lo que entró.**

| Qué                                          | Commits                                                                                                   | Para qué                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `R9-959` y `R9-954` («Pausar Inicio oculto») | `e3f18b27` (Duet D19, autor); `fe7729a6` (filas del revisor)                                              | `useScreenFocused`: sin foco, el brillo de `ShimmerCard` y el pulso de la racha se pausan                                       |
| `R9-953` F1                                  | `5ed3f59f` (Duet D18, autor); `dd7db14d` (filas del revisor)                                              | La hoja de nota nunca pasa del overlay; lo que cede la hoja lo cede el campo, hasta 96 dp                                       |
| El lector: lo guardado antes de un rechazo   | `0e5cd9e7`; su regresión: `74861409` (arreglo), `22b8e465`, `0f900a11`                                    | VISTOS 221; D20-A (el mapa de otro capítulo) y D20-B (la prueba mira cada versículo)                                            |
| La cabecera del lector a letra 2,0           | `111565ab`, `dad00a8d`; `c5d1ed1b` (la prueba, por D20-C)                                                 | VISTOS 194g: «Anterior» y «Siguiente» en una línea, achicadas dentro de su lado                                                 |
| El aviso de lectio                           | `076abb2d` (el texto), `0cf5dc8f` (7 s)                                                                   | VISTOS 233 (`R9-945`): entero y legible                                                                                         |
| Licencias, pruebas                           | `1d8679f4`                                                                                                | VISTOS 227: el recorte contra la fuente real; el «30» de `scope` derivado                                                       |
| El arnés de Inicio                           | `a84b8c08` (Duet D21, autor)                                                                              | Las seis suites que montan Inicio, sobre `__tests__/helpers/homeHarness.tsx` (−1 300 / +709 líneas)                             |
| El barrido de `ShimmerEffect`                | `d3ed4f53` (Duet D22, autor)                                                                              | Defecto latente (inventario C): se cancela al apagarse y al desmontar                                                           |
| El salto de la hoja al reabrir (`R9-953`)    | `f9f807a8` (Duet D23, autor); `c73eeade`, `22c33407` (el revisor)                                         | Olvidar el alto del overlay al reabrir; sin teclado, el mínimo en % del overlay; la fuga de `readerNoteSheet`                   |
| El lector: D24-A y D24-B                     | `28105c19`; `8a9118f9` (pruebas de D24, autor Claude); `66dc24d0`, `637f461b` (el revisor, R7, en la 237) | Cada versículo se pinta al resolver su escritura; la selección se limpia solo si es la del toque (la del cierre, no la del ref) |
| `CAP_NOTICE_MS` (D24-E)                      | `1015e690`                                                                                                | Del archivo de ruta a `syncedFieldCaps` (Fast Refresh), mismo valor                                                             |

**Lo medido** (el AVD, sin cuenta y con el DNS cortado, salvo donde dice; VISTO salvo donde dice).

- `R9-953` F1 (`Pixel_9_Pro`, la base del mismo día y con D18): a 767 dp con teclado, la hoja 35–435 dp, título y X
  a la vista, la X cierra al primer toque (antes no), franja 77 dp (antes 76), chips al alcance; a 360×800 dp,
  idéntico a la base. El cuadro al reabrir sigue (~0,4 s a 767, con el título fuera de la vista; ~0,4-0,8 s a 952).
- `R9-954` (`Medium_Phone`, debug, el mismo arnés): la base del mismo día, 6 de 6 SIGABRT con Inicio montado; con
  D19, 3 de 3 vivas con 100 000 y 3 de 3 con 200 000. El JS medido traía también F1 (la salvedad, en `BUGS.md`).
- `R9-959`: en debug con D19, 0 commits por cuadro con el lector arriba (base 58-59/s) y el hilo principal en 4-5 %
  (base 21 %); con Inicio a la vista el brillo anima y vuelve. En release (APK de `7d80555a` con R8, y otro de `7d80555a` más
  el cherry-pick de `e3f18b27`): sin D19, 60/s y 8-10 % contra 2-3 % sin Inicio (P3 confirmada: ~7 puntos de un núcleo); con D19, 0 y
  2,2 %.
- La cabecera a letra 2,0 y el aviso de lectio (7,2 s en pantalla; entero en 5 líneas en español y 4 en inglés).
- El corte por uid para H2 (`Pixel_9_Pro`, sin cuenta, con el DNS normal): `set-chain3-enabled true` y después
  `set-package-networking-enabled false` corta en silencio (sockets ESTABLISHED, la app viva) y se deshace; al revés,
  Android destruye los sockets en 3 ms.
- H2 de `R9-949`, con la cuenta Google del AVD, de Victor: NO se corrió (abajo, «Lo que queda»).

**Duet** (Opus 5.5; sin push ni despliegue).

- **D18** (autor de F1): «acepto con cambios» del revisor Opus (solo pruebas); 25 de 25 mutantes muertos tras su
  refuerzo; con el aviso del tope la franja a 435 dp es 33 dp, no 41 (el autor no contó el margen de 8).
- **D19** (autor de «Pausar Inicio oculto»): «acepto» del revisor Opus, con una suite de refuerzo con la navegación
  real (`renderRouter`); 11 de 13 mutantes muertos, los 2 vivos equivalentes.
- **D20** (lector adversario de la primera tanda, `7d80555a..076abb2d`): A (media), una regresión real del arreglo
  del VISTOS 221, arreglada antes del merge; B, una prueba que no ataba el color al versículo; C, `minimumFontScale`
  no es un piso en Android (el AVD lo confirmó: 0,60, legible); D, la hoja de nota con overlays de menos de 250 dp
  (VISTOS 236); E, informativo.
- **D21** (autor del arnés de Inicio, pedido por lo que estorbó a D19): «acepto» del revisor Opus; las 22 pruebas de
  las seis suites igual, prueba por prueba, en 14 mutantes de la app. A D21 no le llegaron dos adjuntos
  (`INSTRUCCIONES-D21.md` y `revision-D19.md`); el autor del parche venía como `essb` y entró como `Claude`.
- **D22** (autor del barrido de `ShimmerEffect`): «acepto» del revisor Opus; los 3 mutantes vivos, equivalentes en
  Reanimated real.
- **D23** (autor: el salto de la hoja al reabrir; `f9f807a8`): «acepto con cambios» del revisor Opus (`c73eeade`,
  cuatro filas; `22c33407`, el porcentaje del mínimo de la hoja contra el overlay y no `sheetRoom`: con un overlay más
  alto que la ventana daba 478 en vez de 450); 18 mutantes, 12 muertos y 6 equivalentes o no probables en jest. La
  fuga de `readerNoteSheet` (VISTOS 232), arreglada en el arnés (sin el reinicio común caen 6 de 22). En el AVD
  (`_scratch/S236-avd-D23/`): el primer cuadro ya es la hoja de la ventana (8 de 8); a 952 dp el campo alto,
  0,17-0,27 s (antes 0,39-0,77); a 767 dp el título y la X siguen saliendo por arriba, 0,13-0,22 s (antes ~0,4), y
  con el panel de emojis de Gboard 0,21-0,24 s. Mejorado, no eliminado: VISTOS 236.
- **D24** (segundo lector adversario, de la segunda tanda `076abb2d..c5d1ed1b`: el arreglo de D20-A, la cabecera, el
  arnés y el barrido): A (media), el repintado acumulado pisaba un color más nuevo guardado por otra aplicación sobre
  el mismo versículo (la variante del `catch`, regresión de la sesión; la rama de éxito ya fallaba antes); B
  (baja-media, anterior), al terminar se borraba una selección o un selector hecho después. Arreglados en `28105c19`
  (cada versículo se pinta al resolver su escritura, con la guarda de capítulo; la selección se limpia solo si sigue
  siendo la del toque); pruebas de D24, `8a9118f9` (4 filas que fallaban); 6 mutantes, 5 muertos y 1 redundante. El
  arnés de Inicio (D21): 0 hallazgos (11 mutantes, la misma cuenta en las suites viejas y nuevas). C (info), la
  cabecera a 320 dp: a §8, con la captura. D, redundancias inocuas en `ShimmerEffect`. E: `CAP_NOTICE_MS` del
  archivo de ruta a `src/lib/limits/syncedFieldCaps.ts` (`1015e690`; Fast Refresh), mismo valor.
- **El revisor independiente de `28105c19`** (Opus; lanzado al cierre de la 236, leído y aplicado en la 237;
  `_scratch/S236-rev-D24fix/revision.md`): «acepto con cambios». R7 (P2, regresión del arreglo de D24-B dentro de la rama; sin número, como D20-A): el ✕ llama a
  `handleApplyHighlight` tras sus lecturas con el cierre de su toque y `tapSelection` salía del ref: una selección
  hecha en esa espera se borraba al final. Arreglado en `637f461b` (la selección del cierre, la misma de `nums`);
  pruebas `66dc24d0` (R1-R6 verdes, R7 roja antes del arreglo, R8 `it.failing`). R8 (la carga del capítulo que
  despinta una escritura reciente) y R2 (el orden de dos aplicaciones de varios versículos): anteriores a D24, P3,
  VISTOS 236. El commit de su informe (solo `_scratch`) no se trajo: el informe queda en disco.

**Decidido.**

- **Por Victor:** Duet de autor para D18 y D19; H2 con su cuenta, primero con el corte por DNS (la preparación mostró
  que no puede medir H2, y no se corrió) y después «sí, H2 con el corte por app»; con la app sin sesión en ese AVD,
  «Dejarlo para otra sesión».
- **Por Victor, consultando al asesor (adoptado en lo técnico):** la sesión de sync de `R9-957` y `R9-958`, a la siguiente (la 237 terminó la 236: es la 238, desde el lunes 2026-12-21). La regla para sumar alcance en la sesión: de autor solo lo ya visto o medido, en un archivo sin nadie en
  vuelo, sin sync, dinero ni cuenta; un lector adversario por tanda; el aspecto lo elige Victor. El triaje de la
  236 la aplicó (`_scratch/S236-triaje-extra/candidatos.md`): cuatro candidatos (VISTOS 221, 194g, 227 y la marca de
  222), los cuatro hechos.
- **Del aspecto (en la 237, Victor con el asesor):** la cabecera del lector a letra 2,0, «sí» (el asesor: mejor que el
  solape de antes; los ~13,6 dp a 320 dp son por cálculo; `maxFontSizeMultiplier` sería un paso atrás en
  accesibilidad); el aviso de lectio (el texto más corto y 7 s), «sí» del asesor (un aviso cortado a mitad de la
  instrucción es peor que perder el total y el máximo; `{{room}}` es el número que sirve), falta el sí explícito de Victor
  (va con el OK de merge).
- **Por el cierre** (el escritor de los docs; el principal lo confirmó): las regresiones D20-A y D24-A no se
  numeran (las trajo un arreglo de la misma sesión y no llegaron a `main`): van en la entrada de `R9-884` y en
  VISTOS 221.

**Lo descartado, con su porqué.**

- Cortar solo el DNS para H2: no puede medirlo (el canal gRPC abierto no necesita DNS; si el SDK lo nota, sale
  «Conectando…»). El orden inverso del corte por uid (paquete y después cadena): destruye los sockets.
- Subir el sobrante que cede el campo cuando hay aviso del tope (salida del autor de D18): agrega un número; la franja
  de 33 dp es la que D16 ya aceptó.
- Pausar con `AppState` (el revisor de D19): Reanimated y el driver nativo ya dejan de pedir cuadros en segundo
  plano; sería código sin efecto.
- La primera base de `R9-954` de la 236: inválida (el enlace antes del JS abrió el lector sin Inicio); repetida con
  el arnés arreglado.

**Corridas.** Base: `npm run test:rules` 268/268; jest entero sobre `7d80555a`: 780 suites, 9 888, verdes. En la
rama, cada commit con sus suites y vecinas (los revisores: D18 48 suites y 574 pruebas; D19 22 y 100; D21 9 y 42, y
las seis migradas con tres semillas al azar; D22 10 y 51; `tsc` limpio en cada uno). Duet D21 corrió la suite entera
en su máquina (781 suites, 9 891).
Cierre: `NODE_ENV=development npm run validate` sobre `95dc72d7` (último commit de código `1015e690`), sin Metro
ni worktrees: verde, 789 suites, 9 949 pruebas; `npm run test:rules` 268/268. Con el revisor de `28105c19` (en la
237, sobre `637f461b`, sin Metro ni worktrees): verde, 790 suites, 9 957 pruebas (`_scratch/S237-validate.log`).

**Estado.** ✅ ARREGLADO: `R9-954` y `R9-959` (con el barrido latente, D22), F1 de `R9-953`, y sin número el lector
de la 221 con sus regresiones D20-A y D24-A (y D24-B, anterior), la fuga de `readerNoteSheet` (VISTOS 232), la cabecera de la 194g, las pruebas de licencias de la 227 y el aviso de lectio de
`R9-945`. Mejorado y no eliminado (VISTOS 236): el salto de la hoja al reabrir (D23). 📱 EN VIVO: el residuo H2 de `R9-949`. Con `R9-960` (Duet D25-1, P2, anterior a la 236; numerado en la 237), P1 + P2 = 3 (`R9-126`, `R9-136`, `R9-960`);
16 abiertos y 2 sin verificar de 960, todos con etiqueta; «sin etiqueta: 0».

**Lo que queda.**

- ~~El OK de Victor para mergear~~ Dado en la 237 («Merge y push», con el aviso de lectio: «Sí, va el nuevo»):
  **MERGEADA**, `main` = `0c2e7068`, CI verde run 50103590738 (790 suites; reglas 268),
  después de Duet D25 (lector adversario de `c5d1ed1b..637f461b`: 0 regresiones de la rama; `R9-960`, anterior, P2;
  D25-2 a PENDIENTES; D25-3 y 4 a VISTOS) y D26 (lector de estos docs: 16 hallazgos, aplicados con lo que Victor
  decidió). D27, D28 y D29 no bloquean: a una rama nueva.
- `R9-960` y R8 del revisor de `28105c19` (Victor: «Arreglarlo»): en una rama nueva desde `main` justo después del
  merge, con las pruebas de D25 primero en rojo y un revisor independiente.
- El salto de la hoja al reabrir, mejorado por D23 y no eliminado (VISTOS 236).
- H2 de `R9-949` y la mirada a la cuenta del AVD (la lápida de Salmo 117:2), en la próxima sesión con el AVD:
  desinstalar la app de Play, instalar el debug y entrar con la cuenta (con el sí de Victor);
  `detail/PENDIENTES-EN-VIVO.md`, 236.
- La sesión de sync (`R9-957`, `R9-958`): la 238, con Fable desde el lunes 2026-12-21.
- Sin número (VISTOS 236): la barra del lector y las pestañas a letra 2,0, los logros que tapan el lector, Inicio a
  la vista en release (45-54 commits/s sin explicar), lo de D20, D21 y D22.

## 14. Sesión 237c: `R9-960` y R8, el arnés de D27, los logros (D28) y las pestañas (D29)

Fecha: 2026-12-17. Rama `fix/s237c-lector-y-pestanas`, desde `main` `6e18cf4c`; último commit de código `03f55623`.
Nada se desplegó ni se pusheó. Principal Opus 5.5 `high`; el asesor Fable, tres veces (el plan, el cierre del AVD y
el final); agentes Opus (dos autores, tres revisores, una migración, un carril de AVD, un autor del final). Sin
cambios de `src/lib/sync/`, de servicios ni de reglas. Evidencia en `_scratch/S237c-*`.

**Lo que entró.**

| Qué                                | Commits                                                                                                    | Para qué                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Los parches de Duet (solo pruebas) | `a340bf59` (D27), `3c8b9ec3` (D25), `629ba169` (D28), `0ace204e` (D29)                                     | El arnés del resaltado; `R9-960` en rojo; lo de hoy de los logros y las pestañas                         |
| D29 y «Badges»                     | `395c0625`                                                                                                 | La etiqueta de la pestaña con el tope `compact` (1,2), el mismo estilo; «Badges» en la pestaña en inglés |
| El revisor de D27                  | `860e0c28` (comentarios)                                                                                   | «Acepto»: 38 y 38, los mismos nombres y estados; seis mutantes caen igual                                |
| `R9-960`                           | `53b8cdea`; la suite al arnés, `ecc60af0`                                                                  | «Eliminar» quita lo que el ✕ leyó y nombró; el ref se limpia en toda salida                              |
| R8 (VISTOS 236)                    | `0a2be7fe`; el revisor: `ce4ce452`, `b46ab161`, `50af04ac`                                                 | La carga del capítulo relee si una escritura terminó durante su lectura                                  |
| D28 C + D + E                      | `c41129d1`, `5b2c7fdd`, `f22c3d29`; el revisor: `e84bd4be`, `9a48a46c`, `c6b6ff7f`, `5619645d`, `1a58cbdc` | El logro es un toast que espera su turno; varios en uno; el lector no avisa tapado                       |
| «Ver» y las hojas del reproductor  | `28d9faca`, `03f55623`                                                                                     | «Ver» de UN logro abre ese logro; las ventanas del reproductor cuentan como «tapado»                     |

**Cómo quedó cada cosa.**

- **`R9-960`** (autor Opus; revisor independiente: «acepto»). Al abrir el diálogo, `removalTargetRef` guarda el
  capítulo y la selección del toque del ✕; «Eliminar» quita esa selección si el capítulo sigue. Dos cambios
  visibles que agregó el autor: el diálogo se cierra al cambiar de capítulo o versión, y no se abre si el capítulo
  cambió mientras el ✕ leía (ese toque se pierde sin aviso). C1-C3 de D25 rojas antes; C4-C7 nuevas.
- **R8** (autor Opus; el revisor: «acepto con cambios»). Un contador de escrituras por `libro:capítulo`
  (`highlightWritesRef`), que sube al asentarse cada escritura (guardada o no) antes de pintar; la carga lo mira
  antes y después de leer y, si cambió, RELEE (descartar dejaba el capítulo sin sus filas; mezclar es el mutante
  `carga-fusiona`). El revisor encontró dos regresiones P3 del propio R8 (sin llegar a `main`, sin número): el tope
  de 5 relecturas terminaba pintando una lectura vieja (T1) y una relectura que fallaba descartaba la lectura buena
  (T2); arregladas con un tope de respaldo de 50 y pintando la última lectura buena. La fila R8 dejó de ser
  `it.failing` (roja sin el arreglo).
- **D28** (autor Opus; el revisor: «acepto con cambios»). `AchievementNotifications` ya no dibuja el `Modal`: un toast
  «🏅 ¡Logro desbloqueado! …» (6 s) o «¡N logros desbloqueados! A, B…», con «Ver». El `ToastProvider` admite
  `priority: 'low'` (con `waitKey` y `onShow`): el aviso de logro nunca corta un toast visible y, si un toast normal
  lo corta, vuelve a la fila sin vibrar otra vez. E: `readerCovered` (sin foco, o alguno de los 9 `Modal` propios del
  lector, o una ventana del reproductor) retiene los avisos del temporizador y del libro completo; al destaparse avisa
  una vez; si se desmonta tapado avisa igual. El revisor encontró un P2 de la rama (sin número): «Ver» con
  `dismissTo` no hacía nada desde una pestaña (el lector, Buscar); arreglado (`navigate` si no hay pila). D28-1, 4, 6
  y 7 invertidas; D28-8 (los logros de capítulos sin aviso, H7) igual: no se eligió.
- **«Ver» abre el logro** (autor Opus, sin revisor: va al lector de Duet): con UN logro, `?logro=<id>` y
  `AchievementsScreen` abre su detalle cuando la lista lo tiene y limpia el parámetro; con varios, la pestaña.
- **Las ventanas del reproductor** (el mismo autor, sin revisor): un contador fuera de React
  (`usePlayerWindowOpen.ts`; temporizador de sueño, cola, guía, confirmación del corazón y voces) que el lector suma a
  `readerCovered`. No en el contexto de audio: 118 suites mockean `useAudioPlayer` entero.
- **D29**: `tabBarLabel` función con `AppText scaleRole="compact"`, `numberOfLines={1}` y el estilo del `Label` de la
  barra (centrado, la fuente `medium` del tema de navegación, 11 / 600 / -0,2 / margen 2, el tinte). «Badges» solo en
  `tabs.achievements` (en); el título de la pantalla sigue «My Achievements».

**Lo medido** (el AVD, debug con Metro, sin cuenta y con el DNS cortado; `_scratch/S237c-avd/informe.md`; A1 antes de
`1a58cbdc`, lo demás sobre `ecc60af0`, antes de `28d9faca` y `03f55623`).

- Logros: un solo aviso de 3 logros, una vibración, sin ventana nueva (A1); el toque pasa al versículo (A2); con la
  hoja de nota y el teclado, nada, y sale 1,6 s después de cerrarla (A3); Lectio, nada encima y sale al volver (A4);
  Aa, igual (A6); en Lectio «Tu oración se guardó» dura sus 3 s y el logro sale después, 6 s (A7); «Ver» lleva a
  Logros desde el lector, Buscar, Inicio y Lectio, sin `(tabs)` de más (A8). A5: la pestaña Biblia abre la
  biblioteca, no el lector: el aviso retenido sale solo al volver al lector (si no se vuelve, no sale; el logro
  queda en la pestaña). A9: en oscuro se lee, pero el toast queda debajo de la barra de estado (anterior: todos los
  toasts, `Toast.tsx:205`); a letra 2,0 un aviso de 3 nombres se corta. Con el temporizador de sueño abierto el
  aviso quedaba detrás del velo: lo arregla `03f55623` (sin medir en el AVD).
- Pestañas: «Inicio Biblia Buscar Logros Ajustes» y «Home Bible Search Badges Settings» enteros en 360 y 427 dp, a
  letra 2,0 y 1,0; la etiqueta queda 10 px por encima de la franja de gestos (antes entraba 10-23 px); las cinco
  responden.
- D25-2: pintar 49 versículos tardó 62 s (~1,27 s cada uno, en debug y con el DNS cortado); no se traba, el
  desplazamiento durante el pintado, p50 42-48 ms por cuadro (21-24 sin pintar). DEDUCIDO (leyendo el diff, sin medir `main`): no
  es de esta rama (solo suma el contador; el bucle de escrituras en serie ya estaba en `main`): PENDIENTES, 237c.

**Decidido.**

- **Por Victor (2026-12-17):** D28 C + D + E; D29 tope 1,2; «Badges» en la pestaña en inglés; R8 «Arreglarlo»; Duet:
  «Sí, lo cargo» (el lector adversario de la rama).
- **Por el principal, con el asesor (técnico y reversible):** R8 relee (no descarta ni mezcla), con un tope de
  respaldo; el aviso del libro completo, con la misma guarda que el del temporizador (`f22c3d29`); «Ver» de un
  logro abre su detalle (la elección de Victor decía «al tocarlo abre el logro»); las ventanas del reproductor
  cuentan como «tapado»; las regresiones de la rama que encontraron los revisores (R8 T1/T2, «Ver» desde una
  pestaña) no se numeran (no llegaron a `main`).
- **No hecho, a propósito:** los logros de capítulos siguen sin aviso (H7, no elegido); D25-2 (juntar el pintado por
  cuadro) no se tocó: lo medido es la latencia de las escrituras, no los commits.

**Corridas.** Cada commit con sus suites y vecinas (autor del lector: 79 suites, 697; revisor del lector: 80, 701;
autor de logros: 52, 562; revisor de logros: 45, 520; el autor final: 156, 1 329; `tsc` limpio en cada uno). Cierre:
sobre `03f55623`, sin Metro ni worktrees, `validate` por partes (el entero lo cortó el sistema por memoria, con 8 workers de jest): `tsc`, lint y `format:check` limpios; jest entero con `--maxWorkers=4`, 798 suites y 10 005 pruebas verdes (`_scratch/S237c-validate.log`); `npm run test:rules` 268/268.

**Estado.** ✅ ARREGLADO: `R9-960`. Sin número: R8 (VISTOS 236), D28 y D29 (VISTOS 236), «Achievements» cortado.
P1 + P2 = 2 (`R9-126`, `R9-136`); «sin etiqueta: 0».

**Lo que queda.**

- El lector adversario de Duet de la rama (D30, dos commits: `main` y la punta); después, el OK de Victor para el
  merge.
- Lo del AVD sin medir: `28d9faca` y `03f55623`; el aviso con 2 nombres a letra 2,0; el pintado de 49 versículos en
  release (PENDIENTES 237c).
- Para Victor (§8, 237c): «Badges» y la pantalla «Badges and Titles»; el aviso de 3 nombres a letra 2,0; A5; los
  toasts bajo la barra de estado; los dos cambios visibles del diálogo del ✕.
- La sesión de sync (`R9-957`, `R9-958`): la 238, con Fable desde el lunes 2026-12-21.

## 15. Sesión 237d: Duet D30 de vuelta, el AVD corto y lo que D30 encontró

Fecha: 2026-12-17. Rama `fix/s237c-lector-y-pestanas`, punta de código `3ae33349` (Duet leyó `03f55623`: lo de
después lo cubren el autor y el revisor independiente de esta sesión). Mergeada y pusheada (`main` = `1ef0d0fc`, CI verde (run 50164504306)); nada se desplegó. Principal Opus
5.5 `high`; el asesor Fable seis veces (el plan, «Badges» a pedido de Victor, el triaje de D30, la fase 2, el cierre, la tarjeta a pedido de Victor); agentes
Opus (un carril de AVD en dos fases, un autor, un revisor). Sin cambios de `src/lib/sync/`, de servicios ni de
reglas. Evidencia: `_scratch/S237c-duet/D30-vuelta/`, `_scratch/S237d-*`.

**D30** (lector adversario de la rama; 5 hallazgos, ninguno alto ni medio).

| #   | Qué                                                                             | Origen   | Qué se hizo                                                      |
| --- | ------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------- |
| 1   | La relectura que falla despinta lo recién guardado (R8 por el camino del fallo) | la rama  | `cbe10940`: un rastro por capítulo y versículo junto al contador |
| 2   | La primera lectura que falla deja la pintura del capítulo anterior              | anterior | `796f9ab8`: mapa vacío con el rastro encima; VISTOS 237d         |
| 3   | «Badges» choca con «Badges and Titles»                                          | la rama  | Victor, con el asesor: «Awards», en la rama siguiente            |
| 4   | El aviso retenido con el lector en otra pestaña                                 | la rama  | Victor: como pide E (no se cambia)                               |
| 5   | «Ver» de un logro vibra dos veces                                               | la rama  | `5f1c8e55`: `celebrate={false}` cuando lo abre «Ver»             |

- El parche de pruebas de D30 entró con `git am` (`2f8f4080`), las dos en rojo antes.
- **El autor** (Opus): el contador sube en un solo sitio (`counted`), por el que pasan aplicar, el ✕ sin diálogo y
  «Eliminar» (`R9-960`); ahí deja el rastro (`highlightTrailRef`, el último color guardado o `null`). Una escritura
  que rechaza cuenta pero no deja rastro; el rastro se vacía al empezar cada carga. 9 mutantes, 8 caen (el que
  sobrevive, no vaciar el rastro, es solo memoria).
- **El revisor independiente** (Opus, solo con el diff y D30): «acepto», sin cambios de código. Seis mutantes del
  rastro pasaban todas las suites: cuatro guardas nuevas (`3ae33349`, solo `__tests__/`). Con una sonda, las 137
  cargas sin fallo de 21 suites pintan igual que antes.

**El AVD** (debug, Metro del principal, `Pixel_9_Pro` `-read-only`, sin cuenta; testigo del bundle en cada corrida).

- «Ver» de UN logro abre su detalle desde el lector, Buscar y Lectio; «atrás» lo cierra; volver a la pestaña no lo
  reabre; con varios, la pestaña. Sobre `03f55623` vibraba dos veces (D30-5, VISTO); sobre `3ae33349`, una (`q7`).
- Temporizador de sueño, cola y voces: con la ventana abierta, ni aviso detrás del velo ni vibración; al cerrarla, UN
  aviso con UNA vibración (0,9-2,1 s).
- 2 logros a letra 2,0 (perfil limpio + Juan 3): entra entero; parte «desbloquead/os!» y tapa la cabecera.
- El pintado de 49 versículos: en la primera sesión del carril, rama 52,1 s (DNS normal) y 54,6 s (cortado), `main`
  ~33 s (A/B, sin tercera pata). Repetido por el principal en corridas contiguas: rama 39,5 y 46,2 s, `main` 47,2,
  47,7 y 45,3 s; un versículo, ~0,1 s en las dos. **En la comparación contigua la rama no es más lenta, y el DNS no
  cambia** (reemplaza el DEDUCIDO de §14 por una medida). La diferencia de la primera sesión no se repitió y su causa
  no se conoce (no es jest: 4a fue antes de los agentes). Falta release, rama y `main` alternadas y con video.

**Decidido.**

- **Por Victor (2026-12-17):** «Awards» en la pestaña en inglés (con el asesor); «cuenta + 2 nombres + y N más»;
  los toasts con el inset, en la rama siguiente; sí a los dos cambios del diálogo del ✕; A5 como pide E.
- **Por el principal, con el asesor (técnico y reversible):** D30-1, 2 y 5 en esta rama; lo de aspecto, en una rama
  siguiente chica; el pintado, A/B/A antes de bisecar.

**Corridas.** Autor: 193 suites, 1 947 pruebas; revisor: 21 suites, 136. Cierre sobre `3ae33349`, sin Metro ni
worktrees: `tsc`, lint y `format:check` limpios; jest entero con `--maxWorkers=4`, verde, 802 suites y 10 018 pruebas
(`_scratch/S237d-validate.log`); `npm run test:rules` 268/268.

**Estado.** Sin números nuevos. P1 + P2 = 2 (`R9-126`, `R9-136`); «sin etiqueta: 0».

**Lo que queda.** La rama siguiente, la 237e (aspecto: «Awards», «y N más», los toasts con el inset, la tarjeta
sin vibrar; `_scratch/S237e-PROMPT.md`). El pintado en release. La sesión de sync (`R9-957`, `R9-958`): la 238, con Fable desde el
lunes 2026-12-21.

## 16. Sesión 237e: la rama chica de aspecto y su AVD

Fecha: 2026-12-17. Rama `fix/s237e-aspecto` desde `main` (`c98eadf4`), punta de código `8253f200`. Mergeada y
pusheada (`main` = `1f7de09c`, CI verde (run 50192136448)); nada se desplegó. Principal Opus
5.5 `high`; el asesor Fable dos veces (el plan y el cierre); agentes Opus: un revisor de `Toast.tsx`, un carril de
AVD (aspecto, voces y el pintado en release) y un carril corto de AVD para lo que Victor eligió a mitad. Duet no:
para unas 100 líneas en 6 archivos no rendía. Sin cambios de `src/lib/sync/`, de servicios ni de reglas. Evidencia:
`_scratch/S237e-avd/`, `_scratch/S237e-avd2/`, `_scratch/S237e-*.log`.

**El código** (cada prueba, vista fallar antes).

| Commit     | Qué                                                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `68a5f7f3` | «Awards» en la pestaña en inglés (D30-3); el aviso de 3 o más logros: la cuenta, 2 nombres y «y N más»                                    |
| `04121e25` | La tarjeta de la lista abre el detalle sin vibrar (`celebrate={false}` siempre); guarda de `newUnlocks`                                   |
| `068ed7cf` | Los toasts de arriba en Android con el inset real (`inset.top + 8`; 20 sin provider; iOS 60)                                              |
| `e05e710e` | El revisor: guardas del respaldo sin contexto (los ~230 mocks de la librería) y del inset 0                                               |
| `0fee1bc6` | El revisor: en web el toast seguía la rama de Android (de 20 a 8); vuelve a 20                                                            |
| `8253f200` | Victor: desde letra 1,5, el aviso de varios logros es solo la cuenta; el detalle de un BLOQUEADO dice «Logro bloqueado», «Vale», «Cerrar» |

- Los sitios que abren `AchievementUnlockedModal`: solo `AchievementsScreen` (el detalle y la celebración de
  `newUnlocks`). La tarjeta no vibra por su cuenta (sin `haptics` en `AchievementCard`).
- El revisor de `Toast.tsx` (Opus): «acepto con cambios». Dentro de un `Modal` el toast lee el `SafeAreaProvider` de
  la raíz (el de `ExpoRoot`), que es el correcto con edge-to-edge; sin providers anidados. 7 mutantes: 4 caían, 3
  sobrevivían (el respaldo, el inset 0, un valor por defecto no nulo) y las guardas los matan.
- En jest, el mock de RN trae `fontScale: 2`: la suite del aviso sobre la hoja de nota fija letra 1 y suma el caso a
  letra 2 (el mutante del cableado de `fontScale` cae).

**El AVD** (debug, Metro del principal, testigo md5 en cada corrida; `Pixel_9_Pro`).

- Los toasts bajo la barra: VISTO a 8 dp debajo, en Inicio (claro y oscuro), dentro del Modal de Metas
  (`<ToastHost />`) y los avisos de logros, en 360 y 427 dp. Sin hueco doble. Dentro del lector inmersivo no se vio
  ninguno: el aviso de logro espera a que se cierre.
- «Awards» / «Logros»: enteras en las 8 combinaciones (es/en, 360/427 dp, letra 1,0/2,0).
- El aviso con nombres (`68a5f7f3`): a letra 1,0 entra todo; a 2,0 en 360 dp se cortaban los nombres también con 2
  logros (anterior) y en inglés a 427 dp se perdía «and 1 more». Es la condición de §7.2 de la 237d: volvió a
  Victor, que eligió solo la cuenta desde letra 1,5. Con `8253f200`: a 2,0 en 360 dp entra entero en es y en (las
  palabras se parten: «desbloq / ueados»); a 1,3, con nombres, entra justo en 6 líneas (es; en inglés a 1,3, sin
  medir).
- **«A letra 1,0 entra todo» vale solo para el par medido** (Primeros Pasos + Lector Dedicado, el del Salmo 119). En
  inglés a 360 dp ese par ya llena las 6 líneas, con «more» en la sexta. Una sonda de jest (sin AVD) armó el aviso
  de 3 con cada par del catálogo: el medido es de los más cortos (29 caracteres de nombres en es, 27 en en); 673 de
  741 pares en es y 582 en en son más largos, y el peor da 92 caracteres contra 67 (es) y 86 contra 68 (en).
  DEDUCIDO: a letra normal en 360 dp, en inglés casi cualquier otro trío pierde «and N more», y en español los
  largos también. No es peor que `main` (que nombraba los tres). Salidas, para Victor (§8, 237e): bajar el umbral de
  la cuenta, o más líneas para este aviso.
- La tarjeta: 0 vibraciones (desbloqueada y bloqueada); el aviso de un logro nuevo, una.
- El detalle de un logro BLOQUEADO decía «¡Logro Desbloqueado!», «Has ganado +50 puntos», «¡Genial!» (VISTO,
  `a4-bloqueada-*`; anterior). Victor: arreglarlo en esta rama. Con `8253f200`: «Logro bloqueado», «Vale», «+50
  puntos», «Cerrar» (en: «Achievement locked», «Worth», «Close»); el desbloqueado, igual (`c-*-detalle.png`).
- Las voces: sin `PAUSA=1`, bien; con `PAUSA=1` y el logro con las voces abiertas, la fila contraída queda dentro de
  un panel del tamaño del expandido (VISTOS 237e; la rama no toca el reproductor).
- El pintado de 49 versículos en RELEASE, A = `6e18cf4c` (`main` antes de la 237c) y B = `0fee1bc6`, alternadas
  A/B/A/B/A con video: **de golpe en las dos** (los visibles se ponen amarillos juntos en menos de 1 s); A 10,2 / 9,7 /
  7,5 / 9,7 s, B 8,8 / 9,8 s (del logcat; dos de B anuladas por 48 de 49). Iguales dentro del ruido. **La máquina no
  estaba quieta:** un juego abierto en Windows usaba 2-4 núcleos (la corrida más rápida, la única con el juego casi
  quieto). En release, ~10 s contra 40-55 s en debug.

**Decidido.**

- **Por Victor (2026-12-17):** solo la cuenta desde letra 1,5; el texto del bloqueado, en esta rama; merge y push.
- **Por el principal, con el asesor (técnico y reversible):** el inset solo en Android (iOS 60, web 20); el aviso de
  2 logros igual byte a byte; un solo autor (el principal) por el tamaño, con revisor de `Toast.tsx`.

**Corridas.** Jest entero con `--maxWorkers=4` sobre `068ed7cf`: 804 suites, 10 030; sobre `8253f200`: 806 suites,
10 048 (`_scratch/S237e-jest-2.log`; con el carril corto del AVD vivo, Metro y su worktree; lo repite CI). `tsc`, lint (0 errores) y `format:check` limpios; `npm run test:rules` 268/268.

**Estado.** Sin números nuevos. P1 + P2 = 2 (`R9-126`, `R9-136`); «sin etiqueta: 0».

**Lo que queda.** Lo de VISTOS 237e para Victor (§8). La sesión de sync (`R9-957`, `R9-958`): la 238, con Fable desde
el lunes 2026-12-21 a las 6 PM (`_scratch/S238-PROMPT.md`).

## 17. Sesión 238: la sesión de sync (`R9-957` y `R9-958`)

Fecha: 2026-12-17. Rama `fix/s238-sync` desde `main` (`bdb0144d`), punta de código `32a4ea43`. Mergeada y pusheada
(`main` = `74dec9b4`, CI verde (run 50210038982; 808 suites, reglas 268)); nada se desplegó; sin cambios de reglas ni del contrato del servidor. Principal Fable 5.2 `high` (Victor, AskUserQuestion: el
prompt decía «no antes del lunes 21» y eligió seguir hoy, «sin agentes a menos que sean Opus»); el asesor Fable,
dos veces (el plan y el cierre); agentes: dos verificadores Opus, uno por número, con mutantes. Duet no: ~70 líneas
de `src/` en dos archivos de sync, donde Duet no es revisor, y dos verificadores ya leen las pruebas. Evidencia:
`_scratch/S238/` (las sondas y los scripts) y `_scratch/S238-informes/`.

**El código.**

| Commit                 | Qué                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0df8351e`             | `R9-957`: en `settleIntents`, `ownClock` suma `ownStamps` (la tabla de esa cuenta; el mismo filtro `> intent.at`)                                  |
| `0e6623cb`             | `R9-958`: un borrado anunciado sin poder leer la fila siempre deja `deleteSeen` (la marca de la copia del otro, al anunciar); `seen` toma la marca |
| `10b89099`, `00514214` | El verificador de `R9-957`: `s238-verif-r9-957-ownstamps` (9 filas)                                                                                |
| `11a5bc3e`             | El verificador de `R9-958`: 10 filas en `s234-vistos-borrado`, `s233-d11-dos-motores` y `s230-r9-126-revB-sondas`                                  |
| `32a4ea43`             | Solo un comentario (`R9-738`: la marca escrita antes del apply sí sube el sello de un borrado)                                                     |

**`R9-957`.** El arreglo posible de `BUGS.md`, tal cual. Lo esperado de las dos filas con conflicto de V1 se
escribió antes de tocar `src/`, derivado de las filas CONTROL (no pegado de la salida), y se vio en rojo. La tabla
de `ownStamps` ya está leída cuando se sella: el attach llama a `loadUnsettled` justo antes de `resolveIntents`.
Con la muerte de verdad (el disco de antes de `stop()`) la tabla ya estaba en disco: va con la escritura de la cola
que quita la entrada acusada.

**`R9-958`, el diseño (decidido por el principal; Victor delega el diseño técnico de sync).**

_Lo medido antes de diseñar_ (sonda sobre `0df8351e`; el motor real, un adapter de prueba, las dos reglas):

1. **El hallazgo es más ancho que su entrada.** No hace falta el primer borrado «retirado»: alcanza UN borrado
   anunciado sin poder leer la fila, sobre una intención nueva, con la copia adelantada del otro en la fila. La
   intención en disco es `{deleted, at}`; la lápida reconstruida sale con la hora del anuncio; la copia entregada de
   nuevo la saca de la cola y el doc vuelve, sin `set()` y sin aviso. Igual con `stop()` y con la muerte de verdad,
   a +10 min y a +2 h. El camino vivo sella FUT + 1.
2. **Hay un hueco al revés, que nadie había visto.** Si la copia adelantada llega DESPUÉS del anuncio sin lectura,
   `rebase` pone `before` = FUT, `deleteSeen` sigue ausente y `settleIntents` cae a `before` (el respaldo de una
   intención escrita antes del campo): FUT + 1, por encima del camino vivo, que sella «ahora» (`copied`). La lápida
   borra en todos lados, sin aviso, una copia que la persona no vio. Rompía el invariante de la 233 («el arranque
   nunca sella por encima del camino vivo, salvo una intención vieja sin el campo»): una intención nueva con la
   lectura fallida no se distinguía de una vieja.
3. **La marca está en disco al morir** (`@sync_marks:<uid>`, `theirs`), también a +2 h (fuera de `MARK_FIRST_MS`).
4. **Pero el disco no dice CUÁNDO se aplicó la copia.** «Copia antes del anuncio» y «copia después, con la lectura
   de `rebaseIntent` también fallida» (su `catch` deja la intención como estaba) dejan el mismo disco: `{deleted,
at}` y la marca en FUT. La primera pide FUT + 1; la segunda, la hora del anuncio.

_Las dos restricciones_ (de las rondas 2 y 3 de `R9-939`): el arranque nunca sella por encima del camino vivo, y
nunca sobre una copia aplicada después del anuncio.

_Lo elegido: capturar al anunciar._ `noteIntent` le pasa a `IntentLog.add` una función que lee la marca del doc
(`theirsApplied`, solo con la sesión de esa cuenta). Para un borrado que no pudo leer la fila (`before` ausente),
`add` SIEMPRE deja `deleteSeen`: lo más nuevo de esa marca, el `deleteSeen` de la intención a la que se une y su
`before`; `null` si no hay ninguno. Y `seen` (en memoria) toma el máximo de la marca y el `seen` anterior.
`settleIntents` no cambia.

- _Por qué la marca._ Es lo que el motor sabe de la fila sin leerla: una copia del otro aplicada aquí y que nada de
  este aparato reemplazó (una entrada propia sobre ella la retira). Si la marca está, la fila es esa copia, o algo
  más nuevo que el borrado también deja atrás. Lo MÍO más nuevo que el anuncio ya lo sumaba `ownClock`
  (`recentAcked`, la cola y, desde `R9-957`, `ownStamps`).
- _Por qué al anunciar y no al arrancar._ Por el punto 4: solo al anunciar se sabe que la copia ya estaba. Una vez
  puesto, `rebase` no mueve `deleteSeen`: una copia posterior queda fuera, como en el camino vivo.
- _Por qué siempre, también `null`._ Con el campo puesto, la intención deja de parecer «de antes del campo» y el
  arranque ya no cae a `before`: cierra el punto 2. `null` se lee como «no había fila que sellar»: la hora del
  anuncio más `ownClock`, lo mismo que hace el camino vivo sin marca.
- _Por qué dentro de `add`, después de leer el disco._ La primera llamada de un proceso espera `load()`; una copia
  aplicada en esa espera está en la fila sin intención que la oiga (`rebase`). Leída en el turno en que la
  intención entra a la lista, la marca la incluye.
- _Por qué `seen`._ El gemelo en el camino vivo: con `copied` heredado de la escritura de un proceso anterior,
  `newestClockOf` deja fuera la marca; sin lectura no había `seen` y la lápida salía con «ahora», bajo la copia que
  la persona borra (fila 9h). La marca del anuncio es de una copia anterior a ese anuncio: sellar sobre ella es lo
  que hacen `seen` con lectura (`R9-938`) y `newestClockOf` sin `copied`.

_Lo descartado, con su porqué._

- Leer `theirsApplied` en `settleIntents` cuando faltan `before` y `deleteSeen`: no distingue el punto 4 y sellaría
  sobre una copia que la persona no vio. Además una marca en disco puede ser de una copia que el proceso anterior
  no llegó a aplicar (`MARK_FIRST_MS`: la marca se escribe antes).
- Guardar al anunciar todo `newestClockOf` (también los dos lados de un conflicto): sellaría más que un borrado CON
  lectura, que guarda solo la fila. El conflicto con «lo suyo» adelantado y la lectura fallida queda como está.
- Pasarle `over` a la lápida reconstruida (el camino vivo lo lleva): medido, converge sin él con las dos reglas (la
  copia entregada de nuevo es más vieja que la lápida y no la saca). No se agrega conducta sin una fila que la pida.
- Un campo nuevo en disco para «no se pudo leer»: `deleteSeen` alcanza, y una versión anterior de la app que lea
  esa intención la entiende igual.

_Lo que queda, sin número_ (`detail/VISTOS-SIN-NUMERO.md`, 238): el anuncio sin sesión (sin marcas; como el camino
vivo); dos motores montados (el anuncio se reenvía al motor que escribe la cola, y la marca puede ser del otro); una
marca leída del disco de una copia que nunca se aplicó (el camino vivo sella igual); la tabla de `ownStamps`
ilegible al arrancar (`R9-957`).

**Las verificaciones de tercero** (dos agentes Opus, uno por número, cada uno en su worktree sobre `0e6623cb`;
revert por pieza y mutantes; un mutante vivo y no equivalente, muerto por una fila nueva vista fallar con él).
MEDIDO. Informes: `_scratch/S238-informes/verif-R9-957.md` y `verif-R9-958.md` (el corredor, en `verif958/`).

- **`R9-957`: ACEPTADO CON CAMBIOS** (solo pruebas). 14 mutantes: 12 muertos, 8 solo por sus filas; 2
  equivalentes. Las filas del autor no probaban la guarda de cuenta, el filtro sobre `ownStamps`, el máximo de
  varios sellos, ni otro doc u otra colección. **El autor creía equivalente la guarda `ownStampsUid === uid`; no
  lo es:** `stop()` deja en memoria la tabla de la cuenta anterior, y con un `stop()` + `start()` mientras el
  attach lee el disco, sin la guarda la lápida de una cuenta salía con el reloj de la otra. El arranque no sella por
  encima del camino vivo (por lectura y la fila COMPARACIÓN).
- **`R9-958`: ACEPTADO CON CAMBIOS** (solo pruebas). 31 entre reverts por pieza y mutantes: 29 muertos, 5 solo por
  sus filas; 2 equivalentes. Ningún orden de sucesos probado rompe las dos restricciones. La guarda de cuenta de
  `noteIntent` sí hace falta (medido, con el cambio de cuenta a mitad del anuncio). **El camino vivo cambia en dos
  casos, no en uno:** además de 9h, un primer borrado con lectura, la copia adelantada después y un SEGUNDO borrado
  sin lectura: la lápida del primer llamador va a FUT + 1 (antes, «ahora», y se negaba). Es lo que ya hacía un
  segundo borrado con lectura (la fila «doble» de la 233) y lo que D12-F2 hizo en el arranque: se acepta, y queda
  dicho aquí porque el commit del arreglo no lo nombra.
- **Residuos medidos por los verificadores** (P3 angostos, fijados en verde como HUECO; en la entrada de su hallazgo
  y en VISTOS 238; Victor: «Sin número», CONTINUAR §7): `R9-958` con dos motores montados (el anuncio se
  reenvía y la marca es del otro motor; con `R9-781`); la marca en disco de una copia que nunca se aplicó (el vivo
  ya sellaba igual); `R9-957` en el parpadeo de arranque; el set de retenidos ilegible.
- **Lo que estorbó** (los dos): el arnés de Firestore copiado por archivo, con un solo `snapshotCb` por colección
  (para dos motores hubo que llamar al callback a mano); en Windows, `timeout` de Git contra `TIMEOUT.EXE` y la
  consola cp1252; el revert por pieza no distingue una fila de forma de una de conducta. Un agente hizo su commit de
  `_scratch` con `--no-verify` sin que se le pidiera (lo dijo él mismo; ese commit no se trajo).

**Corridas.** Jest entero con `--maxWorkers=4` sobre `0e6623cb`: 807 suites, 10 090, verdes (`_scratch/S238/jest-2.raw.log`);
ninguna fila vieja cambió. Sobre `32a4ea43` (con las filas de los verificadores; sin Metro ni worktrees): 808 suites,
10 109 pruebas, verdes (`_scratch/S238/jest-3.raw.log`); `tsc`, lint (0 errores) y `format:check` limpios;
`npm run test:rules` 268/268 (sin cambios de reglas).

**Estado.** ✅ ARREGLADO: `R9-957` y `R9-958`. Sin números nuevos. P1 + P2 = 2 (`R9-126`, `R9-136`); «sin etiqueta:
0».

**Decidido por Victor** (AskUserQuestion, 2026-12-17): seguir hoy y no el lunes 21; los residuos, «Sin número»;
«Merge y push».

**Lo que queda.** Los dos arreglos van en el build piso del día de publicar
las reglas (H2), con los demás de sync.

## 18. Sesión 239: la auditoría de producción (guion, conteo y barrido: 0 hallazgos)

Fecha: 2026-12-17. Rama `fix/s239-auditoria` desde `main` (`9074ac68`); punta de código `79c89be9`; mergeada (ff) con el OK de
Victor: `main` = `26cabf5c`, CI verde (run 50217545612; reglas 436, también en Linux). **Producción se
leyó con el sí de Victor, paso por paso** (AskUserQuestion; CONTINUAR §7): el conteo (1 lectura) y el barrido (88
lecturas), solo lectura, con la credencial `cli`; nada se escribió. Principal Opus 5.5 `high`; asesor Fable tres
veces (el plan, antes de preguntar y D31 con el conteo en la mano); un revisor Opus independiente (en worktree,
contra el emulador). Duet: D31 preparado (sembrador adversario en su emulador, `_scratch/S239-duet/D31/`), sin
cargar (abajo).

**Lo que hay.** `scripts/auditoria-firestore.cjs` (en `scripts/` y no un `.cjs.txt` de `_scratch`, como decía el
prompt: su prueba corre en el job `rules` del CI y lo ata al borrador mientras el borrador cambie) y
`rules-tests/auditoria.rules.test.ts` (168 filas; la suite de reglas, 436 de 436 sobre la punta). Dos fases:

- **conteo**: un `count` sobre la misma consulta del barrido; 1 lectura por cada 1000 docs. Es también la sonda de
  producción: si Firestore rechaza la consulta sin tipo o pide un índice, se para ahí; no se crea ningún índice.
- **barrido**: UNA consulta sin tipo (`allDescendants`, sin `collectionId`) desde la raíz, acotada por `__name__`
  a `users` con el id mínimo que usa `recursiveDelete` del Admin SDK (`users/__id-9223372036854775808__`), ordenada
  por `__name__` y paginada. Ve el doc `users/{uid}` mismo, los ids anidados y las colecciones que la app no usa,
  sin filtros sobre campos (sin índices); de la raíz solo lista NOMBRES (`listCollectionIds`; `giftCodes` no se
  lee). Tope duro `--max-lecturas`; ante el tope o un error de la red, guarda lo leído con `ultimo` y `--desde`
  sigue desde ahí.

**Qué cuenta** (el clasificador es el espejo de `saneClock`, `entityOk`, `conflictOk` y `memoryStats` en forma
`create`; el ORÁCULO de la prueba: para cada semilla, «sin hallazgo» = el borrador deja crear ese payload). Por
etiqueta, con docs, usuarios distintos y `updateTime` más reciente: `reloj:<zona>` (`borde946` = de 1e14 − 1 a
1e14; `noSano:NaN|+Inf|-Inf|negativo|>=1e14`; `tipo:<tipo>`; `ausente`), `futuro:<tramo>` (contra el `readTime`
del servidor: >0, >30 s, >1 h, >1 d, >1 año), `tope:<colección>/<motivo>`, `aviso:…`, `raizUsuario`,
`anidado:<colección>`, `bookmarks`, `desconocida:<colección>`. Las rutas (con los uid) van SOLO al archivo de
`--salida`; stdout y stderr, cuentas.

**Medido en el emulador esta sesión.**

- `join('')` de las reglas convierte los no-string de `tags`: un entero, sus dígitos; `null` y `true`, 4; `false`, 5;
  un double, `Double.toString` de Java (1.5 → 3; 1e21 → «1.0E21», 6). Un mapa, una fecha, bytes o un geopunto
  hacen fallar el `join` y el borrador niega (los tres últimos, el revisor). Una referencia pasa, con largo sin
  medir (aviso `tags:sinMedir`).
- Un `__name__` con una ruta de colección (`.../documents/users`) como valor: 400 en el emulador; la forma de
  `recursiveDelete` (`users/<id mínimo>` a `users\0/<id mínimo>`) sí.
- Node 24 en Windows se cae al salir con `process.exit()` después de un `fetch` (0xC0000409, con el resultado ya
  impreso): el script sale con `process.exitCode`.
- Cinco mutantes del script, muertos (el tope de `note`, la lista de claves, la cota superior del rango, la
  lectura de la página vacía, el borde de `R9-946`); las 11 y 16 filas de los dos arreglos de abajo, vistas fallar
  contra el commit anterior.

**El revisor Opus** (informe y sondas: `_scratch/S239-revisor/`): nada bloquea. ¿Escribe? No (la lista blanca, sin
red al cargar las dependencias). ¿Saca contenido? No. ¿El costo? El dicho (1 por doc, mínimo 1 por consulta, `count`
1 cada 1000, `listCollectionIds` 1 por pedido: la página de precios) y no se pasa del tope. Cuatro arreglos, hechos
en `076d0110`: H1 fecha, bytes y geopunto en `tags` (el script los daba por buenos, el borrador niega); H2 un
`runQuery` que falla a mitad responde 200 con un elemento `error` y el script lo tomaba por la última página
(COMPLETO falso); H3 `fetch` seguía una redirección sin volver a mirar la lista blanca (`redirect: 'error'`); H4
stdout llevaba las rutas con los uid. Además `listCollectionIds` paginado.

**El asesor, antes de preguntar** (`79c89be9`): guardar lo leído ante un error (antes se perdía con las lecturas
pagadas) con `--desde`; las cuentas por etiqueta en lo que se ve sin rutas (si no, contestar `R9-947` y `R9-952`
pedía abrir el archivo con los uid); el aviso `utf8SobreTope` (dentro de tope en UTF-16, fuera en bytes: los que
cambiarían de lado si producción contara bytes, el canario de §5, sin medir); y la cuota de Spark en la pregunta.

**Verificado en producción por el conteo y el barrido:** Firestore acepta la consulta sin tipo (sin
`select(__name__)`), el `count` sobre ella y la paginación, sin pedir índice. **Sin verificar:** que el motor de reglas de producción cuente
largos y una números como el emulador; cómo se factura una consulta que falla a mitad; las credenciales `clave:`
de tipo `external_account`.

**La pregunta a Victor y sus respuestas** (CONTINUAR §7, 239): el conteo, con `cli` (las otras: la clave del Admin
SDK de `scripts/`, que también escribe, o una cuenta nueva con `roles/datastore.viewer`); el tope del barrido,
hasta el 20 % de la cuota diaria de Spark (compartida con los usuarios); D31, «consultar con advisor»: el asesor,
con el conteo en la mano, dijo que no se espera (repetir el barrido cuesta ~90 lecturas); vale cargarlo si el
borrador cambia o si una auditoría trae `tags:sinMedir` o tipos raros. El barrido, con su sí, con el número.

**El resultado (2026-12-17; `_scratch/S239-auditoria/`, gitignored; el JSON con rutas no se pegó en el chat).**

- Conteo: 87 docs bajo `users/`, 1 lectura.
- Barrido: COMPLETO, 88 lecturas (87 docs + `listCollectionIds`), 4 usuarios. Colecciones raíz: `giftCodes` y
  `users`. Por colección: `favorites` 28, `reviewEvents` 24, `memoryCards` 17, `highlights` 8, `notes` 8,
  `memoryStats` 2. Relojes: 85 de 85 sanos, ninguno en el futuro.
- **Hallazgos: 0.** Ningún reloj de 1e14 − 1 o más ni no sano (`R9-946`), ningún doc fuera de tope ni aviso
  (`R9-947`, `R9-952`), ningún `conflicts`, `bookmarks`, doc `users/{uid}` raíz, id anidado ni colección
  desconocida.
- **Qué quiere decir (el asesor; decidido por el principal):** es la foto de hoy de 87 docs de prueba interna, y con
  las reglas vivas cualquiera puede crear mañana un doc fuera de tope. Un cero no cierra `R9-946`, `R9-947` ni
  `R9-952`: quedan ➡️ LANZAMIENTO con «auditoría del 2026-12-17: 0», y la auditoría se REPITE (~90 lecturas)
  antes de cortar el build piso y el día de publicar las reglas (`detail/LANZAMIENTO.md`). Si entonces sale algo,
  se decide ahí: reparar el doc o la opción B (`R9-946`), en la app o en la nube (`R9-947`).

## 19. Sesión 240: `R9-240` medido en nativo (el orden NO es el del mock)

Fecha: 2026-12-17. Rama `fix/s240-r9-240` desde `main` (`3cf822a3`). **Nada de `src/` cambió; nada se arregló** (el
prompt: si el orden no es el del mock, es sync, con Fable y con revisor). Principal Opus 5.5 `high`; asesor Fable dos
veces (el plan; los resultados, antes de cerrar). Sin agentes ni Duet: un solo AVD, corridas en serie (el asesor).

**El montaje (todo local; producción no se tocó).** Scripts en `_scratch/S240/` (`git add -f`):

- `infra.cjs.txt`: el jar del emulador de Firestore (127.0.0.1:8792) con `firestore.rules.draft` cargado bajo el
  project id REAL de la app (el que trae el APK; solo en el emulador), un proxy TCP 8793 → 8792 por el que pasa el SDK
  del AVD, y un control HTTP (8794): `/hold?dir=up|down&ms=N` retiene los bytes de un sentido; `/lat?ms=N` demora cada
  trozo; `/rules?which=live|draft` cambia las reglas. El emulador de Auth (firebase-tools, `--project demo-s240`):
  sus tokens sin firmar los acepta el de Firestore bajo el id real (`hostcheck.cjs.txt`: un reloj viejo da 403, uno
  nuevo 200).
- `sonda.js.txt` (v2; la v1, `sonda-v1.js.txt`): REEMPLAZA la app (se copió a la raíz como `s240-sonda.js` y
  `package.json` "main" apuntó a ella SOLO durante la medición; los dos, deshechos: `git status` limpio). Conecta
  Firestore y Auth a los emuladores antes de cualquier otra llamada y aborta sin escribir si el token no es del
  emulador (`alg: none`) o si un centinela sembrado por REST SOLO en el emulador no llega al listener. Listener del
  motor (`where('updatedAt','>=',piso)`, `{includeMetadataChanges: true}`, `docChanges()` sin opciones) y subida del
  motor (`set(payload entero, {merge: true})` dentro de un `async pushOne` esperado con `await`). Cada evento a logcat
  con número de orden de JS y `performance.now()`. El otro escritor: REST con `Bearer owner`, directo al emulador.
- `clasificar.cjs.txt` y `tiempos.cjs.txt`; resultados en `clasif1.out.txt`, `clasif2.out.txt`, `tiempos1.out.txt`,
  `tiempos2.out.txt`; los registros, `medicion1.metro.txt` y `medicion2.logcat.txt`.
- AVD `Pixel_9_Pro_Prueba` en `-read-only` (traía un release vc74, no depurable: en esa instancia se cambió por el
  `app-debug.apk` del 16-dic, vc74, posterior a todo cambio nativo; se descarta al apagar). Sin build nativo.
- **El clasificador ve una inversión:** los controles (la respuesta registrada 400 ms tarde, a propósito) salen
  marcados 10 de 10 (`XA2`, `XB1`).

**Lo medido** (válidas / con el orden al revés; `n` = docs en la vista del listener, ~1 KB cada uno):

| orden                                                                              | escenario                                                                                                                                        | resultado                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) la copia del otro frente a la respuesta del `set`                              | A1 (el otro aterriza antes, la mía retenida), A2 (después, el ack y la copia juntos: retención de bajada), A3 (sin red y vuelve); n 0, 300, 1500 | **0 de 110**: en las 50 de A2 en que llegó, la copia del otro llegó después del ack (A1 y A3 no pueden mostrarla antes: mi escritura la tapa; A2 con 1500, 20, sin llegar en la ventana). Es el orden del mock.                        |
| (b) el rechazo frente a su reversión                                               | B1 (`modified`), B2 (`removed`: doc ausente, `note` fuera de tope), B3 (sin red, vuelve, la LWW niega); n 0 a 1500                               | **0 de 240**: el rechazo llega primero. Es el orden del mock.                                                                                                                                                                          |
| (b') **otra entrega entre el rechazo y la reversión**                              | lo mismo                                                                                                                                         | **el ECO de la escritura rechazada llega DESPUÉS del rechazo**: B1 n300 18/20, B1 n1500 20/20, B2 n1500 14/20; B2 n0 a n300, 0/20 cada uno; B1 n0, 0/20. No es el orden del mock (el mock y el SDK web dan eco → rechazo → reversión). |
| (c) el eco de W1 frente al ack de W2 (subidas en fila, como el motor)              | C; n 0, 50, 100, 300, 1500; con 200 ms antes de W2                                                                                               | **C n1500: 2 de 20 con el eco de W1 DESPUÉS del ack de W2.** n 0 a 300: 0. Con la pausa: 0/20. El eco de W1 después del ack de W1 mismo: n300 15/20 (dos veces), n1500 19/20, con pausa 20/20; n 0 a 100: 0.                           |
| (d) con las REGLAS VIVAS: mi escritura bajo el piso (un respaldo propio, `R9-190`) | D n300                                                                                                                                           | **el `removed` de mi propio eco llega DESPUÉS del ack en 17 de 20.**                                                                                                                                                                   |

**El mecanismo (leído en RNFirebase 26.2.0, y es lo que explica los números).** La respuesta del `set` va directo
de `addOnCompleteListener` (hilo principal) a `promise.resolve`. Cada snapshot de colección, en cambio, se serializa
ENTERO (todos los docs de la vista, `snapshotToWritableMap`) en un ejecutor de UN hilo por listener
(`TaskExecutorService`, `newSingleThreadExecutor`) antes de emitirse. Así, los snapshots guardan su orden entre ellos,
pero una respuesta puede adelantar a snapshots que el SDK levantó ANTES. El eco local tarda en llegar a JS según el
tamaño de la vista (mediana en este AVD: ~16 ms con 0 docs, ~35 con 100, ~66 a 90 con 300, ~300 con 1500, máx 637):
con el emulador en localhost la respuesta tarda 40 a 120 ms. En JS no hay nada asíncrono en medio (el `emit` del
listener es síncrono) y en el motor, entre el `await` del `set` y `noteOwnAcked` / `rejectedAwaitingRevert`, solo hay
microtareas (leído: `flush`, `pushOne`).

**¿Cuándo hay tantos docs en la vista?** El piso es el cursor menos 5 min (`CURSOR_SAFETY_MARGIN_MS`), y sin cursor
es 0 (`loadCursor`): en el PRIMER enganche de una colección (aparato nuevo, reinstalación, cuenta nueva o el primer
inicio de sesión) la vista es la colección ENTERA, toda esa sesión; después, lo cambiado desde el cursor, más lo que
la sesión escribe. Una persona con cientos de notas, favoritos, subrayados o tarjetas (o miles de `reviewEvents`) lo
tiene en la primera sesión de cada aparato.

**Lo que no vale o no se midió.** La latencia simulada en el proxy (`/lat`, 60 ms por sentido) dejó el listener en
`fromCache: true` a los ~3 s (el canal de escucha no se sostuvo por el proxy; las escrituras sí): B1 n300L, B1 n1500L
y D n1500L no valen (la copia del otro no entró a la vista). Lo que sí dicen esas fases, porque el eco es local: con
~120 ms de ida y vuelta, el eco de W1 después de su ack baja a 0/20 (n300) y 6/20 (n1500), y en B2 el eco no llega
después del rechazo (0/20 con n300 y n1500). **La «inversión» que marca `clasif2` en B1 n300L no es una reversión:**
es la copia del otro que llegó TARDE (levantada antes de mi `set`, aún en la cola de serialización), entre la llamada
al `set` y su respuesta, antes del eco. Sin medir: D con n 0 (la v1 no lo tenía), la red real, un teléfono real
(serializa más lento que el AVD sobre el host), docs de otro tamaño, y un build release. Las cifras son de un debug.

**Lo que esto le hace al motor (LEÍDO, sin medir en el motor; para la sesión de sync):**

1. **(b') `rejectedAwaitingRevert` lo consume el eco tardío.** `noteArrived` borra la anotación con la PRIMERA entrega
   que llega; esa entrega es ahora el eco (trae el reloj rechazado: pasa por la reversión, y es mía, así que eso está
   bien). La reversión de verdad llega después sin anotación: si es un `removed` (B2: el doc no estaba en la nube, o
   su copia está bajo el piso) y `pushing` ya es `null`, cae en `retireOwn` y retira mis relojes, como antes de la
   42: el caso de `R9-190` que cerró `R9-243` vuelve en nativo con la vista grande. La premisa escrita en `R9-243`
   («entre el rechazo y su reversión no llega otra entrega del doc») es falsa en nativo. Con la reversión `modified`
   (B1), la que llega es la copia del otro y retirar es lo correcto. Solo con reglas que nieguen (H2).
   `droppedAwaitingRevert` (`R9-182`) no lo sufre: ignora el eco de su propio payload (leído).
2. **(c) El eco de W1 después del ack de W2.** `recentAcked` (y `ownStamps` en conflicto) guardan solo el último ack
   (`R9-237`, `R9-239`): el eco de W1 no es «mío» por ningún lado y `noteArrived` lo toma por ajeno y retira el reloj
   de W2 (la nota de la sesión 40, ahora medida). Pasa también con las reglas vivas.
3. **(d) El `removed` de mi propio eco después de su ack** (con las reglas vivas, un respaldo propio bajo el piso): la
   misma rama de `retireOwn` que en 1 (sin anotación, `pushing` en `null`). Derivado; es la prueba de `R9-190`.
4. **Las entregas tardías de mi payload como `added` o `modified` traen `hasPendingWrites: true`: 216 de 216**
   en las dos corridas (`pendientes.cjs.txt`). Un `removed` NUNCA lo trae (192 de 192: las reversiones de B2, y el
   eco de D trae además la copia de antes, no la mía). El envoltorio de `firestore.ts` no pasa el dato (solo
   `fromCache`). Una dirección para la sesión de sync (HIPÓTESIS, sin probar): una entrega `added`/`modified` con
   `hasPendingWrites` es la vista local, mía, y no retira ni consume la anotación; eso cubre 1 y 2, no 3. Ojo con lo
   que el merge deja de la nube en esa vista.
5. **El espejo, al empezar la subida (derivado):** una entrega levantada ANTES de mi `set` puede llegar a JS
   DESPUÉS de que el motor puso `pushing` (la corrida de B1 n300L de arriba). Un `removed` del otro así llegado pasa
   por el eco de mi escritura en vuelo y no retira (la rama de `R9-243`).
6. **¿Hay productor hoy? Sin leer** (paso 0 de la 241): para 3, una subida propia que saque de la vista un doc que
   está en ella (desde la 230 el motor sella por encima de la copia; desde la 234 el restore también); para 1 con
   reversión `removed`, una negación que no sea de la LWW sobre un doc sin copia en la vista (la interfaz ya corta
   `note` y `tags`, `R9-945`). Para 2, sí: dos ediciones seguidas del mismo doc en la primera sesión de un aparato
   con muchos docs.

**Decidido por el principal** (por la delegación del diseño técnico de sync; sin tocar el motor): `R9-240` queda
abierto, verificado (ya no «sin verificar»), con ➡️ LANZAMIENTO (la compuerta H2 ya lo listaba); no se numeran
hallazgos nuevos hasta medir el daño en el motor (las tres ramas de arriba son lectura). `R9-243` y `R9-182` NO se
cierran por medición; `R9-243` lleva una nota. El orden de `R9-201` (la reversión antes del rechazo) no apareció en
240 corridas.

## 20. Sesión 241: la sesión de sync de `R9-240` ((c) arreglado; (b′) y (d), medidos y sin arreglo; `R9-961` nuevo)

Fecha: 2026-12-18. Rama `fix/s241-r9-240` desde `main` (`1722bfca`), punta de código `f4bb5539`. Principal Fable 5.2
`high` (Victor, AskUserQuestion: el prompt decía «desde el lunes 21 a las 6 PM; antes, con su OK» y eligió «Seguir con
Fable ahora»); el asesor Fable, tres veces (el plan, el diseño antes de tocar el motor, el cierre). Agentes: cuatro
lectores Opus `high` al arrancar, uno por carril independiente (el productor de (d); el de (b′) y los otros
escritores; `hasPendingWrites` en la fuente del puente y las secuencias de la 240; las entradas viejas y las
recetas), y UN revisor de sync Fable al final. Duet no: todo es sync, donde Duet no es revisor. Evidencia:
`_scratch/S241/` (las salidas de cada corrida).

**El código.**

| Commit     | Qué                                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `4992ffdd` | El mock de `__tests__/SyncEngine.test.ts` entrega en el orden del puente (`mockSnapshotLine`, `SYNC_MOCK_SNAPSHOT_LAG`) y trae `hasPendingWrites` por doc; las pruebas y las filas |
| `08c5d127` | `src/lib/sync/firestore.ts`: `wrapDocumentSnapshot` pasa `metadata.hasPendingWrites` del DOC (antes, solo `fromCache` del snapshot)                                                |
| `e83368c3` | `SyncEngine.noteArrived`: una entrega `added`/`modified` cuyo doc trae `hasPendingWrites` es mía al llegar (`ownArrived`) y no retira                                              |
| `e38ee09b` | El revisor: «(c) con el doc en conflicto, revisor» (el sello de W2 en `ownStamps`), tres filas HUECO (`R9-961`) y un fuzz de orden, apagado sin `S241_FUZZ_N`                      |
| `f4bb5539` | Solo comentarios: lo que el orden del puente deja sin arreglar, dicho donde vive (`rejectedAwaitingRevert`, las dos retiradas de `noteArrived`), y uno falso del envoltorio        |

**Paso 0: los productores (leído por tres agentes, cada afirmación con su `archivo:línea` en el informe).**

- **(c), sí:** dos ediciones seguidas del mismo doc con la vista grande. También con las reglas vivas.
- **(b′) con reversión `removed`, el ORDEN sí; el daño, no.** El orden lo produce una negación que no es de la LWW
  sobre un doc sin copia en la vista: con el borrador, un campo sobre el tope que entra sin la guarda de la interfaz
  (`coerceNote` / `coerceFavorite` del import no topan; el pliegue y el editor de `conflicts.tsx`, `R9-952`); con las
  reglas vivas, solo un doc de más de 1 MiB. Pero el daño leído en §19 pide además un reloj MÍO del doc bajo el piso
  y un conflicto retenido: la forma de `R9-190`, que hoy nadie produce (abajo).
- **(d), solo por una conjunción angosta, y solo con las reglas vivas.** Todo sello hecho «ahora» queda sobre el piso
  (piso ≤ cursor − 5 min, y el cursor no pasa de «ahora»): ediciones (`nextUpdatedAt` / `nextUserStamp`), lápidas,
  `resolveConflict`, el restore con cuenta (entre «ahora» y 10 s antes, y sobre la copia conocida), el bulk push (se
  salta la fila que no supera el reloj de la vista). Queda una entrada VIEJA de la cola: editada sin red en T, el
  cursor avanzado más de 5 min después por el eco de otra nota editada sin red, el proceso muerto, y el otro aparato
  escribiendo ese doc a menos de 30 s de T y sobre el piso nuevo. Con el borrador la LWW niega esa subida (T < C).
- **La forma de `R9-190`** («mi respaldo bajo el piso con el conflicto retenido») **no tiene productor en el restore
  de hoy**: el sello por doc no baja de «ahora» − 10 s y el piso por colección es ≤ «ahora» − 5 min. El comentario
  de su prueba describe el restore de antes de la 230.
- **Los otros escritores del envoltorio** (`memoryStatsSync`, `retiredBookmarksMigration`, `deleteAccountData`, el
  registro de conflictos, la limpieza de `reviewEvents`): ninguno hace un `set` parcial sin `updatedAt` en una
  colección escuchada. `pushOne` sube siempre `{merge: true}` con su `updatedAt`, pero no siempre el payload entero
  (lápidas sin copia, notas sin `version`): la vista pendiente lleva MI reloj, con campos que pueden ser de la nube.

**`hasPendingWrites`, verificado en la fuente** (RNFirebase 26.2.0; el SDK de Android, por bytecode). Es por DOC
(`Serialize`: cada cambio serializa `[isFromCache, hasPendingWrites]` de su doc) y vale el momento en que el SDK
levantó el snapshot (`ViewSnapshot.getMutatedKeys().contains(key)`), no el de la llegada a JS. Un `removed` nunca lo
trae: el SDK saca el doc de `mutatedKeys` con la vista (el «192 de 192» de §19 es estructural). **El «216 de 216» de
§19 no separaba el dato del doc del del snapshot** (en esas corridas no había otro doc pendiente en la vista): lo
separa la fuente. La confirmación del servidor sin cambio de datos no sale en `docChanges()` (un snapshot vacío).

**Paso 1: el arnés y lo medido en el motor.** El mock modela el MECANISMO, no los pares: `mockSnapshotLine` retiene
cada entrega del listener (eco, reversión, ack, un cambio disparado, el primer snapshot) como se levantó y en ese
orden, y las respuestas del `set` pasan por fuera; `mockReleaseSnapshots(n)` las suelta. Con
`SYNC_MOCK_SNAPSHOT_LAG=3` el archivo ENTERO corre así (cada entrega espera 3 vueltas detrás de la anterior, y el
`flush` de las pruebas espera a la fila).

| Sonda (cada una con su control en el orden del mock, limpio)                      | Con el motor de `1722bfca`, en el orden del puente                                                                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| (c) W1 y W2 seguidas; los dos ecos llegan tras el ack de W2                       | **«w2 mío \| w1 mío» en la lista de conflictos**, y con la edición siguiente sin red y un proceso nuevo, **«w3 mío \| w2 mío»**. Lo mío contra lo mío. |
| (c) con el doc en conflicto                                                       | **«su versión» pasa de «lo suyo» a «w1 mío»** (keepTheirs subiría mi W1 sobre mi W2)                                                                   |
| (b′) y (d) sobre la forma de `R9-190` (W0 crudo bajo el piso, conflicto retenido) | La marca pasa a mi respaldo: «lo mío \| mi respaldo», y tras reiniciar «lo mío nuevo \| mi respaldo». Cada orden por separado alcanza. SIN PRODUCTOR.  |
| (b′) con su productor (mi copia de hace días bajo el piso, sin conflicto; negada) | **Nada visible cambia**: conflictos, marca, local y nube iguales en los dos órdenes, también tras reiniciar, reintentar y editar otra vez              |
| (d) con su productor (la entrada vieja; reglas vivas)                             | **Lo visible es igual**; la marca del conflicto no se asienta hasta reiniciar (en el orden del mock se asienta enseguida)                              |
| La suite entera con `SYNC_MOCK_SNAPSHOT_LAG=3`                                    | Caen 8 pruebas viejas: `R9-189` y `R9-209` (son (c)), y `R9-190`, `R9-243`, `R9-245` ×2, `R9-248` y `R9-251` (la familia «mi respaldo bajo el piso»)   |
| El espejo y la reversión tardía (el revisor; todo sobre el piso, sin conflicto)   | «w2 mío \| w1 mío»; con keepTheirs, el teléfono en «del otro» y la nube en W1, en silencio: **`R9-961`**                                               |

`R9-11` y `R9-34` cayeron en la primera corrida con lag por el arnés (el `flush` de la prueba volvía antes de que el
motor aplicara el primer snapshot: la escena no se armaba); con una vuelta más después de cada entrega, pasan.

**El diseño (decidido por el principal; Victor delega el diseño técnico de sync).**

- **Lo elegido: la candidata de §19, solo en positivo.** Una entrega `added`/`modified` cuyo doc trae
  `hasPendingWrites` es la vista de este aparato con una escritura suya encima: mía al llegar, sepa lo que sepa el
  motor de esa escritura para entonces. No retira. Lo contrario NO vale: una copia sin nada pendiente no dice nada
  (así llega también mi copia confirmada en un enganche). Antes del arreglo, en el orden del mock esa entrega ya era
  mía por la cola (el eco llega con su escritura en vuelo): la pieza solo cambia lo que llega TARDE.
- **Por qué alcanza con el reloj:** la vista pendiente lleva siempre mi `updatedAt` (`pushOne`), y `explainsDenial`,
  la ventana de 30 s y la guarda de `R9-190` preguntan por la copia con `isOwnCopy`, que lee `ownArrived`.
- **Descartado: no consumir `rejectedAwaitingRevert` con una entrega pendiente** (lo que cerraría (b′)). Le alarga
  la vida a una anotación que se arma con cualquier fallo (un reintento que sube, y después un `removed` ajeno con
  ese reloj; W2 confirmada entre el rechazo de W1 y su reversión), y el daño que evita no tiene productor: con el
  suyo, la fila da lo mismo en los dos órdenes. La regla del paso 0: lo que no tiene productor se anota y no se
  arregla.
- **Descartado: un estado «ack esperando su eco»** para el `removed` tardío de (d). Un `removed` no trae señal; el
  estado nuevo viviría en la función más delicada del motor para una conjunción angosta que con el borrador no
  existe (la LWW niega la subida) y cuya fila, con las reglas vivas, da lo mismo visible. Vuelve como el arreglo
  posible de `R9-961`, donde la señal sí existe (el eco pendiente que llega después).
- **Lo que queda escrito donde vive:** los comentarios de `f4bb5539`, y las filas HUECO.

**Las pruebas.**

- `R9-240 (S241) (c)` y `(c) con el doc en conflicto`: lo esperado, igual en los dos órdenes. Sin `e83368c3` caen
  exactamente esas dos (487 → 2 rojas), y con las pruebas del revisor ya en la rama, esas dos y la suya («(c) con el
  doc en conflicto, revisor»): 3 rojas, vistas por el principal; restaurado, `git diff` vacío. Con la pieza, `R9-189` y `R9-209` pasan también
  en el orden del puente.
- `firestoreWrapContract`, «cada cambio trae el `hasPendingWrites` de SU doc»: el productor es la clase real de
  RNFirebase, con un snapshot que dice «pendiente» y un doc que no. Sin `08c5d127` cae (`undefined`).
- `el arnes`: la respuesta del `set` antes que su eco, y los snapshots en el orden en que se levantaron.
- **Tres filas HUECO, fijadas en verde** (si una cambia, el motor cambió ahí): (b′) con su productor; (d) con su
  productor; (b′) y (d) sobre la forma de `R9-190`.
- **La matriz de vecinos es la suite con lag.** Antes: 8 viejas rojas. Después, 9 de 492, y son las esperadas:
  `R9-190` (la primera), `R9-243` («con el doc en conflicto, W1 sube…»), `R9-245` ×2, `R9-248`, `R9-251`, y tres
  filas de la 241 que fijan la columna del orden del mock: «fila HUECO (d) con su productor», «fila HUECO (b′) y
  (d) sobre la forma de R9-190» y «revisor, fila HUECO (espejo)» (la del `removed`).
  Ninguna prueba que pasaba con lag dejó de pasar. Es un piso: el modo vacía la fila en cada `flush()` de la prueba.

**El revisor de sync** (Fable, uno, sobre `e83368c3`; adversarial, con el código y sin mis conclusiones como hechos).

- **La pieza del motor: «acepto».** Una entrega con la bandera trae siempre mi reloj y mis campos (`writeEntity` y
  `tombstoneEntity` escriben `updatedAt` y `deleted`); lo que el merge deja de la nube son campos que mi payload no
  nombra. `readDenied` arma su cambio sin metadata y las lecturas de `handleSnapshot` no miran la bandera. Con dos
  motores, el viejo ya no retira su `recentAcked` con el eco pendiente del nuevo (`R9-782`/`R9-790` pasan en los dos
  órdenes).
- **El dato: «acepto».** En el bytecode de `firebase-firestore` 26.4.1, `View.computeDocChanges` mete en
  `mutatedKeys` solo lo que tiene mutaciones locales, y un `removed` sale siempre. iOS serializa igual por doc; su
  núcleo, sin verificar.
- **El arnés: «acepto», con una objeción menor:** el modo con lag vacía la fila en cada paso (un piso), y la fila es
  una sola para todos los listeners.
- **Las pruebas: «acepto».** Siete mutantes: mueren el dato del snapshot, «ausente cuenta como pendiente», solo
  `modified`, solo `added`, el envoltorio con el dato del snapshot y «no retirar pero sin `ownArrived`»; quitar
  `!== 'removed'` sobrevive y es equivalente (el SDK nunca marca un `removed`). «Tomar por mía y además retirar»
  sobrevivía en la ruta de `ownStamps`: lo mata su prueba nueva (sin la pieza cae con «w3 | w2»).
- **No arreglar (b′) y (d): objeción menor, y tenía razón en el argumento.** Para (b′) y (d) como están escritas no
  encontró productor. Pero «el daño pide una escritura mía bajo el piso» no vale para la RAMA: `noteArrived` retira
  según el orden de llegada frente al ack, y midió tres filas con todo sobre el piso y sin conflicto retenido (el
  espejo `modified`, el espejo `removed`, la reversión tardía). Numeradas: **`R9-961`**, abierto.
- **De paso:** el comentario falso del envoltorio (corregido en `f4bb5539`); el fuzz deja local ≠ nube en 50 a 60 de
  200 casos, igual en los dos órdenes, sin investigar (VISTOS).
- **Lo que le estorbó:** el worktree sin `node_modules` (sin `tsc` sobre su commit: lo corrió el principal), las
  ~20 000 líneas del archivo de pruebas (insertar con scripts), y un fuzz que reusaba el uid entre casos (descartó
  esa corrida).

**Lo que les estorbó a los lectores** (para el próximo encargo): el `_scratch` de la 240 está en
`DOCS/REVIEW_2026-09/_scratch/S240/` y el encargo decía `_scratch/S240/`; las herramientas de `_scratch` no están en
el worktree y escriben en rutas fijas del checkout principal; subrayados y notas se encolan desde `app/`, no desde
`src/`; el SDK de Android solo está como `.aar` (se leyó por bytecode); y la misma cosa contada en `BUGS.md`, §19,
CONTINUAR §4 y §8 y el prompt, con matices distintos.

**Corridas.** `__tests__/SyncEngine.test.ts`: 492 de 492 en el orden del mock (más 2 del contrato); con
`SYNC_MOCK_SNAPSHOT_LAG=3`, 483 de 492 (las 9 esperadas). `validate` por partes sobre `f4bb5539`: `tsc` y `lint`
sin errores (111 avisos), jest entero con `--maxWorkers=4` 808 suites y 10 121 pruebas, `npm run test:rules` 436 de
436; `format:check`, al cierre de los docs. Sin Metro ni worktrees.

**Estado.** `R9-240`: ✅ arreglado ((c)); (b′) y (d), medidos con su productor, sin daño visible, sin arreglo (filas
HUECO). **Un número nuevo, `R9-961`** (P3, abierto, ➡️ LANZAMIENTO: la decisión es de Victor). (c) no lleva número:
era la nota de la sesión 40 de la propia entrada. **P1 + P2 = 2** (`R9-126`, `R9-136`); «sin etiqueta: 0».

**Decidido por el principal.**

1. (c) se arregla dentro de `R9-240` (no lleva número nuevo).
2. (b′) y (d) no se arreglan; van a `detail/VISTOS-SIN-NUMERO.md` con su fila.
3. **`R9-961` se numera y NO se arregla en esta sesión.** Se numera por la regla del prompt de la 241 («pérdida o
   “lo mío contra lo mío” medido»; `VISTOS-SIN-NUMERO.md` y CONTINUAR §5 dicen «lo que el arreglo empeora, toda
   pérdida de datos y lo de camino común», y por esa sola iría a VISTOS: la del prompt es la más nueva y la más
   prudente). No se arregla porque es un P3 de ventana angosta en sync (CONTINUAR §5: va a la decisión de Victor con
   su peor caso), y su arreglo es un estado nuevo en `noteArrived`, con su propia medición y su revisor.
4. `R9-240` se cierra: lo suyo con productor está arreglado, y lo que queda vive en `R9-961` y en VISTOS.
5. `R9-243` y `R9-182` siguen sin cerrarse por medición (la 240).

**Lo que queda.**

- **`R9-961`, la decisión de Victor** (CONTINUAR §8): arreglarlo en una sesión de sync antes del build piso, o
  aceptarlo. El arreglo posible («ack esperando su eco») está en su entrada; cubriría también (d).
- **El fuzz del revisor**, sin investigar: local ≠ nube en 50 a 60 de 200 casos, igual en los dos órdenes.

- **La familia «una escritura mía bajo el piso»** (`R9-190`, `R9-243`, `R9-245`, `R9-247`, `R9-248`, `R9-251`) NO
  resiste el orden del puente: seis pruebas caen con lag. Hoy no hay productor. Si alguna vez una escritura propia
  vuelve a viajar con un reloj bajo el piso (un restore que no re-selle, una versión vieja de la app en el otro
  aparato cuenta como «el otro»), esa familia vuelve en nativo, con pérdida en `R9-245` (el respaldo restaurado se
  pierde de lo local). Quien toque el sello del restore corre la suite con `SYNC_MOCK_SNAPSHOT_LAG=3`.
- **Visto de pasada, de `R9-126`** (reglas vivas; la fila de (d) lo muestra en los dos órdenes): una entrada vieja
  de la cola sube sobre la copia del otro con el conflicto recién detectado en pantalla (`isDue` no mira
  conflictos), y tras reiniciar el conflicto ya no está. Con el borrador la LWW la niega y el conflicto queda.
- **Leído, sin medir:** el reintento del bulk push (`R9-257`) con piso > 0 solo conoce los relojes de la vista: una
  fila vieja puede pisar una copia más nueva de la nube que esté bajo el piso (reglas vivas; el borrador la niega).
- **§19 punto 5, leído:** `pushing` solo se lee en la rama `removed` de `noteArrived`. Una entrega levantada antes de
  mi `set` que llega con `pushing` puesto solo cambia de trato si es un `removed` del otro (un borrado de verdad, o
  una escritura bajo el piso de una versión vieja): no retira al llegar, y decide la lectura (`R9-238`).
- **En un teléfono real** (PENDIENTES 240) sigue sin medir; iOS, sin leer (la app es solo Android).
