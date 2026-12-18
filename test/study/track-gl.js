// Test helper (perf study): a fake WebGL 2 context (test/lib/fake-webgl.js) made to behave enough like a real
// one to check that a study toggle leaves the GL as it found it:
//  - programs reflect their active uniforms and attributes (glsl-reflect.js), so three uploads uniforms, binds
//    textures and lays vertex arrays out as it does in a browser;
//  - every call that REACHES the context is counted by name (a toggle that replaces a method by a no-op is
//    above this layer: its window shows 0);
//  - the state a real context would hold is kept: bindings, render state, buffer contents, vertex array
//    layouts, uniform values, texture and framebuffer definitions. `takeDraws` sums up what each draw call
//    was made with (program, its uniforms, render state, vertex array layout, the vertex and index bytes it
//    reads), `deep()` the objects that outlive a frame. A call made under a wrong or missing binding is
//    an entry of `errors` (what a real context would report as INVALID_OPERATION, or silently write elsewhere).
import { reflect } from './glsl-reflect.js';

const fnv = (h, s) => {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h;
};
const hashStr = (s) => fnv(0x811c9dc5, s) >>> 0;
const hashBytes = (u8) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 0x01000193);
  return h >>> 0;
};
const bytesOf = (d, srcOffset = 0, length = 0) => {
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  const per = d.BYTES_PER_ELEMENT || 1;
  const n = length ? length * per : d.byteLength - srcOffset * per;
  return new Uint8Array(d.buffer, d.byteOffset + srcOffset * per, n);
};
const argStr = (a) => {
  let s = '';
  for (const x of a) s += (x && typeof x === 'object' ? (x.length !== undefined ? Array.prototype.join.call(x, ',') : (x.i ?? '?')) : x) + ';';
  return s;
};

/** Puts the layer on `gl` (before three gets the context). */
export function trackGL(gl) {
  const calls = {}; // name → calls that reached the context
  const errors = [];
  const err = (m) => errors.length < 50 && errors.push(m);
  const made = { buf: [], vao: [], tex: [], fb: [], rb: [], prog: [] };
  const make = (kind, extra) => {
    const o = { __proto__: null, kind, i: made[kind].length, ...extra };
    made[kind].push(o);
    return o;
  };
  const defaultVao = { __proto__: null, kind: 'vao', i: -1, attribs: {}, elem: null, h: null };
  const S = {
    prog: null,
    vao: null,
    array: null,
    other: new Map(),
    unit: gl.TEXTURE0,
    tex: new Map(),
    drawFb: null,
    readFb: null,
    rb: null,
    caps: new Set(),
    st: {
      depthFunc: '',
      depthMask: 'true;',
      bf: '',
      be: '',
      bc: 'blendColor0;0;0;0;',
      cullFace: '',
      frontFace: '',
      colorMask: 'true;true;true;true;',
      polygonOffset: '',
      viewport: '',
      scissor: '',
    },
  };
  const vaoNow = () => S.vao || defaultVao;
  const bufferAt = (target) => (target === gl.ARRAY_BUFFER ? S.array : target === gl.ELEMENT_ARRAY_BUFFER ? vaoNow().elem : S.other.get(target)) || null;
  const texTarget = (t) => (t >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && t < gl.TEXTURE_CUBE_MAP_POSITIVE_X + 6 ? gl.TEXTURE_CUBE_MAP : t);
  const texAt = (target) => S.tex.get(S.unit * 65536 + texTarget(target)) || null;
  const fbAt = (target) => (target === gl.READ_FRAMEBUFFER ? S.readFb : S.drawFb);
  let drawHash = 0x811c9dc5;
  let draws = 0;
  let drawn = 0; // every draw so far
  let markAt = 0;

  // ── reflection: what three asks a linked program ──
  const info = (p) => {
    if (!p.info) {
      const vs = p.shaders.find((x) => x.type === gl.VERTEX_SHADER);
      const fs = p.shaders.find((x) => x.type === gl.FRAGMENT_SHADER);
      p.info = reflect(vs.src, fs.src);
      p.key = `${hashStr(vs.src)}.${hashStr(fs.src)}`;
    }
    return p.info;
  };
  const ATTR = { mat2: 'FLOAT_MAT2', mat3: 'FLOAT_MAT3', mat4: 'FLOAT_MAT4', vec2: 'FLOAT_VEC2', vec3: 'FLOAT_VEC3', vec4: 'FLOAT_VEC4', float: 'FLOAT' };
  const on = {
    createShader: (type) => ({ __proto__: null, type, src: '' }),
    shaderSource: (sh, src) => void (sh.src = src),
    createProgram: () => make('prog', { shaders: [], info: null, locs: new Map(), uh: 0, key: '' }),
    attachShader: (p, sh) => void p.shaders.push(sh),
    getProgramParameter: (p, k) =>
      k === gl.ACTIVE_UNIFORMS ? info(p).uniforms.length : k === gl.ACTIVE_ATTRIBUTES ? info(p).attributes.length : k === gl.ACTIVE_UNIFORM_BLOCKS ? 0 : true,
    getActiveUniform: (p, i) => info(p).uniforms[i],
    getUniformLocation: (p, name) => {
      if (!p.locs.has(name)) p.locs.set(name, { __proto__: null, program: p, name, n: hashStr(name), v: 0 });
      return p.locs.get(name);
    },
    getActiveAttrib: (p, i) => {
      const a = info(p).attributes[i];
      return { name: a.name, type: gl[ATTR[a.glsl] || 'FLOAT'], size: 1 };
    },
    getAttribLocation: (p, name) => {
      let loc = 0; // as a driver gives them: a mat4 takes 4
      for (const a of info(p).attributes) {
        if (a.name === name) return loc;
        loc += a.glsl === 'mat4' ? 4 : a.glsl === 'mat3' ? 3 : a.glsl === 'mat2' ? 2 : 1;
      }
      return -1;
    },
    // ── objects ──
    createBuffer: () => make('buf', { bytes: null }),
    createVertexArray: () => make('vao', { attribs: {}, elem: null, h: null }),
    createTexture: () => make('tex', { log: 0x811c9dc5, n: 0 }),
    createFramebuffer: () => make('fb', { att: {}, db: '' }),
    createRenderbuffer: () => make('rb', { log: '' }),
    // ── binds ──
    useProgram: (p) => void (S.prog = p),
    deleteBuffer: (o) => void (o && (o.dead = true)),
    deleteVertexArray: (o) => void (o && (o.dead = true)),
    deleteTexture: (o) => void (o && (o.dead = true)),
    deleteProgram: (o) => void (o && (o.dead = true)),
    deleteFramebuffer: (o) => void (o && (o.dead = true)),
    deleteRenderbuffer: (o) => void (o && (o.dead = true)),
    bindVertexArray: (v) => void (S.vao = v),
    bindBuffer: (target, b) => {
      if (target === gl.ARRAY_BUFFER) S.array = b;
      else if (target === gl.ELEMENT_ARRAY_BUFFER) ((vaoNow().elem = b), (vaoNow().h = null));
      else S.other.set(target, b);
    },
    activeTexture: (u) => void (S.unit = u),
    bindTexture: (target, t) => void S.tex.set(S.unit * 65536 + target, t),
    bindFramebuffer: (target, f) => {
      if (target === gl.FRAMEBUFFER) S.drawFb = S.readFb = f;
      else if (target === gl.DRAW_FRAMEBUFFER) S.drawFb = f;
      else S.readFb = f;
    },
    bindRenderbuffer: (target, x) => void (S.rb = x),
    // ── definitions ──
    bufferData: (target, d) => {
      const b = bufferAt(target);
      if (!b) return err(`bufferData: no buffer bound to ${target}`);
      b.bytes = typeof d === 'number' ? new Uint8Array(d) : d ? bytesOf(d).slice() : new Uint8Array(0);
      b.src = d;
      b.ranges = null;
    },
    bufferSubData: (target, offset, d, srcOffset = 0, length = 0) => {
      const b = bufferAt(target);
      if (!b || !b.bytes) return err(`bufferSubData: no buffer (or no storage) bound to ${target}`);
      const src = bytesOf(d, srcOffset, length);
      if (offset + src.length > b.bytes.length) return err(`bufferSubData: ${offset}+${src.length} past the buffer's ${b.bytes.length} bytes (buffer ${b.i})`);
      b.bytes.set(src, offset);
      b.src = d;
      b.ranges = null;
    },
    enableVertexAttribArray: (i) => (((vaoNow().attribs[i] ||= {}).on = 1), (vaoNow().h = null)),
    disableVertexAttribArray: (i) => (((vaoNow().attribs[i] ||= {}).on = 0), (vaoNow().h = null)),
    vertexAttribDivisor: (i, d) => (((vaoNow().attribs[i] ||= {}).div = d), (vaoNow().h = null)),
    vertexAttribPointer: (i, size, type, norm, stride, offset) => {
      if (!S.array) err(`vertexAttribPointer ${i}: no array buffer bound`);
      Object.assign((vaoNow().attribs[i] ||= {}), { buf: S.array?.bytes?.length, size, type, norm, stride, offset });
      (vaoNow().bufs ||= {})[i] = S.array;
      vaoNow().h = null;
    },
    vertexAttribIPointer: (i, size, type, stride, offset) => {
      if (!S.array) err(`vertexAttribIPointer ${i}: no array buffer bound`);
      Object.assign((vaoNow().attribs[i] ||= {}), { buf: S.array?.bytes?.length, size, type, int: 1, stride, offset });
      (vaoNow().bufs ||= {})[i] = S.array;
      vaoNow().h = null;
    },
    framebufferTexture2D: (target, attach, textarget, tex, level) => {
      const f = fbAt(target);
      if (!f) return err('framebufferTexture2D: no framebuffer bound');
      f.att[attach] = `t:${textarget}:${level}`;
    },
    framebufferRenderbuffer: (target, attach, rbTarget, x) => {
      const f = fbAt(target);
      if (!f) return err('framebufferRenderbuffer: no framebuffer bound');
      f.att[attach] = 'r';
    },
    drawBuffers: (list) => {
      const f = S.drawFb;
      if (f) f.db = list.join(',');
    },
    renderbufferStorage: (...a) => (S.rb ? void (S.rb.log += `s${a.slice(1)}`) : err('renderbufferStorage: no renderbuffer bound')),
    renderbufferStorageMultisample: (...a) => (S.rb ? void (S.rb.log += `m${a.slice(1)}`) : err('renderbufferStorageMultisample: no renderbuffer bound')),
    // ── render state ──
    enable: (c) => void S.caps.add(c),
    disable: (c) => void S.caps.delete(c),
  };
  for (const n of ['depthFunc', 'depthMask', 'cullFace', 'frontFace', 'colorMask', 'polygonOffset', 'viewport', 'scissor'])
    on[n] = (...a) => void (S.st[n] = argStr(a));
  for (const n of ['blendFunc', 'blendFuncSeparate', 'blendEquation', 'blendEquationSeparate', 'blendColor']) {
    const family = n.startsWith('blendFunc') ? 'bf' : n.startsWith('blendEquation') ? 'be' : 'bc';
    on[n] = (...a) => void (S.st[family] = n + argStr(a));
  }
  for (const n of `texImage2D texSubImage2D texStorage2D texImage3D texSubImage3D texStorage3D compressedTexImage2D compressedTexSubImage2D
texParameteri texParameterf generateMipmap copyTexImage2D copyTexSubImage2D`.split(/\s+/))
    on[n] = (...a) => {
      const t = texAt(a[0]);
      if (!t) return err(`${n}: no texture bound to ${a[0]} on unit ${S.unit - gl.TEXTURE0}`);
      let s = n;
      for (const x of a)
        s +=
          typeof x === 'number' || typeof x === 'boolean'
            ? `,${x}`
            : x && x.byteLength !== undefined
              ? `,b${x.byteLength}`
              : x && x.width
                ? `,i${x.width}x${x.height}`
                : ',o';
      t.log = fnv(t.log, s);
      t.n++;
    };
  // uniforms: on the program in use only (else INVALID_OPERATION on a real context)
  for (const k of Object.keys(gl)) {
    if (!/^uniform(\d|Matrix)/.test(k)) continue;
    on[k] = (loc, ...a) => {
      if (!loc) return;
      if (loc.program !== S.prog) return err(`${k} "${loc.name}": its program is not the one in use`);
      const v = hashStr(k + argStr(a));
      const p = loc.program;
      p.uh ^= Math.imul(loc.n ^ loc.v, 0x9e3779b1) ^ Math.imul(loc.n ^ v, 0x9e3779b1);
      loc.v = v;
    };
  }
  // draws: the state each one is made under
  const cap = (c) => S.caps.has(gl[c]);
  // (objects are named by what they hold, never by their order of creation: a toggle may change that order)
  const vaoHash = (v) => (v.h ??= hashStr(JSON.stringify(v.attribs) + '|' + (v.elem?.bytes?.length ?? '-')));
  const under = () =>
    `${S.drawFb ? Object.keys(S.drawFb.att).length : '-'}|${S.prog?.key}|${S.prog?.uh}|${vaoHash(vaoNow())}|${S.st.viewport}|${cap('DEPTH_TEST') ? S.st.depthFunc + S.st.depthMask : '-'}|${cap('BLEND') ? `${S.st.bf}${S.st.be}${S.st.bc}` : '-'}|${cap('CULL_FACE') ? S.st.cullFace : '-'}|${S.st.frontFace}|${S.st.colorMask}|${cap('POLYGON_OFFSET_FILL') ? S.st.polygonOffset : '-'}|${cap('SCISSOR_TEST') ? S.st.scissor : '-'}`;
  // the vertex data a draw reads: the bytes of each enabled attribute it reaches (instances, vertices, or
  // the vertices its indices name), and its indices. Hashes kept per buffer until it is written again.
  const SIZE = {
    [gl.FLOAT]: 4,
    [gl.UNSIGNED_BYTE]: 1,
    [gl.BYTE]: 1,
    [gl.UNSIGNED_SHORT]: 2,
    [gl.SHORT]: 2,
    [gl.UNSIGNED_INT]: 4,
    [gl.INT]: 4,
    [gl.HALF_FLOAT]: 2,
  };
  const rangeHash = (b, from, to) => {
    if (!b?.bytes) return 'none';
    const k = from * 4294967296 + to;
    const m = (b.ranges ||= new Map());
    let h = m.get(k);
    if (h === undefined) m.set(k, (h = hashBytes(b.bytes.subarray(Math.min(from, b.bytes.length), Math.min(to, b.bytes.length)))));
    return h;
  };
  const indexSpan = (b, type, offset, count) => {
    if (!b?.bytes) return [0, 0];
    const k = -(offset * 4294967296 + count) - 1;
    const m = (b.ranges ||= new Map());
    let span = m.get(k);
    if (span === undefined) {
      const per = SIZE[type] || 2;
      const end = Math.min(b.bytes.length, offset + count * per);
      const view = new DataView(b.bytes.buffer, b.bytes.byteOffset, b.bytes.length);
      let lo = Infinity;
      let hi = -1;
      for (let o = offset; o + per <= end; o += per) {
        const x = per === 4 ? view.getUint32(o, true) : per === 2 ? view.getUint16(o, true) : view.getUint8(o);
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      m.set(k, (span = [lo === Infinity ? 0 : lo, hi + 1]));
    }
    return span;
  };
  const dataRead = (n, a) => {
    const v = vaoNow();
    const indexed = n !== 'drawArrays' && n !== 'drawArraysInstanced';
    const instances = n === 'drawArraysInstanced' ? a[3] : n === 'drawElementsInstanced' ? a[4] : 1;
    let first = a[1];
    let end = a[1] + a[2];
    let out = '';
    if (indexed) {
      const [type, offset, count] = n === 'drawRangeElements' ? [a[4], a[5], a[3]] : [a[2], a[3], a[1]];
      [first, end] = indexSpan(v.elem, type, offset, count);
      out += rangeHash(v.elem, offset, offset + count * (SIZE[type] || 2)) + '/';
    }
    for (const i in v.attribs) {
      const at = v.attribs[i];
      if (!at.on || at.size === undefined) continue;
      const bytes = at.size * (SIZE[at.type] || 4);
      const stride = at.stride || bytes;
      const [from, to] = at.div ? [0, Math.ceil(instances / at.div)] : [first, end];
      // (up to the end of the last element read, not of its stride: what follows belongs to the next, unread)
      out += (to > from ? rangeHash(v.bufs?.[i], at.offset + from * stride, at.offset + (to - 1) * stride + bytes) : '-') + ',';
    }
    return out;
  };
  for (const n of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'])
    on[n] = (...a) => {
      if (!S.prog) err(`${n}: no program in use`);
      else S.prog.drawnAt = ++drawn;
      draws++;
      const u = `${n}${argStr(a)}${under()}|${dataRead(n, a)}`;
      if (api.trace) api.trace.push(u);
      drawHash = fnv(drawHash, u);
    };

  // every method: counted, tracked, then the fake's own
  for (const k of Object.keys(gl)) {
    const d = Object.getOwnPropertyDescriptor(gl, k);
    if (!d || typeof d.value !== 'function') continue;
    const f = d.value;
    const t = on[k];
    const own = t && (k.startsWith('create') || k.startsWith('get') || k === 'shaderSource' || k === 'attachShader'); // ours replaces the fake's
    gl[k] = own
      ? (...a) => ((calls[k] = (calls[k] || 0) + 1), t(...a))
      : t
        ? (...a) => ((calls[k] = (calls[k] || 0) + 1), t(...a), f(...a))
        : (...a) => ((calls[k] = (calls[k] || 0) + 1), f(...a));
  }

  const api = {
    calls,
    errors,
    trace: null, // an array: every draw call's state is pushed to it (to find what differs)
    /** Calls that reached the context since the last take, by name; then counted from zero. */
    take() {
      const out = { ...calls };
      for (const k in calls) delete calls[k];
      return out;
    },
    /** The hash of the draw calls made since the last call (each with the state it was made under), and their count. */
    takeDraws() {
      const out = [drawHash >>> 0, draws];
      drawHash = 0x811c9dc5;
      draws = 0;
      return out;
    },
    /** From now on, deep() gives the programs drawn with (the uniforms of a program not drawn since are sent
     *  again by three before its next draw: what they hold meanwhile does not show). */
    mark() {
      markAt = drawn;
    },
    /** For a failing check: the live buffers ([content hash, the array last sent to it]) and the uniforms of the
     *  programs drawn since mark() (program → { uniform: value hash }). */
    detail() {
      const bufs = made.buf.filter((b) => !b.dead && b.bytes).map((b) => [`${b.bytes.length}:${hashBytes(b.bytes)}`, b.src]);
      const progs = {};
      for (const p of made.prog)
        if (!p.dead && (p.drawnAt || 0) > markAt) progs[`${p.key}:${p.uh >>> 0}`] = Object.fromEntries([...p.locs.values()].map((l) => [l.name, l.v]));
      return { bufs, progs };
    },
    /** The live programs' shader sources and active uniforms (the matte check). */
    shaders() {
      return made.prog
        .filter((p) => !p.dead && p.shaders.length === 2)
        .map((p) => ({
          vs: p.shaders.find((x) => x.type === gl.VERTEX_SHADER).src,
          fs: p.shaders.find((x) => x.type === gl.FRAGMENT_SHADER).src,
          uniforms: info(p).uniforms.map((u) => u.name),
          drawn: Boolean(p.drawnAt),
        }));
    },
    /** What outlives a frame, one hash per live object, sorted (not in their order of creation): buffers
     *  (contents), vertex arrays (layouts), programs drawn since mark() (uniform values), textures (what defined
     *  them), framebuffers (attachments). */
    deep() {
      const live = (list) => list.filter((o) => !o.dead);
      return {
        buf: live(made.buf)
          .map((b) => (b.bytes ? `${b.bytes.length}:${hashBytes(b.bytes)}` : '-'))
          .sort(),
        vao: live(made.vao)
          .map((v) => `${hashStr(JSON.stringify(v.attribs) + '|' + (v.elem?.bytes?.length ?? '-'))}`)
          .sort(),
        prog: live(made.prog)
          .filter((p) => (p.drawnAt || 0) > markAt)
          .map((p) => `${p.key}:${p.uh >>> 0}`)
          .sort(),
        tex: live(made.tex)
          .map((t) => `${t.n}:${t.log >>> 0}`)
          .sort(),
        fb: live(made.fb)
          .map((f) => JSON.stringify(f.att) + f.db)
          .sort(),
        rb: live(made.rb)
          .map((x) => x.log)
          .sort(),
      };
    },
  };
  return api;
}
