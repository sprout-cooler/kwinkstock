/**
 * update-check · 负向单元测试（第 1 层）
 *
 * 只打桩网络层（node:https.get），不改生产函数签名，也不访问外网：
 * 上游 404 / 超时 / 网络错误 / 200 但无版本号，都必须「降级返回 ok:false」而不是抛异常。
 * 这是前端能把提示降级成「请到应用中心更新」的前提 —— 抛出去就变成 Fastify 500，
 * 用户看到的是红字白屏而不是温和提示。
 */
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { UpdateCheckFail } from '../src/lib/update-check.js';

// config.js 在导入期就会解析 DATA_DIR 并 mkdir，先指向临时目录，
// 免得跑测试时在宿主机上造出 /data 之类的目录。
process.env.DATA_DIR = path.join(os.tmpdir(), `kwinkstock-update-check-${process.pid}`);
const { checkUpdate } = await import('../src/lib/update-check.js');

type Listener = (...args: unknown[]) => void;

/** 伪造 ClientRequest：只实现被测代码真正用到的 on / destroy */
function makeReq() {
  const listeners = new Map<string, Listener[]>();
  const req = {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return req;
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    /** 与真实 Node 一致：destroy(err) 之后还会触发 'error' */
    destroy(error?: Error) {
      if (error) req.emit('error', error);
      return req;
    },
  };
  return req;
}

/** 伪造 IncomingMessage：只实现 statusCode + on('data'|'end') */
function makeRes(statusCode: number, body: string) {
  const listeners = new Map<string, Listener[]>();
  const res = {
    statusCode,
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return res;
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    send() {
      res.emit('data', Buffer.from(body, 'utf8'));
      res.emit('end');
    },
  };
  return res;
}

type Scenario =
  | { kind: 'response'; statusCode: number; body?: string }
  | { kind: 'timeout' }
  | { kind: 'error'; error: Error };

let stubbed: { mock: { restore(): void } } | null = null;

/** 把 https.get 换成脚本化的假实现；真实 Promise 时序保持不动 */
function stubNetwork(scenario: Scenario): void {
  stubbed?.mock.restore();
  stubbed = mock.method(https, 'get', ((...args: unknown[]) => {
    const onResponse = args.find((a) => typeof a === 'function') as
      | ((res: unknown) => void)
      | undefined;
    const req = makeReq();
    if (scenario.kind === 'response') {
      const res = makeRes(scenario.statusCode, scenario.body ?? '');
      onResponse?.(res);
      // 回调里才注册 data/end 监听，必须等同步注册完再发事件
      setImmediate(() => res.send());
    } else if (scenario.kind === 'timeout') {
      // 生产代码在 'timeout' 里调 req.destroy(err)，由假的 destroy 转成 'error'
      setImmediate(() => req.emit('timeout'));
    } else {
      setImmediate(() => req.emit('error', scenario.error));
    }
    return req;
  }) as unknown as typeof https.get);
}

afterEach(() => {
  stubbed?.mock.restore();
  stubbed = null;
});

describe('checkUpdate 的降级契约（失败一律返回 ok:false，不抛异常）', () => {
  test('上游 404 → ok:false / reason=no-release，releaseUrl 非空', async () => {
    stubNetwork({ kind: 'response', statusCode: 404, body: '{"message":"Not Found"}' });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, false);
    const failure = result as UpdateCheckFail;
    assert.strictEqual(failure.reason, 'no-release');
    assert.ok(failure.releaseUrl.length > 0, 'releaseUrl 必须非空，前端要用它做降级链接');
    assert.ok(failure.message.length > 0);
  });

  test('上游超时 → ok:false / reason=network', async () => {
    stubNetwork({ kind: 'timeout' });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, false);
    assert.strictEqual((result as UpdateCheckFail).reason, 'network');
  });

  test('上游网络错误（ECONNREFUSED）→ ok:false / reason=network', async () => {
    stubNetwork({
      kind: 'error',
      error: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }),
    });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, false);
    assert.strictEqual((result as UpdateCheckFail).reason, 'network');
  });

  test('上游 200 但返回空对象（无 tag_name / name）→ ok:false / reason=empty', async () => {
    stubNetwork({ kind: 'response', statusCode: 200, body: '{}' });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, false);
    const failure = result as UpdateCheckFail;
    assert.strictEqual(failure.reason, 'empty');
    assert.ok(failure.releaseUrl.length > 0);
  });

  test('上游 200 且 tag_name 为空串 → ok:false / reason=empty', async () => {
    stubNetwork({ kind: 'response', statusCode: 200, body: '{"tag_name":"  "}' });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, false);
    assert.strictEqual((result as UpdateCheckFail).reason, 'empty');
  });

  test('对照：上游 200 且有更高 tag_name → ok:true / hasUpdate:true', async () => {
    stubNetwork({ kind: 'response', statusCode: 200, body: '{"tag_name":"v99.0.0","body":"notes"}' });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, true);
    if (!result.ok) return;
    assert.strictEqual(result.latest, '99.0.0');
    assert.strictEqual(result.hasUpdate, true);
    assert.strictEqual(result.notes, 'notes');
  });

  test('对照：上游 tag_name 低于当前版本 → ok:true / hasUpdate:false', async () => {
    stubNetwork({ kind: 'response', statusCode: 200, body: '{"tag_name":"v0.0.1"}' });
    const result = await checkUpdate();
    assert.strictEqual(result.ok, true);
    if (!result.ok) return;
    assert.strictEqual(result.hasUpdate, false);
  });
});
