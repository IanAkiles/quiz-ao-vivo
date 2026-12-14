'use strict';
/**
 * Tech Quiz · Ao vivo
 * Servidor HTTP + WebSocket autoritativo, estado em memória por sala.
 * Dependências: pacote `ws` e módulos nativos http, fs, path, crypto.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ROUND_SECONDS = Number(process.env.ROUND_SECONDS || 30);
if (!Number.isFinite(ROUND_SECONDS) || ROUND_SECONDS * 1000 < 1 || ROUND_SECONDS * 1000 > 2147483647) {
  throw new Error('ROUND_SECONDS precisa produzir um temporizador entre 1 ms e 2147483647 ms.');
}
const INTRO_MS = 1250;
const ALL_ANSWERED_DELAY_MS = 120;
const DISCONNECT_GRACE_MS = 3000; // um celular que piscou a rede não encerra a rodada na hora
const MAX_ROOMS = 500;
const MAX_PLAYERS = 200;
const IDLE_ROOM_MS = 30 * 60 * 1000;
const publicFiles = new Map([
  ['/index.html', 'text/html; charset=utf-8'],
  ['/assets/tech.png', 'image/png'],
  ['/assets/favicon.svg', 'image/svg+xml'],
  ['/assets/tech-quiz.jpg', 'image/jpeg'],
  ['/admin.html', 'text/html; charset=utf-8'],
  ['/admin.js', 'text/javascript; charset=utf-8'],
  ['/modelo.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['/node_modules/qrcode-generator/dist/qrcode.mjs', 'text/javascript; charset=utf-8'],
  ['/node_modules/read-excel-file/bundle/read-excel-file.min.js', 'text/javascript; charset=utf-8'],
  ['/assets/three.module.min.js', 'text/javascript; charset=utf-8'],
  ...['dm-mono-400', 'dm-mono-500', 'newsreader', 'newsreader-italic', 'oswald']
    .map((name) => [`/assets/${name}.woff2`, 'font/woff2']),
]);

const {library, local, api} = require('./library');

function prepareQuestion(q) {
  const visual = q.options.length === 3;
  return {
    ...q, type: visual ? 'visual_frames' : 'text', veilArt: visual,
    hide: visual ? ['title'] : [],
    work: { title:q.title, artist:null, year:null },
  };
}

/** @type {Map<string, object>} */
const rooms = new Map();

/* ---------------------------- utilidades -------------------------- */
function send(ws, type, payload = {}) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type, serverNow: Date.now(), ...payload }));
  }
}

function fail(ws, code, message) {
  send(ws, 'JOIN_ERROR', { code, message });
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  const flat = raw
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(flat).slice(0, 16).join('').trim();
}

function newPin() {
  let pin;
  do pin = String(crypto.randomInt(1000, 10000));
  while (rooms.has(pin));
  return pin;
}

function lanAddress(localAddress) {
  const privateIPv4 = (address) => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address);
  const local = (localAddress || '').replace(/^::ffff:/, '');
  if (privateIPv4(local)) return local;
  if (!['0.0.0.0', '::'].includes(server.address()?.address)) return null;
  const candidates = new Set();
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (!/^(?:wi-?fi|wireless|wlan|wl\w+|ethernet|eth\d|en\w+)/i.test(name)) continue;
    if (/virtual|vmware|vpn|wsl|hyper-v|tunnel/i.test(name)) continue;
    for (const { address, internal, family } of addresses || []) {
      if (!internal && family === 'IPv4' && privateIPv4(address)) candidates.add(address);
    }
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

/* ------------------------------- sala ----------------------------- */
function createRoom(quiz) {
  const questions = quiz.questions.map(prepareQuestion);
  const room = {
    pin: newPin(),
    title: quiz.title,
    questions,
    rounds: questions.map((q, roundIndex) => ({
      roundIndex, category:q.category, art:q.art, hasImage:Boolean(q.image),
      veilArt:q.veilArt, hide:q.hide,
    })),
    hostSecret: crypto.randomUUID(),
    host: null,
    phase: 'LOBBY',
    roundIndex: -1,
    durationSec: process.env.ROUND_SECONDS ? ROUND_SECONDS : quiz.durationSec,
    answeringStartsAt: 0,
    roundOpenedAt: 0,
    roundEndsAt: 0,
    players: new Map(),
    participants: new Set(),
    answers: new Map(),
    played: new Set(),
    history: [],
    reveal: null,
    joinSeq: 0,
    timers: { intro: null, round: null, early: null },
    lastActivity: Date.now(),
  };
  rooms.set(room.pin, room);
  return room;
}

function clearTimers(room) {
  clearTimeout(room.timers.intro);
  clearTimeout(room.timers.round);
  clearTimeout(room.timers.early);
  room.timers = { intro: null, round: null, early: null };
}

const allPlayers = (room) => [...room.players.values()];
const connectedPlayers = (room) => allPlayers(room).filter((p) => p.socket);

function ranked(room) {
  return allPlayers(room).sort(
    (a, b) =>
      b.score - a.score ||
      b.correctCount - a.correctCount ||
      a.correctMs - b.correctMs ||
      a.joinOrder - b.joinOrder,
  );
}

/** Linhas públicas do placar. O playerId é credencial de reconexão e nunca sai daqui. */
function leaderboard(room) {
  const board = ranked(room).filter((p) => room.phase !== 'FINISHED' || p.roundsPlayed > 0);
  return board.map((p, i) => ({
    key: p.joinOrder,
    rank: i + 1,
    name: p.name,
    emblem: p.emblem,
    score: p.score,
    streak: p.streak,
    lastPoints: p.lastPoints,
    correctCount: p.correctCount,
    connected: Boolean(p.socket),
  }));
}

function progress(room) {
  const total = allPlayers(room).filter((p) =>
    (room.phase === 'LOBBY' || room.participants.has(p.id)) && (p.socket || room.answers.has(p.id)),
  ).length;
  return { answered: room.answers.size, total };
}

function isLastRound(room) {
  const done = room.played.size + (room.played.has(room.roundIndex) ? 0 : 1);
  return done >= room.questions.length;
}

/** Próxima rodada ainda não jogada, em ordem circular. -1 quando acabou. */
function nextIndex(room) {
  for (let k = 1; k <= room.questions.length; k++) {
    const j = (room.roundIndex + k) % room.questions.length;
    if (!room.played.has(j)) return j;
  }
  return -1;
}

function upcoming(room, i) {
  const list = [i];
  for (let k = 1; k < room.questions.length && list.length < 4; k++) {
    const j = (i + k) % room.questions.length;
    if (!room.played.has(j)) list.push(j);
  }
  return list;
}

/** Pergunta sem gabarito e sem os campos que entregariam a resposta. */
function publicQuestion(room) {
  const i = room.roundIndex;
  const q = room.questions[i];
  if (!q) return null;
  const work = {};
  for (const field of ['title', 'artist', 'year']) {
    work[field] = q.hide.includes(field) ? null : q.work[field];
  }
  return {
    roundIndex: i,
    totalRounds: room.questions.length,
    category: q.category,
    type: q.type,
    prompt: q.prompt,
    options: q.options,
    veilArt: q.veilArt,
    hide: q.hide,
    work,
    upcoming: upcoming(room, i),
  };
}

const isRevealedPhase = (phase) => phase === 'REVEAL' || phase === 'LEADERBOARD' || phase === 'FINISHED';

function youPayload(room, p, rank = ranked(room).indexOf(p) + 1) {
  const result =
    isRevealedPhase(room.phase) && p.lastResult && p.lastResult.roundIndex === room.roundIndex
      ? p.lastResult
      : null;
  const answer = room.answers.get(p.id);
  return {
    playerId: p.id,
    key: p.joinOrder,
    name: p.name,
    emblem: p.emblem,
    score: p.score,
    streak: p.streak,
    rank: room.phase === 'FINISHED' && !p.roundsPlayed ? null : rank,
    playerCount: room.phase === 'FINISHED' ? room.participants.size : room.players.size,
    correctCount: p.correctCount,
    roundsPlayed: p.roundsPlayed,
    waitingForNextRound: room.phase !== 'LOBBY' && !room.participants.has(p.id),
    answered: Boolean(answer),
    choice: answer ? answer.choice : null,
    result,
  };
}

function baseState(room) {
  const state = {
    pin: room.pin,
    phase: room.phase,
    roundIndex: room.roundIndex,
    totalRounds: room.questions.length,
    durationSec: room.durationSec,
    answeringStartsAt: room.answeringStartsAt,
    roundEndsAt: room.roundEndsAt,
    timeRemainingMs: Math.max(0, room.roundEndsAt - Date.now()),
    rounds: room.rounds,
    quizTitle: room.title,
    played: [...room.played],
    isLastRound: room.roundIndex >= 0 && isLastRound(room),
    nextRoundIndex: nextIndex(room),
    question: room.phase === 'LOBBY' || room.phase === 'FINISHED' ? null : publicQuestion(room),
    progress: progress(room),
    connectedCount: connectedPlayers(room).length,
    playerCount: room.players.size,
  };
  return state;
}

/**
 * SYNC_STATE. Em ROUND_INTRO/ANSWERING o payload não carrega `reveal` nem `history`,
 * portanto nenhuma chave correctIndex/explanation trafega com a rodada aberta.
 */
function syncState(room, ws) {
  const ctx = ws.ctx;
  if (!ctx) return;
  const state = baseState(room);
  state.role = ctx.role;
  if (isRevealedPhase(room.phase)) {
    state.reveal = room.reveal;
    if (ctx.role === 'host') state.history = room.history;
  }
  if (ctx.role === 'host') {
    state.players = leaderboard(room);
    state.lanAddress = lanAddress(ws.localAddress);
  } else {
    const p = room.players.get(ctx.playerId);
    if (!p) return;
    state.you = youPayload(room, p);
  }
  send(ws, 'SYNC_STATE', state);
}

/** Envia o mesmo evento a todos, com recorte próprio para host e jogador. */
function broadcast(room, type, common, { hostExtra, withYou = true } = {}) {
  if (room.host) send(room.host, type, { ...common, ...(hostExtra || {}) });
  ranked(room).forEach((p, i) => {
    if (p.socket) send(p.socket, type, withYou ? { ...common, you: youPayload(room, p, i + 1) } : common);
  });
}

function emitPhase(room) {
  const s = baseState(room);
  broadcast(room, 'PHASE_CHANGED', s, { hostExtra: { players: leaderboard(room) } });
}

function emitPlayers(room) {
  if (!room.host) return;
  send(room.host, 'PLAYER_LIST_UPDATED', {
    players: leaderboard(room),
    connectedCount: connectedPlayers(room).length,
    playerCount: room.players.size,
    progress: progress(room),
  });
}

function emitProgress(room) {
  if (room.host) send(room.host, 'ANSWER_PROGRESS', { roundIndex: room.roundIndex, ...progress(room) });
}

/* --------------------------- ciclo do jogo ------------------------ */
function startRound(room, index, introMs) {
  clearTimers(room);
  room.roundIndex = index;
  room.participants = new Set(room.players.keys());
  room.answers = new Map();
  room.reveal = null;
  room.phase = 'ROUND_INTRO';
  room.answeringStartsAt = Date.now() + introMs;
  room.roundOpenedAt = 0;
  room.roundEndsAt = room.answeringStartsAt + room.durationSec * 1000;
  emitPhase(room);
  if (introMs <= 0) openAnswering(room);
  else room.timers.intro = setTimeout(() => openAnswering(room), introMs);
}

function openAnswering(room) {
  if (room.phase !== 'ROUND_INTRO') return;
  room.phase = 'ANSWERING';
  room.roundOpenedAt = Date.now();
  room.roundEndsAt = room.roundOpenedAt + room.durationSec * 1000;
  room.timers.round = setTimeout(() => revealRound(room), room.durationSec * 1000);
  emitPhase(room);
}

function scheduleEarlyReveal(room) {
  if (room.phase !== 'ANSWERING') return;
  clearTimeout(room.timers.early);
  if (!room.answers.size) return;
  let revealAt = 0;
  let online = false;
  for (const id of room.participants) {
    const player = room.players.get(id);
    const answer = room.answers.get(id);
    if (player.socket) {
      online = true;
      if (!answer) return;
    }
    revealAt = Math.max(revealAt, answer
      ? room.roundOpenedAt + answer.elapsed + ALL_ANSWERED_DELAY_MS
      : player.disconnectedAt + DISCONNECT_GRACE_MS);
  }
  if (online) room.timers.early = setTimeout(() => revealRound(room), Math.max(0, revealAt - Date.now()));
}

function scoreAnswer(room, player, answer, q) {
  player.roundsPlayed += 1;
  const correct = Boolean(answer) && answer.choice === q.correctIndex;
  let speedBonus = 0;
  let streakBonus = 0;
  let pointsEarned = 0;
  if (correct) {
    speedBonus = Math.round(500 * Math.max(0, 1 - answer.elapsed / (room.durationSec * 1000)));
    player.streak += 1;
    streakBonus = 100 * Math.min(player.streak - 1, 3);
    pointsEarned = 500 + speedBonus + streakBonus;
    player.correctCount += 1;
    player.correctMs += answer.elapsed;
  } else {
    player.streak = 0; // erro ou tempo esgotado zeram a sequência
  }
  player.score += pointsEarned;
  player.lastPoints = pointsEarned;
  player.lastResult = {
    roundIndex: room.roundIndex,
    answered: Boolean(answer),
    choice: answer ? answer.choice : null,
    correct,
    pointsEarned,
    speedBonus,
    streakBonus,
    streak: player.streak,
  };
}

/** Os pontos só são aplicados aqui, para o placar não denunciar quem acertou. */
function revealRound(room, finish = false) {
  if (room.phase !== 'ANSWERING') return;
  clearTimers(room);
  const q = room.questions[room.roundIndex];
  const distribution = new Array(q.options.length).fill(0);
  for (const answer of room.answers.values()) distribution[answer.choice] += 1;
  for (const id of room.participants) scoreAnswer(room, room.players.get(id), room.answers.get(id), q);

  room.phase = 'REVEAL';
  room.roundEndsAt = Math.min(room.roundEndsAt, Date.now());
  room.played.add(room.roundIndex);

  const answerLabel =
    q.type === 'visual_frames' ? `Imagem ${'ABC'[q.correctIndex]}` : q.options[q.correctIndex];
  const entry = {
    roundIndex: room.roundIndex,
    correctIndex: q.correctIndex,
    answerLabel,
    explanation: q.explanation,
    work: q.work,
  };
  room.history = room.history.filter((h) => h.roundIndex !== room.roundIndex).concat(entry);
  room.reveal = { ...entry, distribution, answeredCount: room.answers.size };

  const common = { ...baseState(room), reveal: room.reveal };
  if (finish) return finishGame(room);
  broadcast(room, 'ROUND_REVEALED', common, {
    hostExtra: { players: leaderboard(room), history: room.history },
  });
}

function finishGame(room) {
  clearTimers(room);
  room.phase = 'FINISHED';
  const board = leaderboard(room);
  const common = { ...baseState(room), podium: board.slice(0, 3), reveal: room.reveal };
  broadcast(room, 'GAME_FINISHED', common, { hostExtra: { players: board, history: room.history } });
}

function resetGame(room) {
  clearTimers(room);
  Object.assign(room, {
    phase: 'LOBBY', roundIndex: -1, answeringStartsAt: 0, roundOpenedAt: 0, roundEndsAt: 0,
    answers: new Map(), participants: new Set(), played: new Set(), history: [], reveal: null,
  });
  for (const [id, p] of room.players) {
    if (!p.socket) room.players.delete(id);
    else Object.assign(p, { score: 0, streak: 0, lastPoints: 0, correctCount: 0, correctMs: 0, roundsPlayed: 0, lastResult: null });
  }
  emitPhase(room);
  emitPlayers(room);
}

/* ----------------------------- conexões --------------------------- */
function detach(ws) {
  const ctx = ws.ctx;
  ws.ctx = null;
  if (!ctx) return;
  const room = rooms.get(ctx.pin);
  if (!room) return;
  room.lastActivity = Date.now();
  if (ctx.role === 'host') {
    if (room.host === ws) room.host = null;
    return;
  }
  const p = room.players.get(ctx.playerId);
  if (p && p.socket === ws) {
    p.socket = null;
    p.disconnectedAt = Date.now();
    emitPlayers(room);
    emitProgress(room);
    scheduleEarlyReveal(room);
  }
}

/** Uma identidade, um socket: o anterior é avisado e não deve reconectar. */
function evict(oldWs) {
  if (!oldWs) return;
  oldWs.ctx = null;
  fail(oldWs, 'SESSION_REPLACED', 'A sessão foi aberta em outra aba.');
  oldWs.close(4001, 'replaced');
}

function bindHost(room, ws) {
  detach(ws);
  if (room.host && room.host !== ws) evict(room.host);
  room.host = ws;
  ws.ctx = { role: 'host', pin: room.pin };
  room.lastActivity = Date.now();
}

function bindPlayer(room, player, ws) {
  detach(ws);
  if (player.socket && player.socket !== ws) evict(player.socket);
  player.socket = ws;
  ws.ctx = { role: 'player', pin: room.pin, playerId: player.id };
  room.lastActivity = Date.now();
  scheduleEarlyReveal(room);
}

function joinFailure(ws, code, message) {
  const now = Date.now();
  ws.failures = ws.failures.filter((t) => now - t < 60_000).concat(now);
  fail(ws, code, message);
  if (ws.failures.length >= 10) ws.close(4008, 'too many attempts'); // freia varredura de PINs
}

function hostRoom(ws) {
  if (!ws.ctx || ws.ctx.role !== 'host') return null;
  const room = rooms.get(ws.ctx.pin);
  return room && room.host === ws ? room : null;
}

const introFor = (msg) => (msg.reducedMotion === true ? 0 : INTRO_MS);

const handlers = {
  HOST_CREATE_ROOM(ws, msg) {
    if (rooms.size >= MAX_ROOMS) return fail(ws, 'SERVER_FULL', 'Limite de salas atingido.');
    const previous = hostRoom(ws);
    if (previous) return syncState(previous, ws);
    const quiz = library.get(msg.quiz || 'tecnologia');
    if (!quiz || (msg.quiz && msg.quiz !== 'tecnologia' && !ws.isLocal)) {
      return fail(ws, 'QUIZ_NOT_FOUND', 'Abra o quiz pelo painel local.');
    }
    const room = createRoom(quiz);
    bindHost(room, ws);
    send(ws, 'ROOM_CREATED', { pin: room.pin, hostSecret: room.hostSecret });
    syncState(room, ws);
  },

  HOST_REJOIN(ws, msg) {
    const room = rooms.get(String(msg.pin));
    if (!room) return fail(ws, 'ROOM_NOT_FOUND', 'Essa sala expirou.');
    if (!safeEqual(msg.hostSecret, room.hostSecret)) {
      return joinFailure(ws, 'HOST_AUTH_FAILED', 'Não foi possível recuperar o telão.');
    }
    bindHost(room, ws);
    syncState(room, ws);
  },

  HOST_START_GAME(ws, msg) {
    const room = hostRoom(ws);
    if (!room || room.phase !== 'LOBBY') return;
    const i = Number.isInteger(msg.roundIndex) && room.questions[msg.roundIndex] ? msg.roundIndex : 0;
    startRound(room, i, introFor(msg));
  },

  HOST_END_ROUND_NOW(ws) {
    const room = hostRoom(ws);
    if (room) revealRound(room);
  },

  HOST_FINISH_GAME(ws, msg) {
    const room = hostRoom(ws);
    if (!room || msg.fromRound !== room.roundIndex || msg.startsAt !== room.answeringStartsAt) return;
    if (room.phase === 'ANSWERING') revealRound(room, true);
    else if (room.phase === 'REVEAL' || room.phase === 'LEADERBOARD') finishGame(room);
  },

  HOST_OPEN_LEADERBOARD(ws) {
    const room = hostRoom(ws);
    if (!room || room.phase !== 'REVEAL') return;
    room.phase = 'LEADERBOARD';
    const common = { ...baseState(room), reveal: room.reveal };
    broadcast(room, 'PHASE_CHANGED', common, {
      hostExtra: { players: leaderboard(room), history: room.history },
    });
  },

  HOST_NEXT_ROUND(ws, msg) {
    const room = hostRoom(ws);
    if (!room || (room.phase !== 'REVEAL' && room.phase !== 'LEADERBOARD')) return;
    // `fromRound` evita que um clique duplo pule uma rodada
    if (Number.isInteger(msg.fromRound) && msg.fromRound !== room.roundIndex) return;
    const next = nextIndex(room);
    if (next < 0) finishGame(room);
    else startRound(room, next, introFor(msg));
  },

  HOST_RESET_GAME(ws) {
    const room = hostRoom(ws);
    if (room) resetGame(room);
  },

  PLAYER_JOIN(ws, msg) {
    const room = rooms.get(String(msg.pin));
    if (!room) return joinFailure(ws, 'ROOM_NOT_FOUND', 'Não existe sala com esse PIN.');
    if (ws.ctx && ws.ctx.role === 'player' && ws.ctx.pin === room.pin) return syncState(room, ws);
    if (room.phase === 'FINISHED') return fail(ws, 'GAME_FINISHED', 'A partida já terminou.');
    const name = cleanName(msg.name);
    if (!name) return fail(ws, 'INVALID_NAME', 'Digite seu nome.');
    const lower = name.toLocaleLowerCase();
    if (allPlayers(room).some((p) => p.name.toLocaleLowerCase() === lower)) {
      return fail(ws, 'NAME_TAKEN', 'Esse nome já está em uso. Escolha outro.');
    }
    if (room.players.size >= MAX_PLAYERS) return fail(ws, 'ROOM_FULL', 'Sala cheia.');
    const emblem = Number.isInteger(msg.emblem) && msg.emblem >= 0 && msg.emblem < 9 ? msg.emblem : 0;
    const player = {
      id: crypto.randomUUID(), name, emblem, joinOrder: ++room.joinSeq, socket: null,
      score: 0, streak: 0, lastPoints: 0, correctCount: 0, correctMs: 0, roundsPlayed: 0, lastResult: null,
    };
    room.players.set(player.id, player);
    bindPlayer(room, player, ws);
    syncState(room, ws);
    emitPlayers(room);
    emitProgress(room);
  },

  PLAYER_REJOIN(ws, msg) {
    const room = rooms.get(String(msg.pin));
    if (!room) return joinFailure(ws, 'ROOM_NOT_FOUND', 'Essa sala expirou.');
    const player = typeof msg.playerId === 'string' ? room.players.get(msg.playerId) : null;
    if (!player) return joinFailure(ws, 'PLAYER_NOT_FOUND', 'Entre novamente na sala.');
    if (player.socket !== ws) bindPlayer(room, player, ws);
    syncState(room, ws);
    emitPlayers(room);
    emitProgress(room);
  },

  PLAYER_ANSWER(ws, msg) {
    if (!ws.ctx || ws.ctx.role !== 'player') return;
    const room = rooms.get(ws.ctx.pin);
    const player = room && room.players.get(ws.ctx.playerId);
    if (!player) return;
    const q = room.questions[room.roundIndex];
    const valid =
      room.phase === 'ANSWERING' &&
      room.participants.has(player.id) &&
      msg.roundIndex === room.roundIndex &&
      !room.answers.has(player.id) &&
      Number.isInteger(msg.choice) &&
      msg.choice >= 0 &&
      msg.choice < q.options.length &&
      Date.now() <= room.roundEndsAt;
    if (!valid) return syncState(room, ws); // devolve a verdade ao cliente
    room.answers.set(player.id, {
      choice: msg.choice,
      elapsed: Math.max(0, Date.now() - room.roundOpenedAt),
    });
    room.lastActivity = Date.now();
    syncState(room, ws); // confirma o travamento da resposta
    emitProgress(room);
    scheduleEarlyReveal(room);
  },
};

/* ------------------------------- HTTP ----------------------------- */
const server = http.createServer((req, res) => {
  const pathname = String(req.url).split('?')[0];
  if (pathname === '/api/quizzes') return api(req,res,new URL('http://localhost' + req.url));
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  const image = /^\/art\/(\d{4})\/(\d{1,2})$/.exec(pathname);
  if (image) {
    const raw = rooms.get(image[1])?.questions[Number(image[2])]?.image;
    if (!raw) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {'Content-Type':'image/webp','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.end(req.method === 'HEAD' ? undefined : Buffer.from(raw.split(',')[1],'base64'));
  }
  if (pathname.startsWith('/admin') && !local(req)) {
    res.writeHead(403);
    return res.end('Use localhost no computador do quiz.');
  }
  // Lista fechada: servir arquivos livremente exporia o gabarito em /server.js
  const file = pathname === '/' ? '/index.html' : pathname === '/admin' ? '/admin.html' : pathname;
  if (file === '/assets/arcane.mp3') {
    const track = path.join(__dirname, 'assets', 'arcane.mp3');
    return fs.stat(track, (err, stat) => {
      if (err) { res.writeHead(404); return res.end(); }
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0;
      const end = Math.min(stat.size - 1, range?.[2] ? Number(range[2]) : stat.size - 1);
      if (start > end) {
        res.writeHead(416, {'Content-Range': 'bytes */' + stat.size});
        return res.end();
      }
      if (range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + stat.size);
      res.writeHead(range ? 206 : 200, {
        'Accept-Ranges':'bytes', 'Content-Type':'audio/mpeg',
        'Content-Length':end-start+1, 'Cache-Control':'public, max-age=86400'
      });
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(track, {start, end});
      res.on('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
    });
  }
  if (publicFiles.has(file)) {
    return fs.readFile(path.join(__dirname, file.slice(1)), (err, body) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Arquivo do quiz indisponível.');
      }
      res.writeHead(200, {
        'Content-Type': publicFiles.get(file),
        'Content-Length': body.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

/* ---------------------------- WebSocket --------------------------- */
const wss = new WebSocketServer({ server, maxPayload: 4096 });

wss.on('connection', (ws, req) => {
  ws.ctx = null;
  ws.localAddress = req.socket.localAddress;
  ws.isLocal = local(req) && req.headers.origin === 'http://' + req.headers.host;
  ws.isAlive = true;
  ws.failures = [];
  ws.windowStart = Date.now();
  ws.windowCount = 0;

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});
  ws.on('close', () => detach(ws));
  ws.on('message', (data) => {
    const now = Date.now();
    if (now - ws.windowStart > 5000) { ws.windowStart = now; ws.windowCount = 0; }
    if (++ws.windowCount > 60) return ws.close(4008, 'rate limit');
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string' || !Object.hasOwn(handlers, msg.type)) return;
    try {
      handlers[msg.type](ws, msg);
    } catch (err) {
      console.error(`[techquiz] erro em ${msg.type}:`, err);
    }
  });
});

// o erro de listen chega também pelo wss; o handler do http.Server já o reporta
wss.on('error', () => {});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15_000);

const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [pin, room] of rooms) {
    const empty = !room.host && connectedPlayers(room).length === 0;
    if (empty && now - room.lastActivity > IDLE_ROOM_MS) {
      clearTimers(room);
      rooms.delete(pin);
    }
  }
}, 60_000);

wss.on('close', () => { clearInterval(heartbeat); clearInterval(sweeper); });

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `[techquiz] a porta ${PORT} já está em uso. Rode com PORT=outra node server.js`
    : err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Tech Quiz · Ao vivo em http://localhost:${server.address().port}`);
  const address = lanAddress(server.address().address);
  console.log(address
    ? `Para celulares na mesma rede: http://${address}:${server.address().port}/?mode=player`
    : 'Para celulares na mesma rede: abra http://<IP-da-máquina>:' + server.address().port + '/?mode=player');
});
