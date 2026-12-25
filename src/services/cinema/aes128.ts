// --- START OF FILE src/services/cinema/aes128.ts ---
// 纯 TypeScript FIPS-197 AES-128-CBC 解密器（用于 HLS #EXT-X-KEY:METHOD=AES-128 分片解密，零原生依赖）

const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) {
  INV_SBOX[SBOX[i]!] = i;
}

const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function gmul(a: number, b: number): number {
  let p = 0;
  let aa = a;
  let bb = b;
  for (let i = 0; i < 8; i += 1) {
    if (bb & 1) p ^= aa;
    const hi = aa & 0x80;
    aa = (aa << 1) & 0xff;
    if (hi) aa ^= 0x1b;
    bb >>= 1;
  }
  return p;
}

const MUL9 = new Uint8Array(256);
const MUL11 = new Uint8Array(256);
const MUL13 = new Uint8Array(256);
const MUL14 = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) {
  MUL9[i] = gmul(i, 9);
  MUL11[i] = gmul(i, 11);
  MUL13[i] = gmul(i, 13);
  MUL14[i] = gmul(i, 14);
}

function expandKey128(key: Uint8Array): Uint8Array {
  if (key.length !== 16) {
    throw new Error(`AES-128 密钥长度无效: ${key.length}`);
  }
  const w = new Uint8Array(176);
  w.set(key, 0);
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4]!;
    let t1 = w[i - 3]!;
    let t2 = w[i - 2]!;
    let t3 = w[i - 1]!;
    if ((i & 15) === 0) {
      const tmp = t0;
      t0 = SBOX[t1]! ^ RCON[i >> 4]!;
      t1 = SBOX[t2]!;
      t2 = SBOX[t3]!;
      t3 = SBOX[tmp]!;
    }
    w[i] = w[i - 16]! ^ t0;
    w[i + 1] = w[i - 15]! ^ t1;
    w[i + 2] = w[i - 14]! ^ t2;
    w[i + 3] = w[i - 13]! ^ t3;
  }
  return w;
}

function decryptBlock(input: Uint8Array, inOff: number, rk: Uint8Array, out: Uint8Array, outOff: number): void {
  // Initial AddRoundKey (round 10)
  let s0 = input[inOff]! ^ rk[160]!;
  let s1 = input[inOff + 1]! ^ rk[161]!;
  let s2 = input[inOff + 2]! ^ rk[162]!;
  let s3 = input[inOff + 3]! ^ rk[163]!;
  let s4 = input[inOff + 4]! ^ rk[164]!;
  let s5 = input[inOff + 5]! ^ rk[165]!;
  let s6 = input[inOff + 6]! ^ rk[166]!;
  let s7 = input[inOff + 7]! ^ rk[167]!;
  let s8 = input[inOff + 8]! ^ rk[168]!;
  let s9 = input[inOff + 9]! ^ rk[169]!;
  let s10 = input[inOff + 10]! ^ rk[170]!;
  let s11 = input[inOff + 11]! ^ rk[171]!;
  let s12 = input[inOff + 12]! ^ rk[172]!;
  let s13 = input[inOff + 13]! ^ rk[173]!;
  let s14 = input[inOff + 14]! ^ rk[174]!;
  let s15 = input[inOff + 15]! ^ rk[175]!;

  for (let round = 9; round >= 1; round -= 1) {
    // InvShiftRows + InvSubBytes
    const t0 = INV_SBOX[s0]!;
    const t1 = INV_SBOX[s13]!;
    const t2 = INV_SBOX[s10]!;
    const t3 = INV_SBOX[s7]!;

    const t4 = INV_SBOX[s4]!;
    const t5 = INV_SBOX[s1]!;
    const t6 = INV_SBOX[s14]!;
    const t7 = INV_SBOX[s11]!;

    const t8 = INV_SBOX[s8]!;
    const t9 = INV_SBOX[s5]!;
    const t10 = INV_SBOX[s2]!;
    const t11 = INV_SBOX[s15]!;

    const t12 = INV_SBOX[s12]!;
    const t13 = INV_SBOX[s9]!;
    const t14 = INV_SBOX[s6]!;
    const t15 = INV_SBOX[s3]!;

    // AddRoundKey
    const base = round << 4;
    const a0 = t0 ^ rk[base]!;
    const a1 = t1 ^ rk[base + 1]!;
    const a2 = t2 ^ rk[base + 2]!;
    const a3 = t3 ^ rk[base + 3]!;
    const a4 = t4 ^ rk[base + 4]!;
    const a5 = t5 ^ rk[base + 5]!;
    const a6 = t6 ^ rk[base + 6]!;
    const a7 = t7 ^ rk[base + 7]!;
    const a8 = t8 ^ rk[base + 8]!;
    const a9 = t9 ^ rk[base + 9]!;
    const a10 = t10 ^ rk[base + 10]!;
    const a11 = t11 ^ rk[base + 11]!;
    const a12 = t12 ^ rk[base + 12]!;
    const a13 = t13 ^ rk[base + 13]!;
    const a14 = t14 ^ rk[base + 14]!;
    const a15 = t15 ^ rk[base + 15]!;

    // InvMixColumns
    s0 = MUL14[a0]! ^ MUL11[a1]! ^ MUL13[a2]! ^ MUL9[a3]!;
    s1 = MUL9[a0]! ^ MUL14[a1]! ^ MUL11[a2]! ^ MUL13[a3]!;
    s2 = MUL13[a0]! ^ MUL9[a1]! ^ MUL14[a2]! ^ MUL11[a3]!;
    s3 = MUL11[a0]! ^ MUL13[a1]! ^ MUL9[a2]! ^ MUL14[a3]!;

    s4 = MUL14[a4]! ^ MUL11[a5]! ^ MUL13[a6]! ^ MUL9[a7]!;
    s5 = MUL9[a4]! ^ MUL14[a5]! ^ MUL11[a6]! ^ MUL13[a7]!;
    s6 = MUL13[a4]! ^ MUL9[a5]! ^ MUL14[a6]! ^ MUL11[a7]!;
    s7 = MUL11[a4]! ^ MUL13[a5]! ^ MUL9[a6]! ^ MUL14[a7]!;

    s8 = MUL14[a8]! ^ MUL11[a9]! ^ MUL13[a10]! ^ MUL9[a11]!;
    s9 = MUL9[a8]! ^ MUL14[a9]! ^ MUL11[a10]! ^ MUL13[a11]!;
    s10 = MUL13[a8]! ^ MUL9[a9]! ^ MUL14[a10]! ^ MUL11[a11]!;
    s11 = MUL11[a8]! ^ MUL13[a9]! ^ MUL9[a10]! ^ MUL14[a11]!;

    s12 = MUL14[a12]! ^ MUL11[a13]! ^ MUL13[a14]! ^ MUL9[a15]!;
    s13 = MUL9[a12]! ^ MUL14[a13]! ^ MUL11[a14]! ^ MUL13[a15]!;
    s14 = MUL13[a12]! ^ MUL9[a13]! ^ MUL14[a14]! ^ MUL11[a15]!;
    s15 = MUL11[a12]! ^ MUL13[a13]! ^ MUL9[a14]! ^ MUL14[a15]!;
  }

  // Final round (InvShiftRows + InvSubBytes + AddRoundKey 0)
  out[outOff] = INV_SBOX[s0]! ^ rk[0]!;
  out[outOff + 1] = INV_SBOX[s13]! ^ rk[1]!;
  out[outOff + 2] = INV_SBOX[s10]! ^ rk[2]!;
  out[outOff + 3] = INV_SBOX[s7]! ^ rk[3]!;
  out[outOff + 4] = INV_SBOX[s4]! ^ rk[4]!;
  out[outOff + 5] = INV_SBOX[s1]! ^ rk[5]!;
  out[outOff + 6] = INV_SBOX[s14]! ^ rk[6]!;
  out[outOff + 7] = INV_SBOX[s11]! ^ rk[7]!;
  out[outOff + 8] = INV_SBOX[s8]! ^ rk[8]!;
  out[outOff + 9] = INV_SBOX[s5]! ^ rk[9]!;
  out[outOff + 10] = INV_SBOX[s2]! ^ rk[10]!;
  out[outOff + 11] = INV_SBOX[s15]! ^ rk[11]!;
  out[outOff + 12] = INV_SBOX[s12]! ^ rk[12]!;
  out[outOff + 13] = INV_SBOX[s9]! ^ rk[13]!;
  out[outOff + 14] = INV_SBOX[s6]! ^ rk[14]!;
  out[outOff + 15] = INV_SBOX[s3]! ^ rk[15]!;
}

/**
 * RFC 8216 §5.2：未显式提供 IV 时，使用分片 mediaSequence 的 128-bit 大端整数作为 IV。
 */
export function mediaSequenceToIv(sequence: number): Uint8Array {
  const iv = new Uint8Array(16);
  let val = Math.max(0, Math.floor(sequence));
  for (let i = 15; i >= 8; i -= 1) {
    iv[i] = val & 0xff;
    val = Math.floor(val / 256);
  }
  return iv;
}

/**
 * AES-128-CBC 解密并自动移除合法 PKCS#7 填充。
 */
export function decryptAes128Cbc(
  ciphertext: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
): Uint8Array {
  if (iv.length !== 16) {
    throw new Error(`AES-128-CBC IV 长度无效: ${iv.length}`);
  }
  const blockLen = ciphertext.length & ~15;
  if (blockLen === 0) return new Uint8Array(0);
  const rk = expandKey128(key);
  const out = new Uint8Array(blockLen);
  const prev = new Uint8Array(iv);

  for (let off = 0; off < blockLen; off += 16) {
    decryptBlock(ciphertext, off, rk, out, off);
    for (let j = 0; j < 16; j += 1) {
      out[off + j] = out[off + j]! ^ prev[j]!;
      prev[j] = ciphertext[off + j]!;
    }
  }

  // PKCS#7 unpadding
  const pad = out[blockLen - 1]!;
  if (pad >= 1 && pad <= 16 && pad <= blockLen) {
    let validPad = true;
    for (let i = blockLen - pad; i < blockLen; i += 1) {
      if (out[i] !== pad) {
        validPad = false;
        break;
      }
    }
    if (validPad) {
      return out.subarray(0, blockLen - pad);
    }
  }
  return out;
}
// --- END OF FILE src/services/cinema/aes128.ts ---
