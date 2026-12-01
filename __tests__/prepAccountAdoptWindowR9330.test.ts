/**
 * R9-330 — una edicion pedida sin cuenta que espera detras de la union de
 * `adoptNoAccountPrep` escribia en la Mesa «sin cuenta» ya vaciada: la
 * entrada quedaba partida entre las dos Mesas y ninguna la tenia entera.
 * Los stores reales y AsyncStorage real; la cuenta la dice `setPrepAccount`,
 * como hace `AuthProvider`. Montaje como `prepAccount.test.ts` (R9-340: cada
 * prueba con su instancia de los modulos de la Mesa y su almacen).
 */

type PA = typeof import('../src/features/study/prepAccount');
type AS = typeof import('@react-native-async-storage/async-storage').default;
type Notas = typeof import('../src/features/study/prepNotesStore');
type Series = typeof import('../src/features/study/prepSeriesStore');
let AsyncStorage: AS;
let adoptNoAccountPrep: PA['adoptNoAccountPrep'];
let managePrepAccount: PA['managePrepAccount'];
let setPrepAccount: PA['setPrepAccount'];
let releasePrepAccount: PA['releasePrepAccount'];
let __prepGiveBackWaitingForTests: PA['__prepGiveBackWaitingForTests'];
let getAllPrepNotes: Notas['getAllPrepNotes'];
let savePrepNote: Notas['savePrepNote'];
let createPrepSeries: Series['createPrepSeries'];
let renamePrepSeries: Series['renamePrepSeries'];

beforeEach(async () => {
  jest.resetModules();
  jest.doMock('@react-native-async-storage/async-storage', () =>
    jest.requireActual(
      '@react-native-async-storage/async-storage/jest/async-storage-mock',
    ),
  );
  AsyncStorage = jest.requireMock<AS>(
    '@react-native-async-storage/async-storage',
  );
  const pa = jest.requireActual<PA>('../src/features/study/prepAccount');
  ({
    adoptNoAccountPrep,
    managePrepAccount,
    setPrepAccount,
    releasePrepAccount,
    __prepGiveBackWaitingForTests,
  } = pa);
  ({getAllPrepNotes, savePrepNote} = jest.requireActual<Notas>(
    '../src/features/study/prepNotesStore',
  ));
  ({createPrepSeries, renamePrepSeries} = jest.requireActual<Series>(
    '../src/features/study/prepSeriesStore',
  ));
  pa.__resetPrepAccountForTests();
  await AsyncStorage.clear();
});

const T = Date.now() - 60 * 60 * 1000;
const P = 'John/3/16-21';
const crudo = async (k: string) =>
  JSON.parse((await AsyncStorage.getItem(k)) ?? 'null') as Record<
    string,
    {sections?: Record<string, string>; name?: string}
  > | null;
const secciones = async (k: string) => (await crudo(k))?.[P]?.sections ?? null;
const nombres = async (k: string) =>
  Object.values((await crudo(k)) ?? {})
    .map(s => s.name)
    .sort();
const vueltas = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r));
};

describe('R9-330 — lo pedido sin cuenta detras de la adopcion va entero a la cuenta', () => {
  it('una nota pedida detras de la union, con la cuenta todavia nula: el pasaje queda entero con Ana', async () => {
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T);
    // El orden de la 94 (`editaTrasAdoptar`): la cuenta llega antes del turno
    // de la escritura.
    const union = adoptNoAccountPrep('ana');
    const edita = savePrepNote(P, 'application', 'durante', T + 1000);
    await setPrepAccount('ana');
    await union;
    await edita;
    const ana = await secciones('@prep_notes:ana');
    await setPrepAccount(null);
    const sinCuenta = (await getAllPrepNotes())[P]?.sections ?? null;
    expect({ana, sinCuenta}).toEqual({
      ana: {observation: 'sin cuenta', application: 'durante'},
      sinCuenta: null,
    });
  });

  it('el orden del telefono: la adopcion se espera entera y la cuenta llega despues', async () => {
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T);
    // `signInWithGoogle` espera `adoptNoAccountPrep`; el `setPrepAccount(uid)`
    // del efecto llega despues. La edicion, pedida en esa ventana, corre tras
    // la union y antes de que la cuenta cambie.
    const union = adoptNoAccountPrep('ana');
    const edita = savePrepNote(P, 'application', 'durante', T + 1000);
    await union;
    await edita;
    await setPrepAccount('ana');
    expect({
      ana: await secciones('@prep_notes:ana'),
      sinCuenta: await crudo('@prep_notes'),
    }).toEqual({
      ana: {observation: 'sin cuenta', application: 'durante'},
      sinCuenta: null,
    });
  });

  it('una serie renombrada detras de la union: el nombre nuevo va con la serie a Ana', async () => {
    managePrepAccount();
    await setPrepAccount(null);
    const serie = await createPrepSeries('vieja');
    const union = adoptNoAccountPrep('ana');
    const renombra = renamePrepSeries(serie!.id, 'nueva');
    await union;
    await renombra;
    await setPrepAccount('ana');
    expect({
      ana: await nombres('@prep_series:ana'),
      sinCuenta: await crudo('@prep_series'),
    }).toEqual({ana: ['nueva'], sinCuenta: null});
  });

  it('la cola del store (la 113): una segunda serie pedida antes de la adopcion, detras de la primera en su turno, va a Ana', async () => {
    const ms = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = ms.getMockImplementation()!;
    managePrepAccount();
    await setPrepAccount(null);
    await createPrepSeries('vieja');
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    let retenida = false;
    ms.mockImplementation(async (pairs: Array<[string, string]>) => {
      if (!retenida && pairs.some(([k]) => k === '@prep_series')) {
        retenida = true;
        await puerta;
      }
      return real(pairs);
    });
    try {
      const primera = createPrepSeries('primera');
      await vueltas(200);
      // La clave de la segunda se toma ahora, sin cuenta; su turno lo pide
      // cuando termine la primera, detras de la adopcion.
      const segunda = createPrepSeries('segunda');
      const union = adoptNoAccountPrep('ana');
      await vueltas(50);
      abrir();
      await primera;
      await segunda;
      await union;
    } finally {
      abrir();
      ms.mockImplementation(real);
    }
    await setPrepAccount('ana');
    expect({
      retenida,
      ana: await nombres('@prep_series:ana'),
      sinCuenta: await crudo('@prep_series'),
    }).toEqual({
      retenida: true,
      ana: ['primera', 'segunda', 'vieja'],
      sinCuenta: null,
    });
  });

  it('la cuenta entra entre la toma de la clave y el pedido de la adopcion (la rama de `signInWithCredential`): la serie sigue a Ana', async () => {
    const ms = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = ms.getMockImplementation()!;
    managePrepAccount();
    await setPrepAccount(null);
    await createPrepSeries('vieja');
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    let retenida = false;
    ms.mockImplementation(async (pairs: Array<[string, string]>) => {
      if (!retenida && pairs.some(([k]) => k === '@prep_series')) {
        retenida = true;
        await puerta;
      }
      return real(pairs);
    });
    try {
      const primera = createPrepSeries('primera');
      await vueltas(200);
      const segunda = createPrepSeries('segunda');
      // El estado de auth de Ana llega antes de que se pida la adopcion.
      await setPrepAccount('ana');
      const union = adoptNoAccountPrep('ana');
      await vueltas(50);
      abrir();
      await primera;
      await segunda;
      await union;
    } finally {
      abrir();
      ms.mockImplementation(real);
    }
    expect({
      retenida,
      ana: await nombres('@prep_series:ana'),
      sinCuenta: await crudo('@prep_series'),
    }).toEqual({
      retenida: true,
      ana: ['primera', 'segunda', 'vieja'],
      sinCuenta: null,
    });
  });

  it('dos campos guardados seguidos con la union retenida: la segunda llega a su turno despues de la union, y las dos van a Ana', async () => {
    const ms = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = ms.getMockImplementation()!;
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T);
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    ms.mockImplementation(async (pairs: Array<[string, string]>) => {
      if (pairs.some(([k]) => k.endsWith(':ana'))) await puerta;
      return real(pairs);
    });
    try {
      const union = adoptNoAccountPrep('ana');
      await vueltas(5);
      const uno = savePrepNote(P, 'application', 'uno', T + 1000);
      const dos = savePrepNote(P, 'interpretation', 'dos', T + 2000);
      await vueltas(50);
      abrir();
      await union;
      await uno;
      await dos;
    } finally {
      abrir();
      ms.mockImplementation(real);
    }
    expect({
      ana: await secciones('@prep_notes:ana'),
      sinCuenta: await crudo('@prep_notes'),
    }).toEqual({
      ana: {
        observation: 'sin cuenta',
        application: 'uno',
        interpretation: 'dos',
      },
      sinCuenta: null,
    });
  });

  it('sin nada en la «sin cuenta» antes de la union: la primera nota pedida detras de ella va a Ana, no se queda sola', async () => {
    managePrepAccount();
    await setPrepAccount(null);
    const union = adoptNoAccountPrep('ana');
    const escribe = savePrepNote(P, 'observation', 'primera', T);
    await union;
    await escribe;
    await setPrepAccount('ana');
    expect({
      ana: await secciones('@prep_notes:ana'),
      sinCuenta: await crudo('@prep_notes'),
    }).toEqual({ana: {observation: 'primera'}, sinCuenta: null});
  });

  // Controles: lo que no se desvia.
  it('control: una adopcion pedida con la sesion de Ana, y despues Ana sale; lo escrito sin sesion despues queda en la «sin cuenta»', async () => {
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T);
    await setPrepAccount('ana');
    const ms = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = ms.getMockImplementation()!;
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    ms.mockImplementation(async (pairs: Array<[string, string]>) => {
      if (pairs.some(([k]) => k.endsWith(':ana'))) await puerta;
      return real(pairs);
    });
    try {
      const union = adoptNoAccountPrep('ana');
      await vueltas(5);
      await setPrepAccount(null);
      const despues = savePrepNote('Gal/2/20', 'observation', 'tras salir', T);
      await vueltas(50);
      abrir();
      await union;
      await despues;
    } finally {
      abrir();
      ms.mockImplementation(real);
    }
    expect({
      ana: Object.keys((await crudo('@prep_notes:ana')) ?? {}).sort(),
      sinCuenta: Object.keys((await crudo('@prep_notes')) ?? {}).sort(),
    }).toEqual({ana: [P], sinCuenta: ['Gal/2/20']});
  });

  it('control (R9-269): el mismo pasaje en las dos Mesas se queda en la «sin cuenta», y su edicion detras de la union tambien', async () => {
    managePrepAccount();
    await setPrepAccount('ana');
    await savePrepNote(P, 'observation', 'de Ana', T);
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T + 1000);
    const union = adoptNoAccountPrep('ana');
    const edita = savePrepNote(P, 'application', 'durante', T + 2000);
    await union;
    await edita;
    expect({
      ana: await secciones('@prep_notes:ana'),
      sinCuenta: await secciones('@prep_notes'),
    }).toEqual({
      ana: {observation: 'de Ana'},
      sinCuenta: {observation: 'sin cuenta', application: 'durante'},
    });
  });

  it('dos adopciones con el turno retenido (revMesa, sonda A): Ana adopta y sale, despues adopta Beto; la nota de Ana pedida antes de su adopcion no va a Beto', async () => {
    const gi = AsyncStorage.getItem as unknown as jest.Mock;
    const real = gi.getMockImplementation()!;
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'de Ana sin cuenta', T);
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    let retenida = false;
    gi.mockImplementation(async (k: string) => {
      if (!retenida && k === '@prep_notes') {
        retenida = true;
        await puerta;
      }
      return real(k);
    });
    try {
      const uno = savePrepNote(P, 'application', 'uno de Ana', T + 1000);
      await vueltas(20);
      const unionAna = adoptNoAccountPrep('ana');
      // La clave de «dos» se toma ahora, sin cuenta, en el ciclo de Ana.
      const dos = savePrepNote(P, 'interpretation', 'dos de Ana', T + 2000);
      await vueltas(20);
      await setPrepAccount('ana');
      await setPrepAccount(null);
      const unionBeto = adoptNoAccountPrep('beto');
      await vueltas(20);
      abrir();
      await uno;
      await unionAna;
      await unionBeto;
      await dos;
    } finally {
      abrir();
      gi.mockImplementation(real);
    }
    // La escritura sigue solo a la union inmediatamente siguiente a su pedido
    // (la de Ana). La de Beto la volvio a vaciar: «dos» se queda en la «sin
    // cuenta», como antes de R9-330; nunca en la Mesa de otra persona.
    expect({
      retenida,
      sinCuenta: await secciones('@prep_notes'),
      ana: await secciones('@prep_notes:ana'),
      beto: await crudo('@prep_notes:beto'),
    }).toEqual({
      retenida: true,
      sinCuenta: {interpretation: 'dos de Ana'},
      ana: {observation: 'de Ana sin cuenta', application: 'uno de Ana'},
      beto: null,
    });
  });

  it('control (el limite escrito, revMesa sonda B): lo pedido despues de la union y antes de `setPrepAccount` no esta detras de ella y se queda en la «sin cuenta»', async () => {
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T);
    await adoptNoAccountPrep('ana');
    await savePrepNote(P, 'application', 'tras union', T + 1000);
    await setPrepAccount('ana');
    expect({
      sinCuenta: await secciones('@prep_notes'),
      ana: await secciones('@prep_notes:ana'),
    }).toEqual({
      sinCuenta: {application: 'tras union'},
      ana: {observation: 'sin cuenta'},
    });
  });

  it('con R9-275: una nota desviada a Ana cuya cuenta se borra antes de su turno va a la «sin cuenta», donde la devolucion dejo la Mesa de Ana, y no queda bajo el uid borrado', async () => {
    const si = AsyncStorage.setItem as unknown as jest.Mock;
    const real = si.getMockImplementation()!;
    managePrepAccount();
    await setPrepAccount(null);
    await savePrepNote(P, 'observation', 'sin cuenta', T);
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    let retenida = false;
    si.mockImplementation(async (k: string, v: string) => {
      if (!retenida && k === '@prep_notes') {
        retenida = true;
        await puerta;
      }
      return real(k, v);
    });
    try {
      // «uno» retiene el turno (su escritura, dentro de el); la clave de «dos»
      // se toma ahora, sin cuenta, y su turno lo pide la cola del store al
      // terminar «uno»: detras de la union y de la devolucion.
      const uno = savePrepNote(P, 'application', 'uno', T + 1000);
      await vueltas(50);
      const dos = savePrepNote(P, 'interpretation', 'dos', T + 2000);
      const union = adoptNoAccountPrep('ana');
      await setPrepAccount('ana');
      // Ana borra su cuenta antes del turno de «dos» (`deleteAccount`).
      const borra = releasePrepAccount('ana');
      await vueltas(50);
      // La devolucion espera su turno ANTES de «dos»: solo en ese orden se ve
      // que el desvio de R9-275 mira el destino de R9-330, no la clave tomada.
      expect({
        retenida,
        devolucion: __prepGiveBackWaitingForTests('ana'),
      }).toEqual({retenida: true, devolucion: 1});
      abrir();
      await uno;
      await union;
      await borra;
      await dos;
    } finally {
      abrir();
      si.mockImplementation(real);
    }
    expect({
      sinCuenta: await secciones('@prep_notes'),
      ana: await crudo('@prep_notes:ana'),
    }).toEqual({
      sinCuenta: {
        observation: 'sin cuenta',
        application: 'uno',
        interpretation: 'dos',
      },
      ana: null,
    });
  });
});
