// 见 261231-o3uhog。模拟安装前后和保存模型后的 status 快照，不发真实请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessModels, loginMethods, matchInstallation, modelRouteNames } from '../src/client/magpieAccess.ts';

test('登录方法保留原始下标、类型与插件自带字段', () => {
  const first = { index: 0, type: 'oauth', labels: { zh: '授权' } };
  const last = { index: 4, type: 'api', keyless: true };
  const methods = [first, { type: 'other', index: 1 }, null, { type: 'api' }, last,
    ...[-1, 1.5, '6'].map(index => ({ type: 'oauth', index }))];
  assert.deepEqual(loginMethods({ methods }), [first, last]);
  assert.deepEqual(loginMethods(null), []);
});

test('目录去重，保留显式免费属性，空目录沿用详情页账号回退规则', () => {
  const free = { id: 'demo-lite', free: true };
  const accounts = [{ models: [{ id: 'a' }] }, { models: [{ id: 'a' }, { id: 'b' }] }];
  const allModels = [null, { id: '  ' }, { id: 3 }, free, { id: 'demo-lite' }, { id: 'demo-free' }];
  assert.deepEqual(accessModels({ allModels, accounts }), [free, { id: 'demo-free' }]);
  assert.deepEqual(accessModels({ allModels: [], accounts }).map(m => m.id), ['a', 'b']);
  assert.deepEqual(accessModels(undefined), []);
});

const route = (routeId, account, name) => ({ providerId: 'demo', routeId, account, name, modelCount: 1 });
const account = (key, routeId, id) => ({ key, routeId, models: [{ id }] });

test('轮询共用同一入口，根据模型所在账号关联，重复名称只显示一次', () => {
  const p = { id: 'demo', accounts: [account('a', 'shared', 'm'), account('b', 'shared', 'm')] };
  const shared = route('shared', 'a', '演示 · 轮询');
  assert.deepEqual(modelRouteNames({ routes: [shared, shared] }, p, 'm'), ['演示 · 轮询']);
  assert.deepEqual(modelRouteNames({ routes: [shared] }, p, 'other'), []);
});

test('按顺序独立路由只展示实际包含此模型的账号，过滤无效、过期或其他服务的入口', () => {
  const accounts = [account('a', 'r1', 'm'), account('b', 'r2', 'n'), account('c', 'r3', 'm')];
  const routes = [route('r1', 'a', '甲'), route('r2', 'b', '乙'), route('r3', 'c', '丙'),
    { ...route('r1', 'a', '其他'), providerId: 'other' }, route('previous', 'a', '过期'),
    { ...route('r3', 'c', '空'), modelCount: 0 }, null];
  const p = { id: 'demo', accounts };
  assert.deepEqual(modelRouteNames({ routes }, p, 'm'), ['甲', '丙']);
  assert.deepEqual(modelRouteNames({ routes }, p, 'n'), ['乙']);
  assert.deepEqual(modelRouteNames({}, p, 'n'), []);
  assert.deepEqual(modelRouteNames({ routes }, { id: 'demo', accounts: [account('b', undefined, 'n')] }, 'n'), ['乙']);
});

test('市场按包名核对，直接安装支持带版本的包名，差集只允许唯一候选', () => {
  const snapshot = (...names) => ({ installed: names.map(name => ({ name })) });
  const before = new Set(['old']);
  const added = snapshot('old', '@scope/demo', 'also-new');
  assert.equal(matchInstallation(added, before, 'github:org/repo', '@scope/demo'), '@scope/demo');
  assert.equal(matchInstallation(added, before, '@scope/demo@0.9.0', ''), '@scope/demo');
  assert.equal(matchInstallation(added, before, 'old@latest', ''), 'old');
  assert.equal(matchInstallation(added, before, 'github:org/unknown', ''), '');
  const single = snapshot('old', 'new');
  assert.equal(matchInstallation(single, before, 'github:org/unknown', ''), 'new');
  assert.equal(matchInstallation(single, before, 'github:org/unknown', 'missing'), '');
  assert.equal(matchInstallation(null, before, 'missing', ''), '');
});
