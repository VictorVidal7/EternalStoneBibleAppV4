/**
 * D30 (lector adversario, S237c) — R8, la relectura que falla.
 *
 * La 1.ª lectura de Juan 3 salió bien ({1: verde}), una escritura de 3:2
 * (verde) terminó durante ella y la pintó, y la relectura rechaza. La rama
 * pinta entonces la última lectura buena, que es anterior a esa escritura:
 * despinta 3:2 aunque está guardado verde (el R8 de vuelta por el camino del
 * fallo). La T2 del revisor (s237c-rev-lector-r8-tope-y-fallo) mira 3:1 y
 * 3:3 pero no 3:2.
 *
 * Falla sobre «nuevo» (03f55623): paintOf(3, 2) es 'nada'.
 *
 * El segundo caso es anterior a la rama (9125f4a ya lo hacía): si la PRIMERA
 * lectura de la carga rechaza, no hay lectura buena que pintar y el capítulo
 * se queda con la pintura del capítulo de antes (Juan 4:3 amarillo sobre
 * Juan 3:3), lo mismo que el comentario de la rama dice haber arreglado para
 * la relectura. Falla sobre «nuevo» y sobre «anterior».
 */
import {
  goToChapter,
  holdChapterRead,
  holdWrite,
  openPicker,
  paintOf,
  paints,
  row,
  settle,
  table,
  tapColor,
} from './helpers/readerHighlightHarness';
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

/** Lo guardado en Juan 3 (store() del arnés mezcla capítulos por versículo). */
const storeOf3 = () =>
  Object.fromEntries(
    table.rows
      .filter(x => x.verse_id.startsWith('John:3:'))
      .map(x => [
        x.verse,
        x.color === HighlightColor.GREEN ? 'verde' : x.color,
      ]),
  );

describe('D30 — la relectura que falla no despinta lo recién guardado (R8)', () => {
  it('3:2 guardado verde durante la 1.ª lectura sigue pintado verde si la relectura rechaza', async () => {
    table.rows.push(row(3, HighlightColor.YELLOW, 4)); // Juan 4:3 amarillo
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 verde; 3:2 espera
    goToChapter(r, 4);
    await settle();
    expect(paints(r, 4)).toEqual(['nada', 'nada', 'amarillo']);
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la carga leyó {1: verde} y espera
    gate.resolve(); // 3:2 verde guardado y pintado
    await settle();
    expect(paintOf(r, 3, 2)).toBe('verde');
    expect(storeOf3()).toEqual({1: 'verde', 2: 'verde'});
    const fails = Promise.reject(new Error('lectura'));
    fails.catch(() => undefined);
    table.chapterReadGate = fails; // la relectura rechaza
    load.resolve();
    await settle();
    expect(storeOf3()).toEqual({1: 'verde', 2: 'verde'});
    expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
    r.unmount();
  });

  it('(anterior) la 1.ª lectura rechaza: Juan 3 no se queda con la pintura de Juan 4', async () => {
    table.rows.push(row(3, HighlightColor.YELLOW, 4)); // Juan 4:3 amarillo
    const r = await openPicker([1]);
    goToChapter(r, 4);
    await settle();
    expect(paints(r, 4)).toEqual(['nada', 'nada', 'amarillo']);
    const fails = Promise.reject(new Error('lectura'));
    fails.catch(() => undefined);
    table.chapterReadGate = fails; // la 1.ª lectura de Juan 3 rechaza
    goToChapter(r, 3);
    await settle();
    expect(storeOf3()).toEqual({});
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });
});
