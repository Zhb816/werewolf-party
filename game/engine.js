'use strict';

const { getRole, isWolf } = require('./roles');
const { shuffle } = require('./scenarios');

const NIGHT_ORDER = ['link', 'guard', 'kill', 'witch', 'check'];

function err(msg) { return { ok: false, error: msg }; }
function ok(extra = {}) { return { ok: true, ...extra }; }

function playerById(room, id) { return room.players.find((p) => p.id === id); }
function alivePlayers(room) { return room.players.filter((p) => p.alive); }
function aliveWithRole(room, roleId) { return alivePlayers(room).filter((p) => p.role === roleId); }
function aliveWolves(room) { return alivePlayers(room).filter((p) => isWolf(p.role)); }

/** 按人数生成角色牌：特殊角色固定，剩余全部补平民 */
function buildDeck(scenario, count) {
  const specials = [];
  Object.entries(scenario.roles).forEach(([roleId, n]) => {
    if (roleId === 'villager') return;
    for (let i = 0; i < n; i++) specials.push(roleId);
  });
  if (specials.length > count) return null;
  const deck = specials.concat(Array(count - specials.length).fill('villager'));
  return shuffle(deck);
}

function addLog(room, text, tone = 'normal') {
  room.game.log.push({ day: room.game.day, text, tone });
  if (room.game.log.length > 200) room.game.log.shift();
}

/** 开局发牌 */
function startGame(room) {
  const scenario = room.scenario;
  if (!scenario) return err('情景不存在');
  if (room.players.length < 4) return err('至少需要 4 名玩家');
  if (!room.players.every((p) => p.connected)) return err('还有玩家未连接，请稍候或踢出后重开');

  const deck = buildDeck(scenario, room.players.length);
  if (!deck) {
    const minPlayers = Object.entries(scenario.roles)
      .filter(([id]) => id !== 'villager')
      .reduce((sum, [, n]) => sum + n, 0);
    return err(`「${scenario.name}」至少需要 ${minPlayers} 人`);
  }

  room.players.forEach((p, i) => {
    p.role = deck[i];
    p.alive = true;
  });

  room.game = freshGame(scenario);
  room.game.nightSteps = computeNightSteps(room);
  addLog(room, `🎬 ${scenario.name} 开始！天黑请闭眼。`, 'system');
  return ok();
}

function freshGame(scenario) {
  return {
    phase: 'night',
    day: 1,
    nightStep: 0,
    nightSteps: [],
    actions: {},
    nightResult: null,
    killTally: null,
    votes: {},
    voteResult: null,
    shootQueue: [],
    lovers: null,
    used: {
      witchSave: false, witchPoison: false, knightDuel: false, whitewolfDetonate: false,
      guardLast: null, duelBy: null,
    },
    private: { checks: {} }, // { seerId: [{ day, target, camp, role }] }
    deathCauses: {},
    winner: null,
    log: [],
    rules: JSON.parse(JSON.stringify(scenario.rules || {})),
  };
}

function computeNightSteps(room) {
  const steps = [];
  const has = (roleId) => room.players.some((p) => p.role === roleId);
  const aliveHas = (roleId) => aliveWithRole(room, roleId).length > 0;

  if (has('cupid') && aliveHas('cupid') && room.game.day === 1) steps.push('link');
  if (has('guard') && aliveHas('guard')) steps.push('guard');
  if (aliveWolves(room).length > 0) steps.push('kill');
  if (has('witch') && aliveHas('witch')) steps.push('witch');
  if (has('seer') && aliveHas('seer')) steps.push('check');
  return steps;
}

function currentStep(room) {
  const g = room.game;
  return g.nightSteps[g.nightStep] || null;
}

function stepLabel(step) {
  return {
    link: '丘比特 · 牵线', guard: '守卫 · 守护', kill: '狼人 · 击杀',
    witch: '女巫 · 用药', check: '预言家 · 查验',
  }[step] || '';
}

function eligibleForStep(room, step) {
  switch (step) {
    case 'link': return aliveWithRole(room, 'cupid').map((p) => p.id);
    case 'guard': return aliveWithRole(room, 'guard').map((p) => p.id);
    case 'kill': return aliveWolves(room).map((p) => p.id);
    case 'witch': return aliveWithRole(room, 'witch').map((p) => p.id);
    case 'check': return aliveWithRole(room, 'seer').map((p) => p.id);
    default: return [];
  }
}

function validTarget(room, actorId, targetId) {
  if (!targetId) return false;
  const t = playerById(room, targetId);
  return !!t && t.alive && t.id !== actorId;
}

function submittedForStep(room, step) {
  const g = room.game;
  const elig = eligibleForStep(room, step);
  if (step === 'kill') {
    const votes = g.actions.kill || {};
    return elig.every((id) => votes[id] != null);
  }
  const a = g.actions[step];
  return !!a && elig.includes(a.by);
}

function maybeAdvanceNight(room) {
  const g = room.game;
  if (g.phase !== 'night') return;
  let guard = 0;
  while (g.nightStep < g.nightSteps.length && guard++ < 10) {
    const step = g.nightSteps[g.nightStep];
    if (!submittedForStep(room, step)) break;
    // 狼人投票定案后立刻统计，女巫才能看到当夜击杀目标
    if (step === 'kill') g.killTally = tallyTop(g.actions.kill || {});
    g.nightStep++;
  }
  if (g.nightStep >= g.nightSteps.length) resolveNight(room);
}

function submitNightAction(room, playerId, payload = {}) {
  const g = room.game;
  if (g.phase !== 'night') return err('现在不是夜晚行动阶段');
  const step = currentStep(room);
  if (!step) return err('夜间行动已结束');

  const p = playerById(room, playerId);
  if (!p || !p.alive) return err('你已出局，无法行动');
  if (!eligibleForStep(room, step).includes(playerId)) return err('当前阶段无需你行动');

  if (step === 'kill') {
    if (!validTarget(room, playerId, payload.target)) return err('目标无效');
    g.actions.kill = g.actions.kill || {};
    g.actions.kill[playerId] = payload.target;
  } else if (step === 'guard') {
    if (!validTarget(room, playerId, payload.target)) return err('目标无效');
    if (g.used.guardLast === payload.target) return err('不能连续两晚守护同一人');
    g.actions.guard = { by: playerId, target: payload.target };
  } else if (step === 'check') {
    if (!validTarget(room, playerId, payload.target)) return err('目标无效');
    g.actions.check = { by: playerId, target: payload.target };
  } else if (step === 'witch') {
    const save = !!payload.save;
    const poison = payload.poison || null;
    if (save && g.used.witchSave) return err('解药已经用过了');
    if (poison && g.used.witchPoison) return err('毒药已经用过了');
    if (poison && !validTarget(room, playerId, poison)) return err('毒药目标无效');
    g.actions.witch = { by: playerId, save, poison };
  } else if (step === 'link') {
    const { a, b } = payload;
    if (!a || !b || a === b) return err('请选择两名不同的玩家');
    const pa = playerById(room, a); const pb = playerById(room, b);
    if (!pa || !pb || !pa.alive || !pb.alive) return err('情侣目标无效');
    g.actions.link = { by: playerId, a, b };
  }

  maybeAdvanceNight(room);
  return ok({ resolved: g.phase !== 'night' });
}

/** 房主强制跳过当前夜间步骤（防挂机卡死） */
function forceNightStep(room, playerId) {
  if (room.hostId !== playerId) return err('只有房主可以跳过');
  const g = room.game;
  if (g.phase !== 'night') return err('当前不是夜晚');
  const skipping = currentStep(room);
  if (!skipping) return err('夜间行动已结束');
  if (skipping === 'kill') g.killTally = tallyTop(g.actions.kill || {});
  g.nightStep++;
  maybeAdvanceNight(room);
  return ok({ resolved: g.phase !== 'night' });
}

function tallyTop(votes) {
  const count = {};
  Object.values(votes).forEach((t) => { count[t] = (count[t] || 0) + 1; });
  let max = 0; let tops = [];
  Object.entries(count).forEach(([id, n]) => {
    if (n > max) { max = n; tops = [id]; }
    else if (n === max) tops.push(id);
  });
  return { top: tops.length === 1 ? tops[0] : null, count, tie: tops.length > 1 };
}

function applyDeath(room, id, cause) {
  const p = playerById(room, id);
  if (!p || !p.alive) return false;
  p.alive = false;
  room.game.deathCauses[id] = cause;
  return true;
}

/** 情侣连坐死亡 */
function chainLovers(room, deaths, result) {
  const lovers = room.game.lovers;
  if (!lovers) return;
  for (const id of deaths.slice()) {
    const partner = lovers[0] === id ? lovers[1] : lovers[1] === id ? lovers[0] : null;
    if (partner && playerById(room, partner) && playerById(room, partner).alive) {
      applyDeath(room, partner, 'lover');
      deaths.push(partner);
      if (result) result.push({ id: partner, cause: 'lover', name: playerById(room, partner).name });
    }
  }
}

function shootEligible(room, id, cause) {
  const p = playerById(room, id);
  if (!p) return false;
  const role = getRole(p.role);
  if (!role || role.onDeath !== 'shoot') return false;
  if (p.role === 'hunter' && cause === 'poison') return false;
  return true;
}

function queueShooters(room, deaths) {
  deaths.forEach((d) => {
    if (shootEligible(room, d.id, d.cause) && !room.game.shootQueue.includes(d.id)) {
      room.game.shootQueue.push(d.id);
    }
  });
}

function resolveNight(room) {
  const g = room.game;
  const deaths = [];
  const detail = { killed: null, protected: null, saved: false, poisoned: null, deaths: [] };

  // 1. 狼人击杀
  let victim = null;
  const killVotes = g.actions.kill || {};
  if (Object.keys(killVotes).length) {
    const t = tallyTop(killVotes);
    g.killTally = t;
    if (t.top) victim = t.top;
  }

  // 2. 守卫守护
  const guard = g.actions.guard;
  if (guard) {
    detail.protected = guard.target;
    g.used.guardLast = guard.target;
    if (guard.target === victim) victim = null;
  }

  // 3. 女巫解药 / 毒药
  const witch = g.actions.witch;
  if (witch) {
    if (witch.save && victim) {
      g.used.witchSave = true;
      detail.saved = true;
      victim = null;
    }
    if (witch.poison) {
      g.used.witchPoison = true;
      detail.poisoned = witch.poison;
    }
  }

  // 4. 预言家查验（私有）
  const check = g.actions.check;
  if (check) {
    const t = playerById(room, check.target);
    if (t) {
      g.private.checks[check.by] = g.private.checks[check.by] || [];
      g.private.checks[check.by].push({
        day: g.day, target: t.id, name: t.name,
        camp: getRole(t.role).camp, role: t.role,
      });
    }
  }

  // 5. 丘比特情侣
  const link = g.actions.link;
  if (link) g.lovers = [link.a, link.b];

  // 汇总死亡
  if (victim && applyDeath(room, victim, 'kill')) {
    deaths.push({ id: victim, cause: 'kill', name: playerById(room, victim).name });
  }
  if (detail.poisoned && applyDeath(room, detail.poisoned, 'poison')) {
    deaths.push({ id: detail.poisoned, cause: 'poison', name: playerById(room, detail.poisoned).name });
  }
  chainLovers(room, deaths, detail.deaths);
  deaths.forEach((d) => { if (!detail.deaths.find((x) => x.id === d.id)) detail.deaths.push(d); });
  detail.killed = g.killTally ? g.killTally.top : null;

  g.nightResult = detail;
  g.actions = {};
  g.votes = {};
  g.voteResult = null;

  if (deaths.length === 0) addLog(room, '🌅 天亮了，昨夜无人出局。', 'system');
  else addLog(room, `🌅 天亮了，昨夜出局：${deaths.map((d) => d.name).join('、')}。`, 'danger');
  if (detail.saved) addLog(room, '💊 女巫用解药救下了被击杀者。', 'hint');
  if (detail.protected) addLog(room, '🛡️ 守卫发动了守护。', 'hint');

  queueShooters(room, deaths);
  checkWin(room);
  if (g.phase !== 'over') g.phase = 'day';
}

/** 房主开启投票 */
function openVote(room, playerId) {
  if (room.hostId !== playerId) return err('只有房主可以开启投票');
  const g = room.game;
  if (g.phase !== 'day') return err('当前不是白天');
  if (g.shootQueue.length) return err('还有玩家需要开枪');
  g.phase = 'vote';
  g.votes = {};
  addLog(room, '🗳️ 投票开始，请每位玩家选择放逐目标。', 'system');
  return ok();
}

function submitVote(room, playerId, targetId) {
  const g = room.game;
  if (g.phase !== 'vote') return err('当前不是投票阶段');
  const p = playerById(room, playerId);
  if (!p || !p.alive) return err('你已出局，无法投票');
  if (!validTarget(room, playerId, targetId)) return err('投票目标无效');
  g.votes[playerId] = targetId;
  return ok();
}

function resolveVote(room, playerId) {
  if (room.hostId !== playerId) return err('只有房主可以公布结果');
  const g = room.game;
  if (g.phase !== 'vote') return err('当前不是投票阶段');
  const alive = alivePlayers(room);
  if (alive.some((p) => g.votes[p.id] == null)) return err('还有玩家未投票');

  const t = tallyTop(g.votes);
  const result = { tally: t.count, out: null, tie: t.tie };
  const deaths = [];
  if (t.top) {
    const out = playerById(room, t.top);
    result.out = { id: out.id, name: out.name, role: out.role };
    if (out.role === 'idiot') {
      result.idiot = true;
      addLog(room, `🤡 ${out.name} 被放逐，亮出身份后免于出局（失去投票权）。`, 'system');
    } else if (applyDeath(room, out.id, 'vote')) {
      deaths.push({ id: out.id, cause: 'vote', name: out.name });
      addLog(room, `🔨 ${out.name} 被放逐出局。`, 'danger');
    }
  } else {
    addLog(room, '🤝 票数相同，本轮无人出局。', 'system');
  }
  chainLovers(room, deaths, result.deaths);

  if (result.idiot) {
    const p = playerById(room, result.out.id);
    p.canVote = false;
  }
  g.voteResult = result;
  g.votes = {};
  if (t.tie) addLog(room, '⚖️ 出现平票，无人出局。', 'system');

  queueShooters(room, deaths);
  checkWin(room);
  if (g.phase !== 'over') g.phase = 'day';
  return ok();
}

/** 开枪 */
function submitShoot(room, playerId, targetId) {
  const g = room.game;
  if (!g.shootQueue.includes(playerId)) return err('当前无需你开枪');
  const p = playerById(room, playerId);
  // 猎人/狼王是在出局后开枪，此时本人已 alive=false，不能校验存活
  if (!p) return err('无法开枪');
  if (!validTarget(room, playerId, targetId)) return err('开枪目标无效');

  const t = playerById(room, targetId);
  addLog(room, `🔫 ${p.name} 开枪带走了 ${t.name}。`, 'danger');
  g.shootQueue = g.shootQueue.filter((id) => id !== playerId);
  const deaths = [];
  if (applyDeath(room, targetId, 'shoot')) deaths.push({ id: targetId, cause: 'shoot', name: t.name });
  chainLovers(room, deaths);
  queueShooters(room, deaths);
  checkWin(room);
  return ok();
}

/** 白天技能：骑士决斗 / 白狼王自爆 */
function useDaySkill(room, playerId, targetId) {
  const g = room.game;
  if (g.phase !== 'day') return err('只能在白天发动');
  if (g.shootQueue.length) return err('请先完成开枪');
  const p = playerById(room, playerId);
  if (!p || !p.alive) return err('你已出局');
  const role = getRole(p.role);
  const skill = role && role.daySkill;
  if (!skill) return err('你的角色没有白天技能');
  if (!validTarget(room, playerId, targetId)) return err('目标无效');
  const t = playerById(room, targetId);

  if (skill === 'duel') {
    if (g.used.knightDuel) return err('决斗机会已使用');
    g.used.knightDuel = true;
    if (isWolf(t.role)) {
      applyDeath(room, t.id, 'duel');
      addLog(room, `⚔️ 骑士 ${p.name} 决斗成功，狼人 ${t.name} 出局！`, 'danger');
      const deaths = [{ id: t.id, cause: 'duel', name: t.name }];
      chainLovers(room, deaths);
      queueShooters(room, deaths);
    } else {
      applyDeath(room, p.id, 'duel');
      addLog(room, `⚔️ 骑士 ${p.name} 决斗失败，自己出局。`, 'danger');
      const deaths = [{ id: p.id, cause: 'duel', name: p.name }];
      chainLovers(room, deaths);
      queueShooters(room, deaths);
    }
  } else if (skill === 'detonate') {
    if (g.used.whitewolfDetonate) return err('自爆机会已使用');
    g.used.whitewolfDetonate = true;
    applyDeath(room, p.id, 'detonate');
    applyDeath(room, t.id, 'detonate');
    addLog(room, `💥 白狼王 ${p.name} 自爆，带走了 ${t.name}！直接天黑。`, 'danger');
    const deaths = [{ id: p.id, cause: 'detonate', name: p.name }, { id: t.id, cause: 'detonate', name: t.name }];
    chainLovers(room, deaths);
    queueShooters(room, deaths);
    checkWin(room);
    // 自爆后跳过白天投票，直接进入下一夜（如有猎人或狼王开枪，等开枪结束后由房主推进）
    if (g.phase !== 'over' && g.shootQueue.length === 0) beginNight(room);
    return ok({ detonate: true });
  }

  checkWin(room);
  return ok();
}

/** 内部：进入下一夜（无需权限校验） */
function beginNight(room) {
  const g = room.game;
  g.day++;
  g.phase = 'night';
  g.nightStep = 0;
  g.actions = {};
  g.nightResult = null;
  g.votes = {};
  g.voteResult = null;
  g.killTally = null;
  g.nightSteps = computeNightSteps(room);
  addLog(room, `🌙 第 ${g.day} 夜降临，请闭眼。`, 'system');
  maybeAdvanceNight(room); // 若无人有夜间行动，自动进入白天
}

/** 进入下一夜 */
function nextNight(room, playerId) {
  if (room.hostId !== playerId) return err('只有房主可以推进');
  const g = room.game;
  if (g.phase !== 'day') return err('当前无法进入夜晚');
  if (g.shootQueue.length) return err('还有玩家需要开枪');
  beginNight(room);
  return ok();
}

function checkWin(room) {
  const g = room.game;
  if (g.phase === 'over') return;
  const wolves = aliveWolves(room);
  const good = alivePlayers(room).filter((p) => !isWolf(p.role));

  if (g.rules.loversWin && g.lovers) {
    const [a, b] = g.lovers.map((id) => playerById(room, id));
    const loversAlive = [a, b].filter((p) => p && p.alive);
    const othersAlive = alivePlayers(room).filter((p) => !g.lovers.includes(p.id));
    if (loversAlive.length === 2 && othersAlive.length === 0) {
      finish(room, 'lovers', [a, b], '情侣携手笑到最后！');
      return;
    }
    if (loversAlive.length === 0) g.loversWinDisabled = true;
  }

  if (wolves.length === 0) {
    finish(room, 'good', alivePlayers(room), '所有狼人已出局，好人阵营获胜！');
  } else if (wolves.length >= good.length) {
    finish(room, 'wolf', wolves, '狼人数量已占据优势，狼人阵营获胜！');
  }
}

function finish(room, camp, winners, reason) {
  room.game.winner = {
    camp, reason,
    names: winners.map((p) => p.name),
  };
  room.game.phase = 'over';
  room.game.shootQueue = [];
  addLog(room, `🏆 ${reason}`, 'system');
}

/** 生成对某个玩家可见的状态（隐私隔离） */
function viewFor(room, playerId) {
  const g = room.game;
  const self = playerById(room, playerId);
  const role = self && self.role ? getRole(self.role) : null;
  const isHost = room.hostId === playerId;
  const step = g.phase === 'night' ? currentStep(room) : null;

  const players = room.players.map((p) => ({
    id: p.id, name: p.name, seat: p.seat, alive: p.alive, connected: p.connected,
    isHost: p.id === room.hostId,
    role: g.phase === 'over' && p.role ? getRole(p.role) : null,
  }));

  const view = {
    code: room.code,
    scenario: room.scenario,
    phase: g.phase,
    day: g.day,
    players,
    isHost,
    self: self ? {
      id: self.id, name: self.name, seat: self.seat, alive: self.alive,
      canVote: self.canVote !== false,
      role: role || null,
      isWolf: role ? role.camp === 'wolf' : false,
    } : null,
    night: step ? {
      step, label: stepLabel(step),
      eligible: eligibleForStep(room, step).includes(playerId),
      submitted: submittedForStep(room, step),
      wolfVotes: step === 'kill' && role && role.camp === 'wolf' ? (g.actions.kill || {}) : null,
      witchInfo: step === 'witch' && self.role === 'witch'
        ? { saveUsed: g.used.witchSave, poisonUsed: g.used.witchPoison, victim: g.killTally?.top || null }
        : null,
      guardLast: step === 'guard' && self.role === 'guard' ? g.used.guardLast : null,
    } : null,
    nightResult: g.nightResult,
    killTally: role && role.camp === 'wolf' ? g.killTally : null,
    voteResult: g.voteResult,
    vote: g.phase === 'vote' ? {
      submitted: g.votes[playerId] != null,
      myVote: g.votes[playerId] || null,
      remaining: alivePlayers(room).filter((p) => g.votes[p.id] == null).length,
    } : null,
    shoot: g.shootQueue.includes(playerId) ? { required: true } : null,
    daySkill: g.phase === 'day' && g.shootQueue.length === 0 && role && role.daySkill
      ? { type: role.daySkill, used: role.daySkill === 'duel' ? g.used.knightDuel : g.used.whitewolfDetonate }
      : null,
    lovers: g.lovers && g.lovers.includes(playerId)
      ? { partnerId: g.lovers[0] === playerId ? g.lovers[1] : g.lovers[0] }
      : null,
    private: {
      checks: (self && g.private.checks[self.id]) || [],
      wolfMates: role && role.camp === 'wolf'
        ? alivePlayers(room).filter((p) => isWolf(p.role) && p.id !== playerId).map((p) => ({ id: p.id, name: p.name }))
        : [],
    },
    winner: g.winner,
    log: g.log.slice(-60),
  };
  return view;
}

/** 白天发言 */
function sendChat(room, playerId, text) {
  const g = room.game;
  if (!g || g.phase !== 'day') return err('只能在白天发言');
  const p = playerById(room, playerId);
  if (!p || !p.alive) return err('你已出局，无法发言');
  const clean = String(text || '').trim().slice(0, 120);
  if (!clean) return err('发言不能为空');
  addLog(room, `💬 ${p.name}：${clean}`, 'chat');
  return ok();
}

/** 重开：保留玩家与情景，重置身份 */
function restart(room, playerId) {
  if (room.hostId !== playerId) return err('只有房主可以重开');
  return startGame(room);
}

module.exports = {
  startGame, submitNightAction, forceNightStep, openVote, submitVote, resolveVote,
  submitShoot, useDaySkill, nextNight, viewFor, restart, computeNightSteps, sendChat,
};
