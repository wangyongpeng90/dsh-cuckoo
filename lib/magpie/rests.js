/**
 * 账号休息（429 / 402 / 5xx 后的 30 分钟冷却）共用常量。
 * 单独成模块是为了让 service.js（手动探测 probeRest 需要刷新休息时长）与 generate.js 共用 REST_MS，
 * 又不会形成 service.js ↔ generate.js 的循环依赖。见 docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md。
 */
export const REST_MS = 30 * 60 * 1000;
