import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { rebaseError, type HostEvent } from '../../shared/protocol';
import type { Controller } from '../controller';
import { GitClient } from '../git/gitClient';
import { MESSAGE_LOG_FORMAT, parseMessageLog, parseTodo } from '../git/parsers';
import { prepareTodo } from '../git/repository';
import { bindWebview, getHtml } from './host';

type Binding = ReturnType<typeof bindWebview>;

function theme(): string {
  return vscode.workspace.getConfiguration('gitWorkspace').get<string>('theme', 'brand');
}

/** Full-size Git Graph editor panel (singleton). */
export class GraphPanel {
  private panel?: vscode.WebviewPanel;
  private binding?: Binding;

  constructor(
    private readonly extUri: vscode.Uri,
    private readonly controller: Controller,
  ) {}

  show(hash?: string): void {
    if (this.panel) {
      this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One);
      if (hash) this.post({ kind: 'event', name: 'selectCommit', hash });
      return;
    }
    const panel = vscode.window.createWebviewPanel('gitWorkspace.graph', 'Git Graph', vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extUri, 'dist')],
    });
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.extUri, 'media', 'graph-light.svg'),
      dark: vscode.Uri.joinPath(this.extUri, 'media', 'graph-dark.svg'),
    };
    panel.webview.html = getHtml(panel.webview, this.extUri, 'graph', theme());
    this.binding = bindWebview(panel.webview, this.controller);
    panel.onDidDispose(() => {
      this.binding?.dispose();
      this.binding = undefined;
      this.panel = undefined;
    });
    this.panel = panel;
    if (hash) setTimeout(() => this.post({ kind: 'event', name: 'selectCommit', hash }), 600);
  }

  post(e: HostEvent): void {
    this.binding?.post(e);
  }
}

/** Interactive rebase editor panel (singleton). */
export class RebasePanel {
  private panel?: vscode.WebviewPanel;
  private binding?: Binding;

  constructor(
    private readonly extUri: vscode.Uri,
    private readonly controller: Controller,
  ) {}

  show(): void {
    if (this.panel) {
      this.panel.reveal();
      // New base: the editor reloads its plan.
      this.binding?.post({ kind: 'event', name: 'repoChanged' });
      return;
    }
    const panel = vscode.window.createWebviewPanel('gitWorkspace.rebase', 'Interactive Rebase', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extUri, 'dist')],
    });
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.extUri, 'media', 'graph-light.svg'),
      dark: vscode.Uri.joinPath(this.extUri, 'media', 'graph-dark.svg'),
    };
    panel.webview.html = getHtml(panel.webview, this.extUri, 'rebase', theme());
    this.binding = bindWebview(panel.webview, this.controller);
    panel.onDidDispose(() => {
      this.binding?.dispose();
      this.binding = undefined;
      this.panel = undefined;
    });
    this.panel = panel;
  }

  close(): void {
    this.panel?.dispose();
  }
}

/** Opens git-rebase-todo (from `git rebase -i` run elsewhere, e.g. a terminal) in the rebase editor. */
export class RebaseTodoEditor implements vscode.CustomTextEditorProvider {
  constructor(
    private readonly extUri: vscode.Uri,
    private readonly controller: Controller,
    private readonly gitPath: () => string,
  ) {}

  async resolveCustomTextEditor(doc: vscode.TextDocument, panel: vscode.WebviewPanel): Promise<void> {
    if (!parseTodo(doc.getText())) {
      await vscode.commands.executeCommand('vscode.openWith', doc.uri, 'default');
      panel.dispose();
      return;
    }
    // .git/rebase-merge/git-rebase-todo: git runs fine with the git dir as cwd.
    const dir = path.dirname(doc.uri.fsPath);
    const git = new GitClient(path.dirname(dir), this.gitPath());
    const read = (f: string) => {
      try {
        return fs.readFileSync(path.join(dir, f), 'utf8').trim();
      } catch {
        return '';
      }
    };
    const write = async (text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), text);
      await vscode.workspace.applyEdit(edit);
      await doc.save();
      // Closing the tab ends `git rebase -i`'s wait for the editor.
      panel.dispose();
    };

    panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extUri, 'dist')] };
    panel.webview.html = getHtml(panel.webview, this.extUri, 'rebase', theme());
    const binding = bindWebview(panel.webview, this.controller, {
      getRebasePlan: async () => {
        const steps = parseTodo(doc.getText()) ?? [];
        const onto = read('onto');
        const [log, ontoSubject] = await Promise.all([
          steps.length ? git.run(['log', '--no-walk=unsorted', `--format=${MESSAGE_LOG_FORMAT}`, ...steps.map((s) => s.hash), '--']) : '',
          onto ? git.run(['log', '-1', '--format=%s', onto, '--']) : '',
        ]);
        const found = parseMessageLog(log);
        const commits = steps.map((s) => {
          const c = found.find((x) => x.hash.startsWith(s.hash));
          if (!c) throw new Error(`Commit ${s.hash} not found.`);
          return c;
        });
        const branch = read('head-name').replace(/^refs\/heads\//, '') || undefined;
        return { branch, onto: onto.slice(0, 7), ontoSubject: ontoSubject.trim(), commits, merges: 0, todo: steps.map((s) => s.action) };
      },
      startRebase: async ({ steps }) => {
        // Every commit of the todo must stay in it: a missing line drops the commit.
        const current = parseTodo(doc.getText()) ?? [];
        const same = steps.length === current.length && current.every((c) => steps.some((s) => s.hash.startsWith(c.hash)));
        const error = same ? rebaseError(steps) : 'The todo file changed. Reopen it and try again.';
        if (error) {
          void vscode.window.showWarningMessage(error);
          return false;
        }
        await write(prepareTodo(dir, steps));
        return true;
      },
      // An empty todo makes git abort the rebase ("nothing to do").
      closeRebase: () => write(''),
    });
    panel.onDidDispose(() => binding.dispose());
  }
}

/** Sidebar webview in the activity bar. */
export class SidebarProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private binding?: Binding;

  constructor(
    private readonly extUri: vscode.Uri,
    private readonly controller: Controller,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extUri, 'dist')] };
    view.webview.html = getHtml(view.webview, this.extUri, 'sidebar', theme());
    this.binding = bindWebview(view.webview, this.controller);
    view.onDidChangeVisibility(() => {
      if (view.visible) this.post({ kind: 'event', name: 'repoChanged' });
    });
    view.onDidDispose(() => {
      this.binding?.dispose();
      this.binding = undefined;
      this.view = undefined;
    });
    void this.updateBadge();
  }

  post(e: HostEvent): void {
    this.binding?.post(e);
  }

  async updateBadge(): Promise<void> {
    if (!this.view) return;
    try {
      const st = await this.controller.getStatus();
      const n = st ? st.staged.length + st.unstaged.length + st.conflicts.length : 0;
      this.view.badge = n ? { value: n, tooltip: `${n} changes` } : undefined;
      this.view.description = st ? (st.branch ?? st.headHash?.slice(0, 7)) : undefined;
    } catch {
      /* repo busy */
    }
  }

  reloadHtml(): void {
    if (this.view) this.view.webview.html = getHtml(this.view.webview, this.extUri, 'sidebar', theme());
  }
}
