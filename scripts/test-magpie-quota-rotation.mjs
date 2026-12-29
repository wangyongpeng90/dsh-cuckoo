// 纯逻辑验证：quota 选号（紧迫度）/ 在途并发 / 回退。不启动加载器、不访问网络。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 隔离用户数据：MagpieService 构造时会读取 prefs.json 的 quotaLimit；用临时目录保证默认阈值 80 可复现。
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-quota-rotation-'));
process.env.DSH_CUCKOO_DATA = tmpData;
import { MagpieService } from '../lib/magpie/service.js';
import { REST_MS, exhaustedError } from '../lib/magpie/generate.js';

function makeService() {
  const svc = new MagpieService({});
  // 不启动子进程：只测纯方法
  return svc;
}
const route = { providerId: 'wb', routeId: 'cuckoo-magpie-wb', account: 'wb', accounts: ['wb', 'wb#2', 'wb#3'], routing: 'quota' };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const setUsage = (svc, account, windows) => svc.usageCache.set('wb|' + account, { at: now, value: { windows } });

// 1. 紧迫度：A 1h 后重置、已用 70%（剩余 30%），B 10h 后重置、已用 10% → A 更紧迫
// （已用值保持在默认 80% 额度使用上限以下；阈值行为见 test-magpie-quota-limit.mjs）
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 70, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', '重置近且已用高 → A 最紧迫');
}

// 2. 紧迫度不是单纯看重置早：A 1h 后重置但只用了 10%（剩余多、不急），B 2h 后重置但用了 70% → B 更紧迫
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: '5h', used: 70, limit: 100, resetsAt: iso(now + 2 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', '已用 70% 的 B 更该先用掉（紧迫度更低）');
}

// 3. A 用尽未重置 → 跳过 A；A 到重置时间（resetsAt 过期）→ 紧迫度 0，回到 A
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 100, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'A 已用尽未重置 → 跳过 A，选 B');
  setUsage(svc, 'wb', [{ name: '5h', used: 100, limit: 100, resetsAt: iso(now - 1000) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', 'A 已重置（resetsAt 过期）→ 紧迫度 0，回到 A');
}

// 4. 同重置时间：已用高的（剩余少的）优先（紧迫度更低）
{
  const svc = makeService();
  const t = iso(now + 3600e3);
  setUsage(svc, 'wb', [{ name: '5h', used: 70, limit: 100, resetsAt: t }]);
  setUsage(svc, 'wb#2', [{ name: '5h', used: 20, limit: 100, resetsAt: t }]);
  setUsage(svc, 'wb#3', [{ name: '5h', used: 50, limit: 100, resetsAt: t }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', '同重置时间，已用 70% 的 A 剩余最少 → 先用掉');
}

// 5. 尽量不并发：A 在途 1 次 → 选空闲的 B（即使 B 紧迫度更高）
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
  // 全在途：退化到在途最少者（都是 1），再按紧迫度 → A（1h 后重置、已用 10% 的紧迫度最小）
  assert.equal(svc.pickQuotaAccount(route), 'wb', '全在途 → 退化到在途最少/最紧迫，不卡死');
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

// 8. aside 窗口不阻塞、也不作为紧迫度首选；阻塞窗口优先
{
  const svc = makeService();
  setUsage(svc, 'wb', [
    { name: 'Total', used: 100, limit: 100, resetsAt: iso(now + 3600e3), aside: true },
    { name: 'plan', used: 30, limit: 100, resetsAt: iso(now + 5 * 3600e3) },
  ]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 2 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  // A 的阻塞窗口 urgency = 5h * 0.7 = 3.5h；B = 2h * 0.9 = 1.8h → B 更紧迫
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'aside 的 Total 不阻塞 A，但 B 的紧迫度更低 → 选 B');
}

// 9. quotaCandidates：picked 第一，其余按排序，休息中的排最后
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  svc.rest = { wb: { 'wb#3': { until: now + 5000, status: 429 } } };
  const cands = svc.quotaCandidates(route, 'wb#2');
  assert.deepEqual(cands, ['wb#2', 'wb', 'wb#3'], 'picked 第一，其余按紧迫度，休息的排最后');
}

// 10. resetSecs 兜底：没有 resetsAt 时用 resetSecs 换算
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 70, limit: 100, resetSecs: 3600 }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetSecs: 10 * 3600 }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetSecs: 7 * 86400 }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb', 'resetSecs 换算后 A 最紧迫');
}

// 11. 休息中的账号跳过
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  svc.rest = { wb: { 'wb': { until: now + 60000, status: 429 } } };
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', '休息中的 A 跳过 → B');
}

// 12. 余额为 0 视为阻塞窗口用尽（预付费钱包）
{
  const svc = makeService();
  setUsage(svc, 'wb', [{ name: '钱包', balance: 0, resetsAt: iso(now + 3600e3) }]);
  setUsage(svc, 'wb#2', [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }]);
  setUsage(svc, 'wb#3', [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(now + 7 * 86400e3) }]);
  assert.equal(svc.pickQuotaAccount(route), 'wb#2', 'A 余额为 0 → 跳过 A');
}

// 13. 429 / 5xx / 402 的固定休息时间是 30 分钟
assert.equal(REST_MS, 30 * 60 * 1000, 'REST_MS 应为 30 分钟');

// 14. 402 在聚合错误里描述为「额度不足（402）」
{
  const err = exhaustedError([{ account: 'wb', status: 402, until: now + 1000, error: 'HTTP 402' }, { account: 'wb#2', status: 402, until: now + 1000, error: 'HTTP 402' }], new Error('HTTP 402'));
  assert.match(err.message, /额度不足（402）/);
}

console.log('quota rotation tests passed');
try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
