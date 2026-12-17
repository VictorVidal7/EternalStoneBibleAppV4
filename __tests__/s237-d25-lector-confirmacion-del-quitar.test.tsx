/**
 * D25 (sesión 237, tercer lector) — la confirmación del ✕ del selector de
 * colores (R9-562) quita lo que hay seleccionado AL PULSAR «Eliminar», no lo
 * que el ✕ leyó y nombró. `requestRemoveHighlight` lee las filas de SU toque
 * (cierre de ese render) y, con nota o categoría, abre el diálogo; el
 * `onConfirm` llama a `handleApplyHighlight(null)` con el cierre del render en
 * que se pulsa. El camino sin diálogo (sin nota) usa la selección del toque
 * (R7 del revisor de D24); este no.
 *
 * C1: un color en espera sobre 3:1 termina mientras el ✕ lee y limpia la
 *     selección (es la misma); el diálogo se abre igual y «Eliminar» no quita
 *     nada (selección vacía).
 * C2: mientras el ✕ lee 3:1 (con nota), el lector suma 3:3 (con otra nota):
 *     el diálogo nombra solo la nota de 3:1 y «Eliminar» se lleva también la
 *     de 3:3, sin haberla nombrado.
 * C3: mientras el ✕ lee 3:1, el lector cambia la selección a [3]: el diálogo
 *     pregunta por la nota de 3:1 y «Eliminar» quita 3:3 y deja 3:1.
 *
 * Las tres fallan hoy (s236-duet-base) y también en el estado anterior a la
 * tanda (c5d1ed1b): son previas. Arnés: `helpers/readerHighlightHarness`
 * (S237c; antes, una copia del de s236-rev-d24-aplicar-resaltado).
 */
import {
  goToChapter,
  holdVerseRead,
  holdWrite,
  openPicker,
  paints,
  seed,
  settle,
  store,
  t,
  table,
  tapColor,
  tapRemove,
  type Screen,
  verseLabel,
} from './helpers/readerHighlightHarness';
import {act, fireEvent} from '@testing-library/react-native';
import {Modal} from 'react-native';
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
import {ConfirmDialog} from '../src/components/ui/ConfirmDialog';

describe('D25 — «Eliminar» del ✕ quita lo que el ✕ leyó y nombró', () => {
  it('C1: un color en espera termina mientras el ✕ lee 3:1 (con nota): «Eliminar» quita 3:1', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    const gate = holdWrite('John:3:1');
    const r = await openPicker([1]);
    tapColor(r, 'green'); // espera
    await settle();
    tapRemove(r); // su turno va detrás del verde
    await settle();
    gate.resolve(); // el verde se guarda y su final limpia la selección
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy(); // el diálogo la nombra
    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(store()).toEqual({}); // hoy: {1: 'verde'} (no quita nada)
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('C2: el lector suma 3:3 (con nota) mientras el ✕ lee 3:1: «Eliminar» no se lleva la nota que no nombró', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    seed(3, HighlightColor.GREEN, 'nota tres');
    const r = await openPicker([1]);
    const read = holdVerseRead('John:3:1');
    tapRemove(r);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 3))); // ahora [1, 3]
    await settle(5);
    read.resolve();
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    expect(r.queryByText(/nota tres/)).toBeNull(); // no la nombra
    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(store()).toEqual({3: 'verde'}); // hoy: {} (3:3 y su nota, fuera)
    expect(table.rows.find(x => x.verse === 3)?.note).toBe('nota tres');
    r.unmount();
  });

  it('C3: el lector cambia la selección a [3] mientras el ✕ lee 3:1: «Eliminar» quita 3:1, no 3:3', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    seed(3, HighlightColor.GREEN);
    const r = await openPicker([1]);
    const read = holdVerseRead('John:3:1');
    tapRemove(r);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 1)));
    await settle(5);
    fireEvent.press(r.getByLabelText(verseLabel(3, 3))); // ahora [3]
    await settle(5);
    read.resolve();
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(store()).toEqual({3: 'verde'}); // hoy: {1: 'amarillo'}
    expect(paints(r)).toEqual(['nada', 'nada', 'verde']);
    r.unmount();
  });
});

/** The props of the ✕'s confirm as rendered now (its handlers are the
 *  closures of this render: called later, they are a press that lands
 *  before the reader re-renders). */
function removalDialog(r: Screen) {
  const d = r
    .UNSAFE_getAllByType(ConfirmDialog)
    .find(x => x.props.title === t.highlights.deleteTitle);
  if (!d) throw new Error('no removal dialog');
  return d;
}

/**
 * R9-960 (S237c) — lo que el ✕ leyó se guarda al abrir el diálogo y se
 * limpia en TODA salida: «Cancelar», atrás (`onRequestClose`) y el cambio de
 * capítulo. Un «Eliminar» que llega después (en el mismo cuadro, antes de
 * que el diálogo se cierre) no reusa lo guardado.
 */
describe('R9-960 — lo que el ✕ guardó no sobrevive a la salida del diálogo', () => {
  it('C4: «Cancelar» y «Eliminar» en el mismo cuadro: no quita nada', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    const {onCancel, onConfirm} = removalDialog(r).props;
    await act(async () => {
      onCancel();
      onConfirm();
    });
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(table.rows[0]?.note).toBe('nota uno');
    expect(r.queryByText(/nota uno/)).toBeNull();
    r.unmount();
  });

  it('C5: atrás (`onRequestClose`) y «Eliminar» en el mismo cuadro: no quita nada', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    const dialog = removalDialog(r);
    const {onConfirm} = dialog.props;
    const {onRequestClose} = dialog.findByType(Modal).props;
    await act(async () => {
      onRequestClose();
      onConfirm();
    });
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(r.queryByText(/nota uno/)).toBeNull();
    r.unmount();
  });

  it('C6: el capítulo cambia con el diálogo abierto: se cierra, y un «Eliminar» de antes no quita nada (ni al volver)', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    const {onConfirm} = removalDialog(r).props; // cierre de Juan 3
    goToChapter(r, 4);
    await settle();
    expect(r.queryByText(/nota uno/)).toBeNull();
    goToChapter(r, 3);
    await settle();
    expect(r.queryByText(/nota uno/)).toBeNull();
    await act(async () => {
      onConfirm(); // la pulsación que llegó con el diálogo de Juan 3
    });
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(table.rows[0]?.note).toBe('nota uno');
    expect(paints(r)).toEqual(['amarillo', 'nada', 'nada']);
    r.unmount();
  });

  it('C7: el capítulo cambia mientras el ✕ lee: el diálogo no se abre sobre Juan 4', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    const read = holdVerseRead('John:3:1');
    tapRemove(r);
    await settle();
    goToChapter(r, 4);
    await settle();
    read.resolve();
    await settle();
    expect(r.queryByText(/nota uno/)).toBeNull();
    expect(store()).toEqual({1: 'amarillo'});
    r.unmount();
  });
});
