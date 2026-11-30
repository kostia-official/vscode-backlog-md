/**
 * Board diagnostics in the webview: errors are posted to the extension as `webviewError`,
 * a load error shows a toast, and `requestBoardDump` is answered with the board it holds.
 */
import { test, expect, type Page } from '@playwright/test';
import { installVsCodeMock, postMessageToWebview, getPostedMessages } from './fixtures/vscode-mock';

const card = (id: string, status: string) => ({
  id,
  title: id,
  status,
  labels: [],
  assignee: [],
  dependencies: [],
  acceptanceCriteria: [],
  definitionOfDone: [],
  filePath: `/test/tasks/${id}.md`,
});

async function open(page: Page) {
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  await postMessageToWebview(page, { type: 'statusesUpdated', statuses: ['To Do', 'Done'] });
}

const posted = async (page: Page, type: string) =>
  (await getPostedMessages(page)).filter((m) => m.type === type);

test('An exception in the board webview', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('boom in the board');
    });
  });
  await expect.poll(() => posted(page, 'webviewError')).toHaveLength(1);
  const [error] = await posted(page, 'webviewError');
  expect(error).toMatchObject({ message: 'boom in the board', source: 'error' });
  expect(error.stack).toContain('boom in the board');
});

test('An unhandled rejection in the board webview', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    void Promise.reject(new Error('rejected in the board'));
  });
  await expect.poll(() => posted(page, 'webviewError')).toHaveLength(1);
  const [error] = await posted(page, 'webviewError');
  expect(error).toMatchObject({ message: 'rejected in the board', source: 'unhandledrejection' });
  expect(typeof error.stack).toBe('string');
});

test('A message handler that throws', async ({ page }) => {
  await open(page);
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks: null });
  await expect.poll(() => posted(page, 'webviewError')).toHaveLength(1);
  const [error] = await posted(page, 'webviewError');
  expect(error).toMatchObject({ source: 'message-handler', messageType: 'tasksUpdated' });
  expect(typeof error.message).toBe('string');
  expect(typeof error.stack).toBe('string');
});

test('A load that throws', async ({ page }) => {
  await open(page);
  await postMessageToWebview(page, {
    type: 'error',
    message: 'Failed to load tasks',
    detail: 'config.yml: bad indentation',
  });
  await expect(page.getByRole('alert')).toContainText(
    'Failed to load tasks: config.yml: bad indentation'
  );
});

test('requestBoardDump is answered with columns and cards', async ({ page }) => {
  await open(page);
  await postMessageToWebview(page, {
    type: 'tasksUpdated',
    tasks: [card('TASK-1', 'To Do'), card('TASK-2', 'Done'), card('TASK-3', 'Backlog')],
  });
  await expect(page.locator('[data-testid="task-TASK-1"]')).toBeVisible();
  await postMessageToWebview(page, { type: 'requestBoardDump' });
  await expect.poll(() => posted(page, 'boardDump')).toHaveLength(1);
  const [dump] = await posted(page, 'boardDump');
  expect(dump.columns).toEqual(['To Do', 'Done']);
  expect(dump.cards).toEqual({ 'To Do': ['TASK-1'], Done: ['TASK-2'], Backlog: ['TASK-3'] });
});
