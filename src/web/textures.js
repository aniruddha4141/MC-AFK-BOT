// Procedural 16x16 Minecraft-style pixel-art texture generator (zero external assets)

const DYE_RGB = {
  white: [236, 238, 240],
  orange: [235, 128, 38],
  magenta: [194, 78, 182],
  light_blue: [86, 174, 224],
  yellow: [244, 210, 52],
  lime: [118, 198, 42],
  pink: [238, 142, 174],
  gray: [74, 80, 86],
  light_gray: [158, 162, 164],
  cyan: [34, 150, 162],
  purple: [128, 56, 178],
  blue: [48, 72, 178],
  brown: [120, 78, 46],
  green: [82, 118, 42],
  red: [178, 44, 38],
  black: [30, 32, 38],
};

const WOOD_RGB = {
  oak: { plank: [164, 130, 78], bark: [106, 82, 48], heart: [156, 122, 72] },
  spruce: { plank: [114, 84, 48], bark: [64, 44, 26], heart: [104, 74, 40] },
  birch: { plank: [196, 178, 122], bark: [218, 216, 210], heart: [188, 170, 116] },
  jungle: { plank: [164, 116, 82], bark: [92, 72, 42], heart: [154, 108, 72] },
  acacia: { plank: [172, 92, 50], bark: [104, 96, 86], heart: [164, 86, 46] },
  dark_oak: { plank: [68, 44, 24], bark: [52, 34, 18], heart: [64, 40, 22] },
  mangrove: { plank: [124, 58, 52], bark: [86, 66, 52], heart: [114, 52, 46] },
  cherry: { plank: [228, 174, 168], bark: [74, 48, 54], heart: [220, 164, 158] },
  crimson: { plank: [122, 56, 82], bark: [96, 40, 62], heart: [112, 48, 72] },
  warped: { plank: [48, 120, 118], bark: [38, 96, 98], heart: [44, 112, 110] },
  bamboo: { plank: [196, 176, 84], bark: [110, 146, 52], heart: [188, 166, 78] },
};

function makeRng(seedStr) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 10000) / 10000;
  };
}

function clamp(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function px(ctx, x, y, r, g, b, a = 1) {
  ctx.fillStyle = a >= 0.999 ? `rgb(${clamp(r)},${clamp(g)},${clamp(b)})` : `rgba(${clamp(r)},${clamp(g)},${clamp(b)},${a})`;
  ctx.fillRect(x, y, 1, 1);
}

function fillNoise(ctx, base, spread, rng) {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = (rng() - 0.5) * spread;
      px(ctx, x, y, base[0] + d, base[1] + d, base[2] + d);
    }
  }
}

function getWoodSet(name) {
  for (const [key, val] of Object.entries(WOOD_RGB)) {
    if (name.includes(key)) return val;
  }
  return WOOD_RGB.oak;
}

function hashColor(name) {
  const rng = makeRng(name);
  return [90 + Math.floor(rng() * 110), 90 + Math.floor(rng() * 110), 90 + Math.floor(rng() * 110)];
}

function drawPlanks(ctx, base, rng) {
  for (let y = 0; y < 16; y++) {
    const seam = y % 4 === 0;
    const rowShift = Math.floor(y / 4) % 2 === 0 ? 0 : 8;
    for (let x = 0; x < 16; x++) {
      const vSeam = (x + rowShift) % 12 === 0 && !seam;
      const d = (rng() - 0.5) * 18 + (seam ? -28 : 0) + (vSeam ? -20 : 0) + (y % 4 === 1 ? 6 : 0);
      px(ctx, x, y, base[0] + d, base[1] + d * 0.92, base[2] + d * 0.85);
    }
  }
}

function drawLogSide(ctx, bark, isBirch, rng) {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (isBirch) {
        const stripe = rng() < 0.08 && x > 0 && x < 15;
        const d = (rng() - 0.5) * 16;
        if (stripe) {
          px(ctx, x, y, 58, 56, 54);
          if (x + 1 < 16) px(ctx, x + 1, y, 76, 74, 70);
        } else {
          px(ctx, x, y, bark[0] + d, bark[1] + d, bark[2] + d);
        }
      } else {
        const groove = (x % 3 === 0 ? -14 : 5) + (rng() - 0.5) * 16;
        px(ctx, x, y, bark[0] + groove, bark[1] + groove * 0.9, bark[2] + groove * 0.85);
      }
    }
  }
}

function drawLogTop(ctx, bark, heart, rng) {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const edge = x === 0 || y === 0 || x === 15 || y === 15;
      if (edge) {
        const d = (rng() - 0.5) * 16;
        px(ctx, x, y, bark[0] + d, bark[1] + d, bark[2] + d);
      } else {
        const ring = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
        const shade = (Math.floor(ring) % 2 === 0 ? -10 : 8) + (rng() - 0.5) * 12;
        px(ctx, x, y, heart[0] + shade, heart[1] + shade * 0.95, heart[2] + shade * 0.85);
      }
    }
  }
}

function drawBricks(ctx, brick, mortar, rng) {
  for (let y = 0; y < 16; y++) {
    const row = Math.floor(y / 4);
    const offset = row % 2 === 0 ? 0 : 4;
    const hLine = y % 4 === 3;
    for (let x = 0; x < 16; x++) {
      const vLine = (x + offset) % 8 === 7;
      if (hLine || vLine) {
        const d = (rng() - 0.5) * 12;
        px(ctx, x, y, mortar[0] + d, mortar[1] + d, mortar[2] + d);
      } else {
        const d = (rng() - 0.5) * 18 + (y % 4 === 0 ? 6 : 0);
        px(ctx, x, y, brick[0] + d, brick[1] + d, brick[2] + d);
      }
    }
  }
}

function drawCobble(ctx, base, rng) {
  fillNoise(ctx, base, 28, rng);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if ((x + y * 2) % 5 === 0 || (x * 3 + y) % 7 === 0) {
        const shade = rng() < 0.5 ? -34 : -22;
        px(ctx, x, y, base[0] + shade, base[1] + shade, base[2] + shade);
      }
      if (rng() < 0.14) {
        px(ctx, x, y, base[0] + 22, base[1] + 22, base[2] + 22);
      }
    }
  }
}

function drawOre(ctx, base, fleck, rng) {
  fillNoise(ctx, base, 20, rng);
  const spots = [
    [3, 3], [4, 3], [3, 4],
    [10, 4], [11, 4], [11, 5],
    [6, 8], [7, 8], [7, 9],
    [3, 11], [4, 12],
    [12, 11], [11, 12], [12, 12],
  ];
  for (const [sx, sy] of spots) {
    const d = (rng() - 0.5) * 18;
    px(ctx, sx, sy, fleck[0] + d, fleck[1] + d, fleck[2] + d);
  }
}

function drawGlass(ctx, tint, alpha = 0.34) {
  ctx.clearRect(0, 0, 16, 16);
  ctx.fillStyle = `rgba(${tint[0]},${tint[1]},${tint[2]},${alpha})`;
  ctx.fillRect(1, 1, 14, 14);
  for (let i = 0; i < 16; i++) {
    px(ctx, i, 0, tint[0] + 20, tint[1] + 20, tint[2] + 20, 0.92);
    px(ctx, i, 15, tint[0] - 10, tint[1] - 10, tint[2] - 10, 0.92);
    px(ctx, 0, i, tint[0] + 20, tint[1] + 20, tint[2] + 20, 0.92);
    px(ctx, 15, i, tint[0] - 10, tint[1] - 10, tint[2] - 10, 0.92);
  }
  // Classic Minecraft diagonal shine flecks
  px(ctx, 3, 2, 255, 255, 255, 0.85);
  px(ctx, 4, 2, 255, 255, 255, 0.85);
  px(ctx, 2, 3, 255, 255, 255, 0.85);
  px(ctx, 11, 12, 255, 255, 255, 0.65);
  px(ctx, 12, 11, 255, 255, 255, 0.65);
}

function drawLeaves(ctx, base, rng) {
  ctx.clearRect(0, 0, 16, 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (rng() < 0.22) continue;
      const d = (rng() - 0.5) * 34;
      px(ctx, x, y, base[0] + d, base[1] + d * 1.05, base[2] + d * 0.85, 1);
    }
  }
}

function drawFaceCanvas(blockName, face = 'side') {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d');
  const rng = makeRng(`${blockName}:${face}`);
  const name = String(blockName || '').replace(/^minecraft:/, '').toLowerCase();

  // Grass block
  if (name === 'grass_block') {
    if (face === 'top') {
      fillNoise(ctx, [104, 168, 62], 28, rng);
    } else if (face === 'bottom') {
      fillNoise(ctx, [134, 96, 67], 26, rng);
    } else {
      fillNoise(ctx, [134, 96, 67], 26, rng);
      for (let x = 0; x < 16; x++) {
        const overhang = 2 + Math.floor(rng() * 3);
        for (let y = 0; y < overhang; y++) {
          const d = (rng() - 0.5) * 24;
          px(ctx, x, y, 102 + d, 166 + d, 60 + d);
        }
      }
    }
    return { canvas, transparent: false };
  }

  // Water & lava
  if (name === 'water' || name === 'bubble_column') {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const wave = Math.sin((x + y) * 0.6) * 14 + (rng() - 0.5) * 10;
        px(ctx, x, y, 52 + wave, 118 + wave, 224 + wave, 0.58);
      }
    }
    return { canvas, transparent: true, opacity: 0.72 };
  }
  if (name === 'lava') {
    fillNoise(ctx, [232, 92, 18], 40, rng);
    for (let i = 0; i < 20; i++) {
      px(ctx, Math.floor(rng() * 16), Math.floor(rng() * 16), 255, 198, 52, 1);
    }
    return { canvas, transparent: false, emissive: 0xaa3800 };
  }

  // Glass & ice
  if (name.includes('glass')) {
    let tint = [212, 236, 248];
    for (const [dye, rgb] of Object.entries(DYE_RGB)) {
      if (name.startsWith(dye + '_')) { tint = rgb; break; }
    }
    drawGlass(ctx, tint, name.startsWith('glass') ? 0.25 : 0.48);
    return { canvas, transparent: true };
  }
  if (name.includes('ice')) {
    drawGlass(ctx, [152, 200, 245], name === 'packed_ice' || name === 'blue_ice' ? 0.92 : 0.58);
    return { canvas, transparent: name === 'ice' };
  }

  // Leaves
  if (name.includes('leaves')) {
    const base = name.includes('cherry')
      ? [238, 168, 198]
      : name.includes('spruce')
        ? [56, 98, 56]
        : name.includes('birch')
          ? [114, 154, 68]
          : [72, 134, 46];
    drawLeaves(ctx, base, rng);
    return { canvas, transparent: true, alphaTest: 0.5 };
  }

  // Logs & wood
  if (name.includes('_log') || name.includes('_stem') || name.includes('_hyphae')) {
    const w = getWoodSet(name);
    if (face === 'top' || face === 'bottom') drawLogTop(ctx, w.bark, w.heart, rng);
    else drawLogSide(ctx, w.bark, name.includes('birch'), rng);
    return { canvas, transparent: false };
  }

  // Planks / stairs / slabs / fences / doors / trapdoors
  if (
    name.includes('planks') ||
    name.includes('fence') ||
    name.includes('trapdoor') ||
    name.includes('door') ||
    ((name.includes('stairs') || name.includes('slab')) && Object.keys(WOOD_RGB).some((w) => name.includes(w)))
  ) {
    const w = getWoodSet(name);
    drawPlanks(ctx, w.plank, rng);
    if (name.includes('trapdoor') || name.includes('door')) {
      for (let i = 0; i < 16; i++) {
        px(ctx, i, 0, w.bark[0], w.bark[1], w.bark[2]);
        px(ctx, i, 15, w.bark[0], w.bark[1], w.bark[2]);
        px(ctx, 0, i, w.bark[0], w.bark[1], w.bark[2]);
        px(ctx, 15, i, w.bark[0], w.bark[1], w.bark[2]);
      }
    }
    return { canvas, transparent: false };
  }

  // Chests & barrels
  if (name.includes('chest') || name === 'barrel') {
    const wood = [152, 108, 48];
    fillNoise(ctx, wood, 18, rng);
    for (let i = 0; i < 16; i++) {
      px(ctx, i, 0, 58, 42, 24);
      px(ctx, i, 15, 58, 42, 24);
      px(ctx, 0, i, 58, 42, 24);
      px(ctx, 15, i, 58, 42, 24);
    }
    if (face === 'front') {
      for (let x = 0; x < 16; x++) px(ctx, x, 5, 52, 38, 22);
      px(ctx, 7, 4, 212, 214, 218);
      px(ctx, 8, 4, 212, 214, 218);
      px(ctx, 7, 5, 178, 182, 188);
      px(ctx, 8, 5, 178, 182, 188);
      px(ctx, 7, 6, 138, 142, 148);
      px(ctx, 8, 6, 138, 142, 148);
    }
    return { canvas, transparent: false };
  }

  // Crafting table
  if (name === 'crafting_table') {
    if (face === 'top') {
      drawPlanks(ctx, [172, 128, 72], rng);
      for (let i = 2; i <= 13; i++) {
        px(ctx, i, 2, 74, 48, 26);
        px(ctx, i, 6, 74, 48, 26);
        px(ctx, i, 10, 74, 48, 26);
        px(ctx, i, 13, 74, 48, 26);
        px(ctx, 2, i, 74, 48, 26);
        px(ctx, 6, i, 74, 48, 26);
        px(ctx, 10, i, 74, 48, 26);
        px(ctx, 13, i, 74, 48, 26);
      }
    } else if (face === 'bottom') {
      drawPlanks(ctx, [164, 130, 78], rng);
    } else {
      drawPlanks(ctx, [146, 104, 62], rng);
      for (let y = 5; y < 12; y++) {
        for (let x = 3; x < 7; x++) px(ctx, x, y, 88, 90, 96);
        for (let x = 9; x < 13; x++) px(ctx, x, y, 168, 168, 172);
      }
    }
    return { canvas, transparent: false };
  }

  // Furnace / Smoker / Blast furnace / Observer
  if (name === 'furnace' || name === 'smoker' || name === 'blast_furnace' || name === 'observer') {
    fillNoise(ctx, [122, 124, 126], 24, rng);
    for (let i = 0; i < 16; i++) {
      px(ctx, i, 0, 72, 72, 76);
      px(ctx, i, 15, 72, 72, 76);
      px(ctx, 0, i, 72, 72, 76);
      px(ctx, 15, i, 72, 72, 76);
    }
    if (face === 'front') {
      if (name === 'observer') {
        for (let x = 3; x <= 12; x++) for (let y = 4; y <= 6; y++) px(ctx, x, y, 42, 42, 46);
        px(ctx, 5, 5, 224, 54, 42);
        px(ctx, 10, 5, 224, 54, 42);
        for (let x = 5; x <= 10; x++) for (let y = 9; y <= 11; y++) px(ctx, x, y, 64, 64, 68);
      } else {
        for (let x = 3; x <= 12; x++) for (let y = 3; y <= 7; y++) px(ctx, x, y, 36, 36, 40);
        for (let x = 3; x <= 12; x++) for (let y = 10; y <= 13; y++) px(ctx, x, y, 44, 44, 48);
      }
    }
    return { canvas, transparent: false };
  }

  // Bookshelf
  if (name === 'bookshelf') {
    if (face === 'top' || face === 'bottom') {
      drawPlanks(ctx, [164, 130, 78], rng);
    } else {
      drawPlanks(ctx, [154, 118, 72], rng);
      const bookCols = [[162, 44, 42], [44, 88, 162], [52, 138, 62], [188, 152, 52], [124, 64, 148]];
      for (const shelfY of [1, 9]) {
        for (let x = 0; x < 16; x++) {
          const bc = bookCols[(x + shelfY) % bookCols.length];
          const h = 5 + ((x * 7) % 2);
          for (let y = shelfY + (6 - h); y < shelfY + 6; y++) {
            px(ctx, x, y, bc[0] + (x % 2) * 14, bc[1], bc[2]);
          }
        }
      }
    }
    return { canvas, transparent: false };
  }

  // Bricks & stone bricks
  if (name.includes('stone_bricks') || name.includes('deepslate_bricks')) {
    const base = name.includes('deepslate') ? [76, 78, 86] : [126, 126, 130];
    drawBricks(ctx, base, [88, 88, 92], rng);
    return { canvas, transparent: false };
  }
  if (name.includes('nether_bricks')) {
    drawBricks(ctx, [58, 28, 34], [38, 18, 22], rng);
    return { canvas, transparent: false };
  }
  if (name === 'bricks' || name.startsWith('brick_')) {
    drawBricks(ctx, [158, 90, 70], [186, 178, 168], rng);
    return { canvas, transparent: false };
  }

  // Cobblestone / stone / deepslate / ores
  if (name.includes('cobblestone')) {
    drawCobble(ctx, [124, 124, 126], rng);
    return { canvas, transparent: false };
  }
  if (name.includes('_ore')) {
    const base = name.includes('deepslate') ? [76, 78, 86] : [128, 128, 130];
    const fleck = name.includes('diamond')
      ? [72, 226, 220]
      : name.includes('emerald')
        ? [38, 212, 92]
        : name.includes('gold')
          ? [244, 206, 52]
          : name.includes('iron')
            ? [214, 182, 148]
            : name.includes('coal')
              ? [34, 34, 38]
              : name.includes('lapis')
                ? [36, 86, 204]
                : name.includes('redstone')
                  ? [218, 36, 30]
                  : [198, 112, 72];
    drawOre(ctx, base, fleck, rng);
    return { canvas, transparent: false };
  }

  // Lights
  if (name.includes('glowstone') || name.includes('shroomlight') || name.includes('lantern') || name.includes('torch')) {
    fillNoise(ctx, name.includes('sea_lantern') ? [178, 218, 216] : [248, 214, 108], 38, rng);
    return { canvas, transparent: false, emissive: name.includes('sea_lantern') ? 0x558888 : 0xaa8228 };
  }

  // Dyed wool / concrete / terracotta / carpet / bed
  for (const [dye, rgb] of Object.entries(DYE_RGB)) {
    if (name.startsWith(dye + '_')) {
      const spread = name.includes('wool') ? 26 : name.includes('concrete') ? 8 : 16;
      const base = name.includes('terracotta')
        ? [rgb[0] * 0.72 + 44, rgb[1] * 0.62 + 32, rgb[2] * 0.56 + 24]
        : rgb;
      fillNoise(ctx, base, spread, rng);
      return { canvas, transparent: false };
    }
  }

  // Ground basics
  if (name === 'dirt' || name === 'coarse_dirt' || name === 'rooted_dirt' || name === 'farmland') {
    fillNoise(ctx, [134, 96, 67], 28, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('sand')) {
    fillNoise(ctx, name.includes('red_') ? [190, 98, 44] : [220, 204, 152], 20, rng);
    return { canvas, transparent: false };
  }
  if (name === 'gravel') {
    fillNoise(ctx, [136, 132, 128], 34, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('snow')) {
    fillNoise(ctx, [242, 246, 250], 10, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('deepslate')) {
    fillNoise(ctx, [76, 78, 86], 20, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('granite')) {
    fillNoise(ctx, [156, 108, 86], 26, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('diorite')) {
    fillNoise(ctx, [196, 196, 198], 26, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('andesite')) {
    fillNoise(ctx, [138, 140, 138], 24, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('stone') || name.includes('bedrock')) {
    fillNoise(ctx, name === 'bedrock' ? [68, 68, 72] : [132, 132, 136], name === 'bedrock' ? 42 : 20, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('quartz')) {
    fillNoise(ctx, [234, 228, 218], 12, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('obsidian')) {
    fillNoise(ctx, [34, 24, 52], 22, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('netherrack')) {
    fillNoise(ctx, [112, 46, 46], 30, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('end_stone')) {
    fillNoise(ctx, [220, 218, 160], 24, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('diamond_block')) {
    fillNoise(ctx, [94, 226, 216], 18, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('gold_block')) {
    fillNoise(ctx, [242, 204, 56], 20, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('iron_block')) {
    fillNoise(ctx, [220, 220, 222], 12, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('emerald_block')) {
    fillNoise(ctx, [48, 204, 92], 18, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('copper')) {
    fillNoise(ctx, [190, 110, 78], 22, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('terracotta')) {
    fillNoise(ctx, [152, 92, 68], 18, rng);
    return { canvas, transparent: false };
  }
  if (name.includes('redstone')) {
    fillNoise(ctx, [188, 34, 28], 20, rng);
    return { canvas, transparent: false };
  }

  fillNoise(ctx, hashColor(name), 22, rng);
  return { canvas, transparent: false };
}

export const blockTextureCache = new Map();

export function getBlockTextureSet(blockName) {
  const key = String(blockName || '').replace(/^minecraft:/, '').toLowerCase();
  if (blockTextureCache.has(key)) return blockTextureCache.get(key);

  const hasMultiFace =
    key === 'grass_block' ||
    key.includes('_log') ||
    key.includes('_stem') ||
    key.includes('chest') ||
    key === 'barrel' ||
    key === 'crafting_table' ||
    key === 'furnace' ||
    key === 'smoker' ||
    key === 'blast_furnace' ||
    key === 'observer' ||
    key === 'bookshelf';

  const set = hasMultiFace
    ? {
        top: drawFaceCanvas(key, 'top'),
        bottom: drawFaceCanvas(key, 'bottom'),
        side: drawFaceCanvas(key, 'side'),
        front: drawFaceCanvas(key, 'front'),
      }
    : (() => {
        const single = drawFaceCanvas(key, 'side');
        return { top: single, bottom: single, side: single, front: single };
      })();

  blockTextureCache.set(key, set);
  return set;
}
