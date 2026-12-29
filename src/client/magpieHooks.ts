/**
 * Magpie 用量卡按钮（auth.action）与插件选项的纯展示逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 * 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
 *
 * 通用性：文案全部来自插件自己给的字段（label/confirm 及其 labels/confirms/descriptions 的按语言版本），
 * 按界面语言（缺省中文）取：当前语言 → 语言主码（zh-CN → zh）→ 插件给的默认字段；不认插件名。
 */

const UI_LOCALE = 'zh';

/** 从 { zh, 'zh-TW', ja, ... } 里按界面语言取；没有就返回 ''。 */
export function pickLang(map: any, locale: string = UI_LOCALE): string {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return '';
  const loc = String(locale || UI_LOCALE);
  const base = loc.split('-')[0];
  for (const key of [loc, base]) {
    const v = map[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** 卡片按钮的标签/确认问句：插件给的本地化文案优先，否则回退默认字段。 */
export function actionLabel(action: any, locale: string = UI_LOCALE): string {
  return pickLang(action && action.labels, locale) || String((action && action.label) || '');
}

export function actionConfirm(action: any, locale: string = UI_LOCALE): string {
  return pickLang(action && action.confirms, locale) || String((action && action.confirm) || '');
}

/** auth.action 的结果文案：messages[语言] 优先，回退 message。 */
export function actionMessage(result: any, locale: string = UI_LOCALE): string {
  return pickLang(result && result.messages, locale) || String((result && result.message) || '');
}

/** 插件选项的 label/description/confirm：本地化字段优先，回退默认字段。 */
export function optionLabel(option: any, locale: string = UI_LOCALE): string {
  return pickLang(option && option.labels, locale) || String((option && option.label) || (option && option.key) || '');
}

export function optionDescription(option: any, locale: string = UI_LOCALE): string {
  return pickLang(option && option.descriptions, locale) || String((option && option.description) || '');
}

export function optionConfirm(option: any, locale: string = UI_LOCALE): string {
  return pickLang(option && option.confirms, locale) || String((option && option.confirm) || '');
}

/** 选项是否属于「整个插件」级别（placement: 'top'，画在账号区下面、路由上面，同 magpie）。 */
export function isTopOption(option: any): boolean {
  return !!option && option.placement === 'top';
}

/** 某个选项当前是否打开：用户保存过的值优先，否则用插件声明的 default。 */
export function optionValueOf(provider: any, option: any): boolean {
  const values = provider && provider.optionValues ? provider.optionValues : {};
  if (typeof values[option.key] === 'boolean') return values[option.key];
  return option.default === true;
}

/**
 * 处于打开状态的 filtersModels 选项标签列表：插件说这个选项会过滤模型列表（magpie filtersModels），
 * 管理页在模型区提示「只列出部分模型」。没有就返回空数组。
 */
export function activeModelFilters(provider: any, locale: string = UI_LOCALE): string[] {
  const opts = provider && Array.isArray(provider.options) ? provider.options : [];
  const out: string[] = [];
  for (const o of opts) {
    if (o && o.filtersModels === true && optionValueOf(provider, o)) out.push(optionLabel(o, locale));
  }
  return out;
}

/** 选中文件列表里第一个文件的可读文本（file.text() 或 FileReader 兜底）；用于 auth.import 的多文件/粘贴。 */
export function joinTexts(texts: string[]): string[] {
  return (Array.isArray(texts) ? texts : []).map((t) => String(t || '')).filter((t) => t.trim().length > 0);
}
