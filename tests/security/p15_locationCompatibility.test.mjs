import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/utils/location.ts', import.meta.url), 'utf8');

function loadHelper(reverseGeocodeAsync) {
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'module', 'require', transpiled.outputText);
  fn(mod.exports, mod, (spec) => {
    if (spec === 'expo-location') return { reverseGeocodeAsync };
    throw new Error(`Unexpected require: ${spec}`);
  });
  return mod.exports;
}

test('location maps { lat, lng } to SDK 58 { latitude, longitude } and falls back to empty string on rejection', async () => {
  const coords = { lat: 41.38, lng: 2.17 };
  let received;
  const helper = loadHelper(async (arg) => {
    received = arg;
    throw new Error('geocode unavailable');
  });
  assert.equal(await helper.resolveAddress(coords), '');
  assert.deepEqual(received, { latitude: 41.38, longitude: 2.17 });
});

test('location preserves resolver order and deduplicated formatted address on success', async () => {
  const calls = [];
  let finish;
  const native = new Promise((resolve) => { finish = resolve; });
  const helper = loadHelper((coords) => {
    calls.push(['sdk', coords]);
    return native;
  });
  const coords = { lat: 31.23, lng: 121.47 };
  const result = helper.resolveAddress(coords).then((value) => calls.push(['done', value]));
  assert.deepEqual(calls, [['sdk', { latitude: 31.23, longitude: 121.47 }]]);
  finish([{ name: 'A', street: 'A', district: 'B', city: 'C' }]);
  assert.deepEqual(calls, [['sdk', { latitude: 31.23, longitude: 121.47 }]]);
  await result;
  assert.deepEqual(calls, [['sdk', { latitude: 31.23, longitude: 121.47 }], ['done', 'A B C']]);
});
