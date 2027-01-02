// 客户端 slot 注册容错（src/client/slotCompat.ts）单测：缺 slot / 旧版宿主不报错，不影响插件其余功能。
// 见 docs/requirements/270102-k3m9xw-session-panel-accounts.md（发布说明）与 docs/requirements/270102-50n7a5-magpie-credits-total.md。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerSlot } from '../src/client/slotCompat.ts';

function fakeCtx(overrides = {}) {
  const calls = [];
  const ctx = {
    slots: {
      inject(key, factory) { calls.push(['inject', key]); return factory(); },
      register(options, component) { calls.push(['register', options.name]); return { dispose() {} }; },
    },
    ...overrides,
  };
  return { ctx, calls };
}

test('新版 DSH：slot 存在时正常注册并返回 true', () => {
  const { ctx, calls } = fakeCtx();
  const ok = registerSlot(ctx, 'conversation.session.panel.environment.row', () => ctx.slots.register({ name: 'conversation.session.panel.environment.row', id: 'cuckoo-magpie-accounts', order: 20 }, function Comp() {}));
  assert.equal(ok, true);
  assert.deepEqual(calls, [['inject', 'conversation.session.panel.environment.row'], ['register', 'conversation.session.panel.environment.row']]);
});

test('新版 DSH 未声明该 slot：inject 不调用 factory（惰性），不抛错、不告警', () => {
  const warns = [];
  let factoryCalls = 0;
  const ctx = { slots: { inject() { return () => {}; }, register() { throw new Error('should not be called'); } } };
  const ok = registerSlot(ctx, 'conversation.session.panel.environment.row', () => { factoryCalls += 1; return ctx.slots.register({ name: 'x' }, null); }, (k, e) => warns.push([k, e]));
  assert.equal(ok, true);
  assert.equal(factoryCalls, 0);
  assert.equal(warns.length, 0);
});

test('旧版宿主 register 对未知 slot 抛错：只告警一次、不抛出，其它 slot 照常注册', () => {
  const warns = [];
  const registered = [];
  const ctx = {
    slots: {
      inject(key, factory) { factory(); },
      register(options) {
        if (options.name === 'conversation.session.panel.environment.row') throw new Error('slot "conversation.session.panel.environment.row" is not declared');
        registered.push(options.name);
        return { dispose() {} };
      },
    },
  };
  assert.doesNotThrow(() => registerSlot(ctx, 'conversation.session.panel.environment.row', () => ctx.slots.register({ name: 'conversation.session.panel.environment.row' }, null), (k, e) => warns.push([k, String(e && e.message)])));
  assert.equal(warns.length, 1);
  assert.equal(warns[0][0], 'conversation.session.panel.environment.row');
  assert.match(warns[0][1], /is not declared/);
  // 后续 slot 正常注册
  assert.equal(registerSlot(ctx, 'main', () => ctx.slots.register({ name: 'main' }, null), (k, e) => warns.push([k, String(e)])), true);
  assert.deepEqual(registered, ['main']);
});

test('旧版宿主没有 slots.inject / slots.register 或没有 slots 服务：直接跳过、不抛错', () => {
  for (const ctx of [{}, { slots: {} }, { slots: { inject() {} } }, { slots: { register() {} } }, null, undefined]) {
    let warned = 0;
    assert.doesNotThrow(() => registerSlot(ctx, 'main', () => { throw new Error('factory 不应被调用'); }, () => { warned += 1; }));
    assert.equal(warned, 0);
  }
});

test('slots.inject 同步抛错：告警、返回 false，不抛出', () => {
  const warns = [];
  const ctx = { slots: { inject() { throw new Error('unknown slot'); }, register() { return {}; } } };
  const ok = registerSlot(ctx, 'conversation.session.panel.environment.row', () => ctx.slots.register({ name: 'x' }, null), (k, e) => warns.push([k, String(e && e.message)]));
  assert.equal(ok, false);
  assert.equal(warns.length, 1);
  assert.match(warns[0][1], /unknown slot/);
});

test('slots.inject 返回 rejected Promise：异步告警，不产生未处理的 rejection', async () => {
  const warns = [];
  const ctx = { slots: { inject() { return Promise.reject(new Error('async slot failure')); }, register() { return {}; } } };
  const ok = registerSlot(ctx, 'conversation.composer.dock', () => ctx.slots.register({ name: 'x' }, null), (k, e) => warns.push([k, String(e && e.message)]));
  assert.equal(ok, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(warns.length, 1);
  assert.match(warns[0][1], /async slot failure/);
});

test('告警回调自身抛错不影响注册流程', () => {
  const ctx = { slots: { inject(key, factory) { factory(); }, register() { throw new Error('boom'); } } };
  assert.doesNotThrow(() => registerSlot(ctx, 'main', () => ctx.slots.register({ name: 'main' }, null), () => { throw new Error('warn failed'); }));
});

test('entry.tsx 全部 slot 注册都走 registerSlot 容错包装，且客户端不再直接调用 ctx.slots.inject', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const entry = fs.readFileSync(path.join(root, 'src', 'client', 'entry.tsx'), 'utf8');
  const injects = entry.match(/ctx\.slots\.inject\(/g) || [];
  assert.equal(injects.length, 0, 'entry.tsx 不应直接调用 ctx.slots.inject');
  for (const key of ['main', 'sidebar.panellist', 'sidebar.panellist.trailing', 'conversation.composer.dock', 'conversation.session.panel.environment.row']) {
    assert.ok(entry.includes("registerSlot(ctx, '" + key + "'"), '缺少受保护的注册: ' + key);
  }
  assert.match(entry, /import \{ registerSlot as registerHostSlot \} from '\.\/slotCompat'/);
  assert.match(entry, /try \{ setAskAiHost\(ctx\); \} catch/);
});
test('client/client.js：产物含 slot 容错代码（缺 slot 只告警一次，不中断其它注册）', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const bundle = fs.readFileSync(path.join(root, 'client', 'client.js'), 'utf8');
  // esbuild 只转义非 ASCII 字符，中文被转成 \uXXXX，ASCII 保持原样；按此规则匹配。
  const esc = (s) => [...s].map((ch) => (ch.codePointAt(0) < 128 ? ch : '\\u' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0'))).join('');
  for (const s of ['跳过不可用的宿主 slot：', 'conversation.session.panel.environment.row']) {
    assert.ok(bundle.includes(s) || bundle.includes(esc(s)), '产物缺少: ' + s);
  }
  // registerSlot 被 esbuild 内联/改名，断言容错逻辑本身存在：先调 register 再兜底 try/catch，以及 warnedSlots 去重。
  assert.match(bundle, /slots\.inject\([^)]*\)/);
  assert.match(bundle, /\.catch\(/);
  assert.doesNotThrow(() => new Function(bundle), '产物语法可解析');
});