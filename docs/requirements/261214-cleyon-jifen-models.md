---
id: 261214-cleyon
type: feature
title: 积分模型：商汤账号接入与模型列表
status: active
branch: feat/261214-cleyon-jifen-models
created: 2026-12-14
updated: 2026-12-14
---

## 背景

capy 免费模型之外，商汤日日新 Token Plan 是另一种「按积分换免费额度」的路子：给一个 API Key、走 OpenAI 兼容协议、额度按积分计。
现有 DSH 里能手动配 provider，但要求用户自己找 baseURL、自己填模型 id、自己处理 key，小白做不到。

## 目标

- 管理页新增「积分模型」菜单，列出商汤模型、额度说明和鹈鹕样图，便于按能力选模型。
- 一键走 CDP 打开控制台，登录后自动创建 API Key 并写进 DSH 凭据库。
- 每个账号注册成独立 provider（`sensenova-<别名>`），多个账号并存。

## 方案

1. key：CDP 打开 `platform.sensenova.cn/console/keys`，点创建、名称默认 `dsh`，读弹窗里的 key。
2. 落盘：写进 `~/.dsh/.credentials.yaml` 的 `refs`（凭据层有 watcher，外部编辑会热发布）。
3. provider：运行时用 `llm.registerAdapter` 先注册让它立刻可用，同时把 patch 段写进 profile 的 `cordis.patch.yml`，重启后由原生配置接管。
4. 前端：管理页新增「积分模型」视图，模型行右侧挂鹈鹕缩略图，点开看大图。

## 验收标准

- [ ] 管理页出现「积分模型」菜单，三个商汤模型带鹈鹕缩略图
- [ ] 点缩略图能看大图
- [ ] 点「添加商汤账号」能开浏览器、登录后自动取到 key
- [ ] key 写入后模型选择器出现对应 provider
- [ ] 多账号并存，provider 名互不冲突

发布：尚未发布
