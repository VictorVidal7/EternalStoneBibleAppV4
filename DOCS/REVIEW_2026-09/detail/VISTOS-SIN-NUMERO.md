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
