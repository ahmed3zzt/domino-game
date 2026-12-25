// دومينو مصري على Cloudflare Workers + Durable Objects.
// التصميم: Durable Object واحد («lobby») يدير كل الغرف — العميل الحالي يفتح
// WS واحدًا على /ws ويرسل create/join/reconnect على نفس الاتصال، فلا حاجة
// لتحويل الاتصال بين DOs ولا لتعديل العميل. حجم لعب الأصدقاء صغير، وDO واحد
// يضمن اتساق أكواد الغرف. الحالة تُحفظ في تخزين DO بعد كل تغيير، فتنجو
// الغرف من hibernation/إعادة تشغيل الـDO، والاتصالات تُستعاد من attachments.
import {
  newMatch, applyMove, drawTile, passTurn, nextRound, legalMoves,
  canDraw, canPass, chooseAiMove, teamOf,
  type GameState, type Mode, type Level, type Side,
} from "./engine";

const BOT_NAMES = ["عم عبده 🤖", "الحاج سيد 🤖", "أبو كريم 🤖"];
const QUICK_CHAT = ["💪", "🔒", "🎉", "😂", "⏰", "👏"];

interface Seat {
  token: string;
  name: string;
  isBot: boolean;
  connected: boolean;
  ws: WebSocket | null;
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
interface Attachment { code: string | null; seat: number | null }
interface Env { LOBBY: DurableObjectNamespace }

const numSeats = (mode: Mode) => (mode === "2v2" ? 4 : 2);
const newToken = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

export class Lobby {
  private rooms = new Map<string, Room>();
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    // استعادة الغرف بعد hibernation/إعادة تشغيل، وإعادة ربط الاتصالات الحية
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<any[]>("rooms");
      if (saved) {
        for (const r of saved) {
          r.botTimer = null;
          for (const s of r.seats) if (s) { s.ws = null; s.connected = s.isBot; }
          this.rooms.set(r.code, r);
        }
      }
      for (const ws of ctx.getWebSockets()) {
        const att = ws.deserializeAttachment() as Attachment | null;
        const room = att?.code ? this.rooms.get(att.code) : undefined;
        const seat = room && att!.seat !== null ? room.seats[att!.seat] : null;
        if (seat && !seat.isBot) { seat.ws = ws; seat.connected = true; }
      }
      for (const room of this.rooms.values()) this.scheduleBots(room);
    });
  }

  private persist() {
    const data = [...this.rooms.values()].map((r) => ({
      ...r, botTimer: null,
      seats: r.seats.map((s) => (s ? { ...s, ws: null } : null)),
    }));
    // لا ننتظر الكتابة في مسار الرسالة؛ التخزين يرتب العمليات بنفسه
    void this.ctx.storage.put("rooms", data);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/health")
      return Response.json({ ok: true, rooms: this.rooms.size });
    if (req.headers.get("Upgrade") !== "websocket")
      return new Response("WebSocket upgrade required", { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.serializeAttachment({ code: null, seat: null } satisfies Attachment);
    this.ctx.acceptWebSocket(server); // hibernation API
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    // تنظيف الغرف القديمة الفاضية (بديل setInterval في نسخة Bun)
    const now = Date.now();
    for (const room of [...this.rooms.values()])
      if (now - room.createdAt > 6 * 3600_000 && !room.seats.some((s) => s?.connected && !s.isBot)) {
        if (room.botTimer) clearTimeout(room.botTimer);
        this.rooms.delete(room.code);
      }
    this.persist();
    if (this.rooms.size) await this.ctx.storage.setAlarm(now + 3600_000);
  }

  private newCode(): string {
    let code: string;
    do code = String(1000 + Math.floor(Math.random() * 9000));
    while (this.rooms.has(code));
    return code;
  }

  private viewFor(room: Room, seatIdx: number) {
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

  private broadcast(room: Room) {
    room.seats.forEach((seat, i) => {
      if (seat?.ws && seat.connected) {
        try { seat.ws.send(JSON.stringify(this.viewFor(room, i))); } catch { /* مقفول */ }
      }
    });
  }

  private setEvent(room: Room, event: any) {
    room.eventSeq++;
    room.lastEvent = { ...event, seq: room.eventSeq };
  }

  private sendError(ws: WebSocket, msg: string) {
    try { ws.send(JSON.stringify({ type: "error", msg })); } catch { /* */ }
  }

  private scheduleBots(room: Room) {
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
      this.setEvent(room, { kind: event, player: p });
      this.broadcast(room);
      this.persist();
      if (room.state?.phase === "playing" && room.seats[room.state.turn]?.isBot)
        room.botTimer = setTimeout(step, 800);
    };
    // مؤقت قصير (800ms): الـDO لا يدخل hibernation ومؤقت معلّق، وإن أُعيد
    // تشغيله تُستأنف البوتات من constructor بعد استعادة الحالة
    room.botTimer = setTimeout(step, 800);
  }

  private startGame(room: Room): string | null {
    if (room.state) return "اللعبة بدأت خلاص";
    if (room.fillBots) {
      let botIdx = 0;
      room.seats = room.seats.map((seat) =>
        seat ?? { token: newToken(), name: BOT_NAMES[botIdx++ % BOT_NAMES.length], isBot: true, connected: true, ws: null },
      );
    }
    if (room.seats.some((s) => !s)) return "لسه في مقاعد فاضية — استنى صحابك أو فعّل التكملة ببوتات";
    room.state = newMatch(room.mode);
    this.setEvent(room, { kind: "started", player: room.state.opener });
    this.broadcast(room);
    this.scheduleBots(room);
    return null;
  }

  private cleanupRoom(room: Room) {
    const humans = room.seats.filter((s) => s && !s.isBot);
    if (humans.length === 0) {
      if (room.botTimer) clearTimeout(room.botTimer);
      this.rooms.delete(room.code);
    }
  }

  webSocketClose(ws: WebSocket) {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att?.code || att.seat === null) return;
    const room = this.rooms.get(att.code);
    const s = room?.seats[att.seat];
    if (room && s && s.ws === ws) {
      s.connected = false;
      s.ws = null;
      this.broadcast(room);
      this.persist();
    }
  }

  webSocketError(ws: WebSocket) {
    this.webSocketClose(ws);
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let msg: any;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    const name = String(msg.name || "").trim().slice(0, 20);

    const attach = (room: Room, seatIdx: number) => {
      const seat = room.seats[seatIdx]!;
      seat.ws = ws;
      seat.connected = true;
      ws.serializeAttachment({ code: room.code, seat: seatIdx } satisfies Attachment);
      ws.send(JSON.stringify({ type: "joined", code: room.code, token: seat.token, seat: seatIdx, mode: room.mode }));
      this.broadcast(room);
    };

    if (msg.type === "create") {
      if (!name) return this.sendError(ws, "اكتب اسمك الأول");
      const mode: Mode = msg.mode === "2v2" ? "2v2" : "1v1";
      const room: Room = {
        code: this.newCode(), mode,
        seats: Array(numSeats(mode)).fill(null),
        hostSeat: 0, state: null,
        fillBots: !!msg.fillBots,
        botLevel: ["easy", "medium", "hard"].includes(msg.botLevel) ? msg.botLevel : "medium",
        eventSeq: 0, lastEvent: null, botTimer: null, createdAt: Date.now(),
      };
      room.seats[0] = { token: newToken(), name, isBot: false, connected: true, ws: null };
      this.rooms.set(room.code, room);
      attach(room, 0);
      if (msg.autoStart) {
        const err = this.startGame(room);
        if (err) this.sendError(ws, err);
      }
      this.persist();
      void this.ctx.storage.setAlarm(Date.now() + 3600_000);
      return;
    }

    if (msg.type === "join") {
      if (!name) return this.sendError(ws, "اكتب اسمك الأول");
      const room = this.rooms.get(String(msg.code || "").trim());
      if (!room) return this.sendError(ws, "الكود ده مش موجود — اتأكد منه");
      if (room.state) return this.sendError(ws, "اللعبة بدأت خلاص في الغرفة دي");
      const idx = room.seats.findIndex((s) => !s);
      if (idx < 0) return this.sendError(ws, "الغرفة مليانة");
      room.seats[idx] = { token: newToken(), name, isBot: false, connected: true, ws: null };
      attach(room, idx);
      this.setEvent(room, { kind: "joinedRoom", player: idx });
      this.broadcast(room);
      this.persist();
      return;
    }

    if (msg.type === "reconnect") {
      const room = this.rooms.get(String(msg.code || ""));
      const idx = room?.seats.findIndex((s) => s && !s.isBot && s.token === msg.token) ?? -1;
      if (!room || idx < 0) return this.sendError(ws, "مش لاقي مكانك في الغرفة دي");
      attach(room, idx);
      this.persist();
      return;
    }

    const att = ws.deserializeAttachment() as Attachment | null;
    const room = att?.code ? this.rooms.get(att.code) : undefined;
    const seatIdx = att?.seat ?? null;
    if (!room || seatIdx === null || !room.seats[seatIdx]) return this.sendError(ws, "انت مش في غرفة");
    const s = room.state;

    switch (msg.type) {
      case "setFillBots": {
        if (seatIdx !== room.hostSeat || room.state) return this.sendError(ws, "المضيف بس يقدر يغيّر ده قبل البدء");
        room.fillBots = !!msg.value;
        this.broadcast(room);
        break;
      }
      case "start": {
        if (seatIdx !== room.hostSeat) return this.sendError(ws, "المضيف بس اللي يبدأ اللعبة");
        const err = this.startGame(room);
        if (err) this.sendError(ws, err);
        break;
      }
      case "move": {
        if (!s) return this.sendError(ws, "اللعبة لسه مبدأتش");
        const side: Side = msg.side === "left" ? "left" : "right";
        const r = applyMove(s, seatIdx, String(msg.tileId || ""), side);
        if (!r.ok) return this.sendError(ws, r.error);
        this.setEvent(room, { kind: r.event, player: seatIdx });
        this.broadcast(room);
        this.scheduleBots(room);
        break;
      }
      case "draw": {
        if (!s) return this.sendError(ws, "اللعبة لسه مبدأتش");
        const r = drawTile(s, seatIdx);
        if (!r.ok) return this.sendError(ws, r.error);
        this.setEvent(room, { kind: "drew", player: seatIdx });
        this.broadcast(room);
        break;
      }
      case "pass": {
        if (!s) return this.sendError(ws, "اللعبة لسه مبدأتش");
        const r = passTurn(s, seatIdx);
        if (!r.ok) return this.sendError(ws, r.error);
        this.setEvent(room, { kind: r.event, player: seatIdx });
        this.broadcast(room);
        this.scheduleBots(room);
        break;
      }
      case "nextRound": {
        if (!s) return this.sendError(ws, "اللعبة لسه مبدأتش");
        const r = nextRound(s);
        if (!r.ok) return this.sendError(ws, r.error);
        this.setEvent(room, { kind: "roundStarted", player: s.opener });
        this.broadcast(room);
        this.scheduleBots(room);
        break;
      }
      case "newMatch": {
        if (!s || s.phase !== "matchEnd") return this.sendError(ws, "الماتش لسه مخلصش");
        room.state = newMatch(room.mode);
        this.setEvent(room, { kind: "started", player: room.state.opener });
        this.broadcast(room);
        this.scheduleBots(room);
        break;
      }
      case "chat": {
        const text = QUICK_CHAT[Number(msg.index)];
        if (!text) return;
        this.setEvent(room, { kind: "chat", player: seatIdx, text });
        this.broadcast(room);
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
          seat.isBot = true;
          seat.name = seat.name + " 🤖";
          seat.ws = null;
          seat.connected = true;
          this.setEvent(room, { kind: "leftRoom", player: seatIdx });
          this.scheduleBots(room);
        }
        ws.serializeAttachment({ code: null, seat: null } satisfies Attachment);
        ws.send(JSON.stringify({ type: "left" }));
        this.broadcast(room);
        this.cleanupRoom(room);
        break;
      }
      default:
        return;
    }
    this.persist();
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/ws" || url.pathname === "/health") {
      const stub = env.LOBBY.get(env.LOBBY.idFromName("lobby"));
      return stub.fetch(req);
    }
    // باقي المسارات تُخدم من static assets (public/) قبل الوصول هنا عادةً
    return new Response("مش موجود", { status: 404 });
  },
};
