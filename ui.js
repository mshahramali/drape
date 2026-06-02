/* ui.js — Screen manager, carousel logic, interaction handlers */
'use strict';

/* ── Helpers ── */
const $ = id => document.getElementById(id);
const qs = sel => document.querySelector(sel);

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => {
    s.classList.remove('active', 'exiting');
  });
  const next = $(id);
  if (next) {
    // small delay so exiting animation can play
    requestAnimationFrame(() => next.classList.add('active'));
  }
}

/* ── App State ── */
const state = {
  activeItem: 0,
  items: Array.from(document.querySelectorAll('.carousel-item')).map(el => ({
    id:    +el.dataset.id,
    name:  el.dataset.name,
    price: el.dataset.price,
    model: el.dataset.model,
  })),
  cameraStream: null,
  tracking: false,
};

/* ── Screen: Splash ── */
$('startBtn').addEventListener('click', () => {
  showScreen('permissionScreen');
});

/* ── Screen: Permission ── */
$('grantBtn').addEventListener('click', () => {
  requestCameraAccess();
});

$('denyBtn').addEventListener('click', () => {
  showScreen('deniedScreen');
});

$('reloadBtn').addEventListener('click', () => {
  location.reload();
});

/* ── Camera Access ── */
async function requestCameraAccess() {
  try {
    const constraints = {
      video: {
        facingMode: 'user',       // front camera for try-on
        width:  { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    state.cameraStream = stream;

    // Wire up video element (injected by camera.js in Step 2 — handled here for now)
    const video = $('cameraFeed');
    video.srcObject = stream;
    await video.play();

    showScreen('arView');
    initARView();

  } catch (err) {
    console.warn('Camera access error:', err.name, err.message);
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      showScreen('deniedScreen');
    } else if (err.name === 'NotFoundError') {
      // No camera found
      showScreen('deniedScreen');
      qs('#deniedScreen .permission-body').textContent =
        'No camera was found on your device. Please try on a device with a front-facing camera.';
    } else {
      showScreen('deniedScreen');
    }
  }
}

/* ── AR View Init ── */
function initARView() {
  // Slide up the panel with a short delay
  setTimeout(() => {
    qs('.ar-panel').classList.add('visible');
  }, 400);

  // Simulate tracking detection (real body tracking hooked in Step 4)
  simulateTracking();

  // Size the AR canvas to match video
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);
}

function resizeCanvas() {
  const canvas = $('arCanvas');
  canvas.width  = window.innerWidth;
  canvas.height = window.innerHeight;
}

/* ── Simulated Tracking State (replaced in Step 4) ── */
function simulateTracking() {
  const badge = $('trackingBadge');
  const label = $('trackingLabel');

  setTimeout(() => {
    badge.classList.add('tracking');
    label.textContent = 'Body detected';
    state.tracking = true;

    // Dispatch custom event for Step 3 (model renderer to listen)
    document.dispatchEvent(new CustomEvent('vto:tracking', { detail: { active: true } }));
  }, 2200);
}

/* ── Carousel ── */
const carouselItems = document.querySelectorAll('.carousel-item');

carouselItems.forEach(item => {
  item.addEventListener('click', () => {
    const id = +item.dataset.id;
    selectItem(id);
  });
});

function selectItem(id) {
  if (id === state.activeItem) return;
  state.activeItem = id;

  carouselItems.forEach(el => {
    el.classList.toggle('active', +el.dataset.id === id);
  });

  const active = state.items[id];
  $('activeItemName').textContent  = active.name;
  $('activeItemPrice').textContent = active.price;

  // Scroll selected item into view
  const activeEl = document.querySelector(`.carousel-item[data-id="${id}"]`);
  activeEl?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });

  // Dispatch event for 3D renderer (Step 3)
  document.dispatchEvent(new CustomEvent('vto:itemChange', {
    detail: { id, model: active.model, name: active.name }
  }));
}

/* ── Close / Back ── */
$('closeBtn').addEventListener('click', () => {
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach(t => t.stop());
    state.cameraStream = null;
  }
  showScreen('splash');
  qs('.ar-panel').classList.remove('visible');
});

/* ── Capture ── */
$('captureBtn').addEventListener('click', () => {
  const flash = $('captureFlash');
  flash.classList.remove('flash');
  void flash.offsetWidth; // reflow to restart animation
  flash.classList.add('flash');

  // In Step 2/3 this will composite camera + AR canvas and save
  console.log('[VTO] Capture triggered');
});

/* ── Share ── */
$('shareBtn').addEventListener('click', async () => {
  const shareData = {
    title: 'DRAPE — Virtual Try-On',
    text: `I'm trying on the ${state.items[state.activeItem].name} virtually!`,
    url: window.location.href,
  };
  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else {
      await navigator.clipboard.writeText(window.location.href);
      // Simple toast feedback
      showToast('Link copied!');
    }
  } catch (e) { /* user cancelled */ }
});

/* ── Shop ── */
$('shopBtn').addEventListener('click', () => {
  const item = state.items[state.activeItem];
  console.log('[VTO] Shop:', item.name);
  // In production: navigate to product page
  showToast(`Opening ${item.name}…`);
});

/* ── Toast utility ── */
function showToast(msg) {
  let toast = document.getElementById('vtoToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'vtoToast';
    Object.assign(toast.style, {
      position: 'fixed', bottom: '140px', left: '50%',
      transform: 'translateX(-50%)',
      background: 'rgba(255,255,255,0.12)',
      backdropFilter: 'blur(12px)',
      WebkitBackdropFilter: 'blur(12px)',
      border: '0.5px solid rgba(255,255,255,0.15)',
      color: '#fff',
      padding: '10px 20px',
      borderRadius: '50px',
      fontSize: '13px',
      fontFamily: 'DM Sans, sans-serif',
      letterSpacing: '0.02em',
      zIndex: '99',
      transition: 'opacity 0.3s ease',
      pointerEvents: 'none',
    });
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.opacity = '1';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.style.opacity = '0', 2200);
}

/* ── Keyboard (desktop dev mode) ── */
document.addEventListener('keydown', e => {
  if (e.key === 'ArrowRight') selectItem((state.activeItem + 1) % state.items.length);
  if (e.key === 'ArrowLeft')  selectItem((state.activeItem - 1 + state.items.length) % state.items.length);
});

/* ── Expose state globally for Step 2+ modules ── */
window.VTO = { state, selectItem, showToast, showScreen };

/* ── Service Worker Registration ── */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => console.log('[SW] Registered:', reg.scope))
      .catch(err => console.warn('[SW] Registration failed:', err));
  });
}
