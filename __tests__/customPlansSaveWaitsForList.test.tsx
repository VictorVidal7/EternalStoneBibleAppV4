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
import {customPlanFromBundle} from '../src/lib/reading/customPlans';
import {makeCustomPlanBundle} from '../src/lib/together';
import {emitBackupRestored} from '../src/lib/backup/restoreSignal';

const PLANS_KEY = '@custom_plans';

// R9-754 — the shape the app writes (`customPlanFromBundle`), under the
// test's own id: the provider keeps only the plans a screen can show.
const plan = (id: string): ReadingPlan => ({
  ...customPlanFromBundle(makeCustomPlanBundle(id, [[[43, 1]]]))!,
  id,
});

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
let realSetItem: (key: string, value: string) => Promise<void>;
beforeEach(async () => {
  ctx = null;
  realGetItem = (AsyncStorage.getItem as jest.Mock).getMockImplementation()!;
  realSetItem = (AsyncStorage.setItem as jest.Mock).getMockImplementation()!;
  await AsyncStorage.clear();
  await AsyncStorage.setItem(
    PLANS_KEY,
    JSON.stringify([plan('MIO-1'), plan('MIO-2')]),
  );
});
afterEach(() => {
  (AsyncStorage.getItem as jest.Mock).mockImplementation(realGetItem);
  (AsyncStorage.setItem as jest.Mock).mockImplementation(realSetItem);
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

  // Revisor E (S195): a write that rejects must not break the queue. With the
  // queue chained as `then(run)` (no `run` on rejection) the rejected promise
  // stayed at the head and every later save of the session rejected without
  // running: each plan the user made afterwards was lost.
  test('la fila sigue viva tras un rechazo: el del medio rechaza, el resto entra', async () => {
    const screen = mount();
    await waitFor(() => expect(screen.getByText('MIO-1,MIO-2')).toBeTruthy());
    let listWrites = 0;
    (AsyncStorage.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) =>
        key === PLANS_KEY && listWrites++ === 1
          ? Promise.reject(new Error('disk full'))
          : realSetItem(key, value),
    );
    const outcome: string[] = [];
    await act(async () => {
      await Promise.all(
        ['UNO', 'DOS', 'TRES'].map(id =>
          ctx!.saveCustomPlan(plan(id)).then(
            () => outcome.push(id + ':ok'),
            (e: Error) => outcome.push(id + ':' + e.message),
          ),
        ),
      );
    });
    expect(outcome).toEqual(['UNO:ok', 'DOS:disk full', 'TRES:ok']);
    expect(await storedIds()).toEqual(['TRES', 'UNO', 'MIO-1', 'MIO-2']);
    expect(ctx!.customPlans.map(p => p.id)).toEqual([
      'TRES',
      'UNO',
      'MIO-1',
      'MIO-2',
    ]);
    // A later save of the same session still runs.
    let error: unknown = null;
    await act(async () => {
      await ctx!.saveCustomPlan(plan('CUATRO')).catch(e => (error = e));
    });
    expect(error).toBeNull();
    expect(await storedIds()).toEqual([
      'CUATRO',
      'TRES',
      'UNO',
      'MIO-1',
      'MIO-2',
    ]);
    // Control: the disk refused exactly one write (the middle one).
    expect(listWrites).toBe(4);
  });

  // Revisor E (S195): a save asked for right after a backup restore waits for
  // the re-read. Without it (the re-read not put in `readRef`) the save was
  // built on the list from BEFORE the restore and wrote it over the restored
  // plans.
  test('un guardado pedido justo tras restaurar un respaldo espera la relectura', async () => {
    await realSetItem(PLANS_KEY, JSON.stringify([plan('A')]));
    const screen = mount();
    await waitFor(() => expect(screen.getByText('A')).toBeTruthy());
    // The backup has written its list; the re-read it triggers waits.
    await realSetItem(PLANS_KEY, JSON.stringify([plan('R1'), plan('R2')]));
    let releaseReread: () => void = () => {};
    const gate = new Promise<void>(res => (releaseReread = res));
    let rereadAnswered = false;
    (AsyncStorage.getItem as jest.Mock).mockImplementation(
      async (key: string) => {
        if (key !== PLANS_KEY) return realGetItem(key);
        await gate;
        const raw = await realGetItem(key);
        rereadAnswered = true;
        return raw;
      },
    );
    act(() => emitBackupRestored());
    let saved: Promise<void> | null = null;
    act(() => {
      saved = ctx!.saveCustomPlan(plan('N'));
    });
    await settle();
    // Control: the save was asked for before the re-read answered.
    expect(rereadAnswered).toBe(false);
    // Nothing written over the restored list yet.
    expect(await storedIds()).toEqual(['R1', 'R2']);
    expect(ctx!.customPlans.map(p => p.id)).toEqual(['A']);
    releaseReread();
    await act(async () => {
      await saved;
    });
    expect(rereadAnswered).toBe(true);
    expect(await storedIds()).toEqual(['N', 'R1', 'R2']);
    expect(ctx!.customPlans.map(p => p.id)).toEqual(['N', 'R1', 'R2']);
  });
});

// Revisor E (S195) — a stored list that ANSWERS but cannot be read (broken
// JSON, or JSON that is not a list) never heals on a retry: with R9-697 alone
// every save, import and delete rejected for good («Inténtalo de nuevo»).
// Decided: nothing is deleted. The first write the user asks for sets the raw
// value aside, byte for byte, in `@custom_plans_unreadable` (then `_2`, `_3`…
// never overwriting a rescue), and only then writes the new list, built on an
// empty one. A rescue that fails to land leaves the list untouched.
describe('revisor E — una lista ilegible se aparta y guardar vuelve a andar', () => {
  const RESCUE_KEY = '@custom_plans_unreadable';
  const BROKEN = '[{"id":"MIO-1","title":"x"';

  async function failOf(p: Promise<unknown>): Promise<unknown> {
    let error: unknown = null;
    await act(async () => {
      await p.catch(e => (error = e));
    });
    return error;
  }

  for (const [name, raw] of [
    ['JSON roto', BROKEN],
    ['JSON que no es una lista', '{"MIO-1":{"id":"MIO-1"}}'],
  ] as const) {
    test(`${name}: guardar entra, el crudo queda en el rescate, borrar e importar andan`, async () => {
      await realSetItem(PLANS_KEY, raw);
      mount();
      await settle();
      expect(ctx!.loaded).toBe(false);
      expect(ctx!.customPlans).toEqual([]);
      // Loading alone sets nothing aside.
      expect(await realGetItem(RESCUE_KEY)).toBeNull();

      expect(await failOf(ctx!.saveCustomPlan(plan('UNO')))).toBeNull();
      expect(await realGetItem(RESCUE_KEY)).toBe(raw);
      expect(await storedIds()).toEqual(['UNO']);
      expect(ctx!.customPlans.map(p => p.id)).toEqual(['UNO']);

      expect(await failOf(ctx!.saveCustomPlan(plan('DOS')))).toBeNull();
      expect(await failOf(ctx!.deleteCustomPlan('UNO'))).toBeNull();
      expect(await storedIds()).toEqual(['DOS']);
      // One rescue, untouched by the later writes.
      expect(await realGetItem(RESCUE_KEY)).toBe(raw);
      expect(await realGetItem(RESCUE_KEY + '_2')).toBeNull();
      // R9-146 — a rescue may hold plans the list lacks: still not «known».
      expect(ctx!.loaded).toBe(false);
    });
  }

  test('el rescate que falla al escribirse: la lista queda intacta y el guardado rechaza', async () => {
    await realSetItem(PLANS_KEY, BROKEN);
    mount();
    await settle();
    let down = true;
    (AsyncStorage.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) =>
        key.startsWith(RESCUE_KEY) && down
          ? Promise.reject(new Error('disk full'))
          : realSetItem(key, value),
    );
    expect(await failOf(ctx!.saveCustomPlan(plan('UNO')))).toBeInstanceOf(
      Error,
    );
    expect(await realGetItem(PLANS_KEY)).toBe(BROKEN);
    expect(await realGetItem(RESCUE_KEY)).toBeNull();
    // Once the disk takes it, the next save sets it aside and lands.
    down = false;
    expect(await failOf(ctx!.saveCustomPlan(plan('DOS')))).toBeNull();
    expect(await realGetItem(RESCUE_KEY)).toBe(BROKEN);
    expect(await storedIds()).toEqual(['DOS']);
  });

  test('un segundo rescate no pisa el primero', async () => {
    await realSetItem(PLANS_KEY, BROKEN);
    mount();
    await settle();
    expect(await failOf(ctx!.saveCustomPlan(plan('UNO')))).toBeNull();
    // A backup restores another unreadable value over the list.
    const BROKEN_2 = '{"otro":';
    await realSetItem(PLANS_KEY, BROKEN_2);
    act(() => emitBackupRestored());
    await settle();
    expect(await failOf(ctx!.saveCustomPlan(plan('DOS')))).toBeNull();
    expect(await realGetItem(RESCUE_KEY)).toBe(BROKEN);
    expect(await realGetItem(RESCUE_KEY + '_2')).toBe(BROKEN_2);
    expect(await storedIds()).toEqual(['DOS']);
  });

  test('la lectura que RECHAZA sigue rechazando, sin rescate', async () => {
    failingListRead(Infinity);
    mount();
    await settle();
    expect(await failOf(ctx!.saveCustomPlan(plan('UNO')))).toBeInstanceOf(
      Error,
    );
    expect(await storedIds()).toEqual(['MIO-1', 'MIO-2']);
    expect(await realGetItem(RESCUE_KEY)).toBeNull();
  });

  for (const [name, raw] of [
    ['clave ausente', null],
    ['null guardado', 'null'],
  ] as const) {
    test(`${name}: sin planes, sin rescate, y la lista cuenta como leída`, async () => {
      if (raw === null) await AsyncStorage.removeItem(PLANS_KEY);
      else await realSetItem(PLANS_KEY, raw);
      mount();
      await waitFor(() => expect(ctx!.loaded).toBe(true));
      expect(await failOf(ctx!.saveCustomPlan(plan('UNO')))).toBeNull();
      expect(await storedIds()).toEqual(['UNO']);
      expect(await realGetItem(RESCUE_KEY)).toBeNull();
      expect(ctx!.loaded).toBe(true);
    });
  }

  test('un respaldo SANO restaurado sobre la lista ilegible: queda lo restaurado, sin rescate', async () => {
    await realSetItem(PLANS_KEY, BROKEN);
    mount();
    await settle();
    await realSetItem(PLANS_KEY, JSON.stringify([plan('RESP-1')]));
    act(() => emitBackupRestored());
    await waitFor(() => expect(ctx!.loaded).toBe(true));
    expect(await failOf(ctx!.saveCustomPlan(plan('TRAS')))).toBeNull();
    expect(await storedIds()).toEqual(['TRAS', 'RESP-1']);
    expect(await realGetItem(RESCUE_KEY)).toBeNull();
  });

  test('al relanzar con un rescate guardado, la lista se lee pero no cuenta como completa', async () => {
    await realSetItem(PLANS_KEY, BROKEN);
    const first = mount();
    await settle();
    expect(await failOf(ctx!.saveCustomPlan(plan('UNO')))).toBeNull();
    first.unmount();
    mount();
    await waitFor(() =>
      expect(ctx!.customPlans.map(p => p.id)).toEqual(['UNO']),
    );
    await settle();
    expect(ctx!.loaded).toBe(false);
    expect(await realGetItem(RESCUE_KEY)).toBe(BROKEN);
  });

  // Revisor K (S195): if the rescue cannot be read at load, nobody knows
  // whether it holds plans the list lacks: `loaded` stays false (the R9-146
  // tombstone only ever clears days, so keeping it off loses nothing). The
  // healthy list still shows, and saving still works (it never needs the
  // rescue: only an unreadable list is set aside). R9-725 (b): the load looks
  // for the rescue among all the keys (the base, `_2`, `_3`…).
  test('el rescate no se puede leer al cargar: loaded queda falso, la lista se ve y guardar anda', async () => {
    const getAllKeys = AsyncStorage.getAllKeys as jest.Mock;
    const realGetAllKeys = getAllKeys.getMockImplementation()!;
    let rescueReads = 0;
    getAllKeys.mockImplementation(async () => {
      rescueReads++;
      throw new Error('storage unavailable');
    });
    try {
      const screen = mount();
      await waitFor(() => expect(screen.getByText('MIO-1,MIO-2')).toBeTruthy());
      await settle();
      // Control: the load did ask for the rescue, and it was refused.
      expect(rescueReads).toBeGreaterThan(0);
      expect(ctx!.loaded).toBe(false);
      expect(await failOf(ctx!.saveCustomPlan(plan('NUEVO')))).toBeNull();
      expect(await storedIds()).toEqual(['NUEVO', 'MIO-1', 'MIO-2']);
      expect(screen.getByText('NUEVO,MIO-1,MIO-2')).toBeTruthy();
      expect(ctx!.loaded).toBe(false);
    } finally {
      getAllKeys.mockImplementation(realGetAllKeys);
    }
  });
});
