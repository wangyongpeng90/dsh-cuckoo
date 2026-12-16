---
id: 261214-5pntr1
type: feature
title: 发现新版本时在管理页弹出更新对话框
status: done
branch: feat/update-dialog
created: 2026-12-14
updated: 2026-12-14
---

## 背景

自动更新只有状态文件，用户看不到有没有新版本。

## 目标

有新版或已下载待重启时，管理页自动弹窗提示，可一键处理。

## 方案

`/cuckoo/status` 增加 `update` 字段（current/latest/available/autoMode/pending）；客户端轮询状态，命中时渲染 Dialog。

## 验收标准

- [x] 有新版本时打开管理页自动弹窗
- [x] 已下载待重启时文案切换
- [x] 关闭后可再次触发（按版本）

发布：0.0.9
