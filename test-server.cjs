'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const WebSocket = require('ws');
const tech = require('./tecnologia.json');
assert.equal(tech.durationSec, 30);

const correct = [0, 2, 1, 1, 3, 0, 2, 3, 1];

test('partida circular de nove rodadas pelo protocolo real', { timeout: 60_000 }, async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ROUND_SECONDS: '4' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const clients = [];
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  t.after(async () => {
    for (const socket of clients) socket.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    assert.equal(errors, '', 'stderr do servidor');
  });
  const port = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const port = output.match(/http:\/\/localhost:(\d+)/)?.[1];
      if (port) resolve(port);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(errors || 'Servidor saiu antes de abrir a porta.')));
  });

  async function client() {
    const socket = new WebSocket('ws://127.0.0.1:' + port);
    const queue = [];
    clients.push(socket);
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.phase === 'ROUND_INTRO' || msg.phase === 'ANSWERING') {
        assert.doesNotMatch(raw.toString(), /"(?:correctIndex|explanation|history|reveal)"\s*:/);
      }
      queue.push(msg);
    });
    await once(socket, 'open');
    return {
      socket,
      send(type, payload = {}) { socket.send(JSON.stringify({ type, ...payload })); },
      async next(type, match = () => true) {
        const timeout = Date.now() + 7000;
        while (Date.now() < timeout) {
          const index = queue.findIndex((msg) => msg.type === type && match(msg));
          if (index >= 0) return queue.splice(0, index + 1).pop();
          await delay(10);
        }
        assert.fail('Evento ausente: ' + type + '. Recebidos: ' + queue.map((msg) => msg.type).join(', '));
      },
    };
  }

  let host = await client();
  host.send('HOST_CREATE_ROOM');
  const { pin, hostSecret } = await host.next('ROOM_CREATED');
  const lobby = await host.next('SYNC_STATE');
  assert.match(pin, /^\d{4}$/);
  assert.equal(lobby.phase, 'LOBBY');
  assert.equal(lobby.nextRoundIndex, 0);
  assert.equal(lobby.lanAddress, null);
  async function join(name) {
    const device = await client();
    device.send('PLAYER_JOIN', { pin, name, emblem: 1 });
    const state = await device.next('SYNC_STATE');
    assert.equal(Object.hasOwn(state, 'lanAddress'), false);
    return { device, state };
  }
  const { device: alice } = await join('Alice');
  let { device: bob, state: bobJoined } = await join('Bob');
  const duplicate = await client();
  duplicate.send('PLAYER_JOIN', { pin, name: ' bob ' });
  assert.equal((await duplicate.next('JOIN_ERROR')).code, 'NAME_TAKEN');

  host.send('HOST_START_GAME', { roundIndex: 3 });
  await host.next('PHASE_CHANGED', (m) => m.phase === 'ROUND_INTRO');
  const { device: inIntro, state: introState } = await join('Intro');
  assert.equal(introState.you.waitingForNextRound, true);
  const open = await host.next('PHASE_CHANGED', (m) => m.phase === 'ANSWERING');
  assert.equal(open.roundIndex, 3);
  assert.deepEqual(open.progress, { answered: 0, total: 2 });
  const { device: during, state: lateState } = await join('During');
  assert.equal(lateState.you.waitingForNextRound, true);
  for (const device of [inIntro, during]) {
    device.send('PLAYER_ANSWER', { roundIndex: 3, choice: 1 });
    const state = await device.next('SYNC_STATE');
    assert.equal(state.you.answered, false);
    assert.equal(state.you.score, 0);
  }
  const oldBobClosed = once(bob.socket, 'close');
  bob.socket.close();
  await oldBobClosed;
  await host.next('PLAYER_LIST_UPDATED', (m) => m.players.some((p) => p.name === 'Bob' && !p.connected));

  alice.send('PLAYER_ANSWER', { roundIndex: 3, choice: 1 });
  const accepted = await alice.next('SYNC_STATE', (m) => m.you.answered);
  assert.equal(accepted.you.score, 0);
  alice.send('PLAYER_ANSWER', { roundIndex: 3, choice: 0 });
  assert.equal((await alice.next('SYNC_STATE')).you.choice, 1);
  await delay(650); // ultrapassa a espera após a última resposta, dentro da tolerância de reconexão
  bob = await client();
  bob.send('PLAYER_REJOIN', { pin, playerId: bobJoined.you.playerId });
  const resumed = await bob.next('SYNC_STATE');
  assert.equal(resumed.phase, 'ANSWERING');
  assert.equal(resumed.you.waitingForNextRound, false);
  assert.deepEqual(resumed.progress, { answered: 1, total: 2 });
  const newHost = await client();
  newHost.send('HOST_REJOIN', { pin, hostSecret });
  assert.equal((await host.next('JOIN_ERROR')).code, 'SESSION_REPLACED');
  host = newHost;
  assert.equal((await host.next('SYNC_STATE')).phase, 'ANSWERING');
  bob.send('PLAYER_ANSWER', { roundIndex: 3, choice: 0 });
  const firstResult = await host.next('ROUND_REVEALED');
  assert.deepEqual(firstResult.reveal.distribution, [1, 1, 0, 0]);
  const firstWinner = (await alice.next('ROUND_REVEALED')).you;
  assert.equal(firstWinner.roundsPlayed, 1);
  assert.equal(firstWinner.score, 500 + firstWinner.result.speedBonus);
  const firstWait = (await inIntro.next('ROUND_REVEALED')).you;
  assert.equal(firstWait.roundsPlayed, 0);
  assert.equal(firstWait.result, null);

  const { device: after, state: afterState } = await join('After');
  assert.equal(afterState.you.result, null);
  host.send('HOST_OPEN_LEADERBOARD');
  const leaderboard = await host.next('PHASE_CHANGED', (m) => m.phase === 'LEADERBOARD');
  assert.equal(leaderboard.players[0].name, 'Alice');
  assert.equal(leaderboard.players[0].score, firstWinner.score);

  let previous = 3;
  let expectedScore = firstWinner.score;
  for (let played = 2; played <= 9; played++) {
    const index = (previous + 1) % 9;
    host.send('HOST_NEXT_ROUND', { fromRound: previous, reducedMotion: true });
    const opened = await host.next('PHASE_CHANGED', (m) => m.phase === 'ANSWERING');
    assert.equal(opened.roundIndex, index);
    assert.equal(opened.progress.total, 5);
    assert.equal(opened.isLastRound, played === 9);
    const eligible = await during.next('PHASE_CHANGED', (m) => m.phase === 'ANSWERING' && m.roundIndex === index);
    assert.equal(eligible.you.waitingForNextRound, false);
    const beforeAnswer = opened.serverNow;
    alice.send('PLAYER_ANSWER', { roundIndex: index, choice: correct[index] });
    const confirmation = await alice.next('SYNC_STATE', (m) => m.you.answered);
    if (played !== 2) host.send('HOST_END_ROUND_NOW');
    const result = await host.next('ROUND_REVEALED');
    // Um reenvio atrasado da rodada anterior não pode avançar a rodada atual.
    host.send('HOST_NEXT_ROUND', { fromRound: previous, reducedMotion: true });
    const feedback = await alice.next('ROUND_REVEALED');
    assert.equal(feedback.reveal.explanation, tech.questions[index].explanation);
    const me = feedback.you;
    const began = opened.roundEndsAt - opened.durationSec * 1000;
    const speedAt = (ms) => Math.round(500 * Math.max(0, 1 - (ms - began) / (opened.durationSec * 1000)));
    const bonus = me.result.speedBonus;
    assert.ok(bonus >= speedAt(confirmation.serverNow) && bonus <= speedAt(beforeAnswer));
    const streakBonus = 100 * Math.min(played - 1, 3);
    assert.equal(me.result.streakBonus, streakBonus);
    expectedScore += 500 + bonus + streakBonus;
    assert.equal(me.score, expectedScore);
    assert.equal(me.roundsPlayed, played);
    assert.equal(result.reveal.correctIndex, correct[index]);
    assert.equal(result.reveal.answeredCount, 1);
    assert.equal(result.history.length, played);
    assert.equal(result.players[0].name, 'Alice');
    const other = (await after.next('ROUND_REVEALED', (m) => m.roundIndex === index)).you;
    assert.equal(other.roundsPlayed, played - 1);
    assert.equal(other.result.answered, false);
    previous = index;
  }

  const { device: spectator } = await join('Spectator');
  host.send('HOST_NEXT_ROUND', { fromRound: previous });
  const finished = await host.next('GAME_FINISHED');
  assert.equal(finished.podium[0].score, expectedScore);
  assert.equal(finished.podium[0].correctCount, 9);
  assert.equal(finished.players.length, 5);
  assert.ok(finished.players.every((p) => p.name !== 'Spectator'));
  const unranked = (await spectator.next('GAME_FINISHED')).you;
  assert.equal(unranked.rank, null);
  assert.equal(unranked.roundsPlayed, 0);
  assert.equal(unranked.playerCount, 5);
  duplicate.send('PLAYER_JOIN', { pin, name: 'Finished' });
  assert.equal((await duplicate.next('JOIN_ERROR')).code, 'GAME_FINISHED');
  host.send('HOST_RESET_GAME');
  const reset = await alice.next('PHASE_CHANGED', (m) => m.phase === 'LOBBY');
  assert.equal(reset.you.score, 0);
  assert.equal(reset.you.roundsPlayed, 0);
  assert.equal(reset.you.waitingForNextRound, false);
  assert.equal(reset.you.result, null);
  assert.deepEqual(reset.played, []);
  host.send('HOST_START_GAME', {roundIndex:0, reducedMotion:true});
  const live = await host.next('PHASE_CHANGED', m => m.phase === 'ANSWERING');
  const end = {fromRound:0, startsAt:live.answeringStartsAt};
  alice.send('HOST_FINISH_GAME', end);
  host.send('HOST_FINISH_GAME', {...end, startsAt:0});
  alice.send('PLAYER_ANSWER', {roundIndex:0, choice:0});
  await alice.next('SYNC_STATE', m => m.you.answered);
  host.send('HOST_FINISH_GAME', end);
  const early = await host.next('GAME_FINISHED');
  assert.deepEqual(early.played,[0]);
  assert.equal(early.podium[0].correctCount,1);
  assert.equal(early.history.length,1);
  assert.equal((await alice.next('GAME_FINISHED')).you.score,early.podium[0].score);
});
