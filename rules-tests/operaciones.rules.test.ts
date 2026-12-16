/**
 * R9-136 — every Firestore request the app makes, made as the app makes it
 * (same paths, same doc ids, same `where`/`orderBy`/`limit`, same payloads,
 * same `set` with or without `{merge: true}`), against BOTH rulesets: what the
 * app does today has to stay allowed when `firestore.rules.draft` is published.
 *
 * The inventory, by reading (S230). Every client request goes through
 * `getFirestore()` (src/lib/sync/firestore.ts); `functions/` and
 * `vercel/gift-code-redeem/` use the Admin SDK, which the rules do not see.
 *
 *   SyncEngine.ts:3862/3923/3989  listener per adapter: onSnapshot
 *     ({includeMetadataChanges: true}) of users/{uid}/{c} where updatedAt >=
 *     floor; :3934 the same without the filter if building it throws.
 *     c = favorites, notes, highlights, memoryCards, reviewEvents.
 *   SyncEngine.ts:3937            get of one doc of c (`lookup`, a `removed`).
 *   SyncEngine.ts:7444-7459       pushOne: set(data, {merge: true}) of a
 *     queued entry (writeEntity / tombstoneEntity, :179-199, and the bare
 *     tombstone of an intent, :2980). Queued for favorites, notes,
 *     highlights, memoryCards; nothing queues reviewEvents any more.
 *     Who queues: the screens and contexts (favoriteToRemote, noteToRemote,
 *     highlightToRemote, cardToRemote), the initial bulk push
 *     (SyncEngine.ts:7095-7128, `pullAllLocal` of the same builders plus
 *     `deleted: false`), and a backup restore (BackupService.ts:1302-1389,
 *     the same fields after its `coerce*`, and `{}` tombstones of the fold).
 *   SyncEngine.ts:5992-5997, :6020 reviewEvents cleanup: where updatedAt <
 *     cutoff, orderBy updatedAt asc, limit 200, get; delete of each doc.
 *   SyncEngine.ts:6907-6910       conflicts/{id}: set (no merge) of a
 *     resolved conflict.
 *   SyncEngine.ts:6945-6949       conflicts: orderBy resolvedAt desc,
 *     limit 500, get.
 *   memoryStatsSync.ts:188-191    memoryStats/summary: get.
 *   memoryStatsSync.ts:258-261    memoryStats/summary: set (no merge).
 *   retiredBookmarksMigration.ts:168-171  favorites where verseId in (<= 10
 *     keys), get.
 *   retiredBookmarksMigration.ts:250-252  bookmarks: get of the collection.
 *   retiredBookmarksMigration.ts:357-360  bookmarks/{id}: delete.
 *   deleteAccountData.ts:73-76, :88  for each of the 8 USER_DATA_COLLECTIONS:
 *     limit(200), get; delete of each doc.
 */
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {LIVE_RULES, NEW_RULES, rulesEnv, seed, stored} from './harness';

type Db = ReturnType<
  ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']
>;
type Query = ReturnType<ReturnType<Db['collection']>['limit']>;

const UID = 'ana';
const NOW = 1_765_000_000_000;
const DAY = 86_400_000;
/** SyncEngine's CURSOR_SAFETY_MARGIN_MS order of magnitude: any floor works. */
const FLOOR = NOW - 5 * 60_000;

/** What `queueWrite` queues (SyncEngine.ts `writeEntity`). */
function written<T extends object>(data: T, updatedAt = NOW) {
  return {...data, updatedAt, deleted: false, deletedAt: null};
}

/** What `queueDelete` queues (SyncEngine.ts `tombstoneEntity`). */
function tombstone(lastKnown: object | undefined, at = NOW + 1000) {
  return {...(lastKnown ?? {}), updatedAt: at, deleted: true, deletedAt: at};
}

// The payloads, field for field (favoriteToRemote, noteToRemote,
// highlightToRemote, cardToRemote, ResolvedConflictRecord, MemoryStatsSummary),
// with the absent optionals as the explicit nulls nullifyUndefined sends.
const favorite = {
  id: 'fav_1765000000000_x1',
  verseId: 'Juan:3:16',
  book: 'Juan',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito',
  category: 'other',
  rating: 5,
  tags: ['salvación', 'amor'],
  note: null,
  createdAt: NOW - DAY,
};
const note = {
  book: 'Juan',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo',
  note: 'Mi nota.\n'.repeat(300),
  createdAt: NOW - DAY,
  version: 'RVR1960',
  verseEnd: 17,
  quoteSig: 3735928559,
};
const highlight = {
  verseId: 'Genesis:1:1',
  bookId: 'Genesis',
  chapter: 1,
  verse: 1,
  color: '#FFF59D',
  category: null,
  note: null,
  createdAt: NOW - DAY,
};
const card = {
  verseKey: 'Juan/3/16',
  bookName: 'Juan',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo',
  version: 'RVR1960',
  box: 2,
  dueAt: '2026-12-20T00:00:00.000Z',
  addedAt: '2026-12-01T00:00:00.000Z',
  lastReviewedAt: '2026-12-14T00:00:00.000Z',
  reviewCount: 3,
  lapseCount: 1,
  ease: 2.5,
};
const OLD_REVIEW_AT = NOW - 400 * DAY;
const reviewEvent = {
  verseKey: 'Juan/3/16',
  bookName: 'Juan',
  grade: 'good',
  boxBefore: 1,
  boxAfter: 2,
  intervalDays: null,
  reviewedAt: OLD_REVIEW_AT,
};
const summary = {
  updatedAt: NOW,
  longestStreak: 12,
  earliestReviewMs: NOW - 300 * DAY,
  recentDays: Object.fromEntries(
    Array.from({length: 365}, (_, i) => [String(NOW - i * DAY), i % 7]),
  ),
  retentionBands: {
    '0-1': {total: 10, recalled: 8},
    '2-7': {total: 5, recalled: 4},
  },
};
const conflict = {
  id: 'notes__note_1',
  collection: 'notes',
  docId: 'note_1',
  localVersion: written(note, NOW - 10),
  remoteVersion: written({...note, note: 'la otra'}, NOW - 5),
  differingFields: ['note'],
  detectedAt: NOW - 1000,
  resolvedAt: NOW,
  choice: 'keepMine',
  resolvedValue: written(note, NOW),
};

/** The doc id pushOne uses (SyncEngine.ts `toDocId`: `/` → `~`). */
const CARD_ID = 'Juan~3~16';
const REVIEW_ID = `Juan~3~16__${OLD_REVIEW_AT}`;

const SYNCED = [
  ['favorites', favorite.id, written(favorite)],
  ['notes', 'note_1', written(note)],
  ['highlights', highlight.verseId, written(highlight)],
  ['memoryCards', CARD_ID, written(card)],
  ['reviewEvents', REVIEW_ID, written(reviewEvent, OLD_REVIEW_AT)],
] as const;
/** The ones something still queues (pushOne). */
const PUSHED = SYNCED.filter(([c]) => c !== 'reviewEvents');

/** deleteAccountData.ts USER_DATA_COLLECTIONS. */
const USER_DATA_COLLECTIONS = [
  'favorites',
  'notes',
  'highlights',
  'bookmarks',
  'memoryCards',
  'reviewEvents',
  'memoryStats',
  'conflicts',
];

/** Everything the app may find in the cloud of one account. */
function account(): Record<string, Record<string, unknown>> {
  const docs: Record<string, Record<string, unknown>> = {};
  for (const [c, id, data] of SYNCED) docs[`users/${UID}/${c}/${id}`] = data;
  docs[`users/${UID}/memoryStats/summary`] = summary;
  docs[`users/${UID}/conflicts/${conflict.id}`] = conflict;
  docs[`users/${UID}/bookmarks/bm_1`] = {
    id: 'bm_1',
    book: 'Juan',
    chapter: 3,
    verse: 16,
    text: 'Porque de tal manera',
    label: 'leer',
    createdAt: NOW - 30 * DAY,
  };
  return docs;
}

/**
 * The engine's listener: resolves with the size of the first snapshot that
 * came from the server, rejects with the listener's error.
 */
function firstServerSnapshot(query: Query): Promise<number> {
  return new Promise((resolve, reject) => {
    const off = query.onSnapshot(
      {includeMetadataChanges: true},
      snap => {
        if (snap.metadata.fromCache) return;
        off();
        resolve(snap.size);
      },
      err => {
        off();
        reject(err);
      },
    );
  });
}

describe.each([
  ['vivas', LIVE_RULES, 'o2-app-live'],
  ['borrador', NEW_RULES, 'o2-app-draft'],
])('what the app does, with the %s rules', (_label, file, name) => {
  let env: RulesTestEnvironment;
  let db: Db;

  beforeAll(async () => {
    // For the draft this is also the proof it compiles: a ruleset the
    // emulator rejects makes this throw.
    env = await rulesEnv(name, {file});
    db = env
      .authenticatedContext(UID, {firebase: {sign_in_provider: 'google.com'}})
      .firestore();
  });
  beforeEach(async () => {
    await seed(env, account());
  });
  afterEach(async () => {
    await env.clearFirestore();
  });
  afterAll(async () => {
    await env.cleanup();
  });

  describe.each(SYNCED.map(([c]) => [c]))('%s', c => {
    const coll = () => db.collection(`users/${UID}/${c}`);

    it('the listener, first attach (floor 0) and later (floor > 0)', async () => {
      await expect(
        assertSucceeds(firstServerSnapshot(coll().where('updatedAt', '>=', 0))),
      ).resolves.toBe(1);
      await assertSucceeds(
        firstServerSnapshot(coll().where('updatedAt', '>=', FLOOR)),
      );
    });

    it('the listener without the filter (the fallback)', async () => {
      await expect(assertSucceeds(firstServerSnapshot(coll()))).resolves.toBe(
        1,
      );
    });

    it('lookup: get of a doc, there or gone', async () => {
      const [, id] = SYNCED.find(([k]) => k === c)!;
      await assertSucceeds(coll().doc(id).get());
      await assertSucceeds(coll().doc('not-there').get());
    });
  });

  describe.each(PUSHED.map(([c, id, data]) => [c, id, data]))(
    'pushOne to %s',
    (c, id, data) => {
      const ref = () => db.collection(`users/${UID}/${c}`).doc(id);

      it('a new doc, an edit over the cloud copy', async () => {
        await assertSucceeds(
          db
            .collection(`users/${UID}/${c}`)
            .doc('nuevo')
            .set(data, {merge: true}),
        );
        await assertSucceeds(
          ref().set({...data, updatedAt: NOW + 5}, {merge: true}),
        );
      });

      it('a tombstone with the last known copy, and a bare one', async () => {
        await assertSucceeds(ref().set(tombstone(data), {merge: true}));
        // The intent path (:2980) and the notes fold (`data: {}`).
        await assertSucceeds(
          ref().set(tombstone(undefined, NOW + 2000), {merge: true}),
        );
        expect((await stored(env, `users/${UID}/${c}/${id}`))?.deleted).toBe(
          true,
        );
      });

      it('a rewrite over a tombstone (deleted: false)', async () => {
        await seed(env, {[`users/${UID}/${c}/${id}`]: tombstone(data)});
        await assertSucceeds(
          ref().set(written(data, NOW + 3000), {merge: true}),
        );
      });
    },
  );

  it('reviewEvents cleanup: the query and the delete', async () => {
    const coll = db.collection(`users/${UID}/reviewEvents`);
    const snap = await assertSucceeds(
      coll
        .where('updatedAt', '<', NOW - 365 * DAY)
        .orderBy('updatedAt', 'asc')
        .limit(200)
        .get(),
    );
    expect(snap.size).toBe(1);
    await assertSucceeds(coll.doc(REVIEW_ID).delete());
  });

  it('conflicts: logResolvedConflict (set) and fetchResolvedConflicts', async () => {
    const coll = db.collection(`users/${UID}/conflicts`);
    await assertSucceeds(
      coll.doc('highlights__Genesis:1:1').set({...conflict, choice: 'merge'}),
    );
    const snap = await assertSucceeds(
      coll.orderBy('resolvedAt', 'desc').limit(500).get(),
    );
    expect(snap.size).toBe(2);
  });

  it('memoryStats/summary: the fresh-device get and the write', async () => {
    const ref = db.collection(`users/${UID}/memoryStats`).doc('summary');
    await assertSucceeds(ref.get());
    await assertSucceeds(ref.set({...summary, longestStreak: 13}));
    await env.clearFirestore();
    await assertSucceeds(ref.get()); // an account with no aggregate yet
    await assertSucceeds(ref.set(summary)); // its first one
  });

  it('retired bookmarks: the favorites check, the read, the delete', async () => {
    const keys = Array.from({length: 10}, (_, i) => `Juan:3:${i + 10}`);
    const snap = await assertSucceeds(
      db
        .collection(`users/${UID}/favorites`)
        .where('verseId', 'in', keys)
        .get(),
    );
    expect(snap.size).toBe(1);
    const bookmarks = db.collection(`users/${UID}/bookmarks`);
    expect((await assertSucceeds(bookmarks.get())).size).toBe(1);
    await assertSucceeds(bookmarks.doc('bm_1').delete());
  });

  it('delete account: each collection, page by page, doc by doc', async () => {
    for (const c of USER_DATA_COLLECTIONS) {
      const coll = db.collection(`users/${UID}/${c}`);
      const page = await assertSucceeds(coll.limit(200).get());
      expect(page.size).toBe(1);
      for (const doc of page.docs) {
        await assertSucceeds(coll.doc(doc.id).delete());
      }
      expect((await assertSucceeds(coll.limit(200).get())).size).toBe(0);
    }
  });
});

/**
 * A doc the cloud already holds over a cap (written under the live rules,
 * before the draft is published). With `{merge: true}` the rules see the
 * MERGED doc, so the over-cap field is in every push to it. Since 2d976f31 a
 * cap looks only at what the write CHANGES (`kept` in the draft): the
 * tombstone and an edit of another field pass; growing the field does not
 * (rules-tests/kept.rules.test.ts, field by field). What the draft still
 * refuses of the app: a long note (> 200 000 characters: the UI has no
 * maxLength) from the start.
 */
describe('a doc over a cap, with the draft', () => {
  let live: RulesTestEnvironment;
  let draft: RulesTestEnvironment;
  const path = `users/${UID}/notes/note_1`;
  const ctx = (env: RulesTestEnvironment) =>
    env
      .authenticatedContext(UID, {firebase: {sign_in_provider: 'google.com'}})
      .firestore();

  beforeAll(async () => {
    live = await rulesEnv('o2-app-legacy-live', {file: LIVE_RULES});
    draft = await rulesEnv('o2-app-legacy-draft', {file: NEW_RULES});
  });
  afterEach(async () => {
    await live.clearFirestore();
    await draft.clearFirestore();
  });
  afterAll(async () => {
    await live.cleanup();
    await draft.cleanup();
  });

  it('a note of 200 001 characters: the live rules take it, the draft does not', async () => {
    const big = written({...note, note: 'x'.repeat(200_001)});
    await assertSucceeds(ctx(live).doc(path).set(big, {merge: true}));
    await assertFails(ctx(draft).doc(path).set(big, {merge: true}));
  });

  // Until 2d976f31 this test said "no tombstone passes" and asserted
  // assertFails for both tombstones on the draft: the merged doc kept the
  // 250 000 characters, and the cap looked at the whole doc. That was the
  // defect (the delete never reached the other devices; the queue dropped it
  // after 8 tries). With `kept` the cap looks only at what the write changes,
  // so both tombstones pass now, ON PURPOSE.
  it('a legacy note over the cap: both tombstones pass, and an edit that shortens it', async () => {
    const legacy = written({...note, note: 'x'.repeat(250_000)}, NOW - DAY);
    const bare = tombstone(undefined);
    const edit = written({...note, note: 'corta'}, NOW + 10);
    // Each push on its own copy of the legacy doc: a passing tombstone moves
    // the cloud's clock past the edit's.
    for (const env of [live, draft]) {
      // The intent path and the notes fold: no copy, the merged doc keeps
      // the 250 000 characters unchanged.
      await seed(env, {[path]: legacy});
      await assertSucceeds(ctx(env).doc(path).set(bare, {merge: true}));
      // queueDelete sends the local copy, which carries the same note.
      await seed(env, {[path]: legacy});
      await assertSucceeds(
        ctx(env).doc(path).set(tombstone(legacy), {merge: true}),
      );
      expect((await stored(env, path))?.deleted).toBe(true);
      // The edit replaces `note` with one inside the cap.
      await seed(env, {[path]: legacy});
      await assertSucceeds(ctx(env).doc(path).set(edit, {merge: true}));
      // A plain delete (deleteAccountData) clears it too.
      await seed(env, {[path]: legacy});
      await assertSucceeds(ctx(env).doc(path).delete());
    }
  });

  // Duet D4-7: the edit above ('corta') is inside the cap, so it passes by
  // the cap itself and never reaches the draft's clause for a text the cloud
  // holds over its cap (`strOk`: it may be SHORTENED, revA H4). This edit
  // stays OVER the cap: on the draft only that clause lets it through.
  it('a legacy note over the cap: an edit that shortens it and stays over the cap (250 000 → 240 000)', async () => {
    const legacy = written({...note, note: 'x'.repeat(250_000)}, NOW - DAY);
    const edit = written({...note, note: 'x'.repeat(240_000)}, NOW + 10);
    for (const env of [live, draft]) {
      await seed(env, {[path]: legacy});
      await assertSucceeds(ctx(env).doc(path).set(edit, {merge: true}));
      expect(
        ((await stored(env, path))?.note as string | undefined)?.length,
      ).toBe(240_000);
    }
  });
});
