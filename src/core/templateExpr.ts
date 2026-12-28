/**
 * Small evaluator for simple PrusaSlicer-style expressions in G-code templates.
 *
 * It handles what the start/end templates need: {if}/{else}/{endif} blocks, ternary ? :,
 * comparisons (== != < <= > >=), and/or/not, + - * / with parentheses, min, max, double-quoted
 * strings, profile values as [name] or name[0] (array index), and {expression} in braces.
 * It does not run code (no eval). An unknown value or a broken expression stays as written.
 */

export type TemplateValue = number | string | boolean | undefined | TemplateValue[];
export type TemplateValues = Record<string, TemplateValue>;

interface Token {
  kind: 'num' | 'str' | 'id' | 'op' | 'end';
  text: string;
  value?: number;
}

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(rest);
      if (!m) throw new Error('bad number');
      tokens.push({ kind: 'num', text: m[0], value: Number(m[0]) });
      i += m[0].length;
    } else if (c === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) throw new Error('unterminated string');
      tokens.push({ kind: 'str', text: src.slice(i + 1, end) });
      i = end + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
      if (!m) throw new Error('bad name');
      tokens.push({ kind: 'id', text: m[0] });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (two === '==' || two === '!=' || two === '<=' || two === '>=') {
        tokens.push({ kind: 'op', text: two });
        i += 2;
      } else if ('+-*/()[],?:<>'.includes(c)) {
        tokens.push({ kind: 'op', text: c });
        i++;
      } else {
        throw new Error(`bad character ${c}`);
      }
    }
  }
  tokens.push({ kind: 'end', text: '' });
  return tokens;
}

/** An array used as one value counts as its first entry, like a per-tool list on a single-tool print. */
function scalar(v: TemplateValue): TemplateValue {
  while (Array.isArray(v)) v = v[0];
  return v;
}

function truthy(v: TemplateValue): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.length > 0;
  return Boolean(v);
}

function toNumber(v: TemplateValue): number | undefined {
  const x = scalar(v);
  if (typeof x === 'number') return Number.isFinite(x) ? x : undefined;
  if (typeof x === 'string' && x.trim() !== '') {
    const n = Number(x);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function formatValue(v: TemplateValue): string | undefined {
  const x = scalar(v);
  if (x === undefined) return undefined;
  if (typeof x === 'boolean') return x ? '1' : '0';
  if (typeof x === 'number') return Number.isFinite(x) ? String(Math.round(x * 100000) / 100000) : undefined;
  if (typeof x === 'string') return x;
  return undefined;
}

function compare(a: TemplateValue, op: string, b: TemplateValue): TemplateValue {
  const x = scalar(a);
  const y = scalar(b);
  const equal = x !== undefined && y !== undefined && typeof x === typeof y && x === y;
  if (op === '==') return equal;
  if (op === '!=') return !equal;
  if (x === undefined || y === undefined) return undefined;
  const nx = toNumber(x);
  const ny = toNumber(y);
  if (nx === undefined || ny === undefined) return undefined;
  if (op === '<') return nx < ny;
  if (op === '<=') return nx <= ny;
  if (op === '>') return nx > ny;
  return nx >= ny;
}

/** Evaluate one expression. Returns undefined for an unknown value or a broken expression. */
export function evaluateExpression(source: string, values: TemplateValues): TemplateValue | undefined {
  try {
    const tokens = tokenize(source);
    let pos = 0;
    const tok = () => tokens[pos];
    const isOp = (op: string) => tok().kind === 'op' && tok().text === op;
    const isWord = (word: string) => tok().kind === 'id' && tok().text === word;
    const expect = (op: string) => {
      if (!isOp(op)) throw new Error(`expected ${op}`);
      pos++;
    };
    const has = (name: string) => Object.prototype.hasOwnProperty.call(values, name);

    function call(name: string, args: TemplateValue[]): TemplateValue {
      if (name !== 'min' && name !== 'max') return undefined;
      const nums: number[] = [];
      for (const arg of args) {
        const n = toNumber(arg);
        if (n === undefined) return undefined;
        nums.push(n);
      }
      if (nums.length === 0) return undefined;
      return name === 'min' ? Math.min(...nums) : Math.max(...nums);
    }

    function parsePrimary(): TemplateValue {
      const t = tok();
      if (t.kind === 'num') {
        pos++;
        return t.value;
      }
      if (t.kind === 'str') {
        pos++;
        return t.text;
      }
      if (isOp('(')) {
        pos++;
        const v = parseTernary();
        expect(')');
        return v;
      }
      if (t.kind !== 'id') throw new Error('expected value');
      pos++;
      let base: TemplateValue;
      if (t.text === 'true') base = true;
      else if (t.text === 'false') base = false;
      else if (isOp('(')) {
        pos++;
        const args: TemplateValue[] = [];
        if (!isOp(')')) {
          args.push(parseTernary());
          while (isOp(',')) {
            pos++;
            args.push(parseTernary());
          }
        }
        expect(')');
        base = call(t.text, args);
      } else {
        base = has(t.text) ? values[t.text] : undefined;
      }
      while (isOp('[')) {
        pos++;
        const i = toNumber(parseTernary());
        expect(']');
        base =
          Array.isArray(base) && i !== undefined && Number.isInteger(i) && i >= 0 && i < base.length
            ? base[i]
            : undefined;
      }
      return base;
    }

    function parseUnary(): TemplateValue {
      if (isOp('-')) {
        pos++;
        const n = toNumber(parseUnary());
        return n === undefined ? undefined : -n;
      }
      return parsePrimary();
    }

    function parseMul(): TemplateValue {
      let left = parseUnary();
      while (isOp('*') || isOp('/')) {
        const op = tokens[pos++].text;
        const a = toNumber(left);
        const b = toNumber(parseUnary());
        left = a === undefined || b === undefined ? undefined : op === '*' ? a * b : b === 0 ? undefined : a / b;
      }
      return left;
    }

    function parseAdd(): TemplateValue {
      let left = parseMul();
      while (isOp('+') || isOp('-')) {
        const op = tokens[pos++].text;
        const a = toNumber(left);
        const b = toNumber(parseMul());
        left = a === undefined || b === undefined ? undefined : op === '+' ? a + b : a - b;
      }
      return left;
    }

    function parseComparison(): TemplateValue {
      const left = parseAdd();
      const op = tok().kind === 'op' ? tok().text : '';
      if (!['==', '!=', '<', '<=', '>', '>='].includes(op)) return left;
      pos++;
      return compare(left, op, parseAdd());
    }

    function parseNot(): TemplateValue {
      if (isWord('not')) {
        pos++;
        return !truthy(parseNot());
      }
      return parseComparison();
    }

    function parseAnd(): TemplateValue {
      let left = parseNot();
      while (isWord('and')) {
        pos++;
        left = truthy(left) && truthy(parseNot());
      }
      return left;
    }

    function parseOr(): TemplateValue {
      let left = parseAnd();
      while (isWord('or')) {
        pos++;
        left = truthy(left) || truthy(parseAnd());
      }
      return left;
    }

    function parseTernary(): TemplateValue {
      const cond = parseOr();
      if (isOp('?')) {
        pos++;
        const yes = parseTernary();
        expect(':');
        const no = parseTernary();
        return truthy(cond) ? yes : no;
      }
      return cond;
    }

    const result = parseTernary();
    if (tok().kind !== 'end') throw new Error('extra tokens');
    return result;
  } catch {
    return undefined;
  }
}

/** Evaluate {if}/{else}/{endif} blocks. A false, unknown or broken condition takes the else branch. */
function renderBlocks(text: string, values: TemplateValues): string {
  let i = 0;
  function parse(stopAtControl: boolean): { out: string; stop?: 'else' | 'endif' } {
    let out = '';
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) {
        out += text.slice(i);
        i = text.length;
        break;
      }
      out += text.slice(i, open);
      const close = text.indexOf('}', open + 1);
      if (close < 0) {
        out += text.slice(open);
        i = text.length;
        break;
      }
      const inner = text.slice(open + 1, close).trim();
      if (/^if(?:\s|$)/.test(inner)) {
        i = close + 1;
        const yes = parse(true);
        let no = '';
        if (yes.stop === 'else') no = parse(true).out;
        out += truthy(evaluateExpression(inner.slice(2).trim(), values) ?? false) ? yes.out : no;
      } else if (inner === 'else' || inner === 'endif') {
        i = close + 1;
        if (stopAtControl) return { out, stop: inner };
        out += text.slice(open, close + 1);
      } else {
        out += text.slice(open, close + 1);
        i = close + 1;
      }
    }
    return { out };
  }
  return parse(false).out;
}

/** Replace {expression} and [profile_value] in text. Unknown names stay as written. */
function renderPlaceholders(text: string, values: TemplateValues): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, open);
    const close = text.indexOf('}', open + 1);
    if (close < 0) {
      out += text.slice(open);
      break;
    }
    const formatted = formatValue(evaluateExpression(text.slice(open + 1, close), values));
    out += formatted === undefined ? text.slice(open, close + 1) : formatted;
    i = close + 1;
  }
  return out.replace(/\[([A-Za-z_][A-Za-z0-9_]*)\]/g, (m, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return m;
    return formatValue(values[name]) ?? m;
  });
}

/** Render a template: blocks first, then {expression} and [profile_value] placeholders. */
export function renderTemplate(template: string, values: TemplateValues): string {
  return renderPlaceholders(renderBlocks(template, values), values);
}
