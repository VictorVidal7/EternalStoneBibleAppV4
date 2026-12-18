# Pendientes en vivo (método rápido, punto 6)

El archivo único de lo «no medible en jest». Una sesión de emulador cada dos olas; nada de esto bloquea por sí solo,
salvo lo que `detail/LANZAMIENTO.md` lista como compuerta de build (desde la 235, Duet D17-5). Cada línea dice qué
mirar y de qué hallazgo viene. Se tacha con la sesión que lo midió. Nunca el teléfono de Victor.

## De la 188b

- Pegar, el aviso a 2,0 y en español, el paseo de `R9-498` («(2/2)» arriba), «Reabrir», la Mesa y ~~el toast de
  `R9-415` (ya con host desde `f3591bac`)~~ (medido en la 194g con el disco lleno de verdad: el aviso con el editor abierto y la nota a la vista; `detail/S194g-emulador.md` §9). Detalle: `detail/S188-revision-del-diff-s187.md`.

## Esperando algo externo

- ~~`R9-135`: espera la cuenta de Google de prueba~~ (la cuenta existe desde la 192e: el AVD `Pixel_9_Pro_Prueba`;
  observación medida, la entrada sigue abierta).

## De la ola 1 (sesión 190)

- **Toasts (`R9-637`, `R9-454`, `R9-638`):**
  - el toast dentro de cada modal que «daña» (ráfaga de capturas antes del toque), en Android: ~~hoja de ofrenda y
    «Datos»~~ (medido en la 192e), los demás modales sin medir;
  - el host como hijo directo del Modal (en `d991b711` iba dentro de la View de pantalla completa);
  - las tintas nuevas en claro, oscuro y alto contraste;
  - «Copia lista» a 2,0 en español: cuántas líneas ocupa con el tope 6, y cuánto tapa un aviso de 6 líneas arriba;
  - el toast que se monta sobre la barra de estado (`R9-638`): medido en la 192e, SIGUE dentro de los modales (hoja de
    ofrenda, «Datos»; `detail/S192e-emulador.md` §5); un margen para todos los avisos, en la ola que lo tome.
- **Sync (`R9-164`):**
  - si en RNFirebase la primera entrega del servidor (con `includeMetadataChanges`), sumada a la de la caché, nombra
    todo retenido que sigue en la query;
  - si `get()` cae a la caché cuando la red se corta justo después de esa entrega;
  - el hilo nativo único (`R9-177`) con varias lecturas colgadas (`R9-645`).
- **Mesa y búsqueda:**
  - ~~`R9-58`: que el proceso muera de verdad en segundo plano y lo tecleado siga~~ (medido en la 192e);
  - ~~`R9-474`: un toque doble durante la transición nativa~~ (medido en la 192e);
  - ~~`R9-430`: la pestaña de búsqueda que conserva su estado mientras el lector cambia la versión~~ (medido en la 192e;
    `detail/S192e-emulador.md` §3 y §4);
  - ~~`R9-167` y `R9-648`: el orden real entre la relectura del foco, un campo que conserva el foco y un toque al volver
    del banco~~ (medido en la 192e: se sostienen en tres variantes; el blur justo entre la vuelta y la relectura no se
    pudo provocar; `detail/S192e-emulador.md` §3).
- **Estudio (`R9-601`):** el fallo real de `getItem` (disco lleno, proceso muriendo) no se reproduce en jest.

## De la ola 2 (sesión 191)

Lo que la revisión NO cubrió va primero: es condición de publicar. Detalle: `detail/S191-ola2.md`.

- **Dinero (carril 8), antes de publicar nada de este carril:**
  - el orden: desplegar `vercel/gift-code-redeem` ANTES de una app con los plazos de `R9-620` (por la autorización
    durable de la §7, con su comprobación previa); medir el cliente nuevo contra el servidor viejo (el revisor C no llegó);
  - `R9-418`: ~~la hoja de ofrenda en un Pixel 9 Pro con letra normal y GRANDE (que «Restaurar» y «Cerrar» se alcancen)~~
    (medido en la 192e: normal en montos, aviso y éxito; al máximo, solo el estado de montos: lo de pagar alcanzable, la
    lista aplastada, `R9-676`; `detail/S192e-emulador.md` §2); SIN medir: aviso y éxito con la letra al máximo;
  - `R9-576`: ~~dos toques reales en un cuadro~~ (medido en la 192e: un diálogo de Play, en la ruta de error); reabrir
    con la tienda sin responder muestra «Procesando…»: SIN medir;
  - `R9-577`: el listener real con la hoja abierta; que el grant promocional de RevenueCat sea idempotente para un uid;
  - `R9-620`: los plazos en red lenta y el stream por trozos en Chrome;
  - las suites del carril 8, sin mutar por el revisor: mutarlas en la sesión que lo toque.
- **Cruces que los revisores A y B no miraron:** los carriles 3b, 4, 5 y 6 contra los otros, y sus caminos web.
- **Lector (carril 5):** que las hojas suban con el teclado (`minHeight: 450` en pantallas chicas); el atrás nativo
  con teclado llega a `onRequestClose`; el diálogo de descartar o borrar sobre la hoja; la posición del toast en la
  hoja; TalkBack en las muestras y cabeceras (`R9-566`); el segundo cambio de versión con audio (`R9-423`).
- **Familias y Mesa (carril 3b):** la pantalla real bajo el lector mientras cambia la versión (`R9-486`, `R9-521`,
  `R9-525`: ~~sentimientos~~, medido en la 192e; SIN medir: rutas, datos, temas y luz diaria); la voz real (`R9-525`);
  ~~el scroll tras la recarga (`R9-525`); el toque doble real y durante la transición (`R9-482`); el lector cambiando la
  versión con la Mesa debajo (`R9-647`); la ventana de 700 ms (`R9-648`)~~ (medido en la 192e; `detail/S192e-emulador.md` §3 y §4); un blur
  real justo entre la vuelta del banco y la relectura (`R9-648`): no se pudo provocar a mano.
- **Planes y Juntos (carril 4):** ~~`dismissTo` en el aparato (`R9-507`)~~ (medido en la 192e); el parpadeo de entrar y
  volver (`R9-541`); un toque real que no desenfoque (`R9-510`): ~~«Añadir pasaje»~~ (medido en la 192e), SIN medir
  «Crear y empezar»; TalkBack (`R9-542`); el código de 4 partes a mano (`R9-512`).
- **Respaldo (carril 6):** ~~el reset con KJV descargada y elegida, y buscar en KJV (`R9-558`)~~ (medido en la 192e: la
  clave sigue `KJV` y la búsqueda da 24; sin conteo de filas, y el dump del final aún decía «Recargando versículos…»);
  ~~el aviso encima del modal «Datos» y el largo de los textos nuevos; el toast de «No se restauró nada» dentro del
  modal (`R9-557`, `R9-560`)~~ (medido en la 192e, vacío y parcial; `detail/S192e-emulador.md` §3).
- **Cuentas y sync (carril 9):** que AsyncStorage rechace de verdad en el aparato, y no devuelva `null` (`R9-158`,
  `R9-134`); el orden real entre el evento `null` y la promesa de `deleteUser`, y el estado de invitado sin reiniciar
  (`R9-26`); que en RNFirebase la lectura fallida rechace o venza el plazo, sin red (`R9-646`, `R9-645`).
- **Home y el mazo (carril 10):** el velo oscuro de `R9-456` en ocean, forest, sunset, esmeralda, arena y aurora de
  mañana (claro y oscuro), un tema oscuro de noche y alto contraste; la demora del corazón (`R9-437`); el degradado
  diagonal real.
- **Audio y originales (carril 11):** los huecos reales de 50 ms y ~150 ms (`R9-426`); que el avance continuo entre
  capítulos siga funcionando (el mock de voz nunca dispara `onStopped`); la pronunciación; la descarga real del pack
  con la hoja cerrada y reabierta (`R9-435`).

## De la ola 3 (sesión 192)

Lo que la revisión NO cubrió va primero: es condición de publicar. **[Victor]** = con Victor presente (S192e).
Detalle: `detail/S192-ola3.md`; las líneas, en `_scratch/S192-informes.md`.

- **Sin segundo revisor (condición de publicar):** las correcciones 7b (`cd1e3802`, `R9-412`), 12c (`61c0c1bb`,
  `60a2b308`, `193cc919`, `R9-501`, `R9-500`) y 14c (`7222873e`, `b081ab96`, `05171b4e`, `R9-158`, `R9-657`), y las
  pruebas de FIX-B (`52d56289`) y FIX-C (`58ad8415`) del 26b: solo «verla fallar» y la lectura del orquestador.
  Mutarlas en la sesión que lo toque. La corrección de audio 17b sí tuvo revisor (H).
- **Dinero (carriles 17, 26 y 26b), antes de publicar nada de esto:**
  - ~~nada del dinero se publica sin mirar la hoja de ofrenda en el emulador con la cuenta de prueba (`R9-135`)~~
    (medido EN PARTE en la 192e: éxito, error de tienda, cancelación, compra anulada, «Restaurar» sin ofrenda y el premium
    tras un arranque en frío; `detail/S192e-emulador.md` §2); lo que falta está en las líneas de abajo y de la ola 2;
  - el orden real entre la respuesta de `getCustomerInfo` del arranque y un `logIn`, una compra o un restore pedidos
    después, y cuánto dura esa ventana en un aparato (`R9-594`/N1, FIX-B, FIX-C);
  - `R9-593`: el orden entre el `logIn` y el aviso de compra de Play, cuánto tarda un `logIn` real, y que el SDK
    atienda los `logIn` de a uno;
  - `R9-594`: qué devuelve `getCustomerInfo()` sin red, con caché y sin ella;
  - `R9-655`: el SDK real con `restorePurchases` y `purchasePackage` a la vez; la hoja con una respuesta tardía y tras
    el `alreadyOwned` nuevo; N2: que el `getOfferings` real pueda no volver;
  - `R9-585`: que Play entregue una oferta parcial (de memoria, sin medir); que el `productIdentifier` de la
    transacción sea el `product.identifier` del paquete (logcat C15: `ofrenda_1`); qué conserva RevenueCat tras un
    reembolso; si la tienda entrega un id con «:» para un pago único; que el nivel de MX$17 (`ofrenda_1`) se compre (en la
    192e dio «item could not be found» antes de que propagara la invitación de tester; no se volvió a probar);
  - la hoja de DONACIÓN (`DonationSheet.tsx:150`) llama a `restore()`: ahora puede tardar 60 s o dar `error` (revisor H).
  - de la 192e, sin medir: «Restaurar» con una ofrenda ya comprada; cerrar sesión y entrar con otra cuenta con la hoja
    abierta (`R9-666`); el orden real se lee en `shared_prefs/com_revenuecat_purchases_preferences.xml` (los logs del SDK
    no salen en logcat). Para volver a comprar con la cuenta de prueba, reembolsar antes su pedido de `ofrenda_2`.
- **Play Console y Firebase:**
  - ~~**[Victor]** `R9-135`: la cuenta de Google de prueba~~ (la 192e usó una cuenta de Gmail de Victor ya existente);
  - ~~**[Victor]** confirmar en Play Console que nunca se vendió otro id de ofrenda que `ofrenda_1..3` (la lista de
    `R9-585` sale de logs del repo)~~ (medido en la 192e: Pedidos y productos; `detail/S192e-emulador.md` §1);
  - ~~**[Victor]** `R9-419`: los cuatro productos pasan a «Donación» / «Donation», sin monto (5 min)~~ (hecho en la 192e;
    también las ofrendas, a «Ofrenda» / «Offering»; `detail/S192e-emulador.md` §1);
  - **[Victor]** `R9-550`: ~~confirmar en Play Console (Integridad → Firma de apps) que `3A:C2:24:03…` es la huella de
    Play App Signing; recién entonces desplegar a Pages~~ (hecho en la 192e; `detail/S192e-emulador.md` §1); falta `adb shell pm get-app-links`
    en una instalación de Play;
  - **[Victor]** `R9-551`: ~~keystore de debug propio fuera de git, registrar su SHA-1, iniciar sesión en el emulador~~
    (hecho en la 192e; `detail/S192e-emulador.md` §1), y ~~recién entonces borrar `5e8f…` de Firebase: el diálogo quedó abierto, falta su toque~~ (hecho: medido en la 193d, `firebase apps:android:sha:list` sin `5e8f…`, `CONTINUAR.md` §8; tachado en la 194f, sin AVD); `R9-551` sigue abierta por `google-services.json:21` y el cliente OAuth (triaje 194);
  - **[Victor]** `R9-136`: los pasos 2 a 5 del §4 de su borrador, cada uno con su OK; antes, el borrador en el emulador
    de reglas, y qué `sign_in_provider` trae el token justo después de `linkWithCredential`;
  - `R9-4`: que la consola siga sirviendo el mismo ruleset. OJO: un `firebase deploy` sin `--only` ahora publica
    también las reglas.
- **CI (Linux), tras el push; si cae una de éstas, parar y avisar a Victor, sin tocar código:**
  - `R9-63`: la prueba que cambia la zona del proceso (`weeklyRecapDst.test.ts`) corrió solo en Windows;
  - `R9-657`: las dos pruebas de reloj real (80 ms), 5 corridas verdes en Windows;
  - `R9-118`: el CI real sin el step de Codecov;
  - la prueba de citas literales del 21 lee la base con `node:sqlite` dentro de jest;
  - `R9-113`: la prueba de manijas reales se salta fuera de win32; `R9-152` pide correr sin `node:sqlite`.
- **Web:**
  - la web publicada: que el `web.sqlite` servido sea el del manifiesto (revisor K);
  - `R9-412` y `R9-457`: `_layout.web.tsx` no exporta `ErrorBoundary` ni `unstable_settings` (sin fallback de raíz ni
    ruta inicial bajo un enlace en frío; por lectura);
  - `R9-554`: el JSON de licencias (684 KB) entra entero al bundle, nativo y web: cuánto suma a Hermes, al AAB y a la
    web, y el tiempo de abrir la pantalla;
  - `R9-150`: la letra roja en un navegador real, y el cambio de capítulo si el `Slot` reusa la instancia;
  - `R9-533`: tras abrir una comparación guardada, recargar vuelve al pasaje de entrada.
- **Hermes:** ~~`R9-431`: el resaltador usa `matchAll` y `\p{M}`; `hermesc` lo compila, pero nadie lo EJECUTÓ: que la
  búsqueda pinte las filas~~ (medido en la 192e: pinta, 0 errores de regex; sin consulta con tilde; `detail/S192e-emulador.md` §4).
- **Lector, favoritos y subrayados (carril 16):** ~~`R9-562`, el diálogo sobre la barra de selección; `R9-658`, sobre la
  tarjeta de Home y el lector; `R9-563`, el atrás con el teclado abierto y el diálogo sobre la hoja~~ (medido en la
  192e; `detail/S192e-emulador.md` §4); SIN medir: `R9-658` con nota (el diálogo); `R9-564`, que el orden de «Recientes» no cambie: ~~por
  el disco (`updated_at`)~~ (medido en la 192e), sin abrir «Recientes» en pantalla.
- **Widgets, compartir y comparación (carril 12a):** `R9-471`, el toque en el widget (Kotlin); `R9-451`, el widget real
  junto a la vista previa en español y en inglés; `R9-416`, un disco lleno de verdad (y el aviso detrás de los modales).
- **Robustez y enlaces (carriles 7 y 7b):** `R9-412`, el fallback con el dato de `R9-411` y un provider de la raíz que
  lanza en release; que el reporte llegue a Crashlytics como NO fatal; reintentar desde la raíz remonta los 19
  providers, y en qué idioma sale el fallback; `R9-457`, ~~el arranque en frío desde un enlace con el onboarding
  completo y sin completar~~ (medido en la 192e: abre su pantalla a los ~20 s en debug, el atrás vuelve a Home sin
  cerrar la app; sin completar, el onboarding; `detail/S192e-emulador.md` §4); SIN medir de `R9-457`: las pantallas COMPARTIDAS y su
  flecha, desde WhatsApp, y el costo de montar Home debajo; `R9-436` con KJV o WEB (la 192e: no medible sin el pack de
  originales); ~~`R9-558` con la clave de un pack borrado~~ (medido en la 192e: (a) se sostiene; (b) la Mesa sin texto,
  abierto en la entrada); `R9-440` en modo avión con un cambio en cola; `R9-542` con TalkBack.
- **Búsqueda (carril 18):** ~~`R9-429`, el panel vuelve tras el debounce real; `R9-428`, «fe» con RVR1960; `R9-431`, el
  resaltado mientras se edita~~ (medido en la 192e; `R9-431` sin una consulta con tilde: adb no la escribe; `detail/S192e-emulador.md` §4);
  `R9-568`, «exodo» con el teclado del teléfono en las tres pantallas: ~~Biblia y Memoria~~ (medido en la 192e); SIN
  medir: `SermonVersePickerSheet` (pide una nota de sermón existente).
- **Orar la Escritura e insignias (carriles 12b y 12c):** ~~`R9-501`, el enlace profundo `eternalbible://features/prayer`
  con «Orar la Escritura» abierta~~ (medido en la 192e: se apila, nada se guarda solo, el segundo guardado actualiza;
  `detail/S192e-emulador.md` §4); SIN medir: la edición a mano en el diario entre dos guardados; ~~`R9-500`, el atrás del sistema en la
  intro con texto escrito y el diálogo sobre el Modal~~ (medido en la 192e: se sostiene; «Seguir aquí» cortado,
  `R9-675`); `R9-455`, los chips de rareza en los 5 temas.
- **Contenido bíblico (carril 21):** ~~`R9-505`, la notificación (el cuerpo en español pasó de 76 a 90 caracteres)~~ (medido en la 194g, en español: entera al desplegar; `detail/S194g-emulador.md` §11, `_scratch/S194g/c1-notif-top.png`; en inglés, sin medir);
  `R9-504`, el Salmo 51 en su sección nueva; `R9-490`, la escena 1 en pantalla y en voz alta; `R9-527`, `R9-523`,
  `R9-539` y `R9-540`, las tarjetas, y el `context` más corto de 1 Reyes en el estudio compartido y en la Mesa.
- **Audio (carriles 17 y 17b):** `R9-656`, la lectura real de SQLite con un cambio de versión y con «Escuchar desde
  aquí» del mismo capítulo; `R9-654`, el segundo plano real en el hueco; el reproductor flotante y
  `AudioQueueSheet.tsx:266` en esa ventana.
- **Respaldo a la cuenta (carril 14, `R9-126` B):** dos teléfonos reales (restaurar en A, verlo en B); tras restaurar
  con cuenta, las notas muestran la fecha de hoy; costo: cada otro aparato lee todas las filas restauradas.
- **Identidad y sync (carriles 14b y 14c):** `R9-158`, un AsyncStorage que rechace de verdad, y uno que rechace una
  clave y acepte la otra; el texto nuevo del diálogo en los dos idiomas; `R9-657`, el ejecutor único de RNFirebase con
  red lenta y el plazo de 60 s.
- **Datos locales (carril 20):** `R9-639`, si RNFirebase sin red y en instalación nueva da `fromCache: true` o lanza;
  `R9-63`, «Mi semana» a las 23:30 del día del cambio de hora; `R9-638` sigue como en la ola 1.
- **Tema, respaldo y planes (carril 15):** ~~`R9-410`, el arranque con un `@app_color_theme` malo en disco; `R9-411`,
  Home y `plan/[id]` con la entrada mala en disco~~ (medido en la 192e: se sostienen; a `R9-411` le falta el dump de la
  semilla buena antes de medir; `detail/S192e-emulador.md` §3).
- **Conflictos, línea de tiempo y ánimo (carril 23):** `R9-547`, el cambio de cuenta real; `R9-522`, con un blob viejo
  el récord sale tras la próxima devoción; `R9-532`, quien tiene el registro podado a 84 días ve semanas vacías.
- **Licencias (carril 24):** claro, oscuro y alto contraste; desplazar 713 filas; el teclado sobre la búsqueda; el
  atrás físico.
- **Sync y PDF (carril 25):** `R9-615`, la factura real de lecturas en un aparato nuevo con historial viejo; `R9-450`,
  el PDF de `expo-print` en el aparato, con la interfaz en inglés.
- **Packs (carril 19):** `R9-110`, el bloqueo por rango de bytes (EBUSY); `R9-113`, manijas de otro proceso. En el
  `Desktop/web-packs` real falta `rvr1960.sqlite`: una corrida limpia lo repone.
- `R9-477`: el pack de originales reconstruido NO se republicó (va aparte, con la autorización durable).

## De la ola 4 (sesión 193)

Lo primero es compuerta. Detalle: `detail/S193-ola4.md`; las líneas, en `_scratch/S193-informes.md`. Todo lo de abajo
está en `main` desde el 2026-11-29 (`85f038f6`, CI verde) y el handler del canje, desplegado
(`dpl_9S5ECqacMVq296fqR4bFbfDxEVc5`; comprobado con la sonda, 7 de 7, y un humo 400, NO con un canje real). Nada se
midió en aparato. La sesión que lo mide: `_scratch/S194e-PROMPT.md`.

- **COMPUERTA antes de publicar cualquier build (carril 2b, `R9-126` pieza 1 y `R9-198`; mergeado en la 193d):** toda subida
  de una colección con adapter depende ahora del evento `fromCache: false` del listener (`includeMetadataChanges`).
  Ese evento nunca se midió en el SDK nativo. Si no llega, nada de esa colección sube en toda la sesión.
  - ~~Paso: en línea, con la cuenta ya sincronizada y sin cambios en el otro aparato, editar una nota y verla en la nube
    en segundos (Ajustes dice «Sincronizado»). Repetir arrancando sin red y volviendo.~~ (medido en la 194e: PASA;
    `detail/S194e-emulador.md` §1, `_scratch/S194e/compuerta-*.png` y `sinred-*.png`, Firestore leído)
  - ~~Palanca si no llega: quitar la línea de `awaitsServer` en `isDue` de `src/lib/sync/SyncEngine.ts` (`:1988` en
    `e4f4cdb7`). Vuelve al comportamiento anterior.~~ (no hizo falta: la compuerta pasó en la 194e,
    `detail/S194e-emulador.md` §1; tachado en la 194f)
- **Sin segundo revisor (condición de publicar):** las correcciones 6b (`877cb736`, `e36c2c9d`, `d37adf74` y sus tres
  pruebas), 7b (`5b68e420`, `ebd81bc0`) y 8b (`7550b4e7`): solo «verla fallar» y la mutación de su autor.
- **`R9-686` (X4):** el orden nativo de `getAppUserID()` frente a `restorePurchases()`. El arreglo de D2 supone que el
  SDK lee el id al preguntar (por lectura, `RNPurchasesModule.java:268-270`). Revisarlo en cada subida de
  `react-native-purchases`.
- ~~**`R9-690` (N-1):** el relleno de versiones de notas en un teléfono con muchas notas sin versión: cuánto suma al
  arranque (medido solo en `node:sqlite`).~~ (medido en la 194g: unos 5,7 s en CADA arranque en frío con 2000 notas sin
  coincidencia; `detail/S194g-emulador.md` §4, `_scratch/S194g/sembrado-*.txt`)
- **CI (Linux), tras el push:** `R9-63` y `R9-172`, `dailyIndexDst.test.ts` cambia la zona del proceso por `vm` (solo
  Windows); las suites del canje que simulan `firebase-admin` (`RedeemCodeSheetEndToEnd.test.tsx`,
  `giftCodeRedeemClientContract.test.ts`).
- **Identidad (carril 1):** `R9-664`, un AsyncStorage real que rechace una clave y acepte otra; ~~`R9-268`, que
  `GoogleSignin.signIn()` traiga `user.id` en el teléfono; el dueño cierra sesión y vuelve a entrar: ningún diálogo~~
  (medido en la 194e: `_scratch/S194e/cuenta-9-reentrada.png`, RKStorage);
  el aviso nuevo y el texto largo del dueño desconocido, en español y en inglés.
- **Respaldo y sync (carril 2):** `R9-668`, un proceso que muere entre el commit de SQLite y AsyncStorage, y una
  restauración grande en un teléfono; `R9-669`, la transacción real con el listener nativo en otro hilo; `R9-663`,
  dos teléfonos escribiendo el mismo doc a segundos, con un tercero en sesión.
- **Sync (carril 2b):** el orden real entre la primera entrega del servidor y un `set`; ~~arrancar sin red y
  volver~~ (medido en la 194e); cuánto tarda la primera subida con una colección grande; dos teléfonos: editar sin red en A, después en B,
  abrir A (debe quedar lo de B en los dos).
- **Sync (carril 2c):** `R9-668`, un push tomado cuya promesa no vuelve (`R9-104`): la entrada repuesta
  sube otra vez en la sesión siguiente.
- **Pantallas (carril 4):** `R9-661`, el diálogo sobre el reproductor flotante y el atrás de Android; `R9-662`, la
  navegación en el teléfono; `R9-672`, que el orden de «Recientes» no cambie.
- **Notas (carril 5):** `R9-56`, el `ALTER TABLE` sobre un `bible.db` con notas reales y sobre la web (wa-sqlite); ~~la
  línea «📝 Notes: version filled for N…» en logcat~~ (medido en la 194g, §4); el merge real de Firestore con el trío, con un aparato viejo; la
  imagen para compartir de verdad; «Juan 3:16-18» junto a los dos botones en un teléfono angosto; restaurar un
  respaldo viejo de verdad; lectio entre un cambio de versión y la recarga del versículo.
- **Planes y Juntos (carriles 6 y 6b):** `R9-146`, la muerte real del proceso entre dos `setItem`; `R9-653` y
  `R9-652`, los diálogos y la tarjeta de dos botones a letra máxima y con TalkBack, y el atrás como «Cancelar»;
  `R9-652`, abrir una invitación real con días marcados.
- **Robustez y la Mesa (carriles 7 y 7b):** `R9-412`, el bundle web real con un provider de la raíz que lanza, e «Ir a
  Ajustes» con un dato que tumba Home (y el atrás desde Ajustes); `R9-558`, la Mesa con la clave de un pack ausente,
  en frío y en caliente; 7-1, el paso del rango con una base lenta; 7-3, un cambio de cuenta real con la Mesa montada,
  y una compra o revocación con la Mesa abierta; `R9-63`, el widget y la notificación diaria con cambio de hora.
- **Contenido (carriles 8 y 8b):** las tarjetas «Sobre este libro» de Números, Malaquías, 2 Timoteo y Judas (Judas
  `christ` pasa de 104 a 196 caracteres); la etiqueta de Dan–Beerseba sin comillas en Datos y ~~en el dato del día~~ (medido en la 194g: «Hoy · De Dan a Beerseba» el 2026-12-05, §11);
  `R9-489`, la caja en pantalla (la columna del número, cinco versículos, letra grande, tema oscuro) y «Abrir en la
  Biblia» del samaritano, que abre en Lucas 10:25; `R9-450`, el PDF real con la interfaz en inglés.
- **Carril 9:** `R9-674`, la repro de la 192e tras el merge con el carril 7; ~~`R9-675`, primero «Seguir
  aquí» a 1,0, después «Importar y reemplazar»~~, «Cambiar a 365 días», ~~«Seguir editando», «Eliminar cuenta» (y en
  inglés), a 1,0 y al máximo~~ (medido en la 194g: PASA y `R9-675` se cierra; «Cambiar a 365 días», sin medir; `detail/S194g-emulador.md` §5);
  ~~`R9-676`, a 2,0 «MX$119.00» en una línea y cuánto asoma la lista~~ (medido en la 194g: una línea, 182 dp), «Procesando…» con el
  «Cerrar», ~~y pantallas más cortas que 952 dp~~ (medido en la 194g: a unos 800 dp y 2,0 asoma 46 dp; §5).
- **Dinero (carriles 3, 10, 11, 12 y 13):**
  - `R9-666`, el orden real entre la respuesta de un restore o de `getCustomerInfo` y un `logIn` pedido después; si
    el listener del SDK real repone lo que se descarta;
  - `R9-667`, cuánto tarda `isAnonymous()` en un aparato, y si Firebase manda un evento de auth por el enlace;
  - `R9-670`, ~~el «Cerrar» con la pantalla de pago de Play encima~~ (medido EN PARTE en la 194f: con Play encima no
    sale, porque los temporizadores de JS se pausan; sale ~1,5 s justo después de «Payment successful» y llega
    «Gracias»; cancelar Play devuelve los montos; tocar «Cerrar» en esa ventana, sin medir; `detail/S194f-emulador.md`
    §1, `_scratch/S194f/r135b-4-tira.png`); el toast con la hoja cerrada y otro modal abierto;
    que un `purchasePackage` real llegue a colgarse (194g: matar Play da `StoreProblemError` y vuelven los montos, no se provoca; `detail/S194g-emulador.md` §7); a qué cliente va el recibo de una compra tardía (`R9-679`);
  - `R9-651`, el endpoint desplegado; qué handler corre hoy en producción; la transacción real de Firestore y
    RevenueCat; el plazo de 8 s contra el límite real de la función; en vivo: ~~canjear, `list` dice `DELIVERED`~~ (medido en la 194e),
    ~~revocar, reintentar («ya fue canjeado» y sin premium)~~ (revocado en el panel el 2026-11-30; medido en la 194f:
    «Este código ya fue canjeado antes.», sin extras y sin segundo otorgamiento en el panel; `detail/S194f-emulador.md`
    §1, `_scratch/S194f/canje-3-r2.png`); ~~cuántos códigos viejos quedan «delivery unknown»~~ (2; medido en la 194e); ~~el script
    contra Firestore real~~ (medido en la 194e);
  - `R9-651` (cliente): qué contesta el `logIn` real para un entitlement promocional; dónde se dibuja «Ya tienes
    premium activo…» con la hoja cerrándose; ~~canjear en modo avión, volver y tocar «Canjear» otra vez~~ (medido en la
    194f: toast rojo, el código queda, sigue `available`, nada automático al volver la red; con red canjea en 3-6 s y
    queda `DELIVERED`; `detail/S194f-emulador.md` §1, `_scratch/S194f/avion-r1.png` y `canje-red-r2.png`);
  - D2 y D7: ~~si Play vuelve a cobrar algo ya comprado~~ (medido en la 194f, ver `R9-707` abajo: el mismo nivel, Play
    lo rechaza; otro nivel, abre el pago); ~~qué hace `logIn` con lo restaurado bajo un `$RCAnonymousID`
    (`R9-135`)~~ (medido en la 194f con una compra hecha bajo un `$RCAnonymousID` nuevo: el `logIn` a un uid que
    RevenueCat ya conocía NO la une, resultado N; «Restaurar» la devuelve; `detail/S194f-emulador.md` §1); en qué
    orden llegan dos respuestas del mismo cliente (`R9-684`); qué contesta el restore real para un
    entitlement que viene de un código.
  - **X1 y su residuo (carril 13, `R9-707`; aceptado por Victor el 2026-11-29):** el caso entero en aparato (arranque en
    frío, SDK en `$RCAnonymousID`, restore lento y el primer `logIn`); qué contesta el `restorePurchases` real pedido
    como la cuenta para una compra hecha como anónimo (`R9-135`); si el SDK contesta por separado dos
    `restorePurchases` seguidos; y, con la segunda consulta fallando, ~~si Play cobra de nuevo o rechaza~~ (medido en
    la 194f sin la carrera, con el interruptor de desarrollo: el mismo nivel, Play «You already own this item.» y la
    hoja restaura sola; otro nivel, Play abre el pago, no confirmado; la segunda consulta fallando no se fuerza sin
    código; `detail/S194f-emulador.md` §1, `_scratch/S194f/r707-3-otro-nivel.png`).
- **Sync (carril 2d, `R9-705` y `R9-706`):** con la compuerta de arriba, mirar que una nota editada sube aunque la
  limpieza de `reviewEvents` tarde; salir y entrar con otra cuenta en el mismo proceso: Ajustes no muestra un error de
  la anterior; si RNFirebase entrega un error DENTRO de `onSnapshot` o lo lanza; un AsyncStorage lento al arrancar.

- **Medido en la 194e** (2026-11-30, `detail/S194e-emulador.md`): la compuerta (PASA), las cuatro colecciones, `R9-268`,
  el canje real en parte (`R9-651`) y la observación de `R9-135`; nuevo: `R9-711`. Lo demás de esta lista sigue sin
  medir (la 194f).

- **Medido en la 194f** (2026-12-01, `detail/S194f-emulador.md`): el dinero, en parte: `R9-651` (el reintento tras
  revocar y el modo avión: pasan), `R9-135` (resultado N: la compra como anónimo no se une al `logIn` a un uid ya
  conocido; «Restaurar» la devuelve), la pregunta en vivo de `R9-707` y el «Cerrar» de `R9-670` en parte; la palanca
  de la compuerta, tachada (no hizo falta). Nuevo: `R9-764` (el crash nativo al arrancar; abajo, «De la 194f»). Lo
  demás de esta lista sigue sin medir (la 194g).

## Del triaje de los P3 (sesión 194)

El triaje mandó 26 P3 al emulador; qué se mide de cada uno está en `detail/S194-triaje-p3.md` §6 (sync e identidad,
14; dinero, 7; pantallas y lo demás, 5). Los que ya estaban arriba (`R9-705`, `R9-706`, `R9-707`, `R9-686`, `R9-679`,
`R9-680`, `R9-684`, `R9-690`, `R9-675`, `R9-676`, `R9-550`) no se repiten. Nuevos en esta lista: `R9-177`, `R9-205`,
`R9-211`, `R9-213`, `R9-240` (con `R9-201`), `R9-284`, `R9-520`, `R9-595`, `R9-596`, `R9-597`, `R9-598`, `R9-619`,
`R9-633`, `R9-695` (medido en la 194g: no se cuelga; error de tienda y vuelven los montos; `detail/S194g-emulador.md` §7) y `R9-709`. Varios dicen «si no aparece, aceptar»: la marca la pone la sesión que lo mida.

## De la ola 5 (sesión 195)

Detalle: `detail/S195-ola5.md`; las líneas, en «No medible en jest» de cada carril de `_scratch/S195-informes.md`. Todo
está en `main` (`7ca1873f`, desde el 2026-11-30). Nada se midió en aparato. Cada línea: qué hacer → qué
mirar → qué se espera.

- **Lector (C2):**
  - `R9-42`: narrar un capítulo → la bocina del versículo narrado → 1 px entre la bocina y el borde de la tarjeta.
  - `R9-621`: con el sistema claro, abrir el lector con un tema de lectura claro, y Papel con el sistema oscuro →
    la hora y los íconos → oscuros sobre el fondo claro. En Papel, entrar al lector y cambiar de capítulo → la vista de
    carga (`581598fd`) → sin parpadeo oscuro → blanco → oscuro.
  - `R9-417`: un build release en Hermes con un rechazo sin manejar → `logger.error` y Crashlytics → un non-fatal con
    el stack original; un rechazo raro no tumba la app.
  - `R9-691`: compartir la imagen de una nota de 16-18 y de 16,18 → la referencia dibujada → «Juan 3:16-18» y «Juan
    3:16,18».
- **Inicio (CR):** `R9-621`: con el sistema claro, Inicio, cambiar de pestaña y volver, ir al lector y volver → la
  barra de estado → íconos oscuros en Inicio; blanco en las pestañas de cabecera oscura. `R9-438`: leer un capítulo a la
  mitad y volver a Inicio → «Continuar leyendo» → el % de ahora.
- **Tema (C6):** `R9-644`: Océano claro → botones, avisos info y las pantallas con degradado `[primary, primaryDark]`
  (estudio, Inicio, colecciones) → el azul más oscuro se lee; los degradados quedan de un tono (para Victor, `CONTINUAR.md`
  §8). `R9-642`: guardar un estilo de compartir con el disco lleno, y un compartir que falla, desde un modal → el aviso →
  encima del modal nativo.
- **Oración y audio (C7):** `R9-499`: escribir una petición y tocar atrás dos veces (el primero cierra el teclado) →
  el diálogo → «¿Descartar lo escrito?» sobre la hoja; con la hoja limpia, cierra. `R9-634`: «Fin del libro» en la
  luna → la pastilla → resaltada sin «0m», distinta de apagada. `R9-635`: «Escuchar» un día de plan de varios
  capítulos → la opción del temporizador → «Fin de la lista», y que quepa en una pantalla chica; armar «Fin del libro»
  en un capítulo y después cargar una lista → «terminar la lista» (el deep link `plan/<id>` sigue fallando, S181:
  entrar desde Inicio).
- **Favoritos y colecciones (C5):** `R9-464`: Favoritos abierta 20 s → logcat → una sola «Favorites loaded» por foco.
  `R9-466`: doble toque real en el corazón del reproductor y en la barra del lector → la base → una fila. `R9-519`: dos
  chips seguidos rápido en «Agregar a colección», cerrar y abrir → los dos siguen; una escritura que falla → el aviso
  encima de la hoja. `R9-696`: una colección «.» y otra «..» → abrirlas desde Colecciones → abren.
- **Notas (CN1):** `R9-712`: una nota con hueco en un teléfono angosto → la fila «Juan 3:16,18» → entera; la imagen de
  compartir real.
- **Conflictos (C4):** `R9-469`: «Combinar» con el teclado del teléfono, una colección por línea; el CHECK de puntaje
  en SQLite real y la escritura en Firestore. `R9-545`: una cita larga en la cabecera de la tarjeta y en el modal, en
  pantalla chica → una línea, recortada. El trío viejo real en Firestore (cliente anterior a la S193) → la tarjeta no
  dice un rango ajeno.
- **Planes propios (C3):** `R9-697` y `R9-698`: con el disco del AVD lleno, guardar, importar y borrar un plan → el
  aviso de error y que nada se dé por hecho; con una lista ilegible, el rescate con el disco lleno falla y guardar queda
  bloqueado (`R9-725`). AsyncStorage real: el crudo apartado vuelve byte a byte con caracteres no ASCII. Un enlace en
  frío con la lectura lenta → «Importar» tarda lo que tarda la lectura.
- **La Mesa (C1 a C1e):** `R9-713`: el selector de rango con el teclado abierto, y seguir tecleando → lo tecleado queda
  en pantalla y en disco. `R9-702`: iniciar sesión conservando lo local con la Mesa debajo de Ajustes, y volver → las
  notas y la autoevaluación de la cuenta; la sesión que muere sola (la cuenta borrada o deshabilitada desde otro
  aparato) → la Mesa se recarga; el spinner de la recarga a la vista. El hueco real de una tarea entre una lectura y
  el render (`R9-168`, el punto 3 de C1d): no se provoca a mano. `R9-640`: el toast de cuatro líneas con letra grande →
  entra entero. `R9-43`: Mesa premium, «Comparar versiones» con dos versiones instaladas → la ayuda, los chips y el
  número de versículo separados; la fila de temas sin cambio.
- **El mazo y el lector web (C8):** `R9-659`: un aparato con un par heredado de una app vieja → quitar la carta → la
  nube recibe los dos `queueDelete`. `R9-173`: Chromium con el texto cargado y el pack en 404 o sin red → abre el lector
  con el aviso en la consola; cortar la red a mitad de `insertVerses` (o matar el proceso) y arrancar sin red → la
  pantalla de error; un corte de luz real a mitad de la importación (localStorage se guarda con demora) → no debe
  quedar texto a medias con la bandera arriba.
- **Sync e identidad (C9):** `R9-156` (ítem 7): Ana con un push en vuelo sin red, cierra sesión, entra Beto, cierra,
  vuelve Ana, red → el SDK nativo resuelve el `set()` aparcado. `R9-704`: qué llega primero en un aparato, el evento de
  auth o la promesa de `signInWithCredential`.
- **Ajustes (C10):** `R9-439`: «English» y enseguida «Español» en Ajustes → los avisos agendados → una sola ventana, en
  español.
- **Niños (C11):**
  - `R9-677`: las 11 escenas, en español y en inglés → el texto → la cita literal; el TTS leyendo «CRISTO»
    (mayúsculas) y «…».
  - `R9-503` y `R9-678`: con el pack RV1909 real → `jonah-3` → el pez bajo «Jonás 2:1»; `jonah-4` → la oración bajo
    «Jonás 2:2-3; 3:1-2». Con RVR1960 y WEB → `jonah-4` → «2:1-2; 3:1-2».

## De la ola 5b (sesión 196)

Detalle: `detail/S196-ola5b.md`; las líneas, en «No medible en jest» de cada carril (`_scratch/S196-sondas/d*-parcial.md`).
Nada se midió en aparato. Cada línea: qué hacer → qué mirar → qué se espera.

- **Océano claro (D2, `R9-644`):** tema Océano en claro → las cabeceras de estudio, Inicio y colecciones → un degradado
  de dos tonos (sky-700 a sky-800), sin bandas, con el texto blanco legible en los dos extremos.
- **La barra de estado (D5, `R9-715`):** con el sistema claro y con el oscuro, entrar a Insignias (desde Logros),
  Comparar versiones (desde Inicio y el lector), Widgets (Ajustes → Funcionalidades), Logros, el devocional, el
  constructor de planes, «Juntos», el púlpito (con y sin «Fondo oscuro», y el teaser sin premium), y las cargas y
  enlaces inválidos de plan, devocional compartido, estudio compartido y el viaje → la hora y los íconos → oscuros
  sobre fondo claro, claros sobre fondo oscuro y sobre el escenario del púlpito; al volver a una cabecera de degradado,
  claros. Mirar si parpadea al pasar de la carga del envoltorio a Insignias o Comparar.
- **El lector web sin red (D1, `R9-724` b):** en Chromium, cerrar la pestaña a mitad de la importación de WEB; volver
  sin red con la interfaz en español → el lector abre con RVR1960; el selector y Comparar versiones NO muestran WEB;
  con red, el arranque siguiente la reimporta y vuelve a aparecer. Con WEB elegida (o la interfaz en inglés), mismo
  corte → la pantalla de error. «Reintentar» en la pantalla de error con
  WEB en 404 y la interfaz en español → abre con RVR1960 y WEB no se ofrece.
- **Niños (D3, `R9-726`):** el quiz de David y Goliat en inglés → la respuesta correcta → «In the name of the LORD of
  Armies», y el TTS la lee bien.
- **Oración (D4, `R9-499`):** editar una petición, cambiar solo el tipo, atrás de Android con el teclado abierto → la
  pregunta «¿Descartar lo escrito?».

## De la ola 6 (sesión 197)

Detalle: `detail/S197-ola6.md`; las líneas, en «No medible en jest» de cada carril (`_scratch/S197-sondas/d*-parcial.md`)
y en «No mirado» de los revisores (`rev*-parcial.md`). Todo está en `fix/s197-ola6` (HEAD del código `fdd4685a`) y de ahí en `main` con el OK de Victor. No entraron (sus ramas, en `detail/S197-ola6.md` §3): L1, L2/L2x, S2x, S5, S6, Jx/Jx2, M720, N6, F1, K2. Nada se midió
en aparato. Cada línea: qué hacer → qué mirar → qué se espera. Primero lo que pierde datos.

- **Pierde datos:**
  - ~~**La Mesa (H y L5, `R9-719`; Hx, el vecino de `R9-721`):** teclear en un pasaje, ir al banco (o a Historial) y
    volver; después mover el pasaje con la Mesa abierta y seguir tecleando → los campos y el disco → en el regreso real
    se ve lo del banco Y lo tecleado; al mover, lo tecleado queda (el orden real de los dos efectos de foco: en jest con
    expo-router corre primero el de foco). Abrir un rango vacío, elegir «narrativa» y teclear apenas abre → al
    aterrizar la carga, la plantilla elegida y lo tecleado siguen a la vista (la carga lenta no se provoca a mano; si se
    ve, mirar también el disco).~~ (medido EN PARTE en la 194g: el banco, Historial, mover sin guardado pendiente y
    «narrativa», todo bien; `detail/S194g-emulador.md` §3, `_scratch/S194g/r719-*.png`, `mesa-narrativa.png`); SIN medir:
    mover el pasaje CON un guardado pendiente (la ventana de `R9-719`, 700 ms), que no se acierta a mano.
  - ~~**Nota con el libro «Juan» (E, `R9-714`):** importar un respaldo editado a mano con una nota en «Juan 3:16» (libro
    en español) → el lector en Juan 3:16 → la nota se ve, y se puede editar sin error.~~ (medido en la 194g: PASA; `detail/S194g-emulador.md` §8)
  - **Marcas de procedencia (J, `R9-663` y `R9-689`):** dos aparatos con la misma cuenta; A edita, B la recibe; forzar
    el cierre de B y reabrirlo; A vuelve a editar → B → sin tarjeta de conflicto (las marcas sobrevivieron al reinicio en
    el AsyncStorage nativo). Control: B edita sin red entre las dos y reabre → SÍ hay conflicto.
  - **El mazo con el disco lleno (S1, `R9-596`):** con el disco del AVD lleno, recibir una tarjeta nueva y un borrado
    desde otro aparato → el mazo y, tras liberar espacio y reabrir, el disco → la tarjeta no se pierde (el motor la
    vuelve a entregar); un pull grande del mazo no se nota lento.
  - **Dueño del almacén y salto del push inicial (K, Kx y S3, `R9-692`; S4, `R9-597`):** un AsyncStorage que rechace
    justo las dos claves del dueño (o solo la escritura del flag) → no se provoca en el aparato sin inyección; si algún
    día se puede: con el `setItem` rechazado, ver si `removeItem` entra (S3) y que la cuenta siguiente sea preguntada.
  - **Otra cuenta durante el arranque (S4, `R9-598`):** salir y entrar con otra cuenta mientras el arranque todavía
    corre (como la S194e) → la nube de la segunda cuenta y, al volver, la de la primera → el push inicial de la primera
    no corre en la sesión de la segunda; queda para cuando la primera vuelve.
  - **Favorito editado con la relectura fallando (D y Dx, `R9-717`):** que la relectura de SQLite falle tras un UPDATE
    que entró → no se provoca a mano en el aparato; queda solo la prueba.
- **Pierde pantalla:**
  - **La barra de estado (A, `R9-729`):** con el sistema claro y con el oscuro, la carga de Favoritos, la de Notas y un
    pasaje inexistente en `[passageId]` → la hora y los íconos → oscuros sobre el fondo claro; al terminar la carga, como
    la cabecera.
  - **Enlaces y audio sobre un resaltado (B, Bx y L4, `R9-728`):** temas de lectura noche, crepúsculo, alto contraste y
    Océano claro; un versículo resaltado con una referencia → el enlace → mismo color que el texto, subrayado, legible.
    Narrar ese versículo → el texto y el número se leen sobre cada color de resaltado; el ícono de altavoz se ve y se
    entiende como «se está leyendo»; la palabra del karaoke va subrayada, el subrayado se ve (grosor, color) y no corre
    la línea. TalkBack → enfoca el enlace por separado dentro del versículo y dice «enlace».
  - **«Combinar» en Conflictos (C, `R9-727`):** un conflicto de resaltado y uno de favorito, «Combinar» → las opciones
    de color (chips con el punto de color) y de categoría → se ven bien en claro y oscuro; TalkBack lee el seleccionado
    como seleccionado; un valor viejo inválido muestra el aviso. La cita de la tarjeta con hueco → «Juan 3:16,18».
  - **La hoja «Agregar a colección» (D, `R9-718`):** abrir la hoja en un versículo, teclear un nombre sin enviar,
    cerrar y abrirla en otro versículo → el campo → vacío (Modal real).
  - ~~**La hoja de ofrenda con letra grande (L3, `R9-676`):** letra del sistema a 2,0 → la intro (~24 dp por línea), la
    leyenda (~20) y la lista → la lista asoma más de 49 dp; a 1,0 la hoja igual que antes; con la escala no lineal de
    Android 14, que la letra topada a 1,2× no desentone con el resto de la app.~~ (medido en la 194g: PASA, 182 dp; a unos
    800 dp, 46 dp; `detail/S194g-emulador.md` §5, `_scratch/S194g/r676-*.png`)
  - **«Reintentar» en la Mesa (H, `R9-723`):** con la carga de la Mesa en error (no hay camino a mano conocido; si se
    ve) → el botón → tamaño táctil (el revisor 8 sospecha menos de 48 dp) y colores del tema; tocarlo carga.
- **Lo demás:**
  - **El aviso del idioma en web (G y Gx, `R9-730`):** en Chromium, con WEB apartada (el corte de `R9-724` b de la 196),
    pasar la interfaz a inglés → el toast → una vez, 6 s, «isn't available right now ... Reload the page to try again»;
    se sigue leyendo en RVR1960. Volver a español y a inglés → avisa otra vez; un cambio de idioma normal → sin aviso.
  - ~~**El arranque con muchas notas (E, `R9-690`):** un teléfono con unas 2000 notas, primer arranque tras actualizar →
    el tiempo hasta Inicio → no más lento que antes (jest no mide disco ni expo-sqlite).~~ (medido en la 194g: NO PASA en el
    peor caso, unos 5,7 s más en cada arranque; Victor la reabrió como P3; `detail/S194g-emulador.md` §4)

## De la sesión 198 (terminar la ola 6)

Detalle: `detail/S198-ola6-fin.md`; las líneas, en «No medible en jest» de cada carril (`_scratch/S198-sondas/d*-parcial.md`)
y en «No mirado» de los revisores (`rev*-parcial.md`). En `fix/s198-ola6` (HEAD del código `a7d7eb3c`). Nada medido en
aparato. Cada línea: qué hacer → qué mirar → qué se espera. Primero lo que pierde datos.

- **Pierde datos:**
  - ~~**El motor huérfano (S2x y S2xc, `R9-711`):** cerrar sesión y volver a entrar, y recrear la Activity (girar con
    «No conservar actividades», o cambiar el tema del sistema) → logcat (`Running main rootTag` con el mismo pid) y la
    nube → un solo juego de listeners; una edición hecha justo al recrear llega a la nube.~~ (medido en la 194g: PASA,
    control + 3 ciclos con remontaje por `font_scale` (rootTag 11 a 101, mismo pid), 0 `snapshot error`; la edición al
    recrear, en la nube; `detail/S194g-emulador.md` §2, `_scratch/S194g/logcat-r711-*.txt`)
  - **La última cuenta (P740 y P740b, `R9-740`/`R9-741`):** un AsyncStorage que rechace justo las claves del dueño y su
    `removeItem` no se provoca sin inyección; en el aparato, el control: dos cuentas que alternan en el mismo teléfono
    (procesos nuevos) → ninguna pregunta de más, cada una sube lo suyo; una instalación nueva sin pregunta.
  - ~~**Respaldo con valores inusables (P742 y P754, `R9-742`/`R9-754`):** importar un respaldo editado a mano con
    `@together_groups` = `null` y `@custom_plans` = `[null]` → Inicio y la pantalla del plan abren; Ajustes muestra el
    aviso de restauración parcial (texto genérico, en los dos idiomas), no una clave cruda.~~ (medido EN PARTE en la 194g:
    el aviso y el diálogo «Restauración parcial», sin clave cruda, en español; `detail/S194g-emulador.md` §8); SIN medir: el aviso en
    inglés y la pantalla del plan tras importar.
- **Pierde pantalla:**
  - **El audio tras la ✕ (P743, `R9-743`):** premium; escuchar, cerrar el reproductor con la ✕, abrir el inmersivo en
    el mismo capítulo, «Escuchar», cerrar el inmersivo → queda el mini reproductor (plegado) y se puede parar; con el
    inmersivo abierto, el mini no se pinta encima.
  - **El versículo leído sin resaltado (K2, `R9-734`; ver `R9-755`):** temas «system» claro, paper y musgo → narrar un
    versículo sin resaltado → el texto se lee; ¿se nota cuál suena (ícono, subrayado de la palabra si el motor la avisa)?
  - **Interlineado con letra grande (F1):** letra del sistema a 2,0 → `ConfirmDialog`, las insignias del mini
    reproductor, la tarjeta de plan, la hoja de exportar de la Mesa, compartir plan propio y compartir profecía → nada
    cortado; a 1,0 igual que antes.
  - **La Mesa al restaurar (M720, `R9-720`/`R9-759`):** teclear justo mientras se restaura un respaldo → lo restaurado
    gana en pantalla y en disco (decidido).

## De la 194f (emulador, 2026-12-01)

Detalle: `detail/S194f-emulador.md`. Lo nuevo que salió de la sesión; lo que no se midió de las listas de arriba va a
la 194g. Cada línea: qué hacer → qué mirar → qué se espera.

- **El crash nativo al arrancar en frío (`R9-764`, P2 provisional):** N arranques en frío (`am force-stop` + `am start
-W`; ~15 s cada uno en debug, segundos en release) contando con `adb logcat -b crash` o `dumpsys dropbox --print data_app_native_crash`: ≥100 en
  debug con Metro (~25-30 min) y ~200 con un APK release (~15 min) → ≥1 con este stack en release lo sube a P1; 0 en
  release lo baja a P3. ~~Sin AVD, Crashlytics: issues con `pullTransaction` / `MountingCoordinator` (`SEGV_ACCERR` en
  `mqt_v_js`), sobre todo de release (Prueba interna).~~ (mirado en la 194g: 3 eventos en 90 días, todos en emuladores;
  ninguno en release; `detail/S194g-emulador.md` §1) La misma medición, antes y después del arreglo, es su prueba de
  regresión.
- ~~**El deep link en frío (sin entrada; observado en la 194e §6; A8 propone un P3):** `adb shell am force-stop
com.eternalstonebible.app` y `am start -W -a android.intent.action.VIEW -d "eternalbible://verse/Juan/3?verse=16"`
  → esperar «Chapter loaded successfully» y 3 s → el v. 16 a la vista. Si no está, bajar a mano: con el tinte de
  llegada, el desplazamiento se rindió (`app/(tabs)/verse/[book]/[chapter].tsx:1049-1054`, 10 intentos en ~1,45 s);
  sin tinte, el parámetro se perdió. Control en caliente (sin `force-stop`) y la variante del widget
  (`eternalbible://verse/John/3?verse=16`): N = 3 en frío + 1 en caliente. Si se confirma, se abre el id (P3; también
  el toque del widget).~~ (medido en la 194g: 6 de 6 en frío con el v. 16 a la vista, 4 «Juan» y 2 «John»; NO se abre
  el id; `detail/S194g-emulador.md` §10, `_scratch/S194g/dl-frio-*.png`)

## De la 194g (emulador, 2026-12-01)

- **Medido en la 194g** (2026-12-01, `detail/S194g-emulador.md`): `R9-711` (PASA), la Mesa de la ola 6 (`R9-719`, `R9-721`, EN PARTE),
  `R9-690` (NO PASA en el peor caso: reabierta), `R9-675` (PASA, se cierra), `R9-676`, `R9-136` A, `R9-695` y `R9-670` sin compra,
  `R9-742`/`R9-754` (en español) y `R9-714`, el disco lleno con `R9-415`, el deep link en frío (no se abre el id), `R9-505`
  y Dan–Beerseba con el reloj, y Crashlytics para `R9-764`. Lo demás de las listas de arriba sigue sin medir.
- **Nuevo de la 194g (sin entrada; para decidir):** con 2,0, la cabecera del lector parte «Siguient/e»
  (`_scratch/S194g/b2.png`; arreglado en la 236, `111565ab` y `dad00a8d`, VISTO en el AVD; Victor y el asesor, sí (237): `detail/VISTOS-SIN-NUMERO.md`, 236); un deep link en caliente a veces cae en Inicio o Ajustes en el primer intento (3 veces) y el
  segundo abre; tras el salto del reloj y el reimport, Inicio mostró la racha en 1 día y «Continuar Leyendo» en Juan 2:1
  (`_scratch/S194g/estado-final.png`). Cada uno: reproducir antes de abrir un id.

## De la sesión 199 (la ola 6b)

Detalle: `detail/S199-ola6b.md`; las líneas, en «No medible en jest» de cada carril (`_scratch/S199-sondas/d*-parcial.md`)
y en «No mirado» de los revisores (`rev*-parcial.md`). En `fix/s199-ola6b` (HEAD del código `f8c37855`). Nada medido en
aparato. Cada línea: qué hacer → qué mirar → qué se espera. Primero el dinero y lo que pierde datos.

- **Dinero (con el OK de Victor en el momento):**
  - **`R9-135`, 3B otra vez con el arreglo (dR135; compuerta antes de publicar un build):** ~~una compra de prueba como
    anónimo nuevo (las preferencias de RevenueCat borradas) y entrar con Google → los extras siguen; logcat con el WARN
    `allowSharingPlayStoreAccount ... restorePurchases` segundos después de entrar; `.new` = la cuenta; igual tras HOME
    y en frío. Después, el reembolso.~~ (medido en la 201: PASA; el reembolso, hecho; `detail/S201-emulador-ola8.md`
    §2.2) Sin medir: el parpadeo de unos 2 s como mucho, ningún `restore after logIn failed` (no se buscó) y el alias en
    el panel desde el momento de entrar.
  - **Los controles de `R9-135`:** 3A (el SDK ya en la cuenta) y sin compra → ningún WARN de restore al entrar;
    «Restaurar» después → «Extras restaurados» o nada, sin cobro. El brazo con un uid NUEVO para RevenueCat y Ana/Beto
    con la misma cuenta de Play: BLOQUEADOS (no hay otra cuenta de Google).
  - Si el WARN no sale al entrar, sospechar primero de `isAnonymous()` justo tras `configure` (un `false` ahí es
    silencioso).
- **Pierde datos:**
  - **La pila de sync (`R9-705`, `R9-595`, `R9-255`, `R9-767`):** el SerialExecutor real (lecturas trabadas tras una
    colgada); las escrituras en vuelo tras morir el proceso (el SDK las guarda, por lectura); el costo en Firestore de B
    (el arranque siguiente vuelve a leer los retenidos soltados). Control propuesto por el carril de docs (no sale de
    un informe): editar con red, matar la app justo después, volver → lo editado está en la nube y Ajustes llega a
    «Sincronizado» (una edición sin red que no llegó a subir se pierde si el proceso muere: aceptado desde la 51).
  - **El respaldo con todo lo que retiene (L1c y L1R, `R9-284`; espera al emulador):** lanzar un respaldo desde Ajustes
    y, en su ventana, marcar un día del plan, cambiar la velocidad del reproductor, marcar en la cola y fijar con la
    pulsación larga de la barra, buscar y «Borrar todas», editar el devocional, salir y volver a entrar → al terminar,
    lo restaurado está y lo editado en la ventana también, salvo lo decidido: «Borrar todas» gana; con otra duración
    del plan en el respaldo gana la restaurada; con un borrador del devocional en el respaldo gana el restaurado; un
    día marcado tras cambiar la duración en la ventana se pierde. Dos devocionales apilados
    (doble toque en Funcionalidades o un enlace profundo): lo tecleado arriba en la ventana llega a las dos. Es la
    ventana real del `multiSet` (SerialExecutor de Android); que `diskProgressRef` esté al día cuando llega la señal
    supone respuestas en orden.
  - **La Mesa tras un cambio de cuenta (`R9-766`, `R9-737`):** con la Mesa debajo de Ajustes, cambiar de cuenta y
    volver rápido → cuánto dura el spinner; «Ilustraciones» bajo el spinner no estampa la plantilla de la otra cuenta.
    La ventana de «Compartir estudio» es previa al render: casi imposible a mano.
  - **La adopción de la Mesa (`R9-330`):** la ventana real entre la adopción y `setPrepAccount(uid)`; un turno colgado
    durante un ciclo entero de salir y entrar (la precondición del hallazgo de revMesa).
  - **Borrar la cuenta sin reclamo en disco (`R9-762`):** un disco que rechace justo las dos claves del reclamo no se
    provoca sin inyección; el control: borrar una cuenta y entrar con otra → se pregunta.
- **Pierde pantalla o avisos:**
  - **Notificaciones (`R9-744`, `R9-745`, `R9-769`):** revocar el permiso en el aparato → ningún diálogo al arrancar,
    nada llega, Ajustes muestra el aviso; «Abrir ajustes del sistema» abre la página de la app (zona de toque de 48 dp);
    devolver el permiso y volver → el aviso desaparece y los recordatorios vuelven a programarse. La secuencia real de
    AppState en Android al volver de otra app; volver a primer plano y apagar un aviso enseguida → no llega ninguno de
    ese tipo. Android quizá informa `background` al abrir el diálogo de permiso, compartir o las hojas de compra:
    encender un interruptor con el diálogo deja una sola ventana por tipo, y las hojas de dinero no tartamudean. Dejar
    la app más de 14 días en segundo plano → la ventana se recarga al volver.
  - **El audio (`R9-746`, `R9-747`, `R9-757`, `R9-758`):** la voz real al cambiar de versión en Hechos 8:38 (sigue en
    8:38 o el siguiente que exista); temporizador de 5 min, ✕, otra escucha → no para a los minutos que quedaban; «fin
    de capítulo», igual; «Escuchar» y ✕ enseguida (menos de 150 ms) → no suena; con el reproductor pausado, «Escuchar» y
    ✕ en el mismo tick → queda visible y callado (coherente); escuchar en KJV, ✕, cambiar a WEB, inmersivo, «Escuchar»
    → suena al primer toque, con el mini reproductor (Modal nativo, corte real de Speech).
  - **El lector (`R9-755`, `R9-756`, `R9-776`):** si el ícono chico del versículo leído se nota a simple vista; en
    «system» claro el ícono pasa del dorado al acento del tema (que se lea como «suena»); la tinta de la fila
    seleccionada en cada tema (en oscuros el texto pasa a `primary`, en forest y sunset claro a `text`); el destello de
    «llegaste aquí» mientras dura; la opacidad del foco sobre las otras filas.
  - **La web (`R9-750`, `R9-751`, dX):** en el sitio publicado, con el texto al día, la letra roja sigue (WEB y RVR1960;
    antes del deploy, la condición del manifiesto); con un navegador de texto viejo, el versículo sale plano y avisa en
    consola; «Juan 3:16» abre en el versículo (una fuente que llega tarde puede correr la posición); cambiar la familia
    descarga solo esa familia (red real).
  - **Textos y contenido (`R9-752`, `R9-762`, `R9-765`):** la pregunta de «Migrar» y la del borrado en un aparato, es y
    en, con fuente grande (largo del diálogo); las citas corregidas en pantalla (1 Reyes, Lamentaciones, Lucas,
    Malaquías, las filacterias y las 13 de Datos y «Sobre este libro»), en los dos idiomas.
  - **El quiz (`R9-749`):** añadir una tarjeta durante la ronda → al terminar no sale «repasada».
  - **Licencias (`R9-753`, si Victor elige A o B):** que el APK release lleve los dos módulos (build nativo).
    (Victor eligió la C en la 200: ver abajo.)

## De la sesión 222 (la sesión de decisión)

Detalle: `detail/S222-decision.md`. Las entradas `📱 EN VIVO en la sesión 222` (las otras recetas ya están abajo):

- **`R9-832` (dinero; con Victor presente y su OK):** compra de prueba en el AVD con licencia de prueba (sin dinero
  real). Reinstalar con la cuenta de Play de ana; sin sesión, «Restaurar» (la compra pasa al anónimo); entrar como
  beto: ver si el restore silencioso le pasa la ofrenda (condición (a) `anonHadExtras`, `offeringService.ts:858`).
  Medir también si «Restaurar» devuelve la compra a ana (sin medir en `R9-679`, `R9-857` (b) y `R9-858`).
- `R9-284`, `R9-633`, `R9-177` y `R9-240`: sus recetas, en las secciones de abajo (el respaldo con todo lo que
  retiene; el panel trabado: `uiautomator dump` y ráfaga; el hilo nativo único; el orden ack/copia ajena). `R9-240`:
  medido en la 240 (`detail/S230-reglas-lww.md` §19); lo que queda, en «De la sesión 240».
- **Lector (`R9-930` a `R9-932`, Duet):** tocar dos resultados de búsqueda seguidos mientras carga un capítulo: queda
  en el segundo; quitar `?verse` apaga el Foco de llegada; desde el estudio de palabras a un versículo del capítulo
  abierto sale el chip de la palabra original. El scroll real y el pulso no se miden en jest.

## De la sesión 221 (la ola 26)

Detalle: `detail/S221-ola26.md` §2. En el aparato falta:

- **`R9-928`:** con Juan 3 abierto, ir a la búsqueda (o a favoritos, notas, la galería) y tocar Juan 3:16: salta al
  v16, con el pulso, y en Foco lo enciende. El scroll real y el pulso no se miden en jest.
- **`R9-929`:** llegar a un versículo, desplazarse y cambiar de versión: no vuelve a saltar. Sin desplazarse, vuelve
  al versículo.
- **`R9-884` (el lector):** un toque de color con otro aparato cambiando el mismo versículo a la vez: el lector pinta lo
  guardado (pide dos aparatos; ventana de milisegundos).

## De la sesión 220 (la ola 25)

Detalle: `detail/S220-ola25.md` §2. En el aparato falta:

- **`R9-924`:** en Foco, llegar a un versículo desde la búsqueda y pasar a Siguiente y a Anterior: el capítulo nuevo
  sin el versículo viejo encendido; y que la llegada siga encendiendo el versículo pedido. Si el deslizamiento de
  capítulo (Pan) dispara `onScrollBeginDrag`, el hueco ya era menor en el aparato.
- **`R9-925`:** el ancho real de la ventana entre `queueRestored` y el commit en expo-sqlite, y si un segundo árbol
  puede montar ahí.
- **`R9-926`:** el orden real entre el arranque del motor y `migrateCanonicalBookKeys`.
- **`R9-922` (aceptado):** el orden en que expo-sqlite ejecuta dos lecturas solapadas (decidía su severidad).

## De la sesión 219 (la ola 24)

Detalle: `detail/S219-ola24.md` §2. En el aparato falta:

- **`R9-919`:** cómo se ve «Libro no encontrado» al abrir un enlace roto (`eternalbible://verse/LibroQueNoExiste/3`),
  en frío y desde un capítulo abierto; que el atrás del sistema salga.
- **`R9-920`:** con el disco lento, llegar a un versículo y pasar enseguida a Siguiente: el capítulo nuevo queda
  arriba, sin saltar al versículo viejo (en el teléfono la ventana es mucho menor que en jest).
- **`R9-922`:** si expo-sqlite puede entregar una lectura pedida antes después de las escrituras de una importación
  (decide la severidad).

## De la sesión 218 (la ola 23)

Detalle: `detail/S218-ola23.md` §2. En el aparato falta:

- **`R9-918`:** cómo se ve el lector vacío tras un fallo real de SQLite al cambiar de capítulo o de versión (la
  cabecera con Anterior y Siguiente, sin filas ni corazones); pasar rápido de capítulo con el disco lento: quedan
  las filas del último, sin parpadeo de las del anterior.
- **`R9-918`, por lectura:** `verseOffsetsRef`, `lastScrollYRef` y el scroll a `highlightVerse` necesitan `onLayout`;
  una carga superada durante los reintentos de `tryScroll` (hasta ~1,45 s) aún puede desplazar el capítulo nuevo.

## De la sesión 217 (la ola 22)

Detalle: `detail/S217-ola22.md` §2. En el aparato falta:

- **`R9-916`:** con dos aparatos, borrar un subrayado sin red en uno y también en el otro; en el primero, tocar un
  color justo cuando baja la lápida ajena: el color tiene que quedar aquí y en la nube.
- **`R9-914`:** el corazón aparece cuando aterriza el alta, no al tocar «Agregar a favoritos» de la barra; con la
  carga de un capítulo fallida (`R9-918`), tocar el corazón solo vibra y no guarda.
- **`R9-915`:** si expo-sqlite puede fallar una lectura de favoritos justo después de otra buena en la misma
  conexión.
- **`R9-913`:** borrar un subrayado con la sesión esperando al dueño, abrir la galería sobre él, cambiar de cuenta
  antes de que la galería termine, matar la app y volver a A (queda como la base: el borrado se pierde).

## De la sesión 216 (la ola 21)

Detalle: `detail/S216-ola21.md` §2. En el aparato falta:

- **`R9-906`:** con dos aparatos, borrar un subrayado en uno y tocar un color en el mismo versículo del otro justo
  cuando baja la lápida: tiene que quedar el color.
- **`R9-908`:** en la galería, guardar sobre un subrayado borrado con la sesión esperando al dueño, cambiar de cuenta
  y matar la app: al volver, el borrado tiene que subir.
- **`R9-911`:** si la lectura SQLite de la fila vuelve antes del push con un flush en vuelo; el estado «esperando al
  servidor» (sin medir).
- **`R9-909`:** el corazón aparece cuando aterriza el alta, no al tocar «Agregar a colección».
- **`R9-910`:** el toast «Nota eliminada» sobre una hoja que sigue abierta con su borrador; el teclado y el foco de la
  hoja reabierta cuando aterriza el borrado.
- **`R9-907`:** si expo-sqlite deja que una lectura emitida antes del DELETE termine después; cuánto dura el blanco
  de `loading` durante el primer pull.
- **`R9-905`:** cuántas idas hay de verdad entre la lectura del paso de la galería y el UPDATE.

## De la sesión 215 (la ola 20)

Detalle: `detail/S215-ola20.md` §2. En el aparato falta:

- **`R9-898`:** guardar una nota en la galería y tocar enseguida el ✕ del lector, con el disco lento: tiene que
  preguntar.
- **`R9-901`:** el teclado y el foco de la hoja reabierta cuando aterriza el guardado y le cambia el texto; la ventana
  de una lectura y un guardado sin render en medio con el disco y el renderizador reales.
- **`R9-900`:** el fundido de la hoja de colecciones tras un alta que falla.
- **`R9-903`:** con 3 versículos y el selector abierto, ✕ y enseguida verde: tiene que quedar verde (cuánto tarda el
  ack frente a una cadena de snapshots ocupada; el orden del SDK nativo en iOS no se leyó).
- **`R9-895` / `R9-896`:** el orden real en SQLite entre la escritura del llamador y una copia remota del mismo doc;
  que la lectura de la fila vuelva antes del turno de la escritura (si no, queda como la base); el reloj del otro
  aparato adelantado.
- **`R9-904`:** cuántas idas hay de verdad entre la lectura del paso de la galería y su UPDATE.
- **`R9-899`:** el sello de `R9-880` en el mismo proceso tras una fuga de la intención (d2c no lo pudo armar en jest;
  por lectura, con `copied` limpio `enqueue` vuelve a sellar).
- **`R9-897` (aceptado):** a qué id anota el SDK real el recibo de una donación hecha en la ventana del enlace.

## De la sesión 214 (la ola 19)

Detalle: `detail/S214-ola19.md` §2. En el aparato falta:

- **`R9-891`:** verde en el lector y, antes de 3 s, una nota guardada en la galería con el disco lento: la nube
  verde con la nota; cuánto dura una ida a nativo (de eso dependen los casos apretados); si expo-sqlite serializa
  (con una sentencia colgada, la galería ya se frenaba antes; con la cadena, «Guardar» no responde: aceptado).
- **`R9-890`:** el orden real de las lecturas de SQLite; con el primer INSERT colgado, la hoja reabierta dice
  «Guardando…» y queda retenida hasta la X; los dos avisos «guardada».
- **`R9-889`:** el fundido de la hoja de colecciones.
- **`R9-888`:** si la primera `getCustomerInfo()` sigue afuera cuando la hoja ya muestra montos (el orden frente a
  `getOfferings()`, con y sin caché); cuánto tarda en frío; si `getAppUserID()` puede colgarse (A1).
- **`R9-880` / `R9-894`:** el orden real en disco del sello, la nota de `keepFor` y la cola; un `stop()` y otra
  cuenta dentro de los milisegundos de un `applyRemoteDelete`.

## De la sesión 213 (la ola 18)

Detalle: `detail/S213-ola18.md` §2. En el aparato falta:

- **`R9-867` notas / `R9-876`:** cómo se ven «Guardando…», «Eliminando…» y la opacidad 0.4 de la papelera y los chips
  (claro, oscuro, alto contraste); que TalkBack anuncie «deshabilitado» y «ocupado»; el disco lento real (los 3 s de
  `intend`).
- **`R9-874` / `R9-875` (favoritos):** que el diálogo tape la lista (RNTL deja tocar detrás); el toast sobre el
  diálogo abierto; el cierre con fundido de la hoja de colecciones; los botones del diálogo se ven activos mientras
  bloquea (haría falta `ConfirmDialog.tsx`).
- **`R9-885`:** tocar ✕ y enseguida un color con 1 a 3 versículos (debe quedar el color); un color y enseguida ✕ con 2
  o 3 versículos (deben quedar todos borrados); el ancho de la ventana en ms (una ida a nativo).
- **`R9-884`:** el orden real del pool nativo entre la escritura del adaptador y el paso del toque.
- **`R9-879` / `R9-877`:** la lectura del dueño colgada (en el aparato dura milisegundos); marcas ilegibles en el
  disco real; la muerte real del proceso (en jest, `stop()` y un motor nuevo).
- **`R9-883`:** el `multiSet` parcial de AsyncStorage (la marca y la cola juntas).
- **`R9-886`:** que el SDK real cambie de usuario solo cuando contesta el logIn (por lectura de `purchases` 10.16.1).
- **`R9-873`:** el `unhandledRejection` en la web (jest no lo ve; se midió el timer y el signal).

## De la sesión 212 (la ola 17)

Detalle: `detail/S212-ola17.md` §2. En el aparato falta:

- **`R9-859`:** Romanos 14 sonando en RVR1960 → cambiar a WEB → ir al 16 → HOME durante la carga de WEB 16 → al
  volver, silencio y ▶ (antes sonaba `web 16:3`).
- **`R9-868`:** con el disco lento, dos toques de «Guardar» con el mismo texto en la hoja de la nota → una sola
  escritura y un solo «Guardado».
- **`R9-866`:** colorear y enseguida borrar el mismo versículo (y al revés), con el selector abierto → queda lo último
  tocado, también en la nube; recolorear uno con nota y categoría las conserva. El orden real de expo-sqlite en
  Android (`Dispatchers.IO`) y la duración de una ida a nativo no se miden en jest.
- **`R9-865`, `R9-861`, `R9-863`, `R9-864`:** el orden real en AsyncStorage entre la nota `kept`/la marca y la cola;
  cuánto dura la lectura del dueño con una edición en sesión; una restauración que falla con otro aparato editando.
- **Dinero (`R9-869` V1, `R9-870`):** si el `getAppUserID()` real puede contestar vacío o rechazar y contestar
  después; si `isAnonymous()` contesta antes que el `getAppUserID()` de P1 (si no, queda el aviso y se niega); la
  negativa a los 30 s de K3e en la hoja de ofrenda. **Nada se publica sin mirar la hoja de ofrenda en el emulador.**

## De la sesión 211 (la ola 16)

Detalle: `detail/S211-ola16.md` §2. En el aparato falta:

- **`R9-852`:** Romanos 16:3 sonando en RVR1960 → cambiar a WEB → HOME durante la carga de WEB 16 → al volver,
  silencio y ▶ (antes sonaba). Lo mismo con 16:26 (reubica a 14:25).
- **`R9-843`:** con el disco lento, tres toques seguidos sobre la misma nota, favorito o subrayado → queda el último;
  la espera real en pantalla del toque siguiente (menos de 3 s); que SQLite ejecute en orden dos sentencias enviadas
  a microtareas de distancia.
- **`R9-853`, `R9-854`:** cuánto dura de verdad la lectura del dueño con una escritura sin sesión justo antes del
  arranque, y cuánto suma la espera al enganche en un frío real.
- **Dinero (`R9-857` (a)):** si `getAppUserID()` puede rechazar o colgarse en el aparato; la hoja de ofrenda en ese
  frío (el error al tocar un monto sin red, el cobro a la cuenta con red); un logIn de la cuenta sobre sí misma
  (I1). Nada se publica sin mirarla en el emulador.

## De la sesión 210 (la ola 15)

Detalle: `detail/S210-ola15.md` §4. En el aparato falta:

- **`R9-850`:** Romanos 16:26 sonando en RVR1960 → cambiar a WEB → HOME durante la carga de Romanos 14 → al volver,
  silencio y ▶ (la ventana es una lectura de SQLite).
- **`R9-851`:** «Escuchar» en un tema, un sentimiento, favoritos, un plan, una colección, lectio o la hoja de la cola,
  y HOME antes de 150 ms → al volver, callado; que Android congele el timer con la app.
- **`R9-849`:** un motor real sin onStart (el AVD no tiene ninguno): cada versículo mostraría «iniciando» hasta su
  onDone y la lectura sigue.
- **`R9-848`:** insignias → «Ver todos los logros» y el estado vacío de «Tu camino»: el pop de varias pantallas de
  `dismissTo` con react-native-screens (animación, foco) y si el segundo atrás desde Inicio sale de la app.
- **`R9-843`:** que el disco del aparato tarde más de 3 s con la clave de las intenciones (la sonda lo cuelga a mano).
- **Dinero (`R9-834`, `R9-835`):** la hoja de ofrenda con la cuenta de prueba y el SDK callado (ver
  `detail/S210-ola15.md` §2); nada se publica sin mirarla en el emulador.

## De la sesión 209 (la ola 14)

Detalle: `detail/S209-ola14.md` §4. En el aparato falta:

- **`R9-775`:** con un devocional abierto y together encima, `adb shell am start -d eternalbible://features/devotional`
  → la pila → vuelve al devocional abierto (pop), sin un segundo devocional. Y que el build arranque: Metro resuelve
  el import interno `expo-router/build/global-state/store` de `app/+native-intent.tsx`.
- **`R9-775`, la cadena:** prep → «ir a Ajustes» → Funcionalidades → devocional → vuelve al devocional de abajo.
- **`R9-845`:** «Audio» en el lector y HOME antes de ~1 s → al volver → en pausa, sin sonar; ▶ suena.
- **`R9-828`:** HOME durante la ida y vuelta del `Speech.stop` (pocos ms) → el audio que sale fuera → como mucho el
  arranque del versículo siguiente (16 a 26 ms).
- **`R9-829`:** un motor real sin onStart (el AVD no tiene ninguno) → `isLoading` no queda colgado.

## De la sesión 208 (la ola 13 chica)

Nada nuevo: solo pruebas y comentarios (`detail/S208-ola13.md` §5).

## De la sesión 207 (la ola 12)

Detalle: `detail/S207-ola12.md` §5. En el aparato falta:

- **Audio (`R9-823`, `R9-825`, `R9-826`):** `R9-823` en iOS (en Android nada llama a `play()` con la app fuera);
  `R9-825`: volver con la lectura del capítulo siguiente todavía pendiente (por el código suena al frente); `R9-826`:
  un enlace cuyo onStart cae en la ventana nativa del primer pedido.
- **Sync (`R9-205`):** la latencia de la intención en un aparato (cada edición espera una lectura y una escritura;
  lo peor, 3 s una vez) y la muerte real entre SQLite y AsyncStorage. Pide la cuenta de prueba.
- **Dinero (`R9-809`):** la venta negada en la hoja de ofrenda («No se pudo completar la ofrenda»), con la cuenta de
  prueba; si el SDK real tira una lectura con el logIn pasando.

## De la sesión 206 (el emulador de lo no medido de la 205; `R9-821` y `R9-822`)

Detalle: `detail/S206-emulador.md` §1 y §6. En el aparato falta:

- **Audio (`R9-822`, `R9-825`):** un enlace con audio sonando llegado por el widget o por un aviso tocado con la
  app al frente (log «Background pause disarmed»); iOS (no se espera el parpadeo); ~~un enlace en el hueco entre dos
  capítulos (`R9-825`: ¿se pierde el avance?)~~ (medido en la 207, emu2: en la lectura avanza; temprano en el
  temporizador se pierde).
- **Inmersivo (`R9-821`):** iOS; `font_scale` 1.5 se corta («automá…»: fuera de lo pedido).
- **Notificaciones (`R9-816`):** los otros 4 tipos (Tiempo en la Palabra, Profecía, Dato del día, Repaso).

## De la sesión 205 (el emulador de la ola 10 y la ola 11)

Detalle: `detail/S205-ola11.md` §1 y §6. En el aparato falta (lo medido en la 206, tachado):

- **Inmersivo (`R9-817`, `R9-818`, `R9-819`, `R9-821`):** `R9-818` (abrir el inmersivo con otro capítulo
  arrancando: la ventana de 1 a 2 s no se alcanzó en la 205; en la 206, emu2: dura ~0,5 s y el toque se pierde: no
  alcanzable en el AVD, queda en jest); ~~`R9-817` con un toque seguro dentro de los 100 ms~~ (medido en la 206,
  emu3: se sostiene); ~~`R9-819` con un capítulo «bound» sonando desde «Audio»~~ (medido en la 206, emu2: se
  sostiene); ~~`R9-821` en inglés y con letra grande~~ (medido en la 206: en inglés se sostenía; en español 1.3
  fallaba, arreglado con dos rondas y medido, emu8).
- ~~**Notificaciones (`R9-816`):** una hora que cae a mitad de la ventana~~ (medido en la 206, emu5, con un `throw`
  temporal: se sostiene en dos tipos).
- ~~**Contenido (`R9-807`):** la frase nueva en la tarjeta «Why it matters» del Hilo profético, en inglés~~ (medido en
  la 206, emu4: texto exacto).
- **Visto y sin entrada (emu3, sin investigar):** ~~llegar a Juan 3 por el enlace con una lista sonando la paró unos
  3 s después~~ (en la 206: `R9-822`, arreglado y medido); el interruptor «Extras desbloqueados (solo desarrollo)»
  apareció apagado tras un arranque en frío (en la 206: reproducible tras cada frío; es de desarrollo).

## De la sesión 204 (la ola 10)

Detalle: `detail/S204-ola10.md`. Todo se midió en jest; en el aparato falta (lo medido en la 205, tachado):

- **Lector (`R9-803`):** ~~Juan 3:11 (RVR1960, «Palabras de Cristo» encendida) con un resaltado, en noche y en sepia
  sobre morado (el par más justo, 4.51): sin rojo sobre el color, en reposo, en la fila «llegaste aquí»~~ (medido en la 205, emu2: se sostiene) ~~y en columnas~~ (medido en la 206, emu4: se sostiene).
- **Inmersivo (`R9-805`, `R9-817`, `R9-818`):** ~~con una lista sonando, la pausa del inmersivo calla la voz y, al
  cerrar, el mini muestra la lista en pausa; durante el arranque (1 a 2 s) el botón dice «Escuchando» y un toque
  pausa; «Avance automático» y la pausa lado a lado en una pantalla angosta; con «Auto» encendido y una lista, los dos
  «Pausar» juntos.~~ (medido en la 205, emu1; la fila lado a lado no entraba: `R9-821`, arreglado y medido) ~~`R9-817` (un toque en los 100 ms tras «Escuchar»: ¿se oye dos veces?)~~ (medido en la 206: no) y `R9-818` (abrir el
  inmersivo con otro capítulo arrancando; no alcanzable en el AVD, 206).
- **Notificaciones (`R9-806`, `R9-802`, `R9-816`):** ~~que el aviso se vea encima del modal de recordatorios~~ (medido en la 205 con una falla forzada: se sostiene); que el
  teléfono falle a mitad de una ventana no se provoca a mano (G queda en jest).
- **Contenido (`R9-808`):** «(cf. …)» en la tarjeta «Para aplicar» de Luz diaria, en es y en (no medido en la 205: el 3 de diciembre no la trae).
- **Dinero (`R9-814`):** solo jest; no se mide en el AVD sin una compra de prueba con el OK de Victor en el momento.
  Sin medir: si un restore real contesta sin un recibo recién cobrado, y el orden real entre el aviso, el `logIn` y
  el restore silencioso.

## De la sesión 203 (emulador y ramas aparte)

Detalle: `detail/S203-emulador-ramas.md`. Lo medido sale de esta lista; queda:

- **Sync (`R9-126`, `R9-810`, `R9-811`, `R9-812`):** E4 con un respaldo chico restaurado con cuenta; un `true` en
  línea sin `false` después (no apareció en E1..E6); E3 puro (cortar el 443 sin pasar por `net=false`: pide root o
  el firewall del host como administrador); la edición hecha al recrear la Activity con `font_scale` (`R9-761`: el
  orden de montaje ya está medido); el otro teléfono tras `R9-810` (el mock tiene un solo aparato); una línea de log
  en `recordConflict` (`local.updatedAt`, `remote.updatedAt`, si el lote venía de caché) separaría `R9-810` de
  `R9-811` en el aparato. Para repetir la compuerta: cada paso con una nota nueva, o más de 215 s entre el PATCH de un
  paso y la W del siguiente.
- **Dinero (`R9-135`, `R9-813`, `R9-814`):** el `logIn` de P1 con la red cortada (revD #6); la condición propia de B2
  en el aparato (el orden aviso, compra y `logIn`; no se cronometra a mano); `R9-813` (no medido); la fila 6 de P2
  (pide una cuenta de Google nueva).
- **UI:** `R9-777` y `R9-765` en pantalla; `R9-774` en inglés (con WEB como versión); `R9-773` (pide un pack que cite
  referencias con dígitos); `R9-770` con el refresh en vuelo (la medida real es la de jest); `R9-815` (¿diseño?).
- **Visto y sin entrada:** con WEB, la tarjeta «Continuar escuchando» nombra «Romans 16:25» y la voz va a 14:24 (emu3,
  por lectura es a propósito); «Atrás» con el inmersivo abierto tarda 1,5 a 3,5 s con audio sonando (emu1).

## De la sesión 202 (la ola 9)

Detalle: `detail/S202-ola9.md`. Las líneas nuevas salen de «No medible en jest» de cada carril
(`_scratch/S202-sondas/d*-parcial.md`) y de «No miré» de los revisores (`rev*-parcial.md`). En `fix/s202-ola9`, salvo
el dinero y la reconexión, que viven en sus ramas aparte. La 202 no usó el emulador: lo NO medido de la 201 sigue en su
sección, abajo. Cada línea: qué hacer → qué mirar → qué se espera.

- **Medido en la 203** (`detail/S203-emulador-ramas.md` §2 a §4; no repetir): la compuerta E1 a E6 de la reconexión, el hueco y 5b del dinero, y de esta lista `R9-794` (sepia), `R9-798`, `R9-799` y `R9-789`.
- **Notificaciones (`R9-795`, `R9-796`, `R9-802`, `R9-806`):** que el teléfono falle a mitad de una ventana, o que
  falle el `multiSet` del ON (no se provoca en el aparato; los caminos R y L de `R9-795` piden además esa falla) → la
  clave queda en OFF y 0 avisos, también tras el refresh (dN4). Un ON que falla desde Ajustes → hoy, rechazo no
  manejado y ningún aviso al usuario (`R9-806`; revN no miró el toast). G (`R9-802`) y el 3.er productor de `R9-795`
  por la pantalla: solo medidos en el servicio y leídos (revN).
- **El lector y el audio (`R9-797`, `R9-794`, `R9-798`, `R9-799`, `R9-803`):**
  - `R9-797`: un fallo real de SQLite (base ocupada o sin inicializar) → el conteo se relee al cambiar de capítulo
    (dL3); un 0 real en un pack descargado (KJV, BSB, RV1909, SSE1569) al que le falte un capítulo (revL: no tenía los
    packs).
  - `R9-794`: en sepia, la fila que suena con una palabra encendida → las palabras de Jesús en rojo y la palabra
    encendida con la tinta del texto (los píxeles rojos, como en la 201); que los tramos anidados de más no muevan ni
    recorten la fila (por lectura, dL3). Sin medir (revL2): el contraste de la fila seleccionada o «llegaste aquí»
    mientras suena; que el `charIndex` del motor caiga sobre `verse.text` (previo).
  - `R9-803`: el rojo sobre un resaltado en el tema «sistema» oscuro y en los temas que no fueron noche ni papel
    (revL3 midió esos dos; dL3 no midió «sistema» oscuro).
  - `R9-798`: tras un re-sync sonando, el botón plegado dice «Pausar audio» desde que arranca la voz, y un toque pausa,
    no reinicia (dA). El orden real del `onStopped` viejo contra el speak nuevo (`Speech stopped callback` contra
    `Attempting to speak`): tras una ✕ o un load, el stop tardío ya no deja `isPaused` en true (dA). W1: tocar el botón
    en el ~1 s entre «Loading new chapter for audio» y «Play button pressed» del re-sync → un solo «Attempting to
    speak» (en la base, dos; dA). **El residuo:** qué rama de la guarda corre en el aparato (render antes o después del
    temporizador de 100 ms); si el temporizador gana, el versículo se lee dos veces, igual que la base (revL3, P5, por
    lectura: React 19.2 y RN 0.86 con la nueva arquitectura). Los botones del lector durante un arranque real lento
    (dL3). Sin mirar (revL3): la carrera entre el restaurador del arranque en frío y «Continuar escuchando»; el orden
    de render del botón plegado del mini.
  - `R9-799`: con la lista [Juan 3:16, Juan 3:17, Romanos 8:28] sonando, el inmersivo pasa a 3:17 con la voz y se
    queda ahí mientras suena Romanos (dA). «Atrás» con el inmersivo abierto → un toque del botón físico lo cierra (no
    reproducido en jest; en emu2 el aparato iba lento). Sin medir (revA): una lista de otra versión con renumeración
    real (Ro 16:25 ↔ 14:24) en el inmersivo: por lectura, sigue por número y no se mueve solo si ese número no está en
    la pantalla; la pausa al pasar a segundo plano durante el arranque.
- **Contenido (`R9-789`, `R9-801`):** la muestra de voz en español → el TTS dice «amó» con acento final (dW, dC7);
  «(cf. Lucas 24:27)» en la intro del Hilo profético y en su guía, y cómo lo lee TalkBack (revC); Jn 5:39 (en)
  recortada y entre comillas en la pantalla final del Hilo profético. `christConnections.cardSubtitle` no tiene
  consumidor: no se ve en ninguna pantalla.
- **Dinero, rama aparte (`R9-135` P1 y P2 en `fix/s202-r9135-p1p2`; `R9-809`):** los pasos del §2.1 del detalle, con
  una compra de prueba y su reembolso y el OK de Victor en el momento; si Victor quiere A y B2, entran ANTES de medir
  (revD). Lo primero: 5b y 5c con N **en frío** (cuenta en sesión, compra como anónimo con un build sin P1, actualizar,
  frío) → `logIn`, el restore silencioso en logcat (`restorePurchases has been called`) y los extras; el parpadeo en
  frío entre el `logIn` y el restore; el hueco real (modo avión con el caché de RevenueCat borrado: sin `logIn`; con
  red, el frío siguiente enlaza); el tiempo que P1 agrega al arranque y si `getAppUserID()` contesta antes de que el
  SDK termine de configurarse; el `logIn` de P1 con la red cortada (revD: sin plazo, la compra da «Timed out» a los 30
  s, sin cobrar). BLOQUEADOS: la fila 6 de P2 (una cuenta de Google nueva) y «6 en otro aparato con otra cuenta de
  Play». La raíz 151 real (proceso muerto con el `logIn` en vuelo; frío con la otra cuenta en sesión) también va al
  AVD; la fila 4 queda en jest (no se cronometra a mano). Sin mirar (revD): la hoja montada durante P1; U con una compra
  viva; qué hace RevenueCat con un recibo cuyo dueño es una cuenta (transferir, tomado de D6); web e iOS.
- **Sync, rama aparte (`R9-126` la reconexión en `fix/s202-r126-reconexion`):** la compuerta E1 a E6 de revS (§2.2 del
  detalle; código temporal con la línea de log `[R126]`): E1 corte largo (el doc y la pantalla en N2, Ajustes
  «Sincronizado»); E2 corte de 3 s (¿aparece `cache=true`?); E3 wifi sin internet en la base y con el parche (base: el
  doc en W; parche: N2); E4 `true` en línea (los milisegundos hasta `cache=false`); E5 reposo; E6 el proceso muere con
  la cola retenida (ningún `set` antes del primer `cache=false`). Falla si un `cache=true` posterior al servidor no
  trae `cache=false` en 60 s con una escritura confirmada en ese rato. No medible en jest (dS3): el orden real entre el
  flush de NetInfo y la entrega en RNFirebase nativo; los docs «limbo» en línea (la forma de `R9-124`). Sin mirar
  (revS): el SDK de Android (solo el web), iOS, el flush periódico con temporizador, la base real de H1 y de V5 (el
  mock no tiene la cola de mutaciones del SDK), y un push en vuelo al caer (la pieza 3 de `R9-126`, sigue abierta).
  `R9-793` y `R9-790` (solo prueba) no tienen paso de aparato: `R9-793` es de laboratorio (revS).
- **Observaciones (sin entrada; reproducir antes de abrir un id):**
  - De las observaciones de la 201 (su sección, abajo, queda como estaba), ya tienen id: el botón del mini tras un
    re-sync (`R9-798`), el inmersivo que no sigue a la voz (`R9-799`; «Atrás», no reproducido), el conteo de `R9-783`
    sin reintento (`R9-797`), el ON repetido que falla (`R9-795`), el guardado del ON que falla (`R9-796`) y
    `FALLBACK_VERSE` sin guarda (`R9-800`); las dos citas dudosas de dC6 se resolvieron dentro de `R9-789`.
  - `update*Hour` y `refresh*` que caen a mitad dejan la clave en ON con 4 avisos (dN4, medido en el servicio; previo:
    dN3 no tocó `schedule*Now`).
  - Dos lecturas fallidas del conteo de `R9-797` con el lector quieto dejan la lista hasta el próximo cambio (dL3,
    residuo declarado).
  - Con lo resuelto en el motor viejo todavía en la cola del nuevo y el respaldo del otro con W llegando a los dos, el
    viejo (oculto) sigue mostrando [resuelto, W] (dS3, medido en una variante descartada de la sonda de `R9-793`;
    cotejar con `R9-781` y `R9-790`).
  - El contador «x / y» del inmersivo da `null` al cargar una cola de capítulo con el inmersivo abierto (revA2, sin
    investigar; igual antes de la ronda 2 de dA).
  - La puntuación al final de un trozo citado se tolera («Scriptures;...» pasa): heredada de `R9-765` y `R9-777`
    (revC, nota A).
  - Dinero, rama aparte: el comentario de `giftCodeService.ts` («initialize() logs in only to retry a pending link»)
    es falso con P1 (revD #11, sin tocar); con `linkUpgradedUser` antes, dos `logIn` del mismo uid, sin efecto en
    extras ni cobros (dD3); P1 borra el pendiente de beto al enlazar a carla, y si en el frío de beto
    `getAppUserID()` no contesta, beto compra para carla (revD #7: aceptar).

## De la sesión 201 (el emulador y la ola 8)

Detalle: `detail/S201-emulador-ola8.md` (§2, lo medido en el aparato). Las líneas nuevas salen de «No medible en jest»
de cada carril (`_scratch/S201-sondas/d*-parcial.md`) y de «No miré» de los revisores (`rev*-parcial.md`). En
`fix/s201-ola8`. Cada línea: qué hacer → qué mirar → qué se espera.

- **Medido en la 201 y PASÓ** (tachado en su línea de la 200 y de la 199): `R9-690` (el 1.º arranque sembrado, 7,94
  s y 2000 filas en `note_version_misses`; el 2.º, 0,75 s y el 3.º, 0,71 s, contra un control de 0,57 s con el otro
  emulador cargando; limpio, 0,49 s y las marcas huérfanas borradas; los «13 lotes» no salen en el log); `R9-772` (la
  ida y vuelta 16:25 ↔ 14:24 sonando y en pausa; el frío con WEB deja el mini reproductor en 14:24, solo con premium;
  el salto a un marcador RVR1960 16:25 con WEB va a 14:24); `R9-775` (dos toques a 0,6 s de abrir el modal, en un solo
  `adb shell`: una pantalla; reabrir navega; a 0,3 s el modal todavía no acepta toques); `R9-753` (el portapapeles; el
  APK sin los dos módulos, con la sonda del carril de docs); `R9-771` (la lista [Juan 3:16, Juan 3:17, Romanos 8:28] de
  Favoritos sigue al cambiar de versión con el botón de intercambio del lector; la fila marcada es la que suena en
  Juan); `R9-773` (la sigla 6,51:1 y el texto acompañante 5,04:1 en la apilada; la sigla 6,51:1 y el acompañante
  8,26:1 en columnas); `R9-135` 3B (los extras siguen tras entrar, tras HOME y en frío; el restore silencioso, en
  logcat). El SIGSEGV de `R9-764`: 0 en los 15 fríos de emu y emu2 (los N arranques, en el detalle).
- **NO medido en la 201** (sigue en su línea):
  - **Medido en la 203** (`detail/S203-emulador-ramas.md` §4; no repetir): `R9-799`, `R9-771`, `R9-798` (el residuo W1, medido), `R9-794` en sepia, `R9-789`, `R9-772`, `R9-778`, `R9-770`, `R9-774` en español y el orden de montaje de `R9-761`; `R9-773` no se puede provocar. Quedan `R9-777`, `R9-765` y `R9-774` en inglés.
  - `R9-771`: que el inmersivo abra en la fila que suena (con 3:17 sonando no se distinguió si abrió con el primer
    toque); ninguna fila marcada mientras suena Romanos (la interfaz va ~1 s atrás); el karaoke y el auto-scroll con
    alturas reales de fila.
  - `R9-773`: el enlace (en la fila leída no hubo una referencia enlazada a la vista).
  - `R9-772`: «Continuar escuchando» desde Inicio y su aviso (el toque reanudó la cola que el frío ya había cargado:
    no distingue); Hch 8:37 → 8:38.
  - `R9-770` y `R9-778`; `R9-774`, `R9-777` y `R9-765` en pantalla (se acabó el presupuesto de emu).
  - `R9-761`: la recreación con `font_scale` con los dos motores montados. Decide `R9-781` (§4 del detalle).
  - `R9-679` y `R9-680` (piden otra compra que la tienda tarde en contestar, un cambio de cuenta en medio y dos cuentas
    de Google en el AVD) y `R9-686` (pide un log nativo en `RNPurchasesModule`: código).
  - De `R9-135`: el parpadeo en pantalla entre el `logIn` y el restore (con una ráfaga de capturas); el alias en el
    panel desde el momento de entrar; los controles 3A y sin compra; «Restaurar» después; la línea `restore after
logIn failed`. BLOQUEADOS: el uid nuevo para RevenueCat y la fila 6 de la 146 en la misma sesión (piden una cuenta
    de Google nueva).
- **Nuevo de la 201, no medible en jest:**
  - **Notificaciones (`R9-779`, `R9-787`, `R9-788`):** dos toques muy rápidos al mismo interruptor (ON y OFF sin un
    render entre medio: el caso B de dN2) → queda en lo último tocado, sin «true con 0 avisos»; que el sistema real no
    dispare un aviso ya cancelado (la falla a mitad del ON no se provoca en el aparato).
  - **El lector y el audio (`R9-783`, `R9-785`):** con TalkBack, saltar a un marcador RVR1960 16:25 con WEB → dice
    «Romans 14:24»; un día de plan BSB de Marcos 9 que cambia a RVR1960 → sigue como lista (los packs no están en el
    repo).
  - **Sync (`R9-781`, `R9-782`, `R9-790`, `R9-791`):** el orden real de montaje y desmontaje de RN al recrear la
    Activity; una resolución empezada en la pantalla del árbol viejo que termina con el nuevo montado. De esto sale
    si `R9-956` sigue aceptado (hueco aceptado por ahora, Victor, 235) o se reabre: si el aparato muestra dos árboles
    montados a la vez (`R9-951` se arregló sin verlo en el aparato; Duet D17-13).
  - **Dinero (`R9-684`, `R9-709`, `R9-792`):** si el listener del SDK real entrega la foto vieja sin extras después del
    `logIn`, o un aviso tardío con la foto de otro cliente (la fila D de `R9-792`); a nombre de quién queda un restore
    pedido con un `logIn` en vuelo (`R9-593`); si un `logIn` real puede no volver nunca (la fila B de `R9-709`:
    «Procesando…» 30 s y el error, 0 cobros).
  - **Contenido (los 9 puntos de dC5 y `R9-789`):** las 40 líneas de parábolas y milagros sin comillas (título y
    frase), es y en; «The I Am Sayings of Jesus» en la lista de planes; la línea de Luz diaria de Josué 1:9 (en), más
    larga; «Y lumbrera» en el pie de Inicio, en el cierre de Tu camino y en la carga, en dos renglones; el recordatorio
    de Mt 4:4 (94 letras en es, 100 en en), plegado y desplegado.
- **Observaciones (sin entrada; reproducir antes de abrir un id):**
  - ~1 s tras un re-sync de versión sonando, el botón del mini reproductor dice «Reproducir audio» y un toque reinicia
    el mismo versículo (emu, 17:04:44 UTC, visto una vez).
  - El inmersivo no sigue a la voz (abierto en 3:16, siguió en 3:16 sonando 3:17) y «Atrás» no lo cierra al primer
    toque (emu2; el aparato iba lento).
  - «Atrás» desde Ajustes a veces vuelve al lector y a veces a la Biblioteca (emu).
  - En debug, la barra de LogBox («Open debugger to view warnings», el WARN de `ExpoSpeech.getVoices`) tapa la barra de
    pestañas (emu).
  - Por lectura: el conteo de `R9-783` que falla no se reintenta hasta otra lista (queda lista; dL2); un ON repetido
    que falla con la clave ya en ON queda en ON con 0 avisos hasta el próximo refresh (dN3; la pantalla no ofrece ese
    camino, dN2); si falla el guardado después de programar, el ON rechaza con la ventana entera y la limpia el próximo
    refresh (dN3); `restoreAfterLogIn` aplica su respuesta sin el chequeo de `R9-684` (dD2; revD2b lo midió igual que
    la base); el JSDoc de `extrasAnswers` justifica contar antes del dedupe con el listener, y la razón que fija la
    prueba es otra (revD2b, menor).
  - `FALLBACK_VERSE` del widget: literal (Jn 3:16), sin guarda (dC6).
  - El «…» de un carácter dentro de citas fuera de los planes de C3: `prophecies.finishedBody` es, Niños es y en, el
    quiz es y en (dC5). En Niños es la convención que fija su propia prueba. ¿Se extiende el punto 9?
  - La guarda de `R9-789` solo toma los recordatorios con la forma «cita (Libro c:v).» (revC5, A12): una línea futura
    escrita de otra forma no entra y el conteo sigue en 11.
  - Dos citas dudosas de dC6, medidas y sin número (dependen de la regla extendida de dC6, que decide Victor):
    `prophecies.finishedBody` (en), Jn 5:39 sin comillas y no literal; «Toda la Escritura habla de Él (Lucas 24:27)»,
    una paráfrasis. Detalle: `detail/S201-emulador-ola8.md` §5, punto 4.

## De la sesión 200 (la ola 7)

Detalle: `detail/S200-ola7.md`; las líneas, en «No medible en jest» de cada carril (`_scratch/S200-sondas/d*-parcial.md`)
y en «No miré» de los revisores (`rev*-parcial.md`). En `fix/s200-ola7` (con el carril LV, merge `a21abde8`; `npm run validate`
verde sobre `d5148976`). Nada medido en aparato. Cada línea: qué hacer → qué mirar → qué se espera.
Primero lo que cierra la app y lo que pide build nativo.

- **Build nativo (uno limpio sirve para los tres):**
  - **`R9-764`, los N arranques en frío (la prueba de regresión del backport #4637):** build nativo limpio (la caché
    `.cxx` de `node_modules/react-native-screens` queda vieja; tras `npm install`, el `postinstall` aplica
    `patches/react-native-screens+4.26.2.patch`: los 4 archivos de `node_modules` iguales a los de 4.28.0) → ≥100
    arranques en frío en debug y ~200 en release (en el AVD, compilar con `-PreactNativeArchitectures=x86_64`), antes y
    después del parche → ningún tombstone con `MountingCoordinator::pullTransaction` (antes: 1 de 2 en la 194f, 2 en
    unos 20 en la S138); y Crashlytics sin eventos nuevos del SIGSEGV. Qué basta para cerrar `R9-764` lo decide la regla de
    severidad de Victor en la entrada.
  - ~~**`R9-753` (la C):** el APK release ya no lleva `@react-native-community/slider` ni `@react-native-clipboard/clipboard`
    (el autolinking de Expo enlazaba las `devDependencies` raíz) → ninguno de los dos en el APK; el portapapeles sigue
    andando (usa `expo-clipboard`).~~ (medido en la 201: ninguna clase de los dos en los `classes*.dex` de los APK
    release y debug, sonda del carril de docs; el portapapeles copia y pega, emu; `detail/S201-emulador-ola8.md` §2)
  - ~~**`R9-690`, el arranque con 2000 notas «unknown»:** sembrar con `_scratch/S194g/siembra-r690.cjs.txt` y medir cada
    arranque en frío por separado → el 1.º consulta las 2000 y escribe 13 lotes en `note_version_misses`; el 2.º no
    consulta ninguna: el tramo de «Creating database tables» a «Database initialized» vuelve a unos 0,3-0,4 s (antes,
    6,05 s); el log sigue diciendo «2000 left unknown».~~ (medido en la 201: el 1.º, 7,94 s y 2000 filas; el 2.º, 0,75
    s y el 3.º, 0,71 s, contra un control de 0,57 s; los «13 lotes» no salen en el log) Después de instalar otra
    versión, una pasada completa más (sin medir).
- **Pierde datos:**
  - **El motor viejo y el nuevo (`R9-761`):** el orden real de montaje y desmontaje de RN al recrear la Activity (con
    `font_scale`, como `R9-711` en la 194g) → la edición hecha al recrear llega a la nube, sin subida doble.
- **Pierde pantalla o avisos:**
  - **La doxología en la voz (`R9-772`):** ~~escuchar Romanos 16:25 en RVR1960 y cambiar a WEB → la voz sigue en 14:24;
    volver a RVR1960 → 16:25; cerrar y abrir en frío → el mini reproductor en el versículo reubicado~~ (medido en la
    201, sonando y en pausa; el frío, solo con premium); «Continuar escuchando» desde Inicio y su aviso, igual (sin
    medir en la 201: no se distinguió del frío); ~~el salto a un marcador de audio guardado en RVR1960 16:25 con WEB →
    14:24~~ (medido en la 201) o Hch 8:37 con WEB → 8:38 (sin medir). El anuncio de accesibilidad ya nombra el versículo
    al que va la voz (`R9-785`, arreglado en la 201; TalkBack, sin medir).
  - **El lector con una lista sonando (`R9-771`, L3, el inmersivo):** ~~con [Juan 3:16, Romanos 8:28] sonando, cambiar
    de versión en Juan 3 → la lista sigue; la fila marcada es la que suena~~ (medido en la 201 con [Juan 3:16, Juan
    3:17, Romanos 8:28] de Favoritos y el botón de intercambio del lector: la lista sigue; la fila marcada es la que
    suena en Juan) (ninguna mientras suena Romanos: sin medir); el inmersivo abre en esa fila (sin medir: no se
    distinguió); el karaoke y el auto-scroll con alturas reales de fila (sin medir; el karaoke activo pierde la letra
    roja: `R9-794`).
  - ~~**El doble toque del devocional (`R9-775`):** dos toques a unos 100 ms en «Crear un devocional» mientras el modal se
    desliza → una sola pantalla; volver y reabrir → navega.~~ (medido en la 201: dos toques seguidos a 0,6 s de abrir
    el modal, una pantalla; a 0,3 s el modal todavía no acepta toques; reabrir navega)
  - **El contraste en sepia (`R9-773`):** la fila que se lee en voz alta en sepia, con la versión acompañante (apilada y
    en columnas) → el enlace (sin medir en la 201) y ~~la sigla~~ se leen sobre el tinte dorado (medido en la 201: la
    sigla 6,51:1 en las dos disposiciones; el texto acompañante 5,04:1 apilada y 8,26:1 en columnas).
  - **Notificaciones (`R9-770`, `R9-778`):** encender un aviso justo al volver a primer plano → queda programado (no true
    con 0 avisos); con el permiso negado, encender un tipo que no es el Versículo del día → el aviso genérico, no el del
    versículo.
  - **Textos y contenido (`R9-774`, `R9-777`, `R9-765`):** las citas cambiadas, en pantalla y en los dos idiomas: las
    más largas de «Cristo en este pasaje» (2 Co 4:16, 1 P 3:15, Sal 42:11, 2 Cr 7:14), las notas que perdieron las
    comillas (`colossians-3-15`, `jeremiah-33-3`), Orar la Escritura (Salmos 86, 90, 102 y 142), Datos («Counselor»,
    «Harmagedon», `gods-costly-gift`, `a-denarius`), el Hilo profético y su plan, y los días de los planes temáticos con
    «…» (He 11:7, 11:8, 11:17, Stg 5:7, Ef 4:32).
- **Antes del próximo deploy web** (no en el push): GET de `web.sqlite` publicado en Pages (con `?t=` y
  `Accept-Encoding: identity`) → su sha256 es el de `web/packs/web-bootstrap.json` (`f5f7e3b8…`, 31098 versículos). La
  copia local `C:/projects/_pages_pub/packs/web.sqlite` es `21c7e4b9…`, 31095 versículos, sin la doxología: si lo
  publicado es esa, WEB en la versión web no tiene Ro 14:24-26 y hay que republicar. Junto con la condición de `R9-750`.

## De la sesión 232 (`R9-945`, el tope en la interfaz)

Pide un APK debug nuevo (el del AVD libre es de 2026-09) y una app SIN cuenta (una nota de 200 000 caracteres de
prueba no puede llegar a Firestore de producción). La nota larga se siembra en la base local, no se teclea.

- ~~El aviso bajo el editor de notas del lector con el teclado arriba: ¿se ve, o lo tapa?~~ (medido en la 235,
  AVD-A: se ve, rojo, y «Guardar» queda deshabilitado; `_scratch/S235-avd-A/`)
- ~~El toast de «La nota tiene… el máximo es 200 000» (`notes.tooLong`) sobre la hoja abierta (lector, resaltados),
  el de lectio, que es otro («Con tu oración, la nota de este versículo tendría…», `lectio.noteTooLong`), y el de la
  hoja de colecciones en 200.~~ (medidos: colecciones y lectio en la 233; la galería en la 235, AVD-A, el toast sobre
  la hoja; el de lectio sale cortado: ver la 235)
- ~~Pegar 200 001 caracteres en el editor: que nada recorte en silencio y que «Guardar» quede detenido.~~ (medido en
  la 235, AVD-A: dice 200 001, nada recorta, «Descartar» no deja nota)
- ~~Una nota sembrada por encima del tope: se abre entera, se acorta y se guarda, y se borra.~~ (medido en la 235,
  AVD-A, con 200 010: se abre, se bloquea al alargarla, se acorta, se guarda y se borra; nada en la cola)

**Corrido en la sesión 233** (AVD `Pixel_9_Pro`, instancia de solo lectura, APK debug nuevo de `81b2bcb5`, app SIN
cuenta; receta y evidencia en `_scratch/S233-avd/`). Nada llegó a Firebase: `rk` 4 × ok antes y después, sin
`@sync_queue_v1`, Ajustes sin cuenta, ninguna línea de Firestore en el logcat.

- **Visto:** lectio (el toast nuevo de D9, «La nota de este versículo es demasiado larga para añadirle tu
  oración…», que sale CORTADO: el toast muestra 6 líneas como máximo); colecciones en 200 («Este versículo ya está
  en 200 colecciones…», «Nueva» sigue en el campo; quitar una y añadir, sin toast).
- **No alcanzable:** el aviso bajo el editor del lector, el toast de la galería, pegar 200 001 caracteres y la nota
  sembrada por encima del tope. Las hojas no tienen scroll ni tope de altura: con una nota de más de una pantalla, el
  aviso y los botones quedan fuera (`R9-953`). Y el editor del lector se cerró solo dos veces con una nota de unos
  200 000 caracteres (`R9-954`). Quedan para después de esos arreglos (alcanzados y medidos en la 235:
  ver «De la sesión 234»).

## De la sesión 234 (para la 235: el AVD; Victor: «lo en vivo, a la 235»)

Pide un APK debug nuevo de la rama de la 234 (`fix/s234-restore`, `bc77f5fd` o posterior). Lo de notas y
colecciones, SIN cuenta, como en la 233 (receta y evidencia en `_scratch/S233-avd/`; nada debe llegar a Firebase).
La espera de `R9-949` pide una cuenta: la cuenta Google del AVD es la de Victor, así que qué cuenta y qué respaldo
se usan se deciden con él antes (lo restaurado con cuenta sube a Firestore de producción).

- ~~**`R9-953`, F1** (P3): en un teléfono bajo con teclado (menos de unos 489 dp sobre el teclado; probar con un AVD
  de pantalla chica o con la fuente del sistema grande), ¿el título y la X del editor del lector salen por arriba?
  Si sí, el aspecto lo decide Victor (CONTINUAR §8).~~ (medido en la 235, AVD-A y AVD-C, `wm size` con la densidad
  480; `_scratch/S235-avd-A/informe-A.md` §4 y `-C/informe-C.md` §3: a 767 dp, 435 dp sobre el teclado, el título y
  la X quedan bajo la barra de estado y la X no responde (dos toques); «atrás» cierra; a 817 dp se ven y la X cierra;
  umbral ~470 dp sobre el teclado, deducido; la fuente grande, sin probar. Victor: arreglar con D18; ver la 235)
- ~~**`R9-953`, F2** (P3): nota de 100 000 caracteres, abrir el editor del lector con el teclado arriba e intentar
  llegar al pasaje y a los chips sin cerrarlo. El número del tope del campo (`NOTE_FIELD_MAX_SHARE`) se ajusta en
  el aparato.~~ (medido en la 235: AVD-A sin el arreglo, AVD-C con el de Duet D16, `ee4c700a`, el tope contra el alto
  real del overlay; `_scratch/S235-avd-C/informe-C.md`: a 952 dp con teclado, el campo 333 → 216 dp, la franja para
  el dedo 19 → 136 dp y los chips a la vista al abrir; a 767 dp, 268 → 160 y 0 → 76; sin teclado, igual que antes;
  los chips navegan con el teclado arriba. Al reabrir, un cuadro de ~0,3 s con el alto anterior: ver la 235)
- ~~**`R9-953`**, lo general: las tres hojas (lector, galería, colecciones en 201) con una nota o una lista larga, con
  y sin teclado: título, X, aviso del tope y «Guardar» / «Listo» a la vista.~~ (VISTO en la 235, AVD-A, con una nota
  de ~200 000; la de 200 008 se guardó; `_scratch/S235-avd-A/`)
- ~~**`R9-945`**, lo que el AVD de la 233 no alcanzó: el aviso bajo el editor del lector, el toast de la galería, pegar
  200 001 caracteres y la nota sembrada por encima del tope (que se abre, se acorta, se guarda y se borra).~~ (medido
  en la 235, AVD-A: ver la 232. El toast de lectio de D9-1: 6 líneas, se corta «…vuel[ve a intentarlo.]»; el número
  199 939 sí se ve; sigue VISTO)
- ~~**`R9-954`**: con el arreglo de `R9-953`, abrir, escribir una letra y cerrar con notas de 20 000, 100 000 y
  200 000: ¿se repite el SIGABRT? Perfetto (las secciones `parse` de live-markdown, la medida del texto y
  `ShadowTree::commit`), `dumpsys gfxinfo`, y lo mismo con un `TextInput` normal en una rama de prueba (plan de
  `_scratch/S234-duet/D13-vuelta/informe-D13.md`).~~ (medido en la 235, AVD-B en `Medium_Phone` y AVD-C en
  `Pixel_9_Pro`; `_scratch/S235-avd-B/informe-B.md` y `-C/informe-C.md`: lo dispara UNA tecla con 100 000 o más y
  la pantalla de Inicio montada: 100 000, SIGABRT `ShadowTree.cpp:324` en 5 de 6 a los 38-43 s; 200 000, 6 de 6 a
  los 79-82 s; 70 000 sobrevive 3 de 3. Perfetto con 200 000: 1 021 `Constructing StaticLayout` de ~57,6 ms en el
  hilo JS y un commit de Fabric por cuadro en el principal, de Inicio. Sin Inicio o con las animaciones del sistema
  en 0, 0 cierres; con un `TextInput` normal, lo mismo: el markdown no es la causa. Victor: «Pausar Inicio oculto»;
  ver la 235)
- ~~**`R9-949`**: con cuenta, importar un respaldo y medir cuánto tarda «Conectando con tu cuenta…» hasta el primer
  snapshot (los 15 s del plazo son razonados, no medidos); cómo se ven esa fila y el párrafo del diálogo de
  reiniciar sin red (`cloudUnconfirmed`).~~ (medido en la 235, `Pixel_9_Pro_Prueba` de solo lectura, la cuenta
  Google del AVD, un resaltado de prueba borrado al final; `_scratch/S235-avd/`, `r949-tiempos-*.txt` y las
  capturas `r949-*`: con red, «Importando…» → «Datos restaurados» en ~1,4 s sin llegar a ver «Conectando…», un
  PISO; sin red, «Conectando con tu cuenta…» ~16-18 s y el párrafo completo, VISTO (`r949-11-final-sin-red.png`).
  La latencia con datos: ver la 235)

## De la sesión 235 (para la 236)

La evidencia de la 235: `_scratch/S235-avd-A/` (notas y colecciones; F1; F2 sin el arreglo), `-B/` (`R9-954`: las
corridas, Perfetto y el arnés), `-C/` (F2 con el arreglo; la variante con `TextInput`) y `S235-avd/` (`R9-949` con
cuenta). Lo de notas, SIN cuenta, como en la 233. Lo que se haga con cuenta se decide antes con Victor (la cuenta
Google del AVD es la suya y lo restaurado sube a Firestore de producción). RECETAS de la 235: para cortar la red con
el dev client, solo el DNS (`private_dns_*`): `svc wifi disable` deja la pantalla roja (no llega a Metro). El
emulador comparte el portapapeles con Windows: revisar las capturas (la barra de Gboard) antes de compartirlas.

- **La cuenta Google del AVD (`Pixel_9_Pro_Prueba`), la próxima vez que se abra:** quedó en la nube la lápida del
  resaltado de prueba de Salmo 117:2 (`R9-949` en vivo, 235); el estado final de la nube es DEDUCIDO (cola vacía y
  cursor avanzado), no leído. Mirar que ese resaltado no exista y que los datos de antes (1 favorito, 5 notas,
  1 resaltado y 1 carta) sigan. (En la 236 no se pudo mirar: la app de ese AVD no tenía sesión con la cuenta; pasa
  a la 236, abajo.)
- ~~**`R9-953` F1, con el arreglo de Duet D18** (236): con teclado, a 767 dp (`wm size 1280x2300`, densidad 480) y en
  una pantalla de 1080x2400 a densidad 480 (800 dp; sin el arreglo no se da: AVD-D, 235; que siga bien): el título y la X a la
  vista y la X cierra; la hoja no pasa del overlay; el mínimo del campo baja en pantalla baja. Los dos números (el
  tope de la hoja y el mínimo del campo) se ajustan en el aparato. Al final, `wm size reset` y `wm density reset`.~~
  (medido en la 236, `_scratch/S236-avd-F1-d18/informe-F1-d18.md`, contra la base del mismo día: a 767 dp la hoja
  35–435 dp, título y X a la vista, la X cierra al primer toque, franja 77 dp, chips al alcance; a 800 dp, idéntico
  a la base. Los números, como los calculó D18: no hizo falta ajustarlos)
- ~~**`R9-954`, con «Pausar Inicio oculto»** (Duet D19, 236): repetir las corridas de la 235 con 100 000 y 200 000 (una
  tecla con Inicio montado; el arnés, `_scratch/S235-avd-B/corrida.sh.txt`): ¿0 cierres? Perfetto: ¿0 commits de
  Fabric por cuadro con Inicio oculto? Y la CPU del hilo principal con Inicio montado y oculto (`R9-959`: hoy 15-22 %
  en cualquier pantalla, 2-3 % sin Inicio), idealmente en release: lo de la 235 es debug en el emulador. El umbral
  depende de la CPU del aparato (70 000 ya sobrevivía).~~ (medido en la 236, `_scratch/S236-avd-954/` y
  `_scratch/S236-release/`: en debug, 3 de 3 vivas con 100 000 y 3 de 3 con 200 000 (la base del mismo día, 6 de 6
  SIGABRT), 0 commits por cuadro y el hilo principal en 4-5 % (base 21 %); en release, sin D19 60 commits/s y 8-10 %,
  con D19 0 y 2,2 %. En un teléfono real, sin medir)
- **`R9-949`, la latencia real:** con una cuenta con datos, cuánto tarda «Conectando con tu cuenta…» hasta el primer
  snapshot; lo de la 235 (~1,4 s, sin llegar a ver la fila) es un piso. La evidencia de la corrida sin red no separa
  si el DNS se cortó con la vista ya al día: el caso de Fable H2 (Duet D17-12 b: cortar la red con la app al día e
  importar enseguida; ¿confirma al instante o espera?) queda para mirarlo si se repite. La cuenta y el respaldo, con
  Victor. (H2: preparado en la 236 y no corrido; ver la 236)
- **`R9-953`, el cuadro de ~0,3 s del tope al reabrir** (P3 de pasada, inocuo): al reabrir la hoja con el teclado,
  un cuadro con el alto anterior del tope antes de ajustarse (`_scratch/S235-avd-C/informe-C.md`, las ráfagas
  `c4-reabrir*`). Mirar si sigue con el arreglo de F1. (Medido en la 236: sigue, ~0,4-0,8 s, y a 767 dp cambió de
  forma; a Duet D23: ver la 236)
- **`R9-956`** (Duet D17-13): hueco aceptado por ahora (Victor, 235); la mirada de `R9-781` (arriba, «Sync») decide
  si se reabre.

## De la sesión 236 (para el aparato)

La evidencia de la 236: `_scratch/S236-avd-F1/` (F1, la base del mismo día y el guion `f1.sh.txt`),
`S236-avd-F1-d18/` (F1 con D18 y las miradas chicas), `S236-avd-954/` (`R9-954` y `R9-959` en debug, base y
`d19/`; el arnés con `relanzar` arreglado y `lote.sh.txt`), `S236-release/` (`R9-959` en release, antes y con D19),
`S236-avd-chequeo/` (la cabecera, el aviso de lectio y el ensayo del corte por uid), `S236-avd-D23/` (el salto de la hoja al reabrir, con D23), `S236-prep-h2/` (el guion de
H2) y `S236-h2/` (H2, no corrido). Lo de notas, SIN cuenta y con el DNS cortado, como en la 233.

- **`R9-959` sobre `main` después del merge** (10 s, debug o release): con el lector arriba de Inicio, 0 commits de
  Fabric por cuadro. Lo medido en la 236 fue `076abb2d` (debug) y `7d80555a` + D19 (release); D22 tocó después
  `ShimmerEffect.tsx` (el barrido) y solo lo cubre jest.
- **`R9-949`, el residuo H2 (Fable H2: sin red y el SDK sin notarlo), con la cuenta Google del AVD, de Victor**
  (Victor: «sí, H2 con el corte por app»; en la 236, «Dejarlo para otra sesión»). En `Pixel_9_Pro_Prueba`: desinstalar
  la app de Play, instalar el APK debug, entrar con la cuenta (con el sí de Victor en esa sesión), y el guion
  (`_scratch/S236-h2/h2.sh.txt` sobre `_scratch/S236-prep-h2/corrida-h2.sh.txt`) con los textos de la interfaz en
  inglés si la app queda en inglés. El corte, por uid y en ese orden: `cmd connectivity set-chain3-enabled true` y
  después `set-package-networking-enabled false com.eternalstonebible.app` (al revés destruye los sockets: no mide
  H2); se deshace con `true` y `set-chain3-enabled false`. El corte va DESPUÉS del selector de archivos, con el
  diálogo «Importar y reemplazar» a la vista, y el toque enseguida. La lectura del resultado, en la tabla del §3 de
  `_scratch/S236-prep-h2/informe.md` («no mide H2» no es «H2 descartado»).
- **En la misma apertura, lo de la 235:** que el resaltado de prueba de Salmo 117:2 no exista y que los datos de
  antes sigan (arriba, 235).
- ~~**`R9-953`, el salto de la hoja al reabrir, con el arreglo de Duet D23** (si entra): a 767 dp y a 952 dp, cerrando
  con y sin teclado, que al subir el teclado el título y la X no salgan de la vista; cuánto dura el campo alto a
  952 dp; si el overlay sin teclado mide lo mismo que la ventana (si no, el arreglo no actúa y queda lo de D18); que
  bajar el teclado con «atrás» no haga crecer la hoja de golpe. El método: las ráfagas `screenrecord` de
  `_scratch/S236-avd-F1-d18/rafagas/`.~~ (medido en la 236 con D23, `f9f807a8` y `22c33407`;
  `_scratch/S236-avd-D23/`: el primer cuadro ya es la hoja de la ventana, 8 de 8; a 952 dp el campo alto, 0,17-0,27 s;
  a 767 dp el título y la X siguen saliendo por arriba 0,13-0,22 s, y con el panel de emojis 0,21-0,24 s; «atrás»
  con nota corta no salta. Mejorado, no eliminado: VISTOS 236)
- **`R9-959`, a ojo:** el salto del brillo a 0,3 al EMPEZAR el deslizamiento hacia una ruta `features/*` (el
  revisor de D19: sutil, la opacidad del halo); el brillo que vuelve al volver a Inicio (VISTO en debug y en release
  por los commits, no a ojo). Y con la app en segundo plano e Inicio a la vista, ¿Android deja de dar cuadros?
  (DEDUCIDO que sí; el foco no mira `AppState`).
- **`R9-954` con audio** (el revisor de D19): `AudioWaveform` (el reproductor expandido, mientras suena) hace un
  commit por cuadro: si el cierre vuelve con una nota de 100 000+ y el audio sonando, es esa carrera.
- **`R9-954` y `R9-959` en un teléfono real** (sin medir; lo de la 236 es el emulador x86_64 sobre una CPU de
  escritorio): el umbral de `R9-954` depende de la CPU; el costo de `R9-959` sería mayor (DEDUCIDO).
- **La cabecera del lector a letra 2,0**, en otro idioma (`flexShrink` en el texto; medido solo en español:
  «Siguiente» al 0,60 a 360 dp, legible). Sin medir en otro idioma. (D24-C, por cálculo: a 320 dp «Siguiente» ~13,6 dp; Victor y el asesor, sí,
  237: se queda así.)
- **El pintado por versículo con muchos versículos** (Duet D25-2, CORRIDO en jest, el costo en el aparato solo
  LEÍDO): desde D24-A cada versículo hace su propio commit del lector (3 commits donde antes había 1). Aplicar un
  color a ~50 versículos (o a un Salmo 119 entero) y mirar si la barra y el desplazamiento se traban. Si pesa,
  juntar los cambios y publicarlos una vez por cuadro. **Medido en la 237c** (debug, DNS cortado; VISTOS 237c): 49
  versículos, 62 s; no se traba, el desplazamiento a ~45 ms por cuadro mientras pinta. Falta en release.
- `R9-954` y `R9-959` ya están arreglados: lo de esta lista (la medida sobre `main`, el audio, el teléfono real) son
  comprobaciones de lo arreglado, sin marca 📱 EN VIVO (Duet D26-14).
- **`R9-956`** (Duet D17-13): sigue como en la 235.

## De la sesión 237c (para el aparato)

Lo medido, en `_scratch/S237c-avd/informe.md` y `detail/S230-reglas-lww.md` §14. Sin medir:

- ~~**«Ver» de UN logro abre su detalle** (`28d9faca`): desde el lector, Buscar y Lectio; «atrás» con el detalle
  abierto lo cierra; volver a la pestaña no lo reabre.~~ VISTO en la 237d.
- ~~**Las ventanas del reproductor retienen el aviso** (`03f55623`): con el temporizador de sueño, la cola o las voces
  abiertos a los 5 s, no sale; al cerrarlas, sale (antes quedaba detrás del velo, VISTO).~~ VISTO en la 237d (las tres).
- ~~**El aviso de logros a letra 2,0 con 2 nombres**~~ VISTO en la 237d: entra entero.
- **El pintado de ~50 versículos en release** (VISTOS 237c: 62 s en debug con el DNS cortado; ¿cuánto es la red y
  cuánto la cadena en serie?), y contra un APK anterior a `28105c19` para comparar.
- **Las pestañas en otra marca** (fuente distinta de Roboto; Duet D29: ±5-10 % de ancho) a letra 1,3 y 2,0.

## De la sesión 237d (para el aparato)

Lo medido, en `_scratch/S237d-avd/informe.md` (fases 1 y 2) y las corridas `q1`-`q7` del principal
(`notas` en §15 de `detail/S230-reglas-lww.md`). Sin medir:

- ~~**El pintado de ~50 versículos en release,** rama y `main` alternadas, con video~~ Medido en la 237e: de golpe,
  ~10 s en las dos (con un juego abierto en Windows; VISTOS 237e).
- ~~**La rama siguiente (aspecto)** a letra 2,0~~ VISTO en la 237e (§16).
- ~~**Las voces y el mini reproductor encimado**~~ VISTO en la 237e sobre la rama (`main` + aspecto): con `PAUSA=1`,
  sí (VISTOS 237e).

## De la sesión 237e (para el aparato)

Lo medido, en `_scratch/S237e-avd/informe.md` y `_scratch/S237e-avd2/notas.md.txt`. Sin medir:

- **Un toast dibujado dentro del lector inmersivo** (oculta la barra de estado): el único que se pudo provocar, el
  aviso de logro, espera a que se cierre.
- **Los toasts con el inset en iOS** (sigue en 60; no hay aparato).

## De la sesión 238 (para el aparato)

Nada nuevo: `R9-957` y `R9-958` son del motor y se midieron en jest (`detail/S230-reglas-lww.md` §17). Lo que sigue
pidiendo aparato es de antes: los dos árboles montados a la vez (`R9-781`), de donde cuelgan `R9-956` y el residuo
de `R9-958` con dos motores.

## De la sesión 239 (para el aparato)

Nada: la sesión hizo la auditoría de producción (`detail/S230-reglas-lww.md` §18; 0 hallazgos), que no es de
aparato.

## De la sesión 240 (para el aparato)

`R9-240` se midió en el AVD contra los emuladores (`detail/S230-reglas-lww.md` §19; el montaje, en `RECETAS.md`).
Queda, sin bloquear el arreglo: la misma sonda con la red y un teléfono REALES (la latencia simulada en el proxy dejó
el listener en caché), el caso D (el `removed` de mi eco bajo el piso) con 0 docs en la vista, y la tasa en un build
release. Después del arreglo de la sesión de sync, la sonda no alcanza (no usa el motor): si el arreglo depende del
orden, medir el motor mismo en el AVD con una vista grande.

## De la sesión 241 (para el aparato)

La sesión de sync de `R9-240` (`detail/S230-reglas-lww.md` §20). Todo se midió en jest, con el mock entregando en el
orden del puente; nada en el aparato. Queda, sin bloquear el merge:

- **(c) con el motor real:** en el AVD con una vista grande (1500 docs, el primer enganche), dos ediciones seguidas del
  mismo doc: no aparece «w2 | w1» en Conflictos. El arreglo (`e83368c3`) depende de que el `hasPendingWrites` del doc
  llegue a JS como dice la fuente del puente; la sonda de la 240 no usa el motor.
- **`R9-961` en nativo:** la copia del otro levantada antes de mi `set` que llega DESPUÉS de su ack (en la 240 llegó
  entre la llamada y la respuesta, B1 n300L). Con qué tamaño de vista y qué latencia pasa, y en un teléfono real.
