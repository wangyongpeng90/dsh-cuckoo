/**
 * Magpie 服务商详情弹窗的「未选择模型」关闭前提醒纯逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 * 见 docs/requirements/261231-m3zt8l-magpie-detail-model-warn-popup.md（对 261231-njdbzx 的调整）：
 *  - 未选模型判定只看 selectedModels（与后端 status().providers[].selectedModels 一致）；
 *    只含已不在模型目录里的旧 id 也算已选，避免与后端保存结果不一致；空数组 / undefined / 非数组视为未选。
 *  - 模型目录口径与详情「模型」页一致：优先 provider.allModels，空时退回账号声明的 models。
 *  - 未选模型时不再直接关闭详情：关闭前弹出提醒弹窗，主按钮「去选择模型」切到模型页，次要按钮「暂不设置」才真正关闭；
 *    Escape / 点遮罩只关提醒弹窗、留在详情。没有可用模型目录（插件没返回模型）时文案区分并提示重新获取模型。
 *  - 文案不再使用「已关闭：…」（此时详情尚未关闭）；provider 不存在或已选模型时返回 null。
 */

import type { DetailTab } from './magpieDetail.ts';

/** 未选模型提醒里「去选择模型」要落到的页签：模型页。 */
export const DETAIL_MODELS_TAB: DetailTab = 'models';

/** 归一化已选模型 id：只认非空字符串；空数组 / undefined / 非数组都视为没有选模型。 */
export function detailSelectedModels(prov: any): string[] {
  const raw = prov && Array.isArray(prov.selectedModels) ? prov.selectedModels : [];
  return raw.filter((id: any) => typeof id === 'string' && id.length > 0);
}

/**
 * 模型目录：与详情「模型」页保持一致，优先 allModels；插件没给 allModels 时退回账号 models 的去重并集。
 * 不修改入参；结构异常时返回空数组（页面显示「没有可用模型」空状态）。
 */
export function detailModelCatalog(prov: any): any[] {
  if (!prov || typeof prov !== 'object') return [];
  if (Array.isArray(prov.allModels) && prov.allModels.length > 0) return prov.allModels;
  const map = new Map<string, string>();
  const accounts = Array.isArray(prov.accounts) ? prov.accounts : [];
  for (const a of accounts) {
    const models = a && Array.isArray(a.models) ? a.models : [];
    for (const m of models) {
      if (!m || typeof m.id !== 'string' || m.id.length === 0 || map.has(m.id)) continue;
      map.set(m.id, m.name || m.id);
    }
  }
  return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
}

/** 当前 provider 是否一个模型都没选（没有 provider 时不提醒）。 */
export function detailModelMissing(prov: any): boolean {
  if (!prov || typeof prov !== 'object') return false;
  return detailSelectedModels(prov).length === 0;
}

export interface DetailModelWarnCopy {
  title: string;
  /** 正文：说明不会出现在 DSH 模型菜单里，并给出下一步（去「模型」标签页勾选 / 空目录时重新获取模型）。 */
  description: string;
  /** 主按钮：关闭提醒弹窗、保持详情打开并切到「模型」页签。 */
  actionLabel: string;
  /** 次要按钮：关闭提醒弹窗并真正关闭详情（不再显示页面顶部 Banner）。 */
  cancelLabel: string;
  /** 模型目录为空：模型页会显示「没有可用模型」空状态，正文提示重新获取模型。 */
  catalogEmpty: boolean;
}

/**
 * 关闭详情前提醒弹窗的文案；provider 不存在或已选模型时返回 null（不提醒）。
 * 文案区分「有模型但没选」与「没有可用模型目录」，都明确说明 DSH 模型菜单里不会出现它。
 * 提醒发生在关闭之前，所以标题与正文都不出现「已关闭」措辞。
 */
export function detailModelWarnCopy(prov: any, catalog?: any[]): DetailModelWarnCopy | null {
  if (!detailModelMissing(prov)) return null;
  const list = Array.isArray(catalog) ? catalog : detailModelCatalog(prov);
  if (list.length === 0) {
    return {
      title: '还没有选择模型',
      description: '这个服务商目前没有可用的模型目录，不会出现在 DSH 模型菜单里。请先在「模型」标签页点「重新获取模型」，或检查插件和账号状态后再选择模型。',
      actionLabel: '去选择模型',
      cancelLabel: '暂不设置',
      catalogEmpty: true,
    };
  }
  return {
    title: '还没有选择模型',
    description: '这个服务商还没有启用任何模型，不会出现在 DSH 模型菜单里。请先在「模型」标签页至少勾选一个模型。',
    actionLabel: '去选择模型',
    cancelLabel: '暂不设置',
    catalogEmpty: false,
  };
}
