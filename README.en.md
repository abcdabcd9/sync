<div align="center">

# Sync

**Health Check-ins · Instant Messaging · Synced Media Room · Built-in Browser**

A cross-platform mobile app built with **Expo SDK 58 + React Native 0.88 + 100% TypeScript** and **Supabase**

[![Version](https://img.shields.io/badge/version-2.0.2-2563EB?style=flat-square)](package.json)
[![Expo SDK](https://img.shields.io/badge/Expo_SDK-58-000020?style=flat-square&logo=expo&logoColor=white)](https://docs.expo.dev/versions/v58.0.0/)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Supabase](https://img.shields.io/badge/Backend-Supabase-3ECF8E?style=flat-square&logo=supabase&logoColor=white)](https://supabase.com)
[![Platform](https://img.shields.io/badge/Platform-iOS_%7C_Android-475569?style=flat-square)](#)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL_3.0-059669?style=flat-square)](LICENSE)

**English** · [简体中文](README.md)

[Features](#key-features) · [Architecture](#architecture--directory-layout) · [Highlights](#engineering--security-highlights) · [Getting Started](#getting-started) · [Roadmap](#project-status--roadmap) · [Limitations](#known-limitations--upcoming-work) · [FAQ](#faq)

</div>

---

> [!IMPORTANT]
> **This project is source-only. No prebuilt installers or hosted servers are provided.**
>
> - There is no APK / IPA in this repository, and the app is not published to any app store.
> - You must provision your own backend (Supabase project, Postgres database, Storage bucket, Edge Functions).
> - Push notifications require your own Firebase / APNs credentials; no secrets are included.

---

## Table of contents

- [Project status & roadmap](#project-status--roadmap)
- [Key features](#key-features)
- [Codebase snapshot](#codebase-snapshot-v202)
- [Architecture & directory layout](#architecture--directory-layout)
- [Engineering & security highlights](#engineering--security-highlights)
- [Getting started](#getting-started)
  - [1. Clone & install](#1-clone--install)
  - [2. Configure environment variables](#2-configure-environment-variables)
  - [3. Run a development build](#3-run-a-development-build)
  - [4. Provision database & Storage bucket](#4-provision-database--storage-bucket)
  - [5. Deploy Edge Functions & push](#5-deploy-edge-functions--push)
- [Checks & CI](#checks--ci)
- [Known limitations & upcoming work](#known-limitations--upcoming-work)
- [FAQ](#faq)
- [Contributing](#contributing)
- [Disclaimer](#disclaimer)
- [Author & License](#author--license)

---

## Project status & roadmap

Current version: **`v2.0.2`**. On `main`, both `npx tsc --noEmit` and `npx expo lint` pass, and **`P0` security/isolation baseline, `P1` full TypeScript migration, and `P2.UI` global UI refactor are all sealed**.

| Phase | Focus | Status |
| :---: | :--- | :--- |
| **P0** | Security baseline, account / media / health isolation, and regression suite | `Frozen` (Tag: `p0.3-final-20261120`) |
| **P1** | Gradual architecture decoupling and full TypeScript migration (0 JS files) | `Sealed` (Tag: `p1-final-seal-20261204`) |
| **P2.UI** | Global UI / UX refactor (Liquid Glass, floating Dock, light/dark themes, custom picker & player) | `Sealed` (`v2.0.2`) |
| **P2** | `P2.1` chat reliability & multi-channel push · `P2.2` Health V2 cloud sync · `P2.3` media room stability · `P2.4` real RTC | `In progress` |
| **P3** | Performance optimization, large-file decomposition, leak checks, CI gates, and dependency hygiene | `Planned` |
| **P4** | iOS Live Activities / Dynamic Island, native Android notification ecosystem, and OEM adaptations | `Planned` |

<details>
<summary><b>View historical tag legend (what each tag means)</b></summary>

The repository preserves the following immutable engineering milestone tags for traceability:

| Tag | Date | Meaning |
| :--- | :---: | :--- |
| **`v2.0.2`** | `2026-12-27` | Current latest code snapshot: `P2.UI` global UI refactor sealed + refreshed docs |
| `p1-final-seal-20261204` | `2026-12-04` | `P1` final seal: architecture decoupling & 100% TypeScript migration complete |
| `p0.3-final-20261120` | `2026-11-20` | `P0.3` final freeze: full acceptance for auth, media, Realtime & health isolation |
| `p0.3-b5-code-freeze-20261120` | `2026-11-20` | `P0.3` batch B5 freeze (integration acceptance) |
| `p0.3-b4-code-freeze-20261120` | `2026-11-20` | `P0.3` batch B4 freeze (health sync & pending queue safety) |
| `p0.3-b3-code-freeze-20261119` | `2026-11-19` | `P0.3` batch B3 freeze (Realtime lifecycle & permission revocation) |
| `p0.3-b2-code-freeze-20261119` | `2026-11-19` | `P0.3` batch B2 freeze (owner-scoped media cache isolation) |
| `p0.3-b1-code-freeze-20261119` | `2026-11-19` | `P0.3` batch B1 freeze (auth & `authEpoch` session isolation) |
| `p0.1-baseline` | `2026-11-16` | `P0.1` early baseline: guarded Supabase init & session preservation |

</details>

---

## Key features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Home & Health Center V2</h3>
      <ul>
        <li>Daily water and meal check-ins with streak tracking</li>
        <li>Partner binding to view mutually authorized health progress</li>
        <li>9 category screens with local persistence: water, diet, activity, sleep, body, mental, habits, medication, cycle</li>
        <li>Goal and management modals with category logs and quick actions</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Instant Messaging & Social</h3>
      <ul>
        <li>1-on-1 chat: text, images, video, voice messages, and server-proxied speech-to-text (Groq Whisper)</li>
        <li>Custom in-app media picker: original toggle, scrubbable video preview, pull-to-dismiss, and haptics</li>
        <li>Recall, favorites, pinning, one-sided soft delete (<code>deleted_by</code>), clear history, and custom chat backgrounds</li>
        <li>Nudges, location messages, contact profiles, friend requests, moments feed, and private notes (swipe to delete)</li>
        <li>Full voice/video call UI overlay (outgoing / incoming / connected / muted / minimized / ended); real RTC pending <code>P2.4</code></li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Synced Media Room & Browser</h3>
      <ul>
        <li>4-tab floating glass Dock with 1:1 swipe sync, scrub switching, and haptic feedback</li>
        <li>Ordinary & fullscreen players, dual-end sync for playback, episodes, and history with anti-rollback guards</li>
        <li>Long-press 2x speed HUD, inline seek frame preview, freely draggable 2D floating player, skip intro/outro & offline playback management</li>
        <li>Built-in WebView browser with ad filtering, desktop UA adaptation, web media detection, bookmarks, and watch history</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Profile & Cross-Platform Craft</h3>
      <ul>
        <li>Profile, account security, light/dark appearance, notifications, privacy, friend permissions, storage, chat & health settings, downloads, and account switching</li>
        <li>Unified <code>ActionSheetModal</code>, Apple spring transitions, and shared native-driver skeleton screens</li>
        <li>Native iOS 26 <code>ExpoGlassEffect</code> Liquid Glass (singleton accessibility listeners) + crash-safe translucent solid material on Android</li>
        <li>Graded haptic feedback across 74 files with full light/dark theme coverage</li>
      </ul>
    </td>
  </tr>
</table>

---

## Codebase snapshot (v2.0.2)

| Metric | Value | Metric | Value |
| :--- | :--- | :--- | :--- |
| **Source language** | `240` `.ts/.tsx` (`0` JS) | **Total lines** | ~`73,823` lines |
| **Routes** | `47` Expo Router screens | **Components** | `70` (incl. `27` UI primitives) |
| **Hooks / Services** | `47` hooks · `12` services | **Design tokens** | `8` module token files |
| **DB migrations** | `34` SQL scripts (`00`–`33`) | **Test suite** | `159` test files |
| **Edge Functions** | `2` (push & transcription) | **Dark / Glass / Haptics** | `79` / `53` / `74` files |

---

## Architecture & directory layout

The client follows a clear five-layer unidirectional flow. Reads prefer local cache before syncing with Supabase, keeping the app responsive under weak or offline networks.

```mermaid
flowchart TB
    R["Routes (src/app/)<br/>47 Expo Router screens"] --> C["Feature Components (src/components/)<br/>Feature UI + 27 UI primitives"]
    C --> H["Hooks (src/hooks/)<br/>47 domain-grouped hooks"]
    H --> S["Services (src/services/)<br/>Supabase · Push · Auth storage · Media cache · Offline"]
    S --> L["Local Storage<br/>AsyncStorage + expo-secure-store"]
    S --> B["Supabase Backend<br/>Auth · Postgres (RLS) · Storage · Realtime · Edge Functions"]
```

```text
src/
├── app/                   # Expo Router file-based routes (47 screens)
│   ├── (tabs)/            # Primary 4 tabs (Home / Chat / Cinema / Profile)
│   ├── browser/           # Built-in browser, bookmarks, history, watch history, settings
│   ├── chat/              # Contacts, search, favorites, background, moments, permissions, location, settings
│   ├── health/            # Health Center home, 9 category views, partner view
│   ├── moments/           # Moments feed
│   ├── private/           # Private space & notes
│   └── settings/          # 11 settings sub-screens
├── components/
│   ├── ui/                # 27 shared primitives (GlassSurface, ActionSheetModal, Skeleton, etc.)
│   ├── browser/           # Browser chrome, start page, record lists & modals
│   ├── chat/              # Conversation rows, avatars, custom media picker, call overlay & design tokens
│   ├── cinema/            # Cinema home, ordinary/fullscreen players, floating player & HUD controls
│   ├── health/            # Health goal & management modals and design tokens
│   ├── home/              # Home check-in cards, streaks & partner status cards
│   ├── profile/           # Profile main view & avatar crop modal
│   └── settings/          # Shared settings layout & switch rows
├── hooks/                 # auth / browser / chat / cinema / health / profile domain hooks
├── services/              # supabase, pushService, authStorage, mediaCache, offline management
├── constants/             # Colors, theme, motion, haptics, feature flags & security notices
├── context/               # Global contexts (ThemeContext)
├── scripts/browser/       # WebView injection scripts (ad filtering, web media detection, desktop UA)
├── types/                 # TypeScript contracts
└── utils/                 # Pure utilities
supabase/
├── functions/             # Edge Functions (send-push, transcribe-audio)
└── migrations/            # 34 idempotent SQL migration scripts (00–33)
tests/                     # 159 regression, isolation & boundary tests
docs/                      # Public documentation (index at docs/README.en.md)
```

---

## Engineering & security highlights

### Cross-platform materials & typography
- **Native iOS 26 Liquid Glass**: [GlassSurface.tsx](src/components/ui/GlassSurface.tsx) uses `ExpoGlassEffect` with module-level singleton listeners for `reduceTransparency`, `reduceMotion`, and `highTextContrast`, avoiding concurrent native bridge overhead.
- **Android rendering stability**: Uses single-layer translucent solid material with `elevation: 0`, structurally preventing recursive RenderNode crashes and dark shadow bleed on light surfaces.
- **Restrained typography**: [sharedTypography.ts](src/components/ui/sharedTypography.ts) sticks to native system fonts across weights `400–900` while preserving system font scaling for crisp mixed CJK/Latin/numeric rendering.

### Data isolation & server-side security
- **Row Level Security everywhere**: Core tables (`profiles`, `messages`, `friends`, `friend_requests`, `health_records`, `moments`, `complaints`, `partner_authorizations`, etc.) enforce fine-grained RLS policies to prevent unauthorized reads/writes.
- **Session & owner isolation**: `authEpoch` and `ownerKey` guards ensure stale async responses from a previous account cannot leak into a newly signed-in session or local cache.
- **One-sided soft delete**: Conversation deletion and clearing use `messages.deleted_by UUID[]` with a GIN index so only the acting user's view is affected.
- **Private media bucket & signed URLs**: `chat_media` disables public access and relies on path-scoped storage policies plus short-lived signed URLs.
- **No third-party secrets on client**: Push dispatch (`send-push`) and speech-to-text (`transcribe-audio`) run exclusively inside Supabase Edge Functions using server-side secrets; `SECURITY DEFINER` functions pin `search_path` and restrict execute grants.

---

## Getting started

### Prerequisites

- **Node.js** 20+
- A **Supabase** project
- **Android Studio** or **Xcode** (development build required)

### 1. Clone & install

```bash
git clone https://github.com/abcdabcd9/sync.git
cd sync
npm install
cp .env.example .env
```

### 2. Configure environment variables

Edit `.env` with your Supabase project credentials:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key-here
```

| Variable | Required | Description |
| :--- | :---: | :--- |
| `EXPO_PUBLIC_SUPABASE_URL` | Yes | Supabase Project URL (Dashboard → Settings → API) |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Yes | Supabase `anon public` key (never put `service_role` here) |
| `GROQ_API_KEY` (server) | Optional | Server-only secret for `transcribe-audio`; set via `supabase secrets set`, **never in `.env`** |

### 3. Run a development build

```bash
npx expo run:android
npx expo run:ios
```

> [!NOTE]
> Native modules such as `expo-notifications` and `expo-video` require a **development build**; Expo Go cannot run the full app. The repository uses Expo CNG (Continuous Native Generation) and does not track `ios/` or `android/` — keep all native config inside `app.json` and config plugins.

### 4. Provision database & Storage bucket

1. In Supabase Dashboard → **Storage**, manually create a **private** bucket named `chat_media` (policies are defined in migrations `03_` and `17_`).
2. Run all **34** SQL scripts under `supabase/migrations/` in numeric order inside the Supabase SQL Editor.

<details>
<summary><b>Expand to view all 34 database migration scripts (00–33)</b></summary>

| No. | Filename | Purpose |
| :---: | :--- | :--- |
| `00` | `00000000000000_bootstrap_base_schema.sql` | Base database schema bootstrap |
| `01` | `01_消息表加subtype字段_add_message_subtype.sql` | Add `subtype` column to separate message subtypes |
| `02` | `02_媒体改存相对路径并收紧RLS_media_path_and_rls.sql` | Store relative media paths and tighten RLS by `user_id` |
| `03` | `03_聊天媒体桶私有化_private_chat_media_bucket.sql` | Switch `chat_media` bucket to private |
| `04` | `04_SyncID修改频率限制触发器_sync_id_limit_trigger.sql` | Server-side rate limit trigger for Sync ID updates |
| `05` | `05_双向解绑伴侣RPC_unbind_partner_rpc.sql` | Atomic two-sided partner unbind RPC |
| `06` | `06_核心表启用RLS基线_enable_all_rls.sql` | Enable baseline RLS on core tables |
| `07` | `07_补齐5张核心表_create_core_tables.sql` | Create core tables, constraints, indexes & signup trigger |
| `08` | `08_删除7条全开RLS策略_core_rls_policies.sql` | Drop overly permissive policies & tighten friend-request approvals |
| `09` | `09_补齐缺失RPC函数_missing_rpcs.sql` | Add `delete_my_account` and `get_server_time` |
| `10` | `10_修复注册时sync_id为空_fix_handle_new_user_sync_id.sql` | Fix NULL `sync_id` on signup and backfill legacy rows |
| `11` | `11_补齐7张表GRANT授权_grant_table_privileges.sql` | Add table-level GRANT privileges for core tables |
| `12` | `12_开启Realtime实时刷新_enable_realtime_publication.sql` | Add `messages` / `health_records` to Realtime |
| `13` | `13_全部表加入Realtime_all_tables.sql` | Legacy step adding tables to Realtime publication |
| `14` | `14_修复unbind_partner提权风险_harden_unbind_partner.sql` | Pin `search_path` and harden `unbind_partner` grants |
| `15` | `15_收紧profiles敏感列读取_restrict_profiles_sensitive_columns.sql` | Restrict reads on sensitive `profiles` columns |
| `16` | `16_Realtime白名单_restrict_realtime_publication.sql` | Narrow Realtime publication to an explicit allowlist |
| `17` | `17_修复chat_media签名读取策略_fix_signed_url_select_policy.sql` | Fix `chat_media` signed URL SELECT policy |
| `18` | `18_会话删除与清空RPC_delete_conversation_rpc.sql` | Add conversation deletion / clearing RPC |
| `19` | `19_会话软删除_仅删我方视角_soft_delete_conversation.sql` | Switch to one-sided soft delete `deleted_by` (supersedes 18) |
| `20` | `20_独立健康授权模型_partner_authorizations.sql` | Add independent `partner_authorizations` table |
| `21` | `21_消息完整性最小列权限_message_integrity.sql` | Tighten column-level write privileges on `messages` |
| `22` | `22_修复health_records更新触发器缺列_fix_touch_updated_at.sql` | Fix missing column in `health_records` update trigger |
| `23` | `23_收回匿名角色多余表权限_revoke_anon_table_grants.sql` | Revoke unnecessary `anon` table grants |
| `24` | `24_语音转写配额表与原子预占RPC_transcribe_quota.sql` | Add transcription quota table & atomic reserve RPC |
| `25` | `25_收紧profiles写权限_restrict_profiles_update_columns.sql` | Restrict column-level write privileges on `profiles` |
| `26` | `26_配额清理改为低频非阻塞_transcribe_quota_cleanup.sql` | Make quota cleanup low-frequency & non-blocking |
| `27` | `27_授权表加入Realtime白名单_partner_authorizations_realtime.sql` | Add `partner_authorizations` to Realtime allowlist |
| `28` | `28_修正会话软删除deleted_by触发器语义_fix_deleted_by_receiver.sql` | Fix receiver-side `deleted_by` trigger semantics |
| `29` | `29_放映厅邀请卡片状态迁移_cinema_invite_status_transition.sql` | Cinema invite-card state transitions & RPCs |
| `30` | `30_收紧好友关系授权_fix_friends_authorization.sql` | Tighten friendship authorization boundaries |
| `31` | `31_恢复chat_media上传路径校验_restore_media_insert_path_check.sql` | Restore `chat_media` upload path validation |
| `32` | `32_修复unbind_partner不写text_fix_unbind_text_guard.sql` | Fix partner unbind guard checks |
| `33` | `33_收紧好友动态与媒体对象级授权_tighten_moments_and_media_object_scope.sql` | Tighten moments & media object-level authorization |

> All migrations are idempotent. For databases with live data, validate policy changes on staging before applying to production.

</details>

### 5. Deploy Edge Functions & push

```bash
# Optional: server-side secret for speech-to-text
npx supabase secrets set GROQ_API_KEY=<your-groq-key>

# Deploy Edge Functions
npx supabase functions deploy send-push
npx supabase functions deploy transcribe-audio
```

For Android push notifications, place your Firebase `google-services.json` at the repo root (ignored by `.gitignore`). When push credentials are omitted, the app still boots normally and skips push registration gracefully.

---

## Checks & CI

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on every push and PR to `main`:

- `npx tsc --noEmit` — typecheck (**blocking**)
- `npx expo lint` — ESLint check (currently non-blocking)

Recommended checks before submitting changes:

```bash
npx tsc --noEmit
npx expo lint
npx expo-doctor
```

---

## Known limitations & upcoming work

| Area | Phase | Current status |
| :--- | :---: | :--- |
| **Real RTC calls** | `P2.4` | Full call UI (outgoing / incoming / connected / muted / minimized / ended) is ready with a simulated connection preview; real RTC SDK, signaling state machine & PushKit / CallKit are pending |
| **Health Center V2 cloud sync** | `P2.2` | All 9 category screens & local persistence are ready; full cloud schema, multi-category sync, history analytics & granular partner permissions are pending |
| **Multi-channel push** | `P2.1` | Relays APNs / FCM through Expo Push Service; domestic OEM channels are not yet integrated, and unsupported devices rely on in-app Realtime + resync on resume |
| **Internationalization (i18n)** | Optional | `'zh' \| 'en'` preference is reserved in settings; UI strings are not yet extracted to dictionaries |
| **Stored-only preferences** | `P2` | Some settings persist locally without runtime consumers yet; wiring continues with corresponding modules |
| **Account switching** | Design | Signs out safely before re-authentication instead of keeping multiple live sessions on disk |
| **End-to-end encryption** | Long-term | Not yet implemented (disclosed in [`src/constants/security.ts`](src/constants/security.ts)) |
| **Performance & hygiene** | `P3` | Large-file splitting, Reanimated gesture migration, full tablet layout coverage & dependency advisories |

---

## FAQ

<details>
<summary><b>Why can't I run this with Expo Go?</b></summary>

The app depends on native modules such as `expo-notifications` and `expo-video` that are not fully bundled in Expo Go. Use `npx expo run:ios` / `npx expo run:android` or an EAS development build.
</details>

<details>
<summary><b>Will the app still run without Firebase push or a Groq key?</b></summary>

Yes. Missing push credentials cleanly skip token registration and push dispatch; without `GROQ_API_KEY`, only voice transcription is unavailable while chat, health, cinema, and browser features work normally.
</details>

<details>
<summary><b>Why are <code>ios/</code> and <code>android/</code> missing from the repo?</b></summary>

This project uses Expo CNG (Continuous Native Generation), generating native projects automatically during local or cloud builds. Do not create or commit those directories manually — manage native config through `app.json` and config plugins.
</details>

<details>
<summary><b>Why do some Supabase queries return empty arrays without errors?</b></summary>

Supabase RLS blocks silently by returning empty results. Double-check that all 34 scripts in `supabase/migrations/` ran in order and that the private `chat_media` Storage bucket exists.
</details>

---

## Contributing

Issues and pull requests are welcome. Before getting started, read:

- [`AGENTS.md`](AGENTS.md): Expo version conventions, commands, routing, and public/internal doc boundaries
- [`CONTRIBUTING.md`](CONTRIBUTING.md): contribution workflow
- [`SECURITY.md`](SECURITY.md): private vulnerability disclosure process
- [`docs/README.en.md`](docs/README.en.md): public documentation index

---

## Disclaimer

- **Technical Research Purpose**: This repository is an open-source technical exploration of instant messaging, health tracking, and dual-end synchronized web media playback. Source code is provided strictly for personal learning, research, and technical exchange.
- **No Content Hosting**: The developer does not host, distribute, or store third-party audio or video files, nor operate any public relay servers.
- **Lawful Use Only**: The built-in WebView container and web media detection utilities are intended solely for user-generated content, public domain works, or media streams that the user is legally authorized to access. Users bear full legal responsibility for any misuse.

---

## Author & License

Built by **[@abcdabcd9](https://github.com/abcdabcd9)** · Feedback via [GitHub Issues](https://github.com/abcdabcd9/sync/issues) (for security reports, use GitHub Private Vulnerability Reporting).

Licensed under **[GNU AGPLv3](LICENSE)**. Anyone offering this software (or a modified version) as a network service must provide the complete Corresponding Source under section 13 of AGPLv3. For closed-source commercial licensing, reach out via GitHub.
