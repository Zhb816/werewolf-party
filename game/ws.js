'use strict';

const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

/** 解析客户端帧（客户端必须掩码），返回完整文本消息数组 */
function parseFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset]; const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos); pos += 2;
    } else if (len === 127) {
      if (pos + 8 > buffer.length) break;
      const big = buffer.readBigUInt64BE(pos);
      if (big > 64n * 1024n) return null; // 过大，视为非法
      len = Number(big); pos += 8;
    }
    if (len > 64 * 1024) return null;
    let mask = null;
    if (masked) {
      if (pos + 4 > buffer.length) break;
      mask = buffer.slice(pos, pos + 4); pos += 4;
    }
    if (pos + len > buffer.length) break; // 数据未到齐，等待下次
    const payload = Buffer.from(buffer.slice(pos, pos + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    offset = pos + len;

    if (opcode === 0x8) return { close: true, messages };
    if (opcode === 0x9) { messages.push({ ping: true, payload }); continue; }
    if (opcode === 0xA) continue;
    if (opcode === 0x0 || opcode === 0x1 || opcode === 0x2) {
      messages.push({ fin, opcode, text: payload.toString('utf8') });
    }
  }
  return { messages, rest: buffer.slice(offset) };
}

/** 构造服务端文本帧（不掩码） */
function textFrame(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) { header = Buffer.alloc(2); header[1] = len; }
  else if (len < 65536) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  header[0] = 0x81; // FIN + text
  return Buffer.concat([header, payload]);
}

function pongFrame(payload) {
  const p = payload || Buffer.alloc(0);
  const header = Buffer.alloc(2);
  header[0] = 0x8A; header[1] = p.length;
  return Buffer.concat([header, p]);
}

function closeFrame() { return Buffer.from([0x88, 0x00]); }

module.exports = { acceptKey, parseFrames, textFrame, pongFrame, closeFrame };
