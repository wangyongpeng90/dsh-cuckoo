# 需求档案

每个新功能、行为变更、跨多文件的重构或需要决策的改动，都在这里留一份档案。规则见根目录 `AGENTS.md` 的「需求建档」一节。

## 什么时候建

- 不用建：单行修复、纯文案/注释/格式、纯依赖升级 —— commit message 写清即可。
- 必须建：新功能、用户可感知的行为变更、跨多文件的重构或修复、多个方案之间的取舍。

## 文件命名

`<id>-<slug>.md`，id 是 `YYMMDD-<6 位 base36>`，slug 用短横线连接的小写英文。

## 固定结构

front-matter：`id`、`type`、`title`、`status`、`branch`、`created`、`updated`。

正文四节：背景、目标、方案、验收标准（可勾选列表）。

## 状态

`draft` 起草中 / `active` 实现中 / `done` 已合入 / `dropped` 放弃。合入 main 后补一行 `发布：x.y.z`。

