function jitterDelay(minMs = 160, maxMs = 320) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  const ms = lo + Math.floor(Math.random() * (hi - lo + 1));
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeAngleDiff(diff) {
  let d = diff;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

async function smoothLook(bot, targetYaw, targetPitch, steps = 4) {
  if (!bot || !bot.entity) return;
  const startYaw = bot.entity.yaw || 0;
  const startPitch = bot.entity.pitch || 0;
  const dYaw = normalizeAngleDiff(targetYaw - startYaw);
  const dPitch = targetPitch - startPitch;

  const totalSteps = Math.max(1, steps);
  for (let i = 1; i <= totalSteps; i++) {
    const t = i / totalSteps;
    // Slight ease-out curve for natural head turn
    const eased = 1 - (1 - t) * (1 - t);
    const jitter = i < totalSteps ? (Math.random() - 0.5) * 0.03 : 0;
    await bot.look(startYaw + dYaw * eased + jitter, startPitch + dPitch * eased + jitter, false);
    if (i < totalSteps) {
      await jitterDelay(28, 52);
    }
  }
}

function humanAttackDelayMs() {
  // Minecraft 1.20.1 sword attack cooldown is ~625ms; add slight human jitter
  return 640 + Math.floor(Math.random() * 210);
}

module.exports = {
  jitterDelay,
  smoothLook,
  humanAttackDelayMs,
  normalizeAngleDiff,
};
