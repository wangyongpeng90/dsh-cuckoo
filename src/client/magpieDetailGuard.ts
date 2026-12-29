/**
 * Magpie 服务商详情弹窗的「未选择模型」关闭守卫纯逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 * 见 docs/requirements/261230-ixnzz1-magpie-detail-model-required.md：
 *  - 未选模型判定只看 selectedModels（与后端 status().providers[].selectedModels 一致）；
 *    只含已不在模型目录里的旧 id 也算已选，避免与后端保存结果不一致；空数组 / undefined / 非数组视为未选。
 *  - 模型目录口径与详情「模型」页一致：优先 provider.allModels，空时退回账号声明的 models。
 *  - 没有可用模型目录（插件没返回模型）时仍阻止关闭并引导到「模型」页，文案区分并提示重新获取模型；
 *    否则用户仍会带着一个在 DSH 模型菜单里不可用的 provider 离开。
 *  - 守卫只作用于服务商详情弹窗；provider 不存在（弹窗渲染返回 null）时不拦截。
 */

import type { DetailTab } from './magpieDetail.ts';

/** 未选模型时引导切到的页签：模型页。 */
export const DETAIL_GUARD_TAB: DetailTab = 'models';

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

/** 当前 provider 是否一个模型都没选（没有 provider 时不拦截）。 */
export function detailModelMissing(prov: any): boolean {
  if (!prov || typeof prov !== 'object') return false;
  return detailSelectedModels(prov).length === 0;
}

/** 关闭详情弹窗是否应被拦截：provider 存在且 selectedModels 为空。 */
export function shouldBlockDetailClose(prov: any): boolean {
  return detailModelMissing(prov);
}

export interface DetailModelGuardCopy {
  title: string;
  description: string;
  actionLabel: string;
  /** 模型目录为空：模型页会显示「没有可用模型」空状态。 */
  catalogEmpty: boolean;
}

/**
 * 提示框文案。没有可用模型目录时也阻止关闭，但文案改为提示先重新获取模型 / 检查插件与账号状态，
 * 避免让用户去勾选一个不存在的列表。
 */
export function detailModelGuardCopy(prov: any, catalog?: any[]): DetailModelGuardCopy {
  const list = Array.isArray(catalog) ? catalog : detailModelCatalog(prov);
  if (list.length === 0) {
    return {
      title: '还没有选择模型',
      description: '这个服务商目前没有可用的模型目录，DSH 的模型菜单里不会出现它。请先在「模型」标签页点「重新获取模型」，或检查插件和账号状态后再选择模型。',
      actionLabel: '去选择模型',
      catalogEmpty: true,
    };
  }
  return {
    title: '还没有选择模型',
    description: '这个服务商还没有启用任何模型，DSH 的模型菜单里不会出现它。请先在「模型」标签页至少勾选一个模型。',
    actionLabel: '去选择模型',
    catalogEmpty: false,
  };
}
