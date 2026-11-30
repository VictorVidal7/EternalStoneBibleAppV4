/**
 * R9-499 — in the prayer journal, the Android back (the form Modal's
 * onRequestClose: the screen does not navigate while the sheet is up) and
 * «Cancelar» dropped a written request — and a written testimony — without
 * asking. The shape of R9-57 / R9-563: «dirty» is the trimmed draft differing
 * from what the sheet opened with; a clean sheet closes at once; «Guardar»
 * still saves without asking. The real journal screen and the real store
 * (AsyncStorage from jest.setup), mounted with `renderRouter`.
 */
import {Modal, Text} from 'react-native';
import {Stack, Tabs} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
  waitFor,
} from 'expo-router/testing-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {translations} from '@/i18n/translations';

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
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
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
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {
  success: jest.fn(),
  info: jest.fn(),
  error: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('@components/insights/TestimonyImageModal', () => ({
  TestimonyImageModal: () => null,
}));

const Journal = require('../app/features/prayer/index').default;
const t = translations.es;
const tp = t.prayer;
const KEY = '@prayer_requests_v1';
const WRITTEN = 'Por la salud de mi hermano';
const TESTIMONY = 'Salió bien de la operación';

function routes() {
  return {
    _layout: () => (
      <Stack screenOptions={{headerShown: false}}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    ),
    '(tabs)/_layout': () => (
      <Tabs screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
      </Tabs>
    ),
    '(tabs)/index': () => <Text>home</Text>,
    'features/prayer/index': Journal,
  };
}
async function storedList() {
  return JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}
async function press(label: string) {
  const els = await screen.findAllByLabelText(label);
  act(() => {
    fireEvent.press(els[els.length - 1]);
  });
}

/** The visible sheet Modal holding a field with this placeholder. */
function sheet(placeholder: string) {
  return screen
    .UNSAFE_getAllByType(Modal)
    .filter(m => m.props.visible)
    .find(m => m.findAll(n => n.props.placeholder === placeholder).length > 0);
}
/** The Android back on the sheet: its Modal's onRequestClose. */
async function androidBack(placeholder: string) {
  const modal = sheet(placeholder);
  expect(modal).toBeDefined();
  await act(async () => {
    modal?.props.onRequestClose();
  });
}
/** «Cancelar» inside the sheet (the screen has other «Cancelar» buttons). */
async function cancelIn(placeholder: string) {
  const modal = sheet(placeholder);
  expect(modal).toBeDefined();
  const cancel = modal!.findAll(
    n => n.props.accessibilityLabel === tp.cancel && !!n.props.onPress,
  );
  await act(async () => {
    fireEvent.press(cancel[0]);
  });
}

const active = {
  id: 'p1',
  title: 'Por mi madre',
  category: 'intercession',
  createdAt: 1000,
  answered: false,
};

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-499 — the request form asks before dropping what was written', () => {
  it('back with a written request asks; «Seguir editando» keeps it, «Descartar» closes', async () => {
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText(tp.empty);
    await press(tp.add);
    fireEvent.changeText(
      await screen.findByPlaceholderText(tp.titlePlaceholder),
      WRITTEN,
    );

    await androidBack(tp.titlePlaceholder);
    await screen.findByText(tp.discardTitle);
    expect(sheet(tp.titlePlaceholder)).toBeDefined();

    await press(t.notes.keepEditing);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(screen.getByDisplayValue(WRITTEN)).toBeTruthy();

    await androidBack(tp.titlePlaceholder);
    await screen.findByText(tp.discardTitle);
    await press(t.notes.discardConfirm);
    await waitFor(() => expect(sheet(tp.titlePlaceholder)).toBeUndefined());
    await flush();
    expect(await storedList()).toHaveLength(0);
  });

  it('«Cancelar» with a written request asks too', async () => {
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText(tp.empty);
    await press(tp.add);
    fireEvent.changeText(
      await screen.findByPlaceholderText(tp.detailPlaceholder),
      'más detalle',
    );

    await cancelIn(tp.titlePlaceholder);
    await screen.findByText(tp.discardTitle);
    expect(sheet(tp.titlePlaceholder)).toBeDefined();
  });

  it('control: back on a blank new form closes at once', async () => {
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText(tp.empty);
    await press(tp.add);
    await screen.findByPlaceholderText(tp.titlePlaceholder);

    await androidBack(tp.titlePlaceholder);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.titlePlaceholder)).toBeUndefined();
  });

  it('editing: untouched closes at once; an edited title asks', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([active]));
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText('Por mi madre');

    await press(tp.editTitle);
    await screen.findByDisplayValue('Por mi madre');
    await cancelIn(tp.titlePlaceholder);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.titlePlaceholder)).toBeUndefined();

    await press(tp.editTitle);
    fireEvent.changeText(
      await screen.findByDisplayValue('Por mi madre'),
      'Por mi madre y mi padre',
    );
    await androidBack(tp.titlePlaceholder);
    await screen.findByText(tp.discardTitle);
  });

  // §8 punto 4 (S196): changing ONLY the type of an edited request counts
  // as written, as the category does in its twin R9-563.
  it('editing: changing only the type asks on back', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([active]));
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText('Por mi madre');

    await press(tp.editTitle);
    await screen.findByDisplayValue('Por mi madre');
    await press(tp.categories.thanksgiving);
    await androidBack(tp.titlePlaceholder);
    await screen.findByText(tp.discardTitle);
    expect(sheet(tp.titlePlaceholder)).toBeDefined();

    await press(t.notes.discardConfirm);
    await waitFor(() => expect(sheet(tp.titlePlaceholder)).toBeUndefined());
    await flush();
    expect((await storedList())[0].category).toBe('intercession');
  });

  it('editing: changing only the type asks on «Cancelar» too', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([active]));
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText('Por mi madre');

    await press(tp.editTitle);
    await screen.findByDisplayValue('Por mi madre');
    await press(tp.categories.thanksgiving);
    await cancelIn(tp.titlePlaceholder);
    await screen.findByText(tp.discardTitle);
    expect(sheet(tp.titlePlaceholder)).toBeDefined();
  });

  it('editing: the type changed and put back closes at once', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([active]));
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText('Por mi madre');

    await press(tp.editTitle);
    await screen.findByDisplayValue('Por mi madre');
    await press(tp.categories.thanksgiving);
    await press(tp.categories.intercession);
    await androidBack(tp.titlePlaceholder);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.titlePlaceholder)).toBeUndefined();
  });

  // The type counts only when editing: a new request with no title cannot
  // be saved, so changing only its type leaves nothing to keep.
  it('adding: changing only the type closes at once (back and «Cancelar»)', async () => {
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText(tp.empty);
    const typeChosen = () =>
      sheet(tp.titlePlaceholder)!.findAll(
        n =>
          n.props.accessibilityLabel === tp.categories.thanksgiving &&
          n.props.accessibilityState?.selected === true,
      ).length > 0;

    await press(tp.add);
    await screen.findByPlaceholderText(tp.titlePlaceholder);
    await press(tp.categories.thanksgiving);
    expect(typeChosen()).toBe(true);
    await androidBack(tp.titlePlaceholder);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.titlePlaceholder)).toBeUndefined();

    await press(tp.add);
    await screen.findByPlaceholderText(tp.titlePlaceholder);
    await press(tp.categories.thanksgiving);
    expect(typeChosen()).toBe(true);
    await cancelIn(tp.titlePlaceholder);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.titlePlaceholder)).toBeUndefined();
  });

  it('control: «Guardar» saves without asking', async () => {
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText(tp.empty);
    await press(tp.add);
    fireEvent.changeText(
      await screen.findByPlaceholderText(tp.titlePlaceholder),
      WRITTEN,
    );
    await press(tp.save);
    await waitFor(async () => expect(await storedList()).toHaveLength(1));
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.titlePlaceholder)).toBeUndefined();
  });
});

describe('R9-499 — the testimony sheet asks before dropping what was written', () => {
  it('back with a written testimony asks; «Descartar» closes and nothing is answered', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([active]));
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText('Por mi madre');

    await press(tp.markAnswered);
    fireEvent.changeText(
      await screen.findByPlaceholderText(tp.answeredNotePlaceholder),
      TESTIMONY,
    );

    await androidBack(tp.answeredNotePlaceholder);
    await screen.findByText(tp.discardTitle);
    await press(t.notes.keepEditing);
    expect(screen.getByDisplayValue(TESTIMONY)).toBeTruthy();

    await cancelIn(tp.answeredNotePlaceholder);
    await screen.findByText(tp.discardTitle);
    await press(t.notes.discardConfirm);
    await waitFor(() =>
      expect(sheet(tp.answeredNotePlaceholder)).toBeUndefined(),
    );
    await flush();
    expect((await storedList())[0].answered).toBe(false);
  });

  it('control: back with no testimony written closes at once', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([active]));
    renderRouter(routes(), {initialUrl: '/features/prayer'});
    await screen.findByText('Por mi madre');

    await press(tp.markAnswered);
    await screen.findByPlaceholderText(tp.answeredNotePlaceholder);
    await androidBack(tp.answeredNotePlaceholder);
    expect(screen.queryByText(tp.discardTitle)).toBeNull();
    expect(sheet(tp.answeredNotePlaceholder)).toBeUndefined();
  });
});
