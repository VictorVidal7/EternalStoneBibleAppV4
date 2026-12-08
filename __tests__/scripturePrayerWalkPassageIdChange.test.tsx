/**
 * R9-830 — «Orar la Escritura», the walk screen returned early (an unknown
 * `passageId`) BEFORE `useBackHandlerStep`: if `passageId` changed with the
 * screen mounted, React threw «Rendered more/fewer hooks than…» and the screen
 * crashed. Latent (no navigation changes it today), measured by revC in S207.
 *
 * Lo REAL: expo-router (`renderRouter`) with the real walk screen, the real
 * `useBackHandlerStep` and the real journal over the AsyncStorage mock. The
 * param changes the way it does in the app, with `router.setParams` on the
 * mounted screen. The system back is dispatched through the captured
 * `hardwareBackPress` listeners, the last first, as Android does.
 */
import {Text, BackHandler} from 'react-native';
import {Stack, router} from 'expo-router';
import {renderRouter, screen} from 'expo-router/testing-library';
import {act, fireEvent, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (p: string) => 'eternalbible://' + p,
  resolveScheme: () => 'eternalbible',
  addEventListener: () => ({remove() {}}),
}));
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(async (b: number, c: number, v: number) => ({
      text: `TEXTO-${b}-${c}-${v}`,
    })),
  },
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
  useBibleVersionOptional: () => mockVersion,
}));
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));

const Walk = require('../app/features/prayer/scripture/[passageId]').default;

const ts = require('@/i18n/translations').translations.es.scripturePrayer;
const TITLE = ts.passages['jonah-prayer'].title as string;
const WALK = '/features/prayer/scripture';

function routes() {
  return {
    _layout: () => <Stack screenOptions={{headerShown: false}} />,
    index: () => <Text>home</Text>,
    'features/prayer/scripture/[passageId]': Walk,
  } as never;
}

// The system back as Android dispatches it: the hardwareBackPress listeners
// from the last to the first; if none consumes it, the app exits.
type Sub = {fn: () => boolean | null | undefined};
let subs: Sub[] = [];
function pressSystemBack(): 'consumed' | 'exitApp' {
  let r: 'consumed' | 'exitApp' = 'exitApp';
  act(() => {
    for (const s of [...subs].reverse()) {
      if (s.fn()) {
        r = 'consumed';
        return;
      }
    }
  });
  return r;
}

let errors: unknown[][];
const hookErrors = () =>
  errors
    .map(a => String(a[0]))
    .filter(m => /Rendered (more|fewer) hooks/.test(m));

beforeEach(async () => {
  await AsyncStorage.clear();
  subs = [];
  errors = [];
  jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_ev: unknown, fn: unknown) => {
      const s = {fn} as Sub;
      subs.push(s);
      return {remove: () => (subs = subs.filter(x => x !== s))} as never;
    });
  jest
    .spyOn(console, 'error')
    .mockImplementation((...a: unknown[]) => void errors.push(a));
});
afterEach(() => jest.restoreAllMocks());

async function openWalk(passageId: string) {
  const r = renderRouter(routes(), {initialUrl: '/'});
  await screen.findByText('home');
  await act(async () => {
    router.push(`${WALK}/${passageId}` as never);
  });
  expect(r.getPathname()).toBe(`${WALK}/${passageId}`);
  return r;
}

async function setPassage(passageId: string) {
  await act(async () => {
    router.setParams({passageId} as never);
  });
}

describe('R9-830 — passageId changes with the walk screen mounted', () => {
  it('unknown, then a real passage: the walk shows and the system back still steps', async () => {
    const r = await openWalk('nope');
    // Control: the unknown passage is the blank screen.
    expect(screen.queryByText(TITLE)).toBeNull();

    await setPassage('jonah-prayer');
    expect(hookErrors()).toEqual([]);
    expect(r.getPathname()).toBe(`${WALK}/jonah-prayer`);
    expect(await screen.findByText(TITLE)).toBeTruthy();

    // The same mounted screen still answers the system back with its step.
    await act(async () => {
      fireEvent.press(screen.getByText(ts.begin));
    });
    expect(screen.queryByText(ts.begin)).toBeNull();
    expect(pressSystemBack()).toBe('consumed');
    expect(await screen.findByText(ts.begin)).toBeTruthy();
    expect(r.getPathname()).toBe(`${WALK}/jonah-prayer`);
    expect(hookErrors()).toEqual([]);
  });

  it('a real passage, then unknown: the blank screen, no crash', async () => {
    const r = await openWalk('jonah-prayer');
    expect(await screen.findByText(TITLE)).toBeTruthy();

    await setPassage('nope');
    expect(hookErrors()).toEqual([]);
    expect(r.getPathname()).toBe(`${WALK}/nope`);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.queryByText(ts.begin)).toBeNull();
  });

  it('a prayer written, then unknown: the system back leaves the blank screen', async () => {
    // The state of the walk outlives the param: without a guard the back
    // would open the leave dialog the blank screen does not render, and the
    // back would be swallowed for good.
    const r = await openWalk('jonah-prayer');
    await act(async () => {
      fireEvent.press(await screen.findByText(ts.begin));
    });
    fireEvent.changeText(
      await screen.findByPlaceholderText(ts.yourPrayerPlaceholder),
      'mi oración',
    );
    expect(pressSystemBack()).toBe('consumed');
    expect(await screen.findByText(ts.begin)).toBeTruthy();

    await setPassage('nope');
    expect(hookErrors()).toEqual([]);
    expect(screen.queryByText(TITLE)).toBeNull();

    pressSystemBack();
    expect(await screen.findByText('home')).toBeTruthy();
    expect(r.getPathname()).toBe('/');
  });

  it('on a verse, then unknown: ONE system back leaves the blank screen', async () => {
    // The guard goes before the step back: with a verse open (phase > -1)
    // the back would otherwise retreat a step the blank screen does not show.
    const r = await openWalk('jonah-prayer');
    await act(async () => {
      fireEvent.press(await screen.findByText(ts.begin));
    });
    // Control: the walk is on a verse, not on the intro.
    expect(screen.queryByText(ts.begin)).toBeNull();

    await setPassage('nope');
    expect(hookErrors()).toEqual([]);
    expect(screen.queryByText(TITLE)).toBeNull();

    pressSystemBack();
    expect(await screen.findByText('home')).toBeTruthy();
    expect(r.getPathname()).toBe('/');
  });
});

/**
 * R9-847 — the walk's state (the prayers written, `savedNotes`,
 * `savedEntries`, the step) outlived a `passageId` change with the screen
 * mounted: passage B showed A's prayer in its box, and saving in B rewrote
 * A's journal entry with B's title and A's prayer mixed in. Latent (no
 * navigation changes the param today), measured by d2 in S209 (probe A4).
 */
const PSALM_TITLE = ts.passages['psalm-142'].title as string;
const KEY = '@prayer_requests_v1';

async function journal(): Promise<{title: string; detail: string}[]> {
  return JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');
}

/** Next / finish until the end of the walk, then save. */
async function finishAndSave(times: number) {
  while (!screen.queryByText(ts.saveJournalButton)) {
    await act(async () => {
      fireEvent.press(
        screen.queryByText(ts.next) ?? screen.getByText(ts.finish),
      );
    });
  }
  await act(async () => {
    fireEvent.press(screen.getByText(ts.saveJournalButton));
  });
  await waitFor(() => expect(mockToast.success).toHaveBeenCalledTimes(times));
}

/** To a prayer box of the passage on screen, however it got there: «begin»
 *  if the intro shows, else the system back steps until a box shows. */
async function toAPrayerBox() {
  for (let i = 0; i < 20; i++) {
    if (screen.queryByPlaceholderText(ts.yourPrayerPlaceholder)) return;
    const begin = screen.queryByText(ts.begin);
    if (begin) {
      await act(async () => {
        fireEvent.press(begin);
      });
    } else {
      pressSystemBack();
    }
    await act(async () => {});
  }
}

describe('R9-847 — passageId changes: the walk starts anew', () => {
  beforeEach(() => mockToast.success.mockClear());

  it("a prayer written in Jonah, then psalm-142: B's box does not bring A's prayer", async () => {
    await openWalk('jonah-prayer');
    await act(async () => {
      fireEvent.press(await screen.findByText(ts.begin));
    });
    fireEvent.changeText(
      await screen.findByPlaceholderText(ts.yourPrayerPlaceholder),
      'nota de jonas',
    );
    // Control: the prayer is in A's box.
    expect(screen.queryByDisplayValue('nota de jonas')).toBeTruthy();

    await setPassage('psalm-142');
    expect(await screen.findByText(PSALM_TITLE)).toBeTruthy();
    // The leak first: no box keeps A's prayer.
    const boxes = screen.queryAllByPlaceholderText(ts.yourPrayerPlaceholder);
    expect(boxes.map(b => b.props.value)).not.toContain('nota de jonas');
    // B starts at its own intro.
    expect(screen.getByText(ts.begin)).toBeTruthy();
    expect(hookErrors()).toEqual([]);
  });

  it("saved in Jonah, then psalm-142 and saved: A's entry stays, B's has only B's prayer", async () => {
    await openWalk('jonah-prayer');
    await act(async () => {
      fireEvent.press(await screen.findByText(ts.begin));
    });
    fireEvent.changeText(
      await screen.findByPlaceholderText(ts.yourPrayerPlaceholder),
      'oracion de jonas',
    );
    await finishAndSave(1);
    const before = await journal();
    // Control: A is in the journal, once.
    expect(before).toHaveLength(1);
    expect(before[0].title).toBe(TITLE);

    await setPassage('psalm-142');
    expect(await screen.findByText(PSALM_TITLE)).toBeTruthy();
    await toAPrayerBox();
    // B's prayer goes on another verse than A's (index 0): on the same one it
    // would overwrite a `savedNotes` kept from A and hide it.
    if (screen.queryByText('Salmos 142:1')) {
      await act(async () => {
        fireEvent.press(screen.getByText(ts.next));
      });
      expect(await screen.findByText('Salmos 142:2')).toBeTruthy();
    }
    fireEvent.changeText(
      screen.getByPlaceholderText(ts.yourPrayerPlaceholder),
      'oracion del salmo',
    );
    await finishAndSave(2);

    const after = await journal();
    // A's entry is left as it was saved, not rewritten under B's title.
    expect(after.find(e => e.title === TITLE)).toEqual(
      expect.objectContaining({title: TITLE, detail: before[0].detail}),
    );
    const psalm = after.filter(e => e.title === PSALM_TITLE);
    expect(psalm).toHaveLength(1);
    expect(psalm[0].detail).toContain('oracion del salmo');
    expect(psalm[0].detail).not.toContain('oracion de jonas');
    expect(after).toHaveLength(2);
    expect(hookErrors()).toEqual([]);
  });
});
