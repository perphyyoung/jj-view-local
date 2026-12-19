/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Minimal view of Node's global `process` used by host-side core modules. Reading it through
 * this typed accessor keeps core compilable without `@types/node` and safe when bundled into
 * a browser environment where `process` is undefined.
 */
interface RuntimeProcessLike {
    platform?: string;
    env?: Record<string, string | undefined>;
    stderr?: { write(chunk: string): void };
}

function getRuntimeProcess(): RuntimeProcessLike | undefined {
    return (globalThis as { process?: RuntimeProcessLike }).process;
}

export function getRuntimePlatform(): string | undefined {
    return getRuntimeProcess()?.platform;
}

export function isWindowsPlatform(): boolean {
    return getRuntimePlatform() === 'win32';
}

export function getRuntimeEnv(name: string): string | undefined {
    return getRuntimeProcess()?.env?.[name];
}

export function writeStderr(chunk: string): void {
    getRuntimeProcess()?.stderr?.write(chunk);
}
