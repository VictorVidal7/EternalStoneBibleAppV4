/**
 * R9-545 — the conflict card says WHICH verse the conflict is about, and its
 * values as the user knows them.
 *
 * It used to paint `item.docId` («Romans:8:28», «vnote:John:3:16», «fav_<ms>»)
 * and the raw values: a highlight color as its hex, a category as its English
 * key, an empty collection list as «[]». Book, chapter and verse travel in the
 * record; the color names (`t.verse.highlightColorNames`) and the category
 * labels (`t.highlights.categories`) already existed.
 *
 * The highlight and note records come from the real payload builders (what
 * `getLocal` returns and what is pushed); the favorite record has the shape
 * of `favoriteToRemote` (not exported).
 */
import {act, render} from '@testing-library/react-native';
import ConflictsScreen from '../app/(tabs)/conflicts';
import type {ConflictRecord} from '../src/lib/sync/types';
import {buildHighlightRemotePayload} from '../src/lib/sync/adapters/highlights';
import {
  buildNoteRemotePayload,
  quoteSignature,
} from '../src/lib/sync/adapters/notes';
import {HighlightCategory, HighlightColor} from '../src/lib/highlights';

// ONE router object, like the real useRouter() (R9-159): a fresh one per
// render would hide a useCallback that is missing a dependency.
const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, [cb]),
  };
});

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

jest.mock('@lib/a11y/focusTrap', () => ({
  focusTrapProps: () => ({}),
}));

const mockToast = {success: jest.fn(), error: jest.fn()};
jest.mock('@context/ToastContext', () => ({
  useToast: () => mockToast,
}));

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000000',
      surface: '#111111',
      border: '#222222',
      primary: '#6366f1',
      text: '#ffffff',
      textSecondary: '#cccccc',
      textTertiary: '#999999',
      warning: '#f59e0b',
      error: '#ef4444',
      overlay: '#00000080',
    },
    gradient: undefined,
  }),
}));

let mockLanguage: 'es' | 'en' = 'es';
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: mockLanguage,
    t: require('../src/i18n/translations').translations[mockLanguage],
  }),
}));

let mockConflicts: ConflictRecord[] = [];
let mockSyncCtx: unknown;
jest.mock('@context/SyncEngineContext', () => ({
  useSyncEngineOptional: () => mockSyncCtx,
  useConflicts: () => mockConflicts,
}));

const T = 1_700_000_000_000;

type Rec = ConflictRecord['localVersion'];

function highlight(color: string, category: HighlightCategory): Rec {
  return {
    ...buildHighlightRemotePayload({
      id: 'Romans:8:28',
      verseId: 'Romans:8:28',
      bookId: 'Romans',
      chapter: 8,
      verse: 28,
      color: color as HighlightColor,
      category,
      createdAt: T,
      updatedAt: T,
    }),
  };
}

function note(text: string): Rec {
  return {
    ...buildNoteRemotePayload({
      id: 'vnote:John:3:16',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera amó Dios al mundo…',
      note: text,
      createdAt: new Date(T).toISOString(),
      updatedAt: new Date(T).toISOString(),
      version: 'rvr1960',
      verseEnd: 17,
    }),
  };
}

function favorite(category: string, tags: string[]) {
  return {
    id: 'fav_1700000000000_abc',
    verseId: 'Psalms:23:1',
    book: 'Psalms',
    chapter: 23,
    verse: 1,
    text: 'Jehová es mi pastor; nada me faltará.',
    category,
    rating: 5,
    tags,
    note: null,
    createdAt: T,
    updatedAt: T,
  };
}

const HIGHLIGHT: ConflictRecord = {
  id: 'highlights__Romans:8:28',
  collection: 'highlights',
  docId: 'Romans:8:28',
  localVersion: highlight(HighlightColor.YELLOW, HighlightCategory.PROMISE),
  remoteVersion: highlight(HighlightColor.BLUE, HighlightCategory.PRAYER),
  differingFields: ['color', 'category'],
  detectedAt: T,
};

const NOTE: ConflictRecord = {
  id: 'notes__vnote:John:3:16',
  collection: 'notes',
  docId: 'vnote:John:3:16',
  localVersion: note('mi nota'),
  remoteVersion: note('la nota del otro'),
  differingFields: ['note'],
  detectedAt: T,
};

const FAVORITE: ConflictRecord = {
  id: 'favorites__fav_1700000000000_abc',
  collection: 'favorites',
  docId: 'fav_1700000000000_abc',
  localVersion: favorite('worship', []),
  remoteVersion: favorite('promise', ['Paz']),
  differingFields: ['category', 'tags'],
  detectedAt: T,
};

/** A color outside the palette: named by its hex (R9-566's decision). */
const OFF_PALETTE: ConflictRecord = {
  ...HIGHLIGHT,
  id: 'highlights__Romans:8:29',
  docId: 'Romans:8:29',
  localVersion: {...highlight('#123456', HighlightCategory.STUDY), verse: 29},
  remoteVersion: {
    ...highlight(HighlightColor.GREEN, HighlightCategory.STUDY),
    verse: 29,
  },
  differingFields: ['color'],
};

beforeEach(() => {
  mockConflicts = [HIGHLIGHT, NOTE, FAVORITE, OFF_PALETTE];
  mockSyncCtx = undefined;
});

function present(screen: ReturnType<typeof render>, texts: string[]) {
  return Object.fromEntries(
    texts.map(s => [s, screen.queryAllByText(s).length > 0]),
  );
}

describe('R9-545 — la tarjeta del conflicto dice de qué versículo es', () => {
  it('en español: la cita con el libro en español, los colores y las categorías por su nombre', () => {
    mockLanguage = 'es';
    const screen = render(<ConflictsScreen />);
    expect(
      present(screen, [
        // La cita, no el id.
        'Romanos 8:28',
        'Juan 3:16-17',
        'Salmos 23:1',
        'Romanos 8:29',
        'Romans:8:28',
        'vnote:John:3:16',
        'fav_1700000000000_abc',
        // El color por su nombre; uno fuera de la paleta, por su hex.
        'amarillo',
        'azul',
        '#FFF59D',
        '#90CAF9',
        '#123456',
        'verde',
        // Las categorías por su rótulo.
        'Promesa',
        'Oración',
        'Adoración',
        'promise',
        'prayer',
        'worship',
        // Sin colecciones: «—», no «[]».
        '[]',
      ]),
    ).toEqual({
      'Romanos 8:28': true,
      'Juan 3:16-17': true,
      'Salmos 23:1': true,
      'Romanos 8:29': true,
      'Romans:8:28': false,
      'vnote:John:3:16': false,
      fav_1700000000000_abc: false,
      amarillo: true,
      azul: true,
      '#FFF59D': false,
      '#90CAF9': false,
      '#123456': true,
      verde: true,
      Promesa: true,
      Oración: true,
      Adoración: true,
      promise: false,
      prayer: false,
      worship: false,
      '[]': false,
    });
  });

  it('en inglés: el libro en inglés y los rótulos en inglés', () => {
    mockLanguage = 'en';
    const screen = render(<ConflictsScreen />);
    expect(
      present(screen, [
        'Romans 8:28',
        'John 3:16-17',
        'Psalms 23:1',
        'Romans:8:28',
        'yellow',
        'blue',
        '#FFF59D',
        'Promise',
        'Prayer',
        'Worship',
        'worship',
      ]),
    ).toEqual({
      'Romans 8:28': true,
      'John 3:16-17': true,
      'Psalms 23:1': true,
      'Romans:8:28': false,
      yellow: true,
      blue: true,
      '#FFF59D': false,
      Promise: true,
      Prayer: true,
      Worship: true,
      worship: false,
    });
  });
});

/**
 * The local copy was deleted while the conflict waited (the Notes trash), so
 * the card takes the reference from the remote copy as it arrived. A client
 * from before S193 that rewrote the verse's note with ANOTHER quote, under
 * `{merge: true}`, leaves the old `version`, `verseEnd` and `quoteSig` beside
 * the new `text` (`notes.ts`, `quoteSignature`). The adapter ignores such a
 * `verseEnd` (`remoteQuote`: only a version and a signature of THIS text vouch
 * for it); the card must too, or it says «Juan 3:16-18» over a one-verse quote.
 */
describe('R9-545 — la cita de la tarjeta no confía en un verseEnd que no es de su texto', () => {
  const V16 =
    'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
  const ONE = `16. ${V16}`;
  const THREE = `${ONE}\n17. Porque no envió Dios a su Hijo al mundo…\n18. El que en él cree, no es condenado…`;

  function noteRec(text: string, verseEnd: number | null, note: string): Rec {
    return {
      ...buildNoteRemotePayload({
        id: 'vnote:John:3:16',
        book: 'John',
        chapter: 3,
        verse: 16,
        text,
        note,
        createdAt: new Date(T).toISOString(),
        updatedAt: new Date(T).toISOString(),
        version: 'rvr1960',
        verseEnd,
      }),
    };
  }

  // The note of three verses, signed: the detection snapshot.
  const LOCAL3 = noteRec(THREE, 18, 'mía');
  // A client from before the trio rewrote the doc with a quote of ONE verse:
  // the merge left the three-verse trio beside it.
  const REMOTE_STALE: Rec = {
    ...LOCAL3,
    text: ONE,
    note: 'suya',
    updatedAt: T + 1000,
  };

  function conflict(remote: Rec): ConflictRecord {
    return {
      id: 'notes__vnote:John:3:16',
      collection: 'notes',
      docId: 'vnote:John:3:16',
      localVersion: LOCAL3,
      remoteVersion: remote,
      differingFields: ['note', 'text'],
      detectedAt: T,
    };
  }

  async function refsOnCard(remote: Rec, localNow: Rec | null) {
    mockLanguage = 'es';
    mockSyncCtx = {engine: {readCurrentLocal: jest.fn(async () => localNow)}};
    mockConflicts = [conflict(remote)];
    const screen = render(<ConflictsScreen />);
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    return present(screen, ['Juan 3:16', 'Juan 3:16-18', 'vnote:John:3:16']);
  }

  it('el caso de la sonda: local borrada, remota con un verseEnd cuya firma no es de su texto → «Juan 3:16»', async () => {
    expect((REMOTE_STALE as Record<string, unknown>).quoteSig).toBe(
      quoteSignature(THREE),
    );
    expect(await refsOnCard(REMOTE_STALE, null)).toEqual({
      'Juan 3:16': true,
      'Juan 3:16-18': false,
      'vnote:John:3:16': false,
    });
  });

  it('control: local borrada, remota con verseEnd y la firma de SU texto → «Juan 3:16-18»', async () => {
    const signed = {...noteRec(THREE, 18, 'suya'), updatedAt: T + 1000};
    expect(await refsOnCard(signed, null)).toEqual({
      'Juan 3:16': false,
      'Juan 3:16-18': true,
      'vnote:John:3:16': false,
    });
  });

  it('remota sin firma (datos de antes de la firma): el verseEnd no consta → «Juan 3:16», como remoteQuote', async () => {
    const unsigned: Record<string, unknown> = {
      ...noteRec(THREE, 18, 'suya'),
      updatedAt: T + 1000,
    };
    delete unsigned.quoteSig;
    expect(unsigned).toMatchObject({version: 'rvr1960', verseEnd: 18});
    expect(await refsOnCard(unsigned as Rec, null)).toEqual({
      'Juan 3:16': true,
      'Juan 3:16-18': false,
      'vnote:John:3:16': false,
    });
  });

  it('la copia local pasa por el mismo criterio: un verseEnd ajeno a su texto tampoco cuenta', async () => {
    // Unreachable through `getLocal` (it signs the row's own text, and a row
    // keeps a range only for the quote it was written with): pinned so the
    // two columns can never disagree on what vouches for a range.
    const localStale: Rec = {...LOCAL3, text: ONE};
    expect(await refsOnCard(noteRec(ONE, null, 'suya'), localStale)).toEqual({
      'Juan 3:16': true,
      'Juan 3:16-18': false,
      'vnote:John:3:16': false,
    });
  });
});

/**
 * R9-727 — a note on 16 and 18 (a selection with a gap) keeps `verseEnd`
 * null (R9-56), and its «18» lives only in the quote's prefixes: the Notes
 * tab says «Juan 3:16,18» (R9-712, `quotedVerseNumbers`). The conflict card
 * read `verseEnd` alone and said «Juan 3:16»: the same note, another verse.
 */
describe('R9-727 — la cita de la tarjeta lee los versículos de la cita, como Notas', () => {
  const V16 = 'Porque de tal manera amó Dios al mundo…';
  const V18 = 'El que en él cree, no es condenado…';

  function noteRec(text: string, verseEnd: number | null, note: string): Rec {
    return {
      ...buildNoteRemotePayload({
        id: 'vnote:John:3:16',
        book: 'John',
        chapter: 3,
        verse: 16,
        text,
        note,
        createdAt: new Date(T).toISOString(),
        updatedAt: new Date(T).toISOString(),
        version: 'rvr1960',
        verseEnd,
      }),
    };
  }

  function conflict(local: Rec, remote: Rec): ConflictRecord {
    return {
      id: 'notes__vnote:John:3:16',
      collection: 'notes',
      docId: 'vnote:John:3:16',
      localVersion: local,
      remoteVersion: remote,
      differingFields: ['note'],
      detectedAt: T,
    };
  }

  const refs = ['Juan 3:16', 'Juan 3:16,18', 'Juan 3:16-18', 'John 3:16,18'];

  it('una nota con hueco (16 y 18, sin verseEnd) → «Juan 3:16,18», en los dos idiomas', () => {
    const GAP = `16. ${V16}\n18. ${V18}`;
    mockConflicts = [
      conflict(noteRec(GAP, null, 'mía'), noteRec(GAP, null, 'suya')),
    ];
    mockLanguage = 'es';
    const es = present(render(<ConflictsScreen />), refs);
    mockLanguage = 'en';
    const en = present(render(<ConflictsScreen />), refs);
    expect({es, en}).toEqual({
      es: {
        'Juan 3:16': false,
        'Juan 3:16,18': true,
        'Juan 3:16-18': false,
        'John 3:16,18': false,
      },
      en: {
        'Juan 3:16': false,
        'Juan 3:16,18': false,
        'Juan 3:16-18': false,
        'John 3:16,18': true,
      },
    });
  });

  it('control: una cita sin prefijos (lectio, el lector viejo) dice lo que dicen los campos', () => {
    mockConflicts = [
      conflict(noteRec(V16, null, 'mía'), noteRec(V16, null, 'suya')),
    ];
    mockLanguage = 'es';
    expect(present(render(<ConflictsScreen />), refs)).toEqual({
      'Juan 3:16': true,
      'Juan 3:16,18': false,
      'Juan 3:16-18': false,
      'John 3:16,18': false,
    });
  });
});

// The merge modal's reference and hints need the real engine (the modal
// opens on a read of the local copy): `conflictsScreenMergeTypes`.
