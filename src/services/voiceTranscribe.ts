import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';
import { uploadLocalUriToConvex } from './convexMedia';
import { downloadToSandbox, isLocalUri, normalizeFileUri, resolveLocalMedia } from './mediaCache';
import { getSignedUrl } from '../hooks/chat/useSignedMediaUrl';
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';

const TRANSCRIPT_CACHE_PREFIX = '@sync_voice_transcripts_v1_';

export interface PersistedVoiceTranscriptEntry {
  text: string;
  visible: boolean;
}

const TRANSCRIBE_ERROR_TEXT: Partial<Record<string, string>> = {
  UNAUTHORIZED: '登录状态已失效，请重新登录后再试',
  SERVER_CONFIG: '语音识别服务暂未配置',
  QUOTA_EXCEEDED: '今日语音转文字次数已达上限',
  PAYLOAD_TOO_LARGE: '语音文件过大，无法转换',
  TIMEOUT: '语音识别超时，请重试',
  UPSTREAM_TIMEOUT: '语音识别超时，请重试',
  UPSTREAM_ERROR: '识别失败，请重试',
  FORBIDDEN: '无权转写该语音',
};

function inferAudioMime(uri: string): string {
  const clean = String(uri || '').split('?')[0]!.split('#')[0]!;
  const ext = clean.includes('.') ? clean.split('.').pop()!.toLowerCase() : 'm4a';
  if (ext === 'aac') return 'audio/aac';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'mp3') return 'audio/mpeg';
  return 'audio/mp4';
}

function buildTranscriptCacheKey(
  userId: string | null | undefined,
  peerId: string | null | undefined,
): string | null {
  if (!userId || !peerId) return null;
  return `${TRANSCRIPT_CACHE_PREFIX}${userId}_${peerId}`;
}

// 按 cacheKey 串行化写入队列，杜绝并发转写两条语音时后写覆盖先写
const cacheWriteChains = new Map<string, Promise<void>>();

function enqueueCacheMutation(
  key: string,
  mutator: (
    current: Record<string, PersistedVoiceTranscriptEntry>,
  ) => Record<string, PersistedVoiceTranscriptEntry>,
): Promise<void> {
  const prev = cacheWriteChains.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const current = await readRawCacheMap(key);
      const updated = mutator(current);
      const trimmed = Object.entries(updated).slice(-200);
      await AsyncStorage.setItem(key, JSON.stringify(Object.fromEntries(trimmed)));
    })
    .catch(() => {});
  cacheWriteChains.set(key, next);
  return next;
}

async function readRawCacheMap(
  key: string,
): Promise<Record<string, PersistedVoiceTranscriptEntry>> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, PersistedVoiceTranscriptEntry> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) {
        // 向下兼容旧版纯字符串缓存格式
        clean[k] = { text: v, visible: true };
      } else if (v && typeof v === 'object') {
        const obj = v as { text?: unknown; visible?: unknown };
        if (typeof obj.text === 'string' && obj.text.trim()) {
          clean[k] = { text: obj.text, visible: obj.visible !== false };
        }
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export async function loadVoiceTranscriptsCache(
  userId: string | null | undefined,
  peerId: string | null | undefined,
): Promise<Record<string, PersistedVoiceTranscriptEntry>> {
  const key = buildTranscriptCacheKey(userId, peerId);
  if (!key) return {};
  return readRawCacheMap(key);
}

export function upsertVoiceTranscriptCache(
  userId: string | null | undefined,
  peerId: string | null | undefined,
  msgId: string,
  text: string,
  visible = true,
): Promise<void> {
  const key = buildTranscriptCacheKey(userId, peerId);
  if (!key || !msgId || !text.trim()) return Promise.resolve();
  return enqueueCacheMutation(key, (current) => ({
    ...current,
    [msgId]: { text, visible },
  }));
}

export function setVoiceTranscriptVisibilityCache(
  userId: string | null | undefined,
  peerId: string | null | undefined,
  msgId: string,
  visible: boolean,
): Promise<void> {
  const key = buildTranscriptCacheKey(userId, peerId);
  if (!key || !msgId) return Promise.resolve();
  return enqueueCacheMutation(key, (current) => {
    const existing = current[msgId];
    if (!existing) return current;
    return { ...current, [msgId]: { ...existing, visible } };
  });
}

export function removeVoiceTranscriptCache(
  userId: string | null | undefined,
  peerId: string | null | undefined,
  msgId: string,
): Promise<void> {
  const key = buildTranscriptCacheKey(userId, peerId);
  if (!key || !msgId) return Promise.resolve();
  return enqueueCacheMutation(key, (current) => {
    if (!current[msgId]) return current;
    const next = { ...current };
    delete next[msgId];
    return next;
  });
}

export type VoiceTranscribeResult =
  | { ok: true; text: string }
  | { ok: false; message: string };

/**
 * 将聊天室中已有的任意语音条（己方或对方、R2/Convex/本地沙盒/离线待重发）转为文字：
 * - 先探测所有可用本地路径（localUri / uri / 本地 mediaUrl / 沙盒缓存），未命中再静默下载到沙盒；
 * - 上传临时副本至 Convex Storage 并调用受鉴权的 `api.transcribe.transcribeAudio`（Groq Whisper），
 *   服务端在 `finally` 中仅清理该临时副本，绝不影响原聊天语音消息。
 */
export async function transcribeExistingVoiceMessage(
  msg: LocalChatMessage & { uri?: string | null },
): Promise<VoiceTranscribeResult> {
  if (!convexClient) {
    return { ok: false, message: '转写服务未连接' };
  }
  if (!convexClient.connectionState().isWebSocketConnected) {
    return { ok: false, message: '当前处于离线状态，联网后可转文字' };
  }

  // 1. 解析可用本地语音文件（覆盖 localUri / uri / 本地 mediaUrl / 沙盒）
  let localAudioUri: string | null = null;
  const localCandidates = [
    msg.localUri,
    msg.uri,
    isLocalUri(msg.mediaUrl) ? msg.mediaUrl : null,
  ];
  for (const rawCandidate of localCandidates) {
    if (!rawCandidate || !isLocalUri(rawCandidate)) continue;
    const normalized = normalizeFileUri(rawCandidate);
    try {
      if (normalized && new File(normalized).exists) {
        localAudioUri = normalized;
        break;
      }
    } catch {}
  }

  if (!localAudioUri && msg.id) {
    const resolved = await resolveLocalMedia(msg.id, 'audio');
    if (resolved) localAudioUri = normalizeFileUri(resolved);
  }

  if (!localAudioUri) {
    const rawPath = (msg.remotePath || msg.mediaUrl || msg.text || '')
      .replace(/^\[SYNC_AUDIO\]\s*/i, '')
      .trim();
    if (!rawPath || isLocalUri(rawPath)) {
      return { ok: false, message: '未找到语音文件，无法转换' };
    }
    let remoteUrl: string | null = rawPath;
    if (!/^https?:\/\//i.test(rawPath)) {
      remoteUrl = await getSignedUrl(rawPath);
    }
    if (!remoteUrl) {
      return { ok: false, message: '获取语音链接失败，请稍后重试' };
    }
    const downloaded = await downloadToSandbox(remoteUrl, msg.id, 'audio');
    if (!downloaded) {
      return { ok: false, message: '下载语音失败，请检查网络后重试' };
    }
    localAudioUri = normalizeFileUri(downloaded);
  }

  if (!localAudioUri) {
    return { ok: false, message: '未找到可用语音文件' };
  }

  // 2. 上传临时音频副本并调用受鉴权的 Groq Whisper 服务端转写
  try {
    const uploaded = await uploadLocalUriToConvex(
      localAudioUri,
      'chat',
      inferAudioMime(localAudioUri),
    );
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const data = await Promise.race([
      convexClient.action(api.transcribe.transcribeAudio, {
        storageId: uploaded.storageId,
        language: 'zh',
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject({ data: { code: 'UPSTREAM_TIMEOUT' } }), 28_000);
      }),
    ]).finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    });

    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    if (!text) {
      return { ok: false, message: '未识别到有效语音内容' };
    }
    return { ok: true, text };
  } catch (err) {
    const code = (err as { data?: { code?: string } } | null)?.data?.code ?? '';
    return {
      ok: false,
      message: TRANSCRIBE_ERROR_TEXT[code] || '转文字失败，请重试',
    };
  }
}
