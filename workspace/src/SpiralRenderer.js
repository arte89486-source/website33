import { SpiralWebGL } from './SpiralWebGL.js';
import { captionScale, drawTitleBadge } from './Caption.js';

const TAU = Math.PI * 2;
const TO_RAD = Math.PI / 180;
const modulo = (n, by) => ((n % by) + by) % by;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * A canvas interpretation of a photographic ribbon travelling around a helix.
 * Each photograph bends into a continuously textured GPU mesh, with a 2D
 * fallback for browsers that don't offer WebGL2.
 */
export class SpiralRenderer {
  constructor(root, canvas, config, onIndexChange = () => {}) {
    this.root = root;
    this.canvas = canvas;
    this.gpu = new SpiralWebGL(canvas, () => this.requestFrame());
    this.ctx = this.gpu.gl ? null : canvas.getContext('2d', { alpha: true });
    this.settings = config;
    this.onIndexChange = onIndexChange;
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.radius = 1;
    this.unit = 1;
    this.position = 0;
    this.destination = 0;
    this.ripple = 0;
    this.frameId = 0;
    this.lastFrame = 0;
    this.images = [];
    this.imageSources = [];
    this.imageLoadVersion = 0;
    this.prepared = new WeakMap();
    this.running = false;
    this.drag = null;
    this.disposed = false;
    this.visible = true;
    this.activeIndex = -1;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.handleWheel = this.handleWheel.bind(this);
    this.handleKey = this.handleKey.bind(this);
    this.handlePointerDown = this.handlePointerDown.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerUp = this.handlePointerUp.bind(this);
    this.handleMotionChange = () => this.requestFrame();
    this.handleVisibility = () => { if (!document.hidden) this.requestFrame(); };
    this.handleFrame = this.handleFrame.bind(this);

    root.addEventListener('wheel', this.handleWheel, { passive: false });
    root.addEventListener('keydown', this.handleKey);
    root.addEventListener('pointerdown', this.handlePointerDown);
    root.addEventListener('pointermove', this.handlePointerMove);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      root.addEventListener(event, this.handlePointerUp);
    }
    document.addEventListener('visibilitychange', this.handleVisibility);
    this.reducedMotion.addEventListener('change', this.handleMotionChange);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(root);
    this.intersectionObserver = new IntersectionObserver((entries) => {
      this.visible = entries.some((entry) => entry.isIntersecting);
      if (this.visible) this.requestFrame();
    });
    this.intersectionObserver.observe(root);
    this.loadImages(config.images);
    this.resize();
  }

  getGeometry() {
    const cfg = this.settings;
    const d = Number(cfg.depth) || 4.7;
    const slot = (Number(cfg.cardArc) + Number(cfg.gap)) * TO_RAD;
    const photoArc = Number(cfg.cardArc) * TO_RAD;
    const photoHeight = photoArc / Math.max(.3, Number(cfg.aspect));
    return {
      depth: d,
      horizon: Math.acos(1 / d),
      slot,
      fill: photoArc / slot,
      photoHeight,
      rise: photoHeight * Number(cfg.turnSpacing) / TAU,
    };
  }

  resize() {
    if (this.disposed || (!this.ctx && !this.gpu.gl)) return;
    const bounds = this.root.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) return;

    const previousUnit = this.unit;
    this.width = bounds.width;
    this.height = bounds.height;
    const deviceDpr = window.devicePixelRatio || 1;
    // Software rasterizers struggle with high-density, full-window animation.
    // Use an adaptive buffer there; real GPU contexts retain native crispness.
    this.dpr = !this.gpu.gl ? Math.min(deviceDpr, 1)
      : this.gpu.software
        ? Math.min(deviceDpr, 1, Math.sqrt(800000 / (this.width * this.height)))
        : Math.min(deviceDpr, 2);

    // Preserve the reference's cylindrical proportions at any window size;
    // the window itself, not an inner artboard, is the only clipping boundary.
    const aspect = Math.max(.25, this.settings.viewportWidth / this.settings.viewportHeight);
    const sceneHeight = Math.min(this.height, this.width / aspect);
    const { depth, slot } = this.getGeometry();
    this.radius = Math.min(this.width * (this.width < 600 ? .42 : .3), sceneHeight * .5)
      * (this.settings.size / 100) * Math.sqrt(depth * depth - 1);
    this.unit = this.radius * slot / (depth - 1);
    if (previousUnit > 1 && Number.isFinite(previousUnit)) {
      this.position *= this.unit / previousUnit;
      this.destination *= this.unit / previousUnit;
    }

    // Assigning canvas.width/height clears it instantly, before the next paint.
    // Never do that for a slider update or a ResizeObserver callback with the
    // same physical dimensions: it is visible as a flash during interaction.
    const pixelWidth = Math.ceil(this.width * this.dpr);
    const pixelHeight = Math.ceil(this.height * this.dpr);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
      if (this.ctx) {
        this.ctx.imageSmoothingEnabled = true;
        this.ctx.imageSmoothingQuality = 'high';
      }
    }
    this.requestFrame();
  }

  update(config) {
    const old = this.settings;
    this.settings = config;
    if (old.images !== config.images && JSON.stringify(old.images) !== JSON.stringify(config.images)) {
      this.loadImages(config.images);
    }
    if (old.aspect !== config.aspect) this.prepared = new WeakMap();
    if (['viewportWidth', 'viewportHeight', 'cardArc', 'gap', 'size', 'depth']
      .some((key) => old[key] !== config[key])) this.resize();
    else this.requestFrame();
  }

  loadImages(urls) {
    const generation = ++this.imageLoadVersion;
    const previous = this.images;
    const previousUrls = this.imageSources;
    const requested = [...(urls || [])];
    const pending = requested.map((url, index) => {
      if (previousUrls?.[index] === url && previous[index]?.naturalWidth) {
        return Promise.resolve(previous[index]);
      }
      return new Promise((resolve) => {
        const image = new Image();
        image.decoding = 'async';
        image.onload = () => {
          if (image.decode) image.decode().catch(() => {}).finally(() => resolve(image));
          else resolve(image);
        };
        image.onerror = () => resolve(previous[index] || null);
        image.src = url;
      });
    });
    // Keep the last complete gallery visible while replacements load. Switching
    // to a half-loaded array produced the brief missing-photo flashes.
    Promise.all(pending).then((ready) => {
      if (this.disposed || generation !== this.imageLoadVersion) return;
      const oldCount = this.images.length;
      this.images = ready;
      this.imageSources = requested;
      this.gpu.retainImages(ready);
      if (oldCount && oldCount !== ready.length && ready.length) {
        this.position = modulo(this.position / this.unit, ready.length) * this.unit;
        this.destination = modulo(this.destination / this.unit, ready.length) * this.unit;
      }
      this.activeIndex = -1;
      this.requestFrame();
    });
  }

  getTexture(image, height, index) {
    if (!image || !image.complete || !image.naturalWidth) return null;
    const desiredHeight = Math.max(1, Math.round(height));
    const desiredWidth = Math.max(1, Math.round(desiredHeight * this.settings.aspect));
    const label = this.settings.titles?.[index] || '';
    const scale = captionScale(this.width);
    const cached = this.prepared.get(image);
    if (cached && cached.width === desiredWidth && cached.height === desiredHeight &&
      cached.captionTitle === label && cached.captionScale === scale) return cached;
    const texture = document.createElement('canvas');
    texture.width = desiredWidth;
    texture.height = desiredHeight;
    const ctx = texture.getContext('2d');
    if (!ctx) return null;
    const coverScale = Math.max(desiredWidth / image.naturalWidth, desiredHeight / image.naturalHeight);
    const sourceWidth = desiredWidth / coverScale;
    const sourceHeight = desiredHeight / coverScale;
    ctx.drawImage(image,
      (image.naturalWidth - sourceWidth) / 2, (image.naturalHeight - sourceHeight) / 2,
      sourceWidth, sourceHeight, 0, 0, desiredWidth, desiredHeight);
    drawTitleBadge(ctx, label, 0, 0, desiredWidth, desiredHeight, scale);
    texture.captionTitle = label;
    texture.captionScale = scale;
    this.prepared.set(image, texture);
    return texture;
  }

  requestFrame() {
    if (this.frameId || this.disposed || !this.visible || document.hidden) return;
    if (!this.running) this.lastFrame = performance.now();
    this.running = true;
    this.frameId = requestAnimationFrame(this.handleFrame);
  }

  handleFrame(time) {
    this.frameId = 0;
    if (this.disposed || !this.visible || document.hidden) {
      this.running = false;
      return;
    }
    const elapsed = clamp((time - this.lastFrame) / 1000, 0, .05);
    this.lastFrame = time;
    const reduce = this.reducedMotion.matches;
    if (!reduce && !this.drag) this.destination += this.settings.autoplay * elapsed;
    const last = this.position;
    const ease = reduce ? 1 : 1 - Math.exp(-this.settings.smoothing * elapsed);
    this.position += (this.destination - this.position) * ease;
    const speed = (this.position - last) / Math.max(elapsed, .001);
    const wantedRipple = reduce ? 0 : clamp(speed / 1800, -1, 1) * this.height * .05 * this.settings.wave;
    this.ripple += (wantedRipple - this.ripple) * (1 - Math.exp(-10 * elapsed));
    if (reduce) this.ripple = 0;
    if (this.images.length && this.unit > 1 && Math.abs(this.position) > this.images.length * this.unit * 50) {
      const span = Math.trunc(this.position / (this.images.length * this.unit)) * this.images.length * this.unit;
      this.position -= span;
      this.destination -= span;
    }
    this.draw();
    if (this.images.length) {
      const index = modulo(Math.round(this.position / this.unit), this.images.length);
      if (index !== this.activeIndex) {
        this.activeIndex = index;
        this.onIndexChange(index);
      }
    }
    if (this.drag || Math.abs(this.destination - this.position) > .05 ||
      Math.abs(this.ripple) > .05 || (!reduce && this.settings.autoplay > 0)) {
      this.frameId = requestAnimationFrame(this.handleFrame);
    } else {
      this.running = false;
    }
  }

  draw() {
    const ctx = this.ctx;
    const useGPU = !!this.gpu.gl;
    if ((!ctx && !useGPU) || !this.images.length || this.width < 1) return;
    if (useGPU && this.gpu.lost) return;
    const { width: w, height: h, dpr, radius, settings: cfg } = this;
    if (!useGPU) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
    }

    const { depth, horizon, slot, fill, photoHeight, rise } = this.getGeometry();
    const centerX = w / 2;
    const centerY = h / 2;
    const edge = Math.min(cfg.edgeZone * TO_RAD, horizon * .9, (Math.PI - horizon) * .9);
    const smear = Math.min(.9, cfg.smear);
    const flare = cfg.flare * .6;
    const halfAngle = .8 * TO_RAD;
    // Keep the true cylindrical turning point. Stretching its projection to
    // the window edge changed the shape and hid the side-to-back transition.
    const maxProjectionX = Math.abs(radius * Math.sin(horizon) / (depth - Math.cos(horizon)));
    const edgeStrokes = [];
    if (useGPU) this.gpu.prepareAtlas(this.images, cfg.aspect, cfg.titles, w);
    const textureHeight = Math.min(2048, Math.ceil(
      radius * photoHeight / (depth - 1) * (1 + flare) * dpr));

    // The entry and exit zones stretch a card just before it turns away.
    function smoothEdge(x) {
      if (x <= 0) return Math.pow(edge + x, 3) / (3 * edge * edge);
      return 2 * edge / 3 - Math.pow(edge - x, 3) / (3 * edge * edge);
    }
    function cumulativeEdge(theta, anchor) {
      const revolutions = Math.floor((theta - anchor + edge) / TAU);
      const withinTurn = theta - anchor - revolutions * TAU;
      return revolutions * 2 * edge / 3 +
        (withinTurn >= edge ? 2 * edge / 3 : smoothEdge(withinTurn));
    }
    function deform(theta) {
      return theta - smear * (cumulativeEdge(theta, 0) + cumulativeEdge(theta, 2 * horizon));
    }
    function projectX(theta) {
      return radius * Math.sin(theta) / (depth - Math.cos(theta));
    }
    function atEdge(theta) {
      return Math.pow(Math.max(0, (edge - Math.abs(Math.abs(theta) - horizon)) / edge), 2);
    }
    const phase = this.position / this.unit + fill / 2 - deform(horizon) / slot;
    const envelope = (h / 2 + radius * photoHeight * (1 + flare) / (depth - 1))
      * (depth + 1) / radius;
    const angleMin = horizon - envelope / rise;
    const angleMax = horizon + envelope / rise;

    const toPoint = (theta, wrapped, index, edgeStrength) => {
      const perspective = 1 / (depth - Math.cos(wrapped));
      const x = centerX + projectX(wrapped);
      const wavePosition = (x / w) * TAU * cfg.frequency + (this.position / w) * 1.5;
      const cardHeight = radius * photoHeight * perspective * (1 + edgeStrength * flare)
        * (1 + Math.cos(wavePosition) * Math.abs(this.ripple) / h * .15);
      const ideal = (index + fill / 2 - phase) * slot + theta - deform(theta);
      const tilted = ideal + cfg.tilt * (theta - ideal);
      return {
        x,
        y: centerY - radius * rise * (horizon - tilted) * perspective + Math.sin(wavePosition) * this.ripple,
        h: cardHeight,
      };
    };

    const renderHalf = (front) => {
      let theta = angleMin;
      let currentStroke = null;
      const groups = [];
      let currentGroup = null;
      while (theta < angleMax) {
        const wrapped = modulo(theta - horizon + Math.PI, TAU) - Math.PI;
        const isFront = wrapped >= -horizon && wrapped < horizon;
        const strength = atEdge(wrapped);
        const slope = Math.abs(radius * (depth * Math.cos(wrapped) - 1)
          / Math.pow(depth - Math.cos(wrapped), 2));
        // Never let a strip cross the front/back silhouette. Otherwise a
        // single strip jumps across the tangent for one frame (the glitch).
        const boundary = wrapped < -horizon ? -horizon - wrapped
          : wrapped < horizon ? horizon - wrapped : TAU - horizon - wrapped;
        const angularWidth = Math.min(halfAngle, (strength > 0 ? 2 : 4) / Math.max(slope, 1),
          Math.max(boundary, 0), angleMax - theta);
        if (angularWidth < 1e-7) { theta += 1e-6; currentStroke = null; continue; }
        const next = theta + angularWidth;
        if (isFront !== front) { currentStroke = null; theta = next; continue; }

        const startUnit = deform(theta) / slot + phase;
        const endUnit = deform(next) / slot + phase;
        if (endUnit <= startUnit) { theta = next; continue; }
        const distanceUnit = endUnit - startUnit;
        for (let n = Math.floor(startUnit); n <= Math.floor(endUnit); n++) {
          const portionFrom = Math.max(startUnit, n);
          const portionTo = Math.min(endUnit, n + fill);
          if (portionTo <= portionFrom) continue;
          const rawImage = this.images[modulo(n, this.images.length)];
          const texture = useGPU ? null : this.getTexture(rawImage, textureHeight,
            modulo(n, this.images.length));
          if (!rawImage?.naturalWidth || (!useGPU && !texture)) {
            currentStroke = null; currentGroup = null; continue;
          }
          const fromLerp = (portionFrom - startUnit) / distanceUnit;
          const toLerp = (portionTo - startUnit) / distanceUnit;
          const left = front
            ? toPoint(theta + fromLerp * angularWidth, wrapped + fromLerp * angularWidth, n, strength)
            : toPoint(theta + toLerp * angularWidth, wrapped + toLerp * angularWidth, n, strength);
          const right = front
            ? toPoint(theta + toLerp * angularWidth, wrapped + toLerp * angularWidth, n, strength)
            : toPoint(theta + fromLerp * angularWidth, wrapped + fromLerp * angularWidth, n, strength);
          const sourceStart = (portionFrom - n) / fill;
          const sourceEnd = (portionTo - n) / fill;
          const avgHeight = (left.h + right.h) / 2;
          if (Math.min(left.y, right.y) - avgHeight / 2 > h ||
              Math.max(left.y, right.y) + avgHeight / 2 < 0) {
            currentStroke = null;
            continue;
          }
          const deltaX = right.x - left.x;
          if (!Number.isFinite(deltaX) || deltaX < .015 || right.x < -1 || left.x > w + 1) {
            currentStroke = null;
            continue;
          }
          if (useGPU) {
            const region = this.gpu.getRegion(rawImage);
            if (!region) continue;
            const uLeft = region.u0 + (front ? sourceStart : 1 - sourceEnd) * region.uScale;
            const uRight = region.u0 + (front ? sourceEnd : 1 - sourceStart) * region.uScale;
            const vTop = region.v0;
            const vBottom = region.v0 + region.vScale;
            const side = wrapped >= 0 ? 1 : -1;
            const tintLeft = side * atEdge(wrapped + (front ? fromLerp : toLerp) * angularWidth);
            const tintRight = side * atEdge(wrapped + (front ? toLerp : fromLerp) * angularWidth);
            if (!currentGroup || currentGroup.number !== n) {
              currentGroup = { number: n, image: rawImage, vertices: [] };
              groups.push(currentGroup);
            }
            const vertices = currentGroup.vertices;
            const cardLeft = front ? sourceStart : 1 - sourceEnd;
            const cardRight = front ? sourceEnd : 1 - sourceStart;
            const topLeft = [left.x, left.y - left.h / 2, uLeft, vTop, tintLeft, cardLeft, 0];
            const bottomLeft = [left.x, left.y + left.h / 2, uLeft, vBottom, tintLeft, cardLeft, 1];
            const topRight = [right.x, right.y - right.h / 2, uRight, vTop, tintRight, cardRight, 0];
            const bottomRight = [right.x, right.y + right.h / 2, uRight, vBottom, tintRight, cardRight, 1];
            vertices.push(...topLeft, ...bottomLeft, ...topRight,
              ...topRight, ...bottomLeft, ...bottomRight);
            continue;
          }
          const overlap = Math.min(.72, deltaX * .25);
          const stripWidth = deltaX + overlap;
          const stripSlope = (right.y - left.y) * stripWidth / deltaX;
          ctx.globalAlpha = 1;
          ctx.setTransform(dpr * stripWidth, dpr * stripSlope, 0, dpr * avgHeight,
            dpr * left.x, dpr * (left.y - avgHeight / 2));
          const cropX = (front ? sourceStart : 1 - sourceEnd) * texture.width;
          const cropWidth = Math.min((sourceEnd - sourceStart) * texture.width,
            texture.width - cropX);
          if (cropWidth <= .001 || !Number.isFinite(cropX)) continue;
          // Adjacent opaque slivers share a subpixel of coverage. Limit the
          // overlap near a tangent; the former fixed 1.5px extension magnified
          // the source crop arbitrarily and generated bright flickering lines.
          ctx.drawImage(texture, cropX, 0, cropWidth, texture.height, 0, 0, 1, 1);
          if (cfg.fringe > 0 && strength > 0) {
            const rightSide = wrapped > 0;
            if (!currentStroke || currentStroke.index !== n || currentStroke.rightSide !== rightSide) {
              currentStroke = { index: n, rightSide, front, path: [] };
              edgeStrokes.push(currentStroke);
            }
            currentStroke.path.push(left.x, left.y - left.h / 2, left.y + left.h / 2);
          } else currentStroke = null;
        }
        theta = next;
      }
      if (!useGPU) {
        ctx.globalAlpha = 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      return groups;
    };

    const backGroups = renderHalf(false);
    if (useGPU) {
      const frontGroups = renderHalf(true);
      this.gpu.render(backGroups, frontGroups, cfg, w, h, maxProjectionX);
      return;
    }
    if (cfg.backFade > 0) {
      ctx.globalAlpha = cfg.backFade;
      ctx.fillStyle = cfg.background === 'transparent' ? '#ececec' : cfg.background;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
    }
    renderHalf(true);

    if (cfg.fringe && edgeStrokes.length) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const [rgb, strokeWidth, offset] of [
        ['79,168,255', 3, 1.5],
        ['255,179,71', 2, -1],
      ]) {
        ctx.lineWidth = strokeWidth;
        for (const stroke of edgeStrokes) {
          if (stroke.path.length < 6) continue;
          const side = stroke.rightSide ? 1 : -1;
          const startX = centerX + side * projectX(stroke.front ? horizon - edge : horizon + edge);
          const endX = centerX + side * maxProjectionX;
          const grad = ctx.createLinearGradient(startX, 0, endX, 0);
          const inner = Math.max(.4, 1 - 6.75 / Math.max(1, Math.abs(maxProjectionX - (startX - centerX) * side)));
          grad.addColorStop(0, `rgba(${rgb},0)`);
          grad.addColorStop(inner * .35, `rgba(${rgb},${cfg.fringe * .5})`);
          grad.addColorStop(inner, `rgba(${rgb},${cfg.fringe})`);
          grad.addColorStop(1, `rgba(${rgb},0)`);
          ctx.globalAlpha = stroke.front ? 1 : 1 - cfg.backFade;
          ctx.strokeStyle = grad;
          for (let edgeLine = 0; edgeLine < 2; edgeLine++) {
            ctx.beginPath();
            for (let j = 0; j < stroke.path.length; j += 3) {
              const x = stroke.path[j];
              const y = stroke.path[j + 1 + edgeLine] + (edgeLine ? offset : -offset);
              if (j === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }
  }

  step(direction) {
    this.destination = (Math.round(this.destination / this.unit) + direction) * this.unit;
    this.requestFrame();
  }

  goTo(index) {
    this.destination = index * this.unit;
    this.requestFrame();
  }

  handleWheel(event) {
    const { wheel, sensitivity } = this.settings;
    if (wheel === 'off') return;
    const value = wheel === 'horizontal' || Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX : event.deltaY;
    if (!value) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1;
    this.destination += clamp(value * units * sensitivity, -this.width * 2, this.width * 2);
    this.requestFrame();
  }

  handleKey(event) {
    if (event.target !== this.root) return;
    if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Home') this.goTo(0);
      else if (event.key === 'End') this.goTo(this.images.length - 1);
      else this.step(['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1);
    }
  }

  handlePointerDown(event) {
    if (!this.settings.draggable || event.button !== 0 || event.target.closest('button')) return;
    this.drag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      value: this.destination,
      captured: event.pointerType !== 'touch',
      both: event.pointerType !== 'touch',
    };
    if (this.drag.captured) {
      this.root.setPointerCapture(event.pointerId);
      this.root.dataset.dragging = '';
    }
  }

  handlePointerMove(event) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.captured) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) { this.drag = null; return; }
      if (Math.abs(dx) < 8) return;
      drag.captured = true;
      this.root.setPointerCapture(event.pointerId);
      this.root.dataset.dragging = '';
    }
    this.destination = drag.value - (dx + (drag.both ? dy : 0)) * this.settings.sensitivity;
    this.requestFrame();
  }

  handlePointerUp(event) {
    if (!this.drag || event.pointerId !== this.drag.id) return;
    this.drag = null;
    delete this.root.dataset.dragging;
    if (this.root.hasPointerCapture(event.pointerId)) this.root.releasePointerCapture(event.pointerId);
    this.requestFrame();
  }

  destroy() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    this.root.removeEventListener('wheel', this.handleWheel);
    this.root.removeEventListener('keydown', this.handleKey);
    this.root.removeEventListener('pointerdown', this.handlePointerDown);
    this.root.removeEventListener('pointermove', this.handlePointerMove);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.root.removeEventListener(event, this.handlePointerUp);
    }
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.reducedMotion.removeEventListener('change', this.handleMotionChange);
    this.imageLoadVersion++;
    this.gpu.destroy();
  }
}
