// ============================================================================
// COSMIC — zoom.js
// Tap-to-zoom, pinch-to-zoom, drag-to-pan, mouse-wheel zoom for a question image.
// viewport: element with overflow hidden + centred content; img: the <img> inside.
// A [data-reset] button inside the viewport is shown while zoomed and resets the view.
// ============================================================================
export function attachZoom(viewport, img) {
  const MAX = 6, TAP_SCALE = 2.5;
  const resetBtn = viewport.querySelector('[data-reset]');
  let scale = 1, tx = 0, ty = 0;
  const pts = new Map();
  let pinch = null, down = null, moved = false;

  img.style.transformOrigin = 'center center';
  img.style.willChange = 'transform';
  viewport.style.touchAction = 'none';

  const clampV = (v, lim) => Math.max(-lim, Math.min(lim, v));
  function apply() {
    if (scale <= 1.001) { scale = 1; tx = ty = 0; }
    else {
      const r = viewport.getBoundingClientRect();
      const mx = Math.max(0, (img.offsetWidth * scale - r.width) / 2);
      const my = Math.max(0, (img.offsetHeight * scale - r.height) / 2);
      tx = clampV(tx, mx); ty = clampV(ty, my);
    }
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
  const reset = () => { scale = 1; tx = ty = 0; apply(); };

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
      if (scale > 1) { tx += dx; ty += dy; apply(); }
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
  apply();

  return { reset, destroy() {
    viewport.removeEventListener('pointerdown', onDown);
    viewport.removeEventListener('pointermove', onMove);
    viewport.removeEventListener('pointerup', onUp);
    viewport.removeEventListener('pointercancel', onUp);
    viewport.removeEventListener('wheel', onWheel);
  } };
}
