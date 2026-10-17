/**
 * ULID：26 位 Crockford Base32，字典序 ≈ 时间序。
 * 自行实现以避免额外依赖；同毫秒内自增保证严格单调。
 */
import { randomBytes } from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford，剔除 I L O U
const ENCODING_LEN = 32;
const TIME_LEN = 10;
const RANDOM_LEN = 16;

let lastTime = -1;
let lastRandom: number[] = [];

function encodeTime(now: number): string {
  let out = '';
  let t = now;
  for (let i = 0; i < TIME_LEN; i++) {
    out = ENCODING[t % ENCODING_LEN] + out;
    t = Math.floor(t / ENCODING_LEN);
  }
  return out;
}

function randomChars(): number[] {
  const bytes = randomBytes(RANDOM_LEN);
  const out: number[] = [];
  for (let i = 0; i < RANDOM_LEN; i++) out.push(bytes[i]! % ENCODING_LEN);
  return out;
}

/** 生成 ULID */
export function ulid(now = Date.now()): string {
  if (now === lastTime) {
    // 同毫秒内递增，避免同毫秒碰撞
    let i = RANDOM_LEN - 1;
    while (i >= 0) {
      if (lastRandom[i]! < ENCODING_LEN - 1) {
        lastRandom[i] = lastRandom[i]! + 1;
        break;
      }
      lastRandom[i] = 0;
      i--;
    }
  } else {
    lastTime = now;
    lastRandom = randomChars();
  }
  return encodeTime(now) + lastRandom.map((n) => ENCODING[n]).join('');
}

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isUlid(s: unknown): s is string {
  return typeof s === 'string' && ULID_RE.test(s);
}

/** 从 ULID 解出创建时间（毫秒） */
export function ulidTime(id: string): number {
  let t = 0;
  for (let i = 0; i < TIME_LEN; i++) t = t * ENCODING_LEN + ENCODING.indexOf(id[i]!);
  return t;
}
