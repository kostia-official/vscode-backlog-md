import { describe, it, expect, vi, afterEach } from 'vitest';
import type { BacklogConfig } from '../../core/types';
import { watchTaskHome } from '../../core/taskHomeWatch';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

function setup(initial: BacklogConfig) {
  let config = initial;
  const watcher = { addPattern: vi.fn() };
  const parser = { getConfig: vi.fn(async () => config), getProjectRoot: () => '/p' };
  return { watcher, parser, setConfig: (next: BacklogConfig) => (config = next) };
}

describe('watchTaskHome', () => {
  afterEach(() => initLog(undefined));

  it('Config empty at activation', async () => {
    const log = fakeLog();
    const t = setup({});
    const watch = watchTaskHome(t.watcher, t.parser, () => true);
    await watch.check();
    expect(t.watcher.addPattern).not.toHaveBeenCalled();
    expect(log.find('watch task_home not added', 'warn')).toHaveLength(1);

    t.setConfig({ task_home: 'tasks-management/{id}-{slug}' });
    await watch.check();
    expect(t.watcher.addPattern).toHaveBeenCalledWith('/p', 'tasks-management/*-*');
    expect(log.find('watch task_home added', 'info')).toHaveLength(1);

    await watch.check();
    expect(t.watcher.addPattern).toHaveBeenCalledTimes(1);
    expect(log.find('watch task_home not added')).toHaveLength(1);
  });

  it('adds the watch at once when the config has task_home', async () => {
    const t = setup({ task_home: 'tm/{id}' });
    const watch = watchTaskHome(t.watcher, t.parser, () => true);
    await watch.check();
    expect(t.watcher.addPattern).toHaveBeenCalledTimes(1);
  });

  it('adds nothing to a watcher that was replaced', async () => {
    const t = setup({ task_home: 'tm/{id}' });
    const watch = watchTaskHome(t.watcher, t.parser, () => false);
    await watch.check();
    expect(t.watcher.addPattern).not.toHaveBeenCalled();
  });
});
