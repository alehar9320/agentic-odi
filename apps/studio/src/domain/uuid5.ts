/**
 * Name-based UUIDs (RFC 4122 version 5) with a synchronous SHA-1.
 *
 * Core derives segment and strategy ids with `uuid.uuid5(NAMESPACE_OID, name)`,
 * so the browser must derive the same string for the same name. `crypto.subtle`
 * is async and unavailable in the pure ports, hence the local digest.
 */

/** `uuid.NAMESPACE_OID`. */
const NAMESPACE_OID = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";

function sha1(message: Uint8Array): Uint8Array {
  const bitLength = message.length * 8;
  const padded = new Uint8Array((((message.length + 8) >> 6) + 1) * 64);
  padded.set(message);
  padded[message.length] = 0x80;
  const paddedView = new DataView(padded.buffer);
  paddedView.setUint32(padded.length - 4, bitLength, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const words = new Uint32Array(80);

  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i += 1) {
      words[i] = paddedView.getUint32(block + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      const x = words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16];
      words[i] = (x << 1) | (x >>> 31);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = ((((a << 5) | (a >>> 27)) + f + e + k + words[i]) >>> 0) as number;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const digest = new Uint8Array(20);
  const digestView = new DataView(digest.buffer);
  [h0, h1, h2, h3, h4].forEach((word, index) => {
    digestView.setUint32(index * 4, word, false);
  });
  return digest;
}

function namespaceBytes(namespace: string): Uint8Array {
  const hex = namespace.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function formatUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/** `uuid.uuid5(namespace, name)`. */
export function uuid5(namespace: string, name: string): string {
  const nameBytes = new TextEncoder().encode(name);
  const namespacePart = namespaceBytes(namespace);
  const input = new Uint8Array(namespacePart.length + nameBytes.length);
  input.set(namespacePart, 0);
  input.set(nameBytes, namespacePart.length);

  const bytes = sha1(input).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}

/** `uuid.uuid5(uuid.NAMESPACE_OID, name)` — what core uses for derived ids. */
export function uuid5Oid(name: string): string {
  return uuid5(NAMESPACE_OID, name);
}
