import * as vscode from 'vscode';
import { BacklogParser } from '../core/BacklogParser';
import { WebviewMessage, ExtensionMessage } from '../core/types';
import { log } from '../core/log';

/**
 * Abstract base class for webview providers
 * Handles common functionality like message passing and webview setup
 */
export abstract class BaseViewProvider implements vscode.WebviewViewProvider {
  protected _view?: vscode.WebviewView;

  constructor(
    protected readonly extensionUri: vscode.Uri,
    protected parser: BacklogParser | undefined,
    protected readonly context?: vscode.ExtensionContext
  ) {}

  setParser(parser: BacklogParser): void {
    this.parser = parser;
  }

  /**
   * Get the HTML content for the webview
   */
  protected abstract getHtmlContent(webview: vscode.Webview): string;

  /**
   * Handle messages from the webview
   */
  protected abstract handleMessage(message: WebviewMessage): Promise<void>;

  /**
   * Get the view type identifier
   */
  protected abstract get viewType(): string;

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void | Thenable<void> {
    log.debug('webview resolved', { view: this.viewType });
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = this.getHtmlContent(webviewView.webview);

    // Handle messages from the webview
    webviewView.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
      log.trace('webview message', { view: this.viewType, type: message.type });
      await this.handleMessage(message);
    });

    // Initial data load
    this.refresh();
  }

  /**
   * Refresh the view with current data
   */
  async refresh(): Promise<void> {
    if (!this._view) return;

    // If no parser, show empty state
    if (!this.parser) {
      this.postMessage({ type: 'noBacklogFolder' });
      return;
    }

    try {
      const tasks = await this.parser.getTasks();
      log.debug('webview tasks', { view: this.viewType, tasks: tasks.length });
      this.postMessage({ type: 'tasksUpdated', tasks });
    } catch (error) {
      log.error('error load view', error, { view: this.viewType });
      this.postMessage({ type: 'error', message: 'Failed to load tasks' });
    }
  }

  /**
   * Send a message to the webview
   */
  protected postMessage(message: ExtensionMessage): void {
    this._view?.webview.postMessage(message);
  }

  /**
   * Get URI for a resource file
   */
  protected getResourceUri(webview: vscode.Webview, ...pathSegments: string[]): vscode.Uri {
    return webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview', ...pathSegments)
    );
  }

  /**
   * Generate a nonce for CSP
   */
  protected getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
      text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
  }

  /**
   * Get common HTML head content with CSP and styles
   */
  protected getHtmlHead(webview: vscode.Webview, title: string): string {
    const nonce = this.getNonce();
    const styleUri = this.getResourceUri(webview, 'styles.css');

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <link href="${styleUri}" rel="stylesheet">
    <title>${title}</title>
</head>`;
  }
}
