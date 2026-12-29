// 纯逻辑验证：quota 选号 / 在途并发 / 回退。不启动加载器、不访问网络。
import assert from 'node:assert/strict';
import { MagpieService } from '../lib/magpie/service.js';

function makeService() {
  const svc = new MagpieService({});
  // 不启动子进程：只测纯方法
  return svc;
}
const route = { providerId: 'wb', routeId: 'cuckoo-magpie-wb', account: 'wb', accounts: ['wb', 'wb#2', 'wb#3'], routing: 'quota' };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const setUsage = (svc, account, windows) => svc.usageCache.set('wb|' + account, { at: now, value: { windows } });

// 1. 重置更早的优先：A 5h 窗口 1h 后重置，B 每日窗口 10h 后重置 → 选 A
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', '最早重置的 A 应优先');
}

// 2. A 用尽未重置 → 跳过 A；A 到重置时间（resetsAt 过期）→ 回到 A
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 100, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'A 已用尽未重置 → 跳过 A，选 B');
  // 模拟 A 已到重置：resetsAt 过期 → 不再提供有效 resetAt，也不阻塞 → 回到列表顺序/空闲优先
  setUsage(svc, 'wb', [{ name: '5h', used: 100, limit: 100, resetsAt: iso(now - 1000) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', 'A 已重置（无未来重置时间）→ 回到 A');
}

// 3. 阻塞窗口用尽且未到重置 → 不被选中
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 100, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 20, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 20, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'A 已用尽未重置 → 跳过 A');
}

// 4. 同重置时间 → 已用百分比低的优先
{
  const svc = makeService();
  const t = iso(now + 3600e3);
  setUsage(svc, 'wb', [{ name: '5h', used: 80, limit: 100, resetsAt: t }]);
  setUsage(svc, 'wb#2', [{ name: '5h', used: 20, limit: 100, resetsAt: t }]);
  setUsage(svc, 'wb#3', [{ name: '5h', used: 50, limit: 100, resetsAt: t }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', '同重置时间选剩余多的');
}

// 5. 尽量不并发：A 在途 1 次 → 选空闲的 B（即使 B 重置更晚）
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  svc.beginAccountUse('wb', 'wb');
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'A 在途 → 选空闲的 B');
  svc.beginAccountUse('wb', 'wb#2');
  assert.equal(svc.pickQuotaAccount(route), 'wb#3', 'A/B 都在途 → 选空闲的 C');
  svc.beginAccountUse('wb', 'wb#3');
  // 全在途：退化到在途最少者（都是 1），再按 resetAt → A
  assert.equal(svc.pickQuotaAccount(route), 'wb', '全在途 → 退化到在途最少/最早重置，不卡死');
  svc.endAccountUse('wb', 'wb');
  assert.equal(svc.accountInFlight('wb', 'wb'), 0);
}

// 6. 无 usage / 无 resetsAt → 回退到空闲优先 + 列表顺序
{
  const svc = makeService();
  assert.equal(svc.pickQuotaAccount(route), 'wb', '无任何额度数据 → 列表第一个');
  svc.beginAccountUse('wb', 'wb');
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', '无额度数据时也避开在途账号');
}

// 7. 插件返回空 windows / 读取失败 → 回退不报错
{
  const svc = makeService();
  setUsage(svc, 'wb', []);
  svc.usageCache.set('wb|wb#2', { at: now, value: { error: '读取失败' } });
  assert.equal(svc.pickQuotaAccount(route), 'wb', '空 windows / 失败 → 列表顺序');
}

// 8. aside 窗口不阻塞、也不作为 resetAt 首选；阻塞窗口优先
{
  const svc = makeService();
  setUsage(svc, 'wb', [
    { name: 'Total', used: 100, limit: 100, resetsAt: iso(now + 3600e3), aside: true },
    { name: 'plan', used: 30, limit: 100, resetsAt: iso(now + 5 * 3600e3) },
  ]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 2 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'aside 的 Total 不阻塞 A，但 A 的阻塞窗口重置更晚 → 选 B');
}

// 9. quotaCandidates：picked 第一，其余按排序，休息中的排最后
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  svc.rest = { wb: { 'wb#3': { until: now + 5000, status: 429 } } };
  const cands = svc.quotaCandidates(route, 'wb#2');
  assert.deepEqual(cands, ['wb#2', 'wb', 'wb#3'], 'picked 第一，其余按重置时间，休息的排最后');
}

// 10. resetSecs 兜底：没有 resetsAt 时用 resetSecs 换算
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetSecs: 3600 }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetSecs: 10 * 3600 }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetSecs: 7 * 86400 }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', 'resetSecs 换算后 A 最早');
}

// 11. 休息中的账号跳过
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  svc.rest = { wb: { 'wb': { until: now + 60000, status: 429 } } };
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', '休息中的 A 跳过 → B');
}

console.log('quota rotation tests passed');