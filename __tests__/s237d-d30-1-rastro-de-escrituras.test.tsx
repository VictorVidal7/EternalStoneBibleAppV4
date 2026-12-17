/**
 * D30-1 (S237d) — la carga del capítulo pinta su última lectura buena con lo
 * que GUARDARON las escrituras contadas después de mandarla encima (el
 * rastro, `highlightTrailRef`). El caso del color es el de D30
 * (`d30-r8-relectura-fallida-no-despinta`) y la T2 del revisor; acá:
 *
 * E1: un «Eliminar» (el ✕ con nota) termina durante la 1.ª lectura y la
 *     relectura rechaza: lo quitado no vuelve a pintarse. En rojo sin el
 *     rastro (la lectura buena tiene la fila de antes del borrado).
 * E2: una escritura que NO se guardó (rechaza) no se superpone: queda lo
 *     leído. Guarda contra un rastro que anota el toque y no lo guardado.
 * E3: el rastro no cruza capítulos: una escritura de Juan 4:2 que termina
 *     durante la carga de Juan 3 no pinta Juan 3:2. Guarda contra un rastro
 *     por versículo sin capítulo.
 */
import {
  goToChapter,
  holdChapterRead,
  holdVerseRead,
  holdWrite,
  openPicker,
  paintOf,
  paints,
  reopenPicker,
  seed,
  settle,
  t,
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

/** Lo guardado en el capítulo `ch` de Juan, por versículo. */
const storeOf = (ch: number) =>
  Object.fromEntries(
    table.rows
      .filter(x => x.verse_id.startsWith(`John:${ch}:`))
      .map(x => [
        x.verse,
        x.color === HighlightColor.GREEN
          ? 'verde'
          : x.color === HighlightColor.YELLOW
            ? 'amarillo'
            : x.color,
      ]),
  );

/** La próxima lectura del capítulo rechaza. */
function failNextChapterRead() {
  const fails = Promise.reject(new Error('lectura'));
  fails.catch(() => undefined);
  table.chapterReadGate = fails;
}

describe('D30-1 — el rastro de lo guardado sobre la lectura buena', () => {
  it('E1: «Eliminar» termina durante la 1.ª lectura y la relectura rechaza: lo quitado no vuelve', async () => {
    seed(1, HighlightColor.YELLOW, 'nota uno');
    seed(2, HighlightColor.GREEN);
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    const read = holdVerseRead('John:3:1'); // el borrado lee antes de quitar
    fireEvent.press(r.getByText(t.delete));
    await settle(); // el borrado de 3:1 espera
    goToChapter(r, 4);
    await settle();
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la carga leyó {1: amarillo, 2: verde} y espera
    read.resolve(); // 3:1 quitado y despintado
    await settle();
    expect(storeOf(3)).toEqual({2: 'verde'});
    expect(paintOf(r, 3, 1)).toBe('nada');
    failNextChapterRead(); // la relectura rechaza
    load.resolve();
    await settle();
    expect(storeOf(3)).toEqual({2: 'verde'});
    expect(paints(r)).toEqual(['nada', 'verde', 'nada']);
    r.unmount();
  });

  it('E2: una escritura que rechaza no se superpone a lo leído', async () => {
    table.failOn.add('John:3:2');
    const gate = holdWrite('John:3:2');
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 verde; 3:2 espera (y va a rechazar)
    goToChapter(r, 4);
    await settle();
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la carga leyó {1: verde} y espera
    gate.resolve(); // 3:2 rechaza: cuenta, no deja rastro
    await settle();
    failNextChapterRead();
    load.resolve();
    await settle();
    expect(storeOf(3)).toEqual({1: 'verde'});
    expect(paints(r)).toEqual(['verde', 'nada', 'nada']);
    r.unmount();
  });

  it('E3: una escritura de Juan 4:2 durante la carga de Juan 3 no pinta Juan 3:2', async () => {
    const gate3 = holdWrite('John:3:2');
    const r = await openPicker([2]);
    tapColor(r, 'green');
    await settle(); // 3:2 verde espera
    goToChapter(r, 4);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(4, 2)));
    await settle(5);
    await reopenPicker(r);
    const gate4 = holdWrite('John:4:2');
    tapColor(r, 'yellow');
    await settle(); // 4:2 amarillo espera
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la carga leyó {} y espera
    gate3.resolve(); // 3:2 verde guardado: Juan 3 lee otra vez
    await settle();
    gate4.resolve(); // 4:2 amarillo guardado (Juan 4 no se ve)
    await settle();
    failNextChapterRead();
    load.resolve();
    await settle();
    expect(storeOf(3)).toEqual({2: 'verde'});
    expect(storeOf(4)).toEqual({2: 'amarillo'});
    expect(paints(r)).toEqual(['nada', 'verde', 'nada']);
    r.unmount();
  });
});
