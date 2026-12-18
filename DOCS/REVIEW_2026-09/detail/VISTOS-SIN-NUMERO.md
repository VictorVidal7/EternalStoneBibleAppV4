# Vistos sin número

Desde la sesión 221 (decisión de Victor 5, CONTINUAR §5): un P3 visto de pasada NO se numera en `BUGS.md`; va aquí,
una línea cada uno, con la sesión, el archivo y si se midió o se leyó. Se numera solo lo que el propio arreglo empeora,
toda pérdida de datos y lo de camino común (P2 o más). Nada de esto bloquea el lanzamiento.

## De la sesión 221

- Lector: si varios versículos se colorean y uno rechaza, los anteriores ya guardados quedan sin pintar hasta reabrir
  (`app/(tabs)/verse/[book]/[chapter].tsx`, `handleApplyHighlight`; Duet, por lectura; como antes). **Resuelto en
  la 236** (`0e5cd9e7`; sus regresiones, D20-A, arreglada en `74861409` antes del merge, y D24-A (el repintado acumulado pisaba un color más nuevo), arreglada en `28105c19`; `BUGS.md`, `R9-884`).
- Galería de subrayados: solo recarga al tomar foco; una copia remota que llega con la galería abierta no se ve hasta
  volver (`app/(tabs)/highlights.tsx`; Duet, por lectura).
- Lector: el audio que apaga el versículo de llegada no marca `arrivalDismissedRef` (`R9-929`); un cambio de versión
  después podría volver a la llegada (Duet, sin medir).
- Lector: el mismo `?verse` empujado dos veces no salta (la ruta no cambia; Duet, medido).

## De la sesión 222

- Lector: cambiar solo `?strongs` con el mismo `?verse` no cambia el chip de la palabra original
  (`app/(tabs)/verse/[book]/[chapter].tsx`, el efecto de llegada; Duet, por lectura; como en la base).
- Lector: al quitar `?verse` en el capítulo abierto (`R9-931`) se queda el chip del versículo anterior (el mismo efecto;
  Duet, por lectura; como en la base).
- Prueba: `s221-r9-884-lector-pinta-guardado.test.tsx`, el caso de +5 ms depende del reloj real y a veces cae en la
  corrida grande (Duet: 4 de 7 corridas en la base; sola pasa siempre). **Ya resuelto** (`226c851e`, `pinClock`;
  lo vio el triaje de la 236 en el `git log` de la prueba).

## De la sesión 225

- Arreglados por Claude Duet (tarea E; `e75c7e8f`, `62921753`, `18e8ebb7`, `98b5d9a3`): las cuatro de la llegada de
  arriba (el audio y `arrivalDismissedRef`, el mismo `?verse` dos veces, solo `?strongs`, quitar `?verse`).
- Widget: el rótulo «VERSO DEL DÍA» salía en español con el teléfono en inglés (visto en el AVD); arreglado por Duet
  (tarea C, `052afc30`), medido en el AVD.
- Privacidad: en release, react-native-firebase escribe en logcat el perfil del usuario (correo, foto, uid) con
  `D Auth: addAuthStateListener:eventBody` (medido en el AVD; desde Android 4.1 otras apps no leen el logcat).
- Build: `npx expo prebuild` SIN `--clean` igual vacía `android/`; con un daemon de Gradle vivo falla a medio borrar
  (`EBUSY`). Receta en `RECETAS.md` (Emulador).

## De la sesión 227

- Dinero: con la compra reembolsada en Play SIN retirar el acceso, «Restaurar» da `PaymentPendingError` y la app
  dice «revisa tu conexión» (mensaje que no corresponde a un pago pendiente); igual sin optimizar (AVD, 227).
- R8: 6 de las 7 reglas `-keep` de la 226 son `-keepclassmembers` y dependen de que otra regla conserve la clase
  (Duet N, B3).
- Licencias: la prueba de recortes se prueba a sí misma en un caso y el generador no comprueba `sourceSha256` fuera
  de línea (Duet N, B4); `nativeFromMissing` solo avisa (B5); el comentario de hosts del generador (B8); un recorte
  pierde la sangría de su primera línea en la app (C1); el «30» de `scope` sin prueba (revisor E). **Resuelto en la
  236** (`1d8679f4`, solo pruebas; `BUGS.md`, `R9-554`): la tautología y el «30»; B5 y B8 ya estaban cerrados o no
  son defecto, y `sourceSha256` no se puede comprobar fuera de línea (la fuente no se guarda). Sigue C1 (pide
  `android/` y el build release).
- Build: no se generan símbolos nativos para Play ni para Crashlytics NDK (`debugSymbolLevel`; Duet O, 2.6).
- Build: `node_modules/.cache` desapareció entre la 226 y la 227 (el caché de POMs): la regeneración pidió `--fetch`.

## De la sesión 228

- Dinero: el `PaymentPendingError` de «Restaurar» de la 227 es el 7651 del backend de RevenueCat (una compra
  reembolsada sin retiro que Google sigue entregando), no un pago pendiente; la app dice «revisa tu conexión»
  (`offeringService.ts:2015-2020`, `restore()` no mira el código) y lo repite en cada «Restaurar», porque el SDK
  solo informa la última compra por fecha (`detail/S228-dinero-y-decisiones.md` §2).
- Dinero: RevenueCat no vio los reembolsos de Play de la 228 (donación y `ofrenda_2`) a los ~2 min; el «Refund» del
  panel sí; la donación de la 228 sigue en RevenueCat como compra sin reembolso (sin derecho).
- Build: `android:allowBackup="true"` sin `dataExtractionRules` ni `fullBackupContent`: Android respalda SQLite,
  AsyncStorage y la configuración local; INFERIDO que un teléfono nuevo recibe la sesión de Firebase y el dueño del
  almacén local (agente de Zero Tap; se mide con `bmgr`).

## De la sesión 232

De Duet D6 (lector de los docs de cierre de la 231; informe en `_scratch/S232-duet/D6-vuelta/`). Lo cierto se
corrigió en `detail/S230-reglas-lww.md`, `detail/LANZAMIENTO.md`, `BUGS.md` y el encabezado del borrador; queda:

- Sync, para la 233 (es código de `src/lib/sync/`): la cabecera de `timeUtils.ts` dice que las notas guardan ISO y
  que el mazo de memoria va sin `updatedAt`; `2d9400f6` lo cambió (D6-24).
- Docs: los commits de la 230 citan `ee00eed0`, `b7ecdb0c`, `5bba73fc` y `4b0df7c3`, que existen como objetos pero
  no en ninguna rama: son de una historia reescrita (D6-23). Un `git gc` puede borrarlos; en `main`, los commits del
  mismo asunto son `57df29cc`, `b952df50`, `2d9400f6` y `1377dbf5` (en ese orden; Duet D10-20).

De Duet D8 (`R9-945`, el tope en la interfaz), lo que pide sync y quedó (para la 233 o el día de publicar):

- Sync: el pliegue de notas (`mergeVerseNotes` / `pushNotesFold`) une notas y puede dar una de más de 200 000
  caracteres; la interfaz no lo ve y las reglas nuevas la negarían.
- Sync: importar una copia de seguridad puede traer notas de más de 200 000 o favoritos en más de 200 colecciones;
  pasan mientras se conserven (`kept`), pero no si se reescriben en un doc nuevo.
- Sync: la interfaz mide «más corta» contra la nota del teléfono; las reglas, contra la copia de la nube. Si
  difieren (otro aparato, una cola pendiente) puede negarse algo que la interfaz dejó.
- Sync: el editor de fusión de `app/(tabs)/conflicts.tsx` (un `TextInput` por campo distinto) escribe `note` y
  `tags` por `resolveConflict` sin tope de interfaz (visto por el principal al cerrar el inventario de editores).
- **Decidido en la 233, numerado `R9-952` al cierre** (el principal, por la delegación del diseño técnico de sync, CONTINUAR §7): el pliegue,
  el import, «más corta contra el teléfono», el editor de fusión y el tope de 40 000 (abajo) NO entran en la tanda de los sellos. Quedan atados
  a la auditoría de producción, como `R9-947`: piden una nota de más de 200 000 caracteres o un favorito en más de
  200 colecciones, y si la auditoría no encuentra ninguno, solo los alcanza quien los cree después; recortar el
  texto del usuario no es un arreglo. Se re-deciden con el resultado de la auditoría, antes de publicar las reglas.
- Sync: el tope de 40 000 caracteres de las etiquetas unidas (`d.tags.join('').size() <= 40000`) no está en la
  interfaz. La hoja no lo alcanza (nombres de 40: 200 × 40 = 8 000); un import o sync, sí (D8; Duet D10-14).
- Pruebas: `__tests__/readerNoteSheet.test.tsx` tiene una fuga en el arnés (la fila R9-205 deja el mock de
  `intend` colgado y la siguiente lo hereda); el bloque de `R9-945` lo reinicia en su `beforeEach`. **Resuelto en
  la 236** (Duet D23, `f9f807a8`, en el arnés; sin el reinicio común caen 6 de 22).

De Duet D7: el orden en que el SDK web muestra la devolución de una escritura negada cambia entre corridas (2 de 30:
desde la caché primero); `f3PendingWrite` acepta las dos formas medidas.

## De la sesión 231

De Duet D4 (las reglas finales; medido en su emulador):

- Reglas: «más corto» se mide en unidades UTF-16; un texto acortado con caracteres de tres bytes puede pesar el
  triple (D4-4). Coherente con el HOLE del tamaño, que cierra App Check.
- Pruebas de reglas: `f3PendingWrite` depende de tiempos: le cayó 1 de 235 en la base y dos veces bajo carga
  (D4-6). Aquí, verde en todas las corridas de la 231 y en el CI; si cae en el job `rules`, es esto. Resuelto en la 232 (`99eaee3e`, Duet D7: espera a lo que pasa, no a un plazo).
- Pruebas de reglas (D4-7): en `operaciones`, «an edit that shortens it» pone un texto que ya cabe en el tope (no
  pasa por la rama de acortar); en `lww` faltan los bordes −0, 1.5 y 2^53; el mock de `payloadsReales` pasa los
  datos por JSON (`NaN` e infinitos salen `null`). Las filas de `operaciones` y `lww` entraron en la 232 (`99eaee3e`); lo del mock sigue.

Del triaje de Duet D2 sobre la rama `fix/s230-reglas-lww` (`detail/S230-reglas-lww.md` §8). Medidos en jest salvo B4.

- Sync, D2-B1 (a) y (b): una entrada negada por OTRA causa (un tope, la colección, el token) sale de la cola sin
  intento, sin `lastError` y sin aviso si hay una copia del otro más nueva que ella: (a) «lo suyo» de un conflicto
  ya a la vista (el `catch` de `flush`), o (b) una copia que llega después (`settleDenied`). No es pérdida: con la
  LWW se negaría igual, y el conflicto sigue a la vista o LWW tomó la copia nueva
  (`__tests__/s231-d2-sondas-negacion.test.ts`, «D2-B1»). La (c) cruza con `R9-943`.
- Sync, D2-B4: la carrera lectura / escritura de `updateFavorite` y `setHighlightColor` es anterior a la 230, y
  perderla da el «ahora» de antes (por lectura; sin fila).
- Notas, de pasada (carril P2): si la nota de id viejo vuelve tras el pliegue (su lápida negada con LWW), se
  re-pliega sin duplicar; pero el doc sigue vivo en la nube, y un párrafo quitado puede volver
  (`s231-d2-sondas-sellos.test.ts`, «D2-H6», el pliegue real).
- Notas, de pasada (carril P2): en ese re-pliegue, el reloj local de la fila `vnote:` salta al reloj adelantado sin
  subirse (la misma fila).
- Notas, de pasada (carril P2): la fila que escribe el pliegue lleva `bumpTo` = ahora aunque reemplace una `vnote:`
  con el reloj adelantado (`mergeVerseNotes`; fila «DE PASADA» de las sondas de sellos).
- Sync, de pasada (carril P2): la tarjeta de conflicto guarda el «mío» viejo cuando la fila ya cambió (filas
  «D2-H7» y «D2-B1» (c): keepMine sube la fila de ahora; keepTheirs la pisa).

## De la sesión 233

- Sync, de pasada (carril D, visto al arreglar `R9-941`; sin medir aparte): la entrega de `readDenied` pone
  `lastError: null` aunque el oyente de la colección siga caído, así que el error del oyente deja de verse. Ya
  pasaba antes de la 233 (`src/lib/sync/SyncEngine.ts`, `readDenied`). **Resuelto en la 233** (`54e4b743`, Duet
  D11-F4; detalle en `R9-941`): con el oyente caído, la lectura puntual no toca `lastError` ni `lastSyncedAt`.
- **Resuelto en la 233** (`861d0b6c`; el revisor de sync lo vio como regresión; detalle en `R9-938`): ahora `seen`
  lo pone solo un anuncio de borrado, y la fila se dio vuelta. Lo que decía esta entrada:
  Sync, `R9-938` (verificación de cierre; medido y fijado en verde): dos anuncios en vuelo: `seen` es por doc (lo
  pone el último anuncio), no por escritura. Con dos anuncios del mismo doc y una copia +10 min aplicada entre los
  dos, el segundo lee esa copia, y la lápida del primero (foto antes del `intend`) se sella sobre ella: sube con
  FUT + 1 (FUT + 2 con doble toque) y la borra. En revB S9, con un solo anuncio, esa lápida se niega. Antes de
  `738ed2b6`, si el segundo anuncio era una edición que no escribe, la lápida se negaba y Nfut quedaba; con doble
  toque ya terminaba borrado. Lado conservador (alguien de este proceso sí vio la copia), más ancho que el
  comentario de `seen`. Fila «VISTO S233 — dos anuncios en vuelo, una copia entre medio»
  (`__tests__/s230-r9-126-revB-sondas.test.ts`, `6dcef94a`; con `738ed2b6` revertido cae).
- Sync, el relevo de motores para `seen` (lector de dos motores, por lectura sobre `738ed2b6`; sondas en
  `_scratch/S233-informes/lector-dos-motores.md`, sin correr). `seen` vive solo en memoria, y el sello se calcula en
  el motor al que llama el código, mientras que `noteIntent` reenvía el anuncio antes de leer la fila. **S1:** el
  anuncio va al motor viejo, que todavía escribe la cola (`seen = FUT` allí); durante el `await` que borra la fila
  se monta el árbol nuevo, su efecto lo vuelve la instancia sin haber leído la cola, y `getSyncEngine()?.queueDelete`
  (`notes.tsx`, `FavoritesContext.tsx`) va al nuevo, sin uid ni `seen`: la lápida sale con la hora de ahora, por
  debajo de FUT. **S2:** la pantalla del capítulo guarda el motor antes del bucle (`[chapter].tsx`) y
  `clearHighlight` anuncia con el actual (`HighlightService.ts`): el anuncio va al nuevo y el borrado al viejo ya
  desmontado, al que `stop()` le borró uid, marcas y conflictos; no ve un conflicto pendiente en el nuevo cuya copia
  (FUT) no se aplicó. **Anterior a la 233:** en `d8097c61` el mismo corte ya perdía `intent.before` y las marcas;
  `R9-938` no alcanza al relevo. P3 bajo: pide los dos árboles montados a la vez (`R9-781`, nunca medido en el
  aparato), un reloj adelantado y, en S1, un `lastKnown` viejo. Con las reglas de hoy el otro aparato ignora el
  borrado; con la LWW, 8 negadas, aviso y el doc vuelve. Requisito de un arreglo: consultar a los otros motores
  montados de la misma cuenta (recorrer `mountedEngines`, como el aviso de conflicto resuelto), no solo
  `sameAccountWriter`. En `batchEntity`, `down` y la lápida de `settleIntents` el lector no encontró efecto propio
  del relevo; el mapa de `R9-936`, si se diseña por instancia, tendría el mismo hueco (requisito de su diseño).
  **Sesión 233, después:** S2 la arregla `R9-950` (`72032986`, `forwardTarget`: la fila c); S1, el relevo al revés,
  quedó medida y fijada en verde («HUECO S233-revF», `df8a029d`), con su arreglo para la próxima sesión de sync:
  `R9-951`. El mapa de `R9-936` quedó por motor y la puerta recorre `mountedEngines` (salvo sin sesión: la misma
  S1).
- Sync, `IntentLog.write` (el mismo lector, por lectura): no mira quién escribe la cola; un `rebase`, `forget` o
  `withdraw` del motor viejo pisa la lista de intenciones del nuevo en la clave compartida
  (`src/lib/sync/intents.ts`). Afecta la durabilidad de las intenciones, no los sellos.
- **Resuelto en la 234** (`7adf96bd`, `23b42b6c`, ronda 4 de `R9-939`; era más ancho: también con el reloj en hora la
  lápida quedaba debajo de mi edición). Lo que decía esta entrada:
  Sync, `R9-939` (verificación de la ronda 2; medido y fijado en verde, `98a73dd5`): el borrado anunciado ANTES de
  mi edición, que sube con FUT + 1. La lápida que `settleIntents` reconstruye lleva FUT + 1, empatada con mi
  edición; el camino vivo sellaría FUT + 2 (por `recentAcked`). Pide que la edición se escriba y suba entre el
  anuncio del borrado y su `DELETE`, y que el proceso muera antes de `queueDelete`. P3, la familia de `R9-937`. Si
  se quiere cerrar (el revisor de sync, sin medir): cuando una edición se une a un borrado anunciado, guardar
  `deleteSeen` un paso más arriba. Fila «VISTO S233, el borrado anunciado ANTES de mi edicion …»
  (`__tests__/s231-d2-sondas-sellos.test.ts`).
- **Resuelto en la 234** (`7adf96bd`, ronda 4 de `R9-939`: el borrado sin lectura toma el más nuevo de `deleteSeen` y
  `before`; la puerta de `withdraw` no se da, medido). Lo que decía esta entrada:
  Sync, `R9-939` (Duet D12-F2; por lectura): un anuncio de borrado que no pudo leer la fila hereda el `deleteSeen`
  de un borrado anterior todavía vivo (retirado con `withdraw`, que no limpia `deleted`, o sin `forget`). Con una
  copia adelantada Y en medio (`rebase` mueve `before`, no `deleteSeen`) y el proceso muerto antes de que el segundo
  borrado llegue a la cola, la lápida reconstruida queda por debajo de Y: con la LWW, 8 negadas y el aviso; hoy la
  nube la ignora. Cuatro condiciones. El camino vivo está bien (`queueDelete` toma el máximo con `newestClockOf`).
  Cierre propuesto por D12: que ese anuncio deje `deleteSeen` indefinido, y que `withdraw` deje `deleted = false`
  si no quedan borrados.
- Sync, `R9-936` (verificación de cierre; medido y fijado en verde, `81b2bcb5`): en el milisegundo en que la hora
  real iguala a la lápida adelantada, la poda y la nota de `tombstonesAhead` usan `<=`, y el alta sella ESE reloj,
  no uno por delante; la LWW lo deja pasar (`>=`) y el otro aparato ve un empate. La familia de `R9-937`; una
  ventana de 1 ms. Fila «VISTO S233 — en el milisegundo en que la hora real iguala a la lapida adelantada …»
  (`__tests__/s230-r9-126-revB-sondas.test.ts`).
- Sync, `R9-936` (Duet D12-F3; por lectura): `tombstonesAhead` anota toda lápida adelantada que llega, antes de que
  decida la LWW, y no la olvida cuando el otro aparato recrea el doc con un reloj menor: la próxima edición mía sale
  en T + 1. Sella de más, no pierde. Va por cuenta y no cruza un cambio de cuenta. Opcional: borrar la marca al
  aplicar una copia viva del mismo doc con un reloj menor.
- Pruebas, `R9-936` y `R9-943` (Duet D12-F5; corrido por D12): las filas de `1a0a3af4` en
  `s231-d2-sondas-negacion` y `s231-d2-sondas-sellos`, y las de `0f54a059` en `s230-r9-126-negacion`, calculan el
  sello llamando a `nextUserStamp` directo: prueban la puerta, no que el servicio la use, y pasan con el servicio
  revertido. El cableado lo cubren las suites `sello-*`. Que pasen por el servicio o que su título lo diga.
- Sync, `R9-944` (Duet D11-F6; por lectura): con `firestoreFn()` dentro del `try`, una lectura que nunca salió
  cuenta como gastada; si la negación siguiente ya no tiene lectura, la entrada sigue los 8 reintentos y puede dar
  un aviso que una lectura habría explicado. Es el costo elegido para cortar el bucle caliente, que era peor.
- **Numerado `R9-955` y resuelto en la 234** (`86b2be75`, `1621708a`; medido: con la LWW la nota nueva se borraba sin
  aviso; `addCard` no tiene esa ventana en el camino directo; mientras carga el mazo sí hay una, el residuo de
  `R9-955` en `BUGS.md`; Duet D17-14). Lo que decía esta entrada:
  Sync, la puerta de `R9-936` (el revisor de sync; por lectura): en `[chapter].tsx`, `lectio.tsx` y `addCard` el
  sello se toma antes del `await intend`, así que una lápida adelantada que llegue en esa espera no se ve. Los
  servicios lo toman dentro del turno.
- Interfaz y sync, de Duet D9 (`R9-945`; DISEÑO, para el principal): `maxLength={40}` en el nombre de colección
  corta en silencio un pegado más largo en Android (D9-10; vale para los nombres creados en la hoja, no para los
  que llegan de otro aparato o de un import); juzgar el tope de resaltados dentro de `updateInTurn`, que ya lee la
  fila en el paso del versículo, es tocar la cadena de sync; el aviso bajo el editor de la galería todavía juzga
  contra la copia con la que se abrió (solo el guardado relee); los 11 topes de 120 s de f3 no escalan con
  `F3_REPS`.
- Interfaz (el AVD, 233): el toast nuevo de lectio de Duet D9-1 («La nota de este versículo es demasiado larga para
  añadirle tu oración…») sale CORTADO en el aparato: el toast muestra 6 líneas como máximo
  (`DEFAULT_MESSAGE_LINES` en `src/components/Toast.tsx`). El número de «a cuántos caracteres acortarla» queda al
  final y puede no verse. Acortar el texto o subir las líneas de ese toast. **Medido en la 235** (AVD-A, en español):
  6 líneas; se corta «…y vuel[ve a intentarlo.]»; el número (199 939) sí se ve, en la última línea, y el borde de
  arriba del toast llega a la barra de estado. Una línea más (inglés, fuente grande) empujaría el número fuera
  (deducido). **Resuelto en la 236** (`076abb2d`, el texto más corto; `0cf5dc8f`, 7 s; VISTO entero en 5 líneas en
  español y 4 en inglés; `BUGS.md`, `R9-945`).

## De la sesión 234

- **Numerado `R9-958` en la 235; resuelto en la 238** (`0e6623cb`, §17) (pérdida callada medida: la regla de arriba; Duet D17-8). Sync, `R9-939` (el
  medidor de los VISTOS de borrado; fila «VISTO S234, el primer borrado retirado: …»): el segundo borrado sin
  lectura arma una intención NUEVA (la del primero ya se olvidó al llegar la copia +10 min a la cola: «retirado» no
  es `withdraw`; D17-10) y la copia gana: el borrado se pierde sin aviso. Cerrarlo pide diseño.
- Sync, `R9-939` (el verificador de la ronda 4; medido, fila de `__tests__/s234-verif-borrado-intend.test.ts`): mi
  lápida adelantada ya acusada (FUT + 1), con la intención en disco porque el disco de intenciones falló, se
  reconstruye en FUT + 2 (antes de `7adf96bd`, FUT + 1). Una segunda lápida 1 ms más arriba; sin daño visto.
- **Numerado `R9-957` en la 235; resuelto en la 238** (`0df8351e`, §17) (medido: `__tests__/s235-sonda-vistos.test.ts`, «S235 V1»). Sync, `R9-939` (el
  mismo verificador): `ownClock` no mira `ownStamps`; con un conflicto abierto y el proceso muerto antes de
  `queueDelete`, la lápida reconstruida queda por debajo de mi edición acusada.
- Sync, `R9-939` (el revisor Fable de la 234, sus dos mutantes vivos; por lectura; anotado en la 235, Duet D17-9):
  una edición sellada en el mismo milisegundo del anuncio del borrado no entra en `ownClock` (`> intent.at`) y la
  lápida reconstruida empata con ella (familia `R9-937`). Con `>=` cambia el reloj de una lápida propia duplicada
  (`s214-r9-891`).
- Sync, `R9-939` (el verificador de la ronda 4; diseño): `queueDelete` suma `overOf(queued)` (`newestClockOf`) y el
  arranque no. Con los llamadores de hoy no difiere (toda edición se sella sobre la copia que `over` nombra).
- Sync, `R9-949` (M2, medido): un conflicto «mío / suyo» de ANTES del import sobrevive al restore, y su «mío» ya
  no existe en la tienda (`E2|dos|true` de `__tests__/s234-sonda-m2-lapidas.test.ts`). **Corregido en la 235**
  (medido, V2): la nube queda con el texto del respaldo, no con «la nota más nueva», y la causa no es que la copia
  no se aplique: ver la 235.
- Sync, `R9-949` (M1, medido): el conflicto pendiente tras `stop()` queda en disco (`@sync_unsettled_notes:<uid>`,
  `saveUnsettled`) con su reloj, y ningún piso del restore lo lee. Una tercera fuente posible; sin sesión queda el
  aviso.
- Sync, `R9-949` (Duet D14-3, medido por D14): en su escenario (lápida propia en cola sobre una copia +600, motor
  nuevo, restore), la negación no la explicó ninguna entrega ni lectura puntual y cayó por `R9-33` (pérdida CON
  aviso). D14 no persiguió por qué el oyente no re-entregó la copia (puede ser el piso del cursor tras mi lápida).
- Pruebas, `R9-949` (el verificador): el CONTROL S233 B («el id viejo + 10 min», ×2) cambió solo de reloj (`@600` en
  vez de `@0`): ya no es un control puro. Renombrarlo o separar la aserción de reloj. Y dos piezas con fila solo
  estructural (el freno justo antes de `getDatabase`; `memoryCards` en la lista de la espera); el doble de SQLite
  de `s234-r9-949-pisos` no borra en el `DELETE`.

## De la sesión 235

- Sync, `R9-949` (V2 de la sonda de VISTOS; medido, «S235 V2» en `__tests__/s235-sonda-vistos.test.ts`, 4 filas): un
  conflicto «mío / suyo» de ANTES del import sobrevive al restore. La fila y la nube quedan con el respaldo (no con
  «la nota más nueva», como decía la 234), `importBackup` dice éxito, y el conflicto sigue, retenido bajo el piso
  del cursor, con su `localVersion` viejo. La causa: nadie en el restore lo retira (ni `BackupService` ni
  `queueRestored` tocan `conflicts`, `unsettled` ni `ownStamps`), y el eco de la escritura restaurada se toma por
  eco propio (`R9-160`) y vuelve antes de refrescar el conflicto. La persona ve como «mío» el respaldo y como
  «suyo» la copia que el restore acaba de pisar: «suyo» deshace el restore de esa nota (por elección); «mío» deja W
  aquí y en la nube, y el otro teléfono ve un conflicto «S / W». Sin pérdida callada. CONTROL sin el conflicto:
  ningún conflicto. Arreglo posible: al tomar `queueRestored` un doc con conflicto pendiente, retirarlo como una
  resolución (`dropConflict`, `releaseHeld`, `forgetOwnStamps`); o solo refrescar `localVersion`. Decidido por
  Victor (consultó al asesor): sigue VISTO.
- Respaldo, `R9-949` (Duet D15-6, el residuo; medido por el triaje, «D15-6» en `__tests__/s235-d15-triaje.test.ts`):
  si el mazo EN DISCO ya tiene la tarjeta bajo una clave distinta de su `verseKey` (un import editado a mano
  anterior), `localDeckClocks` indexa por la clave y el piso de esa tarjeta no se encuentra (@0). Pide dos archivos
  editados a mano y el motor sin conocer el doc. Arreglo: indexar `localDeckClocks` también por `card.verseKey`.
  Lo demás de D15-6 es falso: el piso se busca por `verseKey`, que es el id que se encola.
- Respaldo, `R9-949` (Duet D15-2; ya conocido): una copia del otro aparato que llega entre el fin de la espera y el
  freno queda frenada y gana por su reloj, igual que una que llega después del import: es D14-4 («lo que el otro
  edite después gana»); con las reglas de hoy, la pieza (2) de `R9-126`; la LWW lo cierra. Sin arreglo propio.
- Respaldo, `R9-949` (Duet D17-15 y D17-18; por lectura): sin sesión, `awaitServerCaughtUp` da `false` antes de
  mirar la lista de colecciones, así que el import avisa «no se pudo confirmar» aunque no encole nada que la nube
  pueda pisar (un respaldo que solo trae, por ejemplo, el plan de lectura). Con sesión y la lista vacía, no avisa.
  Un aviso de más. Arreglo posible: no esperar ni avisar cuando la lista filtrada está vacía.
- Notas, `R9-953` F2 (el revisor de D16, H3, por lectura; AVD-C, visto en ráfagas): `NoteEditorModal` sigue montado
  entre aperturas y guarda el último alto del overlay; al reabrir, un cuadro de ~0,3 s con el tope anterior (corto,
  o alto y tapando los chips) mientras el teclado sube, y después se ajusta solo. Inocuo: ningún toque cae ahí.
  **Re-medido en la 236, con D18:** sigue (~0,4 s a 767 dp, con el título y la X fuera de la vista; ~0,4-0,8 s a
  952). A Duet D23, de autor (`BUGS.md`, `R9-953`, 236): mejorado, no eliminado (VISTOS 236).
- Notas, el editor del lector (AVD-A y AVD-C; visto): una franja de ~5 px de texto cortado en el borde de abajo de
  la hoja, justo sobre el teclado; y con el aviso del tope a la vista, el borde de arriba del campo queda cortado
  bajo el del cuerpo. Cosmético; anterior al parche de F2. **Re-medido en la 236, con D18**
  (`_scratch/S236-avd-F1-d18/` §2.2): la franja mide 1 px a 767 dp (no 5) y no se ve a 800; DEDUCIDO, texto del
  lector que asoma por la última fila. El borde del campo con el aviso se ve entero al abrir (sin deslizar el
  cuerpo; el aviso de la 235 era el rojo).

## De la sesión 236

Resueltos en la 236 (marcados arriba, en su sesión): el lector que no pintaba lo guardado antes de un rechazo (221),
la prueba del reloj real (222, ya resuelta antes), las pruebas de licencias (227), el toast de lectio (233), lo
re-medido de la hoja de notas (235) y la fuga de `readerNoteSheet` (232). Y este, que vivía en `detail/PENDIENTES-EN-VIVO.md` (194g):

- Lector, letra del sistema a 2,0: la cabecera partía «Siguient / e» (194g, `_scratch/S194g/b2.png`). **Resuelto en
  la 236** (el principal, elegido por el triaje: `111565ab`, «Anterior» y «Siguiente» en una línea con
  `adjustsFontSizeToFit`; `dad00a8d`, el botón con `maxWidth: '100%'` y el texto con `flexShrink: 1`, porque el AVD
  mostró que sin eso la palabra no se achicaba y «Siguiente» pisaba el título ~33 px). VISTO en el AVD
  (`_scratch/S236-avd-chequeo/informe.md` §1; comparación en `cab-comparacion-f2.png`): a 427 y a 360 dp, una línea,
  entera, sin «…» y sin pisar el título (37 px de aire); a letra 1,0, como era. `minimumFontScale={0.75}` no es un
  piso en Android (Duet D20-C, por lectura del nativo; el AVD midió «Siguiente» al 0,60 y «Anterior» al 0,67 a 360
  dp, legibles: ~10-25 % más grandes que a letra 1,0); la prueba ya no lo promete (`c5d1ed1b`; está en
  `s236-lector-pinta-lo-guardado-antes-del-fallo`, el `describe` de la cabecera). Cambio de aspecto: Victor y el
  asesor, sí (237); se queda así.

Nuevos:

- Lector, letra 2,0 (visto en el AVD, `_scratch/S236-avd-F1-d18/informe-F1-d18.md` §2.4): la barra de herramientas
  corta «Aa» en el borde derecho a 427 dp y «Doble» a 360 (DEDUCIDO: se desliza de lado); a 360 dp, las pestañas de
  abajo dicen «Busc…», «Logr…» y «Ajust…». **Las pestañas, resueltas en la 237c** (Duet D29; Victor: tope 1,2 y
  «Badges»; `395c0625`; VISTO en el AVD enteras a 2,0 en 360 y 427 dp, `_scratch/S237c-avd/`). La barra del lector
  sigue.
- Logros (visto en el AVD, tres carriles): el cuadro de un logro («Lector Dedicado», «Primeros Pasos») sale a
  destiempo encima del lector y se come los toques; anuló un intento de medida en release y una captura de la
  cabecera. **Resuelto en la 237c** (Duet D28; Victor: C + D + E; un toast que espera su turno, varios en uno, el
  lector no avisa tapado: `c41129d1` y siguientes, `detail/S230-reglas-lww.md` §14; VISTO en el AVD).
- Inicio a la vista, en release con D19 (`_scratch/S236-release/informe-release.md` §6): bajó de 60 a 45-54 commits
  por segundo y el hilo principal de 12-13 % a 8-9 %, sin explicar (puede ser que el brillo y el pulso arranquen con
  el foco y no desde el montaje, o carga del emulador). En debug con D19, 36-38 commits/s con el `Choreographer` a
  ~52 cuadros/s; DEDUCIDO, el brillo de las `ShimmerCard` (el pulso de la racha va por el
  driver nativo y no hace commits); sin explicar por qué no son ~60/s. No es `R9-959` (Inicio a la vista anima a propósito).
- Inicio con racha 1 o más: `uiautomator` sigue sin volcarlo con D19 (el pulso se ve; D19 solo pausa lo oculto).
  Para las pruebas, una marca barata (un `testID` legible sin esperar el reposo) ayudaría (el carril de release).
- Notas, la hoja del lector al reabrirla (P3; VISTO en el AVD, `_scratch/S236-avd-D23/`): **mejorado por D23**
  (`f9f807a8`, `22c33407`), **no eliminado**. A 767 dp, con el teclado subiendo, el título y la X salen por arriba
  0,13-0,22 s (antes ~0,4), y con el panel de emojis de Gboard 0,21-0,24 s, después se asienta con el título a la
  vista; a 952 dp, el campo alto 0,17-0,27 s (antes 0,39-0,77). Inocuo (nadie toca nada en ese rato). Cerrarlo pide
  otra vía: el cambio de tamaño nativo llega a JS un render tarde.
- Notas, la hoja del lector (Duet D18 y D20-D, por cálculo; D23 lo dejó fijado en una fila de `noteEditorModalShortScreenKeyboard`, sin arreglar): con un overlay de menos de 250 dp el título queda bajo
  una barra de estado de 52, y con menos de ~233 dp «Guardar» sale por abajo; una barra de estado de más de 0,08 ×
  overlay + 36 dp también deja la X debajo (la regla no usa `useSafeAreaInsets`). Irreal en vertical (`app.json`
  fija retrato); antes de D18 era peor.
- Lector (Duet D20, por lectura, sobre `076abb2d`; anteriores a la 236): el `catch` del resaltado no avisa y limpia
  la selección; si la escritura en la base salió bien y falló después la cola de sync, ese versículo queda sin pintar
  aunque está guardado; el comentario de hoy dice «the failed one keeps its paint», que es justo ese caso. La
  limpieza de la selección cambió en `28105c19` (D24-B: solo si sigue siendo la del toque); lo demás, re-mirado por
  Duet D26 sobre `637f461b`: sigue igual.
- Lector, la cabecera a letra 2,0 (Duet D24-C, por cálculo): con `flexShrink`, a 320 dp «Siguiente» queda en
  ~13,6 dp, menos que el tamaño normal (14); desde una escala de ~1,2 a 360 dp, ~16,8. Victor, con el asesor (237):
  se queda así (mejor que el solape de antes; `maxFontSizeMultiplier` sería un paso atrás en accesibilidad).
- Lector, la carga del capítulo contra una escritura en vuelo (el revisor de `28105c19`, R8; P3, anterior a D24;
  CORRIDO en jest, `it.failing` en `__tests__/s236-rev-d24-aplicar-resaltado.test.tsx`): si la lectura del capítulo
  se hizo ANTES de una escritura y su respuesta llega a JS DESPUÉS del pintado (native puede reordenar, `R9-866`),
  `setVerseHighlights(map)` entero despinta el versículo aunque la base lo tiene. Ventana: volver al capítulo justo
  cuando termina una escritura. Arreglo posible (no hecho; toca el efecto de carga): un contador de escrituras del
  capítulo que la carga compare, o leer dentro de los turnos. Victor (237): «Arreglarlo», en la rama de `R9-960`,
  con el contador (sin tocar el servicio). **Resuelto en la 237c** (`0a2be7fe`; el revisor, `b46ab161` y `50af04ac`:
  la carga relee si el contador cambió, con un tope de respaldo de 50; la fila R8 ya no es `it.failing`).
- Lector, dos aplicaciones de varios versículos en orden invertido (el mismo revisor, R2; P3, diseño de la cadena
  del servicio, zona sync): A (verde, 3:1 y 3:2) espera en 3:1; B (amarillo, 3:2) escribe ya; A llega a 3:2 después
  y queda verde. La pantalla no miente (pinta lo guardado), pero «el último toque gana» no se cumple entre
  aplicaciones de varios versículos.
- Lector, la selección por identidad (Duet D25-3, CORRIDO): si durante la espera el lector quita y vuelve a poner los
  mismos versículos, queda un `Set` nuevo con lo mismo y el final no limpia la selección ni la paleta (antes de D24-B
  se limpiaba). Defendible. La guarda de capítulo del final es redundante con la identidad (mutante equivalente);
  queda como defensa. Con la selección vaciada durante la espera, la paleta queda «abierta» sin selección (previo).
- Avisos de tope (Duet D25-4, LEÍDO): `CAP_NOTICE_MS` (7 s) solo lo usa lectio; el aviso de tope de nota del lector
  (`t.notes.tooLong` en `saveNote`) y el de la galería (`highlights.tsx`) siguen con 3 s. Más cortos (~17 palabras);
  son el último recurso (la hoja ya retiene «Guardar» con el aviso fijo). El comentario de `syncedFieldCaps` dice
  «6 s, 4 lines» de los otros avisos (Duet D26-16): mirar en la rama de `R9-960`. (237c: no se tocó; sigue.)
- Celestial (Duet D24-D): redundancias inocuas en `ShimmerEffect` (como D20-E y el revisor de D22).
- Pruebas de Inicio (Duet D21 y su revisor): ninguna de las seis suites, ni antes ni después del arnés compartido,
  ve dos mutantes (`cifras-blancas` en HeroStats; el `useFocusEffect` de Inicio con `[]`). El arnés exporta
  `services()` sin uso, y una cabecera de `homeVerseOfDayFavoriteToggle` quedó en 114 columnas.
- Celestial (Duet D22 y su revisor, por lectura): `ShimmerEffect` no respeta reducir animaciones ni mira el foco (hoy
  nadie lo enciende); `PulsingGlow` y `AnimatedParticles` no se montan en ningún lado y tampoco respetan reducir
  animaciones ni el foco; `AnimatedParticles` usa `#fbbf24` fijo en modo oscuro (fuera del tema). `AudioWaveform` con
  un `Modal` de RN o una hoja encima del reproductor expandido sigue animando mientras suena (a propósito).
- Herramientas (`RECETAS.md`): Metro se cuelga cada ~50 min en una sesión larga; con RN 0.86, compilar desde un
  worktree pide `subst W:` y además la precarga `w-realpath.cjs.txt`; el arnés `relanzar` de la 235 mandaba el
  enlace antes del JS (una medida inválida).

## De la sesión 237c

Resueltos en la 237c (marcados arriba, en la 236): R8 del revisor de `28105c19`, el cuadro de los logros (D28) y las
pestañas a letra 2,0 (D29). Detalle: `detail/S230-reglas-lww.md` §14.

Nuevos:

- Logros, el toast bajo la barra de estado (VISTO en el AVD, `_scratch/S237c-avd/a9-oscuro-f2-toast.png`; anterior a
  la rama): todos los toasts se dibujan con `top: 20` en Android sin los márgenes del sistema (`Toast.tsx:205`); la
  hora y los íconos quedan encima del texto.
- Logros, un aviso de 3 nombres a letra 2,0 (VISTO, 427 dp): termina en «…Estudiante Di…» y parte «desbloquead/os!».
  Es el primer aviso de un perfil limpio. Opción, para Victor: la cuenta, dos nombres y «y N más».
- Logros, E y la pestaña Biblia (VISTO, A5): con el lector retenido al cambiar de pestaña, la pestaña Biblia abre la
  biblioteca, no el lector; el aviso sale solo al volver a abrir el lector (si no se vuelve, no sale; el logro queda
  en la pestaña Logros). Es lo que pide E.
- Logros, el aviso de libro completo (el revisor de D28, LEÍDO; anterior): si el progreso cambia mientras
  `syncBookCompletion` corre, el aviso se cancela y `syncedBooksRef` no lo reintenta: el logro queda sin aviso.
- Logros, la hoja nativa de compartir sobre el lector no cuenta como «tapado» (el revisor de D28, LEÍDO).
- Logros, nits del revisor de D28: un aviso de logro cortado por un toast normal vuelve sin su `waitKey` (los que
  lleguen mientras espera salen aparte); «Ver» y ✕ del toast sin `accessibilityRole` y el ✕ sin etiqueta (anterior).
- Lector, el diálogo del ✕ (el revisor del lector, LEÍDO; anterior): con dos ✕ rápidos sobre un versículo con nota
  puede abrirse un segundo diálogo que nombra notas ya borradas; su «Eliminar» no hace nada. Y el ✕ que pierde su
  diálogo porque el capítulo cambió mientras leía no avisa (cambio de la 237c, aceptado por el revisor).
- Lector, pintar muchos versículos (D25-2, VISTO en el AVD en debug y con el DNS cortado): 49 versículos, 62 s
  (~1,27 s cada uno, en serie); no se traba, el desplazamiento va a ~45 ms por cuadro mientras pinta. Anterior a la
  rama (DEDUCIDO leyendo el diff; sin medir `main`). A repetir en release (`detail/PENDIENTES-EN-VIVO.md`, 237c).
  **Medido en la 237d** (rama contra `main`, en corridas contiguas de la misma sesión): no es de la rama (VISTOS 237d).
- Pruebas del lector (el revisor de D27): las llamadas a `mockRouter` y a los espías de `syncSpy` no se limpian entre
  pruebas en el arnés; hoy ninguna suite las verifica.

## De la sesión 237d

Del lector adversario de Duet (D30, `_scratch/S237c-duet/D30-vuelta/`) y del AVD corto (`_scratch/S237d-avd/`).
Detalle: `detail/S230-reglas-lww.md` §15.

- Lector, la PRIMERA lectura de la carga que falla dejaba la pintura del capítulo anterior (D30-2, CORRIDO; anterior
  a la rama). **Resuelto en la 237d** (`796f9ab8`): sin lectura buena pinta un mapa vacío con lo guardado encima. El
  capítulo queda sin colores hasta volver a entrar (no reintenta; el revisor, nit aceptado).
- Logros, un aviso que entre entre el commit y el efecto que vacía `newAchievements` en `AchievementNotifications`
  podría perderse (D30, LEÍDO; anterior).
- Logros, tocar una tarjeta de la lista abre el detalle y vibra con `success`, también con el logro bloqueado (VISTO en
  el AVD; anterior). Para Victor (§8, 237d): sin vibración es `celebrate={false}` siempre.
- Logros, a letra 2,0 el aviso de 2 logros entra entero pero parte «desbloquead/os!» a media palabra y tapa la
  cabecera (VISTO, `r3-dos-*.png`).
- Logros, «Primer Capítulo» se desbloquea sin aviso (VISTO; es H7, no elegido en la 237c).
- Reproductor, al cerrar las voces con «atrás» quedan lo contraído y lo expandido encimados (VISTO en la rama,
  `r2-voces-3/4.png`). Fue la única corrida con `PAUSA=1` (pausar, expandir y reanudar desde el expandido): las del
  temporizador y la cola no siguieron esa secuencia, así que puede ser de esa secuencia y no de las voces. DEDUCIDO
  anterior: `03f55623` solo suma un contador fuera del árbol; el intento en `main` (`q6-main-voces`) no llegó a abrir
  las voces.
- Lector, pintar 49 versículos (D25-2): en corridas contiguas de la misma sesión (q1-q5), rama `3ae33349` 39,5 y
  46,2 s; `main` 47,2, 47,7 y 45,3 s: la rama no es más lenta. Tampoco es el DNS (rama, DNS normal 52,1 s, cortado
  54,6 s). En la primera sesión (carril del AVD, fases 1 y 2) `main` dio ~33 s tres veces y la rama 52-55 s: esa
  diferencia no se repitió y su causa no se conoce (no es jest: 4a se midió antes de que hubiera agentes); fue A/B,
  sin tercera pata ni repetición de 1 versículo. Un versículo solo, ~0,1 s en las dos. Sigue en release (PENDIENTES
  237d).
- Pruebas: `store()` del arnés del resaltado junta versículos de capítulos distintos por número (D30 y el revisor
  filtraron a mano); el arnés no simula una lectura que espera y rechaza ni un borrado que no cuenta el lector.

## De la sesión 237e

Del revisor de `Toast.tsx` y de los dos carriles del AVD (`_scratch/S237e-avd/`, `_scratch/S237e-avd2/`). Detalle:
`detail/S230-reglas-lww.md` §16.

- Logros, el detalle de un logro BLOQUEADO decía «¡Logro Desbloqueado!» y «Has ganado +N puntos» (VISTO; anterior).
  **Resuelto en la 237e** (`8253f200`, Victor).
- Logros, a letra 2,0 en 360 dp el aviso de varios logros perdía los nombres (VISTO; anterior con 2). **Resuelto en
  la 237e** (`8253f200`, Victor: solo la cuenta desde 1,5). Queda: las palabras partidas a 2,0 (§8, 237e), y a
  letra 1,0 en 360 dp los tríos con nombres más largos que el medido (~90 % de los pares; DEDUCIDO por una sonda de
  jest, §16): en inglés pierden «and N more» (§8, 237e).
- Logros, la tarjeta dice «RARO»/«RARE» y el detalle «ORO»/«GOLD» para el mismo logro (VISTO; anterior). Dos escalas;
  no se sabe si es a propósito (§8, 237e).
- Reproductor, con `PAUSA=1` y un logro con las voces abiertas, la fila contraída («Salmos 24:5 … 5/10») queda dentro
  de un panel blanco del tamaño del expandido (VISTO en la rama, `b-r2voces-pausa-reproductor-recorte.png`; la rama
  no toca el reproductor: anterior). Sin `PAUSA=1`, bien. Es la misma mezcla de estados de VISTOS 237d.
- Ajustes › Metas (un Modal), en claro: no se ven los íconos de la barra de estado (VISTO; DEDUCIDO anterior, sin
  mirar `main`).
- Lector, pintar 49 versículos en RELEASE: de golpe, ~10 s, igual en `main` de antes de la 237c (`6e18cf4c`) y en la
  rama (A/B/A/B/A con video). Con un juego abierto en Windows (2-4 núcleos): puede ser también la variación de 33 a
  55 s de la 237d (hipótesis, sin medir).
- AVD, una vibración sin causa a las 16:57:41 (no se repitió); Metro colgado 6 min mientras compilaban los release.

## De la sesión 238

De la sesión de sync (`R9-957`, `R9-958`). Detalle: `detail/S230-reglas-lww.md` §17. Todo en jest, con el motor
real; nada de esto se vio en un aparato.

- Sync, `R9-957` (MEDIDO; fila «HUECO R9-957 (S238), la tabla de `ownStamps` ilegible al arrancar …»,
  `__tests__/s235-sonda-vistos.test.ts`): si el arranque no puede leer la tabla (`R9-208`), la lápida
  reconstruida sale con la hora del anuncio, como antes del arreglo; y mi edición, entregada de nuevo, cuenta como
  la copia del otro, saca la lápida de la cola y repone la fila: el borrado se deshace aquí sin aviso (los tres
  lados quedan iguales). Pide a la vez un conflicto abierto, una edición acusada después del anuncio, la muerte del
  proceso y una lectura fallida del disco. Anterior.
- Sync, `R9-958` (MEDIDO; fila «HUECO R9-958 (S238), el anuncio con la sesion cerrada …»,
  `__tests__/s234-vistos-borrado.test.ts`): un borrado anunciado SIN sesión y sin poder leer la fila no tiene
  marcas que mirar (`stop()` las vacía): `deleteSeen` queda en `null`, la lápida reconstruida sale con la hora
  del anuncio y la copia adelantada vuelve sin aviso. El camino vivo sin sesión hace lo mismo. Anterior.
- Sync, `R9-958` (MEDIDO por el verificador; filas «HUECO S238-verif R9-958, dos motores …»,
  `__tests__/s233-d11-dos-motores.test.ts`): con dos motores montados (`R9-781`), el anuncio se reenvía al motor
  que escribe la cola (`noteIntent`) y la marca se lee en ese; si la copia la aplicó el otro motor, no la ve:
  `deleteSeen` `null`, y con el proceso muerto el doc vuelve sin aviso (vivo: FUT + 1). Como `R9-956`, va con lo
  que el aparato muestre de los dos árboles. Idea sin probar: que el motor que reenvía sume su propia marca.
- Sync, `R9-958` (MEDIDO por el verificador; filas «HUECO S238-verif: la marca en disco de una copia que nunca se
  aplicó …», `__tests__/s234-vistos-borrado.test.ts`): una marca leída del disco al arrancar puede ser de una
  copia que el proceso anterior no llegó a aplicar (`MARK_FIRST_MS`: la marca se escribe antes); un borrado sin
  lectura anunciado antes de que el oyente la entregue de nuevo sella sobre ella (FUT + 1) y la borra en todos
  lados. El camino vivo ya sellaba igual (`newestClockOf` no mira `marksSeen`).
- Sync, `R9-958` (MEDIDO por el verificador): una copia aplicada mientras el anuncio espera su lectura (que falla)
  cuenta como «estaba en la fila»: vivo y arranque sellan los dos sobre ella. POR LECTURA: un turno entre
  `rebaseIntent` y la escritura de la marca, donde el arranque toma la marca vieja (por debajo del vivo).
- Sync, `R9-957` (MEDIDO por el verificador; fila «R9-957 y el parpadeo de arranque — HUECO S238-verif, con
  parpadeo», `__tests__/s238-verif-r9-957-ownstamps.test.ts`): un `stop()` + `start()` de la misma cuenta
  mientras el attach lee los retenidos, y el primer attach sella sin la tabla de `ownStamps`: la lápida sale con
  la hora del anuncio, bajo mi edición (la divergencia de `R9-957`). La fila depende del orden de los turnos.
  Arreglo posible, sin escribir: que `settleIntents` no selle con la tabla de otra sesión, sino que la espere o
  la lea.
- Sync, `R9-957` (MEDIDO por el verificador; fila «HUECO S238-verif, el set de retenidos ilegible …», el mismo
  archivo): con el set de retenidos ilegible al arrancar, la tabla de `ownStamps` ni se lee ni queda marcada como
  ilegible (`ownUnread`). POR LECTURA: un acuse posterior de otro conflicto la reescribiría desde el mapa vacío
  (el síntoma de `R9-208`).
- Sync, `R9-958` (POR LECTURA): el conflicto abierto con «lo suyo» adelantado y un borrado sin lectura. El camino
  vivo sella sobre los dos lados del conflicto; el arranque, no (tampoco con lectura). Sin cambio.

## De la sesión 239

Nada de la app (la sesión no tocó `src/`). Del lado de las herramientas, en `detail/S230-reglas-lww.md` §18: Node 24
en Windows se cae al salir con `process.exit()` después de un `fetch` (0xC0000409, con el resultado ya impreso;
el script de la auditoría sale con `process.exitCode`). Y un hecho de las reglas: `join('')` convierte números,
`null` y booleanos de `tags` sin negar (medido en el emulador; la app solo escribe strings).

## De la sesión 240

Nada de la app sin número: lo medido va en `R9-240` (`detail/S230-reglas-lww.md` §19). De las herramientas: el
`Pixel_9_Pro_Prueba` traía un RELEASE vc74 (no depurable), no el debug; un proxy TCP que demora cada trozo 60 ms deja
el canal de escucha de Firestore en `fromCache: true` a los ~3 s (las escrituras siguen); y `firebase
emulators:start --only auth --project demo-*` da tokens que el emulador de Firestore acepta bajo OTRO project id.

## De la sesión 241

La sesión de sync de `R9-240` (`detail/S230-reglas-lww.md` §20). Lo que el orden del puente deja sin arreglar y no
lleva número, y lo visto de pasada. Lo numerado es `R9-961`.

- Sync, `R9-240` (b′) (MEDIDO; fila «HUECO (b′) con su productor», `__tests__/SyncEngine.test.ts`): el eco de una
  escritura rechazada llega entre el rechazo y la reversión y gasta `rejectedAwaitingRevert`; una reversión `removed`
  retira entonces mis relojes del doc. Con su productor (un campo sobre el tope, mi copia de antes bajo el piso, sin
  conflicto) nada visible cambia; el daño pide un reloj mío bajo el piso con un conflicto retenido, sin productor
  hoy. Anterior.
- Sync, `R9-240` (d) (MEDIDO; fila «HUECO (d) con su productor»): el `removed` del eco de una escritura mía bajo el
  piso llega tras su ack y retira su sello. Productor: solo una entrada vieja de la cola (editada sin red, el cursor
  avanzado más de 5 min después, el proceso muerto) sobre la copia del otro a menos de 30 s, con las reglas vivas
  (el borrador la niega). La marca del conflicto no se asienta hasta reiniciar; lo visible es igual. Anterior.
- Sync, la familia «una escritura mía bajo el piso» (MEDIDO; `SYNC_MOCK_SNAPSHOT_LAG=3`): `R9-190`, `R9-243`,
  `R9-245` ×2, `R9-248` y `R9-251` caen en el orden del puente (en `R9-245` sin conflicto, el respaldo restaurado
  se pierde de lo local). Sin productor desde la 234 (el restore sella con «ahora»). Si una escritura propia vuelve
  a viajar con su reloj viejo, vuelven en nativo: `RECETAS.md`, «El orden del puente en jest». Anterior.
- Sync, de `R9-126` (MEDIDO; la misma fila de (d), en los dos órdenes): con las reglas vivas una entrada vieja de la
  cola sube sobre la copia del otro con el conflicto recién detectado en pantalla (`isDue` no mira conflictos), y
  tras reiniciar el conflicto ya no está. Con el borrador la LWW la niega. Anterior.
- Sync, el reintento del bulk push (`R9-257`) con piso > 0 (LEÍDO, un agente): solo conoce los relojes de la vista;
  una fila vieja puede pisar una copia más nueva de la nube que esté bajo el piso. Reglas vivas; el borrador la
  niega. Anterior.
- Sync, §19 punto 5 (LEÍDO): `pushing` solo se lee en la rama `removed` de `noteArrived`; un `removed` del otro
  levantado antes de mi `set` y entregado con mi escritura en vuelo no retira al llegar (decide la lectura,
  `R9-238`). Su gemelo entregado DESPUÉS del ack es `R9-961`. Anterior.
- Sync, el comentario de `ownRetired` (`R9-250`: «a take-back retires on arrival only with the table read, so it
  notes nothing») es falso en el orden del puente con (b′) (LEÍDO, un agente): la reversión sin anotación anota en
  `ownRetired` el reloj rechazado. Sin productor con daño. Anterior.
- Sync, el fuzz del revisor (`S241_FUZZ_N=200`, apagado por defecto; MEDIDO, sin investigar): 50 a 60 de cada 200
  casos terminan con local distinto de la nube, sin conflicto y con la cola vacía, IGUAL en los dos órdenes. Puede
  ser del fuzz (rechazos al azar) o un hallazgo: se mira en la próxima sesión de sync, antes de numerar.
- Arnés: `mockSnapshotLine` es una sola fila para todos los listeners (el puente tiene una por listener), y el modo
  `SYNC_MOCK_SNAPSHOT_LAG` vacía la fila en cada `flush()` de la prueba: «caen 9» es un piso, no un techo (el
  revisor; con su fuzz, que sí retiene la fila entre operaciones, 90 de 1600 semillas dan «mío | mío», `R9-961`).
- Sync, iOS (LEÍDO, el revisor): `RNFBFirestoreSerialize.m` serializa `hasPendingWrites` por doc igual que Android;
  el núcleo del SDK de iOS, sin verificar. La app es solo Android.
