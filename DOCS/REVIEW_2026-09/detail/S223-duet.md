# Sesión 223 — paquete de Claude Duet: la prueba intermitente, `R9-1` y `R9-554` (iconos)

2026-12-10/11. Sin agentes; Opus 5.5 `medium`, Fable de asesor una vez (antes del paquete). Autor: Claude Duet (Opus
5.5), sobre el bundle anonimizado de `c4525dfe` (`_scratch/S223-bundle.sh.txt`). Paquete y respuesta:
`_scratch/S223-duet/` (sin versionar). Rama `fix/s223-duet`: `226c851e`, `a3f79ee9` (autor reescrito a Claude, como
en la 222).

## 1. La prueba intermitente `s221-r9-884` (`226c851e`, solo prueba)

- Duet la vio roja de forma determinista en la base: +50 ms (o 50 ms de espera real) entre la copia y el toque hace
  caer solo `(a) +5 ms`, 3 de 3.
- Arreglo: `pinClock(t0)` en `copyBetweenUpsertAndRead` (`jest.spyOn(Date, 'now')`): lee `t0 + 1` hasta que corre
  el upsert del toque (lo detecta `mockRunHooked`); después avanza con el reloj real desde `t0 + 2`. Los dos casos
  «guarda» siguen con el reloj real. Sin cambios en los `expect` ni en producción. Restaurado en `afterEach`.
- Acá: `revert-pieza 6c37e3e8` da los mismos cuatro rojos que la base (`_scratch/S223-r884-base.out.txt` y
  `S223-r884-despues.out.txt`); la prueba sola 5 de 5 verde.

## 2. `R9-1`: `npm audit fix` a secas (sin commit)

- Sale con código 1 sin mensaje (npm 10.9.9 allá, 10.9.2 acá; dry-run): ERESOLVE, `jest-expo` 57.0.6 pide el peer
  `@react-native/jest-preset` ^0.86.3 y el árbol tiene 0.86.2. El lock no cambia. Sin `--force` ni
  `--legacy-peer-deps`.
- Total 100 → 102 con el mismo lock (cambia la cadena `via`, no el árbol). `--omit=dev`: 64 (3 critical, 34 high,
  27 moderate), igual acá. La familia jest cuenta en `--omit=dev` porque el lock la marca `devOptional`.
- ¿Entra al bundle? Por el `.map` de `npx expo export --platform android --source-maps` (2649 fuentes): 12 de 64
  entran; **solo `decode-uri-component` entra con aviso propio** (high, DoS con `%` mal formado), vía
  `query-string` ← `expo-router`. Arreglarlo pide `expo-router` 58 (mayor).

| paquete                            | severidad | ¿prod (--omit=dev)? | ¿entra al bundle?     | por qué                                                                                                                                |
| ---------------------------------- | --------- | ------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| @expo/cli                          | high      | sí                  | **sí** (1 archivo)    | entra su código, pero el aviso viene de @expo/metro, @react-native/dev-middleware, ws, zod, que no entra                               |
| @expo/fingerprint                  | moderate  | sí                  | no                    | hereda de minimatch; no entra                                                                                                          |
| @expo/metro                        | high      | sí                  | no                    | hereda de metro, metro-config, metro-transform-worker; no entra                                                                        |
| @expo/metro-config                 | high      | sí                  | no                    | hereda de @expo/metro; no entra                                                                                                        |
| @expo/ws-tunnel                    | high      | sí                  | no                    | hereda de ws; no entra                                                                                                                 |
| @firebase/firestore                | high      | sí                  | no                    | hereda de @grpc/grpc-js; no entra                                                                                                      |
| @firebase/firestore-compat         | high      | sí                  | no                    | hereda de @firebase/firestore; no entra                                                                                                |
| @grpc/grpc-js                      | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| @jest/core                         | moderate  | sí                  | no                    | hereda de @jest/reporters, @jest/transform, jest-config, jest-resolve-dependencies, jest-runner, jest-runtime, jest-snapshot; no entra |
| @jest/expect                       | moderate  | sí                  | no                    | hereda de jest-snapshot; no entra                                                                                                      |
| @jest/globals                      | moderate  | sí                  | no                    | hereda de @jest/expect; no entra                                                                                                       |
| @jest/reporters                    | moderate  | sí                  | no                    | hereda de @jest/transform, glob; no entra                                                                                              |
| @jest/transform                    | moderate  | sí                  | no                    | hereda de babel-plugin-istanbul; no entra                                                                                              |
| @react-native-firebase/app         | high      | sí                  | **sí** (28 archivos)  | entra su código, pero el aviso viene de firebase, que no entra                                                                         |
| @react-native-firebase/auth        | high      | sí                  | **sí** (35 archivos)  | entra; la cadena acaba en firebase (SDK web), que no entra                                                                             |
| @react-native-firebase/crashlytics | high      | sí                  | **sí** (4 archivos)   | entra; la cadena acaba en firebase (SDK web), que no entra                                                                             |
| @react-native-firebase/firestore   | high      | sí                  | **sí** (39 archivos)  | entra; la cadena acaba en firebase (SDK web), que no entra                                                                             |
| @react-native/community-cli-plugin | high      | sí                  | no                    | hereda de @react-native/dev-middleware, @react-native/metro-config, metro, metro-config; no entra                                      |
| @react-native/dev-middleware       | high      | sí                  | no                    | hereda de ws; no entra                                                                                                                 |
| @react-native/jest-preset          | moderate  | sí                  | no                    | hereda de babel-jest; no entra                                                                                                         |
| @react-native/metro-config         | high      | sí                  | no                    | hereda de metro-config; no entra                                                                                                       |
| @react-native/virtualized-lists    | high      | sí                  | **sí** (15 archivos)  | entra; hereda de react-native, cuyo aviso viene de ws y herramientas de dev que no entran                                              |
| @testing-library/react-native      | moderate  | sí                  | no                    | hereda de jest; no entra                                                                                                               |
| @xmldom/xmldom                     | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| babel-jest                         | moderate  | sí                  | no                    | hereda de @jest/transform, babel-plugin-istanbul; no entra                                                                             |
| babel-plugin-istanbul              | moderate  | sí                  | no                    | hereda de test-exclude; no entra                                                                                                       |
| brace-expansion                    | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| compression                        | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| create-jest                        | moderate  | sí                  | no                    | hereda de jest-config; no entra                                                                                                        |
| cross-spawn                        | critical  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| css-select                         | moderate  | sí                  | no                    | hereda de css-what; no entra                                                                                                           |
| css-what                           | moderate  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| decode-uri-component               | high      | sí                  | **sí** (1 archivo)    | aviso propio (DoS con %-codificación mal formada); su index.js entra vía query-string ← expo-router                                    |
| expo                               | high      | sí                  | **sí** (46 archivos)  | entra su código, pero el aviso viene de @expo/fingerprint, @expo/metro, que no entra                                                   |
| expo-router                        | high      | sí                  | **sí** (379 archivos) | entra; hereda de query-string → decode-uri-component, que sí entra                                                                     |
| firebase                           | high      | sí                  | no                    | hereda de @firebase/firestore, @firebase/firestore-compat; no entra                                                                    |
| glob                               | moderate  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| jest                               | moderate  | sí                  | no                    | hereda de @jest/core, jest-cli; no entra                                                                                               |
| jest-circus                        | moderate  | sí                  | no                    | hereda de @jest/expect, jest-runtime, jest-snapshot; no entra                                                                          |
| jest-cli                           | moderate  | sí                  | no                    | hereda de @jest/core, create-jest, jest-config; no entra                                                                               |
| jest-config                        | moderate  | sí                  | no                    | hereda de babel-jest, glob, jest-circus, jest-runner; no entra                                                                         |
| jest-resolve-dependencies          | moderate  | sí                  | no                    | hereda de jest-snapshot; no entra                                                                                                      |
| jest-runner                        | moderate  | sí                  | no                    | hereda de @jest/transform, jest-runtime; no entra                                                                                      |
| jest-runtime                       | moderate  | sí                  | no                    | hereda de @jest/globals, @jest/transform, glob, jest-snapshot; no entra                                                                |
| jest-snapshot                      | moderate  | sí                  | no                    | hereda de @jest/transform; no entra                                                                                                    |
| js-yaml                            | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| metro                              | high      | sí                  | no                    | hereda de metro-config, metro-transform-worker, ws; no entra                                                                           |
| metro-config                       | high      | sí                  | no                    | hereda de metro; no entra                                                                                                              |
| metro-transform-worker             | high      | sí                  | no                    | hereda de metro; no entra                                                                                                              |
| minimatch                          | moderate  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| node-forge                         | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| protobufjs                         | moderate  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| query-string                       | high      | sí                  | **sí** (1 archivo)    | entra; hereda de decode-uri-component, que sí entra                                                                                    |
| re2js                              | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| react-devtools-core                | high      | sí                  | no                    | hereda de ws; no entra                                                                                                                 |
| react-native                       | high      | sí                  | **sí** (448 archivos) | entra; el aviso viene de ws, react-devtools-core, cli-plugin y jest-preset, que no entran                                              |
| react-native-svg                   | moderate  | sí                  | **sí** (111 archivos) | entra su código, pero el aviso viene de css-select, que no entra                                                                       |
| shell-quote                        | critical  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| source-map-js                      | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| terser                             | moderate  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| test-exclude                       | moderate  | sí                  | no                    | hereda de glob; no entra                                                                                                               |
| websocket-driver                   | critical  | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| ws                                 | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |
| zod                                | high      | sí                  | no                    | aviso propio; su código no aparece en el .map                                                                                          |

Solo en dev, 38 más (lista en `_scratch/S223-duet/respuesta/informe-s223.md` §3). Los `audit-*.json`, en
`respuesta/`.

## 3. `R9-554`, iconos (`a3f79ee9`)

- `src/data/iconFontLicenses.json` (a mano, misma forma que el generado; hash = 12 hex del sha256 como el generador)
  y la pantalla lo une PRIMERO a la lista generada: filas `Entypo+`, `Font Awesome 4.7.0`, `Font Awesome Free
5.15.3`, `Font Awesome Free 6.6.0`. `nameVersion` muestra solo el nombre si no hay versión (Entypo+).
- Textos: bajados por el orquestador (`_scratch/S223-duet/fuentes/`, `FUENTES.md` con URL y sha256; las descargas
  crudas en `crudo/`). Entypo+ es el set de 2015 (411 glifos en `Entypo.json`), CC BY-SA 4.0 según entypo.com
  archivado en 2020; el Entypo 2.0 de 2013 era CC BY-SA 3.0 y no es este. Hoy entypo.com no muestra texto.
- Acá: los siete textos del JSON, iguales byte a byte a `fuentes/`; `revert-pieza a3f79ee9 --solo
app/features/third-party-licenses.tsx`: caen 2 de 3 (`_scratch/S223-r554-revert.out.txt`); vecinos
  (`thirdPartyLicensesList`, `thirdPartyLicensesScreen`, `settingsThirdPartyLicensesLink`) verdes.
- `scopeNote` sin tocar (aprobada en la 194). Duet: ahora inexacta («generada a partir de sus dependencias»; las
  fuentes son copiadas a mano). A Victor (CONTINUAR §8).

## 4. Visto y no arreglado (de Duet)

- 11 `.ttf` más sin texto de licencia en el paquete: AntDesign, EvilIcons, Feather, Fontisto, Foundation, Ionicons,
  MaterialCommunityIcons, MaterialIcons, Octicons, SimpleLineIcons, Zocial (Ionicons y MaterialCommunityIcons son las
  que la app usa). Sin número: van con lo que queda de `R9-554`.
- La suite entera avisa «A worker process has failed to exit gracefully» (conocido).

## 5. Conducta del autor

- Paró en el trabajo 2 en vez de forzar; midió con el source map; avisó de `scopeNote` sin tocarla. El `.tar` no se
  pudo adjuntar: los textos fueron sueltos, tras empezar (Duet hizo el 3 con ellos y comprobó los sha256).
