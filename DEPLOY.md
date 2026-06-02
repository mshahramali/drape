# DRAPE VTO — Deployment Guide

## Final Project Structure
```
vto-app/
├── index.html          ← AR experience entry point
├── qr.html             ← QR code generator (for brand/retail use)
├── manifest.json       ← PWA manifest
├── sw.js               ← Service worker (offline + cache)
├── css/
│   └── style.css
├── js/
│   ├── ui.js           ← Screen manager, carousel, SW registration
│   ├── camera.js       ← getUserMedia, iOS quirks, flip, capture
│   ├── renderer.js     ← Three.js GLB loader, lighting, anchor system
│   ├── tracking.js     ← BlazePose pose detection, EMA smoothing
│   ├── qr.js           ← QR generator logic
│   └── debug-overlay.js ← Dev tool (activate with ?debug=1)
├── assets/
│   ├── models/         ← Drop .glb files here
│   │   └── README.md   ← Naming + spec guide
│   ├── thumbs/         ← 72×88px JPG thumbnails
│   ├── icons/          ← icon-192.png, icon-512.png (create these)
│   └── screenshots/    ← splash.jpg for OG/PWA (create this)
└── DEPLOY.md
```

---

## Option A — Vercel (Recommended, Free)

1. Push this folder to a GitHub repo
2. Go to vercel.com → New Project → Import repo
3. No build config needed — it's static HTML
4. Vercel auto-provisions HTTPS ✓

```bash
# Or via CLI
npm i -g vercel
cd vto-app
vercel --prod
```

Your live URL will be: `https://your-project.vercel.app`

---

## Option B — GitHub Pages (Free)

```bash
cd vto-app
git init && git add . && git commit -m "DRAPE VTO MVP"
gh repo create drape-vto --public --push --source=.
# Enable Pages: repo Settings → Pages → Branch: main → / (root)
```

Live URL: `https://yourusername.github.io/drape-vto/`

> Note: Set `"start_url": "/drape-vto/index.html"` in manifest.json to match the subpath.

---

## Option C — Local HTTPS (for testing)

```bash
# Using mkcert + serve
brew install mkcert       # or: choco install mkcert
mkcert -install
mkcert localhost
npx serve . --ssl-cert localhost.pem --ssl-key localhost-key.pem

# Then expose to phone via ngrok
ngrok http 3000
# Scan the ngrok HTTPS URL
```

---

## Generate Icons

Use https://realfavicongenerator.net or:

```bash
# With ImageMagick (if you have a 1024px source PNG)
convert source-icon.png -resize 192x192 assets/icons/icon-192.png
convert source-icon.png -resize 512x512 assets/icons/icon-512.png
```

---

## Generate QR Code

1. Deploy first, get your live HTTPS URL
2. Open `https://your-domain.com/qr.html`
3. Paste the URL → download PNG → print or embed

For print: use 1024px size output, minimum 3cm × 3cm physical size.

---

## Adding New Clothing Items

1. Drop `youritem.glb` into `assets/models/`
2. Add a thumbnail `youritem.jpg` (72×88px) into `assets/thumbs/`
3. In `index.html`, add a carousel item:

```html
<div class="carousel-item"
     data-id="5"
     data-name="Your Item Name"
     data-price="$000"
     data-model="assets/models/youritem.glb">
  <div class="carousel-thumb">
    <img src="assets/thumbs/youritem.jpg" alt="Your Item" onerror="this.style.display='none'" />
    <div class="thumb-placeholder"><!-- fallback SVG icon --></div>
  </div>
  <span class="carousel-label">Label</span>
</div>
```

4. Add anchor config in `renderer.js` → `ITEM_CONFIGS`:

```js
'youritem': { yOffset: 0.02, scale: 1.0, rotationY: 0 },
```

5. Use `?debug=1` to tune the anchor until the garment sits naturally.

---

## Performance Checklist

- [ ] GLB files < 5MB each (use Draco compression)
- [ ] Thumbnails < 20KB each (mozjpeg or squoosh.app)
- [ ] Test on real mobile hardware (not just desktop Chrome DevTools)
- [ ] Test on iPhone Safari 15+ and Android Chrome 110+
- [ ] Verify camera permission flow on both platforms
- [ ] Check portrait lock (works on Android Chrome, not iOS Safari — graceful)
- [ ] Test with slow 4G throttling in DevTools

---

## Browser Support

| Browser            | Camera | TF.js WebGL | AR Overlay | Notes |
|--------------------|--------|-------------|------------|-------|
| Chrome Android 110+| ✓      | ✓           | ✓          | Best  |
| Safari iOS 15.4+   | ✓      | ✓ (partial) | ✓          | Good  |
| Firefox Android    | ✓      | ✓           | ✓          | Good  |
| Samsung Internet   | ✓      | ✓           | ✓          | Good  |
| Desktop Chrome     | ✓      | ✓           | ✓          | Dev   |
| iOS Chrome/Firefox | ✓      | Limited     | ✓          | Uses Safari engine |

---

## Tuning BlazePose Performance

Edit `tracking.js` → `state.fpsTarget`:

```js
// Battery saver mode (warm retail store, slow phones)
Tracking.setQuality('performance');  // 18fps

// Default
Tracking.setQuality('balanced');     // 24fps

// Best accuracy (flagship phones on WiFi)
Tracking.setQuality('quality');      // 30fps
```

Switch to `modelType: 'full'` in `tracking.js` for better occlusion detection
on high-end devices (costs ~40ms extra latency per frame).

---

## Environment Variables (future scaling)

When moving beyond MVP, extract to a config file:
```js
// config.js
export const CONFIG = {
  SHOP_BASE_URL:   'https://yourshop.com/products/',
  ANALYTICS_ID:    'G-XXXXXXXX',
  MAX_CACHE_ITEMS: 3,           // evict old GLBs from memory
  TRACKING_FPS:    24,
};
```
