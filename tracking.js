/* tracking.js — TensorFlow.js BlazePose body tracking
   Depends on: @tensorflow/tfjs + @tensorflow-models/pose-detection (CDN)
   Listens to:  vto:cameraReady
   Dispatches:  vto:poseUpdate, vto:tracking (badge state)

   BlazePose 33-landmark model. Key landmarks used for clothing VTO:
     11 = left shoulder   12 = right shoulder
     23 = left hip        24 = right hip
     13 = left elbow      14 = right elbow
     15 = left wrist      16 = right wrist
     0  = nose (head top estimate)
*/
'use strict';

const Tracking = (() => {

  /* ── State ── */
  const state = {
    detector:     null,
    videoEl:      null,
    running:      false,
    frameId:      null,
    detected:     false,
    lostFrames:   0,             // consecutive frames without a pose
    LOST_THRESH:  12,            // frames before "lost" state declared
    smoothers:    {},            // EMA smoothers keyed by landmark name
    lastAnchors:  null,
    ready:        false,
    fpsTarget:    24,            // target detection FPS (lower = less battery)
    lastDetectMs: 0,
  };

  /* ── EMA (Exponential Moving Average) smoother ──
     alpha: 0.0 = frozen, 1.0 = raw. 0.25 is smooth but responsive.
  */
  function _ema(key, newVal, alpha = 0.25) {
    if (state.smoothers[key] === undefined) {
      state.smoothers[key] = newVal;
    } else {
      state.smoothers[key] = alpha * newVal + (1 - alpha) * state.smoothers[key];
    }
    return state.smoothers[key];
  }

  /* ── Initialise TF.js + BlazePose detector ── */
  async function init(videoElement) {
    state.videoEl = videoElement;

    if (!window.tf || !window.poseDetection) {
      console.error('[Tracking] TensorFlow.js or poseDetection not loaded.');
      return { ok: false, reason: 'libs_missing' };
    }

    try {
      // Use WebGL backend for GPU acceleration; fall back to WASM then CPU
      await _selectBestBackend();

      const model  = window.poseDetection.SupportedModels.BlazePose;
      const config = {
        runtime:          'tfjs',
        modelType:        'lite',      // 'lite' fastest on mobile; 'full' more accurate
        enableSmoothing:  false,       // we do our own EMA smoothing
        enableSegmentation: false,     // not needed, saves memory
      };

      state.detector = await window.poseDetection.createDetector(model, config);
      state.ready    = true;
      console.log('[Tracking] BlazePose detector ready.');
      return { ok: true };

    } catch (err) {
      console.error('[Tracking] Init failed:', err);
      return { ok: false, reason: err.message };
    }
  }

  /* ── Select fastest available TF backend ── */
  async function _selectBestBackend() {
    const backends = ['webgl', 'wasm', 'cpu'];
    for (const b of backends) {
      try {
        await window.tf.setBackend(b);
        await window.tf.ready();
        console.log(`[Tracking] TF backend: ${b}`);
        return b;
      } catch (_) { /* try next */ }
    }
  }

  /* ── Start the detection loop ── */
  function start() {
    if (!state.ready || state.running) return;
    state.running = true;
    _loop();
    console.log('[Tracking] Detection loop started.');
  }

  /* ── Stop the detection loop ── */
  function stop() {
    state.running = false;
    if (state.frameId) {
      cancelAnimationFrame(state.frameId);
      state.frameId = null;
    }
    console.log('[Tracking] Detection loop stopped.');
  }

  /* ── Main detection loop ── */
  function _loop() {
    if (!state.running) return;
    state.frameId = requestAnimationFrame(_loop);

    // Throttle to fpsTarget to save battery
    const now = performance.now();
    if (now - state.lastDetectMs < (1000 / state.fpsTarget)) return;
    state.lastDetectMs = now;

    _detect();
  }

  /* ── Run one pose detection frame ── */
  async function _detect() {
    const video = state.videoEl;
    if (!video || video.readyState < 2 || video.paused) return;

    let poses;
    try {
      poses = await state.detector.estimatePoses(video, {
        maxPoses:         1,
        flipHorizontal:   true,   // mirror to match front-camera scaleX(-1)
      });
    } catch (err) {
      console.warn('[Tracking] estimatePoses error:', err);
      return;
    }

    if (!poses || poses.length === 0) {
      _handleLost();
      return;
    }

    const keypoints = poses[0].keypoints;
    if (!keypoints || keypoints.length < 25) {
      _handleLost();
      return;
    }

    // Minimum confidence threshold
    const CONF = 0.45;
    const lShoulder = keypoints[11];
    const rShoulder = keypoints[12];
    const lHip      = keypoints[23];
    const rHip      = keypoints[24];

    // Need at least shoulders visible to place garment
    if (
      (lShoulder.score ?? 1) < CONF ||
      (rShoulder.score ?? 1) < CONF
    ) {
      _handleLost();
      return;
    }

    state.lostFrames = 0;
    _handleDetected(keypoints, video);
  }

  /* ── Process detected keypoints into anchor data ── */
  function _handleDetected(keypoints, video) {
    const vw = video.videoWidth  || video.clientWidth  || window.innerWidth;
    const vh = video.videoHeight || video.clientHeight || window.innerHeight;

    // Normalise: 0–1 relative to video dimensions
    const norm = (kp) => ({ x: kp.x / vw, y: kp.y / vh, score: kp.score ?? 1 });

    const ls = norm(keypoints[11]);  // left shoulder
    const rs = norm(keypoints[12]);  // right shoulder
    const lh = norm(keypoints[23]);  // left hip
    const rh = norm(keypoints[24]);  // right hip

    // Optional landmarks (may be low-confidence but improve some items)
    const nose  = norm(keypoints[0]);
    const le    = norm(keypoints[13]); // left elbow
    const re    = norm(keypoints[14]); // right elbow

    /* Derived anchor points */
    // Shoulder midpoint
    const shMidX = (ls.x + rs.x) / 2;
    const shMidY = (ls.y + rs.y) / 2;

    // Shoulder width (horizontal span)
    const shWidth = Math.abs(rs.x - ls.x);

    // Hip midpoint
    const hipMidY = (lh.y + rh.y) / 2;
    const hipWidth = Math.abs(rh.x - lh.x);

    // Torso height (shoulder to hip)
    const torsoHeight = Math.abs(hipMidY - shMidY);

    // Neck Y (between nose and shoulder mid — used for collar placement)
    const neckY = (nose.y + shMidY) / 2;

    // Shoulder tilt angle (for slight rotation of garment)
    const tiltRad = Math.atan2(rs.y - ls.y, rs.x - ls.x);

    /* Smooth all values with EMA */
    const anchors = {
      shoulderMidX:  _ema('shMidX',     shMidX,     0.22),
      shoulderMidY:  _ema('shMidY',     shMidY,     0.22),
      shoulderWidth: _ema('shWidth',    shWidth,    0.20),
      hipMidY:       _ema('hipMidY',    hipMidY,    0.20),
      hipWidth:      _ema('hipWidth',   hipWidth,   0.20),
      torsoHeight:   _ema('torsoH',     torsoHeight,0.20),
      neckY:         _ema('neckY',      neckY,      0.25),
      tiltRad:       _ema('tiltRad',    tiltRad,    0.15),  // slower = smoother tilt
    };

    state.lastAnchors = anchors;

    /* Announce tracking active (for badge) */
    if (!state.detected) {
      state.detected = true;
      document.dispatchEvent(new CustomEvent('vto:tracking', { detail: { active: true } }));
    }

    /* Dispatch pose update for renderer.js */
    document.dispatchEvent(new CustomEvent('vto:poseUpdate', { detail: anchors }));
  }

  /* ── Handle frames with no detected pose ── */
  function _handleLost() {
    state.lostFrames++;
    if (state.lostFrames >= state.LOST_THRESH && state.detected) {
      state.detected = false;
      // Keep last anchors so garment doesn't snap away instantly
      document.dispatchEvent(new CustomEvent('vto:tracking', { detail: { active: false } }));
    }
  }

  /* ── Set detection quality (can be called at runtime) ── */
  function setQuality(level) {
    // 'performance' → lite model, 20fps
    // 'balanced'    → lite model, 24fps (default)
    // 'quality'     → full model, 30fps (requires re-init)
    switch (level) {
      case 'performance': state.fpsTarget = 18; break;
      case 'quality':     state.fpsTarget = 30; break;
      default:            state.fpsTarget = 24;
    }
  }

  /* ── Getters ── */
  const isReady      = () => state.ready;
  const isRunning    = () => state.running;
  const isDetected   = () => state.detected;
  const getAnchors   = () => state.lastAnchors ? { ...state.lastAnchors } : null;

  return { init, start, stop, setQuality, isReady, isRunning, isDetected, getAnchors };

})();

/* ════════════════════════════════════════════════════════
   Integration: wire Tracking into VTO lifecycle
   ════════════════════════════════════════════════════════ */

(function wireTracking() {

  let trackingStarted = false;

  /* Start tracking once camera is live */
  document.addEventListener('vto:cameraReady', async ({ detail }) => {
    if (trackingStarted) return;
    trackingStarted = true;

    const video = document.getElementById('cameraFeed');
    _showTrackingBadgeState('loading');

    const result = await Tracking.init(video);

    if (!result.ok) {
      console.warn('[Tracking] Could not init:', result.reason);
      _showTrackingBadgeState('error');

      if (result.reason === 'libs_missing') {
        VTO?.showToast?.('Pose detection unavailable — check CDN scripts');
      }
      return;
    }

    // Small delay to let camera stabilise before first inference
    await _delay(600);
    Tracking.start();
  });

  /* Update badge when tracking state changes */
  document.addEventListener('vto:tracking', ({ detail }) => {
    _showTrackingBadgeState(detail.active ? 'detected' : 'searching');
  });

  /* Pause/resume tracking with camera visibility */
  document.addEventListener('visibilitychange', () => {
    if (!Tracking.isReady()) return;
    if (document.hidden) {
      Tracking.stop();
    } else {
      // Small delay — let camera resume first
      setTimeout(() => { if (!Tracking.isRunning()) Tracking.start(); }, 400);
    }
  });

  /* Stop tracking when user exits AR view */
  document.getElementById('closeBtn')?.addEventListener('click', () => {
    Tracking.stop();
    trackingStarted = false;
  });

  /* ── Badge states ── */
  function _showTrackingBadgeState(state) {
    const badge = document.getElementById('trackingBadge');
    const label = document.getElementById('trackingLabel');
    const dot   = badge?.querySelector('.tracking-dot');
    if (!badge || !label || !dot) return;

    badge.classList.remove('tracking');

    switch (state) {
      case 'loading':
        label.textContent      = 'Initialising…';
        dot.style.background   = '#8c8882';
        dot.style.boxShadow    = 'none';
        dot.style.animation    = 'none';
        break;

      case 'detected':
        badge.classList.add('tracking');
        label.textContent      = 'Body detected';
        dot.style.background   = '';
        dot.style.boxShadow    = '';
        dot.style.animation    = '';
        break;

      case 'searching':
        label.textContent      = 'Detecting body…';
        dot.style.background   = '#e09a4e';
        dot.style.boxShadow    = '0 0 6px rgba(224,154,78,0.5)';
        dot.style.animation    = 'blink 1.2s ease-in-out infinite';
        break;

      case 'error':
        label.textContent      = 'Tracking unavailable';
        dot.style.background   = '#e05a4e';
        dot.style.boxShadow    = 'none';
        dot.style.animation    = 'none';
        break;
    }
  }

  function _delay(ms) { return new Promise(r => setTimeout(r, ms)); }

})();

/* ════════════════════════════════════════════════════════
   renderer.js extension: consume pose anchors
   Extends Renderer.updateAnchors to handle tilt + torso scaling
   ════════════════════════════════════════════════════════ */

(function extendRendererForPose() {

  /* Override vto:poseUpdate handler to pass rich anchor data */
  document.addEventListener('vto:poseUpdate', ({ detail }) => {
    if (!window.VTO?.Renderer?.isReady()) return;

    const activeModel = VTO.Renderer.getScene()?.children.find(
      c => c.isGroup || c.isMesh
    );
    if (!activeModel) return;

    // Apply Z-axis tilt to match shoulder angle
    activeModel.rotation.z = -detail.tiltRad * 0.6; // dampen: full tilt looks unnatural

    // For trousers: shift anchor to hip midpoint instead of shoulders
    const activeItem = VTO?.state?.items?.[VTO?.state?.activeItem];
    const slug = (activeItem?.model || '').split('/').pop().replace('.glb', '');

    if (slug === 'trousers') {
      VTO.Renderer.updateAnchors({
        shoulderMidX:  detail.hipMidY ? (detail.shoulderMidX) : detail.shoulderMidX,
        shoulderMidY:  detail.hipMidY || detail.shoulderMidY,
        shoulderWidth: detail.hipWidth || detail.shoulderWidth,
        torsoHeight:   detail.torsoHeight,
      });
    } else {
      VTO.Renderer.updateAnchors(detail);
    }
  });

})();

/* Expose globally */
window.VTO = window.VTO || {};
window.VTO.Tracking = Tracking;
