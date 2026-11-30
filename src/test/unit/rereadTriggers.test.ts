import { describe, it, expect, vi, afterEach } from 'vitest';
import { startRereadTriggers } from '../../core/rereadTriggers';

function start() {
  let listener: ((state: { focused: boolean }) => void) | undefined;
  const unsubscribe = vi.fn();
  const reread = vi.fn();
  const triggers = startRereadTriggers({
    onWindowState: (l) => {
      listener = l;
      return { dispose: unsubscribe };
    },
    focused: true,
    intervalMs: 60_000,
    reread,
  });
  return { triggers, reread, unsubscribe, window: (focused: boolean) => listener!({ focused }) };
}

describe('startRereadTriggers', () => {
  afterEach(() => vi.useRealTimers());

  it('window focus re-reads, losing focus does not', () => {
    const t = start();
    t.window(false);
    expect(t.reread).not.toHaveBeenCalled();
    t.window(true);
    expect(t.reread).toHaveBeenCalledWith('focus');
    t.triggers.dispose();
  });

  it('a state change that keeps focus does not re-read', () => {
    const t = start();
    t.window(true);
    t.window(true);
    expect(t.reread).not.toHaveBeenCalled();
    t.triggers.dispose();
  });

  it('the timer re-reads every interval', () => {
    vi.useFakeTimers();
    const t = start();
    vi.advanceTimersByTime(120_000);
    expect(t.reread.mock.calls).toEqual([['timer'], ['timer']]);
    t.triggers.dispose();
  });

  it('dispose stops both', () => {
    vi.useFakeTimers();
    const t = start();
    t.triggers.dispose();
    vi.advanceTimersByTime(120_000);
    expect(t.unsubscribe).toHaveBeenCalled();
    expect(t.reread).not.toHaveBeenCalled();
  });
});
