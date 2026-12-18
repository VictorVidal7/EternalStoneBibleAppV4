/**
 * La auditoría de producción (sesión 239, `scripts/auditoria-firestore.cjs`), corrida contra el emulador
 * con un doc sembrado por categoría y su control.
 *
 * - El clasificador queda atado al borrador (el oráculo): para cada doc sembrado de una colección con
 *   reglas, «sin hallazgo» tiene que coincidir con que `firestore.rules.draft` deje CREAR ese mismo
 *   payload. Si el borrador cambia un tope y el script no, cae una fila.
 * - Las lecturas que el script dice haber gastado son las que el emulador le devolvió: los docs bajo
 *   `users` más 1 por `listCollectionIds` (y 1 por una página vacía).
 * - No lee fuera de `users` (ni `giftCodes`, ni `user`, ni `usersX`, ni `zeta`) y no saca contenido:
 *   ningún texto sembrado aparece en su salida.
 * - El tope de lecturas corta y dice INCOMPLETO; la lista blanca no deja salir otra cosa a la red.
 *
 * Las semillas van por REST con `Bearer owner` (el emulador salta las reglas) para fijar el tipo del
 * número: un double 1e14 o `NaN` no se pueden pedir desde el SDK web.
 */
import {spawnSync} from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  type RulesTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {Bytes, GeoPoint, Timestamp} from 'firebase/firestore';
import {NEW_RULES, ROOT, rulesEnv} from './harness';

const auditoria = require('../scripts/auditoria-firestore.cjs');

type V = Record<string, unknown>;
/** Un hallazgo del JSON del script (sin `undefined`: lo pide la fila que lo lee). */
type Hallazgo = {
  ruta: string;
  cat: string;
  reloj: {zona: string; futuro?: string};
  topes: string[];
  avisos: string[];
  createTime: string;
  updateTime: string;
  coleccion: string;
  profundidad: number;
  campos: number;
};
type Salida = {
  completo: boolean;
  lecturas: number;
  maxLecturas: number;
  docs: number;
  usuarios: number;
  coleccionesRaiz: string[];
  hallazgos: Hallazgo[];
};
type Campos = Record<string, V>;

const SCRIPT = path.join(ROOT, 'scripts', 'auditoria-firestore.cjs');
const SECRETO = 'SECRETO-239';
const L = 100_000_000_000_000;
const DIA = 24 * 60 * 60 * 1000;
const AHORA = Date.now();
const SANO = AHORA - DIA;

const s = (v: string): V => ({stringValue: v});
const i = (n: number): V => ({integerValue: String(n)});
const d = (n: number | string): V => ({doubleValue: n});
const nulo: V = {nullValue: null};
const lista = (vs: V[]): V => ({arrayValue: {values: vs}});
const mapa = (f: Campos): V => ({mapValue: {fields: f}});
const texto = (n: number, c = 'a'): string =>
  SECRETO + c.repeat(n - SECRETO.length);
const nota = (extra: Campos = {}): Campos => ({
  verseId: s('Juan_3_16'),
  note: s(SECRETO + ' nota'),
  updatedAt: i(SANO),
  ...extra,
});
const muchos = (n: number): Campos =>
  Object.fromEntries(Array.from({length: n}, (_, k) => ['f' + k, i(k)]));

/** Lo sembrado bajo `users/`: ruta → campos. Lo que espera el script, en cada `it`. */
const RELOJES: Record<string, [V | undefined, string, string?]> = {
  // id: [updatedAt, zona, tramo futuro]
  'c-sano': [i(SANO), 'sano'],
  'c-fut20m': [i(AHORA + 20 * 60 * 1000), 'sano', '>30s'],
  'c-fut2h': [i(AHORA + 2 * 60 * 60 * 1000), 'sano', '>1h'],
  'c-fut2d': [d(AHORA + 2 * DIA + 0.5), 'sano', '>1d'],
  'c-fut2a': [i(AHORA + 800 * DIA), 'sano', '>1a'],
  'c-1e14m2': [i(L - 2), 'sano', '>1a'],
  'c-1e14m1.5': [d(L - 1.5), 'sano', '>1a'],
  'c-1e14m1': [i(L - 1), 'borde946', '>1a'],
  'c-1e14m05': [d(L - 0.5), 'borde946', '>1a'],
  'c-1e14': [i(L), 'noSano:>=1e14'],
  'c-1e14d': [d(L), 'noSano:>=1e14'],
  'c-5e14': [i(5 * L), 'noSano:>=1e14'],
  'c-neg': [i(-1), 'noSano:negativo'],
  'c-nan': [d('NaN'), 'noSano:NaN'],
  'c-inf': [d('Infinity'), 'noSano:+Inf'],
  'c-minf': [d('-Infinity'), 'noSano:-Inf'],
  'c-cero': [i(0), 'sano'],
  'c-str': [s('1765800000000'), 'tipo:stringValue'],
  'c-null': [nulo, 'tipo:nullValue'],
  'c-ts': [{timestampValue: '2026-01-01T00:00:00Z'}, 'tipo:timestampValue'],
  'c-ausente': [undefined, 'ausente'],
};

const ASTRAL = '\u{1F600}'; // 2 unidades UTF-16
const TOPES: Record<string, [Campos, string[], string[]?]> = {
  // id: [campos, motivos esperados (niega), avisos (no niega)]
  't-ok': [nota(), []],
  't-note-200000': [nota({note: s(texto(200000))}), []],
  't-note-200001': [nota({note: s(texto(200001))}), ['note:largo=200001']],
  // Dentro de tope en UTF-16 (200 000 unidades), fuera en bytes (400 000): aviso, por si producción
  // contara bytes (`size()` sin medir allí).
  't-note-astral-ok': [
    nota({note: s(ASTRAL.repeat(100000))}),
    [],
    ['note:utf8SobreTope'],
  ],
  't-note-astral-mas': [
    nota({note: s(ASTRAL.repeat(100001))}),
    ['note:largo=200002'],
  ],
  't-note-num': [nota({note: i(5)}), ['note:tipo=integerValue']],
  't-note-null': [nota({note: nulo}), []],
  't-text-100001': [nota({text: s(texto(100001))}), ['text:largo=100001']],
  't-verseId-501': [nota({verseId: s(texto(501))}), ['verseId:largo=501']],
  't-verseKey-500': [nota({verseKey: s(texto(500))}), []],
  't-bookName-501': [nota({bookName: s(texto(501))}), ['bookName:largo=501']],
  't-book-mapa': [nota({book: mapa({})}), ['book:tipo=mapValue']],
  't-category-501': [nota({category: s(texto(501))}), ['category:largo=501']],
  't-tags-200': [
    nota({tags: lista(Array.from({length: 200}, () => s('x')))}),
    [],
  ],
  't-tags-201': [
    nota({tags: lista(Array.from({length: 201}, () => s('x')))}),
    ['tags:cantidad=201'],
  ],
  't-tags-40000': [nota({tags: lista([s(texto(20000)), s(texto(20000))])}), []],
  't-tags-40001': [
    nota({tags: lista([s(texto(20000)), s(texto(20001))])}),
    ['tags:largo=40001'],
  ],
  // `join` de las reglas convierte números, null y booleanos (medido): no niega, avisa.
  't-tags-num': [nota({tags: lista([s('x'), i(1)])}), [], ['tags:noTexto=1']],
  't-tags-null-elem': [nota({tags: lista([nulo])}), [], ['tags:noTexto=1']],
  't-tags-int-40000': [
    nota({tags: lista([s(texto(39998)), i(12)])}),
    [],
    ['tags:noTexto=1'],
  ],
  't-tags-int-40001': [
    nota({tags: lista([s(texto(39999)), i(12)])}),
    ['tags:largo=40001'],
    ['tags:noTexto=1'],
  ],
  't-tags-null-40001': [
    nota({tags: lista([s(texto(39997)), nulo])}),
    ['tags:largo=40001'],
    ['tags:noTexto=1'],
  ],
  't-tags-false-40000': [
    nota({tags: lista([s(texto(39995)), {booleanValue: false}])}),
    [],
    ['tags:noTexto=1'],
  ],
  't-tags-double-40000': [
    nota({tags: lista([s(texto(39997)), d(1.5)])}),
    [],
    ['tags:noTexto=1'],
  ],
  't-tags-1e21-40001': [
    nota({tags: lista([s(texto(39995)), d(1e21)])}),
    ['tags:largo=40001'],
    ['tags:noTexto=1'],
  ],
  't-tags-mapa': [
    nota({tags: lista([mapa({})])}),
    ['tags:noUnible=mapValue'],
    ['tags:noTexto=1'],
  ],
  // Revisor de la 239 (H1): con una fecha, bytes o un geopunto el `join` falla y el borrador niega.
  't-tags-fecha': [
    nota({tags: lista([s('x'), {timestampValue: '2026-01-01T00:00:00Z'}])}),
    ['tags:noUnible=timestampValue'],
    ['tags:noTexto=1'],
  ],
  't-tags-bytes': [
    nota({tags: lista([{bytesValue: 'AAE='}])}),
    ['tags:noUnible=bytesValue'],
    ['tags:noTexto=1'],
  ],
  't-tags-geo': [
    nota({tags: lista([{geoPointValue: {latitude: 1, longitude: 2}}])}),
    ['tags:noUnible=geoPointValue'],
    ['tags:noTexto=1'],
  ],
  't-tags-str': [nota({tags: s('x')}), ['tags:tipo=stringValue']],
  't-tags-vacia': [nota({tags: lista([])}), []],
  't-campos-64': [{...muchos(63), updatedAt: i(SANO)}, []],
  't-campos-65': [{...muchos(64), updatedAt: i(SANO)}, ['campos=65']],
};

const OTRAS: Record<string, [Campos, string, string[]?]> = {
  // ruta bajo users/ana: [campos, categoría, motivos]
  'memoryStats/summary': [{total: i(3), due: i(1)}, 'memoryStats', []],
  'memoryStats/x': [{total: i(3)}, 'memoryStats', ['id≠summary']],
  'conflicts/ok': [
    {
      collection: s('notes'),
      localVersion: mapa(nota()),
      remoteVersion: mapa(nota()),
      resolvedValue: nulo,
    },
    'conflicts',
    [],
  ],
  'conflicts/anidado-largo': [
    {localVersion: mapa(nota({note: s(texto(200001))}))},
    'conflicts',
    ['localVersion.note:largo=200001'],
  ],
  'conflicts/no-mapa': [
    {remoteVersion: s(SECRETO)},
    'conflicts',
    ['remoteVersion:tipo=stringValue'],
  ],
  'conflicts/33': [muchos(33), 'conflicts', ['campos=33']],
  'conflicts/anidado-65': [
    {resolvedValue: mapa(muchos(65))},
    'conflicts',
    ['resolvedValue.campos=65'],
  ],
  'bookmarks/b1': [{verseId: s(SECRETO)}, 'bookmarks'],
  'foo/x': [{a: s(SECRETO)}, 'coleccionDesconocida'],
  'memoryCards/Genesis/1/1': [{text: s(SECRETO)}, 'anidado'],
};

/** Lo que el script no tiene que leer, y otro usuario solo con doc raíz o solo anidado. */
const AFUERA: Record<string, Campos> = {
  'giftCodes/G1': {code: s(SECRETO)},
  'user/a': {a: s(SECRETO)},
  'usersX/a': {a: s(SECRETO)},
  'zeta/z1': {a: s(SECRETO)},
};
const OTROS_USUARIOS: Record<string, Campos> = {
  'users/beto': {email: s(SECRETO + '@ejemplo.com'), nombre: s(SECRETO)},
  'users/carla/notes/n1': nota(),
};

function sembradoBajoUsers(): Record<string, Campos> {
  const r: Record<string, Campos> = {...OTROS_USUARIOS};
  for (const [id, [u]] of Object.entries(RELOJES)) {
    const f = nota();
    if (u) f.updatedAt = u;
    else delete f.updatedAt;
    r['users/ana/notes/' + id] = f;
  }
  for (const [id, [f]] of Object.entries(TOPES))
    r['users/ana/favorites/' + id] = f;
  for (const [p, [f]] of Object.entries(OTRAS)) r['users/ana/' + p] = f;
  return r;
}

// ─── El entorno ────────────────────────────────────────────────────────────────

let semillas: RulesTestEnvironment;
let oraculo: RulesTestEnvironment;
let host: string;

async function sembrar(
  projectId: string,
  docs: Record<string, Campos>,
): Promise<void> {
  const raiz = `projects/${projectId}/databases/(default)/documents`;
  const writes = Object.entries(docs).map(([p, fields]) => ({
    update: {name: `${raiz}/${p}`, fields},
  }));
  for (let k = 0; k < writes.length; k += 20) {
    const r = await fetch(`http://${host}/v1/${raiz}:commit`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer owner',
        'content-type': 'application/json',
      },
      body: JSON.stringify({writes: writes.slice(k, k + 20)}),
    });
    if (!r.ok)
      throw new Error(
        'sembrar: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 300),
      );
  }
}

/**
 * Corre el script contra el emulador. En un barrido, `json` es el archivo de `--salida` (con las rutas;
 * una carpeta temporal si la fila no da una) y `cuentas`, lo que salió por stdout (sin rutas).
 */
function correr(args: string[]): {
  codigo: number;
  out: string;
  err: string;
  json: Salida;
  cuentas: Record<string, unknown>;
} {
  const barrido = args.includes('barrido');
  let salida = args.includes('--salida')
    ? args[args.indexOf('--salida') + 1]
    : undefined;
  const propia = barrido && !salida;
  if (propia) {
    salida = fs.mkdtempSync(path.join(os.tmpdir(), 's239-auditoria-'));
    args = [...args, '--salida', salida];
  }
  const r = spawnSync(
    process.execPath,
    [SCRIPT, '--emulador', host, '--proyecto', semillas.projectId, ...args],
    {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
  );
  const leer = (texto: () => string) => {
    try {
      return JSON.parse(texto());
    } catch {
      return undefined;
    }
  };
  const cuentas = leer(() => r.stdout);
  const archivo =
    salida && path.join(salida, `auditoria-${semillas.projectId}.json`);
  const json = archivo ? leer(() => fs.readFileSync(archivo, 'utf8')) : cuentas;
  if (propia && salida) fs.rmSync(salida, {recursive: true, force: true});
  return {codigo: r.status ?? -1, out: r.stdout, err: r.stderr, json, cuentas};
}

const N_USERS = Object.keys(sembradoBajoUsers()).length;

beforeAll(async () => {
  host = process.env.FIRESTORE_EMULATOR_HOST as string;
  semillas = await rulesEnv('auditoria-semillas', {file: NEW_RULES});
  oraculo = await rulesEnv('auditoria-oraculo', {file: NEW_RULES});
  await sembrar(semillas.projectId, {...sembradoBajoUsers(), ...AFUERA});
});
afterAll(async () => {
  await semillas.cleanup();
  await oraculo.cleanup();
});

// ─── El barrido ────────────────────────────────────────────────────────────────

describe('el barrido de la auditoría', () => {
  let r: ReturnType<typeof correr>;
  let salida: string;
  // Sin hallazgo, `undefined`: lo mira la fila con `toBeUndefined()`.
  const porRuta = (rel: string): Hallazgo =>
    r.json.hallazgos.find(h => h.ruta === rel) as Hallazgo;

  beforeAll(() => {
    salida = fs.mkdtempSync(path.join(os.tmpdir(), 's239-auditoria-'));
    r = correr([
      '--fase',
      'barrido',
      '--max-lecturas',
      '1000',
      '--pagina',
      '7',
      '--salida',
      salida,
    ]);
  });
  afterAll(() => fs.rmSync(salida, {recursive: true, force: true}));

  it('termina completo, con los docs de users y nada más', () => {
    expect(r.err).not.toMatch(/^error:/m);
    expect(r.codigo).toBe(0);
    expect(r.json.completo).toBe(true);
    expect(r.json.docs).toBe(N_USERS);
    expect(r.json.usuarios).toBe(3); // ana, beto (raíz), carla (solo anidado bajo un padre que no existe)
    expect(r.json.coleccionesRaiz).toEqual([
      'giftCodes',
      'user',
      'users',
      'usersX',
      'zeta',
    ]);
  });

  it('las lecturas son las devueltas: docs + listCollectionIds (+1 si la última página vuelve vacía)', () => {
    expect(r.json.lecturas).toBe(1 + N_USERS + (N_USERS % 7 === 0 ? 1 : 0));
  });

  it('ningún texto sembrado sale: ni por stdout, ni por stderr, ni en el archivo', () => {
    const archivo = fs.readFileSync(
      path.join(salida, `auditoria-${semillas.projectId}.json`),
      'utf8',
    );
    for (const t of [r.out, r.err, archivo]) {
      expect(t).not.toContain(SECRETO);
      expect(t).not.toContain('ejemplo.com');
    }
  });

  it('stdout y stderr llevan cuentas, no rutas ni uid (H4): las rutas van solo al archivo', () => {
    for (const t of [r.out, r.err]) {
      expect(t).not.toContain('users/');
      expect(t).not.toMatch(/\bana\b|\bbeto\b|\bcarla\b/);
    }
    expect(r.cuentas).toMatchObject({
      docs: N_USERS,
      hallazgosConRuta: r.json.hallazgos.length,
    });
    expect(r.cuentas).not.toHaveProperty('hallazgos');
  });

  it.each(Object.entries(RELOJES))('reloj %s', (id, [, zona, tramo]) => {
    const h = porRuta('users/ana/notes/' + id);
    if (zona === 'sano' && !tramo) {
      expect(h).toBeUndefined();
      return;
    }
    expect(h.reloj.zona).toBe(zona);
    expect(h.reloj.futuro).toBe(tramo);
    expect(h.topes).toEqual([]);
  });

  it.each(Object.entries(TOPES))('topes %s', (id, [, motivos, avisos = []]) => {
    const h = porRuta('users/ana/favorites/' + id);
    if (!motivos.length && !avisos.length) expect(h).toBeUndefined();
    else {
      expect(h.topes).toEqual(motivos);
      expect(h.avisos).toEqual(avisos);
    }
  });

  it.each(Object.entries(OTRAS))('%s', (p, [, cat, motivos]) => {
    const h = porRuta('users/ana/' + p);
    if (motivos && !motivos.length) {
      expect(h).toBeUndefined();
      return;
    }
    expect(h.cat).toBe(cat);
    if (motivos) expect(h.topes).toEqual(motivos);
    expect(typeof h.createTime).toBe('string');
    expect(typeof h.updateTime).toBe('string');
  });

  it('el doc raíz de un usuario cuenta sus campos, sin sus valores', () => {
    expect(porRuta('users/beto')).toMatchObject({
      cat: 'raizUsuario',
      campos: 2,
    });
  });

  it('el id anidado dice su colección y su profundidad', () => {
    expect(porRuta('users/ana/memoryCards/Genesis/1/1')).toMatchObject({
      coleccion: 'memoryCards',
      profundidad: 2,
    });
  });

  it('con una sola página grande, las mismas cuentas', () => {
    const g = correr([
      '--fase',
      'barrido',
      '--max-lecturas',
      '1000',
      '--pagina',
      '1000',
    ]);
    expect(g.err).not.toMatch(/^error:/m);
    expect(g.codigo).toBe(0);
    expect(g.json.lecturas).toBe(1 + N_USERS);
    expect({...g.json, lecturas: 0, maxLecturas: 0}).toEqual({
      ...r.json,
      lecturas: 0,
      maxLecturas: 0,
    });
  });
});

describe('las cuentas sin rutas (afectados)', () => {
  let c: ReturnType<typeof correr>;
  beforeAll(() => {
    c = correr(['--fase', 'barrido', '--max-lecturas', '1000']);
  });
  type Af = {docs: number; usuarios: number; updateTimeMax: string};
  const af = (k: string): Af => (c.cuentas.afectados as Record<string, Af>)[k];

  it.each([
    ['raizUsuario', 1, 1],
    ['bookmarks', 1, 1],
    ['anidado:memoryCards', 1, 1],
    ['desconocida:foo', 1, 1],
    ['reloj:borde946', 2, 1],
    ['reloj:noSano:>=1e14', 3, 1],
    ['tope:favorites/note:largo', 2, 1],
    ['tope:favorites/tags:noUnible=timestampValue', 1, 1],
    ['aviso:favorites/note:utf8SobreTope', 1, 1],
    ['tope:conflicts/localVersion.note:largo', 1, 1],
    ['tope:memoryStats/id≠summary', 1, 1],
  ])('%s: %d docs, %d usuarios', (k, docs, usuarios) => {
    expect(af(k)).toMatchObject({docs, usuarios});
    expect(typeof af(k).updateTimeMax).toBe('string');
  });

  it('stdout no lleva `ultimo` ni `desde` (son rutas)', () => {
    expect(c.cuentas).not.toHaveProperty('ultimo');
    expect(c.cuentas).not.toHaveProperty('desde');
  });
});

describe('seguir con --desde tras un corte', () => {
  it('lo de antes del corte más lo de después da todo, sin repetir', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's239-desde-'));
    try {
      const d1 = path.join(dir, 'a');
      const d2 = path.join(dir, 'b');
      const uno = correr([
        '--fase',
        'barrido',
        '--max-lecturas',
        '6',
        '--pagina',
        '3',
        '--salida',
        d1,
      ]);
      expect(uno.codigo).toBe(3);
      expect(uno.json.completo).toBe(false);
      const ultimo = (uno.json as unknown as {ultimo: string}).ultimo;
      expect(ultimo).toMatch(/^users\//);
      const dos = correr([
        '--fase',
        'barrido',
        '--max-lecturas',
        '1000',
        '--desde',
        ultimo,
        '--salida',
        d2,
      ]);
      expect(dos.codigo).toBe(0);
      expect(dos.json.completo).toBe(true);
      expect(uno.json.docs + dos.json.docs).toBe(N_USERS);
      const todo = correr(['--fase', 'barrido', '--max-lecturas', '1000']);
      const rutas = (s: Salida) => s.hallazgos.map(h => h.ruta);
      expect([...rutas(uno.json), ...rutas(dos.json)]).toEqual(
        rutas(todo.json),
      );
    } finally {
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });

  it('un error de la red a mitad guarda lo leído, con `ultimo`, y sale con 1', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's239-error-'));
    const raiz = 'projects/demo-x/databases/(default)/documents';
    const doc = (id: string) => ({
      document: {
        name: `${raiz}/users/u/notes/${id}`,
        fields: nota(),
        updateTime: 'T',
      },
      readTime: '2026-01-01T00:00:00Z',
    });
    let n = 0;
    const red = {
      raiz,
      url: (m: string) => m,
      pedir: async (m: string) => {
        if (m === 'listCollectionIds') return {collectionIds: ['users']};
        if (++n === 1) return [doc('a'), doc('b')];
        throw new Error(
          'runQuery: error a mitad de la respuesta DEADLINE_EXCEEDED',
        );
      },
    };
    const err = {write: jest.fn()};
    const out = {write: jest.fn()};
    try {
      const codigo = await auditoria.correrBarrido(
        red,
        {proyecto: 'demo-x', maxLecturas: 100, pagina: 2, salida: dir},
        err,
        out,
      );
      expect(codigo).toBe(1);
      const f = JSON.parse(
        fs.readFileSync(path.join(dir, 'auditoria-demo-x.json'), 'utf8'),
      );
      expect(f).toMatchObject({
        completo: false,
        docs: 2,
        lecturas: 3,
        ultimo: 'users/u/notes/b',
        usuarios: 1,
      });
      expect(f.error).toContain('DEADLINE_EXCEEDED');
      expect(String(err.write.mock.calls[0][0])).toContain('INCOMPLETO (error');
    } finally {
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });
});

describe('el conteo y el tope', () => {
  it('el conteo da los docs de users y su costo', () => {
    const c = correr(['--fase', 'conteo']);
    expect(c.codigo).toBe(0);
    expect(c.json).toMatchObject({docs: N_USERS, lecturasDelConteo: 1});
  });

  it('con el tope alcanzado se corta: INCOMPLETO, código 3, sin pasarse', () => {
    const c = correr([
      '--fase',
      'barrido',
      '--max-lecturas',
      '5',
      '--pagina',
      '3',
    ]);
    expect(c.codigo).toBe(3);
    expect(c.json.completo).toBe(false);
    expect(c.json.lecturas).toBeLessThanOrEqual(5);
    expect(c.err).toContain('INCOMPLETO');
  });

  it('con el tope justo en lo que hay, no se pasa', () => {
    const c = correr([
      '--fase',
      'barrido',
      '--max-lecturas',
      String(1 + N_USERS),
    ]);
    expect(c.json.lecturas).toBeLessThanOrEqual(1 + N_USERS);
    expect(c.json.docs).toBe(N_USERS);
  });
});

describe('la lista blanca: nada sale a la red fuera de las tres lecturas', () => {
  const real = global.fetch;
  afterEach(() => {
    global.fetch = real;
  });

  it.each([
    ['commit', {writes: []}],
    ['beginTransaction', {}],
    ['batchWrite', {writes: []}],
  ])('%s revienta antes de la red', async (metodo, cuerpo) => {
    const f = jest.fn();
    global.fetch = f as unknown as typeof fetch;
    const red = auditoria.crearPedir(
      {emulador: '127.0.0.1:1', proyecto: 'demo-x'},
      'Bearer owner',
    );
    await expect(red.pedir(red.url(metodo), cuerpo)).rejects.toThrow(
      'lista blanca',
    );
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    ['runQuery', {structuredQuery: {}, newTransaction: {}}],
    ['runQuery', {structuredQuery: {}, transaction: 'x'}],
    [
      'runAggregationQuery',
      {structuredAggregationQuery: {}, newTransaction: {}},
    ],
  ])('%s con %j revienta antes de la red', async (metodo, cuerpo) => {
    const f = jest.fn();
    global.fetch = f as unknown as typeof fetch;
    const red = auditoria.crearPedir(
      {emulador: '127.0.0.1:1', proyecto: 'demo-x'},
      'Bearer owner',
    );
    await expect(red.pedir(red.url(metodo), cuerpo)).rejects.toThrow(
      'clave de cuerpo',
    );
    expect(f).not.toHaveBeenCalled();
  });

  it('otro proyecto u otra base revientan', async () => {
    const f = jest.fn();
    global.fetch = f as unknown as typeof fetch;
    const red = auditoria.crearPedir(
      {emulador: '127.0.0.1:1', proyecto: 'demo-x'},
      'Bearer owner',
    );
    const otra = red.url('runQuery').replace('demo-x', 'demo-y');
    await expect(red.pedir(otra, {structuredQuery: {}})).rejects.toThrow(
      'lista blanca',
    );
    expect(f).not.toHaveBeenCalled();
  });

  it('un error de la red no saca el cuerpo de la respuesta', async () => {
    global.fetch = (async () =>
      new Response(
        JSON.stringify([{error: {status: 'X', message: 'm'}, doc: SECRETO}]),
        {
          status: 500,
        },
      )) as typeof fetch;
    const red = auditoria.crearPedir(
      {emulador: '127.0.0.1:1', proyecto: 'demo-x'},
      'Bearer owner',
    );
    const e = await red
      .pedir(red.url('runQuery'), {structuredQuery: {}})
      .catch((x: Error) => x);
    expect(String(e.message)).not.toContain(SECRETO);
  });

  it('un error a mitad de un runQuery (200 con un elemento `error`) revienta: no es la última página (H2)', async () => {
    global.fetch = (async () =>
      new Response(
        JSON.stringify([
          {document: {name: 'x', fields: {}}, readTime: '2026-01-01T00:00:00Z'},
          {error: {status: 'DEADLINE_EXCEEDED', message: SECRETO}},
        ]),
        {status: 200},
      )) as typeof fetch;
    const red = auditoria.crearPedir(
      {emulador: '127.0.0.1:1', proyecto: 'demo-x'},
      'Bearer owner',
    );
    const e = await red
      .pedir(red.url('runQuery'), {structuredQuery: {}})
      .catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect(String(e.message)).toContain('DEADLINE_EXCEEDED');
    expect(String(e.message)).not.toContain(SECRETO);
  });

  it('no sigue redirecciones (H3)', async () => {
    const f = jest.fn(
      async (_u: unknown, _init?: RequestInit) =>
        new Response('[]', {status: 200}),
    );
    global.fetch = f as unknown as typeof fetch;
    const red = auditoria.crearPedir(
      {emulador: '127.0.0.1:1', proyecto: 'demo-x'},
      'Bearer owner',
    );
    await red.pedir(red.url('runQuery'), {structuredQuery: {}});
    expect(f.mock.calls[0][1]?.redirect).toBe('error');
  });
});

describe('los argumentos', () => {
  it.each([
    [['--emulador', 'h:1', '--proyecto', 'real', '--fase', 'conteo'], 'demo-'],
    [
      [
        '--produccion',
        '--proyecto',
        'demo-x',
        '--credencial',
        'cli',
        '--fase',
        'conteo',
      ],
      'no es un demo',
    ],
    [['--produccion', '--proyecto', 'p', '--fase', 'conteo'], '--credencial'],
    [
      [
        '--emulador',
        'h:1',
        '--proyecto',
        'demo-x',
        '--fase',
        'conteo',
        '--desde',
        'users/u/notes/a',
      ],
      '--desde es solo',
    ],
    [
      [
        '--emulador',
        'h:1',
        '--proyecto',
        'demo-x',
        '--fase',
        'barrido',
        '--max-lecturas',
        '9',
        '--salida',
        'x',
        '--desde',
        'giftCodes/G1',
      ],
      '--desde <ruta',
    ],
    [
      ['--emulador', 'h:1', '--proyecto', 'demo-x', '--fase', 'barrido'],
      '--max-lecturas',
    ],
    [
      [
        '--emulador',
        'h:1',
        '--proyecto',
        'demo-x',
        '--fase',
        'barrido',
        '--max-lecturas',
        '9',
      ],
      '--salida',
    ],
    [
      [
        '--produccion',
        '--proyecto',
        'p',
        '--credencial',
        'cli',
        '--fase',
        'barrido',
        '--max-lecturas',
        '9',
      ],
      '--salida',
    ],
    [
      [
        '--emulador',
        'h:1',
        '--produccion',
        '--proyecto',
        'demo-x',
        '--fase',
        'conteo',
      ],
      'o --emulador',
    ],
  ])('%j se rechaza', (args, msg) => {
    expect(() => auditoria.leerArgs(args)).toThrow(msg);
  });
});

// ─── El oráculo: el borrador decide qué es «dentro de tope» ────────────────────

/** De REST a lo que escribe el SDK web (el valor; las reglas comparan int y double por valor). */
function aJs(v: V): unknown {
  const [k, x] = Object.entries(v)[0];
  switch (k) {
    case 'stringValue':
      return x;
    case 'integerValue':
    case 'doubleValue':
      return Number(x);
    case 'nullValue':
      return null;
    case 'booleanValue':
      return x;
    case 'bytesValue':
      return Bytes.fromBase64String(x as string);
    case 'geoPointValue': {
      const g = x as {latitude: number; longitude: number};
      return new GeoPoint(g.latitude, g.longitude);
    }
    case 'timestampValue':
      return Timestamp.fromDate(new Date(x as string));
    case 'arrayValue':
      return ((x as {values?: V[]}).values || []).map(aJs);
    case 'mapValue':
      return camposAJs((x as {fields?: Campos}).fields || {});
    default:
      throw new Error('aJs: ' + k);
  }
}
const camposAJs = (f: Campos): Record<string, unknown> =>
  Object.fromEntries(Object.entries(f).map(([k, v]) => [k, aJs(v)]));

let n = 0;
async function deja(
  col: string,
  id: string | null,
  f: Campos,
): Promise<boolean> {
  const db = oraculo.authenticatedContext('oraculo').firestore();
  const ref = db.doc(`users/oraculo/${col}/${id ?? 'o' + ++n}`);
  try {
    await assertSucceeds(ref.set(camposAJs(f)));
    return true;
  } catch {
    await assertFails(ref.set(camposAJs(f)));
    return false;
  }
}

describe('el oráculo: «sin hallazgo» del script = el borrador deja crear ese payload', () => {
  it.each(Object.entries(RELOJES))('reloj %s', async (_id, [u, zona]) => {
    const f = nota();
    if (u) f.updatedAt = u;
    else delete f.updatedAt;
    const esperado = zona === 'sano' || zona === 'borde946';
    expect(auditoria.reloj(f, AHORA).zona).toBe(zona);
    expect(await deja('notes', null, f)).toBe(esperado);
  });

  it.each(Object.entries(TOPES))('topes %s', async (_id, [f]) => {
    const sinMotivo = auditoria.motivosEntidad(f).length === 0;
    expect(await deja('favorites', null, f)).toBe(sinMotivo);
  });

  it.each(
    Object.entries(OTRAS).filter(([p]) => /^(memoryStats|conflicts)\//.test(p)),
  )('%s', async (p, [f]) => {
    const [col, id] = p.split('/');
    const c = auditoria.clasificar(`users/oraculo/${col}/${id}`, f, AHORA);
    expect(await deja(col, id, f)).toBe(c.topes.length === 0);
  });
});
