/**
 * R9-136 — `kept` in `firestore.rules.draft`: a cap looks only at what a
 * write CHANGES. With `{merge: true}` the rules see the merged doc, so a doc
 * the cloud already holds over a cap (written under the live rules) carries
 * that field into every push; without `kept`, not even its tombstone would
 * pass, and the delete would never reach the other devices.
 *
 * For each capped field, and for the 64-field count: a doc over the cap
 * (seeded past the rules) takes its tombstone, an edit of another field, a
 * rewrite that keeps the value and one that brings it inside the cap (also
 * one that only shortens it: a text, or the tags); it does NOT take a longer
 * value, nor another value of the same length. A
 * create has no `kept`: over the cap it is denied. Each case asserts both
 * rulesets (the live ones allow all of it).
 *
 * The caps are written here, not read from the draft: a cap changed by
 * mistake makes these fall.
 */
import {
  type RulesTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {LIVE_RULES, NEW_RULES, rulesEnv, seed} from './harness';

type Db = ReturnType<
  ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']
>;
type Data = Record<string, unknown>;
type Answer = 'allows' | 'denies';

const UID = 'ana';
const T = 1_765_000_000_000;

const CLOSED = {live: 'allows', draft: 'denies'} as const;
const BOTH_ALLOW = {live: 'allows', draft: 'allows'} as const;

/** `strOk(d, k, n, top)` of the draft: field → cap in characters. */
const CAPS = [
  ['text', 100_000],
  ['note', 200_000],
  ['verseId', 500],
  ['verseKey', 500],
  ['bookName', 500],
  ['book', 500],
  ['category', 500],
] as const;

let live: RulesTestEnvironment;
let draft: RulesTestEnvironment;
let n = 0;
const fresh = (): string => `users/${UID}/notes/k${++n}`;
const asAna = (env: RulesTestEnvironment): Db =>
  env.authenticatedContext(UID).firestore();

beforeAll(async () => {
  live = await rulesEnv('r-kept-live', {file: LIVE_RULES});
  draft = await rulesEnv('r-kept-draft', {file: NEW_RULES});
});
afterAll(async () => {
  await live.cleanup();
  await draft.cleanup();
});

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

/** A doc as the app leaves it in the cloud, with `extra` over it. */
const doc = (extra: Data, at = T): Data => ({
  chapter: 3,
  updatedAt: at,
  deleted: false,
  deletedAt: null,
  ...extra,
});

/**
 * `request` against a FRESH copy of `legacy` (seeded in both rulesets), so
 * every case starts from the same cloud.
 */
async function overLegacy(
  legacy: Data,
  request: (p: string) => (db: Db) => Promise<unknown>,
  answers: {live: Answer; draft: Answer},
): Promise<void> {
  const p = fresh();
  await seed(live, {[p]: legacy});
  await seed(draft, {[p]: legacy});
  await expectRules(request(p), answers);
}

const merge = (data: Data) => (p: string) => (db: Db) =>
  db.doc(p).set(data, {merge: true});
const replace = (data: Data) => (p: string) => (db: Db) => db.doc(p).set(data);
const create = (data: Data) => (db: Db) =>
  db.doc(fresh()).set(data, {merge: true});

/** What queueDelete sends with no copy (the intent path, the notes fold). */
const BARE_TOMBSTONE = {updatedAt: T + 1, deleted: true, deletedAt: T + 1};

/**
 * The cases of one over-cap value: `over` (in the cloud), `longer`,
 * `other` (same size, different), `inside` (within the cap) and `shorter`
 * (shorter than `over`, still over the cap: `strOk` lets a text the cloud
 * holds over its cap be SHORTENED, revA H4, and `tagsOk` the tags, S231).
 */
async function legacyCases(
  k: string,
  v: {
    over: unknown;
    longer: unknown;
    other: unknown;
    inside: unknown;
    shorter?: unknown;
  },
): Promise<void> {
  const legacy = doc({[k]: v.over});
  await overLegacy(legacy, merge(BARE_TOMBSTONE), BOTH_ALLOW);
  // queueDelete with the local copy: the same value.
  await overLegacy(legacy, merge({...legacy, ...BARE_TOMBSTONE}), BOTH_ALLOW);
  await overLegacy(legacy, merge({chapter: 4, updatedAt: T + 1}), BOTH_ALLOW);
  // A set() without merge that keeps the value.
  await overLegacy(legacy, replace({...legacy, updatedAt: T + 1}), BOTH_ALLOW);
  await overLegacy(legacy, merge({[k]: v.longer, updatedAt: T + 1}), CLOSED);
  await overLegacy(legacy, merge({[k]: v.other, updatedAt: T + 1}), CLOSED);
  await overLegacy(
    legacy,
    merge({[k]: v.inside, updatedAt: T + 1}),
    BOTH_ALLOW,
  );
  if (v.shorter !== undefined) {
    await overLegacy(
      legacy,
      merge({[k]: v.shorter, updatedAt: T + 1}),
      BOTH_ALLOW,
    );
    // The tombstone with the local copy, edited shorter offline.
    await overLegacy(
      legacy,
      merge({...legacy, ...BARE_TOMBSTONE, [k]: v.shorter}),
      BOTH_ALLOW,
    );
  }
}

describe.each(CAPS.map(([k, cap]) => [k, cap]))(
  '%s (cap %d characters)',
  (k, cap) => {
    it('create: at the cap and null pass; one over is denied (no `kept` on a create)', async () => {
      await expectRules(create(doc({[k]: 'x'.repeat(cap)})), BOTH_ALLOW);
      await expectRules(create(doc({[k]: null})), BOTH_ALLOW);
      await expectRules(create(doc({[k]: 'x'.repeat(cap + 1)})), CLOSED);
    });

    it('a doc already over the cap: tombstone, other edits and shortening pass; growing or changing it does not', async () => {
      await legacyCases(k, {
        over: 'x'.repeat(cap + 10),
        longer: 'x'.repeat(cap + 11),
        other: 'y'.repeat(cap + 10),
        inside: 'x'.repeat(cap),
        shorter: 'x'.repeat(cap + 5),
      });
    });
  },
);

// The shortening clause compares two TEXTS: a list in the request, or in the
// cloud, has a size() too, and without `is string` on each side it would pass
// as "shorter". One field of 500 stands for all (the clause is the same).
it('shortening is between texts: a list is not a shorter value, nor a longer cloud value', async () => {
  await overLegacy(
    doc({category: 'x'.repeat(510)}),
    merge({category: ['x'], updatedAt: T + 1}),
    CLOSED,
  );
  await overLegacy(
    doc({category: Array(510).fill('x')}),
    merge({category: 'x'.repeat(505), updatedAt: T + 1}),
    CLOSED,
  );
});

describe('a note of 250 000 characters in the cloud (revA H4)', () => {
  const legacy = doc({note: 'x'.repeat(250_000)});

  it('shortened to 240 000 (still over 200 000) passes', async () => {
    await overLegacy(
      legacy,
      merge({...legacy, note: 'x'.repeat(240_000), updatedAt: T + 1}),
      BOTH_ALLOW,
    );
  });

  it('250 001 is denied, and so is another text of the same 250 000', async () => {
    await overLegacy(
      legacy,
      merge({...legacy, note: 'x'.repeat(250_001), updatedAt: T + 1}),
      CLOSED,
    );
    await overLegacy(
      legacy,
      merge({...legacy, note: 'y'.repeat(250_000), updatedAt: T + 1}),
      CLOSED,
    );
  });
});

describe('tags (200 elements, 40 000 characters among them)', () => {
  it('create: null passes; 201 elements or 40 001 characters are denied', async () => {
    await expectRules(create(doc({tags: null})), BOTH_ALLOW);
    await expectRules(create(doc({tags: Array(201).fill('t')})), CLOSED);
    await expectRules(create(doc({tags: ['x'.repeat(40_001)]})), CLOSED);
  });

  it('a doc already over the count (210): fewer tags pass, still over 200', async () => {
    await legacyCases('tags', {
      over: Array(210).fill('t'),
      longer: Array(211).fill('t'),
      other: Array(210).fill('u'),
      inside: Array(200).fill('t'),
      shorter: Array(205).fill('t'),
    });
  });

  it('a doc already over the characters (200 × 4 700): shorter tags pass, still over 40 000', async () => {
    await legacyCases('tags', {
      over: Array(200).fill('x'.repeat(4_700)),
      longer: Array(200).fill('x'.repeat(4_701)),
      other: Array(200).fill('y'.repeat(4_700)),
      inside: ['corta'],
      shorter: Array(200).fill('x'.repeat(4_600)),
    });
  });

  // S231 — the shortening clause of `tagsOk`: neither the count nor the
  // characters among all go up, and at least one of them goes down. One
  // request per part of the clause (each tells the draft from a mutant).
  describe('shortening tags the cloud holds over a cap', () => {
    const tags = (data: unknown) => merge({tags: data, updatedAt: T + 1});

    it('fewer tags with the SAME characters among them pass', async () => {
      // 210 × 'tt' = 420 characters; 204 × 'tt' + one of 12 = 420 in 205.
      await overLegacy(
        doc({tags: Array(210).fill('tt')}),
        tags([...Array(204).fill('tt'), 't'.repeat(12)]),
        BOTH_ALLOW,
      );
    });

    it('fewer tags with MORE characters among them are denied', async () => {
      await overLegacy(
        doc({tags: Array(210).fill('t')}),
        tags(Array(205).fill('tt')),
        CLOSED,
      );
    });

    it('fewer characters in MORE tags are denied (200 × 4 700 to 201 × 4 600)', async () => {
      await overLegacy(
        doc({tags: Array(200).fill('x'.repeat(4_700))}),
        tags(Array(201).fill('x'.repeat(4_600))),
        CLOSED,
      );
    });

    // `join` of a list that holds a map is an ERROR in the rules, and an
    // error denies: on either side the clause opens nothing.
    it('a shorter list that holds a map is denied; so is shortening a cloud list that holds one', async () => {
      await overLegacy(
        doc({tags: Array(210).fill('t')}),
        tags([...Array(204).fill('t'), {a: 1}]),
        CLOSED,
      );
      await overLegacy(
        doc({tags: [...Array(209).fill('t'), {a: 1}]}),
        tags(Array(205).fill('t')),
        CLOSED,
      );
    });

    it('shortening is between lists: a text is not a shorter list, nor a list shorter than a text', async () => {
      await overLegacy(doc({tags: Array(210).fill('t')}), tags('t'), CLOSED);
      await overLegacy(
        doc({tags: 't'.repeat(300)}),
        tags(Array(205).fill('t')),
        CLOSED,
      );
    });

    it('a create has nothing to shorten: 205 tags are denied', async () => {
      await expectRules(create(doc({tags: Array(205).fill('t')})), CLOSED);
    });
  });
});

/**
 * R9-947 (Duet D4-2) — the tombstone of a doc the cloud already holds over a
 * cap, when the LOCAL copy it carries is not the cloud's. queueDelete sends
 * the last known local copy with `deleted: true` (payloadsReales); if that
 * copy was edited on this device (longer, or another text of the same
 * length, or one more tag), the field is neither `kept` nor shorter, and the
 * draft denies the tombstone: the delete never reaches the other devices and
 * the queue drops it after 8 tries (R9-33). The live rules allow all of it.
 * A tombstone that sends the field as `null` passes both.
 *
 * These rows pin the draft AS IT IS TODAY. Changing it (in the rules, or in
 * what queueDelete sends) is a decision still pending: whoever makes it turns
 * the CLOSED rows here on purpose, as 2d976f31 did with operaciones.
 */
describe('R9-947: a tombstone whose local copy differs, over a doc already over a cap', () => {
  /** queueDelete's tombstone: the local copy, `deleted: true`, a newer clock. */
  const tombstoneWith = (legacy: Data, local: Data) =>
    merge({...legacy, ...local, ...BARE_TOMBSTONE});

  const note = doc({note: 'x'.repeat(250_000)});
  const tags = doc({tags: Array(210).fill('t')});

  it('note (250 000 in the cloud): a tombstone with a longer copy (250 010) is denied', async () => {
    await overLegacy(
      note,
      tombstoneWith(note, {note: 'x'.repeat(250_010)}),
      CLOSED,
    );
  });

  it('note: a tombstone with another text of the same 250 000 is denied', async () => {
    await overLegacy(
      note,
      tombstoneWith(note, {note: 'y'.repeat(250_000)}),
      CLOSED,
    );
  });

  it('note: a tombstone with note: null passes', async () => {
    await overLegacy(note, tombstoneWith(note, {note: null}), BOTH_ALLOW);
  });

  it('tags (210 in the cloud): a tombstone with 211 tags is denied', async () => {
    await overLegacy(
      tags,
      tombstoneWith(tags, {tags: Array(211).fill('t')}),
      CLOSED,
    );
  });

  it('tags: a tombstone with another 210 tags of the same length is denied', async () => {
    await overLegacy(
      tags,
      tombstoneWith(tags, {tags: Array(210).fill('u')}),
      CLOSED,
    );
  });

  it('tags: a tombstone with tags: null passes', async () => {
    await overLegacy(tags, tombstoneWith(tags, {tags: null}), BOTH_ALLOW);
  });
});

describe('the 64-field count', () => {
  /** `count` fields in all, the app's own included. */
  const wide = (count: number): Data => {
    const base = doc({});
    const rest = count - Object.keys(base).length;
    return {
      ...base,
      ...Object.fromEntries(Array.from({length: rest}, (_, i) => [`f${i}`, i])),
    };
  };

  it('create: 64 pass, 65 do not', async () => {
    await expectRules(create(wide(64)), BOTH_ALLOW);
    await expectRules(create(wide(65)), CLOSED);
  });

  it('a doc already over the count (70, with deleted/deletedAt): tombstone, edits, a narrower rewrite pass; a new field does not', async () => {
    const legacy = wide(70);
    expect(Object.keys(legacy)).toHaveLength(70);
    await overLegacy(legacy, merge(BARE_TOMBSTONE), BOTH_ALLOW);
    await overLegacy(legacy, merge({f0: 99, updatedAt: T + 1}), BOTH_ALLOW);
    await overLegacy(
      legacy,
      replace({...legacy, updatedAt: T + 1}),
      BOTH_ALLOW,
    );
    await overLegacy(legacy, replace(wide(64)), BOTH_ALLOW);
    await overLegacy(legacy, merge({nuevo: 1, updatedAt: T + 1}), CLOSED);
  });

  // `d.size() <= resource.data.size()` alone counted the keys a tombstone ADDS:
  // a doc over 64 fields that lacked `deleted` / `deletedAt` (one written from
  // outside the app: every doc the app pushes has both) did not take its
  // tombstone (lane R's finding). The count also lets through a write that
  // adds nothing but those two and the clock.
  it('a doc over the count WITHOUT deleted/deletedAt takes its tombstone, and no other new field', async () => {
    const legacy = {
      ...Object.fromEntries(Array.from({length: 69}, (_, i) => [`f${i}`, i])),
      updatedAt: T,
    };
    await overLegacy(legacy, merge(BARE_TOMBSTONE), BOTH_ALLOW);
    await overLegacy(legacy, merge({...BARE_TOMBSTONE, nuevo: 1}), CLOSED);
    await overLegacy(legacy, merge({nuevo: 1, updatedAt: T + 1}), CLOSED);
  });

  // The cases below are revA's (S230): each one is the request that tells
  // the draft from a mutant the suite let through. All pass both rulesets.
  const bare = (count: number): Data =>
    Object.fromEntries(Array.from({length: count}, (_, i) => [`f${i}`, i]));

  // `updatedAt` in the list of keys a tombstone may add: a doc with no clock
  // at all (and no deleted/deletedAt) gets all three from its tombstone.
  it('a doc of 70 fields with NO clock takes its bare tombstone (it adds updatedAt too)', async () => {
    await overLegacy(bare(70), merge(BARE_TOMBSTONE), BOTH_ALLOW);
  });

  // `addedKeys`, not `affectedKeys`: what a write CHANGES in a field that
  // was there already is not a new key.
  it('a doc of 69 fields + clock takes a tombstone that also changes a field it had', async () => {
    await overLegacy(
      {...bare(69), updatedAt: T},
      merge({...BARE_TOMBSTONE, f0: 99}),
      BOTH_ALLOW,
    );
  });

  // `d.size() <= resource.data.size()`: a set() WITHOUT merge replaces the
  // doc; with a new field it is not a tombstone, and passes while it is not
  // wider than the cloud's (<=, not <: as wide passes too).
  it('a set() without merge, with a new field, over a doc of 70: 66 and 70 fields pass', async () => {
    const legacy = {...bare(69), updatedAt: T};
    await overLegacy(
      legacy,
      replace({...bare(64), nuevo: 1, updatedAt: T + 1}),
      BOTH_ALLOW,
    );
    await overLegacy(
      legacy,
      replace({...bare(68), nuevo: 1, updatedAt: T + 1}),
      BOTH_ALLOW,
    );
  });
});
