/**
 * R9-469 (con R9-546) — «Combinar» guarda cada campo con el tipo del CAMPO, y
 * un cuadro que no se tocó guarda lo que había, tal cual.
 *
 * Antes, el borrador se sembraba con `formatValue`: un `null` era «—» y una
 * lista vacía «[]», y al guardar el tipo se adivinaba por el valor de este
 * teléfono. «Guardar» sin tocar escribía la nota «—» y creaba la colección
 * «[]» en los dos teléfonos y en la nube; una colección «Fe, esperanza» volvía
 * partida en «Fe» y «esperanza» (las listas se unían y partían por comas); un
 * puntaje que aquí era `null` volvía como el texto "4"; vaciar el puntaje
 * mandaba `0`, que la tabla de favoritos rechaza (`CHECK rating 1..5`).
 *
 * El motor es un `SyncEngine` REAL con un adaptador en memoria (molde de
 * `conflictsScreenCurrentLocal`), y la prueba fija lo que le llega a
 * `resolveConflict` en cada tipo de campo: texto, lista, número y vacío. El
 * motor no cambia: recibe la misma forma de entidad que antes.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ConflictsScreen from '../app/(tabs)/conflicts';
import {SyncEngine} from '../src/lib/sync/SyncEngine';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';
import {logger} from '../src/lib/utils/logger';
import {FAVORITE_CATEGORIES} from '../src/context/FavoritesContext';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const mockSnapshotCbs = new Map<string, (snapshot: unknown) => void>();
const mockSets: Array<{path: string; id: string; data: unknown}> = [];
jest.mock('../src/lib/sync/firestore', () => {
  const collection = (path: string) => {
    const query = {
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      get: async () => ({docs: [], docChanges: () => [], size: 0}),
      onSnapshot: (...args: unknown[]) => {
        const cb = args.find(a => typeof a === 'function') as Parameters<
          typeof mockSnapshotCbs.set
        >[1];
        mockSnapshotCbs.set(path, cb);
        return () => mockSnapshotCbs.delete(path);
      },
      doc: (id: string) => ({
        set: async (data: unknown) => {
          mockSets.push({path, id, data});
        },
      }),
    };
    return query;
  };
  const firestoreFn = () => ({collection});
  return {
    __esModule: true,
    getFirestore: () => firestoreFn,
    serverTimestamp: () => 'SERVER_TS',
    __resetFirestoreCacheForTests: () => {},
  };
});

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: () =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
  },
}));

let mockEngine: SyncEngine | null = null;
jest.mock('@context/SyncEngineContext', () => {
  const ReactActual = require('react');
  return {
    useSyncEngineOptional: () =>
      mockEngine
        ? {engine: mockEngine, state: mockEngine.getState()}
        : undefined,
    useConflicts: () => {
      const [conflicts, setConflicts] = ReactActual.useState(
        mockEngine!.getState().conflicts,
      );
      ReactActual.useEffect(
        () =>
          mockEngine!.subscribe((s: {conflicts: unknown}) =>
            setConflicts(s.conflicts),
          ),
        [],
      );
      return conflicts;
    },
  };
});

// ONE router object, like the real useRouter() (R9-159): a fresh one per
// render would hide a useCallback that is missing a dependency.
const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, [cb]),
  };
});

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

jest.mock('@lib/a11y/focusTrap', () => ({
  focusTrapProps: () => ({}),
}));

const mockToast = {success: jest.fn(), error: jest.fn()};
jest.mock('@context/ToastContext', () => ({
  useToast: () => mockToast,
}));

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000000',
      surface: '#111111',
      border: '#222222',
      primary: '#6366f1',
      text: '#ffffff',
      textSecondary: '#cccccc',
      textTertiary: '#999999',
      warning: '#f59e0b',
      error: '#ef4444',
      overlay: '#00000080',
    },
    gradient: undefined,
  }),
}));

jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

const t = require('../src/i18n/translations').translations.es;

type Fav = Record<string, unknown>;

const UID = 'uid-combinar-tipos';
const PATH = `users/${UID}/favorites`;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise(r => setImmediate(r));
    });
  }
}

/** A real conflict on favorite `f1`: `local` here, `remote` from the other
 *  phone 5 s later (inside the 30 s window). */
async function conflicto(local: Fav, remote: Fav) {
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  const detectedAt = Date.now() - 120_000;
  const base = {
    verseId: 'Romans:8:28',
    book: 'Romans',
    chapter: 8,
    verse: 28,
    text: 'Y sabemos que a los que aman a Dios…',
    createdAt: detectedAt - 1000,
  };
  const localStore = new Map<string, SyncEntity<Fav>>();
  const adapter: SyncAdapter<Fav> = {
    collection: 'favorites',
    async getLocal(id) {
      return localStore.get(id) ?? null;
    },
    async applyRemoteUpsert(id, data) {
      localStore.set(id, data);
    },
    async applyRemoteDelete(id) {
      localStore.delete(id);
    },
    async pullAllLocal() {
      return [];
    },
    getMaterialFields: () => ['note', 'category', 'rating', 'tags'],
  };
  localStore.set('f1', {...base, ...local, updatedAt: detectedAt});
  const engine = new SyncEngine();
  mockEngine = engine;
  engine.register(adapter as SyncAdapter<unknown>);
  await engine.start(UID);
  mockSnapshotCbs.get(PATH)!({
    docChanges: () => [
      {
        type: 'modified',
        doc: {
          id: 'f1',
          exists: true,
          data: () => ({...base, ...remote, updatedAt: detectedAt + 5_000}),
        },
      },
    ],
  });
  await settle();
  const [conflict] = engine.getConflicts();
  // Control: a real conflict on the four editable fields.
  expect(conflict.differingFields).toEqual([
    'note',
    'category',
    'rating',
    'tags',
  ]);
  const resolveSpy = jest.spyOn(engine, 'resolveConflict');
  return {engine, localStore, conflict, resolveSpy};
}

/** Open «Combinar»; the merge boxes by field. R9-727 — the category is
 *  picked from its options (radios by label), not typed: it has no box. */
async function abrirCombinar(fields: readonly string[]) {
  const screen = render(<ConflictsScreen />);
  await settle();
  fireEvent.press(screen.getByLabelText(t.conflicts.merge));
  await settle();
  const inputs = screen.getAllByPlaceholderText(t.conflicts.mergePlaceholder);
  const typed = fields.filter(f => f !== 'category');
  const box = (f: string) => inputs[typed.indexOf(f)];
  const opcion = (key: string) =>
    screen.getByRole('radio', {name: categoryLabel(key)});
  /** Change a field as the user can: type in its box, or pick its option. */
  const tocar = (f: string, v: string) =>
    f === 'category'
      ? fireEvent.press(opcion(v))
      : fireEvent.changeText(box(f), v);
  return {screen, box, opcion, tocar};
}

/** The favorite categories: the app's one list (R9-727). */
const FAV_KEYS = FAVORITE_CATEGORIES;

function categoryLabel(key: string): string {
  return (
    (t.conflicts.favoriteCategoryLabels as Record<string, string>)[key] ??
    (t.highlights.categories as Record<string, string>)[key]
  );
}

/** Which category option is selected (by key), or null. */
function elegida(screen: ReturnType<typeof render>): string | null {
  const on = FAV_KEYS.filter(
    k =>
      screen.getByRole('radio', {name: categoryLabel(k)}).props
        .accessibilityState?.selected === true,
  );
  return on.length === 1 ? on[0] : on.length === 0 ? null : on.join('+');
}

async function guardar(screen: ReturnType<typeof render>) {
  fireEvent.press(screen.getByText(t.conflicts.saveMerge));
  await settle();
  await act(async () => {
    await mockEngine!.__flushForTests();
  });
  await settle();
}

function editables(d: Fav | undefined) {
  if (!d) return null;
  return {note: d.note, category: d.category, rating: d.rating, tags: d.tags};
}

function lastPushed() {
  const p = mockSets.filter(s => s.path === PATH && s.id === 'f1');
  return p.length ? editables(p[p.length - 1].data as Fav) : null;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockSnapshotCbs.clear();
  mockSets.length = 0;
  mockToast.success.mockClear();
  mockToast.error.mockClear();
});

afterEach(() => {
  mockEngine?.stop();
  mockEngine = null;
});

describe('R9-469 — «Combinar» guarda cada campo con el tipo del campo', () => {
  it('R9-727 — las opciones de categoría son FAVORITE_CATEGORIES, en su orden', async () => {
    // La lista del tipo `FavoriteCategory` y la de Conflictos son la misma:
    // una categoría que se agregue, quite o mueva ahí, se ve aquí igual.
    const {conflict} = await conflicto(
      {note: null, category: 'promise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, opcion} = await abrirCombinar(conflict.differingFields);
    const radios = screen.getAllByRole('radio');
    const posiciones = FAVORITE_CATEGORIES.map(k => radios.indexOf(opcion(k)));

    expect({total: radios.length, posiciones}).toEqual({
      total: FAVORITE_CATEGORIES.length,
      posiciones: FAVORITE_CATEGORIES.map((_, i) => i),
    });
  });

  it('«Guardar» sin tocar: la nota vacía sigue `null`, las colecciones `[]`, el puntaje el número', async () => {
    const {localStore, conflict, resolveSpy} = await conflicto(
      {note: null, category: 'promise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, box} = await abrirCombinar(conflict.differingFields);
    // El borrador arranca con el valor REAL: vacío si es vacío.
    const borrador = [
      box('note').props.value,
      elegida(screen),
      box('rating').props.value,
      box('tags').props.value,
    ];

    await guardar(screen);

    const esperado = {note: null, category: 'promise', rating: 3, tags: []};
    expect({
      borrador,
      motor: editables(resolveSpy.mock.calls[0]?.[2] as Fav),
      local: editables(localStore.get('f1')),
      subido: lastPushed(),
    }).toEqual({
      borrador: ['', 'promise', '3', ''],
      motor: esperado,
      local: esperado,
      subido: esperado,
    });
    expect(resolveSpy.mock.calls[0]?.slice(0, 2)).toEqual([
      'favorites__f1',
      'merge',
    ]);
  });

  it('R9-546 — una colección con coma sigue siendo UNA al guardar, sin tocar su cuadro', async () => {
    const {localStore, conflict, resolveSpy} = await conflicto(
      {
        note: 'nota mía',
        category: 'promise',
        rating: 3,
        tags: ['Fe, esperanza'],
      },
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: []},
    );
    const {screen, box} = await abrirCombinar(conflict.differingFields);
    fireEvent.changeText(box('note'), 'nota combinada');

    await guardar(screen);

    expect({
      motor: (resolveSpy.mock.calls[0]?.[2] as Fav | undefined)?.tags,
      local: localStore.get('f1')?.tags,
      subido: lastPushed()?.tags,
    }).toEqual({
      motor: ['Fe, esperanza'],
      local: ['Fe, esperanza'],
      subido: ['Fe, esperanza'],
    });
  });

  it('lo escrito sale con el tipo del campo: texto, texto vaciado, lista por líneas, número aunque aquí fuera `null`', async () => {
    const {conflict, resolveSpy} = await conflicto(
      // Un puntaje `null` (un registro viejo): el tipo no puede salir de aquí.
      {
        note: 'nota mía',
        category: 'promise',
        rating: null,
        tags: ['Fe, esperanza'],
      },
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, box, tocar} = await abrirCombinar(conflict.differingFields);
    fireEvent.changeText(box('note'), '   ');
    tocar('category', 'prayer');
    fireEvent.changeText(box('rating'), '4');
    fireEvent.changeText(box('tags'), 'Fe, esperanza\n Paz \n\n');

    await guardar(screen);

    expect(editables(resolveSpy.mock.calls[0]?.[2] as Fav)).toEqual({
      note: null,
      category: 'prayer',
      rating: 4,
      tags: ['Fe, esperanza', 'Paz'],
    });
    expect(mockToast.success).toHaveBeenCalledWith(t.conflicts.resolvedToast);
  });

  it('vaciar el puntaje no manda `0`: avisa, no resuelve y no sube nada', async () => {
    const {engine, conflict, resolveSpy} = await conflicto(
      {note: 'nota mía', category: 'promise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, box} = await abrirCombinar(conflict.differingFields);
    fireEvent.changeText(box('rating'), '');

    await guardar(screen);

    expect({
      motor: resolveSpy.mock.calls.map(c => (c[2] as Fav | undefined)?.rating),
      aviso: mockToast.error.mock.calls.map(c => c[0]),
      subido: lastPushed(),
      sigue: engine.getConflicts().map(c => c.id),
    }).toEqual({
      motor: [],
      aviso: [t.conflicts.mergeInvalidRating],
      subido: null,
      sigue: ['favorites__f1'],
    });
  });
});

/**
 * Revisor C (S195) — un cuadro que el usuario NO tocó guarda el valor tal
 * cual, con su tipo, aunque esté «sucio». Sin la línea del `continue` en
 * `applyMerge`, el cuadro sin tocar se re-parsea por el tipo del campo y la
 * pantalla altera, en el teléfono y en la nube, un dato que nadie editó.
 * Cada caso deja un cuadro sin tocar y toca OTRO, para que haya algo que
 * guardar. Un puntaje válido (1..5) o un texto con espacios alrededor y
 * letras adentro vuelven iguales aun re-parseados: no discriminan, y el
 * caso del puntaje es el `null` de un registro viejo.
 */
describe('R9-469 — un cuadro sin tocar guarda su valor tal cual (revisor C)', () => {
  const remoto = {
    note: 'nota del otro',
    category: 'prayer',
    rating: 5,
    tags: ['Paz'],
  };
  const casos: Array<{
    nombre: string;
    local: Fav;
    tocar: [string, string];
  }> = [
    {
      nombre: 'una lista con espacios y un elemento vacío no se limpia',
      local: {
        note: 'nota mía',
        category: 'promise',
        rating: 3,
        tags: [' Paz ', ''],
      },
      tocar: ['note', 'nota combinada'],
    },
    {
      nombre: 'un texto de solo espacios no pasa a `null`',
      local: {note: '   ', category: 'promise', rating: 3, tags: []},
      tocar: ['category', 'prayer'],
    },
    {
      nombre: "un texto vacío `''` no pasa a `null`",
      local: {note: '', category: 'promise', rating: 3, tags: []},
      tocar: ['category', 'prayer'],
    },
    {
      nombre: "un `null` no pasa a `''`",
      local: {note: 'nota mía', category: null, rating: 3, tags: []},
      tocar: ['note', 'nota combinada'],
    },
    {
      nombre: 'un puntaje `null` (registro viejo) se guarda, sin aviso',
      local: {note: 'nota mía', category: 'promise', rating: null, tags: []},
      tocar: ['note', 'nota combinada'],
    },
  ];

  it.each(casos)('$nombre', async ({local, tocar}) => {
    const {conflict, resolveSpy} = await conflicto(local, remoto);
    const {screen, tocar: cambiar} = await abrirCombinar(
      conflict.differingFields,
    );
    cambiar(tocar[0], tocar[1]);

    await guardar(screen);

    expect({
      motor: editables(resolveSpy.mock.calls[0]?.[2] as Fav),
      aviso: mockToast.error.mock.calls.map(c => c[0]),
    }).toStrictEqual({
      motor: {...editables(local), [tocar[0]]: tocar[1]},
      aviso: [],
    });
  });
});

describe('R9-545 — el modal de «Combinar» dice de qué versículo es', () => {
  it('la cita bajo el título, y la categoría por su nombre junto a lo que toma el cuadro', async () => {
    const {conflict} = await conflicto(
      {note: 'nota mía', category: 'promise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen} = await abrirCombinar(conflict.differingFields);

    expect({
      cita:
        screen.queryByText(
          `${t.conflicts.insights.collectionLabels.favorites} · Romanos 8:28`,
        ) !== null,
      tuya:
        screen.queryByText(
          new RegExp(`${t.conflicts.mineHint}: Promesa \\(promise\\)`),
        ) !== null,
      remota:
        screen.queryByText(
          new RegExp(`${t.conflicts.theirsHint}: Oración \\(prayer\\)`),
        ) !== null,
    }).toEqual({cita: true, tuya: true, remota: true});
  });
});

/**
 * R9-727 — in «Combinar» the category was a free text box: «inexistente»
 * reached the engine, the phone and the cloud (S197 probe, `dC-sonda`). Now
 * it is picked among the favorite categories the app defines; a stored key
 * outside them is said, and stays only if the user picks nothing.
 */
describe('R9-727 — «Combinar»: la categoría se elige entre las que existen', () => {
  it('sin cuadro de texto: las seis categorías como opciones, la actual elegida, y se guarda la que se elige', async () => {
    const {localStore, conflict, resolveSpy} = await conflicto(
      {note: 'nota mía', category: 'promise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, opcion} = await abrirCombinar(conflict.differingFields);
    const antes = {
      cuadros: screen.getAllByPlaceholderText(t.conflicts.mergePlaceholder)
        .length,
      opciones: screen.getAllByRole('radio').length,
      elegida: elegida(screen),
    };
    fireEvent.press(opcion('worship'));
    const despues = elegida(screen);

    await guardar(screen);

    expect({
      antes,
      despues,
      motor: (resolveSpy.mock.calls[0]?.[2] as Fav | undefined)?.category,
      local: localStore.get('f1')?.category,
      subido: lastPushed()?.category,
    }).toEqual({
      antes: {cuadros: 3, opciones: 6, elegida: 'promise'},
      despues: 'worship',
      motor: 'worship',
      local: 'worship',
      subido: 'worship',
    });
  });

  it('una categoría vieja que no existe se dice, ninguna opción la toma, y sin elegir otra se queda como está', async () => {
    const {conflict, resolveSpy} = await conflicto(
      {note: 'nota mía', category: 'praise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, box} = await abrirCombinar(conflict.differingFields);
    const aviso = t.conflicts.mergeChoiceInvalid.replace('{{value}}', 'praise');
    const antes = {
      aviso: screen.queryByText(aviso) !== null,
      elegida: elegida(screen),
    };
    fireEvent.changeText(box('note'), 'nota combinada');

    await guardar(screen);

    expect({
      antes,
      motor: (resolveSpy.mock.calls[0]?.[2] as Fav | undefined)?.category,
    }).toEqual({
      antes: {aviso: true, elegida: null},
      motor: 'praise',
    });
  });

  it('la categoría de un favorito no se puede dejar vacía: tocar la elegida no la quita', async () => {
    const {conflict, resolveSpy} = await conflicto(
      {note: 'nota mía', category: 'promise', rating: 3, tags: []},
      {note: 'nota del otro', category: 'prayer', rating: 5, tags: ['Paz']},
    );
    const {screen, box, opcion} = await abrirCombinar(conflict.differingFields);
    fireEvent.press(opcion('promise'));
    fireEvent.changeText(box('note'), 'nota combinada');
    const ahora = elegida(screen);

    await guardar(screen);

    expect({
      ahora,
      motor: (resolveSpy.mock.calls[0]?.[2] as Fav | undefined)?.category,
    }).toEqual({ahora: 'promise', motor: 'promise'});
  });
});
