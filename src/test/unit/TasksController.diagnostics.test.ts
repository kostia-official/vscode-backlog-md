import { describe, it, expect, vi, afterEach } from 'vitest';
import type { BacklogParser } from '../../core/BacklogParser';
import { TasksController, type TasksHost } from '../../providers/TasksController';
import type { ExtensionMessage } from '../../core/types';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

function controller(ready = true, parser?: BacklogParser) {
  const posted: ExtensionMessage[] = [];
  const host: TasksHost = {
    kind: 'editor',
    postMessage: (m) => void posted.push(m),
    isReady: () => ready,
  };
  return { posted, controller: new TasksController(host, parser) };
}

describe('TasksController diagnostics', () => {
  afterEach(() => initLog(undefined));

  it('webviewError writes an error line', async () => {
    const log = fakeLog();
    const t = controller();
    await t.controller.handleMessage({
      type: 'webviewError',
      message: 'boom',
      stack: 'Error: boom\n    at handler',
      source: 'message-handler',
      messageType: 'tasksUpdated',
    });
    const [line] = log.find('webview-error', 'error');
    expect(log.fields(line.line)).toEqual({
      host: 'editor',
      source: 'message-handler',
      messageType: 'tasksUpdated',
      message: 'boom',
      stack: 'Error: boom\n    at handler',
    });
  });

  it('A re-read in dashboard mode', async () => {
    const read = vi.fn(async () => []);
    const parser = new Proxy({}, { get: () => read }) as unknown as BacklogParser;
    const t = controller(true, parser);
    t.controller.setViewMode('dashboard');
    await vi.waitFor(() => expect(t.posted.some((m) => m.type === 'statsUpdated')).toBe(true));
    read.mockClear();
    t.posted.length = 0;
    await t.controller.reread('timer');
    expect(read).not.toHaveBeenCalled();
    expect(t.posted).toEqual([]);
  });
});
