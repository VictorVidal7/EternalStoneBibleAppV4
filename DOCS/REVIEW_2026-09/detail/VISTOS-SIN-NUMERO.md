# Vistos sin número

Desde la sesión 221 (decisión de Victor 5, CONTINUAR §5): un P3 visto de pasada NO se numera en `BUGS.md`; va aquí,
una línea cada uno, con la sesión, el archivo y si se midió o se leyó. Se numera solo lo que el propio arreglo empeora,
toda pérdida de datos y lo de camino común (P2 o más). Nada de esto bloquea el lanzamiento.

## De la sesión 221

- Lector: si varios versículos se colorean y uno rechaza, los anteriores ya guardados quedan sin pintar hasta reabrir
  (`app/(tabs)/verse/[book]/[chapter].tsx`, `handleApplyHighlight`; Duet, por lectura; como antes).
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
  corrida grande (Duet: 4 de 7 corridas en la base; sola pasa siempre).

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
  pierde la sangría de su primera línea en la app (C1); el «30» de `scope` sin prueba (revisor E).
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
