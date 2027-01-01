// 见 docs/requirements/261231-o3uhog-magpie-onboarding.md。
import { detailModelCatalog } from './magpieDetailGuard.ts';

const list = (value: unknown): any[] => Array.isArray(value) ? value : [];
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export function loginMethods(provider: any): any[] {
  // loader 按原数组下标调用插件。过滤不支持的方式后重排 index，会把凭据交给另一个方法。
  return list(provider?.methods).filter(m => (m?.type === 'api' || m?.type === 'oauth')
    && Number.isSafeInteger(m.index) && m.index >= 0);
}

export function accessModels(provider: any): any[] {
  const seen = new Set<string>();
  return detailModelCatalog(provider).filter(m => {
    if (!nonempty(m?.id) || seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

export function modelRouteNames(status: any, provider: any, id: string): string[] {
  if (!nonempty(id) || !nonempty(provider?.id)) return [];
  // routes 只有模型数。用 accounts[].models 确认该模型实际在哪些入口可见。
  // 轮询账号共享 routeId，独立账号则不能把同一服务商的所有入口都列出来。
  const accounts = list(provider.accounts).filter(a => list(a?.models).some(m => m?.id === id));
  const names = new Set<string>();
  for (const route of list(status?.routes)) {
    if (route?.providerId !== provider.id || !nonempty(route.name) || route.modelCount === 0) continue;
    const matched = accounts.some(a => nonempty(a.routeId) && nonempty(route.routeId)
      ? a.routeId === route.routeId
      : nonempty(a.key) && a.key === route.account);
    if (matched) names.add(route.name);
  }
  return [...names];
}

export function matchInstallation(status: any, before: Set<string>, spec: string, expectedPackage: string): string {
  const names: string[] = list(status?.installed).map(item => item?.name).filter(nonempty);
  // 市场指定了包时不能仅凭差集推断，另一窗口可能同时安装了其他插件。
  if (expectedPackage) return names.includes(expectedPackage) ? expectedPackage : '';
  const exact = names.find(name => spec === name || spec.startsWith(name + '@'));
  if (exact) return exact;
  const added = names.filter(name => !before.has(name));
  return added.length === 1 ? added[0] : '';
}
