const EventEmitter = require('events');
const { Vec3 } = require('vec3');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { parseLitematic } = require('./litematicParser');
const { formatDuration } = require('./timerUtils');
const { jitterDelay, smoothLook } = require('./humanBehavior');
const { isInsideClaim, checkBuildAgainstClaim, formatClaimReport } = require('./claimGuard');

const SCAFFOLD_PRIORITY = ['scaffolding', 'dirt', 'cobblestone', 'netherrack', 'sand'];
const CHEST_BLOCK_NAMES = new Set(['chest', 'trapped_chest', 'barrel']);

const NEIGHBOR_OFFSETS = [
  { vec: new Vec3(0, -1, 0), face: new Vec3(0, 1, 0), name: 'down' },
  { vec: new Vec3(0, 1, 0), face: new Vec3(0, -1, 0), name: 'up' },
  { vec: new Vec3(0, 0, -1), face: new Vec3(0, 0, 1), name: 'north' },
  { vec: new Vec3(0, 0, 1), face: new Vec3(0, 0, -1), name: 'south' },
  { vec: new Vec3(-1, 0, 0), face: new Vec3(1, 0, 0), name: 'west' },
  { vec: new Vec3(1, 0, 0), face: new Vec3(-1, 0, 0), name: 'east' },
];

// Minecraft horizontal yaw (Mineflayer: 0 = North/-Z, PI/2 = West/-X, PI = South/+Z, -PI/2 = East/+X)
const FACING_TO_YAW = {
  north: 0,
  west: Math.PI / 2,
  south: Math.PI,
  east: -Math.PI / 2,
};

const OPPOSITE_FACING = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
  up: 'down',
  down: 'up',
};

// Blocks whose placed `facing` points TOWARD the player who placed them
const FACES_TOWARD_PLAYER = new Set([
  'furnace',
  'blast_furnace',
  'smoker',
  'chest',
  'trapped_chest',
  'ender_chest',
  'barrel',
  'dispenser',
  'dropper',
  'piston',
  'sticky_piston',
  'observer',
  'loom',
  'stonecutter',
  'lectern',
  'carved_pumpkin',
  'jack_o_lantern',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function coordKey(x, y, z) {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

function getDesiredLook(blockName, props) {
  if (!props || !props.facing) return null;
  const targetFacing = props.facing;

  if (targetFacing === 'up') {
    return { yaw: 0, pitch: FACES_TOWARD_PLAYER.has(blockName) ? -Math.PI / 2 : Math.PI / 2 };
  }
  if (targetFacing === 'down') {
    return { yaw: 0, pitch: FACES_TOWARD_PLAYER.has(blockName) ? Math.PI / 2 : -Math.PI / 2 };
  }

  // Blocks that face toward player require the player to look in the OPPOSITE direction
  const lookDir =
    FACES_TOWARD_PLAYER.has(blockName) || blockName.endsWith('_trapdoor')
      ? OPPOSITE_FACING[targetFacing]
      : targetFacing;

  const yaw = FACING_TO_YAW[lookDir];
  if (yaw === undefined) return null;
  return { yaw, pitch: 0 };
}

function checkPlacedProperties(expectedName, expectedProps, actualBlock) {
  if (!actualBlock || actualBlock.name === 'air') return { ok: false, reason: 'block is air' };
  const actualName = String(actualBlock.name || '').replace(/^minecraft:/, '');
  if (actualName !== expectedName) {
    // Some items have slight block-name transforms (e.g. wall_torch)
    const compatible =
      (expectedName.includes('torch') && actualName.includes('torch')) ||
      (expectedName.includes('sign') && actualName.includes('sign'));
    if (!compatible) {
      return { ok: false, reason: `got ${actualName}, expected ${expectedName}` };
    }
  }

  const actualProps =
    typeof actualBlock.getProperties === 'function' ? actualBlock.getProperties() : actualBlock._properties || {};

  const checkKeys = ['facing', 'half', 'type', 'axis', 'part'];
  for (const k of checkKeys) {
    if (expectedProps && expectedProps[k] !== undefined && actualProps[k] !== undefined) {
      if (String(actualProps[k]) !== String(expectedProps[k])) {
        return { ok: false, reason: `${k}=${actualProps[k]} (expected ${expectedProps[k]})` };
      }
    }
  }
  return { ok: true };
}

class SchematicBuilder extends EventEmitter {
  constructor(getBot, options = {}) {
    super();
    this.getBot = getBot;
    this.getClaimBounds = typeof options.getClaimBounds === 'function' ? options.getClaimBounds : () => null;
    this.isClaimBypassed = typeof options.isClaimBypassed === 'function' ? options.isClaimBypassed : () => false;
    this.schematic = null;
    this.origin = null;
    this.schematicCoordSet = new Set();
    this.lastTargetPos = null;

    // Runtime state: idle | building | paused | stopping
    this.state = 'idle';
    this.phase = 'idle'; // idle | building | tweaking | cleanup
    this.currentIndex = 0;
    this.placedCount = 0;
    this.skipped = [];
    this.placedScaffolds = []; // ordered list of Vec3
    this.placedScaffoldSet = new Set();
    this.startedAt = null;
    this.lastProgressAlertAt = 0;
    this.chestRadius = 16;
  }

  ensurePathfinder(bot) {
    if (!bot.pathfinder) {
      bot.loadPlugin(pathfinder);
    }
    const movements = new Movements(bot);
    movements.canDig = false;
    movements.allowParkour = false;
    bot.pathfinder.setMovements(movements);
  }

  async loadBuffer(buffer, filename) {
    if (this.state === 'building') {
      throw new Error('Stop the current build before loading a new schematic.');
    }
    const parsed = await parseLitematic(buffer, filename);
    this.schematic = parsed;
    this.origin = null;
    this.currentIndex = 0;
    this.placedCount = 0;
    this.skipped = [];
    this.placedScaffolds = [];
    this.placedScaffoldSet.clear();
    this.schematicCoordSet.clear();
    this.state = 'idle';
    this.phase = 'idle';
    return parsed;
  }

  getMaterialsText(limit = 25) {
    if (!this.schematic) return 'No schematic loaded.';
    const lines = [
      `📐 *${this.schematic.name}*`,
      `Size: \`${this.schematic.size.x}×${this.schematic.size.y}×${this.schematic.size.z}\` | Blocks: \`${this.schematic.totalBlocks}\` (directional/complex: \`${this.schematic.complexCount}\`)`,
      '',
      '*Materials Needed:*',
    ];
    const shown = this.schematic.materials.slice(0, limit);
    for (const m of shown) {
      const stacks = m.count >= 64 ? ` (${Math.floor(m.count / 64)}s + ${m.count % 64})` : '';
      lines.push(`• \`${m.item}\`: **${m.count}**${stacks}`);
    }
    if (this.schematic.materials.length > limit) {
      lines.push(`_...and ${this.schematic.materials.length - limit} more item types._`);
    }
    return lines.join('\n');
  }

  getStatus() {
    if (!this.schematic) {
      return { loaded: false, state: this.state };
    }
    const total = this.schematic.totalBlocks;
    const pct = total > 0 ? Math.min(100, Math.round((this.currentIndex / total) * 100)) : 0;
    return {
      loaded: true,
      name: this.schematic.name,
      state: this.state,
      phase: this.phase,
      origin: this.origin ? { x: this.origin.x, y: this.origin.y, z: this.origin.z } : null,
      size: this.schematic.size,
      totalBlocks: total,
      processed: this.currentIndex,
      progressPct: pct,
      placedCount: this.placedCount,
      skippedCount: this.skipped.length,
      activeScaffolds: this.placedScaffolds.length,
      elapsed: this.startedAt ? formatDuration(Date.now() - this.startedAt) : null,
    };
  }

  checkClaim(originVec = null) {
    const bounds = this.getClaimBounds();
    const base = originVec || this.origin;
    if (!this.schematic || !base) {
      return checkBuildAgainstClaim(null, null, bounds);
    }
    return checkBuildAgainstClaim(this.schematic, base, bounds);
  }

  getCompactBlueprint(maxBlocks = 15000) {
    if (!this.schematic) return null;
    const total = this.schematic.blocks.length;
    const slice = total > maxBlocks ? this.schematic.blocks.slice(0, maxBlocks) : this.schematic.blocks;
    return {
      name: this.schematic.name,
      size: this.schematic.size,
      totalBlocks: total,
      truncated: total > maxBlocks,
      complexCount: this.schematic.complexCount,
      materials: this.schematic.materials,
      // [x, y, z, name, pass, props]
      blocks: slice.map((b) => [b.x, b.y, b.z, b.name, b.pass, b.props]),
    };
  }

  pauseForClaimDeny(serverMsg) {
    if (this.state !== 'building') return;
    this.pause();
    const at = this.lastTargetPos
      ? `${this.lastTargetPos.x}, ${this.lastTargetPos.y}, ${this.lastTargetPos.z}`
      : 'unknown';
    this.emit(
      'notice',
      `🚧 *Claim plugin blocked placement* near \`${at}\`!\nServer said: ${serverMsg}\nBuild paused so the bot stays strictly inside claimed land.`
    );
  }

  async start(originVec) {
    const bot = this.getBot();
    if (!bot || !bot.entity) {
      return { ok: false, error: 'Bot is not connected to the server.' };
    }
    if (!this.schematic) {
      return { ok: false, error: 'No `.litematic` loaded yet. Upload one on the website or send it in Telegram!' };
    }
    if (this.state === 'building') {
      return { ok: false, error: 'A build is already running.' };
    }
    if (bot.game && bot.game.gameMode && bot.game.gameMode !== 'survival') {
      this.emit('notice', `⚠️ Bot is in \`${bot.game.gameMode}\` mode — builder expects **survival** mode.`);
    }

    const base =
      originVec ||
      this.origin ||
      new Vec3(
        Math.floor(bot.entity.position.x) + 2,
        Math.floor(bot.entity.position.y),
        Math.floor(bot.entity.position.z)
      );

    // Enforce land claim boundaries before placing any block (unless /bypassclaim is ON)
    const claimCheck = checkBuildAgainstClaim(this.schematic, base, this.getClaimBounds());
    if (this.isClaimBypassed()) {
      claimCheck.bypassed = true;
    } else if (claimCheck.configured && !claimCheck.fits) {
      const report = formatClaimReport(claimCheck);
      this.emit('notice', report);
      return { ok: false, error: report, claimCheck };
    }

    this.ensurePathfinder(bot);

    if (!this.origin || originVec) {
      this.origin = base;
      this.schematicCoordSet.clear();
      for (const b of this.schematic.blocks) {
        this.schematicCoordSet.add(coordKey(base.x + b.x, base.y + b.y, base.z + b.z));
      }
      this.currentIndex = 0;
      this.placedCount = 0;
      this.skipped = [];
    }

    this.state = 'building';
    this.phase = 'building';
    this.startedAt = this.startedAt || Date.now();
    this.emit(
      'notice',
      `🏗 Started building \`${this.schematic.name}\` at \`${this.origin.x}, ${this.origin.y}, ${this.origin.z}\` (${this.schematic.totalBlocks} blocks, starting with solid blocks).`
    );

    // Run asynchronously so Telegram & Web UI remain responsive
    this._runLoop(bot).catch((err) => {
      console.error('[Build] Fatal build error:', err.message);
      this.state = 'paused';
      this.emit('notice', `❌ Build paused due to error: ${err.message}`);
    });

    return { ok: true, claimCheck };
  }

  pause() {
    if (this.state !== 'building') {
      return { ok: false, error: 'No active build to pause.' };
    }
    this.state = 'paused';
    const bot = this.getBot();
    if (bot && bot.pathfinder) {
      try {
        bot.pathfinder.setGoal(null);
      } catch {
        // ignore
      }
    }
    this.emit('notice', `⏸ Build paused at ${this.currentIndex}/${this.schematic ? this.schematic.totalBlocks : 0}. Use \`/build resume\` to continue.`);
    return { ok: true };
  }

  resume() {
    if (this.state !== 'paused') {
      return { ok: false, error: 'Build is not paused.' };
    }
    return this.start(null);
  }

  stop() {
    if (this.state === 'idle') {
      return { ok: false, error: 'No build is running.' };
    }
    this.state = 'stopping';
    const bot = this.getBot();
    if (bot && bot.pathfinder) {
      try {
        bot.pathfinder.setGoal(null);
      } catch {
        // ignore
      }
    }
    this.emit('notice', '🛑 Stopping build...');
    return { ok: true };
  }

  async _moveNear(bot, pos, range = 3.8) {
    const dist = bot.entity.position.distanceTo(pos);
    if (dist <= range) return true;
    try {
      await bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, range));
      return true;
    } catch {
      return bot.entity.position.distanceTo(pos) <= 4.5;
    }
  }

  _countInventoryItem(bot, itemName) {
    let total = 0;
    for (const item of bot.inventory.items()) {
      if (item.name === itemName) total += item.count;
    }
    return total;
  }

  _findScaffoldItem(bot) {
    for (const name of SCAFFOLD_PRIORITY) {
      const found = bot.inventory.items().find((i) => i.name === name);
      if (found) return found;
    }
    return null;
  }

  async _restockFromNearbyChests(bot, itemName, neededCount = 16) {
    const existing = this._countInventoryItem(bot, itemName);
    if (existing >= neededCount) return existing;

    const chestPositions = bot.findBlocks({
      matching: (b) => b && CHEST_BLOCK_NAMES.has(b.name),
      maxDistance: this.chestRadius,
      count: 16,
    });

    for (const pos of chestPositions) {
      if (this.state !== 'building') break;
      const reached = await this._moveNear(bot, pos, 3.5);
      if (!reached) continue;

      const block = bot.blockAt(pos);
      if (!block) continue;

      let container = null;
      try {
        container = await bot.openContainer(block);
        const match = container.containerItems().find((i) => i.name === itemName);
        if (match) {
          const want = Math.min(match.count, Math.max(neededCount - this._countInventoryItem(bot, itemName), 1));
          await container.withdraw(match.type, null, want);
          await sleep(150);
        }
      } catch (err) {
        console.warn('[Build] Chest read error:', err.message);
      } finally {
        if (container) {
          try {
            container.close();
          } catch {
            // ignore
          }
        }
      }

      if (this._countInventoryItem(bot, itemName) >= neededCount) {
        break;
      }
    }

    return this._countInventoryItem(bot, itemName);
  }

  async _findReferenceBlock(bot, targetPos, preferredFaceName = null) {
    const candidates = [...NEIGHBOR_OFFSETS];
    if (preferredFaceName) {
      candidates.sort((a, b) => (a.name === preferredFaceName ? -1 : b.name === preferredFaceName ? 1 : 0));
    }

    for (const off of candidates) {
      const nPos = targetPos.plus(off.vec);
      const b = bot.blockAt(nPos);
      if (b && b.boundingBox === 'block' && b.name !== 'air') {
        return { refBlock: b, faceVec: off.face, faceName: off.name };
      }
    }
    return null;
  }

  async _placeScaffoldNear(bot, targetPos) {
    let scaffoldItem = this._findScaffoldItem(bot);
    if (!scaffoldItem) {
      for (const name of SCAFFOLD_PRIORITY) {
        const count = await this._restockFromNearbyChests(bot, name, 16);
        if (count > 0) {
          scaffoldItem = this._findScaffoldItem(bot);
          break;
        }
      }
    }
    if (!scaffoldItem) return null;

    // Pick a free neighbor coordinate NOT belonging to the schematic
    for (const off of NEIGHBOR_OFFSETS) {
      const sPos = targetPos.plus(off.vec);
      const key = coordKey(sPos.x, sPos.y, sPos.z);
      if (this.schematicCoordSet.has(key)) continue;

      const existing = bot.blockAt(sPos);
      if (!existing || existing.name !== 'air') continue;

      const ref = await this._findReferenceBlock(bot, sPos);
      if (!ref) continue;

      const reached = await this._moveNear(bot, sPos, 3.8);
      if (!reached) continue;

      try {
        await bot.equip(scaffoldItem, 'hand');
        await bot.placeBlock(ref.refBlock, ref.faceVec);
        await sleep(180);
        this.placedScaffolds.push(sPos.clone());
        this.placedScaffoldSet.add(key);
        return { refBlock: bot.blockAt(sPos), faceVec: off.face, faceName: off.name };
      } catch {
        // Try another neighbor
      }
    }
    return null;
  }

  async _applyPostPlaceTweaks(bot, entry, targetPos) {
    const props = entry.props || {};
    const block = bot.blockAt(targetPos);
    if (!block) return;

    try {
      // Repeater delay (1-4)
      if (entry.name === 'repeater' && props.delay) {
        const targetDelay = Number.parseInt(props.delay, 10) || 1;
        const clicks = Math.max(0, Math.min(3, targetDelay - 1));
        for (let i = 0; i < clicks; i++) {
          await bot.activateBlock(block);
          await sleep(140);
        }
      }

      // Comparator mode (subtract)
      if (entry.name === 'comparator' && props.mode === 'subtract') {
        await bot.activateBlock(block);
        await sleep(140);
      }

      // Open trapdoors / fence gates / levers
      if (
        (entry.name.endsWith('_trapdoor') || entry.name.endsWith('_fence_gate')) &&
        props.open === 'true'
      ) {
        await bot.activateBlock(block);
        await sleep(140);
      }
      if (entry.name === 'lever' && props.powered === 'true') {
        await bot.activateBlock(block);
        await sleep(140);
      }
    } catch (err) {
      console.warn(`[Build] Post-place tweak failed at ${targetPos}:`, err.message);
    }
  }

  async _placeSingleEntry(bot, entry, targetPos) {
    this.lastTargetPos = targetPos;

    // Hard safety guard: never place outside claimed land (unless /bypassclaim is ON)
    if (!this.isClaimBypassed() && !isInsideClaim(targetPos.x, targetPos.z, this.getClaimBounds())) {
      return { ok: false, reason: 'outside claimed land' };
    }

    // Check if already placed correctly
    const existing = bot.blockAt(targetPos);
    if (existing && existing.name !== 'air') {
      const check = checkPlacedProperties(entry.name, entry.props, existing);
      if (check.ok) return { ok: true, alreadyThere: true };
    }

    // Ensure material is available (restock from nearby chests if needed)
    let have = this._countInventoryItem(bot, entry.itemName);
    if (have < entry.itemCount) {
      have = await this._restockFromNearbyChests(bot, entry.itemName, Math.min(64, Math.max(entry.itemCount, 16)));
    }
    if (have < entry.itemCount) {
      return { ok: false, missingItem: entry.itemName, reason: `out of ${entry.itemName}` };
    }

    const item = bot.inventory.items().find((i) => i.name === entry.itemName);
    if (!item) {
      return { ok: false, missingItem: entry.itemName, reason: `missing ${entry.itemName}` };
    }

    // Pick preferred support face for slabs / stairs / logs / attachables
    let preferredFace = null;
    if (entry.props && entry.props.axis === 'x') preferredFace = 'east';
    else if (entry.props && entry.props.axis === 'z') preferredFace = 'north';
    else if (entry.props && (entry.props.half === 'top' || entry.props.type === 'top')) preferredFace = 'up';
    else if (entry.props && (entry.props.half === 'bottom' || entry.props.type === 'bottom')) preferredFace = 'down';

    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.state !== 'building') return { ok: false, reason: 'stopped' };

      const reached = await this._moveNear(bot, targetPos, 3.8);
      if (!reached) {
        return { ok: false, reason: 'unreachable' };
      }

      let ref = await this._findReferenceBlock(bot, targetPos, preferredFace);
      if (!ref) {
        ref = await this._placeScaffoldNear(bot, targetPos);
      }
      if (!ref) {
        return { ok: false, reason: 'no support face / no scaffold blocks' };
      }

      try {
        const look = getDesiredLook(entry.name, entry.props);
        if (look) {
          await smoothLook(bot, look.yaw, look.pitch, 4);
          await jitterDelay(120, 220);
        }

        await bot.equip(item, 'hand');
        await jitterDelay(90, 160);

        await bot.placeBlock(ref.refBlock, ref.faceVec);
        await jitterDelay(210, 340);

        // Handle double slabs
        if (entry.name.endsWith('_slab') && entry.props && entry.props.type === 'double') {
          const secondItem = bot.inventory.items().find((i) => i.name === entry.itemName);
          if (secondItem) {
            await bot.equip(secondItem, 'hand');
            const halfBlock = bot.blockAt(targetPos);
            if (halfBlock && halfBlock.name !== 'air') {
              await bot.placeBlock(halfBlock, new Vec3(0, 1, 0));
              await sleep(220);
            }
          }
        }

        await this._applyPostPlaceTweaks(bot, entry, targetPos);

        // Verify placed block & orientation
        const placed = bot.blockAt(targetPos);
        const verify = checkPlacedProperties(entry.name, entry.props, placed);
        if (verify.ok) {
          return { ok: true };
        }

        // Mismatch: break and retry
        if (attempt < 2 && placed && placed.name !== 'air') {
          await bot.dig(placed);
          await sleep(250);
        }
      } catch (err) {
        if (attempt === 2) {
          return { ok: false, reason: err.message };
        }
        await sleep(250);
      }
    }

    return { ok: false, reason: 'state mismatch after retries' };
  }

  async cleanupScaffolds() {
    const bot = this.getBot();
    if (!bot || !bot.entity) {
      return { ok: false, error: 'Bot is not connected.' };
    }
    if (this.placedScaffolds.length === 0) {
      return { ok: true, removed: 0, remaining: 0 };
    }

    this.phase = 'cleanup';
    let removed = 0;

    // Remove in reverse order (top-to-bottom)
    for (let i = this.placedScaffolds.length - 1; i >= 0; i--) {
      if (this.state === 'stopping') break;
      const pos = this.placedScaffolds[i];
      const key = coordKey(pos.x, pos.y, pos.z);
      if (this.schematicCoordSet.has(key)) {
        // Safety guard: never break a block belonging to the schematic
        this.placedScaffolds.splice(i, 1);
        this.placedScaffoldSet.delete(key);
        continue;
      }

      const block = bot.blockAt(pos);
      if (!block || block.name === 'air') {
        this.placedScaffolds.splice(i, 1);
        this.placedScaffoldSet.delete(key);
        continue;
      }

      try {
        await this._moveNear(bot, pos, 4.0);
        await bot.dig(block);
        await sleep(160);
        removed += 1;
        this.placedScaffolds.splice(i, 1);
        this.placedScaffoldSet.delete(key);
      } catch (err) {
        console.warn(`[Build] Failed to remove scaffold at ${pos}:`, err.message);
      }
    }

    this.phase = 'idle';
    return { ok: true, removed, remaining: this.placedScaffolds.length };
  }

  async _runLoop(bot) {
    const blocks = this.schematic.blocks;
    const total = blocks.length;

    while (this.currentIndex < total && this.state === 'building') {
      const entry = blocks[this.currentIndex];
      const targetPos = new Vec3(
        this.origin.x + entry.x,
        this.origin.y + entry.y,
        this.origin.z + entry.z
      );

      const res = await this._placeSingleEntry(bot, entry, targetPos);

      if (res.missingItem) {
        this.state = 'paused';
        this.emit(
          'notice',
          `⏸ Out of \`${res.missingItem}\` at block ${this.currentIndex + 1}/${total}.\nRefill a nearby chest and send \`/build resume\`.`
        );
        return;
      }

      if (res.ok) {
        if (!res.alreadyThere) this.placedCount += 1;
      } else if (res.reason !== 'stopped') {
        this.skipped.push({
          x: targetPos.x,
          y: targetPos.y,
          z: targetPos.z,
          block: entry.name,
          reason: res.reason,
        });
      }

      this.currentIndex += 1;

      // Send a gentle progress update at most every 30s
      const now = Date.now();
      if (now - this.lastProgressAlertAt > 30000 && this.currentIndex < total) {
        this.lastProgressAlertAt = now;
        const pct = Math.round((this.currentIndex / total) * 100);
        this.emit('notice', `🏗 Progress: **${pct}%** (${this.currentIndex}/${total}) | Placed: ${this.placedCount} | Skipped: ${this.skipped.length}`);
      }
    }

    if (this.state === 'stopping') {
      this.state = 'idle';
      this.phase = 'idle';
      this.emit('notice', `🛑 Build stopped at ${this.currentIndex}/${total}. Use \`/build cleanup\` to remove ${this.placedScaffolds.length} scaffold(s).`);
      return;
    }

    if (this.currentIndex >= total) {
      let cleaned = 0;
      if (this.placedScaffolds.length > 0) {
        this.emit('notice', `🧹 Build blocks done! Removing ${this.placedScaffolds.length} temporary scaffold(s)...`);
        const cleanRes = await this.cleanupScaffolds();
        cleaned = cleanRes.removed || 0;
      }
      const elapsed = this.startedAt ? formatDuration(Date.now() - this.startedAt) : '-';
      const lines = [
        `✅ *Build complete:* \`${this.schematic.name}\``,
        `Placed: **${this.placedCount}** | Skipped: **${this.skipped.length}** | Scaffolds removed: **${cleaned}**`,
        `Time: \`${elapsed}\``,
      ];
      if (this.skipped.length > 0) {
        lines.push('', '*First skipped blocks:*');
        for (const s of this.skipped.slice(0, 6)) {
          lines.push(`• \`${s.block}\` @ \`${s.x}, ${s.y}, ${s.z}\` (${s.reason})`);
        }
      }
      this.state = 'idle';
      this.phase = 'idle';
      this.emit('notice', lines.join('\n'));
    }
  }
}

module.exports = {
  SchematicBuilder,
  getDesiredLook,
  checkPlacedProperties,
  coordKey,
};
