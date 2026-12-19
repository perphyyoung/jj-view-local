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

export async function readJvlConfig(fs: HostFs, rootDir: string, logger?: LoggerChannel): Promise<JvlConfig> {
    const configPath = getJvlConfigPath(rootDir);
    if (!(await fs.exists(configPath))) {
        return emptyJvlConfig();
    }
    try {
        const raw = await fs.readTextFile(configPath);
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            logger?.warn(`[JvlConfig] Invalid config ${configPath}: expected a JSON object`);
            return emptyJvlConfig();
        }
        const rawMap = (parsed as Record<string, unknown>)[JVL_TRACK_REPO_KEY];
        if (rawMap === undefined) {
            return emptyJvlConfig();
        }
        if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
            logger?.warn(`[JvlConfig] Invalid "${JVL_TRACK_REPO_KEY}" in ${configPath}: expected an object`);
            return emptyJvlConfig();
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
        return { [JVL_TRACK_REPO_KEY]: trackRepo };
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        logger?.warn(`[JvlConfig] Failed to parse ${configPath}: ${message}`);
        return emptyJvlConfig();
    }
}

async function ensureJvlGitignore(fs: HostFs, rootDir: string): Promise<void> {
    await fs.mkdir(getJvlDir(rootDir), { recursive: true });
    const gitignorePath = getJvlGitignorePath(rootDir);
    if (!(await fs.exists(gitignorePath))) {
        await fs.writeTextFile(gitignorePath, JVL_GITIGNORE_CONTENT);
    }
}

export async function writeJvlConfig(fs: HostFs, rootDir: string, config: JvlConfig): Promise<void> {
    await ensureJvlGitignore(fs, rootDir);
    await fs.writeTextFile(getJvlConfigPath(rootDir), formatJvlConfig(config));
}

/**
 * Rebuilds `<root>/.jvl/jvl-config.json` from the scanned repositories:
 * - untracked (`false`) entries are kept so hidden repositories stay hidden;
 * - discovered repositories default to tracked (`true`);
 * - stale tracked entries are dropped.
 * Does not create `.jvl` when there is nothing to record.
 */
export async function syncJvlConfig(
    fs: HostFs,
    rootDir: string,
    discoveredRelativePaths: readonly string[],
    logger?: LoggerChannel,
): Promise<void> {
    const configPath = getJvlConfigPath(rootDir);
    const hasConfig = await fs.exists(configPath);
    const existing = await readJvlConfig(fs, rootDir, logger);
    const existingMap = existing[JVL_TRACK_REPO_KEY];
    const next: Record<string, boolean> = {};
    for (const [key, tracked] of Object.entries(existingMap)) {
        if (!tracked) {
            next[normalizeRepoKey(key)] = false;
        }
    }
    for (const relativePath of discoveredRelativePaths) {
        const key = normalizeRepoKey(relativePath);
        if (key.length === 0 || key === '.') {
            continue;
        }
        next[key] = existingMap[key] !== false;
    }
    if (!hasConfig && Object.keys(next).length === 0) {
        return;
    }
    const nextContent = formatJvlConfig({ [JVL_TRACK_REPO_KEY]: next });
    const currentContent = hasConfig ? await fs.readTextFile(configPath).catch(() => undefined) : undefined;
    if (currentContent === nextContent) {
        await ensureJvlGitignore(fs, rootDir);
        return;
    }
    await writeJvlConfig(fs, rootDir, { [JVL_TRACK_REPO_KEY]: next });
}
