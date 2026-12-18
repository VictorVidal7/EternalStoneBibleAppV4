Sesión 242: la sesión de sync de `R9-961` (lo que midió el revisor de la 241), si Victor dijo «arreglar». Chat nuevo, en terminal.
**Principal: Fable 5.2 `high`**, desde el lunes 2026-12-21 a las 6 PM (antes, solo con el OK de Victor). Agentes: los
que hagan falta, Opus o Fable según el carril (`isolation: "worktree"`; `git checkout --detach <sha>`; el WIP de
`_scratch` en un commit APARTE y al final; «NO crees junction de `node_modules`» —jest corre sin él con
`node C:/projects/EternalStoneBibleAppV4/node_modules/jest/bin/jest.js`— y «¿qué te estorbó?» en cada encargo).
Nada de arreglos de sync sin revisor. Duet: planearlo AL ARRANCAR (revisor SALVO sync: aquí no).

Antes de nada:
- `git status`, `git log --oneline -3`: `main` = `origin/main` con la 241 mergeada si Victor dio el OK (si no, la
  rama `fix/s241-r9-240`: pedirle el OK una vez). `git worktree list` limpio. Rama nueva desde `main`:
  `fix/s242-r9-961`.
- **La decisión de Victor sobre `R9-961`** (CONTINUAR §8, 241): si no la dio, preguntársela UNA vez
  (AskUserQuestion: arreglar ahora / aceptar el hueco). Si es «aceptar»: marcar la entrada (✅ ACEPTADO, con su
  frase), validador, y la sesión termina ahí con el paso 0 de abajo como único trabajo.
- Leé `detail/S230-reglas-lww.md` §20 entero y §19; la entrada `R9-961` de `BUGS.md` y el cierre de `R9-240`;
  `RECETAS.md`, «El orden del puente en jest»; `noteArrived`, `retireOwn`, `isOwnCopy`, `noteOwnAcked` y el `flush`
  de `src/lib/sync/SyncEngine.ts`; las filas «R9-240 (S241) …» de `__tests__/SyncEngine.test.ts` (las del revisor
  son las de `R9-961`).
- Memoria: `feedback_essb-regression-test-must-fail-first`, `feedback_essb-minimize-firestore-sync`.

## 0. El fuzz del revisor (antes de diseñar; va también si Victor acepta `R9-961`)
- `S241_FUZZ_N=200 [S241_FUZZ_LARGO=1]` sobre `__tests__/SyncEngine.test.ts` («S241 revisor FUZZ»): 50 a 60 de 200
  casos terminan con local ≠ nube, sin conflicto y con la cola vacía, IGUAL en los dos órdenes (VISTOS 241). ¿Es del
  fuzz (rechazos al azar, un descarte de `R9-33`) o un hallazgo? Reducir UNA semilla a una prueba chica. Se numera
  solo si da pérdida o «lo mío contra lo mío» con un productor real. Hipótesis del asesor, SIN medir: el otro
  escribiendo con un reloj más viejo que mi copia confirmada (`R9-126`, reglas vivas); probarla primero. Ojo: pasa de
  8 GB con más de ~500 semillas por proceso.
## 1. Medir (jest, con la fila del puente)
- Las tres filas del revisor ya fijan el daño (el espejo `modified`, el espejo `removed`, la reversión tardía). Falta
  la fila de lo que el arreglo NO debe romper: la copia del otro que llega de verdad DESPUÉS de mi ack (sigue
  retirando), el eco que no se levanta (un payload igual a la vista), `stop()` con el eco en la fila, dos motores.
## 2. Diseñar y arreglar (decide el principal, por la delegación del diseño técnico de sync)
- Candidata de §20: «ack esperando su eco». Mientras el eco pendiente de una escritura confirmada no llegó, toda
  entrega NO pendiente del doc se levantó antes de esa escritura: no retira ni es lo último de la nube. Decidir qué
  se hace con esa copia (ignorarla, o el conflicto con keepTheirs SUBIENDO: hoy no sube y deja el teléfono y la
  nube aparte) y cómo se cierra la espera cuando el eco no se levanta. Cubre (d) de `R9-240` (el `removed` de mi
  eco tras su ack): mirar si las seis viejas que caen con lag pasan.
- Cada pieza con su prueba vista fallar sin ella (revert por pieza); la matriz de vecinos es la suite con
  `SYNC_MOCK_SNAPSHOT_LAG=3`, antes y después (hoy caen 9, y es lo esperado: la lista, en `RECETAS.md`); un revisor de
  sync.
## 3. Cierre
- `validate` por partes si la memoria no da (tsc, lint, format:check; jest con `--maxWorkers=4`); `npm run
  test:rules` verde. Sin Metro ni worktrees al validar.
- `BUGS.md` / VISTOS / PENDIENTES / CONTINUAR §4, §7, §8 / `RECETAS.md`; §21 en `detail/S230-reglas-lww.md`.
  Validador 0/0/«sin etiqueta: 0».
- En toda parada, el último comando es `DOCS/REVIEW_2026-09/tools/esfuerzo.cjs.txt <esfuerzo> <opus|fable>`; el
  mensaje final da primero P1 + P2, después el modelo y el esfuerzo, y pega ENTERO el prompt siguiente.

Pendientes de Victor que no son de esta sesión (una línea, no insistir): Android vitals → DEX code optimization;
Zero Tap: control el 2027-02-01; `R9-551`: borrar el `5e8f…` en Firebase; `R9-550`: confirmar en Play Console;
«Restaurar» con éxito pide otra cuenta Google en el AVD; RevenueCat no recibe los reembolsos de Play; H2 de `R9-949`
con su cuenta (PENDIENTES 236); aspecto de la 237e (§8); Duet D31, opcional (§8, 239); `R9-240` en un teléfono real
(PENDIENTES 240); (c) y `R9-961` con el motor real en el AVD (PENDIENTES 241).
