/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { JjRepositoryManager } from '../core/jj-repository-manager';
import { getJvlConfigPath, JVL_TRACK_REPO_KEY } from '../core/jvl-config';
import { Uri } from '../core/uri-utils';
import { FakeHostEnvironment } from './fake-host-environment';
import { TestRepo } from './test-repo';
import { createMockLogOutputChannel } from './test-utils';

/**
 * Auto-detection must stay one level deep: the workspace root plus its immediate children.
 * Nested working copies (test scratch dirs under `tmp/`, vendored repos) are the reason this
 * exists - registering them made scanning and every refresh dramatically slower.
 */
describe('JjRepositoryManager scan depth', () => {
    let workspaceRoot: string;
    let host: FakeHostEnvironment;
    let manager: JjRepositoryManager | undefined;
    const repos: TestRepo[] = [];
    let findFilesCalls = 0;

    beforeEach(() => {
        workspaceRoot = fs.mkdtempSync(path.join(process.cwd(), 'tmp', 'scan-probe-'));
        host = new FakeHostEnvironment();
        host.workspace.addFolder(Uri.file(workspaceRoot));
        host.workspace.findFiles = async () => {
            findFilesCalls += 1;
            return [];
        };
        repos.length = 0;
        findFilesCalls = 0;
    });

    afterEach(async () => {
        await manager?.dispose();
        manager = undefined;
        for (const repo of repos) {
            await repo.dispose();
        }
        await fs.promises.rm(workspaceRoot, { recursive: true, force: true }).catch(() => {});
    });

    function createRepo(relativePath: string): TestRepo {
        const repo = new TestRepo(path.join(workspaceRoot, relativePath));
        repo.init();
        repos.push(repo);
        return repo;
    }

    test('registers only the workspace root and its immediate subdirectories via direct readdir', async () => {
        createRepo('lvl1');
        createRepo(path.join('lvl1', 'lvl2'));
        createRepo(path.join('tmp', 'scratch-repo'));

        manager = new JjRepositoryManager(createMockLogOutputChannel(), host);
        await manager.scanForRepositories();

        const registered = manager.repositories.map((r) => path.resolve(r.rootUri.fsPath).toLowerCase());
        const root = path.resolve(workspaceRoot).toLowerCase();
        expect(findFilesCalls).toBe(0);
        expect(registered, `registered=${registered.join(' | ')}`).toContain(path.join(root, 'lvl1'));
        expect(registered).not.toContain(path.join(root, 'lvl1', 'lvl2'));
        expect(registered).not.toContain(path.join(root, 'tmp', 'scratch-repo'));
    });

    test('detectSubRepositories=false registers only the workspace root', async () => {
        host.config.set('detectSubRepositories', false);
        createRepo('lvl1');

        manager = new JjRepositoryManager(createMockLogOutputChannel(), host);
        await manager.scanForRepositories();

        const registered = manager.repositories.map((r) => path.resolve(r.rootUri.fsPath).toLowerCase());
        const root = path.resolve(workspaceRoot).toLowerCase();
        expect(registered).not.toContain(path.join(root, 'lvl1'));
    });

    test('legacy autoRepositoryDetection=subFolders still enables sub-repository detection', async () => {
        host.config.set('autoRepositoryDetection', 'subFolders');
        createRepo('lvl1');
        createRepo(path.join('lvl1', 'lvl2'));

        manager = new JjRepositoryManager(createMockLogOutputChannel(), host);
        await manager.scanForRepositories();

        const registered = manager.repositories.map((r) => path.resolve(r.rootUri.fsPath).toLowerCase());
        const root = path.resolve(workspaceRoot).toLowerCase();
        expect(registered, `registered=${registered.join(' | ')}`).toContain(path.join(root, 'lvl1'));
        expect(registered).not.toContain(path.join(root, 'lvl1', 'lvl2'));
    });

    test('scan merges discovered repos into existing config and keeps tracked entries', async () => {
        createRepo('lvl1');
        fs.mkdirSync(path.join(workspaceRoot, '.jvl'), { recursive: true });
        fs.writeFileSync(
            getJvlConfigPath(workspaceRoot),
            `${JSON.stringify({ [JVL_TRACK_REPO_KEY]: { keep: true, hidden: false } }, null, 2)}\n`,
        );

        manager = new JjRepositoryManager(createMockLogOutputChannel(), host);
        await manager.scanForRepositories();

        const config = JSON.parse(fs.readFileSync(getJvlConfigPath(workspaceRoot), 'utf8')) as {
            'track-repo': Record<string, boolean>;
        };
        expect(config[JVL_TRACK_REPO_KEY]).toEqual({ hidden: false, keep: true, lvl1: true });
    });
});
