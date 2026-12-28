const { PNG } = require('pngjs');
const { Vec3 } = require('vec3');

// Internal render size (upscaled 2x with nearest-neighbor for crisp Telegram output)
const RENDER_W = 320;
const RENDER_H = 180;
const SCALE = 2;
const OUT_W = RENDER_W * SCALE;
const OUT_H = RENDER_H * SCALE;
const MAX_DIST = 44;

// Minimal 5x7 uppercase/number/symbol bitmap font
const FONT = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

const DYE_COLORS = {
  white: [238, 240, 242],
  orange: [235, 130, 42],
  magenta: [195, 84, 185],
  light_blue: [98, 178, 224],
  yellow: [244, 212, 62],
  lime: [122, 200, 46],
  pink: [238, 146, 178],
  gray: [82, 88, 94],
  light_gray: [162, 166, 168],
  cyan: [42, 152, 162],
  purple: [132, 62, 178],
  blue: [54, 78, 178],
  brown: [122, 82, 50],
  green: [86, 120, 46],
  red: [182, 48, 42],
  black: [34, 36, 42],
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashColor(name) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const r = 70 + ((h >>> 0) & 0x7f);
  const g = 70 + ((h >>> 8) & 0x7f);
  const b = 70 + ((h >>> 16) & 0x7f);
  return [r, g, b];
}

function getBlockMaterial(name) {
  if (
    !name ||
    name === 'air' ||
    name === 'cave_air' ||
    name === 'void_air' ||
    name === 'light' ||
    name === 'structure_void' ||
    name === 'barrier'
  ) {
    return null;
  }

  // Translucent blocks
  if (name === 'water' || name === 'bubble_column') {
    return { rgb: [52, 118, 224], alpha: 0.42 };
  }
  if (name === 'lava') {
    return { rgb: [242, 108, 24], alpha: 0.92, emissive: true };
  }
  if (name.includes('glass')) {
    for (const [dye, rgb] of Object.entries(DYE_COLORS)) {
      if (name.startsWith(dye + '_')) return { rgb, alpha: 0.35 };
    }
    return { rgb: [212, 236, 248], alpha: 0.28 };
  }
  if (name.includes('ice')) {
    return { rgb: [152, 200, 242], alpha: name === 'packed_ice' || name === 'blue_ice' ? 0.95 : 0.62 };
  }

  // Dyed wool / concrete / terracotta / carpet / bed
  for (const [dye, rgb] of Object.entries(DYE_COLORS)) {
    if (name.startsWith(dye + '_')) {
      if (name.includes('terracotta')) {
        return { rgb: [Math.round(rgb[0] * 0.78 + 30), Math.round(rgb[1] * 0.65 + 22), Math.round(rgb[2] * 0.6 + 16)], alpha: 1 };
      }
      return { rgb, alpha: 1 };
    }
  }

  // Grass, leaves & foliage
  if (name === 'grass_block') return { rgb: [106, 166, 68], sideRgb: [134, 96, 67], bottomRgb: [134, 96, 67], alpha: 1 };
  if (name === 'mycelium') return { rgb: [120, 104, 118], sideRgb: [134, 96, 67], alpha: 1 };
  if (name === 'podzol') return { rgb: [110, 76, 46], alpha: 1 };
  if (name.includes('leaves')) {
    if (name.includes('cherry')) return { rgb: [240, 172, 204], alpha: 0.9 };
    if (name.includes('spruce')) return { rgb: [62, 104, 62], alpha: 0.9 };
    if (name.includes('birch')) return { rgb: [112, 152, 68], alpha: 0.9 };
    return { rgb: [72, 132, 48], alpha: 0.9 };
  }
  if (name.includes('grass') || name.includes('fern') || name.includes('vine') || name.includes('moss')) {
    return { rgb: [92, 152, 54], alpha: 0.75 };
  }

  // Ground & stone
  if (name === 'dirt' || name === 'coarse_dirt' || name === 'rooted_dirt' || name === 'farmland') {
    return { rgb: [134, 96, 67], alpha: 1 };
  }
  if (name === 'sand' || name === 'sandstone' || name.includes('sandstone')) return { rgb: [218, 202, 150], alpha: 1 };
  if (name === 'red_sand' || name.includes('red_sandstone')) return { rgb: [192, 102, 48], alpha: 1 };
  if (name === 'gravel') return { rgb: [136, 132, 128], alpha: 1 };
  if (name === 'clay') return { rgb: [160, 166, 178], alpha: 1 };
  if (name === 'bedrock') return { rgb: [66, 66, 70], alpha: 1 };
  if (name.includes('deepslate')) return { rgb: [78, 80, 88], alpha: 1 };
  if (name.includes('cobblestone')) return { rgb: [122, 122, 124], alpha: 1 };
  if (name.includes('stone_bricks') || name.includes('bricks')) {
    return name === 'bricks' || name.includes('brick') && !name.includes('stone') && !name.includes('nether')
      ? { rgb: [158, 92, 74], alpha: 1 }
      : { rgb: [128, 128, 130], alpha: 1 };
  }
  if (name.includes('granite')) return { rgb: [154, 106, 86], alpha: 1 };
  if (name.includes('diorite')) return { rgb: [198, 196, 196], alpha: 1 };
  if (name.includes('andesite')) return { rgb: [138, 140, 138], alpha: 1 };
  if (name === 'stone' || name.includes('smooth_stone')) return { rgb: [132, 132, 134], alpha: 1 };

  // Wood / logs / planks
  if (name.includes('spruce')) return { rgb: [110, 82, 48], alpha: 1 };
  if (name.includes('birch')) return { rgb: name.includes('log') ? [216, 214, 206] : [196, 178, 122], alpha: 1 };
  if (name.includes('dark_oak')) return { rgb: [72, 48, 28], alpha: 1 };
  if (name.includes('acacia')) return { rgb: [176, 98, 56], alpha: 1 };
  if (name.includes('jungle')) return { rgb: [162, 118, 82], alpha: 1 };
  if (name.includes('cherry')) return { rgb: [226, 176, 168], alpha: 1 };
  if (name.includes('log') || name.includes('wood')) return { rgb: [114, 88, 54], alpha: 1 };
  if (name.includes('planks') || name.includes('fence') || name.includes('door') || name.includes('chest') || name.includes('table') || name.includes('barrel')) {
    return { rgb: [166, 132, 82], alpha: 1 };
  }

  // Ores & valuable blocks
  if (name.includes('diamond')) return { rgb: [98, 224, 216], alpha: 1 };
  if (name.includes('gold')) return { rgb: [238, 204, 68], alpha: 1 };
  if (name.includes('emerald')) return { rgb: [54, 198, 92], alpha: 1 };
  if (name.includes('iron')) return { rgb: [188, 178, 168], alpha: 1 };
  if (name.includes('coal')) return { rgb: [58, 58, 62], alpha: 1 };
  if (name.includes('lapis')) return { rgb: [48, 86, 188], alpha: 1 };
  if (name.includes('redstone')) return { rgb: [198, 42, 36], alpha: 1 };
  if (name.includes('copper')) return { rgb: [188, 112, 82], alpha: 1 };

  // Lights
  if (name.includes('glowstone') || name.includes('sea_lantern') || name.includes('lantern') || name.includes('torch') || name.includes('shroomlight')) {
    return { rgb: [250, 226, 136], alpha: 1, emissive: true };
  }

  // Snow, nether, end
  if (name.includes('snow')) return { rgb: [242, 246, 250], alpha: 1 };
  if (name.includes('obsidian')) return { rgb: [36, 28, 52], alpha: 1 };
  if (name.includes('netherrack') || name.includes('nether_brick')) return { rgb: [108, 46, 46], alpha: 1 };
  if (name.includes('soul_')) return { rgb: [82, 66, 56], alpha: 1 };
  if (name.includes('end_stone')) return { rgb: [218, 218, 162], alpha: 1 };
  if (name.includes('quartz')) return { rgb: [232, 226, 218], alpha: 1 };
  if (name.includes('terracotta')) return { rgb: [152, 92, 68], alpha: 1 };
  if (name.includes('furnace') || name.includes('smoker') || name.includes('anvil') || name.includes('hopper')) {
    return { rgb: [108, 110, 114], alpha: 1 };
  }
  if (name.includes('bookshelf')) return { rgb: [148, 112, 68], alpha: 1 };

  return { rgb: hashColor(name), alpha: 1 };
}

function getSkyColors(timeOfDay) {
  const t = ((timeOfDay || 6000) % 24000 + 24000) % 24000;
  // Day: 1000..12000, Sunset: 12000..13500, Night: 13500..22500, Sunrise: 22500..24000/1000
  if (t >= 1000 && t < 11800) {
    return { top: [92, 146, 232], horizon: [188, 220, 252], label: 'DAY', sunDir: [(t - 6000) / 6000, 0.72, -0.45] };
  }
  if (t >= 11800 && t < 13800) {
    return { top: [58, 72, 128], horizon: [232, 142, 82], label: 'SUNSET', sunDir: [0.85, 0.18, -0.3] };
  }
  if (t >= 22200 || t < 1000) {
    return { top: [72, 96, 158], horizon: [238, 168, 112], label: 'SUNRISE', sunDir: [-0.85, 0.18, -0.3] };
  }
  return { top: [12, 18, 42], horizon: [34, 42, 76], label: 'NIGHT', sunDir: [0.25, 0.65, -0.6] };
}

function getFacingLabel(yaw) {
  // Mineflayer yaw: 0 = -Z (North), PI/2 = -X (West), PI = +Z (South), -PI/2 = +X (East)
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  if (Math.abs(fx) > Math.abs(fz)) {
    return fx > 0 ? 'E' : 'W';
  }
  return fz > 0 ? 'S' : 'N';
}

function drawChar(buf, w, h, x, y, ch, r, g, b) {
  const glyph = FONT[ch] || FONT[' '];
  for (let row = 0; row < 7; row++) {
    const py = y + row;
    if (py < 0 || py >= h) continue;
    const line = glyph[row];
    for (let col = 0; col < 5; col++) {
      if (line[col] !== '1') continue;
      const px = x + col;
      if (px < 0 || px >= w) continue;
      const idx = (py * w + px) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
}

function drawText(buf, w, h, x, y, text, r = 255, g = 255, b = 255, shadow = true) {
  const str = String(text || '').toUpperCase();
  let cx = x;
  for (let i = 0; i < str.length; i++) {
    if (shadow) {
      drawChar(buf, w, h, cx + 1, y + 1, str[i], 15, 18, 24);
    }
    drawChar(buf, w, h, cx, y, str[i], r, g, b);
    cx += 6;
  }
}

function fillRectAlpha(buf, w, h, x, y, rw, rh, r, g, b, a) {
  const x0 = clamp(Math.floor(x), 0, w);
  const y0 = clamp(Math.floor(y), 0, h);
  const x1 = clamp(Math.floor(x + rw), 0, w);
  const y1 = clamp(Math.floor(y + rh), 0, h);
  const inv = 1 - a;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * w + px) * 4;
      buf[idx] = Math.round(buf[idx] * inv + r * a);
      buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * a);
      buf[idx + 2] = Math.round(buf[idx + 2] * inv + b * a);
      buf[idx + 3] = 255;
    }
  }
}

function renderBotScreenshot(bot, meta = {}) {
  if (!bot || !bot.entity || !bot.entity.position) {
    throw new Error('Bot entity is not ready yet.');
  }

  const pos = bot.entity.position;
  const eyeHeight = bot.entity.height ? Math.min(bot.entity.height * 0.9, 1.62) : 1.62;
  const camX = pos.x;
  const camY = pos.y + eyeHeight;
  const camZ = pos.z;
  const yaw = bot.entity.yaw || 0;
  const pitch = bot.entity.pitch || 0;

  // Camera basis vectors matching Minecraft / Mineflayer yaw & pitch
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);

  const fx = -sinY * cosP;
  const fy = sinP;
  const fz = -cosY * cosP;

  // Right = normalize(forward x (0,1,0)) = (cosY, 0, -sinY)
  const rx = cosY;
  const ry = 0;
  const rz = -sinY;

  // Up = right x forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const sky = getSkyColors(bot.time ? bot.time.timeOfDay : 6000);
  const sunLen = Math.hypot(sky.sunDir[0], sky.sunDir[1], sky.sunDir[2]) || 1;
  const sdx = sky.sunDir[0] / sunLen;
  const sdy = sky.sunDir[1] / sunLen;
  const sdz = sky.sunDir[2] / sunLen;

  const aspect = RENDER_W / RENDER_H;
  const fovScale = Math.tan((70 * Math.PI) / 360); // 70 deg vertical FOV

  const renderBuf = new Uint8Array(RENDER_W * RENDER_H * 4);
  const depthBuf = new Float32Array(RENDER_W * RENDER_H);
  const blockCache = new Map();
  const reusableVec = new Vec3(0, 0, 0);

  function getCachedMaterial(bx, by, bz) {
    if (by < -64 || by > 320) return null;
    const key = `${bx},${by},${bz}`;
    let cached = blockCache.get(key);
    if (cached !== undefined) return cached;
    reusableVec.set(bx, by, bz);
    const block = bot.blockAt(reusableVec, false);
    cached = block ? getBlockMaterial(block.name) : null;
    blockCache.set(key, cached);
    return cached;
  }

  for (let py = 0; py < RENDER_H; py++) {
    const ndcY = 1 - ((py + 0.5) / RENDER_H) * 2;
    const screenY = ndcY * fovScale;

    for (let px = 0; px < RENDER_W; px++) {
      const ndcX = ((px + 0.5) / RENDER_W) * 2 - 1;
      const screenX = ndcX * fovScale * aspect;

      let dx = fx + rx * screenX + ux * screenY;
      let dy = fy + ry * screenX + uy * screenY;
      let dz = fz + rz * screenX + uz * screenY;
      const invLen = 1 / (Math.hypot(dx, dy, dz) || 1);
      dx *= invLen;
      dy *= invLen;
      dz *= invLen;

      // Sky gradient fallback
      const skyMix = clamp(dy * 0.85 + 0.15, 0, 1);
      let skyR = sky.horizon[0] + (sky.top[0] - sky.horizon[0]) * skyMix;
      let skyG = sky.horizon[1] + (sky.top[1] - sky.horizon[1]) * skyMix;
      let skyB = sky.horizon[2] + (sky.top[2] - sky.horizon[2]) * skyMix;

      const sunDot = dx * sdx + dy * sdy + dz * sdz;
      if (sunDot > 0.992) {
        skyR = sky.label === 'NIGHT' ? 226 : 255;
        skyG = sky.label === 'NIGHT' ? 232 : 244;
        skyB = sky.label === 'NIGHT' ? 248 : 196;
      }

      // Amanatides & Woo 3D DDA traversal
      let bx = Math.floor(camX);
      let by = Math.floor(camY);
      let bz = Math.floor(camZ);

      const stepX = dx > 0 ? 1 : -1;
      const stepY = dy > 0 ? 1 : -1;
      const stepZ = dz > 0 ? 1 : -1;

      const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : 1e9;
      const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : 1e9;
      const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : 1e9;

      let tMaxX = dx !== 0 ? (dx > 0 ? bx + 1 - camX : camX - bx) * tDeltaX : 1e9;
      let tMaxY = dy !== 0 ? (dy > 0 ? by + 1 - camY : camY - by) * tDeltaY : 1e9;
      let tMaxZ = dz !== 0 ? (dz > 0 ? bz + 1 - camZ : camZ - bz) * tDeltaZ : 1e9;

      let r = skyR;
      let g = skyG;
      let b = skyB;
      let accAlpha = 0;
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let hitDist = MAX_DIST;
      let face = 0; // 0=none, 1=top(+Y), 2=bottom(-Y), 3=X-side, 4=Z-side
      let hit = false;

      for (let i = 0; i < 84; i++) {
        let dist;
        if (tMaxX < tMaxY) {
          if (tMaxX < tMaxZ) {
            bx += stepX;
            dist = tMaxX;
            tMaxX += tDeltaX;
            face = 3;
          } else {
            bz += stepZ;
            dist = tMaxZ;
            tMaxZ += tDeltaZ;
            face = 4;
          }
        } else {
          if (tMaxY < tMaxZ) {
            by += stepY;
            dist = tMaxY;
            tMaxY += tDeltaY;
            face = stepY < 0 ? 1 : 2;
          } else {
            bz += stepZ;
            dist = tMaxZ;
            tMaxZ += tDeltaZ;
            face = 4;
          }
        }

        if (dist > MAX_DIST) break;

        const mat = getCachedMaterial(bx, by, bz);
        if (!mat) continue;

        let baseRgb = mat.rgb;
        if (face === 2 && mat.bottomRgb) baseRgb = mat.bottomRgb;
        else if ((face === 3 || face === 4) && mat.sideRgb) baseRgb = mat.sideRgb;

        let shade = 1.0;
        if (!mat.emissive) {
          if (face === 1) shade = 1.0;
          else if (face === 3) shade = 0.84;
          else if (face === 4) shade = 0.72;
          else if (face === 2) shade = 0.56;
          if (sky.label === 'NIGHT') shade *= 0.48;
          else if (sky.label === 'SUNSET' || sky.label === 'SUNRISE') shade *= 0.86;
        }

        // Subtle voxel edge highlight/line for crisp block readability
        const hx = camX + dx * dist - bx;
        const hy = camY + dy * dist - by;
        const hz = camZ + dz * dist - bz;
        const edge =
          face === 1 || face === 2
            ? hx < 0.045 || hx > 0.955 || hz < 0.045 || hz > 0.955
            : face === 3
              ? hy < 0.045 || hy > 0.955 || hz < 0.045 || hz > 0.955
              : hx < 0.045 || hx > 0.955 || hy < 0.045 || hy > 0.955;
        if (edge && mat.alpha >= 0.95) {
          shade *= 0.82;
        }

        const fog = clamp((dist - 18) / (MAX_DIST - 18), 0, 1);
        const fogSq = fog * fog;
        const sr = baseRgb[0] * shade * (1 - fogSq) + sky.horizon[0] * fogSq;
        const sg = baseRgb[1] * shade * (1 - fogSq) + sky.horizon[1] * fogSq;
        const sb = baseRgb[2] * shade * (1 - fogSq) + sky.horizon[2] * fogSq;

        if (mat.alpha >= 0.99) {
          if (accAlpha > 0) {
            r = accR + sr * (1 - accAlpha);
            g = accG + sg * (1 - accAlpha);
            b = accB + sb * (1 - accAlpha);
          } else {
            r = sr;
            g = sg;
            b = sb;
          }
          hitDist = dist;
          hit = true;
          break;
        } else {
          const remain = 1 - accAlpha;
          const contrib = remain * mat.alpha;
          accR += sr * contrib;
          accG += sg * contrib;
          accB += sb * contrib;
          accAlpha += contrib;
          if (!hit) hitDist = dist;
          if (accAlpha > 0.96) {
            r = accR;
            g = accG;
            b = accB;
            hit = true;
            break;
          }
        }
      }

      if (!hit && accAlpha > 0) {
        r = accR + skyR * (1 - accAlpha);
        g = accG + skyG * (1 - accAlpha);
        b = accB + skyB * (1 - accAlpha);
      }

      const idx = (py * RENDER_W + px) * 4;
      renderBuf[idx] = clamp(Math.round(r), 0, 255);
      renderBuf[idx + 1] = clamp(Math.round(g), 0, 255);
      renderBuf[idx + 2] = clamp(Math.round(b), 0, 255);
      renderBuf[idx + 3] = 255;
      depthBuf[py * RENDER_W + px] = hitDist;
    }
  }

  // Project nearby entities (players, mobs, items) with depth test
  const entities = bot.entities ? Object.values(bot.entities) : [];
  for (const ent of entities) {
    if (!ent || ent === bot.entity || !ent.position) continue;
    const isPlayer = ent.type === 'player';
    const entHeight = ent.height || (isPlayer ? 1.8 : 1.0);
    const entWidth = ent.width || 0.6;
    const vx = ent.position.x - camX;
    const vy = ent.position.y + entHeight * 0.5 - camY;
    const vz = ent.position.z - camZ;
    const depth = vx * fx + vy * fy + vz * fz;
    if (depth < 0.4 || depth > MAX_DIST) continue;

    const projX = vx * rx + vy * ry + vz * rz;
    const projY = vx * ux + vy * uy + vz * uz;

    const sx = ((projX / (depth * fovScale * aspect)) * 0.5 + 0.5) * RENDER_W;
    const sy = (0.5 - (projY / (depth * fovScale)) * 0.5) * RENDER_H;

    const boxH = clamp((entHeight / (depth * fovScale * 2)) * RENDER_H, 4, RENDER_H * 0.9);
    const boxW = clamp((entWidth / (depth * fovScale * 2 * aspect)) * RENDER_W, 3, RENDER_W * 0.45);

    const x0 = Math.floor(sx - boxW / 2);
    const y0 = Math.floor(sy - boxH / 2);
    const x1 = Math.floor(sx + boxW / 2);
    const y1 = Math.floor(sy + boxH / 2);

    const color =
      ent.type === 'player'
        ? [86, 224, 248]
        : ent.type === 'hostile'
          ? [235, 76, 76]
          : ent.type === 'object'
            ? [248, 222, 86]
            : [112, 232, 118];

    for (let py = clamp(y0, 0, RENDER_H - 1); py <= clamp(y1, 0, RENDER_H - 1); py++) {
      for (let px = clamp(x0, 0, RENDER_W - 1); px <= clamp(x1, 0, RENDER_W - 1); px++) {
        const dIdx = py * RENDER_W + px;
        if (depth >= depthBuf[dIdx]) continue;
        const pIdx = dIdx * 4;
        const isBorder = py === y0 || py === y1 || px === x0 || px === x1;
        if (isBorder) {
          renderBuf[pIdx] = 20;
          renderBuf[pIdx + 1] = 24;
          renderBuf[pIdx + 2] = 32;
        } else {
          renderBuf[pIdx] = color[0];
          renderBuf[pIdx + 1] = color[1];
          renderBuf[pIdx + 2] = color[2];
        }
        renderBuf[pIdx + 3] = 255;
        depthBuf[dIdx] = depth;
      }
    }
  }

  // Upscale 2x nearest-neighbor into final PNG buffer
  const png = new PNG({ width: OUT_W, height: OUT_H });
  for (let y = 0; y < RENDER_H; y++) {
    for (let x = 0; x < RENDER_W; x++) {
      const sIdx = (y * RENDER_W + x) * 4;
      const r = renderBuf[sIdx];
      const g = renderBuf[sIdx + 1];
      const b = renderBuf[sIdx + 2];
      for (let dy = 0; dy < SCALE; dy++) {
        for (let dx = 0; dx < SCALE; dx++) {
          const dIdx = ((y * SCALE + dy) * OUT_W + (x * SCALE + dx)) * 4;
          png.data[dIdx] = r;
          png.data[dIdx + 1] = g;
          png.data[dIdx + 2] = b;
          png.data[dIdx + 3] = 255;
        }
      }
    }
  }

  // Crosshair in center
  const cx = Math.floor(OUT_W / 2);
  const cy = Math.floor(OUT_H / 2);
  fillRectAlpha(png.data, OUT_W, OUT_H, cx - 7, cy - 1, 15, 3, 255, 255, 255, 0.8);
  fillRectAlpha(png.data, OUT_W, OUT_H, cx - 1, cy - 7, 3, 15, 255, 255, 255, 0.8);

  // Top HUD bar
  const facing = getFacingLabel(yaw);
  const coordText = `XYZ ${Math.round(pos.x)} ${Math.round(pos.y)} ${Math.round(pos.z)} | ${facing} | ${sky.label}`;
  const headerText = `${meta.username || bot.username || 'BOT'} | ${meta.server || ''}`.trim();

  fillRectAlpha(png.data, OUT_W, OUT_H, 8, 8, OUT_W - 16, 28, 12, 16, 24, 0.58);
  drawText(png.data, OUT_W, OUT_H, 16, 13, headerText, 240, 246, 255, true);
  drawText(png.data, OUT_W, OUT_H, 16, 24, coordText, 175, 214, 255, true);

  // Bottom-left Health / Food bars
  const hp = typeof bot.health === 'number' ? clamp(Math.round(bot.health), 0, 20) : null;
  const food = typeof bot.food === 'number' ? clamp(Math.round(bot.food), 0, 20) : null;
  if (hp !== null || food !== null) {
    fillRectAlpha(png.data, OUT_W, OUT_H, 8, OUT_H - 34, 172, 26, 12, 16, 24, 0.58);
    if (hp !== null) {
      drawText(png.data, OUT_W, OUT_H, 14, OUT_H - 29, `HP ${hp}`, 255, 118, 118, true);
      fillRectAlpha(png.data, OUT_W, OUT_H, 56, OUT_H - 28, 110, 6, 40, 24, 24, 0.9);
      fillRectAlpha(png.data, OUT_W, OUT_H, 56, OUT_H - 28, (hp / 20) * 110, 6, 232, 72, 72, 1);
    }
    if (food !== null) {
      drawText(png.data, OUT_W, OUT_H, 14, OUT_H - 19, `FD ${food}`, 255, 198, 118, true);
      fillRectAlpha(png.data, OUT_W, OUT_H, 56, OUT_H - 18, 110, 6, 42, 34, 22, 0.9);
      fillRectAlpha(png.data, OUT_W, OUT_H, 56, OUT_H - 18, (food / 20) * 110, 6, 232, 152, 52, 1);
    }
  }

  return PNG.sync.write(png);
}

module.exports = { renderBotScreenshot };
