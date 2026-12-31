/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agora from "../agora.js";
import type * as auth from "../auth.js";
import type * as calls from "../calls.js";
import type * as chat from "../chat.js";
import type * as cinema from "../cinema.js";
import type * as deviceSync from "../deviceSync.js";
import type * as friends from "../friends.js";
import type * as health from "../health.js";
import type * as lib_authGuard from "../lib/authGuard.js";
import type * as push from "../push.js";
import type * as r2 from "../r2.js";
import type * as social from "../social.js";
import type * as storage from "../storage.js";
import type * as transcribe from "../transcribe.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agora: typeof agora;
  auth: typeof auth;
  calls: typeof calls;
  chat: typeof chat;
  cinema: typeof cinema;
  deviceSync: typeof deviceSync;
  friends: typeof friends;
  health: typeof health;
  "lib/authGuard": typeof lib_authGuard;
  push: typeof push;
  r2: typeof r2;
  social: typeof social;
  storage: typeof storage;
  transcribe: typeof transcribe;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
};
