// Dependency-free keccak-256 for the AereModularAccount SDK.
//
// Needed client-side for:
//   - CREATE2 counterfactual address = keccak256(0xff || factory || saltMix || initCodeHash)
//     with saltMix = keccak256(abi.encode(rootOwner, salt))
//   - ERC-4337 v0.7 userOpHash = keccak256(abi.encode(inner, entryPoint, chainid))
//
// This is the SAME vanilla Keccak-f[1600] used elsewhere in this SDK
// (src/corebook/CoreBookClient.ts), verified against the canonical vector
// keccak256("") = 0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470
// and against ethers.keccak256. No external dependency.

const KECCAK_RC: bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
// rotation offsets r[x][y], flattened as [x + 5y]
const KECCAK_ROT: number[] = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14,
];
const M64 = (1n << 64n) - 1n;

function rotl64(v: bigint, n: number): bigint {
  if (n === 0) return v;
  return ((v << BigInt(n)) | (v >> BigInt(64 - n))) & M64;
}

function keccakF1600(s: bigint[]): void {
  for (let r = 0; r < 24; r++) {
    // theta
    const c: bigint[] = new Array(5);
    for (let x = 0; x < 5; x++) c[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) s[x + y] ^= d;
    }
    // rho + pi
    const b: bigint[] = new Array(25);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(s[x + 5 * y], KECCAK_ROT[x + 5 * y]);
      }
    }
    // chi
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 25; y += 5) {
        s[x + y] = b[x + y] ^ ((~b[((x + 1) % 5) + y] & M64) & b[((x + 2) % 5) + y]);
      }
    }
    // iota
    s[0] ^= KECCAK_RC[r];
  }
}

function keccak256Bytes(input: Uint8Array): Uint8Array {
  const rate = 136; // 1088-bit rate for keccak-256
  const s: bigint[] = new Array(25).fill(0n);
  const padLen = rate - (input.length % rate);
  const padded = new Uint8Array(input.length + padLen);
  padded.set(input);
  padded[input.length] = 0x01;        // keccak (NOT sha3 0x06) domain padding
  padded[padded.length - 1] |= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b2 = 7; b2 >= 0; b2--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + b2]);
      s[i] ^= lane;
    }
    keccakF1600(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = s[i];
    for (let b2 = 0; b2 < 8; b2++) { out[i * 8 + b2] = Number(lane & 0xffn); lane >>= 8n; }
  }
  return out;
}

/** Strip a leading 0x (if any) and lowercase. */
export function clean(hex: string): string {
  return hex.toLowerCase().replace(/^0x/, '');
}

export function hexToBytes(hex: string): Uint8Array {
  const h = clean(hex);
  if (h.length % 2 !== 0) throw new Error('hexToBytes: odd-length hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  let s = '0x';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

/** keccak256 over the bytes of a hex string. Returns a 0x-prefixed 32-byte hash. */
export function keccak256Hex(hex: string): string {
  return bytesToHex(keccak256Bytes(hexToBytes(hex)));
}

/** keccak256 over a UTF-8 string (used for the 4-byte selector self-check). */
export function keccak256Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return bytesToHex(keccak256Bytes(bytes));
}
