#!/usr/bin/env node
/**
 * La auditoría de producción de Firestore (sesión 239; `detail/S230-reglas-lww.md` §5): SOLO LECTURA.
 * Cuenta lo que las reglas nuevas (`firestore.rules.draft`) tratarían distinto, sin sacar contenido:
 * la salida lleva rutas (ids), números y metadatos del servidor, nunca un texto de nota, un correo
 * ni el valor de un campo de texto.
 *
 *   node scripts/auditoria-firestore.cjs --emulador 127.0.0.1:8791 --proyecto demo-x --fase conteo
 *   node scripts/auditoria-firestore.cjs --emulador 127.0.0.1:8791 --proyecto demo-x --fase barrido \
 *        --max-lecturas 500 --salida <carpeta> [--pagina 300] [--desde <ruta>]
 *   node scripts/auditoria-firestore.cjs --produccion --proyecto <id> --credencial cli|clave:<ruta> \
 *        --fase conteo
 *   node scripts/auditoria-firestore.cjs --produccion --proyecto <id> --credencial cli|clave:<ruta> \
 *        --fase barrido --max-lecturas <N> --salida <carpeta> [--desde <ruta>]
 *
 * Fases:
 *   conteo   un `count` (agregación) sobre todo lo que cuelga de `users`. Cuesta 1 lectura por cada 1000
 *            docs (mínimo 1). Sirve para fijar `--max-lecturas` del barrido: el conteo más ~10 % + 2 (con el
 *            tope justo, una última página llena hace pedir una más y la corrida sale INCOMPLETA teniendo
 *            todo). Es también la sonda de producción: si Firestore rechaza la consulta sin tipo o pide un
 *            índice, se para acá por 1 lectura; no se crea ningún índice.
 *   barrido  UNA consulta sin tipo (`allDescendants`, sin `collectionId`) desde la raíz, acotada por
 *            `__name__` a la colección `users`, ordenada por `__name__` y paginada. Ve el doc
 *            `users/{uid}` mismo, las colecciones que la app no usa y los ids anidados
 *            (`memoryCards/Genesis/1/1`), sin índices (no hay filtro sobre un campo) y sin leer `giftCodes`
 *            ni otra raíz: solo se listan los NOMBRES de las colecciones raíz (`listCollectionIds`).
 *            Cuesta 1 lectura por doc devuelto (1 si una página vuelve vacía) y 1 por `listCollectionIds`.
 *            Con `--max-lecturas` alcanzado se corta: sale con código 3 y el resultado dice INCOMPLETO. Un
 *            error de la red a mitad: código 1, INCOMPLETO con el error. En los dos casos lo leído queda
 *            en el archivo, con `ultimo` (la ruta del último doc): `--desde <ultimo>` sigue desde ahí sin
 *            volver a pagar lo leído (y parte el barrido en días si la cuota diaria no alcanza).
 *
 * El costo en un proyecto Spark: las lecturas gratis son diarias y COMPARTIDAS con los usuarios de la
 * app; agotarlas deja la app sin leer hasta el día siguiente. El tope del barrido se elige contra eso.
 *
 * Qué sale: el archivo `auditoria-<proyecto>.json` de `--salida` lleva las rutas de cada hallazgo; stdout y
 * stderr llevan solo cuentas, entre ellas `afectados`: por etiqueta (`reloj:<zona>`, `futuro:<tramo>`,
 * `tope:<colección>/<motivo>`, `aviso:…`, `raizUsuario`, `anidado:…`, `bookmarks`, `desconocida:…`), los
 * docs, los usuarios distintos y el `updateTime` más reciente (el de `bookmarks` dice si alguna versión de
 * la app todavía lo escribe).
 *
 * Por qué no se puede escribir: cada pedido a Firestore pasa por `pedir()`, que solo admite tres URL
 * exactas (`:runQuery`, `:runAggregationQuery`, `:listCollectionIds` sobre la raíz de documentos) y un
 * cuerpo con claves conocidas, sin transacción, y no sigue redirecciones (revisor de la 239, H3: `fetch`
 * seguía un 307 sin volver a mirar la lista). Cualquier otra cosa revienta ANTES de salir a la red. El
 * único pedido fuera de `pedir()` es el refresco del token (OAuth de Google), que no toca datos. Ojo: la
 * credencial SÍ puede escribir (la de la CLI es la identidad de Victor; la clave del Admin SDK, también):
 * lo de solo lectura lo garantiza este script, no la credencial. Una cuenta de servicio con
 * `roles/datastore.viewer` lo garantizaría también del lado de Google.
 *
 * Por qué no sale contenido: los docs se clasifican en memoria y se descartan; a la salida van
 * rutas, conteos, largos, relojes (números) y `createTime` / `updateTime`. Las RUTAS (con los uid) van
 * solo al archivo de `--salida`: stdout y stderr llevan cuentas (revisor de la 239, H4: un agente que
 * corra el barrido no mete uid en el chat). Un error de la red sale con el código HTTP y el `status` de
 * Firestore, sin el cuerpo. El token no se imprime ni se guarda.
 *
 * El clasificador es el espejo de `saneClock`, `entityOk`, `conflictOk` y la regla de `memoryStats` del
 * borrador, en la forma de un `create` (sin `kept` ni «acortar»: esas ramas son de la escritura que
 * llega, no del doc que ya está). `rules-tests/auditoria.rules.test.ts` lo ata al borrador: para cada
 * doc sembrado, «dentro de tope» tiene que coincidir con que el borrador deje crear ese payload.
 *
 * Códigos de salida: 0 completo; 1 error; 2 argumentos; 3 tope de lecturas alcanzado (INCOMPLETO).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const LIMITE_RELOJ = 100000000000000; // 1e14: `saneClock` es t < 1e14.
const SINCRONIZADAS = [
  'favorites',
  'notes',
  'highlights',
  'memoryCards',
  'reviewEvents',
];
const TOPES_TEXTO = {
  text: 100000,
  note: 200000,
  verseId: 500,
  verseKey: 500,
  bookName: 500,
  book: 500,
  category: 500,
};
const TRAMOS_FUTURO = [
  ['>0', 0],
  ['>30s', 30 * 1000],
  ['>1h', 60 * 60 * 1000],
  ['>1d', 24 * 60 * 60 * 1000],
  ['>1a', 365 * 24 * 60 * 60 * 1000],
];

class Uso extends Error {}
class Corte extends Error {}

// ─── Argumentos ────────────────────────────────────────────────────────────────

function leerArgs(argv) {
  const a = {pagina: 300};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) throw new Uso('falta el valor de ' + k);
      return argv[++i];
    };
    if (k === '--emulador') a.emulador = v();
    else if (k === '--produccion') a.produccion = true;
    else if (k === '--proyecto') a.proyecto = v();
    else if (k === '--credencial') a.credencial = v();
    else if (k === '--fase') a.fase = v();
    else if (k === '--max-lecturas') a.maxLecturas = Number(v());
    else if (k === '--salida') a.salida = v();
    else if (k === '--pagina') a.pagina = Number(v());
    else if (k === '--desde') a.desde = v();
    else throw new Uso('argumento desconocido: ' + k);
  }
  if (!!a.emulador === !!a.produccion)
    throw new Uso('o --emulador <host:puerto> o --produccion');
  if (!a.proyecto || !/^[a-z0-9-]+$/.test(a.proyecto))
    throw new Uso('--proyecto <id> (minúsculas, dígitos, guiones)');
  if (a.emulador && !a.proyecto.startsWith('demo-'))
    throw new Uso('con --emulador el proyecto es un demo-*');
  if (a.produccion && a.proyecto.startsWith('demo-'))
    throw new Uso('con --produccion el proyecto no es un demo-*');
  if (a.produccion && !a.credencial)
    throw new Uso('--produccion pide --credencial cli|clave:<ruta>');
  if (a.emulador && a.credencial)
    throw new Uso('--credencial es solo para --produccion');
  if (a.fase !== 'conteo' && a.fase !== 'barrido')
    throw new Uso('--fase conteo|barrido');
  if (
    a.fase === 'barrido' &&
    !(Number.isInteger(a.maxLecturas) && a.maxLecturas > 0)
  ) {
    throw new Uso('--fase barrido pide --max-lecturas <entero > 0>');
  }
  if (a.fase === 'barrido' && !a.salida)
    throw new Uso('--fase barrido pide --salida <carpeta>');
  if (a.desde !== undefined && !/^users\/[^/]+(\/[^/]+\/[^/]+)*$/.test(a.desde))
    throw new Uso('--desde <ruta de un doc bajo users/, la de `ultimo`>');
  if (a.desde !== undefined && a.fase !== 'barrido')
    throw new Uso('--desde es solo para --fase barrido');
  if (!(Number.isInteger(a.pagina) && a.pagina >= 1 && a.pagina <= 1000))
    throw new Uso('--pagina de 1 a 1000');
  return a;
}

// ─── Credencial ────────────────────────────────────────────────────────────────

/** El encabezado de autorización. Solo se lee la credencial con --produccion. */
async function autorizacion(a) {
  if (a.emulador) return 'Bearer owner'; // el emulador salta las reglas con este token
  if (a.credencial === 'cli') {
    // El refresh_token de la CLI de Firebase (la cuenta de Victor) y el cliente OAuth público de
    // firebase-tools. El access_token no se imprime ni se guarda.
    const api = require('firebase-tools/lib/api');
    const conf = path.join(
      os.homedir(),
      '.config',
      'configstore',
      'firebase-tools.json',
    );
    const refresh = JSON.parse(fs.readFileSync(conf, 'utf8')).tokens
      .refresh_token;
    if (!refresh)
      throw new Error('la CLI de Firebase no tiene sesión (firebase login)');
    const r = await fetch('https://www.googleapis.com/oauth2/v3/token', {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({
        refresh_token: refresh,
        client_id: api.clientId(),
        client_secret: api.clientSecret(),
        grant_type: 'refresh_token',
      }),
    });
    if (!r.ok) throw new Error('el refresco del token falló: HTTP ' + r.status);
    const j = await r.json();
    return 'Bearer ' + j.access_token;
  }
  if (a.credencial.startsWith('clave:')) {
    const {GoogleAuth} = require('google-auth-library');
    const auth = new GoogleAuth({
      keyFile: a.credencial.slice('clave:'.length),
      scopes: ['https://www.googleapis.com/auth/datastore'],
    });
    const t = await auth.getAccessToken();
    if (!t) throw new Error('la clave no dio un token');
    return 'Bearer ' + t;
  }
  throw new Uso('--credencial cli|clave:<ruta>');
}

// ─── El único camino a la red ──────────────────────────────────────────────────

const CLAVES_CUERPO = {
  runQuery: ['structuredQuery'],
  runAggregationQuery: ['structuredAggregationQuery'],
  listCollectionIds: ['pageSize', 'pageToken'],
};

function crearPedir(a, auth) {
  const base = a.emulador
    ? 'http://' + a.emulador
    : 'https://firestore.googleapis.com';
  const raiz = 'projects/' + a.proyecto + '/databases/(default)/documents';
  const permitidas = new Map(
    Object.keys(CLAVES_CUERPO).map(m => [base + '/v1/' + raiz + ':' + m, m]),
  );
  /** POST de solo lectura a una de las tres URL; cualquier otra cosa revienta antes de la red. */
  async function pedir(url, cuerpo) {
    const metodo = permitidas.get(url);
    if (!metodo) throw new Error('pedir(): URL fuera de la lista blanca');
    for (const k of Object.keys(cuerpo)) {
      if (!CLAVES_CUERPO[metodo].includes(k))
        throw new Error('pedir(): clave de cuerpo no admitida: ' + k);
    }
    const r = await fetch(url, {
      method: 'POST',
      headers: {authorization: auth, 'content-type': 'application/json'},
      body: JSON.stringify(cuerpo),
      redirect: 'error',
    });
    let texto = await r.text();
    let j;
    try {
      j = JSON.parse(texto);
    } catch {
      j = undefined;
    }
    texto = undefined;
    if (!r.ok) {
      const e =
        j && !Array.isArray(j)
          ? j.error
          : Array.isArray(j) && j[0] && j[0].error;
      const st = e && typeof e.status === 'string' ? e.status : '?';
      const msg =
        e && typeof e.message === 'string'
          ? ' — ' + e.message.slice(0, 300)
          : '';
      throw new Error(metodo + ': HTTP ' + r.status + ' ' + st + msg);
    }
    if (j === undefined) throw new Error(metodo + ': la respuesta no es JSON');
    // Un `runQuery` que falla a mitad ya respondió 200: el error llega como un elemento más del arreglo
    // (revisor de la 239, H2). Sin esto, una corrida cortada se daba por COMPLETA.
    const e = Array.isArray(j) && j.find(x => x && x.error);
    if (e) {
      const st = typeof e.error.status === 'string' ? e.error.status : '?';
      throw new Error(metodo + ': error a mitad de la respuesta ' + st);
    }
    return j;
  }
  return {pedir, url: m => base + '/v1/' + raiz + ':' + m, raiz};
}

// ─── Valores de Firestore (REST) ───────────────────────────────────────────────

function tipo(v) {
  return v ? Object.keys(v)[0] : 'ausente';
}

/** Un número de Firestore como número de JS, o null si no es número. */
function numero(v) {
  if (!v) return null;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue); // "NaN", "Infinity", "-Infinity" incluidos
  return null;
}

const esNulo = v => v && 'nullValue' in v;

/**
 * Lo que aporta un elemento de `tags` al `join('')` de las reglas (medido en el emulador, sesión 239):
 * un string, su largo; un entero, sus dígitos; `null` 4, `true` 4, `false` 5; un double, su
 * `Double.toString` de Java (1.5 → 3, 1e21 → «1.0E21», 6). Un mapa, una fecha, bytes o un geopunto
 * hacen fallar el `join` (niega; los tres últimos los midió el revisor de la 239, H1): `null` como
 * aporte. Una referencia pasa, con un largo sin medir: `undefined` (aviso, cuenta 0).
 */
function aporteJoin(x) {
  if ('stringValue' in x) return x.stringValue.length;
  if ('integerValue' in x) return String(BigInt(x.integerValue)).length;
  if ('booleanValue' in x) return x.booleanValue ? 4 : 5;
  if ('nullValue' in x) return 4;
  if ('doubleValue' in x) return dobleJava(Number(x.doubleValue)).length;
  if (
    'mapValue' in x ||
    'timestampValue' in x ||
    'bytesValue' in x ||
    'geoPointValue' in x
  )
    return null;
  return undefined;
}

/** `Double.toString` de Java para lo que la app podría haber escrito (aproximado en los bordes). */
function dobleJava(n) {
  if (Number.isNaN(n)) return 'NaN';
  if (!Number.isFinite(n)) return n > 0 ? 'Infinity' : '-Infinity';
  const a = Math.abs(n);
  if (a === 0 || (a >= 1e-3 && a < 1e7)) {
    const s = String(n);
    return s.includes('.') ? s : s + '.0';
  }
  const [m, e] = n.toExponential().split('e');
  return (m.includes('.') ? m : m + '.0') + 'E' + Number(e);
}

// ─── El clasificador (espejo del borrador, forma `create`) ─────────────────────

/**
 * Lo que el borrador niega por topes en `entityOk(d, false)`: lista de motivos (sin contenido). Con
 * `avisos` (opcional) junta lo que no niega pero dice algo del escritor (elementos de `tags` que no
 * son string).
 */
function motivosEntidad(campos, avisos = []) {
  const m = [];
  const n = Object.keys(campos).length;
  if (n > 64) m.push('campos=' + n);
  for (const [k, tope] of Object.entries(TOPES_TEXTO)) {
    const v = campos[k];
    if (!v || esNulo(v)) continue;
    if (!('stringValue' in v)) m.push(k + ':tipo=' + tipo(v));
    else if (v.stringValue.length > tope)
      m.push(k + ':largo=' + v.stringValue.length);
    else if (Buffer.byteLength(v.stringValue, 'utf8') > tope)
      // Dentro de tope en unidades UTF-16 (lo medido en el emulador), fuera en bytes: si producción
      // contara bytes (`size()` sin medir allí, §7), estos son los que cambiarían de lado.
      avisos.push(k + ':utf8SobreTope');
  }
  const t = campos.tags;
  if (t && !esNulo(t)) {
    if (!('arrayValue' in t)) m.push('tags:tipo=' + tipo(t));
    else {
      const vals = t.arrayValue.values || [];
      const aportes = vals.map(aporteJoin);
      const noTexto = vals.filter(x => !('stringValue' in x)).length;
      if (noTexto) avisos.push('tags:noTexto=' + noTexto);
      const dudosos = vals.filter((x, k) => aportes[k] === undefined).map(tipo);
      if (dudosos.length)
        avisos.push('tags:sinMedir=' + [...new Set(dudosos)].join('+'));
      if (vals.length > 200) m.push('tags:cantidad=' + vals.length);
      const noUnibles = vals.filter((x, k) => aportes[k] === null).map(tipo);
      if (noUnibles.length)
        m.push('tags:noUnible=' + [...new Set(noUnibles)].join('+'));
      else {
        const largo = aportes.reduce((s, x) => s + (x || 0), 0);
        if (largo > 40000) m.push('tags:largo=' + largo);
      }
    }
  }
  return m;
}

/** El reloj de un doc sincronizado: tipo, valor (número) y en qué zona cae. */
function reloj(campos, ahoraMs) {
  const v = campos.updatedAt;
  if (!v) return {zona: 'ausente'};
  const t = numero(v);
  if (t === null) return {zona: 'tipo:' + tipo(v)};
  const tv = tipo(v) === 'integerValue' ? 'int' : 'double';
  if (!(t >= 0 && t < LIMITE_RELOJ)) {
    // NaN, ±Infinity, negativos, 1e14 o más
    const cual = Number.isNaN(t)
      ? 'NaN'
      : t === Infinity
        ? '+Inf'
        : t === -Infinity
          ? '-Inf'
          : t < 0
            ? 'negativo'
            : '>=1e14';
    return {zona: 'noSano:' + cual, valor: String(t), tipoNum: tv};
  }
  const r = {
    zona: t + 1 >= LIMITE_RELOJ ? 'borde946' : 'sano',
    valor: String(t),
    tipoNum: tv,
  };
  const adelanto = t - ahoraMs;
  if (adelanto > 0)
    r.futuro = TRAMOS_FUTURO.filter(([, ms]) => adelanto > ms)
      .map(([n]) => n)
      .pop();
  return r;
}

/** Clasifica un doc por su ruta y sus campos. Devuelve lo que se cuenta; nada de contenido. */
function clasificar(rel, campos, ahoraMs) {
  const seg = rel.split('/'); // ['users', uid, ...]
  const resto = seg.slice(2);
  if (resto.length === 0)
    return {cat: 'raizUsuario', campos: Object.keys(campos).length};
  if (resto.length > 2)
    return {cat: 'anidado', coleccion: resto[0], profundidad: resto.length / 2};
  const [col, id] = resto;
  if (SINCRONIZADAS.includes(col)) {
    const avisos = [];
    const topes = motivosEntidad(campos, avisos);
    return {
      cat: 'sincronizada',
      coleccion: col,
      reloj: reloj(campos, ahoraMs),
      topes,
      avisos,
    };
  }
  if (col === 'memoryStats') {
    const m = [];
    if (id !== 'summary') m.push('id≠summary');
    const n = Object.keys(campos).length;
    if (n > 32) m.push('campos=' + n);
    return {cat: 'memoryStats', topes: m};
  }
  if (col === 'conflicts') {
    const m = [];
    const avisos = [];
    const n = Object.keys(campos).length;
    if (n > 32) m.push('campos=' + n);
    for (const k of ['localVersion', 'remoteVersion', 'resolvedValue']) {
      const v = campos[k];
      if (!v || esNulo(v)) continue;
      if (!('mapValue' in v)) m.push(k + ':tipo=' + tipo(v));
      else
        for (const x of motivosEntidad(v.mapValue.fields || {}, avisos))
          m.push(k + '.' + x);
    }
    return {cat: 'conflicts', topes: m, avisos};
  }
  if (col === 'bookmarks') return {cat: 'bookmarks'};
  return {cat: 'coleccionDesconocida', coleccion: col};
}

// ─── Las consultas ─────────────────────────────────────────────────────────────

/** El id mínimo de una colección: el mismo que usa `recursiveDelete` del Admin SDK para acotar el rango. */
const ID_MINIMO = '__id-9223372036854775808__';

/** La consulta sin tipo acotada a `users` (la forma de `recursiveDelete` del Admin SDK). */
function consultaUsers(raiz, pagina, despuesDe) {
  const q = {
    from: [{allDescendants: true}],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: {fieldPath: '__name__'},
              op: 'GREATER_THAN_OR_EQUAL',
              value: {referenceValue: raiz + '/users/' + ID_MINIMO},
            },
          },
          {
            fieldFilter: {
              field: {fieldPath: '__name__'},
              op: 'LESS_THAN',
              value: {referenceValue: raiz + '/users\u0000/' + ID_MINIMO},
            },
          },
        ],
      },
    },
    orderBy: [{field: {fieldPath: '__name__'}, direction: 'ASCENDING'}],
  };
  if (pagina) q.limit = pagina;
  if (despuesDe)
    q.startAt = {values: [{referenceValue: despuesDe}], before: false};
  return q;
}

async function conteo(red) {
  const j = await red.pedir(red.url('runAggregationQuery'), {
    structuredAggregationQuery: {
      structuredQuery: consultaUsers(red.raiz),
      aggregations: [{alias: 'n', count: {}}],
    },
  });
  const fila = j.find(x => x.result);
  const n = Number(fila.result.aggregateFields.n.integerValue);
  return {docs: n, lecturasDelConteo: Math.max(1, Math.ceil(n / 1000))};
}

function nuevoResultado() {
  return {
    completo: false,
    error: null, // el mensaje (sin cuerpo) si se cortó por un error
    desde: null, // --desde: la ruta tras la que empezó
    ultimo: null, // la ruta del último doc leído: para seguir con --desde
    lecturas: 0,
    docs: 0,
    coleccionesRaiz: [],
    porCategoria: {},
    porColeccion: {},
    relojes: {},
    futuro: {},
    usuarios: 0,
    afectados: {}, // etiqueta → {docs, usuarios (Set; al salir, número), updateTimeMax}
    hallazgos: [], // {ruta, cat, ...números y metadatos}: SOLO al archivo
  };
}

const sumar = (o, k) => (o[k] = (o[k] || 0) + 1);

/** Un motivo sin sus números: «note:largo=200001» → «note:largo». */
const sinNumero = m => m.replace(/=\d+$/, '');

/** Suma un doc a la etiqueta: cuántos docs, cuántos uid distintos y el `updateTime` más reciente. */
function afectar(res, etiqueta, uid, updateTime) {
  const a = (res.afectados[etiqueta] ||= {
    docs: 0,
    usuarios: new Set(),
    updateTimeMax: null,
  });
  a.docs += 1;
  a.usuarios.add(uid);
  if (updateTime && (!a.updateTimeMax || updateTime > a.updateTimeMax))
    a.updateTimeMax = updateTime;
}

/** Las etiquetas de un doc clasificado: lo que se cuenta sin rutas (lo que contesta R9-946, 947 y 952). */
function etiquetas(c) {
  const e = [];
  const col = c.coleccion || c.cat;
  if (c.cat === 'sincronizada') {
    if (c.reloj.zona !== 'sano') e.push('reloj:' + c.reloj.zona);
    if (c.reloj.futuro) e.push('futuro:' + c.reloj.futuro);
  }
  for (const m of c.topes || []) e.push('tope:' + col + '/' + sinNumero(m));
  for (const m of c.avisos || []) e.push('aviso:' + col + '/' + sinNumero(m));
  if (c.cat === 'raizUsuario') e.push('raizUsuario');
  if (c.cat === 'anidado') e.push('anidado:' + c.coleccion);
  if (c.cat === 'bookmarks') e.push('bookmarks');
  if (c.cat === 'coleccionDesconocida') e.push('desconocida:' + c.coleccion);
  return e;
}

async function barrido(red, a, res) {
  // Los nombres de las colecciones raíz (1 lectura por página): solo nombres, no se lee ninguna.
  // Paginado (revisor de la 239): con más de 100 colecciones raíz la lista salía corta sin aviso.
  const nombres = [];
  let token;
  do {
    if (a.maxLecturas - res.lecturas < 1) throw new Corte();
    res.lecturas += 1;
    const lc = await red.pedir(
      red.url('listCollectionIds'),
      token ? {pageSize: 100, pageToken: token} : {pageSize: 100},
    );
    nombres.push(...(lc.collectionIds || []));
    token = lc.nextPageToken;
  } while (token);
  res.coleccionesRaiz = nombres.sort();

  const prefijo = red.raiz + '/';
  const uids = new Set();
  res.desde = a.desde || null;
  let despues = a.desde ? prefijo + a.desde : null;
  try {
    for (;;) {
      const quedan = a.maxLecturas - res.lecturas;
      if (quedan < 1) throw new Corte();
      const lim = Math.min(a.pagina, quedan);
      const filas = await red.pedir(red.url('runQuery'), {
        structuredQuery: consultaUsers(red.raiz, lim, despues),
      });
      const docs = filas.filter(f => f.document);
      res.lecturas += Math.max(1, docs.length);
      for (const f of filas) {
        if (!f.document) continue;
        const d = f.document;
        if (!d.name.startsWith(prefijo + 'users/')) {
          throw new Error(
            'la consulta devolvió un doc fuera de users/: se corta sin leer más',
          );
        }
        const rel = d.name.slice(prefijo.length);
        const uid = rel.split('/')[1];
        const c = clasificar(rel, d.fields || {}, Date.parse(f.readTime));
        res.docs += 1;
        uids.add(uid);
        sumar(res.porCategoria, c.cat);
        if (c.coleccion) sumar(res.porColeccion, c.coleccion);
        if (c.cat === 'sincronizada') {
          sumar(res.relojes, c.reloj.zona);
          if (c.reloj.futuro) sumar(res.futuro, c.reloj.futuro);
        }
        const et = etiquetas(c);
        for (const x of et) afectar(res, x, uid, d.updateTime);
        if (et.length) {
          const h = {
            ruta: rel,
            cat: c.cat,
            createTime: d.createTime,
            updateTime: d.updateTime,
          };
          if (c.reloj) h.reloj = c.reloj;
          if (c.topes) h.topes = c.topes;
          if (c.avisos) h.avisos = c.avisos;
          if (c.campos !== undefined) h.campos = c.campos;
          if (c.coleccion) h.coleccion = c.coleccion;
          if (c.profundidad) h.profundidad = c.profundidad;
          res.hallazgos.push(h);
        }
        despues = d.name;
        res.ultimo = rel;
      }
      if (docs.length < lim) break; // la última página
    }
    res.completo = true;
  } finally {
    res.usuarios = uids.size;
  }
}

// ─── Principal ─────────────────────────────────────────────────────────────────

function estado(res) {
  if (res.completo) return 'COMPLETO';
  if (res.error) return 'INCOMPLETO (error: ' + res.error + ')';
  return 'INCOMPLETO (tope de lecturas)';
}

function resumen(res, afectados) {
  const l = [];
  l.push(
    estado(res) +
      ` — lecturas ${res.lecturas}, docs ${res.docs}, usuarios ${res.usuarios}` +
      (res.desde ? ' (desde una ruta: sumar con la corrida anterior)' : ''),
  );
  if (!res.completo && res.ultimo)
    l.push('para seguir: --desde <el campo `ultimo` del archivo de --salida>');
  l.push('colecciones raíz: ' + (res.coleccionesRaiz.join(', ') || '—'));
  l.push('por categoría: ' + JSON.stringify(res.porCategoria));
  l.push('por colección: ' + JSON.stringify(res.porColeccion));
  l.push('relojes (sincronizadas): ' + JSON.stringify(res.relojes));
  l.push('reloj futuro (tramo mayor): ' + JSON.stringify(res.futuro));
  l.push('afectados (docs, usuarios, updateTime más reciente):');
  for (const [k, v] of Object.entries(afectados).sort())
    l.push(
      `  ${k}: ${v.docs} docs, ${v.usuarios} usuarios, ${v.updateTimeMax}`,
    );
  l.push(
    'hallazgos con ruta: ' +
      res.hallazgos.length +
      (res.hallazgos.length ? ' (solo en el archivo de --salida)' : ''),
  );
  return l.join('\n');
}

/**
 * El barrido entero: pase lo que pase (tope, error de la red a mitad), escribe lo leído en el archivo
 * de `--salida`, con `ultimo` para seguir con `--desde`: las lecturas ya gastadas no se pierden.
 * Devuelve el código de salida.
 */
async function correrBarrido(
  red,
  a,
  escribir = process.stderr,
  salidaStd = process.stdout,
) {
  const res = nuevoResultado();
  let codigo = 0;
  try {
    await barrido(red, a, res);
  } catch (e) {
    if (e instanceof Corte) codigo = 3;
    else {
      codigo = 1;
      res.error =
        e && typeof e.message === 'string'
          ? e.message.slice(0, 400)
          : 'desconocido';
    }
  }
  const afectados = Object.fromEntries(
    Object.entries(res.afectados).map(([k, v]) => [
      k,
      {...v, usuarios: v.usuarios.size},
    ]),
  );
  const salida = {
    fase: 'barrido',
    proyecto: a.proyecto,
    maxLecturas: a.maxLecturas,
    ...res,
    afectados,
  };
  fs.mkdirSync(a.salida, {recursive: true});
  fs.writeFileSync(
    path.join(a.salida, 'auditoria-' + a.proyecto + '.json'),
    JSON.stringify(salida, null, 1) + '\n',
  );
  escribir.write(resumen(res, afectados) + '\n');
  // Sin las rutas: van solo al archivo (H4). `ultimo` también es una ruta.
  const {hallazgos, ultimo, desde, ...cuentas} = salida;
  salidaStd.write(
    JSON.stringify({
      ...cuentas,
      hallazgosConRuta: hallazgos.length,
      hayUltimo: !!ultimo,
      conDesde: !!desde,
    }) + '\n',
  );
  return codigo;
}

async function main() {
  let a;
  try {
    a = leerArgs(process.argv.slice(2));
  } catch (e) {
    if (e instanceof Uso) {
      process.stderr.write('uso: ' + e.message + '\n');
      return 2;
    }
    throw e;
  }
  const red = crearPedir(a, await autorizacion(a));
  if (a.fase === 'conteo') {
    const c = await conteo(red);
    process.stdout.write(
      JSON.stringify({fase: 'conteo', proyecto: a.proyecto, ...c}) + '\n',
    );
    return 0;
  }
  return correrBarrido(red, a);
}

if (require.main === module) {
  // `process.exitCode` y no `process.exit()`: en Windows, Node 24 se cae al salir con `exit()` después
  // de un `fetch` (0xC0000409, medido en la sesión 239, con el resultado ya impreso).
  main().then(
    c => {
      process.exitCode = c;
    },
    e => {
      // Solo el mensaje propio; nunca un volcado del objeto (podría llevar un cuerpo).
      process.stderr.write(
        'error: ' +
          (e && typeof e.message === 'string'
            ? e.message.slice(0, 400)
            : 'desconocido') +
          '\n',
      );
      process.exitCode = 1;
    },
  );
}

module.exports = {
  leerArgs,
  crearPedir,
  clasificar,
  motivosEntidad,
  aporteJoin,
  dobleJava,
  reloj,
  consultaUsers,
  correrBarrido,
  LIMITE_RELOJ,
};
