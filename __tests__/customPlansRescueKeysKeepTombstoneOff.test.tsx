/**
 * R9-725 (b) (S195, revisor K, caso B3) — a rescued unreadable list keeps the
 * R9-146 tombstone off whatever key it was set aside under.
 *
 * The first rescue goes to `@custom_plans_unreadable`, later ones to `_2`,
 * `_3`… (the first free one). The read only looked at the base key: with the
 * base gone and `_2` still there, `loaded` came back true and a plan only in
 * `_2` lost its days on arrival. Now any rescue key keeps `loaded` false.
 *
 * Lo REAL: the provider over the AsyncStorage mock of jest.setup.
 */
import {Text} from 'react-native';
import {act, cleanup, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  CustomPlansProvider,
  useCustomPlans,
  type CustomPlansContextValue,
} from '../src/context/CustomPlansContext';
import type {ReadingPlan} from '../src/constants/reading-plans';
import {customPlanFromBundle} from '../src/lib/reading/customPlans';
import {makeCustomPlanBundle} from '../src/lib/together';

const PLANS_KEY = '@custom_plans';
const BASE = '@custom_plans_unreadable';

// R9-754 — the shape the app writes (`customPlanFromBundle`), under the
// test's own id: the provider keeps only the plans a screen can show.
const plan = (id: string): ReadingPlan => ({
  ...customPlanFromBundle(makeCustomPlanBundle(id, [[[43, 1]]]))!,
  id,
});

let ctx: CustomPlansContextValue | null = null;
function Capture() {
  ctx = useCustomPlans();
  return <Text>{ctx.customPlans.map(p => p.id).join(',')}</Text>;
}

/** Mount, let the read land, and give back the list read and `loaded`. */
async function mountAndRead() {
  render(
    <CustomPlansProvider>
      <Capture />
    </CustomPlansProvider>,
  );
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  });
  return {ids: ctx!.customPlans.map(p => p.id), loaded: ctx!.loaded};
}

let realGetAllKeys: () => Promise<readonly string[]>;
beforeEach(async () => {
  ctx = null;
  realGetAllKeys = (
    AsyncStorage.getAllKeys as jest.Mock
  ).getMockImplementation()!;
  await AsyncStorage.clear();
  // A healthy list: only the rescues decide `loaded`.
  await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([plan('MIO')]));
});
afterEach(() => {
  (AsyncStorage.getAllKeys as jest.Mock).mockImplementation(realGetAllKeys);
  cleanup();
});

describe('R9-725 (b) — una lista apartada en una clave numerada apaga la lápida', () => {
  test('solo `_2` guardado (la base borrada): `loaded` queda en falso', async () => {
    await AsyncStorage.setItem(`${BASE}_2`, '[{"id":"VIEJO"');
    expect(await mountAndRead()).toEqual({ids: ['MIO'], loaded: false});
  });

  test('solo `_3` guardado (con hueco: ni la base ni `_2`): `loaded` queda en falso', async () => {
    await AsyncStorage.setItem(`${BASE}_3`, '[{"id":"VIEJO"');
    expect(await mountAndRead()).toEqual({ids: ['MIO'], loaded: false});
  });

  test('solo `_10` guardado (el décimo rescate, de dos dígitos): `loaded` queda en falso', async () => {
    await AsyncStorage.setItem(`${BASE}_10`, '[{"id":"VIEJO"');
    expect(await mountAndRead()).toEqual({ids: ['MIO'], loaded: false});
  });

  test('control: la base sola sigue apagando la lápida', async () => {
    await AsyncStorage.setItem(BASE, '[{"id":"VIEJO"');
    expect(await mountAndRead()).toEqual({ids: ['MIO'], loaded: false});
  });

  test('control: sin rescate, y con claves vecinas que no lo son, `loaded` es verdadero', async () => {
    await AsyncStorage.setItem('@custom_plans_unreadable_x', 'otra cosa');
    await AsyncStorage.setItem('@reading_plan_progress', '{}');
    expect(await mountAndRead()).toEqual({ids: ['MIO'], loaded: true});
  });

  test('si no se pueden listar las claves, `loaded` queda en falso (desconocido)', async () => {
    (AsyncStorage.getAllKeys as jest.Mock).mockImplementation(async () => {
      throw new Error('storage unavailable');
    });
    expect(await mountAndRead()).toEqual({ids: ['MIO'], loaded: false});
  });
});
