// ============================================================================
// COSMIC — zoom.js
// Tap-to-zoom, pinch-to-zoom, drag-to-pan, mouse-wheel zoom for a question image.
// viewport: overflow-hidden element with the image centred inside.
// A [data-reset] button inside the viewport is shown while zoomed and resets the view.
//
// Two layouts are supported:
//   contain   (img: width/height 100%, object-fit: contain)  -> whole question fills the panel
//   fit-width (img: width 100%, height auto, `fit: true`)     -> full panel width; taller images can be dragged
//                                                                up/down (starts aligned to the top)
// ============================================================================
export function attachZoom(viewport, img, { fit = false } = {}) {
  const MAX = 6, TAP_SCALE = 2.5;
  const resetBtn = viewport.querySelector('[data-reset]');
  let scale = 1, tx = 0, ty = 0;
  const pts = new Map();
  let pinch = null, down = null, moved = false;

  img.style.transformOrigin = 'center center';
  img.style.willChange = 'transform';
  viewport.style.touchAction = 'none';

  const clampV = (v, lim) => Math.max(-lim, Math.min(lim, v));

  /** Rendered (unscaled) size of the picture itself, ignoring letterbox bars. */
  function content() {
    const W = viewport.clientWidth, H = viewport.clientHeight;
    if (img.style.objectFit === 'contain' && img.naturalWidth) {
      const k = Math.min(W / img.naturalWidth, H / img.naturalHeight);
      return { w: img.naturalWidth * k, h: img.naturalHeight * k };
    }
    return { w: img.offsetWidth, h: img.offsetHeight };
  }
  function limits() {
    const W = viewport.clientWidth, H = viewport.clientHeight, c = content();
    return { mx: Math.max(0, (c.w * scale - W) / 2), my: Math.max(0, (c.h * scale - H) / 2) };
  }
  function apply() {
    if (scale <= 1.001) scale = 1;
    const { mx, my } = limits();
    tx = clampV(tx, mx); ty = clampV(ty, my);
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    if (resetBtn) resetBtn.classList.toggle('hidden', scale <= 1.001);
  }
  /** Zoom to s2 keeping the point under (clientX, clientY) fixed. */
  function zoomAt(clientX, clientY, s2) {
    const r = viewport.getBoundingClientRect();
    const ox = clientX - r.left - r.width / 2, oy = clientY - r.top - r.height / 2;
    s2 = Math.max(1, Math.min(MAX, s2));
    const k = s2 / scale;
    tx = ox - k * (ox - tx);
    ty = oy - k * (oy - ty);
    scale = s2;
    apply();
  }
  const alignTop = () => { if (fit) { ty = limits().my; apply(); } };
  const reset = () => { scale = 1; tx = 0; ty = 0; apply(); alignTop(); };

  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  const onDown = (e) => {
    if (e.target.closest('[data-reset]')) return;
    try { viewport.setPointerCapture?.(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { down = { x: e.clientX, y: e.clientY, t: performance.now() }; moved = false; }
    if (pts.size === 2) { pinch = { d: dist(), s: scale }; moved = true; }
  };
  const onMove = (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2 && pinch) {
      const m = mid();
      zoomAt(m.x, m.y, pinch.s * (dist() / pinch.d));
    } else if (pts.size === 1) {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) moved = true;
      tx += dx; ty += dy; apply(); // clamped: a no-op when nothing overflows
    }
  };
  const onUp = (e) => {
    const was = pts.has(e.pointerId);
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (!was) return;
    if (pts.size === 0 && down && !moved && performance.now() - down.t < 350) {
      if (scale > 1.001) reset(); else zoomAt(down.x, down.y, TAP_SCALE);
    }
    if (pts.size === 0) down = null;
  };
  const onWheel = (e) => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  };

  viewport.addEventListener('pointerdown', onDown);
  viewport.addEventListener('pointermove', onMove);
  viewport.addEventListener('pointerup', onUp);
  viewport.addEventListener('pointercancel', onUp);
  viewport.addEventListener('wheel', onWheel, { passive: false });
  resetBtn?.addEventListener('click', (e) => { e.stopPropagation(); reset(); });
  window.addEventListener('resize', apply);
  apply();
  if (fit) { if (img.complete && img.naturalWidth) alignTop(); else img.addEventListener('load', alignTop, { once: true }); }

  return { reset, destroy() {
    viewport.removeEventListener('pointerdown', onDown);
    viewport.removeEventListener('pointermove', onMove);
    viewport.removeEventListener('pointerup', onUp);
    viewport.removeEventListener('pointercancel', onUp);
    viewport.removeEventListener('wheel', onWheel);
    window.removeEventListener('resize', apply);
  } };
}
