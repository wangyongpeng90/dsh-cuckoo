# Magpie 隔离验收脚本

这些脚本用于对最近合入 dev 的 Magpie 改动做隔离环境真实回归（不读写真实 `~/.dsh/cuckoo` / `~/.config/magpie`，不访问外网，不改主 worktree）。详见 `docs/requirements/261229-v3r1fy-magpie-acceptance.md`。

## 运行前提

- Node 26（仓库已用内置 TS 类型擦除与 `node --test`）；`node_modules` 已安装（esbuild、react19、react-dom19 等）。
- UI 两项需要本机 Chrome/Edge；可用 `CHROME_PATH` 指定浏览器路径；没有浏览器时脚本会打印 `SKIP` 并退出 0。
- 第一次运行 UI 脚本前先生成验收用 React 19 浏览器 bundle（输出到 gitignored 的 `tmp/acceptance/react-browser.js`）：

```bash
node scripts/acceptance/build-react-browser.mjs
node scripts/acceptance/ui-headless.mjs
node scripts/acceptance/ui-magpie-view.mjs
```

## 全部脚本

```bash
node scripts/acceptance/stream-real-loader.mjs   # 真实 loader-host + 本地 SSE：terminated/空响应/热重载重试
node scripts/acceptance/prehead-e2e.mjs         # 首包前断流、200 后无分片断流
node scripts/acceptance/http-status-e2e.mjs      # 429/402/5xx/上下文超限分类
node scripts/acceptance/handoff-real-service.mjs # 真实 MagpieService：热重载 refresh 交接/展示名/config 模型/labels
node scripts/acceptance/export-real-e2e.mjs      # 真实 service+routes+HTTP：账号导出/导入/预览/确认/幂等/备份
node scripts/acceptance/real-plugins-readonly.mjs # 只读加载真实已安装社区插件（通用结构断言）
node scripts/acceptance/ui-headless.mjs          # 无头 Chrome：账号胶囊/悬停 tooltip/详情卡片/Escape/点外部/不裁剪
node scripts/acceptance/ui-magpie-view.mjs       # 无头 Chrome：额度紧凑化/导出导入弹窗/密码登录框/labels
```

每个脚本独立运行，全部断言打印 `PASS | ...` / `FAIL | ...` 和末尾 `SUMMARY: n/m passed`，失败时退出码非 0；临时目录在系统 temp 下的 `cuckoo-accept-*`，结束后清理。