const ExcelJS = require('exceljs');

const FILLER_REGEX = /(stained_glass_pane|glass_pane|black_glass|gray_glass|air|barrier)$/i;
const NAV_NAME_REGEX = /^(close|exit|back|return|previous\s*page|prev\s*page|next\s*page|main\s*menu|search|sort|page\s*\d+|your\s*balance|balance|money|player\s*info|info)$/i;
const NEXT_PAGE_REGEX = /(next\s*page|^next$|^page\s*\d+\s*→|→|▶|»|next\s*»)/i;
const PREV_PAGE_REGEX = /(prev(ious)?\s*page|^prev(ious)?$|←|◀|«)/i;
const BACK_OR_CLOSE_REGEX = /(^back$|^return$|main\s*menu|^close$|^exit$|go\s*back)/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripColorCodes(str) {
  return String(str || '').replace(/§[0-9a-fk-or]/gi, '').replace(/\u00a7[0-9a-fk-or]/gi, '');
}

function extractChatTextInner(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return extractChatTextInner(JSON.parse(trimmed));
      } catch {
        return stripColorCodes(value);
      }
    }
    return stripColorCodes(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(extractChatTextInner).join('');
  if (typeof value === 'object') {
    let out = '';
    if (typeof value.text === 'string') out += value.text;
    if (typeof value.translate === 'string') out += value.translate;
    if (Array.isArray(value.extra)) out += value.extra.map(extractChatTextInner).join('');
    if (value.value !== undefined && typeof value.value !== 'object') out += String(value.value);
    return stripColorCodes(out);
  }
  return '';
}

function extractChatText(value) {
  return extractChatTextInner(value).trim();
}

function getItemDisplayName(item) {
  if (!item) return '';
  if (item.customName) {
    const parsed = extractChatText(item.customName);
    if (parsed) return parsed;
  }
  const nbtDisplay = item.nbt && item.nbt.value && item.nbt.value.display && item.nbt.value.display.value;
  if (nbtDisplay && nbtDisplay.Name && nbtDisplay.Name.value !== undefined) {
    const parsed = extractChatText(nbtDisplay.Name.value);
    if (parsed) return parsed;
  }
  return item.displayName || item.name || '';
}

function getItemLoreLines(item) {
  if (!item) return [];
  if (Array.isArray(item.customLore) && item.customLore.length > 0) {
    return item.customLore.map(extractChatText).filter(Boolean);
  }
  const nbtDisplay = item.nbt && item.nbt.value && item.nbt.value.display && item.nbt.value.display.value;
  if (nbtDisplay && nbtDisplay.Lore && nbtDisplay.Lore.value && Array.isArray(nbtDisplay.Lore.value.value)) {
    return nbtDisplay.Lore.value.value.map(extractChatText).filter(Boolean);
  }
  return [];
}

function parsePriceNumber(rawText) {
  if (!rawText) return null;
  const cleaned = String(rawText).replace(/,/g, '');
  const match = cleaned.match(/(\d+(?:\.\d+)?)\s*([kmb])?\b/i);
  if (!match) return null;
  let num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'k') num *= 1e3;
  else if (suffix === 'm') num *= 1e6;
  else if (suffix === 'b') num *= 1e9;
  return Math.round(num * 100) / 100;
}

function parseBuySellFromLore(loreLines) {
  let buyPrice = null;
  let buyText = '';
  let sellPrice = null;
  let sellText = '';

  for (const rawLine of loreLines || []) {
    const line = stripColorCodes(rawLine);
    if (!line) continue;

    // EconomyShopGUI common formats:
    // "Buy price: $100", "Buy: $1,250.50", "Left-click to buy: $50"
    // "Sell price: $25", "Sell: $12.50", "Right-click to sell: $10"
    if (buyPrice === null && /\bbuy(?:\s*price)?\b/i.test(line)) {
      if (/(not\s+buyable|cannot\s+buy|can'?t\s+buy|disabled|unavailable|none|n\/a)/i.test(line)) {
        buyText = 'Not buyable';
      } else {
        const afterColon = line.split(':').slice(1).join(':').trim() || line;
        const parsed = parsePriceNumber(afterColon);
        if (parsed !== null) {
          buyPrice = parsed;
          buyText = afterColon;
        }
      }
    }

    if (sellPrice === null && /\bsell(?:\s*price)?\b/i.test(line)) {
      if (/(not\s+sellable|cannot\s+(?:be\s+)?sold|can'?t\s+sell|disabled|unavailable|none|n\/a)/i.test(line)) {
        sellText = 'Not sellable';
      } else {
        const afterColon = line.split(':').slice(1).join(':').trim() || line;
        const parsed = parsePriceNumber(afterColon);
        if (parsed !== null) {
          sellPrice = parsed;
          sellText = afterColon;
        }
      }
    }
  }

  return { buyPrice, buyText, sellPrice, sellText };
}

function isFillerItem(item) {
  if (!item || !item.name || item.name === 'air') return true;
  if (FILLER_REGEX.test(item.name)) {
    const display = getItemDisplayName(item);
    // Treat glass panes / barriers as filler unless they have a meaningful custom name
    if (item.name === 'barrier') return true;
    if (!display || display === item.displayName || display === ' ') return true;
  }
  return false;
}

function isNavigationItem(item, slotIndex, containerSize) {
  if (!item) return true;
  const display = getItemDisplayName(item).trim();
  if (NEXT_PAGE_REGEX.test(display) || PREV_PAGE_REGEX.test(display) || BACK_OR_CLOSE_REGEX.test(display)) {
    return true;
  }
  if (NAV_NAME_REGEX.test(display)) return true;
  // Bottom row heuristic for 54-slot EconomyShopGUI menus
  const bottomRowStart = Math.max(0, containerSize - 9);
  if (slotIndex >= bottomRowStart) {
    if (item.name === 'barrier' || item.name.includes('arrow') || item.name === 'player_head' || item.name === 'sunflower' || item.name === 'compass' || item.name === 'hopper' || item.name === 'oak_door') {
      return true;
    }
  }
  return false;
}

function findNextPageSlot(window) {
  if (!window || !Array.isArray(window.slots)) return -1;
  const containerSize = window.inventoryStart || window.slots.length;
  const bottomRowStart = Math.max(0, containerSize - 9);

  // First pass: look for explicit "Next Page" text anywhere in container
  for (let i = bottomRowStart; i < containerSize; i++) {
    const item = window.slots[i];
    if (!item) continue;
    const display = getItemDisplayName(item);
    if (NEXT_PAGE_REGEX.test(display)) return i;
  }
  // Second pass: arrow in rightmost slots of bottom row
  for (let i = containerSize - 1; i >= Math.max(bottomRowStart, containerSize - 4); i--) {
    const item = window.slots[i];
    if (!item) continue;
    const display = getItemDisplayName(item);
    if (item.name.includes('arrow') && !PREV_PAGE_REGEX.test(display)) return i;
  }
  return -1;
}

function getContainerSignature(window) {
  if (!window || !Array.isArray(window.slots)) return '';
  const containerSize = window.inventoryStart || window.slots.length;
  const parts = [];
  for (let i = 0; i < containerSize; i++) {
    const item = window.slots[i];
    parts.push(item ? `${item.name}:${item.count}:${getItemDisplayName(item)}` : '-');
  }
  return parts.join('|');
}

function waitForWindowOpen(bot, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      bot.removeListener('windowOpen', onOpen);
      reject(new Error('Timed out waiting for /shop menu to open.'));
    }, timeoutMs);

    const onOpen = (win) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(win);
    };

    bot.once('windowOpen', onOpen);
  });
}

async function waitForWindowChange(bot, prevSignature, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const win = bot.currentWindow;
    if (win) {
      const sig = getContainerSignature(win);
      if (sig && sig !== prevSignature) {
        await sleep(300);
        return win;
      }
    }
    await sleep(150);
  }
  return bot.currentWindow || null;
}

function sanitizeSheetName(name, usedNames) {
  let clean = stripColorCodes(name)
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) clean = 'Category';
  if (clean.length > 31) clean = clean.slice(0, 31).trim();

  let candidate = clean;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` ${counter}`;
    candidate = `${clean.slice(0, 31 - suffix.length).trim()}${suffix}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function styleHeaderRow(sheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E3A5F' },
  };
  header.alignment = { vertical: 'middle', horizontal: 'left' };
  header.height = 22;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columnCount },
  };
}

async function buildExcelBuffer(rows, categories) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'MC-AFK Bot';
  workbook.created = new Date();

  const usedSheets = new Set(['all items', 'summary']);

  // Sheet 1: All Items
  const allSheet = workbook.addWorksheet('All Items');
  allSheet.columns = [
    { header: 'Category', key: 'category', width: 20 },
    { header: 'Item Name', key: 'itemName', width: 28 },
    { header: 'Item ID', key: 'itemId', width: 24 },
    { header: 'Qty', key: 'stackSize', width: 7 },
    { header: 'Buy Price', key: 'buyPrice', width: 14 },
    { header: 'Sell Price', key: 'sellPrice', width: 14 },
    { header: 'Buy Unit', key: 'buyUnit', width: 13 },
    { header: 'Sell Unit', key: 'sellUnit', width: 13 },
    { header: 'Sell / Buy %', key: 'marginPct', width: 14 },
    { header: 'Page', key: 'page', width: 7 },
    { header: 'Raw Lore', key: 'rawLore', width: 48 },
  ];

  for (const r of rows) {
    const buyUnit = r.buyPrice !== null && r.stackSize > 0 ? Math.round((r.buyPrice / r.stackSize) * 100) / 100 : null;
    const sellUnit = r.sellPrice !== null && r.stackSize > 0 ? Math.round((r.sellPrice / r.stackSize) * 100) / 100 : null;
    const marginPct = r.buyPrice && r.sellPrice !== null ? Math.round((r.sellPrice / r.buyPrice) * 1000) / 10 : null;
    allSheet.addRow({
      category: r.category,
      itemName: r.itemName,
      itemId: r.itemId,
      stackSize: r.stackSize,
      buyPrice: r.buyPrice !== null ? r.buyPrice : (r.buyText || '—'),
      sellPrice: r.sellPrice !== null ? r.sellPrice : (r.sellText || '—'),
      buyUnit: buyUnit !== null ? buyUnit : '—',
      sellUnit: sellUnit !== null ? sellUnit : '—',
      marginPct: marginPct !== null ? `${marginPct}%` : '—',
      page: r.page,
      rawLore: r.rawLore,
    });
  }
  styleHeaderRow(allSheet);

  // Sheet 2: Summary
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Category', key: 'category', width: 26 },
    { header: 'Items Found', key: 'count', width: 14 },
    { header: 'With Buy Price', key: 'buyCount', width: 16 },
    { header: 'With Sell Price', key: 'sellCount', width: 16 },
    { header: 'Pages Scanned', key: 'pages', width: 15 },
  ];
  for (const cat of categories) {
    const catRows = rows.filter((r) => r.category === cat.name);
    summarySheet.addRow({
      category: cat.name,
      count: catRows.length,
      buyCount: catRows.filter((r) => r.buyPrice !== null).length,
      sellCount: catRows.filter((r) => r.sellPrice !== null).length,
      pages: cat.pagesScanned || 1,
    });
  }
  styleHeaderRow(summarySheet);

  // Separate sheet per category
  for (const cat of categories) {
    const catRows = rows.filter((r) => r.category === cat.name);
    if (catRows.length === 0) continue;
    const sheetName = sanitizeSheetName(cat.name, usedSheets);
    const sheet = workbook.addWorksheet(sheetName);
    sheet.columns = [
      { header: 'Item Name', key: 'itemName', width: 28 },
      { header: 'Item ID', key: 'itemId', width: 24 },
      { header: 'Qty', key: 'stackSize', width: 7 },
      { header: 'Buy Price', key: 'buyPrice', width: 14 },
      { header: 'Sell Price', key: 'sellPrice', width: 14 },
      { header: 'Page', key: 'page', width: 7 },
      { header: 'Raw Lore', key: 'rawLore', width: 48 },
    ];
    for (const r of catRows) {
      sheet.addRow({
        itemName: r.itemName,
        itemId: r.itemId,
        stackSize: r.stackSize,
        buyPrice: r.buyPrice !== null ? r.buyPrice : (r.buyText || '—'),
        sellPrice: r.sellPrice !== null ? r.sellPrice : (r.sellText || '—'),
        page: r.page,
        rawLore: r.rawLore,
      });
    }
    styleHeaderRow(sheet);
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

async function openShopMainMenu(bot, shopCommand = '/shop') {
  if (bot.currentWindow) {
    try {
      bot.closeWindow(bot.currentWindow);
    } catch {
      // ignore
    }
    await sleep(300);
  }
  const winPromise = waitForWindowOpen(bot, 8000);
  bot.chat(shopCommand);
  const win = await winPromise;
  await sleep(450);
  return win;
}

async function debugShopMenu(bot, shopCommand = '/shop') {
  const win = await openShopMainMenu(bot, shopCommand);
  const containerSize = win.inventoryStart || win.slots.length;
  const title = extractChatText(win.title);
  const lines = [`Title: ${title || '(none)'}`, `Slots: ${containerSize}`];

  let shown = 0;
  for (let i = 0; i < containerSize; i++) {
    const item = win.slots[i];
    if (!item || isFillerItem(item)) continue;
    const display = getItemDisplayName(item);
    const lore = getItemLoreLines(item);
    lines.push(`[${i}] ${display} (${item.name}) | lore: ${lore.slice(0, 3).join(' / ') || '(none)'}`);
    shown += 1;
    if (shown >= 24) {
      lines.push('... (truncated)');
      break;
    }
  }

  try {
    bot.closeWindow(win);
  } catch {
    // ignore
  }
  return lines.join('\n');
}

async function exportEconomyShop(bot, { shopCommand = '/shop', onProgress } = {}) {
  const mainWin = await openShopMainMenu(bot, shopCommand);
  const mainSize = mainWin.inventoryStart || mainWin.slots.length;

  const categories = [];
  for (let i = 0; i < mainSize; i++) {
    const item = mainWin.slots[i];
    if (isFillerItem(item)) continue;
    if (isNavigationItem(item, i, mainSize)) continue;
    const name = getItemDisplayName(item) || item.displayName || item.name;
    if (!name) continue;
    categories.push({ slot: i, name: stripColorCodes(name), itemId: item.name, pagesScanned: 0 });
  }

  if (categories.length === 0) {
    try {
      bot.closeWindow(mainWin);
    } catch {
      // ignore
    }
    throw new Error('No shop categories found in /shop menu. Try /shopdebug to inspect the menu layout.');
  }

  const allRows = [];
  const seenGlobal = new Set();

  for (let ci = 0; ci < categories.length; ci++) {
    const cat = categories[ci];
    if (onProgress) {
      onProgress(`Scanning category ${ci + 1}/${categories.length}: ${cat.name}`);
    }

    // Re-open main menu cleanly for each category (except first which is already open)
    let currentWin = ci === 0 ? mainWin : await openShopMainMenu(bot, shopCommand);
    const beforeCatSig = getContainerSignature(currentWin);

    try {
      await bot.clickWindow(cat.slot, 0, 0);
    } catch (err) {
      console.warn(`[Shop] Failed to click category ${cat.name} (slot ${cat.slot}):`, err.message);
      continue;
    }

    currentWin = await waitForWindowChange(bot, beforeCatSig, 5000);
    await sleep(450);

    const visitedPageSigs = new Set();
    let page = 1;

    while (currentWin && page <= 30) {
      const pageSig = getContainerSignature(currentWin);
      if (visitedPageSigs.has(pageSig)) break;
      visitedPageSigs.add(pageSig);
      cat.pagesScanned = page;

      const size = currentWin.inventoryStart || currentWin.slots.length;
      for (let slot = 0; slot < size; slot++) {
        const item = currentWin.slots[slot];
        if (isFillerItem(item)) continue;
        if (isNavigationItem(item, slot, size)) continue;

        const itemName = getItemDisplayName(item) || item.displayName || item.name;
        const loreLines = getItemLoreLines(item);
        const { buyPrice, buyText, sellPrice, sellText } = parseBuySellFromLore(loreLines);
        const dedupeKey = `${cat.name}|${page}|${slot}|${item.name}|${itemName}`;
        if (seenGlobal.has(dedupeKey)) continue;
        seenGlobal.add(dedupeKey);

        allRows.push({
          category: cat.name,
          itemName,
          itemId: item.name,
          stackSize: item.count || 1,
          buyPrice,
          buyText,
          sellPrice,
          sellText,
          page,
          rawLore: loreLines.join(' | '),
        });
      }

      const nextSlot = findNextPageSlot(currentWin);
      if (nextSlot === -1) break;

      await sleep(450);
      try {
        await bot.clickWindow(nextSlot, 0, 0);
      } catch {
        break;
      }
      const nextWin = await waitForWindowChange(bot, pageSig, 4500);
      if (!nextWin || getContainerSignature(nextWin) === pageSig) break;
      currentWin = nextWin;
      page += 1;
    }

    await sleep(350);
  }

  if (bot.currentWindow) {
    try {
      bot.closeWindow(bot.currentWindow);
    } catch {
      // ignore
    }
  }

  const buffer = await buildExcelBuffer(allRows, categories);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `shop-prices-${stamp}.xlsx`;

  return {
    buffer,
    filename,
    stats: {
      categories: categories.length,
      items: allRows.length,
      withBuyPrice: allRows.filter((r) => r.buyPrice !== null).length,
      withSellPrice: allRows.filter((r) => r.sellPrice !== null).length,
    },
  };
}

module.exports = {
  extractChatText,
  parsePriceNumber,
  parseBuySellFromLore,
  buildExcelBuffer,
  debugShopMenu,
  exportEconomyShop,
};
