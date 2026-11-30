/**
 * Version-gate coverage for data-loader.web.ts's initializeBibleData (Phase
 * 3, red-letter web port). Before this gate, `packLoadedKey` alone made a
 * pack's AsyncStorage flag permanent — once a browser imported a pack, a
 * server-side content update (e.g. the Phase 1 WEB re-ingest, commit
 * 086882b) never reached it. `initializeBibleData` now also fetches
 * web-bootstrap.json and compares its per-pack sha256 against
 * `packVersionKey`'s stored value, re-importing whenever they differ — and
 * degrades to the original flag-only check if the manifest is unreachable.
 *
 * R9-109: the manifest sha256 is also checked against the BYTES before they
 * are imported. So the fixture below serves, for each pack file, bytes that
 * really hash to the sha256 the manifest pins (computed with node's own
 * crypto, an implementation independent of the app's sha256Hex). It used to
 * serve the same 8 zero bytes for every pack under made-up hashes
 * ('sha-rvr-current'), which is exactly the case the loader now refuses:
 * the assertions of the first five cases are unchanged, only what the fake
 * Pages serves became true.
 *
 * Mocks stub ONLY what a unit test cannot run, over the real modules: the
 * real `bibleDB` instance with `initialize`/`insertVerses` spied (they open
 * and write the OPFS database), and the real `expo-sqlite` with
 * `deserializeDatabaseAsync` replaced (it needs the web SQLite worker). A
 * literal factory would have BEEN those modules inside this test. The
 * expo-sqlite stub goes through a closure because `jest.mock` factories run
 * while this file's imports are being evaluated, before the `const mock...`
 * below exists.
 *
 * AsyncStorage itself needs no local mock — jest.setup.js already installs
 * the official in-memory `@react-native-async-storage/async-storage/jest/
 * async-storage-mock` for every test, so this file just seeds/reads it
 * directly and resets it with `AsyncStorage.clear()` between cases.
 */
import {createHash} from 'crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import bibleDB from '../src/lib/database';
import {
  initializeBibleData,
  MANIFEST_TIMEOUT_MS,
  WEB_PACK_STALL_MS,
} from '../src/lib/database/data-loader.web';
import {packLoadedKey, packVersionKey} from '../src/lib/database/pack-import';

const mockGetAllAsync = jest.fn(async (_sql: unknown) => [
  {
    book_id: 1,
    book_name: 'Genesis',
    chapter: 1,
    verse: 1,
    text: 'In the beginning, God created the heavens and the earth.',
  },
]);
const mockCloseAsync = jest.fn(async (): Promise<void> => undefined);
const mockDeserializeDatabaseAsync = jest.fn(async (_bytes: unknown) => ({
  getAllAsync: (sql: unknown) => mockGetAllAsync(sql),
  closeAsync: () => mockCloseAsync(),
}));
jest.mock('expo-sqlite', () => ({
  ...jest.requireActual('expo-sqlite'),
  deserializeDatabaseAsync: (bytes: unknown) =>
    mockDeserializeDatabaseAsync(bytes),
}));

let mockInitialize: jest.SpyInstance;
let mockInsertVerses: jest.SpyInstance;

interface FakeResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

/** Stand-in pack bytes: what matters here is only what they hash to. */
function packBytes(label: string): Uint8Array {
  return new Uint8Array(Buffer.from(`SQLite format 3\0 fixture: ${label}`));
}

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const RVR_BYTES = packBytes('rvr1960, current');
const WEB_BYTES = packBytes('web, current');
const WEB_BYTES_NEW = packBytes('web, after the re-ingest');
const RVR_SHA = sha256Of(RVR_BYTES);
const WEB_SHA = sha256Of(WEB_BYTES);
const WEB_SHA_NEW = sha256Of(WEB_BYTES_NEW);

/** What the fake Pages serves for each pack file, unless a case overrides it. */
const SERVED_BY_DEFAULT: Record<string, Uint8Array> = {
  'rvr1960.sqlite': RVR_BYTES,
  'web.sqlite': WEB_BYTES,
};

function buildManifest(rvrSha = RVR_SHA, webSha = WEB_SHA) {
  return {
    schema: 1,
    generated: '2026-07-23',
    packs: [
      {
        id: 'RVR1960',
        file: 'rvr1960.sqlite',
        bytes: 0,
        sha256: rvrSha,
        verseCount: 0,
      },
      {id: 'WEB', file: 'web.sqlite', bytes: 0, sha256: webSha, verseCount: 0},
    ],
    redLetter: {
      file: 'web-red-letter.json',
      bytes: 0,
      sha256: 'irrelevant-to-this-file',
      entries: 0,
      spans: 0,
    },
  };
}

/**
 * Routes `fetch` by URL: the manifest per `manifestMode`, else the pack file's
 * bytes from `served` (a copy, so nothing downstream can alias the fixture),
 * or an HTTP 404 for a file `served` maps to `null`.
 */
function installFetchMock(
  manifestMode:
    {kind: 'ok'; manifest: unknown} | {kind: 'reject'} | {kind: 'http-error'},
  served: Record<string, Uint8Array | null> = {},
): jest.Mock {
  const files = {...SERVED_BY_DEFAULT, ...served};
  const mock = jest.fn(async (input: unknown): Promise<FakeResponse> => {
    const url = String(input);
    if (url.endsWith('web-bootstrap.json')) {
      if (manifestMode.kind === 'reject') {
        throw new Error('network down');
      }
      if (manifestMode.kind === 'http-error') {
        return {
          ok: false,
          status: 500,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => manifestMode.manifest,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    // Any other URL is a pack-file fetch (rvr1960.sqlite / web.sqlite).
    const bytes = files[url.slice(url.lastIndexOf('/') + 1)];
    if (bytes === null) {
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    if (!bytes) {
      throw new Error(`the fake Pages has no ${url}`);
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      arrayBuffer: async () => new Uint8Array(bytes).buffer,
    };
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

/** The pack files (not the manifest) a boot actually downloaded. */
function packFilesFetched(fetchMock: jest.Mock): string[] {
  return fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter(url => !url.endsWith('web-bootstrap.json'))
    .map(url => url.slice(url.lastIndexOf('/') + 1));
}

/** The bytes each `deserializeDatabaseAsync` call was handed, as sha256. */
function deserializedShas(): string[] {
  return mockDeserializeDatabaseAsync.mock.calls.map(([bytes]) =>
    sha256Of(bytes as Uint8Array),
  );
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockInitialize = jest
    .spyOn(bibleDB, 'initialize')
    .mockImplementation(async () => undefined);
  mockInsertVerses = jest
    .spyOn(bibleDB, 'insertVerses')
    .mockImplementation(async () => undefined);
});

afterEach(() => {
  mockInitialize.mockRestore();
  mockInsertVerses.mockRestore();
});

describe('initializeBibleData version gate', () => {
  it('skips the import when the flag is true and the stored hash matches the manifest sha256', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA);
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(packVersionKey('WEB'), WEB_SHA);
    const fetchMock = installFetchMock({kind: 'ok', manifest: buildManifest()});

    await initializeBibleData();

    // Only the manifest itself was fetched — neither pack file was touched.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockInsertVerses).not.toHaveBeenCalled();
  });

  it('re-imports when the stored hash differs from the manifest, even though the flag is true', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA);
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(
      packVersionKey('WEB'),
      'stale-hash-from-before-the-reingest',
    );
    const fetchMock = installFetchMock(
      {kind: 'ok', manifest: buildManifest(RVR_SHA, WEB_SHA_NEW)},
      {'web.sqlite': WEB_BYTES_NEW},
    );

    await initializeBibleData();

    // Manifest + only the WEB pack file (RVR1960 still matched, so skipped).
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockInsertVerses).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(WEB_SHA_NEW);
    // The flag importWebPack sets is untouched by the gate logic itself.
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
  });

  it('imports both packs on a fresh browser with nothing stored yet', async () => {
    const fetchMock = installFetchMock({kind: 'ok', manifest: buildManifest()});

    await initializeBibleData();

    expect(fetchMock).toHaveBeenCalledTimes(3); // manifest + 2 pack files
    expect(mockInsertVerses).toHaveBeenCalledTimes(2);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(RVR_SHA);
    expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(WEB_SHA);
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
  });

  it('falls back to flag-only behavior when the manifest fetch rejects, without throwing', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true'); // should stay skipped
    // WEB has never been loaded — should still import despite the manifest
    // being unreachable.
    installFetchMock({kind: 'reject'});

    await expect(initializeBibleData()).resolves.toBeUndefined();

    expect(mockInsertVerses).toHaveBeenCalledTimes(1);
    // No manifest was ever readable, so no sha256 was available to store.
    expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBeNull();
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
  });

  it('falls back to flag-only behavior when the manifest responds non-200, without throwing', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    installFetchMock({kind: 'http-error'});

    await expect(initializeBibleData()).resolves.toBeUndefined();

    // Both flags were already true, and with no manifest there's nothing to
    // compare against — the original flag-only check skips both.
    expect(mockInsertVerses).not.toHaveBeenCalled();
  });
});

describe('the bytes are checked against the manifest before they are imported (R9-109)', () => {
  // The same LENGTH as the good pack, like the contaminated RVR1960 pack that
  // sat next to the manifest in the default build output: a size check would
  // not have caught it.
  const RVR_BYTES_BAD = packBytes('rvr1960, CHATBOT');
  const RVR_BYTES_OLD = packBytes('rvr1960, before the fix');
  const RVR_SHA_OLD = sha256Of(RVR_BYTES_OLD);

  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  /** A browser that already reads both packs, RVR1960 on its OLD version. */
  async function seedBootedOnOldRvr() {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA_OLD);
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(packVersionKey('WEB'), WEB_SHA);
  }

  it('the bad fixture really is the same size and a different hash', () => {
    expect(RVR_BYTES_BAD.length).toBe(RVR_BYTES.length);
    expect(sha256Of(RVR_BYTES_BAD)).not.toBe(RVR_SHA);
  });

  it('refuses a mismatching pack on a fresh browser — nothing imported, flagged or recorded — and the next start retries', async () => {
    installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'rvr1960.sqlite': RVR_BYTES_BAD},
    );

    await expect(initializeBibleData()).rejects.toThrow(
      /rvr1960\.sqlite does NOT match/,
    );

    expect(mockDeserializeDatabaseAsync).not.toHaveBeenCalled();
    expect(mockInsertVerses).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBeNull();
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBeNull();
    // Loud: logged, naming both hashes, not swallowed.
    const logged = errorSpy.mock.calls.map(args => args.map(String).join(' '));
    expect(logged).toEqual([
      expect.stringContaining(
        `pins sha256 ${RVR_SHA}, the ${RVR_BYTES_BAD.length} bytes served ` +
          `hash to ${sha256Of(RVR_BYTES_BAD)}`,
      ),
    ]);

    // Next start: Pages serves the good bytes again.
    const fetchMock = installFetchMock({kind: 'ok', manifest: buildManifest()});
    await initializeBibleData();

    expect(packFilesFetched(fetchMock)).toEqual([
      'rvr1960.sqlite',
      'web.sqlite',
    ]);
    expect(deserializedShas()).toEqual([RVR_SHA, WEB_SHA]);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(RVR_SHA);
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
  });

  it('keeps an already-booted browser reading its OLD version, with a warning and no error screen, and retries on the next start', async () => {
    // The ~10 minutes after a publish: the manifest pins the new RVR1960, but
    // the GitHub Pages cache still serves the old pack. Before R9-109 the
    // bytes went in AND the new sha256 was stored, so every later boot said
    // "current version" and the good pack was never fetched again. The first
    // R9-109 fix refused them by failing the boot — which put the error
    // screen in front of a reader whose text was fine. Now it keeps that text.
    await seedBootedOnOldRvr();
    installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'rvr1960.sqlite': RVR_BYTES_OLD},
    );

    await expect(initializeBibleData()).resolves.toBeUndefined();

    // Nothing of the old pack was overwritten: the bytes never got past the
    // check, and the flag and the OLD version are still what is stored.
    expect(mockDeserializeDatabaseAsync).not.toHaveBeenCalled();
    expect(mockInsertVerses).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      RVR_SHA_OLD,
    );
    // Not the error path (initializeBibleData's console.error, which
    // app/_layout.web.tsx turns into the error screen), but one clear warning
    // naming the version kept and both hashes.
    expect(errorSpy).not.toHaveBeenCalled();
    const warned = warnSpy.mock.calls.map(args => args.map(String).join(' '));
    expect(warned).toEqual([
      expect.stringContaining(
        `Keeping the RVR1960 text this browser already has (stored version ${RVR_SHA_OLD})`,
      ),
    ]);
    expect(warned[0]).toContain(
      `pins sha256 ${RVR_SHA}, the ${RVR_BYTES_OLD.length} bytes served ` +
        `hash to ${RVR_SHA_OLD}`,
    );

    // Next start, the cache still stale: it downloads again, and keeps again.
    let fetchMock = installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'rvr1960.sqlite': RVR_BYTES_OLD},
    );
    await expect(initializeBibleData()).resolves.toBeUndefined();
    expect(packFilesFetched(fetchMock)).toEqual(['rvr1960.sqlite']);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      RVR_SHA_OLD,
    );

    // The start after that, Pages serves the new pack: imported and recorded.
    fetchMock = installFetchMock({kind: 'ok', manifest: buildManifest()});
    await initializeBibleData();

    expect(packFilesFetched(fetchMock)).toEqual(['rvr1960.sqlite']);
    expect(deserializedShas()).toEqual([RVR_SHA]);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(RVR_SHA);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('keeping one pack does not stop the other pack from updating on the same start', async () => {
    await seedBootedOnOldRvr();
    await AsyncStorage.setItem(packVersionKey('WEB'), 'stale-web-hash');
    const fetchMock = installFetchMock(
      {kind: 'ok', manifest: buildManifest(RVR_SHA, WEB_SHA_NEW)},
      {'rvr1960.sqlite': RVR_BYTES_BAD, 'web.sqlite': WEB_BYTES_NEW},
    );

    await expect(initializeBibleData()).resolves.toBeUndefined();

    expect(packFilesFetched(fetchMock)).toEqual([
      'rvr1960.sqlite',
      'web.sqlite',
    ]);
    expect(deserializedShas()).toEqual([WEB_SHA_NEW]);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      RVR_SHA_OLD,
    );
    expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(WEB_SHA_NEW);
  });

  // R9-173 — decided in the 25: a pack that does not arrive (a 404 while a
  // publish is half up, the network gone) is forgiven like a mismatch on a
  // browser that already reads it. It used to fail the boot.
  it.each([
    ['a 404', 'Web pack fetch failed (rvr1960.sqlite): HTTP 404'],
    ['the network down', 'Failed to fetch'],
  ])(
    'forgives a pack that does not arrive (%s) on a booted browser: keeps its text, warns, retries next start',
    async (_case, message) => {
      await seedBootedOnOldRvr();
      const fetchMock = installFetchMock(
        {kind: 'ok', manifest: buildManifest()},
        {'rvr1960.sqlite': null},
      );
      if (message === 'Failed to fetch') {
        const served = fetchMock.getMockImplementation()!;
        fetchMock.mockImplementation(async (input: unknown) => {
          if (String(input).endsWith('rvr1960.sqlite')) {
            throw new TypeError('Failed to fetch');
          }
          return served(input);
        });
      }

      await expect(initializeBibleData()).resolves.toBeUndefined();

      expect(packFilesFetched(fetchMock)).toEqual(['rvr1960.sqlite']);
      expect(mockDeserializeDatabaseAsync).not.toHaveBeenCalled();
      expect(mockInsertVerses).not.toHaveBeenCalled();
      expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
      expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
        RVR_SHA_OLD,
      );
      // Not the error screen: one warning naming the version kept and why.
      expect(errorSpy).not.toHaveBeenCalled();
      const warned = warnSpy.mock.calls.map(args => args.map(String).join(' '));
      expect(warned).toEqual([
        expect.stringContaining(
          `Keeping the RVR1960 text this browser already has (stored version ${RVR_SHA_OLD})`,
        ),
      ]);
      expect(warned[0]).toContain(message);

      // The next start downloads it again, and imports it.
      const next = installFetchMock({kind: 'ok', manifest: buildManifest()});
      await initializeBibleData();
      expect(packFilesFetched(next)).toEqual(['rvr1960.sqlite']);
      expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
        RVR_SHA,
      );
    },
  );

  it('does NOT forgive a failure half-way through inserting the pack: mixed text still fails the boot', async () => {
    // Two chunks of rows: the first goes in, the second fails. The browser now
    // holds part of the old text and part of the new.
    await seedBootedOnOldRvr();
    installFetchMock({kind: 'ok', manifest: buildManifest()});
    mockGetAllAsync.mockResolvedValueOnce(
      Array.from({length: 1500}, (_, i) => ({
        book_id: 1,
        book_name: 'Genesis',
        chapter: 1 + Math.floor(i / 50),
        verse: 1 + (i % 50),
        text: `verse ${i}`,
      })),
    );
    mockInsertVerses
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => {
        throw new Error('disk I/O error');
      });

    await expect(initializeBibleData()).rejects.toThrow('disk I/O error');

    expect(mockInsertVerses).toHaveBeenCalledTimes(2);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      RVR_SHA_OLD,
    );
  });

  /** 1500 rows: two chunks for importWebPack (1000 + 500). */
  function fifteenHundredRows() {
    return Array.from({length: 1500}, (_, i) => ({
      book_id: 1,
      book_name: 'Genesis',
      chapter: 1 + Math.floor(i / 50),
      verse: 1 + (i % 50),
      text: `verse ${i}`,
    }));
  }

  // R9-173, revisor F — `isLoaded === 'true'` said an import finished SOME
  // time, not that the last one did. A boot that died half-way through
  // insertVerses left it 'true', and the next boot without the pack forgave
  // itself onto part old, part new text.
  it.each([
    ['a 404', null, 'Web pack fetch failed (rvr1960.sqlite): HTTP 404'],
    [
      'a mismatching pack',
      new Uint8Array([9, 9, 9]),
      'rvr1960.sqlite does NOT match',
    ],
  ])(
    'a boot that died half-way through inserting: the next boot with %s is NOT forgiven, and the one after with the pack repairs it',
    async (_case, servedNext, message) => {
      await seedBootedOnOldRvr();
      // Boot 1: the pack arrives, the second chunk fails. 1000 new rows are
      // already in, over the old text.
      installFetchMock({kind: 'ok', manifest: buildManifest()});
      mockGetAllAsync.mockResolvedValueOnce(fifteenHundredRows());
      mockInsertVerses
        .mockImplementationOnce(async () => undefined)
        .mockImplementationOnce(async () => {
          throw new Error('disk I/O error');
        });
      await expect(initializeBibleData()).rejects.toThrow('disk I/O error');
      expect(mockInsertVerses.mock.calls[0][0]).toHaveLength(1000);

      // Boot 2: the pack does not arrive (or other bytes do). The text is
      // mixed, so there is nothing whole to keep: the error screen.
      errorSpy.mockClear();
      installFetchMock(
        {kind: 'ok', manifest: buildManifest()},
        {'rvr1960.sqlite': servedNext},
      );
      await expect(initializeBibleData()).rejects.toThrow(message);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
        RVR_SHA_OLD,
      );

      // Boot 3: Pages serves the pack. Imported whole, recorded, and the
      // reader opens.
      mockInsertVerses.mockClear();
      mockGetAllAsync.mockResolvedValueOnce(fifteenHundredRows());
      const fetchMock = installFetchMock({
        kind: 'ok',
        manifest: buildManifest(),
      });
      await expect(initializeBibleData()).resolves.toBeUndefined();
      expect(packFilesFetched(fetchMock)).toEqual(['rvr1960.sqlite']);
      expect(mockInsertVerses.mock.calls.map(([rows]) => rows.length)).toEqual([
        1000, 500,
      ]);
      expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
      expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
        RVR_SHA,
      );
      expect(warnSpy).not.toHaveBeenCalled();
    },
  );

  // R9-173, revisor K — the cases above cut the import with an EXCEPTION. The
  // commonest real cut throws nothing: the tab is closed half-way. Only the
  // order of the writes protects that boot, so the flag is read from INSIDE
  // insertVerses, on every chunk. Taking it down only in a catch (mutation
  // W3) left every other case green.
  it('while the rows are being written the loaded flag is down, and it goes back up only after the last chunk (a closed tab throws nothing)', async () => {
    await seedBootedOnOldRvr();
    installFetchMock({kind: 'ok', manifest: buildManifest()});
    // 2500 rows: three chunks (1000, 1000, 500) — a first, a middle, a last.
    mockGetAllAsync.mockResolvedValueOnce(
      Array.from({length: 2500}, (_, i) => ({
        book_id: 1,
        book_name: 'Genesis',
        chapter: 1 + Math.floor(i / 50),
        verse: 1 + (i % 50),
        text: `verse ${i}`,
      })),
    );
    const flagWhileWriting: Array<string | null> = [];
    mockInsertVerses.mockImplementation(async () => {
      flagWhileWriting.push(
        await AsyncStorage.getItem(packLoadedKey('RVR1960')),
      );
    });
    // The seeding above set the flag too: only this boot's calls count.
    (AsyncStorage.setItem as unknown as jest.Mock).mockClear();

    await expect(initializeBibleData()).resolves.toBeUndefined();

    // No exception anywhere: a clean import, not the error path.
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(mockInsertVerses.mock.calls.map(([rows]) => rows.length)).toEqual([
      1000, 1000, 500,
    ]);
    // A tab closed during ANY chunk leaves the flag down, not 'true'.
    expect(flagWhileWriting).toHaveLength(3);
    for (const flag of flagWhileWriting) {
      expect(flag).not.toBe('true');
    }
    // It went up once, after the last chunk: no chunk ran after it.
    // (jest.setup's AsyncStorage is itself a jest.fn mock: its calls are
    // ordered against insertVerses' by invocationCallOrder.)
    const setItemMock = AsyncStorage.setItem as unknown as jest.Mock;
    const flagUpOrder = setItemMock.mock.calls
      .map(([key, value], n) => ({key, value, n}))
      .filter(c => c.key === packLoadedKey('RVR1960') && c.value === 'true')
      .map(c => setItemMock.mock.invocationCallOrder[c.n]);
    expect(flagUpOrder).toHaveLength(1);
    const insertOrder = mockInsertVerses.mock.invocationCallOrder;
    expect(insertOrder).toHaveLength(3);
    for (const order of insertOrder) {
      expect(order).toBeLessThan(flagUpOrder[0]);
    }
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(RVR_SHA);
  });

  it('a re-import that fails before writing a single row leaves the text whole: the next 404 is still forgiven', async () => {
    // Reading the pack's rows fails: nothing reached insertVerses, so the
    // old text is intact and still worth keeping.
    await seedBootedOnOldRvr();
    installFetchMock({kind: 'ok', manifest: buildManifest()});
    mockGetAllAsync.mockRejectedValueOnce(new Error('no such table: verses'));
    await expect(initializeBibleData()).rejects.toThrow(
      'no such table: verses',
    );
    expect(mockInsertVerses).not.toHaveBeenCalled();

    installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'rvr1960.sqlite': null},
    );
    await expect(initializeBibleData()).resolves.toBeUndefined();
    expect(warnSpy.mock.calls.map(args => args.map(String).join(' '))).toEqual([
      expect.stringContaining(
        `Keeping the RVR1960 text this browser already has (stored version ${RVR_SHA_OLD})`,
      ),
    ]);
  });

  // R9-173, revisor F — only the download is forgiven. Opening the pack that
  // did arrive is not the download: bytes that verified but do not open are
  // a broken publish, not a publish half up, and that goes to the error
  // screen. No case pinned it: treating it as a fetch failure left every
  // other case green.
  it('does NOT forgive a downloaded pack that fails to open: the error screen, with the error as it came', async () => {
    await seedBootedOnOldRvr();
    const fetchMock = installFetchMock({kind: 'ok', manifest: buildManifest()});
    mockDeserializeDatabaseAsync.mockRejectedValueOnce(
      new Error('file is not a database'),
    );

    const boot = initializeBibleData();
    await expect(boot).rejects.toThrow('file is not a database');
    expect((await boot.catch(e => e)).constructor).toBe(Error);

    expect(packFilesFetched(fetchMock)).toEqual(['rvr1960.sqlite']);
    expect(deserializedShas()).toEqual([RVR_SHA]);
    expect(mockInsertVerses).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      RVR_SHA_OLD,
    );
  });

  it('a browser without the pack still fails the boot on a 404, with the same error as before', async () => {
    installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'rvr1960.sqlite': null},
    );

    const boot = initializeBibleData();
    await expect(boot).rejects.toThrow(
      'Web pack fetch failed (rvr1960.sqlite): HTTP 404',
    );
    await expect(boot).rejects.toBeInstanceOf(Error);
    expect((await boot.catch(e => e)).constructor).toBe(Error);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBeNull();
  });

  it('imports a matching pack exactly as before (the control)', async () => {
    const fetchMock = installFetchMock({kind: 'ok', manifest: buildManifest()});

    await initializeBibleData();

    expect(packFilesFetched(fetchMock)).toEqual([
      'rvr1960.sqlite',
      'web.sqlite',
    ]);
    // The very bytes served reached the importer, and each pack's rows were
    // inserted tagged with its own version.
    expect(deserializedShas()).toEqual([RVR_SHA, WEB_SHA]);
    expect(
      mockInsertVerses.mock.calls.map(([rows]) => rows[0].version),
    ).toEqual(['RVR1960', 'WEB']);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('accepts an UPPERCASE manifest sha256 and records it so the next boot skips', async () => {
    // sha256Hex prints lowercase; native compares against `.toLowerCase()`.
    installFetchMock({
      kind: 'ok',
      manifest: buildManifest(RVR_SHA.toUpperCase(), WEB_SHA.toUpperCase()),
    });

    await initializeBibleData();
    expect(deserializedShas()).toEqual([RVR_SHA, WEB_SHA]);

    const fetchMock = installFetchMock({
      kind: 'ok',
      manifest: buildManifest(RVR_SHA.toUpperCase(), WEB_SHA.toUpperCase()),
    });
    await initializeBibleData();
    expect(packFilesFetched(fetchMock)).toEqual([]);
  });
});

describe('a manifest that pins nothing for a pack is the flag-only check (R9-109)', () => {
  /** A manifest whose WEB entry is `webEntry` (or absent when undefined). */
  function manifestWithWebEntry(webEntry?: Record<string, unknown>) {
    const manifest = buildManifest();
    return {
      ...manifest,
      packs: [manifest.packs[0], ...(webEntry === undefined ? [] : [webEntry])],
    };
  }

  beforeEach(async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA);
  });

  it('does not re-download an already-loaded pack the manifest does not list, on every boot', async () => {
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    const fetchMock = installFetchMock({
      kind: 'ok',
      manifest: manifestWithWebEntry(),
    });

    await initializeBibleData();

    expect(packFilesFetched(fetchMock)).toEqual([]);
    expect(mockInsertVerses).not.toHaveBeenCalled();
  });

  it('treats an entry with no sha256 the same way, instead of failing the boot', async () => {
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    const fetchMock = installFetchMock({
      kind: 'ok',
      manifest: manifestWithWebEntry({id: 'WEB', file: 'web.sqlite'}),
    });

    await expect(initializeBibleData()).resolves.toBeUndefined();

    expect(packFilesFetched(fetchMock)).toEqual([]);
  });

  it('treats an entry whose sha256 is not a string the same way, instead of failing the boot', async () => {
    // The manifest is parsed JSON: a missing sha256 is not the only way it
    // can fail the interface. The case above would pass with a check that
    // only handles `undefined` (`sha256?.toLowerCase()`); a number reaches
    // `.toLowerCase` and throws a TypeError that fails the boot.
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    const fetchMock = installFetchMock({
      kind: 'ok',
      manifest: manifestWithWebEntry({
        id: 'WEB',
        file: 'web.sqlite',
        sha256: 12345,
      }),
    });

    await expect(initializeBibleData()).resolves.toBeUndefined();

    expect(packFilesFetched(fetchMock)).toEqual([]);
    expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBeNull();
  });

  it('still imports it on a fresh browser, recording no version (the control)', async () => {
    // Without this, refusing every unpinned pack would pass the two cases
    // above and leave a fresh browser with no WEB text at all.
    const fetchMock = installFetchMock({
      kind: 'ok',
      manifest: manifestWithWebEntry(),
    });

    await initializeBibleData();

    expect(packFilesFetched(fetchMock)).toEqual(['web.sqlite']);
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
    // Nothing verified these bytes, so nothing claims a version for them: the
    // first boot whose manifest does pin WEB re-imports it, checked.
    expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBeNull();
  });
});

describe('R9-620 — the web loaders have a deadline that does not cut a slow, live download', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  /** Settles `p` into a box, so a hang reads as `pending`, not a stuck test. */
  function track(p: Promise<unknown>): {state: string; error?: unknown} {
    const box: {state: string; error?: unknown} = {state: 'pending'};
    p.then(
      () => (box.state = 'resolved'),
      error => {
        box.state = 'rejected';
        box.error = error;
      },
    );
    return box;
  }

  /** A pack response whose body arrives in `chunks`, one every `everyMs`. */
  function streamedPack(
    chunks: Uint8Array[],
    everyMs: number,
    stopAfter?: number,
  ) {
    let i = 0;
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      arrayBuffer: async () => {
        throw new Error('the stream is what must be read');
      },
      body: {
        getReader: () => ({
          read: () =>
            new Promise<{done: boolean; value?: Uint8Array}>(resolve => {
              if (stopAfter !== undefined && i >= stopAfter) return; // stalls
              if (i >= chunks.length) {
                resolve({done: true});
                return;
              }
              const value = chunks[i++];
              setTimeout(() => resolve({done: false, value}), everyMs);
            }),
        }),
      },
    };
  }

  /** Splits `bytes` into `n` pieces. */
  function split(bytes: Uint8Array, n: number): Uint8Array[] {
    const size = Math.ceil(bytes.length / n);
    const out: Uint8Array[] = [];
    for (let o = 0; o < bytes.length; o += size) {
      out.push(bytes.slice(o, o + size));
    }
    return out;
  }

  const manifestResponse = () => ({
    ok: true,
    status: 200,
    json: async () => buildManifest(),
  });

  it('a manifest that never answers: after its deadline the boot goes on flag-only, as offline', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    const fetchMock = jest.fn(() => new Promise(() => {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    const boot = track(initializeBibleData());
    await jest.advanceTimersByTimeAsync(MANIFEST_TIMEOUT_MS - 1);
    expect(boot.state).toBe('pending');
    await jest.advanceTimersByTimeAsync(1);
    expect(boot.state).toBe('resolved');
    expect(fetchMock).toHaveBeenCalledTimes(1); // the manifest only
  });

  it('a pack that never answers: the boot fails after the stall window instead of hanging', async () => {
    global.fetch = jest.fn(async (input: unknown) =>
      String(input).endsWith('web-bootstrap.json')
        ? manifestResponse()
        : new Promise(() => {}),
    ) as unknown as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const boot = track(initializeBibleData());
    await jest.advanceTimersByTimeAsync(WEB_PACK_STALL_MS - 1);
    expect(boot.state).toBe('pending');
    await jest.advanceTimersByTimeAsync(1);
    expect(boot.state).toBe('rejected');
    expect(String(boot.error)).toContain('timed out');
    expect(mockDeserializeDatabaseAsync).not.toHaveBeenCalled();
  });

  it('R9-173 — the same silent pack on a browser that already reads it: kept after the window, not the error screen', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), 'old-rvr-hash');
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(packVersionKey('WEB'), WEB_SHA);
    global.fetch = jest.fn(async (input: unknown) =>
      String(input).endsWith('web-bootstrap.json')
        ? manifestResponse()
        : new Promise(() => {}),
    ) as unknown as typeof fetch;
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const boot = track(initializeBibleData());
    await jest.advanceTimersByTimeAsync(WEB_PACK_STALL_MS);
    expect(boot.state).toBe('resolved');
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.map(a => a.map(String).join(' '))).toEqual([
      expect.stringContaining('timed out'),
    ]);
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      'old-rvr-hash',
    );
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('a pack that keeps arriving slowly is NOT cut, even when the whole download outlasts the window', async () => {
    const step = WEB_PACK_STALL_MS - 1000;
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('web-bootstrap.json')) return manifestResponse();
      const bytes = url.endsWith('rvr1960.sqlite') ? RVR_BYTES : WEB_BYTES;
      return streamedPack(split(bytes, 4), step);
    }) as unknown as typeof fetch;

    const boot = track(initializeBibleData());
    // Two packs, 4 chunks each, every chunk just under the window: the whole
    // download takes ~8 windows.
    await jest.advanceTimersByTimeAsync(step * 10);
    expect(boot.state).toBe('resolved');
    // The streamed pieces were put back together: both pins verified.
    expect(deserializedShas()).toEqual([RVR_SHA, WEB_SHA]);
  });

  it('a pack that stops arriving mid-body: aborted after the window of silence', async () => {
    global.fetch = jest.fn(async (input: unknown) =>
      String(input).endsWith('web-bootstrap.json')
        ? manifestResponse()
        : streamedPack(split(RVR_BYTES, 4), 1000, 2),
    ) as unknown as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const boot = track(initializeBibleData());
    await jest.advanceTimersByTimeAsync(2000 + WEB_PACK_STALL_MS - 1);
    expect(boot.state).toBe('pending');
    await jest.advanceTimersByTimeAsync(1);
    expect(boot.state).toBe('rejected');
    expect(mockDeserializeDatabaseAsync).not.toHaveBeenCalled();
  });
});

// R9-724 (b), decided at the close of the 195 (CONTINUAR §8): an optional pack
// left half-imported that cannot be fetched again must not take down the
// version that is whole. The revisor K's MULTI row: WEB cut half-way, RVR1960
// whole, then offline — the whole boot went to the error screen and RVR1960
// did not open. Now that pack is skipped (its flag stays down: never text
// half-written passed off as loaded) and only the version being read fails.
describe('R9-724 (b) — a half-imported pack that does not arrive is skipped unless it is the one being read', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  // D1x: a skipped pack's rows are deleted (real SQL in
  // dataLoaderWebSetAside.test.tsx); here only the statement is checked.
  let mockRunAsync: jest.Mock;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockRunAsync = jest.fn(async () => ({changes: 0, lastInsertRowId: 0}));
    jest
      .spyOn(bibleDB, 'getDatabase')
      .mockResolvedValue({runAsync: mockRunAsync} as never);
  });
  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  /** 1500 rows: two chunks for importWebPack (1000 + 500). */
  function fifteenHundredRows() {
    return Array.from({length: 1500}, (_, i) => ({
      book_id: 1,
      book_name: 'Genesis',
      chapter: 1 + Math.floor(i / 50),
      verse: 1 + (i % 50),
      text: `verse ${i}`,
    }));
  }

  /**
   * A browser that reads both packs whole; Pages publishes a new WEB and the
   * boot that re-imports it dies on the second chunk. RVR1960 stays whole,
   * WEB is part old, part new, with its flag down.
   */
  async function webCutHalfWayRvrWhole() {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA);
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(packVersionKey('WEB'), WEB_SHA);
    installFetchMock(
      {kind: 'ok', manifest: buildManifest(RVR_SHA, WEB_SHA_NEW)},
      {'web.sqlite': WEB_BYTES_NEW},
    );
    mockGetAllAsync.mockResolvedValueOnce(fifteenHundredRows());
    mockInsertVerses
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => {
        throw new Error('disk I/O error');
      });
    await expect(initializeBibleData()).rejects.toThrow('disk I/O error');
    expect(
      mockInsertVerses.mock.calls.map(([rows]) => rows[0].version),
    ).toEqual(['WEB', 'WEB']);
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
    mockInsertVerses.mockClear();
    errorSpy.mockClear();
    warnSpy.mockClear();
  }

  /** The next boot's network: none at all, or Pages with web.sqlite gone. */
  function installNextNetwork(net: 'offline' | '404'): jest.Mock {
    if (net === '404') {
      return installFetchMock(
        {kind: 'ok', manifest: buildManifest(RVR_SHA, WEB_SHA_NEW)},
        {'web.sqlite': null},
      );
    }
    const mock = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    global.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  const FETCH_ERROR = {
    offline: 'Failed to fetch',
    '404': 'Web pack fetch failed (web.sqlite): HTTP 404',
  };

  it.each([
    ['offline', 'RVR1960 picked', {'@bible_version': 'RVR1960'}],
    ['404', 'RVR1960 picked', {'@bible_version': 'RVR1960'}],
    ['offline', 'no pick, Spanish UI', {'@app_language': 'es'}],
    [
      'offline',
      'RVR1960 picked over an English UI',
      {'@bible_version': 'RVR1960', '@app_language': 'en'},
    ],
  ] as const)(
    'next boot %s, %s: the reader opens with RVR1960 and WEB is NOT marked loaded',
    async (net, _who, stored) => {
      await webCutHalfWayRvrWhole();
      for (const [key, value] of Object.entries(stored)) {
        await AsyncStorage.setItem(key, value);
      }
      installNextNetwork(net);

      await expect(initializeBibleData()).resolves.toBeUndefined();

      expect(mockInsertVerses).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      // RVR1960 untouched; WEB keeps its flag down and its OLD version, so
      // nothing claims the half-written text is whole or current.
      expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBe('true');
      expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
        RVR_SHA,
      );
      expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
      expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(WEB_SHA);
      const warned = warnSpy.mock.calls.map(args => args.map(String).join(' '));
      const skipped = warned.filter(w => w.includes('Skipping the WEB pack'));
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toContain(FETCH_ERROR[net]);
      expect(mockRunAsync.mock.calls).toEqual([
        ['DELETE FROM verses WHERE version = ?', ['WEB']],
      ]);

      // The next start with the pack re-imports WEB whole and records it.
      mockGetAllAsync.mockResolvedValueOnce(fifteenHundredRows());
      const fetchMock = installFetchMock(
        {kind: 'ok', manifest: buildManifest(RVR_SHA, WEB_SHA_NEW)},
        {'web.sqlite': WEB_BYTES_NEW},
      );
      await expect(initializeBibleData()).resolves.toBeUndefined();
      expect(packFilesFetched(fetchMock)).toEqual(['web.sqlite']);
      expect(mockInsertVerses.mock.calls.map(([rows]) => rows.length)).toEqual([
        1000, 500,
      ]);
      expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
      expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(
        WEB_SHA_NEW,
      );
    },
  );

  it.each([
    ['offline', 'WEB picked', {'@bible_version': 'WEB'}],
    ['404', 'WEB picked', {'@bible_version': 'WEB'}],
    [
      'offline',
      'no pick, English UI (WEB is the default)',
      {'@app_language': 'en'},
    ],
    [
      '404',
      'no pick, English UI (WEB is the default)',
      {'@app_language': 'en'},
    ],
    ['offline', 'nothing stored to tell which one is read', {}],
  ] as const)(
    'next boot %s, %s: WEB half-written is the one being read, so the error screen',
    async (net, _who, stored) => {
      await webCutHalfWayRvrWhole();
      for (const [key, value] of Object.entries(stored)) {
        await AsyncStorage.setItem(key, value);
      }
      installNextNetwork(net);

      const boot = initializeBibleData();
      await expect(boot).rejects.toThrow(FETCH_ERROR[net]);
      // The error as it came, as before (R9-173), not the wrapper.
      expect((await boot.catch(e => e)).constructor).toBe(
        net === 'offline' ? TypeError : Error,
      );
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(mockRunAsync).not.toHaveBeenCalled();
      expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
      expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(WEB_SHA);
    },
  );

  // Revisor A (S196) on 95c1e80a: only a pack that did not ARRIVE is
  // skipped. One that arrives and fails to open or to insert is part written
  // (or unreadable): the error screen, even when it is not the one read.
  it.each([
    ['opening it (deserialize) throws', 'file is not a database'],
    ['inserting it throws', 'QuotaExceededError'],
  ] as const)(
    'WEB flag down, Spanish reader, WEB arrives but %s: the error screen, nothing deleted',
    async (_what, message) => {
      await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
      await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA);
      await AsyncStorage.setItem('@app_language', 'es');
      installFetchMock({kind: 'ok', manifest: buildManifest()});
      if (message === 'file is not a database') {
        mockDeserializeDatabaseAsync.mockImplementationOnce(async () => {
          throw new Error(message);
        });
      } else {
        mockInsertVerses.mockImplementationOnce(async () => {
          throw new Error(message);
        });
      }
      await expect(initializeBibleData()).rejects.toThrow(message);
      expect(mockRunAsync).not.toHaveBeenCalled();
      expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
    },
  );

  // Revisor A: a pick that is not a bootstrap pack (KJV) cannot tell which
  // one is read: without KJV rows the provider falls back to a bundled one,
  // which may be the skipped WEB. So the error screen.
  it('KJV picked, WEB flag down, next boot 404: the error screen, nothing deleted', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), RVR_SHA);
    await AsyncStorage.setItem('@bible_version', 'KJV');
    await AsyncStorage.setItem('@app_language', 'es');
    installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'web.sqlite': null},
    );
    await expect(initializeBibleData()).rejects.toThrow('HTTP 404');
    expect(mockRunAsync).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
  });

  // The other way round: RVR1960 is the optional one for an English reader.
  it('RVR1960 flag down, English reader, 404 on RVR1960: skipped (its rows deleted), WEB opens', async () => {
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(packVersionKey('WEB'), WEB_SHA);
    await AsyncStorage.setItem('@app_language', 'en');
    installFetchMock(
      {kind: 'ok', manifest: buildManifest()},
      {'rvr1960.sqlite': null},
    );
    await expect(initializeBibleData()).resolves.toBeUndefined();
    expect(mockRunAsync.mock.calls).toEqual([
      ['DELETE FROM verses WHERE version = ?', ['RVR1960']],
    ]);
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBeNull();
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
  });

  // R9-724 (a), accepted as it is: a cut before the first row leaves the flag
  // down over text that happens to be whole. Without the pack, the version
  // being read still goes to the error screen.
  it('case (a) is unchanged: RVR1960 cut before its first row, RVR1960 picked, offline: the error screen', async () => {
    await AsyncStorage.setItem(packLoadedKey('RVR1960'), 'true');
    await AsyncStorage.setItem(packVersionKey('RVR1960'), 'old-rvr-hash');
    await AsyncStorage.setItem(packLoadedKey('WEB'), 'true');
    await AsyncStorage.setItem(packVersionKey('WEB'), WEB_SHA);
    await AsyncStorage.setItem('@bible_version', 'RVR1960');
    installFetchMock({kind: 'ok', manifest: buildManifest()});
    mockInsertVerses.mockImplementationOnce(async () => {
      throw new Error('disk I/O error');
    });
    await expect(initializeBibleData()).rejects.toThrow('disk I/O error');
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBeNull();

    installNextNetwork('offline');
    await expect(initializeBibleData()).rejects.toThrow('Failed to fetch');
    expect(await AsyncStorage.getItem(packLoadedKey('RVR1960'))).toBeNull();
    expect(await AsyncStorage.getItem(packVersionKey('RVR1960'))).toBe(
      'old-rvr-hash',
    );
  });

  // The loader reads the reader's choice by key (it cannot import the React
  // providers that own it). If either key is renamed there, this falls.
  it('the keys it reads are the ones the version and language providers write', () => {
    const fs = jest.requireActual<typeof import('fs')>('fs');
    const path = jest.requireActual<typeof import('path')>('path');
    const read = (file: string) =>
      fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    expect(read('src/hooks/useBibleVersion.tsx')).toContain(
      "const VERSION_STORAGE_KEY = '@bible_version';",
    );
    expect(read('src/hooks/useLanguage.tsx')).toContain(
      "const LANGUAGE_STORAGE_KEY = '@app_language';",
    );
  });
});
