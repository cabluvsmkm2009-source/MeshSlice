/** A list of numbers that grows without the memory a plain array takes for millions of entries. */
export class Floats {
  private data = new Float32Array(1024);
  length = 0;

  /** Make room for `count` more numbers and give the place where they go. */
  private room(count: number): number {
    const at = this.length;
    this.length += count;
    if (this.length > this.data.length) {
      const bigger = new Float32Array(Math.max(this.length, this.data.length * 2));
      bigger.set(this.data);
      this.data = bigger;
    }
    return at;
  }

  push3(a: number, b: number, c: number): void {
    const o = this.room(3);
    this.data[o] = a;
    this.data[o + 1] = b;
    this.data[o + 2] = c;
  }

  push6(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const o = this.room(6);
    this.data[o] = a;
    this.data[o + 1] = b;
    this.data[o + 2] = c;
    this.data[o + 3] = d;
    this.data[o + 4] = e;
    this.data[o + 5] = f;
  }

  /** The numbers, without the spare room. */
  done(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

/** Decimal number at the start of text[from, to), or NaN. Same result as parseFloat. */
export function readNumber(text: string, from: number, to: number): number {
  let i = from;
  let c = text.charCodeAt(i);
  const minus = c === 45;
  if (minus || c === 43) c = text.charCodeAt(++i);
  let value = 0;
  let digits = 0;
  let places = 0;
  let point = false;
  for (; i < to; c = text.charCodeAt(++i)) {
    if (c >= 48 && c <= 57) {
      value = value * 10 + (c - 48);
      digits++;
      if (point) places++;
    } else if (c === 46 && !point) point = true;
    else break;
  }
  // Up to 15 digits divide exactly. Longer numbers, exponents and odd text go the slow way.
  if (digits === 0 || digits > 15 || (i < to && (c === 69 || c === 101))) return parseFloat(text.slice(from, to));
  const v = places ? value / POWERS[places] : value;
  return minus ? -v : v;
}

const POWERS = Array.from({ length: 16 }, (_, i) => 10 ** i);
