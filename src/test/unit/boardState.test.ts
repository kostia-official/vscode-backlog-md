import { describe, it, expect } from 'vitest';
import type { BoardTask } from '../../core/types';
import { compareDoneNewestFirst } from '../../core/ordinalUtils';
import {
  applyFull,
  applyPatch,
  clearPending,
  confirmPending,
  initialBoard,
  matchesSearch,
  setDoneStatus,
  setPending,
  showMoreDone,
  visibleTasks,
  type BoardState,
} from '../../webview/lib/boardState';

const card = (id: string, status: string, extra: Partial<BoardTask> = {}): BoardTask => ({
  id,
  title: id,
  status,
  labels: [],
  assignee: [],
  dependencies: [],
  filePath: `/b/${id}.md`,
  ...extra,
});

const board = (tasks: BoardTask[]): BoardState =>
  applyFull(setDoneStatus(initialBoard(), ['Backlog', 'In Progress', 'Done']), tasks);
const shown = (s: BoardState, id: string) => visibleTasks(s).find((t) => t.id === id)!;

describe('boardState', () => {
  it('a patch keeps the identity of unchanged objects', () => {
    const a = card('A', 'Backlog');
    const s = applyPatch(
      board([a, card('B', 'Backlog')]),
      [card('B', 'Backlog', { title: 'new' })],
      []
    );
    expect(shown(s, 'A')).toBe(a);
    expect(shown(s, 'B').title).toBe('new');
    expect(applyPatch(s, [], ['/b/B.md']).byKey.has('/b/B.md')).toBe(false);
  });

  it('Stale reload does not undo a drop', () => {
    const old = [card('A', 'Backlog', { ordinal: 1000 }), card('B', 'Backlog', { ordinal: 2000 })];
    let s = setPending(board(old), [{ taskId: 'B', ordinal: 500 }]);
    expect(shown(s, 'B').ordinal).toBe(500);
    s = applyFull(s, old);
    expect(shown(s, 'B').ordinal).toBe(500);
    expect(s.pending.has('B')).toBe(true);
  });

  it('only a matching server card drops a pending entry', () => {
    let s = setPending(board([card('A', 'Backlog', { ordinal: 1000 })]), [
      { taskId: 'A', ordinal: 10 },
    ]);
    s = applyPatch(s, [card('A', 'Backlog', { ordinal: 10, title: 'x' })], []);
    expect(s.pending.size).toBe(0);
    expect(shown(s, 'A').ordinal).toBe(10);
  });

  it('clearPending restores the server position', () => {
    let s = setPending(board([card('A', 'Backlog', { ordinal: 1000 })]), [
      { taskId: 'A', status: 'In Progress', ordinal: 5 },
    ]);
    expect(shown(s, 'A').status).toBe('In Progress');
    s = clearPending(s, ['A']);
    expect(shown(s, 'A')).toMatchObject({ status: 'Backlog', ordinal: 1000 });
  });

  it('a pending move into Done sorts the card first in Done', () => {
    const done = [1, 2, 3].map((n) => card(`D${n}`, 'Done', { doneAt: `2026-10-0${n} 10:00` }));
    const s = setPending(board([...done, card('A', 'In Progress')]), [
      { taskId: 'A', status: 'Done' },
    ]);
    const column = visibleTasks(s)
      .filter((t) => t.status === 'Done')
      .sort(compareDoneNewestFirst);
    expect(column[0].id).toBe('A');
  });

  it('two cards with one id from different branches both show; the drop moves the local one', () => {
    const local = card('A', 'Backlog');
    const branch = card('A', 'Done', { filePath: '/branch/A.md', source: 'local-branch' });
    const s = setPending(board([local, branch]), [{ taskId: 'A', status: 'In Progress' }]);
    expect(visibleTasks(s).map((t) => t.status)).toEqual(['In Progress', 'Done']);
  });

  it('after the host confirms a drop, the next server data wins even when it differs', () => {
    let s = setPending(board([card('A', 'Backlog')]), [{ taskId: 'A', status: 'In Progress' }]);
    s = applyPatch(s, [card('A', 'Backlog', { title: 'x' })], []);
    expect(shown(s, 'A').status).toBe('In Progress');
    s = confirmPending(s, 'A', { status: 'In Progress' });
    s = applyPatch(s, [card('A', 'Done')], []);
    expect(shown(s, 'A').status).toBe('Done');
    expect(s.pending.size).toBe(0);
  });

  it('the success of an earlier write of a card does not confirm its later drop', () => {
    let s = board([card('A', 'Backlog', { ordinal: 1 }), card('B', 'Backlog', { ordinal: 2 })]);
    s = setPending(s, [{ taskId: 'A', ordinal: 3 }]);
    s = setPending(s, [{ taskId: 'A', ordinal: 0 }]);
    s = confirmPending(s, 'A', { ordinal: 3 });
    s = applyPatch(s, [card('A', 'Backlog', { ordinal: 3 })], []);
    expect(shown(s, 'A').ordinal).toBe(0);
    s = confirmPending(s, 'A', { ordinal: 0 });
    expect(s.pending.get('A')?.confirmed).toBe(true);
  });

  it('a failure for one card of a drop undoes every card of that drop', () => {
    let s = board([card('A', 'Backlog', { ordinal: 1 }), card('B', 'In Progress', { ordinal: 1 })]);
    s = setPending(s, [
      { taskId: 'A', status: 'In Progress', ordinal: 2 },
      { taskId: 'B', ordinal: 3 },
    ]);
    s = clearPending(s, ['A']);
    expect(s.pending.size).toBe(0);
  });

  it('a subtask turning Done does not grow the shown count', () => {
    let s = board([card('S', 'Backlog', { parentTaskId: 'P' })]);
    s = applyPatch(s, [card('S', 'Done', { parentTaskId: 'P' })], []);
    expect(s.doneShown).toBe(50);
  });

  it('showMoreDone adds 50', () => {
    expect(showMoreDone(board([])).doneShown).toBe(100);
  });

  it('A newly Done task does not hide shown cards', () => {
    let s = board([card('A', 'Backlog'), card('B', 'Backlog'), card('D', 'Done')]);
    expect(s.doneShown).toBe(50);
    s = setPending(s, [{ taskId: 'A', status: 'Done' }]);
    expect(s.doneShown).toBe(51);
    s = applyPatch(s, [card('A', 'Done')], []);
    expect(s.doneShown).toBe(51);
    s = applyPatch(s, [card('B', 'Done')], []);
    expect(s.doneShown).toBe(52);
    s = applyFull(s, visibleTasks(s));
    expect(s.doneShown).toBe(52);
  });
});

describe('matchesSearch', () => {
  const t = { id: 'D-123', title: 'Board Extension search' };
  it('matches any part of the title, case ignored', () => {
    expect(matchesSearch(t, 'extension')).toBe(true);
    expect(matchesSearch(t, '  BOARD ext ')).toBe(true);
  });
  it('matches the number with or without its prefix', () => {
    expect(matchesSearch(t, 'd-123')).toBe(true);
    expect(matchesSearch(t, '123')).toBe(true);
  });
  it('an empty query matches all, other text matches nothing', () => {
    expect(matchesSearch(t, '  ')).toBe(true);
    expect(matchesSearch(t, 'D-124')).toBe(false);
  });
});
