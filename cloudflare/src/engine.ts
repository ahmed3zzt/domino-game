// محرك دومينو مصري — منطق نقي مشترك بين السيرفر والبوتات والاختبارات.
// القواعد: دبل-ستة 28 حجرًا، كل لاعب 7.
//  1v1: كومة سحب 14، الهدف 101، المسدود يسحب حتى يجد لعبًا ولا يمرّر إلا لو فرغت الكومة.
//  2v2 (مجوز): الشريكان متقابلان، الـ28 كلها موزعة، لا سحب، المسدود يمرّر فورًا، الهدف 151.
// أول جولة: صاحب أتقل دبل يفتح به نفسه (6|6 ثم 5|5...). لو مفيش دبل خالص (ممكن في 1v1)
//  يفتح صاحب أتقل حجر به. الجولات اللي بعدها: الفائز بالجولة السابقة يفتح بأي حجر،
//  وفي القفلة المتعادلة (مفيش نقاط) يفتح اللي فتح الجولة اللي قبلها.
// الدبل يتحط بالعرض شكليًا ومبيفتحش طرف إضافي. مفيش تقريب لمضاعفات الخمسة
//  ولا نقاط إضافية للإنهاء بدبل (ده الأمريكاني، مش المصري).

export type Mode = "1v1" | "2v2";
export type Side = "left" | "right";
export type Level = "easy" | "medium" | "hard";

export interface Tile { id: string; a: number; b: number }
export interface ChainTile { tile: Tile; left: number; right: number; player: number }
export interface Move { tileId: string; side: Side }

export interface RoundResult {
  kind: "domino" | "blocked";
  winnerTeam: number | null;      // null = تعادل، مفيش نقاط
  winnerPlayer: number | null;    // اللي خلّص / صاحب أقل يد في الفريق الكسبان
  points: number;
  handSums: number[];             // مجموع يد كل لاعب وقت انتهاء الجولة
  remainingHands: Tile[][];       // تُكشف بعد انتهاء الجولة بس
  nextOpener: number;
}

export interface GameState {
  mode: Mode;
  target: number;
  numPlayers: number;
  hands: Tile[][];
  boneyard: Tile[];
  chain: ChainTile[];
  openLeft: number | null;
  openRight: number | null;
  turn: number;
  opener: number;
  forcedTileId: string | null;    // حجر الفتح الإجباري في أول جولة
  scores: [number, number];       // [فريق/لاعب 0, فريق/لاعب 1]
  round: number;
  phase: "playing" | "roundEnd" | "matchEnd";
  consecutivePasses: number;
  passLog: { player: number; left: number; right: number }[];
  lastResult: RoundResult | null;
  matchWinner: number | null;
}

export const teamOf = (mode: Mode, player: number) => (mode === "2v2" ? player % 2 : player);
export const pipSum = (hand: Tile[]) => hand.reduce((s, t) => s + t.a + t.b, 0);
export const isDouble = (t: Tile) => t.a === t.b;

export function createDeck(): Tile[] {
  const deck: Tile[] = [];
  for (let a = 0; a <= 6; a++)
    for (let b = a; b <= 6; b++) deck.push({ id: `${a}-${b}`, a, b });
  return deck; // 28 حجرًا
}

export function shuffle<T>(arr: T[], rng: () => number = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newMatch(mode: Mode, rng: () => number = Math.random): GameState {
  const state: GameState = {
    mode,
    target: mode === "2v2" ? 151 : 101,
    numPlayers: mode === "2v2" ? 4 : 2,
    hands: [], boneyard: [], chain: [],
    openLeft: null, openRight: null,
    turn: 0, opener: 0, forcedTileId: null,
    scores: [0, 0], round: 1, phase: "playing",
    consecutivePasses: 0, passLog: [], lastResult: null, matchWinner: null,
  };
  startRound(state, rng, true);
  return state;
}

/** يوزّع جولة جديدة. firstRound=true يطبّق قاعدة أتقل دبل. */
export function startRound(state: GameState, rng: () => number = Math.random, firstRound = false): void {
  const deck = shuffle(createDeck(), rng);
  state.hands = [];
  for (let p = 0; p < state.numPlayers; p++) state.hands.push(deck.slice(p * 7, p * 7 + 7));
  state.boneyard = deck.slice(state.numPlayers * 7); // 1v1: 14، 2v2: صفر
  state.chain = [];
  state.openLeft = null;
  state.openRight = null;
  state.consecutivePasses = 0;
  state.passLog = [];
  state.phase = "playing";
  state.forcedTileId = null;

  if (firstRound) {
    // أتقل دبل في الأيدي يفتح به صاحبه
    let best: { player: number; tile: Tile } | null = null;
    state.hands.forEach((hand, p) => {
      for (const t of hand) {
        if (isDouble(t) && (!best || t.a > best.tile.a)) best = { player: p, tile: t };
      }
    });
    if (!best) {
      // مفيش أي دبل (ممكن في 1v1): أتقل حجر يفتح
      state.hands.forEach((hand, p) => {
        for (const t of hand) {
          if (!best || t.a + t.b > best.tile.a + best.tile.b) best = { player: p, tile: t };
        }
      });
    }
    state.opener = best!.player;
    state.forcedTileId = best!.tile.id;
  } else if (state.lastResult) {
    state.opener = state.lastResult.nextOpener;
  }
  state.turn = state.opener;
}

export function legalMoves(state: GameState, player: number): Move[] {
  if (state.phase !== "playing" || player !== state.turn) return [];
  const hand = state.hands[player];
  if (state.chain.length === 0) {
    if (state.forcedTileId) return [{ tileId: state.forcedTileId, side: "right" }];
    return hand.map((t) => ({ tileId: t.id, side: "right" as Side }));
  }
  const moves: Move[] = [];
  for (const t of hand) {
    if (t.a === state.openLeft || t.b === state.openLeft) moves.push({ tileId: t.id, side: "left" });
    if (t.a === state.openRight || t.b === state.openRight) moves.push({ tileId: t.id, side: "right" });
  }
  return moves;
}

export const canDraw = (s: GameState, p: number) =>
  s.phase === "playing" && p === s.turn && legalMoves(s, p).length === 0 && s.boneyard.length > 0;

export const canPass = (s: GameState, p: number) =>
  s.phase === "playing" && p === s.turn && legalMoves(s, p).length === 0 && s.boneyard.length === 0;

export type ActionResult = { ok: true; event: string } | { ok: false; error: string };

export function applyMove(state: GameState, player: number, tileId: string, side: Side): ActionResult {
  if (state.phase !== "playing") return { ok: false, error: "الجولة خلصت" };
  if (player !== state.turn) return { ok: false, error: "مش دورك" };
  const idx = state.hands[player].findIndex((t) => t.id === tileId);
  if (idx < 0) return { ok: false, error: "الحجر ده مش في إيدك" };
  const tile = state.hands[player][idx];

  if (state.chain.length === 0) {
    if (state.forcedTileId && tileId !== state.forcedTileId)
      return { ok: false, error: "لازم تفتح بأتقل دبل" };
    state.chain.push({ tile, left: tile.a, right: tile.b, player });
    state.openLeft = tile.a;
    state.openRight = tile.b;
    state.forcedTileId = null;
  } else if (side === "left") {
    if (tile.a !== state.openLeft && tile.b !== state.openLeft)
      return { ok: false, error: "الحجر ده مينفعش على الطرف ده" };
    const touching = state.openLeft!;
    const other = tile.a === touching ? tile.b : tile.a;
    state.chain.unshift({ tile, left: other, right: touching, player });
    state.openLeft = other;
  } else {
    if (tile.a !== state.openRight && tile.b !== state.openRight)
      return { ok: false, error: "الحجر ده مينفعش على الطرف ده" };
    const touching = state.openRight!;
    const other = tile.a === touching ? tile.b : tile.a;
    state.chain.push({ tile, left: touching, right: other, player });
    state.openRight = other;
  }

  state.hands[player].splice(idx, 1);
  state.consecutivePasses = 0;
  state.passLog = state.passLog.filter((x) => x.player === player ? false : true);

  if (state.hands[player].length === 0) {
    finishRound(state, "domino", player);
    return { ok: true, event: "domino" };
  }
  state.turn = (state.turn + 1) % state.numPlayers;
  return { ok: true, event: "played" };
}

export function drawTile(state: GameState, player: number): ActionResult {
  if (!canDraw(state, player))
    return { ok: false, error: legalMoves(state, player).length ? "عندك لعب، العب الأول" : "مفيش سحب دلوقتي" };
  state.hands[player].push(state.boneyard.pop()!);
  return { ok: true, event: "drew" };
}

export function passTurn(state: GameState, player: number): ActionResult {
  if (!canPass(state, player))
    return { ok: false, error: state.boneyard.length ? "اسحب الأول، مفيش تحجير ولسه في كومة" : "عندك لعب، مينفعش تحجّر" };
  state.consecutivePasses++;
  state.passLog.push({ player, left: state.openLeft!, right: state.openRight! });
  if (state.consecutivePasses >= state.numPlayers) {
    finishRound(state, "blocked", null);
    return { ok: true, event: "blocked" };
  }
  state.turn = (state.turn + 1) % state.numPlayers;
  return { ok: true, event: "passed" };
}

function finishRound(state: GameState, kind: "domino" | "blocked", dominoPlayer: number | null): void {
  const handSums = state.hands.map(pipSum);
  let winnerTeam: number | null = null;
  let winnerPlayer: number | null = null;
  let points = 0;

  if (kind === "domino") {
    winnerPlayer = dominoPlayer;
    winnerTeam = teamOf(state.mode, dominoPlayer!);
    // مجموع أيدي الخصوم بس (في الفرق: الخصمين، مش الشريك)
    points = handSums.reduce((s, v, p) => (teamOf(state.mode, p) !== winnerTeam ? s + v : s), 0);
  } else if (state.mode === "1v1") {
    if (handSums[0] !== handSums[1]) {
      winnerPlayer = handSums[0] < handSums[1] ? 0 : 1;
      winnerTeam = winnerPlayer;
      points = handSums[1 - winnerPlayer];
    }
  } else {
    const teamSums = [handSums[0] + handSums[2], handSums[1] + handSums[3]];
    if (teamSums[0] !== teamSums[1]) {
      winnerTeam = teamSums[0] < teamSums[1] ? 0 : 1;
      points = teamSums[1 - winnerTeam];
      const mates = [winnerTeam, winnerTeam + 2];
      winnerPlayer = handSums[mates[0]] <= handSums[mates[1]] ? mates[0] : mates[1];
    }
  }

  if (winnerTeam !== null) state.scores[winnerTeam] += points;

  state.lastResult = {
    kind, winnerTeam, winnerPlayer, points, handSums,
    remainingHands: state.hands.map((h) => [...h]),
    // الفائز يفتح الجولة الجاية؛ التعادل: اللي فتح الجولة دي يفتح تاني
    nextOpener: winnerPlayer ?? state.opener,
  };

  if (winnerTeam !== null && state.scores[winnerTeam] >= state.target) {
    state.phase = "matchEnd";
    state.matchWinner = winnerTeam;
  } else {
    state.phase = "roundEnd";
  }
}

/** الجولة اللي بعدها (بعد roundEnd). */
export function nextRound(state: GameState, rng: () => number = Math.random): ActionResult {
  if (state.phase !== "roundEnd") return { ok: false, error: "الجولة لسه شغالة" };
  state.round++;
  startRound(state, rng, false);
  return { ok: true, event: "roundStarted" };
}

// ---------------- الذكاء الاصطناعي ----------------

function scoreMove(state: GameState, player: number, move: Move): number {
  const tile = state.hands[player].find((t) => t.id === move.tileId)!;
  const rest = state.hands[player].filter((t) => t.id !== move.tileId);
  let score = (tile.a + tile.b) * 2;               // نزّل التقيل الأول
  if (isDouble(tile)) score += 3;                   // خلّص من الدبل بدري
  if (rest.length === 0) score += 1000;             // دومينو!

  // الطرفين بعد اللعبة
  let newLeft = state.openLeft, newRight = state.openRight;
  if (state.chain.length === 0) { newLeft = tile.a; newRight = tile.b; }
  else if (move.side === "left") newLeft = tile.a === state.openLeft ? tile.b : tile.a;
  else newRight = tile.a === state.openRight ? tile.b : tile.a;

  // حافظ على تنوع الأرقام في إيدك وسيب طرفين ينفعوك
  const numbers = new Set<number>();
  rest.forEach((t) => { numbers.add(t.a); numbers.add(t.b); });
  score += numbers.size * 1.5;
  if (newLeft !== null && numbers.has(newLeft)) score += 4;
  if (newRight !== null && numbers.has(newRight)) score += 4;
  if (newLeft === newRight && newLeft !== null && !numbers.has(newLeft)) score -= 6; // متقفّلش على نفسك

  // في المجوز: متقفّلش على شريكك لو هو حجّر قبل كده على طرفين معروفين
  if (state.mode === "2v2") {
    const partner = (player + 2) % 4;
    const partnerPass = [...state.passLog].reverse().find((x) => x.player === partner);
    if (partnerPass && newLeft !== null && newRight !== null) {
      const bad = new Set([partnerPass.left, partnerPass.right]);
      if (bad.has(newLeft) && bad.has(newRight)) score -= 12;
      else if (!bad.has(newLeft) || !bad.has(newRight)) score += 3;
    }
    // لو الشريك قرب يخلّص، سيبله طرف يلعب عليه لو تقدر
    if (state.hands[partner].length <= 2) score += 1;
  }
  return score;
}

/** يختار حركة قانونية للبوت، أو null لو مسدود (يسحب/يمرّر برّه). */
export function chooseAiMove(
  state: GameState, player: number, level: Level, rng: () => number = Math.random,
): Move | null {
  const moves = legalMoves(state, player);
  if (!moves.length) return null;
  const scored = moves
    .map((m) => ({ m, s: scoreMove(state, player, m) }))
    .sort((x, y) => y.s - x.s);
  if (level === "hard") return scored[0].m;
  if (level === "medium") {
    // غالبًا الأفضل، وأحيانًا تاني أفضل
    return (rng() < 0.75 || scored.length === 1 ? scored[0] : scored[1]).m;
  }
  // سهل: عشوائي غالبًا، بس بياخد الدومينو لو قدامه
  const domino = scored.find((x) => x.s >= 1000);
  if (domino && rng() < 0.8) return domino.m;
  return moves[Math.floor(rng() * moves.length)];
}
