/**
 * R9-901 — «Guardar» A (the write is slow), the X, the sheet again (the X
 * lets go of the hold: decided in the 213) and another text typed: when A
 * landed, it closed the sheet opened again and emptied its field. The
 * draft was lost with no word. Now a save that lands closes the sheet and
 * empties it only while the sheet is still the one it was tapped in (its
 * hold is still the sheet's: the X lets it go). Round 2 (revL, S215): a
 * sheet opened again on that verse and left untouched is brought up to
 * what was saved (it showed the note from before, and an edit wrote over
 * the save with no word); and the delete that lands lets go only its own
 * hold.
 *
 * Left as they are (decided): the X lets go of the hold (the orchestrator,
 * S213); while a write runs the open sheet lets neither save nor delete
 * (Victor, R9-867); a save with no row waits for the new note of that verse
 * in flight (R9-890).
 *
 * Lo REAL: the whole reader screen (`saveNote`, `deleteNote`),
 * `NoteEditorModal` and the `SyncEngine`. Lo sustituido: the SQLite layer
 * (a fake notes table keyed by verse whose `addNote`, `updateNote` and
 * `removeNote` can be held: a slow write), Firestore, NetInfo, the reader's other sheets and
 * the contexts this does not read (the harness of
 * `s214-r9-890-nota-nueva-por-la-x.test.tsx`).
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

/** The notes table, by verse (every note of the test is in Juan 3). */
// eslint-disable-next-line no-var
var mockNotes = new Map<number, StoredNote>();
/** What reached the table, in order. */
// eslint-disable-next-line no-var
var mockOrder: string[] = [];
/** While `held`, every `addNote` and `updateNote` waits for `releaseAdds()`
 * (a slow write). */
// eslint-disable-next-line no-var
var mockAddHold: {held: boolean; waiters: Array<() => void>} = {
  held: false,
  waiters: [],
};
/** The next `addNote` fails (a disk error), once. */
// eslint-disable-next-line no-var
var mockAddFailOnce = {current: false};
/** While `held`, every `getNoteForVerse` (the sheet's read when it opens)
 * waits for its waiter to be called. */
// eslint-disable-next-line no-var
var mockReadHold: {held: boolean; waiters: Array<() => void>} = {
  held: false,
  waiters: [],
};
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
        book: mockParams.book,
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v}`,
      })),
    ),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    getFavorites: jest.fn(async () => []),
    getNotes: jest.fn(async () => []),
    // A copy, as a read of the real table hands back (the row object is
    // changed in place by `updateNote` below).
    getNoteForVerse: jest.fn(async (b: string, _c: number, verse: number) => {
      if (mockReadHold.held) {
        await new Promise<void>(res => mockReadHold.waiters.push(res));
      }
      // The notes of the test are all on John 3: another book has none.
      const {canonicalBookName} = jest.requireActual('../src/constants/bible');
      const n = mockNotes.get(verse);
      return n && canonicalBookName(b) === n.book ? {...n} : null;
    }),
    updateNote: jest.fn(async (id: string, text: string) => {
      if (mockAddHold.held) {
        await new Promise<void>(res => mockAddHold.waiters.push(res));
      }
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
      if (mockAddHold.held) {
        await new Promise<void>(res => mockAddHold.waiters.push(res));
      }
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
import {SyncEngine} from '../src/lib/sync/SyncEngine';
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

const UID = 'uid-r9-901-nota';
let engine: SyncEngine;
/** The note payloads the reader queued for the cloud, in order. */
let cloud: string[] = [];

beforeEach(async () => {
  mockNotes = new Map();
  mockOrder = [];
  mockAddHold.held = false;
  mockAddHold.waiters = [];
  mockAddFailOnce.current = false;
  mockReadHold.held = false;
  mockReadHold.waiters = [];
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
  engine.stop();
  mockEngine = null;
});

afterAll(() => setAchievementServiceInstance(null));

/** Puts a stored note on verse `verse` of Juan 3. */
function storeNote(verse: number, note: string) {
  const {verseNoteId} = jest.requireActual('../src/lib/notes/verseNoteKey');
  const now = new Date(0).toISOString();
  mockNotes.set(verse, {
    id: verseNoteId('John', 3, verse) as string,
    book: 'John',
    chapter: 3,
    verse,
    text: `texto 3:${verse}`,
    note,
    createdAt: now,
    updatedAt: now,
  });
}

const input = (r: R) =>
  r.UNSAFE_getAllByProps({placeholder: t.notes.placeholder})[0];
/** The note sheet's own Modal (the one holding its input), when it is up. */
const noteModal = (r: R) =>
  r
    .UNSAFE_getAllByType(Modal)
    .filter(m => m.props.visible)
    .find(
      m =>
        m.findAll(n => n.props.placeholder === t.notes.placeholder).length > 0,
    );
const type = async (r: R, text: string) => {
  fireEvent.changeText(input(r), text);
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
/** The slow writes answer. */
const releaseWrites = async () => {
  mockAddHold.held = false;
  mockAddHold.waiters.splice(0).forEach(go => go());
  await settle();
};
const row = (verse = 1) => mockNotes.get(verse)?.note;

describe('R9-901 — the save that lands does not close the sheet opened again', () => {
  it('a stored note: «Guardar» A waits, the X, the sheet again, B typed: A lands, the sheet stays open with B', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    expect(input(r).props.value).toBe('vieja');
    await type(r, 'B');

    await releaseWrites();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('B');
    expect(toasts().success.mock.calls).toEqual([[t.notes.saved]]);

    // B is saved from that sheet: it updates the row and closes the sheet.
    await pressSave(r);
    expect(mockOrder).toEqual(['update A', 'update B']);
    expect(row()).toBe('B');
    expect(noteModal(r)).toBeUndefined();
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('a new note: «Guardar» nueva1 waits, the X, the sheet again, a draft typed: nueva1 lands, the sheet stays open with the draft', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'nueva1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    expect(input(r).props.value).toBe('');
    await type(r, 'borrador');

    await releaseWrites();
    expect(row()).toBe('nueva1');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('borrador');

    await pressSave(r);
    expect(mockOrder).toEqual(['add nueva1', 'update borrador']);
    expect(row()).toBe('borrador');
    expect(noteModal(r)).toBeUndefined();
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('control: no X: the save that lands closes its own sheet, as before', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    expect(noteModal(r)).toBeDefined();

    await releaseWrites();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    expect(input(r).props.value).toBe('A');
    r.unmount();
  });

  it('control: the X and the sheet not opened again: A lands; opened later, it shows A', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);

    await releaseWrites();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    expect(input(r).props.value).toBe('A');
    r.unmount();
  });

  it('the sheet opened again on ANOTHER verse with a draft: the save of verse 1 lands, that sheet stays with its draft', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);
    await reopen(r, 2);
    await type(r, 'otro');

    await releaseWrites();
    expect(row(1)).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('otro');
    r.unmount();
  });

  it('control: the X, the sheet again and «Guardar» B during the wait (R9-890): add nueva1, update B; the sheet closes once B lands', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'nueva1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    await type(r, 'B');
    await pressSave(r);
    expect(r.getByText(t.notes.saving)).toBeTruthy();

    await releaseWrites();
    expect(mockOrder).toEqual(['add nueva1', 'update B']);
    expect(row()).toBe('B');
    expect(noteModal(r)).toBeUndefined();
    expect(toasts().success.mock.calls).toEqual([
      [t.notes.saved],
      [t.notes.saved],
    ]);
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });
});

/** The trash and, when it opens, the confirm's «Eliminar». */
const pressDelete = async (r: R) => {
  fireEvent.press(r.getByLabelText(t.notes.deleteNote));
  await settle();
  if (r.queryByText(t.notes.deleteTitle)) {
    fireEvent.press(r.getByText(t.delete));
    await settle();
  }
};
/** Only the OLDEST held write answers. */
const releaseFirstWrite = async () => {
  mockAddHold.waiters.shift()?.();
  await settle();
};

describe('R9-901, round 2 (revL) — the sheet opened again and left untouched; the delete that lands', () => {
  it('a stored note: «Guardar» A waits, the X, the sheet again untouched: A lands, the sheet shows A; edited and saved, it updates over A', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    expect(input(r).props.value).toBe('vieja');

    await releaseWrites();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('A');

    await type(r, 'A y mas');
    await pressSave(r);
    expect(mockOrder).toEqual(['update A', 'update A y mas']);
    expect(row()).toBe('A y mas');
    expect(noteModal(r)).toBeUndefined();
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('a new note: «Guardar» nueva1 waits, the X, the sheet again untouched: nueva1 lands, the sheet shows it and offers «Borrar»', async () => {
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'nueva1');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    expect(input(r).props.value).toBe('');
    expect(r.queryByLabelText(t.notes.deleteNote)).toBeNull();

    await releaseWrites();
    expect(row()).toBe('nueva1');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('nueva1');
    expect(r.queryByLabelText(t.notes.deleteNote)).not.toBeNull();

    // Untouched: the X closes with no question.
    fireEvent.press(r.getByLabelText(t.close));
    await settle();
    expect(r.queryByText(t.notes.discardConfirm)).toBeNull();
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('control: the sheet opened again on ANOTHER verse, untouched: the save of verse 1 lands, that sheet stays empty, with no «Borrar»', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);
    await reopen(r, 2);
    expect(input(r).props.value).toBe('');

    await releaseWrites();
    expect(row(1)).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('');
    expect(r.queryByLabelText(t.notes.deleteNote)).toBeNull();
    r.unmount();
  });

  it('control: the sheet opened again holds a delete of its own when A lands: it keeps «Eliminando…»; the delete closes it', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);
    await reopen(r);
    await pressDelete(r);
    expect(r.getByText(t.notes.deleting)).toBeTruthy();

    await releaseFirstWrite();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(r.getByText(t.notes.deleting)).toBeTruthy();
    // Held by its delete: not brought up to A.
    expect(input(r).props.value).toBe('vieja');

    await releaseWrites();
    expect(mockOrder).toEqual(['update A', 'remove']);
    expect(row()).toBeUndefined();
    expect(noteModal(r)).toBeUndefined();
    expect(toasts().error).not.toHaveBeenCalled();
    r.unmount();
  });

  it('the delete that lands lets go only its own hold: «Borrar» waits, the X, the sheet again, «Guardar» B; the delete lands, B still holds the sheet', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    mockAddHold.held = true;
    await pressDelete(r);
    await pressClose(r);
    await reopen(r);
    await type(r, 'B');
    await pressSave(r);
    expect(r.getByText(t.notes.saving)).toBeTruthy();

    // The delete lands: B still holds the sheet. Since R9-910 (S216) the
    // delete no longer closes a sheet it does not hold: it stays up with B
    // (before, it closed and was opened again here).
    await releaseFirstWrite();
    expect(row()).toBeUndefined();
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('B');
    expect(r.getByText(t.notes.saving)).toBeTruthy();
    expect(r.queryByText(t.notes.saveNote)).toBeNull();

    // B lands with no row: the path left open in the 213, with its word.
    await releaseWrites();
    expect(mockOrder).toEqual(['remove', 'update B SIN FILA']);
    expect(toasts().error.mock.calls).toEqual([[t.notes.saveError]]);
    r.unmount();
  });
});

describe('R9-901, round 3 (revL2) — what the landing sees of the sheet, and what it brings up', () => {
  /** «Guardar» A on the stored note «vieja» (slow write), then the X. */
  const saveAThenClose = async (r: R) => {
    mockAddHold.held = true;
    await type(r, 'A');
    await pressSave(r);
    await pressClose(r);
  };

  it('the sheet’s read and the write of A answer with no render in between: the sheet shows A', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    await saveAThenClose(r);
    mockReadHold.held = true;
    await reopen(r);
    expect(mockReadHold.waiters).toHaveLength(1);

    // One act: the read lands (the sheet opens on «vieja»), then A lands.
    await act(async () => {
      mockReadHold.held = false;
      mockReadHold.waiters.splice(0).forEach(go => go());
      mockAddHold.held = false;
      mockAddHold.waiters.splice(0).forEach(go => go());
      for (let i = 0; i < 40; i++) await Promise.resolve();
    });
    await settle();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('A');
    r.unmount();
  });

  it('a key typed and A landing with no render in between: the key stays', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    await saveAThenClose(r);
    await reopen(r);
    expect(input(r).props.value).toBe('vieja');

    await act(async () => {
      input(r).props.onChangeText('vieja B');
      mockAddHold.held = false;
      mockAddHold.waiters.splice(0).forEach(go => go());
      for (let i = 0; i < 40; i++) await Promise.resolve();
    });
    await settle();
    expect(row()).toBe('A');
    expect(input(r).props.value).toBe('vieja B');
    r.unmount();
  });

  it('a stored note brought up to A: the X closes with no question', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    await saveAThenClose(r);
    await reopen(r);
    await releaseWrites();
    expect(input(r).props.value).toBe('A');

    fireEvent.press(r.getByLabelText(t.close));
    await settle();
    expect(r.queryByText(t.notes.discardConfirm)).toBeNull();
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('a stored note brought up to A: «Guardar» with no change writes nothing again', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    await saveAThenClose(r);
    await reopen(r);
    await releaseWrites();

    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
    expect(mockOrder).toEqual(['update A']);
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('control: the sheet opened again on ANOTHER book, same chapter and verse, untouched: the save of Juan 3:1 lands, that sheet stays empty, with no «Borrar»', async () => {
    storeNote(1, 'vieja');
    const r = await openNoteSheet();
    await saveAThenClose(r);
    mockParams = {book: 'Romanos', chapter: '3'};
    r.rerender(<ChapterReader />);
    await settle();
    await reopen(r, 1);
    expect(input(r).props.value).toBe('');

    await releaseWrites();
    expect(row()).toBe('A');
    expect(noteModal(r)).toBeDefined();
    expect(input(r).props.value).toBe('');
    expect(r.queryByLabelText(t.notes.deleteNote)).toBeNull();
    r.unmount();
  });
});
