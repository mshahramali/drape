/* renderer.js — Three.js 3D clothing renderer over the AR camera canvas
   Depends on: Three.js r158 + GLTFLoader (loaded via CDN in index.html)
   Listens to: vto:cameraReady, vto:itemChange, vto:tracking, vto:poseUpdate
   Dispatches: vto:modelLoaded, vto:modelError
*/
'use strict';

const Renderer = (() => {

  /* ── Internal state ── */
  const state = {
    scene:       null,
    camera:      null,
    renderer:    null,
    clock:       null,
    mixer:       null,       // AnimationMixer for GLB animations
    activeModel: null,       // current THREE.Group in scene
    loadingItem: null,       // item id currently loading (to cancel stale loads)
    anchors: {               // body landmark anchors (updated by tracking.js in Step 4)
      shoulderMidX: 0.5,     // 0–1 normalised viewport coords
      shoulderMidY: 0.38,
      shoulderWidth: 0.35,   // fraction of viewport width
      torsoHeight:  0.45,    // fraction of viewport height
    },
    isTracking:  false,
    ready:       false,
    loaderCache: new Map(),  // url → THREE.Group (avoid re-fetching)
  };

  /* ── Clothing anchor config per item type ──
     These offsets tune where the garment sits relative to the shoulder midpoint.
     Override per model slug in ITEM_CONFIGS below.
  */
  const DEFAULT_ANCHOR = {
    yOffset:   0.0,    // additional Y shift (normalised, positive = down)
    scale:     1.0,    // multiplier on top of auto-scale
    rotationY: 0,      // Y-axis pre-rotation in radians (e.g. Math.PI)
  };

  const ITEM_CONFIGS = {
    'blazer':   { yOffset:  0.02, scale: 1.05, rotationY: 0 },
    'dress':    { yOffset:  0.05, scale: 1.10, rotationY: 0 },
    'trench':   { yOffset:  0.02, scale: 1.08, rotationY: 0 },
    'sweater':  { yOffset:  0.01, scale: 1.00, rotationY: 0 },
    'trousers': { yOffset:  0.20, scale: 1.05, rotationY: 0 },
  };

  /* ── Bootstrap: called after Three.js CDN scripts are confirmed loaded ── */
  function init(canvasEl) {
    if (state.ready) return;
    if (!window.THREE) {
      console.error('[Renderer] THREE.js not loaded yet.');
      return;
    }

    const THREE = window.THREE;

    /* Scene */
    state.scene  = new THREE.Scene();
    state.clock  = new THREE.Clock();

    /* Orthographic-style perspective camera that matches the canvas viewport */
    const aspect = canvasEl.clientWidth / canvasEl.clientHeight;
    state.camera = new THREE.PerspectiveCamera(45, aspect, 0.01, 100);
    state.camera.position.set(0, 0, 2.2);

    /* Renderer — transparent background so camera feed shows through */
    state.renderer = new THREE.WebGLRenderer({
      canvas:    canvasEl,
      alpha:     true,          // transparent bg
      antialias: true,
      powerPreference: 'high-performance',
    });
    state.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); // cap at 2× for perf
    state.renderer.setSize(canvasEl.clientWidth, canvasEl.clientHeight);
    state.renderer.outputColorSpace = THREE.SRGBColorSpace;
    state.renderer.shadowMap.enabled = false; // off for perf on mobile

    /* Lighting rig — fashion-appropriate: soft fill + rim */
    _buildLighting(THREE);

    /* Resize handler */
    window.addEventListener('resize', () => _onResize(canvasEl));

    state.ready = true;
    console.log('[Renderer] Three.js initialised.');

    /* Start render loop */
    _loop();
  }

  /* ── Lighting ── */
  function _buildLighting(THREE) {
    const scene = state.scene;

    // Ambient — base fill so model is never fully dark
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambient);

    // Key light — slightly warm, from upper-left (fashion shoot angle)
    const key = new THREE.DirectionalLight(0xfff5e8, 1.8);
    key.position.set(-1.5, 2, 2);
    scene.add(key);

    // Fill light — cool, opposite side, dimmer
    const fill = new THREE.DirectionalLight(0xe8f0ff, 0.5);
    fill.position.set(2, 0.5, 1);
    scene.add(fill);

    // Rim / back light — separates garment from body
    const rim = new THREE.DirectionalLight(0xffffff, 0.8);
    rim.position.set(0, -1, -2);
    scene.add(rim);
  }

  /* ── Render loop ── */
  function _loop() {
    requestAnimationFrame(_loop);
    const delta = state.clock.getDelta();

    // Advance animations if any
    if (state.mixer) state.mixer.update(delta);

    // Gentle idle sway on model (breathing feel, stopped once body tracking drives it)
    if (state.activeModel && !state.isTracking) {
      const t = state.clock.elapsedTime;
      state.activeModel.rotation.y = Math.sin(t * 0.4) * 0.03;
    }

    state.renderer?.render(state.scene, state.camera);
  }

  /* ── Load a GLB model ── */
  async function loadModel(url, itemSlug) {
    if (!state.ready) {
      console.warn('[Renderer] Not ready yet.');
      return;
    }

    const THREE    = window.THREE;
    const loaderId = url; // use URL as the loading intent marker
    state.loadingItem = loaderId;

    // Dispatch loading-started event
    document.dispatchEvent(new CustomEvent('vto:modelLoading', { detail: { url, itemSlug } }));

    /* Remove previous model */
    _clearActiveModel();

    /* Check cache first */
    if (state.loaderCache.has(url)) {
      const cached = state.loaderCache.get(url).clone();
      // Check if this load is still wanted (user may have switched item)
      if (state.loadingItem !== loaderId) return;
      _placeModel(cached, itemSlug);
      document.dispatchEvent(new CustomEvent('vto:modelLoaded', { detail: { url, itemSlug, fromCache: true } }));
      return;
    }

    /* Load via GLTFLoader */
    return new Promise((resolve, reject) => {
      const loader = new THREE.GLTFLoader();

      // DRACOLoader for compressed models (free performance gain)
      if (THREE.DRACOLoader) {
        const draco = new THREE.DRACOLoader();
        draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.158.0/examples/jsm/libs/draco/gltf/');
        loader.setDRACOLoader(draco);
      }

      loader.load(
        url,
        (gltf) => {
          // Stale load guard — user switched item while this was loading
          if (state.loadingItem !== loaderId) {
            console.log('[Renderer] Stale load discarded:', url);
            return;
          }

          const model = gltf.scene;

          // Cache the original for future cloning
          state.loaderCache.set(url, model.clone());

          // Handle embedded animations
          if (gltf.animations?.length > 0) {
            state.mixer = new THREE.AnimationMixer(model);
            const action = state.mixer.clipAction(gltf.animations[0]);
            action.play();
          }

          _placeModel(model, itemSlug);
          document.dispatchEvent(new CustomEvent('vto:modelLoaded', { detail: { url, itemSlug } }));
          resolve(model);
        },
        (progress) => {
          // Progress: progress.loaded / progress.total
          const pct = progress.total > 0
            ? Math.round((progress.loaded / progress.total) * 100)
            : 0;
          document.dispatchEvent(new CustomEvent('vto:modelProgress', { detail: { pct, url } }));
        },
        (err) => {
          console.error('[Renderer] GLB load error:', err);
          document.dispatchEvent(new CustomEvent('vto:modelError', { detail: { url, itemSlug, err } }));
          // Fall back to placeholder geometry
          _placePlaceholder(itemSlug);
          reject(err);
        }
      );
    });
  }

  /* ── Place loaded model into scene ── */
  function _placeModel(model, itemSlug) {
    const THREE  = window.THREE;
    const config = ITEM_CONFIGS[itemSlug] || DEFAULT_ANCHOR;

    /* Auto-center and normalise scale */
    const box    = new THREE.Box3().setFromObject(model);
    const size   = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Normalise: tallest dimension = 1 unit
    const maxDim = Math.max(size.x, size.y, size.z);
    const normalise = 1 / maxDim;
    model.scale.setScalar(normalise * config.scale);

    // Re-centre on origin after scale
    model.position.sub(center.multiplyScalar(normalise * config.scale));

    // Apply slug-specific Y offset
    model.position.y -= config.yOffset;

    // Pre-rotation
    model.rotation.y = config.rotationY;

    state.scene.add(model);
    state.activeModel = model;

    // Position relative to shoulder anchors
    _applyAnchors();

    console.log(`[Renderer] Model placed: ${itemSlug}`);
  }

  /* ── Place a wireframe placeholder when GLB fails or during dev ── */
  function _placePlaceholder(itemSlug) {
    const THREE = window.THREE;
    const geo   = new THREE.BoxGeometry(0.45, 0.7, 0.12);
    const mat   = new THREE.MeshBasicMaterial({
      color: 0xc9a96e,
      wireframe: true,
      transparent: true,
      opacity: 0.4,
    });
    const mesh  = new THREE.Mesh(geo, mat);
    mesh.position.y = -0.05;
    mesh.userData.isPlaceholder = true;

    state.scene.add(mesh);
    state.activeModel = mesh;

    document.dispatchEvent(new CustomEvent('vto:modelLoaded', {
      detail: { url: null, itemSlug, placeholder: true }
    }));
  }

  /* ── Apply body anchor transforms to the active model ── */
  function _applyAnchors() {
    if (!state.activeModel || !state.camera || !state.renderer) return;

    const THREE    = window.THREE;
    const anchors  = state.anchors;
    const canvas   = state.renderer.domElement;

    // Convert normalised viewport coords → Three.js world space
    // NDC: x in [-1,1], y in [-1,1] (y inverted)
    const ndcX =  (anchors.shoulderMidX * 2) - 1;
    const ndcY = -((anchors.shoulderMidY * 2) - 1);

    // Unproject from NDC to world at z=0 plane
    const vec = new THREE.Vector3(ndcX, ndcY, 0);
    vec.unproject(state.camera);

    // Direction from camera to that point
    const dir = vec.sub(state.camera.position).normalize();
    // Distance to z=0 plane
    const dist = -state.camera.position.z / dir.z;
    const worldPos = state.camera.position.clone().add(dir.multiplyScalar(dist));

    state.activeModel.position.x = worldPos.x;
    state.activeModel.position.y = worldPos.y;

    // Scale model to match shoulder width in world units
    const shoulderWorldWidth = anchors.shoulderWidth * _viewportWidthAtZ0();
    const targetWidth = shoulderWorldWidth * 1.3; // garments are slightly wider than shoulders
    const modelWidth  = _getModelWidth();
    if (modelWidth > 0) {
      const scaleFactor = targetWidth / modelWidth;
      state.activeModel.scale.multiplyScalar(scaleFactor);
    }
  }

  /* ── Width of viewport at z=0 in world units ── */
  function _viewportWidthAtZ0() {
    const camera = state.camera;
    const dist   = camera.position.z; // distance from camera to z=0
    const vFOV   = (camera.fov * Math.PI) / 180;
    const height  = 2 * Math.tan(vFOV / 2) * dist;
    return height * camera.aspect;
  }

  /* ── Get bounding box width of active model ── */
  function _getModelWidth() {
    if (!state.activeModel) return 0;
    const box  = new THREE.Box3().setFromObject(state.activeModel);
    const size = box.getSize(new THREE.Vector3());
    return size.x;
  }

  /* ── Clear active model from scene ── */
  function _clearActiveModel() {
    if (!state.activeModel) return;
    state.scene.remove(state.activeModel);
    // Dispose geometries + materials to free GPU memory
    state.activeModel.traverse(obj => {
      obj.geometry?.dispose();
      if (obj.material) {
        (Array.isArray(obj.material) ? obj.material : [obj.material])
          .forEach(m => { m.map?.dispose(); m.dispose(); });
      }
    });
    state.activeModel = null;
    if (state.mixer) { state.mixer.stopAllAction(); state.mixer = null; }
  }

  /* ── Update anchor data from tracking.js (Step 4 will call this) ── */
  function updateAnchors(anchors) {
    Object.assign(state.anchors, anchors);
    state.isTracking = true;
    _applyAnchors();
  }

  /* ── Resize handler ── */
  function _onResize(canvas) {
    if (!state.renderer || !state.camera) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
    state.renderer.setSize(w, h);
  }

  /* ── Getters ── */
  const isReady      = () => state.ready;
  const getScene     = () => state.scene;
  const getRenderer  = () => state.renderer;
  const getAnchors   = () => ({ ...state.anchors });

  return { init, loadModel, updateAnchors, isReady, getScene, getRenderer, getAnchors };

})();

/* ════════════════════════════════════════════════════════
   Integration: wire Renderer into VTO lifecycle
   ════════════════════════════════════════════════════════ */

(function wireRenderer() {

  let rendererInitialised = false;

  /* Wait for camera to be ready, then init Three.js */
  document.addEventListener('vto:cameraReady', () => {
    _ensureRendererInit();
  });

  /* Also init if user reaches AR view without camera (dev/desktop mode) */
  document.addEventListener('vto:arViewActive', () => {
    _ensureRendererInit();
  });

  function _ensureRendererInit() {
    if (rendererInitialised) return;
    const canvas = document.getElementById('arCanvas');
    if (!canvas) return;

    // Sync canvas size to actual display size
    canvas.width  = canvas.clientWidth  || window.innerWidth;
    canvas.height = canvas.clientHeight || window.innerHeight;

    Renderer.init(canvas);
    rendererInitialised = true;

    // Load the default item (index 0) once renderer is up
    const defaultItem = VTO?.state?.items?.[0];
    if (defaultItem) {
      _loadWithFallback(defaultItem.model, _slugFromModel(defaultItem.model));
    }
  }

  /* Listen for carousel item changes */
  document.addEventListener('vto:itemChange', ({ detail }) => {
    const { model, name } = detail;
    const slug = _slugFromModel(model);
    _loadWithFallback(model, slug);
  });

  /* Listen for tracking updates (Step 4 will drive these) */
  document.addEventListener('vto:poseUpdate', ({ detail }) => {
    Renderer.updateAnchors(detail);
  });

  /* Loading UI — show/hide spinner on the tracking badge */
  document.addEventListener('vto:modelLoading', () => {
    const label = document.getElementById('trackingLabel');
    if (label) label.textContent = 'Loading garment…';
    _setLoadingOverlay(true);
  });

  document.addEventListener('vto:modelProgress', ({ detail }) => {
    const label = document.getElementById('trackingLabel');
    if (label && detail.pct > 0) label.textContent = `Loading… ${detail.pct}%`;
  });

  document.addEventListener('vto:modelLoaded', ({ detail }) => {
    const badge = document.getElementById('trackingBadge');
    const label = document.getElementById('trackingLabel');
    _setLoadingOverlay(false);

    if (detail.placeholder) {
      if (label) label.textContent = 'Preview mode';
      VTO?.showToast?.('Place your .glb file in assets/models/');
    } else {
      // Restore tracking label
      if (badge?.classList.contains('tracking')) {
        if (label) label.textContent = 'Body detected';
      } else {
        if (label) label.textContent = 'Detecting body…';
      }
    }
  });

  document.addEventListener('vto:modelError', ({ detail }) => {
    console.warn('[Renderer] Model error for:', detail.itemSlug);
    _setLoadingOverlay(false);
    // Placeholder is auto-shown by renderer on error — toast tells the dev
    VTO?.showToast?.(`Model not found: ${detail.itemSlug}.glb`);
  });

  /* Load model with automatic fallback to wireframe placeholder */
  async function _loadWithFallback(modelUrl, slug) {
    if (!Renderer.isReady()) {
      // Renderer not up yet — retry after a short wait
      await _delay(500);
      if (!Renderer.isReady()) return;
    }
    try {
      await Renderer.loadModel(modelUrl, slug);
    } catch (e) {
      // Error already handled inside Renderer.loadModel — placeholder shown
    }
  }

  /* Extract slug from model path e.g. "assets/models/blazer.glb" → "blazer" */
  function _slugFromModel(path) {
    return (path || '').split('/').pop().replace('.glb', '').toLowerCase();
  }

  function _delay(ms) { return new Promise(r => setTimeout(r, ms)); }

  /* Loading overlay — dims the AR canvas slightly */
  function _setLoadingOverlay(active) {
    const canvas = document.getElementById('arCanvas');
    if (!canvas) return;
    canvas.style.transition = 'opacity 0.3s ease';
    canvas.style.opacity    = active ? '0.6' : '1';
  }

})();

/* Expose for Step 4 */
window.VTO = window.VTO || {};
window.VTO.Renderer = Renderer;
