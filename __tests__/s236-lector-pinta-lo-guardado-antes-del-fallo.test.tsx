/**
 * S236 (VISTOS de la sesión 221) — several verses coloured (or cleared) at
 * once, and one of them rejects: the reader's `handleApplyHighlight` stops at
 * that verse, and its `catch` did not paint. The verses before it ARE saved
 * (the store holds them), but the screen kept the old paint until the
 * chapter was opened again. Now the `catch` paints what was saved before the
 * failure; the verse that failed keeps its paint (nothing of it was saved).
 *
 * Lo REAL: the whole reader screen and the real `HighlightService` (over an
 * in-memory `highlights` table behind `executeSql`). Lo sustituido: the bible
 * SQLite layer, the sync engine (a spy), the reader's other sheets, and the
 * contexts this does not read. Forced: the write of the verses in
 * `mockFailOn` rejects.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';

type Row = {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
};

// eslint-disable-next-line no-var
var mockRows: Row[] = [];
/** The `verse_id`s whose write (upsert or delete) rejects. */
// eslint-disable-next-line no-var
var mockFailOn = new Set<string>();

jest.mock('../src/lib/database', () => {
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
    getNoteForVerse: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  const engine = {queueWrite: jest.fn(), queueDelete: jest.fn()};
  return {getSyncEngine: () => engine};
});

jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {book: 'Juan', chapter: '3'};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    selection: jest.fn(),
  },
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
  const {HighlightService} = jest.requireActual(
    '../src/lib/highlights/HighlightService',
  );
  // The `highlights` table: the statements the reader's paths run.
  const fakeDb = {
    async executeSql(sql: string, params: unknown[] = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      const out = (rows: Row[]) => ({
        rows: {length: rows.length, _array: rows.map(r => ({...r}))},
      });
      if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
        return out(mockRows.filter(r => r.verse_id === params[0]));
      }
      if (s.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
        return out(
          mockRows.filter(
            r => r.book_id === params[0] && r.chapter === params[1],
          ),
        );
      }
      if (s.startsWith('INSERT INTO highlights')) {
        const [id, verseId, bookId, chapter, verse, color, created, updated] =
          params as [
            string,
            string,
            string,
            number,
            number,
            string,
            number,
            number,
          ];
        if (mockFailOn.has(verseId)) throw new Error('disk I/O error');
        const old = mockRows.find(r => r.verse_id === verseId);
        if (old) {
          old.color = color;
          old.updated_at = updated;
        } else {
          mockRows.push({
            id,
            verse_id: verseId,
            book_id: bookId,
            chapter,
            verse,
            color,
            category: null,
            note: null,
            created_at: created,
            updated_at: updated,
          });
        }
        return out([]);
      }
      if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
        if (mockFailOn.has(params[0] as string)) {
          throw new Error('disk I/O error');
        }
        mockRows = mockRows.filter(r => r.verse_id !== params[0]);
        return out([]);
      }
      return out([]);
    },
  };
  const value = {
    achievementService: null,
    highlightService: new HighlightService(fakeDb),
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
import {HighlightColor} from '../src/lib/highlights';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});

const t = translations.es;

function row(verse: number, color: HighlightColor): Row {
  return {
    id: `highlight_John:3:${verse}_1`,
    verse_id: `John:3:${verse}`,
    book_id: 'John',
    chapter: 3,
    verse,
    color,
    category: null,
    note: null,
    created_at: 1000,
    updated_at: 2000,
  };
}

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Mounts the reader on Juan 3, selects the verses IN ORDER, opens the
 *  picker. */
async function openPicker(selected: number[]) {
  const r = render(<ChapterReader />);
  await settle();
  for (const n of selected) {
    fireEvent.press(
      r.getByLabelText(
        t.verse.verseA11yLabel
          .replace('{{n}}', String(n))
          .replace('{{text}}', `texto 3:${n}`),
      ),
    );
    await settle(5);
  }
  fireEvent.press(r.getByText(t.verse.highlight));
  await settle(5);
  return r;
}

const NAME: Record<string, string> = {
  [HighlightColor.YELLOW]: 'amarillo',
  [HighlightColor.GREEN]: 'verde',
};
/** The highlight colour painted on verse `n` of Juan 3, looked for in the
 *  styles of that verse's subtree (D20: a colour anywhere on screen let a
 *  catch that swapped 3:1 and 3:2 pass). */
function paintOf(r: ReturnType<typeof render>, n: number): string {
  const node = r.getByLabelText(
    t.verse.verseA11yLabel
      .replace('{{n}}', String(n))
      .replace('{{text}}', `texto 3:${n}`),
  );
  const seen = new Set<string>();
  for (const x of [node, ...node.findAll(() => true)]) {
    const json = JSON.stringify(x.props.style ?? null);
    for (const c of Object.keys(NAME)) if (json.includes(c)) seen.add(NAME[c]);
  }
  return [...seen].sort().join('+') || 'nada';
}
/** The paint of 3:1, 3:2 and 3:3, in that order. */
const painted = (r: ReturnType<typeof render>) =>
  [1, 2, 3].map(n => paintOf(r, n));
/** What the store holds, by verse. */
const store = () =>
  Object.fromEntries(mockRows.map(r => [r.verse, NAME[r.color] ?? r.color]));

/** What the reader paints after being opened again (from the store). */
async function paintedOnReopen(): Promise<string[]> {
  const r = render(<ChapterReader />);
  await settle();
  const out = painted(r);
  r.unmount();
  return out;
}

beforeEach(() => {
  mockRows = [];
  mockFailOn = new Set();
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

describe('S236 — varios versículos y uno rechaza: se pinta lo guardado antes del fallo', () => {
  it('colorear 3:1 y 3:2 en verde, 3:2 rechaza: 3:1 se pinta verde y 3:2 sigue amarillo, como la tienda', async () => {
    mockRows = [row(2, HighlightColor.YELLOW)];
    mockFailOn = new Set(['John:3:2']);
    const r = await openPicker([1, 2]);

    fireEvent.press(
      r.getByLabelText(
        t.verse.highlightInColor.replace(
          '{{color}}',
          t.verse.highlightColorNames.green,
        ),
      ),
    );
    await settle();

    expect(store()).toEqual({1: 'verde', 2: 'amarillo'});
    expect(painted(r)).toEqual(['verde', 'amarillo', 'nada']);
    r.unmount();
    expect(await paintedOnReopen()).toEqual(['verde', 'amarillo', 'nada']);
  });

  it('quitar 3:1 y 3:2 con el ✕, 3:2 rechaza: 3:1 deja de pintarse y 3:2 sigue amarillo', async () => {
    mockRows = [row(1, HighlightColor.GREEN), row(2, HighlightColor.YELLOW)];
    mockFailOn = new Set(['John:3:2']);
    const r = await openPicker([1, 2]);

    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    await settle();

    expect(store()).toEqual({2: 'amarillo'});
    expect(painted(r)).toEqual(['nada', 'amarillo', 'nada']);
    r.unmount();
    expect(await paintedOnReopen()).toEqual(['nada', 'amarillo', 'nada']);
  });

  it('guarda: el PRIMERO rechaza: nada se guardó y la pintura no cambia', async () => {
    mockRows = [row(2, HighlightColor.YELLOW)];
    mockFailOn = new Set(['John:3:1']);
    const r = await openPicker([1, 2]);

    fireEvent.press(
      r.getByLabelText(
        t.verse.highlightInColor.replace(
          '{{color}}',
          t.verse.highlightColorNames.green,
        ),
      ),
    );
    await settle();

    expect(store()).toEqual({2: 'amarillo'});
    expect(painted(r)).toEqual(['nada', 'amarillo', 'nada']);
    r.unmount();
  });

  it('guarda: sin fallos, los dos se pintan verde', async () => {
    mockRows = [row(2, HighlightColor.YELLOW)];
    const r = await openPicker([1, 2]);

    fireEvent.press(
      r.getByLabelText(
        t.verse.highlightInColor.replace(
          '{{color}}',
          t.verse.highlightColorNames.green,
        ),
      ),
    );
    await settle();

    expect(store()).toEqual({1: 'verde', 2: 'verde'});
    expect(painted(r)).toEqual(['verde', 'verde', 'nada']);
    r.unmount();
  });
});

/**
 * S236 (VISTOS 194g, `_scratch/S194g/b2.png`) — with the system font at 2.0
 * the header broke «Siguient / e». «Anterior» and «Siguiente» get the
 * treatment of the title between them: one line that shrinks to fit; and
 * each button keeps its whole word as its label, for TalkBack. On Android
 * `minimumFontScale` is not a floor (RN 0.86; Duet D20-C): the AVD measured
 * «Siguiente» at 0.75 at 427 dp and 0.60 at 360 dp, still readable
 * (S236, `_scratch/S236-avd-chequeo/`). The prop is kept for iOS.
 */
describe('S236 — cabecera: «Anterior» y «Siguiente» en una línea, como el título', () => {
  it.each([
    ['Anterior', t.previous],
    ['Siguiente', t.next],
  ])(
    '«%s»: una línea, se achica para caber; el botón la nombra entera',
    async (_label, word) => {
      const r = render(<ChapterReader />);
      await settle();
      const text = r.getByText(word);
      expect(text.props).toMatchObject({
        numberOfLines: 1,
        adjustsFontSizeToFit: true,
        minimumFontScale: 0.75,
      });
      // The AVD at font 2.0 (S236): without these the one-line word grew past
      // its side and ran into the title; the word has to give way to shrink.
      expect(StyleSheet.flatten(text.props.style)).toMatchObject({
        flexShrink: 1,
      });
      const button = r.getByRole('button', {name: word});
      expect(StyleSheet.flatten(button.props.style)).toMatchObject({
        maxWidth: '100%',
      });
      r.unmount();
    },
  );
});
