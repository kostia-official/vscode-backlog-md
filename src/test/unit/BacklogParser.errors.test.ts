import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BacklogParser } from '../../core/BacklogParser';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

const dirs: string[] = [];

function board(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd996-parser-'));
  dirs.push(root);
  const backlog = path.join(root, 'backlog');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(backlog, name)), { recursive: true });
    fs.writeFileSync(path.join(backlog, name), content);
  }
  return backlog;
}

const good = `---
id: TASK-1
title: Good
status: To Do
---

## Description

ok
`;

describe('BacklogParser errors in the log', () => {
  afterEach(() => {
    initLog(undefined);
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('A task file that does not parse', async () => {
    const log = fakeLog();
    const backlog = board({
      'config.yml': 'statuses: [To Do, Done]\n',
      'tasks/task-1 - Good.md': good,
      'tasks/task-2 - Bad.md': '---\nid: TASK-2\ntitle: [unclosed\nstatus: To Do\n---\n',
    });
    const tasks = await new BacklogParser(backlog).getTasks();
    expect(tasks.map((t) => t.id)).toContain('TASK-1');
    const errors = log.lines.filter((l) => l.level === 'error').map((l) => log.fields(l.line));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe(path.join(backlog, 'tasks', 'task-2 - Bad.md'));
    expect(typeof errors[0].stack).toBe('string');
  });

  it('A config file that does not read', async () => {
    const log = fakeLog();
    const backlog = board({ 'config.yml': 'statuses: [To Do, Done\n' });
    expect(await new BacklogParser(backlog).getConfig()).toEqual({});
    const errors = log.find('error config', 'error').map((l) => log.fields(l.line));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe(path.join(backlog, 'config.yml'));
    expect(typeof errors[0].stack).toBe('string');
  });

  it('An empty config file', async () => {
    const log = fakeLog();
    const backlog = board({ 'config.yml': '' });
    const parser = new BacklogParser(backlog);
    expect(await parser.getConfig()).toEqual({});
    await parser.getConfig();
    const warnings = log.find('config empty', 'warn').map((l) => log.fields(l.line));
    expect(warnings).toEqual([{ path: path.join(backlog, 'config.yml') }]);
  });
});
