// A fake WebGL 2 context, to run the real renderer (three.js and all) in Node: every call is accepted and
// nothing is drawn, but the draw calls are counted. What three decides to draw, in which pass, with which
// program, stays what it is in a browser; only the GPU is missing.
//  - programs link with no active attribute and no active uniform: three then uploads nothing (fast), and
//    still selects, switches and counts its programs as usual;
//  - the constants are the names three.js reads (taken from its own source), each a distinct number;
//  - a method missing here throws (`gl.x is not a function`): add its name to METHODS.
import fs from 'node:fs';

const METHODS = `activeTexture attachShader bindAttribLocation bindBuffer bindFramebuffer bindRenderbuffer bindTexture
blendColor blendEquation blendEquationSeparate blendFunc blendFuncSeparate bufferData bufferSubData clear clearColor
clearDepth clearStencil colorMask compileShader compressedTexImage2D compressedTexSubImage2D copyTexImage2D
copyTexSubImage2D cullFace deleteBuffer deleteFramebuffer deleteProgram deleteRenderbuffer deleteShader deleteTexture
depthFunc depthMask depthRange detachShader disable disableVertexAttribArray enable enableVertexAttribArray finish flush
framebufferRenderbuffer framebufferTexture2D frontFace generateMipmap hint lineWidth linkProgram pixelStorei
polygonOffset readPixels renderbufferStorage sampleCoverage scissor stencilFunc stencilFuncSeparate stencilMask
stencilMaskSeparate stencilOp stencilOpSeparate texImage2D texParameterf texParameteri texSubImage2D uniform1f
uniform1fv uniform1i uniform1iv uniform2f uniform2fv uniform2i uniform2iv uniform3f uniform3fv uniform3i uniform3iv
uniform4f uniform4fv uniform4i uniform4iv uniformMatrix2fv uniformMatrix3fv uniformMatrix4fv useProgram
validateProgram vertexAttrib1f vertexAttrib1fv vertexAttrib2f vertexAttrib2fv vertexAttrib3f vertexAttrib3fv
vertexAttrib4f vertexAttrib4fv vertexAttribPointer viewport beginQuery beginTransformFeedback bindBufferBase
bindBufferRange bindSampler bindTransformFeedback bindVertexArray blitFramebuffer clearBufferfi clearBufferfv
clearBufferiv clearBufferuiv compressedTexImage3D compressedTexSubImage3D copyBufferSubData copyTexSubImage3D
deleteQuery deleteSampler deleteSync deleteTransformFeedback deleteVertexArray drawBuffers endQuery
endTransformFeedback framebufferTextureLayer getBufferSubData invalidateFramebuffer invalidateSubFramebuffer
pauseTransformFeedback readBuffer renderbufferStorageMultisample resumeTransformFeedback samplerParameterf
samplerParameteri texImage3D texStorage2D texStorage3D texSubImage3D transformFeedbackVaryings uniform1ui uniform1uiv
uniform2ui uniform2uiv uniform3ui uniform3uiv uniform4ui uniform4uiv uniformBlockBinding uniformMatrix2x3fv
uniformMatrix2x4fv uniformMatrix3x2fv uniformMatrix3x4fv uniformMatrix4x2fv uniformMatrix4x3fv vertexAttribDivisor
vertexAttribI4i vertexAttribI4iv vertexAttribI4ui vertexAttribI4uiv vertexAttribIPointer waitSync makeXRCompatible`.split(/\s+/);

// every UPPER_CASE member three.js (and its addons) reads: the GL constants it may ask for
const VENDOR = new URL('../../game/vendor/three/', import.meta.url);
function constantNames() {
  const names = new Set();
  const files = ['three.module.min.js', 'three.core.min.js'];
  const post = new URL('addons/postprocessing/', VENDOR);
  if (fs.existsSync(post)) for (const f of fs.readdirSync(post)) files.push('addons/postprocessing/' + f);
  for (const f of files) {
    const src = fs.readFileSync(new URL(f, VENDOR), 'utf8');
    for (const m of src.matchAll(/\.([A-Z][A-Z0-9_]+)\b/g)) names.add(m[1]);
  }
  return [...names].sort();
}
let CONSTANTS = null;

const EXTENSIONS = ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'EXT_texture_filter_anisotropic'];

/** Draw calls counted by every fake context, for the frame being measured (reset it at will). */
export const glStats = { draws: 0, empty: 0 };

/** A fake WebGL 2 context for `canvas` (its size: the drawing buffer). */
export function fakeWebGL2(canvas) {
  CONSTANTS ||= constantNames();
  const gl = { canvas };
  let id = 0x1000;
  for (const k of CONSTANTS) gl[k] = id++;
  for (const k of METHODS) gl[k] = () => {};
  const handle = () => ({ __proto__: null }); // a texture, buffer, program…
  const draw = (count, instances = 1) => {
    glStats.draws++;
    if (!(count > 0) || !(instances > 0)) glStats.empty++;
  };
  const params = new Map([
    [gl.VERSION, 'WebGL 2.0 (fake)'],
    [gl.SHADING_LANGUAGE_VERSION, 'WebGL GLSL ES 3.00 (fake)'],
    [gl.VENDOR, 'fake'],
    [gl.RENDERER, 'fake'],
    [gl.MAX_TEXTURE_SIZE, 4096],
    [gl.MAX_CUBE_MAP_TEXTURE_SIZE, 4096],
    [gl.MAX_RENDERBUFFER_SIZE, 4096],
    [gl.MAX_3D_TEXTURE_SIZE, 2048],
    [gl.MAX_ARRAY_TEXTURE_LAYERS, 256],
    [gl.MAX_SAMPLES, 4],
    [gl.MAX_TEXTURE_IMAGE_UNITS, 16],
    [gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS, 16],
    [gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS, 32],
    [gl.MAX_VERTEX_ATTRIBS, 16],
    [gl.MAX_VERTEX_UNIFORM_VECTORS, 1024],
    [gl.MAX_FRAGMENT_UNIFORM_VECTORS, 1024],
    [gl.MAX_VARYING_VECTORS, 16],
    [gl.MAX_DRAW_BUFFERS, 4],
    [gl.MAX_COLOR_ATTACHMENTS, 4],
  ]);
  Object.assign(gl, {
    get drawingBufferWidth() {
      return canvas.width;
    },
    get drawingBufferHeight() {
      return canvas.height;
    },
    drawingBufferColorSpace: 'srgb',
    getParameter: (p) => {
      if (p === gl.VIEWPORT || p === gl.SCISSOR_BOX) return new Int32Array([0, 0, canvas.width, canvas.height]);
      return params.has(p) ? params.get(p) : 16;
    },
    getExtension: (n) => (EXTENSIONS.includes(n) ? { MAX_TEXTURE_MAX_ANISOTROPY_EXT: id++, TEXTURE_MAX_ANISOTROPY_EXT: id++ } : null),
    getSupportedExtensions: () => EXTENSIONS.slice(),
    getContextAttributes: () => ({
      alpha: false,
      antialias: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    }),
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getShaderParameter: () => true,
    getProgramParameter: (p, k) => (k === gl.ACTIVE_UNIFORMS || k === gl.ACTIVE_ATTRIBUTES || k === gl.ACTIVE_UNIFORM_BLOCKS ? 0 : true),
    getActiveAttrib: () => null,
    getActiveUniform: () => null,
    getAttribLocation: () => -1,
    getUniformLocation: () => null,
    getUniformBlockIndex: () => 0xffffffff,
    getActiveUniformBlockParameter: () => 0,
    getActiveUniforms: () => [],
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getShaderSource: () => '',
    shaderSource: () => {},
    checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
    isContextLost: () => false,
    getError: () => 0,
    getInternalformatParameter: () => new Int32Array([4]),
    getRenderbufferParameter: () => 0,
    getTexParameter: () => 0,
    getBufferParameter: () => 0,
    getFramebufferAttachmentParameter: () => 0,
    getIndexedParameter: () => null,
    getQueryParameter: () => 0,
    getSyncParameter: () => 0,
    clientWaitSync: () => 0,
    fenceSync: handle,
    createTexture: handle,
    createBuffer: handle,
    createFramebuffer: handle,
    createRenderbuffer: handle,
    createProgram: handle,
    createShader: handle,
    createVertexArray: handle,
    createQuery: handle,
    createSampler: handle,
    createTransformFeedback: handle,
    isEnabled: () => false,
    drawArrays: (mode, first, count) => draw(count),
    drawElements: (mode, count) => draw(count),
    drawRangeElements: (mode, start, end, count) => draw(count),
    drawArraysInstanced: (mode, first, count, n) => draw(count, n),
    drawElementsInstanced: (mode, count, type, offset, n) => draw(count, n),
  });
  return gl;
}
