"use strict";
/* Clap & Fight Timer, web version for iPhone (and any browser).
   Same rules as the Android app: Get ready, then each round runs Fight, Out, Rest. */

const VERSION = "1.0";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const now = () => performance.now();

/* ---------------- settings ---------------- */
const DEFAULTS = {
  fightSec: 180, outSec: 0, restSec: 300, rounds: 6, readySec: 10,
  clapWarning: true, micOn: true, clapControl: true, voiceControl: false, sensitivity: 1,
  musicOn: false, shuffle: true, musicVolume: 0.6,
};
const KEY = "cft-settings";
let cfg = load();

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; }
  catch { return { ...DEFAULTS }; }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch {}
}
function setCfg(patch) {
  cfg = { ...cfg, ...patch };
  save();
  renderSetup();
  refreshMic();
}
const handsFree = () => cfg.micOn && (cfg.clapControl || cfg.voiceControl);

function fmt(total) {
  const s = Math.max(0, Math.round(total));
  if (s >= 3600) return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/* ---------------- setup screen ---------------- */
function renderSetup() {
  $$(".time-card").forEach((card) => {
    const v = cfg[card.dataset.key];
    card.querySelector(".val").textContent = v === 0 ? "Off" : fmt(v);
  });
  $("#roundsVal").textContent = cfg.rounds;
  $("#readyVal").textContent = cfg.readySec === 0 ? "Off" : `${cfg.readySec}s`;
  $$("[data-bool]").forEach((el) => { el.checked = !!cfg[el.dataset.bool]; });
  $("#micOpts").hidden = !cfg.micOn;
  $$("#sens button").forEach((b) => b.classList.toggle("on", +b.dataset.sens === cfg.sensitivity));
  $("#musicOpts").hidden = !cfg.musicOn;
  $("#musicVol").value = cfg.musicVolume;
  const total = cfg.readySec + cfg.rounds * (cfg.fightSec + cfg.outSec) + Math.max(0, cfg.rounds - 1) * cfg.restSec;
  $("#total").textContent = `Total workout: ${fmt(total)}`;
  songCountText();
}

$$(".time-card").forEach((card) => {
  const key = card.dataset.key, min = +card.dataset.min;
  card.querySelectorAll("[data-step]").forEach((b) =>
    b.addEventListener("click", () => setCfg({ [key]: clamp(cfg[key] + +b.dataset.step, min, 3600) })));
  card.querySelector("[data-edit]").addEventListener("click", () =>
    openDialog(card.querySelector(".lbl").textContent, key, min));
});
$$("[data-count]").forEach((b) => b.addEventListener("click", () => {
  const k = b.dataset.count, d = +b.dataset.d;
  setCfg({ [k]: k === "rounds" ? clamp(cfg.rounds + d, 1, 50) : clamp(cfg.readySec + d, 0, 60) });
}));
$$("[data-bool]").forEach((el) => el.addEventListener("change", () => setCfg({ [el.dataset.bool]: el.checked })));
$$("#sens button").forEach((b) => b.addEventListener("click", () => setCfg({ sensitivity: +b.dataset.sens })));
$("#musicVol").addEventListener("input", (e) => { cfg.musicVolume = +e.target.value; save(); applyMusicVolume(); });
$("#resetDefaults").addEventListener("click", () => setCfg({ ...DEFAULTS }));
$$("[data-go]").forEach((b) => b.addEventListener("click", openTimer));

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

/* time dialog: type it or quick pick */
let dlgKey = null, dlgMin = 0;
function openDialog(label, key, min) {
  dlgKey = key; dlgMin = min;
  $("#dlgTitle").textContent = `${label} time`;
  $("#dlgMin").value = Math.floor(cfg[key] / 60);
  $("#dlgSec").value = String(cfg[key] % 60).padStart(2, "0");
  const picks = (min === 0 ? [0] : []).concat([30, 60, 90, 120, 180, 240, 300, 600]);
  const box = $("#picks"); box.textContent = "";
  picks.forEach((p) => {
    const b = document.createElement("button");
    b.textContent = p === 0 ? "Off" : fmt(p);
    b.addEventListener("click", () => { setCfg({ [dlgKey]: p }); closeDialog(); });
    box.appendChild(b);
  });
  checkDialog();
  $("#dlg").hidden = false;
}
function dialogValue() {
  const m = parseInt($("#dlgMin").value || "0", 10), s = parseInt($("#dlgSec").value || "0", 10);
  return { total: m * 60 + s, s };
}
function checkDialog() {
  const { total, s } = dialogValue();
  let err = "";
  if (s >= 60) err = "Seconds must be 0 to 59.";
  else if (total < dlgMin || total > 3600) err = `Pick between ${fmt(Math.max(dlgMin, 1))} and 60:00${dlgMin === 0 ? ", or Off" : ""}.`;
  $("#dlgErr").textContent = err;
  $("#dlgSave").disabled = !!err;
  return !err;
}
["#dlgMin", "#dlgSec"].forEach((id) => $(id).addEventListener("input", (e) => {
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 2); checkDialog();
}));
function closeDialog() { $("#dlg").hidden = true; }
$("#dlgCancel").addEventListener("click", closeDialog);
$("#dlgSave").addEventListener("click", () => { if (checkDialog()) { setCfg({ [dlgKey]: dialogValue().total }); closeDialog(); } });

/* ---------------- audio ---------------- */
const SFX = { clap_warning: 1400, bell_fight: 2400, bell_out: 2700, bell_rest: 3200, beep: 200, whistle: 400 };
let ac = null, sfxGain, musicGain, buffers = {};
let busyUntil = 0; // ms, performance.now() clock: mic ignores the app's own sounds until then

async function initAudio() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    sfxGain = ac.createGain(); sfxGain.connect(ac.destination);
    musicGain = ac.createGain(); musicGain.connect(ac.destination);
    applyMusicVolume();
    await Promise.all(Object.keys(SFX).map(async (name) => {
      const res = await fetch(`sounds/${name}.wav`);
      const data = await res.arrayBuffer();
      buffers[name] = await new Promise((ok, bad) => ac.decodeAudioData(data, ok, bad));
    }));
  }
  if (ac.state !== "running") { try { await ac.resume(); } catch {} }
}

function play(name) {
  if (!ac || !buffers[name]) return;
  const src = ac.createBufferSource();
  src.buffer = buffers[name];
  src.connect(sfxGain);
  src.start();
  const len = SFX[name] + 400;
  busyUntil = Math.max(busyUntil, now() + len);
  if (clapNode) clapNode.port.postMessage({ busyUntil: ac.currentTime + len / 1000 });
  duckMusic(len);
}

/* iPhone: 'playback' ignores the silent switch; mic needs 'play-and-record'. */
function setAudioSession(withMic) {
  try { if (navigator.audioSession) navigator.audioSession.type = withMic ? "play-and-record" : "playback"; } catch {}
}

/* ---------------- timer engine ---------------- */
const PHASE = { READY: "GET READY", FIGHT: "FIGHT", OUT: "OUT", REST: "REST" };
let phases = [], index = 0, phaseEndAt = 0, pausedRemaining = 0, warned = false, lastBeep = -1;
let status = "IDLE"; // IDLE RUNNING PAUSED DONE
let remainingMs = 0, ticker = null, heard = "";

function buildPhases() {
  const p = [];
  if (cfg.readySec > 0) p.push({ kind: "READY", round: 1, ms: cfg.readySec * 1000 });
  for (let r = 1; r <= cfg.rounds; r++) {
    p.push({ kind: "FIGHT", round: r, ms: cfg.fightSec * 1000 });
    if (cfg.outSec > 0) p.push({ kind: "OUT", round: r, ms: cfg.outSec * 1000 });
    if (cfg.restSec > 0 && r < cfg.rounds) p.push({ kind: "REST", round: r, ms: cfg.restSec * 1000 });
  }
  return p;
}

function resetTimer() {
  stopTicker();
  stopMusic();
  phases = buildPhases(); index = 0; status = "IDLE"; heard = "";
  remainingMs = phases[0] ? phases[0].ms : 0;
  renderTimer();
  refreshMic();
}

async function start() {
  await initAudio();
  phases = buildPhases();
  if (!phases.length) return;
  index = 0;
  if (cfg.musicOn) await startMusic(); // music first so the opening bell can dip it
  enterPhase(now());
  runTicker();
  refreshMic();
}

function pause() {
  if (status !== "RUNNING") return;
  play("whistle");
  pauseMusic();
  stopTicker();
  pausedRemaining = Math.max(0, phaseEndAt - now());
  remainingMs = pausedRemaining;
  status = "PAUSED";
  renderTimer();
}

async function resume() {
  if (status !== "PAUSED") return;
  await initAudio();
  play("whistle");
  resumeMusic();
  phaseEndAt = now() + pausedRemaining;
  status = "RUNNING";
  runTicker();
  renderTimer();
}

function toggle() {
  if (status === "IDLE" || status === "DONE") start();
  else if (status === "RUNNING") pause();
  else resume();
}

function skip() {
  if (status !== "RUNNING" && status !== "PAUSED") return;
  if (index + 1 >= phases.length) { finish(); return; }
  const wasPaused = status === "PAUSED";
  index++;
  enterPhase(now());
  if (wasPaused) { pausedRemaining = phases[index].ms; status = "PAUSED"; renderTimer(); }
  else runTicker();
}

function enterPhase(startAt) {
  const p = phases[index];
  phaseEndAt = startAt + p.ms;
  warned = false; lastBeep = -1;
  if (p.kind === "FIGHT") play("bell_fight");
  else if (p.kind === "OUT") play("bell_out");
  else if (p.kind === "REST") play("bell_rest");
  status = "RUNNING";
  remainingMs = p.ms;
  renderTimer();
}

function finish() {
  stopTicker();
  play("bell_rest");
  status = "DONE"; remainingMs = 0;
  renderTimer();
  refreshMic();
  setTimeout(() => { if (status === "DONE") stopMusic(); }, SFX.bell_rest);
}

function runTicker() {
  stopTicker();
  ticker = setInterval(tick, 50);
}
function stopTicker() { if (ticker) clearInterval(ticker); ticker = null; }

function tick() {
  const rem = phaseEndAt - now();
  const p = phases[index];
  if (p.kind === "READY") {
    const sec = Math.ceil(rem / 1000);
    if (sec >= 1 && sec <= 3 && sec !== lastBeep) { lastBeep = sec; play("beep"); }
  } else if (!warned && rem <= 10000 && p.ms > 10000) {
    warned = true;
    if (cfg.clapWarning) play("clap_warning");
  }
  if (rem <= 0) {
    if (index + 1 >= phases.length) { finish(); return; }
    index++;
    enterPhase(phaseEndAt); // chain from the exact end, so no drift
  } else {
    remainingMs = rem;
    renderTimer();
  }
}

/* ---------------- timer screen ---------------- */
const COLORS = { READY: "#f9a825", FIGHT: "#c62828", OUT: "#1565c0", REST: "#2e7d32" };
let lastTimeText = "";

function renderTimer() {
  const el = $("#timer");
  const p = phases[index];
  let bg = "#1c1c1c";
  if (status === "DONE") bg = "#4a148c";
  else if (status === "PAUSED") bg = "#37474f";
  else if (status === "RUNNING" && p) bg = COLORS[p.kind];
  el.style.backgroundColor = bg;
  el.classList.toggle("ready", status === "RUNNING" && p && p.kind === "READY");
  el.classList.toggle("pulse", status === "RUNNING" && p && p.kind !== "READY" && remainingMs <= 10000);

  $("#round").textContent = status === "DONE" ? `ALL ${cfg.rounds} ROUNDS` : p ? `ROUND ${p.round} / ${cfg.rounds}` : "";
  $("#phase").textContent = { DONE: "DONE", PAUSED: "PAUSED", IDLE: "READY TO GO" }[status] || (p ? PHASE[p.kind] : "");
  const t = fmt(Math.ceil(remainingMs / 1000));
  if (t !== lastTimeText) { $("#time").textContent = t; if (t.length !== lastTimeText.length) fitTime(); lastTimeText = t; }

  const nx = phases[index + 1];
  $("#next").textContent =
    status === "PAUSED" && p ? `${PHASE[p.kind]} paused`
    : status === "DONE" ? "Good work"
    : nx && status !== "IDLE" ? `Next: ${PHASE[nx.kind]} ${fmt(nx.ms / 1000)}`
    : status === "IDLE" && phases[1] ? `Next: ${PHASE[phases[1].kind]} ${fmt(phases[1].ms / 1000)}`
    : "Last phase";
  const listening = micActive;
  $("#hint").textContent = !listening ? ""
    : status === "RUNNING" ? `Clap twice${cfg.voiceControl ? ' or say "pause"' : " to pause"}`
    : `Clap twice${cfg.voiceControl ? ' or say "start"' : " to start"}`;
  $("#heard").textContent = heard ? `Heard: ${heard}` : "";
  $("#mainBtn").textContent = { IDLE: "START", RUNNING: "PAUSE", PAUSED: "RESUME", DONE: "AGAIN" }[status];
  $("#skip").disabled = !(status === "RUNNING" || status === "PAUSED");
  const mic = $("#micBtn");
  mic.classList.toggle("off", !handsFree());
  $("#micTxt").textContent = handsFree() ? "MIC ON" : "MIC OFF";
}

/* Make the time as big as the space allows. */
function fitTime() {
  const box = $(".clock"), t = $("#time");
  if (!box.clientWidth) return;
  let lo = 20, hi = 1000;
  while (hi - lo > 2) {
    const mid = (lo + hi) / 2;
    t.style.fontSize = mid + "px";
    if (t.scrollWidth <= box.clientWidth * 0.98 && t.offsetHeight <= box.clientHeight) lo = mid; else hi = mid;
  }
  t.style.fontSize = lo + "px";
}
addEventListener("resize", () => { lastTimeText = ""; renderTimer(); fitTime(); });

$("#mainBtn").addEventListener("click", toggle);
$("#reset").addEventListener("click", resetTimer);
$("#skip").addEventListener("click", skip);
$("#back").addEventListener("click", closeTimer);
$("#micBtn").addEventListener("click", async () => {
  const on = !handsFree();
  setCfg(on ? { micOn: true, clapControl: cfg.clapControl || !cfg.voiceControl } : { micOn: false });
  await initAudio();
  refreshMic();
  renderTimer();
});

let onTimer = false;
async function openTimer() {
  onTimer = true;
  $("#setup").hidden = true;
  $("#timer").hidden = false;
  await initAudio(); // this tap unlocks sound on iPhone
  resetTimer();
  lastTimeText = ""; renderTimer(); fitTime();
  keepAwake();
}
function closeTimer() {
  onTimer = false;
  resetTimer();
  $("#timer").hidden = true;
  $("#setup").hidden = false;
  refreshMic();
  releaseAwake();
}

/* Keep the screen on while the timer is open. */
let wakeLock = null;
async function keepAwake() {
  try { if ("wakeLock" in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); } } catch {}
}
function releaseAwake() { try { wakeLock && wakeLock.release(); } catch {} wakeLock = null; }
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && onTimer) { keepAwake(); if (ac && ac.state !== "running") ac.resume(); }
});

/* ---------------- hands-free: claps + voice ---------------- */
let micStream = null, micSource = null, clapNode = null, micActive = false, recog = null, recogWanted = false, lastVoice = 0;

async function refreshMic() {
  const want = onTimer && handsFree() && document.visibilityState === "visible";
  if (want && !micActive) await startMic();
  else if (!want && micActive) stopMic();
  if (clapNode) clapNode.port.postMessage({ sensitivity: cfg.sensitivity, enabled: cfg.clapControl });
  if (micActive && cfg.voiceControl) startVoice(); else stopVoice();
  if (onTimer) renderTimer();
}

async function startMic() {
  try {
    await initAudio();
    setAudioSession(true);
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (!clapReady) { await ac.audioWorklet.addModule("clap-worklet.js"); clapReady = true; }
    micSource = ac.createMediaStreamSource(micStream);
    clapNode = new AudioWorkletNode(ac, "clap-detector");
    clapNode.port.onmessage = (e) => { if (e.data === "double") handsFreeCommand("toggle", "double clap"); };
    const sink = ac.createGain(); sink.gain.value = 0;
    micSource.connect(clapNode); clapNode.connect(sink); sink.connect(ac.destination);
    micActive = true;
  } catch (e) {
    micActive = false;
    heard = "Mic not allowed. Check Settings > Safari > Microphone.";
    setAudioSession(false);
  }
}
let clapReady = false;

function stopMic() {
  try { micSource && micSource.disconnect(); clapNode && clapNode.disconnect(); } catch {}
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  micStream = micSource = clapNode = null;
  micActive = false;
  stopVoice();
  setAudioSession(false);
}

const WORDS = { start: "start", go: "start", resume: "start", pause: "pause", stop: "pause", reset: "reset", next: "skip", skip: "skip" };
function startVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR || recogWanted) return;
  recogWanted = true;
  const begin = () => {
    if (!recogWanted) return;
    recog = new SR();
    recog.lang = "en-US"; recog.continuous = true; recog.interimResults = true;
    recog.onresult = (e) => {
      if (now() < busyUntil) return;
      const r = e.results[e.results.length - 1];
      const words = r[0].transcript.toLowerCase().split(/\W+/);
      const hit = words.find((w) => WORDS[w]);
      if (hit && now() - lastVoice > 1500) { lastVoice = now(); handsFreeCommand(WORDS[hit], `"${hit}"`); try { recog.stop(); } catch {} }
    };
    recog.onend = () => { recog = null; if (recogWanted) setTimeout(begin, 300); };
    recog.onerror = () => {};
    try { recog.start(); } catch {}
  };
  begin();
}
function stopVoice() {
  recogWanted = false;
  try { recog && recog.abort(); } catch {}
  recog = null;
}

function handsFreeCommand(cmd, what) {
  heard = what;
  if (cmd === "toggle") toggle();
  else if (cmd === "start") { if (status === "PAUSED") resume(); else if (status === "IDLE" || status === "DONE") start(); }
  else if (cmd === "pause") pause();
  else if (cmd === "reset") { resetTimer(); heard = what; }
  else if (cmd === "skip") skip();
  renderTimer();
}

document.addEventListener("visibilitychange", () => refreshMic());

/* ---------------- background music (songs saved on the phone) ---------------- */
let songs = []; // {id, name, blob}
let musicEl = null, musicSrcNode = null, queue = [], qpos = 0, musicPlaying = false, duckTimer = null, ducked = false;

function db() {
  return new Promise((ok, bad) => {
    const r = indexedDB.open("cft-music", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("songs", { keyPath: "id" });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}
async function loadSongs() {
  try {
    const d = await db();
    songs = await new Promise((ok) => { const q = d.transaction("songs").objectStore("songs").getAll(); q.onsuccess = () => ok(q.result || []); q.onerror = () => ok([]); });
  } catch { songs = []; }
  songCountText();
}
function songCountText() {
  $("#songCount").textContent = songs.length === 0 ? "No songs picked" : songs.length === 1 ? "1 song picked" : `${songs.length} songs picked`;
  $("#clearSongs").hidden = songs.length === 0;
}
$("#songPick").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (!files.length) return;
  try {
    const d = await db();
    const tx = d.transaction("songs", "readwrite");
    files.forEach((f) => tx.objectStore("songs").put({ id: `${f.name}-${f.size}`, name: f.name, blob: f }));
    await new Promise((ok) => { tx.oncomplete = ok; tx.onerror = ok; });
  } catch {}
  await loadSongs();
  setCfg({ musicOn: true });
});
$("#clearSongs").addEventListener("click", async () => {
  try { const d = await db(); d.transaction("songs", "readwrite").objectStore("songs").clear(); } catch {}
  songs = []; songCountText();
});

function applyMusicVolume() {
  if (musicGain) musicGain.gain.value = ducked ? cfg.musicVolume * 0.25 : cfg.musicVolume;
}
function duckMusic(ms) {
  if (!musicPlaying) return;
  ducked = true; applyMusicVolume();
  clearTimeout(duckTimer);
  duckTimer = setTimeout(() => { ducked = false; applyMusicVolume(); }, ms);
}
async function startMusic() {
  stopMusic();
  if (!songs.length) return;
  queue = cfg.shuffle ? [...songs].sort(() => Math.random() - 0.5) : [...songs];
  qpos = 0;
  if (!musicEl) {
    musicEl = new Audio();
    musicEl.playsInline = true;
    musicSrcNode = ac.createMediaElementSource(musicEl);
    musicSrcNode.connect(musicGain);
    musicEl.addEventListener("ended", nextSong);
    musicEl.addEventListener("error", () => { if (musicPlaying) nextSong(); });
  }
  musicPlaying = true;
  playSong();
}
function playSong() {
  if (!queue.length) return;
  if (musicEl.src) URL.revokeObjectURL(musicEl.src);
  musicEl.src = URL.createObjectURL(queue[qpos].blob);
  musicEl.play().catch(() => {});
}
function nextSong() {
  if (!queue.length) return;
  qpos = (qpos + 1) % queue.length;
  playSong();
}
function pauseMusic() { if (musicEl && musicPlaying) musicEl.pause(); }
function resumeMusic() { if (musicEl && musicPlaying) musicEl.play().catch(() => {}); }
function stopMusic() {
  musicPlaying = false;
  if (musicEl) { musicEl.pause(); }
}

/* ---------------- install + offline ---------------- */
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
$("#installTip").hidden = !(isIOS && !standalone);

function setVersion(offline) {
  $("#ver").textContent = `Version ${VERSION} (web)` + (offline ? " · Ready offline" : "");
}
setVersion(false);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => setVersion(true)).catch(() => {});
}

renderSetup();
loadSongs();
