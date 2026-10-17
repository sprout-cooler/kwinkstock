/**
 * ffmpeg / ffprobe 封装：优先环境变量，其次系统 PATH。
 * 二进制缺失时全部降级（不抛到请求层）。
 */
import { spawn } from 'node:child_process';
import { config } from '../config.js';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

let _ffmpeg: string | null | undefined;
let _ffprobe: string | null | undefined;

async function which(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    const p = process.platform === 'win32' ? 'where' : 'which';
    const child = spawn(p, [bin], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      resolve(first ?? null);
    });
  });
}

export async function resolveFfmpeg(): Promise<string | null> {
  if (_ffmpeg !== undefined) return _ffmpeg;
  if (config.ffmpegPath) {
    _ffmpeg = config.ffmpegPath;
    return _ffmpeg;
  }
  _ffmpeg = await which(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  return _ffmpeg;
}

export async function resolveFfprobe(): Promise<string | null> {
  if (_ffprobe !== undefined) return _ffprobe;
  if (config.ffprobePath) {
    _ffprobe = config.ffprobePath;
    return _ffprobe;
  }
  _ffprobe = await which(process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  return _ffprobe;
}

/** 健康检查用：ffmpeg 是否可用 */
export async function ffmpegAvailable(): Promise<boolean> {
  const bin = await resolveFfmpeg();
  if (!bin) return false;
  return new Promise((resolve) => {
    const child = spawn(bin, ['-version'], { stdio: ['ignore', 'ignore', 'ignore'] });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function run(bin: string, args: string[], timeoutMs = 120_000): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        child.kill('SIGKILL');
        settled = true;
        resolve({ code: -1, stdout, stderr: 'timeout' });
      }
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(e) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** ffprobe -show_format -show_streams JSON */
export interface ProbeResult {
  durationMs: number;
  width: number;
  height: number;
  videoCodec: string | null;
  audioCodec: string | null;
  bitrate: number;
  container: string | null;
  raw: Record<string, unknown>;
}

export async function probe(file: string): Promise<ProbeResult | null> {
  const bin = await resolveFfprobe();
  if (!bin) return null;
  const res = await run(
    bin,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    60_000,
  );
  if (res.code !== 0) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(res.stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
  const streams = (parsed.streams as Array<Record<string, unknown>> | undefined) ?? [];
  const format = (parsed.format as Record<string, unknown> | undefined) ?? {};
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');

  const durRaw =
    (format.duration as string | undefined) ??
    (v?.duration as string | undefined) ??
    (a?.duration as string | undefined);
  const durationSec = Number.parseFloat(durRaw ?? '');
  const durationMs = Number.isFinite(durationSec) ? Math.round(durationSec * 1000) : 0;

  return {
    durationMs,
    width: typeof v?.width === 'number' ? v.width : 0,
    height: typeof v?.height === 'number' ? v.height : 0,
    videoCodec: (v?.codec_name as string | undefined) ?? null,
    audioCodec: (a?.codec_name as string | undefined) ?? null,
    bitrate: Number.parseInt(String(format.bit_rate ?? '0'), 10) || 0,
    container: (format.format_name as string | undefined)?.split(',')[0] ?? null,
    raw: parsed,
  };
}

export interface ExtractOpts {
  /** 抽帧时间点（秒），默认 1 */
  atSec?: number;
  width?: number;
}

/** 视频抽帧 → jpg */
export async function extractFrame(src: string, dest: string, opts: ExtractOpts = {}): Promise<boolean> {
  const bin = await resolveFfmpeg();
  if (!bin) return false;
  await mkdir(path.dirname(dest), { recursive: true });
  const at = Math.max(0, opts.atSec ?? 1);
  const vf = opts.width ? [`scale=${opts.width}:-2`] : [];
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(at), '-i', src,
    '-frames:v', '1',
    ...(vf.length ? ['-vf', vf.join(',')] : []),
    '-q:v', '3',
    dest,
  ];
  const res = await run(bin, args, 90_000);
  return res.code === 0;
}

/** 音频波形图 → png（用 showwavespic） */
export async function extractWaveform(src: string, dest: string, width = 1280): Promise<boolean> {
  const bin = await resolveFfmpeg();
  if (!bin) return false;
  await mkdir(path.dirname(dest), { recursive: true });
  const res = await run(
    bin,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', src,
      '-filter_complex', `showwavespic=s=${width}x320:colors=#4f8cff`,
      '-frames:v', '1',
      dest,
    ],
    90_000,
  );
  return res.code === 0;
}

export interface TranscodeOpts {
  maxHeight: number;
  crf: number;
}

/** 转码为 H.264/AAC mp4 */
export async function transcodeToMp4(
  src: string,
  dest: string,
  opts: TranscodeOpts,
): Promise<boolean> {
  const bin = await resolveFfmpeg();
  if (!bin) return false;
  await mkdir(path.dirname(dest), { recursive: true });
  // 上限不超过原始高度，避免小视频被放大
  const vf = `scale=w=-2:h='min(${opts.maxHeight},ih)':force_original_aspect_ratio=decrease`;
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', src,
    '-vf', vf,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', String(opts.crf),
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-movflags', '+faststart',
    dest,
  ];
  const res = await run(bin, args, 20 * 60_000);
  return res.code === 0;
}
