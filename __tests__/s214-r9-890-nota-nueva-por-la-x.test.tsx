/**
 * R9-890 — a NEW note by the path of the X: «Guardar» nueva1 (the slow disk
 * holds its write), the X, the sheet again, «Guardar» nueva2 during the
 * wait. The second save read the table before the first one landed (no row
 * yet) and added the note again: two `addNote`. On a device the second
 * INSERT is refused by the key (the id is the verse's, R9-51): nueva2 was
 * lost, with the save error. Now a save that finds no row while a new note
 * of the same verse is being added waits for that add, reads again, and
 * updates the row.
 *
 * Left as they are (decided): the X lets go of the sheet's hold (the
 * orchestrator, S213); while a write runs the open sheet lets neither save
 * nor delete (Victor, R9-867). Saves are not queued behind each other in
 * general (R9-868, S212: that put a write after the tombstone): the wait is
 * only «no row, and a new note of that verse in flight».
 *
 * Lo REAL: the whole reader screen (`saveNote`, `deleteNote`),
 * `NoteEditorModal` and the `SyncEngine`. Lo sustituido: the SQLite layer (a
 * fake notes table keyed by verse whose `addNote` refuses a second row for
 * the same verse, as the INSERT does, and can be held: a slow insert),
 * Firestore (nothing arrives, every write is accepted), NetInfo, the
 * reader's other sheets and the contexts this behaviour does not read (the
 * harness of `s212-r9-868-nota-guardando.test.tsx`; the case: rev1's probe
 * S5, S213).
 */
import {act, fireEvent, render} from '@testing-library/react-native';

type StoredNote = {
  id: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  note: string;
  createdAt: string;
  updatedAt: string;
};

/** The notes table, by verse (every note of the test is in Juan 3). */
// eslint-disable-next-line no-var
var mockNotes = new Map<number, StoredNote>();
/** What reached the table, in order. */
// eslint-disable-next-line no-var
var mockOrder: string[] = [];
/** While `held`, every `addNote` waits for `releaseAdds()` (a slow insert). */
// eslint-disable-next-line no-var
var mockAddHold: {held: boolean; waiters: Array<() => void>} = {
  held: false,
  waiters: [],
};
/** The next `addNote` fails (a disk error), once. */
// eslint-disable-next-line no-var
var mockAddFailOnce = {current: false};
// eslint-disable-next-line no-var
var mockAddNote: jest.Mock;
// eslint-disable-next-line no-var
var mockRouterPush: jest.Mock;
// eslint-disable-next-line no-var
var mockParams: {book: string; chapter: string; verse?: string} = {
  book: 'Juan',
  chapter: '3',
};

jest.mock('../src/lib/database', () => {
  const {verseNoteId} = jest.requireActual('../src/lib/notes/verseNoteKey');
  // The INSERT of the real table: the id is the verse's, and a second row
  // with it is refused (database/index.ts, `addNote`).
  mockAddNote = jest.fn(async (note: Omit<StoredNote, 'id'>) => {
    if (mockAddHold.held) {
      await new Promise<void>(res => mockAddHold.waiters.push(res));
    }
    if (mockAddFailOnce.current) {
      mockAddFailOnce.current = false;
      mockOrder.push(`add ${note.note} FALLA`);
      throw new Error('disk I/O error');
    }
    if (mockNotes.has(note.verse)) {
      mockOrder.push(`add ${note.note} RECHAZADA`);
      throw new Error('UNIQUE constraint failed: notes.id');
    }
    const id = verseNoteId(note.book, note.chapter, note.verse) as string;
    mockNotes.set(note.verse, {id, ...note});
    mockOrder.push(`add ${note.note}`);
    return id;
  });
  const db = {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async (_b: number, ch: number) =>
      [1, 2, 3].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v}`,
      })),
    ),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    getFavorites: jest.fn(async () => []),
    getNotes: jest.fn(async () => []),
    getNoteForVerse: jest.fn(
      async (_b: string, _c: number, verse: number) =>
        mockNotes.get(verse) ?? null,
    ),
    updateNote: jest.fn(async (id: string, text: string) => {
      const row = Array.from(mockNotes.values()).find(n => n.id === id);
      if (!row) {
        mockOrder.push(`update ${text} SIN FILA`);
        throw new Error('updateNote: no note');
      }
      mockOrder.push(`update ${text}`);
      row.note = text;
    }),
    addNote: (...a: unknown[]) => mockAddNote(...a),
    removeNote: jest.fn(async (id: string) => {
      for (const [v, n] of mockNotes) {
        if (n.id === id) mockNotes.delete(v);
      }
      mockOrder.push('remove');
    }),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
/** The REAL engine of the test, as the reader gets it (`getSyncEngine`). */
// eslint-disable-next-line no-var
var mockEngine: unknown = null;
jest.mock('../src/lib/sync', () => ({getSyncEngine: () => mockEngine}));
jest.mock('../src/lib/sync/firestore', () => {
  const query: Record<string, unknown> = {};
  Object.assign(query, {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    onSnapshot: () => () => undefined,
    get: async () => ({docChanges: () => [], docs: [], size: 0}),
    doc: () => ({
      set: async () => undefined,
      get: async () => ({exists: false, data: () => undefined}),
      delete: async () => undefined,
    }),
  });
  const fs2 = Object.assign(() => ({collection: () => query}), {
    FieldValue: {serverTimestamp: () => 'SERVER_TS'},
  });
  return {
    ...jest.requireActual('../src/lib/sync/firestore'),
    getFirestore: () => fs2,
  };
});
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));

jest.mock('expo-router', () => {
  mockRouterPush = jest.fn();
  const router = {
    push: (...a: unknown[]) => mockRouterPush(...a),
    replace: jest.fn(),
    back: jest.fn(),
  };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});

// Every hook below hands back the SAME object, as the real providers do: a
// fresh object per render would loop the reader's effects.
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), selection: jest.fn()},
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      name: 'RVR1960',
      abbreviation: 'RVR1960',
    },
    availableVersions: [],
    setVersion: jest.fn(),
  };
  return {useBibleVersion: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  };
  return {useFavorites: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {markChapterRead: jest.fn(), getPlanDuration: jest.fn()};
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: false};
  return {usePremium: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  const value = {
    preferences: actual.DEFAULT_READER_PREFERENCES,
    hydrated: true,
  };
  return {...actual, useReaderPreferences: () => value};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('../src/features/audio');
  const value = {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    state: {isPlaying: false, currentVerseIndex: 0, contentVersionId: null},
    isVisible: false,
    verses: [],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => value,
    KaraokeText: () => null,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import {INTENT_TIMEOUT_MS, SyncEngine} from '../src/lib/sync/SyncEngine';
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
type R = ReturnType<typeof render>;

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Selects verse `n` (when the selection went) and taps «Nota». */
async function reopen(r: R, n = 1) {
  if (!r.queryByText(t.notes.note)) {
    fireEvent.press(r.getAllByHintText(t.verse.verseA11yHint)[n - 1]);
    await settle(5);
  }
  fireEvent.press(r.getByText(t.notes.note));
  await settle();
}

/** Mounts the reader on Juan 3 and opens the note sheet of verse 1. */
async function openNoteSheet() {
  const r = render(<ChapterReader />);
  await settle();
  await reopen(r, 1);
  return r;
}

/** The toasts of the screen (the mock hands back one object). */
const toasts = () =>
  (
    require('@context/ToastContext') as {
      useToast: () => {info: jest.Mock; error: jest.Mock; success: jest.Mock};
    }
  ).useToast();

const UID = 'uid-r9-890-nota';
const disk = AsyncStorage as unknown as {setItem: jest.Mock};
let engine: SyncEngine;
/** Puts back what the test replaced in AsyncStorage, also when it failed. */
let restoreDisk: (() => void) | null = null;
/** The note payloads the reader queued for the cloud, in order. */
let cloud: string[] = [];

beforeEach(async () => {
  mockNotes = new Map();
  mockOrder = [];
  mockAddHold.held = false;
  mockAddHold.waiters = [];
  mockAddFailOnce.current = false;
  mockAddNote.mockClear();
  mockRouterPush.mockClear();
  mockParams = {book: 'Juan', chapter: '3'};
  const toast = toasts();
  toast.info.mockClear();
  toast.error.mockClear();
  toast.success.mockClear();
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  } as unknown as AchievementService);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
  engine = new SyncEngine();
  mockEngine = engine;
  await engine.start(UID);
  cloud = [];
  jest
    .spyOn(engine, 'queueWrite')
    .mockImplementation((_c: string, _id: string, p: unknown) => {
      cloud.push(`write ${(p as {note?: string}).note}`);
    });
  jest.spyOn(engine, 'queueDelete').mockImplementation(() => {
    cloud.push('delete');
  });
});

afterEach(() => {
  jest.useRealTimers();
  restoreDisk?.();
  restoreDisk = null;
  engine.stop();
  mockEngine = null;
});

afterAll(() => setAchievementServiceInstance(null));

describe('R9-890 — a new note by the path of the X: the second save waits for the add and updates the row', () => {
  /** The key of the intentions does not answer; the clock is fake. */
  function hangTheDisk() {
    const realSet = disk.setItem.getMockImplementation()!;
    restoreDisk = () => disk.setItem.mockImplementation(realSet);
    disk.setItem.mockImplementation((key: unknown, ...rest: unknown[]) =>
      key === INTENTS_STORAGE_KEY
        ? new Promise(() => undefined)
        : (realSet as (...a: unknown[]) => unknown)(key, ...rest),
    );
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
  }
  const type = async (r: R, text: string) => {
    fireEvent.changeText(
      r.UNSAFE_getAllByProps({placeholder: t.notes.placeholder})[0],
      text,
    );
    await settle(5);
  };
  /** «Guardar Nota» (the sheet is not held when this is called). */
  const pressSave = async (r: R) => {
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
  };
  /** The X, and «Descartar» when the sheet asks about the draft. */
  const pressClose = async (r: R) => {
    fireEvent.press(r.getByLabelText(t.close));
    await settle();
    if (r.queryByText(t.notes.discardConfirm)) {
      fireEvent.press(r.getByText(t.notes.discardConfirm));
      await settle();
    }
  };
  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
    await settle();
  };
  /** Past every deadline, back on the real clock. */
  const finish = async () => {
    await advance(INTENT_TIMEOUT_MS * 3);
    jest.useRealTimers();
    await settle();
  };
  /** Lets the held `addNote` calls go (the slow insert answers). */
  const releaseAdds = async () => {
    mockAddHold.held = false;
    mockAddHold.waiters.splice(0).forEach(go => go());
    await settle();
  };
  const row = (verse = 1) => mockNotes.get(verse)?.note;

  it('slow disk: nueva1, the X, the sheet again, nueva2 during the wait: one add, nueva2 updates the row, no error', async () => {
    const r = await openNoteSheet();
    hangTheDisk();
    await type(r, 'nueva1');
    await pressSave(r);
    await advance(500);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva2');
    await pressSave(r);
    await finish();

    expect(mockOrder).toEqual(['add nueva1', 'update nueva2']);
    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(row()).toBe('nueva2');
    expect(cloud).toEqual(['write nueva1', 'write nueva2']);
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('slow insert (the intention answers, `addNote` does not): nueva2 during the wait waits for it and updates the row', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'nueva1');
    await pressSave(r);
    expect(mockAddNote).toHaveBeenCalledTimes(1);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva2');
    await pressSave(r);
    // nueva2 does not add beside the add in flight.
    expect(mockAddNote).toHaveBeenCalledTimes(1);

    await releaseAdds();
    expect(mockOrder).toEqual(['add nueva1', 'update nueva2']);
    expect(row()).toBe('nueva2');
    expect(cloud).toEqual(['write nueva1', 'write nueva2']);
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('three saves by the X: nueva1, nueva2, nueva3: one add, then the updates in order; nueva3 stays', async () => {
    const r = await openNoteSheet();
    hangTheDisk();
    await type(r, 'nueva1');
    await pressSave(r);
    await advance(300);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva2');
    await pressSave(r);
    await advance(300);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva3');
    await pressSave(r);
    await finish();

    expect(mockOrder).toEqual(['add nueva1', 'update nueva2', 'update nueva3']);
    expect(row()).toBe('nueva3');
    expect(cloud).toEqual(['write nueva1', 'write nueva2', 'write nueva3']);
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('then «Borrar» once both landed: add, update, remove; the note is gone, no error', async () => {
    const r = await openNoteSheet();
    hangTheDisk();
    await type(r, 'nueva1');
    await pressSave(r);
    await advance(500);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva2');
    await pressSave(r);
    await finish();

    await reopen(r);
    fireEvent.press(r.getByLabelText(t.notes.deleteNote));
    await settle();
    if (r.queryByText(t.notes.deleteTitle)) {
      fireEvent.press(r.getByText(t.delete));
      await settle();
    }
    expect(mockOrder).toEqual(['add nueva1', 'update nueva2', 'remove']);
    expect(row()).toBeUndefined();
    expect(cloud).toEqual(['write nueva1', 'write nueva2', 'delete']);
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('control: the first add FAILS: nueva2 adds the note itself (not an update without the row, not lost)', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    mockAddFailOnce.current = true;
    await type(r, 'nueva1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva2');
    await pressSave(r);

    await releaseAdds();
    expect(mockOrder).toEqual(['add nueva1 FALLA', 'add nueva2']);
    expect(row()).toBe('nueva2');
    expect(cloud).toEqual(['write nueva2']);
    // The first save says it failed; the second one is kept.
    expect(toasts().error).toHaveBeenCalledTimes(1);
    expect(toasts().error).toHaveBeenCalledWith(t.notes.saveError);
    r.unmount();
  });

  it('a new note of another verse in between: nueva2 of verse 1 still waits for the add of verse 1', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'verso1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r, 2);
    await type(r, 'verso2');
    await pressSave(r);
    await pressClose(r);
    await reopen(r, 1);
    await type(r, 'nueva2');
    await pressSave(r);
    // Only the two adds: nueva2 waits for the one of verse 1.
    expect(mockAddNote).toHaveBeenCalledTimes(2);

    await releaseAdds();
    expect(mockOrder).toEqual(['add verso1', 'add verso2', 'update nueva2']);
    expect(row(1)).toBe('nueva2');
    expect(row(2)).toBe('verso2');
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('the first add FAILS with nueva2 and nueva3 waiting: nueva2 adds, nueva3 waits for it and updates; nueva3 stays', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    mockAddFailOnce.current = true;
    await type(r, 'nueva1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva2');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    await type(r, 'nueva3');
    await pressSave(r);
    expect(mockAddNote).toHaveBeenCalledTimes(1);

    await releaseAdds();
    expect(mockOrder).toEqual([
      'add nueva1 FALLA',
      'add nueva2',
      'update nueva3',
    ]);
    expect(row()).toBe('nueva3');
    expect(cloud).toEqual(['write nueva2', 'write nueva3']);
    expect(toasts().error).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  it('control: a new note of ANOTHER verse does not wait for the add in flight', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'verso1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r, 2);
    await type(r, 'verso2');
    await pressSave(r);
    // Both adds were issued: the second did not queue behind the first.
    expect(mockAddNote).toHaveBeenCalledTimes(2);

    await releaseAdds();
    expect(row(1)).toBe('verso1');
    expect(row(2)).toBe('verso2');
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('control: with the disk sound, a new note and then another text in the sheet again: add, then update', async () => {
    const r = await openNoteSheet();
    await type(r, 'primera');
    await pressSave(r);
    await reopen(r);
    await type(r, 'segunda');
    await pressSave(r);
    expect(mockOrder).toEqual(['add primera', 'update segunda']);
    expect(row()).toBe('segunda');
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });
});
