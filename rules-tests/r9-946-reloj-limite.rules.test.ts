/**
 * R9-946 (S233, carril E) — la LWW del borrador (`lwwOk` con `saneClock`)
 * sobre una nube cuyo reloj esta en el borde de lo sano (1e14 − 1) o fuera
 * (5e14), con lo que sella cada variante de `nextUpdatedAt` que mide
 * `__tests__/s233-r9-946-sello-reloj-no-sano.test.ts`:
 *
 *   - `hoy`: prev + 1 (1e14 sobre 1e14 − 1; 5e14 + 1 sobre 5e14);
 *   - `candidato`: «ahora» (BIG) cuando prev + 1 no es sano;
 *   - `tope`: 1e14 − 1.
 *
 * `saneClock` es `t < 1e14` (estricto): 1e14 no es sano. La regla fija lo que
 * el motor ve: nada de esto se arregla aqui.
 *
 *   CLOSED      — el borrador niega, las reglas vivas dejan;
 *   BOTH_ALLOW  — las dos dejan.
 */
import {
  type RulesTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {LIVE_RULES, NEW_RULES, rulesEnv, seed, stored} from './harness';

type Db = ReturnType<
  ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']
>;
type Data = Record<string, unknown>;
type Answer = 'allows' | 'denies';

const UID = 'ana';
/** Un `updatedAt` del tamaño de uno real: «ahora». */
const BIG = 1_765_800_000_000;
const LIMITE = 100_000_000_000_000;

const CLOSED = {live: 'allows', draft: 'denies'} as const;
const BOTH_ALLOW = {live: 'allows', draft: 'allows'} as const;

let live: RulesTestEnvironment;
let draft: RulesTestEnvironment;
let n = 0;
const fresh = (): string => `users/${UID}/notes/d${++n}`;
const asAna = (env: RulesTestEnvironment): Db =>
  env.authenticatedContext(UID).firestore();

beforeAll(async () => {
  live = await rulesEnv('r-946-live', {file: LIVE_RULES});
  draft = await rulesEnv('r-946-draft', {file: NEW_RULES});
});
afterAll(async () => {
  await live.cleanup();
  await draft.cleanup();
});

const both = async (docs: Record<string, Data>): Promise<void> => {
  await seed(live, docs);
  await seed(draft, docs);
};

async function expectRules(
  request: (db: Db) => Promise<unknown>,
  answers: {live: Answer; draft: Answer},
): Promise<void> {
  for (const [name, env] of [
    ['live', live],
    ['draft', draft],
  ] as const) {
    const pending = request(asAna(env));
    try {
      if (answers[name] === 'allows') await assertSucceeds(pending);
      else await assertFails(pending);
    } catch (err) {
      throw new Error(`${name} rules, expected it ${answers[name]}: ${err}`);
    }
  }
}

/** Como sube `pushOne`: merge. */
const merge =
  (p: string, data: Data) =>
  (db: Db): Promise<void> =>
    db.doc(p).set(data, {merge: true});

describe('R9-946 zona 2: la nube tiene 1e14 − 1 (sano, el mas alto)', () => {
  it('`hoy` (1e14) se niega: no es sano', async () => {
    const p = fresh();
    await both({[p]: {note: 'suya', updatedAt: LIMITE - 1}});
    await expectRules(merge(p, {note: 'mia', updatedAt: LIMITE}), CLOSED);
    expect(await stored(draft, p)).toEqual({
      note: 'suya',
      updatedAt: LIMITE - 1,
    });
  });

  it('`candidato` («ahora») se niega: es sano y mas viejo que la nube', async () => {
    const p = fresh();
    await both({[p]: {note: 'suya', updatedAt: LIMITE - 1}});
    await expectRules(merge(p, {note: 'mia', updatedAt: BIG}), CLOSED);
  });

  it('`tope` (1e14 − 1, el mismo reloj) pasa: la LWW es `>=`', async () => {
    const p = fresh();
    await both({[p]: {note: 'suya', updatedAt: LIMITE - 1}});
    await expectRules(
      merge(p, {note: 'mia', updatedAt: LIMITE - 1}),
      BOTH_ALLOW,
    );
    expect(await stored(draft, p)).toEqual({
      note: 'mia',
      updatedAt: LIMITE - 1,
    });
  });
});

describe('R9-946 zona 3: la nube tiene 5e14 (no sano: no bloquea)', () => {
  it('`hoy` (5e14 + 1) se niega: no es sano', async () => {
    const p = fresh();
    await both({[p]: {note: 'suya', updatedAt: 5e14}});
    await expectRules(merge(p, {note: 'mia', updatedAt: 5e14 + 1}), CLOSED);
  });

  it.each([
    ['`candidato` («ahora»)', BIG],
    ['`tope` (1e14 − 1)', LIMITE - 1],
  ])('%s pasa, y despues la nube esta bajo LWW', async (_label, t) => {
    const p = fresh();
    await both({[p]: {note: 'suya', updatedAt: 5e14}});
    await expectRules(merge(p, {note: 'mia', updatedAt: t}), BOTH_ALLOW);
    expect(await stored(draft, p)).toEqual({note: 'mia', updatedAt: t});
    await expectRules(merge(p, {note: 'vieja', updatedAt: t - 1}), CLOSED);
  });
});
