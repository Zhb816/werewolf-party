'use strict';

/**
 * 角色注册表。所有情景共享同一套角色定义与底层引擎。
 * camp: 'wolf' | 'good'
 * night: 夜间行动类型，null 表示无
 */
const ROLES = {
  wolf: {
    id: 'wolf', name: '狼人', icon: '🐺', camp: 'wolf', night: 'kill',
    desc: '每晚与同伴共同选择击杀一名玩家。白天隐藏身份，误导好人阵营。',
  },
  whitewolf: {
    id: 'whitewolf', name: '白狼王', icon: '🐺‍⬛', camp: 'wolf', night: 'kill',
    daySkill: 'detonate',
    desc: '狼人首领。白天可以自爆，强行带走一名玩家并立即进入夜晚。',
  },
  wolfking: {
    id: 'wolfking', name: '狼王', icon: '👑', camp: 'wolf', night: 'kill',
    onDeath: 'shoot',
    desc: '狼人之王。被放逐或击杀后，可开枪带走一名玩家。',
  },
  seer: {
    id: 'seer', name: '预言家', icon: '🔮', camp: 'good', night: 'check',
    desc: '每晚可查验一名玩家的阵营（好人 / 狼人）。',
  },
  witch: {
    id: 'witch', name: '女巫', icon: '🧙', camp: 'good', night: 'witch',
    desc: '拥有解药与毒药各一瓶，全局各限用一次。可知晓当夜被击杀者。',
  },
  hunter: {
    id: 'hunter', name: '猎人', icon: '🏹', camp: 'good', onDeath: 'shoot',
    desc: '被击杀或放逐后，可开枪带走一名玩家（毒杀除外）。',
  },
  guard: {
    id: 'guard', name: '守卫', icon: '🛡️', camp: 'good', night: 'guard',
    desc: '每晚守护一名玩家使其免疫狼人击杀，不可连续两晚守护同一人。',
  },
  cupid: {
    id: 'cupid', name: '丘比特', icon: '💘', camp: 'good', night: 'link',
    firstNightOnly: true,
    desc: '第一夜连接两名玩家成为情侣。情侣同生共死，也可独立获胜。',
  },
  knight: {
    id: 'knight', name: '骑士', icon: '⚔️', camp: 'good', daySkill: 'duel',
    desc: '白天可与一名玩家决斗：若对方是狼人则其出局，否则骑士出局。全局一次。',
  },
  villager: {
    id: 'villager', name: '平民', icon: '🌾', camp: 'good',
    desc: '没有特殊技能，靠发言与投票找出所有狼人。',
  },
};

function getRole(id) {
  return ROLES[id] || null;
}

function isWolf(roleId) {
  const r = ROLES[roleId];
  return !!r && r.camp === 'wolf';
}

module.exports = { ROLES, getRole, isWolf };
