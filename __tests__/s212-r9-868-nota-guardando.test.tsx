/**
 * R9-868 — the note sheet of the reader admitted a second «Guardar» during
 * the wait of a slow disk (`saveNote` awaits `SyncEngine.intend`, up to 3 s,
 * and the sheet stays open): a second save ran beside the first. The same
 * text was written twice; a new note was added twice (two `addNote`).
 * R9-867 (notas) — «Borrar» and, during its wait, «Guardar»: `updateNote`
 * found no row, the edit was lost with the save error. R9-876 — «Guardar» A,
 * «Borrar», «Guardar» A: the guard of R9-868 dropped the third tap with no
 * word. Decided by Victor in the 213 («Bloquear + avisar»): while a save or
 * a delete of the note runs, the sheet lets neither delete nor save, and a
 * tap that gets through is told to wait. The agent's choices on top (S213,
 * d3): the field and the chips are held too, the label says «Guardando…» or
 * «Eliminando…», and the hold is let go when the write ends (done or failed)
 * and when the sheet closes. Left open by the orchestrator's decision:
 * «Borrar», the X, the sheet again and «Guardar» shows the save error.
 *
 * Lo REAL: the whole reader screen (`saveNote`, `deleteNote`),
 * `NoteEditorModal` and the `SyncEngine`. Lo sustituido: the SQLite layer (a
 * fake with ONE note, whose `updateNote` keeps the order of the texts and
 * whose `addNote` keeps the row), Firestore (nothing arrives, every write is
 * accepted), NetInfo, the reader's other sheets and the contexts this
 * behaviour does not read (the harness of
 * `s211-r9-843-orden-nota-lector.test.tsx`; the probe: d5's `d5-sondaNota`,
 * S211).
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
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';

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

/** The toasts of the screen (the mock hands back one object). */
const toasts = () =>
  (
    require('@context/ToastContext') as {
      useToast: () => {info: jest.Mock; error: jest.Mock; success: jest.Mock};
    }
  ).useToast();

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

describe('R9-867 (notas), R9-868, R9-876 — la hoja de la nota del lector, retenida mientras escribe', () => {
  type R = ReturnType<typeof render>;
  type Node = {props: Record<string, unknown>; parent: Node | null};

  // The fakes of the table go back to their plain selves (a test that orders
  // the writes replaces them).
  beforeEach(() => {
    mockUpdateNote.mockImplementation(async (_id: string, text: string) => {
      mockWritten.push(text);
      if (mockStored) mockStored = {...mockStored, note: text};
    });
    mockRemoveNote.mockImplementation(async () => undefined);
    const toast = toasts();
    toast.info.mockClear();
    toast.error.mockClear();
    toast.success.mockClear();
  });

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
  /** The key of the intentions REJECTS (a disk that fails, at once). */
  function rejectingDisk() {
    const realSet = disk.setItem.getMockImplementation()!;
    restoreDisk = () => disk.setItem.mockImplementation(realSet);
    disk.setItem.mockImplementation((key: unknown, ...rest: unknown[]) =>
      key === INTENTS_STORAGE_KEY
        ? Promise.reject(new Error('disco lleno'))
        : (realSet as (...a: unknown[]) => unknown)(key, ...rest),
    );
  }
  const input = (r: R) =>
    r.UNSAFE_getAllByProps({placeholder: t.notes.placeholder})[0];
  const type = async (r: R, text: string) => {
    fireEvent.changeText(input(r), text);
    await settle(5);
  };
  /** The save button's text now: «Guardar Nota», «Guardando…» or «Eliminando…». */
  const saveLabel = (r: R) =>
    r.queryByText(t.notes.saveNote) ??
    r.queryByText(t.notes.saving) ??
    r.getByText(t.notes.deleting);
  /** The touchable around a node: the one that carries its state. */
  const stateOf = (node: unknown) => {
    let n = node as Node | null;
    while (n && !n.props.accessibilityState) n = n.parent;
    return n?.props.accessibilityState as
      {disabled?: boolean; busy?: boolean} | undefined;
  };
  const pressSave = async (r: R) => {
    fireEvent.press(saveLabel(r));
    await settle();
  };
  const deleteButton = (r: R) => r.getByLabelText(t.notes.deleteNote);
  /** The trash and, when it opens, the confirm's «Eliminar». */
  const pressDelete = async (r: R) => {
    fireEvent.press(deleteButton(r));
    await settle();
    if (r.queryByText(t.notes.deleteTitle)) {
      fireEvent.press(r.getByText(t.delete));
      await settle();
    }
  };
  /** Selects verse 1 again (when the selection went) and taps «Nota». */
  const reopen = async (r: R) => {
    if (!r.queryByText(t.notes.note)) {
      fireEvent.press(
        r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
      );
      await settle(5);
    }
    fireEvent.press(r.getByText(t.notes.note));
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
  /** The table and the engine, in the order they were reached; `updateNote`
   *  throws without the row, as the real one. */
  function trackOrder() {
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
    return order;
  }

  it('R9-868 — nota guardada: durante la espera «Guardar» queda retenido («Guardando…»): se escribe una vez', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'toque1');
    await pressSave(r);
    await advance(INTENT_TIMEOUT_MS - 100);
    expect(mockWritten).toEqual([]);
    expect(noteModal(r)).toBeDefined();
    expect(saveLabel(r).props.children).toBe(t.notes.saving);
    expect(stateOf(saveLabel(r))).toEqual({disabled: true, busy: true});
    expect(stateOf(deleteButton(r))).toEqual({disabled: true});
    expect(input(r).props.editable).toBe(false);
    await pressSave(r);
    await finish();

    expect({escritas: mockWritten, nota: mockStored?.note}).toEqual({
      escritas: ['toque1'],
      nota: 'toque1',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('R9-868 — nota nueva: «Guardar» otra vez durante la espera: un solo `addNote`', async () => {
    mockStored = null;
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'nueva');
    await pressSave(r);
    await advance(INTENT_TIMEOUT_MS - 100);
    expect(mockAddNote).not.toHaveBeenCalled();
    expect(stateOf(saveLabel(r))).toEqual({disabled: true, busy: true});
    await pressSave(r);
    await finish();

    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(mockWritten).toEqual([]);
    expect(storedNote()).toBe('nueva');
    r.unmount();
  });

  // The open half of R9-868 (d1, S212): a second «Guardar» of ANOTHER text on
  // a new note gave two `addNote`. The field is held too: no other text.
  it('R9-868 — nota nueva: durante la espera no se escribe otro texto: un solo `addNote`', async () => {
    mockStored = null;
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'nueva1');
    await pressSave(r);
    await advance(1000);
    expect(input(r).props.editable).toBe(false);
    await type(r, 'nueva2');
    await pressSave(r);
    await finish();

    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(storedNote()).toBe('nueva1');
    r.unmount();
  });

  // R9-867 (notas): «Borrar» and, during its wait, a new text and «Guardar».
  // The save ran after the delete, `updateNote` found no row: the edit lost,
  // with the save error. Now the sheet holds both («Eliminando…»).
  it('R9-867 (notas) — «Borrar» y, durante la espera, otro texto y «Guardar»: retenido; queda borrada, sin error', async () => {
    mockStored = {...STORED};
    const order = trackOrder();
    const r = await openNoteSheet();
    hangTheDisk();

    await pressDelete(r);
    await advance(500);
    expect(noteModal(r)).toBeDefined();
    expect(saveLabel(r).props.children).toBe(t.notes.deleting);
    expect(stateOf(saveLabel(r))).toEqual({disabled: true, busy: true});
    expect(input(r).props.editable).toBe(false);
    await type(r, 'texto nuevo');
    await pressSave(r);
    await finish();

    expect({
      orden: order,
      fila: storedNote(),
      errores: toasts().error.mock.calls,
      exitos: toasts().success.mock.calls,
    }).toEqual({
      orden: ['remove', 'queueDelete'],
      fila: undefined,
      errores: [],
      exitos: [[t.notes.deleted]],
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  // R9-876 (rev1 of S212, its N1): «Guardar» A, «Borrar», «Guardar» A again
  // during the wait: the third tap was dropped with no word. Now the trash
  // is held while A runs: the order cannot happen.
  it('R9-876 — «Guardar» A y, durante la espera, la papelera: retenida; queda A, nada se pierde callado', async () => {
    mockStored = {...STORED};
    const order = trackOrder();
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(1000);
    expect(stateOf(deleteButton(r))).toEqual({disabled: true});
    fireEvent.press(deleteButton(r));
    await settle();
    expect(r.queryByText(t.notes.deleteTitle)).toBeNull();
    await finish();

    expect({
      orden: order,
      fila: storedNote(),
      errores: toasts().error.mock.calls,
    }).toEqual({
      orden: ['update A', 'queueWrite A'],
      fila: 'A',
      errores: [],
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  // A tap in the same frame as the first (before the sheet draws the hold)
  // reaches the screen: it is told to wait, and writes nothing.
  it('avisar — un toque que llega antes de que la hoja se retenga recibe «espera» y no escribe', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(500);
    const props = r.UNSAFE_getByType(NoteEditorModal).props as {
      onSave: () => void;
      onDelete?: () => void;
    };
    await act(async () => {
      props.onSave();
      props.onDelete?.();
    });
    await settle();
    expect(toasts().info.mock.calls).toEqual([
      [t.notes.busyWait],
      [t.notes.busyWait],
    ]);
    await finish();

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['A'],
      nota: 'A',
    });
    expect(mockRemoveNote).not.toHaveBeenCalled();
    r.unmount();
  });

  // The chip saves the draft and leaves (`NoteEditorModal`): held too, or it
  // would leave with an edit the hold refused.
  it('el chip de una cita durante la espera: retenido; no navega, queda lo guardado', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'como dice Romanos 8:28');
    await pressSave(r);
    await advance(500);
    const chip = r.getByText('Romanos 8:28');
    expect(stateOf(chip)).toEqual({disabled: true});
    fireEvent.press(chip);
    await settle();
    expect(mockRouterPush).not.toHaveBeenCalled();
    await finish();

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['como dice Romanos 8:28'],
      nota: 'como dice Romanos 8:28',
    });
    r.unmount();
  });

  // Let go when the sheet closes: the X (and «Descartar») during the wait,
  // and the sheet opened again is free; its save lands after the first, in
  // the order of the taps (R9-843).
  it('se suelta al cerrar la hoja: la X durante la espera y la hoja reabierta guarda, en orden', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(500);
    fireEvent.press(r.getByLabelText(t.close));
    await settle();
    if (r.queryByText(t.notes.discardConfirm)) {
      fireEvent.press(r.getByText(t.notes.discardConfirm));
      await settle();
    }
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    expect(noteModal(r)).toBeDefined();
    await type(r, 'B');
    expect(saveLabel(r).props.children).toBe(t.notes.saveNote);
    expect(stateOf(saveLabel(r))).toEqual({disabled: false, busy: false});
    expect(input(r).props.editable).toBe(true);
    await pressSave(r);
    await finish();

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['A', 'B'],
      nota: 'B',
    });
    r.unmount();
  });

  // Left open by the orchestrator's decision (S213): «Borrar», the X during
  // its wait, the sheet again and a new text. That save is not held: it lands
  // after the delete, with no row, and SAYS so (the save error). The order of
  // R9-867 stays reachable through the X; it is not lost with no word.
  it('abierto por decisión del orquestador: «Borrar», la X, la hoja otra vez y «Guardar»: sin fila, avisa el error (no callado)', async () => {
    mockStored = {...STORED};
    const order = trackOrder();
    const r = await openNoteSheet();
    hangTheDisk();

    await pressDelete(r);
    await advance(500);
    fireEvent.press(r.getByLabelText(t.close));
    await settle();
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    expect(noteModal(r)).toBeDefined();
    expectFree(r);
    await type(r, 'texto nuevo');
    await pressSave(r);
    await finish();

    expect({
      orden: order,
      fila: storedNote(),
      errores: toasts().error.mock.calls,
    }).toEqual({
      orden: ['remove', 'queueDelete', 'update texto nuevo SIN FILA'],
      fila: undefined,
      errores: [[t.notes.saveError]],
    });
    r.unmount();
  });

  /** The X (and «Descartar», when the draft changed). */
  const closeWithX = async (r: R) => {
    fireEvent.press(r.getByLabelText(t.close));
    await settle();
    if (r.queryByText(t.notes.discardConfirm)) {
      fireEvent.press(r.getByText(t.notes.discardConfirm));
      await settle();
    }
  };

  // rev1 of S213, H1 (its probe S2): «Guardar» A, the X, the sheet again and
  // «Guardar» B (held). A lands: it closed the sheet AND let go B's hold, so
  // the sheet opened again was free while B ran and «Borrar» got in. Now a
  // write that lands lets go only its own hold.
  it('ronda 3 (H1) — A aterriza mientras B (hoja reabierta) corre: la hoja sigue abierta, B sigue reteniendo; la papelera no entra', async () => {
    mockStored = {...STORED};
    const order = trackOrder();
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(500);
    await closeWithX(r);
    await reopen(r);
    await type(r, 'B');
    await pressSave(r);
    expect(saveLabel(r).props.children).toBe(t.notes.saving);
    await advance(2600);
    // A is back: the sheet B runs in stays open (R9-901, S215: it closed
    // it), and B still holds it.
    expect(noteModal(r)).toBeDefined();
    expect(saveLabel(r).props.children).toBe(t.notes.saving);
    expect(stateOf(deleteButton(r))).toEqual({disabled: true});
    expect(input(r).props.editable).toBe(false);
    await pressDelete(r);
    await finish();

    expect({
      orden: order,
      fila: storedNote(),
      errores: toasts().error.mock.calls,
    }).toEqual({
      orden: ['update A', 'queueWrite A', 'update B', 'queueWrite B'],
      fila: 'B',
      errores: [],
    });
    expect(mockRemoveNote).not.toHaveBeenCalled();
    r.unmount();
  });

  // rev1 of S213, H3 (its probe S1): the hold is a token. A FAILS after its
  // wait while B (the sheet opened again) runs: A lets go only its own hold,
  // B still holds the sheet.
  it('ronda 3 (H3) — A falla tras la espera mientras B (hoja reabierta) corre: B sigue reteniendo', async () => {
    mockStored = {...STORED};
    mockUpdateNote.mockImplementation(async (_id: string, text: string) => {
      if (text === 'A') throw new Error('disco A');
      mockWritten.push(text);
      if (mockStored) mockStored = {...mockStored, note: text};
    });
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    await pressSave(r);
    await advance(500);
    await closeWithX(r);
    await reopen(r);
    await type(r, 'B');
    await pressSave(r);
    expect(saveLabel(r).props.children).toBe(t.notes.saving);
    await advance(2600);
    expect(toasts().error.mock.calls).toEqual([[t.notes.saveError]]);
    expect(mockWritten).toEqual([]);
    expect(noteModal(r)).toBeDefined();
    expect(saveLabel(r).props.children).toBe(t.notes.saving);
    expect(stateOf(saveLabel(r))).toEqual({disabled: true, busy: true});
    await finish();

    expect(mockWritten).toEqual(['B']);
    r.unmount();
  });

  // rev1 of S213, H4 (its probe S6): two taps in the same frame, before the
  // sheet draws the hold. The ref answers them, not the state (still the
  // last render's): one writes, the other is told to wait.
  it('ronda 3 (H4) — dos «Guardar» en el mismo cuadro: uno escribe, el otro recibe «espera»', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();
    hangTheDisk();

    await type(r, 'A');
    const props = r.UNSAFE_getByType(NoteEditorModal).props as {
      onSave: () => void;
    };
    await act(async () => {
      props.onSave();
      props.onSave();
    });
    await settle();
    expect(toasts().info.mock.calls).toEqual([[t.notes.busyWait]]);
    await finish();

    expect(mockWritten).toEqual(['A']);
    r.unmount();
  });

  it('control: con el disco sano, dos guardados seguidos (la hoja reabierta): se escriben los dos', async () => {
    mockStored = {...STORED};
    const r = await openNoteSheet();

    await type(r, 'uno');
    await pressSave(r);
    expect(mockWritten).toEqual(['uno']);
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    await type(r, 'dos');
    await pressSave(r);

    expect({escritas: mockWritten, nota: mockStored?.note}).toEqual({
      escritas: ['uno', 'dos'],
      nota: 'dos',
    });
    r.unmount();
  });

  // Let go when a save ends, also when it FAILS (rev1 of S212, its N2 and
  // N3): the sheet stays open with the error, free, and «Guardar» again with
  // the same text writes it.
  /** The sheet is free: «Guardar Nota» enabled, the trash and the field too. */
  const expectFree = (r: R) => {
    expect(saveLabel(r).props.children).toBe(t.notes.saveNote);
    expect(stateOf(saveLabel(r))).toEqual({disabled: false, busy: false});
    expect(stateOf(deleteButton(r))).toEqual({disabled: false});
    expect(input(r).props.editable).toBe(true);
  };

  it('se suelta con el error: un guardado que FALLA (`updateNote` rechaza) y otra vez el mismo texto: se escribe', async () => {
    mockStored = {...STORED};
    mockUpdateNote.mockImplementationOnce(async () => {
      throw new Error('disco');
    });
    const r = await openNoteSheet();

    await type(r, 'reintento');
    await pressSave(r);
    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect(mockWritten).toEqual([]);
    expect(toasts().error).toHaveBeenCalledTimes(1);
    expect(noteModal(r)).toBeDefined();
    expectFree(r);
    await pressSave(r);

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['reintento'],
      nota: 'reintento',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('se suelta con el error: un guardado que FALLA (`getNoteForVerse` rechaza) y otra vez el mismo texto: se escribe', async () => {
    mockStored = {...STORED};
    const db = require('../src/lib/database').default as {
      getNoteForVerse: jest.Mock;
    };
    const r = await openNoteSheet();
    db.getNoteForVerse.mockImplementationOnce(async () => {
      throw new Error('lectura');
    });

    await type(r, 'reintento');
    await pressSave(r);
    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(toasts().error).toHaveBeenCalledTimes(1);
    expect(noteModal(r)).toBeDefined();
    expectFree(r);
    await pressSave(r);

    expect({escritas: mockWritten, nota: storedNote()}).toEqual({
      escritas: ['reintento'],
      nota: 'reintento',
    });
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('se suelta con el error: un borrado que FALLA (`removeNote` rechaza): la hoja libre, y borrar otra vez borra', async () => {
    mockStored = {...STORED};
    mockRemoveNote.mockImplementationOnce(async () => {
      throw new Error('disco');
    });
    const r = await openNoteSheet();

    await pressDelete(r);
    expect(toasts().error.mock.calls).toEqual([[t.notes.deleteError]]);
    expect(noteModal(r)).toBeDefined();
    expectFree(r);
    await pressDelete(r);

    expect(mockRemoveNote).toHaveBeenCalledTimes(2);
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  // The disk of the intentions that REJECTS: `intend` never throws (the
  // write goes on without its intention); the save and the delete land, and
  // the sheet is let go.
  it('el disco que rechaza: el guardado aterriza y la hoja reabierta queda libre; el borrado también', async () => {
    mockStored = {...STORED};
    rejectingDisk();
    const r = await openNoteSheet();

    await type(r, 'A');
    await pressSave(r);
    expect(mockWritten).toEqual(['A']);
    expect(noteModal(r)).toBeUndefined();
    await reopen(r);
    expectFree(r);
    await pressDelete(r);

    expect(mockRemoveNote).toHaveBeenCalledTimes(1);
    expect(toasts().error).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });
});
