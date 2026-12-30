const { InlineKeyboard } = require('grammy');

const TELEGRAM_COMMANDS = [
  { command: 'start', description: 'Open interactive control panel' },
  { command: 'menu', description: 'Open interactive control panel' },
  { command: 'status', description: 'Live bot & server status' },
  { command: 'connect', description: 'Join server (/connect ip [port] [user])' },
  { command: 'disconnect', description: 'Disconnect from server' },
  { command: 'reconnect', description: 'Reconnect to server' },
  { command: 'setuser', description: 'Change Minecraft username' },
  { command: 'setpass', description: 'Save /login password' },
  { command: 'seturl', description: 'Set Render/Web Dashboard URL' },
  { command: 'afk', description: 'Send /afk command' },
  { command: 'login', description: 'Send /login command' },
  { command: 'screenshot', description: 'Capture bot POV screenshot' },
  { command: 'timer', description: 'Disconnect/reconnect timer' },
  { command: 'autoeat', description: 'Auto-eat settings & food list' },
  { command: 'eat', description: 'Eat safe food now' },
  { command: 'armor', description: 'Equip best armor & view slots' },
  { command: 'defense', description: 'Toggle self-defense' },
  { command: 'players', description: 'List online players' },
  { command: 'exportshop', description: 'Export /shop Buy & Sell prices to Excel' },
  { command: 'shopdebug', description: 'Inspect /shop GUI slots & lore' },
  { command: 'chat', description: 'Toggle full chat forwarding' },
  { command: 'cmd', description: 'Run any Minecraft command' },
  { command: 'otp', description: 'Get 6-digit OTP for Web Settings URL' },
  { command: 'help', description: 'Show all commands' },
];

function stateBadge(state) {
  if (state === 'connected') return '🟢 ONLINE';
  if (state === 'connecting') return '🟡 CONNECTING';
  if (state === 'reconnecting') return '🟠 RECONNECTING';
  return '🔴 OFFLINE';
}

function onOff(val) {
  return val ? '✅ ON' : '❌ OFF';
}

function formatBar(value, max = 20, width = 10) {
  const clamped = Math.max(0, Math.min(max, Math.round(value)));
  const filled = Math.round((clamped / max) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function buildMainMenu(status) {
  const s = status || {};
  const hasHp = s.connected && typeof s.health === 'number';
  const hasFood = s.connected && typeof s.food === 'number';

  const title = s.webUrl
    ? `🎮 *[Minecraft Control Panel](${s.webUrl})*`
    : `🎮 *Minecraft AFK Control Panel*`;

  const lines = [
    title,
    `Status: *${stateBadge(s.state)}*`,
    `Server: \`${s.server || 'Not set'}\` (\`${s.version || '1.20.1'}\`)`,
    `User: \`${s.username || 'Not set'}\` | Uptime: \`${s.uptime || '-'}\``,
  ];

  if (hasHp || hasFood) {
    lines.push(
      `❤️ HP: \`${hasHp ? `${s.health}/20` : '—/20'}\` ${hasHp ? `\`${formatBar(s.health)}\`` : ''}`,
      `🍗 Hunger: \`${hasFood ? `${s.food}/20` : '—/20'}\` ${hasFood ? `\`${formatBar(s.food)}\`` : ''}`
    );
  } else {
    lines.push(`❤️ HP: \`—/20\` | 🍗 Hunger: \`—/20\``);
  }

  if (s.connected) {
    const posStr = s.position ? ` | 📍 \`${s.position.x}, ${s.position.y}, ${s.position.z}\`` : '';
    lines.push(`👥 Players: \`${s.playerCount ?? 0}\`${posStr}`);
  }

  const t = s.timer || {};
  if (t.nextDisconnectIn) {
    lines.push(`⏱ Next Disconnect: \`${t.nextDisconnectIn}\` (${t.nextDisconnectAt})`);
  } else if (t.nextReconnectIn) {
    lines.push(`🔁 Next Reconnect: \`${t.nextReconnectIn}\` (${t.nextReconnectAt})`);
  }

  lines.push(
    '',
    `AFK: ${s.autoAfk ? '✅' : '❌'} · Rejoin: ${s.autoReconnect ? '✅' : '❌'} · Chat: ${s.chatForwarding ? '✅' : '❌'} · Eat: ${s.autoEat ? '✅' : '❌'} · Armor: ${s.autoArmor ? '✅' : '❌'} · Def: ${s.autoDefense ? '✅' : '❌'}`
  );

  const kb = new InlineKeyboard()
    .text('🔄 Refresh', 'ui:main')
    .text(s.connected ? '⏹ Disconnect' : '🔌 Connect', s.connected ? 'act:disconnect' : 'act:connect')
    .row()
    .text('💤 Send /afk', 'act:afk')
    .text('🔑 Send /login', 'act:login')
    .row()
    .text('📸 Screenshot', 'act:screenshot')
    .text('👥 Players', 'act:players')
    .row()
    .text('⚙️ Settings', 'ui:settings')
    .text('⏱ Timer', 'ui:timer')
    .row()
    .text('🍗 Eat Now', 'act:eat')
    .text('🛡 Equip Armor', 'act:armor')
    .row()
    .text('📊 Export Shop', 'act:exportshop')
    .text('🔐 Web OTP', 'act:otp')
    .row()
    .text('❓ Commands', 'ui:help');

  return {
    text: lines.join('\n'),
    reply_markup: kb,
  };
}

function buildSettingsMenu(configState) {
  const c = configState || {};
  const lines = [
    '⚙️ *Bot Settings*',
    'Tap any button below to toggle it live:',
    '',
    `• Auto-AFK: ${onOff(c.autoAfk)}`,
    `• Auto-Reconnect: ${onOff(c.autoReconnect)}`,
    `• Full Chat Forwarding: ${onOff(c.chatForwarding)} *(mentions & /msg always forward)*`,
    `• Auto-Eat Safe Food: ${onOff(c.autoEat)} *(threshold: ≤ ${c.autoEatThreshold || 14}/20)*`,
    `• Auto-Equip Best Armor: ${onOff(c.autoArmor)}`,
    `• Self-Defense: ${onOff(c.autoDefense)}`,
  ];

  const kb = new InlineKeyboard()
    .text(`Auto-AFK: ${c.autoAfk ? '✅' : '❌'}`, 'tog:autoAfk')
    .text(`Auto-Rejoin: ${c.autoReconnect ? '✅' : '❌'}`, 'tog:autoReconnect')
    .row()
    .text(`Full Chat: ${c.chatForwarding ? '✅' : '❌'}`, 'tog:chatForwarding')
    .text(`Auto-Eat: ${c.autoEat ? '✅' : '❌'}`, 'tog:autoEat')
    .row()
    .text(`Auto-Armor: ${c.autoArmor ? '✅' : '❌'}`, 'tog:autoArmor')
    .text(`Defense: ${c.autoDefense ? '✅' : '❌'}`, 'tog:autoDefense')
    .row()
    .text('« Back to Panel', 'ui:main');

  return {
    text: lines.join('\n'),
    reply_markup: kb,
  };
}

function buildTimerMenu(timerStatus) {
  const t = timerStatus || {};
  const lines = [
    '⏱ *Disconnect / Reconnect Timer*',
    `Disconnect After: \`${t.disconnectAfter || 'OFF'}\``,
    t.reconnectAfter
      ? `Reconnect After: \`${t.reconnectAfter}\``
      : t.reconnectAt
        ? `Reconnect At: \`${t.reconnectAt}\` (${t.timezone || 'Asia/Kolkata'})`
        : 'Reconnect: `OFF`',
    `Repeat Loop: *${t.loop ? 'ON' : 'OFF'}* | Timezone: \`${t.timezone || 'Asia/Kolkata'}\``,
  ];

  if (t.nextDisconnectIn) {
    lines.push(`Next Disconnect: \`${t.nextDisconnectIn}\` (${t.nextDisconnectAt})`);
  }
  if (t.nextReconnectIn) {
    lines.push(`Next Reconnect: \`${t.nextReconnectIn}\` (${t.nextReconnectAt})`);
  }

  lines.push('', '_Tap a quick preset or type `/timer 3h 30m` / `/timer 3h at 06:00`._');

  const kb = new InlineKeyboard()
    .text('1h Off', 'tm:1h')
    .text('3h Off', 'tm:3h')
    .text('6h Off', 'tm:6h')
    .row()
    .text('3h + 30m Break', 'tm:3h_30m')
    .text('6h + 1h Break', 'tm:6h_1h')
    .row()
    .text(`Loop: ${t.loop ? '✅ ON' : '❌ OFF'}`, 'tm:loop')
    .text('🗑 Clear Timer', 'tm:clear')
    .row()
    .text('« Back to Panel', 'ui:main');

  return {
    text: lines.join('\n'),
    reply_markup: kb,
  };
}

function buildHelpMenu() {
  const text = [
    '📋 *Available Commands*',
    '',
    '/menu - Open interactive button panel (also /start)',
    '/status - Show bot & server status',
    '/connect `<ip> [port] [username]` - Join or switch server',
    '/setuser `<username>` - Change Minecraft username',
    '/setpass `<password>` - Save `/login` password (delete msg after!)',
    '/login `[password]` - Send `/login` to server',
    '/afk - Send `/afk` command to server',
    '/cmd `<command>` - Run any Minecraft command',
    '/screenshot - Capture bot POV screenshot (alias: /screenshop)',
    '/timer - Disconnect/reconnect timer (e.g. `/timer 3h 30m`)',
    '/autoeat `[on|off|1-19]` - Auto-eat settings & food list',
    '/eat - Eat safe food right now',
    '/armor `[auto on|off]` - Equip best armor & view slots',
    '/defense `on|off` - Toggle self-defense',
    '/players - List online players',
    '/exportshop - Scrape EconomyShopGUI /shop prices to Excel (.xlsx)',
    '/shopdebug - Inspect /shop GUI slots & lore',
    '/chat `on|off` - Toggle full chat (mentions & `/msg` always forward)',
    '/otp - Get 6-digit OTP for Web Settings Dashboard',
    '/reconnect - Reconnect immediately',
    '/disconnect - Disconnect and pause auto-reconnect',
    '',
    '💬 *Tip:* Send plain text to chat in Minecraft, or type server commands like `/spawn`, `/home`, `/tpa` directly!',
  ].join('\n');

  const kb = new InlineKeyboard().text('« Back to Panel', 'ui:main');
  return { text, reply_markup: kb };
}

module.exports = {
  TELEGRAM_COMMANDS,
  buildMainMenu,
  buildSettingsMenu,
  buildTimerMenu,
  buildHelpMenu,
};
