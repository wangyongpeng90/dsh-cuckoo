// 服务商详情「未选择模型」关闭守卫的纯逻辑测试（261230-ixnzz1）。
// 只测纯函数：不启动服务、不访问网络、不读写 ~/.dsh。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DETAIL_GUARD_TAB,
  detailModelCatalog,
  detailModelGuardCopy,
  detailModelMissing,
  detailSelectedModels,
  shouldBlockDetailClose,
} from '../src/client/magpieDetailGuard.ts';

const provider = (over = {}) => ({ id: 'acme', allModels: [{ id: 'm1', name: 'Model 1' }, { id: 'm2', name: 'Model 2' }], accounts: [], selectedModels: ['m1'], ...over });

test('引导页签固定为模型页，未选模型判定只看 selectedModels', () => {
  assert.equal(DETAIL_GUARD_TAB, 'models');
  assert.equal(detailModelMissing(provider({ selectedModels: [] })), true);
  assert.equal(detailModelMissing(provider({ selectedModels: undefined })), true);
  assert.equal(detailModelMissing(provider({ selectedModels: null })), true);
  assert.equal(detailModelMissing(provider({ selectedModels: 'm1' })), true, '非数组按未选处理');
  assert.equal(detailModelMissing(provider({ selectedModels: [''] })), true, '空字符串不算已选');
  assert.equal(detailModelMissing(provider({ selectedModels: ['m1'] })), false);
  assert.equal(detailModelMissing(provider({ selectedModels: ['m1', 'm2'] })), false);
  assert.equal(detailModelMissing(provider({ selectedModels: ['stale-id'] })), false, '仅含已不在目录里的旧 id 仍算已选，与后端保存结果一致');
});

test('provider 不存在 / 非对象时不拦截关闭，渲染返回 null 的边界不报错', () => {
  assert.equal(detailModelMissing(null), false);
  assert.equal(detailModelMissing(undefined), false);
  assert.equal(shouldBlockDetailClose(null), false);
  assert.equal(shouldBlockDetailClose(undefined), false);
  assert.equal(shouldBlockDetailClose({}), true, 'provider 存在但缺 selectedModels → 未选');
  assert.equal(detailSelectedModels(null).length, 0);
  assert.equal(detailModelCatalog(null).length, 0);
});

test('shouldBlockDetailClose 与 detailModelMissing 一致：空数组拦截、非空放行', () => {
  assert.equal(shouldBlockDetailClose(provider({ selectedModels: [] })), true);
  assert.equal(shouldBlockDetailClose(provider({ selectedModels: ['m1'] })), false);
  assert.equal(shouldBlockDetailClose({ id: 'x' }), true);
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

test('提示框文案：普通目录提示至少勾选一个模型并切到模型页；无可用模型目录时仍阻止但文案区分', () => {
  const normal = detailModelGuardCopy(provider({ selectedModels: [] }));
  assert.equal(normal.title, '还没有选择模型');
  assert.ok(normal.description.includes('至少勾选一个模型'));
  assert.ok(normal.description.includes('模型菜单'));
  assert.equal(normal.actionLabel, '去选择模型');
  assert.equal(normal.catalogEmpty, false);
  const empty = detailModelGuardCopy({ id: 'none', allModels: [], accounts: [], selectedModels: [] });
  assert.equal(empty.title, '还没有选择模型');
  assert.ok(empty.description.includes('没有可用的模型目录'));
  assert.ok(empty.description.includes('重新获取模型'));
  assert.equal(empty.actionLabel, '去选择模型');
  assert.equal(empty.catalogEmpty, true);
  assert.notEqual(empty.description, normal.description);
  assert.equal(detailModelGuardCopy(provider({ allModels: [] }), []).catalogEmpty, true);
  assert.equal(detailModelGuardCopy(provider(), [{ id: 'm1' }]).catalogEmpty, false);
});
