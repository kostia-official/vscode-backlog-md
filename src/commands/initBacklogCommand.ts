import * as vscode from 'vscode';
import { initializeBacklog, type InitBacklogOptions } from '../core/initBacklog';
import type { BacklogWorkspaceManager } from '../core/BacklogWorkspaceManager';
import { log } from '../core/log';

/** The `backlog.init` command: pick a folder, run the setup wizard, create the backlog. */
export function registerInitBacklogCommand(
  manager: BacklogWorkspaceManager,
  tasksProvider: { checkAndSendIntegrationState(): Promise<void> }
): vscode.Disposable {
  return vscode.commands.registerCommand('backlog.init', async (args?: { defaults?: boolean }) => {
    // Get workspace root
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      vscode.window.showErrorMessage('No workspace folder open. Please open a folder first.');
      return;
    }

    let selectedFolder: vscode.WorkspaceFolder;
    if (workspaceFolders.length === 1) {
      selectedFolder = workspaceFolders[0];
    } else {
      const picked = await vscode.window.showWorkspaceFolderPick({
        placeHolder: 'Select workspace folder to initialize backlog in',
      });
      if (!picked) return;
      selectedFolder = picked;
    }

    // Check if this specific folder already has a backlog
    const { resolveBacklogDirectory } = await import('../core/resolveBacklogDirectory.js');
    const existingResolution = resolveBacklogDirectory(selectedFolder.uri.fsPath);
    if (existingResolution.backlogPath) {
      const { existsSync } = await import('fs');
      if (existsSync(existingResolution.backlogPath)) {
        vscode.window.showInformationMessage(
          `A backlog folder already exists in ${selectedFolder.name} at ${existingResolution.backlogDir}/.`
        );
        return;
      }
    }

    const workspaceRoot = selectedFolder.uri.fsPath;
    let options: InitBacklogOptions;

    if (args?.defaults) {
      // Quick init with defaults
      const folderName = workspaceRoot.split(/[\\/]/).pop() || 'My Project';
      options = {
        projectName: folderName,
        taskPrefix: 'task',
        statuses: ['To Do', 'In Progress', 'Done'],
      };
    } else {
      // Customization wizard
      const folderName = workspaceRoot.split(/[\\/]/).pop() || 'My Project';

      const projectName = await vscode.window.showInputBox({
        prompt: 'Project name',
        value: folderName,
        validateInput: (value) => (value.trim() ? null : 'Project name cannot be empty'),
      });
      if (projectName === undefined) return;

      const taskPrefix = await vscode.window.showInputBox({
        prompt: 'Task ID prefix (letters only, e.g. "task" → TASK-1)',
        value: 'task',
        validateInput: (value) =>
          /^[a-zA-Z]+$/.test(value) ? null : 'Prefix must contain only letters (a-z, A-Z)',
      });
      if (taskPrefix === undefined) return;

      const statusesInput = await vscode.window.showInputBox({
        prompt: 'Statuses (comma-separated)',
        value: 'To Do, In Progress, Done',
        validateInput: (value) => {
          const items = value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          return items.length >= 2 ? null : 'At least 2 statuses required';
        },
      });
      if (statusesInput === undefined) return;

      options = {
        projectName: projectName.trim(),
        taskPrefix: taskPrefix.trim(),
        statuses: statusesInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };

      // Advanced settings wizard (matches upstream advanced-config-wizard flow)
      const advancedChoice = await vscode.window.showQuickPick(['No', 'Yes'], {
        placeHolder: 'Configure advanced settings now?',
      });
      if (advancedChoice === undefined) return;

      if (advancedChoice === 'Yes') {
        // Cross-branch tracking
        const crossBranch = await vscode.window.showQuickPick(['Yes', 'No'], {
          placeHolder: 'Check task states across active branches?',
        });
        if (crossBranch === undefined) return;
        options.checkActiveBranches = crossBranch === 'Yes';

        if (options.checkActiveBranches) {
          const remoteOps = await vscode.window.showQuickPick(['Yes', 'No'], {
            placeHolder: 'Check task states in remote branches?',
          });
          if (remoteOps === undefined) return;
          options.remoteOperations = remoteOps === 'Yes';

          const branchDays = await vscode.window.showInputBox({
            prompt: 'How many days should a branch be considered active?',
            value: '30',
            validateInput: (value) => {
              const n = parseInt(value, 10);
              return n >= 1 && n <= 365 ? null : 'Enter a number between 1 and 365';
            },
          });
          if (branchDays === undefined) return;
          options.activeBranchDays = parseInt(branchDays, 10);
        }

        // Git settings
        const bypassHooks = await vscode.window.showQuickPick(['No', 'Yes'], {
          placeHolder: 'Bypass git hooks when committing?',
        });
        if (bypassHooks === undefined) return;
        options.bypassGitHooks = bypassHooks === 'Yes';

        const autoCommit = await vscode.window.showQuickPick(['No', 'Yes'], {
          placeHolder: 'Enable automatic commits for Backlog operations?',
        });
        if (autoCommit === undefined) return;
        options.autoCommit = autoCommit === 'Yes';

        // Zero-padded IDs
        const zeroPadded = await vscode.window.showQuickPick(['No', 'Yes'], {
          placeHolder: 'Enable zero-padded IDs for consistent formatting? (e.g. TASK-001)',
        });
        if (zeroPadded === undefined) return;

        if (zeroPadded === 'Yes') {
          const padWidth = await vscode.window.showInputBox({
            prompt: 'Number of digits for zero-padding (e.g. 3 → TASK-001)',
            value: '3',
            validateInput: (value) => {
              const n = parseInt(value, 10);
              return n >= 1 && n <= 10 ? null : 'Enter a number between 1 and 10';
            },
          });
          if (padWidth === undefined) return;
          options.zeroPaddedIds = parseInt(padWidth, 10);
        }

        // Editor
        const editorCmd = await vscode.window.showInputBox({
          prompt: 'Default editor command (leave blank to use system default)',
          placeHolder: "e.g. 'code --wait', 'vim', 'nano'",
          value: '',
        });
        if (editorCmd === undefined) return;
        if (editorCmd.trim()) {
          options.defaultEditor = editorCmd.trim();
        }

        // Web UI settings
        const webUi = await vscode.window.showQuickPick(['No', 'Yes'], {
          placeHolder: 'Configure web UI settings now?',
        });
        if (webUi === undefined) return;

        if (webUi === 'Yes') {
          const port = await vscode.window.showInputBox({
            prompt: 'Default web UI port',
            value: '6420',
            validateInput: (value) => {
              const n = parseInt(value, 10);
              return n >= 1 && n <= 65535 ? null : 'Enter a port between 1 and 65535';
            },
          });
          if (port === undefined) return;
          options.defaultPort = parseInt(port, 10);

          const autoOpen = await vscode.window.showQuickPick(['Yes', 'No'], {
            placeHolder: 'Automatically open browser when starting web UI?',
          });
          if (autoOpen === undefined) return;
          options.autoOpenBrowser = autoOpen === 'Yes';
        }
      }
    }

    try {
      const newBacklogPath = initializeBacklog(workspaceRoot, options);
      log.info('init backlog', { path: newBacklogPath });

      // Add the new root to the manager — this fires onDidChangeActiveRoot → switchActiveBacklog
      manager.addRoot({
        backlogPath: newBacklogPath,
        backlogDir: 'backlog', // init always creates backlog/
        projectRoot: workspaceRoot,
        workspaceFolder: selectedFolder,
        label: selectedFolder.name,
      });

      vscode.window.showInformationMessage(`Backlog initialized in ${newBacklogPath}`);

      // Check agent integration after init (switchActiveBacklog already fires,
      // but we also need to check in case the view was already resolved)
      tasksProvider.checkAndSendIntegrationState();
    } catch (error) {
      vscode.window.showErrorMessage(`Failed to initialize backlog: ${error}`);
    }
  });
}
