/** Card ids by status. */
export type Columns = Record<string, string[]>;

/** One open board host: what its feed last posted, and what its webview holds if it replied. */
export interface HostDump {
  kind: 'sidebar' | 'editor';
  mode: string;
  crossBranch: boolean;
  lastLoad?: number;
  extension: Columns;
  webview?: { columns: string[]; cards: Columns };
}

/** A host with the tasks of its mode as the live parser caches them and as a fresh read finds them. */
export interface HostSides extends HostDump {
  parser: Columns;
  disk: Columns;
}

const BOARD_MODES = ['kanban', 'list', 'drafts', 'archived'];

export interface BoardDumpInput {
  root: string;
  configPath?: string;
  statuses: string[];
  patterns: Array<{ base: string; glob: string }>;
  lastWatch?: number;
  hosts: HostSides[];
  unparsedFiles: string[];
}

const time = (ms?: number) => (ms === undefined ? 'never' : new Date(ms).toISOString());

export function byStatus(tasks: Array<{ id: string; status: string }>): Columns {
  const columns: Columns = {};
  for (const t of tasks) (columns[t.status] ??= []).push(t.id);
  return columns;
}

/**
 * The `dump` lines: the board, its watch, and per host and column the card counts of each side
 * (extension, webview, parser, disk), the ids a column has on some sides only, and the webview
 * cards whose status has no webview column ("not shown").
 */
export function formatBoardDump(input: BoardDumpInput): string[] {
  const lines = [
    `dump root ${input.root}`,
    `dump config ${input.configPath ?? 'none'}`,
    `dump statuses ${input.statuses.join(', ')}`,
    ...input.patterns.map((p) => `dump watch ${p.base} ${p.glob}`),
    `dump last watcher batch ${time(input.lastWatch)}`,
  ];
  if (input.hosts.length === 0) lines.push('dump no open board host');
  for (const host of input.hosts) lines.push(...hostLines(host, input.statuses));
  lines.push(
    input.unparsedFiles.length
      ? `dump files with no task: ${input.unparsedFiles.join(', ')}`
      : 'dump files with no task: none'
  );
  return lines;
}

/** Why the ids of this host are not compared across sides, if they are not. */
function noCompare(host: HostDump): string | undefined {
  if (!BOARD_MODES.includes(host.mode))
    return `the view shows ${host.mode}, so the extension side is the last board load`;
  if (host.crossBranch) return 'cross-branch cards from other branches are on no local side';
}

function hostLines(host: HostSides, statuses: string[]): string[] {
  const { parser, disk } = host;
  const sides: Array<[string, Columns | undefined]> = [
    ['extension', host.extension],
    ['webview', host.webview?.cards],
    ['parser', parser],
    ['disk', disk],
  ];
  const all = new Set([...statuses, ...sides.flatMap(([, c]) => Object.keys(c ?? {}))]);
  const answered = sides.filter(([, c]) => c) as Array<[string, Columns]>;
  const lines = [`dump host ${host.kind} mode ${host.mode} last load ${time(host.lastLoad)}`];
  const drift: string[] = [];
  for (const status of all) {
    const counts = sides.map(([name, c]) => `${name}=${c ? (c[status]?.length ?? 0) : 'no reply'}`);
    lines.push(`dump   ${status}: ${counts.join(' ')}`);
    const ids = new Set(answered.flatMap(([, c]) => c[status] ?? []));
    for (const id of ids) {
      const on = answered.filter(([, c]) => c[status]?.includes(id)).map(([name]) => name);
      if (on.length < answered.length) drift.push(`${id} in ${status} on ${on.join(', ')}`);
    }
  }
  const skip = noCompare(host);
  lines.push(
    skip
      ? `dump   on some sides only: not compared, ${skip}`
      : `dump   on some sides only: ${drift.length ? drift.join('; ') : 'none'}`
  );
  if (host.webview) {
    const shown = new Set(host.webview.columns);
    const hidden = Object.entries(host.webview.cards).filter(([status]) => !shown.has(status));
    for (const [status, ids] of hidden)
      lines.push(`dump   not shown (no webview column ${status}): ${ids.join(', ')}`);
  }
  return lines;
}
