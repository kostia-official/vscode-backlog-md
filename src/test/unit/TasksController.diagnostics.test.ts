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

  it('dump request times out', async () => {
    const t = controller();
    const dump = await t.controller.dump(20);
    expect(t.posted.map((m) => m.type)).toEqual(['requestBoardDump']);
    expect(dump).toEqual({
      kind: 'editor',
      mode: 'kanban',
      crossBranch: false,
      lastLoad: undefined,
      extension: {},
    });
  });

  it('dump carries the webview reply', async () => {
    const t = controller();
    const pending = t.controller.dump();
    const reply = { columns: ['To Do'], cards: { 'To Do': ['T-1'] } };
    await t.controller.handleMessage({ type: 'boardDump', ...reply });
    expect((await pending).webview).toEqual(reply);
  });

  it('dump of a host with no webview asks nothing', async () => {
    const t = controller(false);
    const dump = await t.controller.dump();
    expect(t.posted).toEqual([]);
    expect(dump.webview).toBeUndefined();
  });

  it('two dumps at once both get the webview reply', async () => {
    const t = controller();
    const first = t.controller.dump();
    const second = t.controller.dump();
    const reply = { columns: ['To Do'], cards: {} };
    await t.controller.handleMessage({ type: 'boardDump', ...reply });
    expect((await first).webview).toEqual(reply);
    expect((await second).webview).toEqual(reply);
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
