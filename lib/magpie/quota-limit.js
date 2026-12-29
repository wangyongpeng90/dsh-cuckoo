/**
 * 额度优先（quota）路由的「额度使用上限」纯逻辑，服务端选号、prefs 清洗与管理页展示排序共用。
 * 语义：任一阻塞窗口（aside !== true && credits !== true）已用比例 used 达到或超过阈值时，
 * 该账号不再优先使用（等价于 blocked，跳过它去用其它账号）；全部账号都被挡掉时回退到已用最低的账号。
 * 默认 80%，每个 provider 可单独配置为 1–100 的整数；缺失或非法回退默认。
 * 不按插件名/窗口名/模型名做任何特判：所有插件一视同仁。
 * 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
 */

/** 默认额度使用上限（百分比）。 */
export const DEFAULT_QUOTA_LIMIT = 80;

/**
 * 严格解析用户配置/请求里的阈值：只接受 1–100 的整数（数字或纯数字字符串）。
 * 小数、负数、0、超过 100、非数字、布尔/null/undefined 一律返回 null，由调用方报错或回退默认。
 */
export function parseQuotaLimit(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= 100 ? value : null;
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!/^\d+$/.test(text)) return null;
    const n = Number(text);
    return n >= 1 && n <= 100 ? n : null;
  }
  return null;
}

/** 容错读取已存/展示值：合法整数直接用，缺失或非法回退 fallback（默认 80）。 */
export function quotaLimitOr(value, fallback = DEFAULT_QUOTA_LIMIT) {
  const n = parseQuotaLimit(value);
  return n == null ? fallback : n;
}
