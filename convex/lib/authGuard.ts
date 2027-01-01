import { ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";

export async function requireUserId(
  ctx: QueryCtx | MutationCtx | ActionCtx,
): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx as Parameters<typeof getAuthUserId>[0]);
  if (!userId) {
    throw new ConvexError({ code: "UNAUTHORIZED", message: "请先登录" });
  }
  return userId as Id<"users">;
}

export function normalizePair(a: Id<"users">, b: Id<"users">): [Id<"users">, Id<"users">] {
  return a < b ? [a, b] : [b, a];
}

export async function areFriends(
  ctx: QueryCtx | MutationCtx,
  a: Id<"users">,
  b: Id<"users">,
): Promise<boolean> {
  if (a === b) return true;
  const [userLow, userHigh] = normalizePair(a, b);
  const existing = await ctx.db
    .query("friendships")
    .withIndex("by_pair", (q) => q.eq("userLow", userLow).eq("userHigh", userHigh))
    .unique();
  return existing !== null;
}

export async function isBlockedBetween(
  ctx: QueryCtx | MutationCtx,
  a: Id<"users">,
  b: Id<"users">,
): Promise<boolean> {
  const [ab, ba] = await Promise.all([
    ctx.db
      .query("friendMeta")
      .withIndex("by_owner_friend", (q) => q.eq("ownerId", a).eq("friendId", b))
      .unique(),
    ctx.db
      .query("friendMeta")
      .withIndex("by_owner_friend", (q) => q.eq("ownerId", b).eq("friendId", a))
      .unique(),
  ]);
  return Boolean(ab?.isBlocked || ba?.isBlocked);
}
