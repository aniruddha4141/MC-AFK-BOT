const ExcelJS = require('exceljs');

const FILLER_REGEX = /(stained_glass_pane|glass_pane|black_glass|gray_glass|air|barrier)$/i;
const NAV_NAME_REGEX = /^(close|exit|back|return|go\s*back|previous\s*page|prev\s*page|next\s*page|main\s*menu|search|sort|page\s*\d+|your\s*balance|balance|money|player\s*info|info)$/i;
const NEXT_PAGE_REGEX = /(next\s*page|^next$|page\s*\d+\s*→|→|▶|»)/i;
const PREV_PAGE_REGEX = /(prev(ious)?\s*page|^prev(ious)?$|←|◀|«)/i;
const BACK_OR_CLOSE_REGEX = /(^back$|^return$|main\s*menu|^close$|^exit$|go\s*back|previous\s*menu)/i;
const USAGE_LINE_REGEX = /(usage:|left\s*click|right\s*click|shift\s*\+|click\s+to\s+(open|buy|sell))/i;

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

function parsePriceLine(text) {
  const clean = stripColorCodes(text).trim();
  if (!clean) return { price: null, text: '' };
  if (/(cannot\s+be\s+bought|not\s+buyable|cannot\s+buy|can'?t\s+buy)/i.test(clean)) {
    return { price: null, text: 'Not buyable' };
  }
  if (/(cannot\s+be\s+sold|not\s+sellable|cannot\s+sell|can'?t\s+sell)/i.test(clean)) {
    return { price: null, text: 'Cannot be sold' };
  }
  if (/(disabled|unavailable|^none$|^n\/a$)/i.test(clean)) {
    return { price: null, text: clean };
  }
  const parsed = parsePriceNumber(clean);
  if (parsed !== null) {
    return { price: parsed, text: clean.replace(/^[■•\-*\s]+/, '').trim() };
  }
  return { price: null, text: '' };
}

function parseBuySellFromLore(loreLines) {
  let buyPrice = null;
  let buyText = '';
  let sellPrice = null;
  let sellText = '';

  const lines = (loreLines || []).map((l) => stripColorCodes(l).trim()).filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Skip usage/instruction footer lines ("Left click to buy", "Right click to sell", etc.)
    if (USAGE_LINE_REGEX.test(line)) continue;

    // Match BUY label (either "Buy Price" followed by value on NEXT line, OR "Buy: $100" on SAME line)
    if (buyPrice === null && !buyText && /\bbuy(?:\s*price)?\b/i.test(line)) {
      const sameLineAfter = line.includes(':') ? line.split(':').slice(1).join(':').trim() : '';
      if (sameLineAfter) {
        const res = parsePriceLine(sameLineAfter);
        buyPrice = res.price;
        buyText = res.text;
      } else {
        // Inline without colon, e.g. "Buy $100"
        const inlineRes = parsePriceLine(line);
        if (inlineRes.price !== null || inlineRes.text) {
          buyPrice = inlineRes.price;
          buyText = inlineRes.text;
        } else if (i + 1 < lines.length && !USAGE_LINE_REGEX.test(lines[i + 1])) {
          // Value is on the NEXT line (e.g. "Buy Price" -> "■ $5.85")
          const nextRes = parsePriceLine(lines[i + 1]);
          buyPrice = nextRes.price;
          buyText = nextRes.text;
          if (buyPrice !== null || buyText) i += 1;
        }
      }
      continue;
    }

    // Match SELL label (either "Sell Price" followed by value on NEXT line, OR "Sell: $25" on SAME line)
    if (sellPrice === null && !sellText && /\bsell(?:\s*price)?\b/i.test(line)) {
      const sameLineAfter = line.includes(':') ? line.split(':').slice(1).join(':').trim() : '';
      if (sameLineAfter) {
        const res = parsePriceLine(sameLineAfter);
        sellPrice = res.price;
        sellText = res.text;
      } else {
        const inlineRes = parsePriceLine(line);
        if (inlineRes.price !== null || inlineRes.text) {
          sellPrice = inlineRes.price;
          sellText = inlineRes.text;
        } else if (i + 1 < lines.length && !USAGE_LINE_REGEX.test(lines[i + 1])) {
          const nextRes = parsePriceLine(lines[i + 1]);
          sellPrice = nextRes.price;
          sellText = nextRes.text;
          if (sellPrice !== null || sellText) i += 1;
        }
      }
    }
  }

  return { buyPrice, buyText, sellPrice, sellText };
}

function hasShopPriceLore(loreLines) {
  if (!Array.isArray(loreLines) || loreLines.length === 0) return false;
  return loreLines.some((l) => /\b(buy\s*price|sell\s*price|cannot\s+be\s+sold|cannot\s+be\s+bought|left\s*click\s*to\s*buy|right\s*click\s*to\s*sell)\b/i.test(l));
}

function isFillerItem(item) {
  if (!item || !item.name || item.name === 'air') return true;
  if (item.name === 'barrier') return true;
  if (FILLER_REGEX.test(item.name)) {
    const display = getItemDisplayName(item);
    if (!display || display === item.displayName || display.trim() === '') return true;
  }
  return false;
}

function isNavigationItem(item, slotIndex, containerSize) {
  if (!item) return true;
  const display = getItemDisplayName(item).trim();
  const lore = getItemLoreLines(item).join(' ');
  if (NEXT_PAGE_REGEX.test(display) || PREV_PAGE_REGEX.test(display) || BACK_OR_CLOSE_REGEX.test(display)) {
    return true;
  }
  if (NAV_NAME_REGEX.test(display)) return true;

  const bottomRowStart = Math.max(0, containerSize - 9);
  if (slotIndex >= bottomRowStart) {
    if (
      item.name === 'barrier' ||
      item.name === 'player_head' ||
      item.name === 'nether_star' ||
      item.name === 'sunflower' ||
      item.name === 'compass' ||
      item.name === 'hopper' ||
      item.name === 'oak_door' ||
      item.name.includes('arrow') ||
      BACK_OR_CLOSE_REGEX.test(lore) ||
      NEXT_PAGE_REGEX.test(lore) ||
      PREV_PAGE_REGEX.test(lore)
    ) {
      return true;
    }
  }
  return false;
}

function findNextPageSlot(window) {
  if (!window || !Array.isArray(window.slots)) return -1;
  const containerSize = window.inventoryStart || window.slots.length;
  const bottomRowStart = Math.max(0, containerSize - 9);

  // Only click a slot that clearly says Next Page / → / ▶ / » (and NOT Back / Close / Previous)
  for (let i = bottomRowStart; i < containerSize; i++) {
    const item = window.slots[i];
    if (!item || isFillerItem(item)) continue;
    const display = getItemDisplayName(item).trim();
    const lore = getItemLoreLines(item).join(' ');
    if (BACK_OR_CLOSE_REGEX.test(display) || PREV_PAGE_REGEX.test(display)) continue;
    if (NEXT_PAGE_REGEX.test(display) || /next\s*page/i.test(lore)) {
      return i;
    }
  }
  return -1;
}

function getContainerSignature(window) {
  if (!window || !Array.isArray(window.slots)) return '';
  const containerSize = window.inventoryStart || window.slots.length;
  const title = extractChatText(window.title);
  const parts = [`TITLE:${title}`];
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

async function waitForWindowChange(bot, prevSignature, timeoutMs = 5500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const win = bot.currentWindow;
    if (win) {
      const sig = getContainerSignature(win);
      if (sig && sig !== prevSignature) {
        await sleep(500);
        return bot.currentWindow || win;
      }
    }
    await sleep(160);
  }
  return null;
}

async function openShopMainMenu(bot, shopCommand = '/shop') {
  if (bot.currentWindow) {
    try {
      bot.closeWindow(bot.currentWindow);
    } catch {
      // ignore
    }
    await sleep(400);
  }
  const winPromise = waitForWindowOpen(bot, 8000);
  bot.chat(shopCommand);
  const win = await winPromise;
  await sleep(650);
  return bot.currentWindow || win;
}

async function openByPath(bot, shopCommand, slotPath) {
  let win = await openShopMainMenu(bot, shopCommand);
  for (const slot of slotPath) {
    const beforeSig = getContainerSignature(win);
    await bot.clickWindow(slot, 0, 0);
    const nextWin = await waitForWindowChange(bot, beforeSig, 5500);
    if (!nextWin) {
      return null;
    }
    win = nextWin;
    await sleep(300);
  }
  return win;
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

function formatPriceCell(price, text) {
  if (price !== null && price !== undefined) return price;
  return text || '—';
}

async function buildExcelBuffer(rows, categories) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'MC-AFK Bot';
  workbook.created = new Date();

  const usedSheets = new Set(['all items', 'summary']);

  // Sheet 1: All Items
  const allSheet = workbook.addWorksheet('All Items');
  allSheet.columns = [
    { header: 'Category', key: 'category', width: 26 },
    { header: 'Item Name', key: 'itemName', width: 28 },
    { header: 'Item ID', key: 'itemId', width: 24 },
    { header: 'Qty', key: 'stackSize', width: 7 },
    { header: 'Buy Price', key: 'buyPrice', width: 15 },
    { header: 'Sell Price', key: 'sellPrice', width: 15 },
    { header: 'Buy Unit', key: 'buyUnit', width: 13 },
    { header: 'Sell Unit', key: 'sellUnit', width: 13 },
    { header: 'Sell / Buy %', key: 'marginPct', width: 14 },
    { header: 'Page', key: 'page', width: 7 },
    { header: 'Raw Lore', key: 'rawLore', width: 52 },
  ];

  for (const r of rows) {
    const buyUnit = r.buyPrice !== null && r.stackSize > 0 ? Math.round((r.buyPrice / r.stackSize) * 100) / 100 : null;
    const sellUnit = r.sellPrice !== null && r.stackSize > 0 ? Math.round((r.sellPrice / r.stackSize) * 100) / 100 : null;
    const marginPct = r.buyPrice && r.sellPrice !== null ? Math.round((r.sellPrice / r.buyPrice) * 1000) / 10 : null;
    const row = allSheet.addRow({
      category: r.category,
      itemName: r.itemName,
      itemId: r.itemId,
      stackSize: r.stackSize,
      buyPrice: formatPriceCell(r.buyPrice, r.buyText),
      sellPrice: formatPriceCell(r.sellPrice, r.sellText),
      buyUnit: buyUnit !== null ? buyUnit : '—',
      sellUnit: sellUnit !== null ? sellUnit : '—',
      marginPct: marginPct !== null ? `${marginPct}%` : '—',
      page: r.page,
      rawLore: r.rawLore,
    });
    if (r.buyPrice !== null) row.getCell('buyPrice').numFmt = '$#,##0.00';
    if (r.sellPrice !== null) row.getCell('sellPrice').numFmt = '$#,##0.00';
    if (buyUnit !== null) row.getCell('buyUnit').numFmt = '$#,##0.00';
    if (sellUnit !== null) row.getCell('sellUnit').numFmt = '$#,##0.00';
  }
  styleHeaderRow(allSheet);

  // Sheet 2: Summary
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Category', key: 'category', width: 30 },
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

  // One sheet per category / sub-category
  for (const cat of categories) {
    const catRows = rows.filter((r) => r.category === cat.name);
    if (catRows.length === 0) continue;
    const shortName = cat.sheetLabel || cat.name.split('>').pop().trim();
    const sheetName = sanitizeSheetName(shortName, usedSheets);
    const sheet = workbook.addWorksheet(sheetName);
    sheet.columns = [
      { header: 'Item Name', key: 'itemName', width: 28 },
      { header: 'Item ID', key: 'itemId', width: 24 },
      { header: 'Qty', key: 'stackSize', width: 7 },
      { header: 'Buy Price', key: 'buyPrice', width: 15 },
      { header: 'Sell Price', key: 'sellPrice', width: 15 },
      { header: 'Buy Unit', key: 'buyUnit', width: 13 },
      { header: 'Sell Unit', key: 'sellUnit', width: 13 },
      { header: 'Page', key: 'page', width: 7 },
    ];
    for (const r of catRows) {
      const buyUnit = r.buyPrice !== null && r.stackSize > 0 ? Math.round((r.buyPrice / r.stackSize) * 100) / 100 : null;
      const sellUnit = r.sellPrice !== null && r.stackSize > 0 ? Math.round((r.sellPrice / r.stackSize) * 100) / 100 : null;
      const row = sheet.addRow({
        itemName: r.itemName,
        itemId: r.itemId,
        stackSize: r.stackSize,
        buyPrice: formatPriceCell(r.buyPrice, r.buyText),
        sellPrice: formatPriceCell(r.sellPrice, r.sellText),
        buyUnit: buyUnit !== null ? buyUnit : '—',
        sellUnit: sellUnit !== null ? sellUnit : '—',
        page: r.page,
      });
      if (r.buyPrice !== null) row.getCell('buyPrice').numFmt = '$#,##0.00';
      if (r.sellPrice !== null) row.getCell('sellPrice').numFmt = '$#,##0.00';
      if (buyUnit !== null) row.getCell('buyUnit').numFmt = '$#,##0.00';
      if (sellUnit !== null) row.getCell('sellUnit').numFmt = '$#,##0.00';
    }
    styleHeaderRow(sheet);
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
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
    lines.push(`[${i}] ${display} (${item.name}) | lore: ${lore.slice(0, 4).join(' / ') || '(none)'}`);
    shown += 1;
    if (shown >= 30) {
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

function classifyMenuSlots(window) {
  const size = window.inventoryStart || window.slots.length;
  const items = [];
  const subCategories = [];

  for (let slot = 0; slot < size; slot++) {
    const item = window.slots[slot];
    if (isFillerItem(item)) continue;
    if (isNavigationItem(item, slot, size)) continue;

    const itemName = getItemDisplayName(item) || item.displayName || item.name;
    const loreLines = getItemLoreLines(item);
    const { buyPrice, buyText, sellPrice, sellText } = parseBuySellFromLore(loreLines);
    const looksLikeShopItem = buyPrice !== null || sellPrice !== null || Boolean(buyText) || Boolean(sellText) || hasShopPriceLore(loreLines);

    if (looksLikeShopItem) {
      items.push({
        slot,
        itemName: stripColorCodes(itemName),
        itemId: item.name,
        stackSize: item.count || 1,
        buyPrice,
        buyText,
        sellPrice,
        sellText,
        rawLore: loreLines.join(' | '),
      });
    } else {
      subCategories.push({
        slot,
        name: stripColorCodes(itemName),
        itemId: item.name,
      });
    }
  }

  return { items, subCategories };
}

async function exportEconomyShop(bot, { shopCommand = '/shop', onProgress } = {}) {
  const mainWin = await openShopMainMenu(bot, shopCommand);
  const mainSize = mainWin.inventoryStart || mainWin.slots.length;
  const mainSig = getContainerSignature(mainWin);

  // Queue of menus to visit: { label, sheetLabel, slotPath, depth }
  const queue = [];
  for (let i = 0; i < mainSize; i++) {
    const item = mainWin.slots[i];
    if (isFillerItem(item)) continue;
    if (isNavigationItem(item, i, mainSize)) continue;
    const name = stripColorCodes(getItemDisplayName(item) || item.displayName || item.name);
    if (!name) continue;
    queue.push({
      label: name,
      sheetLabel: name,
      slotPath: [i],
      depth: 1,
    });
  }

  if (queue.length === 0) {
    try {
      bot.closeWindow(mainWin);
    } catch {
      // ignore
    }
    throw new Error('No shop categories found in /shop menu. Try /shopdebug to inspect the menu layout.');
  }

  const allRows = [];
  const categoryStats = [];
  const visitedMenuSigs = new Set([mainSig]);
  const seenItemKeys = new Set();

  let firstCategory = true;
  let processed = 0;

  while (queue.length > 0 && processed < 60) {
    const node = queue.shift();
    processed += 1;

    if (onProgress) {
      onProgress(`Scanning ${node.label} (${processed}/${processed + queue.length})...`);
    }

    let currentWin = null;
    if (firstCategory && node.slotPath.length === 1) {
      firstCategory = false;
      const beforeSig = getContainerSignature(mainWin);
      try {
        await bot.clickWindow(node.slotPath[0], 0, 0);
      } catch (err) {
        console.warn(`[Shop] Click failed for ${node.label}:`, err.message);
        continue;
      }
      currentWin = await waitForWindowChange(bot, beforeSig, 5500);
    } else {
      firstCategory = false;
      try {
        currentWin = await openByPath(bot, shopCommand, node.slotPath);
      } catch (err) {
        console.warn(`[Shop] Failed opening ${node.label}:`, err.message);
        continue;
      }
    }

    if (!currentWin) {
      console.warn(`[Shop] Menu did not change for ${node.label}, skipping.`);
      continue;
    }

    const menuFirstSig = getContainerSignature(currentWin);
    if (visitedMenuSigs.has(menuFirstSig)) {
      continue;
    }
    visitedMenuSigs.add(menuFirstSig);

    const catStat = { name: node.label, sheetLabel: node.sheetLabel, pagesScanned: 0 };
    const visitedPageSigs = new Set();
    let page = 1;
    let foundAnyItems = false;

    while (currentWin && page <= 30) {
      const pageSig = getContainerSignature(currentWin);
      if (visitedPageSigs.has(pageSig)) break;
      visitedPageSigs.add(pageSig);
      catStat.pagesScanned = page;

      const { items, subCategories } = classifyMenuSlots(currentWin);

      // If this menu contains ONLY sub-categories (like "Blocks & Building" -> Woods, Stones, Natural Blocks, Decorative Blocks)
      if (items.length === 0 && subCategories.length > 0 && page === 1 && node.depth < 3) {
        for (const sub of subCategories) {
          queue.push({
            label: `${node.label} > ${sub.name}`,
            sheetLabel: sub.name,
            slotPath: [...node.slotPath, sub.slot],
            depth: node.depth + 1,
          });
        }
        break;
      }

      if (items.length > 0) {
        foundAnyItems = true;
        for (const it of items) {
          const dedupeKey = `${node.label}|${page}|${it.slot}|${it.itemId}|${it.itemName}`;
          if (seenItemKeys.has(dedupeKey)) continue;
          seenItemKeys.add(dedupeKey);
          allRows.push({
            category: node.label,
            itemName: it.itemName,
            itemId: it.itemId,
            stackSize: it.stackSize,
            buyPrice: it.buyPrice,
            buyText: it.buyText,
            sellPrice: it.sellPrice,
            sellText: it.sellText,
            page,
            rawLore: it.rawLore,
          });
        }
      }

      // Check for an explicit Next Page button (never clicks Back/Close arrows)
      const nextSlot = findNextPageSlot(currentWin);
      if (nextSlot === -1) break;

      await sleep(500);
      try {
        await bot.clickWindow(nextSlot, 0, 0);
      } catch {
        break;
      }
      const nextWin = await waitForWindowChange(bot, pageSig, 5000);
      if (!nextWin || getContainerSignature(nextWin) === pageSig) break;
      currentWin = nextWin;
      page += 1;
    }

    if (foundAnyItems) {
      categoryStats.push(catStat);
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

  const buffer = await buildExcelBuffer(allRows, categoryStats);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `shop-prices-${stamp}.xlsx`;

  return {
    buffer,
    filename,
    stats: {
      categories: categoryStats.length,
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
  hasShopPriceLore,
  classifyMenuSlots,
  findNextPageSlot,
  buildExcelBuffer,
  debugShopMenu,
  exportEconomyShop,
};
