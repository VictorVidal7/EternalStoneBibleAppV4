/**
 * D20 (sonda) — basado en s236-lector-pinta-lo-guardado-antes-del-fallo.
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
  colorsOnScreen,
  goToChapter,
  holdWrite,
  openPicker,
  paintOf,
  readOnReopen,
  row,
  settle,
  store,
  t,
  table,
  tapColor,
  verseLabel,
} from './helpers/readerHighlightHarness';
import {fireEvent} from '@testing-library/react-native';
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

/** The highlight colours the reader paints, anywhere on screen (the picker
 *  is closed). */
const painted = colorsOnScreen;
/** What the reader paints after being opened again (from the store). */
const paintedOnReopen = () => readOnReopen(painted);

describe('D20 — el catch de S236 pinta una copia vieja del mapa', () => {
  it('cambio de capítulo mientras un versículo espera y luego falla: Juan 4 sigue pintando lo suyo, no lo de Juan 3', async () => {
    // Juan 4 tiene 4:3 en amarillo; Juan 3 nada.
    table.rows = [row(3, HighlightColor.YELLOW, 4)];
    table.failOn = new Set(['John:3:2']);
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 guardado verde; 3:2 esperando su escritura

    // «Siguiente»: router.replace, la misma pantalla con otros params.
    goToChapter(r, 4);
    await settle();
    expect(painted(r)).toEqual(['amarillo']); // Juan 4, de la tienda

    gate.resolve(); // 3:2 rechaza
    await settle();
    // La tienda de Juan 4 no cambió: 4:3 amarillo y nada más.
    expect(table.rows.filter(x => x.chapter === 4).map(x => x.verse)).toEqual([
      3,
    ]);
    // Hoy: el catch pone el mapa de Juan 3 ({1: verde}) sobre Juan 4.
    expect([1, 2, 3].map(n => paintOf(r, 4, n))).toEqual([
      'nada',
      'nada',
      'amarillo',
    ]);
    r.unmount();
  });

  it('un segundo color, en otro versículo, guardado mientras el primero espera y luego falla: su pintura queda', async () => {
    table.failOn = new Set(['John:3:2']);
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 verde guardado; 3:2 esperando

    // Otra selección: solo 3:3, en amarillo (el selector sigue abierto).
    for (const n of [1, 2, 3]) {
      fireEvent.press(r.getByLabelText(verseLabel(3, n)));
      await settle(5);
    }
    if (
      !r.queryByLabelText(
        t.verse.highlightInColor.replace(
          '{{color}}',
          t.verse.highlightColorNames.yellow,
        ),
      )
    ) {
      fireEvent.press(r.getByText(t.verse.highlight));
      await settle(5);
    }
    tapColor(r, 'yellow');
    await settle();
    expect(store()).toEqual({1: 'verde', 3: 'amarillo'});

    gate.resolve(); // 3:2 rechaza
    await settle();
    expect(store()).toEqual({1: 'verde', 3: 'amarillo'});
    // Hoy: el catch repone el mapa de antes del amarillo y 3:3 se despinta.
    expect([1, 2, 3].map(n => paintOf(r, 3, n))).toEqual([
      'verde',
      'nada',
      'amarillo',
    ]);
    r.unmount();
    expect(await paintedOnReopen()).toEqual(['amarillo', 'verde']);
  });

  it('(preexistente, mismo origen) cambio de capítulo y el versículo que esperaba SE guarda: tampoco pinta Juan 3 sobre Juan 4', async () => {
    table.rows = [row(3, HighlightColor.YELLOW, 4)];
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    goToChapter(r, 4);
    await settle();
    expect(painted(r)).toEqual(['amarillo']);
    gate.resolve(); // 3:2 se guarda
    await settle();
    expect([1, 2, 3].map(n => paintOf(r, 4, n))).toEqual([
      'nada',
      'nada',
      'amarillo',
    ]);
    r.unmount();
  });
});
