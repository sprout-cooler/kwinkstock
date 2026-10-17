/**
 * 入口：
 *  - SOCKET_PATH 非空 → 监听 Unix Socket（fnOS 网关形态）
 *  - 否则 → 监听 TCP PORT（默认 8787，本地开发/第三方 NAS）
 *  - DATA_DIR 不可写 → 自动降级 os.tmpdir，不崩溃
 */
import fs from 'node:fs';
import path from 'node:path';
import { config, ensureRuntimeDirs } from './config.js';
import { openDatabase, closeDatabase, hasFts5 } from './db/index.js';
import { buildApp } from './app.js';
import { loadSettings } from './lib/settings-store.js';
import { startScheduler, stopScheduler, libraryReady } from './lib/scanner.js';
import { enforceQuota } from './lib/transcode-queue.js';

async function main(): Promise<void> {
  ensureRuntimeDirs();

  // 库根不存在时尝试创建（首次部署常见），失败只告警不致命
  try {
    if (!fs.existsSync(config.libraryRoot)) {
      fs.mkdirSync(config.libraryRoot, { recursive: true });
    }
  } catch {
    /* health 里 libraryReady 会反映 false */
  }

  // SQLite：WAL + foreign_keys + FTS5 探测 + 建表
  const { fts5 } = openDatabase();

  const app = await buildApp();

  const settings = loadSettings();
  startScheduler(settings.scanIntervalMin);
  void enforceQuota().catch(() => undefined);

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, '正在关闭…');
    stopScheduler();
    try {
      await app.close();
    } catch {
      /* ignore */
    }
    closeDatabase();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  if (config.socketPath) {
    // Unix Socket：清理残留 socket 文件
    const dir = path.dirname(config.socketPath);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(config.socketPath)) {
      try {
        fs.rmSync(config.socketPath);
      } catch {
        /* ignore */
      }
    }
    await app.listen({ path: config.socketPath });
    app.log.info(
      {
        socketPath: config.socketPath,
        gatewayPrefix: config.gatewayPrefix,
        fts5,
        libraryRoot: config.libraryRoot,
        libraryReady: libraryReady(),
      },
      'kwinkstock 已启动（Unix Socket 形态）',
    );
  } else {
    await app.listen({ host: config.host, port: config.port });
    app.log.info(
      {
        url: `http://${config.host}:${config.port}`,
        gatewayPrefix: config.gatewayPrefix,
        fts5,
        dataDir: config.dataDir,
        dataDirDegraded: config.dataDirDegraded,
        libraryRoot: config.libraryRoot,
        libraryReady: libraryReady(),
      },
      'kwinkstock 已启动（TCP 形态）',
    );
  }

  if (!hasFts5()) {
    app.log.warn('当前 sqlite 未启用 FTS5，全文检索已降级为 LIKE 匹配');
  }
  if (config.dataDirDegraded) {
    app.log.warn({ dataDir: config.dataDir }, 'DATA_DIR 不可写，已降级到临时目录');
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[kwinkstock] 启动失败:', err);
  process.exit(1);
});
