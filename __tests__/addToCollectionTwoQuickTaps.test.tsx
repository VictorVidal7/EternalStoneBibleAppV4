/**
 * R9-519 — two quick taps on DIFFERENT chips of «Agregar a colección», before
 * the first write came back from SQLite, lost the first collection. `toggle`
 * built the new tag list from the `fav.tags` of the tapped render, and
 * `updateFavorite` only updates the state after its `await`: the second tap
 * started from the old tags and overwrote the first (`{"db":["Promesas"]}`).
 * Same for «Crear» followed by a chip.
 *
 * The sheet now builds each list on top of the last one it sent, until that
 * write is back and the screen rendered it (or the write fails). What
 * `updateFavorite` receives keeps its shape: the whole tag list.
 *
 * Lo REAL: the `FavoritesProvider`, the `ToastProvider` and the sheet. Lo
 * sustituido: SQLite (an
 * in-memory table with the partial-UPDATE semantics, whose `updateFavorite`
 * can be held to «tap twice before the first comes back»), theme, language,
 * haptics, the sync engine.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  within,
} from '@testing-library/react-native';
import {Modal} from 'react-native';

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
/** The sync engine: only what was queued is looked at (R9-717). */
const mockEngine = {
  queueWrite: jest.fn(),
  queueDelete: jest.fn(),
  // R9-205 — the provider awaits it before each write of a row.
  intend: jest.fn(async () => undefined),
};
const mockCopy = (r: Row): Row => ({...r, tags: [...r.tags]});
const mockHeld: Array<{run: () => void; fail: () => void}> = [];
const mockHold = {current: false};
/** Holds the provider's `getFavoriteById` (the read after the write). */
const mockHoldGet = {current: false};
const mockGetHeld: Array<() => void> = [];
/** Makes the provider's read after the write reject (R9-717). */
const mockGetFail = {current: false};

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () =>
      Array.from(mockRows.values()).map(mockCopy),
    ),
    getFavoriteById: jest.fn(async (id: string) => {
      if (mockGetFail.current) throw new Error('read after write failed');
      if (mockHoldGet.current) {
        await new Promise<void>(res => mockGetHeld.push(res));
      }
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
  getSyncEngine: () => mockEngine,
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
import {ToastProvider} from '../src/context/ToastContext';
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
/** The tags of f0 in each render of the provider's consumers. */
const screenTrace: string[] = [];
function Capture() {
  captured = useFavorites();
  const f0 = captured.favorites.find(f => f.id === 'f0');
  if (f0) screenTrace.push(JSON.stringify(f0.tags));
  return null;
}

const onClose = jest.fn();

/** f0 has no collection; «Consuelo» and «Promesas» exist on other verses. */
async function openSheet() {
  const r = render(
    <ToastProvider>
      <FavoritesProvider>
        <Capture />
        <AddToCollectionSheet favoriteId="f0" onClose={onClose} />
      </FavoritesProvider>
    </ToastProvider>,
  );
  await settle();
  return r;
}

/**
 * R9-205 — the provider awaits the sync engine's intention before it writes
 * the row, so a tap's write is issued a few turns after the tap. Whatever
 * touches the held writes (or changes `mockHold`) right after a tap waits
 * for them to be issued first. The taps themselves are still made in the same
 * turn: «two taps before the first write comes back» is what it was.
 */
async function issued() {
  await settle();
}

async function releaseAll(how: 'run' | 'fail' = 'run') {
  await issued();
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
  mockHoldGet.current = false;
  mockGetHeld.length = 0;
  mockGetFail.current = false;
  mockEngine.queueWrite.mockClear();
  onClose.mockClear();
  screenTrace.length = 0;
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

/**
 * Revisor B (S195) — the last-sent list used to be dropped only when the
 * screen showed exactly that list. When the write came back in the same React
 * batch as a change from elsewhere (another device through the cloud, another
 * screen), the two lists never matched: the sheet kept building on the old
 * list, and the next tap lost a collection the screen showed (or brought back
 * one removed elsewhere). Now the list is dropped once its own write came
 * back and the screen rendered after that; from then on `fav.tags` rules.
 */
describe('R9-519 (revisor B) — the last-sent list lets go once its write is back', () => {
  /** Runs the held write and, in the same act (one React batch), reloads the
   * table with `remote` as f0's tags. */
  async function writeBackWithRemoteChange(remote: string[]) {
    await issued();
    await act(async () => {
      mockHeld.shift()!.run();
      mockRows.get('f0')!.tags = [...remote];
      await captured!.refreshFavorites();
    });
    await settle();
  }

  it('a change from elsewhere in the same batch as the write is kept', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    screenTrace.length = 0;
    // Another device added «Promesas» to f0; it lands with the write.
    await writeBackWithRemoteChange(['Consuelo', 'Promesas']);
    mockHold.current = false;
    // Control: one batch — no render ever showed «Consuelo» alone (the old
    // equality would have let go there), and the screen shows both.
    expect(screenTrace).not.toContain(JSON.stringify(['Consuelo']));
    expect(screenTrace[screenTrace.length - 1]).toBe(
      JSON.stringify(['Consuelo', 'Promesas']),
    );
    expect(r.getByLabelText('Promesas').props.accessibilityState).toEqual({
      selected: true,
    });
    // The user creates «Fe».
    fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    // Pre-fix: ["Consuelo","Fe"], «Promesas» lost.
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas', 'Fe']);
  });

  it('a collection removed elsewhere in the same batch does not come back', async () => {
    mockRows.get('f0')!.tags = ['Promesas'];
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    screenTrace.length = 0;
    // Another device removed «Promesas» from f0; it lands with the write.
    await writeBackWithRemoteChange(['Consuelo']);
    mockHold.current = false;
    expect(screenTrace).not.toContain(JSON.stringify(['Promesas', 'Consuelo']));
    expect(r.getByLabelText('Promesas').props.accessibilityState).toEqual({
      selected: false,
    });
    fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    // Pre-fix: ["Promesas","Consuelo","Fe"], «Promesas» back.
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Fe']);
  });

  it('three quick taps: it builds on the last sent until the LAST write is back', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    fireEvent.press(r.getByLabelText('Promesas'));
    // Only the first write comes back; the screen renders ["Consuelo"].
    await issued();
    await act(async () => {
      mockHeld.shift()!.run();
    });
    await settle();
    expect(screenTrace[screenTrace.length - 1]).toBe(
      JSON.stringify(['Consuelo']),
    );
    fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await releaseAll();
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas', 'Fe']);
  });

  it('a tap after the write is back but before the screen rendered it builds on the sent list', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    const promesas = r.getByLabelText('Promesas');
    await issued();
    mockHold.current = false;
    // Inside one act nothing renders: the write comes back (the provider's
    // promise resolves) and the user taps on the screen of before.
    await issued();
    await act(async () => {
      mockHeld.shift()!.run();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(screenTrace[screenTrace.length - 1]).toBe(JSON.stringify([]));
      fireEvent.press(promesas);
      expect(screenTrace[screenTrace.length - 1]).toBe(JSON.stringify([]));
    });
    await settle();
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas']);
  });
});

/**
 * Revisor J (S195) — two pieces of the fix no case above pinned down.
 *
 * The forced render: on the phone the provider renders its new state BEFORE
 * the sheet's `then` runs (the provider still awaits `getFavoriteById` after
 * `setFavorites`). Without the render the sheet asks for once the write is
 * back, no render follows, the last-sent list is never let go, and revisor
 * B's bug comes back.
 *
 * A failed write that is NOT the last one sent: it must not drop the list,
 * or the next tap builds on the screen of before and the writes still in
 * flight are lost.
 */
describe('R9-519 (revisor J) — the forced render and a failed write in the middle', () => {
  it('the provider renders the write before the sheet hears back: a change from elsewhere is kept', async () => {
    // A third collection, so the last tap is a chip: typing in «Crear» would
    // render the sheet by itself and hide a missing forced render.
    mockRows.set('f3', fav('f3', 19, ['Gozo']));
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    // The write lands, but the provider's read after it is held: its state
    // shows the write, its promise (the sheet's then) has not resolved.
    mockHoldGet.current = true;
    await issued();
    await act(async () => {
      mockHeld.shift()!.run();
    });
    await settle();
    mockHoldGet.current = false;
    expect(screenTrace[screenTrace.length - 1]).toBe(
      JSON.stringify(['Consuelo']),
    );
    // Another device added «Promesas» to f0; the app reloads the table.
    mockRows.get('f0')!.tags = ['Consuelo', 'Promesas'];
    await act(async () => {
      await captured!.refreshFavorites();
    });
    await settle();
    expect(screenTrace[screenTrace.length - 1]).toBe(
      JSON.stringify(['Consuelo', 'Promesas']),
    );
    // Now the sheet hears back; the screen already shows both.
    expect(mockGetHeld.length).toBe(1);
    await act(async () => {
      while (mockGetHeld.length) mockGetHeld.shift()!();
    });
    await settle();
    mockHold.current = false;
    fireEvent.press(r.getByLabelText('Gozo'));
    await settle();
    // Without the forced render: ["Consuelo","Gozo"], «Promesas» lost.
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas', 'Gozo']);
  });

  it('three taps, the FIRST write fails while the others are in flight: they all stay', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    fireEvent.press(r.getByLabelText('Promesas'));
    // The first write fails; the second is still in flight.
    await issued();
    await act(async () => {
      mockHeld.shift()!.fail();
    });
    await settle();
    fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await releaseAll();
    // If the failure dropped the list: ["Fe"], two collections lost.
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas', 'Fe']);
    // And the sheet shows what is saved.
    for (const name of ['Consuelo', 'Promesas', 'Fe']) {
      expect({
        name,
        state: r.getByLabelText(name).props.accessibilityState,
      }).toEqual({name, state: {selected: true}});
    }
  });
});

/**
 * Sondeador (S195) — a write that fails (the disk, the database) was
 * swallowed: the chip did not light up, no notice, the sheet stayed open,
 * and with «Crear» the field was emptied and the typed name lost. The sheet
 * now says it could not save (a toast drawn inside its own Modal) and gives
 * the typed name back.
 */
describe('R9-519 (sondeador) — a failed save is said, and «Crear» keeps the name', () => {
  const saveError = tc.saveError;
  /** The sheet's Modal: the toast must be drawn there, not behind it. */
  const sheetModal = (r: ReturnType<typeof render>) =>
    r.UNSAFE_getAllByType(Modal).find(m => m.props.visible)!;
  const selected = (r: ReturnType<typeof render>, name: string) =>
    r.getByLabelText(name).props.accessibilityState.selected;

  it('a chip whose write fails: the notice shows once, the chip stays off, a retry saves', async () => {
    const r = await openSheet();
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    await releaseAll('fail');
    expect(r.getAllByText(saveError)).toHaveLength(1);
    expect(within(sheetModal(r)).getByText(saveError)).toBeTruthy();
    expect(selected(r, 'Consuelo')).toBe(false);
    expect(tagsOf('f0')).toEqual([]);
    // The sheet stays open.
    expect(onClose).not.toHaveBeenCalled();
    expect(r.getByText(tc.addTitle)).toBeTruthy();
    // A second try that saves works.
    mockHold.current = false;
    fireEvent.press(r.getByLabelText('Consuelo'));
    await settle();
    expect(tagsOf('f0')).toEqual(['Consuelo']);
    expect(selected(r, 'Consuelo')).toBe(true);
  });

  it('«Crear» whose write fails: the name stays in the field, and a retry saves it', async () => {
    const r = await openSheet();
    mockHold.current = true;
    const input = () => r.getByPlaceholderText(tc.newPlaceholder);
    fireEvent.changeText(input(), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await releaseAll('fail');
    expect(r.getAllByText(saveError)).toHaveLength(1);
    expect(within(sheetModal(r)).getByText(saveError)).toBeTruthy();
    // Pre-fix: "", the typed name lost.
    expect(input().props.value).toBe('Fe');
    expect(r.queryByLabelText('Fe')).toBeNull();
    expect(tagsOf('f0')).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    // A second try that saves works.
    mockHold.current = false;
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    expect(tagsOf('f0')).toEqual(['Fe']);
    expect(selected(r, 'Fe')).toBe(true);
    expect(input().props.value).toBe('');
  });

  it('«Crear» fails after the user started typing another name: that one is kept', async () => {
    const r = await openSheet();
    mockHold.current = true;
    const input = () => r.getByPlaceholderText(tc.newPlaceholder);
    fireEvent.changeText(input(), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    fireEvent.changeText(input(), 'Gozo');
    await releaseAll('fail');
    expect(input().props.value).toBe('Gozo');
  });
});

/**
 * Revisor L (S195) — the sheet is never unmounted: `favorites.tsx` and the
 * reader keep it mounted and only change the favorite it receives. «Crear»
 * on f0 with a slow write, the user closes the sheet and opens it for f1;
 * when f0's write failed, «Fe» came back into f1's field, and one tap on
 * «Crear» saved it on f1, a verse the user never asked it for. The name now
 * comes back only while the sheet still shows the favorite it was typed for.
 */
describe('R9-519 (revisor L) — nothing typed for one verse lands on another', () => {
  const input = (r: ReturnType<typeof render>) =>
    r.getByPlaceholderText(tc.newPlaceholder);
  const tree = (id: string | null) => (
    <ToastProvider>
      <FavoritesProvider>
        <Capture />
        <AddToCollectionSheet favoriteId={id} onClose={onClose} />
      </FavoritesProvider>
    </ToastProvider>
  );
  async function mount(id: string | null) {
    const r = render(tree(id));
    await settle();
    return r;
  }
  async function show(r: ReturnType<typeof render>, id: string | null) {
    r.rerender(tree(id));
    await settle();
  }

  it('«Crear» on f0 fails after the sheet moved to f1: f1 keeps an empty field', async () => {
    const r = await mount('f0');
    mockHold.current = true;
    fireEvent.changeText(input(r), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await show(r, null);
    await show(r, 'f1');
    expect(input(r).props.value).toBe('');
    await releaseAll('fail');
    // Pre-fix: "Fe", f0's name in f1's field.
    expect(input(r).props.value).toBe('');
    // The user is still told that something did not save.
    expect(r.getAllByText(tc.saveError)).toHaveLength(1);
    mockHold.current = false;
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    // Pre-fix: ["Consuelo","Fe"].
    expect(tagsOf('f1')).toEqual(['Consuelo']);
    expect(tagsOf('f0')).toEqual([]);
    expect(r.queryByLabelText('Fe')).toBeNull();
  });

  it('closed and reopened for the SAME favorite before the failure: the name comes back', async () => {
    const r = await mount('f0');
    mockHold.current = true;
    fireEvent.changeText(input(r), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await show(r, null);
    await show(r, 'f0');
    await releaseAll('fail');
    expect(input(r).props.value).toBe('Fe');
    mockHold.current = false;
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    expect(tagsOf('f0')).toEqual(['Fe']);
  });

  it('the failure arrives with the sheet closed: reopened later, the field is empty', async () => {
    const r = await mount('f0');
    mockHold.current = true;
    fireEvent.changeText(input(r), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await show(r, null);
    await releaseAll('fail');
    await show(r, 'f0');
    // Pre-fix: "Fe", given back to a sheet the user had closed.
    expect(input(r).props.value).toBe('');
  });

  it('the last-sent list of f0 is not used for f1', async () => {
    const r = await mount('f0');
    mockHold.current = true;
    // f0's list in flight: ["Consuelo"].
    fireEvent.press(r.getByLabelText('Consuelo'));
    await show(r, null);
    await show(r, 'f2');
    mockHold.current = false;
    // f2 has ["Promesas"]; built on f0's list, the tap would remove
    // «Consuelo» from ["Consuelo"] and save [] on f2.
    fireEvent.press(r.getByLabelText('Consuelo'));
    await settle();
    expect(tagsOf('f2')).toEqual(['Promesas', 'Consuelo']);
    await releaseAll();
    expect(tagsOf('f0')).toEqual(['Consuelo']);
    expect(tagsOf('f2')).toEqual(['Promesas', 'Consuelo']);
  });
});

/**
 * R9-717 (revisor L, S195) — `updateFavorite` rejected when the read for sync
 * (`getFavoriteById`) failed AFTER the UPDATE had landed and the state was
 * set. The sheet then said «No se pudo guardar el cambio» about a saved
 * change, and «Crear» gave back a name whose chip was already on. A write
 * that landed is a success now; only a failed write is an error.
 */
describe('R9-717 — a saved change is not reported as failed', () => {
  const {logger} = jest.requireMock('../src/lib/utils/logger');
  const selected = (r: ReturnType<typeof render>, name: string) =>
    r.getByLabelText(name).props.accessibilityState.selected;

  it('a chip whose read for sync fails: saved, no notice, the chip on', async () => {
    const r = await openSheet();
    logger.error.mockClear();
    mockGetFail.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    await settle();
    expect(tagsOf('f0')).toEqual(['Consuelo']);
    // Pre-fix: the notice showed once.
    expect(r.queryAllByText(tc.saveError)).toHaveLength(0);
    expect(selected(r, 'Consuelo')).toBe(true);
    // The failed read is logged, not swallowed.
    expect(logger.error).toHaveBeenCalledWith(
      'Favorite saved, but the read for sync failed',
      expect.any(Error),
      expect.objectContaining({id: 'f0'}),
    );
    mockGetFail.current = false;
    fireEvent.press(r.getByLabelText('Promesas'));
    await settle();
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas']);
  });

  it('«Crear» whose read for sync fails: the field stays empty, the chip on', async () => {
    const r = await openSheet();
    mockGetFail.current = true;
    const input = () => r.getByPlaceholderText(tc.newPlaceholder);
    fireEvent.changeText(input(), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    expect(tagsOf('f0')).toEqual(['Fe']);
    // Pre-fix: "Fe" came back into the field, with its chip already on.
    expect(input().props.value).toBe('');
    expect(r.queryAllByText(tc.saveError)).toHaveLength(0);
    expect(selected(r, 'Fe')).toBe(true);
  });

  it('the provider resolves, with the state showing what was written', async () => {
    await openSheet();
    mockGetFail.current = true;
    let outcome = 'pending';
    await act(async () => {
      await captured!.updateFavorite('f1', {tags: ['Consuelo', 'Gozo']}).then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    await settle();
    // Pre-fix: 'rejected'.
    expect(outcome).toBe('resolved');
    expect(tagsOf('f1')).toEqual(['Consuelo', 'Gozo']);
    expect(captured!.favorites.find(f => f.id === 'f1')!.tags).toEqual([
      'Consuelo',
      'Gozo',
    ]);
  });

  // Revisor 3 (S197): resolving left the edit out of the sync queue for good.
  // Before, the notice made the user retry, and the retry queued it.
  const queuedTags = () =>
    mockEngine.queueWrite.mock.calls
      .filter(c => c[0] === 'favorites' && c[1] === 'f0')
      .map(c => c[2].tags);

  it('a chip whose read for sync fails once: the edit reaches the sync queue', async () => {
    const r = await openSheet();
    mockGetFail.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    await settle();
    mockGetFail.current = false;
    // Pre-fix: `[]`, and nothing on screen says to retry.
    expect(queuedTags()).toEqual([['Consuelo']]);
  });

  it('«Crear» whose read for sync fails once: the new collection is queued', async () => {
    const r = await openSheet();
    mockGetFail.current = true;
    fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    mockGetFail.current = false;
    expect(queuedTags()).toEqual([['Fe']]);
  });

  it('control: a write that fails still rejects', async () => {
    await openSheet();
    mockHold.current = true;
    let outcome = 'pending';
    act(() => {
      captured!.updateFavorite('f1', {tags: []}).then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    await releaseAll('fail');
    expect(outcome).toBe('rejected');
    expect(tagsOf('f1')).toEqual(['Consuelo']);
  });
});

/**
 * R9-718 (carril C5w, S195) — the sheet stays mounted between verses, so a
 * name typed in «Crear» and never sent was still in the field when the
 * sheet opened for another verse, and «Crear» saved it there. The draft is
 * now emptied when the sheet moves to ANOTHER favorite; closing and
 * reopening the same one keeps it.
 *
 * Its neighbor (C5w, by reading): with a chip of f0 in flight, closing and
 * reopening f0 before the write came back dropped the «last sent» list, and
 * a tap in that gap built on the old `fav.tags` and overwrote the first.
 */
describe('R9-718 — an unsent name does not follow the sheet to another verse', () => {
  const input = (r: ReturnType<typeof render>) =>
    r.getByPlaceholderText(tc.newPlaceholder);
  const tree = (id: string | null) => (
    <ToastProvider>
      <FavoritesProvider>
        <Capture />
        <AddToCollectionSheet favoriteId={id} onClose={onClose} />
      </FavoritesProvider>
    </ToastProvider>
  );
  async function mount(id: string | null) {
    const r = render(tree(id));
    await settle();
    return r;
  }
  async function show(r: ReturnType<typeof render>, id: string | null) {
    r.rerender(tree(id));
    await settle();
  }

  it('typed for f0, closed, opened for f1: the field is empty and «Crear» saves nothing', async () => {
    const r = await mount('f0');
    fireEvent.changeText(input(r), 'Fe');
    await show(r, null);
    await show(r, 'f1');
    // Pre-fix: "Fe".
    expect(input(r).props.value).toBe('');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    // Pre-fix: ["Consuelo","Fe"].
    expect(tagsOf('f1')).toEqual(['Consuelo']);
    expect(tagsOf('f0')).toEqual([]);
  });

  it('moved straight from f0 to f1 (no close in between): the field is empty', async () => {
    const r = await mount('f0');
    fireEvent.changeText(input(r), 'Fe');
    await show(r, 'f1');
    expect(input(r).props.value).toBe('');
  });

  it('closed and reopened for the SAME favorite: the name is kept', async () => {
    const r = await mount('f0');
    fireEvent.changeText(input(r), 'Fe');
    await show(r, null);
    await show(r, 'f0');
    expect(input(r).props.value).toBe('Fe');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    expect(tagsOf('f0')).toEqual(['Fe']);
  });

  it('a name typed for f1 after the move is saved on f1', async () => {
    const r = await mount('f0');
    fireEvent.changeText(input(r), 'Fe');
    await show(r, null);
    await show(r, 'f1');
    fireEvent.changeText(input(r), 'Gozo');
    fireEvent.press(r.getByLabelText(tc.create));
    await settle();
    expect(tagsOf('f1')).toEqual(['Consuelo', 'Gozo']);
    expect(tagsOf('f0')).toEqual([]);
  });

  it('neighbor: a chip of f0 in flight, closed and reopened for f0: the next tap keeps both', async () => {
    const r = await mount('f0');
    mockHold.current = true;
    fireEvent.press(r.getByLabelText('Consuelo'));
    await show(r, null);
    await show(r, 'f0');
    // Both writes held and landing in order, as SQLite runs them. Built on
    // the old `fav.tags` ([]), the second tap sent ["Promesas"] and
    // overwrote the first.
    fireEvent.press(r.getByLabelText('Promesas'));
    await releaseAll();
    expect(tagsOf('f0')).toEqual(['Consuelo', 'Promesas']);
  });
});
