---
id: 261214-alya95
type: feature
title: 按账号注册 provider，移除老的 cuckoo 路由
status: done
branch: feat/hide-legacy-provider
created: 2026-12-14
updated: 2026-12-14
---

## 背景

早期所有账号共用一个 `cuckoo` provider，登录新账号后模型选择器里会出现重复分组，且无法按账号区分额度和故障。

## 目标

每个 capy 账号注册成独立 provider（`capy-<别名>`），模型 id 带账号前缀；老的 `cuckoo` 路由不再注册。

## 方案

`registerProviders` 只遍历账号注册 `capy-<alias>`；显示名为「capy 免费模型 · 别名」；会话绑定迁移到新路由后，再删掉 `PROVIDER_ID` 的注册分支。

## 验收标准

- [x] 模型选择器不再出现裸的「cuckoo 免费模型」分组
- [x] 每个账号一组模型，互不影响
- [x] 老会话仍可继续，切到新路由后正常出字

发布：0.0.6
