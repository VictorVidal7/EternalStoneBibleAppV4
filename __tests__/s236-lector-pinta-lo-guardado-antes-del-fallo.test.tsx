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
 * `table.failOn` (the harness) rejects.
 */
import {
  openPicker,
  paints,
  readOnReopen,
  renderReader,
  row,
  settle,
  store,
  t,
  table,
} from './helpers/readerHighlightHarness';
import {fireEvent} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';
jest.mock('../src/lib/database', () =>
  require('./helpers/readerHighlightHarness').readerDb(),
);
jest.mock('../src/lib/sync', () =>
  require('./helpers/readerHighlightHarness').syncSpy(),
);
jest.mock('@context/ServicesContext', () =>
  require('./helpers/readerHighlightHarness').readerServices('table'),
);
import '../app/(tabs)/verse/[book]/[chapter]';
import {HighlightColor} from '../src/lib/highlights';

/** The paint of 3:1, 3:2 and 3:3, in that order (by verse: a colour
 *  anywhere on screen let a catch that swapped 3:1 and 3:2 pass, D20). */
const painted = paints;
/** What the reader paints after being opened again (from the store). */
const paintedOnReopen = () => readOnReopen(painted);

describe('S236 — varios versículos y uno rechaza: se pinta lo guardado antes del fallo', () => {
  it('colorear 3:1 y 3:2 en verde, 3:2 rechaza: 3:1 se pinta verde y 3:2 sigue amarillo, como la tienda', async () => {
    table.rows = [row(2, HighlightColor.YELLOW)];
    table.failOn = new Set(['John:3:2']);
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
    table.rows = [row(1, HighlightColor.GREEN), row(2, HighlightColor.YELLOW)];
    table.failOn = new Set(['John:3:2']);
    const r = await openPicker([1, 2]);

    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    await settle();

    expect(store()).toEqual({2: 'amarillo'});
    expect(painted(r)).toEqual(['nada', 'amarillo', 'nada']);
    r.unmount();
    expect(await paintedOnReopen()).toEqual(['nada', 'amarillo', 'nada']);
  });

  it('guarda: el PRIMERO rechaza: nada se guardó y la pintura no cambia', async () => {
    table.rows = [row(2, HighlightColor.YELLOW)];
    table.failOn = new Set(['John:3:1']);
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
    table.rows = [row(2, HighlightColor.YELLOW)];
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
      const r = renderReader();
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
