// 见 261231-o3uhog。仅使用虚构市场和已加载服务快照。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceChoices } from '../src/client/magpieServices.ts';

const duo = {
  package: '@demo/duo', source: 'community', name: '双通道',
  providers: ['blue', 'green'], providerNames: ['蓝海', '绿洲'],
  summary: { zh: '文本和图片', en: 'Text and images' },
};
const labels = rows => rows.map(row => [row.providerId, row.name]);

test('同包多服务可单独查找，插件名、包名和中英文简介能找到整组', () => {
  const find = query => serviceChoices([duo], [], query);
  assert.deepEqual(labels(find(' BLue ')), [['blue', '蓝海']]);
  assert.deepEqual(labels(find('绿洲')), [['green', '绿洲']]);
  for (const query of ['', '双通', '@DEMO/DUO', '图片', 'images']) {
    assert.deepEqual(labels(find(query)), [['blue', '蓝海'], ['green', '绿洲']]);
  }
  assert.deepEqual(find('沙漠'), []);
});

test('安装后按包和 ID 对齐，保留原目录次序与可搜索别名，丢弃过期 ID，追加新服务', () => {
  const item = { ...duo, providers: ['blue', 'gone', 'green'], providerNames: ['蓝海', '旧名', '绿洲'] };
  const providers = [
    { spec: duo.package, id: 'green', name: '新绿洲' },
    { spec: duo.package, id: 'blue', displayName: '大海', name: '蓝' },
    { spec: duo.package, id: 'sun' },
    { spec: 'unrelated', id: 'green', displayName: '另一个服务' },
  ];
  const before = structuredClone({ item, providers });
  const find = query => serviceChoices([item], providers, query);
  assert.deepEqual(labels(find('')), [['blue', '大海'], ['green', '新绿洲'], ['sun', 'sun']]);
  assert.deepEqual(labels(find('蓝海')), [['blue', '大海']]);
  assert.deepEqual(find('旧名'), []);
  assert.deepEqual({ item, providers }, before);
});

test('同名同 ID 的不同来源不合并，重复项不重复，查询前后 key 稳定', () => {
  const other = { ...duo, source: 'github', installSpec: 'github:demo/duo' };
  const items = [duo, other, duo];
  const all = serviceChoices(items, [], '');
  const rows = serviceChoices(items, [], '蓝海');
  assert.equal(new Set(all.map(row => row.key)).size, 4);
  assert.deepEqual(rows.map(row => row.key), [all[0].key, all[2].key]);
  assert.equal(rows[0].item, duo);
  assert.equal(rows[1].item, other);
});

test('无元数据按插件名回退，安装后用真实服务，旧缓存的缺失名称不串位', () => {
  const bare = { package: 'sample', name: '星海', providers: [] };
  assert.deepEqual(labels(serviceChoices([bare, { package: 'plain' }], [], '')), [['', '星海'], ['', 'plain']]);
  assert.deepEqual(labels(serviceChoices([bare], [{ spec: 'sample', id: 'nova' }], '')), [['nova', 'nova']]);
  const old = { ...duo, providerNames: ['绿洲'] };
  assert.deepEqual(labels(serviceChoices([old], [], '')), [['blue', 'blue'], ['green', 'green']]);
  const partial = { ...duo, providers: [null, 'green', 'green'], providerNames: ['错位', '绿洲', '重复'] };
  assert.deepEqual(labels(serviceChoices([partial], [], '')), [['green', '绿洲']]);
  assert.deepEqual(serviceChoices([], [], ''), []);
});

test('精确命中优先于包含，简介排在名称后，同分保持传入次序', () => {
  const items = [
    { package: 'intro', summary: { en: 'A star model' } },
    { package: 'z', providers: ['star-more'] },
    { package: 'a', providers: ['other-star'] },
    { package: 'star', providers: ['cloud'] },
    { package: 'direct', providers: ['star'] },
  ];
  const packages = query => serviceChoices(items, [], query).map(row => row.item.package);
  assert.deepEqual(packages(' '), items.map(item => item.package));
  assert.deepEqual(packages('Star'), ['direct', 'star', 'z', 'a', 'intro']);
});
