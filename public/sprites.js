// Procedural chibi pixel-art characters (big head, big eyes, dark outline).
// Every frame is drawn from rectangles on a 16x26 grid and cached, so there are no image assets:
// a "look" is just a small palette + hair style.
(() => {
'use strict';

const LOOKS = [
  { skin: '#f6cfa4', hair: '#4a2f22', style: 0, shirt: '#3d5afe', pants: '#263238' },
  { skin: '#e9b48a', hair: '#e2572b', style: 2, shirt: '#2e9e4f', pants: '#37474f' },
  { skin: '#8d5524', hair: '#1b1b1b', style: 3, shirt: '#f4511e', pants: '#3e2723' },
  { skin: '#ffe0bd', hair: '#f2b632', style: 1, shirt: '#8e24aa', pants: '#212121' },
  { skin: '#c68642', hair: '#5d4037', style: 0, shirt: '#00897b', pants: '#455a64' },
  { skin: '#ffe5c9', hair: '#e8e8e8', style: 1, shirt: '#e53935', pants: '#1a237e' },
  { skin: '#a0522d', hair: '#111111', style: 2, shirt: '#fbc02d', pants: '#4e342e' },
  { skin: '#f5cba7', hair: '#7b2cbf', style: 3, shirt: '#039be5', pants: '#3e2723' },
];

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = v => Math.max(0, Math.min(255, Math.round(v + amt)));
  const r = c(n >> 16), g = c((n >> 8) & 255), b = c(n & 255);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

const SW = 20, SH = 32;   // cached sprite canvas (grid + room for outline and hair spikes)
const GX = 2, GY = 4;     // where the 16x26 grid starts inside it
const cache = new Map();

// Draw one frame of a character onto a small canvas.
function paint(look, dir, pose, frame, blink, headset) {
  const L = LOOKS[look % LOOKS.length];
  const cv = document.createElement('canvas');
  cv.width = SW; cv.height = SH;
  const g = cv.getContext('2d');
  const mirror = dir === 'right';
  const px = (rx, ry, w, h, col) => {
    g.fillStyle = col;
    const xx = mirror ? 16 - rx - w : rx;
    g.fillRect(GX + xx, GY + ry, w, h);
  };
  const shirtDark = shade(L.shirt, -40), shirtLight = shade(L.shirt, 35);
  const hairDark = shade(L.hair, -30), hairLight = shade(L.hair, 35);
  const skinDark = shade(L.skin, -35), blush = '#f08a8a';
  const shoe = '#2a2a33', eye = '#1d1d2a';
  const side = dir === 'left' || dir === 'right';
  const sitting = pose === 'sit' || pose === 'type' || pose === 'sleep';

  // ---- legs ----
  if (!sitting) {
    if (!side) {
      const lUp = frame === 1 ? 1 : 0, rUp = frame === 3 ? 1 : 0;
      px(5, 19, 2, 4 - lUp, L.pants); px(5, 23 - lUp, 2, 1, shoe);
      px(9, 19, 2, 4 - rUp, L.pants); px(9, 23 - rUp, 2, 1, shoe);
    } else {
      const s = frame === 1 ? 1 : frame === 3 ? -1 : 0;
      px(6 - s, 19, 2, 4, shade(L.pants, -15)); px(5 - s, 23, 3, 1, shoe);
      px(8 + s, 19, 2, 4, L.pants); px(7 + s, 23, 3, 1, shoe);
    }
  } else if (dir === 'down') {
    px(4, 19, 8, 2, L.pants); px(5, 21, 2, 1, shoe); px(9, 21, 2, 1, shoe);
  } else if (side) {
    px(2, 19, 8, 2, L.pants); px(1, 21, 2, 1, shoe);
  }

  // ---- body ----
  if (!side) {
    px(4, 13, 8, 6, L.shirt);
    px(4, 18, 8, 1, shirtDark);
    if (dir === 'down') { px(6, 13, 4, 1, shirtLight); px(7, 14, 2, 2, shirtLight); }
    if (pose === 'type') {
      const a = frame % 2;
      px(3, 13, 1, 3 - a, shirtDark); px(3, 15 - a, 1, 1, L.skin);
      px(12, 13, 1, 2 + a, shirtDark); px(12, 14 + a, 1, 1, L.skin);
    } else {
      const sw = frame === 1 ? 1 : frame === 3 ? -1 : 0;
      px(3, 13 + sw, 1, 5, shirtDark); px(3, 18 + sw, 1, 1, L.skin);
      px(12, 13 - sw, 1, 5, shirtDark); px(12, 18 - sw, 1, 1, L.skin);
    }
  } else {
    px(5, 13, 6, 6, L.shirt);
    px(5, 18, 6, 1, shirtDark);
    if (pose === 'type') { px(3, 14, 4, 2, shirtDark); px(2, 14 + (frame % 2), 1, 1, L.skin); }
    else if (sitting) { px(4, 15, 3, 2, shirtDark); px(3, 16, 1, 1, L.skin); }
    else { const sw = frame === 1 ? -2 : frame === 3 ? 2 : 0; px(7 + sw, 13, 2, 5, shirtDark); px(7 + sw, 18, 2, 1, L.skin); }
  }

  // ---- head (big!) ----
  if (dir === 'down') {
    px(3, 4, 10, 9, L.skin);
    px(3, 12, 10, 1, skinDark);
    px(3, 1, 10, 1, L.hair); px(2, 2, 12, 4, L.hair); px(4, 2, 4, 1, hairLight);
    px(2, 6, 1, 4, L.hair); px(13, 6, 1, 4, L.hair);
    px(3, 6, 3, 1, L.hair); px(8, 6, 4, 1, L.hair);
    if (blink || pose === 'sleep') { px(5, 9, 2, 1, eye); px(9, 9, 2, 1, eye); }
    else { px(5, 8, 2, 3, eye); px(9, 8, 2, 3, eye); px(5, 8, 1, 1, '#fff'); px(9, 8, 1, 1, '#fff'); }
    px(4, 11, 1, 1, blush); px(11, 11, 1, 1, blush);
    px(7, 11, 2, 1, skinDark);
  } else if (dir === 'up') {
    px(3, 1, 10, 1, L.hair); px(2, 2, 12, 10, L.hair); px(3, 12, 10, 1, hairDark);
    px(4, 3, 5, 1, hairLight);
    px(1, 8, 1, 2, L.skin); px(14, 8, 1, 2, L.skin);
  } else {
    px(3, 4, 10, 9, L.skin);
    px(3, 12, 10, 1, skinDark);
    px(3, 1, 10, 1, L.hair); px(2, 2, 12, 4, L.hair); px(4, 2, 4, 1, hairLight);
    px(9, 6, 5, 6, L.hair); px(3, 6, 3, 1, L.hair);
    px(9, 8, 1, 2, skinDark);
    if (blink || pose === 'sleep') px(4, 9, 2, 1, eye);
    else { px(4, 8, 2, 3, eye); px(4, 8, 1, 1, '#fff'); }
    px(5, 11, 1, 1, blush);
  }
  // hair styles
  if (L.style === 1) {          // long
    if (dir === 'down') { px(2, 10, 2, 5, L.hair); px(12, 10, 2, 5, L.hair); }
    else if (dir === 'up') px(2, 12, 12, 3, L.hair);
    else px(9, 12, 5, 3, L.hair);
  } else if (L.style === 2) {   // spiky
    px(3, 0, 2, 1, L.hair); px(7, -1, 2, 2, L.hair); px(11, 0, 2, 1, L.hair);
  } else if (L.style === 3) {   // bun
    if (side) px(10, -1, 3, 3, L.hair); else px(6, -2, 4, 3, L.hair);
  }
  if (headset) {
    if (side) { px(9, 7, 2, 3, '#30303a'); px(4, 0, 7, 1, '#30303a'); px(3, 10, 2, 1, '#30303a'); }
    else if (dir === 'down') { px(1, 7, 1, 3, '#30303a'); px(14, 7, 1, 3, '#30303a'); px(2, 0, 12, 1, '#30303a'); px(12, 11, 2, 1, '#30303a'); }
    else { px(1, 7, 1, 3, '#30303a'); px(14, 7, 1, 3, '#30303a'); px(2, 0, 12, 1, '#30303a'); }
  }
  return cv;
}

// Wrap a frame with a 1px outline (dark, or white when highlighted).
function outlined(src, color) {
  const sil = document.createElement('canvas');
  sil.width = SW; sil.height = SH;
  const s = sil.getContext('2d');
  s.drawImage(src, 0, 0);
  s.globalCompositeOperation = 'source-in';
  s.fillStyle = color;
  s.fillRect(0, 0, SW, SH);
  const out = document.createElement('canvas');
  out.width = SW; out.height = SH;
  const o = out.getContext('2d');
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) o.drawImage(sil, dx, dy);
  o.drawImage(src, 0, 0);
  return out;
}

function sprite(look, dir, pose, frame, blink, headset, highlight) {
  const k = `${look}|${dir}|${pose}|${frame}|${blink}|${headset}|${highlight}`;
  let c = cache.get(k);
  if (!c) {
    c = outlined(paint(look, dir, pose, frame, blink, headset), highlight ? '#ffffff' : '#15141f');
    cache.set(k, c);
  }
  return c;
}

/**
 * Draw a character with its feet at map-pixel (x, y).
 * dir: 'down' | 'up' | 'left' | 'right'
 * pose: 'stand' | 'walk' | 'sit' | 'type' | 'sleep'
 */
function drawCharacter(ctx, x, y, lookIndex, dir, pose, t, opts = {}) {
  const sitting = pose === 'sit' || pose === 'type' || pose === 'sleep';
  let frame = 0;
  if (pose === 'walk') frame = Math.floor(t / 130) % 4;
  else if (pose === 'type') frame = Math.floor(t / 120) % 2;
  const blink = pose !== 'walk' && (t % 3400) < 150;
  const bob = frame === 1 || frame === 3 ? (pose === 'walk' ? -1 : 0) : 0;
  const fx = Math.round(x), fy = Math.round(y);

  // shadow on the floor
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillRect(fx - 5, fy - 2, 10, 2);
  ctx.fillRect(fx - 4, fy - 1, 8, 1);

  const img = sprite(lookIndex, dir, pose, frame, blink, !!opts.headset, !!opts.highlight);
  ctx.drawImage(img, fx - 8 - GX, fy - 25 - GY + bob + (sitting ? 2 : 0));
}

// A scaled-up standing portrait for the UI (character picker, avatar buttons, chat header).
function avatar(look, scale = 3, crop = false) {
  const img = sprite(look, 'down', 'stand', 0, false, false, false);
  const h = crop ? 20 : SH; // crop=true keeps head and shoulders only
  const cv = document.createElement('canvas');
  cv.width = SW * scale; cv.height = h * scale;
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(img, 0, 0, SW, h, 0, 0, SW * scale, h * scale);
  cv.className = 'avatar';
  return cv;
}

window.Sprites = { LOOKS, drawCharacter, shade, avatar };
})();
