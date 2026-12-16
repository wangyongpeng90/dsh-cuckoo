---
id: 261214-arvyso
type: feature
title: 取消静默下载，更新只保留提示
status: done
branch: feat/popup-only
created: 2026-12-14
updated: 2026-12-14
---

## 背景

`onStart` 模式会在后台自行下载并替换文件，行为不透明，被认为过于主动。

## 目标

插件只检查版本并提示，安装动作必须由用户点击触发。

## 方案

`autoUpdateTick` 只做检查，不再调用 `stageUpdate`；`readMode` 默认 `notify`；「立即更新」改为调用 profile 的包管理器执行 `npm/pnpm/yarn add dsh-cuckoo@latest`；「稍后」按版本写入 localStorage，同一版本不再弹。

## 验收标准

- [x] 启动后不产生任何后台下载
- [x] 未点击时 `pending/` 始终为空
- [x] 点「稍后」后同一版本不再弹，出现更高版本时重新弹

发布：0.0.11
