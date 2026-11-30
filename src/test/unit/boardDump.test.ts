import { describe, it, expect } from 'vitest';
import {
  byStatus,
  formatBoardDump,
  type BoardDumpInput,
  type HostDump,
} from '../../core/boardDump';

const STATUSES = ['Backlog', 'In Progress', 'Done'];
const t = (id: string, status: string) => ({ id, status });

function input(host: HostDump, disk: Array<{ id: string; status: string }>, extra = {}) {
  return {
    root: '/w/backlog',
    configPath: '/w/backlog/config.yml',
    statuses: STATUSES,
    patterns: [{ base: '/w/backlog', glob: '**/*.md' }],
    lastWatch: 0,
    hosts: [{ ...host, parser: byStatus(disk), disk: byStatus(disk) }],
    unparsedFiles: [],
    ...extra,
  } satisfies BoardDumpInput;
}

const host = (extension: HostDump['extension'], webview?: HostDump['webview']): HostDump => ({
  kind: 'sidebar',
  mode: 'kanban',
  crossBranch: false,
  lastLoad: 0,
  extension,
  webview,
});

const line = (lines: string[], start: string) => lines.find((l) => l.startsWith(start));

describe('formatBoardDump', () => {
  it('A stale column', () => {
    const shown = { Backlog: ['T-1'], 'In Progress': ['T-2'] };
    const lines = formatBoardDump(
      input(host(shown, { columns: STATUSES, cards: shown }), [
        t('T-1', 'Backlog'),
        t('T-2', 'Backlog'),
      ])
    );
    expect(line(lines, 'dump   In Progress:')).toBe(
      'dump   In Progress: extension=1 webview=1 parser=0 disk=0'
    );
    expect(line(lines, 'dump   Backlog:')).toBe(
      'dump   Backlog: extension=1 webview=1 parser=2 disk=2'
    );
    const drift = line(lines, 'dump   on some sides only:')!;
    expect(drift).toContain('T-2 in In Progress on extension, webview');
    expect(drift).toContain('T-2 in Backlog on parser, disk');
  });

  it('A board in sync', () => {
    const shown = { Backlog: ['T-1'], Done: ['T-2'] };
    const lines = formatBoardDump(
      input(host(shown, { columns: STATUSES, cards: shown }), [
        t('T-1', 'Backlog'),
        t('T-2', 'Done'),
      ])
    );
    expect(line(lines, 'dump   Backlog:')).toBe(
      'dump   Backlog: extension=1 webview=1 parser=1 disk=1'
    );
    expect(line(lines, 'dump   In Progress:')).toBe(
      'dump   In Progress: extension=0 webview=0 parser=0 disk=0'
    );
    expect(line(lines, 'dump   on some sides only:')).toBe('dump   on some sides only: none');
    expect(lines.some((l) => l.includes('not shown'))).toBe(false);
  });

  it('Cards with no column', () => {
    const cards = { Backlog: ['T-1', 'T-2'], Done: ['T-3'] };
    const lines = formatBoardDump(
      input(host(cards, { columns: ['To Do', 'In Progress', 'Done'], cards }), [
        t('T-1', 'Backlog'),
        t('T-2', 'Backlog'),
        t('T-3', 'Done'),
      ])
    );
    expect(lines).toContain('dump   not shown (no webview column Backlog): T-1, T-2');
    expect(lines.filter((l) => l.includes('not shown'))).toHaveLength(1);
  });

  it('A webview that does not answer', () => {
    const lines = formatBoardDump(input(host({ Backlog: ['T-1'] }), [t('T-1', 'Backlog')]));
    expect(line(lines, 'dump   Backlog:')).toBe(
      'dump   Backlog: extension=1 webview=no reply parser=1 disk=1'
    );
    expect(line(lines, 'dump   on some sides only:')).toBe('dump   on some sides only: none');
  });

  it('Task files that gave no task', () => {
    const lines = formatBoardDump(
      input(host({}), [], { unparsedFiles: ['t-7 - broken.md', 't-8 - empty.md'] })
    );
    expect(lines).toContain('dump files with no task: t-7 - broken.md, t-8 - empty.md');
  });

  it('writes the board, its watch and the times', () => {
    const lines = formatBoardDump(input(host({}), [], { lastWatch: undefined }));
    expect(lines.slice(0, 5)).toEqual([
      'dump root /w/backlog',
      'dump config /w/backlog/config.yml',
      'dump statuses Backlog, In Progress, Done',
      'dump watch /w/backlog **/*.md',
      'dump last watcher batch never',
    ]);
    expect(lines).toContain('dump host sidebar mode kanban last load 1970-01-01T00:00:00.000Z');
  });

  it('a parser cache older than the disk is its own side', () => {
    const shown = { 'In Progress': ['T-1'] };
    const lines = formatBoardDump({
      ...input(host(shown, { columns: STATUSES, cards: shown }), []),
      hosts: [
        {
          ...host(shown, { columns: STATUSES, cards: shown }),
          parser: shown,
          disk: { Backlog: ['T-1'] },
        },
      ],
    });
    expect(line(lines, 'dump   In Progress:')).toBe(
      'dump   In Progress: extension=1 webview=1 parser=1 disk=0'
    );
    expect(line(lines, 'dump   on some sides only:')).toContain(
      'T-1 in In Progress on extension, webview, parser'
    );
  });

  it('ids are not compared in a non-board view or cross-branch', () => {
    const docs = formatBoardDump(input({ ...host({ Backlog: ['T-9'] }), mode: 'docs' }, []));
    expect(line(docs, 'dump   on some sides only:')).toBe(
      'dump   on some sides only: not compared, the view shows docs, so the extension side is the last board load'
    );
    const remote = formatBoardDump(input({ ...host({ Backlog: ['T-9'] }), crossBranch: true }, []));
    expect(line(remote, 'dump   on some sides only:')).toContain('not compared, cross-branch');
  });
});
