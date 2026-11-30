/**
 * R9-519 — two quick taps on DIFFERENT chips of «Agregar a colección», before
 * the first write came back from SQLite, lost the first collection. `toggle`
 * built the new tag list from the `fav.tags` of the tapped render, and
 * `updateFavorite` only updates the state after its `await`: the second tap
 * started from the old tags and overwrote the first (`{"db":["Promesas"]}`).
 * Same for «Crear» followed by a chip.
 *
 * The sheet now builds each list on top of the last one it sent, until the
 * favorite on screen catches up with it (or the write fails). What
 * `updateFavorite` receives keeps its shape: the whole tag list.
 *
 * Lo REAL: the `FavoritesProvider` and the sheet. Lo sustituido: SQLite (an
 * in-memory table with the partial-UPDATE semantics, whose `updateFavorite`
 * can be held to «tap twice before the first comes back»), theme, language,
 * haptics, the sync engine.
 */
import {act, cleanup, fireEvent, render} from '@testing-library/react-native';

type Row = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  createdAt: number;
  updatedAt: number;
};

const mockRows = new Map<string, Row>();
const mockCopy = (r: Row): Row => ({...r, tags: [...r.tags]});
const mockHeld: Array<{run: () => void; fail: () => void}> = [];
const mockHold = {current: false};

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () =>
      Array.from(mockRows.values()).map(mockCopy),
    ),
    getFavoriteById: jest.fn(async (id: string) => {
      const row = mockRows.get(id);
      return row ? mockCopy(row) : null;
    }),
    updateFavorite: jest.fn((id: string, updates: Partial<Row>) => {
      const apply = () => {
        const row = mockRows.get(id);
        if (!row) return;
        if (updates.tags !== undefined) row.tags = [...updates.tags];
        if (updates.updatedAt !== undefined) row.updatedAt = updates.updatedAt;
      };
      if (!mockHold.current) {
        apply();
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        mockHeld.push({
          run: () => {
            apply();
            resolve();
          },
          fail: () => reject(new Error('SQLITE_BUSY')),
        });
      });
    }),
  },
}));
jest.mock('../src/lib/sync', () => ({
  ...jest.requireActual('../src/lib/sync'),
  getSyncEngine: () => null,
}));
jest.mock('../src/lib/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {colors: actual.lightColors, isDark: false};
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {achievementService: null};
  return {useServices: () => value};
});

import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {AddToCollectionSheet} from '../src/features/collections/AddToCollectionSheet';
import {translations} from '../src/i18n/translations';

const tc = translations.es.collections;

function fav(id: string, verse: number, tags: string[]): Row {
  return {
    id,
    verseId: `John_3_${verse}`,
    book: 'John',
    chapter: 3,
    verse,
    text: `Juan 3:${verse}`,
    category: 'other',
    rating: 5,
    tags,
    createdAt: 1,
    updatedAt: 1,
  };
}

async function settle(turns = 10) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

let captured: FavoritesContextType | null = null;
function Capture() {
  captured = useFavorites();
  return null;
}

/** f0 has no collection; «Consuelo» and «Promesas» exist on other verses. */
async function openSheet() {
  const r = render(
    <FavoritesProvider>
      <Capture />
      <AddToCollectionSheet favoriteId="f0" onClose={() => undefined} />
    </FavoritesProvider>,
  );
  await settle();
  return r;
}

async function releaseAll(how: 'run' | 'fail' = 'run') {
  while (mockHeld.length > 0) {
    const next = mockHeld.shift()!;
    await act(async () => {
      next[how]();
    });
    await settle();
  }
}

const tagsOf = (id: string) => mockRows.get(id)!.tags;

beforeEach(() => {
  mockRows.clear();
  mockHeld.length = 0;
  mockHold.current = false;
  for (const row of [
    fav('f0', 16, []),
    fav('f1', 17, ['Consuelo']),
    fav('f2', 18, ['Promesas']),
  ]) {
    mockRows.set(row.id, row);
  }
});

afterEach(() => cleanup());

describe('R9-519 — two quick taps on «Agregar a colección» keep both', () => {
  it('two chips before the first write comes back: both collections stay', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    fireEvent.press(r.getByLabelText('Promesas'));
    await releaseAll();
    // Pre-fix: ["Promesas"], the first tap lost.
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas']);
    expect(r.getByLabelText('Consuelo').props.accessibilityState).toEqual({
      selected: true,
    });
    expect(r.getByLabelText('Promesas').props.accessibilityState).toEqual({
      selected: true,
    });
  });

  it('«Crear» and then a chip before the first write comes back', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    fireEvent.press(r.getByLabelText('Consuelo'));
    await releaseAll();
    expect(tagsOf('f0')).toEqual(['Fe', 'Consuelo']);
  });

  it('the same chip twice quickly: on, then off', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    fireEvent.press(r.getByLabelText('Consuelo'));
    await releaseAll();
    expect(tagsOf('f0')).toEqual([]);
  });

  it('a failed write is not built upon: the next tap starts from the screen', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    await releaseAll('fail');
    mockHold.current = false;
    fireEvent.press(r.getByLabelText('Promesas'));
    await settle();
    expect(tagsOf('f0')).toEqual(['Promesas']);
  });

  it('control: a change from elsewhere after the sheet caught up is kept', async () => {
    const r = await openSheet();
    fireEvent.press(r.getByLabelText('Consuelo'));
    await settle();
    expect(tagsOf('f0')).toEqual(['Consuelo']);
    // Another device adds «Promesas» to f0 and the app reloads the table.
    mockRows.get('f0')!.tags = ['Consuelo', 'Promesas'];
    await act(async () => {
      await captured!.refreshFavorites();
    });
    await settle();
    // Tapping «Consuelo» off keeps «Promesas» (the screen's tags, not a
    // stale list the sheet sent before).
    fireEvent.press(r.getByLabelText('Consuelo'));
    await settle();
    expect(tagsOf('f0')).toEqual(['Promesas']);
  });
});
