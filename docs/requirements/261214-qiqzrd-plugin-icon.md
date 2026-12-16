---
id: 261214-qiqzrd
type: feature
title: 插件图标与描述
status: done
branch: feat/plugin-icon
created: 2026-12-14
updated: 2026-12-14
---

## 背景

插件在 DSH 插件列表里只有默认插画，辨识度低。

## 目标

插件卡片、详情页显示自有图标。

## 方案

包根放 `icon.png`，`package.json` 顶层加 `"icon": "./icon.png"`，并在 `exports` 里导出 `"./icon"`（Node 不允许 exports 混用非 `.` 开头的键），`files` 带上图标。

## 验收标准

- [x] `require.resolve("dsh-cuckoo/icon")` 可解析
- [x] npm 包内包含 `package/icon.png`
- [x] 插件列表显示该图标

发布：0.0.7
