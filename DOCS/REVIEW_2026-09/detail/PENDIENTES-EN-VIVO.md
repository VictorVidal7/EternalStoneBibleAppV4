# Pendientes en vivo (método rápido, punto 6)

El archivo único de lo «no medible en jest». Una sesión de emulador cada dos olas; nada de esto bloquea. Cada línea
dice qué mirar y de qué hallazgo viene. Se tacha con la sesión que lo midió. Nunca el teléfono de Victor.

## De la 188b

- Pegar, el aviso a 2,0 y en español, el paseo de `R9-498` («(2/2)» arriba), «Reabrir», la Mesa y el toast de
  `R9-415` (ya con host desde `f3591bac`). Detalle: `detail/S188-revision-del-diff-s187.md`.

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
    (hecho en la 192e; `detail/S192e-emulador.md` §1), y recién entonces borrar `5e8f…` de Firebase: el diálogo quedó abierto, falta su toque;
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
- **Contenido bíblico (carril 21):** `R9-505`, la notificación (el cuerpo en español pasó de 76 a 90 caracteres);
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
