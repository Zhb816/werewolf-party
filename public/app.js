'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const store = {
  get() { try { return JSON.parse(localStorage.getItem('ww_session') || '{}'); } catch (_) { return {}; } },
  set(v) { localStorage.setItem('ww_session', JSON.stringify(v)); },
  clear() { localStorage.removeItem('ww_session'); },
};

let ws = null;
let state = null;           // 服务端下发的可见状态
let bound = null;           // { code, playerId, scenario }
let scenarios = [];
let selectedScenario = 'classic';
let witchSave = false;
let witchPoison = null;
let linkA = null; let linkB = null;
let toastTimer = null;

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function showScreen(id) {
  $$('.screen').forEach((s) => s.classList.remove('active'));
  $('#screen-' + id).classList.add('active');
  window.scrollTo(0, 0);
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.write ? ws.write(JSON.stringify(obj)) : ws.send(JSON.stringify(obj));
  else toast('连接中，请稍候');
}

function connect(cb) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // 平台反代要求 WebSocket 也携带 sharecode，否则握手被拒
  const sharecode = new URLSearchParams(location.search).get('sharecode');
  const query = sharecode ? `?sharecode=${encodeURIComponent(sharecode)}` : '';
  ws = new WebSocket(`${proto}//${location.host}${query}`);
  ws.onopen = () => { if (cb) cb(); };
  ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch (_) { return; }
    if (msg.type === 'state') { state = msg; renderState(msg); }
    else if (msg.type === 'bound') {
      bound = { code: msg.code, playerId: msg.playerId, scenario: msg.scenario };
      store.set({ code: msg.code, playerId: msg.playerId });
      renderState(state);
    }
    else if (msg.type === 'error') toast(msg.message);
    else if (msg.type === 'pong') { /* keepalive */ }
  };
  ws.onclose = () => {
    setTimeout(() => {
      const s = store.get();
      if (s.code && s.playerId) {
        connect(() => send({ type: 'rejoin', code: s.code, playerId: s.playerId }));
      } else connect();
    }, 1200);
  };
  ws.onerror = () => { try { ws.close(); } catch (_) {} };
}

// ---------- 首页 ----------
function renderScenarios() {
  $('#scenarioGrid').innerHTML = scenarios.map((s) => `
    <button class="sc-card ${s.id === selectedScenario ? 'selected' : ''}" data-sc="${s.id}">
      <span class="sc-check">✓</span>
      <div class="sc-emoji">${esc(s.emoji)}</div>
      <div class="sc-name">${esc(s.name)}</div>
      <div class="sc-badge">${esc(s.badge)}</div>
      <div class="sc-desc">${esc(s.desc)}</div>
    </button>`).join('');
}

// ---------- 渲染 ----------
function renderState(s) {
  if (!s) return;
  if (s.phase === 'waiting') { showScreen('lobby'); renderLobby(s); }
  else if (s.phase === 'over') { showScreen('result'); renderResult(s); }
  else { showScreen('game'); renderGame(s); }
}

function renderLobby(s) {
  $('#lobbyCode').textContent = s.code || '';
  const sc = s.scenario || {};
  $('#lobbyScenarioName').textContent = `${sc.emoji || ''} ${sc.name || ''}`;
  $('#lobbyScenarioDesc').textContent = sc.desc || '';
  $('#lobbyScenarioTag').textContent = sc.badge || '';
  $('#lobbyScenarioPicker').innerHTML = scenarios.map((x) => `<button class="sc-mini ${x.id === sc.id ? 'active' : ''}" data-scmini="${x.id}" ${s.isHost ? '' : 'disabled'}>${esc(x.emoji)} ${esc(x.name)}</button>`).join('');
  $('#playerCount').textContent = `${s.players.length} 人`;
  $('#lobbyPlayers').innerHTML = s.players.map((p) => `
    <div class="player-chip ${p.connected ? '' : 'offline'} ${p.isHost ? 'me' : ''}">
      <span class="seat">#${p.seat}</span>
      <span class="avatar">🙂</span>
      <span class="nm">${esc(p.name)}</span>
      ${p.isHost ? '<span class="host-dot">👑</span>' : ''}
    </div>`).join('');

  const host = s.isHost;
  const minPlayers = Math.max(4, Object.values(sc.roles || {}).reduce((a, b) => a + b, 0) - (sc.roles?.villager || 0));
  $('#startBtn').style.display = host ? 'block' : 'none';
  $('#startBtn').disabled = s.players.length < minPlayers;
  $('#startHint').textContent = host
    ? (s.players.length < minPlayers ? `该情景至少需要 ${minPlayers} 人，当前 ${s.players.length} 人` : '人数足够，可以开局啦')
    : '等待房主开始游戏…';
  $('#hostControls').innerHTML = host ? `<button class="btn btn-ghost btn-sm" data-act="kick-menu">移出玩家</button>` : '';
}

function renderGame(s) {
  const isDay = s.phase === 'day';
  $('#gameScenario').textContent = `${s.scenario.emoji} ${s.scenario.name}`;
  const badge = $('#phaseBadge');
  badge.className = 'phase-badge ' + (s.phase === 'night' ? '' : s.phase);
  badge.textContent = { night: '🌙 夜晚', day: '☀️ 白天', vote: '🗳️ 投票', over: '🏁 结束' }[s.phase] || s.phase;
  $('#dayLabel').textContent = `第 ${s.day} ${isDay || s.phase === 'vote' ? '天' : '夜'}`;
  $('#dayBar').style.width = Math.min(100, 15 + s.day * 9) + '%';
  const aliveN = s.players.filter((p) => p.alive).length;
  $('#aliveCount').textContent = `存活 ${aliveN}`;

  // 我的身份
  const me = s.self;
  if (me && me.role) {
    const role = me.role;
    const campCls = role.camp === 'wolf' ? 'wolf' : 'good';
    const mates = me.isWolf && s.private.wolfMates.length
      ? `<div class="mates">🐺 你的狼人同伴：${s.private.wolfMates.map((m) => esc(m.name)).join('、')}</div>` : '';
    const checks = s.private.checks.length
      ? `<div class="check-result-wrap">${s.private.checks.map((c) => `<div class="check-result ${c.camp === 'wolf' ? 'wolf' : ''}">第${c.day}夜 · ${esc(c.name)} → ${c.camp === 'wolf' ? '🐺 狼人' : '🌾 好人'}</div>`).join('')}</div>` : '';
    $('#selfRoleCard').className = 'self-role ' + campCls;
    $('#selfRoleCard').innerHTML = `
      <div class="role-top">
        <div class="role-icon">${esc(role.icon)}</div>
        <div><div class="role-name">${esc(role.name)}<span class="role-camp">${role.camp === 'wolf' ? '狼人阵营' : '好人阵营'}</span></div></div>
      </div>
      <div class="role-desc">${esc(role.desc)}</div>
      ${mates}${checks}`;
    if (!me.alive) $('#selfRoleCard').style.opacity = '.55';
    else $('#selfRoleCard').style.opacity = '1';
  } else {
    $('#selfRoleCard').innerHTML = '';
  }

  // 开枪提示（独立于行动面板，避免重复）
  $('#shootPrompt').innerHTML = s.shoot ? actionShoot(s) : '';

  // 玩家席位
  renderGamePlayers(s);

  // 行动面板
  $('#actionPanel').innerHTML = renderAction(s);

  // 日志
  $('#logList').innerHTML = s.log.slice().reverse().map((l) => `<div class="log-item ${esc(l.tone)}">${esc(l.text)}</div>`).join('');
  $('#chatRow').innerHTML = isDay && me && me.alive
    ? `<input id="chatInput" maxlength="120" placeholder="白天发言…" data-act-keydown="chat"><button class="btn btn-soft" data-act="send-chat">发送</button>` : '';
}

function renderGamePlayers(s) {
  const meId = s.self && s.self.id;
  $('#gamePlayers').innerHTML = s.players.map((p) => {
    const cls = [
      'player-chip',
      p.alive ? '' : 'dead',
      p.connected ? '' : 'offline',
      p.id === meId ? 'me' : '',
    ].join(' ');
    return `<div class="${cls}">
      <span class="seat">#${p.seat}</span>
      ${p.isHost ? '<span class="host-dot">👑</span>' : ''}
      <span class="avatar">${p.alive ? '🙂' : '💀'}</span>
      <span class="nm">${esc(p.name)}${p.id === meId ? '(你)' : ''}</span>
    </div>`;
  }).join('');
}

function playerOptions(s, excludeId) {
  return s.players.filter((p) => p.alive && p.id !== excludeId)
    .map((p) => `<option value="${esc(p.id)}">#${p.seat} ${esc(p.name)}</option>`).join('');
}

function renderAction(s) {
  const me = s.self;
  const hostCtl = s.isHost ? hostControls(s) : '';
  let body = '';

  if (s.phase === 'night') {
    const n = s.night;
    if (!n || !n.eligible) {
      body = `<div class="waiting-note">🌙 ${n ? esc(n.label) + ' 进行中' : '夜晚降临'}，请等待<div class="dots"></div></div>`;
    } else {
      const opts = playerOptions(s, me.id);
      if (n.step === 'kill') {
        body = `
          <div class="action-title">🐺 选择今晚的击杀目标</div>
          <div class="action-sub">与同伴投票决定。${n.wolfVotes && Object.keys(n.wolfVotes).length ? `已有 ${Object.keys(n.wolfVotes).length} 人表态。` : ''}请选择一名玩家。</div>
          <select id="targetSelect" class="target-select">${opts}</select>
          <div class="action-btns"><button class="btn btn-primary" data-act="night-kill">确认击杀</button></div>`;
      } else if (n.step === 'guard') {
        body = `
          <div class="action-title">🛡️ 选择守护目标</div>
          <div class="action-sub">${n.guardLast ? '上晚守护过一位玩家，今晚不能重复。' : '今晚可以守护任意一名其他玩家。'}</div>
          <select id="targetSelect" class="target-select">${opts}</select>
          <div class="action-btns"><button class="btn btn-primary" data-act="night-guard">确认守护</button></div>`;
      } else if (n.step === 'check') {
        body = `
          <div class="action-title">🔮 选择查验目标</div>
          <div class="action-sub">查验结果只有你自己可见。</div>
          <select id="targetSelect" class="target-select">${opts}</select>
          <div class="action-btns"><button class="btn btn-primary" data-act="night-check">确认查验</button></div>`;
      } else if (n.step === 'witch') {
        const info = n.witchInfo || {};
        const victimName = info.victim ? (s.players.find((p) => p.id === info.victim)?.name || '某位玩家') : '无人';
        body = `
          <div class="action-title">🧙 女巫行动</div>
          <div class="action-sub">今夜被击杀：<b style="color:var(--wolf)">${esc(victimName)}</b>。解药与毒药各限一次。</div>
          <div class="toggle-row">
            <button class="toggle ${witchSave ? 'on' : ''}" data-act="witch-save" ${info.saveUsed ? 'disabled' : ''}>${info.saveUsed ? '解药已用' : (witchSave ? '💊 使用解药救人' : '💊 不使用解药')}</button>
            <button class="toggle ${witchPoison ? 'on' : ''}" data-act="witch-poison" ${info.poisonUsed ? 'disabled' : ''}>${info.poisonUsed ? '毒药已用' : (witchPoison ? '☠️ 使用毒药' : '☠️ 不使用毒药')}</button>
          </div>
          ${witchPoison ? `<select id="poisonSelect" class="target-select">${opts}</select>` : ''}
          <div class="action-btns"><button class="btn btn-primary" data-act="night-witch">确认用药</button></div>`;
      } else if (n.step === 'link') {
        body = `
          <div class="action-title">💘 丘比特牵线</div>
          <div class="action-sub">选择两名玩家成为情侣，同生共死。</div>
          <div class="toggle-row">
            <select id="linkA" class="target-select"><option value="">选择第一位</option>${opts}</select>
            <select id="linkB" class="target-select"><option value="">选择第二位</option>${opts}</select>
          </div>
          <div class="action-btns"><button class="btn btn-primary" data-act="night-link">确认牵线</button></div>`;
      }
    }
  } else if (s.phase === 'day') {
    const skill = s.daySkill;
    let skillHtml = '';
    if (skill && !skill.used) {
      const label = skill.type === 'duel' ? '⚔️ 发起决斗' : '💥 白狼王自爆';
      const sub = skill.type === 'duel' ? '赌对方身份：狼人出局，否则你出局。' : '自爆并带走一人，直接天黑。';
      skillHtml = `<div class="action-btns"><button class="btn btn-ghost" data-act="open-skill">${label}</button></div><div class="hint" style="margin-top:8px">${sub}</div>`;
      if ($('#actionPanel').dataset.skillOpen === '1') {
        skillHtml += `<select id="skillSelect" class="target-select" style="margin-top:10px">${playerOptions(s, me && me.id)}</select>
          <div class="action-btns"><button class="btn btn-primary" data-act="do-skill">确认${skill.type === 'duel' ? '决斗' : '自爆'}</button></div>`;
      }
    }
    body = `
      <div class="action-title">☀️ 白天讨论</div>
      <div class="action-sub">在下方发言交流，怀疑谁就讨论谁。房主随后开启投票。</div>
      ${skillHtml}`;
  } else if (s.phase === 'vote') {
    const v = s.vote;
    if (v && v.submitted) {
      body = `<div class="waiting-note">✅ 你已投票给 <b>${esc(s.players.find((p) => p.id === v.myVote)?.name || '')}</b>，等待其他人…（剩余 ${v.remaining} 人）</div>`;
    } else {
      body = `
        <div class="action-title">🗳️ 投票放逐</div>
        <div class="action-sub">选择你怀疑的玩家，票数最高者出局。</div>
        <select id="targetSelect" class="target-select">${playerOptions(s, me && me.id)}</select>
        <div class="action-btns"><button class="btn btn-primary" data-act="vote">确认投票</button></div>`;
    }
  }

  return body + (hostCtl ? `<div class="host-only">${hostCtl}</div>` : '');
}

function actionShoot(s) {
  return `<div class="card">
    <div class="action-title">🔫 你已出局，可以开枪！</div>
    <div class="action-sub">选择一名玩家带走。</div>
    <select id="shootSelect" class="target-select">${playerOptions(s, s.self.id)}</select>
    <div class="action-btns"><button class="btn btn-primary" data-act="shoot">开枪！</button></div>
  </div>`;
}

function hostControls(s) {
  const buttons = [];
  if (s.phase === 'night') buttons.push(`<button class="btn btn-ghost btn-sm" data-act="force-step">跳过当前步骤</button>`);
  if (s.phase === 'day') {
    buttons.push(`<button class="btn btn-primary btn-sm" data-act="open-vote">开启投票</button>`);
    buttons.push(`<button class="btn btn-ghost btn-sm" data-act="next-night">跳过投票进夜晚</button>`);
  }
  if (s.phase === 'vote') buttons.push(`<button class="btn btn-primary btn-sm" data-act="resolve-vote">公布投票结果</button>`);
  if (s.phase === 'over') buttons.push(`<button class="btn btn-primary btn-sm" data-act="play-again">再来一局</button>`);
  if (!buttons.length) return '';
  return `<div class="section-title" style="margin-top:16px">房主控制 <span>host</span></div><div class="host-controls">${buttons.join('')}</div>`;
}

function renderResult(s) {
  const w = s.winner || {};
  const icon = { good: '🌾', wolf: '🐺', lovers: '💘' }[w.camp] || '🏆';
  $('#resultBanner').className = 'result-banner ' + (w.camp || '');
  $('#resultBanner').innerHTML = `
    <div class="rb-icon">${icon}</div>
    <h2>${esc(w.reason || '游戏结束')}</h2>
    <p>${esc((w.names || []).join('、'))} · 恭喜获胜</p>`;
  $('#resultRoles').innerHTML = `<div class="section-title">身份揭晓 <span>${esc(s.scenario.name)}</span></div>` +
    s.players.slice().sort((a, b) => a.seat - b.seat).map((p) => {
      const r = p.role || {};
      return `<div class="result-role-row ${r.camp || ''}">
        <span class="rr-icon">${esc(r.icon || '🙂')}</span>
        <span class="rr-name">#${p.seat} ${esc(p.name)}</span>
        <span class="rr-role">${esc(r.name || '?')} ${p.alive ? '(存活)' : '(出局)'}</span>
      </div>`;
    }).join('');
}

// ---------- 事件 ----------
document.addEventListener('click', (e) => {
  const sc = e.target.closest('[data-sc]');
  if (sc) { selectedScenario = sc.dataset.sc; renderScenarios(); return; }
  const mini = e.target.closest('[data-scmini]');
  if (mini && !mini.disabled) { send({ type: 'setScenario', scenarioId: mini.dataset.scmini }); return; }

  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;

  if (act === 'copy-link') {
    // 保留平台访问的 sharecode 参数，否则好友打开会被拦截
    const keep = new URLSearchParams();
    const sharecode = new URLSearchParams(location.search).get('sharecode');
    if (sharecode) keep.set('sharecode', sharecode);
    keep.set('room', bound.code);
    const link = `${location.origin}${location.pathname}?${keep.toString()}`;
    copyText(link, '邀请链接已复制，发给朋友即可加入'); return;
  }
  if (act === 'copy-code') { copyText(bound.code, '房间号已复制'); return; }
  if (act === 'leave' || act === 'leave-game') { send({ type: 'leave' }); store.clear(); bound = null; state = null; showScreen('home'); return; }
  if (act === 'back-home') { store.clear(); bound = null; state = null; showScreen('home'); return; }
  if (act === 'play-again') { send({ type: 'restart' }); return; }
  if (act === 'kick-menu') { toast('点击玩家席位后，房主可在大厅移出（即将开放）'); return; }

  // 夜间行动
  if (act === 'night-kill') { const t = $('#targetSelect')?.value; if (t) send({ type: 'nightAction', payload: { target: t } }); return; }
  if (act === 'night-guard') { const t = $('#targetSelect')?.value; if (t) send({ type: 'nightAction', payload: { target: t } }); return; }
  if (act === 'night-check') { const t = $('#targetSelect')?.value; if (t) send({ type: 'nightAction', payload: { target: t } }); return; }
  if (act === 'night-witch') { send({ type: 'nightAction', payload: { save: witchSave, poison: witchPoison } }); return; }
  if (act === 'night-link') {
    const a = $('#linkA')?.value; const b = $('#linkB')?.value;
    if (a && b && a !== b) send({ type: 'nightAction', payload: { a, b } }); else toast('请选择两位不同玩家');
    return;
  }
  if (act === 'witch-save') { witchSave = !witchSave; renderState(state); return; }
  if (act === 'witch-poison') {
    if (witchPoison) { witchPoison = null; }
    else { const sel = $('#poisonSelect')?.value || state.players.find((p) => p.alive && p.id !== state.self.id)?.id; witchPoison = sel; }
    renderState(state); return;
  }
  if (act === 'force-step') { send({ type: 'forceStep' }); return; }

  // 白天
  if (act === 'open-vote') { send({ type: 'openVote' }); return; }
  if (act === 'next-night') { send({ type: 'nextNight' }); return; }
  if (act === 'open-skill') { $('#actionPanel').dataset.skillOpen = '1'; renderGame(state); return; }
  if (act === 'do-skill') { const t = $('#skillSelect')?.value; if (t) send({ type: 'daySkill', target: t }); return; }
  if (act === 'send-chat') { const v = $('#chatInput')?.value; if (v) { send({ type: 'chat', text: v }); $('#chatInput').value = ''; } return; }

  // 投票 / 开枪
  if (act === 'vote') { const t = $('#targetSelect')?.value; if (t) send({ type: 'vote', target: t }); return; }
  if (act === 'resolve-vote') { send({ type: 'resolveVote' }); return; }
  if (act === 'shoot') { const t = $('#shootSelect')?.value; if (t) send({ type: 'shoot', target: t }); return; }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    if (e.target.id === 'chatInput') { const v = e.target.value; if (v) { send({ type: 'chat', text: v }); e.target.value = ''; } }
    if (e.target.id === 'nameInput') $('#createBtn').click();
    if (e.target.id === 'codeInput') $('#joinBtn').click();
  }
});

$('#createBtn').onclick = () => {
  const name = $('#nameInput').value.trim() || '玩家';
  $('#nameInput').value = name;
  connect(() => send({ type: 'create', name, scenarioId: selectedScenario }));
};
$('#joinBtn').onclick = () => {
  const code = $('#codeInput').value.trim().toUpperCase();
  if (code.length !== 6) return toast('请输入 6 位房间号');
  const name = $('#nameInput').value.trim() || '玩家';
  connect(() => send({ type: 'join', code, name }));
};

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch (_) {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta);
    ta.select(); try { document.execCommand('copy'); toast(okMsg); } catch (e) { toast('复制失败，请手动复制：' + text); }
    ta.remove();
  }
}

// ---------- 启动 ----------
(async function init() {
  try {
    const r = await fetch('/api/scenarios');
    const j = await r.json();
    if (j.ok) { scenarios = j.scenarios; renderScenarios(); }
  } catch (_) {}
  const params = new URLSearchParams(location.search);
  const roomCode = params.get('room');
  if (roomCode) { $('#codeInput').value = roomCode.toUpperCase().slice(0, 6); toast('已填入房间号，输入昵称加入'); }
  const saved = store.get();
  if (saved.code && saved.playerId) {
    connect(() => send({ type: 'rejoin', code: saved.code, playerId: saved.playerId }));
  } else connect();
})();
