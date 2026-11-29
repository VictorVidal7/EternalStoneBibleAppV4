/**
 * R9-665 — `migrateLegacyPrep` leía el dueño del almacén sin la clave del
 * reclamo (`@local_store_owner_uid:claiming`, R9-158). Con las dos claves
 * distintas (un reclamo que no llegó a la marca) y `@prep_by_account` sin
 * escribir, la Mesa escrita sin sesión se mudaba a la cuenta que nombraba la
 * marca: la vieja. Quien la escribió la veía vacía, y la otra cuenta la
 * recibía al iniciar sesión.
 *
 * El módulo real de la Mesa y el mock de AsyncStorage de la librería; la
 * cuenta la dice `setPrepAccount`, como hace `AuthProvider`. La tabla es la
 * del revisor G (S192d, `revG-mesa.probe`), casos A a F, más el teléfono de
 * antes de la clave y la lectura fallida.
 */
type PA = typeof import('../src/features/study/prepAccount');
type AS = typeof import('@react-native-async-storage/async-storage').default;

const OWNER = '@local_store_owner_uid';
const CLAIM = `${OWNER}:claiming`;
const MIGRADA = '@prep_by_account';
const VIEJA = 'ana-uid';
const NUEVA = 'beto-uid';
const MESA = JSON.stringify({
  'juan-3': {text: 'sermon escrito sin sesion', updatedAt: 5},
});

let AsyncStorage: AS;
let pa: PA;

beforeEach(() => {
  jest.resetModules();
  jest.doMock('@react-native-async-storage/async-storage', () =>
    jest.requireActual(
      '@react-native-async-storage/async-storage/jest/async-storage-mock',
    ),
  );
  AsyncStorage = jest.requireMock<AS>(
    '@react-native-async-storage/async-storage',
  );
  const {logger} = jest.requireActual<typeof import('../src/lib/utils/logger')>(
    '../src/lib/utils/logger',
  );
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  pa = jest.requireActual<PA>('../src/features/study/prepAccount');
});

/** Where the Mesa ended up, whether the move is marked as done, and the key
 *  the screen reads. */
async function trasElArranque(
  previo: Record<string, string>,
  sesion: string | null,
) {
  await AsyncStorage.setItem('@prep_notes', MESA);
  for (const [k, v] of Object.entries(previo)) {
    await AsyncStorage.setItem(k, v);
  }
  pa.managePrepAccount();
  await pa.setPrepAccount(sesion);
  const keys = (await AsyncStorage.getAllKeys()).slice().sort();
  return {
    mesaEn: keys.filter(k => k.startsWith('@prep_notes')),
    migrada: await AsyncStorage.getItem(MIGRADA),
    laPantallaLee: await pa.prepKey('@prep_notes'),
  };
}

describe('R9-665 — la Mesa de antes y la clave del reclamo', () => {
  it.each<
    [
      string,
      Record<string, string>,
      string | null,
      {mesaEn: string[]; migrada: string | null; laPantallaLee: string},
    ]
  >([
    [
      // Sin R9-665: `@prep_notes:ana-uid`, la cuenta VIEJA.
      'A — marca=vieja, reclamo=nueva, sin sesion: no se muda a la vieja; queda «sin cuenta»',
      {[OWNER]: VIEJA, [CLAIM]: NUEVA},
      null,
      {mesaEn: ['@prep_notes'], migrada: '1', laPantallaLee: '@prep_notes'},
    ],
    [
      // Sin R9-665: `@prep_notes:ana-uid`, y la pantalla de Beto la lee vacia.
      'B — marca=vieja, reclamo=nueva, la sesion de la nueva restaurada: va a la cuenta en sesion, que es la que la pantalla lee',
      {[OWNER]: VIEJA, [CLAIM]: NUEVA},
      NUEVA,
      {
        mesaEn: [`@prep_notes:${NUEVA}`],
        migrada: '1',
        laPantallaLee: `@prep_notes:${NUEVA}`,
      },
    ],
    [
      // CAMBIA A SABIENDAS: antes iba a `@prep_notes:beto-uid` (la marca decia
      // bien, por azar). Ninguna clave dice cual es la vieja: es el espejo de A.
      'C — al reves (marca=nueva, reclamo=vieja), sin sesion: tampoco se muda; queda «sin cuenta»',
      {[OWNER]: NUEVA, [CLAIM]: VIEJA},
      null,
      {mesaEn: ['@prep_notes'], migrada: '1', laPantallaLee: '@prep_notes'},
    ],
    [
      'D — control: las dos claves iguales, sin sesion: va a su dueño',
      {[OWNER]: VIEJA, [CLAIM]: VIEJA},
      null,
      {
        mesaEn: [`@prep_notes:${VIEJA}`],
        migrada: '1',
        laPantallaLee: '@prep_notes',
      },
    ],
    [
      'E — control: la mudanza ya hecha, claves distintas: no se mueve',
      {[OWNER]: VIEJA, [CLAIM]: NUEVA, [MIGRADA]: '1'},
      null,
      {mesaEn: ['@prep_notes'], migrada: '1', laPantallaLee: '@prep_notes'},
    ],
    [
      'F — la marca ausente y reclamo=nueva (el primer reclamo no llego): queda «sin cuenta»',
      {[CLAIM]: NUEVA},
      null,
      {mesaEn: ['@prep_notes'], migrada: '1', laPantallaLee: '@prep_notes'},
    ],
    [
      'G — control: un telefono de antes de la clave del reclamo (solo la marca): va a su dueño, como siempre',
      {[OWNER]: VIEJA},
      null,
      {
        mesaEn: [`@prep_notes:${VIEJA}`],
        migrada: '1',
        laPantallaLee: '@prep_notes',
      },
    ],
  ])('%s', async (_caso, previo, sesion, esperado) => {
    expect(await trasElArranque(previo, sesion)).toEqual(esperado);
  });

  it('H — la clave del reclamo no se puede leer: no se muda ni se marca; se intenta en el arranque siguiente', async () => {
    // The read of the claim key, by whichever method reads it.
    const mocks = (['getItem', 'multiGet'] as const).map(
      m => AsyncStorage[m] as unknown as jest.Mock,
    );
    const reales = mocks.map(m => m.getMockImplementation()!);
    let fallidas = 0;
    mocks.forEach((mock, i) =>
      mock.mockImplementation(async (...args: unknown[]) => {
        if (JSON.stringify(args[0]).includes(CLAIM)) {
          fallidas += 1;
          throw new Error('reclamo ilegible');
        }
        return reales[i](...args);
      }),
    );
    const r = await trasElArranque({[OWNER]: VIEJA, [CLAIM]: NUEVA}, null);
    mocks.forEach((mock, i) => mock.mockImplementation(reales[i]));
    // Sin leer el reclamo (R9-665): `fallidas: 0` y la Mesa en la vieja.
    expect({fallidas, ...r}).toEqual({
      fallidas: 1,
      mesaEn: ['@prep_notes'],
      migrada: null,
      laPantallaLee: '@prep_notes',
    });
  });
});
