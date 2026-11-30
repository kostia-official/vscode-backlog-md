import type * as vscode from 'vscode';
import type { ExtensionMessage } from '../core/types';
import { detectIntegration } from '../core/AgentIntegrationDetector';
import { BacklogCli } from '../core/BacklogCli';
import { log } from '../core/log';

const HIDDEN: ExtensionMessage = {
  type: 'integrationBannerState',
  show: false,
  cliAvailable: false,
};
const dismissKey = (root: string) => `backlog.integrationBannerDismissed.${root}`;

/**
 * The agent integration banner state for a workspace: shown when no agent integration is set up
 * and the banner was not dismissed for this workspace.
 */
export async function integrationBannerState(
  workspaceRoot: string,
  context?: vscode.ExtensionContext
): Promise<ExtensionMessage> {
  if (context?.globalState.get<boolean>(dismissKey(workspaceRoot), false)) return HIDDEN;
  try {
    const status = await detectIntegration(workspaceRoot);
    if (status.hasAnyIntegration) return HIDDEN;
    const cliResult = await BacklogCli.isAvailable();
    return { type: 'integrationBannerState', show: true, cliAvailable: cliResult.available };
  } catch (error) {
    log.error('error integration status', error, { root: workspaceRoot });
    return HIDDEN;
  }
}

/** Saves the dismissal for this workspace; returns the hidden banner state. */
export async function dismissIntegrationBanner(
  workspaceRoot: string | undefined,
  context?: vscode.ExtensionContext
): Promise<ExtensionMessage> {
  if (context && workspaceRoot) await context.globalState.update(dismissKey(workspaceRoot), true);
  return HIDDEN;
}
