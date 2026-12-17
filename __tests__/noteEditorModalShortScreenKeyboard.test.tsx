/**
 * R9-953 F1 (S236) — the verse note sheet on a short screen with the
 * keyboard up.
 *
 * Measured on the emulator in session 235 (AVD-A, informe-A §4; AVD-C §3):
 * at 767 dp of height (`wm size 1280x2300`, Gboard up) the overlay above the
 * keyboard is 435 dp, under the sheet's `minHeight: 450`. The minimum beat
 * the sheet's cap (92 % of the overlay), the sheet grew past the overlay at
 * the top, and the title and the X sat under the status bar, where two taps
 * on the X did nothing. Now the minimum gives way to the cap, and what the
 * sheet gives up comes out of the note field, so the strip of the body that
 * the field leaves (to drag to the passage and the chips, F2) is not eaten.
 *
 * Jest lays nothing out. The overlay gets its height by hand, through the
 * KeyboardAvoidingView's own layout handler (as in
 * noteEditorModalFieldCapKeyboard.test.tsx), and the test reads the sheet's
 * and the field's height limits. From them it works out, with Yoga's rules
 * (a minHeight beats a maxHeight; a long note fills both the sheet's cap
 * and the field's), where the sheet starts and how tall the body is, using
 * the parts MEASURED on the emulator (constants below).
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
import {NOTE_MAX_CHARS, capNotice} from '../src/lib/limits/syncedFieldCaps';
import {sheetOf} from './helpers/sheetHeight';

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

// MEASURED on the emulator (S235, Pixel 9 Pro, density 480; dp = px / 3).
// The status bar: 0–156 px (informe-A §4, informe-D §1).
const STATUS_BAR = 52;
// The X's top edge under the sheet's top edge: 36 dp (informe-D, «Umbral»).
const X_BELOW_SHEET_TOP = 36;
// The title's top edge under the sheet's top edge: 32 dp, the sheet's
// padding (informe-A §2, informe-C, informe-D; revisor D18). The title clears
// the status bar only if the sheet starts 20 dp down or more: the overlay
// starts at y = 0, under the status bar, so «the sheet fits the overlay» is
// not enough on its own.
const TITLE_BELOW_SHEET_TOP = 32;
// What the cap notice takes from the body when it shows (a note over
// 200 000): the notice and its 8 dp margin. MEASURED at 952 dp with the
// keyboard up: the body went from 352 to 309 dp (informe-A §1).
const CAP_NOTICE = 352 - 309;
// What the sheet holds outside its scrolling body (padding, header, gap,
// «Guardar»), with no cap notice: 450 dp of sheet − 236 dp of body at
// 767 dp with the keyboard up (informe-A §4, informe-C §3).
const SHEET_FIXED = 450 - 236;
// A strip of the body that the field does not cover, wide enough for a
// thumb to drag the body to the passage and the chips (48 dp: the minimum
// touch target of Material and of the app's own buttons).
const THUMB = 48;

const original = Dimensions.get('window');
const setWindow = (width: number, height: number) =>
  act(() => {
    Dimensions.set({
      window: {...original, width, height},
      screen: {...original, width, height},
    });
  });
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
      verseReference="Salmos 23:4"
      verseText="Aunque ande en valle de sombra de muerte..."
      value={value}
      initialValue=""
      onChangeText={jest.fn()}
      onSave={jest.fn()}
      onClose={jest.fn()}
    />,
  );

const overlayView = (): ReactTestInstance => {
  const kav = screen.UNSAFE_getByType(KeyboardAvoidingView);
  return kav.find(n => typeof n.type === 'string');
};

/** The overlay gets `height` dp, through the KeyboardAvoidingView's handler. */
const layOutOverlay = async (width: number, height: number) => {
  await act(async () => {
    fireEvent(overlayView(), 'layout', {
      persist: () => {},
      nativeEvent: {layout: {x: 0, y: 0, width, height}},
    });
  });
};

type Limits = {minHeight: number | string; maxHeight: number | string};
const limitsOf = (n: ReactTestInstance) =>
  StyleSheet.flatten(n.props.style) as Limits;
/**
 * A limit in dp as Yoga resolves it against the overlay: a number, or a
 * share of the overlay (D23: the sheet's minimum is a share while no
 * keyboard is on the overlay). Rounded to 0.001 dp, under a pixel.
 */
const dpOf = (v: number | string, overlay: number) => {
  if (typeof v === 'number') return v;
  const m = /^(\d+(?:\.\d+)?)%$/.exec(v);
  if (!m) throw new Error(`a limit of ${v}`);
  return Math.round(((Number(m[1]) * overlay) / 100) * 1000) / 1000;
};

/**
 * Where the sheet and its body land with a long note (it fills the sheet's
 * cap and the field's), as Yoga lays them out: a minHeight beats a
 * maxHeight, and a percentage is of the overlay.
 */
const laidOut = (overlay: number) => {
  const sheet = limitsOf(sheetOf(screen.getByText('Salmos 23:4')));
  const field = limitsOf(screen.getByPlaceholderText(t.notes.placeholder));
  const pct = /^(\d+(?:\.\d+)?)%$/.exec(String(sheet.maxHeight));
  if (!pct) throw new Error(`the sheet's cap is ${sheet.maxHeight}`);
  const sheetCapPct = Number(pct[1]);
  const sheetMin = dpOf(sheet.minHeight, overlay);
  const sheetHeight = Math.max(sheetMin, (overlay * sheetCapPct) / 100);
  const fieldHeight = Math.max(
    field.minHeight as number,
    field.maxHeight as number,
  );
  const body = sheetHeight - SHEET_FIXED;
  return {
    sheetTop: overlay - sheetHeight,
    xTop: overlay - sheetHeight + X_BELOW_SHEET_TOP,
    titleTop: overlay - sheetHeight + TITLE_BELOW_SHEET_TOP,
    sheetCapPct,
    fieldMin: field.minHeight as number,
    fieldMax: field.maxHeight as number,
    sheetMin,
    strip: Math.round(body - fieldHeight),
    stripWithNotice: Math.round(body - CAP_NOTICE - fieldHeight),
  };
};

describe('767 dp with the keyboard up (overlay 435 dp, measured)', () => {
  it('the sheet fits the overlay: the title and the X are under the status bar, not behind it', async () => {
    setWindow(427, 767);
    renderSheet(longNote(100000));
    await layOutOverlay(427, 767);
    await layOutOverlay(427, 435);
    const at = laidOut(435);
    expect(at.sheetTop).toBeGreaterThanOrEqual(0);
    expect(at.xTop).toBeGreaterThanOrEqual(STATUS_BAR);
    // Revisor D18 (A1): the title too, not only the X.
    expect(at.titleTop).toBeGreaterThanOrEqual(STATUS_BAR);
  });

  it('and the field still leaves a thumb of the body to reach the passage and the chips (F2)', async () => {
    setWindow(427, 767);
    renderSheet(longNote(100000));
    await layOutOverlay(427, 767);
    await layOutOverlay(427, 435);
    const at = laidOut(435);
    expect(at.strip).toBeGreaterThanOrEqual(THUMB);
    // The numbers chosen: a sheet of 400 dp (92 % of 435), a field of
    // 110 dp (it gives up the 50 dp the sheet gave up), and the strip of
    // 76 dp the emulator showed with the sheet at 450 (informe-C §3).
    expect([at.sheetMin, at.fieldMin, at.fieldMax, at.strip]).toEqual([
      400, 110, 110, 76,
    ]);
  });

  it('the keyboard closes: the sheet and the field are as before (767 dp, overlay 767)', async () => {
    setWindow(427, 767);
    renderSheet(longNote(100000));
    await layOutOverlay(427, 435);
    await layOutOverlay(427, 767);
    const at = laidOut(767);
    expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, 268]);
    expect(at.sheetCapPct).toBe(92);
  });

  // Revisor D18: with the cap notice showing (a note of 200 001), the strip
  // is the 33 dp D16 left there (450 − 214 − 43 − 160): this fix keeps it,
  // it does not reach 48. (The 41 of informe-D18 left out the notice's 8 dp
  // margin.)
  it('with the cap notice showing, the strip stays the 33 dp of D16', async () => {
    setWindow(427, 767);
    renderSheet(longNote(NOTE_MAX_CHARS + 1));
    await layOutOverlay(427, 767);
    await layOutOverlay(427, 435);
    expect(
      screen.getByText(
        capNotice(
          t.notes.tooLong,
          {count: NOTE_MAX_CHARS + 1, max: NOTE_MAX_CHARS},
          'es',
        ),
      ),
    ).toBeTruthy();
    expect(laidOut(435).stripWithNotice).toBe(450 - SHEET_FIXED - 43 - 160);
  });
});

// The screens where F1 did not happen: nothing changes there.
it.each([
  // window (w × h), overlay with the keyboard, field limit before this fix
  {w: 360, h: 800, overlay: 501, field: 175}, // informe-D, 360×800 dp
  {w: 427, h: 952, overlay: 616, field: 216}, // informe-A/C, Pixel 9 Pro
  {w: 360, h: 800, overlay: 800, field: 280}, // no keyboard
  {w: 427, h: 952, overlay: 952, field: 333}, // no keyboard
])(
  '$w×$h dp, overlay $overlay dp: the sheet and the field are as before',
  async ({w, h, overlay, field}) => {
    setWindow(w, h);
    renderSheet(longNote(100000));
    await layOutOverlay(w, h);
    await layOutOverlay(w, overlay);
    const at = laidOut(overlay);
    expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, field]);
    // Revisor D18 (A7): the sheet's cap is the 92 % it was.
    expect(at.sheetCapPct).toBe(92);
    expect(at.xTop).toBeGreaterThanOrEqual(STATUS_BAR);
  },
);

it('817 dp with the keyboard up (overlay 485 dp, measured): the sheet gives up 4 dp to fit its cap, the field the same 4, and the strip is as before', async () => {
  // informe-A §4 (`wm size 1280x2450`): the sheet was 450 dp, over its cap
  // of 446 (92 % of 485), with the X still clear of the status bar.
  setWindow(427, 817);
  renderSheet(longNote(100000));
  await layOutOverlay(427, 817);
  await layOutOverlay(427, 485);
  const at = laidOut(485);
  expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([446, 156, 166]);
  // Before: 450 − 214 − 170 (35 % of 485) = 66 dp.
  expect(at.strip).toBe(66);
  expect(at.xTop).toBeGreaterThanOrEqual(STATUS_BAR);
});

it('before the first layout the sheet keeps its minimum of 450 dp', () => {
  setWindow(427, 767);
  renderSheet('');
  const at = laidOut(767);
  expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, 268]);
});

it('a very short overlay: the sheet still fits, and the field stops at its floor', async () => {
  setWindow(427, 767);
  renderSheet(longNote(100000));
  // 300 dp: a short phone with a tall keyboard, or a landscape one.
  await layOutOverlay(427, 300);
  const at = laidOut(300);
  expect(at.sheetTop).toBeGreaterThanOrEqual(0);
  expect(at.sheetMin).toBe(276); // 92 % of 300
  // Revisor D18 (A1): the 8 % left above it (24 dp) still clears the title.
  expect(at.titleTop).toBeGreaterThanOrEqual(STATUS_BAR);
  expect([at.fieldMin, at.fieldMax]).toEqual([96, 96]);
});

it('for every overlay from 200 to 1000 dp the sheet fits and the field never shrinks', async () => {
  setWindow(427, 1000);
  renderSheet(longNote(100000));
  let lastField = 0;
  for (let overlay = 200; overlay <= 1000; overlay += 7) {
    await layOutOverlay(427, overlay);
    const at = laidOut(overlay);
    expect(at.sheetTop).toBeGreaterThanOrEqual(0);
    // The minimum never beats the cap, not even by a fraction of a dp.
    expect(at.sheetMin).toBeLessThanOrEqual((overlay * at.sheetCapPct) / 100);
    expect(at.fieldMin).toBeLessThanOrEqual(at.fieldMax);
    // A taller overlay never makes the field shorter.
    expect(at.fieldMax).toBeGreaterThanOrEqual(lastField);
    lastField = at.fieldMax;
  }
});

// D23 (a reader's calculation, not fixed here): with a long note the sheet
// sits at its cap, so its top is 8 % of the overlay down and the title
// 32 dp under that: 0.08 × overlay + 32. The lower limit of this fix (F1):
// under an overlay of 250 dp the title goes back under a 52 dp status bar
// (0.08 × 250 + 32 = 52), and under ~233 dp «Guardar» falls off too (the
// fixed parts of the sheet, ~214 dp, pass the 92 % cap). The app is
// portrait, so only a split screen or a very tall keyboard gets there.
it('the title sits at 8 % of the overlay plus 32 dp, under the status bar from 250 dp up (and not below)', async () => {
  setWindow(427, 1000);
  renderSheet(longNote(100000));
  for (let overlay = 200; overlay <= 1000; overlay += 7) {
    await layOutOverlay(427, overlay);
    const at = laidOut(overlay);
    expect(at.titleTop).toBeCloseTo(0.08 * overlay + TITLE_BELOW_SHEET_TOP, 6);
    expect(at.titleTop >= STATUS_BAR).toBe(overlay >= 250);
  }
});
