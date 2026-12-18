/**
 * R9-958 (S238) — `IntentLog.add`, un BORRADO anunciado que no pudo leer la
 * fila (`before` ausente): siempre deja `deleteSeen`, con lo mas nuevo de lo
 * que el motor (`applied`: la marca de la copia del otro aplicada en la fila)
 * y la intencion a la que se une (`deleteSeen`, `before`) saben que habia en
 * la fila al anunciarlo; `null` si no saben nada. Y `seen` (en memoria) toma
 * la marca.
 *
 * Antes: sin intencion previa no dejaba ningun reloj de la fila (la lapida
 * reconstruida salia con la hora del anuncio, por debajo de la copia
 * adelantada que la persona borro), y unida a una intencion sin `deleteSeen`
 * (la de una edicion) dejaba el campo ausente: `settleIntents` caia a
 * `before`, que `rebase` mueve con una copia aplicada DESPUES del anuncio.
 *
 * Aqui solo la forma de la intencion; la conducta del motor, en
 * `s234-vistos-borrado.test.ts` («R9-958 (S238)») y en
 * `s230-r9-126-negacion.test.ts` (9h).
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  INTENTS_STORAGE_KEY,
  IntentLog,
  type WriteIntent,
} from '../src/lib/sync/intents';

const UID = 'u-s238';
const base = {uid: UID, collection: 'test', id: 'doc'};

const enDisco = async (): Promise<Array<Record<string, unknown>>> =>
  JSON.parse((await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]');

const dada = (log: IntentLog): WriteIntent => {
  const i = log.get(UID, 'test', 'doc');
  if (!i) throw new Error('sin intencion');
  return i;
};

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-958 (S238) — `IntentLog.add`: un borrado que no pudo leer la fila', () => {
  describe('sin intencion previa', () => {
    it('con la marca de la copia del otro: `deleteSeen` y `seen` son esa marca; en disco va `deleteSeen` y nada mas nuevo', async () => {
      const log = new IntentLog();
      await log.add({...base, deleted: true, at: 100}, undefined, () => 900);
      expect(dada(log)).toMatchObject({deleteSeen: 900, seen: 900});
      expect(dada(log).before).toBeUndefined();
      expect(await enDisco()).toEqual([
        {...base, deleted: true, at: 100, deleteSeen: 900},
      ]);
    });

    it.each([
      ['el motor no tiene marca', () => undefined],
      ['nadie pregunta por la marca', undefined],
    ] as const)(
      '%s: `deleteSeen` es `null` (nada que sellar: la hora del anuncio) y `seen` queda ausente',
      async (_n, applied) => {
        const log = new IntentLog();
        await log.add({...base, deleted: true, at: 100}, undefined, applied);
        expect(dada(log).deleteSeen).toBeNull();
        expect('seen' in dada(log)).toBe(false);
        expect(await enDisco()).toEqual([
          {...base, deleted: true, at: 100, deleteSeen: null},
        ]);
      },
    );

    it('la marca se lee cuando la intencion entra a la lista (despues de leer el disco), no al llamar', async () => {
      const motor: {marca?: number} = {};
      const log = new IntentLog();
      const add = log.add(
        {...base, deleted: true, at: 100},
        undefined,
        () => motor.marca,
      );
      // Una copia aplicada mientras `add` espera el disco: sin intencion en
      // la lista, `rebase` no se entera; la marca si.
      motor.marca = 900;
      await add;
      expect(dada(log).deleteSeen).toBe(900);
    });
  });

  describe('guardas: la marca no se pregunta', () => {
    it.each([
      ['un borrado que SI leyo la fila', true, 50, {deleteSeen: 50, seen: 50}],
      ['un borrado que leyo «sin fila»', true, null, {deleteSeen: null}],
      ['una edicion que no pudo leer la fila', false, undefined, {}],
    ] as const)('%s', async (_n, deleted, before, espera) => {
      const applied = jest.fn(() => 900);
      const log = new IntentLog();
      await log.add({...base, deleted, before, at: 100}, undefined, applied);
      expect(applied).not.toHaveBeenCalled();
      const i = dada(log);
      expect({
        ...('deleteSeen' in i ? {deleteSeen: i.deleteSeen} : {}),
        ...('seen' in i && i.seen !== null ? {seen: i.seen} : {}),
      }).toEqual(espera);
    });

    it('una edicion sin lectura unida a un borrado deja `deleteSeen` y `seen` como estaban', async () => {
      const applied = jest.fn(() => 900);
      const log = new IntentLog();
      await log.add({...base, deleted: true, before: 50, at: 100});
      await log.add({...base, deleted: false, at: 200}, undefined, applied);
      expect(applied).not.toHaveBeenCalled();
      expect(dada(log)).toMatchObject({deleteSeen: 50, seen: 50});
    });
  });

  describe('unido a una intencion que espera', () => {
    /** La intencion de una EDICION (sin `deleteSeen`), con `before` = 70. */
    async function trasEdicion(): Promise<IntentLog> {
      const log = new IntentLog();
      await log.add({...base, deleted: false, before: 70, at: 100});
      expect('deleteSeen' in dada(log)).toBe(false);
      return log;
    }

    it.each([
      ['sin marca', undefined, 70],
      ['con una marca mas nueva que `before`', 90, 90],
      ['con una marca mas vieja que `before`', 30, 70],
    ] as const)(
      'a la de una edicion (sin `deleteSeen`), %s: `deleteSeen` deja de faltar',
      async (_n, marca, espera) => {
        const log = await trasEdicion();
        await log.add(
          {...base, deleted: true, at: 200},
          undefined,
          () => marca,
        );
        expect(dada(log).deleteSeen).toBe(espera);
        expect((await enDisco())[0]).toMatchObject({
          before: 70,
          deleteSeen: espera,
        });
      },
    );

    it('a la de una edicion cuya fila no existia (`before` null) y sin marca: `null`', async () => {
      const log = new IntentLog();
      await log.add({...base, deleted: false, before: null, at: 100});
      await log.add(
        {...base, deleted: true, at: 200},
        undefined,
        () => undefined,
      );
      expect(dada(log).deleteSeen).toBeNull();
    });

    it('fijado al anunciar: una copia aplicada DESPUES (`rebase`) mueve `before`, no `deleteSeen`', async () => {
      const log = await trasEdicion();
      await log.add({...base, deleted: true, at: 200}, undefined, () => 60);
      await log.rebase(dada(log), 900);
      expect(dada(log)).toMatchObject({before: 900, deleteSeen: 70});
      expect((await enDisco())[0]).toMatchObject({before: 900, deleteSeen: 70});
    });

    /** Un borrado que leyo 50 y una copia aplicada despues (`rebase`: 80),
     *  la puerta de D12-F2 (`R9-939`, S234). */
    async function trasBorradoYCopia(): Promise<IntentLog> {
      const log = new IntentLog();
      await log.add({...base, deleted: true, before: 50, at: 100});
      await log.rebase(dada(log), 80);
      expect(dada(log)).toMatchObject({before: 80, deleteSeen: 50, seen: 50});
      return log;
    }

    it.each([
      ['sin marca (D12-F2, como antes)', undefined, 80, 50],
      ['con la marca de esa copia', 80, 80, 80],
      ['con una marca mas nueva', 90, 90, 90],
      ['con una marca mas vieja que lo ya leido', 30, 80, 50],
    ] as const)(
      'a la de un borrado que leyo 50, con una copia aplicada despues (80), %s',
      async (_n, marca, deleteSeen, seen) => {
        const log = await trasBorradoYCopia();
        await log.add(
          {...base, deleted: true, at: 200},
          undefined,
          () => marca,
        );
        expect(dada(log)).toMatchObject({deleteSeen, seen});
      },
    );
  });
});
