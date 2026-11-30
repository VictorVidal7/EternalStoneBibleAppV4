/**
 * R9-697 — a write of the custom-plan list is built on the list READ from
 * disk, never on the empty list the provider starts with.
 *
 * `saveCustomPlan` wrote `[plan, ...customPlans]` from memory: before the
 * first read landed (a cold link to «Importar», the builder opened cold) that
 * was `[]`, and if the read REJECTED it stayed `[]` for good. Either way the
 * save wrote a list of one over every other plan the user had made.
 *
 * Now every write waits for the read; a read that failed is tried once more,
 * and if it fails again the write REJECTS (R9-698: the caller says so) and
 * the list on disk is left as it was. Writes also run one after another, each
 * on the list the previous one wrote.
 *
 * Lo REAL: the provider over the AsyncStorage mock of jest.setup; only
 * `getItem` of the list is delayed or made to fail.
 */
import {Text} from 'react-native';
import {act, cleanup, render, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  CustomPlansProvider,
  useCustomPlans,
  type CustomPlansContextValue,
} from '../src/context/CustomPlansContext';
import type {ReadingPlan} from '../src/constants/reading-plans';

const PLANS_KEY = '@custom_plans';

const plan = (id: string): ReadingPlan =>
  ({
    id,
    title: id,
    description: id,
    days: [{day: 1, readings: [{bookId: 43, chapters: [1]}]}],
  }) as unknown as ReadingPlan;

/** What is on disk (past the delayed or failing read the provider sees). */
async function storedIds(): Promise<string[]> {
  return JSON.parse((await realGetItem(PLANS_KEY)) ?? '[]').map(
    (p: {id: string}) => p.id,
  );
}

let ctx: CustomPlansContextValue | null = null;
function Capture() {
  ctx = useCustomPlans();
  return <Text>{ctx.customPlans.map(p => p.id).join(',')}</Text>;
}
const mount = () =>
  render(
    <CustomPlansProvider>
      <Capture />
    </CustomPlansProvider>,
  );

const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  });
};

let realGetItem: (key: string) => Promise<string | null>;
beforeEach(async () => {
  ctx = null;
  realGetItem = (AsyncStorage.getItem as jest.Mock).getMockImplementation()!;
  await AsyncStorage.clear();
  await AsyncStorage.setItem(
    PLANS_KEY,
    JSON.stringify([plan('MIO-1'), plan('MIO-2')]),
  );
});
afterEach(() => {
  (AsyncStorage.getItem as jest.Mock).mockImplementation(realGetItem);
  cleanup();
});

/** The list's reads wait for `release()`. */
function slowListRead() {
  let release: () => void = () => {};
  const gate = new Promise<void>(res => (release = res));
  (AsyncStorage.getItem as jest.Mock).mockImplementation(
    async (key: string) => {
      if (key === PLANS_KEY) await gate;
      return realGetItem(key);
    },
  );
  return () => release();
}

/** The list's first `failures` reads reject; later ones answer. */
function failingListRead(failures: number) {
  let n = 0;
  (AsyncStorage.getItem as jest.Mock).mockImplementation(
    async (key: string) => {
      if (key === PLANS_KEY && n++ < failures) {
        throw new Error('storage unavailable');
      }
      return realGetItem(key);
    },
  );
}

describe('R9-697 — guardar con la lista sin leer no pisa los demás planes', () => {
  test('la lectura tarda: el guardado espera y suma el plan a los que había', async () => {
    const release = slowListRead();
    mount();
    expect(ctx!.loaded).toBe(false);
    let saved: Promise<void> | null = null;
    act(() => {
      saved = ctx!.saveCustomPlan(plan('NUEVO'));
    });
    await settle();
    // Nothing written over a list nobody has read yet.
    expect(await storedIds()).toEqual(['MIO-1', 'MIO-2']);
    release();
    await act(async () => {
      await saved;
    });
    expect(await storedIds()).toEqual(['NUEVO', 'MIO-1', 'MIO-2']);
    expect(ctx!.customPlans.map(p => p.id)).toEqual([
      'NUEVO',
      'MIO-1',
      'MIO-2',
    ]);
  });

  test('la lectura falló una vez: el guardado la reintenta y suma el plan', async () => {
    failingListRead(1);
    mount();
    await settle();
    expect(ctx!.loaded).toBe(false);
    expect(ctx!.customPlans).toEqual([]);
    await act(async () => {
      await ctx!.saveCustomPlan(plan('NUEVO'));
    });
    expect(await storedIds()).toEqual(['NUEVO', 'MIO-1', 'MIO-2']);
    expect(ctx!.loaded).toBe(true);
  });

  test('la lectura sigue fallando: el guardado se rechaza y la lista del disco queda intacta', async () => {
    failingListRead(Infinity);
    mount();
    await settle();
    let error: unknown = null;
    await act(async () => {
      await ctx!.saveCustomPlan(plan('NUEVO')).catch(e => (error = e));
    });
    expect(error).toBeInstanceOf(Error);
    expect(await storedIds()).toEqual(['MIO-1', 'MIO-2']);
    expect(ctx!.loaded).toBe(false);
  });

  test('dos guardados seguidos: cada uno sobre la lista que escribió el anterior', async () => {
    const release = slowListRead();
    mount();
    let both: Promise<unknown> | null = null;
    act(() => {
      both = Promise.all([
        ctx!.saveCustomPlan(plan('UNO')),
        ctx!.saveCustomPlan(plan('DOS')),
      ]);
    });
    release();
    await act(async () => {
      await both;
    });
    expect(await storedIds()).toEqual(['DOS', 'UNO', 'MIO-1', 'MIO-2']);
  });

  test('control: con la lista leída, guardar, reemplazar y borrar escriben lo de siempre', async () => {
    const screen = mount();
    await waitFor(() => expect(screen.getByText('MIO-1,MIO-2')).toBeTruthy());
    await act(async () => {
      await ctx!.saveCustomPlan(plan('NUEVO'));
    });
    await act(async () => {
      await ctx!.replaceCustomPlan('MIO-1', plan('EDITADO'));
    });
    await act(async () => {
      await ctx!.deleteCustomPlan('MIO-2');
    });
    expect(await storedIds()).toEqual(['EDITADO', 'NUEVO']);
    expect(screen.getByText('EDITADO,NUEVO')).toBeTruthy();
  });
});
