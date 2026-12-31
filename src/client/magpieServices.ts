// 见 docs/requirements/261231-o3uhog-magpie-onboarding.md。
export type ServiceChoice = { item: any; providerId: string; name: string; key: string };

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function matchRank(needle: string, service: string[], plugin: string[], description: string[]) {
  if (!needle) return 0;
  const exact = (value: string) => value.toLowerCase() === needle;
  const contains = (value: string) => value.toLowerCase().includes(needle);
  if (service.some(exact)) return 0;
  if (plugin.some(exact)) return 1;
  if (service.some(contains)) return 2;
  if (plugin.some(contains)) return 3;
  return description.some(contains) ? 4 : -1;
}

export function serviceChoices(items: any[], providers: any[], query: string): ServiceChoice[] {
  const needle = text(query).toLowerCase();
  const loaded = new Map<string, Map<string, string>>();
  for (const p of providers) {
    const spec = text(p?.spec), id = text(p?.id);
    if (!spec || !id) continue;
    if (!loaded.has(spec)) loaded.set(spec, new Map());
    loaded.get(spec)!.set(id, text(p.displayName) || text(p.name) || id);
  }

  const matches: { choice: ServiceChoice; rank: number }[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const pkg = text(item?.package);
    if (!pkg) continue;
    const pluginName = text(item.name) || pkg;
    const description = [text(item.summary?.zh), text(item.summary?.en), text(item.description)];
    const catalog = new Map<string, string>();
    const ids = Array.isArray(item.providers) ? item.providers : [];
    // 旧缓存可能缺少部分名称，长度不一致时按下标猜测会让用户选错服务。
    const names = Array.isArray(item.providerNames) && item.providerNames.length === ids.length ? item.providerNames : [];
    ids.forEach((value: unknown, index: number) => {
      const id = text(value);
      if (id && !catalog.has(id)) catalog.set(id, text(names[index]) || id);
    });

    // 按包名和服务 ID 关联。加载后服务可能增删、换序，不能向用户提供已不存在的登录入口。
    const current = loaded.get(pkg);
    const serviceIds = current
      ? [...catalog.keys()].filter(id => current.has(id)).concat([...current.keys()].filter(id => !catalog.has(id)))
      : [...catalog.keys()];
    if (!serviceIds.length) serviceIds.push('');
    for (const providerId of serviceIds) {
      const key = JSON.stringify([item.source, pkg, item.installSpec || pkg, providerId]);
      if (seen.has(key)) continue;
      const alias = catalog.get(providerId) || '';
      const name = current?.get(providerId) || alias || pluginName;
      const rank = matchRank(needle, [name, providerId, alias], [pluginName, pkg], description);
      if (rank < 0) continue;
      seen.add(key);
      matches.push({ choice: { item, providerId, name, key }, rank });
    }
  }
  return matches.sort((a, b) => a.rank - b.rank).map(row => row.choice);
}
