import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { perfEnabled, perfLog } from '../../core/perfLog';

describe('perfLog', () => {
  const file = path.join(os.tmpdir(), `perf-log-${process.pid}-${Date.now()}.jsonl`);

  afterEach(() => {
    delete process.env.BACKLOG_PERF_LOG;
    fs.rmSync(file, { force: true });
  });

  it('Log on: appends one JSON line with the given fields', () => {
    process.env.BACKLOG_PERF_LOG = file;
    expect(perfEnabled()).toBe(true);
    perfLog('load', { kind: 'full', ms: 12, bytes: 300, cards: 4 });
    perfLog('render', { ms: 5, cards: 4 });
    const lines = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ event: 'load', kind: 'full', ms: 12, bytes: 300, cards: 4 });
    expect(lines[1]).toMatchObject({ event: 'render', ms: 5, cards: 4 });
  });

  it('Log off: writes no file', () => {
    expect(perfEnabled()).toBe(false);
    perfLog('load', { ms: 1 });
    expect(fs.existsSync(file)).toBe(false);
  });
});
