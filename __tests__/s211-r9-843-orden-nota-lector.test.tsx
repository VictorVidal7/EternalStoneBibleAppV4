/**
 * R9-843 — the note of the reader (`saveNote`): the order of the saves
 * survives a disk that does not answer.
 *
 * `saveNote` awaits `SyncEngine.intend` and writes the row as soon as it is
 * back (R9-205). With the key of the intentions hung: the first save (t=0)
 * waits its 3 s; a second one (t=2,9 s) waits its own, until 5,9 s (since
 * R9-867, decided by Victor in the 213, the sheet is held while a save runs:
 * the second is made in the sheet closed and opened again, which lets the
 * hold go, the agent's choice in S213); the sheet closes when the first is
 * back (3 s); the user opens it again and saves a third time
 * (t=4 s), which did not wait at all (one was past its deadline). The third
 * text was written at 4 s and the second at 5,9 s, over it: the last edit
 * was lost with no notice. Now the `intend` of one doc come back in the order
 * they were called (the engine's side and the other callers:
 * `s211-r9-843-orden-toques.test.tsx`).
 *
 * Lo REAL: the whole reader screen (`saveNote`), `NoteEditorModal` and the
 * `SyncEngine`. Lo sustituido: the SQLite layer (a fake with ONE note, whose
 * `updateNote` keeps the order of the texts), Firestore (nothing arrives,
 * every write is accepted), NetInfo, the reader's other sheets, and the
 * contexts this behaviour does not read (the harness of
 * `readerNoteSheet.test.tsx`).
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
    addNote: jest.fn(async () => 'new-id'),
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

describe('R9-843 — la nota del lector, con el disco colgado', () => {
  it('tres guardados de la misma nota (0 s; 2,9 s; y 4 s, con la hoja reabierta): se escriben en ese orden y queda el tercero', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    // The key of the intentions does not answer from here on.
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
    const save = async (text: string) => {
      fireEvent.changeText(
        r.UNSAFE_getAllByProps({placeholder: t.notes.placeholder})[0],
        text,
      );
      await settle(5);
      fireEvent.press(r.getByText(t.notes.saveNote));
      await settle();
    };
    const advance = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
      });
      await settle();
    };

    /** Selects verse 1 again (when the selection went) and taps «Nota». */
    const reopen = async () => {
      if (!r.queryByText(t.notes.note)) {
        fireEvent.press(
          r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
        );
        await settle(5);
      }
      fireEvent.press(r.getByText(t.notes.note));
      await settle();
    };

    await save('toque1');
    await advance(INTENT_TIMEOUT_MS - 100);
    // Nothing written yet, and the sheet is still there, held (R9-867): the
    // X, «Descartar», the sheet again, and a second save.
    expect(mockWritten).toEqual([]);
    expect(noteModal(r)).toBeDefined();
    fireEvent.press(r.getByLabelText(t.close));
    await settle(5);
    fireEvent.press(r.getByText(t.notes.discardConfirm));
    await settle(5);
    expect(noteModal(r)).toBeUndefined();
    await reopen();
    expect(noteModal(r)).toBeDefined();
    await save('toque2');
    await advance(100);
    // The first is back at its deadline: the sheet the second runs in stays
    // open (R9-901, S215: the first, landing, closed it).
    expect(mockWritten).toEqual(['toque1']);
    expect(noteModal(r)).toBeDefined();

    await advance(1000);
    // The user saves once more. Since rev1 of S213 (H1) the first, landing,
    // lets go only its own hold: the sheet is still held by the second
    // («Guardando…»); the X lets it go (the path the orchestrator left
    // open), and the third save is made in the sheet opened once more,
    // still at 4 s.
    expect(r.queryByText(t.notes.saving)).not.toBeNull();
    fireEvent.press(r.getByLabelText(t.close));
    await settle(5);
    // Its draft (`toque2`) is not the stored note: the sheet asks.
    fireEvent.press(r.getByText(t.notes.discardConfirm));
    await settle(5);
    expect(noteModal(r)).toBeUndefined();
    await reopen();
    expect(noteModal(r)).toBeDefined();
    await save('toque3');
    const at4s = [...mockWritten];
    await advance(INTENT_TIMEOUT_MS - 1100 - 1);
    const before5900 = [...mockWritten];
    await advance(1);
    jest.useRealTimers();
    await settle();

    // The finding: the third was written at 4 s, before the second (5,9 s):
    // `toque1`, `toque3`, `toque2`, and the note said `toque2`. Now the
    // third waits for the second: less than its own 3 s.
    expect({
      escritasALos4s: at4s,
      escritasALos5899ms: before5900,
      escritas: mockWritten,
      nota: mockStored?.note,
    }).toEqual({
      escritasALos4s: ['toque1'],
      escritasALos5899ms: ['toque1'],
      escritas: ['toque1', 'toque2', 'toque3'],
      nota: 'toque3',
    });
    r.unmount();
  });
});
