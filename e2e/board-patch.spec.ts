/**
 * A `tasksPatched` from a file change updates only its cards: every other card keeps its
 * DOM node, so nothing re-renders, scrolls or interrupts a drag.
 */
import { test, expect } from '@playwright/test';
import { installVsCodeMock, postMessageToWebview } from './fixtures/vscode-mock';
import { STATUSES, type SlimTask } from './fixtures/bigBoard';

const card = (id: string, extra: Partial<SlimTask> = {}): SlimTask => ({
  id,
  title: `Task ${id}`,
  status: 'Backlog',
  labels: [],
  assignee: [],
  dependencies: [],
  filePath: `/b/${id}.md`,
  ordinal: id.charCodeAt(0),
  ...extra,
});

test('One file changes: the card updates and the other cards keep their DOM nodes', async ({
  page,
}) => {
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  await postMessageToWebview(page, { type: 'statusesUpdated', statuses: STATUSES });
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks: [card('A'), card('B')] });
  const other = page.locator('[data-testid="task-B"]');
  await expect(other).toBeVisible();
  await other.evaluate((el) => el.setAttribute('data-marker', 'kept'));

  await postMessageToWebview(page, {
    type: 'tasksPatched',
    upserts: [card('A', { title: 'Renamed A' })],
    removedKeys: [],
  });

  await expect(page.locator('[data-testid="task-A"]')).toContainText('Renamed A');
  await expect(other).toHaveAttribute('data-marker', 'kept');
});
