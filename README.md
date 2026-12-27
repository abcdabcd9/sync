<div align="center">

# Sync

**健康打卡 · 即时通讯 · 双端同步放映厅 · 内置浏览器**

基于 **Expo + React Native + 100% TypeScript** 与 **Supabase** 构建的跨平台移动应用

[![Version](https://img.shields.io/badge/version-2.0.2-2563EB?style=flat-square)](package.json)
[![Expo SDK](https://img.shields.io/badge/Expo_SDK-58-000020?style=flat-square&logo=expo&logoColor=white)](https://docs.expo.dev/versions/v58.0.0/)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Platform](https://img.shields.io/badge/Platform-iOS_%7C_Android-475569?style=flat-square)](#)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL_3.0-059669?style=flat-square)](LICENSE)

[English](README.en.md) · **简体中文**

</div>

---

> [!IMPORTANT]
> **本项目仅开源源码，不提供预编译安装包或公共服务器。**
>
> - 仓库不包含 APK / IPA，也未上架任何应用商店。
> - 后端（Supabase 项目、数据库、Storage 存储桶、Edge Functions）需自行部署。
> - 推送通知需自行配置 Firebase / APNs 凭据，仓库不包含任何密钥。

---

## 项目状态与路线图

当前版本为 **`v2.0.2`**，`main` 分支已通过 `npx tsc --noEmit` 与 `npx expo lint` 校验，**`P2.UI` 全局 UI 重构阶段已完成并封板**。

| 阶段 | 核心目标 | 状态 |
| :---: | :--- | :--- |
| **P0** | 安全基线、账号 / 媒体 / 健康数据隔离与回归体系 | `已封存`（Tag: `p0.3-final-20261120`） |
| **P1** | 渐进式架构解耦与全仓 TypeScript 迁移（0 JS 文件） | `已封板`（Tag: `p1-final-seal-20261204`） |
| **P2.UI** | 全局 UI / UX 重构（Liquid Glass、悬浮 Dock、亮暗双色、播放器与相册） | `已封板`（`v2.0.2`） |
| **P2** | `P2.1` 聊天可靠性与多渠道推送 · `P2.2` 健康 V2 云端闭环 · `P2.3` 放映厅收口 · `P2.4` 真实 RTC | `推进中` |
| **P3** | 性能优化、大文件拆分、内存排查、CI 门禁与依赖治理 | `规划中` |
| **P4** | iOS 实时活动 / 灵动岛、Android 原生通知与厂商生态适配 | `规划中` |

---

## 核心功能

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>健康打卡 & 健康中心 V2</h3>
      <ul>
        <li>每日饮水、饮食打卡与连续天数统计</li>
        <li>支持绑定健康搭子，互看进度</li>
        <li>9 大健康分类页面与本地持久化：饮水、饮食、运动、睡眠、身体、情绪、习惯、用药、生理期</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>即时通讯与社交</h3>
      <ul>
        <li>1v1 私聊：文字、图片、视频、语音及服务端代理语音转写（Groq Whisper）</li>
        <li>自定义应用内相册：原图开关、视频进度预览、下拉关闭与触感反馈</li>
        <li>撤回、收藏、置顶、单边软删除、自定义背景、拍一拍、位置消息、朋友圈与私密空间</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>同步放映厅 & 内置浏览器</h3>
      <ul>
        <li>4 Tab 悬浮玻璃 Dock，横向手势 1:1 实时联动</li>
        <li>普通 / 全屏播放器、双端进度与剧集同步、长按 2x HUD、进度缩略图预览与自由 2D 浮窗</li>
        <li>跳过片头片尾、HLS 离线下载 / 转封装；内置浏览器支持广告过滤、嗅探投递与观影历史</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>个人中心与跨平台质感</h3>
      <ul>
        <li>账号安全、外观模式、通知、隐私、朋友权限、存储、下载管理与多账号切换</li>
        <li>统一 <code>ActionSheetModal</code>、Apple 弹簧动效与原生驱动骨架屏</li>
        <li>iOS 26 原生 <code>ExpoGlassEffect</code> Liquid Glass + Android 防崩溃半透明材质</li>
      </ul>
    </td>
  </tr>
</table>

---

## 工程规模（v2.0.2）

| 指标 | 规模 | 指标 | 规模 |
| :--- | :--- | :--- | :--- |
| **源码文件** | `240` 个 `.ts/.tsx`（`0` JS） | **代码总量** | ~`73,800` 行 |
| **页面路由** | `47` 个 Expo Router 页面 | **组件数量** | `70` 个（含 `27` 个 UI 原语） |
| **Hooks / 服务** | `47` 个 Hooks · `12` 个服务 | **Design Token** | `8` 套模块化规范 |
| **数据库迁移** | `34` 个 SQL（`00`–`33`） | **测试套件** | `159` 个测试文件 |

---

## 快速开始

### 环境要求

- Node.js 20+
- Supabase 项目
- Android Studio 或 Xcode（需 Development Build）

### 1. 安装与环境变量

```bash
git clone https://github.com/abcdabcd9/sync.git
cd sync
npm install
cp .env.example .env
```

在 `.env` 中填入你的 Supabase 项目配置：

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
```

> [!TIP]
> 语音转写由受鉴权的 `transcribe-audio` Edge Function 代理，客户端不持有第三方密钥。部署时执行 `npx supabase secrets set GROQ_API_KEY=<your-key>` 即可。

### 2. 运行开发构建

```bash
npx expo run:android
npx expo run:ios
```

> [!NOTE]
> 项目依赖 `expo-notifications`、`expo-video` 等原生模块，**Expo Go 无法完整运行**。仓库采用 Expo CNG 模式，不包含 `ios/` 和 `android/` 目录，请统一通过 `app.json` 与 config plugin 修改原生配置。

### 3. 部署数据库与 Edge Functions

1. 在 Supabase Dashboard → **Storage** 手动创建私有存储桶 `chat_media`（策略见迁移 `03_` 与 `17_`）。
2. 按编号顺序执行 `supabase/migrations/` 下全部 **34** 个 SQL 脚本。
3. 部署云函数并按需配置 Android `google-services.json`（未配置时自动跳过推送）：

```bash
npx supabase functions deploy send-push
npx supabase functions deploy transcribe-audio
```

<details>
<summary><b>展开查看 34 个数据库迁移脚本分组清单</b></summary>

| 编号 | 脚本范围 | 主要作用 |
| :---: | :--- | :--- |
| `00` | `00000000000000_bootstrap_base_schema.sql` | 基础数据库结构初始化 |
| `01–08` | `01_` ~ `08_` | 消息 `subtype`、媒体相对路径、`chat_media` 私有化、Sync ID 限频、双向解绑 RPC、核心表补齐与 RLS 收紧 |
| `09–17` | `09_` ~ `17_` | `delete_my_account` / `get_server_time`、注册 `sync_id` 修复、GRANT 补齐、Realtime 白名单、敏感列与存储策略收紧 |
| `18–19` | `18_` / `19_` | 会话删除 RPC 与单边软删除 `deleted_by`（`19` 覆盖 `18` 的函数体，新库顺序执行即可） |
| `20–28` | `20_` ~ `28_` | 独立健康授权模型 `partner_authorizations`、消息完整性列权限、转写配额表与原子预占 RPC、软删除触发器修正 |
| `29` | `29_放映厅邀请卡片状态迁移_cinema_invite_status_transition.sql` | 放映厅邀请卡片状态流转与相关 RPC |
| `30` | `30_收紧好友关系授权_fix_friends_authorization.sql` | 收紧好友关系授权边界 |
| `31` | `31_恢复chat_media上传路径校验_restore_media_insert_path_check.sql` | 恢复 `chat_media` 上传路径校验策略 |
| `32` | `32_修复unbind_partner不写text_fix_unbind_text_guard.sql` | 修复解绑伴侣函数边界校验 |
| `33` | `33_收紧好友动态与媒体对象级授权_tighten_moments_and_media_object_scope.sql` | 收紧好友动态与媒体对象级授权范围 |

> 全部脚本均按幂等原则编写；若线上已有业务数据，请在执行策略变更前先于测试库验证。

</details>

---

## 技术栈与目录结构

- **客户端**：Expo SDK 58 · React Native 0.88 · React 19 · TypeScript 6 · Expo Router
- **后端**：Supabase（Auth · Postgres · Storage · Realtime · Edge Functions）
- **存储 / 媒体 / 推送**：AsyncStorage · `expo-secure-store` · `expo-video` · `expo-audio` · `expo-media-library` · `expo-image` · `expo-notifications`（APNs / FCM）

```text
src/
├── app/          # Expo Router 页面路由（47 个）
├── components/   # 业务组件与 ui/ 通用原语库（70 个组件，含 27 个 UI 原语）
├── hooks/        # 按业务域拆分的 Hooks（47 个）
├── services/     # Supabase、推送、认证存储、缓存与离线下载/转封装（12 个）
├── constants/    # 颜色、主题、动效、触感、功能开关与安全声明
├── context/      # 全局 Context（主题等）
├── scripts/      # WebView 注入脚本（广告拦截、媒体流嗅探）
├── types/        # TypeScript 类型契约
└── utils/        # 纯函数与工具
supabase/
├── functions/    # Edge Functions（send-push、transcribe-audio）
└── migrations/   # 数据库迁移（34 个）
tests/            # 自动化回归与边界测试（159 个）
docs/             # 公开文档（索引见 docs/README.md）
```

---

## 已知限制与待完成项

| 模块 | 当前状态 |
| :--- | :--- |
| **音视频通话（`P2.4`）** | 完整通话 UI 已完成，当前为模拟接通预览；真实 RTC 引擎、信令状态机与 PushKit / CallKit 待接入 |
| **健康中心 V2（`P2.2`）** | 9 大分类 UI 与本地持久化已就绪；云端多维同步、历史统计与搭子细粒度授权待闭环 |
| **多渠道推送（`P2.1`）** | 当前经 Expo Push Service 转发 APNs / FCM；国内厂商聚合通道待接入 |
| **多语言（i18n）** | 设置页已预留 `'zh' \| 'en'` 选项，界面文案尚未抽离至多语言字典 |
| **部分偏好开关** | 部分设置项目前仅持久化本地状态，待随对应 `P2` 模块接入运行时逻辑 |
| **账号切换与加密** | 切换账号采用安全登出后重登模式；端到端加密尚未实现（详见 `src/constants/security.ts`） |
| **工程治理（`P3`）** | 超大单文件拆分、Reanimated 复杂手势迁移、平板布局全量覆盖与依赖告警治理 |

---

## 参与贡献

欢迎提交 Issue 或 PR。改动前请先查阅 [`AGENTS.md`](AGENTS.md)、[`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`SECURITY.md`](SECURITY.md)，提交前确保以下命令通过：

```bash
npx tsc --noEmit
npx expo lint
```

---

## 免责声明

- **技术研究用途**：本项目仅用于即时通讯、健康打卡与双人网页媒体协同播放的技术探索、学习与交流。
- **无资源托管**：开发者在任何阶段均不托管、分发或存储任何第三方音视频资源，亦不提供公共中继服务器。
- **合法使用原则**：内置浏览器容器与媒体流检测组件仅供访问个人自制媒体、公有领域内容或已获合法授权的资源。因违规使用产生的法律责任由使用者自行承担。

---

## 作者与许可

由 **[@abcdabcd9](https://github.com/abcdabcd9)** 独立开发 · 问题反馈请通过 [GitHub Issues](https://github.com/abcdabcd9/sync/issues)（安全问题请使用仓库 Security 私密漏洞报告）。

本项目采用 **[GNU AGPLv3](LICENSE)** 协议开源。任何通过网络向用户提供本软件（或其修改版本）服务的组织或个人，须按 AGPLv3 第 13 条提供完整对应源代码；如需闭源商业授权，请通过 GitHub 联系。
