/**
 * meridite — signaling server for the Rove peer-to-peer file transfer app.
 *
 * WHAT THIS SERVER DOES
 *   It is a *matchmaker*, nothing more. It introduces two devices to each other
 *   so they can open a direct WebRTC connection. It NEVER sees file data, and
 *   it keeps no database. Rooms are ephemeral, in-memory, and vanish when the
 *   peers disconnect.
 *
 * WHAT IT DOES NOT DO
 *   It does not relay or inspect files, store anything, or authenticate users.
 *
 * EVENT CONTRACT (unchanged; the Rove frontend depends on exactly this)
 *   client → server
 *     create-room  { code }                          open a room as the sender
 *     join-room    { code }                          join a room as the receiver
 *     leave-room   { code }                          leave a room
 *     offer        { code, offer }                   relay WebRTC offer
 *     answer       { code, answer }                  relay WebRTC answer
 *     candidate    { code, candidate }               relay WebRTC ICE candidate
 *   server → client
 *     room-created { code }                          room opened
 *     receiver-joined                                a receiver joined your room
 *     receiver-left                                  the other peer left/dropped
 *     room-not-found { code }                        no such room
 *     room-full    { code }                          room already has two peers
 *     offer        <offer>                           relayed WebRTC offer
 *     answer       <answer>                          relayed WebRTC answer
 *     candidate    <candidate>                       relayed WebRTC ICE candidate
 *
 * KEEP-ALIVE
 *   GET /alive and GET /health answer 200. On Render, a free service spins down
 *   after ~15 minutes idle; `startKeepAlive()` pings this instance every
 *   KEEP_ALIVE_MS (default 15 min) and `render.yaml` adds an external cron.
 */

import { createServer } from "node:http";
import cors from "cors";
import express, { type Request, type Response } from "express";
import { Server, type Socket } from "socket.io";

// --------------------------------------------------------------------------
// Types — own minimal shapes so we don't depend on DOM lib types in Node.
// --------------------------------------------------------------------------

/** A WebRTC session description (offer/answer). Opaque to the server. */
interface SessionDescription {
  type: string;
  sdp: string;
  [key: string]: unknown;
}

/** A WebRTC ICE candidate. Opaque to the server. */
interface IceCandidate {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
  [key: string]: unknown;
}

interface RoomEvent {
  code: string;
}

interface OfferEvent extends RoomEvent {
  offer: SessionDescription;
}
interface AnswerEvent extends RoomEvent {
  answer: SessionDescription;
}
interface CandidateEvent extends RoomEvent {
  candidate: IceCandidate;
}

// What the client may send us.
interface ClientToServerEvents {
  "create-room": (data: RoomEvent) => void;
  "join-room": (data: RoomEvent) => void;
  "leave-room": (data: RoomEvent) => void;
  offer: (data: OfferEvent) => void;
  answer: (data: AnswerEvent) => void;
  candidate: (data: CandidateEvent) => void;
}

// What we may send back.
interface ServerToClientEvents {
  "room-created": (data: RoomEvent) => void;
  "receiver-joined": () => void;
  "receiver-left": () => void;
  "room-not-found": (data: RoomEvent) => void;
  "room-full": (data: RoomEvent) => void;
  offer: (offer: SessionDescription) => void;
  answer: (answer: SessionDescription) => void;
  candidate: (candidate: IceCandidate) => void;
}

// --------------------------------------------------------------------------
// Config
// --------------------------------------------------------------------------

const PORT = readNumber(process.env.PORT, 3000);
/** A peer-to-peer room holds exactly two devices. */
const MAX_ROOM_SIZE = readNumber(process.env.MAX_ROOM_SIZE, 2);
/** Keep-alive ping interval. Render spins down after ~15 min idle. */
const KEEP_ALIVE_MS = readNumber(process.env.KEEP_ALIVE_MS, 15 * 60 * 1000);
/** Set KEEP_ALIVE=false to disable the in-app ping (e.g. when a cron does it). */
const KEEP_ALIVE_ENABLED = process.env.KEEP_ALIVE !== "false";
/** Public base URL of THIS server, for self-ping. Render sets RENDER_EXTERNAL_URL. */
const SELF_URL = (
  process.env.RENDER_EXTERNAL_URL ??
  process.env.PUBLIC_URL ??
  `http://127.0.0.1:${PORT}`
).replace(/\/+$/, "");

function readNumber(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// --------------------------------------------------------------------------
// Server
// --------------------------------------------------------------------------

const app = express();
const httpServer = createServer(app);

const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  // The frontend can run on any origin; we carry no cookies/secrets.
  cors: { origin: true, methods: ["GET", "POST"] },
});

app.use(cors({ origin: true }));

// Liveness probes for humans, uptime checks, and the keep-alive ping.
app.get("/alive", (_req: Request, res: Response) => {
  res.status(200).send("ok");
});
app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({ status: "ok", uptime: Math.round(process.uptime()) });
});
app.get("/", (_req: Request, res: Response) => {
  res.status(200).send("meridite — Rove signaling server. See /health.");
});

// --------------------------------------------------------------------------
// Rooms (ephemeral, in-memory; socket.io tracks membership)
// --------------------------------------------------------------------------

/** Normalize a room code the same way the frontend does. */
function normalizeCode(raw: unknown): string {
  return typeof raw === "string"
    ? raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")
    : "";
}

/** Current members of a room (socket ids), or undefined if it doesn't exist. */
function roomMembers(code: string): Set<string> | undefined {
  return io.sockets.adapter.rooms.get(code);
}

/** Tell everyone else in a room that this socket left. */
function notifyOthersLeft(socket: Socket, code: string): void {
  if (code) socket.to(code).emit("receiver-left");
}

io.on("connection", (socket: Socket) => {
  // -- create / join / leave ------------------------------------------------

  socket.on("create-room", (data: RoomEvent) => {
    const code = normalizeCode(data?.code);
    if (!code) return;

    socket.join(code);
    socket.emit("room-created", { code });
  });

  socket.on("join-room", (data: RoomEvent) => {
    const code = normalizeCode(data?.code);
    if (!code) return;

    const members = roomMembers(code);
    if (!members || members.size === 0) {
      socket.emit("room-not-found", { code });
      return;
    }
    if (members.size >= MAX_ROOM_SIZE) {
      socket.emit("room-full", { code });
      return;
    }

    socket.join(code);
    socket.to(code).emit("receiver-joined"); // notify the sender
  });

  socket.on("leave-room", (data: RoomEvent) => {
    const code = normalizeCode(data?.code);
    if (!code) return;

    notifyOthersLeft(socket, code);
    socket.leave(code);
  });

  // -- WebRTC signaling relay ----------------------------------------------

  socket.on("offer", ({ code, offer }: OfferEvent) => {
    const room = normalizeCode(code);
    if (room && offer) socket.to(room).emit("offer", offer);
  });

  socket.on("answer", ({ code, answer }: AnswerEvent) => {
    const room = normalizeCode(code);
    if (room && answer) socket.to(room).emit("answer", answer);
  });

  socket.on("candidate", ({ code, candidate }: CandidateEvent) => {
    const room = normalizeCode(code);
    if (room && candidate) socket.to(room).emit("candidate", candidate);
  });

  // -- cleanup --------------------------------------------------------------

  // 'disconnecting' fires while socket.rooms is still populated.
  socket.on("disconnecting", () => {
    for (const room of socket.rooms) {
      if (room !== socket.id) notifyOthersLeft(socket, room);
    }
  });
});

// --------------------------------------------------------------------------
// Keep-alive: stop Render (free tier) from spinning this service down.
// --------------------------------------------------------------------------

/** Ping this server's own /alive on an interval so it stays warm. */
function startKeepAlive(): void {
  if (!KEEP_ALIVE_ENABLED) return;

  const ping = async (): Promise<void> => {
    try {
      await fetch(`${SELF_URL}/alive`);
    } catch {
      // Best effort; try again next tick.
    }
  };

  const timer = setInterval(() => void ping(), KEEP_ALIVE_MS);
  // Don't let the keep-alive timer keep the process alive on its own.
  timer.unref();
}

// --------------------------------------------------------------------------

httpServer.listen(PORT, () => {
  console.log(`[meridite] signaling server listening on port ${PORT}`);
  console.log(`[meridite] self-url ${SELF_URL}`);
  startKeepAlive();
});
