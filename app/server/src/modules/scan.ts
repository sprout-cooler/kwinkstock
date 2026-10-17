/**
 * 扫描路由（契约 §入库扫描）
 *   POST /api/scan          body { full?: boolean } → { taskId }
 *   GET  /api/scan/status   → { running, scanned, added, skipped, failed, startedAt, finishedAt, currentPath }
 */
import type { FastifyInstance } from 'fastify';
import { ApiError, ok } from '../lib/envelope.js';
import { getScanStatus, libraryReady, startScan } from '../lib/scanner.js';

export function registerScanRoutes(app: FastifyInstance): void {
  app.post('/api/scan', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const full = body.full === true;
    const includeDirs = Array.isArray(body.includeDirs)
      ? (body.includeDirs as unknown[]).filter((x): x is string => typeof x === 'string')
      : undefined;
    const excludeDirs = Array.isArray(body.excludeDirs)
      ? (body.excludeDirs as unknown[]).filter((x): x is string => typeof x === 'string')
      : undefined;

    if (!libraryReady()) {
      throw new ApiError('UNAVAILABLE', `素材库根目录不可用: ${process.env.LIBRARY_ROOT ?? '/library'}`, 503);
    }
    return ok(startScan({ full, includeDirs, excludeDirs }));
  });

  app.get('/api/scan/status', async () => ok(getScanStatus()));
}
