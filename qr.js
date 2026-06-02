/* qr.js — QR code generator for the DRAPE VTO experience
   Used by qr.html (standalone page, not loaded in index.html)
   Depends on: qrcode.js (CDN)
*/
'use strict';

const QRGenerator = (() => {

  const state = {
    url:         '',
    color:       '#000000',
    bgColor:     '#ffffff',
    size:        320,
    qrInstance:  null,
    logoUrl:     null,
  };

  /* ── Init ── */
  function init() {
    // Read URL from query param ?url=... or default to current origin/index.html
    const params  = new URLSearchParams(location.search);
    state.url     = params.get('url') || `${location.origin}/index.html`;

    _bindInputs();
    generate();
  }

  /* ── Generate QR ── */
  function generate() {
    const container = document.getElementById('qrContainer');
    if (!container || !window.QRCode) return;

    container.innerHTML = '';

    state.qrInstance = new QRCode(container, {
      text:             state.url,
      width:            state.size,
      height:           state.size,
      colorDark:        state.color,
      colorLight:       state.bgColor,
      correctLevel:     QRCode.CorrectLevel.H,  // High — allows logo overlay
    });

    // Overlay DRAPE logo after a tick (QRCode renders async)
    setTimeout(() => {
      _overlayLogo(container);
      _updatePreviewUrl();
    }, 80);
  }

  /* ── Overlay brand initial in centre of QR ── */
  function _overlayLogo(container) {
    const canvas = container.querySelector('canvas');
    if (!canvas) return;

    const ctx  = canvas.getContext('2d');
    const cx   = canvas.width  / 2;
    const cy   = canvas.height / 2;
    const r    = canvas.width  * 0.11;

    // White circle background (matches QR light color)
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
    ctx.fillStyle = state.bgColor;
    ctx.fill();

    // Brand circle
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = state.color;
    ctx.fill();

    // "D" initial
    ctx.fillStyle   = state.bgColor;
    ctx.font        = `bold ${Math.round(r * 1.1)}px 'Georgia', serif`;
    ctx.textAlign   = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('D', cx, cy + 1);
  }

  /* ── Download QR as PNG ── */
  function download() {
    const container = document.getElementById('qrContainer');
    const canvas    = container?.querySelector('canvas');
    if (!canvas) return;

    // Add padding + label below the QR
    const pad    = 32;
    const labelH = 48;
    const out    = document.createElement('canvas');
    out.width    = canvas.width  + pad * 2;
    out.height   = canvas.height + pad * 2 + labelH;

    const ctx = out.getContext('2d');

    // Background
    ctx.fillStyle = state.bgColor;
    ctx.fillRect(0, 0, out.width, out.height);

    // QR
    ctx.drawImage(canvas, pad, pad);

    // Label
    ctx.fillStyle   = state.color;
    ctx.font        = `300 16px 'Georgia', serif`;
    ctx.textAlign   = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('DRAPE — Virtual Try-On', out.width / 2, canvas.height + pad + labelH / 2);

    out.toBlob(blob => {
      const link      = document.createElement('a');
      link.href       = URL.createObjectURL(blob);
      link.download   = 'drape-vto-qr.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 3000);
    }, 'image/png');
  }

  /* ── Copy link to clipboard ── */
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(state.url);
      _flashBtn('copyBtn', 'Copied!');
    } catch (_) {
      _flashBtn('copyBtn', 'Failed');
    }
  }

  /* ── Bind UI inputs ── */
  function _bindInputs() {
    const urlInput = document.getElementById('urlInput');
    if (urlInput) {
      urlInput.value = state.url;
      urlInput.addEventListener('input', _debounce(() => {
        state.url = urlInput.value.trim();
        if (state.url) generate();
      }, 600));
    }

    const colorInput = document.getElementById('colorInput');
    if (colorInput) {
      colorInput.value = state.color;
      colorInput.addEventListener('input', () => {
        state.color = colorInput.value;
        generate();
      });
    }

    const bgInput = document.getElementById('bgInput');
    if (bgInput) {
      bgInput.value = state.bgColor;
      bgInput.addEventListener('input', () => {
        state.bgColor = bgInput.value;
        generate();
      });
    }

    document.getElementById('downloadBtn')?.addEventListener('click', download);
    document.getElementById('copyBtn')?.addEventListener('click', copyLink);

    // Size toggle
    document.querySelectorAll('[data-size]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-size]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.size = +btn.dataset.size;
        generate();
      });
    });
  }

  function _updatePreviewUrl() {
    const el = document.getElementById('previewUrl');
    if (el) el.textContent = state.url;
  }

  function _flashBtn(id, text) {
    const btn = document.getElementById(id);
    if (!btn) return;
    const orig = btn.textContent;
    btn.textContent = text;
    setTimeout(() => btn.textContent = orig, 1800);
  }

  function _debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  return { init, generate, download, copyLink };

})();

document.addEventListener('DOMContentLoaded', () => QRGenerator.init());
