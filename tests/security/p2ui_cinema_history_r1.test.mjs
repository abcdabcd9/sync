import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

async function openHarness(t) {
  const temp = await mkdtemp(join(tmpdir(), 'sync-r1-history-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const existing = await readFile('tests/security/p15_finalClosure.test.mjs', 'utf8');
  const runtime = existing.match(/const RUNTIME_SRC = String\.raw`([\s\S]*?)`;\n/)[1];
  // R2-01：读盘失败注入。`failReads` 为 true 时 getItem 返回 rejected Promise，
  // 用于复现「所有读取者卸载 → 读盘 Promise 拒绝 → 磁盘恢复后重新挂载」场景。
  const storage = `
export const disk = new Map(), reads = [], writes = [];
export const control = { failReads: false };
export default {
  getItem(key) {
    const snapshot = disk.get(key) ?? null;
    return new Promise((resolve, reject) => reads.push(() => {
      if (control.failReads) reject(new Error('simulated read failure'));
      else resolve(snapshot);
    }));
  },
  setItem(key, value) {
    return new Promise(resolve => writes.push(() => { disk.set(key, value); resolve(); }));
  }
};
`;
  async function copy(file, imports) {
    const source = await readFile(file, 'utf8');
    const target = join(temp, file.replace(/\.tsx?$/, '.js'));
    let code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: file,
    }).outputText;
    for (const [from, to] of imports) code = code.replace(`from '${from}'`, `from '${to}'`);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, code);
  }
  await Promise.all([
    writeFile(join(temp, 'package.json'), '{"type":"module"}'),
    writeFile(join(temp, 'react.mjs'), runtime),
    writeFile(join(temp, 'storage.mjs'), storage),
    copy('src/hooks/browser/useWatchHistory.ts', [
      ['react', '../../../react.mjs'], ['@react-native-async-storage/async-storage', '../../../storage.mjs'],
      ['./watchHistoryLogic', './watchHistoryLogic.js'],
    ]),
    copy('src/hooks/browser/watchHistoryLogic.ts', [['../../constants/browser/index', '../../constants/browser/index.js']]),
    copy('src/constants/browser/index.ts', []),
  ]);
  const load = (file) => import(pathToFileURL(join(temp, file)).href);
  const hook = 'src/hooks/browser/useWatchHistory.js';
  return {
    ...await load('react.mjs'),
    ...await load('storage.mjs'),
    ...await load('src/hooks/browser/watchHistoryLogic.js'),
    ...await load(hook),
    restart: () => import(pathToFileURL(join(temp, hook)).href + '?restart'),
  };
}

// R2-01：读盘失败后重新挂载必须能重新发起磁盘读取。
// 复现路径（GPT 独立复现）：
//   1. 首个历史 Hook 发起磁盘读取（hydrationRead 被写入共享 store）
//   2. 所有相关读取实例在读取完成前卸载（cancelled=true，无人 settle）
//   3. 磁盘读取 Promise 拒绝（failReads=true）
//   4. 磁盘恢复正常后重新挂载同 owner 的历史 Hook
//   5. R1 复用已失败的 hydrationRead → 历史记录无法恢复
test('R2-01 a failed hydration read must not be reused by a later reader', async (t) => {
  const h = await openHarness(t);
  const key = h.buildWatchHistoryKey('reader');
  const saved = h.buildWatchRecord(episode('700595', 300));
  h.disk.set(key, JSON.stringify([saved]));

  // 1+2：首个读取者发起读盘后立即卸载，读盘 Promise 尚未 settle
  h.control.failReads = true;
  const first = h.createRoot(() => h.useWatchHistory('reader', 1, { reportLoadStatus: true }));
  assert.equal(h.reads.length, 1, 'first reader issues one disk read');
  first.unmount();

  // 3：磁盘读取 Promise 拒绝（此时已无存活读取者）
  h.reads.shift()();
  await setImmediate();
  await setImmediate();

  // 4：磁盘恢复正常后重新挂载同 owner 的读取者
  h.control.failReads = false;
  const second = h.createRoot(() => h.useWatchHistory('reader', 1, { reportLoadStatus: true }));
  assert.equal(h.reads.length, 1, 'a later reader must issue a fresh disk read after the failed one');
  h.reads.shift()();
  await setImmediate();
  await setImmediate();

  // 5：必须恢复磁盘中的历史记录，而不是停留在失败态
  assert.equal(second.result.loadStatus, 'ready', 'recovered reader must reach ready');
  assert.deepEqual(
    second.result.watchList.map(({ title }) => title),
    [saved.title],
    'recovered reader must restore the persisted history',
  );
  second.unmount();
});

function episode(number, seconds) {
  return {
    title: `第 ${number} 集`,
    pageUrl: `https://example.org/play/392563-36-${number}.html`,
    mediaUrl: `https://example.org/vod/392563-36-${number}/index.m3u8`,
    positionMillis: seconds * 1000,
    durationMillis: 2700000,
  };
}

test('mounted home, browser, player and history share hydration and preserve queued clears and correct resume', async (t) => {
  const h = await openHarness(t);
  const initial = h.buildWatchRecord(episode('700595', 300));
  const key = h.buildWatchHistoryKey('reader');
  h.disk.set(key, JSON.stringify([initial]));
  const home = h.createRoot(() => h.useWatchHistory('reader', 1, { reportLoadStatus: true }));
  const browser = h.createRoot(() => h.useWatchHistory('reader', 1));
  const player = h.createRoot(() => h.useWatchHistory('reader', 1));
  const history = h.createRoot(() => h.useWatchHistory('reader', 1));
  const screens = [home, browser, player, history];
  assert.equal(home.result.loadStatus, 'loading');
  player.result.saveWatchRecord(episode('700596', 420));
  const readCount = h.reads.length;
  h.reads.shift()();
  await setImmediate();
  assert.equal(home.result.loadStatus, 'ready');
  assert.equal(home.result.watchList.length, 2, 'new progress must coexist with the previously saved episode');
  assert.equal(h.writes.length, 1, 'hydration replay has an in-flight write');

  history.result.deleteWatchRecord(initial.id);
  history.result.clearWatchHistory();
  player.result.saveWatchRecord(episode('700597', 560));

  // Any additional already-issued disk reads contain the snapshot before the clear.
  for (const complete of h.reads.splice(0)) complete();
  await setImmediate();
  for (const screen of screens) {
    assert.deepEqual(screen.result.watchList.map((item) => item.title), ['第 700597 集']);
  }
  assert.equal(readCount, 1, 'mounting readers issue one shared disk read');
  h.writes.shift()();
  await setImmediate();
  assert.equal(h.writes.length, 1, 'only latest snapshot remains queued after the in-flight write');
  h.writes.shift()();
  await setImmediate();
  assert.deepEqual(JSON.parse(h.disk.get(key)).map((item) => item.title), ['第 700597 集']);
  screens.forEach((screen) => screen.unmount());

  const { useWatchHistory } = await h.restart();
  const restored = h.createRoot(() => useWatchHistory('reader', 2));
  h.reads.shift()();
  await setImmediate();
  assert.equal(restored.result.watchList.length, 1);
  const item = restored.result.watchList[0];
  assert.equal(h.resolveResumeSeconds(item), 560);
  assert.match(h.resolveHistoryNavigationTarget({ record: item }), /700597\.html$/);
  restored.unmount();
});

test('the first reader can unmount while another reader settles hydration, with no cross-owner data', async (t) => {
  const h = await openHarness(t);
  const a = h.buildWatchRecord(episode('700595', 300));
  const b = h.buildWatchRecord(episode('700596', 500));
  h.disk.set(h.buildWatchHistoryKey('A'), JSON.stringify([a]));
  h.disk.set(h.buildWatchHistoryKey('B'), JSON.stringify([b]));
  const first = h.createRoot(() => h.useWatchHistory('A', 1));
  const home = h.createRoot(() => h.useWatchHistory('A', 1, { reportLoadStatus: true }));
  const other = h.createRoot(() => h.useWatchHistory('B', 2, { reportLoadStatus: true }));
  assert.equal(h.reads.length, 2, 'one disk read for each owner');
  first.unmount();
  h.reads.pop()();
  await setImmediate();
  assert.equal(other.result.loadStatus, 'ready');
  assert.deepEqual(other.result.watchList.map(({ title }) => title), [b.title]);
  assert.equal(home.result.loadStatus, 'loading');
  h.reads.shift()();
  await setImmediate();
  assert.equal(home.result.loadStatus, 'ready');
  assert.deepEqual(home.result.watchList.map(({ title }) => title), [a.title]);
  assert.equal(h.writes.length, 0);
  home.unmount();
  other.unmount();
});
