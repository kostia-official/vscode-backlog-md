import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { createDebouncedHandler } from '../../core/debounce';
import { wireWatcher } from '../../core/wireWatcher';

describe('createDebouncedHandler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('five calls inside the delay give one call with the five items', () => {
    const handler = vi.fn();
    const debounced = createDebouncedHandler(handler, 300);
    ['a', 'b', 'c', 'd', 'e'].forEach(debounced);
    vi.advanceTimersByTime(300);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith(['a', 'b', 'c', 'd', 'e']);
  });

  it('a repeated item is passed once', () => {
    const handler = vi.fn();
    const debounced = createDebouncedHandler(handler, 300);
    ['a', 'b', 'a'].forEach(debounced);
    vi.advanceTimersByTime(300);
    expect(handler).toHaveBeenCalledWith(['a', 'b']);
  });

  it('the delay restarts on each call, and a later batch starts empty', () => {
    const handler = vi.fn();
    const debounced = createDebouncedHandler(handler, 300);
    debounced('a');
    vi.advanceTimersByTime(200);
    debounced('b');
    vi.advanceTimersByTime(200);
    expect(handler).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(handler).toHaveBeenCalledWith(['a', 'b']);
    debounced('c');
    vi.advanceTimersByTime(300);
    expect(handler).toHaveBeenLastCalledWith(['c']);
  });
});

describe('wireWatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('Many files change at once: one board refresh, one file event per file', () => {
    const emitter = new vscode.EventEmitter<vscode.Uri>();
    const targets = { refreshBoards: vi.fn(), refreshPreview: vi.fn(), fileChanged: vi.fn() };
    wireWatcher({ onDidChange: emitter.event }, targets);
    for (let i = 1; i <= 5; i++) {
      emitter.fire(vscode.Uri.file(`/b/tasks/t-${i}.md`));
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(300);
    expect(targets.refreshBoards).toHaveBeenCalledOnce();
    expect(targets.refreshPreview).toHaveBeenCalledOnce();
    expect(targets.fileChanged).toHaveBeenCalledTimes(5);
  });
});
