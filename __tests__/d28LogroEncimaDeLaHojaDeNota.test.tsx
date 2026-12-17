/**
 * D28 (sesión 237) — el cuadro de un logro sale encima de lo que el usuario
 * está haciendo. LECTURA: esta suite NO cambia `src/` ni `app/`; documenta lo
 * que hace hoy el código.
 *
 * Visto en el emulador (corrida-D23.log, cab-360-f20-logro.png): con la hoja
 * de nota del lector abierta y el teclado arriba, apareció «¡Logro
 * Desbloqueado! Lector Dedicado» con «¡Genial!» y hubo que cerrarlo para
 * seguir.
 *
 * Lo REAL: ServicesProvider (la cola `newAchievements`), AchievementNotifications
 * (montado como hermano DESPUÉS de la pila, igual que en app/_layout.tsx),
 * AchievementUnlockedModal y la hoja de nota NoteEditorModal.
 * Lo sustituido: tema, idioma, versión, router, iconos, hápticos (contados),
 * el arranque de los servicios (sin base de datos) y el modal de imagen de la
 * nota.
 *
 * Jest no tiene ventanas nativas ni toques por posición: lo que se ve aquí es
 * qué `Modal` está visible y qué hace cada cierre. Que el cuadro quede ENCIMA
 * (Android lo abre como un Dialog nuevo, sobre el de la hoja) y que se coma
 * los toques lo mostró el emulador, no esta prueba.
 */
import {useState} from 'react';
import {Modal, Text} from 'react-native';
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';
import {AchievementNotifications} from '../src/components/AchievementNotifications';
import {ServicesProvider, useServices} from '../src/context/ServicesContext';
import {ACHIEVEMENT_DEFINITIONS} from '../src/lib/achievements/definitions';
import type {Achievement} from '../src/lib/achievements/types';

const mockColors = new Proxy({}, {get: () => '#123456'});
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, isDark: false}),
}));
jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, isDark: false}),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('../src/hooks/useReducedMotion', () => ({
  useReducedMotion: () => true,
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), warning: jest.fn()},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
// R9-159: un solo router simulado, estable entre llamadas.
const mockRouter = {push: jest.fn()};
jest.mock('expo-router', () => ({useRouter: () => mockRouter}));
jest.mock('../src/components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));
// El arranque de los servicios sin base de datos: el proveedor real se queda
// con su cola (`newAchievements`) y su `notifyAchievements`, que es lo que
// mira esta suite.
jest.mock('../src/lib/achievements/AchievementService', () => ({
  AchievementService: class {
    async initialize() {}
  },
}));
jest.mock('../src/lib/highlights/HighlightService', () => ({
  HighlightService: class {
    async initialize() {}
  },
}));
jest.mock('../src/lib/sync/adapters/notes', () => ({
  migrateNotesToVerseKeys: async () => {},
}));

const mockHaptics = jest.requireMock('@lib/haptics').haptics;

const fakeDb: any = {
  initialize: async () => {},
  migrateCanonicalBookKeys: async () => {},
};

const unlocked = (id: string): Achievement => {
  const def = ACHIEVEMENT_DEFINITIONS.find(a => a.id === id)!;
  return {
    ...def,
    currentProgress: def.requirement,
    isUnlocked: true,
    unlockedAt: Date.now(),
  };
};

const grab: {notify: null | ((a: Achievement[]) => void)} = {notify: null};
function Grab() {
  grab.notify = useServices().notifyAchievements;
  return null;
}

const DRAFT = 'Señor, en el valle de sombra';

/** El lector con su hoja de nota: el borrador vive en el padre (R9-57). */
function ReaderWithNoteSheet() {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState(DRAFT);
  return (
    <>
      <Text testID="draft-in-parent">{draft}</Text>
      <NoteEditorModal
        visible={open}
        verseReference="Salmos 23:4"
        verseText="Aunque ande en valle de sombra de muerte..."
        value={draft}
        initialValue=""
        onChangeText={setDraft}
        onSave={() => setOpen(false)}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

// El mismo orden que app/_layout.tsx: la pila (aquí, el lector) y DESPUÉS,
// como hermano, <AchievementNotifications />.
const App = () => (
  <ServicesProvider database={fakeDb}>
    <Grab />
    <ReaderWithNoteSheet />
    <AchievementNotifications />
  </ServicesProvider>
);

const visibleModals = () =>
  screen.UNSAFE_getAllByType(Modal).filter(m => m.props.visible);
const achievementModal = () =>
  screen
    .UNSAFE_getAllByType(Modal)
    .find(
      m =>
        m.props.visible &&
        m.props.transparent &&
        m.props.animationType === 'fade',
    );

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  mockHaptics.success.mockClear();
});

it('D28-1: con la hoja de nota abierta, el cuadro del logro se abre en el mismo instante, sin preguntar nada', async () => {
  render(<App />);
  await flush();
  // Antes: un solo Modal visible, la hoja de nota.
  expect(visibleModals()).toHaveLength(1);
  expect(screen.getByDisplayValue(DRAFT)).toBeTruthy();

  await act(async () => {
    grab.notify!([unlocked('verses_10')]);
  });
  await flush();

  // Después: DOS Modal visibles a la vez. El del logro se monta después de
  // la pila, así que Android lo presenta encima (Dialog nuevo).
  expect(visibleModals()).toHaveLength(2);
  expect(screen.getByText('Lector Dedicado')).toBeTruthy();
  expect(screen.getByText('¡Genial!')).toBeTruthy();
  // AchievementNotifications no recibe nada sobre la hoja: no hay prop, ni
  // contexto, ni espera. Lo único que mira es su propia cola.
  expect(achievementModal()).toBeTruthy();
});

it('D28-2: «atrás» (onRequestClose del cuadro) cierra solo el cuadro; la hoja y el borrador siguen', async () => {
  render(<App />);
  await flush();
  await act(async () => {
    grab.notify!([unlocked('verses_10')]);
  });
  await flush();
  expect(visibleModals()).toHaveLength(2);

  // Android entrega «atrás» al Dialog de arriba: el del logro.
  await act(async () => {
    achievementModal()!.props.onRequestClose();
  });
  await flush();

  expect(visibleModals()).toHaveLength(1);
  expect(screen.queryByText('¡Genial!')).toBeNull();
  // El texto no se pierde: es estado del padre, no de la ventana.
  expect(screen.getByDisplayValue(DRAFT)).toBeTruthy();
  expect(screen.getByTestId('draft-in-parent').props.children).toBe(DRAFT);
});

it('D28-3: el fondo oscuro del cuadro cierra el cuadro (un toque que iba a la hoja se gasta en cerrarlo)', async () => {
  render(<App />);
  await flush();
  await act(async () => {
    grab.notify!([unlocked('verses_10')]);
  });
  await flush();

  // El fondo (Pressable a pantalla completa) llama a onClose: en el teléfono,
  // cualquier toque fuera de la tarjeta (sobre la hoja que se ve detrás) va a
  // este Pressable y no a la hoja.
  const modal = achievementModal()!;
  const backdrop = modal.findAll(
    n =>
      typeof n.props.onPress === 'function' &&
      n.props.importantForAccessibility === 'no-hide-descendants',
  )[0];
  expect(backdrop).toBeTruthy();
  await act(async () => {
    backdrop.props.onPress();
  });
  await flush();
  expect(visibleModals()).toHaveLength(1);
  expect(screen.getByDisplayValue(DRAFT)).toBeTruthy();
});

it('D28-4: dos logros juntos son dos cuadros seguidos: dos toques y dos vibraciones', async () => {
  render(<App />);
  await flush();
  await act(async () => {
    // Lo que devuelve trackVersesRead en una lectura que cruza dos metas.
    grab.notify!([unlocked('first_verse'), unlocked('verses_10')]);
  });
  await flush();

  expect(screen.getByText('Primeros Pasos')).toBeTruthy();
  expect(screen.queryByText('Lector Dedicado')).toBeNull();
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.press(screen.getByText('¡Genial!'));
  });
  await flush();
  // El segundo sale enseguida, sin pausa, encima de la misma hoja.
  expect(screen.getByText('Lector Dedicado')).toBeTruthy();
  expect(visibleModals()).toHaveLength(2);
  expect(mockHaptics.success).toHaveBeenCalledTimes(2);

  await act(async () => {
    fireEvent.press(screen.getByText('¡Genial!'));
  });
  await flush();
  expect(screen.queryByText('¡Genial!')).toBeNull();
  expect(visibleModals()).toHaveLength(1);
  expect(screen.getByDisplayValue(DRAFT)).toBeTruthy();
});

it('D28-5: un logro que llega mientras otro está arriba espera su turno en la cola (no se pierde ni se junta)', async () => {
  render(<App />);
  await flush();
  await act(async () => {
    grab.notify!([unlocked('first_verse')]);
  });
  await flush();
  await act(async () => {
    grab.notify!([unlocked('first_note')]);
  });
  await flush();
  expect(screen.getByText('Primeros Pasos')).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByText('¡Genial!'));
  });
  await flush();
  // Un cuadro por logro, nunca uno que los agrupe.
  expect(screen.queryByText('Primeros Pasos')).toBeNull();
  expect(visibleModals()).toHaveLength(2);
});
