/**
 * R9-763 — la Mesa de antes de R9-59 (las claves sin sufijo, sin la marca
 * `@prep_by_account`) va a su dueño, y el dueño lo dicen las dos claves del
 * almacén (R9-665). En el estado c8 de R9-740 las dos dicen «Beto» y la
 * última cuenta que entró es Carla: el reclamo de Carla no llegó, y el dueño
 * es desconocido (`lastAccountBelievesOwner`, la regla que ya siguen
 * `AuthContext` y el motor). La migración leía solo las dos claves y movía la
 * Mesa a Beto.
 *
 * Precondición (medida en el arnés real de c8, `s197-r9-692-...`): tras c8
 * la marca de la migración ya está ('1'); el caso pide además que su
 * escritura haya fallado en todo proceso anterior. Aquí el disco se siembra
 * en ese estado y corre el primer estado de auth real (`setPrepAccount`).
 */

type PA = typeof import('../src/features/study/prepAccount');
type AS = typeof import('@react-native-async-storage/async-storage').default;
let AsyncStorage: AS;
let pa: PA;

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
  pa = jest.requireActual<PA>('../src/features/study/prepAccount');
  pa.__resetPrepAccountForTests();
  await AsyncStorage.clear();
});

const OWNER = '@local_store_owner_uid';
const CLAIM = `${OWNER}:claiming`;
const LAST = '@auth_last_account_uid';
const MESA = JSON.stringify({
  'John/3/16-21': {sections: {observation: 'de antes'}, updatedAt: 1},
});

/** El disco en c8 (con `last`), el primer estado de auth con `uid`: dónde
 *  quedó la Mesa de antes, y la marca. */
async function donde(last: string | null, uid: string | null) {
  await AsyncStorage.multiSet([
    ['@prep_notes', MESA],
    [OWNER, 'beto'],
    [CLAIM, 'beto'],
  ]);
  if (last !== null) await AsyncStorage.setItem(LAST, last);
  pa.managePrepAccount();
  await pa.setPrepAccount(uid);
  return {
    mesa: (await AsyncStorage.getAllKeys())
      .filter(k => k.startsWith('@prep_notes'))
      .sort(),
    marca: await AsyncStorage.getItem('@prep_by_account'),
  };
}

describe('R9-763 — la migración de la Mesa vieja sigue la regla de la última cuenta', () => {
  it('c8 con Carla en sesión: la Mesa de antes va a Carla, no a Beto', async () => {
    expect(await donde('carla', 'carla')).toEqual({
      mesa: ['@prep_notes:carla'],
      marca: '1',
    });
  });

  it('c8 sin sesión: la Mesa de antes se queda en la «sin cuenta»', async () => {
    expect(await donde('carla', null)).toEqual({
      mesa: ['@prep_notes'],
      marca: '1',
    });
  });

  it('c8 con la cuenta de Carla borrada («(deleted)»): tampoco va a Beto', async () => {
    expect(await donde('(deleted)', null)).toEqual({
      mesa: ['@prep_notes'],
      marca: '1',
    });
  });

  it('control: la última cuenta es Beto: va a Beto, como hoy', async () => {
    expect(await donde('beto', null)).toEqual({
      mesa: ['@prep_notes:beto'],
      marca: '1',
    });
  });

  it('control: sin última cuenta escrita (un teléfono de antes): va a Beto, como hoy', async () => {
    expect(await donde(null, 'carla')).toEqual({
      mesa: ['@prep_notes:beto'],
      marca: '1',
    });
  });
});
