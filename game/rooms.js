'use strict';

const crypto = require('crypto');
const { getScenario } = require('./scenarios');
const engine = require('./engine');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆字符
const rooms = new Map(); // code -> room
const sockets = new Map(); // ws -> { roomCode, playerId }

function genCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function genId() { return crypto.randomBytes(8).toString('hex'); }

function createRoom({ name, scenarioId }) {
  const scenario = getScenario(scenarioId) || getScenario('classic');
  const code = genCode();
  const hostId = genId();
  const room = {
    code,
    scenario,
    hostId,
    players: [{ id: hostId, name: String(name || '房主').slice(0, 16), seat: 1, connected: false, alive: true, role: null, canVote: true }],
    game: null,
    createdAt: Date.now(),
  };
  rooms.set(code, room);
  return { room, playerId: hostId };
}

function getRoom(code) { return rooms.get(String(code || '').toUpperCase().trim()); }

function joinRoom(code, name) {
  const room = getRoom(code);
  if (!room) return { error: '房间不存在或已解散' };
  if (room.game && room.game.phase !== 'over') return { error: '游戏已开始，无法加入' };
  if (room.players.length >= 16) return { error: '房间已满（最多 16 人）' };
  const id = genId();
  room.players.push({
    id, name: String(name || `玩家${room.players.length + 1}`).slice(0, 16),
    seat: room.players.length + 1, connected: false, alive: true, role: null, canVote: true,
  });
  return { room, playerId: id };
}

function rejoinRoom(code, playerId) {
  const room = getRoom(code);
  if (!room) return { error: '房间不存在或已解散' };
  const p = room.players.find((x) => x.id === playerId);
  if (!p) return { error: '身份已失效，请重新加入' };
  return { room, playerId };
}

function removePlayer(room, playerId) {
  if (room.game && room.game.phase !== 'over') return false; // 游戏中不允许移除
  const idx = room.players.findIndex((p) => p.id === playerId);
  if (idx === -1) return false;
  room.players.splice(idx, 1);
  room.players.forEach((p, i) => { p.seat = i + 1; });
  if (room.hostId === playerId && room.players.length) room.hostId = room.players[0].id;
  return true;
}

function setScenario(room, scenarioId, playerId) {
  if (room.hostId !== playerId) return { error: '只有房主可以切换情景' };
  if (room.game) return { error: '本局已开始，重开后才能切换' };
  const s = getScenario(scenarioId);
  if (!s) return { error: '情景不存在' };
  room.scenario = s;
  return {};
}

function cleanup() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyConnected = room.players.some((p) => p.connected);
    if (!anyConnected && now - room.createdAt > 30 * 60 * 1000) rooms.delete(code);
  }
}

function roomCount() { return rooms.size; }

module.exports = {
  rooms, sockets, genId, createRoom, getRoom, joinRoom, rejoinRoom,
  removePlayer, setScenario, cleanup, roomCount,
};
