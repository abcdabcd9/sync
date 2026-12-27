# docs —— 文档索引

这个目录放 Sync 项目的全部公开文档。代码在 [`../src/`](../src/)，数据库迁移在 [`../supabase/migrations/`](../supabase/migrations/)。

> **状态提示（2026-12-27）**：项目已推进至 **`v2.0.2`**（**100% TypeScript**、`P0`/`P1`/`P2.UI` 已封板），最新总览请以根目录 [`../README.md`](../README.md) 为准。下方标注的 `ROADMAP_2027_SUMMER.md`、`BASELINE.md`、`CODEBASE_MAP.md` 等为早期历史快照，尚未按 `v2.0.2` 全量重写。

[English](README.en.md) · 中文（当前页）

## 目录结构

| 目录 | 放什么 |
| --- | --- |
| [`architecture/`](architecture/) | 当前代码的架构说明与架构图（描述现状，不是目标态） |
| [`development/`](development/) | 开发日志与路线图（历史快照） |
| [`operations/`](operations/) | 运维手册：数据库重置、线上结构快照 |
| [`reference/`](reference/) | 基线、回归清单等参考材料 |

## 一、架构说明（`architecture/`）

| 文档 | 内容 |
| --- | --- |
| [`architecture/CODEBASE_MAP.md`](architecture/CODEBASE_MAP.md) · [EN](architecture/CODEBASE_MAP.en.md) | **当前代码的架构说明**：技术栈、五层分层、完整路由树、业务模块、数据模型、数据层、实时同步、聊天子系统。描述现状，不是目标态 |
| [`architecture/ARCHITECTURE_DIAGRAMS.md`](architecture/ARCHITECTURE_DIAGRAMS.md) | 架构图：模块分层、数据流、页面关系 |

## 二、开发记录（`development/`）

| 文档 | 用途 |
| --- | --- |
| [`development/DEV_LOG.md`](development/DEV_LOG.md) | 开发日志：按时间记录每个阶段做了什么、踩了什么坑、怎么修的。排查「这个改动为什么是这样」时先翻这里 |
| [`development/TFG_DATA.md`](development/TFG_DATA.md) | 历史项目数据汇总（规模、技术栈、工作量统计） |
| [`development/ROADMAP_2027_SUMMER.md`](development/ROADMAP_2027_SUMMER.md) · [中文](development/ROADMAP_2027_SUMMER.md) · [EN](development/ROADMAP_2027_SUMMER.en.md) | 2027 暑假执行手册：六个阶段的顺序、工期、风险点、降级方案、每日流程、验收标准。**开工时只看这一份** |

## 三、运维手册（`operations/`，照着做就行）

| 文档 | 用途 | 什么时候看 |
| --- | --- | --- |
| [`operations/RESET_DATABASE.md`](operations/RESET_DATABASE.md) · [中文](operations/RESET_DATABASE.zh.md) · [EN](operations/RESET_DATABASE.en.md) | 数据库彻底重置的 6 步手册：清 `auth.users` → 清 7 张业务表 → 清 Storage → 验证全空 → 确认结构未坏 → 清 App 本地缓存 | 想把测试数据全清掉、从零开始验收时 |
| [`operations/DB_SCHEMA_REFERENCE.md`](operations/DB_SCHEMA_REFERENCE.md) · [中文](operations/DB_SCHEMA_REFERENCE.zh.md) · [EN](operations/DB_SCHEMA_REFERENCE.en.md) | 线上 Supabase 的真实结构快照：7 张表的列定义、RLS 策略逐条清单、触发器、RPC、修复优先级 | 改表结构前、排查权限问题、写新迁移前 |

## 四、参考材料（`reference/`）

| 文档 | 用途 |
| --- | --- |
| [`reference/BASELINE.md`](reference/BASELINE.md) | 重构前的基线快照（构建、Lint、类型检查、目录规模等） |
| [`reference/REGRESSION.md`](reference/REGRESSION.md) | 回归测试清单与执行记录 |

> 重构执行方案、关系网络接口预留设计等**内部规划文档**不随仓库公开，由项目维护者本地保管（见 `.internal/`，已被 git 排除）。

## 五、关于 PDF

`docs/` 各子目录下的 `.pdf` 是上面这些 Markdown 的渲染导出件，**不进 git**（见 [`../.gitignore`](../.gitignore) 里的 `docs/**/*.pdf`）。它们只在你本地存在，克隆仓库的人拿不到。

需要 PDF 时，用 Markdown 源文件重新导出即可，不要把它当成唯一副本。

## 六、新增文档的约定

1. 按用途放进对应子目录：架构说明 → `architecture/`，开发记录 → `development/`，运维手册 → `operations/`，参考材料 → `reference/`。
2. 文件名全大写 + 下划线（如 `RESET_DATABASE.md`）。
3. 新增文档后回来更新本索引的表格。
4. 不要在文档里写真实的密钥、密码、项目 ref 之外的敏感信息。
5. 需要双语时，中文版命名为 `NAME.zh.md`，英文版命名为 `NAME.en.md`，并保留 `NAME.md` 作为入口（内容与 `.zh.md` 一致）。三个文件顶部都要有语言切换链接。
6. **任务过程文档、安全审查、漏洞分析、源码上下文、内部测试报告一律不进本仓库**，规则见 [`../AGENTS.md`](../AGENTS.md) 的「工程文档管理规范」。
