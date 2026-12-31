/**
 * Magpie 服务商详情弹窗的「未选择模型」关闭提醒纯逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 * 见 docs/requirements/261231-njdbzx-magpie-detail-model-warn-close.md：
 *  - 未选模型判定只看 selectedModels（与后端 status().providers[].selectedModels 一致）；
 *    只含已不在模型目录里的旧 id 也算已选，避免与后端保存结果不一致；空数组 / undefined / 非数组视为未选。
 *  - 模型目录口径与详情「模型」页一致：优先 provider.allModels，空时退回账号声明的 models。
 *  - 未选模型时不再阻止关闭：详情照常关闭，由页面顶部 Banner 提醒「还没有选择模型」并引导到「模型」页；
 *    没有可用模型目录（插件没返回模型）时文案区分并提示重新获取模型。
 *  - 提醒只由用户主动关闭详情触发；provider 不存在（弹窗渲染返回 null）或已选模型时返回 null。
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

export interface DetailModelCloseNotice {
  /** 提醒语气：未选模型是警告，提醒用户这个服务商暂时不会出现在 DSH 模型菜单里。 */
  tone: 'warning';
  title: string;
  /** 正文：说明不会出现在 DSH 模型菜单里，并给出下一步。 */
  text: string;
  actionLabel: string;
  /** 模型目录为空：模型页会显示「没有可用模型」空状态，正文提示重新获取模型。 */
  catalogEmpty: boolean;
}

/**
 * 关闭详情后要显示的提醒；provider 不存在或已选模型时返回 null（不提醒）。
 * 文案区分「有模型但没选」与「没有可用模型目录」，都明确说明 DSH 模型菜单里不会出现它。
 */
export function detailModelCloseNotice(prov: any, catalog?: any[]): DetailModelCloseNotice | null {
  if (!detailModelMissing(prov)) return null;
  const label = String(prov.displayName || prov.name || prov.id || '').trim() || '这个服务商';
  const list = Array.isArray(catalog) ? catalog : detailModelCatalog(prov);
  const title = '已关闭：' + label + ' 还没有选择模型';
  if (list.length === 0) {
    return {
      tone: 'warning',
      title,
      text: '这个服务商目前没有可用的模型目录，不会出现在 DSH 模型菜单里。请重新打开「详情」→「模型」点「重新获取模型」，或检查插件和账号状态后再选择模型。',
      actionLabel: '去选择模型',
      catalogEmpty: true,
    };
  }
  return {
    tone: 'warning',
    title,
    text: '这个服务商还没有启用任何模型，不会出现在 DSH 模型菜单里。点「详情」→「模型」勾选至少一个模型后即可使用。',
    actionLabel: '去选择模型',
    catalogEmpty: false,
  };
}
