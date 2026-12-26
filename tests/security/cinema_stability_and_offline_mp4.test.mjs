// 影院稳定播放引擎 & M3U8 → MP4 无损转封装离线下载测试套件
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function loadTsModule(relPath) {
  const fullPath = path.join(ROOT, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'module', 'require', transpiled.outputText);
  fn(mod.exports, mod, (spec) => {
    if (spec.startsWith('.')) {
      const resolved = path.resolve(path.dirname(fullPath), `${spec}.ts`);
      return loadTsModule(path.relative(ROOT, resolved));
    }
    throw new Error(`Unexpected require in pure unit test: ${spec}`);
  });
  return mod.exports;
}

const videoSource = loadTsModule('src/hooks/cinema/videoSource.ts');
const hlsParser = loadTsModule('src/services/cinema/hlsParser.ts');
const aes128 = loadTsModule('src/services/cinema/aes128.ts');
const remuxer = loadTsModule('src/services/cinema/tsToMp4Remuxer.ts');

test('videoSource: buildPlaybackSource respects platform caching & local file pass-through', () => {
  assert.equal(videoSource.isLocalMediaUri('file:///var/mobile/video.mp4'), true);
  assert.equal(videoSource.isLocalMediaUri('https://cdn.example.com/a.m3u8'), false);
  assert.equal(videoSource.buildPlaybackSource('file:///local/movie.mp4', 'https://site.com', 'ios'), 'file:///local/movie.mp4');

  // iOS HLS must NOT enable useCaching (SDK 58 AVPlayer limitation)
  const iosHls = videoSource.buildPlaybackSource('https://cdn.example.com/live/index.m3u8', 'https://site.com/play/1-1-1.html', 'ios');
  assert.equal(iosHls.contentType, 'hls');
  assert.equal(iosHls.useCaching, undefined);
  assert.equal(iosHls.headers.Referer, 'https://site.com/play/1-1-1.html');

  // Android HLS must NOT enable useCaching (prevents Media3 ABR locking to cached low-res rendition)
  const androidHls = videoSource.buildPlaybackSource('https://cdn.example.com/live/index.m3u8', 'https://site.com/play/1-1-1.html', 'android');
  assert.equal(androidHls.contentType, 'hls');
  assert.equal(androidHls.useCaching, undefined);

  // Progressive MP4 enables useCaching on both iOS & Android
  const iosMp4 = videoSource.buildPlaybackSource('https://cdn.example.com/v.mp4', null, 'ios');
  assert.equal(iosMp4.contentType, 'progressive');
  assert.equal(iosMp4.useCaching, true);

  // buildVideoSource keeps exact backward-compatible shape
  const legacy = videoSource.buildVideoSource('https://cdn.example.com/v.m3u8', 'https://site.com/a');
  assert.deepEqual(Object.keys(legacy).sort(), ['headers', 'uri']);
});

test('hlsParser: parses master playlist & selects highest bandwidth variant', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080',
    '/hd/index.m3u8?token=abc',
  ].join('\n');
  const parsed = hlsParser.parseM3U8(master, 'https://cdn.example.com/vod/master.m3u8');
  assert.equal(parsed.type, 'master');
  assert.equal(parsed.variants.length, 2);
  assert.equal(parsed.bestVariant.uri, 'https://cdn.example.com/hd/index.m3u8?token=abc');
  assert.equal(parsed.bestVariant.bandwidth, 2800000);
});

test('hlsParser: parses media playlist with AES-128 key, IV, discontinuity, and rejects SAMPLE-AES', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-MEDIA-SEQUENCE:10',
    '#EXT-X-KEY:METHOD=AES-128,URI="enc.key",IV=0x0000000000000000000000000000000a',
    '#EXTINF:5.5,',
    'seg_0.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.5,',
    'https://other.cdn.com/seg_1.ts',
  ].join('\n');
  const parsed = hlsParser.parseM3U8(media, 'https://cdn.example.com/vod/index.m3u8');
  assert.equal(parsed.type, 'media');
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.totalDuration, 10);
  assert.equal(parsed.segments[0].uri, 'https://cdn.example.com/vod/seg_0.ts');
  assert.equal(parsed.segments[0].mediaSequence, 10);
  assert.equal(parsed.segments[0].key.uri, 'https://cdn.example.com/vod/enc.key');
  assert.equal(parsed.segments[0].key.iv[15], 0x0a);
  assert.equal(parsed.segments[1].discontinuity, true);
  assert.equal(parsed.segments[1].uri, 'https://other.cdn.com/seg_1.ts');

  const drm = '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n#EXTINF:5,\nseg.ts';
  assert.throws(() => hlsParser.parseM3U8(drm, 'https://cdn.example.com/a.m3u8'), /SAMPLE-AES/);
});

test('aes128: matches Node crypto aes-128-cbc decryption across multi-block payloads', () => {
  const key = crypto.randomBytes(16);
  const iv = aes128.mediaSequenceToIv(42);
  assert.equal(iv.length, 16);
  assert.equal(iv[15], 42);

  const plaintext = crypto.randomBytes(188 * 3 + 7);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  const decrypted = aes128.decryptAes128Cbc(new Uint8Array(encrypted), new Uint8Array(key), iv);
  assert.deepEqual(Buffer.from(decrypted), plaintext);
});

// 构造合法 MPEG-TS 分片（带伪 PNG 混淆头、PAT、PMT、H.264 视频 PES、AAC ADTS 音频 PES）
function buildTsPacket(pid, pusi, payload) {
  const pkt = new Uint8Array(188);
  pkt[0] = 0x47;
  pkt[1] = (pusi ? 0x40 : 0x00) | ((pid >> 8) & 0x1f);
  pkt[2] = pid & 0xff;
  const maxPayload = 184;
  if (payload.length >= maxPayload) {
    pkt[3] = 0x10; // payload only
    pkt.set(payload.subarray(0, maxPayload), 4);
  } else {
    const stuffLen = maxPayload - payload.length;
    pkt[3] = 0x30; // adaptation + payload
    if (stuffLen === 1) {
      pkt[4] = 0;
      pkt.set(payload, 5);
    } else {
      pkt[4] = stuffLen - 1;
      pkt[5] = 0x00;
      for (let i = 6; i < 4 + stuffLen; i += 1) pkt[i] = 0xff;
      pkt.set(payload, 4 + stuffLen);
    }
  }
  return pkt;
}

function encodeMpegPts(pts, prefixNibble) {
  const out = new Uint8Array(5);
  out[0] = ((prefixNibble & 0x0f) << 4) | (((pts / 0x40000000) & 0x07) << 1) | 0x01;
  out[1] = (pts >>> 22) & 0xff;
  out[2] = (((pts >>> 15) & 0x7f) << 1) | 0x01;
  out[3] = (pts >>> 7) & 0xff;
  out[4] = ((pts & 0x7f) << 1) | 0x01;
  return out;
}

function buildPes(streamId, pts, dts, esPayload) {
  const hasDts = dts !== pts;
  const headerDataLen = hasDts ? 10 : 5;
  const pes = new Uint8Array(9 + headerDataLen + esPayload.length);
  pes[0] = 0x00; pes[1] = 0x00; pes[2] = 0x01;
  pes[3] = streamId;
  pes[6] = 0x80;
  pes[7] = hasDts ? 0xc0 : 0x80;
  pes[8] = headerDataLen;
  pes.set(encodeMpegPts(pts, hasDts ? 3 : 2), 9);
  if (hasDts) pes.set(encodeMpegPts(dts, 1), 14);
  pes.set(esPayload, 9 + headerDataLen);
  return pes;
}

test('tsToMp4Remuxer: converts fake-PNG-prefixed MPEG-TS into valid ISO BMFF MP4 with ftyp/mdat/moov', async () => {
  // Fake 32-byte PNG header before TS sync bytes
  const fakePng = new Uint8Array(32);
  fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);

  // PAT (PID 0) -> PMT PID 0x1000
  const pat = new Uint8Array([
    0x00, // pointer_field
    0x00, 0xb0, 0x0d, // table_id=0, section_length=13
    0x00, 0x01, 0xc1, 0x00, 0x00,
    0x00, 0x01, 0xf0, 0x00, // program 1 -> PID 0x1000
    0x00, 0x00, 0x00, 0x00, // CRC placeholder
  ]);

  // PMT (PID 0x1000) -> H.264 video PID 0x0100 (0x1b), AAC audio PID 0x0101 (0x0f)
  const pmt = new Uint8Array([
    0x00, // pointer_field
    0x02, 0xb0, 0x17, // table_id=2, section_length=23
    0x00, 0x01, 0xc1, 0x00, 0x00,
    0xe1, 0x00, // PCR PID 0x0100
    0xf0, 0x00, // program_info_length = 0
    0x1b, 0xe1, 0x00, 0xf0, 0x00, // H.264 on 0x0100
    0x0f, 0xe1, 0x01, 0xf0, 0x00, // AAC on 0x0101
    0x00, 0x00, 0x00, 0x00, // CRC placeholder
  ]);

  // Valid H.264 Baseline 320x240 SPS (pic_width_in_mbs_minus1=19, pic_height_in_map_units_minus1=14)
  const sps = new Uint8Array([0x67, 0x42, 0xc0, 0x1e, 0xda, 0x05, 0x07, 0xe4]);
  const pps = new Uint8Array([0x68, 0xce, 0x38, 0x80]);
  const idr = new Uint8Array([0x65, 0x88, 0x84, 0x00, 0x11, 0x22, 0x33, 0x44]);
  const pFrame = new Uint8Array([0x41, 0x9a, 0x01, 0x02, 0x03, 0x04]);

  const sc = new Uint8Array([0x00, 0x00, 0x00, 0x01]);
  const vidEs1 = Buffer.concat([sc, sps, sc, pps, sc, idr]);
  const vidEs2 = Buffer.concat([sc, pFrame]);

  // Valid ADTS AAC frame (LC profile=1, 48kHz freqIndex=3, stereo=2, 7B header + 8B payload = 15B)
  const adtsFrame = new Uint8Array(15);
  adtsFrame[0] = 0xff;
  adtsFrame[1] = 0xf1; // MPEG-4, protection_absent=1
  adtsFrame[2] = (1 << 6) | (3 << 2) | 0; // AAC-LC, 48kHz, chan high bit 0
  adtsFrame[3] = (2 << 6) | ((15 >> 11) & 0x03); // 2 channels
  adtsFrame[4] = (15 >> 3) & 0xff;
  adtsFrame[5] = ((15 & 0x07) << 5) | 0x1f;
  adtsFrame[6] = 0xfc;
  adtsFrame.set([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c, 0x00, 0x01], 7);

  const tsSeg = Buffer.concat([
    fakePng,
    buildTsPacket(0x0000, true, pat),
    buildTsPacket(0x1000, true, pmt),
    buildTsPacket(0x0100, true, buildPes(0xe0, 90000, 90000, vidEs1)),
    buildTsPacket(0x0100, true, buildPes(0xe0, 97200, 93600, vidEs2)),
    buildTsPacket(0x0101, true, buildPes(0xc0, 90000, 90000, adtsFrame)),
  ]);

  let outBuf = Buffer.alloc(0);
  const muxer = new remuxer.StreamingMp4Muxer({
    async write(bytes) {
      outBuf = Buffer.concat([outBuf, Buffer.from(bytes)]);
    },
    async patchAt(offset, bytes) {
      Buffer.from(bytes).copy(outBuf, offset);
    },
  });

  await muxer.start();
  await muxer.appendTsSegment(new Uint8Array(tsSeg));
  const result = await muxer.finalize();

  assert.equal(result.videoFrames, 2);
  assert.equal(result.audioFrames, 1);
  assert.equal(result.width, 320);
  assert.equal(result.height, 240);
  assert.equal(result.totalBytes, outBuf.length);
  assert.ok(result.durationSec > 0);

  // Verify top-level MP4 boxes: ftyp -> mdat (64-bit largesize) -> moov
  assert.equal(outBuf.subarray(4, 8).toString('ascii'), 'ftyp');
  const ftypSize = outBuf.readUInt32BE(0);
  assert.equal(outBuf.subarray(ftypSize + 4, ftypSize + 8).toString('ascii'), 'mdat');
  const mdatLargeSize = Number(outBuf.readBigUInt64BE(ftypSize + 8));
  const moovOffset = ftypSize + mdatLargeSize;
  assert.equal(outBuf.subarray(moovOffset + 4, moovOffset + 8).toString('ascii'), 'moov');
  const moovSize = outBuf.readUInt32BE(moovOffset);
  assert.equal(moovOffset + moovSize, outBuf.length);

  // Verify essential ISO BMFF sub-boxes exist inside moov
  const moovAscii = outBuf.subarray(moovOffset).toString('latin1');
  for (const atom of ['mvhd', 'trak', 'avc1', 'avcC', 'ctts', 'stss', 'co64', 'mp4a', 'esds']) {
    assert.ok(moovAscii.includes(atom), `Expected MP4 moov to contain '${atom}' box`);
  }
});

test('source contracts: stability upgrades, pre-sniffing, offline MP4 download & local playback wired', () => {
  const useCinemaSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useCinema.tsx'), 'utf8');
  assert.ok(useCinemaSrc.includes('p.bufferOptions ='), 'bufferOptions must be configured');
  assert.ok(useCinemaSrc.includes("p.audioMixingMode = 'mixWithOthers'"), 'audioMixingMode must align');
  assert.ok(useCinemaSrc.includes('p.maxResolution = null'), 'maxResolution must remain uncapped for HD');
  assert.ok(useCinemaSrc.includes('preferredForwardBufferDuration: 20'), 'iOS 20s ABR-friendly forward buffer expected');
  assert.ok(useCinemaSrc.includes('preferredForwardBufferDuration: 15'), 'Android 15s ABR-friendly forward buffer expected');
  assert.ok(useCinemaSrc.includes('registerPreSniffedEpisode'), 'pre-sniff cache must be exposed');
  assert.ok(useCinemaSrc.includes('retryPlayback'), 'manual retry must be exposed');
  assert.ok(!useCinemaSrc.includes('localReplaceTailRef'), 'blocking serial replace queue must be removed');

  const cinemaSrc = fs.readFileSync(path.join(ROOT, 'src/app/cinema.tsx'), 'utf8');
  const nativePropsSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/cinema/nativePlayerProps.ts'), 'utf8');
  assert.ok(nativePropsSrc.includes('scrubbingModeOptions'), 'scrubbingModeOptions helper must be wired');
  assert.ok(useCinemaSrc.includes('waitsToMinimizeStalling: true'), 'iOS waitsToMinimizeStalling must stay enabled for HD ABR and auto-play');
  assert.ok(useCinemaSrc.includes("p.preservesPitch = Platform.OS !== 'ios'"), 'iOS preservesPitch must bypass .spectral FFT stutter');
  assert.ok(cinemaSrc.includes('pendingSeekResumeRef'), 'readyToPlay seek resume must be wired');
  assert.ok(cinemaSrc.includes("mode={snifferMode}") && cinemaSrc.includes("'presniff'"), 'next-episode presniff must be wired');
  assert.ok(cinemaSrc.includes('onDownloadOffline'), 'in-player offline MP4 download must be wired');

  const snifferModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/browser/SniffedMediaModal.tsx'), 'utf8');
  assert.ok(snifferModalSrc.includes('onDownload'), 'SniffedMediaModal must expose download action');

  const layoutSrc = fs.readFileSync(path.join(ROOT, 'src/app/_layout.tsx'), 'utf8');
  assert.ok(layoutSrc.includes('cinema-downloads'), 'cinema-downloads route must be registered');
});
