// سيرفر دومينو مصري — Bun.serve + WebSocket، صفر مكتبات.
// التشغيل: bun run server.ts   (المنفذ من متغير PORT أو 3000)
// السيرفر هو الحكم: بيتحقق من كل حركة، وكل لاعب بيستقبل إيده هو بس.
import {
  newMatch, applyMove, drawTile, passTurn, nextRound, legalMoves,
  canDraw, canPass, chooseAiMove, teamOf,
  type GameState, type Mode, type Level, type Side,
} from "./src/engine";

const PORT = Number(process.env.PORT || 3000);
const BOT_NAMES = ["عم عبده 🤖", "الحاج سيد 🤖", "أبو كريم 🤖"];
export const QUICK_CHAT = ["💪", "🔒", "🎉", "😂", "⏰", "👏"];

interface Seat {
  token: string;
  name: string;
  isBot: boolean;
  connected: boolean;
  ws: any | null;
}
interface Room {
  code: string;
  mode: Mode;
  seats: (Seat | null)[];
  hostSeat: number;
  state: GameState | null;
  fillBots: boolean;
  botLevel: Level;
  eventSeq: number;
  lastEvent: any | null;
  botTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
}

const rooms = new Map<string, Room>();
const numSeats = (mode: Mode) => (mode === "2v2" ? 4 : 2);

function newCode(): string {
  let code: string;
  do code = String(1000 + Math.floor(Math.random() * 9000));
  while (rooms.has(code));
  return code;
}
const newToken = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

function viewFor(room: Room, seatIdx: number) {
  const s = room.state;
  const myTurn = !!s && s.phase === "playing" && s.turn === seatIdx;
  return {
    type: "state",
    code: room.code,
    mode: room.mode,
    started: !!s,
    hostSeat: room.hostSeat,
    mySeat: seatIdx,
    fillBots: room.fillBots,
    botLevel: room.botLevel,
    seats: room.seats.map((seat, i) =>
      seat
        ? {
            name: seat.name, isBot: seat.isBot, connected: seat.connected,
            team: teamOf(room.mode, i),
            handCount: s ? s.hands[i].length : 0,
          }
        : null,
    ),
    game: s
      ? {
          chain: s.chain.map((c) => ({ a: c.tile.a, b: c.tile.b, left: c.left, right: c.right, player: c.player })),
          openLeft: s.openLeft, openRight: s.openRight,
          turn: s.turn, opener: s.opener,
          scores: s.scores, round: s.round, target: s.target,
          phase: s.phase, matchWinner: s.matchWinner,
          boneyardCount: s.boneyard.length,
          myHand: s.hands[seatIdx],
          myLegalMoves: myTurn ? legalMoves(s, seatIdx) : [],
          canDraw: canDraw(s, seatIdx),
          canPass: canPass(s, seatIdx),
          forcedTileId: myTurn ? s.forcedTileId : null,
          // الأيدي الباقية بتتكشف بس بعد ما الجولة تخلص، لعرض الحساب
          result: s.phase !== "playing" && s.lastResult
            ? {
                kind: s.lastResult.kind,
                winnerTeam: s.lastResult.winnerTeam,
                winnerPlayer: s.lastResult.winnerPlayer,
                points: s.lastResult.points,
                handSums: s.lastResult.handSums,
                remainingHands: s.lastResult.remainingHands,
              }
            : null,
        }
      : null,
    eventSeq: room.eventSeq,
    lastEvent: room.lastEvent,
  };
}

function broadcast(room: Room) {
  room.seats.forEach((seat, i) => {
    if (seat?.ws && seat.connected) {
      try { seat.ws.send(JSON.stringify(viewFor(room, i))); } catch { /* مقفول */ }
    }
  });
}

function setEvent(room: Room, event: any) {
  room.eventSeq++;
  room.lastEvent = { ...event, seq: room.eventSeq };
}

function sendError(ws: any, msg: string) {
  try { ws.send(JSON.stringify({ type: "error", msg })); } catch { /* */ }
}

function scheduleBots(room: Room) {
  if (room.botTimer) return;
  const step = () => {
    room.botTimer = null;
    const s = room.state;
    if (!s || s.phase !== "playing") return;
    const seat = room.seats[s.turn];
    if (!seat?.isBot) return;
    const p = s.turn;
    const move = chooseAiMove(s, p, room.botLevel);
    let event: string;
    if (move) event = applyMove(s, p, move.tileId, move.side).ok ? (s.phase !== "playing" ? s.lastResult!.kind : "played") : "played";
    else if (canDraw(s, p)) { drawTile(s, p); event = "drew"; }
    else { passTurn(s, p); event = s.phase !== "playing" ? "blocked" : "passed"; }
    setEvent(room, { kind: event, player: p });
    broadcast(room);
    if (room.state?.phase === "playing" && room.seats[room.state.turn]?.isBot)
      room.botTimer = setTimeout(step, 800);
  };
  room.botTimer = setTimeout(step, 800);
}

function startGame(room: Room): string | null {
  if (room.state) return "اللعبة بدأت خلاص";
  if (room.fillBots) {
    let botIdx = 0;
    room.seats = room.seats.map((seat) =>
      seat ?? { token: newToken(), name: BOT_NAMES[botIdx++ % BOT_NAMES.length], isBot: true, connected: true, ws: null },
    );
  }
  if (room.seats.some((s) => !s)) return "لسه في مقاعد فاضية — استنى صحابك أو فعّل التكملة ببوتات";
  room.state = newMatch(room.mode);
  setEvent(room, { kind: "started", player: room.state.opener });
  broadcast(room);
  scheduleBots(room);
  return null;
}

function cleanupRoom(room: Room) {
  const humans = room.seats.filter((s) => s && !s.isBot);
  if (humans.length === 0) {
    if (room.botTimer) clearTimeout(room.botTimer);
    rooms.delete(room.code);
  }
}

// غرف قديمة فاضية تتمسح كل ساعة
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values())
    if (now - room.createdAt > 6 * 3600_000 && !room.seats.some((s) => s?.connected)) {
      if (room.botTimer) clearTimeout(room.botTimer);
      rooms.delete(room.code);
    }
}, 3600_000);

interface WsData { code: string | null; seat: number | null }

const server = Bun.serve<WsData>({
  port: PORT,
  hostname: "0.0.0.0",
  async fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      if (srv.upgrade(req, { data: { code: null, seat: null } })) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (path === "/index.html" || path === "/styles.css" || path === "/app.js") {
      const file = Bun.file(new URL(`./public${path}`, import.meta.url).pathname);
      if (await file.exists()) return new Response(file);
    }
    if (path === "/health") return Response.json({ ok: true, rooms: rooms.size });
    return new Response("مش موجود", { status: 404 });
  },
  websocket: {
    open(ws) { ws.data = { code: null, seat: null }; },
    close(ws) {
      const { code, seat } = ws.data;
      if (!code || seat === null) return;
      const room = rooms.get(code);
      const s = room?.seats[seat];
      if (room && s && s.ws === ws) {
        s.connected = false;
        s.ws = null;
        broadcast(room);
      }
    },
    message(ws, raw) {
      let msg: any;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      const name = String(msg.name || "").trim().slice(0, 20);

      const attach = (room: Room, seatIdx: number) => {
        const seat = room.seats[seatIdx]!;
        seat.ws = ws;
        seat.connected = true;
        ws.data = { code: room.code, seat: seatIdx };
        ws.send(JSON.stringify({ type: "joined", code: room.code, token: seat.token, seat: seatIdx, mode: room.mode }));
        broadcast(room);
      };

      if (msg.type === "create") {
        if (!name) return sendError(ws, "اكتب اسمك الأول");
        const mode: Mode = msg.mode === "2v2" ? "2v2" : "1v1";
        const room: Room = {
          code: newCode(), mode,
          seats: Array(numSeats(mode)).fill(null),
          hostSeat: 0, state: null,
          fillBots: !!msg.fillBots,
          botLevel: ["easy", "medium", "hard"].includes(msg.botLevel) ? msg.botLevel : "medium",
          eventSeq: 0, lastEvent: null, botTimer: null, createdAt: Date.now(),
        };
        room.seats[0] = { token: newToken(), name, isBot: false, connected: true, ws: null };
        rooms.set(room.code, room);
        attach(room, 0);
        if (msg.autoStart) {
          const err = startGame(room);
          if (err) sendError(ws, err);
        }
        return;
      }

      if (msg.type === "join") {
        if (!name) return sendError(ws, "اكتب اسمك الأول");
        const room = rooms.get(String(msg.code || "").trim());
        if (!room) return sendError(ws, "الكود ده مش موجود — اتأكد منه");
        if (room.state) return sendError(ws, "اللعبة بدأت خلاص في الغرفة دي");
        const idx = room.seats.findIndex((s) => !s);
        if (idx < 0) return sendError(ws, "الغرفة مليانة");
        room.seats[idx] = { token: newToken(), name, isBot: false, connected: true, ws: null };
        attach(room, idx);
        setEvent(room, { kind: "joinedRoom", player: idx });
        broadcast(room);
        return;
      }

      if (msg.type === "reconnect") {
        const room = rooms.get(String(msg.code || ""));
        const idx = room?.seats.findIndex((s) => s && !s.isBot && s.token === msg.token) ?? -1;
        if (!room || idx < 0) return sendError(ws, "مش لاقي مكانك في الغرفة دي");
        attach(room, idx);
        return;
      }

      // من هنا لازم تكون قاعد في غرفة
      const { code, seat: seatIdx } = ws.data;
      const room = code ? rooms.get(code) : undefined;
      if (!room || seatIdx === null || !room.seats[seatIdx]) return sendError(ws, "انت مش في غرفة");
      const s = room.state;

      switch (msg.type) {
        case "setFillBots": {
          if (seatIdx !== room.hostSeat || room.state) return sendError(ws, "المضيف بس يقدر يغيّر ده قبل البدء");
          room.fillBots = !!msg.value;
          broadcast(room);
          break;
        }
        case "start": {
          if (seatIdx !== room.hostSeat) return sendError(ws, "المضيف بس اللي يبدأ اللعبة");
          const err = startGame(room);
          if (err) sendError(ws, err);
          break;
        }
        case "move": {
          if (!s) return sendError(ws, "اللعبة لسه مبدأتش");
          const side: Side = msg.side === "left" ? "left" : "right";
          const r = applyMove(s, seatIdx, String(msg.tileId || ""), side);
          if (!r.ok) return sendError(ws, r.error);
          setEvent(room, { kind: r.event, player: seatIdx });
          broadcast(room);
          scheduleBots(room);
          break;
        }
        case "draw": {
          if (!s) return sendError(ws, "اللعبة لسه مبدأتش");
          const r = drawTile(s, seatIdx);
          if (!r.ok) return sendError(ws, r.error);
          setEvent(room, { kind: "drew", player: seatIdx });
          broadcast(room);
          break;
        }
        case "pass": {
          if (!s) return sendError(ws, "اللعبة لسه مبدأتش");
          const r = passTurn(s, seatIdx);
          if (!r.ok) return sendError(ws, r.error);
          setEvent(room, { kind: r.event, player: seatIdx });
          broadcast(room);
          scheduleBots(room);
          break;
        }
        case "nextRound": {
          if (!s) return sendError(ws, "اللعبة لسه مبدأتش");
          const r = nextRound(s);
          if (!r.ok) return sendError(ws, r.error);
          setEvent(room, { kind: "roundStarted", player: s.opener });
          broadcast(room);
          scheduleBots(room);
          break;
        }
        case "newMatch": {
          if (!s || s.phase !== "matchEnd") return sendError(ws, "الماتش لسه مخلصش");
          room.state = newMatch(room.mode);
          setEvent(room, { kind: "started", player: room.state.opener });
          broadcast(room);
          scheduleBots(room);
          break;
        }
        case "chat": {
          const text = QUICK_CHAT[Number(msg.index)];
          if (!text) return;
          setEvent(room, { kind: "chat", player: seatIdx, text });
          broadcast(room);
          break;
        }
        case "leave": {
          const seat = room.seats[seatIdx]!;
          if (!room.state) {
            room.seats[seatIdx] = null;
            if (seatIdx === room.hostSeat) {
              const next = room.seats.findIndex((x) => x && !x.isBot);
              if (next >= 0) room.hostSeat = next;
            }
          } else {
            // اللعبة شغالة: مكانه بيكمّل ببوت عشان اللعبة متقفش
            seat.isBot = true;
            seat.name = seat.name + " 🤖";
            seat.ws = null;
            seat.connected = true;
            setEvent(room, { kind: "leftRoom", player: seatIdx });
            scheduleBots(room);
          }
          ws.data = { code: null, seat: null };
          ws.send(JSON.stringify({ type: "left" }));
          broadcast(room);
          cleanupRoom(room);
          break;
        }
      }
    },
  },
});

console.log(`🎲 دومينو مصري شغال على http://localhost:${server.port}`);
console.log(`   من الموبايل على نفس الواي فاي: http://<IP-الجهاز>:${server.port}`);
