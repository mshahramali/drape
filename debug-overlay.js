/* debug-overlay.js — Optional landmark visualiser
   Activate by adding ?debug=1 to the URL.
   Shows BlazePose keypoints, anchor cross-hairs, and live FPS.
   NOT loaded by default — add <script src="js/debug-overlay.js"></script>
   AFTER tracking.js only when tuning anchor offsets.
*/
'use strict';

(function DebugOverlay() {

  if (!new URLSearchParams(location.search).has('debug')) return;

  /* ── Create overlay canvas ── */
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, {
    position: 'fixed', inset: '0',
    width: '100%', height: '100%',
    pointerEvents: 'none',
    zIndex: '50',
  });
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  /* ── FPS counter ── */
  let frameCount = 0, lastFpsTime = performance.now(), fps = 0;

  /* ── Resize ── */
  function resize() {
    canvas.width  = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  /* ── Draw on each pose update ── */
  document.addEventListener('vto:poseUpdate', ({ detail }) => {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // FPS
    frameCount++;
    const now = performance.now();
    if (now - lastFpsTime > 500) {
      fps = Math.round((frameCount * 1000) / (now - lastFpsTime));
      frameCount = 0; lastFpsTime = now;
    }

    // Landmark key points (from last raw keypoints)
    const kps = window._debugKeypoints;
    if (kps) {
      kps.forEach((kp, i) => {
        if ((kp.score ?? 1) < 0.3) return;
        const x = kp.x / (window._debugVideoW || w) * w;
        const y = kp.y / (window._debugVideoH || h) * h;
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fillStyle = _kpColor(i);
        ctx.fill();
        ctx.fillStyle = 'white';
        ctx.font = '9px monospace';
        ctx.fillText(i, x + 5, y + 4);
      });
    }

    // Anchor cross-hair at shoulder mid
    const ax = detail.shoulderMidX * w;
    const ay = detail.shoulderMidY * h;
    ctx.strokeStyle = '#c9a96e';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ax - 12, ay); ctx.lineTo(ax + 12, ay);
    ctx.moveTo(ax, ay - 12); ctx.lineTo(ax, ay + 12);
    ctx.stroke();

    // Shoulder width bar
    const sw = detail.shoulderWidth * w;
    ctx.strokeStyle = 'rgba(201,169,110,0.5)';
    ctx.beginPath();
    ctx.moveTo(ax - sw / 2, ay);
    ctx.lineTo(ax + sw / 2, ay);
    ctx.stroke();

    // Stats panel
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(8, 8, 200, 80);
    ctx.fillStyle = '#c9a96e';
    ctx.font = '11px monospace';
    ctx.fillText(`FPS: ${fps}`, 16, 26);
    ctx.fillStyle = 'white';
    ctx.fillText(`shMid: ${f(detail.shoulderMidX)}, ${f(detail.shoulderMidY)}`, 16, 42);
    ctx.fillText(`shW:   ${f(detail.shoulderWidth)}`, 16, 56);
    ctx.fillText(`torso: ${f(detail.torsoHeight)}`, 16, 70);
    ctx.fillText(`tilt:  ${f(detail.tiltRad * (180 / Math.PI))}°`, 16, 84);
  });

  /* ── Colour-code keypoints by body region ── */
  function _kpColor(i) {
    if (i <= 10)  return '#4ade80'; // face
    if (i <= 16)  return '#60a5fa'; // arms
    if (i <= 24)  return '#c9a96e'; // torso
    return '#f472b6';               // legs
  }

  function f(v) { return (v ?? 0).toFixed(3); }

  /* ── Patch tracking.js to expose raw keypoints for visualisation ── */
  const _origDetect = window._trackingDetectPatch;
  document.addEventListener('vto:poseUpdate', () => {});   // ensure listener exists

  console.log('[Debug] Overlay active. Landmarks + anchors visible.');

})();
