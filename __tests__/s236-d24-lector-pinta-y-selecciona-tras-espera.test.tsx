/**
 * D24 (segundo lector de la sesión 236) — basado en
 * s236-d20-lector-copia-vieja-del-mapa (el mismo arnés).
 *
 * El arreglo de D20-A (`saved` + `paintSaved()` con la guarda de capítulo)
 * cierra el cambio de capítulo, pero dos cosas siguen:
 *
 * 1. `paintSaved()` pinta TODO lo que guardó la aplicación cuando termina la
 *    última escritura. Un versículo que se guardó al principio y que otra
 *    aplicación volvió a colorear entretanto (y guardó) vuelve al color viejo
 *    en pantalla, aunque la tienda tiene el nuevo. Con el versículo que
 *    esperaba guardado (P1) y con él fallando (P1b; esta variante la trajo
 *    el `catch` de S236: sin pintar en el `catch`, P1b pasa).
 * 2. `setShowHighlightPicker(false)` y `clearSelection()` corren al final sin
 *    guarda: si el lector ya está en otro capítulo, o hizo otra selección
 *    mientras esperaba, se le borra esa selección y se le cierra el selector
 *    (P2, P2b; previo a S236).
 *
 * Lo REAL: la pantalla del lector y el `HighlightService` real (sobre una
 * tabla `highlights` en memoria). Forzado: la escritura de 3:2 espera una
 * promesa (y en P1b rechaza).
 */ import {
  goToChapter,
  holdWrite,
  openPicker,
  paintOf,
  pickerOpen,
  selectedIn,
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

describe('D24 — el lector tras una escritura que esperaba', () => {
  it('P1: un color más nuevo en el mismo versículo, guardado mientras la primera aplicación espera: la primera no lo despinta', async () => {
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 verde guardado; 3:2 esperando
    // Se quita 3:2 de la selección (queda 3:1) y se toca amarillo.
    fireEvent.press(r.getByLabelText(verseLabel(3, 2)));
    await settle(5);
    expect(selectedIn(r, 3)).toEqual([1]);
    if (!pickerOpen(r)) {
      fireEvent.press(r.getByText(t.verse.highlight));
      await settle(5);
    }
    tapColor(r, 'yellow');
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(paintOf(r, 3, 1)).toBe('amarillo');

    gate.resolve(); // 3:2 se guarda verde
    await settle();
    expect(store()).toEqual({1: 'amarillo', 2: 'verde'});
    // Hoy: paintSaved de la primera aplicación repone 3:1 = verde.
    expect([1, 2, 3].map(n => paintOf(r, 3, n))).toEqual([
      'amarillo',
      'verde',
      'nada',
    ]);
    r.unmount();
  });

  it('P1b: lo mismo, pero el versículo que esperaba FALLA: el catch tampoco despinta el color más nuevo', async () => {
    table.failOn = new Set(['John:3:2']);
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 2)));
    await settle(5);
    if (!pickerOpen(r)) {
      fireEvent.press(r.getByText(t.verse.highlight));
      await settle(5);
    }
    tapColor(r, 'yellow');
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    gate.resolve(); // 3:2 rechaza
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect([1, 2, 3].map(n => paintOf(r, 3, n))).toEqual([
      'amarillo',
      'nada',
      'nada',
    ]);
    r.unmount();
  });

  it('P2: la escritura de Juan 3 termina con el lector en Juan 4: no borra la selección ni cierra el selector de Juan 4', async () => {
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    goToChapter(r, 4);
    await settle();
    for (const n of [1, 3]) {
      fireEvent.press(r.getByLabelText(verseLabel(4, n)));
      await settle(5);
    }
    fireEvent.press(r.getByText(t.verse.highlight));
    await settle(5);
    expect(selectedIn(r, 4)).toEqual([1, 3]);
    expect(pickerOpen(r)).toBe(true);

    gate.resolve(); // 3:2 se guarda (en Juan 3, que no se ve)
    await settle();
    expect(selectedIn(r, 4)).toEqual([1, 3]);
    expect(pickerOpen(r)).toBe(true);
    r.unmount();
  });

  it('P2b: en el mismo capítulo, una selección nueva hecha mientras espera no la borra el final de la anterior', async () => {
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    // Nueva selección: solo 3:3.
    for (const n of [1, 2, 3]) {
      fireEvent.press(r.getByLabelText(verseLabel(3, n)));
      await settle(5);
    }
    expect(selectedIn(r, 3)).toEqual([3]);
    gate.resolve();
    await settle();
    expect(selectedIn(r, 3)).toEqual([3]);
    r.unmount();
  });
});
