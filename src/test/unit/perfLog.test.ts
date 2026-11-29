import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { perfEnabled, perfLog } from '../../core/perfLog';

describe('perfLog', () => {
  const file = path.join(os.tmpdir(), `perf-log-${process.pid}-${Date.now()}.jsonl`);

  const saved = process.env.BACKLOG_PERF_LOG;

  afterEach(() => {
    if (saved === undefined) delete process.env.BACKLOG_PERF_LOG;
    else process.env.BACKLOG_PERF_LOG = saved;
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
    delete process.env.BACKLOG_PERF_LOG;
    expect(perfEnabled()).toBe(false);
    perfLog('load', { ms: 1 });
    expect(fs.existsSync(file)).toBe(false);
  });

  it('An unwritable path does not throw', () => {
    process.env.BACKLOG_PERF_LOG = path.join(file, 'missing-dir', 'perf.jsonl');
    expect(() => perfLog('load', { ms: 1 })).not.toThrow();
  });
});
