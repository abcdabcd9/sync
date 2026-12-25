// --- START OF FILE src/services/cinema/hlsParser.ts ---
// 纯 TypeScript HLS (.m3u8) 清单解析器（支持 Master 选最高码率、Media 分片、AES-128 密钥、fMP4 MAP、Discontinuity）

export interface HlsVariant {
  uri: string;
  bandwidth: number;
  resolution?: string;
}

export interface HlsKeyInfo {
  method: 'NONE' | 'AES-128';
  uri: string | null;
  iv: Uint8Array | null;
}

export interface HlsSegment {
  uri: string;
  duration: number;
  mediaSequence: number;
  key: HlsKeyInfo | null;
  mapUri: string | null;
  discontinuity: boolean;
}

export type ParsedM3U8 =
  | {
      type: 'master';
      variants: HlsVariant[];
      bestVariant: HlsVariant;
    }
  | {
      type: 'media';
      targetDuration: number;
      mediaSequence: number;
      segments: HlsSegment[];
      totalDuration: number;
      isFmp4: boolean;
    };

/**
 * 解析相对或绝对 URI（保留 query 参数）。
 */
export function resolveHlsUri(uri: string, baseUrl: string): string {
  const trimmed = uri.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    return new URL(trimmed, baseUrl).href;
  } catch {
    const slashIdx = baseUrl.lastIndexOf('/');
    const baseDir = slashIdx >= 0 ? baseUrl.slice(0, slashIdx + 1) : baseUrl;
    return `${baseDir}${trimmed}`;
  }
}

/**
 * 解析形如 `KEY1=VAL1,KEY2="VAL2"` 的属性列表。
 */
function parseAttributeList(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const key = match[1]?.toUpperCase();
    const val = match[3] !== undefined ? match[3] : (match[2] ?? '');
    if (key) attrs[key] = val.trim();
  }
  return attrs;
}

/**
 * 解析 16 字节十六进制 IV（如 `0x00000000000000000000000000000001`）。
 */
export function parseHexIv(hexRaw: string | undefined): Uint8Array | null {
  if (!hexRaw) return null;
  const cleaned = hexRaw.trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(cleaned)) return null;
  const padded = cleaned.padStart(32, '0').slice(-32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * 解析 M3U8 文本为 Master Playlist 或 Media Playlist。
 */
export function parseM3U8(content: string, baseUrl: string): ParsedM3U8 {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (!lines.some((line) => line.startsWith('#EXTM3U'))) {
    throw new Error('无效的 M3U8 清单（缺少 #EXTM3U 文件头）');
  }

  // 1) 判断是否为 Master Playlist
  if (lines.some((line) => line.startsWith('#EXT-X-STREAM-INF:'))) {
    const variants: HlsVariant[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const attrs = parseAttributeList(line.slice('#EXT-X-STREAM-INF:'.length));
      // 查找下一个非注释行作为子清单 URI
      let nextUri = '';
      for (let j = i + 1; j < lines.length; j += 1) {
        const candidate = lines[j]!;
        if (!candidate.startsWith('#')) {
          nextUri = candidate;
          i = j;
          break;
        }
      }
      if (!nextUri) continue;
      const resolved = resolveHlsUri(nextUri, baseUrl);
      if (!resolved) continue;
      const bw = parseInt(attrs.BANDWIDTH || '0', 10);
      variants.push({
        uri: resolved,
        bandwidth: Number.isFinite(bw) ? bw : 0,
        resolution: attrs.RESOLUTION,
      });
    }
    if (variants.length === 0) {
      throw new Error('主清单中未找到可用的视频清晰度流');
    }
    const sorted = [...variants].sort((a, b) => b.bandwidth - a.bandwidth);
    return {
      type: 'master',
      variants,
      bestVariant: sorted[0]!,
    };
  }

  // 2) Media Playlist
  let targetDuration = 10;
  let mediaSequence = 0;
  let currentKey: HlsKeyInfo | null = null;
  let currentMapUri: string | null = null;
  let pendingDuration: number | null = null;
  let pendingDiscontinuity = false;
  let seqIndex = 0;
  const segments: HlsSegment[] = [];

  for (const line of lines) {
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const val = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(val) && val > 0) targetDuration = val;
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const val = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10);
      if (Number.isFinite(val) && val >= 0) mediaSequence = val;
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-KEY:'.length));
      const method = (attrs.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = null;
      } else if (method === 'AES-128') {
        const keyUri = attrs.URI ? resolveHlsUri(attrs.URI, baseUrl) : null;
        if (!keyUri) {
          throw new Error('AES-128 加密清单缺少密钥 URI');
        }
        currentKey = {
          method: 'AES-128',
          uri: keyUri,
          iv: parseHexIv(attrs.IV),
        };
      } else {
        throw new Error(`暂不支持 ${method} 加密方式的视频下载`);
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        currentMapUri = resolveHlsUri(attrs.URI, baseUrl);
      }
      continue;
    }
    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      pendingDiscontinuity = true;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const body = line.slice('#EXTINF:'.length);
      const commaIdx = body.indexOf(',');
      const durStr = commaIdx >= 0 ? body.slice(0, commaIdx) : body;
      const dur = parseFloat(durStr);
      pendingDuration = Number.isFinite(dur) && dur >= 0 ? dur : 0;
      continue;
    }
    if (line.startsWith('#')) {
      continue;
    }

    // 分片 URI 行
    const resolved = resolveHlsUri(line, baseUrl);
    if (!resolved) continue;
    segments.push({
      uri: resolved,
      duration: pendingDuration ?? targetDuration,
      mediaSequence: mediaSequence + seqIndex,
      key: currentKey,
      mapUri: currentMapUri,
      discontinuity: pendingDiscontinuity,
    });
    seqIndex += 1;
    pendingDuration = null;
    pendingDiscontinuity = false;
  }

  if (segments.length === 0) {
    throw new Error('M3U8 清单中没有可下载的视频分片');
  }

  const totalDuration = segments.reduce((sum, seg) => sum + seg.duration, 0);
  const isFmp4 = segments.some((seg) => !!seg.mapUri);

  return {
    type: 'media',
    targetDuration,
    mediaSequence,
    segments,
    totalDuration,
    isFmp4,
  };
}
// --- END OF FILE src/services/cinema/hlsParser.ts ---
