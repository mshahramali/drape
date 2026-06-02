/* camera.js — Camera access, stream management, iOS/Android quirks */
'use strict';

const Camera = (() => {

  /* ── State ── */
  const state = {
    stream:      null,
    videoEl:     null,
    facing:      'user',      // 'user' = front, 'environment' = rear
    ready:       false,
    retryCount:  0,
    maxRetries:  2,
  };

  /* ── Constraint profiles (tried in order on failure) ── */
  const CONSTRAINT_PROFILES = [
    // Ideal: front camera, 720p
    {
      video: {
        facingMode: { ideal: 'user' },
        width:      { ideal: 1280 },
        height:     { ideal: 720 },
        frameRate:  { ideal: 30 },
      },
      audio: false,
    },
    // Fallback: any camera, lower resolution
    {
      video: {
        width:  { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    },
    // Last resort: bare minimum
    { video: true, audio: false },
  ];

  /* ── iOS Safari detection ── */
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);

  /* ── Start camera with retry logic ── */
  async function start(videoElement) {
    state.videoEl = videoElement;

    for (let i = 0; i < CONSTRAINT_PROFILES.length; i++) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(CONSTRAINT_PROFILES[i]);
        await _attachStream(stream);
        return { ok: true };
      } catch (err) {
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          // Hard stop — user denied, no point retrying
          return { ok: false, reason: 'denied' };
        }
        if (i === CONSTRAINT_PROFILES.length - 1) {
          // Exhausted all profiles
          return { ok: false, reason: _classifyError(err) };
        }
        // Try next profile
        console.warn(`[Camera] Profile ${i} failed (${err.name}), trying next…`);
      }
    }
  }

  /* ── Attach stream to video element ── */
  async function _attachStream(stream) {
    state.stream = stream;
    const video  = state.videoEl;

    // iOS Safari requires these attributes set BEFORE srcObject
    video.setAttribute('autoplay', '');
    video.setAttribute('playsinline', '');   // critical for iOS — no fullscreen hijack
    video.setAttribute('muted', '');
    video.muted = true;                       // must also set property (not just attribute)

    video.srcObject = stream;

    // Wait for metadata + play
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = () => {
        video.play()
          .then(resolve)
          .catch(reject);
      };
      video.onerror = reject;
      // Timeout safety
      setTimeout(() => reject(new Error('Video load timeout')), 8000);
    });

    _applyVideoStyles(video);
    state.ready = true;

    // Notify track info
    const track    = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() || {};
    console.log('[Camera] Active:', settings.facingMode, `${settings.width}×${settings.height}`, `${settings.frameRate}fps`);

    // Dispatch ready event
    document.dispatchEvent(new CustomEvent('vto:cameraReady', {
      detail: { width: settings.width, height: settings.height, stream }
    }));
  }

  /* ── Style video to fill viewport correctly ── */
  function _applyVideoStyles(video) {
    Object.assign(video.style, {
      position:   'absolute',
      inset:      '0',
      width:      '100%',
      height:     '100%',
      objectFit:  'cover',
      // Mirror front camera so it feels natural (like a mirror)
      transform:  state.facing === 'user' ? 'scaleX(-1)' : 'scaleX(1)',
      // Disable pointer events — AR canvas sits above and handles touch
      pointerEvents: 'none',
      // Prevent iOS rubber-band scroll on the video
      touchAction: 'none',
    });
  }

  /* ── Stop & release tracks ── */
  function stop() {
    if (state.stream) {
      state.stream.getTracks().forEach(t => t.stop());
      state.stream = null;
    }
    if (state.videoEl) {
      state.videoEl.srcObject = null;
    }
    state.ready = false;
    console.log('[Camera] Stopped.');
  }

  /* ── Flip between front / rear ── */
  async function flip() {
    stop();
    state.facing = state.facing === 'user' ? 'environment' : 'user';
    const profile = {
      video: { facingMode: { exact: state.facing } },
      audio: false,
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia(profile);
      await _attachStream(stream);
      // Flip the mirror transform
      if (state.videoEl) {
        state.videoEl.style.transform = state.facing === 'user' ? 'scaleX(-1)' : 'scaleX(1)';
      }
      return { ok: true };
    } catch (err) {
      console.warn('[Camera] Flip failed:', err);
      // Revert
      state.facing = state.facing === 'user' ? 'environment' : 'user';
      return { ok: false, reason: _classifyError(err) };
    }
  }

  /* ── Get a snapshot from the current frame ── */
  function captureFrame(outputCanvas) {
    if (!state.ready || !state.videoEl) return null;
    const video = state.videoEl;
    const canvas = outputCanvas || document.createElement('canvas');
    canvas.width  = video.videoWidth  || video.clientWidth;
    canvas.height = video.videoHeight || video.clientHeight;
    const ctx = canvas.getContext('2d');
    // Undo mirror flip for the saved image so it's not reversed
    if (state.facing === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  /* ── Save snapshot as PNG download ── */
  function saveSnapshot(arCanvas) {
    // Composite: camera frame + AR overlay
    const base    = captureFrame();
    if (!base) return;

    // Merge AR canvas on top
    if (arCanvas) {
      const ctx = base.getContext('2d');
      // AR canvas was NOT mirrored (renderer draws correctly)
      // so reset transform before drawing it
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(arCanvas, 0, 0, base.width, base.height);
    }

    base.toBlob(blob => {
      const url  = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href     = url;
      link.download = `drape-tryon-${Date.now()}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    }, 'image/png');
  }

  /* ── Portrait lock (best-effort, API not universally supported) ── */
  async function lockPortrait() {
    try {
      if (screen.orientation?.lock) {
        await screen.orientation.lock('portrait');
        console.log('[Camera] Portrait lock: success');
      }
    } catch (e) {
      // Not supported on iOS Safari — silently ignore
      console.log('[Camera] Portrait lock: not supported');
    }
  }

  /* ── Classify errors into user-friendly reasons ── */
  function _classifyError(err) {
    switch (err.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':  return 'denied';
      case 'NotFoundError':
      case 'DevicesNotFoundError':   return 'no_camera';
      case 'NotReadableError':
      case 'TrackStartError':        return 'in_use';
      case 'OverconstrainedError':   return 'overconstrained';
      case 'AbortError':             return 'aborted';
      default:                       return 'unknown';
    }
  }

  /* ── Check if browser supports getUserMedia ── */
  function isSupported() {
    return !!(
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    );
  }

  /* ── Getters ── */
  const getStream      = () => state.stream;
  const isReady        = () => state.ready;
  const getFacingMode  = () => state.facing;
  const getVideoSize   = () => {
    const v = state.videoEl;
    return v ? { w: v.videoWidth, h: v.videoHeight } : { w: 0, h: 0 };
  };

  return { start, stop, flip, captureFrame, saveSnapshot, lockPortrait, isSupported, isReady, getStream, getFacingMode, getVideoSize };

})();

/* ════════════════════════════════════════════════════════
   Integration: wire Camera module into the VTO UI flow
   ════════════════════════════════════════════════════════ */

(function wireCamera() {

  /* Replace the inline getUserMedia in ui.js with this module */
  const grantBtn  = document.getElementById('grantBtn');
  const closeBtn  = document.getElementById('closeBtn');
  const captureBtn = document.getElementById('captureBtn');
  const flipBtn   = document.getElementById('flipBtn'); // optional flip button (added below)

  /* Inject flip button into AR header */
  _injectFlipButton();

  /* Override grantBtn handler (ui.js set one, we overwrite) */
  grantBtn?.addEventListener('click', _handleGrant, { capture: true });

  async function _handleGrant() {
    if (!Camera.isSupported()) {
      VTO.showScreen('deniedScreen');
      document.querySelector('#deniedScreen .permission-body').textContent =
        'Your browser does not support camera access. Please try Chrome or Safari on iOS 14.3+.';
      return;
    }

    await Camera.lockPortrait();

    const videoEl = document.getElementById('cameraFeed');
    const result  = await Camera.start(videoEl);

    if (result.ok) {
      VTO.showScreen('arView');
      // Kick off the AR panel slide-up (ui.js initARView was for the old flow)
      setTimeout(() => document.querySelector('.ar-panel')?.classList.add('visible'), 400);
    } else {
      VTO.showScreen('deniedScreen');
      _setDeniedMessage(result.reason);
    }
  }

  /* Override closeBtn to stop camera */
  closeBtn?.addEventListener('click', () => {
    Camera.stop();
    document.querySelector('.ar-panel')?.classList.remove('visible');
  });

  /* Override captureBtn to composite + save */
  captureBtn?.addEventListener('click', () => {
    const arCanvas = document.getElementById('arCanvas');
    Camera.saveSnapshot(arCanvas);
  });

  /* Handle track ending (user revokes camera mid-session) */
  document.addEventListener('vto:cameraReady', ({ detail }) => {
    const stream = detail.stream;
    const track  = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        console.warn('[Camera] Track ended unexpectedly');
        VTO.showScreen('deniedScreen');
        _setDeniedMessage('revoked');
      });
    }
  });

  /* Handle visibility changes — pause/resume on tab switch */
  document.addEventListener('visibilitychange', () => {
    const video = document.getElementById('cameraFeed');
    if (!video) return;
    if (document.hidden) {
      video.pause();
    } else if (Camera.isReady()) {
      video.play().catch(() => {});
    }
  });

  /* Handle orientation change — resize canvas */
  window.addEventListener('orientationchange', () => {
    setTimeout(() => {
      const canvas = document.getElementById('arCanvas');
      if (canvas) {
        canvas.width  = window.innerWidth;
        canvas.height = window.innerHeight;
      }
    }, 300);
  });

  /* Inject a flip camera button into AR header */
  function _injectFlipButton() {
    const header = document.querySelector('.ar-header');
    if (!header || document.getElementById('flipBtn')) return;

    const btn = document.createElement('button');
    btn.id = 'flipBtn';
    btn.className = 'icon-btn';
    btn.setAttribute('aria-label', 'Flip camera');
    btn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <path d="M3 9a6 6 0 0 1 6-6c2 0 3.8.98 4.9 2.5" stroke="white" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M15 9a6 6 0 0 1-6 6c-2 0-3.8-.98-4.9-2.5" stroke="white" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M13 5.5l1.9-2 1.1 2.5" stroke="white" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M5 12.5L3.1 14.5 2 12" stroke="white" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;

    // Insert between the close and share buttons
    const shareBtn = document.getElementById('shareBtn');
    header.insertBefore(btn, shareBtn);

    btn.addEventListener('click', async () => {
      btn.style.opacity = '0.4';
      btn.style.pointerEvents = 'none';
      const result = await Camera.flip();
      btn.style.opacity = '1';
      btn.style.pointerEvents = 'auto';
      if (!result.ok) {
        VTO.showToast('Camera flip not available');
      }
    });
  }

  /* Friendly denied messages per error reason */
  function _setDeniedMessage(reason) {
    const body = document.querySelector('#deniedScreen .permission-body');
    if (!body) return;
    const messages = {
      denied:          'Camera permission was denied. Open your browser settings, allow camera access for this site, then reload.',
      no_camera:       'No camera was found on your device. Please try on a phone with a front-facing camera.',
      in_use:          'Your camera is being used by another app. Close it and try again.',
      overconstrained: 'Your camera does not meet the required settings. Try reloading.',
      revoked:         'Camera access was revoked. Please allow camera access and reload.',
      unknown:         'An unexpected error occurred with the camera. Please reload and try again.',
    };
    body.textContent = messages[reason] || messages.unknown;
  }

})();

/* Expose globally for Step 3+ */
window.VTO = window.VTO || {};
window.VTO.Camera = Camera;
