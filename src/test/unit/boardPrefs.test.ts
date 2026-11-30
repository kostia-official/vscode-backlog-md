import { describe, it, expect } from 'vitest';
import type * as vscode from 'vscode';
import { BoardPrefs } from '../../providers/boardPrefs';

/** One window: its own workspace state, and the global state all windows share. */
function window(global: Map<string, unknown>) {
  const memento = (store: Map<string, unknown>) => ({
    get: <T>(key: string, fallback?: T) => (store.has(key) ? (store.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => void store.set(key, value),
    keys: () => [...store.keys()],
  });
  return {
    globalState: memento(global),
    workspaceState: memento(new Map()),
  } as unknown as vscode.ExtensionContext;
}

describe('BoardPrefs view mode', () => {
  it('Two windows with different modes', () => {
    const global = new Map<string, unknown>();
    const a = window(global);
    const b = window(global);
    new BoardPrefs(b).saveViewMode('kanban');
    new BoardPrefs(a).saveViewMode('drafts');
    expect(new BoardPrefs(b).load()).toBe('kanban');
    expect(new BoardPrefs(a).load()).toBe('drafts');
  });

  it('An old global drafts flag', () => {
    const global = new Map<string, unknown>([['backlog.showingDrafts', true]]);
    const w = window(global);
    expect(new BoardPrefs(w).load()).toBe('kanban');
    expect(BoardPrefs.savedViewMode(w)).toBe('kanban');
    new BoardPrefs(w).saveViewMode('list');
    expect(global.get('backlog.showingDrafts')).toBe(true);
  });
});
