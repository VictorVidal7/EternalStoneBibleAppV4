/**
 * R9-724 (b), the gap 95c1e80a left (S196, D1x). D1 made a half-imported pack
 * that does not arrive skip instead of failing the boot, unless it is the
 * version being read. But the skipped pack's rows stayed in the web database,
 * and the shared catalog marks RVR1960 and WEB `bundled` (always available).
 * Measured with this harness before the fix: after the skip, the provider
 * still offered WEB, getChapter served part new, part old WEB text as whole,
 * and switching the UI to English (no explicit pick) selected that WEB.
 *
 * Now the loader deletes a skipped version's rows and sets it aside for the
 * page load; BibleVersionProvider leaves it out of availableVersions. The next
 * boot with the pack imports it whole and it is offered again.
 *
 * The REAL producers: data-loader.web.ts, BibleVersionProvider and the real
 * bibleDB singleton over a REAL SQLite engine (sql.js, asm build, the schema
 * from the real createSchema() on its web branch; see
 * insertVersesBatchedSql.test.ts for why that engine and build). Stubbed only
 * what jest cannot run: bibleDB.initialize (opens OPFS), expo-sqlite's
 * deserializeDatabaseAsync (the web SQLite worker), fetch, and the UI
 * language (so the test can switch it).
 *
 * R9-730 (S197): the tree also mounts the REAL ToastProvider and the REAL
 * BibleVersionLanguageNotice, as app/_layout.web.tsx does. `useToast` is only
 * wrapped (same value, same identity) to count what the notice shows.
 *
 * The provider imports the bare `data-loader` specifier. jest runs the native
 * platform and would hand it the native twin; Metro hands the web build
 * data-loader.web.ts. The mock below is that web resolution, nothing else.
 */
import {createHash} from 'crypto';
import {Platform} from 'react-native';
import {act, create, ReactTestRenderer} from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import initSqlJs, {SqlJsDatabase, SqlJsStaticApi} from 'sql.js/dist/sql-asm.js';
import bibleDB from '../src/lib/database';
import {
  initializeBibleData,
  resetBibleData,
  setAsideBootstrapVersions,
} from '../src/lib/database/data-loader';
import * as webLoader from '../src/lib/database/data-loader';
import {packLoadedKey, packVersionKey} from '../src/lib/database/pack-import';

// createSchema() takes its web branch (no fts5, like expo-sqlite's web build).
(Platform as {OS: string}).OS = 'web';

jest.mock('../src/lib/database/data-loader', () =>
  jest.requireActual('../src/lib/database/data-loader.web'),
);

const mockGetAllAsync = jest.fn(
  async (_sql: unknown): Promise<unknown[]> => [],
);
jest.mock('expo-sqlite', () => ({
  ...jest.requireActual('expo-sqlite'),
  deserializeDatabaseAsync: async () => ({
    getAllAsync: (sql: unknown) => mockGetAllAsync(sql),
    closeAsync: async () => undefined,
  }),
}));

let mockLanguage: 'en' | 'es' = 'es';
jest.mock('../src/hooks/useLanguage', () => {
  const {translations} = jest.requireActual('../src/i18n/translations');
  return {
    useLanguage: () => ({
      language: mockLanguage,
      t: translations[mockLanguage],
    }),
  };
});

import {
  BibleVersionLanguageNotice,
  BibleVersionProvider,
  useBibleVersion,
} from '../src/hooks/useBibleVersion';
import * as toastModule from '../src/context/ToastContext';
import {translations} from '../src/i18n/translations';

const {ToastProvider} = toastModule;
const realUseToast = toastModule.useToast;
/** Every message a toast showed through `info`, in order. */
let infoToasts: string[] = [];
const wrapped = new WeakMap<object, ReturnType<typeof realUseToast>>();
function countInfoToasts() {
  infoToasts = [];
  jest.spyOn(toastModule, 'useToast').mockImplementation(() => {
    const real = realUseToast();
    let value = wrapped.get(real);
    if (!value) {
      value = {
        ...real,
        info: (message, duration, lines) => {
          infoToasts.push(message);
          real.info(message, duration, lines);
        },
      };
      wrapped.set(real, value);
    }
    return value;
  });
}
const notice = (language: 'en' | 'es', version: string) =>
  translations[language].settings.versionLanguageUnavailable.replace(
    '{version}',
    version,
  );

/** expo-sqlite's surface that BibleDatabase uses, over a real sql.js db. */
class SqlJsAdapter {
  constructor(private readonly raw: SqlJsDatabase) {}
  async runAsync(sql: string, params: (string | number | null)[] = []) {
    const stmt = this.raw.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
    return {changes: this.raw.getRowsModified(), lastInsertRowId: 0};
  }
  async getAllAsync<T>(sql: string, params: (string | number | null)[] = []) {
    const stmt = this.raw.prepare(sql);
    const rows: T[] = [];
    try {
      if (params.length > 0) stmt.bind(params);
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
    } finally {
      stmt.free();
    }
    return rows;
  }
  async getFirstAsync<T>(sql: string, params: (string | number | null)[] = []) {
    return (await this.getAllAsync<T>(sql, params))[0] ?? null;
  }
  async execAsync(sql: string) {
    this.raw.run(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.raw.run('BEGIN');
    try {
      await fn();
      this.raw.run('COMMIT');
    } catch (error) {
      this.raw.run('ROLLBACK');
      throw error;
    }
  }
}

const packBytes = (label: string) =>
  new Uint8Array(Buffer.from(`SQLite format 3\0 fixture: ${label}`));
const sha256Of = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
const RVR_BYTES = packBytes('rvr1960');
const WEB_BYTES = packBytes('web, current');
const WEB_BYTES_NEW = packBytes('web, after the re-ingest');

/** The fake Pages; `webBytes` null is web.sqlite answering HTTP 404. */
function serve(webBytes: Uint8Array | null) {
  const manifest = {
    packs: [
      {id: 'RVR1960', sha256: sha256Of(RVR_BYTES)},
      {id: 'WEB', sha256: sha256Of(webBytes ?? WEB_BYTES_NEW)},
    ],
  };
  const files: Record<string, Uint8Array | null> = {
    'rvr1960.sqlite': RVR_BYTES,
    'web.sqlite': webBytes,
  };
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith('web-bootstrap.json')) {
      return {ok: true, status: 200, json: async () => manifest};
    }
    const bytes = files[url.slice(url.lastIndexOf('/') + 1)];
    if (bytes === null) return {ok: false, status: 404};
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array(bytes).buffer,
    };
  }) as unknown as typeof fetch;
}

/** The fake Pages with web-bootstrap.json at 404: every pack is unpinned. */
function serveWithoutManifest(webBytes: Uint8Array) {
  const files: Record<string, Uint8Array> = {
    'rvr1960.sqlite': RVR_BYTES,
    'web.sqlite': webBytes,
  };
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    const bytes = files[url.slice(url.lastIndexOf('/') + 1)];
    if (bytes === undefined) return {ok: false, status: 404};
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array(bytes).buffer,
    };
  }) as unknown as typeof fetch;
}

function offline() {
  global.fetch = jest.fn(async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
}

/** 1500 pack rows (two 1000-row chunks): chapters 1-20, then 21-30. */
const rows = (prefix: string) =>
  Array.from({length: 1500}, (_, i) => ({
    book_id: 1,
    book_name: 'Genesis',
    chapter: 1 + Math.floor(i / 50),
    verse: 1 + (i % 50),
    text: `${prefix} ${i}`,
  }));

let SQL: SqlJsStaticApi;
let raw: SqlJsDatabase;

function countRows(version: string): number {
  const result = raw.exec('SELECT COUNT(*) FROM verses WHERE version = ?', [
    version,
  ]);
  return Number(result[0]?.values?.[0]?.[0] ?? 0);
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await AsyncStorage.clear();
  mockLanguage = 'es';
  raw = new SQL.Database();
  (bibleDB as unknown as {db: SqlJsAdapter}).db = new SqlJsAdapter(raw);
  await (
    bibleDB as unknown as {createSchema: () => Promise<void>}
  ).createSchema();
  jest.spyOn(bibleDB, 'initialize').mockImplementation(async () => undefined);
  countInfoToasts();
  // Each case starts from a page load with nothing set aside.
  expect(setAsideBootstrapVersions()).toEqual([]);
});

/**
 * Earlier page loads: both packs imported whole, then a WEB update that dies
 * on its second chunk (the real cut of dataLoaderWebVersionGate.test.ts).
 * WEB is left part new (chapters 1-20), part old (21-30), flag down.
 */
async function webCutHalfWayRvrWhole() {
  serve(WEB_BYTES);
  mockGetAllAsync
    .mockResolvedValueOnce(rows('rvr'))
    .mockResolvedValueOnce(rows('web-old'));
  await initializeBibleData();
  const realInsert = bibleDB.insertVerses.bind(bibleDB);
  const insert = jest
    .spyOn(bibleDB, 'insertVerses')
    .mockImplementationOnce(realInsert)
    .mockImplementationOnce(async () => {
      throw new Error('disk I/O error');
    });
  serve(WEB_BYTES_NEW);
  mockGetAllAsync.mockResolvedValueOnce(rows('web-new'));
  await expect(initializeBibleData()).rejects.toThrow('disk I/O error');
  insert.mockRestore();
  expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
  // The text as the cut left it: mixed.
  expect((await bibleDB.getChapter(1, 1, 'WEB'))[0].text).toBe('web-new 0');
  expect((await bibleDB.getChapter(1, 25, 'WEB'))[0].text).toBe('web-old 1200');
}

let ctx: ReturnType<typeof useBibleVersion> | undefined;
function Spy() {
  ctx = useBibleVersion();
  return null;
}
const tree = () => (
  <BibleVersionProvider>
    <ToastProvider>
      <Spy />
      <BibleVersionLanguageNotice />
    </ToastProvider>
  </BibleVersionProvider>
);

/** The toast text on screen right now, if any. */
const shownTexts = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll(
      n => String(n.type) === 'Text' && typeof n.props.children === 'string',
    )
    .map(n => n.props.children as string);

async function settle() {
  for (let i = 0; i < 20; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mount(): Promise<ReactTestRenderer> {
  let renderer: ReactTestRenderer | undefined;
  await act(async () => {
    renderer = create(tree());
  });
  await settle();
  return renderer as ReactTestRenderer;
}

const offered = () => ctx!.availableVersions.map(v => v.id);

/** What the session must look like once WEB has been skipped. */
async function expectWebUnavailable(renderer: ReactTestRenderer) {
  expect(setAsideBootstrapVersions()).toEqual(['WEB']);
  // Not offered: the picker, Home's "also in" chips, onboarding.
  expect(offered()).toEqual(['RVR1960']);
  expect(ctx!.selectedVersion.id).toBe('RVR1960');
  // Not served: no WEB row is left for any query (the reader, comparison,
  // search, the Home chips all read the verses table).
  expect(countRows('WEB')).toBe(0);
  expect(await bibleDB.getChapter(1, 1, 'WEB')).toEqual([]);
  expect(await bibleDB.getVerse(1, 25, 1, 'WEB')).toBeNull();
  expect((await bibleDB.getDatabaseStats()).versions).toEqual(['RVR1960']);
  // RVR1960 is untouched.
  expect(countRows('RVR1960')).toBe(1500);
  // A programmatic pick cannot select it.
  await act(async () => {
    await ctx!.setVersion('WEB');
  });
  expect(ctx!.selectedVersion.id).toBe('RVR1960');
  expect(await AsyncStorage.getItem('@bible_version')).toBeNull();
  // Spanish UI on Spanish text: nothing to say.
  expect(infoToasts).toEqual([]);
  // The UI switches to English with no explicit pick: the language sync
  // finds no English version to move to, so it stays on whole text.
  mockLanguage = 'en';
  await act(async () => {
    renderer.update(tree());
  });
  await settle();
  expect(ctx!.selectedVersion.id).toBe('RVR1960');
  // R9-730 — and says so, once, in English (before: silence).
  expect(ctx!.languageVersionMissing).toBe(true);
  expect(infoToasts).toEqual([notice('en', 'RVR1960')]);
  expect(shownTexts(renderer)).toContain(notice('en', 'RVR1960'));
  await act(async () => {
    renderer.update(tree());
  });
  await settle();
  expect(infoToasts).toHaveLength(1);
  // D1's flags are unchanged: WEB's flag down, its old version kept.
  expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
  expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(
    sha256Of(WEB_BYTES),
  );
}

/** The next boot with the pack: WEB whole, offered again. */
async function nextBootRepairsWeb() {
  serve(WEB_BYTES_NEW);
  mockGetAllAsync.mockResolvedValueOnce(rows('web-new'));
  await act(async () => {
    await initializeBibleData();
  });
  await settle();
  expect(setAsideBootstrapVersions()).toEqual([]);
  expect(offered()).toEqual(['RVR1960', 'WEB']);
  expect(countRows('WEB')).toBe(1500);
  expect((await bibleDB.getChapter(1, 25, 'WEB'))[0].text).toBe('web-new 1200');
  expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
  expect(await AsyncStorage.getItem(packVersionKey('WEB'))).toBe(
    sha256Of(WEB_BYTES_NEW),
  );
}

describe('R9-724 (b) — a skipped bootstrap version is neither offered nor served for the session', () => {
  it('provider mounted before the boot (as in _layout.web): WEB skipped offline drops out, and the next boot with the pack brings it back whole', async () => {
    await webCutHalfWayRvrWhole();
    await AsyncStorage.setItem('@app_language', 'es');
    const renderer = await mount();
    expect(offered()).toEqual(['RVR1960', 'WEB']);

    offline();
    await act(async () => {
      await expect(initializeBibleData()).resolves.toBeUndefined();
    });
    await settle();

    await expectWebUnavailable(renderer);
    await nextBootRepairsWeb();
    act(() => renderer.unmount());
  });

  it('provider mounted after the skip, RVR1960 picked over an English UI: the same', async () => {
    await webCutHalfWayRvrWhole();
    await AsyncStorage.setItem('@bible_version', 'RVR1960');
    await AsyncStorage.setItem('@app_language', 'en');
    offline();
    await expect(initializeBibleData()).resolves.toBeUndefined();

    // The English UI the provider reads (the language hook is stubbed).
    mockLanguage = 'en';
    const renderer = await mount();
    expect(setAsideBootstrapVersions()).toEqual(['WEB']);
    expect(offered()).toEqual(['RVR1960']);
    expect(ctx!.selectedVersion.id).toBe('RVR1960');
    expect(countRows('WEB')).toBe(0);
    expect(await bibleDB.getChapter(1, 1, 'WEB')).toEqual([]);
    // R9-730 — RVR1960 is the user's own pick: no notice.
    expect(ctx!.languageVersionMissing).toBe(false);
    expect(infoToasts).toEqual([]);

    await nextBootRepairsWeb();
    act(() => renderer.unmount());
  });

  // A second initializeBibleData() in the SAME page load, with the provider
  // already mounted. On web that only happens through _layout.web's in-place
  // «Reintentar» (the boot runs once per page load otherwise). Ajustes >
  // «Restablecer datos» does NOT run on web: settings.web.tsx replaces
  // settings.tsx and does not mount DataSettings, and nothing else on web
  // calls resetBibleData(). It is used here only as test setup, to leave
  // both packs to import again. With web.sqlite at 404 and a Spanish reader,
  // WEB is skipped on that re-run: before this fix it stayed offered with
  // no rows.
  it('a re-initialization in the same page load (what «Reintentar» does), both packs to import, web.sqlite 404, Spanish reader: WEB is not offered, RVR1960 is re-imported whole', async () => {
    serve(WEB_BYTES);
    mockGetAllAsync
      .mockResolvedValueOnce(rows('rvr'))
      .mockResolvedValueOnce(rows('web-old'));
    await initializeBibleData();
    await AsyncStorage.setItem('@app_language', 'es');
    const renderer = await mount();
    expect(offered()).toEqual(['RVR1960', 'WEB']);

    await act(async () => {
      await resetBibleData();
    });
    serve(null);
    mockGetAllAsync.mockResolvedValueOnce(rows('rvr'));
    await act(async () => {
      await expect(initializeBibleData()).resolves.toBeUndefined();
    });
    await settle();

    expect(setAsideBootstrapVersions()).toEqual(['WEB']);
    expect(offered()).toEqual(['RVR1960']);
    expect(countRows('RVR1960')).toBe(1500);
    expect(countRows('WEB')).toBe(0);

    await nextBootRepairsWeb();
    act(() => renderer.unmount());
  });

  it('WEB being read is still the error screen (95c1e80a), with its rows and availability untouched', async () => {
    await webCutHalfWayRvrWhole();
    await AsyncStorage.setItem('@app_language', 'en');
    offline();
    await expect(initializeBibleData()).rejects.toThrow('Failed to fetch');
    expect(setAsideBootstrapVersions()).toEqual([]);
    expect(countRows('WEB')).toBe(1500);
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
  });

  it('the provider drops its set-aside subscription when it unmounts', async () => {
    const realSubscribe = webLoader.subscribeSetAsideVersions;
    const unsubscribes: jest.Mock[] = [];
    const subscribe = jest
      .spyOn(webLoader, 'subscribeSetAsideVersions')
      .mockImplementation(listener => {
        const unsubscribe = jest.fn(realSubscribe(listener));
        unsubscribes.push(unsubscribe);
        return unsubscribe;
      });
    const renderer = await mount();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(unsubscribes[0]).not.toHaveBeenCalled();
    act(() => renderer.unmount());
    expect(unsubscribes).toHaveLength(1);
    expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
  });

  // R9-730 — the notice is for the UI language's version being set aside,
  // not for any language switch: with nothing set aside the reader moves to
  // the English version and nothing is said.
  it('R9-730: an ordinary language switch with nothing set aside moves the reader and shows no notice', async () => {
    const renderer = await mount();
    expect(ctx!.selectedVersion.id).toBe('RVR1960');
    mockLanguage = 'en';
    await act(async () => {
      renderer.update(tree());
    });
    await settle();
    expect(ctx!.selectedVersion.id).toBe('WEB');
    expect(ctx!.languageVersionMissing).toBe(false);
    expect(infoToasts).toEqual([]);
    act(() => renderer.unmount());
  });

  // The re-run in the same page load (what «Reintentar» does) with no
  // manifest: the pack arrives unpinned, is imported whole, and must be
  // offered again at once, not stay hidden until the page reloads.
  it('a re-initialization without a manifest that imports the skipped pack whole offers it again in the same page load', async () => {
    await webCutHalfWayRvrWhole();
    await AsyncStorage.setItem('@app_language', 'es');
    const renderer = await mount();
    offline();
    await act(async () => {
      await expect(initializeBibleData()).resolves.toBeUndefined();
    });
    await settle();
    expect(setAsideBootstrapVersions()).toEqual(['WEB']);
    expect(offered()).toEqual(['RVR1960']);

    serveWithoutManifest(WEB_BYTES_NEW);
    mockGetAllAsync.mockResolvedValueOnce(rows('web-new'));
    await act(async () => {
      await expect(initializeBibleData()).resolves.toBeUndefined();
    });
    await settle();

    expect(setAsideBootstrapVersions()).toEqual([]);
    expect(offered()).toEqual(['RVR1960', 'WEB']);
    expect(countRows('WEB')).toBe(1500);
    expect((await bibleDB.getChapter(1, 25, 'WEB'))[0].text).toBe(
      'web-new 1200',
    );
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBe('true');
    act(() => renderer.unmount());
  });

  it('a DELETE of the skipped pack that fails takes the boot down, sets nothing aside, and leaves the rows where they were', async () => {
    await webCutHalfWayRvrWhole();
    await AsyncStorage.setItem('@app_language', 'es');
    const adapter = (bibleDB as unknown as {db: SqlJsAdapter}).db;
    const realRun = adapter.runAsync.bind(adapter);
    jest
      .spyOn(adapter, 'runAsync')
      .mockImplementation(
        async (sql: string, params?: (string | number | null)[]) => {
          if (sql.startsWith('DELETE')) throw new Error('database is locked');
          return realRun(sql, params);
        },
      );
    offline();
    await expect(initializeBibleData()).rejects.toThrow('database is locked');
    expect(setAsideBootstrapVersions()).toEqual([]);
    // Nothing was deleted: the boot is the error screen, as before the skip.
    expect(countRows('WEB')).toBe(1500);
    expect(await AsyncStorage.getItem(packLoadedKey('WEB'))).toBeNull();
  });
});
