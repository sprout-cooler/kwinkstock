/**
 * update-check.ts ——「检查更新」服务端代理（只用 Node 内置模块，零新依赖）
 *
 * 为什么必须走后端：前端 CSP 限定 connect-src 'self'，直连 Gitee 会被浏览器拦；
 * 局域网 IP 下还叠加 CORS 限制。所以由服务端取，前端只连自己的相对路径接口。
 *
 * 更新源：Gitee 开放 API（公开仓库免 token，实测 200）
 *   GET https://gitee.com/api/v5/repos/{owner}/{repo}/releases/latest
 *   → { tag_name, body, created_at, ... }
 *
 * 契约（GET /api/update-check，浏览器拿到的扁平对象）：
 *   成功  { ok:true,  current, latest, hasUpdate, releaseUrl, notes, publishedAt }
 *   失败  { ok:false, current, reason, message, releaseUrl }   ← 仍是 HTTP 200
 * 失败返回 200 而不是 5xx：前端要据此降级为「请到应用中心更新」，不是报错白屏。
 */
import https from 'node:https';
import { config } from '../config.js';

/** owner/repo 与发行版页地址用常量，不依赖上游返回字段 */
const GITEE_OWNER = 'cool_fashion_palace_2514978304';
const GITEE_REPO = 'kwinkstock';
const REPO_URL = `https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}`;
const RELEASE_URL = `${REPO_URL}/releases`;
const API_URL = `https://gitee.com/api/v5/repos/${GITEE_OWNER}/${GITEE_REPO}/releases/latest`;

const TIMEOUT_MS = 6000;
const NOTES_LIMIT = 1500;

export type UpdateFailReason = 'network' | 'no-release' | 'config' | 'empty';

export interface UpdateCheckOk {
  ok: true;
  current: string;
  latest: string;
  hasUpdate: boolean;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
}

export interface UpdateCheckFail {
  ok: false;
  current: string;
  reason: UpdateFailReason;
  message: string;
  releaseUrl: string;
}

export type UpdateCheckResult = UpdateCheckOk | UpdateCheckFail;

/** 更新源返回的字段（只声明用到的，其余忽略） */
interface LatestRelease {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  created_at?: unknown;
  released_at?: unknown;
}

/** GET 一个 JSON 接口；非 200 时抛出带 status 的错误，供上层区分 404 */
function fetchJson(url: string): Promise<LatestRelease> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'kwinkstock-update-check' },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== 200) {
            reject(
              Object.assign(new Error(`更新源返回 HTTP ${res.statusCode}`), {
                status: res.statusCode,
              }),
            );
            return;
          }
          try {
            resolve(JSON.parse(text) as LatestRelease);
          } catch {
            reject(new Error('更新源返回的不是合法 JSON'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求更新源超时')));
    req.on('error', reject);
  });
}

function normalize(version: unknown): string {
  return String(version ?? '')
    .replace(/^v/i, '')
    .trim();
}

/** 只比数字段（逐段比大小），预发布后缀不参与判断；返回 1 / 0 / -1 */
export function compareVersion(a: unknown, b: unknown): number {
  const pa = normalize(a).split('.');
  const pb = normalize(b).split('.');
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = parseInt(pa[i] ?? '', 10) || 0;
    const y = parseInt(pb[i] ?? '', 10) || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function truncate(text: unknown): string {
  const s = String(text ?? '').trim();
  return s.length > NOTES_LIMIT ? `${s.slice(0, NOTES_LIMIT - 1)}…` : s;
}

/**
 * 检查更新。**任何异常都收敛成 ok:false 的正常返回**，
 * 不允许把超时/断网/解析失败抛到 Fastify 层变成 500。
 */
export async function checkUpdate(): Promise<UpdateCheckResult> {
  const current = normalize(config.appVersion);
  try {
    const json = await fetchJson(API_URL);
    const latest = normalize(json.tag_name ?? json.name);
    if (!latest) {
      return {
        ok: false,
        current,
        reason: 'empty',
        message: '更新源没有返回版本号。',
        releaseUrl: RELEASE_URL,
      };
    }
    return {
      ok: true,
      current,
      latest,
      hasUpdate: compareVersion(latest, current) > 0,
      releaseUrl: RELEASE_URL,
      notes: truncate(json.body),
      publishedAt: String(json.created_at ?? json.released_at ?? ''),
    };
  } catch (e) {
    const status = (e as { status?: number } | null)?.status;
    const notFound = status === 404;
    const detail = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      current,
      reason: notFound ? 'no-release' : 'network',
      message: notFound ? '更新源上还没有正式发布记录。' : `无法连接更新服务（${detail}）。`,
      releaseUrl: RELEASE_URL,
    };
  }
}
