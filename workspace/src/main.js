import { config } from './config.js';
import { SpiralRenderer } from './SpiralRenderer.js';
import './effect.css';

const root = document.getElementById('spiral');
const canvas = document.getElementById('spiral-canvas');
root.style.backgroundColor = config.background;
root.addEventListener('pointerdown', () => root.focus({ preventScroll: true }));

const effect = new SpiralRenderer(root, canvas, config);
window.addEventListener('pagehide', () => effect.destroy(), { once: true });
