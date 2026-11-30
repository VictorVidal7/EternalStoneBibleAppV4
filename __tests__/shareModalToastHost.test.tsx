/**
 * R9-642 (absorbs R9-416) — a toast fired from a share hook with a share
 * modal open is drawn inside that modal, not behind it.
 *
 * The toast is a plain View of the window that draws it; a native Modal is
 * another window on top (R9-560). The 11 share modals (the 9 of
 * `src/components/insights/`, `NoteImageModal`, `CollectionImageModal`) fire
 * no toast themselves: `useShareImage` fires `imageShareError`, and
 * `PremiumShareExtras` fires `imageStyleSaved` / `imageStyleSaveError` /
 * `imageStyleDeleteError` (R9-416). With no `<ToastHost />` in the modal, the
 * root drew those toasts in the main window, under the modal.
 *
 * The static guard (`toastHostEveryModal.test.tsx`) covers the 11; this file
 * is the conduct, on one modal per hook.
 *
 * Lo REAL: `ToastProvider` / `ToastHost`, the modals, `useShareImage`,
 * `PremiumShareExtras` and the compact-preset store over the AsyncStorage
 * jest mock. Lo sustituido: the capture (`captureRef` rejects), the premium
 * and offering contexts (premium on, so the style row is live), the theme
 * and language hooks, icons and the gradient.
 */
import {act, fireEvent, render, within} from '@testing-library/react-native';
import {Modal} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {ToastProvider} from '../src/context/ToastContext';
import {AchievementImageModal} from '../src/components/insights/AchievementImageModal';
import {NoteImageModal} from '../src/components/reading/NoteImageModal';

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('expo-blur', () => {
  const {View} = require('react-native');
  return {BlurView: View};
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(async () => {
    throw new Error('capture failed');
  }),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
jest.mock('../src/hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('../src/context/PremiumContext', () => {
  const value = {isPremium: true};
  return {usePremium: () => value};
});
jest.mock('../src/context/OfferingSheetContext', () => {
  const value = {open: jest.fn()};
  return {useOfferingSheet: () => value};
});

const es = require('../src/i18n/translations').translations.es;

// The AsyncStorage jest mock's methods are jest.fn()s: swap the property by
// hand and put the original back (see sharePresetWriteFailure.test.tsx).
function failNextWrite() {
  const original = AsyncStorage.setItem;
  let failed = false;
  AsyncStorage.setItem = ((...args: Parameters<typeof original>) => {
    if (!failed) {
      failed = true;
      return Promise.reject(new Error('disk full'));
    }
    return original(...args);
  }) as typeof original;
  return () => {
    AsyncStorage.setItem = original;
  };
}

// The Toast enters from opacity 0 (Animated); the query is about WHICH window
// draws it, not about the entrance, so hidden elements count.
const ALL = {includeHiddenElements: true};

function openModal(r: ReturnType<typeof render>) {
  const open = r.UNSAFE_getAllByType(Modal).filter(m => m.props.visible);
  expect(open).toHaveLength(1);
  return open[0];
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-642 — the share modals draw the share hooks’ toasts', () => {
  it('R9-416: a failed «save style» in AchievementImageModal warns inside the modal', async () => {
    const r = render(
      <ToastProvider>
        <AchievementImageModal
          visible
          item={{icon: '📖', title: 'Lector Dedicado', description: 'x'}}
          headerTitle="Compartir logro"
          eyebrow="Logro desbloqueado"
          onClose={jest.fn()}
        />
      </ToastProvider>,
    );
    const restore = failNextWrite();
    try {
      await act(async () => {
        fireEvent.press(r.getByLabelText(es.verse.imageSavePreset));
        await new Promise(res => setTimeout(res, 20));
      });
    } finally {
      restore();
    }
    const modal = openModal(r);
    expect(
      within(modal).getByText(es.verse.imageStyleSaveError, ALL),
    ).toBeTruthy();
    // Once: in the modal's window, not also in the main one.
    expect(r.getAllByText(es.verse.imageStyleSaveError, ALL)).toHaveLength(1);
  });

  it('a failed capture in NoteImageModal (useShareImage) warns inside the modal', async () => {
    const onClose = jest.fn();
    const r = render(
      <ToastProvider>
        <NoteImageModal
          visible
          reference="Juan 3:16"
          verseText="Porque de tal manera amó Dios al mundo"
          note="Mi reflexión"
          cardSize={300}
          onClose={onClose}
        />
      </ToastProvider>,
    );
    await act(async () => {
      fireEvent.press(r.getByLabelText(es.notes.shareImage));
      await new Promise(res => setTimeout(res, 20));
    });
    expect(onClose).not.toHaveBeenCalled();
    const modal = openModal(r);
    expect(within(modal).getByText(es.verse.imageShareError, ALL)).toBeTruthy();
    expect(r.getAllByText(es.verse.imageShareError, ALL)).toHaveLength(1);
  });
});
