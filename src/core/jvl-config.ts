/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import path from 'pathe';
import type { LoggerChannel } from '../utils/output-channel';
import type { HostFs } from './host/host-system';
import { isWindowsPlatform } from './runtime-env';

export const JVL_DIR_NAME = '.jvl';
export const JVL_GITIGNORE_NAME = '.gitignore';
export const JVL_CONFIG_FILE_NAME = 'jvl-config.json';
export const JVL_GITIGNORE_CONTENT = '*\n';
export const JVL_TRACK_REPO_KEY = 'track-repo';

export interface JvlConfig {
    'track-repo': Record<string, boolean>;
}

export type JvlConfigReadResult =
    | { status: 'ok'; config: JvlConfig }
    | { status: 'missing'; config: JvlConfig }
    | { status: 'corrupt'; config: JvlConfig; reason: string };

export function emptyJvlConfig(): JvlConfig {
    return { [JVL_TRACK_REPO_KEY]: {} };
}

export function getJvlDir(rootDir: string): string {
    return path.join(rootDir, JVL_DIR_NAME);
}

export function getJvlConfigPath(rootDir: string): string {
    return path.join(getJvlDir(rootDir), JVL_CONFIG_FILE_NAME);
}

export function getJvlGitignorePath(rootDir: string): string {
    return path.join(getJvlDir(rootDir), JVL_GITIGNORE_NAME);
}

function isWindows(): boolean {
    return isWindowsPlatform();
}

/** Normalizes a repo key to POSIX separators without leading `./` or trailing slash. */
export function normalizeRepoKey(relativePath: string): string {
    let key = path.normalize(relativePath).replace(/\\/g, '/');
    while (key.startsWith('./')) {
        key = key.slice(2);
    }
    return key.replace(/\/+$/, '');
}

/**
 * Relative path of `repoRoot` under `workspaceRoot`, using POSIX separators.
 * Returns undefined when the repo is the root itself or lives outside it.
 */
export function getRelativeRepoPath(workspaceRoot: string, repoRoot: string): string | undefined {
    const root = path.normalize(workspaceRoot).replace(/\\/g, '/').replace(/\/+$/, '');
    const repo = path.normalize(repoRoot).replace(/\\/g, '/').replace(/\/+$/, '');
    const rootKey = isWindows() ? root.toLowerCase() : root;
    const repoKey = isWindows() ? repo.toLowerCase() : repo;
    if (repoKey === rootKey || !repoKey.startsWith(`${rootKey}/`)) {
        return undefined;
    }
    const relative = repo.slice(root.length + 1);
    return relative.length > 0 ? relative : undefined;
}

function formatJvlConfig(config: JvlConfig): string {
    const trackRepo = config[JVL_TRACK_REPO_KEY];
    const sorted: Record<string, boolean> = {};
    for (const key of Object.keys(trackRepo).sort((a, b) => a.localeCompare(b))) {
        sorted[key] = trackRepo[key];
    }
    return `${JSON.stringify({ [JVL_TRACK_REPO_KEY]: sorted }, null, 2)}\n`;
}

/**
 * Reads the config without hiding corruption. Writes must use this so a malformed
 * file is reported and skipped instead of being overwritten with an empty map.
 */
export async function readJvlConfigStrict(
    fs: HostFs,
    rootDir: string,
    logger?: LoggerChannel,
): Promise<JvlConfigReadResult> {
    const configPath = getJvlConfigPath(rootDir);
    if (!(await fs.exists(configPath))) {
        return { status: 'missing', config: emptyJvlConfig() };
    }

    let raw: string;
    try {
        raw = await fs.readTextFile(configPath);
    } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        logger?.warn(`[JvlConfig] Failed to read ${configPath}: ${reason}`);
        return { status: 'corrupt', config: emptyJvlConfig(), reason };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        logger?.warn(`[JvlConfig] Failed to parse ${configPath}: ${reason}`);
        return { status: 'corrupt', config: emptyJvlConfig(), reason };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        const reason = 'expected a JSON object';
        logger?.warn(`[JvlConfig] Invalid config ${configPath}: ${reason}`);
        return { status: 'corrupt', config: emptyJvlConfig(), reason };
    }

    const rawMap = (parsed as Record<string, unknown>)[JVL_TRACK_REPO_KEY];
    if (rawMap === undefined) {
        return { status: 'ok', config: emptyJvlConfig() };
    }
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
        const reason = `"${JVL_TRACK_REPO_KEY}" must be an object`;
        logger?.warn(`[JvlConfig] Invalid "${JVL_TRACK_REPO_KEY}" in ${configPath}: ${reason}`);
        return { status: 'corrupt', config: emptyJvlConfig(), reason };
    }

    const trackRepo: Record<string, boolean> = {};
    for (const [rawKey, value] of Object.entries(rawMap as Record<string, unknown>)) {
        if (typeof value !== 'boolean') {
            continue;
        }
        const key = normalizeRepoKey(rawKey);
        if (key.length > 0) {
            trackRepo[key] = value;
        }
    }
    return { status: 'ok', config: { [JVL_TRACK_REPO_KEY]: trackRepo } };
}

export async function readJvlConfig(fs: HostFs, rootDir: string, logger?: LoggerChannel): Promise<JvlConfig> {
    const result = await readJvlConfigStrict(fs, rootDir, logger);
    return result.config;
}

async function ensureJvlGitignore(fs: HostFs, rootDir: string): Promise<void> {
    await fs.mkdir(getJvlDir(rootDir), { recursive: true });
    const gitignorePath = getJvlGitignorePath(rootDir);
    if (!(await fs.exists(gitignorePath))) {
        await fs.writeTextFile(gitignorePath, JVL_GITIGNORE_CONTENT);
    }
}

let atomicWriteCounter = 0;

async function writeJvlConfigUnlocked(fs: HostFs, rootDir: string, config: JvlConfig): Promise<void> {
    await ensureJvlGitignore(fs, rootDir);
    const configPath = getJvlConfigPath(rootDir);
    const content = formatJvlConfig(config);
    if (!fs.rename) {
        await fs.writeTextFile(configPath, content);
        return;
    }
    atomicWriteCounter += 1;
    const tempPath = `${configPath}.tmp-${atomicWriteCounter}`;
    try {
        await fs.writeTextFile(tempPath, content);
        await fs.rename(tempPath, configPath);
    } catch (err: unknown) {
        await fs.unlink(tempPath).catch(() => {});
        throw err;
    }
}

const configLocks = new Map<string, Promise<unknown>>();

function getLockKey(rootDir: string): string {
    return path.normalize(rootDir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Serializes read-modify-write operations for one workspace folder. */
async function withConfigLock<T>(rootDir: string, task: () => Promise<T>): Promise<T> {
    const key = getLockKey(rootDir);
    const previous = configLocks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    const tail = run.catch(() => {});
    configLocks.set(key, tail);
    try {
        return await run;
    } finally {
        if (configLocks.get(key) === tail) {
            configLocks.delete(key);
        }
    }
}

export async function writeJvlConfig(fs: HostFs, rootDir: string, config: JvlConfig): Promise<void> {
    await withConfigLock(rootDir, () => writeJvlConfigUnlocked(fs, rootDir, config));
}

/**
 * Applies one explicit user change (e.g. untrack) under the config lock.
 * Returns false without writing when the existing file is corrupt.
 */
export async function updateJvlConfig(
    fs: HostFs,
    rootDir: string,
    updater: (config: JvlConfig) => void,
    logger?: LoggerChannel,
): Promise<boolean> {
    return withConfigLock(rootDir, async () => {
        const result = await readJvlConfigStrict(fs, rootDir, logger);
        if (result.status === 'corrupt') {
            logger?.warn(`[JvlConfig] Skipping update: ${getJvlConfigPath(rootDir)} is corrupt`);
            return false;
        }
        const next: JvlConfig = {
            [JVL_TRACK_REPO_KEY]: { ...result.config[JVL_TRACK_REPO_KEY] },
        };
        updater(next);
        const configPath = getJvlConfigPath(rootDir);
        const nextContent = formatJvlConfig(next);
        if (result.status === 'ok') {
            const currentContent = await fs.readTextFile(configPath).catch(() => undefined);
            if (currentContent === nextContent) {
                await ensureJvlGitignore(fs, rootDir);
                return true;
            }
        }
        await writeJvlConfigUnlocked(fs, rootDir, next);
        return true;
    });
}

/**
 * Merges scanned repositories into `<root>/.jvl/jvl-config.json`:
 * - existing entries (both `true` and `false`) are never removed by a scan;
 * - newly discovered repositories are added as `true`;
 * - corrupt files are skipped, never overwritten.
 * Does not create `.jvl` when there is nothing to record.
 */
export async function syncJvlConfig(
    fs: HostFs,
    rootDir: string,
    discoveredRelativePaths: readonly string[],
    logger?: LoggerChannel,
): Promise<void> {
    await withConfigLock(rootDir, async () => {
        const result = await readJvlConfigStrict(fs, rootDir, logger);
        if (result.status === 'corrupt') {
            logger?.warn(`[JvlConfig] Skipping sync: ${getJvlConfigPath(rootDir)} is corrupt`);
            return;
        }
        const hasConfig = result.status === 'ok';
        const next: Record<string, boolean> = { ...result.config[JVL_TRACK_REPO_KEY] };
        for (const relativePath of discoveredRelativePaths) {
            const key = normalizeRepoKey(relativePath);
            if (key.length === 0 || key === '.') {
                continue;
            }
            if (!(key in next)) {
                next[key] = true;
            }
        }
        if (!hasConfig && Object.keys(next).length === 0) {
            return;
        }
        const nextConfig: JvlConfig = { [JVL_TRACK_REPO_KEY]: next };
        const nextContent = formatJvlConfig(nextConfig);
        const configPath = getJvlConfigPath(rootDir);
        const currentContent = hasConfig ? await fs.readTextFile(configPath).catch(() => undefined) : undefined;
        if (currentContent === nextContent) {
            await ensureJvlGitignore(fs, rootDir);
            return;
        }
        await writeJvlConfigUnlocked(fs, rootDir, nextConfig);
    });
}
