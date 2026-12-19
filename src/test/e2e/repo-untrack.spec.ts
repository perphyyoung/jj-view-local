/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect } from '@playwright/test';
import { TestRepo } from '../test-repo';
import { makeTestTmpDir } from '../test-tmp-root';
import { getWebviewFrame, test } from './e2e-helpers';

test.describe('Repository untrack E2E', () => {
    test('Untracks a sub-repository from the Repositories view and remembers it', async ({ vscode }) => {
        const parent = makeTestTmpDir('jj-view-untrack-');
        const alpha = new TestRepo(path.join(parent, 'alpha'));
        const beta = new TestRepo(path.join(parent, 'beta'));

        alpha.init();
        alpha.writeFile('a.txt', 'a\n');
        alpha.describe('alpha base');
        beta.init();
        beta.writeFile('b.txt', 'b\n');
        beta.describe('beta base');

        const { page } = await vscode.openWorkspace(
            { path: parent, waitForRepository: false },
            { 'jj-view.detectSubRepositories': true },
        );
        await vscode.executeCommand('jj-view.reposView.focus');
        const reposFrame = await getWebviewFrame(page, 'jj-repos-root', 5000);

        const alphaRow = reposFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'alpha' }).first();
        const betaRow = reposFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'beta' }).first();
        await expect(alphaRow).toBeVisible({ timeout: 5000 });
        await expect(betaRow).toBeVisible({ timeout: 5000 });

        await alphaRow.click({ button: 'right' });
        const untrack = reposFrame.locator('button.menu-item', { hasText: 'Untrack Repository' });
        await expect(untrack).toBeVisible({ timeout: 5000 });
        await untrack.click();

        await expect(betaRow).toBeVisible({ timeout: 5000 });
        await expect(reposFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'alpha' })).toHaveCount(0, {
            timeout: 5000,
        });

        const jvlDir = path.join(parent, '.jvl');
        expect(fs.readFileSync(path.join(jvlDir, '.gitignore'), 'utf8')).toBe('*\n');
        expect(JSON.parse(fs.readFileSync(path.join(jvlDir, 'jvl-config.json'), 'utf8'))).toEqual({
            'track-repo': { alpha: false, beta: true },
        });

        // Refresh rescans with the config: the untracked repository stays hidden.
        await vscode.executeCommand('jj-view.refreshAll');
        const refreshedFrame = await getWebviewFrame(page, 'jj-repos-root', 5000);
        await expect(refreshedFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'beta' }).first()).toBeVisible({
            timeout: 5000,
        });
        await expect(refreshedFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'alpha' })).toHaveCount(0, {
            timeout: 5000,
        });

        // Editing the config back to true and refreshing restores the repository.
        fs.writeFileSync(
            path.join(jvlDir, 'jvl-config.json'),
            `${JSON.stringify({ 'track-repo': { alpha: true, beta: true } }, null, 2)}\n`,
        );
        await vscode.executeCommand('jj-view.refreshAll');
        const restoredFrame = await getWebviewFrame(page, 'jj-repos-root', 5000);
        await expect(restoredFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'alpha' }).first()).toBeVisible({
            timeout: 5000,
        });
        await expect(restoredFrame.locator('[data-testid="jj-repo-row"]', { hasText: 'beta' }).first()).toBeVisible({
            timeout: 5000,
        });
    });
});
