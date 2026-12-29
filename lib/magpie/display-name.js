/**
 * 官方订阅（内置 provider）的本地化显示名。
 *
 * 来源：magpie 官方 internal/gui/assets/app.js 的 SUBS 表（按 agent/provider id 登记）与
 * internal/gui/assets/i18n.js 的中文翻译。插件自身只通过 hooks.config 提供 config.provider[id].name
 * （如 WorkBuddy 插件给 workbuddy-ai 的 name 是 "WorkBuddy AI"），并没有「国际版」或「合作伙伴」字段；
 * magpie 官方界面是在内置订阅表里按 provider id 本地化展示的：
 *   workbuddy-ai -> WorkBuddy AI (international) -> zh: WorkBuddy 国际版 (WorkBuddy AI)
 *   workbuddy    -> WorkBuddy (CodeBuddy)
 *   qoder        -> Qoder (international) -> zh: Qoder 国际版 (qoder.com)
 *   qoder-cn     -> Qoder CN -> zh: Qoder 中国版 (qoder.cn)
 * 其他内置订阅同样按官方表保留（en 为官方英文原名，zh 为官方中文名；官方无中文翻译时沿用英文）。
 *
 * 语言：magpie 的 SUBS 名称经 t() 按当前界面语言取 I18N[locale][name]，英文界面显示英文名、中文界面显示中文名。
 * dsh-cuckoo 的管理页与状态栏胶囊是中文界面（所有文案、登录引导、错误提示均为中文），所以默认 locale='zh'；
 * 同时保留 locale 参数（'zh' | 'en'），调用方/测试可显式指定，不把中文硬编码死在函数内部。
 * 官方对订阅名还有 shortName()（去掉末尾括号说明，如 "WorkBuddy 国际版 (WorkBuddy AI)" → "WorkBuddy 国际版"），
 * 只用于空间受限的磁贴（Add 面板/选择行）；dsh-cuckoo 的插件卡片/详情/登录引导/胶囊都有足够空间，统一展示完整显示名，
 * 不截断括号里的说明（用户反馈要的正是「WorkBuddy 国际版 (WorkBuddy AI)」完整名称）。
 *
 * 说明：magpie 的「合作伙伴 / Partners」是 usemagpie.ai/api/partners 的赞助商分区（provider.Partner），
 * 不是插件或 registry 的分类字段，WorkBuddy 也不在其中；这里不把赞助商标记混入 provider 显示名。
 * 见 docs/requirements/261229-w76ibp-provider-display-name.md。
 */

export const OFFICIAL_SUBSCRIPTION_NAMES = {
  claude: { en: "Claude", zh: "Claude" },
  codex: { en: "ChatGPT", zh: "ChatGPT" },
  "chatgpt-api": { en: "ChatGPT API", zh: "ChatGPT API" },
  cursor: { en: "Cursor", zh: "Cursor" },
  grok: { en: "Grok", zh: "Grok" },
  copilot: { en: "Copilot", zh: "Copilot" },
  zcode: { en: "ZCode (GLM Coding Plan)", zh: "ZCode (GLM Coding Plan)" },
  workbuddy: { en: "WorkBuddy (CodeBuddy)", zh: "WorkBuddy (CodeBuddy)" },
  "workbuddy-ai": { en: "WorkBuddy AI (international)", zh: "WorkBuddy 国际版 (WorkBuddy AI)" },
  "commandcode-plan": { en: "Command Code", zh: "Command Code" },
  qoder: { en: "Qoder (international)", zh: "Qoder 国际版 (qoder.com)" },
  "qoder-cn": { en: "Qoder CN", zh: "Qoder 中国版 (qoder.cn)" },
  devin: { en: "Devin", zh: "Devin" },
  zed: { en: "Zed", zh: "Zed" },
  factory: { en: "Factory", zh: "Factory" },
  "mimo-app": { en: "Xiaomi MiMo", zh: "Xiaomi MiMo" },
  kiro: { en: "Kiro", zh: "Kiro" },
  gemini: { en: "Gemini CLI", zh: "Gemini CLI" },
  antigravity: { en: "Antigravity", zh: "Antigravity" },
};

/** 规范化 locale：只有明确传 'en' 才用英文，其余（含缺省、'zh'、'zh-CN' 等）用中文，匹配 dsh-cuckoo 中文界面。 */
export function normalizeLocale(locale) {
  return String(locale == null ? "" : locale).trim().toLowerCase().startsWith("en") ? "en" : "zh";
}

/**
 * provider 的展示名：命中官方订阅表时按 locale 取官方本地化名（缺省中文），否则沿用插件 config 给出的 name，再否则用 id。
 * 原始 name 仍保留在 snapshot/路由里，展示层单独使用 displayName，避免改变 DSH 路由语义。
 */
export function providerDisplayName(id, fallback, locale) {
  const raw = String(id == null ? "" : id).trim();
  const key = raw.toLowerCase();
  const hit = key && OFFICIAL_SUBSCRIPTION_NAMES[key];
  if (hit) return (normalizeLocale(locale) === "en" ? hit.en : hit.zh) || hit.en;
  const name = typeof fallback === "string" ? fallback.trim() : "";
  return name || raw;
}

/** 按顺序把 provider id 列表映射成展示名列表（市场卡片用）；locale 规则同 providerDisplayName。 */
export function providerDisplayNames(ids, locale) {
  return Array.isArray(ids) ? ids.map((id) => providerDisplayName(id, id, locale)) : [];
}

