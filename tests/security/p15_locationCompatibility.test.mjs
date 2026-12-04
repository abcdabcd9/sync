import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/utils/legacyLocation.js', import.meta.url), 'utf8');

function loadHelper(reverseGeocodeAsync) {
  const code = source.replace("import * as Location from 'expo-location';", '')
    .replaceAll(/^export (?=(?:async )?function )/gm, '');
  return new Function('Location', `${code}\nreturn { resolveAddress, withTimeout };`)({ reverseGeocodeAsync });
}

test('location uses the same legacy coordinates and rejection fallback', async () => {
  const coords = { lat: 41.38, lng: 2.17 };
  let received;
  const helper = loadHelper(async (arg) => {
    received = arg;
    throw new TypeError('SDK 58 coordinate validation');
  });
  assert.equal(await helper.resolveAddress(coords), '');
  assert.equal(received, coords);
  assert.equal(received.latitude, undefined);
});

test('location preserves the resolver order and formatted address on a successful adapter', async () => {
  const calls = [];
  let finish;
  const native = new Promise((resolve) => { finish = resolve; });
  const helper = loadHelper((coords) => {
    calls.push(['sdk', coords]);
    return native;
  });
  const coords = { lat: 1, lng: 2 };
  const result = helper.resolveAddress(coords).then((value) => calls.push(['done', value]));
  assert.deepEqual(calls, [['sdk', coords]]);
  finish([{ name: 'A', street: 'A', district: 'B', city: 'C' }]);
  assert.deepEqual(calls, [['sdk', coords]]);
  await result;
  assert.deepEqual(calls, [['sdk', coords], ['done', 'A B C']]);
});
