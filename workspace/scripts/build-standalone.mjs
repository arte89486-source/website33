import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFile(new URL(file, `file://${root}`), 'utf8');
const css = await read('src/effect.css');
const caption = (await read('src/Caption.js')).replaceAll('export function ', 'function ');
const webgl = (await read('src/SpiralWebGL.js'))
  .replace("import { captionScale, drawTitleBadge } from './Caption.js';", '')
  .replace('export class SpiralWebGL', 'class SpiralWebGL');
const renderer = (await read('src/SpiralRenderer.js'))
  .replace("import { SpiralWebGL } from './SpiralWebGL.js';", '')
  .replace("import { captionScale, drawTitleBadge } from './Caption.js';", '')
  .replace('export class SpiralRenderer', 'class SpiralRenderer');
const images = await Promise.all(config.images.map(async (src) => {
  const filename = src.split('/').pop();
  const image = await readFile(new URL(`../public/assets/photos/${filename}`, import.meta.url));
  return `data:image/webp;base64,${image.toString('base64')}`;
}));
const encodedConfig = JSON.stringify({ ...config, images }).replace(/</g, '\\u003c');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="theme-color" content="#ececec">
  <title>Spiral Flux</title>
  <style>${css}</style>
</head>
<body>
  <main id="spiral" tabindex="0" role="region" aria-roledescription="carousel"
    aria-label="Spiral Flux. Drag, scroll, or use the arrow keys to travel through the photographs.">
    <canvas id="spiral-canvas" aria-hidden="true"></canvas>
  </main>
  <script>
${caption}
${webgl}
${renderer}
const config = ${encodedConfig};
const root = document.getElementById('spiral');
root.addEventListener('pointerdown', () => root.focus({ preventScroll: true }));
const effect = new SpiralRenderer(root, document.getElementById('spiral-canvas'), config);
window.addEventListener('pagehide', () => effect.destroy(), { once: true });
  </script>
</body>
</html>
`;
await writeFile(new URL('../Spiral-Flux.html', import.meta.url), html, 'utf8');
console.log('Created Spiral-Flux.html (self-contained, effect only).');
