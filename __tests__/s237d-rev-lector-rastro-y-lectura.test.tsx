/**
 * Revisor de la S237d (D30-1/D30-2, `8c5e6190` + `d023fe49`) — dos guardas
 * del rastro (`highlightTrailRef`) que las suites del autor no tenían: los
 * dos mutantes que matan sobrevivían a todas las suites del resaltado.
 *
 * V1: lo LEÍDO gana sobre el rastro de una escritura contada ANTES de mandar
 *     la lectura. 3:2 verde se guarda durante la 1.ª lectura (relee); antes
 *     de la relectura, un cambio que el lector no cuenta (un borrado remoto
 *     que aplica el sync) se lleva la fila; la relectura, buena, no la trae:
 *     3:2 queda sin pintar. Mata «superponer todo el rastro» (sin el
 *     `saved.write <= lastReadWrites`) y «`lastReadWrites` sin actualizar».
 * V2: el rastro anota lo GUARDADO, no el toque. 3:2 amarillo; el verde que
 *     se toca se guarda pero un borrado remoto se lleva la fila justo
 *     después (`setHighlightColor` → null, R9-884: no se pinta); la
 *     relectura rechaza: 3:2 queda sin pintar (ni el verde del toque ni el
 *     amarillo de la lectura vieja). Mata «el rastro con el color tocado».
 * V3: una escritura que rechaza no deja rastro, tampoco un `null`: el ✕ de
 *     3:2 amarillo rechaza (la fila sigue) durante la 1.ª lectura y la
 *     relectura rechaza: queda amarillo. (La E2 del autor no lo ve: su
 *     versículo no estaba en la lectura, así que un `null` no cambia nada.)
 * V4: el rastro se vacía al empezar cada carga: el de una visita anterior
 *     no se superpone a una 1.ª lectura que falla (D30-2 pinta TODO el
 *     rastro del capítulo). Mata «sin vaciar el rastro».
 */
import {
  goToChapter,
  holdChapterRead,
  holdVerseRead,
  holdWrite,
  openPicker,
  paintOf,
  paints,
  seed,
  settle,
  table,
  tapColor,
  tapRemove,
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

/** Los `verse_id` guardados de Juan 3. */
const storeOf3 = () =>
  table.rows
    .filter(x => x.verse_id.startsWith('John:3:'))
    .map(x => `${x.verse}:${x.color}`);

/** La próxima lectura del capítulo rechaza. */
function failNextChapterRead() {
  const fails = Promise.reject(new Error('lectura'));
  fails.catch(() => undefined);
  table.chapterReadGate = fails;
}

describe('S237d revisor — el rastro sobre la lectura', () => {
  it('V1: una relectura buena gana sobre el rastro de una escritura anterior a ella', async () => {
    const gate = holdWrite('John:3:2');
    const r = await openPicker([2]);
    tapColor(r, 'green');
    await settle(); // 3:2 verde espera
    goToChapter(r, 4);
    await settle();
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la 1.ª lectura leyó {} y espera
    gate.resolve(); // 3:2 verde guardado y pintado: la carga va a releer
    await settle();
    expect(paintOf(r, 3, 2)).toBe('verde');
    // Un borrado remoto (el sync) se lleva 3:2: no lo cuenta el lector.
    table.rows = table.rows.filter(x => x.verse_id !== 'John:3:2');
    load.resolve(); // la 1.ª lectura vuelve; la relectura lee {} y es buena
    await settle();
    expect(storeOf3()).toEqual([]);
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('V2: la fila que un borrado remoto se lleva tras el upsert no se superpone con el color tocado', async () => {
    seed(2, HighlightColor.YELLOW);
    table.vanishAfterInsert.add('John:3:2');
    const gate = holdWrite('John:3:2');
    const r = await openPicker([2]);
    expect(paintOf(r, 3, 2)).toBe('amarillo');
    tapColor(r, 'green');
    await settle(); // 3:2 verde espera
    goToChapter(r, 4);
    await settle();
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la 1.ª lectura leyó {2: amarillo} y espera
    gate.resolve(); // upsert verde y la fila se va: guardado null, sin pintar
    await settle();
    expect(storeOf3()).toEqual([]);
    failNextChapterRead(); // la relectura rechaza
    load.resolve();
    await settle();
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('V3: un ✕ que rechaza (la fila sigue) no deja rastro: la relectura que falla pinta lo leído', async () => {
    seed(2, HighlightColor.YELLOW);
    table.failOn.add('John:3:2'); // el DELETE rechaza; la fila queda
    const r = await openPicker([2]);
    const read = holdVerseRead('John:3:2'); // la lectura del ✕ antes de quitar
    tapRemove(r);
    await settle();
    goToChapter(r, 4);
    await settle();
    const load = holdChapterRead();
    goToChapter(r, 3);
    await settle(); // la 1.ª lectura leyó {2: amarillo} y espera
    read.resolve(); // sin nota: el ✕ quita sin preguntar, y rechaza
    await settle();
    expect(storeOf3()).toEqual([`2:${HighlightColor.YELLOW}`]);
    failNextChapterRead(); // la relectura rechaza
    load.resolve();
    await settle();
    expect(paints(r)).toEqual(['nada', 'amarillo', 'nada']);
    r.unmount();
  });

  it('V4: el rastro de una visita anterior no se superpone a la 1.ª lectura que falla', async () => {
    const r = await openPicker([2]);
    tapColor(r, 'green');
    await settle(); // 3:2 verde guardado y pintado
    expect(paintOf(r, 3, 2)).toBe('verde');
    goToChapter(r, 4);
    await settle();
    // Un borrado remoto (el sync) se lleva 3:2 mientras se lee Juan 4.
    table.rows = table.rows.filter(x => x.verse_id !== 'John:3:2');
    failNextChapterRead(); // la 1.ª lectura de Juan 3 rechaza
    goToChapter(r, 3);
    await settle();
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });
});
