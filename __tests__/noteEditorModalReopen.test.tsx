/**
 * R9-953 (S236, D23) — the verse note sheet when it opens again.
 *
 * Seen on the emulator with D18 (informe-F1-d18 §2.1, screenrecord strips):
 * on opening the sheet again, for ~0,4-0,8 s the sheet showed a height that
 * was not the overlay's. At 767 dp, once the keyboard rose, the sheet was
 * pushed up with the title and the X above the screen; at 952 dp the field
 * came out tall (~9 lines) and the chips were out of view. Then it settled.
 *
 * Two reasons, both fixed in NoteEditorModal:
 * 1. The component stays mounted between openings (the reader only flips
 *    `visible`) and kept the overlay height of the opening before. Until the
 *    new overlay's first layout, the sheet was sized for that old height.
 *    Now a new opening starts from the window's height, as the first does.
 * 2. When the keyboard rises, the overlay shrinks on the native side first
 *    and the component learns it one render later. A minimum in dp measured
 *    against the taller overlay beat the sheet's cap (in Yoga a minHeight
 *    beats a maxHeight) and the sheet grew past the overlay at the top: the
 *    F1 picture, for as long as that render took. Now, while no keyboard is
 *    on the overlay, the minimum is a share of the overlay, so Yoga shrinks
 *    it with the overlay.
 *
 * Jest lays nothing out. The overlay gets its height by hand, through the
 * KeyboardAvoidingView's own layout handler, and the test reads the sheet's
 * and the field's limits as Yoga resolves them (a percentage is of the
 * overlay; a minHeight beats a maxHeight), as in
 * noteEditorModalShortScreenKeyboard.test.tsx. «Before the new layout» is
 * the frame the native side draws with an overlay that the component has not
 * been told about: `laidOut(<that overlay>)` with no `layOutOverlay` for it.
 *
 * Lo REAL: the sheet and React Native's KeyboardAvoidingView. Lo sustituido:
 * theme, language, version, router, haptics, icons, the share-image modal,
 * the window size (set to the emulator's).
 */
import React from 'react';
import {Dimensions, KeyboardAvoidingView, StyleSheet} from 'react-native';
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import type {ReactTestInstance} from 'react-test-renderer';
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';
import {translations} from '../src/i18n/translations';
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
// Revisor D23 — the share-image modal sits inside the overlay and renders
// with every commit of the sheet; its stand-in runs `mockOnCommit.fn` in the
// layout phase (after the tree is updated, before any passive effect), so a
// row can read what a drawn frame would be sized for.
const mockOnCommit: {fn: null | (() => void)} = {fn: null};
jest.mock('../src/components/reading/NoteImageModal', () => {
  const {useLayoutEffect} = require('react');
  return {
    NoteImageModal: () => {
      useLayoutEffect(() => {
        mockOnCommit.fn?.();
      });
      return null;
    },
  };
});

const t = translations.es;

// MEASURED on the emulator (S235/S236, Pixel 9 Pro, density 480): the
// status bar, and the title's and the X's top edges under the sheet's top
// edge (informe-A §4, informe-D; the same constants as
// noteEditorModalShortScreenKeyboard.test.tsx).
const STATUS_BAR = 52;
const TITLE_BELOW_SHEET_TOP = 32;
const X_BELOW_SHEET_TOP = 36;
// What the sheet holds outside its scrolling body: 450 − 236 dp (informe-A
// §4, informe-C §3).
const SHEET_FIXED = 450 - 236;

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

const sheet = (visible: boolean) => (
  <NoteEditorModal
    visible={visible}
    verseReference="Salmos 23:4"
    verseText="Aunque ande en valle de sombra de muerte..."
    value={longNote(100000)}
    initialValue=""
    onChangeText={jest.fn()}
    onSave={jest.fn()}
    onClose={jest.fn()}
  />
);

const overlayView = (): ReactTestInstance => {
  const kav = screen.UNSAFE_getByType(KeyboardAvoidingView);
  return kav.find(n => typeof n.type === 'string');
};

/** The overlay reports `height` dp, through the KeyboardAvoidingView. */
const layOutOverlay = async (width: number, height: number) => {
  await act(async () => {
    fireEvent(overlayView(), 'layout', {
      persist: () => {},
      nativeEvent: {layout: {x: 0, y: 0, width, height}},
    });
  });
};

/** Opens the sheet, lays its overlay out at each height, and closes it. */
const openAndClose = async (width: number, overlays: number[]) => {
  const r = render(sheet(true));
  for (const h of overlays) await layOutOverlay(width, h);
  r.rerender(sheet(false));
  expect(screen.queryByText('Salmos 23:4')).toBeNull();
  return r;
};

type Limits = {minHeight: number | string; maxHeight: number | string};
const limitsOf = (n: ReactTestInstance) =>
  StyleSheet.flatten(n.props.style) as Limits;
/** A limit in dp as Yoga resolves it against the overlay (0.001 dp). */
const dpOf = (v: number | string, overlay: number) => {
  if (typeof v === 'number') return v;
  const m = /^(\d+(?:\.\d+)?)%$/.exec(v);
  if (!m) throw new Error(`a limit of ${v}`);
  return Math.round(((Number(m[1]) * overlay) / 100) * 1000) / 1000;
};

/**
 * Where the sheet lands in an overlay of `overlay` dp with this long note
 * (it fills the sheet's cap and the field's), with the limits the sheet has
 * NOW, whatever overlay the component was last told about.
 */
const laidOut = (overlay: number) => {
  const s = limitsOf(sheetOf(screen.getByText('Salmos 23:4')));
  const field = limitsOf(screen.getByPlaceholderText(t.notes.placeholder));
  const cap = dpOf(s.maxHeight, overlay);
  const sheetMin = dpOf(s.minHeight, overlay);
  const sheetHeight = Math.max(sheetMin, cap);
  const fieldMin = field.minHeight as number;
  const fieldMax = field.maxHeight as number;
  const top = overlay - sheetHeight;
  return {
    sheetMin,
    fieldMin,
    fieldMax,
    sheetTop: top,
    titleTop: top + TITLE_BELOW_SHEET_TOP,
    xTop: top + X_BELOW_SHEET_TOP,
    strip: Math.round(sheetHeight - SHEET_FIXED - Math.max(fieldMin, fieldMax)),
  };
};

describe('767 dp (overlay 435 dp with the keyboard, measured)', () => {
  it('closed with the keyboard up, opened again: before the new layout the sheet is the window’s, not the 435 dp of the last opening', async () => {
    setWindow(427, 767);
    const r = await openAndClose(427, [767, 435]);
    r.rerender(sheet(true));
    // No layout yet: what the first frame of the new opening is sized for.
    // The window, as on the very first opening (before this fix: a sheet of
    // 400 and a field of 110, the old opening's keyboard).
    const at = laidOut(767);
    expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, 268]);
  });

  it('opened again and the keyboard rises before the sheet hears of it: the sheet stays in the overlay, title and X in view', async () => {
    setWindow(427, 767);
    const r = await openAndClose(427, [767]);
    r.rerender(sheet(true));
    await layOutOverlay(427, 767);
    // The overlay is 435 dp on the native side; no layout reached the sheet.
    // Before this fix: the minimum of 450 beat the cap of 400, the sheet
    // started 15 dp above the screen and the title at 17 dp, under the bar.
    const at = laidOut(435);
    expect(at.sheetTop).toBeGreaterThanOrEqual(0);
    expect(at.titleTop).toBeGreaterThanOrEqual(STATUS_BAR);
    expect(at.xTop).toBeGreaterThanOrEqual(STATUS_BAR);
    // The sheet is already the 400 dp it settles at (92 % of 435).
    expect(at.sheetTop).toBeCloseTo(435 * 0.08, 6);
  });

  it('the same before the very first layout of the new opening (the keyboard already rising)', async () => {
    setWindow(427, 767);
    const r = await openAndClose(427, [767, 435]);
    r.rerender(sheet(true));
    const at = laidOut(435);
    expect(at.sheetTop).toBeGreaterThanOrEqual(0);
    expect(at.titleTop).toBeGreaterThanOrEqual(STATUS_BAR);
  });

  it('once the new layout arrives, the numbers are D18’s: sheet 400, field 110, strip 76', async () => {
    setWindow(427, 767);
    const r = await openAndClose(427, [767, 435]);
    r.rerender(sheet(true));
    await layOutOverlay(427, 767);
    await layOutOverlay(427, 435);
    const at = laidOut(435);
    expect([at.sheetMin, at.fieldMin, at.fieldMax, at.strip]).toEqual([
      400, 110, 110, 76,
    ]);
    // 8 % of 435 + 32: the 67 dp the emulator showed (informe-F1-d18 §1).
    expect(at.titleTop).toBeCloseTo(66.8, 6);
  });

  it('the keyboard goes down before the sheet hears of it: the sheet does not jump tall (its minimum stays 400 dp, not 92 % of 767)', async () => {
    setWindow(427, 767);
    render(sheet(true));
    await layOutOverlay(427, 767);
    await layOutOverlay(427, 435);
    const at = laidOut(767);
    expect(at.sheetMin).toBe(400);
  });
});

describe('952 dp (overlay 616 dp with the keyboard, measured)', () => {
  it('closed with the keyboard up, opened again: before the new layout the field is the window’s, not the 616 dp of the last opening', async () => {
    setWindow(427, 952);
    const r = await openAndClose(427, [952, 616]);
    r.rerender(sheet(true));
    const at = laidOut(952);
    expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, 333]);
  });

  it('the keyboard rises before the sheet hears of it: the sheet stays in the overlay', async () => {
    setWindow(427, 952);
    const r = await openAndClose(427, [952]);
    r.rerender(sheet(true));
    await layOutOverlay(427, 952);
    const at = laidOut(616);
    expect(at.sheetTop).toBeGreaterThanOrEqual(0);
    expect(at.titleTop).toBeGreaterThanOrEqual(STATUS_BAR);
  });

  it('once the new layout arrives: sheet minimum 450, field 160 / 216, as before', async () => {
    setWindow(427, 952);
    const r = await openAndClose(427, [952, 616]);
    r.rerender(sheet(true));
    await layOutOverlay(427, 952);
    await layOutOverlay(427, 616);
    const at = laidOut(616);
    expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, 216]);
  });
});

it('without a keyboard, the minimum is the same 450 dp whether it is written in dp or as a share (767, 800, 952)', async () => {
  for (const h of [767, 800, 952]) {
    setWindow(427, h);
    const r = render(sheet(true));
    await layOutOverlay(427, h);
    expect(laidOut(h).sheetMin).toBe(450);
    r.unmount();
  }
});

// Revisor D23 (S236) — rows that the author's set let through (mutants in
// DOCS/REVIEW_2026-09/_scratch/S236-rev-D23/revision-D23.md).
describe('revisor D23', () => {
  it('no commit of the reopened sheet is sized for the last opening: the height is forgotten in the render, not in an effect', async () => {
    setWindow(427, 767);
    const r = await openAndClose(427, [767, 435]);
    const seen: number[] = [];
    mockOnCommit.fn = () => {
      seen.push(laidOut(767).sheetMin);
    };
    try {
      r.rerender(sheet(true));
    } finally {
      mockOnCommit.fn = null;
    }
    // Each commit is a frame the native side may draw. With the reset in an
    // effect, the first one is the 400 dp of the closed opening's keyboard.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter(min => min !== 450)).toEqual([]);
  });

  it('under StrictMode (double render) the reset works and React says nothing', async () => {
    setWindow(427, 767);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const strict = (visible: boolean) => (
        <React.StrictMode>{sheet(visible)}</React.StrictMode>
      );
      const r = render(strict(true));
      await layOutOverlay(427, 767);
      await layOutOverlay(427, 435);
      r.rerender(strict(false));
      r.rerender(strict(true));
      const at = laidOut(767);
      expect([at.sheetMin, at.fieldMin, at.fieldMax]).toEqual([450, 160, 268]);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('an overlay a navigation bar (48 dp) short of the window has no keyboard: the minimum is 450 dp, and if the keyboard rises before the sheet hears of it the title stays in view', async () => {
    setWindow(427, 767);
    render(sheet(true));
    await layOutOverlay(427, 719);
    expect(laidOut(719).sheetMin).toBe(450);
    // The keyboard measured at 767 dp (332) on top of that overlay.
    const at = laidOut(719 - 332);
    expect(at.sheetTop).toBeGreaterThanOrEqual(0);
    expect(at.titleTop).toBeGreaterThanOrEqual(STATUS_BAR);
  });

  it('a short window without a keyboard (split screen, 480 dp): the share never beats the cap, the sheet keeps the 8 % above it', async () => {
    setWindow(427, 480);
    render(sheet(true));
    await layOutOverlay(427, 480);
    expect(laidOut(480).sheetTop).toBeCloseTo(480 * 0.08, 6);
    // And if an overlay of 300 dp reaches the native side first.
    expect(laidOut(300).sheetTop).toBeCloseTo(300 * 0.08, 6);
  });
  it('an overlay taller than the window, without a keyboard (edge to edge over a navigation bar): the minimum is still 450 dp, not 450 × overlay / window', async () => {
    setWindow(427, 767);
    render(sheet(true));
    await layOutOverlay(427, 767 + 48);
    // The share is of the overlay the sheet was told about, so it gives the
    // same dp; against the window it gave 478 dp here.
    expect(laidOut(767 + 48).sheetMin).toBe(450);
  });
});
