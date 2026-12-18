Sesión 241: la sesión de sync de `R9-240` (lo que midió la 240 en nativo), compuerta H2. Chat nuevo, en terminal.
**Principal: Fable 5.2 `high`**, desde el lunes 2026-12-21 a las 6 PM (antes, solo con el OK de Victor). Agentes: los
que hagan falta, Opus o Fable según el carril (`isolation: "worktree"`; `git checkout --detach <sha>`; el WIP de
`_scratch` en un commit APARTE y al final; «NO crees junction de `node_modules`» —jest corre sin él con
`node C:/projects/EternalStoneBibleAppV4/node_modules/jest/bin/jest.js`— y «¿qué te estorbó?» en cada encargo).
Nada de arreglos de sync sin revisor. Duet: planearlo AL ARRANCAR (no compila Android; revisor SALVO sync: aquí no).

Antes de nada:
- `git status`, `git log --oneline -3`: `main` = `origin/main` (la 240 mergeada, si Victor dio el OK; si no, la rama
  `fix/s240-r9-240` con los docs). `git worktree list` limpio. Rama nueva desde `main`: `fix/s241-r9-240`.
- Leé `detail/S230-reglas-lww.md` §19 entero (lo medido, el mecanismo del puente, lo que toca en el motor, la
  hipótesis de `hasPendingWrites`), la entrada de `R9-240` en `BUGS.md` (la nota de la 240) y las de `R9-243`,
  `R9-247`, `R9-248`, `R9-190`, `R9-237`, `R9-239` y `R9-182`; `noteArrived`, `retireOwn`, `isOwnCopy`,
  `noteOwnAcked` y el `catch` de `flush` en `src/lib/sync/SyncEngine.ts`; `wrapQuerySnapshot` en
  `src/lib/sync/firestore.ts`; CONTINUAR §7.
- Memoria: `feedback_essb-regression-test-must-fail-first`, `feedback_essb-minimize-firestore-sync`.

## 0. Nombrar el productor (leer, antes de medir)
- (d): ¿qué subida del motor de hoy saca de la vista un doc que está en ella (un reloj por debajo del piso)? Desde la
  230 el motor sella por encima de la copia, y desde la 234 el restore también. (b′) con reversión `removed`: ¿qué
  negación que no sea de la LWW cae sobre un doc sin copia en la vista (la interfaz ya corta `note` y `tags`)? (c) sí
  tiene productor (dos ediciones seguidas del mismo doc con la vista grande). Lo que no tenga productor, se anota y
  no se arregla.
## 1. Medir el daño en el motor (jest, antes de diseñar)
- Con el mock, en el ORDEN MEDIDO: (b′) el rechazo → el eco tardío de la escritura rechazada → la reversión `removed`
  (la prueba de `R9-190`/`R9-243` con ese orden); (c) el eco de W1 después del ack de W2 (con y sin conflicto); (d)
  con las reglas vivas, el `removed` de mi eco bajo el piso después de su ack. Cada sonda con su control.
- Numerar solo lo que dé pérdida o «lo mío contra lo mío» medido (la regla de `detail/VISTOS-SIN-NUMERO.md`).
## 2. Diseñar y arreglar (decide el principal, por la delegación del diseño técnico de sync)
- Candidata de §19: pasar `hasPendingWrites` por el envoltorio y no tomar por ajena una entrega `added`/`modified`
  pendiente (216 de 216 tardías lo traen); (d) no lo cubre (un `removed` nunca lo trae). Medir el merge.
- Cada pieza con su prueba vista fallar sin ella (revert por pieza); la matriz de vecinos; un revisor de sync.
## 3. Cierre
- `validate` por partes si la memoria no da (tsc, lint, format:check; jest con `--maxWorkers=4`); `npm run
  test:rules` verde. Sin Metro ni worktrees al validar.
- `BUGS.md` / VISTOS / PENDIENTES / CONTINUAR §4, §7, §8 / `RECETAS.md`; §20 en `detail/S230-reglas-lww.md`.
  Validador 0/0/«sin etiqueta: 0».
- En toda parada, el último comando es `DOCS/REVIEW_2026-09/tools/esfuerzo.cjs.txt <esfuerzo> <opus|fable>`; el
  mensaje final da primero P1 + P2, después el modelo y el esfuerzo, y pega ENTERO el prompt siguiente.

Pendientes de Victor que no son de esta sesión (una línea, no insistir): Android vitals → DEX code optimization;
Zero Tap: control el 2027-02-01; `R9-551`: borrar el `5e8f…` en Firebase; `R9-550`: confirmar en Play Console;
«Restaurar» con éxito pide otra cuenta Google en el AVD; RevenueCat no recibe los reembolsos de Play; H2 de `R9-949`
con su cuenta (PENDIENTES 236); aspecto de la 237e (§8); Duet D31, opcional (§8, 239); `R9-240` en un teléfono real
(PENDIENTES 240).
