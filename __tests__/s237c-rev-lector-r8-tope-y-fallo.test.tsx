/**
 * Revisor de la S237c (R8, 0a2be7fe) — dos bordes de la relectura de la
 * carga del capítulo que las pruebas del autor (R8–R8d) no cubren.
 *
 * T1 (el tope): seis escrituras de Juan 3:2 terminan, una en cada una de seis
 *    lecturas seguidas de la carga. Con HIGHLIGHT_LOAD_REREADS = 5 la sexta
 *    lectura se pinta aunque una escritura terminó durante ella: despinta lo
 *    que esa escritura pintó (el R8 de vuelta, al tope). La relectura ya está
 *    acotada por las escrituras (cada vuelta necesita una que termine), así
 *    que el tope no hace falta para que termine.
 * T2 (la relectura que falla): la 1.ª lectura salió bien, una escritura
 *    terminó durante ella, la relectura rechaza: hoy no se pinta nada y queda
 *    la pintura de Juan 4 sobre Juan 3 (antes de 0a2be7fe se pintaba la
 *    lectura buena). Pasa sobre 860e0c28; falla sobre 0a2be7fe.
 *    D30-1 (S237d): también mira 3:2, el versículo que la escritura pintó
 *    (la lectura buena es anterior a ella; sin la superposición del rastro,
 *    queda «nada»).
 */
import {
  deferred,
  goToChapter,
  holdChapterRead,
  holdWrite,
  openPicker,
  paintOf,
  paints,
  reopenPicker,
  row,
  settle,
  store,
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

describe('Revisor S237c — la relectura de la carga (R8)', () => {
  it('T1: seis escrituras terminan en seis lecturas seguidas: lo pintado es lo guardado', async () => {
    const gates = Array.from({length: 6}, () => deferred());
    table.holdOn.set('John:3:2', gates[0].promise);
    const colors = [
      'green',
      'yellow',
      'green',
      'yellow',
      'green',
      'yellow',
    ] as const;
    const r = await openPicker([2]);
    tapColor(r, colors[0]);
    await settle();
    for (const c of colors.slice(1)) {
      await reopenPicker(r);
      tapColor(r, c); // en la cadena de 3:2, detrás de la anterior
      await settle();
    }
    goToChapter(r, 4);
    await settle();
    let load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // 1.ª lectura: {} y espera
    for (let i = 0; i < 6; i++) {
      if (i + 1 < gates.length) {
        table.holdOn.set('John:3:2', gates[i + 1].promise);
      } else {
        table.holdOn.delete('John:3:2');
      }
      gates[i].resolve(); // la escritura i+1 termina y pinta su color
      await settle();
      const next = holdChapterRead(); // la relectura (si la hay) espera
      load.resolve(); // la lectura i+1, vieja
      await settle();
      load = next;
    }
    // Sin escrituras nuevas durante la 7.ª lectura, la carga no lee más (lo
    // que la hace terminar sin tope bajo: la foto del contador se toma en
    // CADA vuelta). Una 8.ª lectura tomaría esta compuerta.
    const extra = holdChapterRead();
    load.resolve();
    await settle();
    expect(table.chapterReadGate).toBe(extra.promise);
    expect(store()).toEqual({2: 'amarillo'});
    expect(paints(r)).toEqual(['nada', 'amarillo', 'nada']);
    r.unmount();
  });

  it('T2: la relectura rechaza: Juan 3 no se queda con la pintura de Juan 4', async () => {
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
    const fails = Promise.reject(new Error('lectura'));
    fails.catch(() => undefined);
    table.chapterReadGate = fails; // la relectura rechaza
    load.resolve();
    await settle();
    expect(paintOf(r, 3, 1)).toBe('verde');
    // D30-1 (S237d): y 3:2, guardado verde durante la 1.ª lectura, no se
    // despinta (la lectura buena es anterior a su escritura).
    expect(paintOf(r, 3, 2)).toBe('verde');
    expect(paintOf(r, 3, 3)).toBe('nada');
    r.unmount();
  });
});
