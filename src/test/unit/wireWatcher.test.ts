import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { wireWatcher } from '../../core/wireWatcher';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

describe('wireWatcher log', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    initLog(undefined);
  });

  it('A batch of two changes', () => {
    const log = fakeLog();
    const emitter = new vscode.EventEmitter<vscode.Uri>();
    const targets = { refreshBoards: vi.fn(), refreshPreview: vi.fn(), fileChanged: vi.fn() };
    const wiring = wireWatcher({ onDidChange: emitter.event }, targets);
    expect(wiring.lastBatchAt()).toBeUndefined();
    emitter.fire(vscode.Uri.file('/b/tasks/t-1.md'));
    emitter.fire(vscode.Uri.file('/b/tasks/t-2.md'));
    vi.advanceTimersByTime(300);
    const lines = log.find('watch batch', 'info');
    expect(lines).toHaveLength(1);
    expect(log.fields(lines[0].line)).toEqual({
      count: 2,
      paths: ['/b/tasks/t-1.md', '/b/tasks/t-2.md'],
    });
    expect(targets.refreshBoards).toHaveBeenCalledWith('watcher');
    expect(wiring.lastBatchAt()).toBeTypeOf('number');
  });

  it('names only the first 5 paths of a batch', () => {
    const log = fakeLog();
    const emitter = new vscode.EventEmitter<vscode.Uri>();
    const targets = { refreshBoards: vi.fn(), refreshPreview: vi.fn(), fileChanged: vi.fn() };
    wireWatcher({ onDidChange: emitter.event }, targets);
    for (let i = 1; i <= 7; i++) emitter.fire(vscode.Uri.file(`/b/tasks/t-${i}.md`));
    vi.advanceTimersByTime(300);
    const fields = log.fields(log.find('watch batch')[0].line);
    expect(fields.count).toBe(7);
    expect(fields.paths).toHaveLength(5);
  });
});
