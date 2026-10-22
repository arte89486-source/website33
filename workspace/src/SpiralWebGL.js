import { captionScale, drawTitleBadge } from './Caption.js';

const VERTEX_SHADER = `#version 300 es
layout(location=0) in vec2 a_position;
layout(location=1) in vec2 a_uv;
layout(location=2) in float a_edge;
layout(location=3) in vec2 a_card;
uniform vec2 u_viewport;
uniform vec2 u_horizon;
out vec2 v_uv;
out float v_edge;
out vec2 v_card;
out float v_tangent;
void main() {
  vec2 clip = a_position / u_viewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_uv;
  v_edge = a_edge;
  v_card = a_card;
  v_tangent = clamp((u_horizon.y - abs(a_position.x - u_horizon.x) - 0.75) / 5.0,
    0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_edge;
in vec2 v_card;
in float v_tangent;
uniform sampler2D u_image;
uniform float u_fringe;
uniform float u_manualAA;
uniform vec4 u_overlay;
out vec4 finalColor;
void main() {
  if (u_overlay.a > 0.0) {
    finalColor = u_overlay;
    return;
  }
  vec4 color = texture(u_image, v_uv);
  float strength = clamp(abs(v_edge) * u_fringe, 0.0, 1.0);
  vec3 edgeColor = v_edge >= 0.0 ? vec3(0.31, 0.66, 1.0) : vec3(1.0, 0.70, 0.28);
  color.rgb = mix(color.rgb, edgeColor, strength * 0.07);
  float edgePixels = min(v_card.y, 1.0 - v_card.y) / max(fwidth(v_card.y), 0.000001);
  float line = (1.0 - smoothstep(0.0, 2.4, edgePixels)) * strength * 0.78;
  vec3 lineColor = v_card.y < 0.5 ? vec3(0.31, 0.66, 1.0) : vec3(1.0, 0.70, 0.28);
  color.rgb = mix(color.rgb, lineColor, line);
  float coverage = 1.0;
  if (u_manualAA > 0.5) {
    float uPixel = max(fwidth(v_card.x), 0.000001);
    float vPixel = max(fwidth(v_card.y), 0.000001);
    float uCoverage = clamp(min(v_card.x, 1.0 - v_card.x) / uPixel + 0.5, 0.0, 1.0);
    float vCoverage = clamp(min(v_card.y, 1.0 - v_card.y) / vPixel + 0.5, 0.0, 1.0);
    coverage = uCoverage * vCoverage;
  }
  finalColor = vec4(color.rgb, color.a * coverage * v_tangent);
}`;

let cachedSoftwareRenderer;

function isSoftwareRenderer() {
  if (cachedSoftwareRenderer !== undefined) return cachedSoftwareRenderer;
  const probe = document.createElement('canvas').getContext('webgl2', {
    powerPreference: 'high-performance',
  });
  const info = probe?.getExtension('WEBGL_debug_renderer_info');
  const name = info ? probe.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  cachedSoftwareRenderer = /SwiftShader|llvmpipe|software rasterizer/i.test(name);
  probe?.getExtension('WEBGL_lose_context')?.loseContext();
  return cachedSoftwareRenderer;
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Spiral shader failed: ${message}`);
  }
  return shader;
}

function rgbOf(color) {
  if (!/^#[0-9a-f]{6}$/i.test(color || '')) return [236 / 255, 236 / 255, 236 / 255];
  return [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16) / 255);
}

/** A single textured triangle mesh per photo, with continuous UV coordinates. */
export class SpiralWebGL {
  constructor(canvas, onContextRestored) {
    this.canvas = canvas;
    this.software = isSoftwareRenderer();
    this.gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: !this.software,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!this.gl) return;
    this.onContextRestored = onContextRestored;
    this.atlasTexture = null;
    this.atlasImages = null;
    this.atlasRegions = new Map();
    this.lost = false;
    this.handleLost = (event) => { event.preventDefault(); this.lost = true; };
    this.handleRestored = () => {
      this.lost = false;
      this.atlasTexture = null;
      this.atlasImages = null;
      this.atlasRegions.clear();
      this.initialize();
      this.onContextRestored();
    };
    canvas.addEventListener('webglcontextlost', this.handleLost);
    canvas.addEventListener('webglcontextrestored', this.handleRestored);
    this.initialize();
  }

  initialize() {
    const gl = this.gl;
    const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`Spiral shader link failed: ${message}`);
    }
    this.program = program;
    this.buffer = gl.createBuffer();
    this.viewport = gl.getUniformLocation(program, 'u_viewport');
    this.horizon = gl.getUniformLocation(program, 'u_horizon');
    this.fringe = gl.getUniformLocation(program, 'u_fringe');
    this.manualAA = gl.getUniformLocation(program, 'u_manualAA');
    this.overlay = gl.getUniformLocation(program, 'u_overlay');
    this.image = gl.getUniformLocation(program, 'u_image');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const stride = 7 * Float32Array.BYTES_PER_ELEMENT;
    for (const [index, width, offset] of [[0, 2, 0], [1, 2, 2], [2, 1, 4], [3, 2, 5]]) {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, width, gl.FLOAT, false, stride,
        offset * Float32Array.BYTES_PER_ELEMENT);
    }
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  prepareAtlas(images, aspect, titles = [], viewportWidth = 800) {
    if (!this.gl || this.lost) return;
    const titleSignature = titles.join('\u001f');
    const titleScale = captionScale(viewportWidth);
    if (this.atlasTexture && this.atlasImages === images && this.atlasAspect === aspect &&
      this.atlasTitles === titleSignature && this.atlasTitleScale === titleScale) return;
    const gl = this.gl;
    const count = Math.max(1, images.length);
    const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(count * Math.max(.3, aspect)))));
    const rows = Math.ceil(count / columns);
    const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const cellWidth = Math.max(16, Math.floor(Math.min(1024, maximum / columns,
      maximum * Math.max(.3, aspect) / rows)));
    const cellHeight = Math.max(16, Math.min(Math.floor(maximum / rows),
      Math.floor(cellWidth / Math.max(.3, aspect))));
    const surface = document.createElement('canvas');
    surface.width = cellWidth * columns;
    surface.height = cellHeight * rows;
    const ctx = surface.getContext('2d', { alpha: true });
    ctx.imageSmoothingQuality = 'high';
    const regions = new Map();
    for (let i = 0; i < images.length; i++) {
      const image = images[i];
      if (!image?.naturalWidth) continue;
      const x = (i % columns) * cellWidth + 1;
      const y = Math.floor(i / columns) * cellHeight + 1;
      const width = cellWidth - 2;
      const height = cellHeight - 2;
      const cover = Math.max(width / image.naturalWidth, height / image.naturalHeight);
      const sourceWidth = width / cover;
      const sourceHeight = height / cover;
      ctx.drawImage(image, (image.naturalWidth - sourceWidth) / 2,
        (image.naturalHeight - sourceHeight) / 2, sourceWidth, sourceHeight,
        x, y, width, height);
      drawTitleBadge(ctx, titles[i], x, y, width, height, titleScale);
      // UVs stop at texel centers, so filtering cannot bleed into a neighbour.
      regions.set(image, {
        u0: (x + .5) / surface.width,
        v0: (y + .5) / surface.height,
        uScale: (width - 1) / surface.width,
        vScale: (height - 1) / surface.height,
      });
    }
    const texture = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, surface);
    } catch (error) {
      gl.deleteTexture(texture);
      console.warn('Spiral Flux: this image cannot be uploaded to the GPU.', error);
      return;
    }
    if (this.atlasTexture) gl.deleteTexture(this.atlasTexture);
    this.atlasTexture = texture;
    this.atlasRegions = regions;
    this.atlasImages = images;
    this.atlasAspect = aspect;
    this.atlasTitles = titleSignature;
    this.atlasTitleScale = titleScale;
  }

  getRegion(image) {
    return this.atlasRegions.get(image);
  }

  retainImages() {
    // The previous frame stays visible until the replacement atlas is ready.
    this.atlasImages = null;
  }

  render(groupsBehind, groupsFront, config, width, height, horizonX) {
    if (!this.gl || this.lost || !this.atlasTexture) return;
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.uniform2f(this.viewport, width, height);
    gl.uniform2f(this.horizon, width / 2, horizonX);
    gl.uniform1f(this.fringe, config.fringe);
    gl.uniform1f(this.manualAA, this.software ? 1 : 0);
    gl.uniform1i(this.image, 0);
    gl.uniform4f(this.overlay, 0, 0, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);

    const drawGroups = (groups) => {
      const size = groups.reduce((length, group) => length + group.vertices.length, 0);
      if (size < 21) return;
      const vertices = new Float32Array(size);
      let offset = 0;
      for (const group of groups) {
        vertices.set(group.vertices, offset);
        offset += group.vertices.length;
      }
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, size / 7);
    };

    drawGroups(groupsBehind);
    if (config.backFade > 0) {
      const [r, g, b] = rgbOf(config.background);
      gl.uniform4f(this.overlay, r, g, b, config.backFade);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
        0, 0, 0, 0, 0, 0, 0,  0, height, 0, 0, 0, 0, 0,  width, 0, 0, 0, 0, 0, 0,
        width, 0, 0, 0, 0, 0, 0,  0, height, 0, 0, 0, 0, 0,  width, height, 0, 0, 0, 0, 0,
      ]), gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.uniform4f(this.overlay, 0, 0, 0, 0);
    }
    drawGroups(groupsFront);
  }

  destroy() {
    if (!this.gl) return;
    const gl = this.gl;
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleRestored);
    if (!this.lost) {
      if (this.atlasTexture) gl.deleteTexture(this.atlasTexture);
      gl.deleteBuffer(this.buffer);
      gl.deleteProgram(this.program);
    }
    this.atlasTexture = null;
    this.atlasRegions.clear();
    this.atlasImages = null;
  }
}
