/**
 * Revisor independiente de S236 D24 (handleApplyHighlight, 28105c19) —
 * el arnés de s236-d24-lector-pinta-y-selecciona-tras-espera (copiado), con
 * tres ganchos más en la tabla falsa: una lectura por versículo que espera
 * (la del ✕ antes de quitar), una lectura de capítulo que devuelve tarde lo
 * que leyó al llamarla, y un borrado remoto entre el upsert y su lectura.
 *
 * R1–R6: lo que el arreglo debe cumplir (pasan). R7: la selección nueva hecha
 * mientras el ✕ lee (fallaba sobre 28105c19: `tapSelection` se tomaba del ref,
 * no de la misma foto que `nums`). R8: previo a D24 (el efecto de carga
 * reemplaza el mapa con lo que leyó); `it.failing`, documentado.
 */ import {
  goToChapter,
  holdChapterRead,
  holdVerseRead,
  holdWrite,
  openPicker,
  paintOf,
  paints,
  pickerOpen,
  reopenPicker,
  seed,
  selectedIn,
  settle,
  store,
  table,
  tapColor,
  tapRemove,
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

describe('Revisor D24 — handleApplyHighlight (28105c19)', () => {
  it('R1: dos aplicaciones sobre el MISMO versículo (la 1.ª espera): pinta la última guardada, y es la de la base', async () => {
    const gate = holdWrite('John:3:2');
    const r = await openPicker([2]);
    tapColor(r, 'green');
    await settle();
    await reopenPicker(r);
    tapColor(r, 'yellow'); // en la cadena de 3:2, detrás del verde
    await settle();
    expect(store()).toEqual({});
    gate.resolve();
    await settle();
    expect(store()).toEqual({2: 'amarillo'});
    expect(paints(r)).toEqual(['nada', 'amarillo', 'nada']);
    expect(selectedIn(r, 3)).toEqual([]);
    expect(pickerOpen(r)).toBe(false);
    r.unmount();
  });

  it('R2: orden de resolución invertido respecto del toque (la 1.ª llega a 3:2 DESPUÉS que la 2.ª): pinta lo último resuelto, que es lo de la base', async () => {
    const gate = holdWrite('John:3:1');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green'); // 3:1 espera; 3:2 aún no pedido
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 1))); // queda [2]
    await settle(5);
    await reopenPicker(r);
    tapColor(r, 'yellow'); // 3:2 amarillo YA
    await settle();
    expect(store()).toEqual({2: 'amarillo'});
    expect(paintOf(r, 3, 2)).toBe('amarillo');
    gate.resolve(); // 3:1 verde, luego 3:2 verde (encima del amarillo)
    await settle();
    expect(store()).toEqual({1: 'verde', 2: 'verde'});
    expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
    r.unmount();
  });

  it('R3: ✕ con su retenido y un color tocado mientras el ✕ lee: el ✕ va primero, el color después; pintura = base', async () => {
    seed(1, HighlightColor.YELLOW);
    const r = await openPicker([1]);
    expect(paintOf(r, 3, 1)).toBe('amarillo');
    const read = holdVerseRead('John:3:1');
    tapRemove(r);
    await settle();
    tapColor(r, 'green'); // espera detrás del retenido del ✕
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    read.resolve();
    await settle();
    expect(store()).toEqual({1: 'verde'});
    expect(paints(r)).toEqual(['verde', 'nada', 'nada']);
    r.unmount();
  });

  it('R4: color sobre una fila que un borrado remoto se lleva tras el upsert (stored null): pinta «nada», como la base', async () => {
    seed(2, HighlightColor.YELLOW);
    table.vanishAfterInsert = new Set(['John:3:2']);
    const r = await openPicker([2]);
    expect(paintOf(r, 3, 2)).toBe('amarillo');
    tapColor(r, 'green');
    await settle();
    expect(store()).toEqual({});
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('R5: ✕ sobre una fila que un borrado remoto ya se llevó (pintada aún): pinta «nada»', async () => {
    seed(1, HighlightColor.YELLOW);
    seed(2, HighlightColor.GREEN);
    const r = await openPicker([1, 2]);
    expect(paints(r)).toEqual(['amarillo', 'verde', 'nada']);
    table.rows = table.rows.filter(x => x.verse !== 2); // el remoto se la llevó
    tapRemove(r);
    await settle();
    expect(store()).toEqual({});
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('R6: Juan 3 → 4 → 3 con una escritura en vuelo; la carga lee antes de la escritura y la escritura pinta después: final = base', async () => {
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    goToChapter(r, 4);
    await settle();
    goToChapter(r, 3);
    await settle();
    expect(paints(r)).toEqual(['verde', 'nada', 'nada']);
    // Selección nueva en el Juan 3 de vuelta (misma clave): no se borra.
    fireEvent.press(r.getByLabelText(verseLabel(3, 3)));
    await settle(5);
    gate.resolve();
    await settle();
    expect(store()).toEqual({1: 'verde', 2: 'verde'});
    expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
    expect(selectedIn(r, 3)).toEqual([3]);
    r.unmount();
  });

  it('R7: una selección nueva hecha mientras el ✕ lee (antes de quitar) no la borra el final del ✕', async () => {
    seed(1, HighlightColor.YELLOW);
    const r = await openPicker([1]);
    const read = holdVerseRead('John:3:1');
    tapRemove(r);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 3))); // ahora [1, 3]
    await settle(5);
    expect(selectedIn(r, 3)).toEqual([1, 3]);
    read.resolve();
    await settle();
    expect(store()).toEqual({}); // el ✕ quitó 3:1 (lo de su toque)
    expect(paintOf(r, 3, 1)).toBe('nada');
    expect(selectedIn(r, 3)).toEqual([1, 3]);
    r.unmount();
  });

  // Previo a D24 (el efecto de carga no cambió): la carga reemplaza el mapa
  // entero con lo que leyó. Si su respuesta llega a JS después del pintado
  // de una escritura que la base aplicó después de leer, despinta lo
  // guardado. Ventana: lectura y escritura del mismo capítulo en vuelo a la
  // vez (volver al capítulo justo cuando termina). Quitar `.failing` = rojo.
  it.failing(
    'R8: Juan 3 → 4 → 3; la carga (leída antes) responde DESPUÉS del pintado de 3:2: hoy despinta 3:2 aunque la base lo tiene',
    async () => {
      const gate = holdWrite('John:3:2');
      const r = await openPicker([1, 2]);
      tapColor(r, 'green');
      await settle();
      goToChapter(r, 4);
      await settle();
      const load = holdChapterRead();
      goToChapter(r, 3);
      await settle(); // la carga leyó {1: verde} y espera
      gate.resolve(); // 3:2 verde guardado y pintado
      await settle();
      load.resolve(); // llega la lectura vieja
      await settle();
      expect(store()).toEqual({1: 'verde', 2: 'verde'});
      expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
      r.unmount();
    },
  );
});
