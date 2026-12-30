/** UTF-8 text that is put together piece by piece. A detailed plate file has more text than one string can hold well. */
export class GrowingText {
  private bytes = Buffer.allocUnsafe(1 << 16);
  private length = 0;

  private room(count: number): void {
    if (this.length + count <= this.bytes.length) return;
    const bigger = Buffer.allocUnsafe(Math.max(this.length + count, this.bytes.length * 2));
    this.bytes.copy(bigger, 0, 0, this.length);
    this.bytes = bigger;
  }

  /** Text with plain letters only, such as tags and numbers. */
  ascii(text: string): this {
    const n = text.length;
    this.room(n);
    for (let i = 0; i < n; i++) this.bytes[this.length + i] = text.charCodeAt(i);
    this.length += n;
    return this;
  }

  /** Any text, with a line end. */
  line(text: string): this {
    this.room(text.length * 3 + 1);
    this.length += this.bytes.write(text, this.length, 'utf8');
    this.bytes[this.length++] = 10;
    return this;
  }

  /** A whole number of 0 or more. */
  count(value: number): this {
    this.room(10);
    let digits = 1;
    for (let v = value; v >= 10; v = Math.floor(v / 10)) digits++;
    for (let i = this.length + digits - 1, v = value; i >= this.length; i--, v = Math.floor(v / 10)) this.bytes[i] = 48 + (v % 10);
    this.length += digits;
    return this;
  }

  done(): Buffer {
    return this.bytes.subarray(0, this.length);
  }
}
