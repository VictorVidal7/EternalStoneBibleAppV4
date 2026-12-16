/**
 * R9-136 — what `firestore.rules.draft` lets the owner do in EACH collection
 * of `USER_DATA_COLLECTIONS` (src/lib/sync/deleteAccountData.ts), measured in
 * the emulator. `__tests__/firestoreRules.test.ts` reads the draft with
 * regular expressions and passes with a broken draft; this asks the rules.
 *
 * The table below decides one row per collection. A collection added to
 * USER_DATA_COLLECTIONS without a row here makes the first test fall: its
 * rules have to be decided, not inherited.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  type RulesTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {NEW_RULES, ROOT, rulesEnv, seed} from './harness';

// deleteAccountData.ts imports the native Firestore and the logger: neither
// is used to read the list.
jest.mock('../src/lib/sync/firestore', () => ({getFirestore: jest.fn()}));
jest.mock('../src/lib/utils/logger', () => ({
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));
import {USER_DATA_COLLECTIONS} from '../src/lib/sync/deleteAccountData';

type Db = ReturnType<
  ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']
>;

/**
 * - synced: read, write with a clock (create and update), delete;
 * - readDelete: read and delete, never written (the app only migrates it);
 * - summaryOnly: only the doc `summary` is written; read and delete;
 * - noClock: written without `updatedAt` (outside the LWW); read and delete.
 */
type Row = 'synced' | 'readDelete' | 'summaryOnly' | 'noClock';
const ROWS: Record<string, Row> = {
  favorites: 'synced',
  notes: 'synced',
  highlights: 'synced',
  memoryCards: 'synced',
  reviewEvents: 'synced',
  bookmarks: 'readDelete',
  memoryStats: 'summaryOnly',
  conflicts: 'noClock',
};

const UID = 'ana';
const NOW = 1_765_000_000_000;

let env: RulesTestEnvironment;
let db: Db;

beforeAll(async () => {
  env = await rulesEnv('r-colecciones', {file: NEW_RULES});
  db = env.authenticatedContext(UID).firestore();
});
afterEach(async () => {
  await env.clearFirestore();
});
afterAll(async () => {
  await env.cleanup();
});

it('every collection of USER_DATA_COLLECTIONS has its row, and no row is left over', () => {
  expect(Object.keys(ROWS).sort()).toEqual([...USER_DATA_COLLECTIONS].sort());
});

// Each test below asks about a collection by NAME: one more name in a list
// of the ruleset (a collection opened by mistake) is asked by none of them
// (Duet D3, mutant M04: only the regular expressions of
// `__tests__/firestoreRules.test.ts` saw it). This reads the lists of the
// ruleset under test, the same file the emulator loaded.
it('the ruleset lists exactly the collections of USER_DATA_COLLECTIONS, and no other', () => {
  const text = fs.readFileSync(path.join(ROOT, NEW_RULES), 'utf8');
  const lists = Array.from(text.matchAll(/\bc in \[([^\]]*)\]/g), m => m[1]);
  expect(lists).toHaveLength(2);
  const listed = lists.flatMap(l =>
    Array.from(l.matchAll(/'([^']+)'/g), m => m[1]),
  );
  expect([...listed].sort()).toEqual([...USER_DATA_COLLECTIONS].sort());
});

/** A doc inside every cap, with a clock: what an entity looks like. */
const entity = (at = NOW) => ({note: 'x', updatedAt: at, deleted: false});

describe.each(Object.entries(ROWS))('%s (%s)', (c, row) => {
  const coll = () => db.collection(`users/${UID}/${c}`);
  const id = row === 'summaryOnly' ? 'summary' : 'd1';

  beforeEach(async () => {
    await seed(env, {[`users/${UID}/${c}/${id}`]: entity(NOW - 1000)});
  });

  it('read: a doc, one that is not there, the collection', async () => {
    await assertSucceeds(coll().doc(id).get());
    await assertSucceeds(coll().doc('no-existe').get());
    await assertSucceeds(coll().limit(200).get());
  });

  it('delete', async () => {
    await assertSucceeds(coll().doc(id).delete());
  });

  it('write', async () => {
    const write = (docId: string, data: object) =>
      coll().doc(docId).set(data, {merge: true});
    switch (row) {
      case 'synced':
        await assertSucceeds(write('d2', entity()));
        await assertSucceeds(write(id, entity()));
        await assertFails(write('d3', {note: 'x'}));
        break;
      case 'readDelete':
        await assertFails(write('d2', entity()));
        await assertFails(write(id, entity()));
        break;
      case 'summaryOnly':
        await assertSucceeds(write(id, {longestStreak: 1}));
        await assertFails(write('otro', entity()));
        break;
      case 'noClock':
        await assertSucceeds(write('d2', {id: 'd2', resolvedAt: NOW}));
        await assertSucceeds(write(id, {id, resolvedAt: NOW}));
        break;
    }
  });
});

describe('a collection NOT in the list', () => {
  it.each([['basura'], ['notesX'], ['Notes']])(
    '%s: read, list, write (with a clock) and delete are denied',
    async c => {
      await seed(env, {[`users/${UID}/${c}/d1`]: entity()});
      const coll = db.collection(`users/${UID}/${c}`);
      await assertFails(coll.doc('d1').get());
      await assertFails(coll.get());
      await assertFails(coll.doc('d2').set(entity(), {merge: true}));
      await assertFails(coll.doc('d1').delete());
    },
  );

  it('a doc called summary, or a conflict record, outside memoryStats / conflicts is denied', async () => {
    for (const c of ['basura', 'bookmarks', 'notes']) {
      await assertFails(
        db.doc(`users/${UID}/${c}/summary`).set({longestStreak: 1}),
      );
    }
    await assertFails(
      db.doc(`users/${UID}/bookmarks/c1`).set({id: 'c1', resolvedAt: NOW}),
    );
  });
});
