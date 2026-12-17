/**
 * The reader's note sheet (`NoteEditorModal` opened from the selection bar).
 *
 * R9-57 — there was no way to delete a note from the reader (emptying the
 * field disables SAVE, and `saveNote` returns on a blank draft), and the X or
 * the Android back dropped the draft without asking: it lives only in the
 * reader's state. S138 measured that the back reaches the sheet's Modal
 * (`onRequestClose`), not the reader's `useBackHandlerStep`.
 *
 * Lo REAL: the whole reader screen, `NoteEditorModal` and its `ConfirmDialog`s.
 * Lo sustituido: the SQLite layer (a fake whose `getNoteForVerse` /
 * `removeNote` are spies), the sync engine (a spy), the reader's other sheets,
 * and the contexts this behaviour does not read.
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
var mockQueueDelete: jest.Mock;
// eslint-disable-next-line no-var
var mockQueueWrite: jest.Mock;
// eslint-disable-next-line no-var
var mockUpdateNote: jest.Mock;
// eslint-disable-next-line no-var
var mockRouterPush: jest.Mock;
// eslint-disable-next-line no-var
var mockIntend: jest.Mock;
// eslint-disable-next-line no-var
var mockParams: {book: string; chapter: string; verse?: string} = {
  book: 'Juan',
  chapter: '3',
};

jest.mock('../src/lib/database', () => {
  mockRemoveNote = jest.fn(async () => undefined);
  mockUpdateNote = jest.fn(async () => undefined);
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
jest.mock('../src/lib/sync', () => {
  mockQueueDelete = jest.fn();
  mockQueueWrite = jest.fn();
  mockIntend = jest.fn(async () => undefined);
  const engine = {
    queueWrite: (...a: unknown[]) => mockQueueWrite(...a),
    queueDelete: (...a: unknown[]) => mockQueueDelete(...a),
    // The engine's own `intend` is this mock (the R9-205 rows read its
    // calls and swap its implementation); the beforeEach below resets it.
    intend: mockIntend,
  };
  return {getSyncEngine: () => engine};
});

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

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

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

/** The Android back on the note sheet: its Modal's onRequestClose. */
async function androidBack(r: ReturnType<typeof render>) {
  const modal = noteModal(r);
  expect(modal).toBeDefined();
  await act(async () => {
    modal?.props.onRequestClose();
  });
  await settle(5);
}

beforeEach(() => {
  mockStored = null;
  mockRemoveNote.mockClear();
  mockQueueDelete.mockClear();
  mockQueueWrite.mockClear();
  mockUpdateNote.mockClear();
  mockRouterPush.mockClear();
  // D23 — every test starts with an `intend` that answers at once and has
  // no calls: a row that holds it on a promise of its own (R9-205, «an edit
  // waits for its intention») no longer hands that promise to the next one.
  mockIntend.mockReset();
  mockIntend.mockImplementation(async () => undefined);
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

describe('R9-57 — deleting a note from the reader', () => {
  it('a stored note shows a delete action; confirming removes it and queues the tombstone', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    expect(r.getByDisplayValue('nota guardada')).toBeTruthy();

    fireEvent.press(r.getByLabelText(t.notes.deleteNote));
    await settle(5);
    // It asks first: nothing removed yet.
    expect(r.getByText(t.notes.deleteMessage)).toBeTruthy();
    expect(mockRemoveNote).not.toHaveBeenCalled();

    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(mockRemoveNote).toHaveBeenCalledWith('n1');
    expect(mockQueueDelete).toHaveBeenCalledWith(
      'notes',
      'n1',
      expect.objectContaining({book: 'John', chapter: 3, verse: 1}),
    );
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('a new note (nothing stored) has no delete action', async () => {
    const r = await openNoteSheet();
    expect(noteModal(r)).toBeDefined();
    expect(r.queryByLabelText(t.notes.deleteNote)).toBeNull();
    r.unmount();
  });
});

describe('R9-57 — the back and the X do not drop an edited draft', () => {
  it('back with an edited draft asks; «Seguir editando» keeps the draft, «Descartar» closes', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByDisplayValue('nota guardada'),
      'nota guardada y más',
    );
    await settle(5);

    await androidBack(r);
    expect(r.getByText(t.notes.discardTitle)).toBeTruthy();
    expect(noteModal(r)).toBeDefined();

    fireEvent.press(r.getByText(t.notes.keepEditing));
    await settle(5);
    expect(r.queryByText(t.notes.discardTitle)).toBeNull();
    expect(r.getByDisplayValue('nota guardada y más')).toBeTruthy();

    await androidBack(r);
    fireEvent.press(r.getByText(t.notes.discardConfirm));
    await settle(5);
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('the X with an edited draft asks too', async () => {
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.placeholder),
      'algo nuevo',
    );
    await settle(5);
    fireEvent.press(r.getByLabelText(t.close));
    await settle(5);
    expect(r.getByText(t.notes.discardTitle)).toBeTruthy();
    expect(noteModal(r)).toBeDefined();
    r.unmount();
  });

  it('back with nothing changed closes at once', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    await androidBack(r);
    expect(r.queryByText(t.notes.discardTitle)).toBeNull();
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });
});

describe('R9-564 — the reference chip saves only a changed draft', () => {
  const WITH_REF = {...STORED, note: 'ver Romanos 8:1'};

  it('an unchanged note: the chip jumps and closes without writing (no update, no sync write)', async () => {
    mockStored = WITH_REF;
    const r = await openNoteSheet();
    const chips = r.UNSAFE_getAllByProps({
      accessibilityHint: t.notes.goToVerse,
    });
    fireEvent.press(chips[0]);
    await settle();

    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeUndefined();
    expect(mockRouterPush).toHaveBeenCalledWith('/verse/Romans/8?verse=1');
    r.unmount();
  });

  it('an edited note: the chip still saves it and jumps without asking (decision of the 191)', async () => {
    mockStored = WITH_REF;
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByDisplayValue('ver Romanos 8:1'),
      'ver Romanos 8:1 y más',
    );
    await settle(5);
    const chips = r.UNSAFE_getAllByProps({
      accessibilityHint: t.notes.goToVerse,
    });
    fireEvent.press(chips[0]);
    await settle();

    expect(mockUpdateNote).toHaveBeenCalledWith('n1', 'ver Romanos 8:1 y más');
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    expect(r.queryByText(t.notes.discardTitle)).toBeNull();
    expect(mockRouterPush).toHaveBeenCalledWith('/verse/Romans/8?verse=1');
    r.unmount();
  });
});

describe('R9-672 — GUARDAR saves only a changed draft (the same «changed» as the chip)', () => {
  const addNote = () =>
    jest.requireMock('../src/lib/database').bibleDB.addNote as jest.Mock;
  const pressSave = async (r: ReturnType<typeof render>) => {
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
  };

  beforeEach(() => addNote().mockClear());

  it('an unchanged note: GUARDAR closes without writing (no update, no sync write)', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    await pressSave(r);

    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('only spaces added at the end: unchanged, it closes without writing', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByDisplayValue('nota guardada'),
      'nota guardada  ',
    );
    await settle(5);
    await pressSave(r);

    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('control — an edited note: GUARDAR saves it (one update, one sync write) and closes', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByDisplayValue('nota guardada'),
      'nota guardada y más',
    );
    await settle(5);
    await pressSave(r);

    expect(mockUpdateNote).toHaveBeenCalledWith('n1', 'nota guardada y más');
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('control — a new note: empty, GUARDAR is disabled and writes nothing; typed, it adds one', async () => {
    const r = await openNoteSheet();
    await pressSave(r);
    expect(addNote()).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeDefined();

    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.placeholder),
      'una nota nueva',
    );
    await settle(5);
    await pressSave(r);
    expect(addNote()).toHaveBeenCalledTimes(1);
    expect(addNote()).toHaveBeenCalledWith(
      expect.objectContaining({note: 'una nota nueva'}),
    );
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });
});

describe('R9-565 — a link to another book with the sheet open', () => {
  it('the header keeps the book of the note, not the book of the new route', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    expect(r.getByText('Juan 3:1')).toBeTruthy();

    // eternalbible://verse/Psalms/23?verse=1 arrives (a notification, a link).
    mockParams = {book: 'Salmos', chapter: '23', verse: '1'};
    r.rerender(<ChapterReader />);
    await settle();

    // Still the sheet of the note on Juan 3:1 (SAVE writes there)...
    expect(noteModal(r)).toBeDefined();
    expect(r.getByDisplayValue('nota guardada')).toBeTruthy();
    // ...so its header says so: not «Salmos 3:1».
    expect(r.queryByText('Salmos 3:1')).toBeNull();
    expect(r.getByText('Juan 3:1')).toBeTruthy();
    r.unmount();
  });
});

/**
 * R9-205 — the reader asks the sync engine for its intention BEFORE each
 * write of a note, and waits for it (see `SyncEngine.intend`). The add and
 * the edit against the real SQLite are in `notesTabGapReferenceR9712`.
 */
describe('R9-205 — the intention before the reader writes a note', () => {
  const intend = () =>
    (
      jest.requireMock('../src/lib/sync') as {
        getSyncEngine: () => {intend: jest.Mock};
      }
    ).getSyncEngine().intend;
  it('deleting from the sheet: asked with the id and the delete, before the row is removed', async () => {
    mockStored = STORED;
    const r = await openNoteSheet();
    fireEvent.press(r.getByLabelText(t.notes.deleteNote));
    await settle(5);
    expect(intend()).not.toHaveBeenCalled();
    fireEvent.press(r.getByText(t.delete));
    await settle();

    expect(intend().mock.calls).toEqual([['notes', 'n1', true]]);
    expect(intend().mock.invocationCallOrder[0]).toBeLessThan(
      mockRemoveNote.mock.invocationCallOrder[0],
    );
    r.unmount();
  });

  it('an edit waits for its intention: nothing is written until it is back', async () => {
    let back: () => void = () => undefined;
    intend().mockImplementation(
      () =>
        new Promise<void>(resolve => {
          back = resolve;
        }),
    );
    mockStored = STORED;
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByDisplayValue('nota guardada'),
      'nota guardada y más',
    );
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
    expect(intend().mock.calls).toEqual([['notes', 'n1']]);
    expect(mockUpdateNote).not.toHaveBeenCalled();

    await act(async () => {
      back();
    });
    await settle();
    expect(mockUpdateNote).toHaveBeenCalledWith('n1', 'nota guardada y más');
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    r.unmount();
  });
});

describe('R9-945 — the note cap of the Firestore rules, in the reader', () => {
  const {NOTE_MAX_CHARS, capNotice} = jest.requireActual(
    '../src/lib/limits/syncedFieldCaps',
  ) as typeof import('../src/lib/limits/syncedFieldCaps');
  const toast = () =>
    jest.requireMock('../src/context/ToastContext').useToast() as {
      error: jest.Mock;
      success: jest.Mock;
    };
  const addNote = () =>
    jest.requireMock('../src/lib/database').bibleDB.addNote as jest.Mock;
  const sheetProps = (r: ReturnType<typeof render>) => {
    const {
      NoteEditorModal,
    } = require('../src/components/reading/NoteEditorModal');
    return r.UNSAFE_getByType(NoteEditorModal).props as {
      onSave: () => Promise<void> | void;
    };
  };

  beforeEach(() => {
    addNote().mockClear();
    toast().error.mockClear();
    toast().success.mockClear();
  });

  it('a new note over the cap: «Guardar» is held, and saveNote itself refuses with the notice', async () => {
    const r = await openNoteSheet();
    const big = 'a'.repeat(NOTE_MAX_CHARS + 1);
    fireEvent.changeText(r.getByPlaceholderText(t.notes.placeholder), big);
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
    expect(addNote()).not.toHaveBeenCalled();

    // Any other way into `saveNote` (the sheet's onSave) meets the same cap.
    await act(async () => {
      await sheetProps(r).onSave();
    });
    await settle();
    expect(addNote()).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(toast().error).toHaveBeenCalledWith(
      capNotice(
        t.notes.tooLong,
        {count: NOTE_MAX_CHARS + 1, max: NOTE_MAX_CHARS},
        'es',
      ),
    );
    // The sheet stays, with the draft.
    expect(noteModal(r)).toBeDefined();
    expect(r.queryByDisplayValue(big)).not.toBeNull();
    r.unmount();
  });

  it('a stored note already over the cap opens whole, and shortened (still over) it is saved', async () => {
    const long = 'n'.repeat(NOTE_MAX_CHARS + 500);
    mockStored = {...STORED, note: long};
    const r = await openNoteSheet();
    const input = r.getByDisplayValue(long);
    expect(input.props.value.length).toBe(NOTE_MAX_CHARS + 500);

    const shorter = long.slice(0, -100);
    fireEvent.changeText(input, shorter);
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
    // Lengths, not the texts: a failure would print 200 000 characters.
    expect(
      mockUpdateNote.mock.calls.map(([id, text]) => [id, String(text).length]),
    ).toEqual([['n1', shorter.length]]);
    expect(mockUpdateNote.mock.calls[0][1] === shorter).toBe(true);
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    expect(
      toast().error.mock.calls.map(c => String(c[0]).slice(0, 80)),
    ).toEqual([]);
    r.unmount();
  });

  // S232 (the principal): the refusal returns from inside saveNote's `try`;
  // its `finally` must release the sheet's hold, or «Guardar» stays dead in
  // exactly the case R9-945 creates.
  it('after the refusal, a note within the cap is saved from the same sheet', async () => {
    const r = await openNoteSheet();
    const big = 'a'.repeat(NOTE_MAX_CHARS + 1);
    const input = r.getByPlaceholderText(t.notes.placeholder);
    fireEvent.changeText(input, big);
    await settle(5);
    await act(async () => {
      await sheetProps(r).onSave();
    });
    await settle();
    expect(toast().error).toHaveBeenCalledTimes(1);
    expect(addNote()).not.toHaveBeenCalled();

    fireEvent.changeText(r.getByDisplayValue(big), 'corta');
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
    expect(addNote()).toHaveBeenCalledTimes(1);
    expect(toast().error).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  // S233 (Duet D9-4) — what saveNote writes is the TRIMMED draft, so that
  // is what it judges and what its notice counts. Spaces at the end do not
  // make a note at the cap refused, nor add to the number the notice says.
  it('a new note exactly at the cap plus spaces at the end is saved (the spaces do not count)', async () => {
    const r = await openNoteSheet();
    const atCap = 'a'.repeat(NOTE_MAX_CHARS);
    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.placeholder),
      atCap + '   ',
    );
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();
    expect(
      toast().error.mock.calls.map(c => String(c[0]).slice(0, 80)),
    ).toEqual([]);
    expect(addNote()).toHaveBeenCalledTimes(1);
    expect((addNote().mock.calls[0][0] as {note: string}).note === atCap).toBe(
      true,
    );
    r.unmount();
  });

  it('the refusal counts the trimmed draft: spaces at the end are not in the number', async () => {
    const r = await openNoteSheet();
    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.placeholder),
      'a'.repeat(NOTE_MAX_CHARS + 1) + '   ',
    );
    await settle(5);
    await act(async () => {
      await sheetProps(r).onSave();
    });
    await settle();
    expect(addNote()).not.toHaveBeenCalled();
    expect(toast().error.mock.calls).toEqual([
      [
        capNotice(
          t.notes.tooLong,
          {count: NOTE_MAX_CHARS + 1, max: NOTE_MAX_CHARS},
          'es',
        ),
      ],
    ]);
    r.unmount();
  });

  // S233 (Duet D9-6) — the chip saves first and jumps. When saveNote
  // refuses (here: the row was shortened by a pull while the sheet was
  // open, so the draft the sheet let through is longer than the row now),
  // the chip must not jump: the sheet stays, with the draft and the notice.
  // It used to close the sheet and navigate at once, and the draft was left
  // only in the reader's state, overwritten by the next note opened.
  it('a chip whose save is refused does not jump: the sheet stays with the draft', async () => {
    const long = 'n'.repeat(NOTE_MAX_CHARS + 500);
    mockStored = {...STORED, note: long};
    const r = await openNoteSheet();
    mockRouterPush.mockClear();
    mockStored = {...STORED, note: 'n'.repeat(NOTE_MAX_CHARS + 100)};
    const draft = 'n'.repeat(NOTE_MAX_CHARS + 200) + ' ver Romanos 8:1';
    fireEvent.changeText(r.getByDisplayValue(long), draft);
    await settle(5);
    const chips = r.UNSAFE_getAllByProps({
      accessibilityHint: t.notes.goToVerse,
    });
    fireEvent.press(chips[0]);
    await settle();
    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(toast().error).toHaveBeenCalledWith(
      capNotice(
        t.notes.tooLong,
        {count: draft.length, max: NOTE_MAX_CHARS},
        'es',
      ),
    );
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(noteModal(r)).toBeDefined();
    expect(r.queryByDisplayValue(draft)).not.toBeNull();
    r.unmount();
  });

  it('control: a chip whose save lands still jumps (the sheet closes)', async () => {
    const long = 'n'.repeat(NOTE_MAX_CHARS + 500);
    mockStored = {...STORED, note: long};
    const r = await openNoteSheet();
    mockRouterPush.mockClear();
    const draft = 'n'.repeat(NOTE_MAX_CHARS + 200) + ' ver Romanos 8:1';
    fireEvent.changeText(r.getByDisplayValue(long), draft);
    await settle(5);
    const chips = r.UNSAFE_getAllByProps({
      accessibilityHint: t.notes.goToVerse,
    });
    fireEvent.press(chips[0]);
    await settle();
    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenCalledWith('/verse/Romans/8?verse=1');
    expect(noteModal(r)).toBeUndefined();
    r.unmount();
  });

  it('a stored note already over the cap cannot grow: saveNote refuses it', async () => {
    const long = 'n'.repeat(NOTE_MAX_CHARS + 500);
    mockStored = {...STORED, note: long};
    const r = await openNoteSheet();
    fireEvent.changeText(r.getByDisplayValue(long), long + ' y más');
    await settle(5);
    await act(async () => {
      await sheetProps(r).onSave();
    });
    await settle();
    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(toast().error).toHaveBeenCalledTimes(1);
    r.unmount();
  });
});
