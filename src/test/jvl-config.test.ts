/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeHostSystem } from '../core/host/node-host-system';
import {
    getJvlConfigPath,
    getJvlGitignorePath,
    getRelativeRepoPath,
    JVL_TRACK_REPO_KEY,
    readJvlConfig,
    readJvlConfigStrict,
    syncJvlConfig,
    updateJvlConfig,
    writeJvlConfig,
} from '../core/jvl-config';
import './vitest-utils';

const hostFs = new NodeHostSystem().fs;

describe('getRelativeRepoPath', () => {
    it('returns a POSIX relative path for a repo under the workspace root', () => {
        expect(getRelativeRepoPath('/repo', '/repo/dnote')).toBe('dnote');
        expect(getRelativeRepoPath('/repo', '/repo/sub/cdown')).toBe('sub/cdown');
    });

    it('returns undefined for the root itself or a path outside it', () => {
        expect(getRelativeRepoPath('/repo', '/repo')).toBeUndefined();
        expect(getRelativeRepoPath('/repo', '/other/dnote')).toBeUndefined();
    });
});

describe('jvl config files', () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(process.cwd(), 'tmp', 'jvl-config-'));
    });

    afterEach(async () => {
        await fs.promises.rm(root, { recursive: true, force: true }).catch(() => {});
    });

    it('writes .gitignore with "*" and one repository per line', async () => {
        await writeJvlConfig(hostFs, root, {
            [JVL_TRACK_REPO_KEY]: { beta: true, alpha: false },
        });

        expect(fs.readFileSync(getJvlGitignorePath(root), 'utf8')).toBe('*\n');
        expect(fs.readFileSync(getJvlConfigPath(root), 'utf8')).toBe(
            ['{', '  "track-repo": {', '    "alpha": false,', '    "beta": true', '  }', '}', ''].join('\n'),
        );
    });

    it('sync keeps existing tracked entries, untracked entries, and adds discovered repos', async () => {
        await writeJvlConfig(hostFs, root, {
            [JVL_TRACK_REPO_KEY]: { alpha: false, stale: true },
        });

        await syncJvlConfig(hostFs, root, ['beta']);

        await expect(readJvlConfig(hostFs, root)).resolves.toEqual({
            [JVL_TRACK_REPO_KEY]: { alpha: false, beta: true, stale: true },
        });
    });

    it('sync does not delete tracked entries when a scan is empty or partial', async () => {
        await writeJvlConfig(hostFs, root, {
            [JVL_TRACK_REPO_KEY]: { alpha: true, beta: true, gamma: false },
        });

        await syncJvlConfig(hostFs, root, ['delta']);
        await syncJvlConfig(hostFs, root, []);

        await expect(readJvlConfig(hostFs, root)).resolves.toEqual({
            [JVL_TRACK_REPO_KEY]: { alpha: true, beta: true, delta: true, gamma: false },
        });
    });

    it('sync does not create .jvl when nothing is recorded', async () => {
        await syncJvlConfig(hostFs, root, []);
        expect(fs.existsSync(getJvlConfigPath(root))).toBe(false);
        expect(fs.existsSync(getJvlGitignorePath(root))).toBe(false);
    });

    it('treats malformed JSON as an empty config', async () => {
        fs.mkdirSync(path.join(root, '.jvl'), { recursive: true });
        fs.writeFileSync(getJvlConfigPath(root), '{ not json');
        await expect(readJvlConfig(hostFs, root)).resolves.toEqual({ [JVL_TRACK_REPO_KEY]: {} });
        await expect(readJvlConfigStrict(hostFs, root)).resolves.toMatchObject({ status: 'corrupt' });
    });

    it('sync skips writing when the existing config is corrupt', async () => {
        fs.mkdirSync(path.join(root, '.jvl'), { recursive: true });
        const configPath = getJvlConfigPath(root);
        fs.writeFileSync(configPath, '{ not json');

        await syncJvlConfig(hostFs, root, ['beta']);

        expect(fs.readFileSync(configPath, 'utf8')).toBe('{ not json');
    });

    it('updateJvlConfig preserves false entries across concurrent sync', async () => {
        await writeJvlConfig(hostFs, root, {
            [JVL_TRACK_REPO_KEY]: { alpha: true, beta: true },
        });

        const [updated] = await Promise.all([
            updateJvlConfig(hostFs, root, (config) => {
                config[JVL_TRACK_REPO_KEY].alpha = false;
            }),
            syncJvlConfig(hostFs, root, ['gamma']),
        ]);

        expect(updated).toBe(true);
        await expect(readJvlConfig(hostFs, root)).resolves.toEqual({
            [JVL_TRACK_REPO_KEY]: { alpha: false, beta: true, gamma: true },
        });
        expect(fs.readdirSync(path.join(root, '.jvl')).sort()).toEqual(['.gitignore', 'jvl-config.json']);
    });

    it('updateJvlConfig refuses to overwrite a corrupt config', async () => {
        fs.mkdirSync(path.join(root, '.jvl'), { recursive: true });
        const configPath = getJvlConfigPath(root);
        fs.writeFileSync(configPath, '{ not json');

        const updated = await updateJvlConfig(hostFs, root, (config) => {
            config[JVL_TRACK_REPO_KEY].alpha = false;
        });

        expect(updated).toBe(false);
        expect(fs.readFileSync(configPath, 'utf8')).toBe('{ not json');
    });
});
