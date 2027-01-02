// 会话面板「环境」区块 Magpie 账号列表（src/client/MagpieSessionAccounts.tsx）的纯逻辑与静态断言。
// 不依赖 React / 浏览器：组件里用到的纯函数直接导入，DOM/样式/注册做源码与产物静态检查。
// 见 docs/requirements/270102-k3m9xw-session-panel-accounts.md。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { SESSION_ACCOUNT_LIMIT, foldSessionAccounts } = await import('../lib/magpie/session-accounts.js');
const { accountInFlightCount, usageRingSummary } = await import('../src/client/magpieDetail.ts');
const { planLabel } = await import('../src/client/magpieUsage.ts');

const src = read('src/client/MagpieSessionAccounts.tsx');
const entry = read('src/client/entry.tsx');
const css = read('src/client/cuckoo.css');
const bundle = read('client/client.js');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log('ok   ' + name); }
  catch (err) { console.error('FAIL ' + name); throw err; }
}

// ---------- 1. 折叠逻辑复用 lib/magpie/session-accounts.js（SESSION_ACCOUNT_LIMIT=3） ----------
check('SESSION_ACCOUNT_LIMIT 为 3', () => {
  assert.equal(SESSION_ACCOUNT_LIMIT, 3);
});

check('foldSessionAccounts：<=3 条不折叠，>3 条只显示前 3 条', () => {
  const three = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
  const f3 = foldSessionAccounts(three, SESSION_ACCOUNT_LIMIT);
  assert.equal(f3.total, 3);
  assert.equal(f3.hiddenCount, 0);
  assert.equal(f3.shown.length, 3);
  assert.equal(f3.rest.length, 0);
  const five = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }, { key: 'e' }];
  const f5 = foldSessionAccounts(five, SESSION_ACCOUNT_LIMIT);
  assert.equal(f5.total, 5);
  assert.equal(f5.hiddenCount, 2);
  assert.deepEqual(f5.shown.map((a) => a.key), ['a', 'b', 'c']);
  assert.deepEqual(f5.rest.map((a) => a.key), ['d', 'e']);
  // 不排序：保持后端 orderedAccounts 的顺序（第一条即当前账号）。
  assert.equal(f5.shown[0].key, 'a');
});

// ---------- 2. 组件用到的纯函数：状态环摘要 / 在途计数 / 套餐标签 ----------
check('usageRingSummary：有窗口取主窗口比例，无窗口为 null（不冒充 0%）', () => {
  const s = usageRingSummary({ windows: [{ name: '5h', used: 40, limit: 100 }] });
  assert.equal(s.percent, 40);
  const none = usageRingSummary({ plan: 'Free' });
  assert.equal(none.percent, null);
});

check('accountInFlightCount / planLabel：使用中计数与免费版标签', () => {
  assert.equal(accountInFlightCount({ 'p|a': 2 }, 'p', 'a'), 2);
  assert.equal(accountInFlightCount({}, 'p', 'a'), 0);
  assert.equal(planLabel('Free'), '免费版');
  assert.equal(planLabel('Free plan'), '免费版');
  assert.equal(planLabel('Pro'), 'Pro');
  assert.equal(planLabel(''), '');
});

// ---------- 3. 组件源码约束 ----------
check('组件只用 host-react 的 createElement，不用 Astryx / react19', () => {
  assert.match(src, /import \* as HostReact from 'host-react'/);
  assert.match(src, /HostReact\.createElement/);
  assert.doesNotMatch(src, /@astryxdesign/);
  assert.doesNotMatch(src, /from 'react19'/);
  assert.doesNotMatch(src, /from 'react'/);
});

check('组件复用 lib 的 foldSessionAccounts 与 SESSION_ACCOUNT_LIMIT，不在前端排序', () => {
  assert.match(src, /from '\.\.\/\.\.\/lib\/magpie\/session-accounts\.js'/);
  assert.match(src, /foldSessionAccounts\(ordered, SESSION_ACCOUNT_LIMIT\)/);
  assert.doesNotMatch(src, /\.sort\(/);
  assert.doesNotMatch(src, /orderedAccounts\.sort|orderSessionAccounts/);
});

check('数据契约：GET /cuckoo/magpie/session-account?session=，found:false/失败返回 null', () => {
  assert.match(src, /fetch\('\/cuckoo\/magpie\/session-account\?session=' \+ encodeURIComponent\(sessionId\)\)/);
  assert.match(src, /if \(!sessionId \|\| !data \|\| !data\.found \|\| data\._sessionId !== sessionId\) return null;/);
  assert.match(src, /else setData\(null\);/);
});

check('15s 轮询与卸载清理定时器；数据无变化不替换 state（保持引用）', () => {
  assert.match(src, /const POLL_MS = 15000;/);
  assert.match(src, /setInterval\(load, POLL_MS\)/);
  assert.match(src, /clearInterval\(timer\)/);
  assert.match(src, /sameData\(prev, next\) \? prev : next/);
  // at 每次响应都会变，不能参与「是否变化」比较，否则每 15s 都重渲染。
  assert.doesNotMatch(src, /a\.at !== b\.at/);
});

check('展开状态：按 sessionId 重置为折叠，轮询刷新不重置；按钮带 aria-expanded', () => {
  assert.match(src, /const \[expanded, setExpanded\] = HostReact\.useState\(false\);/);
  assert.match(src, /if \(expandedSession !== sessionId\) \{[\s\S]*?setExpanded\(false\);/);
  assert.match(src, /'aria-expanded': expanded/);
  assert.match(src, /expanded \? '收起' : '展开全部 ' \+ total \+ ' 个'/);
  assert.match(src, /onClick: \(\) => setExpanded\(\(v: boolean\) => !v\)/);
});

check('展示规则：状态环分档 / 当前标记 / 空闲·使用中 / 套餐标签 / 不可点击跳转', () => {
  // 分档与胶囊/账号页一致：≥90% warn、≥100% full、无读数 neutral。
  assert.match(src, /const USAGE_WARN_PCT = 90;/);
  assert.match(src, /if \(percent >= 100\) return 'full';/);
  assert.match(src, /if \(percent >= USAGE_WARN_PCT\) return 'warn';/);
  assert.match(src, /if \(percent == null\) return 'neutral';/);
  assert.match(src, /current \? h\('span', \{ key: 'cur', className: 'cuckoo-magpie-accounts-tag cuckoo-magpie-accounts-current'/);
  assert.match(src, /active \? '使用中 · ' \+ inFlight : '空闲'/);
  assert.match(src, /a\.usage\.plan \? planLabel\(a\.usage\.plan\) : ''/);
  assert.doesNotMatch(src, /onClick:.*(navigate|location|href|window\.open)/);
  // 行不可点击：账号行没有 onClick，只有折叠按钮有。
  assert.equal((src.match(/onClick:/g) || []).length, 1);
  assert.doesNotMatch(src, /href:/);
});

check('行 DOM 复用宿主 data 属性与类名前缀', () => {
  assert.match(src, /'data-session-panel-row': ''/);
  assert.match(src, /'data-row-part': 'body'/);
  assert.match(src, /'data-row-part': 'icon'/);
  assert.match(src, /'data-row-part': 'content'/);
  assert.match(src, /'data-cuckoo-magpie-accounts': ''/);
  assert.match(src, /className: 'cuckoo-magpie-accounts'/);
  assert.match(src, /'data-session-panel-row': 'fold'/);
});

// ---------- 4. 样式约束 ----------
check('cuckoo.css 新规则不加 .cuckoo-root 前缀，只用 --dsw-* 变量/color-mix，不写死新 hex', () => {
  const start = css.indexOf('/* 会话面板「环境」区块里的 Magpie 账号列表');
  assert.ok(start > 0, '应找到新样式段');
  const block = css.slice(start);
  assert.ok(block.length > 500);
  // 注释里会提到「不在 .cuckoo-root 内」，先去掉注释再检查规则本身。
  const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /\.cuckoo-root/);
  // 去掉变量 fallback 里的旧兜底色后，不应有裸 hex（新颜色必须走宿主变量 + color-mix）。
  const withoutFallbacks = rules.replace(/var\(--dsw-[a-z0-9-]+(?:,\s*[^)]+)?\)/g, '');
  assert.doesNotMatch(withoutFallbacks, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(rules, /--dsw-alias-state-business-primary/);
  assert.match(rules, /--dsw-alias-state-warn-label/);
  assert.match(rules, /--dsw-alias-state-error-primary/);
  assert.match(rules, /--dsw-alias-state-idle-primary/);
  assert.match(rules, /--dsw-alias-interactive-bg-hover/);
  assert.match(rules, /color-mix\(in srgb/);
});

check('cuckoo.css 新样式段的选择器都挂在 .cuckoo-magpie-accounts 下', () => {
  const start = css.indexOf('/* 会话面板「环境」区块里的 Magpie 账号列表');
  const block = css.slice(start);
  const selectors = [];
  const re = /(^|\})\s*([^{}@]+)\{/g;
  let m;
  while ((m = re.exec(block))) {
    for (const part of m[2].split(',')) {
      const sel = part.trim();
      if (sel) selectors.push(sel);
    }
  }
  assert.ok(selectors.length > 10, '应解析出多条选择器');
  for (const sel of selectors) {
    assert.match(sel, /\.cuckoo-magpie-accounts\b/, '选择器缺少前缀: ' + sel);
  }
});

// ---------- 5. 入口注册与构建产物 ----------
check('entry.tsx 在 conversation.composer.dock 之后注册 environment.row（id/order/组件）', () => {
  const dockAt = entry.indexOf("'conversation.composer.dock'");
  const envAt = entry.indexOf("'conversation.session.panel.environment.row'");
  assert.ok(dockAt > 0 && envAt > dockAt, 'environment.row 注册应在 composer.dock 之后');
  const reg = entry.slice(envAt - 80, envAt + 420);
  assert.match(reg, /registerSlot\(ctx, 'conversation\.session\.panel\.environment\.row', \(\) => ctx\.slots\.register\(\{/);
  assert.match(entry, /import \{ registerSlot as registerHostSlot \} from '\.\/slotCompat'/, '注册走带容错的 slotCompat.registerSlot（缺 slot 不报错）');
  assert.match(entry, /registerHostSlot\(ctx, key, factory,/, 'entry 的 registerSlot 委托给 slotCompat');
  assert.match(reg, /name: 'conversation\.session\.panel\.environment\.row'/);
  assert.match(reg, /id: 'cuckoo-magpie-accounts'/);
  assert.match(reg, /order: 20/);
  assert.match(reg, /MagpieSessionAccounts\)\);/);
  assert.match(entry, /import MagpieSessionAccounts from '\.\/MagpieSessionAccounts'/);
});

check('client/client.js 重建产物包含组件、注册与中文文案（含 unicode 转义形式）', () => {
  const esc = (s) => [...s].map((ch) => '\\u' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join('');
  const hasText = (s) => bundle.includes(s) || bundle.includes(esc(s));
  for (const s of ['cuckoo-magpie-accounts', 'conversation.session.panel.environment.row', 'cuckoo-magpie-accounts-fold-row', 'data-cuckoo-magpie-accounts', 'MagpieSessionAccounts']) {
    assert.ok(bundle.includes(s), '产物缺少: ' + s);
  }
  for (const s of ['展开全部', '收起', '当前', '免费版', '使用中', '空闲']) {
    assert.ok(hasText(s), '产物缺少文案: ' + s);
  }
  assert.match(bundle, /id: "cuckoo-magpie-accounts",\s*order: 20/);
  assert.match(bundle, /name: "conversation\.session\.panel\.environment\.row"/);
  assert.match(bundle, /window\.__ModuleLoader__\.load\(\{ id: 'dsh-cuckoo'/);
  assert.match(bundle, /return module\.exports; \} \}\);\s*$/);
});

check('未改动状态栏胶囊 MagpieAccountBadge.tsx 与 lib/', () => {
  // 组件不 import MagpieAccountBadge（只在注释里提到它），也不在客户端改 lib/ 的排序逻辑。
  assert.doesNotMatch(src, /import[^\n]*MagpieAccountBadge/);
  assert.match(entry, /import MagpieAccountBadge from '\.\/MagpieAccountBadge'/);
  assert.doesNotMatch(src, /orderSessionAccounts|pickQuotaAccount|currentSessionAccountKey/);
});

console.log('\n' + passed + ' checks passed');