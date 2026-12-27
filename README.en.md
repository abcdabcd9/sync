<div align="center">

# Sync

**Health Check-ins · Instant Messaging · Synced Media Room · Built-in Browser**

A cross-platform mobile app built with **Expo + React Native + 100% TypeScript** and **Supabase**

[![Version](https://img.shields.io/badge/version-2.0.2-2563EB?style=flat-square)](package.json)
[![Expo SDK](https://img.shields.io/badge/Expo_SDK-58-000020?style=flat-square&logo=expo&logoColor=white)](https://docs.expo.dev/versions/v58.0.0/)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Platform](https://img.shields.io/badge/Platform-iOS_%7C_Android-475569?style=flat-square)](#)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL_3.0-059669?style=flat-square)](LICENSE)

**English** · [简体中文](README.md)

</div>

---

> [!IMPORTANT]
> **This project is source-only. No prebuilt installers or hosted servers are provided.**
>
> - There is no APK / IPA in this repository, and the app is not published to any app store.
> - You must provision your own backend (Supabase project, database, Storage bucket, Edge Functions).
> - Push notifications require your own Firebase / APNs credentials; no secrets are included.

---

## Project status & roadmap

Current version: **`v2.0.2`**. On `main`, both `npx tsc --noEmit` and `npx expo lint` pass, and the **`P2.UI` global UI refactor is complete and sealed**.

| Phase | Focus | Status |
| :---: | :--- | :--- |
| **P0** | Security baseline, account / media / health isolation, and regression suite | `Frozen` (Tag: `p0.3-final-20261120`) |
| **P1** | Gradual architecture decoupling and full TypeScript migration (0 JS files) | `Sealed` (Tag: `p1-final-seal-20261204`) |
| **P2.UI** | Global UI / UX refactor (Liquid Glass, floating Dock, light/dark themes, player & media picker) | `Sealed` (`v2.0.2`) |
| **P2** | `P2.1` chat reliability & multi-channel push · `P2.2` Health V2 cloud sync · `P2.3` media room · `P2.4` real RTC | `In progress` |
| **P3** | Performance optimization, large-file decomposition, leak checks, CI gates, and dependency hygiene | `Planned` |
| **P4** | iOS Live Activities / Dynamic Island, native Android notification ecosystem, and OEM adaptations | `Planned` |

---

## Key features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Health Check-ins & V2</h3>
      <ul>
        <li>Daily water and meal check-ins with streak tracking</li>
        <li>Partner binding for shared progress</li>
        <li>9 category screens with local persistence: water, diet, activity, sleep, body, mental, habits, medication, cycle</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Instant Messaging & Social</h3>
      <ul>
        <li>1-on-1 chat: text, images, video, voice, and server-proxied speech-to-text (Groq Whisper)</li>
        <li>Custom in-app media picker: original toggle, scrubbable video preview, pull-to-dismiss, and haptics</li>
        <li>Recall, favorites, pinning, one-sided soft delete, custom backgrounds, nudges, locations, moments & private space</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Synced Media Room & Browser</h3>
      <ul>
        <li>4-tab floating glass Dock with 1:1 horizontal swipe sync</li>
        <li>Ordinary & fullscreen players, dual-end sync, long-press 2x HUD, inline seek preview & draggable 2D floating player</li>
        <li>Skip intro/outro & offline playback management; built-in browser with ad filtering & watch history</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Profile & Cross-Platform Craft</h3>
      <ul>
        <li>Account security, appearance, notifications, privacy, permissions, storage, downloads & account switching</li>
        <li>Unified <code>ActionSheetModal</code>, Apple spring transitions & native-driver skeleton screens</li>
        <li>Native iOS 26 <code>ExpoGlassEffect</code> Liquid Glass + crash-safe translucent solid material on Android</li>
      </ul>
    </td>
  </tr>
</table>

---

## Codebase snapshot (v2.0.2)

| Metric | Value | Metric | Value |
| :--- | :--- | :--- | :--- |
| **Source files** | `240` `.ts/.tsx` (`0` JS) | **Total lines** | ~`73,800` lines |
| **Routes** | `47` Expo Router screens | **Components** | `70` (incl. `27` UI primitives) |
| **Hooks / Services** | `47` hooks · `12` services | **Design tokens** | `8` module token files |
| **DB migrations** | `34` SQL (`00`–`33`) | **Test suite** | `159` test files |

---

## Getting started

### Prerequisites

- Node.js 20+
- A Supabase project
- Android Studio or Xcode (development build required)

### 1. Install & configure environment

```bash
git clone https://github.com/abcdabcd9/sync.git
cd sync
npm install
cp .env.example .env
```

Fill in your Supabase project credentials in `.env`:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
```

> [!TIP]
> Speech-to-text is proxied through the authenticated `transcribe-audio` Edge Function; no third-party key is bundled in the client. Configure it on the server with `npx supabase secrets set GROQ_API_KEY=<your-key>`.

### 2. Run a development build

```bash
npx expo run:android
npx expo run:ios
```

> [!NOTE]
> Native modules such as `expo-notifications` and `expo-video` require a **development build**; Expo Go cannot run the full app. The repository uses Expo CNG and does not track `ios/` or `android/` — configure native settings via `app.json` and config plugins.

### 3. Deploy database & Edge Functions

1. In Supabase Dashboard → **Storage**, manually create a private bucket named `chat_media` (policies are in migrations `03_` and `17_`).
2. Run all **34** SQL scripts in `supabase/migrations/` in numeric order.
3. Deploy the Edge Functions and optionally add `google-services.json` for Android push (gracefully skipped when absent):

```bash
npx supabase functions deploy send-push
npx supabase functions deploy transcribe-audio
```

<details>
<summary><b>Expand to view the 34 database migration scripts</b></summary>

| No. | Script range | Purpose |
| :---: | :--- | :--- |
| `00` | `00000000000000_bootstrap_base_schema.sql` | Base schema bootstrap |
| `01–08` | `01_`–`08_` | Message `subtype`, relative media paths, private `chat_media` bucket, Sync ID rate limit, atomic partner unbind RPC, core tables & RLS hardening |
| `09–17` | `09_`–`17_` | `delete_my_account` / `get_server_time`, signup `sync_id` fix, GRANTs, Realtime allowlist, sensitive column & storage policy tightening |
| `18–19` | `18_` / `19_` | Conversation deletion RPC & one-sided soft delete `deleted_by` (`19` supersedes `18`'s function body) |
| `20–28` | `20_`–`28_` | Independent `partner_authorizations` model, message column privileges, transcription quota table & atomic reserve RPC, soft-delete trigger fix |
| `29` | `29_放映厅邀请卡片状态迁移_cinema_invite_status_transition.sql` | Cinema invite-card state transitions & RPCs |
| `30` | `30_收紧好友关系授权_fix_friends_authorization.sql` | Tighten friendship authorization boundaries |
| `31` | `31_恢复chat_media上传路径校验_restore_media_insert_path_check.sql` | Restore `chat_media` upload path validation |
| `32` | `32_修复unbind_partner不写text_fix_unbind_text_guard.sql` | Fix partner unbind guard checks |
| `33` | `33_收紧好友动态与媒体对象级授权_tighten_moments_and_media_object_scope.sql` | Tighten moments & media object-level authorization |

> All migrations are idempotent. For databases with existing live data, test policy changes on staging before applying to production.

</details>

---

## Tech stack & layout

- **Client**: Expo SDK 58 · React Native 0.88 · React 19 · TypeScript 6 · Expo Router
- **Backend**: Supabase (Auth · Postgres · Storage · Realtime · Edge Functions)
- **Storage / Media / Push**: AsyncStorage · `expo-secure-store` · `expo-video` · `expo-audio` · `expo-media-library` · `expo-image` · `expo-notifications` (APNs / FCM)

```text
src/
├── app/          # Expo Router screens (47 files)
├── components/   # Feature components & ui/ primitives (70 total, 27 primitives)
├── hooks/        # Domain-grouped hooks (47 files)
├── services/     # Supabase, push, auth storage, cache & offline download/remux (12 files)
├── constants/    # Colors, theme, motion, haptics, feature flags & security notices
├── context/      # Global contexts (theme, etc.)
├── scripts/      # WebView injection scripts (ad filtering, web media detection)
├── types/        # TypeScript contracts
└── utils/        # Pure utilities
supabase/
├── functions/    # Edge Functions (send-push, transcribe-audio)
└── migrations/   # Database migrations (34 scripts)
tests/            # Automated regression & boundary tests (159 files)
docs/             # Public docs (index at docs/README.en.md)
```

---

## Known limitations & upcoming work

| Area | Current status |
| :--- | :--- |
| **Voice / video calls (`P2.4`)** | Full call UI is complete with a simulated connection preview; real RTC SDK, signaling state machine & PushKit / CallKit are pending |
| **Health Center V2 (`P2.2`)** | All 9 category screens & local persistence are ready; cloud sync, history analytics & granular partner sharing are pending |
| **Multi-channel push (`P2.1`)** | Relays APNs / FCM through Expo Push Service; domestic OEM channels are not yet integrated |
| **Internationalization (i18n)** | `'zh' \| 'en'` preference is reserved in settings; UI strings are not yet extracted to dictionaries |
| **Stored-only preferences** | Some settings persist locally without runtime consumers yet; wiring continues with corresponding `P2` modules |
| **Account switch & encryption** | Switching signs out safely before re-authentication; end-to-end encryption is not yet implemented (`src/constants/security.ts`) |
| **Engineering hygiene (`P3`)** | Large-file splitting, Reanimated gesture migration, full tablet layout coverage & dependency advisories |

---

## Contributing

Issues and pull requests are welcome. Review [`AGENTS.md`](AGENTS.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), and [`SECURITY.md`](SECURITY.md) before making changes, and ensure both checks pass:

```bash
npx tsc --noEmit
npx expo lint
```

---

## Disclaimer

- **Technical Research Purpose**: This project is an open-source technical exploration of instant messaging, health tracking, and dual-end synchronized web media playback.
- **No Content Hosting**: The developer does not host, distribute, or store third-party audio or video files, nor operate public relay servers.
- **Lawful Use Only**: The built-in WebView and web media detection utilities are intended solely for user-generated, public domain, or properly authorized content. Users bear full legal responsibility for any misuse.

---

## Author & License

Built by **[@abcdabcd9](https://github.com/abcdabcd9)** · Feedback via [GitHub Issues](https://github.com/abcdabcd9/sync/issues) (for security issues, use GitHub Private Vulnerability Reporting).

Licensed under **[GNU AGPLv3](LICENSE)**. Anyone offering this software (or a modified version) as a network service must provide the complete Corresponding Source under section 13 of AGPLv3. For closed-source commercial licensing, reach out via GitHub.
