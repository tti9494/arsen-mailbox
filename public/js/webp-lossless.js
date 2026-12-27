// A tiny lossless WebP writer (VP8L, one palette, Huffman literals only) for browsers whose canvas cannot save WebP
// (Safari). Written for the 96x96 avatar limit; format: https://developers.google.com/speed/webp/docs/webp_lossless_bitstream_specification
class Bits {
  constructor() { this.bytes = []; this.hold = 0; this.used = 0; }
  put(value, count) {
    for (let i = 0; i < count; i++) {
      this.hold |= ((value >> i) & 1) << this.used;
      if (++this.used === 8) { this.bytes.push(this.hold); this.hold = this.used = 0; }
    }
  }
  done() { if (this.used) this.bytes.push(this.hold); return Uint8Array.from(this.bytes); }
}

function codeLengths(counts, limit = 15) {
  let weights = counts.slice();
  for (;;) {
    const lengths = new Array(counts.length).fill(0);
    let nodes = weights.map((weight, symbol) => ({ weight, symbols: [symbol] })).filter((node) => node.weight);
    while (nodes.length > 1) {
      nodes.sort((a, b) => a.weight - b.weight);
      const [a, b, ...rest] = nodes;
      for (const symbol of [...a.symbols, ...b.symbols]) lengths[symbol]++;
      nodes = [...rest, { weight: a.weight + b.weight, symbols: [...a.symbols, ...b.symbols] }];
    }
    if (Math.max(...lengths) <= limit) return lengths;
    weights = weights.map((weight) => Math.ceil(weight / 2)); // flatten until the deepest code fits
  }
}

function canonical(lengths) {
  const codes = new Array(lengths.length).fill(0);
  let code = 0;
  for (let length = 1; length <= 15; length++) {
    for (let symbol = 0; symbol < lengths.length; symbol++) if (lengths[symbol] === length) {
      let reversed = 0;
      for (let i = 0; i < length; i++) reversed |= ((code >> i) & 1) << (length - 1 - i);
      codes[symbol] = reversed;
      code++;
    }
    code <<= 1;
  }
  return codes;
}

/** Writes one prefix code and returns the function that writes a symbol with it. */
function prefixCode(bits, values, alphabet) {
  const symbols = [...new Set(values)].sort((a, b) => a - b);
  if (symbols.length <= 2 && symbols.every((symbol) => symbol < 256)) {
    if (!symbols.length) symbols.push(0);
    bits.put(1, 1);
    bits.put(symbols.length - 1, 1);
    const wide = symbols[0] > 1;
    bits.put(wide ? 1 : 0, 1);
    bits.put(symbols[0], wide ? 8 : 1);
    if (symbols.length === 2) bits.put(symbols[1], 8);
    return (value) => { if (symbols.length === 2) bits.put(symbols.indexOf(value), 1); };
  }
  const counts = new Array(alphabet).fill(0);
  for (const value of values) counts[value]++;
  const lengths = codeLengths(counts);
  const codes = canonical(lengths);
  bits.put(0, 1);
  bits.put(15, 4); // all 19 code-length codes follow
  // Lengths 0..15 get four bits each; the three repeat codes (17, 18 first, 16 ninth) stay unused.
  for (const symbol of [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) bits.put(symbol < 16 ? 4 : 0, 3);
  bits.put(0, 1);
  const lengthCodes = canonical(new Array(16).fill(4));
  for (const length of lengths) bits.put(lengthCodes[length], 4);
  return (value) => bits.put(codes[value], lengths[value]);
}

function pixels(bits, rows, main) {
  bits.put(0, 1); // no colour cache
  if (main) bits.put(0, 1); // one prefix-code group
  const green = prefixCode(bits, rows.map((p) => p[1]), 280);
  const red = prefixCode(bits, rows.map((p) => p[0]), 256);
  const blue = prefixCode(bits, rows.map((p) => p[2]), 256);
  const alpha = prefixCode(bits, rows.map((p) => p[3]), 256);
  prefixCode(bits, [], 40);
  for (const p of rows) { green(p[1]); red(p[0]); blue(p[2]); alpha(p[3]); }
}

function palette(colors, size) {
  let boxes = [colors];
  while (boxes.length < size) {
    let best = -1, spread = 0, axis = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let low = 255, high = 0;
        for (const color of box) { low = Math.min(low, color[c]); high = Math.max(high, color[c]); }
        const score = (high - low) * Math.sqrt(box.length);
        if (score > spread) { spread = score; best = i; axis = c; }
      }
    });
    if (best < 0) break;
    const box = boxes[best].sort((a, b) => a[axis] - b[axis]);
    boxes.splice(best, 1, box.slice(0, box.length >> 1), box.slice(box.length >> 1));
  }
  const mean = (box, c) => Math.round(box.reduce((sum, color) => sum + color[c], 0) / box.length);
  const seen = new Map();
  for (const box of boxes) { const color = [mean(box, 0), mean(box, 1), mean(box, 2)]; seen.set(color.join(), color); }
  return [...seen.values()].sort((a, b) => (a[0] * 2 + a[1] * 5 + a[2]) - (b[0] * 2 + b[1] * 5 + b[2]));
}

/** rgba: Uint8ClampedArray from getImageData. Returns a complete opaque WebP file, or null when it cannot fit. */
export function losslessWebp(rgba, width, height, maximum) {
  const colors = [];
  for (let i = 0; i < rgba.length; i += 4) colors.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
  for (const size of [128, 96, 64, 48, 32, 24]) {
    const table = palette(colors.slice(), size);
    if (table.length < 17) while (table.length < 17) table.push(table.at(-1)); // 16 or fewer would be bit-packed
    const near = new Map();
    const index = colors.map((color) => {
      const key = color.join();
      if (!near.has(key)) {
        let best = 0, distance = Infinity;
        table.forEach((entry, i) => {
          const d = (entry[0] - color[0]) ** 2 * 2 + (entry[1] - color[1]) ** 2 * 4 + (entry[2] - color[2]) ** 2;
          if (d < distance) { distance = d; best = i; }
        });
        near.set(key, best);
      }
      return near.get(key);
    });
    const bits = new Bits();
    bits.put(0x2f, 8);
    bits.put(width - 1, 14);
    bits.put(height - 1, 14);
    bits.put(0, 4); // no alpha, version 0
    bits.put(1, 1); // one transform:
    bits.put(3, 2); // colour indexing
    bits.put(table.length - 1, 8);
    pixels(bits, table.map((color, i) => {
      const before = table[i - 1] ?? [0, 0, 0];
      return [(color[0] - before[0]) & 255, (color[1] - before[1]) & 255, (color[2] - before[2]) & 255, i ? 0 : 255];
    }), false);
    bits.put(0, 1); // no more transforms
    pixels(bits, index.map((i) => [0, i, 0, 255]), true);
    const body = bits.done();
    const file = new Uint8Array(20 + body.length + (body.length % 2));
    if (file.length > maximum) continue;
    const view = new DataView(file.buffer);
    file.set([82, 73, 70, 70]);
    view.setUint32(4, file.length - 8, true);
    file.set([87, 69, 66, 80, 86, 80, 56, 76], 8);
    view.setUint32(16, body.length, true);
    file.set(body, 20);
    return file;
  }
  return null;
}
