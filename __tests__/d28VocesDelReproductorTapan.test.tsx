/**
 * D28 (E, S237c) — la hoja de VOCES del reproductor se reporta abierta.
 *
 * El lector retiene los avisos de logros mientras una ventana del reproductor
 * flotante está abierta (`usePlayerWindowOpen`): el AVD vio el aviso detrás
 * del velo del temporizador de sueño, con «Ver» fuera de alcance. Las otras
 * ventanas (temporizador, cola, guía) se prueban en
 * miniAudioPlayerCloseRealProvider.test.tsx; la de voces vive dentro de
 * VoiceSelector (su propio estado), así que se prueba aquí, con el
 * VoiceSelector REAL y su `Modal` REAL.
 */
import {Modal} from 'react-native';
import {render, fireEvent, act} from '@testing-library/react-native';

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('../src/hooks/useTheme', () => {
  const value = {isDark: false, colors: new Proxy({}, {get: () => '#123456'})};
  return {useTheme: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('../src/features/audio/hooks/useVoices', () => {
  const value = {
    spanishVoices: [],
    englishVoices: [],
    isLoading: false,
    previewVoice: () => {},
    stopPreview: () => {},
    refreshVoices: () => Promise.resolve(),
  };
  return {useVoices: () => value};
});

import {VoiceSelector} from '../src/features/audio/components/VoiceSelector';
import {usePlayerWindowOpen} from '../src/features/audio/hooks/usePlayerWindowOpen';

const windowOpen: {current: boolean | null} = {current: null};
function WindowProbe() {
  windowOpen.current = usePlayerWindowOpen();
  return null;
}

it('abrir las voces se reporta; cerrarlas (atrás) deja de reportarse; desmontar abierta también', async () => {
  const noop = () => {};
  const screen = render(
    <>
      <WindowProbe />
      <VoiceSelector
        currentVoice={null}
        currentLanguage="es"
        onVoiceSelect={noop}
        onVoiceClear={noop}
        onLanguageChange={noop}
        variant="compact"
      />
    </>,
  );
  const modal = () => screen.UNSAFE_getByType(Modal);
  expect(modal().props.visible).toBe(false);
  expect(windowOpen.current).toBe(false);

  await act(async () => {
    fireEvent.press(screen.getByText('ES'));
  });
  expect(modal().props.visible).toBe(true);
  expect(windowOpen.current).toBe(true);

  await act(async () => modal().props.onRequestClose());
  expect(modal().props.visible).toBe(false);
  expect(windowOpen.current).toBe(false);

  // Desmontada con la hoja abierta: no queda «abierta» para siempre.
  await act(async () => {
    fireEvent.press(screen.getByText('ES'));
  });
  expect(windowOpen.current).toBe(true);
  screen.rerender(<WindowProbe />);
  expect(windowOpen.current).toBe(false);
});
