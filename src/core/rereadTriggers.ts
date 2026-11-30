export type RereadReason = 'focus' | 'visible' | 'timer';

export interface RereadTriggerDeps {
  /** `vscode.window.onDidChangeWindowState`. */
  onWindowState(listener: (state: { focused: boolean }) => void): { dispose(): void };
  /** `vscode.window.state.focused` at start. */
  focused: boolean;
  intervalMs: number;
  reread(reason: RereadReason): void;
}

/**
 * Re-reads the board when the window gets focus and every `intervalMs`, so a file event that
 * VS Code dropped does not keep a stale board.
 */
export function startRereadTriggers(deps: RereadTriggerDeps): { dispose(): void } {
  // The event also fires on `active` changes; re-read only when focus is gained.
  let focused = deps.focused;
  const focus = deps.onWindowState((state) => {
    if (state.focused && !focused) deps.reread('focus');
    focused = state.focused;
  });
  const timer = setInterval(() => deps.reread('timer'), deps.intervalMs);
  return {
    dispose: () => {
      focus.dispose();
      clearInterval(timer);
    },
  };
}
