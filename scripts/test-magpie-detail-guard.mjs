// 服务商详情「未选择模型」关闭提醒的纯逻辑测试（261231-njdbzx）。
// 只测纯函数：不启动服务、不访问网络、不读写 ~/.dsh。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DETAIL_MODELS_TAB,
  detailModelCatalog,
  detailModelCloseNotice,
  detailModelMissing,
  detailSelectedModels,
} from '../src/client/magpieDetailGuard.ts';

const provider = (over = {}) => ({ id: 'acme', displayName: 'Acme AI', allModels: [{ id: 'm1', name: 'Model 1' }, { id: 'm2', name: 'Model 2' }], accounts: [], selectedModels: ['m1'], ...over });

test('引导页签固定为模型页，未选模型判定只看 selectedModels', () => {
  assert.equal(DETAIL_MODELS_TAB, 'models');
  assert.equal(detailModelMissing(provider({ selectedModels: [] })), true);
  assert.equal(detailModelMissing(provider({ selectedModels: undefined })), true);
  assert.equal(detailModelMissing(provider({ selectedModels: null })), true);
  assert.equal(detailModelMissing(provider({ selectedModels: 'm1' })), true, '非数组按未选处理');
  assert.equal(detailModelMissing(provider({ selectedModels: [''] })), true, '空字符串不算已选');
  assert.equal(detailModelMissing(provider({ selectedModels: ['m1'] })), false);
  assert.equal(detailModelMissing(provider({ selectedModels: ['m1', 'm2'] })), false);
  assert.equal(detailModelMissing(provider({ selectedModels: ['stale-id'] })), false, '仅含已不在目录里的旧 id 仍算已选，与后端保存结果一致');
});

test('provider 不存在 / 非对象时不提醒，渲染返回 null 的边界不报错', () => {
  assert.equal(detailModelMissing(null), false);
  assert.equal(detailModelMissing(undefined), false);
  assert.equal(detailModelCloseNotice(null), null);
  assert.equal(detailModelCloseNotice(undefined), null);
  assert.equal(detailModelCloseNotice({}).title, '已关闭：这个服务商 还没有选择模型', 'provider 存在但缺 selectedModels → 未选，缺省名回退「这个服务商」');
  assert.equal(detailSelectedModels(null).length, 0);
  assert.equal(detailModelCatalog(null).length, 0);
});

test('已选模型 / 仅含失效 id 时返回 null，不提醒', () => {
  assert.equal(detailModelCloseNotice(provider()), null);
  assert.equal(detailModelCloseNotice(provider({ selectedModels: ['m1', 'm2'] })), null);
  assert.equal(detailModelCloseNotice(provider({ selectedModels: ['stale-id'] })), null);
});

test('模型目录优先 allModels；为空时退回账号声明的 models 并去重，不改入参', () => {
  const all = provider();
  assert.deepEqual(detailModelCatalog(all).map((m) => m.id), ['m1', 'm2']);
  const fallback = provider({ allModels: [], accounts: [{ key: 'a', models: [{ id: 'x', name: 'X' }, { id: 'y' }] }, { key: 'b', models: [{ id: 'x', name: 'X2' }, { id: 'z', name: 'Z' }] }] });
  const before = JSON.stringify(fallback);
  assert.deepEqual(detailModelCatalog(fallback), [{ id: 'x', name: 'X' }, { id: 'y', name: 'y' }, { id: 'z', name: 'Z' }]);
  assert.equal(JSON.stringify(fallback), before, '不修改入参');
  assert.deepEqual(detailModelCatalog({ id: 'empty', allModels: [], accounts: [] }), []);
  assert.deepEqual(detailModelCatalog({ id: 'bad', allModels: [], accounts: [{ models: [null, { id: '' }, { id: 'ok', name: 'OK' }] }] }), [{ id: 'ok', name: 'OK' }]);
});

test('关闭提醒文案：有模型未选 → 提醒去模型页勾选；空目录 → 文案区分并提示重新获取模型', () => {
  const normal = detailModelCloseNotice(provider({ selectedModels: [] }));
  assert.equal(normal.tone, 'warning');
  assert.equal(normal.title, '已关闭：Acme AI 还没有选择模型');
  assert.ok(normal.text.includes('还没有启用任何模型'));
  assert.ok(normal.text.includes('DSH 模型菜单'));
  assert.ok(normal.text.includes('勾选至少一个模型'));
  assert.equal(normal.actionLabel, '去选择模型');
  assert.equal(normal.catalogEmpty, false);
  const empty = detailModelCloseNotice({ id: 'none', name: 'NoModel', allModels: [], accounts: [], selectedModels: [] });
  assert.equal(empty.title, '已关闭：NoModel 还没有选择模型');
  assert.ok(empty.text.includes('没有可用的模型目录'));
  assert.ok(empty.text.includes('DSH 模型菜单'));
  assert.ok(empty.text.includes('重新获取模型'));
  assert.equal(empty.actionLabel, '去选择模型');
  assert.equal(empty.catalogEmpty, true);
  assert.notEqual(empty.text, normal.text);
  assert.equal(detailModelCloseNotice(provider({ selectedModels: [], allModels: [] }), []).catalogEmpty, true);
  assert.equal(detailModelCloseNotice(provider({ selectedModels: [] }), [{ id: 'm1' }]).catalogEmpty, false);
  assert.equal(detailModelCloseNotice({ id: 'only-id', selectedModels: [] }).title, '已关闭：only-id 还没有选择模型', '无 displayName/name 时回退 id');
});
