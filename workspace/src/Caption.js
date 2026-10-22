// Keep the title readable as cards shrink on narrow viewports.
export function captionScale(viewportWidth) {
  // Avoid rebuilding the whole GPU atlas on every single pixel of a resize.
  const ratio = Math.min(2, Math.max(.85, 800 / Math.max(1, viewportWidth)));
  return Math.round(ratio * 20) / 20;
}

// Paint a caption into the photograph's texture. That way every letter bends,
// fades and turns with its photograph instead of floating as a DOM overlay.
export function drawTitleBadge(ctx, label, x, y, width, height, scale = 1) {
  if (!label || width < 12 || height < 12) return;
  const title = String(label).trim();
  if (!title) return;

  const marginX = Math.max(3, Math.round(width * .042));
  const marginY = Math.max(3, Math.round(height * .048));
  let fontSize = Math.max(10, Math.round(width * .062 * scale));
  const maxTextWidth = width - 2 * marginX - fontSize * .7;

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  const actualWidth = ctx.measureText(title).width;
  if (actualWidth > maxTextWidth) {
    fontSize = Math.max(8, Math.floor(fontSize * maxTextWidth / actualWidth));
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  }
  const paddingX = Math.max(3, Math.round(fontSize * .42));
  const badgeWidth = Math.min(width - 2 * marginX,
    Math.ceil(ctx.measureText(title).width + paddingX * 2));
  const badgeHeight = Math.ceil(fontSize * 1.52);
  const left = x + marginX;
  const top = y + marginY;
  const radius = Math.min(Math.round(fontSize * .3), badgeHeight / 2);

  ctx.fillStyle = 'rgba(12, 15, 20, .80)';
  ctx.beginPath();
  ctx.moveTo(left + radius, top);
  ctx.lineTo(left + badgeWidth - radius, top);
  ctx.arcTo(left + badgeWidth, top, left + badgeWidth, top + radius, radius);
  ctx.lineTo(left + badgeWidth, top + badgeHeight - radius);
  ctx.arcTo(left + badgeWidth, top + badgeHeight, left + badgeWidth - radius, top + badgeHeight, radius);
  ctx.lineTo(left + radius, top + badgeHeight);
  ctx.arcTo(left, top + badgeHeight, left, top + badgeHeight - radius, radius);
  ctx.lineTo(left, top + radius);
  ctx.arcTo(left, top, left + radius, top, radius);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#fff';
  ctx.fillText(title, left + paddingX, top + badgeHeight / 2);
  ctx.restore();
}
