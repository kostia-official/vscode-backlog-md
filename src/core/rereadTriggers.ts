export type RereadReason = 'focus' | 'visible' | 'timer';

export interface RereadTriggerDeps {
  /** `vscode.window.onDidChangeWindowState`. */
  onWindowState(listener: (state: { focused: boolean }) => void): { dispose(): void };
  intervalMs: number;
  reread(reason: RereadReason): void;
}

/**
 * Re-reads the board when the window gets focus and every `intervalMs`, so a file event that
 * VS Code dropped does not keep a stale board.
 */
export function startRereadTriggers(deps: RereadTriggerDeps): { dispose(): void } {
  const focus = deps.onWindowState((state) => {
    if (state.focused) deps.reread('focus');
  });
  const timer = setInterval(() => deps.reread('timer'), deps.intervalMs);
  return {
    dispose: () => {
      focus.dispose();
      clearInterval(timer);
    },
  };
}
