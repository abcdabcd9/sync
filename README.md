<div align="center">

# Sync

**健康打卡 · 即时通讯 · 双端同步放映厅 · 内置浏览器**

基于 **Expo SDK 58 + React Native 0.88 + 100% TypeScript** 与 **Supabase** 构建的跨平台移动应用

[![Version](https://img.shields.io/badge/version-2.0.2-2563EB?style=flat-square)](package.json)
[![Expo SDK](https://img.shields.io/badge/Expo_SDK-58-000020?style=flat-square&logo=expo&logoColor=white)](https://docs.expo.dev/versions/v58.0.0/)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Supabase](https://img.shields.io/badge/Backend-Supabase-3ECF8E?style=flat-square&logo=supabase&logoColor=white)](https://supabase.com)
[![Platform](https://img.shields.io/badge/Platform-iOS_%7C_Android-475569?style=flat-square)](#)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL_3.0-059669?style=flat-square)](LICENSE)

[English](README.en.md) · **简体中文**

[功能介绍](#核心功能) · [架构设计](#架构设计与目录结构) · [工程亮点](#工程与安全亮点) · [快速开始](#快速开始) · [路线图](#项目状态与路线图) · [已知限制](#已知限制与待完成项) · [常见问题](#常见问题)

</div>

---

> [!IMPORTANT]
> **本项目仅开源源码，不提供预编译安装包或公共服务器。**
>
> - 仓库不包含 APK / IPA，也未上架任何应用商店。
> - 后端（Supabase 项目、Postgres 数据库、Storage 存储桶、Edge Functions）需自行搭建。
> - 推送通知需自行配置 Firebase / APNs 项目与凭据，仓库不包含任何密钥。

---

## 目录

- [项目状态与路线图](#项目状态与路线图)
- [核心功能](#核心功能)
- [工程规模快照](#工程规模快照v202)
- [架构设计与目录结构](#架构设计与目录结构)
- [工程与安全亮点](#工程与安全亮点)
- [快速开始](#快速开始)
  - [1. 克隆与安装依赖](#1-克隆与安装依赖)
  - [2. 配置环境变量](#2-配置环境变量)
  - [3. 运行开发构建](#3-运行开发构建)
  - [4. 部署数据库与存储桶](#4-部署数据库与存储桶)
  - [5. 部署 Edge Functions 与推送](#5-部署-edge-functions-与推送)
- [开发检查与 CI](#开发检查与-ci)
- [已知限制与待完成项](#已知限制与待完成项)
- [常见问题](#常见问题)
- [参与贡献](#参与贡献)
- [免责声明](#免责声明)
- [作者与许可](#作者与许可)

---

## 项目状态与路线图

当前版本为 **`v2.0.2`**。`main` 分支已通过 `npx tsc --noEmit` 与 `npx expo lint` 校验，**`P0` 安全与隔离基线、`P1` 全仓 TypeScript 迁移、`P2.UI` 全局 UI 重构三大阶段均已封板**。

| 阶段 | 核心目标 | 当前状态 |
| :---: | :--- | :--- |
| **P0** | 安全基线、账号 / 媒体 / 健康数据隔离与回归测试体系 | `已封存`（Tag: `p0.3-final-20261120`） |
| **P1** | 渐进式架构解耦与全仓 TypeScript 迁移（0 个 JS 文件） | `已封板`（Tag: `p1-final-seal-20261204`） |
| **P2.UI** | 全局 UI / UX 重构（Liquid Glass、悬浮 Dock、亮暗双色、自定义相册与播放器） | `已封板`（`v2.0.2`） |
| **P2** | `P2.1` 聊天可靠性与多渠道推送 · `P2.2` 健康 V2 云端闭环 · `P2.3` 放映厅稳定性收口 · `P2.4` 真实 RTC 与来电唤醒 | `推进中` |
| **P3** | 性能优化、大文件拆分、内存与泄漏排查、CI 门禁强化与依赖治理 | `规划中` |
| **P4** | iOS Live Activities / 灵动岛、Android 原生通知生态与厂商适配 | `规划中` |

<details>
<summary><b>查看历史工程 Tag 说明（Releases / Tags 对应含义）</b></summary>

仓库中保留了以下历史工程冻结 Tag，便于追溯里程碑（**不可重写或移动**）：

| Tag | 日期 | 含义说明 |
| :--- | :---: | :--- |
| **`v2.0.2`** | `2026-12-27` | 当前最新正式代码快照：`P2.UI` 全局 UI 重构封板 + 文档更新 |
| `p1-final-seal-20261204` | `2026-12-04` | `P1` 阶段封板：完成架构解耦与全仓 100% TypeScript 迁移 |
| `p0.3-final-20261120` | `2026-11-20` | `P0.3` 最终冻结：账号隔离、媒体、Realtime、健康生命周期总验收通过 |
| `p0.3-b5-code-freeze-20261120` | `2026-11-20` | `P0.3` 批次 B5 代码冻结（集成验收） |
| `p0.3-b4-code-freeze-20261120` | `2026-11-20` | `P0.3` 批次 B4 代码冻结（健康同步与待同步保留） |
| `p0.3-b3-code-freeze-20261119` | `2026-11-19` | `P0.3` 批次 B3 代码冻结（Realtime 生命周期与权限回收） |
| `p0.3-b2-code-freeze-20261119` | `2026-11-19` | `P0.3` 批次 B2 代码冻结（媒体缓存 owner 隔离） |
| `p0.3-b1-code-freeze-20261119` | `2026-11-19` | `P0.3` 批次 B1 代码冻结（认证与 `authEpoch` 身份隔离） |
| `p0.1-baseline` | `2026-11-16` | `P0.1` 早期基线：Supabase 初始化保护与会话保留 |

</details>

---

## 核心功能

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>首页 & 健康中心 V2</h3>
      <ul>
        <li>每日饮水、饮食打卡与连续天数（Streak）统计</li>
        <li>支持绑定健康搭子，互相查看授权后的健康进度</li>
        <li>9 大健康分类页面与本地持久化：饮水、饮食、运动、睡眠、身体、情绪、习惯、用药、生理期</li>
        <li>独立的目标与管理弹窗，支持分类记录查看与快捷添加</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>即时通讯与社交</h3>
      <ul>
        <li>1v1 私聊：文字、图片、视频、语音发送与服务端代理语音转写（Groq Whisper）</li>
        <li>自定义应用内相册：原图开关、可拖进度条视频预览、下拉关闭与触感反馈</li>
        <li>消息撤回、收藏、置顶、单边软删除（<code>deleted_by</code>）、清空记录与自定义聊天背景</li>
        <li>拍一拍、位置消息渲染、联系人资料、好友申请、朋友圈动态与私密空间笔记（支持左滑删除）</li>
        <li>完整音视频通话 UI 覆盖层（呼出 / 来电 / 通话中 / 静音 / 悬浮最小化 / 结束），真实 RTC 待 <code>P2.4</code> 接入</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>同步放映厅 & 内置浏览器</h3>
      <ul>
        <li>4 Tab 悬浮玻璃 Dock，横向手势与胶囊指示器 1:1 实时联动，支持搓滑切换与触感反馈</li>
        <li>普通 / 全屏双模式播放器，双端播放进度、剧集与观影历史同步，带防抖锁避免进度回拉</li>
        <li>长按 2x 倍速零重渲染 HUD、进度条内联缩略图预览、自由 2D 拖拽浮窗、跳过片头片尾与本地离线缓存管理</li>
        <li>内置 WebView 浏览器：常规网页浏览、广告过滤、桌面 UA 适配、网页媒体检测投递、书签与观影历史</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>个人中心与跨平台视觉体系</h3>
      <ul>
        <li>个人资料、账号安全、外观模式（浅色 / 深色）、通知、隐私、朋友权限、存储空间、聊天偏好、健康偏好、下载管理与账号切换</li>
        <li>全应用统一 <code>ActionSheetModal</code>、Apple 弹簧按压与弹窗过渡、共享原生驱动骨架屏</li>
        <li>iOS 26 原生 <code>ExpoGlassEffect</code> Liquid Glass（含无障碍偏好单例监听）+ Android 半透明纯色材质防崩溃方案</li>
        <li>74 处分级触感反馈（Haptics），全面支持浅深双色主题</li>
      </ul>
    </td>
  </tr>
</table>

---

## 工程规模快照（v2.0.2）

| 指标 | 规模 | 指标 | 规模 |
| :--- | :--- | :--- | :--- |
| **源码语言** | `240` 个 `.ts/.tsx`（`0` 个 JS） | **代码总量** | ~`73,823` 行 |
| **页面路由** | `47` 个 Expo Router 页面 | **组件数量** | `70` 个（含 `27` 个基础 UI 原语） |
| **Hooks / 服务** | `47` 个 Hooks · `12` 个服务 | **Design Token** | `8` 套模块设计规范文件 |
| **数据库迁移** | `34` 个 SQL 脚本（`00`–`33`） | **自动化测试** | `159` 个测试文件 |
| **Edge Functions** | `2` 个（推送与语音转写） | **暗色 / 玻璃 / 触感** | `79` / `53` / `74` 个文件接入 |

---

## 架构设计与目录结构

项目遵循清晰的五层单向分层架构，数据读取优先走本地缓存再同步云端，保证弱网或离线时仍具备良好体验。

```mermaid
flowchart TB
    R["Routes (src/app/)<br/>47 个 Expo Router 页面"] --> C["Feature Components (src/components/)<br/>业务组件 + 27 个 UI 原语"]
    C --> H["Hooks (src/hooks/)<br/>47 个按域拆分的业务与状态 Hooks"]
    H --> S["Services (src/services/)<br/>Supabase · 推送 · 认证存储 · 媒体缓存 · 离线管理"]
    S --> L["Local Storage<br/>AsyncStorage + expo-secure-store"]
    S --> B["Supabase Backend<br/>Auth · Postgres (RLS) · Storage · Realtime · Edge Functions"]
```

```text
src/
├── app/                   # Expo Router 文件式路由（47 个页面）
│   ├── (tabs)/            # 主框架 4 Tab（首页 / 聊天 / 放映厅 / 我的）
│   ├── browser/           # 内置浏览器、书签、浏览历史、观影历史、浏览器设置
│   ├── chat/              # 联系人、搜索、收藏、背景、动态、权限、位置、投诉、设置
│   ├── health/            # 健康中心首页、9 大分类详情页、搭子视图
│   ├── moments/           # 朋友圈动态
│   ├── private/           # 私密空间与笔记
│   └── settings/          # 11 个设置子页面
├── components/
│   ├── ui/                # 27 个通用 UI 原语（GlassSurface、ActionSheetModal、Skeleton 等）
│   ├── browser/           # 浏览器工具栏、起始页、记录列表与弹窗
│   ├── chat/              # 会话行、头像、自定义相册、通话 UI 覆盖层与设计规范
│   ├── cinema/            # 放映厅主页、普通/全屏播放器、浮窗、选集与控制 HUD
│   ├── health/            # 健康目标与管理弹窗及设计规范
│   ├── home/              # 首页打卡卡片、连续天数与搭子状态卡片
│   ├── profile/           # 个人主页与头像裁剪
│   └── settings/          # 设置页通用框架与开关行
├── hooks/                 # auth / browser / chat / cinema / health / profile 等域 Hooks
├── services/              # supabase、pushService、authStorage、mediaCache、离线管理等
├── constants/             # 品牌色、主题、动效、触感、功能开关与安全说明
├── context/               # 全局 Context（ThemeContext）
├── scripts/browser/       # WebView 注入脚本（广告过滤、网页媒体检测、桌面 UA 适配）
├── types/                 # 全仓 TypeScript 类型契约
└── utils/                 # 纯函数与通用工具
supabase/
├── functions/             # Edge Functions（send-push、transcribe-audio）
└── migrations/            # 34 个幂等数据库迁移脚本（00–33）
tests/                     # 159 个回归、隔离与边界测试
docs/                      # 公开文档（索引见 docs/README.md）
```

---

## 工程与安全亮点

### 跨平台材质与字体策略
- **iOS 26 原生 Liquid Glass**：通过 [GlassSurface.tsx](src/components/ui/GlassSurface.tsx) 接入 `ExpoGlassEffect`，使用模块级单例监听 `reduceTransparency`、`reduceMotion` 与 `highTextContrast`，避免大量组件挂载时并发触发原生桥接调用。
- **Android 渲染稳定性**：采用单层半透明纯色材质 + `elevation: 0`，从结构上规避循环 RenderNode 崩溃与浅色表面投影发黑问题。
- **克制的排版基准**：[sharedTypography.ts](src/components/ui/sharedTypography.ts) 统一使用系统默认字体与完整 `400–900` 字重档位，保留系统字体缩放，避免自定义字体造成中英数字混排失真。

### 数据隔离与服务端安全
- **全面启用 RLS**：核心业务表（`profiles`、`messages`、`friends`、`friend_requests`、`health_records`、`moments`、`complaints`、`partner_authorizations` 等）均配置细粒度 Row Level Security 策略，防止越权读写与伪造写入。
- **会话与账号隔离**：引入 `authEpoch` 与 `ownerKey` 生命周期守卫，确保账号切换或登出后旧异步回调不会污染新会话状态或本地缓存。
- **单边软删除语义**：会话删除与清空通过 `messages.deleted_by UUID[]` + GIN 索引实现，仅影响当前操作方视角，不破坏对端历史消息。
- **私有媒体桶与签名 URL**：`chat_media` 关闭 public 读取，改为基于对象路径归属的存储策略与临时签名 URL 访问。
- **敏感密钥不落客户端**：推送网关（`send-push`）与语音转写（`transcribe-audio`）全部运行于 Supabase Edge Functions，第三方密钥仅通过服务端 Secret 注入；`SECURITY DEFINER` 函数固定 `search_path` 并收紧执行权限。

---

## 快速开始

### 环境要求

- **Node.js** 20+
- **Supabase** 项目（自行创建）
- **Android Studio** 或 **Xcode**（项目包含原生模块，需 Development Build）

### 1. 克隆与安装依赖

```bash
git clone https://github.com/abcdabcd9/sync.git
cd sync
npm install
cp .env.example .env
```

### 2. 配置环境变量

编辑 `.env`，填入你的 Supabase 项目配置：

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key-here
```

| 变量名 | 是否必填 | 说明 |
| :--- | :---: | :--- |
| `EXPO_PUBLIC_SUPABASE_URL` | 必填 | Supabase 项目 URL（Dashboard → Settings → API） |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | 必填 | Supabase `anon public` 密钥（切勿填入 `service_role` 密钥） |
| `GROQ_API_KEY`（服务端） | 可选 | 仅用于 Edge Function `transcribe-audio`，通过 `supabase secrets set` 配置，**不要写入 `.env`** |

### 3. 运行开发构建

```bash
npx expo run:android
npx expo run:ios
```

> [!NOTE]
> 项目依赖 `expo-notifications`、`expo-video` 等原生模块，**Expo Go 无法完整运行**。仓库采用 Expo CNG（Continuous Native Generation），不包含 `ios/` 与 `android/` 目录，请勿手动创建或编辑这两个目录，原生配置统一通过 `app.json` 与 config plugin 管理。

### 4. 部署数据库与存储桶

1. 在 Supabase Dashboard → **Storage** 手动创建名为 `chat_media` 的 **private** 存储桶（存储策略见迁移 `03_` 与 `17_`）。
2. 在 Supabase SQL Editor 中按编号顺序执行 `supabase/migrations/` 下的全部 **34** 个脚本。

<details>
<summary><b>展开查看全部 34 个数据库迁移脚本清单（00–33）</b></summary>

| 编号 | 文件名 | 作用 |
| :---: | :--- | :--- |
| `00` | `00000000000000_bootstrap_base_schema.sql` | 基础数据库结构初始化 |
| `01` | `01_消息表加subtype字段_add_message_subtype.sql` | 消息表新增 `subtype` 字段，分离消息子类型 |
| `02` | `02_媒体改存相对路径并收紧RLS_media_path_and_rls.sql` | 媒体改存相对对象路径并按 `user_id` 收紧 RLS |
| `03` | `03_聊天媒体桶私有化_private_chat_media_bucket.sql` | 将 `chat_media` 存储桶调整为 private |
| `04` | `04_SyncID修改频率限制触发器_sync_id_limit_trigger.sql` | Sync ID 修改频率服务端限频触发器 |
| `05` | `05_双向解绑伴侣RPC_unbind_partner_rpc.sql` | 服务端原子化双向解绑伴侣 RPC |
| `06` | `06_核心表启用RLS基线_enable_all_rls.sql` | 核心业务表启用 RLS 基线策略 |
| `07` | `07_补齐5张核心表_create_core_tables.sql` | 补齐核心表、唯一约束、索引与注册触发器 |
| `08` | `08_删除7条全开RLS策略_core_rls_policies.sql` | 移除过宽策略并收紧好友请求审批权限 |
| `09` | `09_补齐缺失RPC函数_missing_rpcs.sql` | 补齐 `delete_my_account` 与 `get_server_time` |
| `10` | `10_修复注册时sync_id为空_fix_handle_new_user_sync_id.sql` | 修复注册时 `sync_id` 为空并回填历史记录 |
| `11` | `11_补齐7张表GRANT授权_grant_table_privileges.sql` | 补齐核心表级 GRANT 权限 |
| `12` | `12_开启Realtime实时刷新_enable_realtime_publication.sql` | 将 `messages` / `health_records` 加入 Realtime |
| `13` | `13_全部表加入Realtime_all_tables.sql` | 历史阶段将业务表加入 Realtime publication |
| `14` | `14_修复unbind_partner提权风险_harden_unbind_partner.sql` | 固定 `search_path` 并收紧 `unbind_partner` 执行权限 |
| `15` | `15_收紧profiles敏感列读取_restrict_profiles_sensitive_columns.sql` | 收紧 `profiles` 敏感列读取权限 |
| `16` | `16_Realtime白名单_restrict_realtime_publication.sql` | 将 Realtime publication 收敛为显式白名单 |
| `17` | `17_修复chat_media签名读取策略_fix_signed_url_select_policy.sql` | 修复 `chat_media` 签名 URL 读取策略 |
| `18` | `18_会话删除与清空RPC_delete_conversation_rpc.sql` | 新增会话删除与清空 RPC |
| `19` | `19_会话软删除_仅删我方视角_soft_delete_conversation.sql` | 升级为单边软删除 `deleted_by`（覆盖 18 的函数体） |
| `20` | `20_独立健康授权模型_partner_authorizations.sql` | 新增独立健康授权表 `partner_authorizations` |
| `21` | `21_消息完整性最小列权限_message_integrity.sql` | 收紧 `messages` 列级写权限 |
| `22` | `22_修复health_records更新触发器缺列_fix_touch_updated_at.sql` | 修复 `health_records` 更新触发器缺列 |
| `23` | `23_收回匿名角色多余表权限_revoke_anon_table_grants.sql` | 收回 `anon` 角色多余表权限 |
| `24` | `24_语音转写配额表与原子预占RPC_transcribe_quota.sql` | 新增语音转写配额表与原子预占 RPC |
| `25` | `25_收紧profiles写权限_restrict_profiles_update_columns.sql` | 收紧 `profiles` 列级写权限 |
| `26` | `26_配额清理改为低频非阻塞_transcribe_quota_cleanup.sql` | 优化配额清理为低频非阻塞 |
| `27` | `27_授权表加入Realtime白名单_partner_authorizations_realtime.sql` | 将 `partner_authorizations` 加入 Realtime 白名单 |
| `28` | `28_修正会话软删除deleted_by触发器语义_fix_deleted_by_receiver.sql` | 修正软删除接收方触发器语义 |
| `29` | `29_放映厅邀请卡片状态迁移_cinema_invite_status_transition.sql` | 放映厅邀请卡片状态流转与相关 RPC |
| `30` | `30_收紧好友关系授权_fix_friends_authorization.sql` | 收紧好友关系授权边界 |
| `31` | `31_恢复chat_media上传路径校验_restore_media_insert_path_check.sql` | 恢复 `chat_media` 上传路径校验策略 |
| `32` | `32_修复unbind_partner不写text_fix_unbind_text_guard.sql` | 修复解绑伴侣函数边界校验 |
| `33` | `33_收紧好友动态与媒体对象级授权_tighten_moments_and_media_object_scope.sql` | 收紧好友动态与媒体对象级授权范围 |

> 全部迁移脚本均按幂等原则编写；若线上已有业务数据，请在执行涉及策略变更的迁移前先于测试库验证。

</details>

### 5. 部署 Edge Functions 与推送

```bash
# 可选：配置语音转写服务端密钥
npx supabase secrets set GROQ_API_KEY=<your-groq-key>

# 部署云函数
npx supabase functions deploy send-push
npx supabase functions deploy transcribe-audio
```

推送通知需在项目根目录放置你的 Firebase `google-services.json`（Android，已在 `.gitignore` 中忽略）。若未配置推送凭据，App 仍可正常启动与使用，推送请求会自动降级跳过。

---

## 开发检查与 CI

仓库配置了 GitHub Actions 工作流（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)），在每次 push / PR 到 `main` 时自动执行：

- `npx tsc --noEmit`：类型检查（**阻断级**）
- `npx expo lint`：ESLint 检查（当前为非阻断步骤）

本地开发提交前建议执行：

```bash
npx tsc --noEmit
npx expo lint
npx expo-doctor
```

---

## 已知限制与待完成项

| 模块 | 归属阶段 | 当前状态与说明 |
| :--- | :---: | :--- |
| **真实音视频通话** | `P2.4` | 完整通话 UI（呼叫 / 来电 / 通话中 / 静音 / 悬浮最小化 / 结束）已就绪，目前为模拟接通预览；真实 RTC 引擎、信令状态机与 PushKit / CallKit 待接入 |
| **健康中心 V2 云端闭环** | `P2.2` | 9 大健康分类 UI 与本地持久化已完成，完整云端表结构、多维同步、历史统计与细粒度搭子授权待闭环 |
| **多渠道后台推送** | `P2.1` | 当前经 Expo Push Service 转发 APNs / FCM；国内厂商聚合通道待接入，无后台通道设备依赖应用内 Realtime 与重开补齐 |
| **多语言（i18n）** | 可选 | 设置页已预留 `'zh' \| 'en'` 语言选项，界面文案尚未完成字典抽离与全局切换生效 |
| **部分设置偏好** | `P2` | 部分设置开关目前仅持久化本地状态，待随对应业务模块逐步接入运行时逻辑 |
| **多账号切换** | 既有设计 | 为避免明文凭据滞留，当前切换账号为安全登出后重新验证登录，而非多 Session 并行保活 |
| **端到端加密** | 长期 | 尚未实现（详见 [`src/constants/security.ts`](src/constants/security.ts)） |
| **性能优化与治理** | `P3` | 超大单文件拆分、复杂手势迁入 Reanimated UI 线程、平板横竖屏全量适配及依赖告警治理 |

---

## 常见问题

<details>
<summary><b>为什么不能直接用 Expo Go 运行？</b></summary>

项目使用了 `expo-notifications`、`expo-video` 等原生模块，Expo Go 未完整内置这些原生能力，请使用 `npx expo run:ios` / `npx expo run:android` 或 EAS Development Build。
</details>

<details>
<summary><b>没有配置 Firebase 推送或 Groq Key，App 能跑起来吗？</b></summary>

可以。缺少推送凭据时 App 会静默跳过 Token 注册与推送发送；缺少 `GROQ_API_KEY` 时仅语音转文字功能不可用，其余聊天、健康、放映厅与浏览器功能均可正常运行。
</details>

<details>
<summary><b>为什么仓库里没有 <code>ios/</code> 和 <code>android/</code> 目录？</b></summary>

本项目采用 Expo CNG（Continuous Native Generation）模式，原生工程在本地构建或 EAS 云构建时自动生成。请勿手动创建或提交这两个目录，所有原生配置均通过 `app.json` 与 config plugin 维护。
</details>

<details>
<summary><b>如何排查权限报错或前端拿到空列表？</b></summary>

由于 Supabase RLS 拦截是静默的（返回空数组而非报错），排查时请先确认已按顺序完整执行 `supabase/migrations/` 中的全部 34 个脚本，并在 Dashboard 检查 `chat_media` 私有存储桶是否已创建。
</details>

---

## 参与贡献

欢迎提交 Issue 或 Pull Request。开始前请先阅读：

- [`AGENTS.md`](AGENTS.md)：Expo 版本约定、常用命令、路由规范与公开/内部文档边界
- [`CONTRIBUTING.md`](CONTRIBUTING.md)：贡献流程说明
- [`SECURITY.md`](SECURITY.md)：安全漏洞私密披露流程
- [`docs/README.md`](docs/README.md)：公开文档索引

---

## 免责声明

- **技术研究用途**：本项目仅作为一个开源的即时通讯、健康打卡与双人网页媒体协同播放的技术探索项目，代码仅供个人学习、编程研究与同行技术交流使用。
- **无资源托管**：开发者在任何阶段均不托管、不分发、不存储任何第三方音视频资源，亦不提供任何公开中心化中继服务器。
- **合法使用原则**：内置浏览器容器与网页媒体检测组件仅供用户加载个人自制媒体、公有领域（Public Domain）资源或已获得合法播放授权的网络内容。用户需严格遵守所在司法管辖区的知识产权法规，严禁利用本项目访问、检测或传播任何未经授权的版权保护内容。因违规使用产生的全部法律责任均由使用者自行承担。

---

## 作者与许可

由 **[@abcdabcd9](https://github.com/abcdabcd9)** 独立开发 · 问题反馈请通过 [GitHub Issues](https://github.com/abcdabcd9/sync/issues)（安全问题请使用仓库 Security 私密漏洞报告）。

本项目采用 **[GNU AGPLv3](LICENSE)** 协议开源。任何通过网络向用户提供本软件（或其修改版本）服务的组织或个人，必须按 AGPLv3 第 13 条向这些用户提供完整的对应源代码；如需豁免开源义务的闭源商业授权，请通过 GitHub 联系。
