# meridite

**meridite** is the **signaling server** for [Rove](../Meridian), a peer-to-peer
file-transfer app. It is a *matchmaker*, nothing more.

- It introduces two devices to each other so they can open a **direct WebRTC**
  connection.
- **It never sees your files.** No file data passes through it. No database. No
  tracking. No accounts.
- Rooms are ephemeral, in-memory, and disappear when the devices disconnect.

## How it works

1. **Sender** opens a room with a short code (`create-room`).
2. **Receiver** joins that room with the same code (`join-room`).
3. The server relays **WebRTC** `offer` / `answer` / `candidate` messages
   between the two peers.
4. The peers connect directly (STUN/ICE). The server is then out of the way.
   (Rove itself verifies file integrity end-to-end; the server can't.)

## Event contract

Client → server: `create-room`, `join-room`, `leave-room`, `offer`, `answer`,
`candidate` (each `{ code, ... }`; `code` is normalized uppercase, non-alnum
stripped).

Server → client: `room-created`, `receiver-joined`, `receiver-left`,
`room-not-found`, `room-full`, `offer`, `answer`, `candidate`.

Rooms hold at most `MAX_ROOM_SIZE` (default **2**) peers.

## Liveness

- `GET /alive` → `200 "ok"`
- `GET /health` → `200 { "status": "ok", "uptime": <seconds> }`

## Keep-alive on Render (spin-down after 15 minutes)

Render free services spin down after ~15 minutes with no inbound traffic. Two
layers are provided:

1. **In-app self-ping** (`startKeepAlive`): every `KEEP_ALIVE_MS` (default
   **15 min**) the server requests its own `/alive`. Disable with
   `KEEP_ALIVE=false`. Self URL from `RENDER_EXTERNAL_URL` / `PUBLIC_URL`.
2. **External cron**: `render.yaml` defines a Render **Cron Job**
   `meridite-keepalive`, schedule `*/15 * * * *`, running
   `node cron/keep-alive.mjs` with `TARGET_URL=https://meridite.onrender.com`.
   The script (`cron/keep-alive.mjs`, no dependencies) hits `/alive` and exits
   non-zero on failure. Set `KEEP_ALIVE=false` on the web service if you rely
   only on the cron.

> Note: a *spun-down* instance can't ping itself; the external cron wakes it.
> The in-app ping keeps an already-running instance from going idle.

## Local development

```sh
npm install
npm run dev        # tsx, hot reload
# or
npm run build && npm start
```

Copy `.env.example` → `.env` and adjust.

## Deploy on Render

**Blueprint:** New → Blueprint → point at this repo (`render.yaml`). Or create a
**Web Service** manually:

- Build: `npm install && npm run build`
- Start: `npm start`
- Health check path: `/alive`

Then add a **Cron Job** service `*/15 * * * *` → `node cron/keep-alive.mjs`
with `TARGET_URL=https://meridite.onrender.com`. (The provided `render.yaml`
does all of this.)

## Docker

```sh
docker build -t meridite .
docker run -p 3000:3000 meridite
```

## Tech stack

Node.js · TypeScript · Express 5 · socket.io · `tsx`. No database.
