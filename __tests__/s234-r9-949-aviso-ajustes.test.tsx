/**
 * R9-949 (S234) — la pieza (6) del arreglo, en Ajustes: mientras el import con
 * cuenta espera a la nube, la fila dice «Conectando con tu cuenta…»; si la
 * nube no confirmo (plazo vencido, sin sesion), el aviso de reiniciar suma un
 * parrafo que lo dice, sin culpar ni asustar. Con la nube confirmada, el
 * aviso de siempre.
 *
 * La pantalla real (`DataSettings`) con `parseBackupPayload` e `importBackup`
 * REALES (el arnes de `dataSettingsImportNotice.test.tsx`); el motor es un
 * doble cuya espera la prueba suelta cuando quiere.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

let mockSoltarEspera: (confirmo: boolean) => void = () => {};
jest.mock('../src/lib/sync', () => ({
  ...jest.requireActual('../src/lib/sync'),
  getSyncEngine: () => ({
    queueAccount: async () => 'ana',
    awaitServerCaughtUp: () =>
      new Promise<boolean>(resolve => {
        mockSoltarEspera = resolve;
      }),
    holdRemoteChanges: async () => () => {},
    newestKnownClock: () => 0,
    queueRestored: async () => ({withdraw: async () => {}, release: () => {}}),
  }),
}));
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn().mockResolvedValue({
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
    }),
    executeSql: jest.fn(async () => ({rows: {_array: [], length: 0}})),
  };
  return {
    __esModule: true,
    default: instance,
    bibleDB: instance,
    BibleDatabase: jest.fn(),
  };
});
jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {AchievementService: jest.fn().mockImplementation(() => instance)};
});

const mockPickBackupFileUri = jest.fn();
const mockReadBackupFileFromUri = jest.fn();
jest.mock('../src/services/BackupService', () => ({
  ...jest.requireActual('../src/services/BackupService'),
  pickBackupFileUri: (...args: unknown[]) => mockPickBackupFileUri(...args),
  readBackupFileFromUri: (...args: unknown[]) =>
    mockReadBackupFileFromUri(...args),
}));

jest.mock('../src/lib/database/data-loader', () => ({
  initializeBibleData: jest.fn(),
  resetBibleData: jest.fn(),
}));

const mockColors = {
  background: '#0f172a',
  text: '#f1f5f9',
  textSecondary: '#94a3b8',
  primary: '#38bdf8',
  error: '#f87171',
  surface: '#111827',
  border: '#374151',
  overlay: '#00000099',
  onPrimary: '#0f172a',
};
jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({isDark: true, colors: mockColors}),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {press: jest.fn(), tap: jest.fn()},
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
const mockToastSuccess = jest.fn();
const mockToastError = jest.fn();
const mockToastWarning = jest.fn();
jest.mock('../src/context/ToastContext', () => ({
  useToast: () => ({
    success: mockToastSuccess,
    error: mockToastError,
    warning: mockToastWarning,
    info: jest.fn(),
  }),
}));

import DataSettings from '../src/components/settings/DataSettings';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {__resetBackupRestoredListenersForTests} from '../src/lib/backup/restoreSignal';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import {translations} from '../src/i18n/translations';

const ts = translations.es.settings;

const FILE_OK = JSON.stringify({
  formatVersion: 2,
  generatedAt: '2026-11-10T22:40:00.000Z',
  app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
  bible: {
    favorites: [],
    notes: [
      {
        id: 'vnote:John:3:16',
        book: 'John',
        chapter: 3,
        verse: 16,
        text: 'Porque de tal manera amó Dios al mundo',
        note: 'una nota',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    highlights: [],
    lastReadPosition: null,
  },
});

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  __resetBackupRestoredListenersForTests();
  __resetPrepAccountForTests();
  setAchievementServiceInstance(null);
  mockPickBackupFileUri.mockResolvedValue('file://copia.json');
  mockReadBackupFileFromUri.mockResolvedValue(FILE_OK);
});

/** Ajustes → Datos → Importar → el archivo → «Importar y reemplazar»; el
 *  import queda esperando a la nube. */
async function importarHastaLaEspera() {
  const utils = render(<DataSettings />);
  fireEvent.press(utils.getByText(ts.dataEntryTitle));
  await act(async () => {
    fireEvent.press(utils.getByText(ts.importBackup));
  });
  await waitFor(() => utils.getByText(ts.importConfirmCta));
  await act(async () => {
    fireEvent.press(utils.getByText(ts.importConfirmCta));
  });
  await waitFor(() => utils.getByText(ts.importAwaitingCloud));
  return utils;
}

describe('R9-949 (S234) — Ajustes: la espera a la nube y el aviso', () => {
  it('mientras espera, la fila dice «Conectando con tu cuenta…»; la nube no confirma: exito y, en el aviso de reiniciar, el parrafo de R9-949', async () => {
    const {getByText, queryByText} = await importarHastaLaEspera();
    expect(queryByText(ts.importing)).toBeNull();
    await act(async () => {
      mockSoltarEspera(false);
    });
    await waitFor(() => getByText(ts.importRestartTitle));
    expect(mockToastSuccess).toHaveBeenCalledWith(ts.importSuccess);
    expect(
      getByText(`${ts.importRestartMessage}\n\n${ts.importCloudUnconfirmed}`),
    ).toBeTruthy();
    expect(queryByText(ts.importAwaitingCloud)).toBeNull();
  });

  it('CONTROL: la nube confirma: el aviso de siempre, sin el parrafo', async () => {
    const {getByText, queryByText} = await importarHastaLaEspera();
    await act(async () => {
      mockSoltarEspera(true);
    });
    await waitFor(() => getByText(ts.importRestartTitle));
    expect(getByText(ts.importRestartMessage)).toBeTruthy();
    expect(
      queryByText(`${ts.importRestartMessage}\n\n${ts.importCloudUnconfirmed}`),
    ).toBeNull();
  });

  it('VERIF S234: la nube contesto y el import sigue escribiendo: la fila vuelve a «Importando…» (no sigue diciendo «Conectando con tu cuenta…»)', async () => {
    const {bibleDB} = jest.requireMock('../src/lib/database') as {
      bibleDB: {getDatabase: jest.Mock};
    };
    let soltarEscritura: () => void = () => {};
    bibleDB.getDatabase.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          soltarEscritura = () =>
            resolve({
              withTransactionAsync: async (fn: () => Promise<void>) => fn(),
            });
        }),
    );
    const {getByText, queryByText} = await importarHastaLaEspera();
    await act(async () => {
      mockSoltarEspera(true);
    });
    await waitFor(() => getByText(ts.importing));
    expect(queryByText(ts.importAwaitingCloud)).toBeNull();
    await act(async () => {
      soltarEscritura();
    });
    await waitFor(() => getByText(ts.importRestartTitle));
  });

  it('los textos nuevos, en español y en inglés', () => {
    expect(translations.es.settings.importAwaitingCloud).toBe(
      'Conectando con tu cuenta…',
    );
    expect(translations.en.settings.importAwaitingCloud).toBe(
      'Connecting to your account…',
    );
    expect(translations.es.settings.importCloudUnconfirmed).toMatch(
      /^Restaurado en este dispositivo\./,
    );
    expect(translations.en.settings.importCloudUnconfirmed).toMatch(
      /^Restored on this device\./,
    );
  });
});
