/**
 * R9-126 piece (4) — the LWW of `firestore.rules.draft` (`lwwOk`), on the
 * FILE. f3LwwSemantics.rules.test.ts measured the candidate with a rules text
 * of its own (wave 1); this is the same set of cases against the draft as it
 * stands, and against the live rules: every case asserts both answers, so a
 * deny of the draft is seen to pass with the old rules.
 *
 *   CLOSED      — the draft denies, the live rules allow;
 *   BOTH_ALLOW  — both allow (the side of the LWW that has to pass).
 *
 * The payloads are small notes: inside every cap, so the clock decides.
 */
import {
  type RulesTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import {LIVE_RULES, NEW_RULES, rulesEnv, seed, stored} from './harness';

type Db = ReturnType<
  ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']
>;
type Data = Record<string, unknown>;
type Answer = 'allows' | 'denies';

const UID = 'ana';
/** The size of a real `updatedAt` (ms since 1970). */
const BIG = 1_765_800_000_000;
const SYNCED = [
  'favorites',
  'notes',
  'highlights',
  'memoryCards',
  'reviewEvents',
] as const;

const CLOSED = {live: 'allows', draft: 'denies'} as const;
const BOTH_ALLOW = {live: 'allows', draft: 'allows'} as const;

let live: RulesTestEnvironment;
let draft: RulesTestEnvironment;
let n = 0;
/** A fresh doc path in `col`. */
const fresh = (col = 'notes'): string => `users/${UID}/${col}/d${++n}`;
const asAna = (env: RulesTestEnvironment): Db =>
  env.authenticatedContext(UID).firestore();

beforeAll(async () => {
  live = await rulesEnv('r-lww-live', {file: LIVE_RULES});
  draft = await rulesEnv('r-lww-draft', {file: NEW_RULES});
});
afterAll(async () => {
  await live.cleanup();
  await draft.cleanup();
});

const both = async (docs: Record<string, Data>): Promise<void> => {
  await seed(live, docs);
  await seed(draft, docs);
};

/** Runs `request` with each ruleset and checks each answer. */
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

/** A merge write of `data` to `p`, as pushOne does it. */
const merge =
  (p: string, data: Data) =>
  (db: Db): Promise<void> =>
    db.doc(p).set(data, {merge: true});

describe('create', () => {
  it('with a numeric updatedAt passes; without one, with null or with a string it is denied', async () => {
    await expectRules(merge(fresh(), {note: 'x', updatedAt: 1000}), BOTH_ALLOW);
    await expectRules(merge(fresh(), {note: 'x'}), CLOSED);
    await expectRules(merge(fresh(), {note: 'x', updatedAt: null}), CLOSED);
    await expectRules(
      merge(fresh(), {note: 'x', updatedAt: '2026-12-15T00:00:00.000Z'}),
      CLOSED,
    );
  });
});

describe('update over a cloud doc with a numeric clock', () => {
  it('newer and equal pass, older is denied (and the cloud keeps its copy)', async () => {
    const cloud = {note: 'cloud', updatedAt: 2000};
    const [a, b, c] = [fresh(), fresh(), fresh()];
    await both({[a]: cloud, [b]: cloud, [c]: cloud});
    await expectRules(merge(a, {note: 'newer', updatedAt: 3000}), BOTH_ALLOW);
    await expectRules(merge(b, {note: 'equal', updatedAt: 2000}), BOTH_ALLOW);
    await expectRules(merge(c, {note: 'older', updatedAt: 1999}), CLOSED);
    expect(await stored(draft, c)).toEqual(cloud);
  });

  it('a merge WITHOUT updatedAt inherits the cloud clock: it passes, and the clock stays', async () => {
    const p = fresh();
    await both({[p]: {note: 'cloud', updatedAt: 2000}});
    await expectRules(merge(p, {note: 'no clock'}), BOTH_ALLOW);
    expect(await stored(draft, p)).toEqual({note: 'no clock', updatedAt: 2000});
  });

  it('a request with null, a string or deleteField() as its clock is denied (the ways out of wave 1)', async () => {
    const escapes: Data[] = [
      {updatedAt: null},
      {updatedAt: 'x'},
      {updatedAt: firebase.firestore.FieldValue.delete()},
    ];
    for (const data of escapes) {
      const p = fresh();
      await both({[p]: {note: 'cloud', updatedAt: 2000}});
      await expectRules(merge(p, data), CLOSED);
    }
  });

  it('set() without merge and update(): older or with no clock is denied', async () => {
    const cloud = {note: 'cloud', updatedAt: 2000};
    const [a, b, c] = [fresh(), fresh(), fresh()];
    await both({[a]: cloud, [b]: cloud, [c]: cloud});
    await expectRules(
      db => db.doc(a).set({note: 'w', updatedAt: 1999}),
      CLOSED,
    );
    await expectRules(db => db.doc(b).update({updatedAt: 1999}), CLOSED);
    // No merge: the request's doc is the one sent, with no clock.
    await expectRules(db => db.doc(c).set({note: 'no clock'}), CLOSED);
    expect(await stored(draft, a)).toEqual(cloud);
    expect(await stored(draft, c)).toEqual(cloud);
  });

  it('int against float: is number covers both, and the comparison mixes them', async () => {
    const [a, b, c, d] = [fresh(), fresh(), fresh(), fresh()];
    await both({
      [a]: {updatedAt: 2000},
      [b]: {updatedAt: 2000},
      [c]: {updatedAt: 2000.5},
      [d]: {updatedAt: 2000.5},
    });
    await expectRules(merge(a, {updatedAt: 1999.5}), CLOSED);
    await expectRules(merge(b, {updatedAt: 2000.5}), BOTH_ALLOW);
    await expectRules(merge(c, {updatedAt: 2000}), CLOSED);
    await expectRules(merge(d, {updatedAt: 2001}), BOTH_ALLOW);
  });

  it('integers the size of a real clock (1.7e12) compare exactly', async () => {
    const [a, b, c] = [fresh(), fresh(), fresh()];
    await both({
      [a]: {updatedAt: BIG},
      [b]: {updatedAt: BIG},
      [c]: {updatedAt: BIG},
    });
    await expectRules(merge(a, {updatedAt: BIG - 1}), CLOSED);
    await expectRules(merge(b, {updatedAt: BIG}), BOTH_ALLOW);
    await expectRules(merge(c, {updatedAt: BIG + 1}), BOTH_ALLOW);
  });

  it('a tombstone is one more update: older denied, newer passes; an older edit does not revive it', async () => {
    const cloud = {note: 'cloud', updatedAt: 2000};
    const [a, b] = [fresh(), fresh()];
    await both({[a]: cloud, [b]: cloud});
    await expectRules(merge(a, {deleted: true, updatedAt: 1999}), CLOSED);
    await expectRules(merge(b, {deleted: true, updatedAt: 2001}), BOTH_ALLOW);
    await expectRules(merge(b, {deleted: false, updatedAt: 2000}), CLOSED);
    expect((await stored(draft, b))?.deleted).toBe(true);
  });

  it('a writeBatch with an older write and a valid one: the WHOLE batch is denied', async () => {
    const cloud = {note: 'cloud', updatedAt: 2000};
    const [old, fine] = [fresh(), fresh()];
    await both({[old]: cloud, [fine]: cloud});
    await expectRules(db => {
      const batch = db.batch();
      batch.set(db.doc(fine), {note: 'w', updatedAt: 3000}, {merge: true});
      batch.set(db.doc(old), {note: 'w', updatedAt: 1000}, {merge: true});
      return batch.commit();
    }, CLOSED);
    expect(await stored(draft, fine)).toEqual(cloud);
    expect(await stored(draft, old)).toEqual(cloud);
  });

  it('a transaction: older is denied', async () => {
    const p = fresh();
    await both({[p]: {note: 'cloud', updatedAt: 2000}});
    await expectRules(
      db =>
        db.runTransaction(async t => {
          await t.get(db.doc(p));
          t.set(db.doc(p), {note: 'tx', updatedAt: 1999}, {merge: true});
        }),
      CLOSED,
    );
  });
});

describe('a cloud doc without a numeric clock (an older version of the app)', () => {
  it.each([
    ['no updatedAt', {note: 'cloud'}],
    ['an ISO string', {note: 'cloud', updatedAt: '2026-12-15T00:00:00.000Z'}],
    ['null', {note: 'cloud', updatedAt: null}],
  ])(
    'with %s: does not block a write with a clock, and then it is under LWW',
    async (_label, cloud) => {
      const p = fresh();
      await both({[p]: cloud});
      await expectRules(merge(p, {note: 'w', updatedAt: 1}), BOTH_ALLOW);
      await expectRules(merge(p, {note: 'old', updatedAt: 0}), CLOSED);
    },
  );

  it.each([
    ['no updatedAt', {note: 'cloud'}],
    ['an ISO string', {note: 'cloud', updatedAt: '2026-12-15T00:00:00.000Z'}],
    ['null', {note: 'cloud', updatedAt: null}],
  ])(
    'with %s: a merge WITHOUT updatedAt is denied (the merged doc has no numeric clock)',
    async (_label, cloud) => {
      const p = fresh();
      await both({[p]: cloud});
      await expectRules(merge(p, {note: 'w'}), CLOSED);
    },
  );
});

/**
 * `saneClock` (revA H1): a clock is a number from 0 up to, not including,
 * 1e14 (year 5138). NaN, Infinity or 1e308 are `number` too: before it, one
 * of them in the cloud left the doc unwritable for good (only delete() got it
 * out). The web SDK writes them as they are.
 */
describe('a sane clock: a number in [0, 1e14)', () => {
  it.each([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['-1', -1],
    ['1e308', 1e308],
    ['1e14', 1e14],
    // Duet D4-7: the first integer past Number.MAX_SAFE_INTEGER (the web SDK
    // sends it as a double), far over 1e14.
    ['2^53', 2 ** 53],
  ])('a create with updatedAt %s is denied', async (_label, clock) => {
    await expectRules(merge(fresh(), {note: 'x', updatedAt: clock}), CLOSED);
  });

  it('the edges pass: 0 and 99 999 999 999 999', async () => {
    await expectRules(merge(fresh(), {note: 'x', updatedAt: 0}), BOTH_ALLOW);
    await expectRules(
      merge(fresh(), {note: 'x', updatedAt: 99_999_999_999_999}),
      BOTH_ALLOW,
    );
  });

  // Duet D4-7: the edges D4 measured, pinned. −0 is a number >= 0 (and the
  // cloud keeps it as −0); 1.5 is a number that is not an integer.
  it('a create with updatedAt −0 passes, and the cloud keeps −0', async () => {
    const p = fresh();
    await expectRules(merge(p, {note: 'x', updatedAt: -0}), BOTH_ALLOW);
    expect(Object.is((await stored(draft, p))?.updatedAt, -0)).toBe(true);
  });

  it('a create with updatedAt 1.5 passes', async () => {
    await expectRules(merge(fresh(), {note: 'x', updatedAt: 1.5}), BOTH_ALLOW);
  });

  it('a cloud clock of −0 is sane: a write with 0 passes (0 >= −0)', async () => {
    const p = fresh();
    await both({[p]: {note: 'cloud', updatedAt: -0}});
    await expectRules(merge(p, {note: 'w', updatedAt: 0}), BOTH_ALLOW);
  });

  it('a cloud clock of 1.5 is sane: a write with 1 is denied, one with 2 passes', async () => {
    const [a, b] = [fresh(), fresh()];
    await both({
      [a]: {note: 'cloud', updatedAt: 1.5},
      [b]: {note: 'cloud', updatedAt: 1.5},
    });
    await expectRules(merge(a, {note: 'w', updatedAt: 1}), CLOSED);
    await expectRules(merge(b, {note: 'w', updatedAt: 2}), BOTH_ALLOW);
  });

  it.each([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['1e308', 1e308],
    // Duet D4-7: 2^53 is a clock no device gets to, and not a sane one.
    ['2^53', 2 ** 53],
  ])(
    'a cloud doc poisoned with %s does not block a write with a sane clock, and then it is under LWW',
    async (_label, clock) => {
      const p = fresh();
      await both({[p]: {note: 'cloud', updatedAt: clock}});
      expect((await stored(draft, p))?.updatedAt).toBe(clock);
      await expectRules(merge(p, {note: 'w', updatedAt: BIG}), BOTH_ALLOW);
      await expectRules(merge(p, {note: 'old', updatedAt: BIG - 1}), CLOSED);
      expect(await stored(draft, p)).toEqual({note: 'w', updatedAt: BIG});
    },
  );
});

describe('delete', () => {
  it('a real delete() is not under the LWW; a re-create with an old clock then passes', async () => {
    const p = fresh();
    await both({[p]: {note: 'cloud', updatedAt: 2000}});
    await expectRules(db => db.doc(p).delete(), BOTH_ALLOW);
    expect(await stored(draft, p)).toBeUndefined();
    // resource == null: nothing to compare with.
    await expectRules(merge(p, {note: 'old', updatedAt: 1}), BOTH_ALLOW);
  });
});

describe.each(SYNCED.map(c => [c]))('the LWW in %s', col => {
  it('create with and without a clock; update older and newer', async () => {
    await expectRules(merge(fresh(col), {updatedAt: 1000}), BOTH_ALLOW);
    await expectRules(merge(fresh(col), {x: 1}), CLOSED);
    const [a, b] = [fresh(col), fresh(col)];
    await both({[a]: {updatedAt: 2000}, [b]: {updatedAt: 2000}});
    await expectRules(merge(a, {updatedAt: 1999}), CLOSED);
    await expectRules(merge(b, {updatedAt: 2001}), BOTH_ALLOW);
  });
});

describe('outside the LWW', () => {
  it('memoryStats/summary: a set() with an older "clock", or none, passes (it is recomputed whole)', async () => {
    const p = `users/${UID}/memoryStats/summary`;
    await both({[p]: {updatedAt: 2000, longestStreak: 3}});
    await expectRules(
      db => db.doc(p).set({updatedAt: 1000, longestStreak: 2}),
      BOTH_ALLOW,
    );
    await expectRules(db => db.doc(p).set({longestStreak: 1}), BOTH_ALLOW);
  });

  it('conflicts: a set() with an older "clock", or none, passes (a record has no updatedAt)', async () => {
    const p = `users/${UID}/conflicts/notes__n1`;
    await both({[p]: {id: 'notes__n1', updatedAt: 2000, resolvedAt: 2000}});
    await expectRules(
      db => db.doc(p).set({id: 'notes__n1', updatedAt: 1000}),
      BOTH_ALLOW,
    );
    await expectRules(
      db => db.doc(p).set({id: 'notes__n1', resolvedAt: 1}),
      BOTH_ALLOW,
    );
  });
});
