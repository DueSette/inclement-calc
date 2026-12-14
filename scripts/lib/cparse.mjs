// A small reader for the C data files of a pokeemerald-based ROM hack.
// It is not a C compiler: it handles what the data tables use, namely comments,
// #define / #if / #ifdef / #elif / #else / #endif, and designated initializers.

import { readFileSync } from "node:fs";

/** Removes // and block comments, keeping line breaks and string contents. */
export function stripComments(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, "");
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Object-like #defines, keyed by name, holding the raw replacement text.
 * Function-like macros are kept in `macros` with their parameter names.
 */
export class Defines {
  constructor(initial = {}) {
    this.values = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
    this.macros = new Map();
  }
  has(name) {
    return this.values.has(name) || this.macros.has(name);
  }
  define(name, value) {
    this.values.set(name, value);
  }
  undef(name) {
    this.values.delete(name);
    this.macros.delete(name);
  }

  /** Evaluates an integer expression, expanding defines. Returns NaN when it can't. */
  eval(expr, depth = 0) {
    if (depth > 40) return NaN;
    let e = String(expr).trim();
    e = e.replace(/\bdefined\s*\(\s*(\w+)\s*\)|\bdefined\s+(\w+)/g, (_, a, b) =>
      this.has(a ?? b) ? "1" : "0",
    );
    // Function-like macros
    e = this.expandMacros(e);
    e = e.replace(/\b(0x[0-9a-fA-F]+|\d+)[uUlL]*\b/g, (m, num) => String(Number(num)));
    e = e.replace(/\b(TRUE|FALSE)\b/g, (m) => (m === "TRUE" ? "1" : "0"));
    e = e.replace(/\b[A-Za-z_]\w*\b/g, (name) => {
      if (!this.values.has(name)) return "0"; // as the C preprocessor does in #if
      const v = this.eval(this.values.get(name), depth + 1);
      return Number.isNaN(v) ? "NaN" : `(${v})`;
    });
    if (!/^[\d\s()+\-*/%<>=!&|^~?:.NaN]*$/.test(e)) return NaN;
    try {
      // Integer C arithmetic is close enough to JS for these tables; division is floored below.
      const v = Function(`"use strict"; return (${e.replace(/(\d+)\s*\/\s*(\d+)/g, "Math.trunc($1/$2)")});`)();
      return typeof v === "boolean" ? Number(v) : v;
    } catch {
      return NaN;
    }
  }

  expandMacros(e) {
    for (let guard = 0; guard < 20; guard++) {
      let changed = false;
      e = e.replace(/\b([A-Za-z_]\w*)\s*\(([^()]*)\)/g, (m, name, args) => {
        const mac = this.macros.get(name);
        if (!mac) return m;
        changed = true;
        const vals = args.split(",").map((s) => s.trim());
        let body = mac.body;
        mac.params.forEach((p, i) => {
          body = body.replace(new RegExp(`\\b${p}\\b`, "g"), `(${vals[i]})`);
        });
        return `(${body})`;
      });
      if (!changed) break;
    }
    return e;
  }
}

/**
 * Runs the preprocessor directives over `src` (comments already stripped):
 * keeps the lines whose conditions hold, records #defines into `defines`, and
 * drops every directive line. Continued lines (ending in a backslash) are joined.
 */
export function preprocess(src, defines) {
  const lines = src.replace(/\\\r?\n/g, " ").split(/\r?\n/);
  const out = [];
  // Each frame: { active: this branch is kept, taken: some branch was kept, parent: parent active }
  const stack = [];
  const active = () => stack.every((f) => f.active);
  for (const line of lines) {
    const m = line.match(/^\s*#\s*(\w+)\s*(.*)$/);
    if (!m) {
      out.push(active() ? line : "");
      continue;
    }
    const [, dir, rest] = m;
    const parentActive = active();
    switch (dir) {
      case "if":
      case "ifdef":
      case "ifndef": {
        let cond;
        if (dir === "ifdef") cond = defines.has(rest.trim());
        else if (dir === "ifndef") cond = !defines.has(rest.trim());
        else cond = !!defines.eval(rest);
        stack.push({ active: cond, taken: cond });
        break;
      }
      case "elif": {
        const f = stack[stack.length - 1];
        const cond = !f.taken && !!defines.eval(rest);
        f.active = cond;
        f.taken ||= cond;
        break;
      }
      case "else": {
        const f = stack[stack.length - 1];
        f.active = !f.taken;
        f.taken = true;
        break;
      }
      case "endif":
        stack.pop();
        break;
      case "define":
        if (parentActive) {
          const fm = rest.match(/^(\w+)\(([^)]*)\)\s*(.*)$/);
          if (fm) {
            defines.macros.set(fm[1], {
              params: fm[2].split(",").map((s) => s.trim()).filter(Boolean),
              body: fm[3].trim(),
            });
          } else {
            const dm = rest.match(/^(\w+)\s*(.*)$/);
            if (dm) defines.define(dm[1], dm[2].trim());
          }
        }
        break;
      case "undef":
        if (parentActive) defines.undef(rest.trim());
        break;
      default:
        break; // #include, #pragma, #error: ignored
    }
    out.push("");
  }
  return out.join("\n");
}

/** Reads a file, strips comments and runs the preprocessor. */
export function loadC(path, defines) {
  return preprocess(stripComments(readFileSync(path, "utf8")), defines);
}

// ---------- Initializer parsing ----------

/**
 * Tokenises C source into strings, punctuation and "words" (runs of anything else).
 * `_("text")` becomes a single string token.
 */
function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      toks.push({ t: "str", v: src.slice(i + 1, j) });
      i = j + 1;
    } else if ("{}[]=,;.".includes(c) && !(c === "." && /\d/.test(src[i + 1] ?? ""))) {
      // "==" stays inside expressions
      if (c === "=" && src[i + 1] === "=") {
        toks.push({ t: "w", v: "==" });
        i += 2;
      } else {
        toks.push({ t: c });
        i++;
      }
    } else {
      let j = i;
      let depth = 0;
      while (j < src.length) {
        const d = src[j];
        if (d === "(") depth++;
        else if (d === ")") depth--;
        else if (depth === 0 && ("{}[]=,;\"".includes(d) || /\s/.test(d))) break;
        else if (depth === 0 && d === "." && !/\d/.test(src[j + 1] ?? "")) break;
        if (d === '"' && depth > 0) {
          j++;
          while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
        }
        j++;
      }
      toks.push({ t: "w", v: src.slice(i, j) });
      i = j;
    }
  }
  return toks;
}

/**
 * Parses an initializer starting at an opening brace. Returns a JS value:
 * - designated struct fields → object `{ field: value }`
 * - designated array items `[KEY] = v` → object keyed by KEY, in order
 * - positional items → array
 * Scalars are the raw expression text (joined words); `_("x")` → { str: "x" }.
 */
class Parser {
  constructor(toks) {
    this.toks = toks;
    this.i = 0;
  }
  peek(o = 0) {
    return this.toks[this.i + o];
  }
  next() {
    return this.toks[this.i++];
  }
  expect(t) {
    const tok = this.next();
    if (!tok || tok.t !== t) throw new Error(`expected ${t}, got ${JSON.stringify(tok)} at token ${this.i}`);
    return tok;
  }
  value() {
    const tok = this.peek();
    if (tok?.t === "{") return this.braced();
    return this.scalar();
  }
  scalar() {
    const parts = [];
    for (;;) {
      const tok = this.peek();
      if (!tok || tok.t === "," || tok.t === "}" || tok.t === ";") break;
      this.next();
      if (tok.t === "str") parts.push({ str: tok.v });
      else if (tok.t === "w") parts.push(tok.v);
      else parts.push(tok.t);
    }
    // _("text") was tokenised as word `_(` ... no: the word run swallows the parentheses,
    // so a string appears as a word like _("Leftovers"). Unwrap it here.
    if (parts.length === 1 && typeof parts[0] === "string") {
      const m = parts[0].match(/^_\("((?:[^"\\]|\\.)*)"\)$/);
      if (m) return { str: m[1] };
    }
    if (parts.length === 1 && typeof parts[0] === "object") return parts[0];
    return parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p.str))).join(" ");
  }
  braced() {
    this.expect("{");
    let obj = null;
    let arr = null;
    let lastField = null;
    while (this.peek() && this.peek().t !== "}") {
      const tok = this.peek();
      if (tok.t === ".") {
        this.next();
        const name = this.next().v;
        this.expect("=");
        obj ??= {};
        obj[name] = this.value();
        lastField = name;
      } else if (tok.t === "[") {
        this.next();
        const keyParts = [];
        while (this.peek().t !== "]") keyParts.push(this.next().v);
        this.next();
        this.expect("=");
        obj ??= {};
        obj[keyParts.join(" ")] = this.value();
        lastField = null;
      } else {
        const v = this.value();
        if (obj && lastField) {
          // Brace elision: `.moves = A, B, C, D`
          if (!Array.isArray(obj[lastField])) obj[lastField] = [obj[lastField]];
          obj[lastField].push(v);
        } else {
          arr ??= [];
          arr.push(v);
        }
      }
      if (this.peek()?.t === ",") this.next();
    }
    this.expect("}");
    if (obj && lastField && Array.isArray(obj[lastField])) {
      // nothing more to do
    }
    return obj ?? arr ?? [];
  }
}

/**
 * Finds every top-level `NAME[...] = { ... };` (or `NAME = {...};`) definition in
 * preprocessed source and returns a map of variable name → parsed initializer.
 */
export function parseTables(src) {
  const tables = {};
  const re = /\b([A-Za-z_]\w*)\s*(\[[^\]]*\])*\s*=\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length - 1;
    // Find the matching brace, skipping strings.
    let depth = 0;
    let j = start;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === '"') {
        j++;
        while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      } else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) break;
    }
    const body = src.slice(start, j + 1);
    tables[m[1]] = new Parser(tokenize(body)).value();
    re.lastIndex = j + 1;
  }
  return tables;
}

/** Collects #defines from header files into `defines` (respecting conditionals). */
export function loadHeaders(paths, defines) {
  for (const p of paths) loadC(p, defines);
  return defines;
}
