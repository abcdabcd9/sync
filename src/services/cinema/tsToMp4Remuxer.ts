// --- START OF FILE src/services/cinema/tsToMp4Remuxer.ts ---
// 流式 MPEG-TS → 标准 MP4 (ISO BMFF) 无损转封装器（纯 TypeScript，零原生依赖）
//
// 特点：
//   1. 支持伪 PNG/GIF 混淆头自动跳过（向前扫描 0x47 + 188 字节同步步长）；
//   2. 完整解析 PAT / PMT、H.264/AVC (Annex-B → AVCC + SPS 分辨率解析) 与 AAC (ADTS → raw + AudioSpecificConfig)；
//   3. 支持 #EXT-X-DISCONTINUITY 时间戳平滑拼接与 B 帧 signed ctts (version 1)；
//   4. 边下边写 mdat（低内存占用，支持大电影），收尾回填 64-bit mdat largesize 并写入完整 moov（co64 偏移），
//      生成的 .mp4 同时兼容 iOS AVPlayer / Android ExoPlayer / 系统播放器，支持秒开与零卡顿随机快进。

export interface Mp4WriteSink {
  write(bytes: Uint8Array): Promise<void>;
  patchAt(offset: number, bytes: Uint8Array): Promise<void>;
}

export interface RemuxResult {
  durationSec: number;
  width: number;
  height: number;
  videoFrames: number;
  audioFrames: number;
  totalBytes: number;
}

interface VideoSampleMeta {
  size: number;
  offset: number;
  dts: number; // 90kHz normalized
  pts: number; // 90kHz normalized
  isKeyframe: boolean;
}

interface AudioSampleMeta {
  size: number;
  offset: number;
  dts: number; // audio sample-rate timescale
}

interface PesPacket {
  pts: number;
  dts: number;
  payload: Uint8Array;
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000,
  22050, 16000, 12000, 11025, 8000, 7350,
];

const VIDEO_TIMESCALE = 90000;
const MPEG_TS_WRAP = 0x200000000; // 2^33

// ---------------------------------------------------------------------------
// 二进制打包工具
// ---------------------------------------------------------------------------

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i += 1) total += chunks[i]!.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const c = chunks[i]!;
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function u32be(v: number): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = (v >>> 24) & 0xff;
  b[1] = (v >>> 16) & 0xff;
  b[2] = (v >>> 8) & 0xff;
  b[3] = v & 0xff;
  return b;
}

function i32be(v: number): Uint8Array {
  const b = new Uint8Array(4);
  const dv = new DataView(b.buffer);
  dv.setInt32(0, Math.round(v), false);
  return b;
}

function u64be(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const hi = Math.floor(v / 0x100000000);
  const lo = v >>> 0;
  b[0] = (hi >>> 24) & 0xff;
  b[1] = (hi >>> 16) & 0xff;
  b[2] = (hi >>> 8) & 0xff;
  b[3] = hi & 0xff;
  b[4] = (lo >>> 24) & 0xff;
  b[5] = (lo >>> 16) & 0xff;
  b[6] = (lo >>> 8) & 0xff;
  b[7] = lo & 0xff;
  return b;
}

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  let size = 8;
  for (let i = 0; i < parts.length; i += 1) size += parts[i]!.length;
  const out = new Uint8Array(size);
  out[0] = (size >>> 24) & 0xff;
  out[1] = (size >>> 16) & 0xff;
  out[2] = (size >>> 8) & 0xff;
  out[3] = size & 0xff;
  out[4] = type.charCodeAt(0) & 0xff;
  out[5] = type.charCodeAt(1) & 0xff;
  out[6] = type.charCodeAt(2) & 0xff;
  out[7] = type.charCodeAt(3) & 0xff;
  let pos = 8;
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i]!;
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  const vf = new Uint8Array([
    version & 0xff,
    (flags >>> 16) & 0xff,
    (flags >>> 8) & 0xff,
    flags & 0xff,
  ]);
  return box(type, vf, ...parts);
}

// ---------------------------------------------------------------------------
// H.264 SPS 分辨率解析（Exp-Golomb 位流读取）
// ---------------------------------------------------------------------------

function removeEmulationPreventionBytes(nal: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (let i = 0; i < nal.length; i += 1) {
    const byte = nal[i]!;
    if (zeros === 2 && byte === 0x03) {
      zeros = 0;
      continue;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return new Uint8Array(out);
}

class BitReader {
  private bitPos = 0;
  constructor(private readonly data: Uint8Array) {}
  readBit(): number {
    const byteIdx = this.bitPos >> 3;
    if (byteIdx >= this.data.length) return 0;
    const bit = (this.data[byteIdx]! >> (7 - (this.bitPos & 7))) & 1;
    this.bitPos += 1;
    return bit;
  }
  readBits(n: number): number {
    let val = 0;
    for (let i = 0; i < n; i += 1) val = (val << 1) | this.readBit();
    return val >>> 0;
  }
  readUE(): number {
    let zeros = 0;
    while (zeros < 32 && this.readBit() === 0) zeros += 1;
    if (zeros === 0) return 0;
    return ((1 << zeros) - 1 + this.readBits(zeros)) >>> 0;
  }
  readSE(): number {
    const code = this.readUE();
    return (code & 1) ? ((code + 1) >> 1) : -(code >> 1);
  }
  skipScalingList(size: number): void {
    let lastScale = 8;
    let nextScale = 8;
    for (let j = 0; j < size; j += 1) {
      if (nextScale !== 0) {
        const delta = this.readSE();
        nextScale = (lastScale + delta + 256) % 256;
      }
      lastScale = nextScale === 0 ? lastScale : nextScale;
    }
  }
}

export function parseH264SpsDimensions(spsNal: Uint8Array): { width: number; height: number } {
  try {
    const rbsp = removeEmulationPreventionBytes(spsNal.subarray(1));
    const br = new BitReader(rbsp);
    const profileIdc = br.readBits(8);
    br.readBits(8); // constraint flags + reserved
    br.readBits(8); // level_idc
    br.readUE(); // seq_parameter_set_id

    let chromaFormatIdc = 1;
    if (
      profileIdc === 100 || profileIdc === 110 || profileIdc === 122 ||
      profileIdc === 244 || profileIdc === 44 || profileIdc === 83 ||
      profileIdc === 86 || profileIdc === 118 || profileIdc === 128 ||
      profileIdc === 138 || profileIdc === 139 || profileIdc === 134
    ) {
      chromaFormatIdc = br.readUE();
      if (chromaFormatIdc === 3) br.readBits(1);
      br.readUE(); // bit_depth_luma_minus8
      br.readUE(); // bit_depth_chroma_minus8
      br.readBits(1); // qpprime_y_zero_transform_bypass_flag
      const seqScalingMatrixPresent = br.readBits(1);
      if (seqScalingMatrixPresent) {
        const count = chromaFormatIdc !== 3 ? 8 : 12;
        for (let i = 0; i < count; i += 1) {
          if (br.readBits(1)) br.skipScalingList(i < 6 ? 16 : 64);
        }
      }
    }

    br.readUE(); // log2_max_frame_num_minus4
    const picOrderCntType = br.readUE();
    if (picOrderCntType === 0) {
      br.readUE();
    } else if (picOrderCntType === 1) {
      br.readBits(1);
      br.readSE();
      br.readSE();
      const numRef = br.readUE();
      for (let i = 0; i < numRef; i += 1) br.readSE();
    }
    br.readUE(); // max_num_ref_frames
    br.readBits(1); // gaps_in_frame_num_value_allowed_flag
    const picWidthInMbsMinus1 = br.readUE();
    const picHeightInMapUnitsMinus1 = br.readUE();
    const frameMbsOnlyFlag = br.readBits(1);
    if (!frameMbsOnlyFlag) br.readBits(1);
    br.readBits(1); // direct_8x8_inference_flag

    let cropLeft = 0;
    let cropRight = 0;
    let cropTop = 0;
    let cropBottom = 0;
    if (br.readBits(1)) {
      cropLeft = br.readUE();
      cropRight = br.readUE();
      cropTop = br.readUE();
      cropBottom = br.readUE();
    }

    const subWidthC = chromaFormatIdc === 1 || chromaFormatIdc === 2 ? 2 : 1;
    const subHeightC = chromaFormatIdc === 1 ? 2 : 1;
    const cropUnitX = chromaFormatIdc === 0 ? 1 : subWidthC;
    const cropUnitY = (chromaFormatIdc === 0 ? 1 : subHeightC) * (2 - frameMbsOnlyFlag);

    const width = (picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX;
    const height = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16 - (cropTop + cropBottom) * cropUnitY;
    if (width > 0 && height > 0 && width <= 7680 && height <= 4320) {
      return { width, height };
    }
  } catch {
    // 解析失败回退默认 1280x720
  }
  return { width: 1280, height: 720 };
}

// ---------------------------------------------------------------------------
// Annex-B NAL 分割 & ADTS AAC 帧解析
// ---------------------------------------------------------------------------

function splitAnnexBNalUnits(data: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  const len = data.length;
  let i = 0;

  const findStartCode = (from: number): { pos: number; scLen: number } | null => {
    for (let p = from; p <= len - 3; p += 1) {
      if (data[p] === 0 && data[p + 1] === 0) {
        if (data[p + 2] === 1) return { pos: p, scLen: 3 };
        if (p + 3 < len && data[p + 2] === 0 && data[p + 3] === 1) return { pos: p, scLen: 4 };
      }
    }
    return null;
  };

  let cur = findStartCode(i);
  while (cur) {
    const start = cur.pos + cur.scLen;
    const next = findStartCode(start);
    const end = next ? next.pos : len;
    if (end > start) {
      nals.push(data.subarray(start, end));
    }
    cur = next;
  }
  return nals;
}

interface ParsedAdtsFrame {
  objectType: number;
  freqIndex: number;
  channelConfig: number;
  sampleRate: number;
  rawFrame: Uint8Array;
}

function parseAdtsFrames(data: Uint8Array): ParsedAdtsFrame[] {
  const frames: ParsedAdtsFrame[] = [];
  let i = 0;
  const len = data.length;
  while (i + 7 <= len) {
    if (data[i] !== 0xff || (data[i + 1]! & 0xf0) !== 0xf0) {
      i += 1;
      continue;
    }
    const protectionAbsent = data[i + 1]! & 0x01;
    const headerLen = protectionAbsent ? 7 : 9;
    const profile = (data[i + 2]! >> 6) & 0x03;
    const freqIndex = (data[i + 2]! >> 2) & 0x0f;
    const channelConfig = ((data[i + 2]! & 0x01) << 2) | ((data[i + 3]! >> 6) & 0x03);
    const frameLength =
      ((data[i + 3]! & 0x03) << 11) |
      (data[i + 4]! << 3) |
      ((data[i + 5]! >> 5) & 0x07);

    if (frameLength <= headerLen || i + frameLength > len) {
      i += 1;
      continue;
    }
    const sampleRate = AAC_SAMPLE_RATES[freqIndex] ?? 44100;
    frames.push({
      objectType: profile + 1,
      freqIndex,
      channelConfig: channelConfig || 2,
      sampleRate,
      rawFrame: data.subarray(i + headerLen, i + frameLength),
    });
    i += frameLength;
  }
  return frames;
}

// ---------------------------------------------------------------------------
// MPEG-TS 解复用（单分片）
// ---------------------------------------------------------------------------

function findTsSyncOffset(buf: Uint8Array): number {
  const maxScan = Math.min(buf.length - 188, 2048);
  for (let i = 0; i <= maxScan; i += 1) {
    if (buf[i] !== 0x47) continue;
    const next1 = i + 188 < buf.length ? buf[i + 188] === 0x47 : true;
    const next2 = i + 376 < buf.length ? buf[i + 376] === 0x47 : true;
    if (next1 && next2) return i;
  }
  return -1;
}

function readMpegTimestamp(buf: Uint8Array, off: number): number {
  const p0 = (buf[off]! & 0x0e) * 0x20000000; // bits 32..30
  const p1 = (buf[off + 1]! << 22) >>> 0;
  const p2 = ((buf[off + 2]! & 0xfe) << 14) >>> 0;
  const p3 = (buf[off + 3]! << 7) >>> 0;
  const p4 = (buf[off + 4]! >> 1) & 0x7f;
  return p0 + p1 + p2 + p3 + p4;
}

function parsePesBuffer(chunks: Uint8Array[]): PesPacket | null {
  if (chunks.length === 0) return null;
  const full = chunks.length === 1 ? chunks[0]! : concatBytes(chunks);
  if (full.length < 9) return null;
  if (full[0] !== 0x00 || full[1] !== 0x00 || full[2] !== 0x01) return null;
  const flags = full[7]!;
  const headerDataLen = full[8]!;
  const payloadOffset = 9 + headerDataLen;
  if (payloadOffset > full.length) return null;
  let pts = 0;
  let dts = 0;
  const ptsDtsFlags = (flags >> 6) & 0x03;
  if (ptsDtsFlags === 2 && full.length >= 14) {
    pts = readMpegTimestamp(full, 9);
    dts = pts;
  } else if (ptsDtsFlags === 3 && full.length >= 19) {
    pts = readMpegTimestamp(full, 9);
    dts = readMpegTimestamp(full, 14);
  }
  return {
    pts,
    dts,
    payload: full.subarray(payloadOffset),
  };
}

interface DemuxedSegment {
  videoPackets: PesPacket[];
  audioPackets: PesPacket[];
}

function demuxTsSegment(buf: Uint8Array): DemuxedSegment {
  const syncOffset = findTsSyncOffset(buf);
  if (syncOffset < 0) {
    return { videoPackets: [], audioPackets: [] };
  }

  let pmtPid = -1;
  let videoPid = -1;
  let audioPid = -1;
  let videoChunks: Uint8Array[] = [];
  let audioChunks: Uint8Array[] = [];
  const videoPackets: PesPacket[] = [];
  const audioPackets: PesPacket[] = [];

  const flushVideo = () => {
    const pkt = parsePesBuffer(videoChunks);
    if (pkt) videoPackets.push(pkt);
    videoChunks = [];
  };
  const flushAudio = () => {
    const pkt = parsePesBuffer(audioChunks);
    if (pkt) audioPackets.push(pkt);
    audioChunks = [];
  };

  for (let pos = syncOffset; pos + 188 <= buf.length; pos += 188) {
    if (buf[pos] !== 0x47) continue;
    const pusi = (buf[pos + 1]! & 0x40) !== 0;
    const pid = ((buf[pos + 1]! & 0x1f) << 8) | buf[pos + 2]!;
    const afc = (buf[pos + 3]! >> 4) & 0x03;
    if ((afc & 0x01) === 0) continue; // no payload

    let off = pos + 4;
    if (afc === 3) {
      const afLen = buf[off]!;
      off += 1 + afLen;
    }
    const packetEnd = pos + 188;
    if (off >= packetEnd) continue;

    if (pid === 0) {
      // PAT
      let p = off;
      if (pusi) p += 1 + buf[p]!;
      if (p + 12 <= packetEnd) {
        const sectionLen = ((buf[p + 1]! & 0x0f) << 8) | buf[p + 2]!;
        const end = Math.min(packetEnd, p + 3 + sectionLen - 4);
        for (let k = p + 8; k + 4 <= end; k += 4) {
          const progNum = (buf[k]! << 8) | buf[k + 1]!;
          if (progNum !== 0) {
            pmtPid = ((buf[k + 2]! & 0x1f) << 8) | buf[k + 3]!;
            break;
          }
        }
      }
      continue;
    }

    if (pid === pmtPid && pmtPid > 0) {
      // PMT
      let p = off;
      if (pusi) p += 1 + buf[p]!;
      if (p + 12 <= packetEnd) {
        const sectionLen = ((buf[p + 1]! & 0x0f) << 8) | buf[p + 2]!;
        const progInfoLen = ((buf[p + 10]! & 0x0f) << 8) | buf[p + 11]!;
        const end = Math.min(packetEnd, p + 3 + sectionLen - 4);
        let k = p + 12 + progInfoLen;
        while (k + 5 <= end) {
          const streamType = buf[k]!;
          const elemPid = ((buf[k + 1]! & 0x1f) << 8) | buf[k + 2]!;
          const esInfoLen = ((buf[k + 3]! & 0x0f) << 8) | buf[k + 4]!;
          if (streamType === 0x1b && videoPid < 0) videoPid = elemPid; // H.264/AVC
          else if (streamType === 0x0f && audioPid < 0) audioPid = elemPid; // AAC ADTS
          k += 5 + esInfoLen;
        }
      }
      continue;
    }

    if (pid === videoPid && videoPid > 0) {
      if (pusi && videoChunks.length > 0) flushVideo();
      videoChunks.push(buf.subarray(off, packetEnd));
    } else if (pid === audioPid && audioPid > 0) {
      if (pusi && audioChunks.length > 0) flushAudio();
      audioChunks.push(buf.subarray(off, packetEnd));
    }
  }

  flushVideo();
  flushAudio();
  return { videoPackets, audioPackets };
}

// ---------------------------------------------------------------------------
// 流式 MP4 封装器
// ---------------------------------------------------------------------------

export class StreamingMp4Muxer {
  private writtenBytes = 0;
  private mdatHeaderOffset = 0;
  private mdatPayloadBytes = 0;
  private initialized = false;

  private sps: Uint8Array | null = null;
  private pps: Uint8Array | null = null;
  private width = 1280;
  private height = 720;

  private audioConfig: { objectType: number; freqIndex: number; channelConfig: number; sampleRate: number } | null = null;

  private videoSamples: VideoSampleMeta[] = [];
  private audioSamples: AudioSampleMeta[] = [];

  // 时间戳归一化基准（90kHz）
  private basePts: number | null = null;
  private videoTimelineOffset = 0;
  private lastRawVideoDts: number | null = null;
  private lastNormVideoDts = 0;

  private audioTimelineOffset = 0;
  private lastRawAudioPts: number | null = null;
  private nextAudioSampleDts = 0;

  constructor(private readonly sink: Mp4WriteSink) {}

  async start(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    // ftyp box: isom / iso2 / avc1 / mp41
    const ftyp = box(
      'ftyp',
      asciiBytes('isom'),
      u32be(512),
      asciiBytes('isom'),
      asciiBytes('iso2'),
      asciiBytes('avc1'),
      asciiBytes('mp41'),
    );
    await this.writeChunk(ftyp);

    // 16-byte extended mdat header: size=1, 'mdat', largesize(64-bit, patched in finalize)
    this.mdatHeaderOffset = this.writtenBytes;
    const mdatHeader = concatBytes([u32be(1), asciiBytes('mdat'), u64be(16)]);
    await this.writeChunk(mdatHeader);
  }

  private async writeChunk(bytes: Uint8Array): Promise<void> {
    if (bytes.length === 0) return;
    await this.sink.write(bytes);
    this.writtenBytes += bytes.length;
  }

  private unwrap90k(raw: number, prevRaw: number | null): number {
    if (prevRaw === null) return raw;
    let delta = raw - prevRaw;
    if (delta < -MPEG_TS_WRAP / 2) delta += MPEG_TS_WRAP;
    else if (delta > MPEG_TS_WRAP / 2) delta -= MPEG_TS_WRAP;
    return prevRaw + delta;
  }

  async appendTsSegment(tsBytes: Uint8Array, options?: { discontinuity?: boolean }): Promise<void> {
    if (!this.initialized) await this.start();
    const { videoPackets, audioPackets } = demuxTsSegment(tsBytes);
    if (videoPackets.length === 0 && audioPackets.length === 0) return;

    const discontinuity = options?.discontinuity === true;
    if (discontinuity && this.videoSamples.length > 0) {
      // 跨不连续点：将新段起始时间戳平滑衔接至前一段末尾
      const firstVid = videoPackets[0];
      const firstAud = audioPackets[0];
      if (firstVid) {
        const expectedNextDts = this.lastNormVideoDts + 3600; // ~40ms 步进
        this.videoTimelineOffset = expectedNextDts - firstVid.dts;
        this.lastRawVideoDts = firstVid.dts;
      }
      if (firstAud && this.audioConfig) {
        const curAudio90k = Math.round((this.nextAudioSampleDts / this.audioConfig.sampleRate) * VIDEO_TIMESCALE);
        this.audioTimelineOffset = curAudio90k - firstAud.pts;
        this.lastRawAudioPts = firstAud.pts;
      }
    }

    // 首次确定全局基准时间戳（取首包最小 DTS/PTS）
    if (this.basePts === null) {
      let minTs = Number.POSITIVE_INFINITY;
      if (videoPackets[0]) minTs = Math.min(minTs, videoPackets[0].dts, videoPackets[0].pts);
      if (audioPackets[0]) minTs = Math.min(minTs, audioPackets[0].pts);
      this.basePts = Number.isFinite(minTs) ? minTs : 0;
      this.videoTimelineOffset = -this.basePts;
      this.audioTimelineOffset = -this.basePts;
    }

    const mdatBatch: Uint8Array[] = [];
    let batchCursor = this.writtenBytes;

    // 1) 视频样本转换（Annex-B → 4-byte length-prefixed AVCC）
    for (let i = 0; i < videoPackets.length; i += 1) {
      const pkt = videoPackets[i]!;
      const nals = splitAnnexBNalUnits(pkt.payload);
      const sampleParts: Uint8Array[] = [];
      let sampleSize = 0;
      let isKeyframe = false;

      for (let n = 0; n < nals.length; n += 1) {
        const nal = nals[n]!;
        if (nal.length === 0) continue;
        const nalType = nal[0]! & 0x1f;
        if (nalType === 7) {
          if (!this.sps) {
            this.sps = new Uint8Array(nal);
            const dims = parseH264SpsDimensions(this.sps);
            this.width = dims.width;
            this.height = dims.height;
          }
          continue;
        }
        if (nalType === 8) {
          if (!this.pps) this.pps = new Uint8Array(nal);
          continue;
        }
        if (nalType === 9 || nalType === 12) continue; // AUD / Filler
        if (nalType === 5) isKeyframe = true;
        sampleParts.push(u32be(nal.length), nal);
        sampleSize += 4 + nal.length;
      }

      if (sampleSize === 0) continue;

      const unwrappedDts = this.unwrap90k(pkt.dts, this.lastRawVideoDts);
      const ptsDiff = pkt.pts - pkt.dts;
      const adjustedPtsDiff =
        ptsDiff < -MPEG_TS_WRAP / 2
          ? ptsDiff + MPEG_TS_WRAP
          : ptsDiff > MPEG_TS_WRAP / 2
            ? ptsDiff - MPEG_TS_WRAP
            : ptsDiff;
      this.lastRawVideoDts = unwrappedDts;

      let normDts = unwrappedDts + this.videoTimelineOffset;
      if (this.videoSamples.length > 0 && normDts <= this.lastNormVideoDts) {
        normDts = this.lastNormVideoDts + 1;
      }
      const normPts = normDts + adjustedPtsDiff;
      this.lastNormVideoDts = normDts;

      this.videoSamples.push({
        size: sampleSize,
        offset: batchCursor,
        dts: normDts,
        pts: normPts,
        isKeyframe,
      });

      for (let k = 0; k < sampleParts.length; k += 1) {
        mdatBatch.push(sampleParts[k]!);
      }
      batchCursor += sampleSize;
    }

    // 2) 音频样本提取（ADTS → raw AAC frame）
    for (let i = 0; i < audioPackets.length; i += 1) {
      const pkt = audioPackets[i]!;
      const frames = parseAdtsFrames(pkt.payload);
      if (frames.length === 0) continue;

      if (!this.audioConfig) {
        const first = frames[0]!;
        this.audioConfig = {
          objectType: first.objectType,
          freqIndex: first.freqIndex,
          channelConfig: first.channelConfig,
          sampleRate: first.sampleRate,
        };
      }

      const unwrappedPts = this.unwrap90k(pkt.pts, this.lastRawAudioPts);
      this.lastRawAudioPts = unwrappedPts;
      const normPts90k = Math.max(0, unwrappedPts + this.audioTimelineOffset);
      const pktDtsInSamples = Math.round((normPts90k / VIDEO_TIMESCALE) * this.audioConfig.sampleRate);

      // 音频时钟与包 PTS 偏差较大时对齐，否则连续步进 1024 采样避免细碎爆音
      if (this.audioSamples.length === 0 || Math.abs(pktDtsInSamples - this.nextAudioSampleDts) > this.audioConfig.sampleRate * 0.2) {
        this.nextAudioSampleDts = Math.max(this.nextAudioSampleDts, pktDtsInSamples);
      }

      for (let f = 0; f < frames.length; f += 1) {
        const frame = frames[f]!;
        this.audioSamples.push({
          size: frame.rawFrame.length,
          offset: batchCursor,
          dts: this.nextAudioSampleDts,
        });
        this.nextAudioSampleDts += 1024;
        mdatBatch.push(frame.rawFrame);
        batchCursor += frame.rawFrame.length;
      }
    }

    // 整段一次性写入磁盘，减少跨原生桥 I/O 次数
    if (mdatBatch.length > 0) {
      const combined = concatBytes(mdatBatch);
      await this.writeChunk(combined);
      this.mdatPayloadBytes += combined.length;
    }
  }

  async finalize(): Promise<RemuxResult> {
    if (!this.initialized) {
      throw new Error('封装器尚未写入任何数据');
    }
    if (this.videoSamples.length === 0 && this.audioSamples.length === 0) {
      throw new Error('未在 TS 分片中解析到可封装的 H.264 / AAC 轨道');
    }

    // 1) 回填 mdat 64-bit largesize（header 16B + payload）
    const totalMdatSize = 16 + this.mdatPayloadBytes;
    await this.sink.patchAt(this.mdatHeaderOffset + 8, u64be(totalMdatSize));

    // 2) 计算总时长（90kHz 基准）
    const videoDuration90k = this.computeVideoDuration90k();
    const audioDurationSamples = this.audioSamples.length * 1024;
    const audioDuration90k = this.audioConfig
      ? Math.round((audioDurationSamples / this.audioConfig.sampleRate) * VIDEO_TIMESCALE)
      : 0;
    const movieDuration90k = Math.max(videoDuration90k, audioDuration90k, 1);

    // 3) 构造 moov box
    const tracks: Uint8Array[] = [];
    let nextTrackId = 1;
    if (this.videoSamples.length > 0 && this.sps && this.pps) {
      tracks.push(this.buildVideoTrak(nextTrackId, videoDuration90k));
      nextTrackId += 1;
    }
    if (this.audioSamples.length > 0 && this.audioConfig) {
      tracks.push(this.buildAudioTrak(nextTrackId, audioDuration90k, audioDurationSamples));
      nextTrackId += 1;
    }
    if (tracks.length === 0) {
      throw new Error('缺少 SPS/PPS 或有效音视频轨道，无法生成标准 MP4');
    }

    const mvhd = this.buildMvhd(movieDuration90k, nextTrackId);
    const moov = box('moov', mvhd, ...tracks);
    await this.writeChunk(moov);

    return {
      durationSec: movieDuration90k / VIDEO_TIMESCALE,
      width: this.width,
      height: this.height,
      videoFrames: this.videoSamples.length,
      audioFrames: this.audioSamples.length,
      totalBytes: this.writtenBytes,
    };
  }

  private computeVideoDuration90k(): number {
    const n = this.videoSamples.length;
    if (n === 0) return 0;
    if (n === 1) return 3600;
    const lastDelta = Math.max(1, this.videoSamples[n - 1]!.dts - this.videoSamples[n - 2]!.dts);
    return Math.max(1, this.videoSamples[n - 1]!.dts - this.videoSamples[0]!.dts + lastDelta);
  }

  private buildMvhd(duration90k: number, nextTrackId: number): Uint8Array {
    // version 0 mvhd (96 bytes payload)
    const buf = new Uint8Array(96);
    const dv = new DataView(buf.buffer);
    dv.setUint32(8, VIDEO_TIMESCALE, false);
    dv.setUint32(12, Math.min(0xffffffff, duration90k), false);
    dv.setUint32(16, 0x00010000, false); // rate 1.0
    dv.setUint16(20, 0x0100, false); // volume 1.0
    // unity matrix at offset 32 (36 bytes)
    dv.setUint32(32, 0x00010000, false);
    dv.setUint32(48, 0x00010000, false);
    dv.setUint32(64, 0x40000000, false);
    dv.setUint32(92, nextTrackId, false);
    return fullBox('mvhd', 0, 0, buf);
  }

  private buildTkhd(trackId: number, duration90k: number, width: number, height: number, isAudio: boolean): Uint8Array {
    // version 0 tkhd (80 bytes payload), flags = 3 (enabled + in_movie)
    const buf = new Uint8Array(80);
    const dv = new DataView(buf.buffer);
    dv.setUint32(8, trackId, false);
    dv.setUint32(16, Math.min(0xffffffff, duration90k), false);
    if (isAudio) dv.setUint16(32, 0x0100, false); // volume 1.0
    // unity matrix at offset 36
    dv.setUint32(36, 0x00010000, false);
    dv.setUint32(52, 0x00010000, false);
    dv.setUint32(68, 0x40000000, false);
    if (!isAudio) {
      dv.setUint32(72, (width & 0xffff) << 16, false);
      dv.setUint32(76, (height & 0xffff) << 16, false);
    }
    return fullBox('tkhd', 0, 3, buf);
  }

  private buildMdhd(timescale: number, duration: number): Uint8Array {
    const buf = new Uint8Array(20);
    const dv = new DataView(buf.buffer);
    dv.setUint32(8, timescale, false);
    dv.setUint32(12, Math.min(0xffffffff, Math.max(1, duration)), false);
    dv.setUint16(16, 0x55c4, false); // 'und'
    return fullBox('mdhd', 0, 0, buf);
  }

  private buildHdlr(handlerType: 'vide' | 'soun', name: string): Uint8Array {
    const header = new Uint8Array(20);
    header.set(asciiBytes(handlerType), 4);
    return fullBox('hdlr', 0, 0, header, asciiBytes(`${name}\0`));
  }

  private buildDinf(): Uint8Array {
    const urlBox = fullBox('url ', 0, 1);
    const dref = fullBox('dref', 0, 0, u32be(1), urlBox);
    return box('dinf', dref);
  }

  private buildStts(deltas: number[]): Uint8Array {
    const entries: [number, number][] = [];
    for (let i = 0; i < deltas.length; i += 1) {
      const d = Math.max(1, Math.round(deltas[i]!));
      const last = entries[entries.length - 1];
      if (last && last[1] === d) last[0] += 1;
      else entries.push([1, d]);
    }
    const payload = new Uint8Array(4 + entries.length * 8);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, entries.length, false);
    for (let i = 0; i < entries.length; i += 1) {
      dv.setUint32(4 + i * 8, entries[i]![0], false);
      dv.setUint32(8 + i * 8, entries[i]![1], false);
    }
    return fullBox('stts', 0, 0, payload);
  }

  private buildCtts(offsets: number[]): Uint8Array | null {
    const hasNonZero = offsets.some((o) => o !== 0);
    if (!hasNonZero) return null;
    const entries: [number, number][] = [];
    for (let i = 0; i < offsets.length; i += 1) {
      const o = Math.round(offsets[i]!);
      const last = entries[entries.length - 1];
      if (last && last[1] === o) last[0] += 1;
      else entries.push([1, o]);
    }
    const payload = new Uint8Array(4 + entries.length * 8);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, entries.length, false);
    for (let i = 0; i < entries.length; i += 1) {
      dv.setUint32(4 + i * 8, entries[i]![0], false);
      dv.setInt32(8 + i * 8, entries[i]![1], false);
    }
    // version 1 supports signed int32 offsets for B-frames
    return fullBox('ctts', 1, 0, payload);
  }

  private buildStss(keyframeIndices1Based: number[]): Uint8Array {
    const payload = new Uint8Array(4 + keyframeIndices1Based.length * 4);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, keyframeIndices1Based.length, false);
    for (let i = 0; i < keyframeIndices1Based.length; i += 1) {
      dv.setUint32(4 + i * 4, keyframeIndices1Based[i]!, false);
    }
    return fullBox('stss', 0, 0, payload);
  }

  private buildStscAndCo64(offsets: number[], sizes: number[]): { stsc: Uint8Array; co64: Uint8Array } {
    // 合并相邻连续样本为 chunk，极大缩小 co64/stsc 体积
    const chunkOffsets: number[] = [];
    const chunkSampleCounts: number[] = [];
    for (let i = 0; i < offsets.length; i += 1) {
      const off = offsets[i]!;
      const sz = sizes[i]!;
      if (i > 0 && off === offsets[i - 1]! + sizes[i - 1]!) {
        chunkSampleCounts[chunkSampleCounts.length - 1] = chunkSampleCounts[chunkSampleCounts.length - 1]! + 1;
      } else {
        chunkOffsets.push(off);
        chunkSampleCounts.push(1);
      }
      void sz;
    }

    // stsc run-length encode
    const stscEntries: [number, number, number][] = [];
    let prevCount = -1;
    for (let c = 0; c < chunkSampleCounts.length; c += 1) {
      const cnt = chunkSampleCounts[c]!;
      if (cnt !== prevCount) {
        stscEntries.push([c + 1, cnt, 1]);
        prevCount = cnt;
      }
    }
    const stscBuf = new Uint8Array(4 + stscEntries.length * 12);
    const stscDv = new DataView(stscBuf.buffer);
    stscDv.setUint32(0, stscEntries.length, false);
    for (let i = 0; i < stscEntries.length; i += 1) {
      stscDv.setUint32(4 + i * 12, stscEntries[i]![0], false);
      stscDv.setUint32(8 + i * 12, stscEntries[i]![1], false);
      stscDv.setUint32(12 + i * 12, stscEntries[i]![2], false);
    }

    const co64Parts: Uint8Array[] = [u32be(chunkOffsets.length)];
    for (let i = 0; i < chunkOffsets.length; i += 1) {
      co64Parts.push(u64be(chunkOffsets[i]!));
    }
    return {
      stsc: fullBox('stsc', 0, 0, stscBuf),
      co64: fullBox('co64', 0, 0, ...co64Parts),
    };
  }

  private buildStsz(sizes: number[]): Uint8Array {
    const buf = new Uint8Array(8 + sizes.length * 4);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0, false); // sample_size = 0 (variable)
    dv.setUint32(4, sizes.length, false);
    for (let i = 0; i < sizes.length; i += 1) {
      dv.setUint32(8 + i * 4, sizes[i]!, false);
    }
    return fullBox('stsz', 0, 0, buf);
  }

  private buildAvcC(): Uint8Array {
    const sps = this.sps!;
    const pps = this.pps!;
    const profile = sps.length > 1 ? sps[1]! : 0x64;
    const compat = sps.length > 2 ? sps[2]! : 0x00;
    const level = sps.length > 3 ? sps[3]! : 0x1f;
    const header = new Uint8Array([
      1, profile, compat, level, 0xff, // lengthSizeMinusOne = 3 (4-byte NAL length)
      0xe1, (sps.length >> 8) & 0xff, sps.length & 0xff,
    ]);
    const ppsHeader = new Uint8Array([
      1, (pps.length >> 8) & 0xff, pps.length & 0xff,
    ]);
    return box('avcC', header, sps, ppsHeader, pps);
  }

  private buildVideoTrak(trackId: number, duration90k: number): Uint8Array {
    const samples = this.videoSamples;
    const deltas: number[] = [];
    const ctsOffsets: number[] = [];
    const sizes: number[] = [];
    const offsets: number[] = [];
    const keyframes: number[] = [];

    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]!;
      const next = samples[i + 1];
      const delta = next
        ? Math.max(1, next.dts - s.dts)
        : (deltas.length > 0 ? deltas[deltas.length - 1]! : 3600);
      deltas.push(delta);
      ctsOffsets.push(s.pts - s.dts);
      sizes.push(s.size);
      offsets.push(s.offset);
      if (s.isKeyframe || i === 0) keyframes.push(i + 1);
    }

    // VisualSampleEntry ('avc1')
    const avc1Header = new Uint8Array(78);
    const dv = new DataView(avc1Header.buffer);
    dv.setUint16(6, 1, false); // data_reference_index = 1
    dv.setUint16(24, this.width, false);
    dv.setUint16(26, this.height, false);
    dv.setUint32(28, 0x00480000, false); // horizresolution 72 dpi
    dv.setUint32(32, 0x00480000, false); // vertresolution 72 dpi
    dv.setUint16(40, 1, false); // frame_count
    dv.setUint16(74, 0x0018, false); // depth 24
    dv.setInt16(76, -1, false); // pre_defined = -1

    const avc1 = box('avc1', avc1Header, this.buildAvcC());
    const stsd = fullBox('stsd', 0, 0, u32be(1), avc1);
    const stts = this.buildStts(deltas);
    const ctts = this.buildCtts(ctsOffsets);
    const stss = this.buildStss(keyframes);
    const { stsc, co64 } = this.buildStscAndCo64(offsets, sizes);
    const stsz = this.buildStsz(sizes);

    const stblChildren = ctts
      ? [stsd, stts, ctts, stss, stsc, stsz, co64]
      : [stsd, stts, stss, stsc, stsz, co64];
    const stbl = box('stbl', ...stblChildren);
    const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));
    const minf = box('minf', vmhd, this.buildDinf(), stbl);
    const mdia = box(
      'mdia',
      this.buildMdhd(VIDEO_TIMESCALE, duration90k),
      this.buildHdlr('vide', 'VideoHandler'),
      minf,
    );
    return box('trak', this.buildTkhd(trackId, duration90k, this.width, this.height, false), mdia);
  }

  private buildEsds(): Uint8Array {
    const cfg = this.audioConfig!;
    const asc0 = ((cfg.objectType & 0x1f) << 3) | ((cfg.freqIndex & 0x0e) >> 1);
    const asc1 = ((cfg.freqIndex & 0x01) << 7) | ((cfg.channelConfig & 0x0f) << 3);
    const esdsPayload = new Uint8Array([
      0x03, 0x19, // ES_DescrTag, len=25
      0x00, 0x02, // ES_ID
      0x00,       // flags
      0x04, 0x11, // DecoderConfigDescrTag, len=17
      0x40,       // objectTypeIndication = MPEG-4 Audio (AAC)
      0x15,       // streamType = Audio
      0x00, 0x00, 0x00, // bufferSizeDB
      0x00, 0x01, 0xf4, 0x00, // maxBitrate (~128kbps)
      0x00, 0x01, 0xf4, 0x00, // avgBitrate
      0x05, 0x02, // DecSpecificInfoTag, len=2
      asc0, asc1, // AudioSpecificConfig
      0x06, 0x01, 0x02, // SLConfigDescrTag
    ]);
    return fullBox('esds', 0, 0, esdsPayload);
  }

  private buildAudioTrak(trackId: number, duration90k: number, durationSamples: number): Uint8Array {
    const cfg = this.audioConfig!;
    const samples = this.audioSamples;
    const deltas = new Array<number>(samples.length).fill(1024);
    const sizes: number[] = [];
    const offsets: number[] = [];
    for (let i = 0; i < samples.length; i += 1) {
      sizes.push(samples[i]!.size);
      offsets.push(samples[i]!.offset);
    }

    // AudioSampleEntry ('mp4a')
    const mp4aHeader = new Uint8Array(28);
    const dv = new DataView(mp4aHeader.buffer);
    dv.setUint16(6, 1, false); // data_reference_index = 1
    dv.setUint16(16, cfg.channelConfig, false); // channelcount
    dv.setUint16(18, 16, false); // samplesize = 16-bit
    dv.setUint32(24, (cfg.sampleRate & 0xffff) << 16, false);

    const mp4a = box('mp4a', mp4aHeader, this.buildEsds());
    const stsd = fullBox('stsd', 0, 0, u32be(1), mp4a);
    const stts = this.buildStts(deltas);
    const { stsc, co64 } = this.buildStscAndCo64(offsets, sizes);
    const stsz = this.buildStsz(sizes);

    const stbl = box('stbl', stsd, stts, stsc, stsz, co64);
    const smhd = fullBox('smhd', 0, 0, new Uint8Array(4));
    const minf = box('minf', smhd, this.buildDinf(), stbl);
    const mdia = box(
      'mdia',
      this.buildMdhd(cfg.sampleRate, durationSamples),
      this.buildHdlr('soun', 'SoundHandler'),
      minf,
    );
    return box('trak', this.buildTkhd(trackId, duration90k, 0, 0, true), mdia);
  }
}

export { i32be };
// --- END OF FILE src/services/cinema/tsToMp4Remuxer.ts ---
