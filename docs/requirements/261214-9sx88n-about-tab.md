---
id: 261214-9sx88n
type: feature
title: 管理页增加「关于 / 更新」标签
status: done
branch: feat/about-tab
created: 2026-12-14
updated: 2026-12-14
---

## 背景

更新入口只存在于弹窗，用户想主动检查版本时无处可点。

## 目标

管理页有一个稳定的地方看版本、手动检查、手动更新。

## 方案

新增 `about` 视图，用 List 展示当前版本/npm 最新版/状态，提供「检查更新」与「立即更新」按钮；界面遵循 Astryx 约定，不写 `<div>`、不改裸 hex。

## 验收标准

- [x] 标签可见且版本号来自宿主真实值
- [x] 检查更新会刷新 latest 与 available
- [x] 无可用更新时「立即更新」不可点

发布：0.0.12
