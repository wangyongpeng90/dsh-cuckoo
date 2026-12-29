/**
 * provider 展示名：直接使用插件 config 给出的 name，没有 name 时回退 provider id。
 *
 * 背景：此前这里抄录了 magpie 官方内置订阅表（SUBS）的 19 条 provider id → 本地化展示名映射
 * （例如 workbuddy-ai → 「WorkBuddy 国际版 (WorkBuddy AI)」、qoder → 「Qoder 国际版 (qoder.com)」）。
 * 用户明确要求移除这类硬映射（「不需要这些映射了 这并不好」）：展示名不应由任何内置 id 表产生，
 * 也不应再按 provider id 写死中英文名或按 locale 翻译。插件 config.provider[id].name 是插件自己
 * 声明的名称（如 WorkBuddy 插件给 workbuddy-ai 的 name 是 "WorkBuddy AI"），直接展示即可；
 * 没有 name 时回退 id。
 * 见 docs/requirements/261229-n4m7wq-remove-display-name.md。
 *
 * `displayName` 字段本身保留（= 插件 name 或 id），避免破坏接口/UI 字段契约；它不再来自静态表。
 * 这里只做通用的「name → id」回退，不按 provider id / locale 做任何特殊处理。
 */

/** 规范化 provider 展示名：插件 name 非空则用 name，否则回退 id（空值返回 ""）。 */
export function providerDisplayName(id, fallback) {
  const name = typeof fallback === "string" ? fallback.trim() : "";
  if (name) return name;
  return String(id == null ? "" : id).trim();
}

/** 按顺序把 provider id 列表映射成展示名列表（市场条目只有 id、没有插件 name 时即 id 本身）。 */
export function providerDisplayNames(ids) {
  return Array.isArray(ids) ? ids.map((id) => providerDisplayName(id, id)) : [];
}
