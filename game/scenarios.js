'use strict';

/**
 * 情景预设。底层都是狼人杀引擎，只是角色配置 / 规则开关不同。
 * rules:
 *   loversWin  - 开启情侣独立获胜（丘比特局）
 *   witchPoisonKillsHunter - 毒杀猎人是否触发开枪（默认 false，标准规则）
 */
const SCENARIOS = [
  {
    id: 'classic',
    name: '经典标准局',
    badge: '入坑首选',
    emoji: '🎯',
    desc: '预言家带队、女巫掌药、猎人反击。最原汁原味的狼人杀。',
    roles: { wolf: 3, seer: 1, witch: 1, hunter: 1, villager: 6 },
    rules: {},
  },
  {
    id: 'guard',
    name: '守卫硬核局',
    badge: '烧脑对抗',
    emoji: '🛡️',
    desc: '守卫加入战局，守护与击杀的博弈，逻辑链条更致密。',
    roles: { wolf: 3, seer: 1, witch: 1, hunter: 1, guard: 1, villager: 5 },
    rules: {},
  },
  {
    id: 'cupid',
    name: '丘比特爱神局',
    badge: '反转不断',
    emoji: '💘',
    desc: '情侣同生共死，甚至可能独立获胜。狼人也能变成"狼搭子"。',
    roles: { wolf: 3, seer: 1, witch: 1, cupid: 1, hunter: 1, villager: 5 },
    rules: { loversWin: true },
  },
  {
    id: 'knight',
    name: '骑士决斗局',
    badge: '正面刚',
    emoji: '⚔️',
    desc: '骑士可与怀疑对象决斗验身份，赌对了直接送狼人出局。',
    roles: { wolf: 3, seer: 1, witch: 1, knight: 1, guard: 1, villager: 5 },
    rules: {},
  },
  {
    id: 'wolfking',
    name: '狼王复仇局',
    badge: '腥风血雨',
    emoji: '👑',
    desc: '狼王与猎人双枪对峙，放逐谁都可能被拉垫背。',
    roles: { wolf: 2, wolfking: 1, seer: 1, witch: 1, hunter: 1, villager: 6 },
    rules: {},
  },
  {
    id: 'variety',
    name: '综艺欢乐局',
    badge: '现在就出发同款',
    emoji: '🎪',
    desc: '白狼王自爆、节奏飞快，适合朋友聚会热闹开局。',
    roles: { wolf: 2, whitewolf: 1, seer: 1, witch: 1, hunter: 1, villager: 6 },
    rules: {},
  },
  {
    id: 'quick',
    name: '极速微局',
    badge: '6人速玩',
    emoji: '⚡',
    desc: '人少也能玩，一局十分钟内结束，随时来一把。',
    roles: { wolf: 2, seer: 1, witch: 1, villager: 2 },
    rules: {},
  },
];

function getScenario(id) {
  return SCENARIOS.find((s) => s.id === id) || null;
}

/** 把情景的角色配置展开成有序角色数组 */
function buildRoleDeck(scenario) {
  const deck = [];
  Object.entries(scenario.roles).forEach(([roleId, count]) => {
    for (let i = 0; i < count; i++) deck.push(roleId);
  });
  return deck;
}

/** 洗牌（Fisher-Yates） */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

module.exports = { SCENARIOS, getScenario, buildRoleDeck, shuffle };
