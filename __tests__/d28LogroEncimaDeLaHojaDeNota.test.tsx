/**
 * D28 (sesión 237) — el aviso de un logro y lo que el usuario está haciendo.
 *
 * Antes (lo que fijaba la primera versión de esta suite, commit 629ba169):
 * el logro abría un CUADRO, un `Modal` de Android (una ventana nueva) encima
 * de la hoja de nota abierta, que se comía el primer toque, con un cuadro y
 * una vibración POR logro. Visto en el emulador (corrida-D23.log,
 * cab-360-f20-logro.png).
 *
 * Ahora (decisión de Victor, C + D): un aviso chico, el toast global, que no
 * abre ventana ni se come toques; varios logros juntos, un solo aviso y una
 * sola vibración; y nunca corta otro toast que esté en pantalla (espera su
 * turno). D28-1 y D28-4 se invirtieron; D28-2, D28-3 y D28-5 se adaptaron
 * (sin cuadro no hay «atrás» ni fondo que lo cierren); D28-9 y D28-10 son
 * nuevas (el turno con los otros toasts).
 *
 * Lo REAL: ServicesProvider (la cola `newAchievements`), AchievementNotifications
 * (montado como hermano DESPUÉS de la pila, igual que en app/_layout.tsx, y
 * DENTRO del ToastProvider), el ToastProvider y el Toast, y la hoja de nota
 * NoteEditorModal con su ToastHost. Lo sustituido: tema, idioma, versión,
 * router, iconos, hápticos (contados), el arranque de los servicios (sin base
 * de datos) y el modal de imagen de la nota.
 *
 * Jest no tiene ventanas nativas ni toques por posición: lo que se ve aquí es
 * qué `Modal` está visible, en qué árbol se dibuja el aviso y qué hace.
 */
import {useState} from 'react';
import {Dimensions, Modal, Text} from 'react-native';
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react-native';
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';
import {AchievementNotifications} from '../src/components/AchievementNotifications';
import {ServicesProvider, useServices} from '../src/context/ServicesContext';
import {ToastProvider, useToast} from '../src/context/ToastContext';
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
jest.mock('expo-blur', () => {
  const {View: RNView} = require('react-native');
  return {BlurView: RNView};
});
// R9-159: un solo router simulado, estable entre llamadas.
// canDismiss: como desde una pantalla de la pila raíz (Lectio); desde una
// pestaña, ver d28LogroVerDesdeCadaPantalla.
const mockRouter = {
  push: jest.fn(),
  dismissTo: jest.fn(),
  navigate: jest.fn(),
  canDismiss: () => true,
};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  // Getter: la fábrica corre antes de que exista `mockRouter`.
  get router() {
    return mockRouter;
  },
}));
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

const grab: {
  notify: null | ((a: Achievement[]) => void);
  toast: null | ReturnType<typeof useToast>;
} = {notify: null, toast: null};
function Grab() {
  grab.notify = useServices().notifyAchievements;
  grab.toast = useToast();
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

// El mismo orden que app/_layout.tsx: el ToastProvider envuelve AppContent,
// que monta la pila (aquí, el lector) y DESPUÉS, como hermano,
// <AchievementNotifications />.
const App = ({sheet = true}: {sheet?: boolean}) => (
  <ServicesProvider database={fakeDb}>
    <ToastProvider>
      <Grab />
      {sheet ? <ReaderWithNoteSheet /> : null}
      <AchievementNotifications />
    </ToastProvider>
  </ServicesProvider>
);

const visibleModals = () =>
  screen.UNSAFE_queryAllByType(Modal).filter(m => m.props.visible);
const noteSheet = () => visibleModals()[0];

const ONE_DEDICATED = '🏅 ¡Logro desbloqueado! Lector Dedicado (+10 puntos)';

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
/** Avanza el reloj de a poco: el toast se va con un setTimeout y una
 * animación de salida (cuadros de animación con el reloj falso). */
async function advance(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    await act(async () => {
      jest.advanceTimersByTime(100);
    });
  }
}
async function notify(list: Achievement[]) {
  await act(async () => {
    grab.notify!(list);
  });
  await flush();
}

// S237e — el mock de RN trae letra 2 (`fontScale: 2`), y a letra grande el
// aviso de varios logros es solo la cuenta. Estas pruebas miran los nombres:
// letra 1; la de letra 2, al final.
const WINDOW = Dimensions.get('window');
function setFontScale(fontScale: number) {
  Dimensions.set({
    window: {...WINDOW, fontScale},
    screen: {...WINDOW, fontScale},
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  mockHaptics.success.mockClear();
  mockRouter.dismissTo.mockClear();
  setFontScale(1);
});
afterEach(() => {
  jest.useRealTimers();
});

it('D28-1 (invertida): con la hoja de nota abierta, el logro NO abre otra ventana: es un aviso chico dentro de la hoja', async () => {
  render(<App />);
  await flush();
  expect(visibleModals()).toHaveLength(1);
  expect(screen.getByDisplayValue(DRAFT)).toBeTruthy();

  await notify([unlocked('verses_10')]);

  // Sigue habiendo UN solo Modal visible: la hoja. Antes eran dos.
  expect(visibleModals()).toHaveLength(1);
  expect(screen.queryByText('¡Genial!')).toBeNull();
  // El aviso se dibuja dentro de la hoja (su ToastHost, R9-560): en el
  // teléfono, en la ventana de la hoja, no detrás.
  expect(within(noteSheet()).getByText(ONE_DEDICATED)).toBeTruthy();
  expect(screen.getAllByText(ONE_DEDICATED)).toHaveLength(1);
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);
});

it('D28-2 (adaptada): con el aviso en pantalla la hoja sigue igual: el borrador sigue y se puede seguir escribiendo', async () => {
  render(<App />);
  await flush();
  await notify([unlocked('verses_10')]);
  expect(screen.getByText(ONE_DEDICATED)).toBeTruthy();

  // Sin cuadro no hay «atrás» que gastar en cerrarlo: el único Modal visible
  // es la hoja, así que «atrás» le llega a ella (su propia pregunta de
  // descartar, ya probada en noteEditorModalReopen).
  expect(visibleModals()).toHaveLength(1);
  expect(screen.getByTestId('draft-in-parent').props.children).toBe(DRAFT);

  await act(async () => {
    fireEvent.changeText(screen.getByDisplayValue(DRAFT), DRAFT + ' no temeré');
  });
  expect(screen.getByTestId('draft-in-parent').props.children).toBe(
    DRAFT + ' no temeré',
  );
  // El aviso no se movió por eso.
  expect(screen.getByText(ONE_DEDICATED)).toBeTruthy();
});

it('D28-3 (adaptada): el aviso no se come toques: no hay fondo que cierre nada, la capa es box-none y «Ver» lleva a Logros', async () => {
  render(<App />);
  await flush();
  await notify([unlocked('verses_10')]);

  // El cuadro tenía un Pressable a pantalla completa (el fondo) que se
  // llevaba el primer toque. El aviso vive en una capa `box-none`: lo que
  // cae fuera de la tarjeta del toast pasa a la hoja.
  const text = within(noteSheet()).getByText(ONE_DEDICATED);
  let layer: any = text.parent;
  while (layer && layer.props?.pointerEvents !== 'box-none') {
    layer = layer.parent;
  }
  expect(layer).toBeTruthy();
  // Y no se abrió ninguna ventana para él.
  expect(visibleModals()).toHaveLength(1);

  await act(async () => {
    fireEvent.press(screen.getByText('Ver'));
  });
  // Un solo logro: también abre ese logro (S237c; d28LogroVerAbreElLogro).
  expect(mockRouter.dismissTo).toHaveBeenCalledWith({
    pathname: '/(tabs)/achievements',
    params: {logro: 'verses_10'},
  });
});

it('D28-4 (invertida): dos logros juntos son UN aviso con los dos nombres y UNA vibración', async () => {
  render(<App />);
  await flush();
  // Lo que devuelve trackVersesRead en una lectura que cruza dos metas.
  await notify([unlocked('first_verse'), unlocked('verses_10')]);

  expect(
    screen.getByText(
      '🏅 ¡2 logros desbloqueados! Primeros Pasos, Lector Dedicado',
    ),
  ).toBeTruthy();
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);
  expect(visibleModals()).toHaveLength(1);

  // Se va solo; no sale otro detrás.
  await advance(7000);
  expect(screen.queryByText(/logros? desbloqueados?/)).toBeNull();
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);
  expect(screen.getByDisplayValue(DRAFT)).toBeTruthy();
});

it('D28-5 (adaptada): un logro que llega con otro aviso de logro en pantalla espera su turno; no lo corta ni se pierde', async () => {
  render(<App />);
  await flush();
  await notify([unlocked('first_verse')]);
  await advance(1000);
  await notify([unlocked('first_note')]);

  // El primero sigue; el segundo espera.
  expect(screen.getByText(/Primeros Pasos/)).toBeTruthy();
  expect(screen.queryByText(/Primera Reflexión/)).toBeNull();
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);

  await advance(6000);
  expect(screen.queryByText(/Primeros Pasos/)).toBeNull();
  const second = screen.getByText(/¡Logro desbloqueado!/);
  expect(second.props.children).not.toMatch(/Primeros Pasos/);
  expect(mockHaptics.success).toHaveBeenCalledTimes(2);
});

it('D28-9 (nueva, restricción 1): un aviso de logro NO corta un toast visible («Oración guardada»): espera y sale después, con los logros que llegaron juntados', async () => {
  render(<App sheet={false} />);
  await flush();
  await act(async () => {
    grab.toast!.success('Oración guardada');
  });
  await notify([unlocked('first_verse')]);
  await notify([unlocked('verses_10')]);

  expect(screen.getByText('Oración guardada')).toBeTruthy();
  expect(screen.queryByText(/desbloquead/)).toBeNull();
  expect(mockHaptics.success).not.toHaveBeenCalled();

  // «Oración guardada» dura sus 3 s enteros.
  await advance(2900);
  expect(screen.getByText('Oración guardada')).toBeTruthy();
  await advance(600);
  expect(screen.queryByText('Oración guardada')).toBeNull();
  // Las dos tandas que esperaban salen en UN aviso.
  expect(
    screen.getByText(
      '🏅 ¡2 logros desbloqueados! Primeros Pasos, Lector Dedicado',
    ),
  ).toBeTruthy();
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);
});

it('D28-10 (nueva): un toast normal que llega con el aviso de logro en pantalla sale enseguida, y el logro vuelve después (no se pierde)', async () => {
  render(<App sheet={false} />);
  await flush();
  await notify([unlocked('verses_10')]);
  expect(screen.getByText(ONE_DEDICATED)).toBeTruthy();

  await act(async () => {
    grab.toast!.info('Copiado');
  });
  expect(screen.getByText('Copiado')).toBeTruthy();
  expect(screen.queryByText(ONE_DEDICATED)).toBeNull();

  await advance(3500);
  expect(screen.queryByText('Copiado')).toBeNull();
  expect(screen.getByText(ONE_DEDICATED)).toBeTruthy();
  // La vuelta no vibra otra vez.
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);
});

it('S237e (Victor): a letra 2, dos logros juntos son UN aviso con la cuenta, sin nombres', async () => {
  setFontScale(2);
  render(<App />);
  await flush();
  await notify([unlocked('first_verse'), unlocked('verses_10')]);

  expect(screen.getByText('🏅 ¡2 logros desbloqueados!')).toBeTruthy();
  expect(screen.queryByText(/Primeros Pasos/)).toBeNull();
  expect(mockHaptics.success).toHaveBeenCalledTimes(1);
});
