"use node";
/// <reference types="node" />

import crypto from "node:crypto";
import { ConvexError, v } from "convex/values";
import { ChatTokenBuilder, RtcRole, RtcTokenBuilder } from "agora-token";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireUserId } from "./lib/authGuard";

const CHAT_TOKEN_TTL_SEC = 86_400; // 24h
const RTC_TOKEN_TTL_SEC = 3_600; // 1h

function toAgoraUsername(convexUserId: string): string {
  // Agora Chat username 仅允许小写字母、数字、下划线和短横线，最长 64 字符
  return convexUserId.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 64);
}

/**
 * 幂等确保当前用户在 Agora Chat 服务端已注册，并获取其权威 UUID。
 */
async function ensureAgoraChatUser(opts: {
  appId: string;
  appCertificate: string;
  org: string;
  app: string;
  restHost: string;
  username: string;
  nickname: string;
}): Promise<string> {
  const appToken = ChatTokenBuilder.buildAppToken(opts.appId, opts.appCertificate, 600);
  const baseUrl = `https://${opts.restHost}/${opts.org}/${opts.app}/users`;
  const headers = {
    Authorization: `Bearer ${appToken}`,
    "Content-Type": "application/json",
  };

  const fetchWithTimeout = async (url: string, init: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "AbortError") {
        throw new ConvexError({ code: "AGORA_TIMEOUT", message: "Agora Chat 服务端请求超时" });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  // 先尝试创建用户
  const createResp = await fetchWithTimeout(baseUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({
      username: opts.username,
      password: crypto.randomBytes(16).toString("hex"),
      nickname: opts.nickname.slice(0, 64) || "Sync User",
    }),
  });

  if (createResp.ok) {
    const json = (await createResp.json()) as { entities?: { uuid?: string }[] };
    const uuid = json.entities?.[0]?.uuid;
    if (uuid) return uuid;
  }

  const createErrBody = await createResp.text().catch(() => "");
  const alreadyExists =
    createResp.status === 400 && /duplicate_unique_property_exists|already\s*exist/i.test(createErrBody);
  if (!alreadyExists) {
    throw new ConvexError({
      code: "AGORA_CHAT_REGISTER_FAILED",
      message: `Agora Chat 账号初始化失败 (${createResp.status}): ${createErrBody.slice(0, 120)}`,
    });
  }

  // 若已存在（400 duplicate_unique_property_exists），查询拿回既有 UUID
  const getResp = await fetchWithTimeout(`${baseUrl}/${encodeURIComponent(opts.username)}`, {
    method: "GET",
    headers,
  });
  if (!getResp.ok) {
    const errBody = await getResp.text().catch(() => "");
    throw new ConvexError({
      code: "AGORA_CHAT_REGISTER_FAILED",
      message: `Agora Chat 账号初始化失败 (${getResp.status}): ${errBody.slice(0, 120)}`,
    });
  }
  const existingJson = (await getResp.json()) as { entities?: { uuid?: string }[] };
  const uuid = existingJson.entities?.[0]?.uuid;
  if (!uuid) {
    throw new ConvexError({
      code: "AGORA_CHAT_NO_UUID",
      message: "未能从 Agora Chat 获取用户 UUID",
    });
  }
  return uuid;
}

/**
 * 为已认证用户签发 Agora Chat Token（自动完成首次账号注册并缓存 UUID）。
 */
export const getChatToken = action({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    appId: string;
    appKey: string;
    agoraUserId: string;
    token: string;
    expiresAt: number;
  }> => {
    const me = await requireUserId(ctx);
    const appId = process.env.AGORA_APP_ID?.trim();
    const appCertificate = process.env.AGORA_APP_CERTIFICATE?.trim();
    const appKey = process.env.AGORA_CHAT_APPKEY?.trim();
    const org = process.env.AGORA_CHAT_ORG?.trim();
    const app = process.env.AGORA_CHAT_APP?.trim();
    const restHost = process.env.AGORA_CHAT_REST_HOST?.trim();

    if (!appId || !appCertificate || !appKey || !org || !app || !restHost) {
      throw new ConvexError({ code: "SERVER_CONFIG", message: "服务端 Agora Chat 配置不完整" });
    }

    const userDoc: {
      id: string;
      nickname: string;
      agoraChatUser: string | null;
      agoraChatUuid: string | null;
    } | null = await ctx.runQuery(internal.users.getInternalUserForAgora, { userId: me });
    if (!userDoc) {
      throw new ConvexError({ code: "NOT_FOUND", message: "用户不存在" });
    }

    const agoraUserId = userDoc.agoraChatUser || toAgoraUsername(me);
    let agoraUuid = userDoc.agoraChatUuid;

    if (!agoraUuid) {
      agoraUuid = await ensureAgoraChatUser({
        appId,
        appCertificate,
        org,
        app,
        restHost,
        username: agoraUserId,
        nickname: userDoc.nickname,
      });
      await ctx.runMutation(internal.users.saveInternalAgoraBinding, {
        userId: me,
        agoraChatUser: agoraUserId,
        agoraChatUuid: agoraUuid,
      });
    }

    const token = ChatTokenBuilder.buildUserToken(
      appId,
      appCertificate,
      agoraUuid,
      CHAT_TOKEN_TTL_SEC,
    );

    return {
      appId,
      appKey,
      agoraUserId,
      token,
      expiresAt: Date.now() + CHAT_TOKEN_TTL_SEC * 1000,
    };
  },
});

/**
 * 为已认证用户签发 Agora RTC 音视频通话 Token（仅限加入指定频道）。
 */
export const getRtcToken = action({
  args: {
    channelName: v.string(),
    uid: v.optional(v.number()),
  },
  handler: async (ctx, { channelName, uid }): Promise<{
    appId: string;
    channelName: string;
    uid: number;
    token: string;
    expiresAt: number;
  }> => {
    const me = await requireUserId(ctx);
    const appId = process.env.AGORA_APP_ID?.trim();
    const appCertificate = process.env.AGORA_APP_CERTIFICATE?.trim();
    if (!appId || !appCertificate) {
      throw new ConvexError({ code: "SERVER_CONFIG", message: "服务端 Agora RTC 配置不完整" });
    }
    const cleanChannel = channelName.trim().slice(0, 64);
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(cleanChannel)) {
      throw new ConvexError({ code: "INVALID_CHANNEL", message: "无效的通话频道名称" });
    }
    const allowed: boolean = await ctx.runQuery(internal.calls.internalCanJoinChannel, {
      userId: me,
      channelName: cleanChannel,
    });
    if (!allowed) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权加入该通话频道" });
    }
    const numericUid = typeof uid === "number" && Number.isInteger(uid) && uid >= 0 ? uid : 0;
    const token = RtcTokenBuilder.buildTokenWithUid(
      appId,
      appCertificate,
      cleanChannel,
      numericUid,
      RtcRole.PUBLISHER,
      RTC_TOKEN_TTL_SEC,
      RTC_TOKEN_TTL_SEC,
    );
    return {
      appId,
      channelName: cleanChannel,
      uid: numericUid,
      token,
      expiresAt: Date.now() + RTC_TOKEN_TTL_SEC * 1000,
    };
  },
});
