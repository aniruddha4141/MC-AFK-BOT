const nbt = require('prismarine-nbt');

const IGNORED_BLOCKS = new Set([
  'air',
  'cave_air',
  'void_air',
  'structure_void',
  'light',
  'barrier',
  'water',
  'lava',
  'bubble_column',
  'fire',
  'soul_fire',
  'piston_head',
  'moving_piston',
]);

const ITEM_NAME_OVERRIDES = {
  redstone_wire: 'redstone',
  wall_torch: 'torch',
  soul_wall_torch: 'soul_torch',
  redstone_wall_torch: 'redstone_torch',
  wall_sign: 'oak_sign',
  bamboo_wall_sapling: 'bamboo',
  wheat: 'wheat_seeds',
  carrots: 'carrot',
  potatoes: 'potato',
  beetroots: 'beetroot_seeds',
};

const ATTACHABLE_PATTERNS = [
  'torch',
  'redstone_wire',
  'repeater',
  'comparator',
  'lever',
  'button',
  'pressure_plate',
  'rail',
  'carpet',
  'lantern',
  'sign',
  'ladder',
  'vine',
  'tripwire',
  'snow',
  'flower',
  'sapling',
  'mushroom',
  'sugar_cane',
];

const DIRECTIONAL_PATTERNS = [
  '_stairs',
  '_slab',
  '_trapdoor',
  '_door',
  '_bed',
  '_fence_gate',
  'chest',
  'barrel',
  'furnace',
  'smoker',
  'hopper',
  'observer',
  'piston',
  'dropper',
  'dispenser',
  'lectern',
  'loom',
  'anvil',
  'grindstone',
  'stonecutter',
  'bell',
  'beehive',
  'bee_nest',
];

function stripNamespace(name) {
  return String(name || '').replace(/^minecraft:/, '').toLowerCase();
}

function getBlockPass(name, props) {
  if (ATTACHABLE_PATTERNS.some((p) => name.includes(p))) return 3; // attachable / redstone
  if (
    DIRECTIONAL_PATTERNS.some((p) => name.includes(p)) ||
    (props && (props.facing || props.half || props.axis || props.type === 'top' || props.type === 'double'))
  ) {
    return 2; // directional / stateful
  }
  return 1; // solid
}

function isTwoBlockSecondaryHalf(name, props) {
  if (!props) return false;
  if (name.endsWith('_door') && props.half === 'upper') return true;
  if (name.endsWith('_bed') && props.part === 'head') return true;
  if (name.includes('double_plant') && props.half === 'upper') return true;
  return false;
}

function getRequiredItem(name, props) {
  if (ITEM_NAME_OVERRIDES[name]) {
    return { itemName: ITEM_NAME_OVERRIDES[name], count: 1 };
  }
  if (name.endsWith('_wall_sign')) {
    return { itemName: name.replace('_wall_sign', '_sign'), count: 1 };
  }
  if (name.endsWith('_wall_banner')) {
    return { itemName: name.replace('_wall_banner', '_banner'), count: 1 };
  }
  if (name.endsWith('_slab') && props && props.type === 'double') {
    return { itemName: name, count: 2 };
  }
  return { itemName: name, count: 1 };
}

function toUnsigned64BigInt(entry) {
  if (typeof entry === 'bigint') {
    return BigInt.asUintN(64, entry);
  }
  if (Array.isArray(entry) && entry.length === 2) {
    const high = BigInt.asUintN(32, BigInt(entry[0]));
    const low = BigInt.asUintN(32, BigInt(entry[1]));
    return (high << 32n) | low;
  }
  return BigInt.asUintN(64, BigInt(entry || 0));
}

function getPackedValue(longs, index, bitsPerEntry) {
  const bits = BigInt(bitsPerEntry);
  const startBit = BigInt(index) * bits;
  const startLong = Number(startBit >> 6n);
  const bitOffset = startBit & 63n;
  const mask = (1n << bits) - 1n;

  if (startLong >= longs.length) return 0;
  let value = (longs[startLong] >> bitOffset) & mask;

  const bitsRead = 64n - bitOffset;
  if (bitsRead < bits && startLong + 1 < longs.length) {
    value |= (longs[startLong + 1] << bitsRead) & mask;
  }
  return Number(value);
}

function normalizeProperties(rawProps) {
  if (!rawProps || typeof rawProps !== 'object') return {};
  const clean = {};
  for (const [k, v] of Object.entries(rawProps)) {
    clean[String(k)] = String(v);
  }
  return clean;
}

async function parseLitematic(buffer, fallbackName = 'build.litematic') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Empty schematic buffer.');
  }

  const { parsed } = await nbt.parse(buffer);
  const root = nbt.simplify(parsed);

  if (!root || !root.Regions || typeof root.Regions !== 'object') {
    throw new Error('Invalid .litematic file: missing Regions tag.');
  }

  const metadata = root.Metadata || {};
  const name = (metadata.Name && String(metadata.Name).trim()) || fallbackName;
  const rawBlocks = [];
  const materialsMap = new Map();
  let complexCount = 0;

  let minWorldX = Infinity;
  let minWorldY = Infinity;
  let minWorldZ = Infinity;
  let maxWorldX = -Infinity;
  let maxWorldY = -Infinity;
  let maxWorldZ = -Infinity;

  for (const region of Object.values(root.Regions)) {
    if (!region || !region.Size || !region.BlockStatePalette || !region.BlockStates) {
      continue;
    }

    const rawSizeX = Number(region.Size.x || 0);
    const rawSizeY = Number(region.Size.y || 0);
    const rawSizeZ = Number(region.Size.z || 0);
    const posX = Number((region.Position && region.Position.x) || 0);
    const posY = Number((region.Position && region.Position.y) || 0);
    const posZ = Number((region.Position && region.Position.z) || 0);

    const sizeX = Math.abs(rawSizeX);
    const sizeY = Math.abs(rawSizeY);
    const sizeZ = Math.abs(rawSizeZ);
    if (sizeX <= 0 || sizeY <= 0 || sizeZ <= 0) continue;

    const baseX = rawSizeX >= 0 ? posX : posX + rawSizeX + 1;
    const baseY = rawSizeY >= 0 ? posY : posY + rawSizeY + 1;
    const baseZ = rawSizeZ >= 0 ? posZ : posZ + rawSizeZ + 1;

    const palette = region.BlockStatePalette;
    if (!Array.isArray(palette) || palette.length === 0) continue;

    const bitsPerEntry = Math.max(2, Math.ceil(Math.log2(palette.length)));
    const longs = Array.from(region.BlockStates, toUnsigned64BigInt);

    for (let y = 0; y < sizeY; y++) {
      for (let z = 0; z < sizeZ; z++) {
        for (let x = 0; x < sizeX; x++) {
          const idx = (y * sizeZ + z) * sizeX + x;
          const paletteIdx = getPackedValue(longs, idx, bitsPerEntry);
          const entry = palette[paletteIdx];
          if (!entry || !entry.Name) continue;

          const blockName = stripNamespace(entry.Name);
          if (IGNORED_BLOCKS.has(blockName)) continue;

          const props = normalizeProperties(entry.Properties);
          if (isTwoBlockSecondaryHalf(blockName, props)) continue;

          const wx = baseX + x;
          const wy = baseY + y;
          const wz = baseZ + z;

          if (wx < minWorldX) minWorldX = wx;
          if (wy < minWorldY) minWorldY = wy;
          if (wz < minWorldZ) minWorldZ = wz;
          if (wx > maxWorldX) maxWorldX = wx;
          if (wy > maxWorldY) maxWorldY = wy;
          if (wz > maxWorldZ) maxWorldZ = wz;

          const pass = getBlockPass(blockName, props);
          if (pass >= 2) complexCount += 1;

          const req = getRequiredItem(blockName, props);
          materialsMap.set(req.itemName, (materialsMap.get(req.itemName) || 0) + req.count);

          rawBlocks.push({
            x: wx,
            y: wy,
            z: wz,
            name: blockName,
            props,
            pass,
            itemName: req.itemName,
            itemCount: req.count,
          });
        }
      }
    }
  }

  if (rawBlocks.length === 0) {
    throw new Error('No buildable blocks found in .litematic file.');
  }

  // Normalize all coordinates so bounding box starts at (0, 0, 0)
  const blocks = rawBlocks.map((b) => ({
    ...b,
    x: b.x - minWorldX,
    y: b.y - minWorldY,
    z: b.z - minWorldZ,
  }));

  // Sort layer-by-layer (bottom -> top), then pass order (solid -> directional -> attachable)
  blocks.sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (a.pass !== b.pass) return a.pass - b.pass;
    if (a.z !== b.z) return a.z - b.z;
    return a.x - b.x;
  });

  const materials = Array.from(materialsMap.entries())
    .map(([item, count]) => ({ item, count }))
    .sort((a, b) => b.count - a.count);

  const totalItems = materials.reduce((sum, m) => sum + m.count, 0);

  return {
    name,
    size: {
      x: maxWorldX - minWorldX + 1,
      y: maxWorldY - minWorldY + 1,
      z: maxWorldZ - minWorldZ + 1,
    },
    totalBlocks: blocks.length,
    totalItems,
    complexCount,
    materials,
    blocks,
  };
}

module.exports = { parseLitematic, getPackedValue, toUnsigned64BigInt };
