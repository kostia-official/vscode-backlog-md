/**
 * Board diagnostics in the webview: errors are posted to the extension as `webviewError`,
 * and a load error shows a toast.
 */
import { test, expect, type Page } from '@playwright/test';
import { installVsCodeMock, postMessageToWebview, getPostedMessages } from './fixtures/vscode-mock';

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
