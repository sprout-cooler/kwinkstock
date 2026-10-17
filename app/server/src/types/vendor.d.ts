/**
 * 第三方库类型补丁（仅类型，运行时无副作用）。
 */

/** opentype.js 2.x 未自带 .d.ts */
declare module 'opentype.js' {
  export interface PathCommand {
    x: number;
    y: number;
  }
  export interface Path {
    commands: PathCommand[];
    toPathData(decimals?: number): string;
  }
  export interface Font {
    names: Record<string, Record<string, string>>;
    unitsPerEm: number;
    getPath(text: string, x?: number, y?: number, fontSize?: number): Path;
  }
  export function parse(buffer: ArrayBuffer | Uint8Array, opts?: Record<string, unknown>): Font;
  export function load(url: string): Promise<Font>;
}
