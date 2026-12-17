/**
 * R9-953 F2 (S235) — the note field's height limit with the keyboard up.
 *
 * Review of D13 (revision-D13.md, F2): the field was capped at 35 % of the
 * WINDOW's height, and the window does not get shorter when the keyboard
 * opens. On the emulator of the captures (427×952 dp, 555 dp above the
 * keyboard) the field could be 333 dp tall while the scrolling body under
 * the sheet's cap was only 302 dp (Yoga simulation, informe-D13). The
 * autofocused field then filled the whole visible body, and on Android a
 * drag that starts on a multiline field that can still scroll never moves
 * its parent (`ReactEditText`), so the passage and the verse chips were out
 * of reach until the keyboard was closed.
 *
 * Now the field is capped against the height the sheet really has: the
 * overlay (the KeyboardAvoidingView), which the keyboard shortens. Jest lays
 * nothing out, so the test gives the overlay its height by hand, through the
 * KeyboardAvoidingView's own layout handler (the path a device takes), and
 * reads the field's limit.
 *
 * Lo REAL: the sheet and React Native's KeyboardAvoidingView. Lo sustituido:
 * theme, language, version, router, haptics, icons, the share-image modal,
 * the window size (set to the emulator's).
 */
import {Dimensions, KeyboardAvoidingView, StyleSheet} from 'react-native';
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import type {ReactTestInstance} from 'react-test-renderer';
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';
import {translations} from '../src/i18n/translations';
import {NOTE_MAX_CHARS} from '../src/lib/limits/syncedFieldCaps';

const mockColors = new Proxy({}, {get: () => '#123456'});
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
// R9-159: un solo router simulado, estable entre llamadas.
const mockRouter = {push: jest.fn()};
jest.mock('expo-router', () => ({useRouter: () => mockRouter}));
jest.mock('../src/components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));

const t = translations.es;

// The emulator of the captures (c1-teclado / c1-sin-teclado).
const WINDOW = {width: 427, height: 952};
const WITH_KEYBOARD = 555; // the overlay's height above the keyboard
// The scrolling body with the keyboard up and a note over the cap: the
// sheet's cap is 92 % of the overlay (511 dp), and the header, the cap
// notice and «Guardar» stay outside the body. Yoga simulation of this same
// sheet (informe-D16): 260 dp of body.
const BODY_WITH_KEYBOARD = 260;
// A strip of the body that the field does not cover, wide enough for a
// thumb to drag the body to the passage and the chips (48 dp: the minimum
// touch target of Material and of the app's own buttons).
const THUMB = 48;

const original = Dimensions.get('window');
beforeEach(() =>
  act(() => {
    Dimensions.set({
      window: {...original, ...WINDOW},
      screen: {...original, ...WINDOW},
    });
  }),
);
afterEach(() =>
  act(() => {
    Dimensions.set({window: original, screen: original});
  }),
);

const longNote = (len: number) => {
  const line = 'Linea de una nota de prueba, ver Romanos 8:28 y Salmos 23:1.\n';
  return line.repeat(Math.ceil(len / line.length)).slice(0, len);
};

const renderSheet = (value: string) =>
  render(
    <NoteEditorModal
      visible
      verseReference="Juan 3:16"
      verseText="Porque de tal manera..."
      value={value}
      initialValue=""
      onChangeText={jest.fn()}
      onSave={jest.fn()}
      onClose={jest.fn()}
    />,
  );

/** The overlay as the device lays it out: the KeyboardAvoidingView's view. */
const overlayView = (): ReactTestInstance => {
  const kav = screen.UNSAFE_getByType(KeyboardAvoidingView);
  return kav.find(n => typeof n.type === 'string');
};

/** The overlay gets `height` dp, through the KeyboardAvoidingView's handler. */
const layOutOverlay = async (height: number) => {
  await act(async () => {
    fireEvent(overlayView(), 'layout', {
      persist: () => {},
      nativeEvent: {layout: {x: 0, y: 0, width: WINDOW.width, height}},
    });
  });
};

const fieldLimit = () => {
  const field = screen.getByPlaceholderText(t.notes.placeholder);
  return (StyleSheet.flatten(field.props.style) as {maxHeight: number})
    .maxHeight;
};

it('a long note with the keyboard up: the field leaves a strip of the body to reach the passage and the chips', async () => {
  renderSheet(longNote(NOTE_MAX_CHARS + 10));
  // Without the keyboard: the field is limited as before (35 % of 952).
  await layOutOverlay(WINDOW.height);
  expect(fieldLimit()).toBe(333);
  // The keyboard opens and the overlay gets shorter.
  await layOutOverlay(WITH_KEYBOARD);
  expect(fieldLimit()).toBeLessThanOrEqual(BODY_WITH_KEYBOARD - THUMB);
  // The keyboard closes: the field is as tall as before again.
  await layOutOverlay(WINDOW.height);
  expect(fieldLimit()).toBe(333);
});

it('before the first layout the field is limited by the window, as before', () => {
  renderSheet(longNote(NOTE_MAX_CHARS + 10));
  expect(fieldLimit()).toBe(333);
});

it('a very short overlay never takes the field under its minimum height', async () => {
  renderSheet(longNote(NOTE_MAX_CHARS + 10));
  await layOutOverlay(300);
  const field = screen.getByPlaceholderText(t.notes.placeholder);
  const {minHeight} = StyleSheet.flatten(field.props.style) as {
    minHeight: number;
  };
  expect(fieldLimit()).toBe(minHeight);
});

// Review of D16 (S235). The rows above take the keyboard-up overlay (555 dp)
// and the body (260 dp) from a Yoga simulation. These take them from the
// emulator, MEASURED in session 235 without this fix (AVD-A, informe-A §2
// and §4, Pixel 9 Pro, Gboard): what the body measured under the sheet's
// cap with a note of 100 000 characters and the keyboard up. The body does
// not depend on the field there (the sheet is at its cap, or at its
// minHeight on the short screen), so it stays the same with this fix.
// (D18, S236: on the short screen the sheet now fits the overlay and is
// 400 dp, so the body is 186 dp and the field 110: see
// noteEditorModalShortScreenKeyboard.test.tsx.)
describe('the screens measured on the emulator (S235, AVD-A)', () => {
  const setWindowHeight = (height: number) =>
    act(() => {
      Dimensions.set({
        window: {...original, ...WINDOW, height},
        screen: {...original, ...WINDOW, height},
      });
    });

  it.each([
    // window, overlay with the keyboard, body measured with the keyboard
    {window: 952, overlay: 616, body: 352},
    // `wm size 1280x2300`: the overlay is under the sheet's minHeight (F1)
    {window: 767, overlay: 435, body: 236},
  ])(
    'window $window dp, keyboard up (overlay $overlay dp): the field leaves a thumb of the $body dp body',
    async ({window, overlay, body}) => {
      setWindowHeight(window);
      renderSheet(longNote(100000));
      await layOutOverlay(window);
      expect(fieldLimit()).toBe(Math.round(window * 0.35));
      await layOutOverlay(overlay);
      expect(fieldLimit()).toBeLessThanOrEqual(body - THUMB);
    },
  );
});

it('a layout of 0 dp (a collapsed overlay) leaves the field as it was; any real height counts', async () => {
  renderSheet(longNote(NOTE_MAX_CHARS + 10));
  await layOutOverlay(616);
  const withKeyboard = fieldLimit();
  expect(withKeyboard).toBe(216);
  await layOutOverlay(0);
  expect(fieldLimit()).toBe(withKeyboard);
  // A landscape phone with the keyboard up: a low overlay still counts.
  await layOutOverlay(100);
  const {minHeight} = StyleSheet.flatten(
    screen.getByPlaceholderText(t.notes.placeholder).props.style,
  ) as {minHeight: number};
  expect(fieldLimit()).toBe(minHeight);
});

it('an overlay taller than the window never makes the field taller than before', async () => {
  renderSheet(longNote(NOTE_MAX_CHARS + 10));
  await layOutOverlay(WINDOW.height + 300);
  expect(fieldLimit()).toBe(333);
});
