/**
 * R9-727 — «Combinar» on a highlight: the color and the category are picked
 * among the ones the app defines (the reader's palette, `HighlightColor`;
 * the highlights editor's categories, `HighlightCategory`), not typed. Before,
 * both were free text boxes and any key could be saved.
 *
 * The screen is the real one; the engine is a stub that answers the read of
 * the local copy and records what `resolveConflict` receives (the real-engine
 * path for favorites is in `conflictsScreenMergeTypes`). The record comes
 * from the real highlight payload builder.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import ConflictsScreen from '../app/(tabs)/conflicts';
import type {ConflictRecord} from '../src/lib/sync/types';
import {buildHighlightRemotePayload} from '../src/lib/sync/adapters/highlights';
import {HighlightCategory, HighlightColor} from '../src/lib/highlights';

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
      onPrimary: '#ffffff',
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

let mockConflicts: ConflictRecord[] = [];
let mockSyncCtx: unknown;
jest.mock('@context/SyncEngineContext', () => ({
  useSyncEngineOptional: () => mockSyncCtx,
  useConflicts: () => mockConflicts,
}));

const t = require('../src/i18n/translations').translations.es;
const T = 1_700_000_000_000;
type Rec = ConflictRecord['localVersion'];

function highlight(color: string, category: HighlightCategory | null): Rec {
  return {
    ...buildHighlightRemotePayload({
      id: 'Romans:8:28',
      verseId: 'Romans:8:28',
      bookId: 'Romans',
      chapter: 8,
      verse: 28,
      color: color as HighlightColor,
      category: category ?? undefined,
      createdAt: T,
      updatedAt: T,
    }),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** A highlight conflict on color and category; «Combinar» open. */
async function abrir(local: Rec, remote: Rec) {
  const resolveConflict = jest.fn(async () => {});
  mockSyncCtx = {
    engine: {readCurrentLocal: jest.fn(async () => local), resolveConflict},
  };
  mockConflicts = [
    {
      id: 'highlights__Romans:8:28',
      collection: 'highlights',
      docId: 'Romans:8:28',
      localVersion: local,
      remoteVersion: remote,
      differingFields: ['color', 'category'],
      detectedAt: T,
    },
  ];
  const screen = render(<ConflictsScreen />);
  await settle();
  fireEvent.press(screen.getByLabelText(t.conflicts.merge));
  await settle();
  const radio = (name: string) => screen.getByRole('radio', {name});
  const guardar = async () => {
    fireEvent.press(screen.getByText(t.conflicts.saveMerge));
    await settle();
  };
  const sent = () =>
    (resolveConflict.mock.calls[0] as unknown[] | undefined)?.[2] as
      Record<string, unknown> | undefined;
  return {screen, radio, guardar, sent};
}

function seleccionada(screen: ReturnType<typeof render>, name: string) {
  return (
    screen.getByRole('radio', {name}).props.accessibilityState?.selected ===
    true
  );
}

beforeEach(() => {
  mockToast.success.mockClear();
  mockToast.error.mockClear();
});

describe('R9-727 — «Combinar» en un resaltado: color y categoría se eligen', () => {
  it('sin cuadros de texto: 8 colores y 8 categorías, las actuales elegidas; se guarda lo elegido', async () => {
    const {screen, radio, guardar, sent} = await abrir(
      highlight(HighlightColor.YELLOW, HighlightCategory.PROMISE),
      highlight(HighlightColor.BLUE, HighlightCategory.PRAYER),
    );
    const antes = {
      cuadros: screen.queryAllByPlaceholderText(t.conflicts.mergePlaceholder)
        .length,
      opciones: screen.getAllByRole('radio').length,
      amarillo: seleccionada(screen, 'amarillo'),
      promesa: seleccionada(screen, 'Promesa'),
    };
    fireEvent.press(radio('verde'));
    fireEvent.press(radio('Estudio'));

    await guardar();

    expect({antes, color: sent()?.color, category: sent()?.category}).toEqual({
      antes: {cuadros: 0, opciones: 16, amarillo: true, promesa: true},
      color: HighlightColor.GREEN,
      category: HighlightCategory.STUDY,
    });
  });

  it('la categoría de un resaltado se puede quitar (tocar la elegida), como en el editor: sale `null`', async () => {
    const {screen, radio, guardar, sent} = await abrir(
      highlight(HighlightColor.YELLOW, HighlightCategory.PROMISE),
      highlight(HighlightColor.BLUE, HighlightCategory.PRAYER),
    );
    fireEvent.press(radio('Promesa'));
    const quitada = !seleccionada(screen, 'Promesa');

    await guardar();

    expect({quitada, category: sent()?.category, color: sent()?.color}).toEqual(
      {quitada: true, category: null, color: HighlightColor.YELLOW},
    );
  });

  it('el color no se puede dejar vacío: tocar el elegido no lo quita', async () => {
    const {screen, radio, guardar, sent} = await abrir(
      highlight(HighlightColor.YELLOW, HighlightCategory.PROMISE),
      highlight(HighlightColor.BLUE, HighlightCategory.PRAYER),
    );
    fireEvent.press(radio('amarillo'));
    fireEvent.press(radio('Oración'));
    const sigue = seleccionada(screen, 'amarillo');

    await guardar();

    expect({sigue, color: sent()?.color}).toEqual({
      sigue: true,
      color: HighlightColor.YELLOW,
    });
  });

  it('un hex de la paleta guardado en minúscula marca su color, sin aviso, y se guarda tal cual', async () => {
    // `sameChoice` compara sin mayúsculas: un hex es el mismo color en
    // cualquier caso. Con una comparación exacta, ninguna opción quedaba
    // elegida y salía el aviso de «fuera de la paleta».
    const guardado = HighlightColor.YELLOW.toLowerCase();
    const {screen, guardar, sent} = await abrir(
      highlight(guardado, HighlightCategory.PROMISE),
      highlight(HighlightColor.BLUE, HighlightCategory.PRAYER),
    );
    const aviso = t.conflicts.mergeChoiceInvalid.replace('{{value}}', guardado);
    const antes = {
      amarillo: seleccionada(screen, 'amarillo'),
      aviso: screen.queryByText(aviso) !== null,
    };

    await guardar();

    expect({antes, color: sent()?.color}).toEqual({
      antes: {amarillo: true, aviso: false},
      color: guardado,
    });
  });

  it('un color fuera de la paleta se dice y ninguna opción lo toma; elegir uno lo reemplaza por uno válido', async () => {
    const {screen, radio, guardar, sent} = await abrir(
      highlight('#123456', HighlightCategory.PROMISE),
      highlight(HighlightColor.BLUE, HighlightCategory.PRAYER),
    );
    const aviso = t.conflicts.mergeChoiceInvalid.replace(
      '{{value}}',
      '#123456',
    );
    const colores = Object.values(HighlightColor).length;
    const antes = {
      aviso: screen.queryByText(aviso) !== null,
      coloresElegidos: screen
        .getAllByRole('radio')
        .slice(0, colores)
        .filter(r => r.props.accessibilityState?.selected === true).length,
    };
    fireEvent.press(radio('azul'));
    const despues = screen.queryByText(aviso) !== null;

    await guardar();

    expect({antes, despues, color: sent()?.color}).toEqual({
      antes: {aviso: true, coloresElegidos: 0},
      despues: false,
      color: HighlightColor.BLUE,
    });
  });
});
