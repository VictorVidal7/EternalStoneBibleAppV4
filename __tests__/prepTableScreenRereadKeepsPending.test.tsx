/**
 * R9-700 — the Mesa's focus re-read of the notes put what the DISK holds on
 * screen without looking at what the 700 ms debounce still held: the text
 * typed since the last pause left the screen, the debounce then wrote it, and
 * screen and disk disagreed (the next keystroke in that section wrote the
 * section of the screen, without those characters).
 *
 * Two ways in, both measured here with `renderRouter` (the real Mesa, the
 * real focus effect of expo-router, the real notes store, the real debounce):
 *
 * - A premium change: `table` is rebuilt with the same passage key
 *   (`isPremium` is one of its dependencies), and the focus effect, keyed on
 *   `table`, ran again with nothing new to read.
 * - A round trip to another screen and back inside the 700 ms (the header's
 *   «Historial» does not flush the drafts, unlike the bank and the pulpit).
 */
import {Text} from 'react-native';
import {router, Stack} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
  waitFor,
} from 'expo-router/testing-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider, usePremium} from '../src/context/PremiumContext';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import * as prepNotesStore from '../src/features/study/prepNotesStore';
import {getPrepNotes, savePrepNote} from '../src/features/study/prepNotesStore';
import * as selfReviewStore from '../src/features/study/prepSelfReviewStore';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {translations} from '../src/i18n/translations';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: () => null,
}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));
const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn(async () => ({uri: 'file://mock-prep.pdf'})),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
const mockTheme = {
  colors: {
    background: '#000000',
    card: '#111111',
    border: '#222222',
    primary: '#6366f1',
    primaryDark: '#4338ca',
    text: '#ffffff',
    textSecondary: '#cccccc',
    textTertiary: '#999999',
  },
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
jest.mock('@lib/database/originals-download-service', () => ({
  downloadAndImportOriginals: jest.fn(),
  importLocalOriginalsIfPresent: jest.fn(async () => false),
  isOriginalsUpdateAvailable: jest.fn(async () => false),
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn(async (_b: number, _c: number, v: number) => ({
      text: `Texto del versiculo ${v}`,
    })),
    getChapterVerseCount: jest.fn(async () => 36),
    originalsInstalled: jest.fn(async () => false),
  },
}));
jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = translations.es.prepTable;
const KEY = 'John/3/16';
const MESA_URL = '/features/prep?book=John&chapter=3&startVerse=16';
const BIG_IDEA = p.sections.bigIdea.label;
const PULPIT_LABEL = p.pulpitEnterButton;
const HISTORY_FREE = `${translations.es.prepHistory.entryLabel} — ${translations.es.offering.badgeA11y}`;

const SAVED = 'Lo guardado';
const TYPED = 'Lo guardado, y lo tecleado después';

let premium: ReturnType<typeof usePremium>;
function PremiumProbe() {
  premium = usePremium();
  return null;
}

function routes() {
  return {
    _layout: () => (
      <PremiumProvider>
        <PremiumProbe />
        <Stack screenOptions={{headerShown: false}} />
      </PremiumProvider>
    ),
    index: () => <Text>inicio</Text>,
    'features/prep/index': PrepTableScreen,
    'features/prep/history': () => <Text>historial</Text>,
  };
}

async function drain() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

/** Past the 700 ms debounce (`renderRouter` runs on jest's fake timers). */
async function pastTheDebounce() {
  await act(async () => {
    jest.advanceTimersByTime(900);
  });
  await drain();
}

function bigIdeaOnScreen() {
  return screen.getByLabelText(BIG_IDEA).props.value;
}

async function mountMesaAndType() {
  renderRouter(routes(), {initialUrl: MESA_URL});
  await screen.findByText('Juan 3:16');
  await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText(BIG_IDEA), TYPED);
  });
  // Control: the debounce still holds it.
  expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);
}

beforeEach(async () => {
  Object.values(mockToast).forEach(fn => fn.mockClear());
  __resetPrepAccountForTests();
  await AsyncStorage.clear();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await savePrepNote(KEY, 'bigIdea', SAVED, undefined, 'expository');
});

afterEach(async () => {
  jest.restoreAllMocks();
  // The premium flag outlives AsyncStorage.clear().
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

const KEY2 = 'John/3/16-17';
const RANGE_SAVED = 'Lo guardado del rango';

/**
 * The Mesa on 3:16, and the range moved to 3:16-17 with its `load()` held at
 * its first read: the focus re-read (keyed on the passage) has painted the
 * range's notes, and the range's load has not landed. Returns the release.
 */
async function moveTheRangeWithItsLoadHeld() {
  await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED, undefined, 'expository');
  renderRouter(routes(), {initialUrl: MESA_URL});
  await screen.findByText('Juan 3:16');
  await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
  const db = require('@lib/database').default;
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let loadAsked = false;
  let loadResumed = false;
  db.getChapterVerseCount.mockImplementationOnce(async () => {
    loadAsked = true;
    await held;
    loadResumed = true;
    return 36;
  });
  await act(async () => {
    router.setParams({endVerse: '17'} as never);
  });
  await drain();
  // Control: the window. The header is the range's, the focus re-read
  // painted its notes, and the range's load is still held.
  expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
  expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);
  expect(loadAsked).toBe(true);
  expect(loadResumed).toBe(false);
  return {
    releaseTheLoad: async () => {
      // Control (before): the passage card still lists 3:16 alone.
      expect(screen.queryByText('17 Texto del versiculo 17')).toBeNull();
      await act(async () => {
        release();
      });
      await drain();
      expect(loadResumed).toBe(true);
      // Control: the range's load landed (it puts verse 17 on the card).
      await screen.findByText('17 Texto del versiculo 17');
      await drain();
    },
  };
}

describe('R9-168 — the focus re-read files its notes under its own passage', () => {
  it('a keystroke on the range it painted, before the range’s load lands, is saved under the range', async () => {
    const {releaseTheLoad} = await moveTheRangeWithItsLoadHeld();
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${RANGE_SAVED}, y una tecla`,
      );
    });
    await pastTheDebounce();
    // With the re-read keeping the key that was there (3:16's): the range's
    // text and the keystroke, under 3:16.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(
      `${RANGE_SAVED}, y una tecla`,
    );
    await releaseTheLoad();
  }, 60000);
});

describe('R9-713 — a load that lands late does not undo what was typed', () => {
  it('a keystroke on the range the focus re-read painted stays, on screen and on disk, when the range’s load lands', async () => {
    const {releaseTheLoad} = await moveTheRangeWithItsLoadHeld();
    const typed = `${RANGE_SAVED} +`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    // Control: the debounce still holds it (the load will read the disk
    // without it).
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(RANGE_SAVED);

    await releaseTheLoad();
    // Pre-fix: «Lo guardado del rango» (the load's read, from before the
    // keystroke, put back on screen).
    expect(bigIdeaOnScreen()).toBe(typed);

    // One more keystroke, over what the screen shows.
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${typed} y`);
    });
    await pastTheDebounce();
    // Pre-fix: «Lo guardado del rango y» (the « +» gone from the disk too).
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(`${typed} y`);
    expect(bigIdeaOnScreen()).toBe(`${typed} y`);
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);
  }, 60000);
});

describe('R9-700 — what the debounce still holds stays on screen', () => {
  it('a premium change re-reads no notes, and the text typed stays', async () => {
    await mountMesaAndType();
    expect(premium.isPremium).toBe(false);
    const getSpy = jest.spyOn(prepNotesStore, 'getPrepNotes');

    await act(async () => {
      await premium.setPremium(true);
    });
    await drain();
    // Control: the screen did take the change (the pulpit is premium).
    await screen.findByLabelText(PULPIT_LABEL);

    // Pre-fix: «Lo guardado» (the re-read put the disk back on screen).
    expect(bigIdeaOnScreen()).toBe(TYPED);
    // Nothing new to read on a premium change: the passage did not move.
    expect(getSpy).not.toHaveBeenCalled();

    await pastTheDebounce();
    // Screen and disk agree.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);
    expect(bigIdeaOnScreen()).toBe(TYPED);
  }, 60000);

  it('away and back inside the 700 ms: the pending save goes out before the re-read', async () => {
    await mountMesaAndType();

    await act(async () => {
      fireEvent.press(screen.getByLabelText(HISTORY_FREE));
    });
    await screen.findByText('historial');
    // Control: «Historial» pushed nothing to the disk on its way out.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);

    const getSpy = jest.spyOn(prepNotesStore, 'getPrepNotes');
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    // Control: back on the Mesa, the focus re-read was asked.
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Pre-fix: «Lo guardado» on screen, with the typed text still pending.
    expect(bigIdeaOnScreen()).toBe(TYPED);
    // Pushed, not cancelled (R9-648): on disk before the debounce's time.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);

    await pastTheDebounce();
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);
    expect(bigIdeaOnScreen()).toBe(TYPED);
  }, 60000);
});

describe('R9-713 — the focus re-read puts the disk on screen, typed on or not', () => {
  const APPLICATION = p.sections.application.label;
  const BANK_TEXT = 'Ilustración del banco';

  it('back from a screen that wrote in the notes (the bank), what it wrote is on screen, beside what was typed', async () => {
    const {releaseTheLoad} = await moveTheRangeWithItsLoadHeld();
    const typed = `${RANGE_SAVED} +`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    await releaseTheLoad();
    // Control: R9-713 kept the keystroke; the drafts are `edited` from here.
    expect(bigIdeaOnScreen()).toBe(typed);

    await act(async () => {
      fireEvent.press(screen.getByLabelText(HISTORY_FREE));
    });
    await screen.findByText('historial');
    // Another screen (the illustrations bank) inserts in «Aplicación».
    await savePrepNote(KEY2, 'application', BANK_TEXT);
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16-17');
    await drain();
    // With a focus re-read that keeps `edited` drafts (the naive fix of the
    // late re-read that undoes a keystroke): «», the bank's text unseen.
    expect(screen.getByLabelText(APPLICATION).props.value).toBe(BANK_TEXT);
    expect(bigIdeaOnScreen()).toBe(typed);
    expect((await getPrepNotes(KEY2)).sections).toEqual({
      bigIdea: typed,
      application: BANK_TEXT,
    });
  }, 60000);
});

describe('R9-713 — a load keeps what was typed only on its own passage', () => {
  it('typed on 3:16, the range moves, and its load lands before its focus re-read: the range’s notes under its header', async () => {
    await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED, undefined, 'expository');
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    const typed316 = `${SAVED} X`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed316);
    });
    await pastTheDebounce();
    // Control: 3:16's drafts are `edited`, and the disk has the keystroke.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(typed316);

    // The range's FIRST notes read (the focus re-read: asked as the passage
    // moves, before the load reaches its own) answers only when released.
    const realGet = prepNotesStore.getPrepNotes;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let rangeReads = 0;
    let heldLanded = false;
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementation(async (key, options) => {
        const result = await realGet(key, options);
        if (key === KEY2 && ++rangeReads === 1) {
          await held;
          heldLanded = true;
        }
        return result;
      });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    // Control: the range's load landed (verse 17 on the card), its focus
    // re-read is still held.
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(rangeReads).toBe(2);
    expect(heldLanded).toBe(false);
    // With a load that keeps `edited` drafts of ANY passage: «Lo guardado X»,
    // 3:16's text under the range's header.
    expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);

    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${RANGE_SAVED} +`);
    });
    await pastTheDebounce();
    // And the keystroke went to 3:16, the key of those drafts.
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(
      `${RANGE_SAVED} +`,
    );
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(typed316);

    // R9-719 — the held re-read lands now. It was asked as the passage
    // moved, before the keystroke, with no refocus: it does not take the
    // keystroke off the screen (pre-fix: «Lo guardado del rango»).
    await act(async () => {
      release();
    });
    await drain();
    expect(heldLanded).toBe(true);
    expect(bigIdeaOnScreen()).toBe(`${RANGE_SAVED} +`);
    // And the next keystroke does not take it off the disk.
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${RANGE_SAVED} + y`,
      );
    });
    await pastTheDebounce();
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(
      `${RANGE_SAVED} + y`,
    );
  }, 60000);
});

describe('R9-702 (revisor I) — the self-review the focus re-read brings', () => {
  const sr = translations.es.prepSelfReview;
  const progress = (n: number) =>
    sr.progressLabel
      .replace('{{checked}}', String(n))
      .replace('{{total}}', '14');
  const shows = (n: number) => screen.queryByText(progress(n)) !== null;
  const Q1 = sr.questions.tensionBeforeResolution.label;
  /** What the disk holds (not through the spied `getPrepSelfReview`). */
  const checksOnDisk = async () =>
    (await selfReviewStore.getAllPrepSelfReview())[KEY]?.checkedIds ?? {};

  it('a read of 3:16’s, still out when the range moves, does not paint its checks under the range', async () => {
    await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED, undefined, 'expository');
    await selfReviewStore.setPrepSelfReviewQuestion(KEY, 'oneMovement', true);
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await screen.findByText(progress(1));
    await act(async () => {
      fireEvent.press(screen.getByLabelText(HISTORY_FREE));
    });
    await screen.findByText('historial');
    // From here, the FIRST self-review read answers only when released.
    const realGet = selfReviewStore.getPrepSelfReview;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const keys: string[] = [];
    jest
      .spyOn(selfReviewStore, 'getPrepSelfReview')
      .mockImplementation(async key => {
        keys.push(key);
        const mine = keys.length;
        const result = await realGet(key);
        if (mine === 1) await held;
        return result;
      });
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    // Control: back on the Mesa, the focus re-read asked 3:16's (held).
    expect(keys).toEqual([KEY]);

    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    // Control: the range's own reads (its focus re-read, its load) answered:
    // the range has no checks.
    expect(keys).toEqual([KEY, KEY2, KEY2]);
    expect(shows(0)).toBe(true);

    await act(async () => {
      release();
    });
    await drain();
    // Without `cancelled`: «1 de 14», 3:16's check under «Juan 3:16-17».
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(shows(0)).toBe(true);
    expect(shows(1)).toBe(false);
  }, 60000);

  it('a check tapped while its notes read is out is not undone by the self-review read that follows', async () => {
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${sr.showToggle} · ${progress(0)}`),
      );
    });
    await screen.findByLabelText(Q1);
    await act(async () => {
      fireEvent.press(screen.getByLabelText(HISTORY_FREE));
    });
    await screen.findByText('historial');
    // The next notes read (the focus re-read's) answers only when released.
    const realGetNotes = prepNotesStore.getPrepNotes;
    let releaseNotes!: () => void;
    const notesHeld = new Promise<void>(resolve => {
      releaseNotes = resolve;
    });
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementationOnce(async (key, options) => {
        const result = await realGetNotes(key, options);
        await notesHeld;
        return result;
      });
    const reviewSpy = jest.spyOn(selfReviewStore, 'getPrepSelfReview');
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    // Control: the focus re-read is out, at its notes; no self-review asked.
    expect(reviewSpy).not.toHaveBeenCalled();

    // The tap, with its write still on its way to the disk.
    const realSet = selfReviewStore.setPrepSelfReviewQuestion;
    let releaseWrite!: () => void;
    const writeHeld = new Promise<void>(resolve => {
      releaseWrite = resolve;
    });
    jest
      .spyOn(selfReviewStore, 'setPrepSelfReviewQuestion')
      .mockImplementationOnce(async (...args) => {
        await writeHeld;
        return realSet(...args);
      });
    await act(async () => {
      fireEvent.press(screen.getByLabelText(Q1));
    });
    expect(shows(1)).toBe(true);

    await act(async () => {
      releaseNotes();
    });
    await drain();
    // Control: the self-review was read after the tap, before its write.
    expect(reviewSpy).toHaveBeenCalledTimes(1);
    expect(await checksOnDisk()).toEqual({});
    // With the count of taps taken as the notes land (after the tap): «0 de
    // 14», the read from before the write.
    expect(shows(1)).toBe(true);

    await act(async () => {
      releaseWrite();
    });
    await drain();
    expect(shows(1)).toBe(true);
    expect(await checksOnDisk()).toEqual({tensionBeforeResolution: true});
  }, 60000);
});

describe('R9-702 (revisor N) — the self-review a load brings', () => {
  const sr = translations.es.prepSelfReview;
  const progress = (n: number) =>
    sr.progressLabel
      .replace('{{checked}}', String(n))
      .replace('{{total}}', '14');
  const shows = (n: number) => screen.queryByText(progress(n)) !== null;
  const Q1 = sr.questions.tensionBeforeResolution.label;

  it('a check tapped while a load’s self-review read is out is not undone by it', async () => {
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${sr.showToggle} · ${progress(0)}`),
      );
    });
    await screen.findByLabelText(Q1);
    // The next self-review read answers what it read only when released.
    const realGet = selfReviewStore.getPrepSelfReview;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const getSpy = jest
      .spyOn(selfReviewStore, 'getPrepSelfReview')
      .mockImplementationOnce(async key => {
        const result = await realGet(key);
        await held;
        return result;
      });
    // A premium change rebuilds `table`: a `load()` of the same passage,
    // which re-reads the self-review (and not the notes, R9-558).
    await act(async () => {
      await premium.setPremium(true);
    });
    await drain();
    // Control: the load asked the self-review, and it is held.
    expect(getSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.press(screen.getByLabelText(Q1));
    });
    await drain();
    expect(shows(1)).toBe(true);
    await act(async () => {
      release();
    });
    await drain();
    // Pre-fix: «0 de 14», the read from before the tap, with the check on
    // disk.
    expect(shows(1)).toBe(true);
    expect((await realGet(KEY)).checkedIds).toEqual({
      tensionBeforeResolution: true,
    });
  }, 60000);
});

describe('R9-722 — a check is saved under the passage whose checks are on screen', () => {
  const sr = translations.es.prepSelfReview;
  const progress = (n: number) =>
    sr.progressLabel
      .replace('{{checked}}', String(n))
      .replace('{{total}}', '14');
  const shows = (n: number) => screen.queryByText(progress(n)) !== null;
  const Q1 = sr.questions.tensionBeforeResolution.label;
  const checksOnDisk = async (key: string) =>
    (await selfReviewStore.getAllPrepSelfReview())[key]?.checkedIds ?? {};

  it('tapped in the window of the range, before its checks are read: under 3:16, and then the range’s own checks come', async () => {
    await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED, undefined, 'expository');
    await selfReviewStore.setPrepSelfReviewQuestion(KEY, 'oneMovement', true);
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await screen.findByText(progress(1));
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${sr.showToggle} · ${progress(1)}`),
      );
    });
    await screen.findByLabelText(Q1);

    // The range's self-review reads (its focus re-read's and its load's)
    // answer only when released.
    const realGet = selfReviewStore.getPrepSelfReview;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const keys: string[] = [];
    jest
      .spyOn(selfReviewStore, 'getPrepSelfReview')
      .mockImplementation(async key => {
        keys.push(key);
        const result = await realGet(key);
        if (key === KEY2) await held;
        return result;
      });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    await drain();
    // Control: the window. The range's notes and header, its two
    // self-review reads out (the load waits on its own before it paints the
    // verses), and 3:16's checks still on screen.
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);
    expect(keys).toEqual([KEY2, KEY2]);
    expect(shows(1)).toBe(true);

    await act(async () => {
      fireEvent.press(screen.getByLabelText(Q1));
    });
    await drain();
    // Pre-fix: under the range (`table.passageKey`), whose checks are not
    // the ones on screen.
    expect(await checksOnDisk(KEY2)).toEqual({});
    expect(await checksOnDisk(KEY)).toEqual({
      oneMovement: true,
      tensionBeforeResolution: true,
    });

    await act(async () => {
      release();
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    // C1e's side effect (c16bba7f), pre-fix: neither read painted, 3:16's
    // checks and the tapped one («2 de 14») stayed under the range.
    expect(shows(0)).toBe(true);
    expect(shows(2)).toBe(false);
  }, 60000);
});

describe('R9-721 — a range with no stored template is painted in the default one from the start', () => {
  // `tension` is only in the narrative template, `interpretation` only in
  // the expository one (the default).
  const NARRATIVE_ONLY = p.sections.tension.label;
  const EXPOSITORY_ONLY = p.sections.interpretation.label;
  function templateOnScreen() {
    const narrative = screen.queryByLabelText(NARRATIVE_ONLY) !== null;
    const expository = screen.queryByLabelText(EXPOSITORY_ONLY) !== null;
    if (narrative === expository) return narrative ? 'both' : 'neither';
    return narrative ? 'narrative' : 'expository';
  }

  it('3:16 narrative, the range moves with its load held: what is typed in the range stays in a section on screen', async () => {
    await AsyncStorage.clear();
    await savePrepNote(KEY, 'bigIdea', SAVED, undefined, 'narrative');
    // The range: notes, no template stored.
    await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED);
    expect((await getPrepNotes(KEY2)).template).toBeUndefined();
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    // Control: 3:16's template is on screen.
    expect(templateOnScreen()).toBe('narrative');

    const db = require('@lib/database').default;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let loadResumed = false;
    db.getChapterVerseCount.mockImplementationOnce(async () => {
      await held;
      loadResumed = true;
      return 36;
    });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    // Control: the focus re-read painted the range's notes; its load is held.
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);
    expect(loadResumed).toBe(false);
    // Pre-fix: 'narrative' (3:16's template, kept by the re-read).
    expect(templateOnScreen()).toBe('expository');

    const typed = 'Interpretación tecleada en el rango';
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(EXPOSITORY_ONLY), typed);
    });
    await act(async () => {
      release();
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    expect(loadResumed).toBe(true);
    // The load lands with the same template: nothing moves under the text.
    expect(templateOnScreen()).toBe('expository');
    expect(screen.getByLabelText(EXPOSITORY_ONLY).props.value).toBe(typed);

    await pastTheDebounce();
    expect(await getPrepNotes(KEY2)).toMatchObject({
      sections: {bigIdea: RANGE_SAVED, interpretation: typed},
      template: 'expository',
    });
    expect((await getPrepNotes(KEY)).template).toBe('narrative');
  }, 60000);

  // R9-721 vecino (revisor 8) — an EMPTY range: the user picks a template
  // and types in it while the range's load is out.
  it('an empty range, its load held: the template picked and what is typed in it stay when the load lands', async () => {
    await AsyncStorage.clear();
    await savePrepNote(KEY, 'bigIdea', SAVED, undefined, 'expository');
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    const db = require('@lib/database').default;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let loadResumed = false;
    db.getChapterVerseCount.mockImplementationOnce(async () => {
      await held;
      loadResumed = true;
      return 36;
    });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    // Control: the window (the range's header, its load held, no notes).
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(loadResumed).toBe(false);
    expect(templateOnScreen()).toBe('expository');

    const tpl = p.templates.narrative;
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${tpl.label} — ${tpl.description}`),
      );
    });
    expect(templateOnScreen()).toBe('narrative');
    const typed = 'Tensión tecleada en el rango';
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(NARRATIVE_ONLY), typed);
    });
    await act(async () => {
      release();
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    expect(loadResumed).toBe(true);
    // Pre-fix: 'expository' (the load set the default template), and the
    // tension typed was no longer on screen.
    expect(templateOnScreen()).toBe('narrative');
    expect(screen.getByLabelText(NARRATIVE_ONLY).props.value).toBe(typed);

    await pastTheDebounce();
    // The screen and the disk agree.
    expect(await getPrepNotes(KEY2)).toMatchObject({
      sections: {tension: typed},
      template: 'narrative',
    });
    expect((await getPrepNotes(KEY)).template).toBe('expository');
  }, 60000);

  // R9-721 vecino (revisor 12, P5) — the pick is on an empty range; then a
  // restore brings that range with prose and no stored template (an old
  // entry), before the range's load lands. The pick was made on drafts the
  // restore replaced: it is let go, and the load paints the restored prose
  // in the default template.
  it('an empty range, a template picked, then a restore of that range (prose, no template) before its load: the load paints the restored prose', async () => {
    const {emitBackupRestored} = require('../src/lib/backup/restoreSignal');
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    const db = require('@lib/database').default;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let loadResumed = false;
    db.getChapterVerseCount.mockImplementationOnce(async () => {
      await held;
      loadResumed = true;
      return 36;
    });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    // Control: the window (the range's header, its load held, no notes).
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(loadResumed).toBe(false);
    expect(templateOnScreen()).toBe('expository');

    const tpl = p.templates.narrative;
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${tpl.label} — ${tpl.description}`),
      );
    });
    expect(templateOnScreen()).toBe('narrative');

    // The restore wrote the range: prose in an expository section, no
    // template stored. And it tells.
    const restored = 'Interpretación restaurada';
    await savePrepNote(KEY2, 'interpretation', restored);
    expect((await getPrepNotes(KEY2)).template).toBeUndefined();
    await act(async () => {
      emitBackupRestored();
    });
    await drain();

    await act(async () => {
      release();
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    expect(loadResumed).toBe(true);
    // Pre-fix: 'narrative' (the pick kept over the restored entry), and the
    // restored interpretation hidden.
    expect(templateOnScreen()).toBe('expository');
    expect(screen.getByLabelText(EXPOSITORY_ONLY).props.value).toBe(restored);

    // The next keystroke stamps the template on screen.
    const typed = `${restored}, y una tecla`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(EXPOSITORY_ONLY), typed);
    });
    await pastTheDebounce();
    expect(await getPrepNotes(KEY2)).toMatchObject({
      sections: {interpretation: typed},
      template: 'expository',
    });
  }, 60000);
});

describe('R9-719 — the passage-move re-read keeps only the drafts of its own passage', () => {
  // Revisor 9, M1: the guard `prev.key === key` had no test.
  it('typed on 3:16, the range moves with its load held: the re-read puts the range’s notes under its header, and the next keystroke goes to the range', async () => {
    await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED, undefined, 'expository');
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    const typed316 = `${SAVED} X`;
    // 3:16's drafts are `edited` (the debounce still holds the keystroke).
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed316);
    });
    const db = require('@lib/database').default;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let loadResumed = false;
    db.getChapterVerseCount.mockImplementationOnce(async () => {
      await held;
      loadResumed = true;
      return 36;
    });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    // The window: the range's header, its load held. Without the guard:
    // «Lo guardado X», 3:16's text, under «Juan 3:16-17».
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(loadResumed).toBe(false);
    expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);

    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${RANGE_SAVED} +`);
    });
    await pastTheDebounce();
    // Without the guard the keystroke went to 3:16.
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(
      `${RANGE_SAVED} +`,
    );
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(typed316);

    await act(async () => {
      release();
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    expect(loadResumed).toBe(true);
    expect(bigIdeaOnScreen()).toBe(`${RANGE_SAVED} +`);
  }, 60000);
});

/**
 * R9-737 (revisor 9, hallazgo 2) — `prepTableScreenNotesRefocus` and
 * `prepTableScreenRestoreSignal` measure these two returns with a mocked
 * `useFocusEffect`. Here, the focus of expo-router itself: the Mesa tells a
 * real return (the focus count moves) from a passage move under the focused
 * Mesa, which alone keeps typed drafts (R9-719).
 *
 * The other screen writes with `savePrepNote` and no restore signal: the
 * signal's own re-read repaints the drafts without any focus (R9-602).
 */
describe('R9-737 — a real return puts the disk on screen, typed on or not (expo-router focus)', () => {
  /** Typed on «Idea central», written by the debounce (the drafts stay `edited`), then «Historial». */
  async function typeAndLeave() {
    await mountMesaAndType();
    await pastTheDebounce();
    // Control: on disk, and the field still shows it.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);
    expect(bigIdeaOnScreen()).toBe(TYPED);
    await act(async () => {
      fireEvent.press(screen.getByLabelText(HISTORY_FREE));
    });
    await screen.findByText('historial');
  }

  async function comeBack() {
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
  }

  it('back from the bank, which appended to the section typed on: what it appended is on screen and stays on disk', async () => {
    await typeAndLeave();
    const appended = `${TYPED}\nEl reloj y el relojero`;
    await savePrepNote(KEY, 'bigIdea', appended, undefined, 'expository');
    await comeBack();
    // A Mesa that took the return for a passage move: «Lo guardado, y lo
    // tecleado después», the illustration unseen.
    expect(bigIdeaOnScreen()).toBe(appended);

    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${appended} fin`);
    });
    await pastTheDebounce();
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(`${appended} fin`);
  }, 60000);

  it('back from a restore made meanwhile over the section typed on: the restored text is on screen, and a blur keeps it on disk', async () => {
    await typeAndLeave();
    const restored = 'Lo restaurado';
    await savePrepNote(KEY, 'bigIdea', restored, undefined, 'expository');
    await comeBack();
    // A Mesa that took the return for a passage move: the typed text.
    expect(bigIdeaOnScreen()).toBe(restored);

    await act(async () => {
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    await drain();
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${restored} +`);
    });
    await pastTheDebounce();
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(`${restored} +`);
  }, 60000);
});
