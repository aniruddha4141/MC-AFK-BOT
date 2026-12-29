// Foods that harm the player, apply negative effects, or teleport away from AFK spot
const UNSAFE_FOODS = new Set([
  'rotten_flesh',
  'spider_eye',
  'poisonous_potato',
  'pufferfish',
  'suspicious_stew',
  'chorus_fruit',
]);

const SPECIAL_FOODS = new Set([
  'golden_apple',
  'enchanted_golden_apple',
]);

const ARMOR_TIERS = [
  ['netherite_', 6],
  ['diamond_', 5],
  ['iron_', 4],
  ['chainmail_', 3],
  ['turtle_', 3],
  ['golden_', 2],
  ['leather_', 1],
];

const ARMOR_SLOTS = [
  { key: 'head', dest: 'head', slotIndex: 5, label: 'Helmet' },
  { key: 'torso', dest: 'torso', slotIndex: 6, label: 'Chestplate' },
  { key: 'legs', dest: 'legs', slotIndex: 7, label: 'Leggings' },
  { key: 'feet', dest: 'feet', slotIndex: 8, label: 'Boots' },
];

function getFoodMeta(bot, item) {
  if (!item || !item.name || UNSAFE_FOODS.has(item.name)) return null;
  const foodsByName = bot && bot.registry && bot.registry.foodsByName;
  if (!foodsByName) return null;
  const meta = foodsByName[item.name];
  if (!meta) return null;
  return {
    name: item.name,
    foodPoints: meta.foodPoints || 0,
    saturation: meta.saturation || 0,
    isSpecial: SPECIAL_FOODS.has(item.name),
  };
}

function listSafeFoods(bot) {
  if (!bot || !bot.inventory) return [];
  const counts = new Map();
  for (const item of bot.inventory.items()) {
    const meta = getFoodMeta(bot, item);
    if (!meta) continue;
    const prev = counts.get(meta.name);
    if (prev) {
      prev.count += item.count;
    } else {
      counts.set(meta.name, {
        name: meta.name,
        count: item.count,
        foodPoints: meta.foodPoints,
        saturation: meta.saturation,
        isSpecial: meta.isSpecial,
      });
    }
  }
  return Array.from(counts.values()).sort((a, b) => {
    if (a.isSpecial !== b.isSpecial) return a.isSpecial ? 1 : -1;
    if (b.foodPoints !== a.foodPoints) return b.foodPoints - a.foodPoints;
    return b.saturation - a.saturation;
  });
}

function pickBestFood(bot, { allowGoldenApple = false } = {}) {
  if (!bot || !bot.inventory) return null;
  const candidates = [];
  for (const item of bot.inventory.items()) {
    const meta = getFoodMeta(bot, item);
    if (!meta) continue;
    if (meta.isSpecial && !allowGoldenApple) continue;
    candidates.push({ item, meta });
  }
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.meta.isSpecial !== b.meta.isSpecial) return a.meta.isSpecial ? 1 : -1;
    if (b.meta.foodPoints !== a.meta.foodPoints) return b.meta.foodPoints - a.meta.foodPoints;
    return b.meta.saturation - a.meta.saturation;
  });

  return candidates[0].item;
}

function getArmorInfo(item) {
  if (!item || !item.name) return null;
  const name = item.name;

  let slot = null;
  if (name.endsWith('_helmet') || name === 'turtle_helmet') slot = 'head';
  else if (name.endsWith('_chestplate')) slot = 'torso';
  else if (name.endsWith('_leggings')) slot = 'legs';
  else if (name.endsWith('_boots')) slot = 'feet';
  if (!slot) return null;

  let score = 0;
  for (const [prefix, tierScore] of ARMOR_TIERS) {
    if (name.startsWith(prefix)) {
      score = tierScore;
      break;
    }
  }
  return { slot, score, name };
}

function getEquippedArmor(bot) {
  const result = { head: null, torso: null, legs: null, feet: null };
  if (!bot || !bot.inventory || !Array.isArray(bot.inventory.slots)) return result;
  for (const s of ARMOR_SLOTS) {
    const equipped = bot.inventory.slots[s.slotIndex];
    result[s.key] = equipped ? equipped.name : null;
  }
  return result;
}

async function equipBestArmor(bot) {
  if (!bot || !bot.inventory || !Array.isArray(bot.inventory.slots)) {
    return { equipped: [], current: getEquippedArmor(bot) };
  }

  const invItems = bot.inventory.items();
  const equippedChanges = [];

  for (const s of ARMOR_SLOTS) {
    const currentItem = bot.inventory.slots[s.slotIndex];
    // Protect elytra so auto-armor never accidentally strips it off
    if (currentItem && currentItem.name === 'elytra' && s.key === 'torso') {
      continue;
    }

    const currentInfo = getArmorInfo(currentItem);
    const currentScore = currentInfo ? currentInfo.score : currentItem ? 999 : 0;

    let bestItem = null;
    let bestScore = currentScore;

    for (const item of invItems) {
      const info = getArmorInfo(item);
      if (!info || info.slot !== s.key) continue;
      if (info.score > bestScore) {
        bestScore = info.score;
        bestItem = item;
      }
    }

    if (bestItem) {
      await bot.equip(bestItem, s.dest);
      equippedChanges.push({
        slot: s.label,
        item: bestItem.name,
        replaced: currentItem ? currentItem.name : null,
      });
    }
  }

  return { equipped: equippedChanges, current: getEquippedArmor(bot) };
}

const WEAPON_RANK = [
  'netherite_sword',
  'diamond_sword',
  'netherite_axe',
  'iron_sword',
  'diamond_axe',
  'stone_sword',
  'iron_axe',
  'golden_sword',
  'wooden_sword',
  'stone_axe',
  'wooden_axe',
  'golden_axe',
];

function pickBestWeapon(bot) {
  if (!bot || !bot.inventory) return null;
  const items = bot.inventory.items();
  for (const name of WEAPON_RANK) {
    const found = items.find((i) => i.name === name);
    if (found) return found;
  }
  return null;
}

module.exports = {
  UNSAFE_FOODS,
  ARMOR_SLOTS,
  listSafeFoods,
  pickBestFood,
  getArmorInfo,
  getEquippedArmor,
  equipBestArmor,
  pickBestWeapon,
};
