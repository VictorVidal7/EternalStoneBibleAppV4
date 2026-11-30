# Sesión 194 — triaje de los P3 abiertos

Rama `docs/review-s194`, desde `main` = `10c20fb7`. Fable 5.2 principal, esfuerzo `high`. Sin código: ni la app ni
las pruebas cambiaron. El método: `CONTINUAR.md` §7, «Cómo se baja de acá a cero», puntos 1 a 3, y la regla 1 del
triaje (los grupos A a E).

## 0. Cómo se hizo

- **Seis agentes de solo lectura** (`general-purpose`, `isolation: "worktree"`, sin verse entre sí), por área: sync
  viejo (Opus 5.5, 23), identidad y respaldo (Fable 5.2, 15), dinero (Fable, 14), la Mesa, notas y planes (Opus, 16),
  pantallas (Opus, 23) y contenido, legal e infra (Fable, 10). Reglas: `_scratch/S194-agente-reglas.md`. Informes:
  `_scratch/S194-triaje/a1.md` a `a6.md` (el `a3.md` es la tabla del mensaje final: su worktree se borró antes de
  copiarlo; el `a2.md` en disco es un parcial, y lo completo está en este detalle).
- **Un primer lanzamiento se cortó a los minutos** por el límite de 5 horas, sin nada en disco; se relanzaron nuevos
  al reiniciarse la ventana. El aislamiento del worktree rechaza escribir en el árbol principal: cada agente dejó su
  informe en su worktree y un bucle lo copió cada 20 s.
- **Todo es por lectura**, salvo lo que dice «corrido». Nada de la ola 4 se midió en vivo: solo jest. La compuerta de
  `fromCache: false` (`R9-126`, `R9-198`) sigue sin medir y bloquea publicar cualquier build.
- **Lo que releyó o corrió el orquestador:** las entradas enteras de los 20 hallazgos que se cierran acá y de los
  cinco «P2 por la letra»; los `grep` de `R9-702` (quién llama a `signOut`, `signInWithGoogle` y `deleteAccount`: solo
  `app/(tabs)/settings.tsx`; la Mesa no importa `useAuth` ni `prepAccount`); las tres sondas de «ya arreglado»
  (`R9-145`, `R9-616`, `R9-439`: dan lo esperado en `10c20fb7`; `notificationRescheduleSerialized.test.tsx`, 11
  verdes); y `R9-691`, `R9-499`, `R9-159`, `R9-551`, `R9-614` y `R9-699` contra el código.
- **Dónde el orquestador se apartó de los agentes** (siempre hacia lo más prudente): §4.

## 1. El conteo

|                       | antes | después |
| --------------------- | ----- | ------- |
| P1 + P2               | 4     | 4       |
| P3 abiertos           | 99    | 79      |
| P3 sin verificar      | 2     | 2       |
| abiertos (con `R9-1`) | 104   | 84      |
| aceptados             | 111   | 131     |
| hallazgos             | 710   | 710     |

P1 + P2 = 4 (`R9-126`, `R9-135`, `R9-136`, `R9-663`). Validador: 0 avisos y 0 errores.

**Después de las respuestas de Victor (el mismo 2026-11-29, §8): P1 + P2 = 6** (suben `R9-499` y `R9-691`), **75
abiertos de 710** (68 P3 abiertos, 2 sin verificar, 6 P2 y el aviso `R9-1`) y 140 aceptados. Los 101 P3 quedan así:
41 a la ola 5 (los 37 y el carril de contenido: `R9-677`, `R9-678`, `R9-491` y la pieza de Niños de `R9-503`), 22
aceptados, 7 fusionados, 26 esperan al emulador y 5 algo externo (se suma `R9-554`). La tabla de §3 ya lo trae; la
de abajo es la foto de antes de preguntarle.

Los 101 P3 (99 abiertos y 2 sin verificar), por destino:

| destino              | cuántos | qué pasa                          |
| -------------------- | ------- | --------------------------------- |
| ola 5                | 37      | 12 carriles (§5); siguen abiertos |
| aceptado             | 14      | **aplicado** (§3)                 |
| fusionado            | 6       | **aplicado** (§3)                 |
| espera al emulador   | 26      | la `S194e`; qué se mide, en §6    |
| espera algo externo  | 4       | §7                                |
| la lista para Victor | 14      | §8; siguen abiertos               |

## 2. Los «P2 por la letra»

El triaje no cambió ninguna severidad: lo que sube o baja lo decide Victor (§8). Decidió el mismo día: `R9-499` y
`R9-691` suben a P2; `R9-702` sigue P3.

### Los cinco del mensaje

- **`R9-702` (la Mesa tras un cambio de cuenta sin foco). Recomendado: sigue P3, y se arregla en la ola 5.** El
  defecto sigue en el código: la Mesa (`app/features/prep/index.tsx`) no sabe de qué cuenta es lo que muestra, y
  `prepKey` (`src/features/study/prepAccount.ts`) resuelve la clave con la cuenta del momento en que dispara el
  debounce. Pero el camino «Ana → Beto» de la entrada no existe con la Mesa enfocada, por lectura: iniciar sesión,
  cerrarla y borrar la cuenta solo se llaman desde Ajustes; para llegar ahí la Mesa se desmonta o pierde el foco, y al
  volver la relectura de foco trae la Mesa de la cuenta nueva. Queda una sesión que muere sola (la cuenta borrada o
  deshabilitada desde otro aparato) sin cambio de premium: la tecla siguiente escribe la sección de Ana en la Mesa
  «sin cuenta» de ese teléfono, que se une a la próxima cuenta que entre conservando lo local. No sube a la nube (la
  Mesa no se sincroniza). Toca A(5) y A(1) por la letra, con un camino que depende de algo hecho en otro aparato.
  Ninguna prueba lo cubre. **Sin medir:** que «Ir a Ajustes» (`router.push('/(tabs)/settings')`) deje la Mesa sin
  foco; vale una sonda de jest en la ola 5. El arreglo es de pantalla, no de sync, y absorbe `R9-701`.
- **`R9-687` (I-3). Recomendado: sigue P3; va con `R9-688` en la lista de Victor.** Pide cinco coincidencias, dos de
  ellas fallos de AsyncStorage; sola no pierde nada y la cura cualquier `start()` siguiente (medido, caso `B2`). El
  emulador no puede medirla (no se pueden hacer fallar dos lecturas sin instrumentar el build).
- **`R9-688` (I-4). Recomendado: sigue P3; para Victor, con recomendación de aceptar.** El titular ya no reproduce
  desde el 2b (`e4f4cdb7`): lo retenido más viejo que la nube no sube. Queda lo más nuevo, lápida incluida: con el
  dueño del almacén desconocido (un fallo del disco), si entra OTRA persona y elige «Migrar», un borrado ajeno más
  nuevo le borra el subrayado, la tarjeta o la nota del mismo versículo, en su nube y sus aparatos. No se cura solo.
  El emulador no agrega nada a lo que jest midió (`A2`).
- **`R9-705`. Sigue P3 y espera al emulador** (decidido en la 193d). Pide un `getItem` de AsyncStorage que no vuelve
  nunca. Matiz nuevo, por lectura y sin medir: si la lectura colgada es la primera de la cola, lo editado en esa
  sesión espera solo en memoria (anotado en su entrada). Eso lo contesta una sonda de jest, no el aparato.
- **`R9-706`. Sigue P3 y espera al emulador.** La llamada a `onSnapshot` es fija: o lanza siempre, y lo ve la
  compuerta de `fromCache: false` con las cuatro colecciones, o nunca. Si la compuerta pasa: aceptar.

### Los que aparecieron leyendo

- **`R9-499` (diario de oración) y `R9-691` (la hoja de nota del lector). Recomendado: SUBIR a P2** (regla de la §7:
  A(1) o A(2) con un camino común). `R9-499`: escribir una petición, atrás de Android dos veces (el primero cierra el
  teclado) y lo escrito se pierde sin pregunta; su gemelo del lector, `R9-57`, era P2. `R9-691`: con los versículos 16
  a 18 seleccionados, la hoja y la imagen para compartir dicen «Juan 3:16» sobre el texto de los tres. Van primeros
  en la ola 5 en cualquier caso.
- **A(1) por la letra, angostos: siguen P3 y van a la ola 5.** `R9-469` («Combinar» y «Guardar» sin tocar escribe «—»
  en la nota, en los dos teléfonos y la nube; pide un conflicto entre dos aparatos), `R9-519` (dos toques rápidos en
  chips de colección pierden el primero), `R9-168` (una tarea del hilo JS), `R9-697` y `R9-698` (planes propios con
  AsyncStorage fallando), `R9-640` (un estudio compartido recortado) y `R9-466` (un favorito duplicado).
- **`R9-677` (las citas de Niños):** A(2) con camino común, ya decidido P3 por la delegada 5; va a la ola 5 con el
  borrador de §9.

## 3. La tabla

Destinos: **ola 5** (con su carril, §5), **aceptado** y **fusionado** (aplicados), **emulador** (§6), **externo**
(§7), **Victor** (§8).

| id       | área                          | destino          | porqué                                                                                                              |
| -------- | ----------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `R9-3`   | repo, restos de Yarn          | aceptado         | limpieza sin daño al usuario; borrar no se puede comprobar contra el build nativo desde jest                        |
| `R9-8`   | subproyectos, `uuid`          | aceptado         | no alcanzable (189); cerrarlo pide redesplegar el handler del canje                                                 |
| `R9-12`  | sync, `writeBatch`            | aceptado         | mejora: latencia, la cola se persiste                                                                               |
| `R9-42`  | lector, la bocina             | ola 5 (C2)       | el arreglo ya lo decidió Victor (−16 → −15)                                                                         |
| `R9-43`  | la Mesa, «Comparar»           | ola 5 (C1b)      | estilos de una tarjeta; se mira en el emulador con el diff                                                          |
| `R9-53`  | respaldo, el floor de memoria | aceptado         | por Victor (2026-11-29): sin código; una estadística derivada                                                       |
| `R9-122` | dinero y sync, agrupado       | ola 5 (C10)      | puntos 1 y 2: un comentario y una aserción vacua; el 3 vive en `R9-598`                                             |
| `R9-145` | notas, `book_name`            | ola 5 (C9)       | parece arreglado por `29c956ac`; no se cierra por lectura: una prueba que lo fije                                   |
| `R9-156` | comentarios y una prueba      | ola 5 (C9 y C10) | siguen vivos los ítems 1, 7 y 8; los demás son historia                                                             |
| `R9-159` | arnés, `useRouter`            | ola 5 (C12)      | 81 suites; solo pruebas; sola y al final                                                                            |
| `R9-168` | la Mesa, el ref de la clave   | ola 5 (C1)       | A(1) en una ventana de una tarea; arreglo de pantalla                                                               |
| `R9-173` | lector web, packs             | ola 5 (C8)       | decidido en la 25 y sin hacer                                                                                       |
| `R9-177` | sync, RNFirebase              | emulador         | sin verificar: una lectura que retiene las escrituras                                                               |
| `R9-201` | sync, cola                    | fusionado        | en `R9-240`: el mismo orden nativo sin medir                                                                        |
| `R9-202` | sync, cola                    | fusionado        | en `R9-203`: su rama D1 es `R9-203`                                                                                 |
| `R9-203` | sync, lápida rechazada        | externo          | con las reglas de hoy no tiene camino; se vuelve a mirar con las reglas de `R9-136`                                 |
| `R9-205` | sync, la cola sin esperar     | emulador         | el hueco entre SQLite y el `setItem` de la cola                                                                     |
| `R9-211` | sync, conflictos              | emulador         | dos aparatos: la lápida del otro nunca es «lo suyo»                                                                 |
| `R9-213` | sync, conflictos              | emulador         | dos aparatos: si la ventana existe                                                                                  |
| `R9-240` | sync, `noteArrived`           | emulador         | sin verificar: los órdenes nativos (absorbe `R9-201`)                                                               |
| `R9-284` | providers y el respaldo       | emulador         | es respaldo (regla 4); el patrón del mazo abrió vecinos                                                             |
| `R9-305` | prueba de la Mesa             | ola 5 (C10)      | un `waitFor`; el cierre del ciclo de pruebas no la nombra                                                           |
| `R9-330` | la Mesa                       | externo          | «queda PENDIENTE» (2026-10-13): espera la palabra de Victor                                                         |
| `R9-416` | compartir, estilos            | fusionado        | en `R9-642`: falta que el aviso salga delante del modal                                                             |
| `R9-417` | promesas rechazadas           | ola 5 (C2)       | un manejador local, sin dependencia nueva                                                                           |
| `R9-432` | quiz                          | aceptado         | el puntaje de una pregunta de una ronda                                                                             |
| `R9-438` | Home                          | aceptado         | un porcentaje derivado; se cura solo                                                                                |
| `R9-439` | Ajustes, notificaciones       | ola 5 (C10)      | parece arreglado por `ec99241a` (11 verdes, corrido); falta la prueba de dos idiomas                                |
| `R9-464` | Favoritos, el foco            | ola 5 (C5)       | bucle sin fin con la pestaña abierta; una línea en la pantalla                                                      |
| `R9-466` | favoritos, doble toque        | ola 5 (C5)       | un `Set` de «guardando»; sin el índice UNIQUE                                                                       |
| `R9-469` | Conflictos, «Combinar»        | ola 5 (C4)       | A(1) por la letra, angosto; vive en la pantalla                                                                     |
| `R9-491` | Niños, quiz                   | ola 5 (C11)      | aprobado por Victor (2026-11-29): «Nunca» / «Never»                                                                 |
| `R9-499` | diario de oración             | ola 5 (C7)       | P2 desde la 194 (Victor); el patrón de `R9-57` y `R9-563`                                                           |
| `R9-503` | packs, RV1909                 | ola 5 (C11)      | la pieza de Niños; el pack NO se renumera (Victor, 2026-11-29); el resto, abierto sin ola                           |
| `R9-519` | colecciones, dos toques       | ola 5 (C5)       | A(1) angosto; arreglo local en la hoja                                                                              |
| `R9-520` | favoritos, clave vieja        | emulador         | vive en respaldo y sync; solo datos de antes del 2026-06-01                                                         |
| `R9-530` | «Eliminar cuenta», reglas     | externo          | viaja con `R9-136` (192)                                                                                            |
| `R9-545` | Conflictos, la tarjeta        | ola 5 (C4)       | solo pantalla; el mismo archivo que `R9-469`                                                                        |
| `R9-550` | App Link                      | emulador         | desplegado; falta `pm get-app-links` en una instalación de Play                                                     |
| `R9-551` | Firebase, cliente OAuth       | externo          | la consola, con Victor; el repo aún declara `5e8f…`                                                                 |
| `R9-554` | licencias de terceros         | externo          | `scopeNote` aprobada (Victor, 2026-11-29); faltan Maven y las fuentes de iconos antes de salir de la Prueba interna |
| `R9-559` | lector con 0 versículos       | aceptado         | atado a `R9-558`, ya arreglado; la ventana de 0,8 s pasa sola                                                       |
| `R9-569` | registro de versiones         | aceptado         | consecuencia refutada en el emulador (141)                                                                          |
| `R9-595` | sync, el piso clavado         | emulador         | con una entrada en cola cuesta datos (156); no se acepta por lectura                                                |
| `R9-596` | mazo, el adapter              | emulador         | qué hace AsyncStorage con el disco lleno                                                                            |
| `R9-597` | sync, bulk push               | emulador         | lo mismo: si un `setItem` chico llega a rechazar                                                                    |
| `R9-598` | sync, `start()` viejo         | emulador         | cambiar de cuenta durante el arranque (lleva el punto 3 de `R9-122`)                                                |
| `R9-612` | lector y respaldo             | aceptado         | un puntero derivado; se corrige solo (absorbe `R9-613`)                                                             |
| `R9-613` | lector y respaldo             | fusionado        | en `R9-612`: la misma raíz, al revés                                                                                |
| `R9-614` | tema y respaldo               | aceptado         | una preferencia; pide un archivo de una app más nueva                                                               |
| `R9-616` | sync, la cola sin sesión      | ola 5 (C9)       | parece arreglado por `4846980b`; el camino del lote no tiene prueba                                                 |
| `R9-617` | sync, la cola sin sesión      | aceptado         | teórico: nada lanza con objetos planos                                                                              |
| `R9-618` | sync, el conteo               | aceptado         | un número de más en Ajustes                                                                                         |
| `R9-619` | cuenta, el borrado            | emulador         | si se alcanza a cerrar sesión mientras borra                                                                        |
| `R9-621` | barra de estado               | ola 5 (C2)       | medido (172); nadie fija el estilo                                                                                  |
| `R9-633` | reproductor flotante          | emulador         | visto una vez; si no aparece, aceptar                                                                               |
| `R9-634` | temporizador de sueño         | ola 5 (C7)       | dice «0m» mientras dure; no se cura solo                                                                            |
| `R9-635` | temporizador y plan           | ola 5 (C7)       | arreglo por el nombre («Fin de la lista»), no por el motor                                                          |
| `R9-640` | Juntos, compartir un estudio  | ola 5 (C1b)      | el gemelo de `R9-511` ya existe: copiar la guarda                                                                   |
| `R9-641` | estudio, lectura fallida      | aceptado         | el disco queda intacto; se repone al montar                                                                         |
| `R9-642` | toasts tapados                | ola 5 (C6)       | 11 modales sin host (absorbe `R9-416`)                                                                              |
| `R9-643` | toasts, el remonte            | aceptado         | un anuncio repetido                                                                                                 |
| `R9-644` | tema `ocean.light`            | ola 5 (C6)       | contraste 4,1 y 4,4 contra 4,5                                                                                      |
| `R9-649` | la Mesa y el púlpito          | ola 5 (C1b)      | delegada 7 del 2026-11-29                                                                                           |
| `R9-659` | mazo, par duplicado           | ola 5 (C8)       | decidido en la §7: las dos cartas se leen como una                                                                  |
| `R9-675` | `ConfirmDialog`               | emulador         | falta solo verlo                                                                                                    |
| `R9-676` | hoja de ofrenda, letra 2,0    | emulador         | falta solo layout; es hoja de dinero                                                                                |
| `R9-677` | Niños, las citas              | ola 5 (C11)      | borrador aprobado por Victor (2026-11-29): la opción A de las 11                                                    |
| `R9-678` | Niños, la caja de `jonah-4`   | ola 5 (C11)      | aprobado por Victor (2026-11-29): sumar Jonás 2:2                                                                   |
| `R9-679` | dinero, compra tardía         | emulador         | regla 5 de la §7; después decide Victor                                                                             |
| `R9-680` | dinero, el aviso guardado     | emulador         | regla 5                                                                                                             |
| `R9-681` | canje, el 409 temprano        | aceptado         | por Victor (2026-11-29): dinero; nadie cobra y se apaga solo                                                        |
| `R9-682` | códigos, el script nuevo      | aceptado         | por Victor (2026-11-29): sin objeto desde el despliegue del handler                                                 |
| `R9-683` | códigos, una línea sin prueba | aceptado         | por Victor (2026-11-29): dinero; el hueco no protege un A                                                           |
| `R9-684` | dinero, la respuesta vieja    | emulador         | un restore lento con un canje en vuelo                                                                              |
| `R9-685` | dinero, el borde de D7        | aceptado         | por Victor (2026-11-29): dinero; sin cobro                                                                          |
| `R9-686` | dinero, `getAppUserID()`      | emulador         | regla 5                                                                                                             |
| `R9-687` | identidad, I-3                | fusionado        | por Victor (2026-11-29): en `R9-688`                                                                                |
| `R9-688` | identidad, I-4                | aceptado         | por Victor (2026-11-29): lo retenido que adopta el «Migrar» queda como está (absorbe `R9-687`)                      |
| `R9-689` | sync, conflicto falso         | fusionado        | en `R9-663`: la misma ventana de 30 s                                                                               |
| `R9-690` | notas, el relleno             | emulador         | regla 5: el arranque con 2000 notas                                                                                 |
| `R9-691` | la hoja de nota, el rango     | ola 5 (C2)       | P2 desde la 194 (Victor); una línea                                                                                 |
| `R9-692` | identidad, el `'skip'`        | ola 5 (C9)       | por lectura y con A(1) en la duda: una sonda de jest que lo mida, sin producción                                    |
| `R9-693` | respaldo, dueño desconocido   | aceptado         | por Victor (2026-11-29): es lo que dice el diálogo                                                                  |
| `R9-694` | prueba de `R9-193`            | ola 5 (C9)       | hueco de prueba medido; protege un A(1)                                                                             |
| `R9-695` | hoja de donación sin salida   | emulador         | hoja de dinero; se cierra con atrás y el fondo                                                                      |
| `R9-696` | colecciones, «.» y «..»       | ola 5 (C5)       | codificar el punto                                                                                                  |
| `R9-697` | planes propios, la lista      | ola 5 (C3)       | A(1) angosto; el contexto local de planes                                                                           |
| `R9-698` | planes propios, la escritura  | ola 5 (C3)       | A(1) y A(2) angostos; abre tres pantallas                                                                           |
| `R9-699` | la Mesa desde el estudio      | aceptado         | ningún llamador pasa un pack ausente                                                                                |
| `R9-700` | la Mesa, cambio de premium    | ola 5 (C1)       | el mismo bloque que `R9-702`                                                                                        |
| `R9-701` | la Mesa, la plantilla         | fusionado        | en `R9-702`: la misma raíz                                                                                          |
| `R9-702` | la Mesa, cambio de cuenta     | ola 5 (C1)       | arreglo de pantalla; sigue P3 (Victor, 2026-11-29)                                                                  |
| `R9-703` | prueba de `R9-668`            | ola 5 (C9)       | hueco de prueba medido; protege un A(1)                                                                             |
| `R9-704` | prueba de `R9-268`            | ola 5 (C9)       | hueco de prueba medido                                                                                              |
| `R9-705` | sync, el arranque             | emulador         | decidido en la 193d                                                                                                 |
| `R9-706` | sync, el enganche             | emulador         | decidido en la 193d; lo contesta la compuerta                                                                       |
| `R9-707` | dinero, el residuo de X1      | emulador         | aceptado por Victor; abierta solo para medir                                                                        |
| `R9-708` | dinero, hueco de prueba       | ola 5 (C10)      | medido; solo una prueba                                                                                             |
| `R9-709` | dinero, el restore            | emulador         | el hecho está medido; el daño, por lectura                                                                          |
| `R9-710` | dinero, la dirección 3        | aceptado         | por Victor (2026-11-29): dinero; no se amplía la segunda consulta                                                   |

### Aplicado en esta sesión (20)

- **Aceptados (14),** cada uno con su porqué en la marca de su entrada: `R9-3`, `R9-8`, `R9-12`, `R9-432`, `R9-438`,
  `R9-559`, `R9-569`, `R9-612`, `R9-614`, `R9-617`, `R9-618`, `R9-641`, `R9-643`, `R9-699`. Ninguno toca dinero,
  contenido bíblico, lo legal ni borrar datos de un usuario; `R9-8` roza las dependencias del handler del canje, y
  aceptarlo es justamente no tocarlas.
- **Fusionados (6):** `R9-201` → `R9-240`, `R9-202` → `R9-203`, `R9-416` → `R9-642`, `R9-613` → `R9-612`, `R9-689` →
  `R9-663`, `R9-701` → `R9-702`. El que queda recibió la consecuencia en su entrada.
- **Notas sin marca** en `R9-145`, `R9-159`, `R9-439`, `R9-551`, `R9-598`, `R9-616`, `R9-688` y `R9-705` (lo que el
  triaje encontró y la entrada no decía).

## 4. Dónde el orquestador se apartó de los agentes

- **`R9-145`, `R9-616` y `R9-439` no se cierran por lectura.** Los agentes los dieron por ya arreglados con un sha y
  una sonda, y las sondas dan lo esperado. Pero la regla es «nunca por lectura», y a cada uno le falta la prueba de
  su caso: van a la ola 5 como prueba que lo fije, vista fallar, y ahí se cierran.
- **`R9-203` (con `R9-202`) no se acepta.** El porqué del agente se apoya en que las reglas de hoy no rechazan una
  lápida y en un comportamiento del SDK dicho de memoria. Las reglas van a cambiar con `R9-136`: espera a eso.
- **`R9-595` no se acepta.** La 156 midió que con una entrada en cola del mismo doc cuesta datos, no solo lecturas; y
  un doc escrito por otra versión de la app podría ser el que falla siempre (sin medir).
- **`R9-692` no se acepta.** Está por lectura y su entrada dice «toca A(1) en la duda» y «medir antes con una
  sonda»: va a la ola 5 como sonda de jest, sin producción.
- **`R9-693` no se acepta acá.** Es A(1) tras una respuesta del usuario y consecuencia de una decisión por defecto
  del carril 1 que Victor puede cambiar: va a su lista.
- **`R9-520` no se fusiona en `R9-145`.** El arreglo de `R9-51` cubre notas, no favoritos.
- **`R9-284` no va a la ola 5.** Es respaldo, y el mismo patrón en el mazo abrió vecinos varias sesiones.
- **`R9-598` y `R9-122`:** los agentes 1 y 3 propusieron fusiones cruzadas. Queda como ya lo decía el triaje 185: el
  punto 3 de `R9-122` vive en `R9-598`; `R9-122` cierra con sus puntos 1 y 2.
- **`R9-687` no se fusiona todavía en `R9-688`:** las dos esperan a Victor; la fusión va con su respuesta.

## 5. La ola 5

Áreas tranquilas, 37 hallazgos en 12 carriles. Los archivos no se cruzan entre carriles salvo donde se dice. Modelo:
Fable 5.2 en contenido, datos y cuentas; Opus 5.5 en el resto. Antes de lanzar, medir el cruce de archivos con
`_scratch/S193-archivos.cjs.txt` (cambiando la lista).

| carril | modelo | hallazgos                                                                   | archivos de producción                                                                                                                      |
| ------ | ------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| C1     | Fable  | `R9-702` (con `R9-701`), `R9-700`, `R9-168`                                 | `app/features/prep/index.tsx`, quizá `src/features/study/prepAccount.ts`                                                                    |
| C1b    | Opus   | `R9-649`, `R9-640`, `R9-43` — DESPUÉS de C1 (el mismo archivo)              | `app/features/prep/index.tsx`, `app/features/prep/pulpit.tsx`, `src/lib/together/bundle.ts`, `translations.ts`                              |
| C2     | Opus   | `R9-691`, `R9-42`, `R9-621`, `R9-417`                                       | `app/(tabs)/verse/[book]/[chapter].tsx`, `app/_layout.tsx`                                                                                  |
| C3     | Opus   | `R9-697`, `R9-698`                                                          | `src/context/CustomPlansContext.tsx`, `app/features/plan-builder/index.tsx`, `app/features/together/index.tsx`, `app/(tabs)/plan/[id].tsx`  |
| C4     | Opus   | `R9-469` (con `R9-546`), `R9-545`                                           | `app/(tabs)/conflicts.tsx`, quizá `translations.ts`                                                                                         |
| C5     | Opus   | `R9-464`, `R9-466`, `R9-519`, `R9-696`                                      | `app/(tabs)/favorites.tsx`, `src/context/FavoritesContext.tsx`, `AddToCollectionSheet.tsx`, `app/features/collections/index.tsx`            |
| C6     | Opus   | `R9-642` (con `R9-416`), `R9-644`                                           | los 9 modales de `src/components/insights/`, `NoteImageModal.tsx`, `CollectionImageModal.tsx`, `ToastContext.tsx`, `src/hooks/useTheme.tsx` |
| C7     | Opus   | `R9-499`, `R9-634`, `R9-635`                                                | `app/features/prayer/index.tsx`, `MiniAudioPlayer.tsx`, `SleepTimerModal.tsx`, `translations.ts`                                            |
| C8     | Fable  | `R9-659`, `R9-173`                                                          | `src/context/MemoryDeckContext.tsx`, `src/lib/database/data-loader.web.ts`                                                                  |
| C9     | Fable  | `R9-694`, `R9-616`, `R9-703`, `R9-704`, `R9-145`, `R9-692`, `R9-156` (1, 7) | solo pruebas, y UN comentario en `src/lib/sync/SyncEngine.ts` (`flushSession`)                                                              |
| C10    | Fable  | `R9-708`, `R9-122` (1, 2), `R9-156` (8), `R9-439`, `R9-305`                 | solo pruebas, y UN comentario en `src/context/PremiumContext.tsx`                                                                           |
| C12    | Opus   | `R9-159` — sola y AL FINAL, con todo lo demás mergeado                      | 81 suites de `__tests__`                                                                                                                    |

**C11, contenido de Niños (Fable, con revisor de contenido): lo que Victor aprobó el 2026-11-29 (§8 y §9; la opción
A de cada cita, «CRISTO» literal; la cita 12 no).** `R9-677` y
`R9-491` (`src/i18n/translations.ts`, bloque `kids`), `R9-678` y la pieza de Niños de `R9-503`
(`src/features/kids/kidsStories.ts`, `app/features/kids/[storyId].tsx`, `__tests__/kidsStoryVerseBox.test.tsx`).

Cuidados:

- **`src/i18n/translations.ts`** lo tocan C1b (`R9-640`), C4 (probable), C7 (`R9-499` y `R9-635`), C11 y quizá C3
  (`R9-698`). Cada clave nueva va junto al bloque de su pantalla; los merges, de a uno.
- **C1 primero, y dentro de C1, `R9-702`:** antes del arreglo, una sonda de jest de que «Ir a Ajustes» deja la Mesa
  sin foco. El arreglo cuelga del cambio de CUENTA (un aviso desde `prepAccount.ts` es más robusto que
  `useAuth().user`, cuyo efecto corre antes que el de `AuthProvider`).
- **C2:** `R9-691` primero. `R9-42` y los estilos de `R9-43` no tienen prueba de jest con sentido: se miran en el
  emulador con el diff.
- **C3 abre vecinos** (si `persist` relanza, tres pantallas tienen que atraparlo): revisor propio.
- **C5:** `R9-466` con un `Set` de «guardando», NO con el índice UNIQUE de la entrada (es una migración y abre sync).
  `R9-464` se arregla en la pantalla, sin memoizar el provider.
- **C7:** `R9-635` se arregla por el nombre («Fin de la lista»); parar al cambiar de capítulo en el motor rompería las
  listas de favoritos.
- **C9 y C10 son de solo prueba o comentario:** cada prueba se ve fallar con la mutación o el revert de su pieza
  (`R9-694`: la mutación w7; `R9-703`: i8; `R9-704`: a2; `R9-708`: D3-M1). `R9-694`: correr antes la mutación contra
  la suite entera, por si otra prueba ya la atrapa. `R9-692` es medir, no arreglar: si la sonda muestra filas del
  dueño que no suben, se anota y queda abierta. `R9-156` se reparte (ítems 1 y 7 en C9, ítem 8 en C10) y cierra con
  los dos.
- **De regalo, si sobra lugar** (aceptados, con la sonda ya escrita y una línea cada uno): `R9-432`
  (`app/features/quiz/index.tsx`) y `R9-438` (`app/(tabs)/index.tsx`).

## 6. Lo que espera al emulador (`S194e`): qué se mide

**Sync e identidad (14)**

- `R9-705` y `R9-706`: la compuerta de `fromCache: false` con las CUATRO colecciones (nota, subrayado, favorito y
  tarjeta, en línea, vistas en Firestore en segundos) y un arranque en frío con datos reales, editando en los
  primeros segundos; logcat sin «engine.start failed». Si pasa: `R9-706` se acepta.
- `R9-177`: con la red del AVD lenta, provocar un `removed` desde otro aparato y editar una nota enseguida: cuánto
  tarda en llegar, contra el control sin `removed`.
- `R9-240` (con `R9-201`): logcat con marcas en la continuación del `set` y en el snapshot: el orden entre la
  respuesta del `set` y la copia del otro; el eco de W1 frente al ack de W2; el rechazo frente a su reversión (no se
  puede forzar con las reglas de hoy).
- `R9-211` y `R9-213`: dos AVD con la misma cuenta (ojo: techo de 2 emuladores). El conflicto en un favorito borrado
  en los dos; y la nota editada en el mismo segundo con la red lenta.
- `R9-205`: el hueco entre el commit de SQLite y el `setItem` de la cola; 10 veces «guardar nota y `force-stop` en
  menos de 100 ms». Si nunca se pierde: aceptar.
- `R9-596` y `R9-597`: con el disco del AVD lleno, ¿un `setItem` de AsyncStorage rechaza, cuelga o cae el proceso?
  (Va con `R9-158`, `R9-134` y `R9-416` de los pendientes.) Si nunca rechaza un valor chico: aceptar `R9-597`.
- `R9-598`: salir y entrar con otra cuenta durante el arranque; un doc solo local de la primera, ¿sube?
- `R9-619`: «Eliminar cuenta» con la red lenta: ¿se alcanza a cerrar sesión y entrar con otra mientras borra? Si no:
  aceptar.
- `R9-595`: pide sembrar en la nube de la cuenta de prueba un doc que el aparato no pueda aplicar (escritura en
  Firestore: solo con el OK de Victor en el momento). Si no se hace, sigue abierta y numerada.
- `R9-284`: restaurar un respaldo con el lector y un plan abiertos, marcando un capítulo mientras importa: ¿queda lo
  restaurado o lo marcado?
- `R9-520`: importar un respaldo con claves de antes del 2026-06-01 (si Victor conserva uno): el corazón y «Agregar a
  colección». Si no existe ninguno fuera de las pruebas: aceptar.

**Dinero (7), con la cuenta de prueba y Victor**

- `R9-707` (aceptado por Victor; abierta solo para medir): X1 en frío con la segunda consulta fallando: ¿Play cobra
  de nuevo o rechaza con «ya lo tienes»?
- `R9-686`: en ese paso, qué id devuelve `getAppUserID()` (logcat).
- `R9-679` y `R9-680`: A paga, se corta la red, sale, entra B, vuelve la red: a qué `app_user_id` va el recibo, qué
  ve B; y lo mismo con un pago pendiente. Después decide Victor.
- `R9-684`: «Restaurar» con la red lenta y un canje con ese restore en vuelo: ¿los extras se apagan tras encenderse?
- `R9-709`: a nombre de quién queda un restore pedido con un `logIn` en vuelo.
- `R9-695`: si `purchaseStoreProduct` llega a colgarse en la hoja de donación (se cierra con atrás y el fondo; falta
  el botón visible).
- Si `R9-684` y `R9-709` no se pueden provocar a mano, van a Victor con «aceptar».

**Pantallas y lo demás (5)**

- `R9-690`: el arranque con unas 2000 notas sin versión.
- `R9-675`: «Seguir aquí» entero a 1,0, y los demás diálogos a 1,0 y al máximo. Si se ve bien, se cierra.
- `R9-676`: la hoja de ofrenda a 2,0: «MX$119.00» en una línea y cuánto asoma la lista. Mover la leyenda al scroll es
  de Victor (rompe `R9-418`).
- `R9-633`: la secuencia de la entrada una vez; si no aparece, aceptar.
- `R9-550`: `adb shell pm get-app-links` en una instalación de Play, y tocar un enlace compartido.

## 7. Lo que espera algo externo (4)

- `R9-330`: la palabra de Victor (2026-10-13: «queda PENDIENTE»; no se revisa ni se propone).
- `R9-530`: viaja con `R9-136` (las reglas de Firestore, en la consola).
- `R9-203` (con `R9-202`): las reglas de `R9-136`; con validación de campos, un rechazo permanente pasa a tener
  camino.
- `R9-551`: la consola de Google Cloud, con Victor, en la `S194e` (el cliente OAuth de `5e8f…`; volver a bajar
  `google-services.json`).

## 8. La lista para Victor

Cada una con la recomendación.

**Victor contestó el 2026-11-29 (una pregunta, cuatro partes), y quedó aplicado en esta misma sesión:**

- **Severidades (puntos 1 y 2):** `R9-499` y `R9-691` SUBEN a P2; `R9-702` sigue P3.
- **Identidad, datos y dinero (puntos 3 a 10):** «Aceptar todos». Aceptados `R9-688` (absorbe `R9-687`), `R9-693`,
  `R9-53`, `R9-681`, `R9-685`, `R9-710` y `R9-683`; `R9-682`, cerrada como sin objeto (la pregunta decía «salvo que
  hayas creado códigos con el script nuevo antes del despliegue del 29/11»).
- **Contenido y lo legal (puntos 11 a 15):** «Apruebo las recomendaciones». La opción A de las 11 citas de `R9-677`,
  con «CRISTO» literal de RVR1960; Jonás 2:2 en `R9-678`; «Nunca» / «Never» en `R9-491`; el pack RV1909 no se
  renumera (`R9-503`); `scopeNote` aprobada como está (`R9-554`, que sigue abierta por Maven y las fuentes de iconos).
  La posible cita 12 no se preguntó: no se toca. Nada de contenido se escribió todavía: entra en la ola 5 (C11).
- **Merge y push de esta rama:** OK.

La lista, como se le presentó:

**Severidades**

1. **`R9-499` y `R9-691`: ¿suben a P2?** Recomendado: sí (A(1) y A(2) con camino común; §2). P1 + P2 pasaría de 4 a 6
   hasta la ola 5, donde van primeros.
2. **`R9-702`: ¿sube a P2?** Recomendado: no; P3 y ola 5 (§2).

**Identidad y datos**

3. **`R9-688` con `R9-687`: lo retenido que adopta el «Migrar», ¿se queda como está?** Recomendado: sí. Costo
   aceptado: con el dueño desconocido (un fallo del disco), si entra otra persona y elige «Migrar», un borrado ajeno
   más nuevo le borra el subrayado, la tarjeta o la nota de ese versículo. La alternativa (que la adopción no pase
   lápidas) le devuelve a la misma persona lo que borró sin sesión, y es código de sync.
4. **`R9-693`: un respaldo restaurado con el dueño desconocido y «Solo iniciar sesión».** Las filas quedan en el
   teléfono y suben al editarse; es lo que dice el diálogo. Recomendado: aceptar.
5. **`R9-53`: el floor de memoria que se duplica al restaurar.** Recomendado: aceptar sin código (una estadística
   derivada; la opción (a) toca `importBackup` y rompe un caso que hoy cuenta bien). Costo: el porcentaje de retención
   se tuerce cuando el respaldo y la nube difieren.

**Dinero** (en ninguna se le cobra a nadie de más)

6. **`R9-681`:** el premium de Ana mostrado unos segundos a Beto tras un 409 temprano; se apaga solo. Recomendado:
   aceptar.
7. **`R9-685`:** «Tu ofrenda ya está registrada» a quien no pagó, solo con un `CustomerInfo` mal formado.
   Recomendado: aceptar.
8. **`R9-710`:** ampliar la segunda consulta roza `R9-135`. Recomendado: no ampliar; pide un toque más.
9. **`R9-683`:** una línea del script de códigos sin prueba; la prueba no se escribe sin tocar producción y no
   protege un A. Recomendado: aceptar.
10. **`R9-682`:** quedó sin objeto con el handler desplegado el 2026-11-29. Recomendado: cerrarla, **salvo que hayas
    creado algún código con el script nuevo antes de ese despliegue** (ese dato solo lo tenés vos).

**Contenido** (el borrador entero, en §9)

11. **`R9-677`, las 11 citas de Niños:** recomendado, la opción A de cada una (restar: el texto literal de RVR1960 o
    de WEB, o quitar las comillas). Dos cosas aparte: «CRISTO» (literal de RVR1960) o «Cristo»; y si se suma una cita
    12 (`good-samaritan-1` en inglés: «And who is my neighbor?» es de BSB; WEB no trae «And»).
12. **`R9-678`:** sumar Jonás 2:2 a la caja de `jonah-4`. Recomendado: sí.
13. **`R9-491`:** el distractor, a «Nunca» / «Never». Recomendado: sí.
14. **`R9-503`:** recomendado, NO renumerar el pack RV1909; Niños por anclas por versión en la ola 5 (ya decidido,
    delegada 4); el resto queda abierto sin ola.

**Legal**

15. **`R9-554`:** aprobar `scopeNote` como está, y sumar Maven/Android y la atribución de Entypo (CC BY-SA 4.0) y
    Font Awesome (OFL 1.1) antes de salir de la Prueba interna.

## 9. Borradores de contenido y de lo legal (agente 6, Fable)

Para Victor. Nada de esto se aplicó. Todo es por lectura; el texto de cada versículo sale de la sonda del revisor K de
la 193 y de un `grep` en `bible-data-rvr1960.ts` y `bible-data-web.ts`.

### R9-677 — borrador de las 11 citas de Niños (antes y después, RESTANDO)

Cómo leerlo:

- La caja «Ver el versículo» NO depende del idioma de la interfaz: muestra los `refs` de la escena en la versión
  elegida por el usuario (`app/features/kids/[storyId].tsx`, `toggleVerse`: `selectedVersion.id`). El arreglo decidido
  (entrada `R9-677`) fija el patrón: RVR1960 para el texto en español y WEB para el texto en inglés (las dos que
  vienen en `assets/bible-seed.db`).
- «Actual»: leído por mí en `src/i18n/translations.ts` (es `:6118` a `:6448`; en `:12782` a `:13100`).
- «RVR1960» / «WEB»: el texto del versículo. Lo imprimió la sonda del revisor K sobre la base
  (`_scratch/S193-sondas/revK-ninos.out.txt` §C, MEDIDO en la 193) y lo comprobé yo, letra por letra, con `grep` en
  `src/lib/database/bible-data-rvr1960.ts` y `bible-data-web.ts` (los 6 versículos en español y los 9 en inglés:
  iguales a lo que imprimió la sonda). No consulté `assets/bible-seed.db` (binario).
- Criterio que usó la medición: subcadena EXACTA del versículo. Un corte al FINAL de la cita pasa sin marca (así pasan
  hoy `resurrection-5` es y `jonah-4` es); un corte en el MEDIO lleva «…».
- En cada una: **A** = la recomendada; **B** = la alternativa. Ninguna agrega una palabra bíblica que no esté en el
  versículo de esa versión. Lo único que se mueve fuera de eso es narración (el inciso «les dijo»).
- Tipografía: WEB usa comillas y apóstrofos curvos (“ ” ‘ ’); `translations.ts` en inglés usa rectos (" '). La prueba
  que se escriba tiene que normalizar eso; no es diferencia de texto.
- No cuento las 3 aceptadas (`good-samaritan-5` segunda en, `creation-1` en, `jesus-birth-3` primera mitad en).

#### Español (contra RVR1960)

**1. `moses-3` (Moisés, escena 3) — Éxodo 5:1**

- Actual: `…le dijeron: «Así ha dicho Jehová Dios de Israel: Deja ir a mi pueblo». Pero el faraón…`
- RVR1960: `Después Moisés y Aarón entraron a la presencia de Faraón, y le dijeron: Jehová el Dios de Israel dice así: Deja ir a mi pueblo a celebrarme fiesta en el desierto.`
- Diferencia: «Así ha dicho Jehová Dios de Israel» no está (el versículo dice «Jehová el Dios de Israel dice así»:
  otro orden, otro tiempo verbal, falta «el»); el final («a celebrarme fiesta en el desierto») está cortado.
- **A:** `…le dijeron: «Jehová el Dios de Israel dice así: Deja ir a mi pueblo». Pero el faraón…` (subcadena exacta;
  el corte queda al final, como hoy).
- B: la frase entera: `«Jehová el Dios de Israel dice así: Deja ir a mi pueblo a celebrarme fiesta en el desierto»`.

**2. `david-goliath-4` (David y Goliat, escena 4) — 1 Samuel 17:45**

- Actual: `…le respondió: «Tú vienes a mí con espada y lanza, mas yo vengo a ti en el nombre de Jehová de los ejércitos». David sabía…`
- RVR1960: `Entonces dijo David al filisteo: Tú vienes a mí con espada y lanza y jabalina; mas yo vengo a ti en el nombre de Jehová de los ejércitos, el Dios de los escuadrones de Israel, a quien tú has provocado.`
- Diferencia: falta « y jabalina» y el «;» pasó a «,» (recorte interno sin marca). El otro corte es al final.
- **A:** `«Tú vienes a mí con espada y lanza y jabalina; mas yo vengo a ti en el nombre de Jehová de los ejércitos»`
  (vuelven las dos palabras del versículo y su «;»: subcadena exacta).
- B (solo marcar el recorte): `«Tú vienes a mí con espada y lanza… mas yo vengo a ti en el nombre de Jehová de los ejércitos»`.

**3. `jesus-birth-3` (El nacimiento de Jesús, escena 3) — Lucas 2:10-11**

- Actual: `…cuando un ángel se les apareció. «No temáis —les dijo—, os ha nacido hoy, en la ciudad de David, un Salvador, que es Cristo el Señor».`
- RVR1960: 2:10 `Pero el ángel les dijo: No temáis; porque he aquí os doy nuevas de gran gozo, que será para todo el pueblo:` / 2:11 `que os ha nacido hoy, en la ciudad de David, un Salvador, que es CRISTO el Señor.`
- Diferencia: el inciso del narrador («—les dijo—») dentro de las comillas; el recorte interno sin marca de «; porque
  he aquí os doy nuevas de gran gozo, que será para todo el pueblo: que»; y «Cristo» por «CRISTO» (solo mayúsculas).
- **A:** `…cuando un ángel se les apareció y les dijo: «No temáis… os ha nacido hoy, en la ciudad de David, un Salvador, que es CRISTO el Señor».`
  (el inciso sale de las comillas; el recorte queda marcado).
- B (los dos versículos enteros, sin recorte): `…y les dijo: «No temáis; porque he aquí os doy nuevas de gran gozo, que será para todo el pueblo: que os ha nacido hoy, en la ciudad de David, un Salvador, que es CRISTO el Señor».`
- Decide Victor aparte: «CRISTO» (literal de RVR1960) o «Cristo» (como hoy; entonces la prueba compara sin mayúsculas
  en esa palabra).

**4. `good-samaritan-5`, primera cita (El buen samaritano, escena 5) — Lucas 10:36**

- Actual: `Jesús preguntó: «¿Cuál de estos tres fue el prójimo?». Y dijo: «Ve, y haz tú lo mismo».`
- RVR1960: `¿Quién, pues, de estos tres te parece que fue el prójimo del que cayó en manos de los ladrones?`
- Diferencia: «Cuál» por «Quién, pues,»; faltan «te parece que» y «del que cayó en manos de los ladrones».
- **A (quitar las comillas: es paráfrasis; no se escribe ni una palabra):** `Jesús preguntó cuál de estos tres fue el prójimo. Y dijo: «Ve, y haz tú lo mismo».`
- B (el versículo entero): `Jesús preguntó: «¿Quién, pues, de estos tres te parece que fue el prójimo del que cayó en manos de los ladrones?». Y dijo: «Ve, y haz tú lo mismo».`
- La segunda cita («Ve, y haz tú lo mismo») es literal de Lc 10:37: no se toca.

#### Inglés (contra WEB)

**5. `moses-3` — Exodus 5:1**

- Actual: `…told him: "Thus says the LORD God of Israel: Let my people go." But Pharaoh refused…`
- WEB: `Afterward Moses and Aaron came, and said to Pharaoh, “This is what the LORD, the God of Israel, says, ‘Let my people go, that they may hold a feast to me in the wilderness.’”`
- Diferencia: «Thus says the LORD God of Israel:» no está en WEB; el final está cortado.
- **A:** `…told him: "This is what the LORD, the God of Israel, says, 'Let my people go…'" But Pharaoh refused…`
  (subcadena exacta hasta «go»; el corte, marcado porque corta la frase de adentro).
- B (entero): `"This is what the LORD, the God of Israel, says, 'Let my people go, that they may hold a feast to me in the wilderness.'"`

**6. `david-goliath-4` — 1 Samuel 17:45**

- Actual: `…answered him: "You come to me with sword and spear, but I come to you in the name of the LORD of hosts." David knew…`
- WEB: `Then David said to the Philistine, “You come to me with a sword, with a spear, and with a javelin; but I come to you in the name of the LORD of Armies, the God of the armies of Israel, whom you have defied.`
- Diferencia: «with sword and spear,» por «with a sword, with a spear, and with a javelin;»; «LORD of hosts» por «LORD of
  Armies»; corte final.
- **A:** `"You come to me with a sword, with a spear, and with a javelin; but I come to you in the name of the LORD of Armies…"`
- B: no hay «quitar comillas» sin reescribir (habla en primera y segunda persona): solo A.
- Aviso: A cambia «hosts» por «Armies», que es lo que dice WEB. Si Victor prefiere «hosts», no es WEB: habría que
  citar otra versión, y la sonda no imprimió ese versículo de KJV ni de BSB (no lo afirmo).

**7. `jonah-4` — Jonah 3:2**

- Actual: `…God spoke to him again: "Get up and go to Nineveh, that great city, and proclaim to it the message I give you."`
- WEB: `“Arise, go to Nineveh, that great city, and preach to it the message that I give you.”`
- Diferencia: «Get up and go» por «Arise, go»; «proclaim» por «preach»; falta «that».
- **A:** `"Arise, go to Nineveh, that great city, and preach to it the message that I give you."` (el versículo entero).

**8. `jesus-birth-3`, segunda mitad — Luke 2:10-11**

- Actual: `…an angel appeared to them. "Do not be afraid," he said, "for unto you is born this day, in the city of David, a Savior, who is Christ the Lord."`
- WEB: 2:10 `The angel said to them, “Don’t be afraid, for behold, I bring you good news of great joy which will be to all the people.` / 2:11 `For there is born to you today, in David’s city, a Savior, who is Christ the Lord.`
- Diferencia: «for unto you is born this day, in the city of David» no está en WEB («For there is born to you today, in
  David’s city»); el recorte interno sin marca de «for behold, I bring you good news of great joy which will be to all
  the people.».
- **A:** `…an angel appeared to them. "Do not be afraid," he said. "For there is born to you today, in David's city, a Savior, who is Christ the Lord."`
  (la primera mitad no se toca: ya está aceptada; la segunda pasa a ser 2:11 de WEB, frase entera).
- B (todo WEB, sin recorte): `…appeared to them and said, "Don't be afraid, for behold, I bring you good news of great joy which will be to all the people. For there is born to you today, in David's city, a Savior, who is Christ the Lord."`
- Aviso: con A la primera mitad («Do not be afraid,») es literal solo de BSB (WEB dice «Don’t be afraid,») y la
  segunda de WEB: dos versiones en una misma frase del ángel. B lo evita. Ver «Dudas y fronteras».

**9. `good-samaritan-5`, primera cita — Luke 10:36**

- Actual: `Jesus asked, "Which of these three was a neighbor?" And he said, "Go, and do likewise."`
- WEB: `Now which of these three do you think seemed to be a neighbor to him who fell among the robbers?”`
- Diferencia: falta «Now»; «was» por «do you think seemed to be»; falta «to him who fell among the robbers».
- **A (quitar las comillas, igual que en español):** `Jesus asked which of these three was a neighbor. And he said, "Go, and do likewise."`
- B (entero): `Jesus asked, "Now which of these three do you think seemed to be a neighbor to him who fell among the robbers?" And he said, "Go, and do likewise."`
- La segunda cita está ACEPTADA: no se toca.

**10. `resurrection-3` — Matthew 28:5-6**

- Actual: `…said to them, "Do not be afraid, for I know that you seek Jesus, who was crucified. He is not here, for he has risen, just as he said." The tomb was empty.`
- WEB: 28:5 `The angel answered the women, “Don’t be afraid, for I know that you seek Jesus, who has been crucified.` / 28:6 `He is not here, for he has risen, just like he said. Come, see the place where the Lord was lying.`
- Diferencia: «Do not» por «Don’t»; «who was crucified» por «who has been crucified»; «just as he said» por «just like
  he said».
- **A:** `"Don't be afraid, for I know that you seek Jesus, who has been crucified. He is not here, for he has risen, just like he said."`
  (tres cambios de palabra; el corte queda al final de una frase, como en español).

**11. `resurrection-5` — Matthew 28:10**

- Actual: `Jesus told them, "Do not be afraid; go, tell my brothers the news." The women were the first…`
- WEB: `Then Jesus said to them, “Don’t be afraid. Go tell my brothers that they should go into Galilee, and there they will see me.”`
- Diferencia: «Do not be afraid;» por «Don’t be afraid.»; «the news» no está en WEB (ni en KJV ni en BSB, según la
  sonda): es palabra agregada.
- **A (entero):** `"Don't be afraid. Go tell my brothers that they should go into Galilee, and there they will see me."`
- B (recortado y marcado): `"Don't be afraid. Go tell my brothers…"`

### R9-678 — la caja de `jonah-4` (borrador)

- **Hoy** (`refs: ['Jonah/2/1', 'Jonah/3/1', 'Jonah/3/2']`), en RVR1960 la caja dice «Jonás 2:1; 3:1-2» y muestra:
  - 2:1 `Entonces oró Jonás a Jehová su Dios desde el vientre del pez,` ← termina en coma
  - 3:1 `Vino palabra de Jehová por segunda vez a Jonás, diciendo:`
  - 3:2 `Levántate y ve a Nínive, aquella gran ciudad, y proclama en ella el mensaje que yo te diré.`
- **La escena dice:** `Jonás oró a Jehová su Dios desde el vientre del pez, y Dios lo escuchó. El pez lo vomitó en tierra firme, y Dios volvió a hablarle: «…»`.
- **A (recomendada, la mínima):** sumar `Jonah/2/2`. La caja pasa a «2:1-2; 3:1-2» y la frase cierra:
  2:2 `y dijo: Invoqué en mi angustia a Jehová, y él me oyó; Desde el seno del Seol clamé, Y mi voz oíste.` (ancla
  además el «y Dios lo escuchó», que hoy no tiene versículo).
- B: A más `Jonah/2/10` (`Y mandó Jehová al pez, y vomitó a Jonás en tierra.`), que ancla «El pez lo vomitó en tierra
  firme»: cinco versículos, con salto Y dos capítulos a la vez (ese caso combinado del rótulo no lo vi probado).
- C (restar): sacar `Jonah/2/1` y dejar 3:1-2. Cierra la coma, pero la oración de la escena queda sin ancla. No la
  recomiendo.
- Efecto de A en las otras versiones (por la sonda de K, no medido por mí): KJV, BSB y SSE1569 también terminan 2:1 en
  coma, así que A las cierra si su 2:2 termina la frase (los packs no están en el repo: sin comprobar). En WEB 2:1 ya
  termina en punto, y 2:2 abre una comilla (`He said, “I called…`) que WEB recién cierra en 2:9: queda una comilla
  sin par, tipográfica. En RV1909 la numeración va corrida (su 2:1 es el pez): es la pieza de `R9-503`.

### R9-491 — el distractor de `daniel-lions-q1` (borrador)

- **Hoy.** Pregunta: «¿Cuántas veces al día oraba Daniel?» / «How many times a day did Daniel pray?». Opciones:
  - es: `Una vez` · `Tres veces` (correcta) · `Nunca dejaba de orar en voz alta`
  - en: `Once` · `Three times` (correcta) · `He never prayed out loud`
- **Texto.** Dn 6:10 RVR1960: `…se arrodillaba tres veces al día, y oraba y daba gracias delante de su Dios, como lo solía hacer antes.` WEB: `…he kneeled on his knees three times a day, and prayed, and gave thanks before his God, as he did before.` Dn 6:16 RVR1960: `…El Dios tuyo, a quien tú continuamente sirves, él te libre.`
- **El problema, confirmado por lectura:** en español el distractor dice que NUNCA DEJABA de orar (el texto no lo
  contradice: «como lo solía hacer antes», «continuamente»; «en voz alta» no está en el texto ni a favor ni en
  contra), y el niño que lo elige recibe «incorrecto». En inglés dice lo contrario (que NUNCA ORABA en voz alta). No
  son la misma opción.
- **A (recomendada, resta pura en los dos idiomas):** `Nunca` / `Never`. Dn 6:10 lo contradice de plano y los dos
  idiomas vuelven a decir lo mismo.
- B: `Dos veces` / `Twice` (son palabras nuevas, no bíblicas; queda un distractor numérico).
- «Quitar el distractor» no se puede sin tocar el formato: `__tests__/kidsStories.test.ts:278-291` exige 3 opciones.

### R9-503 — qué pieza es de Victor y cuál espera algo externo

- **Ya decidida (delegada 4, CONTINUAR `:1370`): Niños en RV1909, P3, ola 5.** `jonah-3` (`Jonah/1/17`) da «Versículo
  no disponible» y `jonah-4` muestra el pez en lugar de la oración. Arreglo propuesto: anclas por versión para Jonás
  1:17 a 2:10 en RV1909. Es código del repo (`kidsStories.ts`, `[storyId].tsx`), mismo carril que `R9-678`. No hay hoy
  ningún mapa de versificación en `src/` (búsqueda por nombre de archivo: nada).
- **De Victor (editorial, contenido):** qué se hace con el resto. El código sigue igual: `scripturePrayers.ts:114`
  (`range('Jonah', 2, 1, 9)`: en RV1909 «orar la Escritura» empieza con el pez y no llega a «La salvación pertenece á
  Jehová»), `theology.ts:51` (`2 Corinthians/13/14`: en RV1909 es 13:13 y el 14 no existe), más lo que le pasó la 185
  (`R9-535`, la comparación alinea por número; `R9-538`, el landing compartido). Tres caminos:
  1. anclas por versión en el código, de a una pieza (lo recomendado: respeta la numeración propia de RV1909, que es
     la verdadera de esa edición); la tabla completa (12 capítulos de RV1909, 4 de SSE1569, Ro 16 de WEB) es diseño
     (L) y toca el lector, la comparación y el landing: no es de área tranquila;
  2. renumerar el pack RV1909 a la versificación de KJV y republicarlo: cambia cómo se presenta una Biblia histórica,
     y es publicación;
  3. aceptar lo que no sea Niños ni la oración de Jonás: el texto y la referencia mostrados son los verdaderos de esa
     versión, y solo lo ve quien bajó y eligió RV1909.
- **Espera algo externo (Pages):** el texto de RV1909 no está en el repo (solo `web/packs/versions.json`); vive en el
  pack publicado en GitHub Pages. De ahí dependen (a) medir los 4 «sin medir» (`kidsStories.ts:705` y `:739` de la
  entrada, hoy `:702` y `:745` aprox.; `messianicProphecies.ts:535`; `cross-references.ts:88`), que piden un GET al
  pack, y (b) el camino 2, que es republicar (con el OK de Victor). No toqué ni llamé a Pages.

### R9-554 — lo que falta de las licencias

Hecho en la 192 (visto en el repo): `scripts/build-third-party-licenses.js`, `src/data/thirdPartyLicenses.json`,
`app/features/third-party-licenses.tsx`, el enlace desde Ajustes y sus tres pruebas. Falta, según la entrada:

1. **`scopeNote` (de Victor, texto legal).** Hoy dice (es, `translations.ts:4104`): «Esta es la lista de los
   componentes de JavaScript que usa la app, generada a partir de sus dependencias, con la licencia que declara cada
   uno y el texto que trae. Los componentes nativos de Android se suman después.» (en `:10776`, equivalente). No
   afirma estar completa; no nombra las fuentes de iconos. Recomendación: aprobarla como está mientras falte el punto 2.
2. **Maven/Android (99 artefactos).** Pide Gradle: se genera en una máquina con el build nativo (la de la S194e o el
   CI de build), no en jest.
3. **Entypo (CC BY-SA 4.0) y Font Awesome (OFL 1.1):** el paquete no trae el texto y esas licencias están en la
   entrada «de conocimiento»: hay que copiarlas de la fuente oficial, no redactarlas (externo + Victor).
4. **Los 103 paquetes sin texto:** la pantalla ya los marca «sin texto en el paquete»; completar es opcional.
5. **En vivo:** cuánto pesa el JSON de 684 KB en Hermes, el AAB y la web, y el tiempo de abrir la pantalla.

Plazo que fija CONTINUAR (`:1220`): antes de salir de la Prueba interna.
