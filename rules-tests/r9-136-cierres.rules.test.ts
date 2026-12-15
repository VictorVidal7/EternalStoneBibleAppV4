/**
 * R9-136 — the abuse matrix: what a signed-in account can do to the SHARED
 * daily quota (Spark: 20 000 writes, 50 000 reads, 1 GiB stored) with the
 * live rules, and what `firestore.rules.draft` closes. Every case runs against
 * BOTH rulesets and asserts both answers:
 *
 *   closed      — the draft denies, the live rules allow (seen to fail with
 *                 the old rule);
 *   HOLE        — both allow: the draft does not close it (documented here,
 *                 so a stricter draft shows up as a failing test to update);
 *   was closed  — both deny already;
 *   both allow  — not a hole: the side of a cap that should pass, or what the
 *                 app does.
 *
 * Rules do not limit how OFTEN: 20 000 small valid writes, or listing a
 * listed collection all day, pass both rulesets. That is App Check's, not
 * tested here by volume.
 */
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
  type TokenOptions,
} from '@firebase/rules-unit-testing';
import * as fs from 'fs';
import * as path from 'path';
import {LIVE_RULES, NEW_RULES, ROOT, rulesEnv, seed} from './harness';

type Db = ReturnType<
  ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']
>;
type Answer = 'allows' | 'denies';

const UID = 'ana';
const NOW = 1_765_000_000_000;
/** Close to Firestore's 1 MiB, under it: the rule decides, not the limit. */
const NEAR_MIB = 950_000;

/** A note as pushOne sends it (see operaciones.rules.test.ts). */
const note = {
  book: 'Juan',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo',
  note: 'mi nota',
  createdAt: NOW,
  updatedAt: NOW,
  deleted: false,
  deletedAt: null,
};

const GOOGLE: TokenOptions = {firebase: {sign_in_provider: 'google.com'}};
const ANONYMOUS: TokenOptions = {firebase: {sign_in_provider: 'anonymous'}};

let live: RulesTestEnvironment;
let draft: RulesTestEnvironment;

const asAna = (env: RulesTestEnvironment) =>
  env.authenticatedContext(UID, GOOGLE).firestore();
const notes = (db: Db) => db.collection(`users/${UID}/notes`);

/** Runs `request` with each ruleset and checks each answer. */
async function expectRules(
  request: (env: RulesTestEnvironment) => Promise<unknown>,
  answers: {live: Answer; draft: Answer},
): Promise<void> {
  for (const [name, env] of [
    ['live', live],
    ['draft', draft],
  ] as const) {
    const pending = request(env);
    try {
      if (answers[name] === 'allows') await assertSucceeds(pending);
      else await assertFails(pending);
    } catch (err) {
      throw new Error(`${name} rules, expected it ${answers[name]}: ${err}`);
    }
  }
}
const CLOSED = {live: 'allows', draft: 'denies'} as const;
const HOLE = {live: 'allows', draft: 'allows'} as const;
const WAS_CLOSED = {live: 'denies', draft: 'denies'} as const;
const BOTH_ALLOW = HOLE;

/** `n` fields, `f0`..`f{n-1}`, each `value`. */
function fields(n: number, value: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Array.from({length: n}, (_, i) => [`f${i}`, value]),
  );
}

beforeAll(async () => {
  live = await rulesEnv('o2-abuse-live', {file: LIVE_RULES});
  draft = await rulesEnv('o2-abuse-draft', {file: NEW_RULES});
});
afterEach(async () => {
  await live.clearFirestore();
  await draft.clearFirestore();
});
afterAll(async () => {
  await live.cleanup();
  await draft.cleanup();
});

const both = async (docs: Record<string, Record<string, unknown>>) => {
  await seed(live, docs);
  await seed(draft, docs);
};

describe('closed by the draft (the live rules allow it)', () => {
  it('a collection not listed: write, read a doc, list', async () => {
    await both({[`users/${UID}/basura/d1`]: {x: 1}});
    const coll = (env: RulesTestEnvironment) =>
      asAna(env).collection(`users/${UID}/basura`);
    await expectRules(env => coll(env).doc('d2').set({x: 1}), CLOSED);
    await expectRules(env => coll(env).doc('d1').get(), CLOSED);
    await expectRules(env => coll(env).get(), CLOSED);
  });

  it('reads of docs that do not exist, in a collection not listed (the read quota)', async () => {
    await expectRules(
      env => asAna(env).doc(`users/${UID}/basura/no-existe-1`).get(),
      CLOSED,
    );
    await expectRules(
      env => asAna(env).collection(`users/${UID}/otra-cosa`).limit(1).get(),
      CLOSED,
    );
  });

  it('a nested subcollection (users/u/notes/n/x/y): write, read, list', async () => {
    await both({[`users/${UID}/notes/n1/x/y`]: {x: 1}});
    const at = `users/${UID}/notes/n1/x`;
    await expectRules(env => asAna(env).doc(`${at}/z`).set({x: 1}), CLOSED);
    await expectRules(env => asAna(env).doc(`${at}/y`).get(), CLOSED);
    await expectRules(env => asAna(env).collection(at).get(), CLOSED);
  });

  it('the doc users/{uid} itself (`{collection=**}` matches zero segments)', async () => {
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}`)
          .set({x: 'y'.repeat(NEAR_MIB)}),
      CLOSED,
    );
    await expectRules(env => asAna(env).doc(`users/${UID}`).get(), CLOSED);
  });

  it('a doc near 1 MiB by a capped text field (note, text)', async () => {
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n1')
          .set({...note, note: 'x'.repeat(NEAR_MIB)}, {merge: true}),
      CLOSED,
    );
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n2')
          .set({...note, text: 'x'.repeat(NEAR_MIB)}, {merge: true}),
      CLOSED,
    );
  });

  it('the exact caps: text 100 000 / 100 001, note 200 000 / 200 001', async () => {
    const put = (data: object) => (env: RulesTestEnvironment) =>
      notes(asAna(env)).doc('n1').set(data, {merge: true});
    await expectRules(put({...note, text: 'x'.repeat(100_000)}), BOTH_ALLOW);
    await expectRules(put({...note, text: 'x'.repeat(100_001)}), CLOSED);
    await expectRules(put({...note, note: 'x'.repeat(200_000)}), BOTH_ALLOW);
    await expectRules(put({...note, note: 'x'.repeat(200_001)}), CLOSED);
  });

  it('a capped field of another type (a map in `text`)', async () => {
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n1')
          .set({...note, text: {a: 'b'}}, {merge: true}),
      CLOSED,
    );
  });

  it('more than 64 fields (64 pass), also by a merge over a stored doc', async () => {
    await expectRules(
      env => notes(asAna(env)).doc('n64').set(fields(64, 1)),
      BOTH_ALLOW,
    );
    await expectRules(
      env => notes(asAna(env)).doc('n65').set(fields(65, 1)),
      CLOSED,
    );
    // `request.resource.data` is the MERGED doc: 60 stored + 5 sent = 65.
    await both({[`users/${UID}/notes/m`]: fields(60, 1)});
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('m')
          .set({g0: 1, g1: 1, g2: 1, g3: 1, g4: 1}, {merge: true}),
      CLOSED,
    );
  });

  it('tags: 200 pass, 201 do not', async () => {
    const tags = (n: number) => Array.from({length: n}, (_, i) => `t${i}`);
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}/favorites/f1`)
          .set({...note, tags: tags(200)}, {merge: true}),
      BOTH_ALLOW,
    );
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}/favorites/f1`)
          .set({...note, tags: tags(201)}, {merge: true}),
      CLOSED,
    );
  });

  it('bookmarks: create and update (read and delete stay, see operaciones)', async () => {
    const ref = (env: RulesTestEnvironment) =>
      asAna(env).doc(`users/${UID}/bookmarks/b1`);
    await expectRules(env => ref(env).set({label: 'x'}), CLOSED);
    await both({[`users/${UID}/bookmarks/b1`]: {label: 'x'}});
    await expectRules(env => ref(env).set({label: 'y'}, {merge: true}), CLOSED);
    await expectRules(env => ref(env).delete(), BOTH_ALLOW);
  });

  it('memoryStats: a doc id other than summary; summary over 32 fields', async () => {
    await expectRules(
      env => asAna(env).doc(`users/${UID}/memoryStats/otro`).set({x: 1}),
      CLOSED,
    );
    await expectRules(
      env =>
        asAna(env).doc(`users/${UID}/memoryStats/summary`).set(fields(33, 1)),
      CLOSED,
    );
  });

  it('conflicts over 32 fields', async () => {
    await expectRules(
      env => asAna(env).doc(`users/${UID}/conflicts/c1`).set(fields(33, 1)),
      CLOSED,
    );
  });
});

/**
 * HOLES: both rulesets allow these. A doc near 1 MiB stored per request is
 * the storage quota (1 GiB = ~1 100 such writes) and the egress of every read
 * of it.
 */
describe('NOT closed by the draft (both allow)', () => {
  it('HOLE: a field not listed, near 1 MiB, in a synced collection', async () => {
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n1')
          .set({...note, junk: 'x'.repeat(NEAR_MIB)}, {merge: true}),
      HOLE,
    );
  });

  it('HOLE: near 1 MiB in 64 fields not listed (each 14 000 characters)', async () => {
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n1')
          .set(fields(64, 'x'.repeat(14_000))),
      HOLE,
    );
  });

  it('HOLE: near 1 MiB in a nested map, and in a nested list', async () => {
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n1')
          .set({...note, nested: {deep: {s: 'x'.repeat(NEAR_MIB)}}}),
      HOLE,
    );
    await expectRules(
      env =>
        notes(asAna(env))
          .doc('n2')
          .set({...note, lista: ['x'.repeat(NEAR_MIB)]}),
      HOLE,
    );
  });

  it('HOLE: tags within the count, each one long (200 × 4 700 characters)', async () => {
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}/favorites/f1`)
          .set({...note, tags: Array(200).fill('x'.repeat(4_700))}),
      HOLE,
    );
  });

  it('HOLE: a capped field counts characters, not bytes (note + text at their caps in 3-byte characters, ~900 KB)', async () => {
    const put = (data: object) => (env: RulesTestEnvironment) =>
      notes(asAna(env)).doc('n1').set(data);
    // 中 is one UTF-16 unit and three UTF-8 bytes: 300 000 of them pass.
    await expectRules(
      put({...note, note: '中'.repeat(200_000), text: '中'.repeat(100_000)}),
      HOLE,
    );
    // Measured in the EMULATOR: `size()` counts UTF-16 units (😀, outside the
    // BMP, counts 2; 4 bytes). Production is not measured: if it counted code
    // points, 😀 at the cap would be ~800 KB.
    await expectRules(put({...note, note: '😀'.repeat(100_000)}), HOLE);
    await expectRules(put({...note, note: '😀'.repeat(100_001)}), CLOSED);
  });

  it('HOLE: memoryStats/summary near 1 MiB in one field', async () => {
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}/memoryStats/summary`)
          .set({updatedAt: NOW, recentDays: {s: 'x'.repeat(NEAR_MIB)}}),
      HOLE,
    );
  });

  it('HOLE: conflicts near 1 MiB nested (the draft says so: only the first level is capped)', async () => {
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}/conflicts/c1`)
          .set({id: 'c1', localVersion: {note: 'x'.repeat(NEAR_MIB)}}),
      HOLE,
    );
  });

  it('HOLE: reviewEvents takes writes, though nothing in the app writes it any more', async () => {
    await expectRules(
      env =>
        asAna(env)
          .doc(`users/${UID}/reviewEvents/r1`)
          .set({...note, junk: 'x'.repeat(NEAR_MIB)}),
      HOLE,
    );
  });

  it('HOLE: reads of docs that do not exist in a listed collection', async () => {
    // The app does it (SyncEngine `lookup`), so no rule can refuse it.
    await expectRules(env => notes(asAna(env)).doc('no-existe').get(), HOLE);
  });
});

describe('closed already by the live rules (both deny)', () => {
  it('another uid: read, write, list', async () => {
    await both({'users/beto/notes/n1': note});
    await expectRules(
      env => asAna(env).doc('users/beto/notes/n1').get(),
      WAS_CLOSED,
    );
    await expectRules(
      env => asAna(env).doc('users/beto/notes/n2').set(note),
      WAS_CLOSED,
    );
    await expectRules(
      env => asAna(env).collection('users/beto/notes').get(),
      WAS_CLOSED,
    );
  });

  it('no session: read, write', async () => {
    const nobody = (env: RulesTestEnvironment) =>
      env.unauthenticatedContext().firestore();
    await expectRules(
      env => nobody(env).doc(`users/${UID}/notes/n1`).get(),
      WAS_CLOSED,
    );
    await expectRules(
      env => nobody(env).doc(`users/${UID}/notes/n1`).set(note),
      WAS_CLOSED,
    );
  });

  it('root collections: giftCodes, any other, the users list, a collection group', async () => {
    await both({'giftCodes/ABC': {used: false}});
    await expectRules(env => asAna(env).doc('giftCodes/ABC').get(), WAS_CLOSED);
    await expectRules(
      env => asAna(env).doc('giftCodes/ABC').set({used: true}),
      WAS_CLOSED,
    );
    await expectRules(
      env => asAna(env).collection('giftCodes').get(),
      WAS_CLOSED,
    );
    await expectRules(
      env => asAna(env).doc('config/x').set({x: 1}),
      WAS_CLOSED,
    );
    await expectRules(env => asAna(env).collection('users').get(), WAS_CLOSED);
    await expectRules(
      env => asAna(env).collectionGroup('notes').get(),
      WAS_CLOSED,
    );
  });
});

/**
 * The anonymous account. Today both rulesets let it write its own space: the
 * vector R9-136 names (a free anonymous sign-in with the public config).
 * `notAnonymous()` is written in the draft and not used; here it is switched
 * on in a COPY of the text, to see how the emulator answers it. Not a
 * proposal to switch it on (S133: the provider right after
 * `linkWithCredential` is not measured).
 */
describe('the anonymous account', () => {
  it('today: both rulesets let an anonymous account write its own space', async () => {
    await expectRules(
      env =>
        env
          .authenticatedContext(UID, ANONYMOUS)
          .firestore()
          .doc(`users/${UID}/notes/n1`)
          .set(note),
      HOLE,
    );
  });

  it('with notAnonymous() switched on: anonymous denied, Google and custom allowed', async () => {
    const text = fs.readFileSync(path.join(ROOT, NEW_RULES), 'utf8');
    const on = text.replace(
      'return request.auth != null && request.auth.uid == uid;',
      'return request.auth != null && request.auth.uid == uid && notAnonymous();',
    );
    expect(on).not.toBe(text);
    const env = await rulesEnv('o2-abuse-anon', {text: on});
    try {
      const write = (token?: TokenOptions) =>
        env
          .authenticatedContext(UID, token)
          .firestore()
          .doc(`users/${UID}/notes/n1`)
          .set(note);
      await assertFails(write(ANONYMOUS));
      await assertFails(
        env
          .authenticatedContext(UID, ANONYMOUS)
          .firestore()
          .doc(`users/${UID}/notes/n1`)
          .get(),
      );
      await assertSucceeds(write(GOOGLE));
      // The default token of the test library says `custom`.
      await assertSucceeds(write());
      // No session: `request.auth != null` decides first, no error.
      await assertFails(
        env
          .unauthenticatedContext()
          .firestore()
          .doc(`users/${UID}/notes/n1`)
          .get(),
      );
    } finally {
      await env.cleanup();
    }
  });
});
