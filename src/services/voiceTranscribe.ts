import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';
import { uploadLocalUriToConvex } from './convexMedia';
import { downloadToSandbox, isLocalUri, normalizeFileUri, resolveLocalMedia } from './mediaCache';
import { getSignedUrl } from '../hooks/chat/useSignedMediaUrl';
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';

const TRANSCRIPT_CACHE_PREFIX = '@sync_voice_transcripts_v1_';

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

function buildTranscriptCacheKey(userId: string | null | undefined, peerId: string | null | undefined): string | null {
  if (!userId || !peerId) return null;
  return `${TRANSCRIPT_CACHE_PREFIX}${userId}_${peerId}`;
}

export async function loadVoiceTranscriptsCache(
  userId: string | null | undefined,
  peerId: string | null | undefined,
): Promise<Record<string, string>> {
  const key = buildTranscriptCacheKey(userId, peerId);
  if (!key) return {};
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

export async function saveVoiceTranscriptCache(
  userId: string | null | undefined,
  peerId: string | null | undefined,
  map: Record<string, string>,
): Promise<void> {
  const key = buildTranscriptCacheKey(userId, peerId);
  if (!key) return;
  try {
    const entries = Object.entries(map).slice(-200);
    await AsyncStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

export type VoiceTranscribeResult =
  | { ok: true; text: string }
  | { ok: false; message: string };

/**
 * 将聊天室中已有的任意语音条（己方或对方、R2/Convex/本地沙盒）转为文字：
 * - 先复用本机沙盒缓存，未缓存时先静默下载到沙盒；
 * - 上传临时副本至 Convex Storage 并调用受鉴权的 `api.transcribe.transcribeAudio`（Groq Whisper），
 *   服务端在 `finally` 中仅清理该临时副本，绝不影响原聊天语音消息。
 */
export async function transcribeExistingVoiceMessage(
  msg: LocalChatMessage,
): Promise<VoiceTranscribeResult> {
  if (!convexClient) {
    return { ok: false, message: '转写服务未连接' };
  }
  if (!convexClient.connectionState().isWebSocketConnected) {
    return { ok: false, message: '当前处于离线状态，联网后可转文字' };
  }

  // 1. 解析可用本地语音文件
  let localAudioUri: string | null = null;
  const candidateLocal = msg.localUri ? normalizeFileUri(msg.localUri) : null;
  if (candidateLocal && isLocalUri(candidateLocal)) {
    try {
      if (new File(candidateLocal).exists) localAudioUri = candidateLocal;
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
    if (!rawPath) {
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
    const uploaded = await uploadLocalUriToConvex(localAudioUri, 'chat', inferAudioMime(localAudioUri));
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
