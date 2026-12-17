'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { acceptKey, parseFrames, textFrame, pongFrame, closeFrame } = require('./game/ws');
const roomsMod = require('./game/rooms');
const engine = require('./game/engine');
const { SCENARIOS } = require('./game/scenarios');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
};

function log(level, msg, extra = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }) + '\n');
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

/** 本地开发预览走回环地址，需要被工具面板 iframe 内嵌；公网访问仍按生产安全策略处理 */
function isLoopbackHost(hostHeader) {
  const raw = String(hostHeader || '');
  const hostname = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.split(':')[0];
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health' || url.pathname === '/ready') {
    return json(res, 200, { ok: true, rooms: roomsMod.roomCount(), uptime: process.uptime() });
  }
  if (url.pathname === '/api/scenarios') {
    return json(res, 200, { ok: true, scenarios: SCENARIOS.map(({ id, name, badge, emoji, desc, roles }) => ({ id, name, badge, emoji, desc, roles })) });
  }

  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: 'forbidden' });

  fs.readFile(file, (e, data) => {
    if (e) {
      if (e.code === 'ENOENT') return json(res, 404, { error: 'not found' });
      return json(res, 500, { error: 'internal' });
    }
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };
    // 仅本地回环访问时放开内嵌限制；生产（公网域名）保持 SAMEORIGIN 不变
    if (!isLoopbackHost(req.headers.host)) headers['X-Frame-Options'] = 'SAMEORIGIN';
    res.writeHead(200, headers);
    res.end(data);
  });
});

// ---------- WebSocket ----------
function send(ws, obj) {
  if (ws.destroyed || ws.readyState !== 'open') return;
  try { ws.write(textFrame(JSON.stringify(obj))); } catch (e) { log('warn', 'send failed', { err: e.message }); }
}

function broadcastState(room) {
  // 兜底：出局或非白天阶段，强制关闭该玩家语音，并通知其他人断开
  if (room.game) {
    const canSpeak = ['day', 'vote'].includes(room.game.phase);
    room.players.forEach((p) => {
      if (p.voice && (!canSpeak || !p.alive)) {
        p.voice = false;
        notify(room, 'voice-peer-left', { id: p.id });
      }
    });
  }
  if (!room.game) {
    const lobby = {
      type: 'state', code: room.code, scenario: room.scenario, phase: 'waiting',
      players: room.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, connected: p.connected, isHost: p.id === room.hostId, alive: true })),
      isHost: false, self: null, log: [], winner: null,
    };
    for (const p of room.players) {
      const ws = findWs(room.code, p.id);
      if (ws) send(ws, { ...lobby, isHost: p.id === room.hostId, self: { id: p.id, name: p.name, seat: p.seat } });
    }
    return;
  }
  for (const p of room.players) {
    const ws = findWs(room.code, p.id);
    if (ws) send(ws, { type: 'state', ...engine.viewFor(room, p.id) });
  }
}

function findWs(code, playerId) {
  for (const [ws, meta] of roomsMod.sockets) {
    if (meta.roomCode === code && meta.playerId === playerId) return ws;
  }
  return null;
}

function notify(room, type, payload = {}) {
  for (const p of room.players) {
    const ws = findWs(room.code, p.id);
    if (ws) send(ws, { type, ...payload });
  }
}

/** 房间内谁开着麦（用于新加入者建立全连接） */
function voiceMembers(room) {
  const list = [];
  for (const p of room.players) {
    if (!p.voice) continue;
    const ws = findWs(room.code, p.id);
    if (ws) list.push({ id: p.id, name: p.name });
  }
  return list;
}

function broadcastVoiceMembers(room) {
  notify(room, 'voice-members', { members: voiceMembers(room) });
}

function handleMessage(ws, meta, msg) {
  const { roomCode, playerId } = meta;
  const room = roomsMod.getRoom(roomCode);
  if (!room) return send(ws, { type: 'error', message: '房间不存在' });
  const player = room.players.find((p) => p.id === playerId);
  if (!player) return send(ws, { type: 'error', message: '身份失效，请刷新重进' });

  const t = msg.type;
  let result;
  switch (t) {
    case 'ping': return send(ws, { type: 'pong' });
    case 'setScenario': result = roomsMod.setScenario(room, msg.scenarioId, playerId); break;
    case 'start': result = engine.startGame(room); break;
    case 'restart': result = engine.restart(room, playerId); break;
    case 'nightAction': result = engine.submitNightAction(room, playerId, msg.payload || {}); break;
    case 'forceStep': result = engine.forceNightStep(room, playerId); break;
    case 'openVote': result = engine.openVote(room, playerId); break;
    case 'vote': result = engine.submitVote(room, playerId, msg.target); break;
    case 'resolveVote': result = engine.resolveVote(room, playerId); break;
    case 'shoot': result = engine.submitShoot(room, playerId, msg.target); break;
    case 'daySkill': result = engine.useDaySkill(room, playerId, msg.target); break;
    case 'nextNight': result = engine.nextNight(room, playerId); break;
    case 'chat': result = engine.sendChat(room, playerId, msg.text); break;

    // ---------- 实时语音信令 ----------
    case 'voice-join': {
      // 白天讨论与投票阶段存活玩家可开麦
      if (!room.game || !['day', 'vote'].includes(room.game.phase)) return send(ws, { type: 'voice-error', message: '只有白天才能开麦' });
      if (!player.alive) return send(ws, { type: 'voice-error', message: '出局后无法开麦' });
      player.voice = true;
      // 告诉开麦者当前房间已开麦成员，由它主动向每人发起 offer（避免双向 offer 冲突）
      send(ws, { type: 'voice-members', members: voiceMembers(room), self: playerId });
      broadcastVoiceMembers(room);
      return;
    }
    case 'voice-leave': {
      player.voice = false;
      // 通知其他人断开与我的连接
      notify(room, 'voice-peer-left', { id: playerId });
      broadcastVoiceMembers(room);
      return;
    }
    case 'voice-signal': {
      // 转发 SDP / ICE 给目标玩家；目标须在同一房间
      const targetWs = findWs(room.code, msg.to);
      if (!targetWs) return send(ws, { type: 'voice-error', message: '对方已离线' });
      send(targetWs, {
        type: 'voice-signal',
        from: playerId,
        data: msg.data, // { kind: 'offer'|'answer'|'ice', ... }
      });
      return;
    }
    case 'kick': {
      if (room.hostId !== playerId) return send(ws, { type: 'error', message: '只有房主可以移出玩家' });
      const target = findWs(room.code, msg.playerId);
      if (!roomsMod.removePlayer(room, msg.playerId)) return send(ws, { type: 'error', message: '无法移出该玩家' });
      if (target) { roomsMod.sockets.delete(target); try { target.end(closeFrame()); } catch (_) {} }
      break;
    }
    case 'leave': {
      const targetWs = findWs(room.code, playerId);
      if (targetWs) roomsMod.sockets.delete(targetWs);
      roomsMod.removePlayer(room, playerId);
      if (room.hostId === playerId && room.players.length) room.hostId = room.players[0].id;
      break;
    }
    default: return send(ws, { type: 'error', message: '未知操作' });
  }

  if (result && result.error) return send(ws, { type: 'error', message: result.error });
  broadcastState(room);
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (upgrade !== 'websocket' || !key) { socket.destroy(); return; }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
  );
  socket.setNoDelay(true);

  const meta = { roomCode: null, playerId: null };
  roomsMod.sockets.set(socket, meta);
  let buffer = Buffer.alloc(0);
  let fragments = [];

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let parsed;
    try { parsed = parseFrames(buffer); } catch (e) { socket.destroy(); return; }
    if (parsed === null || parsed.close) {
      try { socket.end(closeFrame()); } catch (_) {}
      return;
    }
    buffer = parsed.rest;

    for (const frame of parsed.messages) {
      if (frame.ping) { try { socket.write(pongFrame(frame.payload)); } catch (_) {} continue; }
      if (frame.opcode === 0x1) {
        if (frame.fin) {
          deliver(socket, meta, frame.text);
        } else {
          fragments = [frame.text];
        }
      } else if (frame.opcode === 0x0) {
        fragments.push(frame.text || '');
        if (frame.fin) { const text = fragments.join(''); fragments = []; deliver(socket, meta, text); }
      }
    }
  });

  socket.on('close', () => {
    const m = roomsMod.sockets.get(socket);
    roomsMod.sockets.delete(socket);
    if (m && m.roomCode && m.playerId) {
      const room = roomsMod.getRoom(m.roomCode);
      if (room) {
        const p = room.players.find((x) => x.id === m.playerId);
        if (p) {
          p.connected = false;
          if (p.voice) { p.voice = false; notify(room, 'voice-peer-left', { id: p.id }); }
          broadcastState(room);
        }
      }
    }
  });
  socket.on('error', () => { try { socket.destroy(); } catch (_) {} });
});

function deliver(socket, meta, text) {
  let msg;
  try { msg = JSON.parse(text); } catch (e) { return send(socket, { type: 'error', message: '消息格式错误' }); }

  if (msg.type === 'create') {
    const { room, playerId } = roomsMod.createRoom({ name: msg.name, scenarioId: msg.scenarioId });
    meta.roomCode = room.code; meta.playerId = playerId;
    const p = room.players[0]; p.connected = true;
    send(socket, { type: 'bound', code: room.code, playerId, scenario: room.scenario });
    broadcastState(room);
    log('info', 'room created', { code: room.code });
    return;
  }
  if (msg.type === 'join') {
    const res = roomsMod.joinRoom(msg.code, msg.name);
    if (res.error) return send(socket, { type: 'error', message: res.error });
    meta.roomCode = res.room.code; meta.playerId = res.playerId;
    const p = res.room.players.find((x) => x.id === res.playerId); p.connected = true;
    send(socket, { type: 'bound', code: res.room.code, playerId: res.playerId, scenario: res.room.scenario });
    broadcastState(res.room);
    log('info', 'player joined', { code: res.room.code });
    return;
  }
  if (msg.type === 'rejoin') {
    const res = roomsMod.rejoinRoom(msg.code, msg.playerId);
    if (res.error) return send(socket, { type: 'error', message: res.error });
    meta.roomCode = res.room.code; meta.playerId = res.playerId;
    const p = res.room.players.find((x) => x.id === res.playerId); p.connected = true;
    send(socket, { type: 'bound', code: res.room.code, playerId: res.playerId, scenario: res.room.scenario });
    broadcastState(res.room);
    return;
  }
  if (!meta.roomCode) return send(socket, { type: 'error', message: '请先创建或加入房间' });
  handleMessage(socket, meta, msg);
}

// ---------- 生命周期 ----------
const cleanupTimer = setInterval(() => roomsMod.cleanup(), 60 * 1000);
cleanupTimer.unref();

function shutdown() {
  log('info', 'shutting down');
  clearInterval(cleanupTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  log('info', 'server listening', { port: PORT, host: HOST });
});
