"use node";
/// <reference types="node" />

import crypto from "node:crypto";
import { ConvexError, v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireUserId } from "./lib/authGuard";

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * 标准 AWS Signature V4 Query 预签名器（零第三方依赖，专为 Cloudflare R2 私有桶设计）
 */
function presignR2Url(opts: {
  method: "PUT" | "GET";
  endpoint: string;
  bucket: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  expiresSec: number;
}): string {
  const endpointUrl = new URL(opts.endpoint);
  const host = endpointUrl.host;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const encodedKey = opts.key
    .split("/")
    .filter(Boolean)
    .map(encodeRfc3986)
    .join("/");
  const canonicalUri = `/${encodeRfc3986(opts.bucket)}/${encodedKey}`;

  const queryParams: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${opts.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.max(60, Math.min(opts.expiresSec, 604800)))],
    ["X-Amz-SignedHeaders", "host"],
  ];
  queryParams.sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = queryParams
    .map(([k, val]) => `${encodeRfc3986(k)}=${encodeRfc3986(val)}`)
    .join("&");

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    opts.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${opts.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  return `${endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function getR2Config() {
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const endpoint = process.env.R2_ENDPOINT?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  if (!accessKeyId || !secretAccessKey || !endpoint || !bucket) {
    return null;
  }
  return { accessKeyId, secretAccessKey, endpoint, bucket };
}

/**
 * 签发 Cloudflare R2 私有桶直传预签名 URL，并同步登记对象归属。
 */
export const createUploadUrl = action({
  args: {
    scope: v.union(v.literal("avatar"), v.literal("cover"), v.literal("moment"), v.literal("chat")),
    mimeType: v.optional(v.string()),
    ext: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { scope, mimeType, ext },
  ): Promise<{ r2Key: string; uploadUrl: string; readUrl: string }> => {
    const me = await requireUserId(ctx);
    const cfg = getR2Config();
    if (!cfg) {
      throw new ConvexError({ code: "R2_NOT_CONFIGURED", message: "R2 存储未配置" });
    }
    const cleanExt = (ext || "bin").replace(/[^a-zA-Z0-9]/g, "").slice(0, 6) || "bin";
    const rand = crypto.randomBytes(8).toString("hex");
    const r2Key = `${scope}/${me}/${Date.now()}_${rand}.${cleanExt}`;

    await ctx.runMutation(internal.storage.internalRegisterR2Object, {
      ownerId: me,
      r2Key,
      scope,
      mimeType,
    });

    const uploadUrl = presignR2Url({
      method: "PUT",
      ...cfg,
      key: r2Key,
      expiresSec: 600,
    });
    const readUrl = presignR2Url({
      method: "GET",
      ...cfg,
      key: r2Key,
      expiresSec: 604800,
    });

    return { r2Key, uploadUrl, readUrl };
  },
});

/**
 * 校验访问权限（本人/公开头像封面/好友关系）后，签发 7 天有效的 R2 私有桶读取 URL。
 */
export const getDownloadUrl = action({
  args: { r2Key: v.string() },
  handler: async (ctx, { r2Key }): Promise<string | null> => {
    const me = await requireUserId(ctx);
    const cfg = getR2Config();
    if (!cfg) return null;

    const allowed: boolean = await ctx.runQuery(internal.storage.internalCanReadR2Key, {
      requesterId: me,
      r2Key,
    });
    if (!allowed) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权访问该媒体文件" });
    }

    return presignR2Url({
      method: "GET",
      ...cfg,
      key: r2Key,
      expiresSec: 604800,
    });
  },
});
