---
id: 261229-csc6t7
type: feat
title: 重新规划 Magpie 账号轮询
status: draft
branch: feat/261229-csc6t7-magpie-account-rotation
created: 2026-12-29
updated: 2026-12-29
---

## 背景

Magpie 的账号路由目前有「用尽再换」（drain，默认）和「轮询」（rotate）两种合并路由模式，另有「按账号拆路由」（order）。
现有实现把选号、休息/恢复、当次请求内 failover 和指针落盘分散在 `lib/magpie/service.js`、`lib/magpie/generate.js` 与 `src/client/MagpieView.tsx`，需要重新梳理账号轮询的目标语义、状态归属与边界行为。
本 worktree 仅完成创建与需求建档；具体问题、取舍与方案待与用户确认后在后续开发中补充。

## 目标

- 重新梳理账号轮询（含 rotate / drain 及其与 order 的关系）的语义与状态模型。
- 明确选号、失败换号、休息/恢复、持久化与 UI 展示之间的边界和交互。
- 保持账号管理、模型合并与现有请求链路不被破坏。

## 方案

待方案评审后补充。本分支基线为 `main` 的 `2ed837a`（0.0.19），与 `feat/261229-af8500-magpie-account-import` 相互独立。

## 验收标准

- [ ] 明确账号轮询要解决的问题与目标语义（含默认模式与各模式切换）。
- [ ] 选号 / failover / 休息恢复 / 落盘 / UI 展示有一致的方案与验证用例。
- [ ] 按仓库要求完成构建、检查并记录验证结果。
