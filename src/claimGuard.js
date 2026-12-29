const CLAIM_DENY_PATTERNS = [
  /(?:don'?t|do not) have permission.*(build|break|place|interact)/i,
  /you cannot (build|place|break) here/i,
  /this (land|area|chunk|region) is claimed/i,
  /belongs to .*claim/i,
  /protected (by|area|region|land)/i,
  /outside your claim/i,
  /not trusted in this claim/i,
];

function normalizeBounds(b) {
  if (!b) return null;
  const x1 = Number(b.x1 ?? b.minX);
  const z1 = Number(b.z1 ?? b.minZ);
  const x2 = Number(b.x2 ?? b.maxX);
  const z2 = Number(b.z2 ?? b.maxZ);
  if (![x1, z1, x2, z2].every(Number.isFinite)) return null;
  return {
    minX: Math.min(Math.floor(x1), Math.floor(x2)),
    maxX: Math.max(Math.floor(x1), Math.floor(x2)),
    minZ: Math.min(Math.floor(z1), Math.floor(z2)),
    maxZ: Math.max(Math.floor(z1), Math.floor(z2)),
  };
}

function isInsideClaim(x, z, rawBounds) {
  const bounds = normalizeBounds(rawBounds);
  if (!bounds) return true;
  return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
}

function checkBuildAgainstClaim(schematic, origin, rawBounds) {
  const bounds = normalizeBounds(rawBounds);
  if (!bounds) {
    return { configured: false, fits: true, extend: { north: 0, south: 0, east: 0, west: 0 }, totalOutsideBlocks: 0 };
  }
  if (!schematic || !origin) {
    return { configured: true, fits: true, bounds, extend: { north: 0, south: 0, east: 0, west: 0 }, totalOutsideBlocks: 0 };
  }

  let buildMinX = Infinity;
  let buildMaxX = -Infinity;
  let buildMinZ = Infinity;
  let buildMaxZ = -Infinity;
  let outsideCount = 0;

  for (const b of schematic.blocks) {
    const wx = origin.x + b.x;
    const wz = origin.z + b.z;
    if (wx < buildMinX) buildMinX = wx;
    if (wx > buildMaxX) buildMaxX = wx;
    if (wz < buildMinZ) buildMinZ = wz;
    if (wz > buildMaxZ) buildMaxZ = wz;
    if (wx < bounds.minX || wx > bounds.maxX || wz < bounds.minZ || wz > bounds.maxZ) {
      outsideCount += 1;
    }
  }

  const extend = {
    north: Math.max(0, bounds.minZ - buildMinZ), // -Z
    south: Math.max(0, buildMaxZ - bounds.maxZ), // +Z
    west: Math.max(0, bounds.minX - buildMinX), // -X
    east: Math.max(0, buildMaxX - bounds.maxX), // +X
  };

  const fits = outsideCount === 0;
  return {
    configured: true,
    fits,
    bounds,
    buildBox: { minX: buildMinX, maxX: buildMaxX, minZ: buildMinZ, maxZ: buildMaxZ },
    extend,
    totalOutsideBlocks: outsideCount,
  };
}

function formatClaimReport(check) {
  if (!check || !check.configured) return 'No land claim bounds configured.';
  if (check.fits) {
    return `✅ Entire build fits inside your claim (\`${check.bounds.minX},${check.bounds.minZ}\` to \`${check.bounds.maxX},${check.bounds.maxZ}\`).`;
  }
  const dirs = [];
  if (check.extend.north > 0) dirs.push(`• **North (-Z):** extend **${check.extend.north}** block(s)`);
  if (check.extend.south > 0) dirs.push(`• **South (+Z):** extend **${check.extend.south}** block(s)`);
  if (check.extend.east > 0) dirs.push(`• **East (+X):** extend **${check.extend.east}** block(s)`);
  if (check.extend.west > 0) dirs.push(`• **West (-X):** extend **${check.extend.west}** block(s)`);

  return [
    `🚧 *Build goes outside your claimed land!* (${check.totalOutsideBlocks} block(s) outside)`,
    `Current claim: \`${check.bounds.minX},${check.bounds.minZ}\` → \`${check.bounds.maxX},${check.bounds.maxZ}\``,
    '',
    '*Extend your claim by:*',
    ...dirs,
  ].join('\n');
}

function isClaimDenyMessage(text) {
  if (!text) return false;
  return CLAIM_DENY_PATTERNS.some((re) => re.test(text));
}

module.exports = {
  normalizeBounds,
  isInsideClaim,
  checkBuildAgainstClaim,
  formatClaimReport,
  isClaimDenyMessage,
};
