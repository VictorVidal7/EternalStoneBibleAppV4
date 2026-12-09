/**
 * R9-868 — the note sheet of the reader admits a second «Guardar» during the
 * wait of a slow disk (`saveNote` awaits `SyncEngine.intend`, up to 3 s, and
 * the sheet stays open): a second save ran beside the first. The same text
 * was written twice; a new note was added twice (two `addNote`). Now a second
 * «Guardar» of the same text on the same verse, while that save is the last
 * one asked and still runs, is dropped. Any other save goes on at the tap, as
 * before: an edit made during the wait still lands, and a «Borrar» tapped
 * after it still wins (R9-843: the `intend` stay in the order of the taps).
 *
 * Lo REAL: the whole reader screen (`saveNote`), `NoteEditorModal` and the
 * `SyncEngine`. Lo sustituido: the SQLite layer (a fake with ONE note, whose
 * `updateNote` keeps the order of the texts and whose `addNote` keeps the
 * row), Firestore (nothing arrives, every write is accepted), NetInfo, the
 * reader's other sheets and the contexts this behaviour does not read (the
 * harness of `s211-r9-843-orden-nota-lector.test.tsx`; the probe: d5's
 * `d5-sondaNota`, S211).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {Modal} from 'react-native';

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

// eslint-disable-next-line no-var
var mockStored: StoredNote | null = null;
// eslint-disable-next-line no-var
var mockRemoveNote: jest.Mock;
// eslint-disable-next-line no-var
var mockUpdateNote: jest.Mock;
// eslint-disable-next-line no-var
var mockAddNote: jest.Mock;
/** The text of every `updateNote` that reached the table, in order. */
// eslint-disable-next-line no-var
var mockWritten: string[] = [];
// eslint-disable-next-line no-var
var mockRouterPush: jest.Mock;
// eslint-disable-next-line no-var
var mockParams: {book: string; chapter: string; verse?: string} = {
  book: 'Juan',
  chapter: '3',
};

jest.mock('../src/lib/database', () => {
  mockRemoveNote = jest.fn(async () => undefined);
  // A new note: the row the table keeps, as `getNoteForVerse` reads it next.
  mockAddNote = jest.fn(async (note: Omit<StoredNote, 'id'>) => {
    mockStored = {id: 'new-id', ...note};
    return 'new-id';
  });
  mockUpdateNote = jest.fn(async (_id: string, text: string) => {
    mockWritten.push(text);
    if (mockStored) mockStored = {...mockStored, note: text};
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
    getNoteForVerse: jest.fn(async () => mockStored),
    updateNote: (...a: unknown[]) => mockUpdateNote(...a),
    addNote: (...a: unknown[]) => mockAddNote(...a),
    removeNote: (id: string) => mockRemoveNote(id),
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

const STORED: StoredNote = {
  id: 'n1',
  book: 'John',
  chapter: 3,
  verse: 1,
  text: 'texto 3:1',
  note: 'nota guardada',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Mounts the reader on Juan 3, selects verse 1 and taps «Nota». */
async function openNoteSheet() {
  const r = render(<ChapterReader />);
  await settle();
  const verses = r.UNSAFE_getAllByProps({
    accessibilityHint: t.verse.verseA11yHint,
  });
  fireEvent.press(verses[0]);
  await settle(5);
  fireEvent.press(r.getByText(t.notes.note));
  await settle();
  return r;
}

const openModals = (r: ReturnType<typeof render>) =>
  r.UNSAFE_getAllByType(Modal).filter(m => m.props.visible);

/** The note sheet's own Modal (the one holding its input), or undefined. */
function noteModal(r: ReturnType<typeof render>) {
  return openModals(r).find(
    m => m.findAll(n => n.props.placeholder === t.notes.placeholder).length > 0,
  );
}

beforeEach(() => {
  mockStored = null;
  mockWritten = [];
  mockRemoveNote.mockClear();
  mockUpdateNote.mockClear();
  mockAddNote.mockClear();
  mockRouterPush.mockClear();
  mockParams = {book: 'Juan', chapter: '3'};
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  } as unknown as AchievementService);
});

afterAll(() => setAchievementServiceInstance(null));

const UID = 'uid-r9-843-nota';
const disk = AsyncStorage as unknown as {setItem: jest.Mock};
let engine: SyncEngine;
/** Puts back what the test replaced in AsyncStorage, also when it failed. */
let restoreDisk: (() => void) | null = null;

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
  engine = new SyncEngine();
  mockEngine = engine;
  await engine.start(UID);
});

afterEach(() => {
  jest.useRealTimers();
  restoreDisk?.();
  restoreDisk = null;
  engine.stop();
  mockEngine = null;
});

describe('R9-868 — la hoja de la nota del lector, un guardado a la vez', () => {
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
  const input = (r: ReturnType<typeof render>) =>
    r.UNSAFE_getAllByProps({placeholder: t.notes.placeholder})[0];
  const type = async (r: ReturnType<typeof render>, text: string) => {
    fireEvent.changeText(input(r), text);
    await settle(5);
  };
  const pressSave = async (r: ReturnType<typeof render>) => {
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
  };
  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
    await settle();
  };
  /** The note the table keeps (read through a call: the test set it null). */
  const storedNote = (): string | undefined => mockStored?.note;
  /** Past every deadline, back on the real clock. */
  const finish = async () => {
    await advance(INTENT_TIMEOUT_MS * 2);
    jest.useRealTimers();
    await settle();
  };

  it('nota guardada: «Guardar» dos veces con el mismo texto durante la espera: se escribe una vez', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'toque1');
    await pressSave(r);
    await advance(INTENT_TIMEOUT_MS - 100);
    expect(mockWritten).toEqual([]);
    expect(noteModal(r)).toBeDefined();
    await pressSave(r);
    await finish();

    expect({escritas: mockWritten, nota: mockStored?.note}).toEqual({
      escritas: ['toque1'],
      nota: 'toque1',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('nota nueva: «Guardar» dos veces durante la espera: un solo `addNote`', async () => {
    mockStored = null;
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'nueva');
    await pressSave(r);
    await advance(INTENT_TIMEOUT_MS - 100);
    expect(mockAddNote).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeDefined();
    await pressSave(r);
    await finish();

    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(mockWritten).toEqual([]);
    expect(storedNote()).toBe('nueva');
    r.unmount();
  });

  // The guard must not lose an edit: a second «Guardar» with ANOTHER text
  // during the wait still ends stored, in order (R9-843).
  it('control: el segundo «Guardar» con otro texto durante la espera: queda el segundo', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'toque1');
    await pressSave(r);
    await advance(INTENT_TIMEOUT_MS - 100);
    await type(r, 'toque2');
    await pressSave(r);
    await finish();

    expect({escritas: mockWritten, nota: mockStored?.note}).toEqual({
      escritas: ['toque1', 'toque2'],
      nota: 'toque2',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  // Only the LAST save asked counts as «the same»: back to the first text
  // after another one is a new edit, and it ends stored.
  it('control: «A», «B» y otra vez «A» durante la espera: queda «A»', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(1000);
    await type(r, 'B');
    await pressSave(r);
    await advance(1000);
    await type(r, 'A');
    await pressSave(r);
    await finish();

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['A', 'B', 'A'],
      nota: 'A',
    });
    r.unmount();
  });

  // The guard must not move a save behind a «Borrar» tapped after it: a save
  // made to wait for the one running called its `intend` late, after the
  // delete's, and its write went out after the tombstone (measured on a
  // first version of this fix: A, delete, B).
  it('control: «A», «B» y «Borrar» durante la espera: se escriben en ese orden y queda borrada', async () => {
    mockStored = {...STORED};
    const order: string[] = [];
    mockUpdateNote.mockImplementation(async (_id: string, text: string) => {
      order.push(`update ${text}`);
      mockWritten.push(text);
      if (mockStored) mockStored = {...mockStored, note: text};
    });
    mockRemoveNote.mockImplementation(async () => {
      order.push('remove');
      mockStored = null;
    });
    jest
      .spyOn(engine, 'queueWrite')
      .mockImplementation((_c: string, _id: string, p: unknown) => {
        order.push(`queueWrite ${(p as {note?: string}).note}`);
      });
    jest.spyOn(engine, 'queueDelete').mockImplementation(() => {
      order.push('queueDelete');
    });
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(1000);
    await type(r, 'B');
    await pressSave(r);
    await advance(1000);
    fireEvent.press(r.getByLabelText(t.notes.deleteNote));
    await settle();
    fireEvent.press(r.getByText(t.delete));
    await settle();
    await finish();

    expect({orden: order, fila: storedNote()}).toEqual({
      orden: [
        'update A',
        'queueWrite A',
        'update B',
        'queueWrite B',
        'remove',
        'queueDelete',
      ],
      fila: undefined,
    });
    r.unmount();
  });

  // The chip saves the draft and leaves at once (`NoteEditorModal`): during
  // the wait of a first «Guardar», the edit it carries still lands.
  it('control: «Guardar» y, durante la espera, el chip de una cita con otro texto: queda el del chip', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'toque1');
    await pressSave(r);
    await advance(INTENT_TIMEOUT_MS - 100);
    await type(r, 'como dice Romanos 8:28');
    fireEvent.press(r.getByText('Romanos 8:28'));
    await settle();
    await finish();

    expect(mockRouterPush).toHaveBeenCalled();
    expect({escritas: mockWritten, nota: mockStored?.note}).toEqual({
      escritas: ['toque1', 'como dice Romanos 8:28'],
      nota: 'como dice Romanos 8:28',
    });
    r.unmount();
  });

  it('control: con el disco sano, dos guardados seguidos (la hoja reabierta): se escriben los dos', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();

    await type(r, 'uno');
    await pressSave(r);
    expect(mockWritten).toEqual(['uno']);
    expect(noteModal(r)).toBeUndefined();
    if (!r.queryByText(t.notes.note)) {
      fireEvent.press(
        r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
      );
      await settle(5);
    }
    fireEvent.press(r.getByText(t.notes.note));
    await settle();
    await type(r, 'dos');
    await pressSave(r);

    expect({escritas: mockWritten, nota: mockStored?.note}).toEqual({
      escritas: ['uno', 'dos'],
      nota: 'dos',
    });
    r.unmount();
  });

  // The guard is let go when a save ends, also when it FAILS (rev1 of S212,
  // its N2 and N3): the sheet stays open with the error, and «Guardar» again
  // with the same text writes it. A guard kept after the failure dropped
  // that retry with no word.
  const toastError = () =>
    (
      require('@context/ToastContext') as {
        useToast: () => {error: jest.Mock};
      }
    ).useToast().error;

  it('control: un guardado que FALLA (`updateNote` rechaza) y otra vez el mismo texto: se escribe', async () => {
    mockStored = {...STORED};
    mockUpdateNote.mockImplementationOnce(async () => {
      throw new Error('disco');
    });
    toastError().mockClear();
    const r = await openNoteSheet();

    await type(r, 'reintento');
    await pressSave(r);
    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect(mockWritten).toEqual([]);
    expect(toastError()).toHaveBeenCalledTimes(1);
    expect(noteModal(r)).toBeDefined();
    await pressSave(r);

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['reintento'],
      nota: 'reintento',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('control: un guardado que FALLA (`getNoteForVerse` rechaza) y otra vez el mismo texto: se escribe', async () => {
    mockStored = {...STORED};
    const db = require('../src/lib/database').default as {
      getNoteForVerse: jest.Mock;
    };
    const r = await openNoteSheet();
    db.getNoteForVerse.mockImplementationOnce(async () => {
      throw new Error('lectura');
    });
    toastError().mockClear();

    await type(r, 'reintento');
    await pressSave(r);
    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(toastError()).toHaveBeenCalledTimes(1);
    expect(noteModal(r)).toBeDefined();
    await pressSave(r);

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['reintento'],
      nota: 'reintento',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  // R9-876 (rev1 of S212, its N1) — «Guardar» A, «Borrar», «Guardar» A again
  // during the wait: the guard of R9-868 dropped the third tap with no word
  // (the same text, and A still the last save asked). The «Borrar» lets the
  // guard go, so the third tap runs as in the base: its `updateNote` finds no
  // row (the real one throws) and the sheet shows the save error. The note
  // ends deleted, as before.
  it('R9-876 — «A», «Borrar» y otra vez «A» durante la espera: el tercer toque avisa el error', async () => {
    mockStored = {...STORED};
    const order: string[] = [];
    mockUpdateNote.mockImplementation(async (_id: string, text: string) => {
      if (!mockStored) {
        order.push(`update ${text} SIN FILA`);
        throw new Error('updateNote: no note');
      }
      order.push(`update ${text}`);
      mockWritten.push(text);
      mockStored = {...mockStored, note: text};
    });
    mockRemoveNote.mockImplementation(async () => {
      order.push('remove');
      mockStored = null;
    });
    jest
      .spyOn(engine, 'queueWrite')
      .mockImplementation((_c: string, _id: string, p: unknown) => {
        order.push(`queueWrite ${(p as {note?: string}).note}`);
      });
    jest.spyOn(engine, 'queueDelete').mockImplementation(() => {
      order.push('queueDelete');
    });
    toastError().mockClear();
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(1000);
    fireEvent.press(r.getByLabelText(t.notes.deleteNote));
    await settle();
    fireEvent.press(r.getByText(t.delete));
    await settle();
    await advance(500);
    expect(noteModal(r)).toBeDefined();
    await pressSave(r);
    await finish();

    expect({
      orden: order,
      fila: storedNote(),
      errores: toastError().mock.calls,
    }).toEqual({
      orden: [
        'update A',
        'queueWrite A',
        'remove',
        'queueDelete',
        'update A SIN FILA',
      ],
      fila: undefined,
      errores: [[t.notes.saveError]],
    });
    r.unmount();
  });
});
