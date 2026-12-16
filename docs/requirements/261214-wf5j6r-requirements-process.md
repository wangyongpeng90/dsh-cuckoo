---
id: 261214-wf5j6r
type: docs
title: 引入需求建档与注释规范
status: active
branch: main
created: 2026-12-14
updated: 2026-12-14
---

## 背景

功能靠 commit message 记录，回溯时缺少动机、取舍和验收口径；关键代码也缺少「为什么」的说明。

## 目标

新功能、行为变更、跨文件改动都在 `docs/requirements/` 留一份档案；关键代码注释带档案 id。

## 方案

在 `AGENTS.md` 增补「需求建档」与「注释」两节；建立 `docs/requirements/README.md` 与 `INDEX.md`；为已发布功能回填档案。

## 验收标准

- [x] AGENTS.md 含两节规范
- [x] 目录与索引可用
- [x] 本次之前的已发布功能有对应档案

发布：尚未发布
