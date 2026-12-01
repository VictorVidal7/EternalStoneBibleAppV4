/**
 * R9-702 (and R9-701, merged into it) — the Mesa is kept per account (R9-59),
 * and its screen did not know when the account moved.
 *
 * The stores take the key of the account signed in at each call. The screen
 * re-read its notes on a focus or a premium change only, so:
 *
 * - R9-702 — a session that ends on its own with the Mesa in front (the
 *   account deleted or disabled from another device) re-read nothing: the
 *   next keystroke wrote the WHOLE section of the account that left in the
 *   Mesa «sin cuenta» of the phone, and the save the debounce still held
 *   fired under that key too.
 * - R9-701 — the common path (Settings and back, with the Mesa mounted
 *   beneath: measured, S195-sondas/c1-sonda-foco.txt) did re-read the notes,
 *   but the focus re-read only adopts a STORED template: over an entry that
 *   has none, the previous account's template stayed, and the next save
 *   stamped it on the new account's entry.
 *
 * Measured with `renderRouter`: the real Mesa, the real expo-router stack
 * (a tabs group with Settings, as in the app), the real `prepAccount` and
 * notes store over the stateful AsyncStorage mock, the real 700 ms debounce.
 * The account moves the way `AuthProvider` moves it: `setPrepAccount`.
 */
import {Share, Text, TouchableOpacity} from 'react-native';
import {router, Stack, Tabs} from 'expo-router';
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
import {PremiumProvider} from '../src/context/PremiumContext';
import {
  __resetPrepAccountForTests,
  managePrepAccount,
  prepKey,
  prepKeyFor,
  setPrepAccount,
  subscribePrepAccount,
} from '../src/features/study/prepAccount';
import * as prepAccountModule from '../src/features/study/prepAccount';
import {parsePrepNotesMap} from '../src/features/study/prepNotes';
import * as prepNotesStore from '../src/features/study/prepNotesStore';
import * as selfReviewStore from '../src/features/study/prepSelfReviewStore';
import {savePrepNote} from '../src/features/study/prepNotesStore';
import {
  getPrepSelfReview,
  setPrepSelfReviewQuestion,
} from '../src/features/study/prepSelfReviewStore';
import {emitBackupRestored} from '../src/lib/backup/restoreSignal';
import {decodeTogetherParam} from '../src/lib/together/bundle';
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
    // One version installed: «Comparar versiones» offers «Ir a Ajustes».
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = translations.es.prepTable;
const sr = translations.es.prepSelfReview;
const KEY = 'John/3/16';
const MESA_URL = '/features/prep?book=John&chapter=3&startVerse=16';
const BIG_IDEA = p.sections.bigIdea.label;
// `tension` is only in the narrative template, `interpretation` only in the
// expository one (the default).
const NARRATIVE_ONLY = p.sections.tension.label;
const EXPOSITORY_ONLY = p.sections.interpretation.label;
const GO_SETTINGS = p.versionCompareGoToSettings;
const PULPIT_LABEL = p.pulpitEnterButton;

const OF_ANA = 'Idea de Ana';
const OF_ANA_TYPED = 'Idea de Ana, y una tecla';
const OF_NOBODY = 'Idea sin cuenta';
const OF_BETO = 'Idea de Beto';

// Settings, reduced to what a sign-in there does to the Mesa: `AuthProvider`
// tells `prepAccount` the account of the new auth state.
function SettingsStub() {
  return (
    <TouchableOpacity
      accessibilityLabel="entra-beto"
      onPress={() => {
        void setPrepAccount('beto');
      }}>
      <Text>ajustes</Text>
    </TouchableOpacity>
  );
}

function routes() {
  return {
    _layout: () => (
      <PremiumProvider>
        <Stack screenOptions={{headerShown: false}}>
          <Stack.Screen name="(tabs)" />
        </Stack>
      </PremiumProvider>
    ),
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="settings" />
      </Tabs>
    ),
    '(tabs)/index': () => <Text>inicio</Text>,
    '(tabs)/settings': SettingsStub,
    'features/prep/index': PrepTableScreen,
    'features/prep/pulpit': () => <Text>pulpito</Text>,
    'features/prep/illustrations': () => <Text>banco</Text>,
  };
}

async function drain() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

/**
 * Longer than the Mesa's 700 ms debounce (`renderRouter` runs on jest's fake
 * timers), and the write it fires, landed.
 */
async function pastTheDebounce() {
  await act(async () => {
    jest.advanceTimersByTime(900);
  });
  await drain();
}

/** What the disk holds for the passage in `account`'s Mesa (null: «sin cuenta»). */
async function stored(account: string | null) {
  const raw = await AsyncStorage.getItem(prepKeyFor('@prep_notes', account));
  return parsePrepNotesMap(raw)[KEY];
}

function bigIdeaOnScreen() {
  return screen.getByLabelText(BIG_IDEA).props.value;
}

/** The template whose sections are on screen (a name: an element does not print). */
function templateOnScreen() {
  const narrative = screen.queryByLabelText(NARRATIVE_ONLY) !== null;
  const expository = screen.queryByLabelText(EXPOSITORY_ONLY) !== null;
  if (narrative === expository) return narrative ? 'both' : 'neither';
  return narrative ? 'narrative' : 'expository';
}

/**
 * S199 — the reload of an account change held: `getChapterVerseCount` (the
 * first read of `load()`) answers only when released. It is the factory's
 * `jest.fn`, which `restoreAllMocks` leaves as it is: `afterEach` releases
 * it and puts the plain answer back, so a test that fails while holding it
 * does not hang the next ones.
 */
let releaseHeldReloads: (() => void) | null = null;
function holdReloads() {
  const db = require('@lib/database').default;
  let calls = 0;
  const held = new Promise<void>(resolve => {
    releaseHeldReloads = resolve;
  });
  db.getChapterVerseCount.mockImplementation(async () => {
    calls += 1;
    await held;
    return 36;
  });
  return {
    held,
    calls: () => calls,
    release: () => releaseHeldReloads?.(),
  };
}

let routed: ReturnType<typeof renderRouter>;

/** The Mesa on top of the tabs, as the app opens it. */
async function mountMesa() {
  routed = renderRouter(routes(), {initialUrl: '/'});
  await screen.findByText('inicio');
  await act(async () => {
    router.push(MESA_URL as never);
  });
  await screen.findByText('Juan 3:16');
  await screen.findByLabelText(PULPIT_LABEL);
  await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_ANA));
}

/**
 * Ana's Mesa has the passage in the narrative template; the Mesa «sin
 * cuenta» and Beto's have it with no template stored. Ana is signed in.
 */
async function seed() {
  managePrepAccount();
  // The first auth state of the process (it also settles the Mesa written
  // before R9-59: none here).
  await setPrepAccount('ana');
  await savePrepNote(KEY, 'bigIdea', OF_ANA, undefined, 'narrative');
  await setPrepAccount(null);
  await savePrepNote(KEY, 'bigIdea', OF_NOBODY);
  await setPrepAccount('beto');
  await savePrepNote(KEY, 'bigIdea', OF_BETO);
  await setPrepAccount('ana');
  // Control: three Mesas, each under its own key.
  expect(await stored('ana')).toMatchObject({
    sections: {bigIdea: OF_ANA},
    template: 'narrative',
  });
  expect((await stored(null)).sections.bigIdea).toBe(OF_NOBODY);
  expect((await stored(null)).template).toBeUndefined();
  expect((await stored('beto')).sections.bigIdea).toBe(OF_BETO);
  expect((await stored('beto')).template).toBeUndefined();
}

beforeEach(async () => {
  Object.values(mockToast).forEach(fn => fn.mockClear());
  __resetPrepAccountForTests();
  await AsyncStorage.clear();
  await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
  await seed();
});

afterEach(async () => {
  releaseHeldReloads?.();
  releaseHeldReloads = null;
  require('@lib/database').default.getChapterVerseCount.mockImplementation(
    async () => 36,
  );
  jest.restoreAllMocks();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

describe('R9-702 — the session ends on its own with the Mesa in front', () => {
  it('the Mesa shows the new account’s, the pending save goes to the account that left, and the next keystroke is the new one’s', async () => {
    await mountMesa();
    // Control: Ana's template is on screen.
    expect(templateOnScreen()).toBe('narrative');

    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), OF_ANA_TYPED);
    });
    // Control: the debounce still holds it.
    expect((await stored('ana')).sections.bigIdea).toBe(OF_ANA);

    // No focus change, no premium change: only the account.
    await act(async () => {
      await setPrepAccount(null);
    });

    // Pre-fix: the field kept Ana's text.
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));
    // R9-701 — and Ana's template (the entry «sin cuenta» has none stored).
    expect(templateOnScreen()).toBe('expository');
    // What Ana typed last is in HER Mesa, without waiting for the debounce.
    expect((await stored('ana')).sections.bigIdea).toBe(OF_ANA_TYPED);

    await pastTheDebounce();
    // Pre-fix: the pending save fired here, with Ana's section.
    expect((await stored(null)).sections.bigIdea).toBe(OF_NOBODY);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${OF_NOBODY}, y otra tecla`,
      );
    });
    await pastTheDebounce();
    // The keystroke after the change is written over the new account's
    // text, with the template its screen shows.
    expect(await stored(null)).toMatchObject({
      sections: {bigIdea: `${OF_NOBODY}, y otra tecla`},
      template: 'expository',
    });
    expect(await stored('ana')).toMatchObject({
      sections: {bigIdea: OF_ANA_TYPED},
      template: 'narrative',
    });
  }, 60000);

  it('the self-review is the new account’s too', async () => {
    await setPrepSelfReviewQuestion(KEY, 'tensionBeforeResolution', true);
    const progress = (n: number) =>
      sr.progressLabel
        .replace('{{checked}}', String(n))
        .replace('{{total}}', '14');
    await mountMesa();
    await screen.findByText(progress(1));

    await act(async () => {
      await setPrepAccount(null);
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));
    expect(screen.queryByText(progress(1))).toBeNull();
    expect(screen.getByText(progress(0))).toBeTruthy();
  }, 60000);

  it('a read of the new account’s notes that fails shows the error state, not the notes of the account that left', async () => {
    await mountMesa();
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockRejectedValue(new Error('disco'));

    await act(async () => {
      await setPrepAccount(null);
    });
    await screen.findByText(p.error);
    // Pre-fix (a reload that keeps the screen): Ana's notes stayed.
    expect(screen.queryByDisplayValue(OF_ANA) !== null).toBe(false);
    expect(screen.queryByLabelText(BIG_IDEA) !== null).toBe(false);
  }, 60000);

  it('R9-723 — that error offers «Reintentar», and it brings the new account’s notes', async () => {
    await mountMesa();
    const spy = jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockRejectedValue(new Error('disco'));
    await act(async () => {
      await setPrepAccount(null);
    });
    await screen.findByText(p.error);
    // Retrying while the disk still fails: the error again, not Ana's notes.
    await act(async () => {
      fireEvent.press(screen.getByLabelText(translations.es.app.retry));
    });
    await drain();
    expect(screen.getByText(p.error)).toBeTruthy();
    expect(screen.queryByDisplayValue(OF_ANA) !== null).toBe(false);

    spy.mockRestore();
    // Pre-fix: no «Reintentar» on the error state.
    await act(async () => {
      fireEvent.press(screen.getByLabelText(translations.es.app.retry));
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));
    expect(templateOnScreen()).toBe('expository');
  }, 60000);
});

describe('R9-723 — the reload under Settings fails: back on the Mesa, it is asked again', () => {
  it('the focus retries the load: the new account’s notes, never the old one’s', async () => {
    await mountMesa();
    await act(async () => {
      const go = screen.getAllByLabelText(GO_SETTINGS);
      fireEvent.press(go[go.length - 1]);
    });
    await screen.findByText('ajustes');
    const spy = jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockRejectedValue(new Error('disco'));
    await act(async () => {
      fireEvent.press(screen.getByLabelText('entra-beto'));
    });
    await drain();
    spy.mockRestore();

    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    // Pre-fix: the error state stayed (the focus re-read only reads notes).
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_BETO));
    expect(screen.queryByText(p.error)).toBeNull();
    expect(templateOnScreen()).toBe('expository');
  }, 60000);
});

describe('R9-701 — Settings and back: the common path', () => {
  it('another account signs in under the Mesa: back on it, its notes with ITS template', async () => {
    await mountMesa();
    await act(async () => {
      const go = screen.getAllByLabelText(GO_SETTINGS);
      fireEvent.press(go[go.length - 1]);
    });
    await screen.findByText('ajustes');
    // Control: the Mesa is beneath, not in front.
    expect(routed.getPathname()).toBe('/settings');

    await act(async () => {
      fireEvent.press(screen.getByLabelText('entra-beto'));
    });
    await drain();
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    expect(routed.getPathname()).toBe('/features/prep');

    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_BETO));
    // Pre-fix: Ana's narrative template stayed (Beto's entry stores none).
    expect(templateOnScreen()).toBe('expository');

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${OF_BETO}, y una tecla`,
      );
    });
    await pastTheDebounce();
    // Pre-fix: the save stamped Ana's template on Beto's entry.
    expect(await stored('beto')).toMatchObject({
      sections: {bigIdea: `${OF_BETO}, y una tecla`},
      template: 'expository',
    });
    expect(await stored('ana')).toMatchObject({
      sections: {bigIdea: OF_ANA},
      template: 'narrative',
    });
    expect((await stored(null)).sections.bigIdea).toBe(OF_NOBODY);
  }, 60000);

  /**
   * S199 (dM737, the rest of R9-701) — back on the Mesa before the reload
   * of the change lands: the spinner, the header still there. The focus
   * re-read painted Beto's notes, but the template stayed Ana's (the
   * passage whose template is on screen did not move), and «Ilustraciones»
   * in the header flushed Beto's notes with it: Beto's entry, which stores
   * none, got Ana's narrative template.
   */
  it('back before the reload lands: «Ilustraciones» under the spinner never stamps the template of the account that left', async () => {
    await mountMesa();
    expect(templateOnScreen()).toBe('narrative');
    await act(async () => {
      const go = screen.getAllByLabelText(GO_SETTINGS);
      fireEvent.press(go[go.length - 1]);
    });
    await screen.findByText('ajustes');

    // The reload of the change answers only when released.
    const reloads = holdReloads();
    await act(async () => {
      fireEvent.press(screen.getByLabelText('entra-beto'));
    });
    await drain();
    await act(async () => {
      router.back();
    });
    await drain();
    await drain();
    // Control: the reload is out (the spinner), the header is there.
    expect(reloads.calls()).toBeGreaterThan(0);
    expect(screen.queryByLabelText(BIG_IDEA)).toBeNull();
    const entry = screen.getAllByLabelText(
      translations.es.prepIllustrations.entryLabel,
    );

    await act(async () => {
      fireEvent.press(entry[entry.length - 1]);
    });
    await drain();
    // Its flush wrote Beto's notes with HIS entry's template (none stored:
    // the default), and the Mesa went to the bank. Pre-fix: 'narrative'.
    expect(await stored('beto')).toMatchObject({
      sections: {bigIdea: OF_BETO},
      template: 'expository',
    });
    expect(routed.getPathname()).toBe('/features/prep/illustrations');
    expect(await stored('ana')).toMatchObject({
      sections: {bigIdea: OF_ANA},
      template: 'narrative',
    });

    await act(async () => {
      reloads.release();
    });
    await drain();
  }, 60000);
});

/**
 * R9-721 vecino (revisor 12, sonda c) — a template picked on screen is kept
 * over the next load of the same passage (`templateTouchedRef`), but only
 * for the account it was picked in: the reload of an account change sets
 * the new account's entry's template. A coverage test for that existing
 * guard (`touched.account === account` in `load()`): it had none.
 */
describe('R9-721 vecino — a template picked in the account that leaves', () => {
  it('is not kept over the new account’s reload of the same passage', async () => {
    // Ana's entry emptied (an empty write drops it): the picker shows.
    await savePrepNote(KEY, 'bigIdea', '');
    expect(await stored('ana')).toBeUndefined();
    routed = renderRouter(routes(), {initialUrl: '/'});
    await screen.findByText('inicio');
    await act(async () => {
      router.push(MESA_URL as never);
    });
    await screen.findByText('Juan 3:16');
    await screen.findByLabelText(PULPIT_LABEL);
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(''));
    const tpl = p.templates.narrative;
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${tpl.label} — ${tpl.description}`),
      );
    });
    expect(templateOnScreen()).toBe('narrative');

    await act(async () => {
      await setPrepAccount('beto');
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_BETO));
    await drain();
    // Without the guard: 'narrative' (Ana's pick, over Beto's entry, which
    // stores none).
    expect(templateOnScreen()).toBe('expository');

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${OF_BETO}, y una tecla`,
      );
    });
    await pastTheDebounce();
    expect(await stored('beto')).toMatchObject({
      sections: {bigIdea: `${OF_BETO}, y una tecla`},
      template: 'expository',
    });
  }, 60000);
});

describe('R9-702 — signing in keeping the local Mesa, with the Mesa beneath Settings', () => {
  it('back on it, the self-review is re-read too, not only the notes', async () => {
    const progress = (n: number) =>
      sr.progressLabel
        .replace('{{checked}}', String(n))
        .replace('{{total}}', '14');
    // Ana left: the Mesa «sin cuenta» on screen, with a check.
    await setPrepAccount(null);
    await setPrepSelfReviewQuestion(KEY, 'tensionBeforeResolution', true);
    routed = renderRouter(routes(), {initialUrl: '/'});
    await screen.findByText('inicio');
    await act(async () => {
      router.push(MESA_URL as never);
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));
    await screen.findByText(progress(1));
    await act(async () => {
      const go = screen.getAllByLabelText(GO_SETTINGS);
      fireEvent.press(go[go.length - 1]);
    });
    await screen.findByText('ajustes');

    // Carla signs in (the Mesa reloads hers: nothing yet), and THEN the
    // local Mesa joins hers, the way `AuthProvider` does it.
    await act(async () => {
      await setPrepAccount('carla');
    });
    await drain();
    await act(async () => {
      await prepAccountModule.adoptNoAccountPrep('carla');
    });
    await drain();
    // Control: the join brought the notes and the check into Carla's Mesa.
    expect((await stored('carla')).sections.bigIdea).toBe(OF_NOBODY);
    expect((await getPrepSelfReview(KEY)).checkedIds).toEqual({
      tensionBeforeResolution: true,
    });

    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    await pastTheDebounce();
    // The notes came back with the focus re-read.
    expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
    // Pre-fix: «0 de 14», with the check on disk.
    expect(screen.queryByText(progress(0)) !== null).toBe(false);
    expect(screen.queryByText(progress(1)) !== null).toBe(true);
  }, 60000);

  it('a check tapped while that re-read is out is not undone by it', async () => {
    const progress = (n: number) =>
      sr.progressLabel
        .replace('{{checked}}', String(n))
        .replace('{{total}}', '14');
    await mountMesa();
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${sr.showToggle} · ${progress(0)}`),
      );
    });
    const question = sr.questions.tensionBeforeResolution.label;
    await screen.findByLabelText(question);
    await act(async () => {
      const go = screen.getAllByLabelText(GO_SETTINGS);
      fireEvent.press(go[go.length - 1]);
    });
    await screen.findByText('ajustes');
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
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    // Control: back on the Mesa, the focus re-read asked the self-review.
    expect(getSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.press(screen.getByLabelText(question));
    });
    expect(screen.queryByText(progress(1)) !== null).toBe(true);
    await act(async () => {
      release();
    });
    await drain();
    // Without the guard: «0 de 14» (the read from before the tap).
    expect(screen.queryByText(progress(1)) !== null).toBe(true);
    expect((await getPrepSelfReview(KEY)).checkedIds).toEqual({
      tensionBeforeResolution: true,
    });
  }, 60000);

  it('its self-review read, asked before an account change, does not bring the other account’s checks back', async () => {
    const progress = (n: number) =>
      sr.progressLabel
        .replace('{{checked}}', String(n))
        .replace('{{total}}', '14');
    await setPrepSelfReviewQuestion(KEY, 'tensionBeforeResolution', true);
    await mountMesa();
    await screen.findByText(progress(1));
    await act(async () => {
      const go = screen.getAllByLabelText(GO_SETTINGS);
      fireEvent.press(go[go.length - 1]);
    });
    await screen.findByText('ajustes');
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
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    // Control: the focus re-read asked Ana's self-review, and it is held.
    expect(getSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await setPrepAccount(null);
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));
    expect(screen.queryByText(progress(0)) !== null).toBe(true);
    await act(async () => {
      release();
    });
    await drain();
    // Without the account guard: Ana's «1 de 14» over the Mesa «sin cuenta».
    expect(screen.queryByText(progress(0)) !== null).toBe(true);
    expect(screen.queryByText(progress(1)) !== null).toBe(false);
  }, 60000);
});

describe('R9-702 — a re-read asked before the change does not bring the other account’s notes back', () => {
  /**
   * From here on, the next read of the notes answers what it read (Ana's)
   * only when released: a read asked before the change that lands after it.
   */
  function holdNextNotesRead() {
    const realGet = prepNotesStore.getPrepNotes;
    let release!: () => void;
    const held = new Promise<void>(r => {
      release = r;
    });
    let asked = 0;
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementation(async (key, options) => {
        const mine = ++asked;
        const result = await realGet(key, options);
        if (mine === 1) await held;
        return result;
      });
    return {release, asked: () => asked};
  }

  const REREADS = [
    {
      name: 'the focus re-read',
      ask: async () => {
        await act(async () => {
          const go = screen.getAllByLabelText(GO_SETTINGS);
          fireEvent.press(go[go.length - 1]);
        });
        await screen.findByText('ajustes');
        await act(async () => {
          router.back();
        });
        await screen.findByText('Juan 3:16');
      },
    },
    {
      name: 'the re-read after a restore',
      ask: async () => {
        await act(async () => {
          emitBackupRestored();
        });
      },
    },
  ];

  it.each(REREADS)(
    '$name',
    async ({ask}) => {
      await mountMesa();
      const hold = holdNextNotesRead();
      await ask();
      await drain();
      // Control: the re-read was asked, with Ana signed in, and is held.
      expect(hold.asked()).toBe(1);
      expect(bigIdeaOnScreen()).toBe(OF_ANA);

      await act(async () => {
        await setPrepAccount(null);
      });
      await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));
      // Control: the reload read the notes again, past the held one.
      expect(hold.asked()).toBeGreaterThan(1);

      await act(async () => {
        hold.release();
      });
      await drain();
      // Pre-fix: Ana's notes came back over the new account's.
      expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
    },
    60000,
  );
});

/**
 * R9-737 (3) — the passage-move re-read keeps the drafts on screen only if
 * they are of the account it was asked for (`prev.account === accountRun`).
 * Armed by construction (the UI does not move the range under the spinner;
 * `router.setParams` does): Ana typed on 3:16; Beto signs in with every
 * `load()` held; the range goes to 3:16-17 (its re-read held) and back to
 * 3:16, whose re-read, asked for Beto, lands on Ana's typed drafts. Without
 * the guard it kept them: the drafts were still Ana's under Beto, so
 * «Ilustraciones» under the spinner flushed nothing and the Mesa stayed.
 * With it, Beto's notes are the drafts, written with his entry's template.
 */
describe('R9-737 (3) — the re-read of a passage move after an account change', () => {
  it('puts the new account’s notes in the drafts over the typed ones of the account that left', async () => {
    await mountMesa();
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), OF_ANA_TYPED);
    });
    const reloads = holdReloads();
    const realGet = prepNotesStore.getPrepNotes;
    const reads = jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementation(async (key, options) => {
        if (key === 'John/3/16-17') await reloads.held;
        return realGet(key, options);
      });
    await act(async () => {
      await setPrepAccount('beto');
    });
    await drain();
    // Control: the reload of the change is out (the spinner).
    expect(reloads.calls()).toBeGreaterThan(0);
    expect(screen.queryByLabelText(BIG_IDEA)).toBeNull();
    // Control: the pending keystroke went to the account that left.
    expect(await stored('ana')).toMatchObject({
      sections: {bigIdea: OF_ANA_TYPED},
      template: 'narrative',
    });
    const readsBefore = reads.mock.calls.length;

    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    await act(async () => {
      router.setParams({endVerse: '16'} as never);
    });
    await drain();
    await drain();
    // Control: the re-reads of the move (3:16-17, held) and of the move
    // back (3:16) were asked after the change.
    expect(reads.mock.calls.slice(readsBefore).map(([key]) => key)).toEqual([
      'John/3/16-17',
      KEY,
    ]);

    const entry = screen.getAllByLabelText(
      translations.es.prepIllustrations.entryLabel,
    );
    await act(async () => {
      fireEvent.press(entry[entry.length - 1]);
    });
    await drain();
    // Without the guard: the Mesa stayed ('/features/prep') and Beto's
    // entry was not written (no template).
    expect(routed.getPathname()).toBe('/features/prep/illustrations');
    expect(await stored('beto')).toMatchObject({
      sections: {bigIdea: OF_BETO},
      template: 'expository',
    });
    expect(await stored('ana')).toMatchObject({
      sections: {bigIdea: OF_ANA_TYPED},
      template: 'narrative',
    });

    await act(async () => {
      reloads.release();
    });
    await drain();
  }, 60000);
});

/**
 * S199 (dM737b) — the export-format sheet is drawn outside the `ready`
 * block: it stays open over the spinner of an account change. A format
 * picked there before the reload landed built the PDF from the drafts on
 * screen, the account that left's (measured: Ana's narrative outline went
 * to the share sheet with Beto signed in).
 */
describe('R9-702 — the export-format sheet open across an account change', () => {
  it('a format picked before the reload lands exports nothing of the account that left; after it, the new account’s', async () => {
    const print = require('expo-print').printToFileAsync as jest.Mock;
    print.mockClear();
    await mountMesa();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(p.exportPdfLabel));
    });
    await screen.findByText(p.exportFormatManuscriptLabel);

    const reloads = holdReloads();
    await act(async () => {
      await setPrepAccount('beto');
    });
    await drain();
    // Control: the reload is out (the spinner) and the sheet is still open.
    expect(reloads.calls()).toBeGreaterThan(0);
    expect(screen.queryByLabelText(BIG_IDEA)).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByText(p.exportFormatManuscriptLabel));
    });
    await drain();
    // Pre-fix: one PDF, with Ana's outline (her big idea, «Tensión»).
    expect(print).not.toHaveBeenCalled();

    await act(async () => {
      reloads.release();
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_BETO));
    await act(async () => {
      fireEvent.press(screen.getByLabelText(p.exportPdfLabel));
    });
    await act(async () => {
      fireEvent.press(await screen.findByText(p.exportFormatManuscriptLabel));
    });
    await drain();
    expect(print).toHaveBeenCalledTimes(1);
    const {html} = print.mock.calls[0][0];
    expect(html).toContain(OF_BETO);
    expect(html).not.toContain(OF_ANA);
  }, 60000);
});

describe('R9-702 — the handlers of the render before the change write nothing', () => {
  /**
   * The account moves and, before React renders again, `during` runs: the
   * window where the screen still shows the account that left and its
   * handlers are the ones an event reaches.
   */
  async function inTheWindow(expectedOnScreen: string, during: () => void) {
    await act(async () => {
      void setPrepAccount(null);
      // Control: the window. Nothing rendered since the account moved.
      expect(bigIdeaOnScreen()).toBe(expectedOnScreen);
      during();
    });
    await drain();
    await pastTheDebounce();
  }

  it('a keystroke', async () => {
    await mountMesa();
    await inTheWindow(OF_ANA, () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${OF_ANA}, y una tecla tardía`,
      );
    });
    // Pre-fix: the debounce it scheduled fired under the new account's key.
    expect(await stored(null)).toMatchObject({
      sections: {bigIdea: OF_NOBODY},
    });
    expect((await stored(null)).template).toBeUndefined();
    expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
  }, 60000);

  it('a blur', async () => {
    await mountMesa();
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), OF_ANA_TYPED);
    });
    await inTheWindow(OF_ANA_TYPED, () => {
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    // Pre-fix: the blur wrote Ana's section in the Mesa «sin cuenta».
    expect((await stored(null)).sections.bigIdea).toBe(OF_NOBODY);
    expect((await stored(null)).template).toBeUndefined();
    // What she typed is in her Mesa (the pending save, pushed as she left).
    expect((await stored('ana')).sections.bigIdea).toBe(OF_ANA_TYPED);
    expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
  }, 60000);

  it('«Modo púlpito»: its flush writes nothing, and the Mesa stays', async () => {
    await mountMesa();
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), OF_ANA_TYPED);
    });
    await inTheWindow(OF_ANA_TYPED, () => {
      const pulpit = screen.getAllByLabelText(PULPIT_LABEL);
      fireEvent.press(pulpit[pulpit.length - 1]);
    });
    // Pre-fix: the flush wrote Ana's section in the Mesa «sin cuenta».
    expect((await stored(null)).sections.bigIdea).toBe(OF_NOBODY);
    expect((await stored(null)).template).toBeUndefined();
    expect(routed.getPathname()).toBe('/features/prep');
    expect(screen.queryByText('pulpito')).toBeNull();
    expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
  }, 60000);

  it('a check of the self-review', async () => {
    await mountMesa();
    const toggle = `${sr.showToggle} · ${sr.progressLabel
      .replace('{{checked}}', '0')
      .replace('{{total}}', '14')}`;
    await act(async () => {
      fireEvent.press(screen.getByLabelText(toggle));
    });
    const question = sr.questions.tensionBeforeResolution.label;
    await screen.findByLabelText(question);
    await inTheWindow(OF_ANA, () => {
      fireEvent.press(screen.getByLabelText(question));
    });
    // Pre-fix: checked in the self-review of the Mesa «sin cuenta».
    expect((await getPrepSelfReview(KEY)).checkedIds).toEqual({});
    expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
  }, 60000);

  it('«Compartir estudio»: nothing of the account that left goes out; after the render, the new account’s', async () => {
    const share = jest
      .spyOn(Share, 'share')
      .mockImplementation(async () => ({action: Share.sharedAction}));
    /** The notes carried in the link of the `n`-th share. */
    const sharedNotes = (n: number) => {
      const {message} = share.mock.calls[n][0] as {message: string};
      const param = message.split('#d=')[1].split(/\s/)[0];
      const decoded = decodeTogetherParam(param);
      if (!decoded.ok) throw new Error('the link does not decode');
      return (decoded.bundle as {n?: Record<string, string>}).n;
    };
    await mountMesa();
    await inTheWindow(OF_ANA, () => {
      fireEvent.press(
        screen.getByLabelText(translations.es.together.shareStudy),
      );
    });
    // Pre-fix: one share, its link carrying Ana's big idea.
    expect(share).not.toHaveBeenCalled();

    expect(bigIdeaOnScreen()).toBe(OF_NOBODY);
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(translations.es.together.shareStudy),
      );
    });
    expect(share).toHaveBeenCalledTimes(1);
    expect(sharedNotes(0)).toEqual({bigIdea: OF_NOBODY});
  }, 60000);
});

describe('R9-702 — the reload is of the passage on screen now', () => {
  const KEY2 = 'John/3/16-17';
  const RANGE_OF_ANA = 'Rango de Ana';
  const RANGE_OF_BETO = 'Rango de Beto';

  async function storedAt(account: string | null, key: string) {
    const raw = await AsyncStorage.getItem(prepKeyFor('@prep_notes', account));
    return parsePrepNotesMap(raw)[key]?.sections.bigIdea;
  }

  it('the range moved before the change: the new account’s notes of THAT range, and what is typed there goes to it', async () => {
    await setPrepAccount('beto');
    await savePrepNote(KEY2, 'bigIdea', RANGE_OF_BETO);
    await setPrepAccount('ana');
    await savePrepNote(KEY2, 'bigIdea', RANGE_OF_ANA, undefined, 'narrative');
    await mountMesa();
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await screen.findByText('Juan 3:16-17');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(RANGE_OF_ANA));
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${RANGE_OF_ANA}, y una tecla`,
      );
    });

    await act(async () => {
      await setPrepAccount('beto');
    });
    // With the reload of the passage the Mesa opened on (`loadRef` not kept
    // current): «Idea de Beto», the other passage's, under «Juan 3:16-17».
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(RANGE_OF_BETO));
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    // What Ana typed last is in her range.
    expect(await storedAt('ana', KEY2)).toBe(`${RANGE_OF_ANA}, y una tecla`);

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${RANGE_OF_BETO}, y otra`,
      );
    });
    await act(async () => {
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    await pastTheDebounce();
    expect(await storedAt('beto', KEY2)).toBe(`${RANGE_OF_BETO}, y otra`);
    // Nothing crossed: each passage of each account keeps its own.
    expect(await storedAt('beto', KEY)).toBe(OF_BETO);
    expect(await storedAt('ana', KEY)).toBe(OF_ANA);
    expect(await storedAt('ana', KEY2)).toBe(`${RANGE_OF_ANA}, y una tecla`);
    expect(await storedAt(null, KEY)).toBe(OF_NOBODY);
  }, 60000);
});

describe('R9-702 — a restore after an account change', () => {
  it('its re-read paints the drafts with the account signed in: what is typed next is painted and saved in that account’s Mesa', async () => {
    const RESTORED = 'Idea restaurada';
    await mountMesa();
    await act(async () => {
      await setPrepAccount(null);
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_NOBODY));

    // What `importBackup` leaves behind: the file's text in the Mesa signed
    // in, then the signal.
    await savePrepNote(KEY, 'bigIdea', RESTORED);
    await act(async () => {
      emitBackupRestored();
    });
    await drain();
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(RESTORED));

    const typed = `${RESTORED}, y una tecla`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    await pastTheDebounce();
    // With the restore painting an account count from before the change:
    // the keystroke on screen and «Idea restaurada» on disk, silently.
    expect(bigIdeaOnScreen()).toBe(typed);
    expect((await stored(null)).sections.bigIdea).toBe(typed);
    expect((await stored('ana')).sections.bigIdea).toBe(OF_ANA);
  }, 60000);
});

describe('R9-702 — a Mesa that closed stops listening', () => {
  it('it unsubscribes as it unmounts: a later change makes it neither read nor write', async () => {
    const realSubscribe = prepAccountModule.subscribePrepAccount;
    let listening = 0;
    jest
      .spyOn(prepAccountModule, 'subscribePrepAccount')
      .mockImplementation(listener => {
        listening++;
        const stop = realSubscribe(listener);
        return () => {
          listening--;
          stop();
        };
      });
    await mountMesa();
    // Control: the Mesa is the one listener.
    expect(listening).toBe(1);

    await act(async () => {
      router.back();
    });
    await screen.findByText('inicio');
    // Control: the Mesa is gone.
    expect(screen.queryByLabelText(BIG_IDEA)).toBeNull();
    // Without the unsubscribe (the effect's cleanup): 1.
    expect(listening).toBe(0);

    const getSpy = jest.spyOn(prepNotesStore, 'getPrepNotes');
    const saveSpy = jest.spyOn(prepNotesStore, 'savePrepNote');
    await act(async () => {
      await setPrepAccount('beto');
    });
    await drain();
    await pastTheDebounce();
    // Without it, the closed Mesa reloaded for the new account.
    expect(getSpy).not.toHaveBeenCalled();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(await stored('beto')).toMatchObject({sections: {bigIdea: OF_BETO}});
    expect((await stored('ana')).sections.bigIdea).toBe(OF_ANA);
  }, 60000);
});

describe('R9-702 — prepAccount tells that the account moves', () => {
  it('twice per change, around it: the keys are still the leaving account’s in the first, the new one’s in the second', async () => {
    const told: string[] = [];
    const keys: Array<Promise<string>> = [];
    const stop = subscribePrepAccount(moment => {
      told.push(moment);
      keys.push(prepKey('@prep_notes'));
    });
    await setPrepAccount('beto');
    expect(told).toEqual(['leaving', 'changed']);
    expect(await Promise.all(keys)).toEqual([
      '@prep_notes:ana',
      '@prep_notes:beto',
    ]);

    // A state that repeats the account tells nobody.
    await setPrepAccount('beto');
    expect(told).toEqual(['leaving', 'changed']);

    stop();
    await setPrepAccount(null);
    expect(told).toEqual(['leaving', 'changed']);
  });

  it('a listener that throws stops neither the others nor the change', async () => {
    const told: string[] = [];
    const stopBad = subscribePrepAccount(() => {
      throw new Error('listener');
    });
    const stopGood = subscribePrepAccount(moment => told.push(moment));
    try {
      await setPrepAccount(null);
      expect(told).toEqual(['leaving', 'changed']);
      expect(await prepKey('@prep_notes')).toBe('@prep_notes');
    } finally {
      stopBad();
      stopGood();
    }
  });
});
