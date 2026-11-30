import { vscode } from '../stores/vscode.svelte';

export type ErrorSource = 'error' | 'unhandledrejection' | 'message-handler';

/** Posts a caught error to the extension, which writes it to the Backlog log. */
export function reportError(error: unknown, source: ErrorSource, messageType?: string): void {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  try {
    vscode.postMessage({ type: 'webviewError', message, stack, source, messageType });
  } catch {
    // The extension is gone; the webview console still has the error.
  }
}

/** Reports uncaught errors and unhandled rejections of this webview. */
export function installErrorReport(): void {
  window.addEventListener('error', (event) => reportError(event.error ?? event.message, 'error'));
  window.addEventListener('unhandledrejection', (event) =>
    reportError(event.reason, 'unhandledrejection')
  );
}
