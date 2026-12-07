import { expect, test } from 'claude-code/testing'

import { decodePng, inflate } from '../hooks/png'

const cat = (...a: Uint8Array[]) => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0))
  let k = 0
  for (const x of a) { out.set(x, k); k += x.length }
  return out
}
const be32 = (n: number) => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255)
// The decoder never checks CRCs, so chunks carry zeros there.
const chunk = (type: string, data: Uint8Array) =>
  cat(be32(data.length), Uint8Array.from(type, ch => ch.charCodeAt(0)), data, be32(0))
const ihdr = (w: number, h: number, ctype = 2, depth = 8) =>
  chunk('IHDR', cat(be32(w), be32(h), Uint8Array.of(depth, ctype, 0, 0, 0)))
const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
const stored = (payload: Uint8Array, final = 1) =>
  cat(Uint8Array.of(final, payload.length & 255, payload.length >> 8, ~payload.length & 255, (~payload.length >> 8) & 255), payload)
const zlib = (deflate: Uint8Array) => cat(Uint8Array.of(0x78, 1), deflate)
const png = (...chunks: Uint8Array[]) => cat(SIG, ...chunks, chunk('IEND', new Uint8Array(0)))

// Fixed-Huffman block built bit by bit (codes go out MSB first, header fields LSB first).
function fixed(items: ({ lit: number } | { copy: number; dist: number })[]) {
  const bits: number[] = []
  const lsb = (v: number, n: number) => { for (let i = 0; i < n; i++) bits.push((v >> i) & 1) }
  const msb = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1) }
  lsb(1, 1); lsb(1, 2)
  for (const it of items) {
    if ('lit' in it) msb(0x30 + it.lit, 8)
    else {
      expect(it.copy).toBe(3) // length symbol 257, no extra bits
      expect(it.dist).toBe(1) // distance symbol 0, no extra bits
      msb(1, 7); msb(0, 5)
    }
  }
  msb(0, 7) // end of block
  const out = new Uint8Array(Math.ceil(bits.length / 8))
  bits.forEach((b, i) => { out[i >> 3]! |= b << (i & 7) })
  return out
}

test('a small valid PNG decodes', () => {
  // 2x2 RGB, filter 0: red, green / blue, white
  const raw = Uint8Array.of(0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255)
  const img = decodePng(png(ihdr(2, 2), chunk('IDAT', zlib(stored(raw)))))
  expect([img.width, img.height]).toEqual([2, 2])
  expect([...img.data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])
})

test('a second IHDR is rejected', () => {
  const raw = new Uint8Array(2 * (1 + 6))
  expect(() => decodePng(png(ihdr(2, 2), ihdr(2, 2), chunk('IDAT', zlib(stored(raw)))))).toThrow(/IHDR/)
  // the real attack: a harmless first header, then huge dimensions
  expect(() => decodePng(png(ihdr(2, 2), ihdr(65535, 65535), chunk('IDAT', zlib(stored(raw)))))).toThrow(/IHDR/)
})

test('oversize dimensions are rejected before allocating', () => {
  const idat = chunk('IDAT', zlib(stored(new Uint8Array(1))))
  expect(() => decodePng(png(ihdr(65535, 65535), idat))).toThrow(/trop grand/)
  expect(() => decodePng(png(ihdr(2001, 2000), idat))).toThrow(/trop grand/)
})

test('the pixel cap lets 1080p and exactly 4 Mpx past', () => {
  const idat = chunk('IDAT', zlib(stored(new Uint8Array(1))))
  for (const [w, h] of [[1280, 720], [1920, 1080], [2000, 2000]] as const) {
    // the one-byte stream cannot fill the image, so it fails later, but not on the cap
    let msg = ''
    try { decodePng(png(ihdr(w, h), idat)) } catch (e) { msg = String(e) }
    expect(msg).not.toMatch(/trop grand/)
  }
})

test('inflate: stored block larger than out throws', () => {
  expect(() => inflate(stored(new Uint8Array(10)), new Uint8Array(5))).toThrow(/overflow/)
  const out = new Uint8Array(10)
  expect(inflate(stored(new Uint8Array(10).fill(7)), out)).toBe(10)
  expect(out[9]).toBe(7)
})

test('inflate: literals past out throw', () => {
  const lits = fixed([{ lit: 65 }, { lit: 66 }, { lit: 67 }])
  expect(() => inflate(lits, new Uint8Array(2))).toThrow(/overflow/)
  const out = new Uint8Array(3)
  expect(inflate(lits, out)).toBe(3)
  expect([...out]).toEqual([65, 66, 67])
})

test('inflate: back-reference past out throws', () => {
  const block = fixed([{ lit: 97 }, { copy: 3, dist: 1 }])
  expect(() => inflate(block, new Uint8Array(2))).toThrow(/overflow/)
  const out = new Uint8Array(4)
  expect(inflate(block, out)).toBe(4)
  expect([...out]).toEqual([97, 97, 97, 97])
})

test('a deflate bomb inside a PNG is rejected', () => {
  // dimensions say 2x2 (14 raw bytes) but the stream inflates to 4 KiB
  const bomb = chunk('IDAT', zlib(stored(new Uint8Array(4096))))
  expect(() => decodePng(png(ihdr(2, 2), bomb))).toThrow(/overflow/)
})

test('depth/colour-type pairs outside the PNG spec are rejected', () => {
  const idat = chunk('IDAT', zlib(stored(new Uint8Array(1))))
  expect(() => decodePng(png(ihdr(2000, 2000, 6, 255), idat))).toThrow(/depth/)
  expect(() => decodePng(png(ihdr(2, 2, 3, 16), idat))).toThrow(/depth/)
  expect(() => decodePng(png(ihdr(2, 2, 2, 4), idat))).toThrow(/depth/)
})

test('a 16-bit image at the pixel cap passes the header checks', () => {
  const idat = chunk('IDAT', zlib(stored(new Uint8Array(1))))
  let msg = ''
  try { decodePng(png(ihdr(2000, 2000, 6, 16), idat)) } catch (e) { msg = String(e) }
  expect(msg).not.toMatch(/depth|trop grand/)
})

test('an IDAT total over 64 MiB is rejected before it is copied', () => {
  const big = chunk('IDAT', new Uint8Array(64 * 1024 * 1024 + 1))
  expect(() => decodePng(png(ihdr(2, 2), big))).toThrow(/IDAT trop grand/)
})

test('more than 65,536 chunks are rejected, even empty ones', () => {
  const empty = chunk('IDAT', new Uint8Array(0))
  const many = cat(...Array.from({ length: 65_537 }, () => empty))
  expect(() => decodePng(png(ihdr(2, 2), many))).toThrow(/trop de chunks/)
})

test('a valid PNG split into many small IDATs still decodes', () => {
  const raw = Uint8Array.of(0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255)
  const z = zlib(stored(raw))
  const parts = Array.from(z, b => chunk('IDAT', Uint8Array.of(b)))
  const img = decodePng(png(ihdr(2, 2), chunk('IDAT', new Uint8Array(0)), ...parts))
  expect([...img.data.slice(0, 4)]).toEqual([255, 0, 0, 255])
})
