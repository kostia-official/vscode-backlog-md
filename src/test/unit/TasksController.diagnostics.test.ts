import { describe, it, expect, afterEach } from 'vitest';
import { TasksController, type TasksHost } from '../../providers/TasksController';
import type { ExtensionMessage } from '../../core/types';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

function controller(ready = true) {
  const posted: ExtensionMessage[] = [];
  const host: TasksHost = {
    kind: 'editor',
    postMessage: (m) => void posted.push(m),
    isReady: () => ready,
  };
  return { posted, controller: new TasksController(host, undefined) };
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
});
