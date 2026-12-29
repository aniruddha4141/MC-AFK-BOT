# Minecraft 1.20.1 AFK Bot + Telegram Bridge

A lightweight Node.js bot using [Mineflayer](https://github.com/PrismarineJS/mineflayer) and [grammY](https://grammy.dev/) that:

- Joins a Minecraft **1.20.1** server using your chosen username and server IP:port
- Automatically runs `/login <password>` after spawning
- Automatically runs `/afk` after logging in and stays online
- Auto-reconnects with exponential backoff if kicked or disconnected (until you send `/disconnect`)
- Forwards all Minecraft server chat to your **Telegram** chat
- Lets you send messages from Telegram directly into Minecraft chat as your bot username
- Lets you run Minecraft commands (`/cmd <command>`) and control the bot from Telegram
- Exposes an HTTP health check endpoint on `$PORT` (default `8080`) for cloud hosting

## Telegram Commands

| Command | Description |
| --- | --- |
| `/start` | Welcome message & shows your Chat ID if not paired yet |
| `/help` | List all available commands |
| `/status` | Bot state, server, username, version, uptime, health, food, position |
| `/connect <ip> [port] [username]` | Join or switch to a server (saved to `data/state.json`) |
| `/setuser <username>` | Change Minecraft username and reconnect |
| `/setpass <password>` | Save `/login` password (attempts to delete your Telegram message) |
| `/login [password]` | Manually send `/login` to the server |
| `/afk` | Send `/afk` command to the server |
| `/cmd <command>` | Run any Minecraft command (e.g. `/cmd home`, `/cmd list`) |
| `/screenshot` | Capture a 3D POV PNG screenshot of what the bot sees (alias: `/screenshop`) |
| `/timer` | Set auto disconnect/reconnect timers (e.g. `/timer 3h 30m`, `/timer 3h at 06:00`, `/timer off`) |
| `/autoeat [on\|off\|1-19]` | View or toggle auto-eating safe food from inventory & set hunger threshold |
| `/eat` | Eat a safe food item from inventory right now |
| `/armor [auto on\|off]` | Equip best armor from inventory & view equipped slots |
| `/build` | Upload a `.litematic` file in Telegram and build it in survival (`start [x y z]`, `materials`, `status`, `pause`, `resume`, `stop`, `cleanup`) |
| `/otp` | Get a 6-digit OTP to log in to the 2D/3D Web Builder Studio on your bot URL (alias: `/web`) |
| `/claim` | Set land claim bounds (`/claim <x1> <z1> <x2> <z2>`, `check`, `clear`) — warns with exact expansion blocks/directions if a build exceeds your claim |
| `/bypassclaim on\|off` | Allow building on free/unclaimed land (bypasses claim bounds check) |
| `/defense on\|off` | Toggle self-defense against mobs & players who hit the bot |
| `/players` | List online players |
| `/chat on\|off` | Toggle full server chat forwarding (mentions & `/msg` private messages always forward) |
| `/reconnect` | Reconnect immediately |
| `/disconnect` | Disconnect and pause auto-reconnect |
| *plain text (no `/`)* | Sent directly to Minecraft chat as your bot username |

## Local Quick Start

1. Copy `.env.example` to `.env` and fill in your values:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the bot:
   ```bash
   npm start
   ```
4. Message your Telegram bot `/start` to get your **Chat ID**, set `TELEGRAM_ALLOWED_CHAT_ID` in `.env`, and restart.

## Cloud Hosting Options (24/7 Always-On)

Because a Minecraft AFK bot maintains a **persistent TCP connection** and **Telegram long polling**, you need an **always-on** host (a server that does **not** scale to zero when idle):

### Option 1: Google Cloud Compute Engine (`e2-micro` VM — Recommended for Free/Low Cost)
A tiny Linux VM runs 24/7 smoothly with Docker:
```bash
docker build -t mc-afk-bot .
docker run -d --name mc-afk-bot --restart unless-stopped \
  --env-file .env \
  -p 8080:8080 \
  mc-afk-bot
```
Or run directly with Node.js + `pm2` / `systemd`.

### Option 2: Google Cloud Run (Billed Project Required for 24/7)
On a **billed** GCP project (BYOP), you can keep 1 instance always alive:
- `--min-instances=1`
- `--no-cpu-throttling` (CPU always allocated so the Minecraft socket stays alive)
- Store `TELEGRAM_BOT_TOKEN` and `MC_LOGIN_PASSWORD` in Secret Manager (`--set-secrets`)

*(Note: Free Starter Tier Cloud Run scales to zero when no HTTP requests arrive, so it will disconnect the bot after inactivity.)*

### Option 3: Render Free Web Service (No Card + Auto Prompt for Credentials)
This repo includes both:
- **`render.yaml`** (Render Blueprint): In Render, click **New + → Blueprint**, select this repo, and Render will automatically prompt you to enter `MC_HOST`, `MC_USERNAME`, `MC_LOGIN_PASSWORD`, `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_ALLOWED_CHAT_ID` during setup — while pre-filling defaults like `MC_VERSION=1.20.1`, `MC_PORT=25565`, `AUTO_AFK=true`, and `AUTO_RECONNECT=true`.
- **`.env.example`**: If you create a standard Web Service instead, click **Environment → Add from .env** in Render and paste the contents of `.env.example` with your values filled in.

Pair it with a free cron/uptime pinger (e.g. **cron-job.org** or **UptimeRobot**) sending `GET https://<your-service>.onrender.com/health` every 5–10 minutes to help prevent idle sleep.

### Option 4: Other Always-On Hosts (Docker Ready)
This repo includes a production `Dockerfile`, so you can deploy directly to any Docker host (Railway, Fly.io, Render Background Worker, or any VPS) and set the environment variables from `.env.example`.
