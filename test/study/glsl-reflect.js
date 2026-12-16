// Test helper (perf study, from the lab-three prototype): what a GLSL compiler would report as the ACTIVE uniforms and attributes of
// a program three.js built, from its two shader sources alone. An approximation of a driver's reflection:
//  - the preprocessor is run (#define, #undef, #ifdef, #ifndef, #if, #elif, #else, #endif, defined());
//  - a uniform / attribute is active when its name is read by a function reachable from main() (in either
//    stage for uniforms), which is what drivers keep after dead-code elimination, minus constant folding;
//  - struct uniforms give one entry per field (`dirLights[0].color`), basic arrays one entry `name[0]` of size N.
// Types are the real GL enums (three's uniform setters switch on the literal values).

const TYPES = {
  float: 0x1406,
  vec2: 0x8b50,
  vec3: 0x8b51,
  vec4: 0x8b52,
  int: 0x1404,
  ivec2: 0x8b53,
  ivec3: 0x8b54,
  ivec4: 0x8b55,
  uint: 0x1405,
  uvec2: 0x8dc6,
  uvec3: 0x8dc7,
  uvec4: 0x8dc8,
  bool: 0x8b56,
  bvec2: 0x8b57,
  bvec3: 0x8b58,
  bvec4: 0x8b59,
  mat2: 0x8b5a,
  mat3: 0x8b5b,
  mat4: 0x8b5c,
  sampler2D: 0x8b5e,
  sampler3D: 0x8b5f,
  samplerCube: 0x8b60,
  sampler2DShadow: 0x8b62,
  sampler2DArray: 0x8dc1,
  sampler2DArrayShadow: 0x8dc4,
  samplerCubeShadow: 0x8dc5,
  isampler2D: 0x8dca,
  usampler2D: 0x8dd2,
  isampler3D: 0x8dcb,
  usampler3D: 0x8dd3,
  isampler2DArray: 0x8dcf,
  usampler2DArray: 0x8dd7,
};

/** Runs the preprocessor: the lines kept, and the object-like macros defined at the end. */
export function preprocess(src) {
  const macros = new Map();
  const out = [];
  const stack = []; // { live, taken, parentLive }
  const live = () => (stack.length ? stack[stack.length - 1].live : true);
  const value = (name, depth = 0) => {
    if (!macros.has(name) || depth > 8) return null;
    return macros.get(name);
  };
  const evalExpr = (e) => {
    let s = e.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
    s = s.replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (m, a, b) => (macros.has(a || b) ? '1' : '0'));
    for (let i = 0; i < 8; i++) {
      const before = s;
      s = s.replace(/\b[A-Za-z_]\w*\b/g, (id) => {
        const v = value(id);
        if (v === null) return '0';
        return v.trim() === '' ? '1' : `(${v})`;
      });
      if (s === before) break;
    }
    if (!/^[\d\s()+\-*/%<>=!&|.xXa-fA-F^~?:]*$/.test(s)) throw new Error('glsl-reflect: cannot evaluate #if ' + e + ' → ' + s);
    try {
      return Boolean(Function(`"use strict";return (${s || 0});`)());
    } catch (err) {
      throw new Error('glsl-reflect: bad #if ' + e + ' → ' + s);
    }
  };
  const lines = src.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
    if (!m) {
      if (live()) out.push(line);
      continue;
    }
    const [, dir, rest] = m;
    if (dir === 'ifdef' || dir === 'ifndef' || dir === 'if') {
      const parentLive = live();
      let cond = false;
      if (parentLive) {
        if (dir === 'ifdef') cond = macros.has(rest.trim().split(/\s/)[0]);
        else if (dir === 'ifndef') cond = !macros.has(rest.trim().split(/\s/)[0]);
        else cond = evalExpr(rest);
      }
      stack.push({ live: parentLive && cond, taken: cond, parentLive });
    } else if (dir === 'elif') {
      const top = stack[stack.length - 1];
      if (top.parentLive && !top.taken) {
        const cond = evalExpr(rest);
        top.live = cond;
        top.taken = cond;
      } else top.live = false;
    } else if (dir === 'else') {
      const top = stack[stack.length - 1];
      top.live = top.parentLive && !top.taken;
      top.taken = true;
    } else if (dir === 'endif') {
      stack.pop();
    } else if (!live()) {
      // skipped
    } else if (dir === 'define') {
      const d = /^(\w+)(\([^)]*\))?\s*(.*)$/.exec(rest);
      if (d && !d[2]) macros.set(d[1], d[3].replace(/\/\/.*$/, '').trim());
      else if (d) macros.set(d[1], '0'); // function-like: never used in #if by three
    } else if (dir === 'undef') {
      macros.delete(rest.trim());
    }
  }
  return { text: out.join('\n'), macros };
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ');

/** Top-level pieces of a preprocessed source: structs, global declarations, functions with their bodies. */
function parse(text) {
  const src = stripComments(text);
  const structs = new Map();
  const functions = new Map(); // name → body text (overloads joined)
  const globals = []; // statements at depth 0
  let i = 0;
  let stmt = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '{') {
      // a block at depth 0: a struct body or a function body
      let depth = 1;
      let j = i + 1;
      while (j < src.length && depth) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      const body = src.slice(i + 1, j - 1);
      const head = stmt.trim();
      const sm = /\bstruct\s+(\w+)\s*$/.exec(head);
      if (sm) {
        structs.set(sm[1], body);
        // a struct may be followed by declarators before the ';'
        stmt = '';
        i = j;
        continue;
      }
      const fm = /(\w+)\s*\([^{}]*\)\s*$/.exec(head);
      if (fm) functions.set(fm[1], (functions.get(fm[1]) || '') + '\n' + head + '\n' + body);
      else globals.push(head + ' { ' + body + ' }');
      stmt = '';
      i = j;
      continue;
    }
    if (c === ';') {
      if (stmt.trim()) globals.push(stmt.trim());
      stmt = '';
      i++;
      continue;
    }
    stmt += c;
    i++;
  }
  return { structs, functions, globals };
}

const idents = (s) => new Set(s.match(/\b[A-Za-z_]\w*\b/g) || []);

/** The identifiers of a text, with the object-like macros among them followed (RE_Direct → RE_Direct_Physical). */
function identsVia(text, macros) {
  const out = idents(text);
  if (!macros) return out;
  const todo = [...out];
  while (todo.length) {
    const id = todo.pop();
    const v = macros.get(id);
    if (!v) continue;
    for (const x of idents(v)) if (!out.has(x)) (out.add(x), todo.push(x));
  }
  return out;
}

/** Identifiers read by what main() reaches (functions, transitively), plus the initializers of globals. */
function reachable(p, macros) {
  const used = new Set();
  const seen = new Set();
  const todo = ['main'];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || !p.functions.has(f)) continue;
    seen.add(f);
    for (const id of identsVia(p.functions.get(f), macros)) {
      used.add(id);
      if (p.functions.has(id) && !seen.has(id)) todo.push(id);
    }
  }
  // global initializers (const x = f(u)): rare; count their identifiers too
  for (const g of p.globals) {
    if (/^\s*(uniform|in|out|attribute|varying|layout|precision|flat|centroid|struct)\b/.test(g)) continue;
    const eq = g.indexOf('=');
    if (eq > 0) for (const id of idents(g.slice(eq))) used.add(id);
  }
  used.functions = seen;
  return used;
}

function arraySize(expr, macros) {
  let s = expr;
  for (let i = 0; i < 8; i++) s = s.replace(/\b[A-Za-z_]\w*\b/g, (id) => (macros.has(id) ? `(${macros.get(id)})` : '0'));
  const n = Number(Function(`"use strict";return (${s});`)());
  return Number.isFinite(n) ? n : 1;
}

function fieldsOf(body, macros) {
  const out = [];
  for (const st of body.split(';')) {
    const m = /^\s*(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(.+)$/s.exec(st.trim());
    if (!m) continue;
    for (const d of m[2].split(',')) {
      const dm = /^\s*(\w+)\s*(?:\[([^\]]+)\])?\s*$/.exec(d);
      if (dm) out.push({ type: m[1], name: dm[1], size: dm[2] ? arraySize(dm[2], macros) : 0 });
    }
  }
  return out;
}

/**
 * The active uniforms and attributes of a program made of these two sources.
 * → { uniforms: [{ name, type, size }], attributes: [{ name, type (glsl name), size }] }
 */
export function reflect(vertexSrc, fragmentSrc) {
  const stages = [vertexSrc, fragmentSrc].map((s) => {
    const pp = preprocess(s);
    const p = parse(pp.text);
    return { ...pp, ...p, used: reachable(p, pp.macros) };
  });
  const uniforms = new Map();
  const add = (name, type, size) => {
    if (!uniforms.has(name)) uniforms.set(name, { name, type: TYPES[type] ?? 0x1406, glsl: type, size });
  };
  const expand = (prefix, type, st) => {
    if (st.structs.has(type)) {
      for (const f of fieldsOf(st.structs.get(type), st.macros)) {
        if (st.structs.has(f.type)) {
          if (f.size) for (let i = 0; i < f.size; i++) expand(`${prefix}.${f.name}[${i}]`, f.type, st);
          else expand(`${prefix}.${f.name}`, f.type, st);
        } else add(f.size ? `${prefix}.${f.name}[0]` : `${prefix}.${f.name}`, f.type, f.size || 1);
      }
    }
  };
  for (const st of stages) {
    for (const g of st.globals) {
      const m = /^(?:layout\s*\([^)]*\)\s*)?uniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(.+)$/s.exec(g);
      if (!m) continue;
      const type = m[1];
      for (const d of m[2].split(',')) {
        const dm = /^\s*(\w+)\s*(?:\[([^\]]+)\])?\s*$/.exec(d);
        if (!dm) continue;
        const name = dm[1];
        if (!stages.some((s) => s.used.has(name))) continue; // optimized out
        const n = dm[2] ? arraySize(dm[2], st.macros) : 0;
        if (dm[2] && n <= 0) continue;
        if (st.structs.has(type)) {
          if (dm[2]) for (let i = 0; i < n; i++) expand(`${name}[${i}]`, type, st);
          else expand(name, type, st);
        } else add(dm[2] ? `${name}[0]` : name, type, n || 1);
      }
    }
  }
  const attributes = [];
  const vs = stages[0];
  for (const g of vs.globals) {
    const m = /^(?:layout\s*\([^)]*\)\s*)?(?:in|attribute)\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)\s*$/s.exec(g);
    if (!m) continue;
    if (!vs.used.has(m[2])) continue;
    attributes.push({ name: m[2], glsl: m[1] });
  }
  return { uniforms: [...uniforms.values()], attributes };
}

/** A static size of a fragment shader as a compiler sees it: what main() reaches, after the preprocessor.
 *  A proxy only (no GPU here): tokens, texture fetches, costly built-ins. */
export function shaderSize(src) {
  const pp = preprocess(src);
  const p = parse(pp.text);
  const seen = reachable(p, pp.macros).functions;
  let text = '';
  for (const f of seen) text += p.functions.get(f) + '\n';
  const count = (re) => (text.match(re) || []).length;
  return {
    functions: seen.size,
    tokens: count(/[A-Za-z_]\w*|\d+\.?\d*|[-+*\/<>=!&|]+/g),
    textureFetches: count(/\btexture(2D|Cube|Lod|Grad)?\s*\(/g),
    pow: count(/\bpow\s*\(/g),
    normalize: count(/\bnormalize\s*\(/g),
    derivatives: count(/\b(dFdx|dFdy|fwidth)\s*\(/g),
    sqrtExpLog: count(/\b(sqrt|inversesqrt|exp|exp2|log|log2)\s*\(/g),
  };
}
