"use strict";
/* دومينو مصري — مشهد لعبة. السيرفر هو الحكم، الواجهة بتعرض وبتلعب بس. */
const $ = (id) => document.getElementById(id);
const QUICK_CHAT = ["💪", "🔒", "🎉", "😂", "⏰", "👏"];
const PIP_MAP = {
  0: [], 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8],
};

let ws = null;
let view = null;
let myCode = null, myToken = null, mySeat = null;
let selectedTile = null;
let lastEventSeq = 0;
let muted = localStorage.getItem("domino-muted") === "1";
let reconnectTimer = null;
let intentionalLeave = false;
let prevTurn = null, prevRound = null, resultShownFor = -1;

/* ================= أصوات لعبة (WebAudio) ================= */
let audioCtx = null;
function ac() {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}
function tone(freq, dur = 0.12, type = "triangle", vol = 0.14, delay = 0) {
  if (muted) return;
  const c = ac(); if (!c) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
function knock() { // خبطة حجر على الترابيزة
  if (muted) return;
  const c = ac(); if (!c) return;
  const t = c.currentTime;
  const len = Math.floor(c.sampleRate * 0.07);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = 1900; f.Q.value = 1.1;
  const g = c.createGain(); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
  src.connect(f).connect(g).connect(c.destination); src.start(t);
  tone(150, 0.1, "sine", 0.32);
}
const drawSound = () => { tone(420, 0.09, "sine", 0.1); tone(640, 0.1, "sine", 0.1, 0.07); };
const ding = () => { tone(1046, 0.16, "sine", 0.13); tone(1568, 0.2, "sine", 0.09, 0.09); };
const jingle = () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, "triangle", 0.16, i * 0.11));
const stampSound = () => { tone(95, 0.22, "sine", 0.42); knock(); };
const buzz = (ms = 40) => { if (!muted && navigator.vibrate) navigator.vibrate(ms); };
function updateMuteBtn() { $("mute-btn").innerHTML = `<svg class="ic"><use href="#i-${muted ? "mute" : "sound"}"/></svg>`; }
$("mute-btn").onclick = () => {
  muted = !muted;
  localStorage.setItem("domino-muted", muted ? "1" : "0");
  updateMuteBtn();
  if (!muted) ding();
};
updateMuteBtn();

/* ================= تنبيه خشبي ================= */
let toastTimer = null;
function toast(msg, ms = 2200) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

/* ================= شرائح مقاعد صغيرة (اسم + عدد + اتصال) ================= */
const cleanName = (n) => String(n || "لاعب").replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, "").trim() || "لاعب";
function seatChipEl(seatIdx, name, opts = {}) {
  const c = document.createElement("div");
  c.className = "seat-chip" + (opts.turn ? " turn" : "") + (opts.ghost ? " ghost" : "");
  c.dataset.seat = seatIdx;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const plate = document.createElement("div");
  plate.className = "nameplate";
  if (opts.host) plate.innerHTML += `<span class="host-star">★</span>`;
  const nm = document.createElement("span");
  nm.className = "nm"; nm.textContent = name;
  plate.appendChild(nm);
  if (opts.count !== undefined) {
    const cnt = document.createElement("span");
    cnt.className = "cnt"; cnt.textContent = opts.count;
    plate.appendChild(cnt);
  }
  if (opts.connected !== undefined) {
    const dot = document.createElement("span");
    dot.className = "dot" + (opts.connected ? "" : " off");
    plate.appendChild(dot);
  }
  c.append(bubble, plate);
  return c;
}
const bubbleTimers = {};
function sayBubble(seatIdx, text, ms = 2700) {
  document.querySelectorAll(`.seat-chip[data-seat="${seatIdx}"] .bubble`).forEach((b) => {
    b.textContent = text;
    b.classList.add("show");
    clearTimeout(bubbleTimers[seatIdx]);
    bubbleTimers[seatIdx] = setTimeout(() => b.classList.remove("show"), ms);
  });
  const emoji = (text.match(/[\u{1F300}-\u{1FAFF}]/u) || [])[0];
  if (emoji) {
    document.querySelectorAll(`.seat-chip[data-seat="${seatIdx}"]`).forEach((c) => {
      const r = document.createElement("span");
      r.className = "float-react"; r.textContent = emoji;
      c.appendChild(r);
      setTimeout(() => r.remove(), 1750);
    });
  }
}

/* ================= الحجر ================= */
function halfEl(n) {
  const half = document.createElement("div");
  half.className = "half";
  for (let i = 0; i < 9; i++) {
    const pip = document.createElement("div");
    pip.className = "pip" + (PIP_MAP[n].includes(i) ? " on" : "");
    half.appendChild(pip);
  }
  return half;
}
function tileEl(a, b, opts = {}) {
  const t = document.createElement("div");
  t.className = "tile" + (a === b && opts.doubleCross ? " double" : "");
  if (opts.unit) t.style.setProperty("--u", opts.unit + "px");
  t.appendChild(halfEl(a));
  t.appendChild(halfEl(b));
  t.title = a + "|" + b;
  return t;
}
function backsEl(count) {
  const box = document.createDocumentFragment();
  for (let i = 0; i < Math.min(count, 12); i++) {
    const b = document.createElement("span");
    b.className = "tile-back";
    box.appendChild(b);
  }
  return box;
}
let pendingSourceRect = null;
function flyTile(targetEl, sourceRect, thump = true) {
  if (!targetEl || !sourceRect) return;
  const tr = targetEl.getBoundingClientRect();
  if (!tr.width) return;
  const clone = targetEl.cloneNode(true);
  clone.classList.add("fly-clone");
  clone.classList.remove("last-played", "end-glow", "land");
  clone.querySelectorAll(".end-badge").forEach((b) => b.remove());
  const rot = parseFloat(targetEl.dataset.rot || "0");
  const cx = tr.left + tr.width / 2, cy = tr.top + tr.height / 2;
  Object.assign(clone.style, {
    left: cx + "px", top: cy + "px",
    width: targetEl.offsetWidth + "px", height: targetEl.offsetHeight + "px",
  });
  document.body.appendChild(clone);
  targetEl.style.visibility = "hidden";
  const dx = sourceRect.left + sourceRect.width / 2 - cx;
  const dy = sourceRect.top + sourceRect.height / 2 - cy;
  const sc = Math.max(0.6, Math.min(1.25, Math.sqrt((sourceRect.width * sourceRect.height) / Math.max(tr.width * tr.height, 1)) * 0.9));
  clone.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) rotate(${rot - 9}deg) scale(${sc})`;
  clone.style.boxShadow = "0 26px 36px rgba(0,0,0,.55)";
  requestAnimationFrame(() => requestAnimationFrame(() => {
    clone.style.transition = "transform .42s cubic-bezier(.2,.85,.3,1), box-shadow .42s ease";
    clone.style.transform = `translate(-50%,-50%) rotate(${rot}deg) scale(1.07)`;
    clone.style.boxShadow = "0 5px 8px rgba(0,0,0,.5)";
  }));
  setTimeout(() => {
    clone.remove();
    targetEl.style.visibility = "";
    if (thump) {
      targetEl.classList.add("land");
      knock(); buzz(35);
      const scene = $("scene");
      scene.classList.remove("shake"); void scene.offsetWidth; scene.classList.add("shake");
      setTimeout(() => targetEl.classList.remove("land"), 320);
    }
  }, 445);
}

/* ================= لحظات: بانر / كونفيتي / توزيع ================= */
let bannerTimer = null;
function showBanner(html, ms = 1500) {
  const ov = $("banner-overlay");
  ov.innerHTML = html;
  ov.classList.add("show");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { ov.classList.remove("show"); ov.innerHTML = ""; }, ms);
}
function confettiBurst() {
  const box = $("confetti");
  box.innerHTML = "";
  box.classList.remove("hidden");
  const colors = ["#F6CE5B", "#2ECC71", "#3FA7D6", "#E4572E", "#FFF6DE", "#B06A9B"];
  for (let i = 0; i < 90; i++) {
    const p = document.createElement("i");
    const s = 6 + Math.random() * 7;
    p.style.cssText = `left:${Math.random() * 100}%;width:${s}px;height:${s * (0.5 + Math.random())}px;background:${colors[i % colors.length]};animation-duration:${1.7 + Math.random() * 1.5}s;animation-delay:${Math.random() * 0.45}s;transform:rotate(${Math.random() * 360}deg)`;
    box.appendChild(p);
  }
  setTimeout(() => { box.classList.add("hidden"); box.innerHTML = ""; }, 3800);
}
function dealAnimation() {
  // أحجار مقلوبة بتطير من نص الترابيزة للمقاعد
  const scene = $("scene").getBoundingClientRect();
  const cx = scene.left + scene.width / 2, cy = scene.top + scene.height * 0.46;
  document.querySelectorAll("#game-seats .seat-chip, #hand .tile").forEach((target, i) => {
    if (i > 13) return;
    const tr = target.getBoundingClientRect();
    if (!tr.width) return;
    const b = document.createElement("span");
    b.className = "tile-back";
    b.style.cssText = `position:fixed;z-index:84;left:${cx - 12}px;top:${cy - 20}px;margin:0;pointer-events:none;transition:transform .55s cubic-bezier(.2,.85,.3,1),opacity .55s;transition-delay:${i * 55}ms`;
    document.body.appendChild(b);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      b.style.transform = `translate(${tr.left + tr.width / 2 - cx}px,${tr.top + tr.height / 2 - cy}px) rotate(${Math.random() * 70 - 35}deg) scale(.8)`;
      b.style.opacity = "0.15";
    }));
    setTimeout(() => b.remove(), 700 + i * 55);
  });
  drawSound();
}
function trophySVG(size = 92) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">
    <path d="M28 12h44v22a22 22 0 0 1-44 0z" fill="#F6CE5B" stroke="#9A6A10" stroke-width="3"/>
    <path d="M28 18H14a14 14 0 0 0 15 20M72 18h14a14 14 0 0 1-15 20" fill="none" stroke="#E9B949" stroke-width="7" stroke-linecap="round"/>
    <path d="M34 18h32v14a16 16 0 0 1-32 0z" fill="#FFE08A"/>
    <path d="M50 24l3.2 6.5 7.2 1-5.2 5 1.2 7.1L50 40.2l-6.4 3.4 1.2-7.1-5.2-5 7.2-1z" fill="#B7791F"/>
    <rect x="45" y="54" width="10" height="14" fill="#D9940D"/>
    <path d="M34 82h32l-4-14H38z" fill="#8A5A33" stroke="#5C3A1E" stroke-width="2.5"/>
    <rect x="30" y="80" width="40" height="8" rx="3" fill="#5C3A1E"/>
  </svg>`;
}

/* ================= اتصال ================= */
function connect(then) {
  if (ws && ws.readyState === WebSocket.OPEN) { then && then(); return; }
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => then && then();
  ws.onmessage = (e) => handleMsg(JSON.parse(e.data));
  ws.onclose = () => {
    if (intentionalLeave) return;
    if (myCode && myToken) {
      toast("📡…", 3000);
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => connect(() => send({ type: "reconnect", code: myCode, token: myToken })), 1500);
    }
  };
}
function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function handleMsg(msg) {
  if (msg.type === "error") { toast(msg.msg, 3000); buzz(90); return; }
  if (msg.type === "joined") {
    myCode = msg.code; myToken = msg.token; mySeat = msg.seat;
    localStorage.setItem("domino-session", JSON.stringify({ code: myCode, token: myToken }));
    history.replaceState(null, "", "?room=" + myCode);
    return;
  }
  if (msg.type === "left") {
    intentionalLeave = true;
    myCode = myToken = mySeat = null; view = null;
    prevTurn = prevRound = null; resultShownFor = -1;
    localStorage.removeItem("domino-session");
    history.replaceState(null, "", location.pathname);
    show("home");
    return;
  }
  if (msg.type === "state") {
    view = msg;
    mySeat = msg.mySeat;
    handleEvent(msg);
    render();
  }
}
function seatName(i) {
  return view && view.seats[i] ? cleanName(view.seats[i].name) : "لاعب";
}
function handleEvent(v) {
  if (!v.lastEvent || v.eventSeq <= lastEventSeq) return;
  lastEventSeq = v.eventSeq;
  const ev = v.lastEvent;
  const who = ev.player === v.mySeat ? "انت" : seatName(ev.player);
  if ((ev.kind === "played" || ev.kind === "domino") && ev.player !== v.mySeat) {
    const ch = document.querySelector(`#game-seats .seat-chip[data-seat="${ev.player}"]`);
    if (ch) pendingSourceRect = ch.getBoundingClientRect();
  }
  const myTeam = v.seats[v.mySeat] ? v.seats[v.mySeat].team : 0;
  switch (ev.kind) {
    case "played": break;
    case "drew":
      sayBubble(ev.player, "🎲");
      drawSound(); break;
    case "passed":
      sayBubble(ev.player, "😅");
      stampSound(); buzz(70); break;
    case "domino": {
      const winnerTeam = v.seats[ev.player] ? v.seats[ev.player].team : null;
      sayBubble(ev.player, "🎉", 3200);
      showBanner(`<div class="big-banner">دومينو!</div>`, 1650);
      if (winnerTeam === myTeam) { confettiBurst(); jingle(); }
      else tone(330, 0.3, "triangle", 0.14);
      buzz([60, 40, 120]); break;
    }
    case "blocked":
      showBanner(`<div class="blocked-stamp">قفلة!</div>`, 1650);
      stampSound(); buzz(120); break;
    case "chat":
      sayBubble(ev.player, ev.text, 3000);
      tone(740, 0.09, "sine", 0.09); break;
    case "joinedRoom": toast(`👋 ${who}`); ding(); break;
    case "leftRoom": toast(`🚪 ${who} 🤖`); break;
    case "started":
    case "roundStarted": {
      const round = v.game ? v.game.round : 1;
      showBanner(`<div class="round-banner">${round}</div>`, 1400);
      setTimeout(dealAnimation, 250);
      resultShownFor = -1;
      break;
    }
  }
}

/* ================= شاشات ================= */
function show(name) {
  for (const s of ["home", "lobby", "game"])
    $("screen-" + s).classList.toggle("hidden", s !== name);
  if (name !== "game") $("result-modal").classList.remove("show");
}
function render() {
  if (!view) return;
  if (!view.started) { renderLobby(); show("lobby"); }
  else { renderGame(); show("game"); }
}
function posLabel(mode, seat, mySeatIdx) {
  if (seat === mySeatIdx) return "انت";
  if (mode === "2v2") return seat === (mySeatIdx + 2) % 4 ? "شريكك قصادك" : "خصمك";
  return "خصمك";
}
function relPos(seat, mySeatIdx, n) {
  const rel = (seat - mySeatIdx + n) % n;
  if (rel === 0) return "bottom";
  if (n === 2) return "top";
  return rel === 2 ? "top" : rel === 1 ? "left" : "right";
}

/* ================= اللوبي ================= */
function renderLobby() {
  $("lobby-code").textContent = view.code;
  const box = $("lobby-seats");
  box.innerHTML = "";
  const n = view.seats.length;
  view.seats.forEach((seat, i) => {
    const wrap = document.createElement("div");
    wrap.className = "lobby-seat seat-pos-" + relPos(i, view.mySeat, n);
    if (seat) {
      wrap.appendChild(seatChipEl(i, cleanName(seat.name), {
        host: i === view.hostSeat, connected: seat.connected,
      }));
    } else {
      wrap.appendChild(seatChipEl(i, "…", { ghost: true }));
    }
    box.appendChild(wrap);
  });
  const filled = view.seats.filter(Boolean).length;
  const total = view.seats.length;
  const isHost = view.mySeat === view.hostSeat;
  $("lobby-hint").textContent = filled + "/" + total;
  $("fill-bots-row").classList.toggle("hidden", !isHost);
  $("fill-bots-lobby").checked = view.fillBots;
  const startBtn = $("start-btn");
  startBtn.classList.toggle("hidden", !isHost);
  startBtn.disabled = !(filled === total || view.fillBots);
  startBtn.innerHTML = `<svg class="ic"><use href="#i-play"/></svg>`;
}

/* ================= اللعب ================= */
function renderGame() {
  const g = view.game;
  const mode = view.mode;
  $("screen-game").classList.toggle("mode-2v2", mode === "2v2");
  const myTeam = view.seats[view.mySeat].team;
  const teamNames = (team) => view.seats
    .map((s, i) => (s && s.team === team ? (i === view.mySeat ? "انت" : cleanName(s.name)) : null))
    .filter(Boolean).join(" + ");
  $("score-pill").innerHTML =
    `<span class="pts gold">${g.scores[myTeam]}</span>` +
    `<span class="mid"><b>${g.round}</b><span>${g.target}</span></span>` +
    `<span class="pts">${g.scores[1 - myTeam]}</span>`;
  $("room-label").textContent = view.code;

  renderGameSeats();
  renderChain();
  renderHand();

  const myTurn = g.phase === "playing" && g.turn === view.mySeat;
  if (myTurn && prevTurn !== view.mySeat && g.phase === "playing") ding();
  prevTurn = g.turn;

  const pile = $("boneyard-pile");
  pile.classList.toggle("hidden", mode !== "1v1");
  pile.classList.toggle("can", !!g.canDraw);
  $("boneyard-cnt").textContent = g.boneyardCount;
  $("pass-btn").classList.toggle("hidden", !g.canPass);

  if (g.phase !== "playing" && g.result) {
    if (resultShownFor !== g.round * 10 + (g.phase === "matchEnd" ? 1 : 0)) {
      resultShownFor = g.round * 10 + (g.phase === "matchEnd" ? 1 : 0);
      setTimeout(() => { if (view && view.game.phase !== "playing") renderResult(); }, 1500);
    }
  } else $("result-modal").classList.remove("show");
}

function renderGameSeats() {
  const g = view.game;
  const box = $("game-seats");
  box.innerHTML = "";
  const n = view.seats.length;
  view.seats.forEach((seat, i) => {
    if (!seat || i === view.mySeat) return; // إيدي باينة، مفيش شريحة ليا
    const wrap = document.createElement("div");
    const isMe = false;
    const pos = isMe ? "me" : relPos(i, view.mySeat, n);
    wrap.className = "game-seat pos-" + pos;
    wrap.appendChild(seatChipEl(i, isMe ? "انت" : cleanName(seat.name), {
      count: seat.handCount,
      turn: g.phase === "playing" && g.turn === i,
      connected: seat.connected,
    }));
    box.appendChild(wrap);
  });
}

let prevChainKeys = [];
let lastPlayedIdx = -1, lastPlayedAt = 0;
/* ===== مسار السلسلة: تبدأ من منتصف الشاشة وتلف حوله =====
   قصيرة: خط مستقيم في المنتصف. طويلة: خط واحد على مسار مستطيل مدوّر
   الزوايا متمركز في منطقة اللعب يكبر معها، كل حجر موجّه باتجاه المسار
   وملتصق بالتالي، ولو تجاوز المحيط يكمل حلزونيًا لإطار داخلي. */
function loopSegments(cx, cy, hw, hh, r) {
  const segs = [];
  const line = (x1, y1, x2, y2) => {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const ang = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
    segs.push({ len, at: (d) => ({ x: x1 + (x2 - x1) * d / len, y: y1 + (y2 - y1) * d / len, angle: ang }) });
  };
  const arc = (ccx, ccy, a0, a1) => {
    const len = Math.abs(a1 - a0) * Math.PI / 180 * r;
    segs.push({
      len,
      at: (d) => {
        const th = (a0 + (a1 - a0) * d / len) * Math.PI / 180;
        return { x: ccx + r * Math.cos(th), y: ccy + r * Math.sin(th), angle: th * 180 / Math.PI + 90 };
      },
    });
  };
  line(cx, cy + hh, cx - hw + r, cy + hh);            // الأسفل: من المنتصف لليسار
  arc(cx - hw + r, cy + hh - r, 90, 180);             // ركن أسفل يسار
  line(cx - hw, cy + hh - r, cx - hw, cy - hh + r);   // الجانب الأيسر صعودًا
  arc(cx - hw + r, cy - hh + r, 180, 270);            // ركن أعلى يسار
  line(cx - hw + r, cy - hh, cx + hw - r, cy - hh);   // الأعلى يمينًا
  arc(cx + hw - r, cy - hh + r, 270, 360);            // ركن أعلى يمين
  line(cx + hw, cy - hh + r, cx + hw, cy + hh - r);   // الجانب الأيمن نزولًا
  arc(cx + hw - r, cy + hh - r, 0, 90);               // ركن أسفل يمين
  line(cx + hw - r, cy + hh, cx, cy + hh);            // الأسفل عودة للمنتصف
  return segs;
}
function pathPoint(segs, s) {
  const total = pathLength(segs);
  let d = ((s % total) + total) % total;
  for (const seg of segs) {
    if (d <= seg.len) return seg.at(Math.max(0, d));
    d -= seg.len;
  }
  return segs[segs.length - 1].at(segs[segs.length - 1].len);
}
const pathLength = (segs) => segs.reduce((a, s) => a + s.len, 0);
/* يحسب حجم الحجر ومواضع السلسلة. extents: امتداد كل حجر على المسار بوحدات u.
   السلسلة القصيرة خط مستقيم في منتصف منطقة اللعب تمامًا، وكل ما تطول تلف
   حول المنتصف في إطار يكبر تدريجيًا لحد ما يملأ المنطقة، وبعدها تصغر
   الأحجار، ولو تجاوزت المحيط عند أصغر حجم تكمل حلزونيًا لإطار داخلي. */
function chainPathLayout(zoneW, zoneH, extents, insetXBase) {
  const gap = 2;
  const totalExt = extents.reduce((a, e) => a + e, 0);
  for (let u = 42; u >= 15; u -= 1) {
    const L = totalExt * u + gap * (extents.length - 1);
    // قصيرة: خط مستقيم متمركز أفقيًا ورأسيًا
    if (L <= zoneW - 28 && u * 2 <= zoneH - 24) {
      const pts = [];
      let x = zoneW / 2 - L / 2;
      extents.forEach((e) => { pts.push({ x: x + e * u / 2, y: zoneH / 2, angle: 0 }); x += e * u + gap; });
      return { u, pts };
    }
    const ix = Math.max(insetXBase, u + 7);
    const iy = Math.max(30, u + 7);
    const hwMax = zoneW / 2 - ix, hhMax = zoneH / 2 - iy;
    if (hwMax < 56 || hhMax < 44) continue;
    const rMax = Math.min(64, hwMax * 0.55, hhMax * 0.42);
    const Pmax = pathLength(loopSegments(zoneW / 2, zoneH / 2, hwMax, hhMax, rMax));
    if (L > Pmax - 16 && u > 15) continue;
    if (L <= Pmax - 16) {
      // إطار متمركز يكبر مع طول السلسلة
      const f = Math.min(1, (L + 34) / Pmax);
      const hw = Math.max(64, hwMax * f), hh = Math.max(52, hhMax * f);
      const r = Math.min(64, hw * 0.55, hh * 0.42);
      const segs = loopSegments(zoneW / 2, zoneH / 2, hw, hh, r);
      const pts = [];
      let s = -L / 2; // منتصف السلسلة عند أسفل منتصف الإطار
      extents.forEach((e) => { pts.push(pathPoint(segs, s + e * u / 2)); s += e * u + gap; });
      return { u, pts };
    }
    // حلزوني للداخل: إطار ثانٍ أصغر يكمل الخط
    const segs = loopSegments(zoneW / 2, zoneH / 2, hwMax, hhMax, rMax);
    const dIn = 2 * u + 16;
    const inner = loopSegments(zoneW / 2, zoneH / 2, hwMax - dIn, hhMax - dIn, Math.max(24, rMax - dIn * 0.6));
    const join = [{ len: dIn, at: (d) => ({ x: zoneW / 2, y: zoneH / 2 + hhMax - d, angle: -90 }) }];
    const allSegs = [...segs, ...join, ...inner];
    const pts = [];
    let s = 0;
    extents.forEach((e) => { pts.push(pathPoint(allSegs, s + e * u / 2)); s += e * u + gap; });
    return { u, pts };
  }
  return { u: 15, pts: extents.map(() => ({ x: zoneW / 2, y: zoneH / 2, angle: 0 })) };
}
/* ميلان ولون ثابتان لكل حجر كأنه موضوع بيد بشرية */
function tileSeed(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}
const IVORY_TINTS = ["#FFFEF5", "#FFF9E8", "#FCF3DC", "#FFFDF2", "#F9EFD2"];
function applyTileWear(el, seedStr) {
  const h = tileSeed(seedStr);
  el.style.setProperty("--ivory-hi", IVORY_TINTS[h % IVORY_TINTS.length]);
  return ((h % 33) - 16) / 10; // ميلان -1.6..1.6 درجة
}

function renderChain() {
  const g = view.game;
  const chainEl = $("chain");
  const keys = g.chain.map((c) => c.a + "-" + c.b + "-" + c.player);
  let justPlayed = -1;
  if (keys.length === prevChainKeys.length + 1) {
    justPlayed = keys[0] === prevChainKeys[0] ? keys.length - 1 : 0;
    if (prevChainKeys.length === 0) justPlayed = 0;
    lastPlayedIdx = justPlayed;
    lastPlayedAt = Date.now();
  } else if (keys.length < prevChainKeys.length) lastPlayedIdx = -1;
  prevChainKeys = keys;

  chainEl.innerHTML = "";
  if (!g.chain.length) {
    const ghost = tileEl(6, 6, { unit: 40, doubleCross: true });
    ghost.classList.add("chain-ghost");
    chainEl.appendChild(ghost);
    pendingSourceRect = null;
    return;
  }
  const zone = $("chain-zone");
  const extents = g.chain.map((c) => (c.left === c.right ? 1 : 2));
  const { u, pts } = chainPathLayout(zone.clientWidth, zone.clientHeight, extents, 6);
  const tileEls = [];
  g.chain.forEach((c, idx) => {
    const el = tileEl(c.left, c.right, { unit: u, doubleCross: true });
    const jitter = applyTileWear(el, keys[idx]);
    const rot = pts[idx].angle + jitter;
    el.classList.add("path-tile");
    el.style.left = pts[idx].x + "px";
    el.style.top = pts[idx].y + "px";
    el.style.setProperty("--rot", rot + "deg");
    el.style.transform = `translate(-50%,-50%) rotate(${rot}deg)`;
    el.dataset.rot = rot;
    const isFirst = idx === 0, isLast = idx === g.chain.length - 1;
    if ((isFirst || isLast) && g.phase === "playing") {
      el.classList.add("end-glow");
      el.dataset.end = isFirst && isLast ? "both" : isFirst ? "left" : "right";
      const mkBadge = (cls, val) => {
        const b = document.createElement("span");
        b.className = "end-badge " + cls;
        b.textContent = val;
        el.appendChild(b);
      };
      if (isFirst) mkBadge("bl", g.openLeft);
      if (isLast) mkBadge("br", g.openRight);
    }
    if (idx === lastPlayedIdx && Date.now() - lastPlayedAt < 1600) el.classList.add("last-played");
    tileEls[idx] = el;
    chainEl.appendChild(el);
  });
  if (justPlayed >= 0 && pendingSourceRect) flyTile(tileEls[justPlayed], pendingSourceRect);
  pendingSourceRect = null;
}

/* اليد على الحامل: مروحية، سحب بالإصبع أو لمس */
let dragSuppressClickUntil = 0;
function renderHand() {
  const g = view.game;
  const handEl = $("hand");
  handEl.innerHTML = "";
  const playable = new Map();
  g.myLegalMoves.forEach((m) => {
    if (!playable.has(m.tileId)) playable.set(m.tileId, []);
    playable.get(m.tileId).push(m.side);
  });
  const myTurn = g.phase === "playing" && g.turn === view.mySeat;
  const hand = [...g.myHand].sort((x, y) => (y.a + y.b) - (x.a + x.b));
  const mid = (hand.length - 1) / 2;
  hand.forEach((t, i) => {
    const el = tileEl(t.a, t.b);
    const tilt = (i - mid) * 3.2;
    el.style.transform = `rotate(${tilt}deg) translateY(${Math.abs(i - mid) * 2.4}px)`;
    const sides = playable.get(t.id);
    if (myTurn && sides) el.classList.add("playable");
    else if (myTurn) el.classList.add("dim");
    if (selectedTile === t.id) el.classList.add("selected");
    el.dataset.tileId = t.id;
    attachTilePointer(el, t, sides, myTurn);
    handEl.appendChild(el);
  });
  if (!selectedTile) $("side-choice").classList.remove("show");
}
function attachTilePointer(el, t, sides, myTurn) {
  const g = view.game;
  let startX = 0, startY = 0, dragging = false, clone = null, hotSide = null;
  const endEls = () => [...document.querySelectorAll("#chain .tile[data-end]")];
  const clearHot = () => endEls().forEach((e) => e.classList.remove("drop-hot"));
  el.addEventListener("pointerdown", (e) => {
    startX = e.clientX; startY = e.clientY; dragging = false; hotSide = null;
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!myTurn || !sides) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (!dragging && Math.hypot(dx, dy) > 11) {
      dragging = true;
      const r = el.getBoundingClientRect();
      clone = el.cloneNode(true);
      clone.classList.add("drag-clone");
      clone.classList.remove("playable", "selected");
      Object.assign(clone.style, {
        left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px",
        transform: "rotate(0deg) scale(1.08)",
      });
      document.body.appendChild(clone);
      el.classList.add("drag-src");
      tone(520, 0.07, "sine", 0.08);
    }
    if (dragging && clone) {
      const r = el.getBoundingClientRect();
      clone.style.left = (e.clientX - r.width / 2) + "px";
      clone.style.top = (e.clientY - r.height / 2) + "px";
      hotSide = null;
      let best = 105;
      endEls().forEach((endEl) => {
        const er = endEl.getBoundingClientRect();
        const d = Math.hypot(e.clientX - (er.left + er.width / 2), e.clientY - (er.top + er.height / 2));
        const endSide = endEl.dataset.end === "both" ? sides[0] : endEl.dataset.end;
        if (sides.includes(endSide) && d < best) { best = d; hotSide = endSide; }
      });
      endEls().forEach((endEl) => {
        const endSide = endEl.dataset.end === "both" ? sides[0] : endEl.dataset.end;
        endEl.classList.toggle("drop-hot", hotSide === endSide);
      });
    }
  });
  const finish = (e) => {
    clearHot();
    if (clone) { clone.remove(); clone = null; }
    el.classList.remove("drag-src");
    if (dragging) {
      dragSuppressClickUntil = Date.now() + 350;
      dragging = false;
      if (hotSide) {
        playTile(t.id, hotSide, { left: e.clientX - 25, top: e.clientY - 50, width: 50, height: 100 });
      } else {
        toast("🎯");
        renderHand();
      }
      return;
    }
    // لمسة عادية
    if (Date.now() < dragSuppressClickUntil) return;
    if (!myTurn) { toast("⏳"); return; }
    if (!sides) {
      toast(g.chain.length === 0 && g.forcedTileId ? "6|6" : g.canDraw ? "🎲" : `${g.openLeft} • ${g.openRight}`);
      buzz(60);
      return;
    }
    if (sides.length === 1 || g.openLeft === g.openRight) {
      playTile(t.id, sides[0], el.getBoundingClientRect());
    } else {
      selectedTile = t.id;
      showSideChoice(t, el.getBoundingClientRect());
      renderHand();
    }
  };
  el.addEventListener("pointerup", finish);
  el.addEventListener("pointercancel", () => { clearHot(); if (clone) clone.remove(); clone = null; dragging = false; el.classList.remove("drag-src"); });
}
function showSideChoice(tile, rect) {
  const g = view.game;
  const box = $("side-choice");
  box.classList.add("show");
  $("side-left-btn").innerHTML = `<svg class="ic"><use href="#i-arrow-r"/></svg> ${g.openLeft}`;
  $("side-right-btn").innerHTML = `${g.openRight} <svg class="ic"><use href="#i-arrow-l"/></svg>`;
  $("side-left-btn").onclick = () => playTile(tile.id, "left", rect);
  $("side-right-btn").onclick = () => playTile(tile.id, "right", rect);
  toast("↔️");
}
function playTile(tileId, side, rect) {
  if (rect) pendingSourceRect = rect;
  selectedTile = null;
  $("side-choice").classList.remove("show");
  buzz(25);
  send({ type: "move", tileId, side });
}

function renderResult() {
  const g = view.game, r = g.result;
  const myTeam = view.seats[view.mySeat].team;
  const iWon = r.winnerTeam === myTeam;
  const title = r.kind === "domino" ? "دومينو!" : "قفلة!";
  $("result-trophy").innerHTML = iWon && r.winnerTeam !== null ? trophySVG(96) : "";
  $("result-stars").textContent = g.phase === "matchEnd" && iWon ? "★★★" : iWon && r.winnerTeam !== null ? "★★☆" : "";
  $("result-title").textContent = title;
  const ptsEl = $("result-points");
  if (r.winnerTeam === null) ptsEl.textContent = "+0";
  else {
    const target = r.points, t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / 750);
      ptsEl.textContent = "+" + Math.round(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  let html = "<table>";
  view.seats.forEach((seat, i) => {
    const tiles = r.remainingHands[i].map((t) => `<span class="mini-tile">${t.a}|${t.b}</span>`).join("") || "—";
    html += `<tr><td>${i === view.mySeat ? "انت" : cleanName(seat.name)}</td><td>${tiles}</td><td>${r.handSums[i]}</td></tr>`;
  });
  html += `</table><p class="score-line"><b>${g.scores[0]}</b> — <b>${g.scores[1]}</b></p>`;
  $("result-detail").innerHTML = html;
  $("next-round-btn").classList.toggle("hidden", g.phase === "matchEnd");
  $("new-match-btn").classList.toggle("hidden", g.phase !== "matchEnd");
  $("result-modal").classList.add("show");
}

/* ================= أزرار ================= */
function myName() {
  const n = $("name-input").value.trim();
  if (!n) { toast("✍️"); $("name-input").focus(); return null; }
  localStorage.setItem("domino-name", n);
  return n;
}
function createRoom(mode) {
  const name = myName(); if (!name) return;
  intentionalLeave = false;
  knock();
  connect(() => send({ type: "create", name, mode, fillBots: $("fill-bots").checked }));
}
$("create-2v2-btn").onclick = () => createRoom("2v2");
$("create-1v1-btn").onclick = () => createRoom("1v1");
$("vs-bot-btn").onclick = () => {
  const name = myName(); if (!name) return;
  intentionalLeave = false;
  knock();
  connect(() => send({ type: "create", name, mode: "1v1", fillBots: true, autoStart: true, botLevel: "medium" }));
};
$("join-btn").onclick = () => {
  const name = myName(); if (!name) return;
  const code = $("join-code").value.trim();
  if (!/^\d{4}$/.test(code)) { toast("0000"); buzz(70); return; }
  intentionalLeave = false;
  knock();
  connect(() => send({ type: "join", name, code }));
};
$("join-code").addEventListener("keydown", (e) => { if (e.key === "Enter") $("join-btn").click(); });
$("name-input").addEventListener("keydown", (e) => { if (e.key === "Enter") $("create-2v2-btn").click(); });

$("start-btn").onclick = () => { knock(); send({ type: "start" }); };
$("fill-bots-lobby").onchange = (e) => send({ type: "setFillBots", value: e.target.checked });
$("boneyard-pile").onclick = () => {
  if (!view || !view.game) return;
  if (view.game.canDraw) {
    pendingSourceRect = $("boneyard-pile").getBoundingClientRect();
    drawSound(); buzz(30);
    send({ type: "draw" });
  } else if (view.game.turn === view.mySeat) toast("👆");
  else toast("🎲");
};
$("pass-btn").onclick = () => { stampSound(); buzz(90); send({ type: "pass" }); };
$("next-round-btn").onclick = () => { $("result-modal").classList.remove("show"); send({ type: "nextRound" }); };
$("new-match-btn").onclick = () => { $("result-modal").classList.remove("show"); resultShownFor = -1; send({ type: "newMatch" }); };

function leaveRoom() {
  if (confirm("تقوم؟")) send({ type: "leave" });
}
$("leave-lobby-btn").onclick = leaveRoom;
$("leave-game-btn").onclick = leaveRoom;
$("result-leave-btn").onclick = leaveRoom;

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta);
    ta.select(); document.execCommand("copy"); ta.remove();
    toast(okMsg);
  }
}
const inviteLink = () => `${location.origin}${location.pathname}?room=${myCode}`;
$("copy-code-btn").onclick = () => copyText(myCode, "✔");
$("copy-link-btn").onclick = () => copyText(inviteLink(), "✔");
$("whatsapp-btn").onclick = () => {
  const text = `يالا نلعب دومينو مصري! ادخل الغرفة دي: ${inviteLink()} (الكود ${myCode})`;
  window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank");
};

$("rules-btn-home").onclick = () => $("rules-modal").classList.add("show");
$("rules-btn-game").onclick = () => $("rules-modal").classList.add("show");
$("rules-close-btn").onclick = () => $("rules-modal").classList.remove("show");
$("rules-modal").addEventListener("click", (e) => { if (e.target.id === "rules-modal") e.target.classList.remove("show"); });

/* عبارات سريعة: درج + فقاعة من شريحة المقعد */
QUICK_CHAT.forEach((text, i) => {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = () => {
    $("chat-tray").classList.remove("show");
    send({ type: "chat", index: i });
  };
  $("chat-tray").appendChild(b);
});
$("chat-btn").onclick = () => $("chat-tray").classList.toggle("show");

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (view && view.started) renderChain(); }, 150);
});

/* ================= ديكور خفيف: أحجار حول العنوان ================= */
(function decorate() {
  const tt = $("title-tiles");
  [[6, 6, "3%", "86px", -14], [5, 3, "88%", "76px", 16], [2, 6, "5%", "196px", 11], [4, 4, "90%", "208px", -10]]
    .forEach(([a, b, left, top, rot]) => {
      const t = tileEl(a, b, { unit: 24, doubleCross: true });
      t.style.cssText += `left:${left};top:${top};transform:rotate(${rot}deg);opacity:1`;
      tt.appendChild(t);
    });
})();

/* ================= بداية ================= */
$("name-input").value = localStorage.getItem("domino-name") || "";
const roomParam = new URLSearchParams(location.search).get("room");
if (roomParam && /^\d{4}$/.test(roomParam)) {
  $("join-code").value = roomParam;
  toast(roomParam, 3200);
}
try {
  const saved = JSON.parse(localStorage.getItem("domino-session") || "null");
  if (saved && saved.code && saved.token && (!roomParam || roomParam === saved.code)) {
    myCode = saved.code; myToken = saved.token;
    connect(() => send({ type: "reconnect", code: myCode, token: myToken }));
  }
} catch (e) { /* جلسة قديمة بايظة */ }
