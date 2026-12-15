# Git Workspace: analysis, feedback and project plan

> A modern Git extension for VS Code.
> Goal: users no longer open a terminal for everyday Git work.

---

## 1. Summary

Overall, the proposals are **sound and consistent**. Extension Host + React Webview, a custom SVG graph, and using both the Git API and the Git CLI are the right choices. Most of the project risk is in **three places**, not in the stack:

1. **The graph layout algorithm** and its performance on large histories.
2. **Fitting in with VS Code themes** (the reference design is fully custom and clashes with the user's theme).
3. **Scope**: the feature list is very large for one person and must be phased strictly.

---

## 2. Reference image review

| Part of the image | Opinion |
| --- | --- |
| Git Graph with curved colored lines and branch labels | The core of the visual identity. Good. Keep the curved (Bezier) lines. |
| Sidebar with Working Tree, Changes, Staged | Good, but it overlaps with VS Code's built-in Source Control (discussed below). |
| Commit details with avatars | Avatars need the network (Gravatar/GitHub). Default: initials on a stable color; online avatars optional in settings. |
| Custom diff viewer | A full diff viewer is expensive to build. VS Code already has an excellent diff editor. |
| Custom Activity Bar and macOS window buttons | Not possible in a webview and should not be built; they are only decorative. |
| Gradient background and glassmorphism | Unnecessary in an editor webview and clashes with the user's theme. Use sparingly. |

**Minor issues in the image:** line number 27 is repeated; the diff has too few context lines. Get these right in the real implementation.

---

## 3. Feedback on the proposals

### Agree ✅

- **TypeScript strict + VS Code API + React + Vite.** Next.js is not needed.
- **Graph with custom SVG, not React Flow.**
- **Git CLI via `execFile` with separate arguments**, not a shell string.
- **A `shared` folder for types and the message contract.**
- **Virtualization** (TanStack Virtual).
- **Strict CSP** and message validation.
- **User confirmation for destructive operations** (reset hard, force push, discard, branch delete).
- **Graph separate from the Source Control panel.**
- **Graph and Source Control first, everything else later.**

### Critique and corrections ⚠️

**1. Don't build a custom diff viewer in the MVP.**
VS Code has the `vscode.diff` command, which gives syntax highlighting, inline/side-by-side views, navigation and collapsing for free. Feed it file contents at any commit through a `TextDocumentContentProvider` (a scheme such as `gitws:`). Build a webview diff viewer later, only for a "quick preview" in commit details.

**2. Don't rebuild the sidebar, or keep it very light.**
VS Code's built-in Source Control already has stage/unstage/commit/discard, and users are used to it. Two options:
- **Recommended:** a sidebar as a `WebviewView` in the extension's own Activity Bar container, small and fast, focused on what the built-in SCM lacks (sync status, quick branch switching, entry to the graph).
- Include stage/commit in the MVP, but don't expect it to replace the built-in SCM.

**3. Theme: "custom colors" versus "VS Code theme".**
The reference design has fixed Graphite/Indigo colors. With a Light or Solarized theme, the extension would look separate and out of place. Solution:
- Build your tokens on the `--vscode-*` variables (for example `--surface: var(--vscode-editor-background)`).
- Keep only the **accent color and graph lane colors** independent.
- Provide a `gitWorkspace.theme: "auto" | "brand"` setting so the "premium" look of the image is still available.
- Don't forget High Contrast.

**4. Tailwind v4 in the webview.**
Fine, but classes must map to CSS variables, not fixed colors. v4's `@theme` suits this. CSS Modules are also enough; pick one and don't mix. **Recommendation: Tailwind v4.**

**5. Radix UI and Zustand.**
- Radix: great for dropdowns, context menus, dialogs and tooltips (accessibility built in). Keep it.
- Zustand: sufficient and light. Keep it.
- Prefer Codicons over Lucide, or pick only one. Codicons integrate better with VS Code. **Recommendation: Codicons for actions, a few Lucide icons only if needed.**

**6. Git API versus CLI.**
The built-in Git API (`vscode.git`) is not stable and is poorly versioned. Use it only for **repository discovery and change events** (`onDidChangeState`). Do all reads and operations with the CLI so there is a single source of truth. If the `vscode.git` extension is disabled, fall back to a `FileSystemWatcher` on `.git`.

**7. Zoom and drag in the graph.**
A Git graph is a vertical list, not a free canvas. Free drag/pan makes the experience worse. Instead: virtual vertical scrolling + a **row density** setting (Compact / Comfortable) + horizontal scrolling when there are many lanes.

**8. Animations.**
Only short transitions (120–180 ms) for hover and selection. Respect `prefers-reduced-motion`.

**9. React 19 in the webview.**
Fine. Just keep the bundle small (target: under ~300 KB gzip).

**10. pnpm and packaging.**
`vsce` has known issues with pnpm. Bundle the extension host with **esbuild** so `node_modules` stays out of the VSIX, then run `vsce package --no-dependencies`.

---

## 4. Final architecture

```
┌──────────────────────── Extension Host (Node) ────────────────────────┐
│ extension.ts → commands, providers                                    │
│ GitService ── execFile("git", args) ── Parser (log/status/diff/show)  │
│ RepoWatcher ── vscode.git API events + FS watcher                     │
│ Content Provider (gitws:) → vscode.diff                               │
│ Message Router ── validated, typed (zod / type guard)                 │
└───────────────────────────────▲───────────────────────────────────────┘
                                │ postMessage (Request/Response + Events)
┌───────────────────────────────▼───────────────────────────────────────┐
│ Webview: React + Zustand + Tailwind v4 + Radix                        │
│  ├─ Graph Panel (WebviewPanel, full size in the editor area)          │
│  └─ Sidebar (WebviewView in the Activity Bar)                         │
└───────────────────────────────────────────────────────────────────────┘
```

### Message contract

- **RPC** pattern: every request has an `id`, and the response returns with the same `id` (a Promise in the webview).
- Push **events** from the host: `repoChanged`, `headChanged`, `operationProgress`.
- All types in `src/shared/messages`. Validate incoming messages in the host with `zod` or a type guard.

### Graph data

- `git log --all --date-order --format=<custom with %x00>` with `--max-count` and paging (for example 500 at a time).
- Lane layout in the **extension host or a Web Worker**, not in React render.
- Layout output: for each commit → `lane`, `color` and a list of edges. Render only visible rows.
- Read refs separately with `git for-each-ref`.

---

## 5. Folder structure

```
git-workspace/
├── src/
│   ├── extension/
│   │   ├── extension.ts
│   │   ├── commands/
│   │   ├── git/            # git-client, parsers, history, branches, diff, status
│   │   ├── graph/          # layout algorithm (testable, no VS Code dependency)
│   │   ├── providers/      # content provider, webview view provider
│   │   └── webview/        # panel, router, html + CSP
│   ├── webview/
│   │   ├── app/
│   │   ├── features/       # git-graph, source-control, commit-details, branches
│   │   ├── components/     # base UI (Button, Menu, Dialog, Tooltip)
│   │   ├── stores/
│   │   ├── lib/            # rpc client
│   │   └── styles/         # tokens.css, tailwind
│   └── shared/
│       ├── types/
│       └── messages/
├── test/
│   ├── fixtures/repos/     # scripts that build complex test repos
│   └── unit/
├── esbuild.mjs
├── vite.config.ts
└── package.json
```

---

## 6. Design tokens (draft)

| Token | Auto (from VS Code) | Brand (the image's look) |
| --- | --- | --- |
| `--bg` | `--vscode-editor-background` | `#15161c` |
| `--surface` | `--vscode-sideBar-background` | `#1b1d25` |
| `--border` | `--vscode-panel-border` | `#2a2d3a` |
| `--text` | `--vscode-foreground` | `#e6e7ee` |
| `--text-muted` | `--vscode-descriptionForeground` | `#9095a8` |
| `--accent` | `#6d5dfc` (Indigo/Violet) | `#6d5dfc` |
| `--success` | `--vscode-gitDecoration-addedResourceForeground` | `#3ddc97` |
| `--warning` | `--vscode-gitDecoration-modifiedResourceForeground` | `#f5a524` |
| `--danger` | `--vscode-gitDecoration-deletedResourceForeground` | `#f25f5c` |

- **Radius:** 6 (small controls), 10 (cards/panels), 14 (dialogs). 16 is too much for small controls.
- **Spacing:** 4px scale.
- **Font:** `--vscode-font-family` for UI, `--vscode-editor-font-family` for hashes and code.
- **Graph row height:** 28 (Compact) / 36 (Comfortable).
- **Lane colors:** an 8-color palette with enough contrast in both light and dark modes.

---

## 7. Phased plan

### Phase 0: skeleton (1 week)
- `yo code` or manual setup; esbuild for the host, Vite for the webview.
- WebviewPanel with CSP and nonce, typed RPC, webview hot reload.
- Tokens and a few base components.
- **Done when:** a typed round-trip message works and the Auto theme works.

### Phase 1: Git Graph (2–3 weeks) ⭐ product identity
- GitService + parsers for `log` and `for-each-ref`.
- Lane algorithm with unit tests on fixture repos (merge, octopus, parallel branches).
- Virtualized SVG render, local/remote/tag branch labels, HEAD.
- Search, branch filter, commit selection, load more.
- **Done when:** a repo with 50,000 commits (for example `vscode` itself) scrolls smoothly; initial load is under 1 second.

### Phase 2: commit details + diff (1–2 weeks)
- `git show --numstat`, file list, parents, copy hash.
- Click a file → `vscode.diff` through the content provider.
- **Done when:** every change type (add/delete/rename/binary) displays correctly.

### Phase 3: sidebar / Source Control (1–2 weeks)
- Status, stage/unstage/discard, commit and amend, ahead/behind state.
- Fetch / pull / push with progress.
- **Done when:** the full cycle change → commit → push works without a terminal.

### Phase 4: advanced operations (2–3 weeks)
- Context menus on commits and branches: checkout, create/rename/delete branch, merge, rebase, cherry-pick, revert, reset (soft/mixed/hard), tag.
- Confirmation dialogs for destructive operations; clear conflict display and a path to VS Code's built-in merge editor.

### Phase 5: polish (ongoing)
- Author/date filters, compare two commits/branches, multiple repositories, keyboard shortcuts, state persistence (`getState`/`workspaceState`), stash, accessibility (screen readers and keyboard navigation), publishing to the Marketplace and Open VSX.

---

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Slow graph in large repos | `git log` paging, layout outside React, virtualization |
| Clash with the user's theme | Tokens built on `--vscode-*`, optional Brand mode |
| Fragile parsing of Git output | Custom format with `%x00` separators, fixed `LC_ALL=C`, fixture tests |
| Git in unusual paths / Windows | Take the Git path from the `git.path` setting and the built-in API |
| Scope pressure | A clear "done when" for each phase; start the next phase only after the previous one is complete |
| Git CLI does not run in VS Code for the Web | Not supported for now; `package.json` has only `main` (no `browser`) |

---

## 9. Final stack

| Area | Choice |
| --- | --- |
| Language | TypeScript (strict) |
| Extension bundle | esbuild |
| UI | React 19 |
| Webview build | Vite |
| Styling | Tailwind CSS v4 + CSS variables |
| Components | Radix UI |
| Icons | Codicons (+ Lucide if needed) |
| State | Zustand |
| Virtualization | TanStack Virtual |
| Message validation | zod |
| Git | Git CLI (main source) + `vscode.git` API (repo discovery and events) |
| Graph | Custom SVG |
| Diff | Built-in `vscode.diff` (MVP) |
| Test | Vitest (parsers and layout) + `@vscode/test-electron` |
| Package manager | pnpm |

---

## 10. Open decisions

1. Build a full sidebar, or a light one next to the built-in SCM? (Recommendation: light.)
2. Default theme: `auto` or `brand`? (Recommendation: `auto`.)
3. Enable online avatars by default? (Recommendation: no, for privacy.)
4. Final name and Marketplace publisher ID.

---

## 11. Would Go or Rust perform better?

**Short answer: not noticeably. Stay with TypeScript.**

| Topic | Explanation |
| --- | --- |
| Extension host | Runs only JavaScript/TypeScript. The VS Code API is not reachable from Go or Rust, so TS is needed either way. |
| Real bottleneck | The run time of `git` itself (disk I/O) and rendering in the webview. Parser language speed is a small share. |
| Parsing `git log` | With V8, tens of milliseconds for 50,000 commits. |
| Graph layout | The algorithm is O(n × lanes); fast in TS too. |
| Cost of Go/Rust | A separate binary per platform (win/mac/linux × x64/arm64), multi-platform VSIX, binary signing on macOS, harder debugging and inter-process communication. |

**Upgrade path if needed (only after profiling):**
- **Rust → WebAssembly** for the graph layout. One `.wasm` file works on every platform, with no multi-platform binary problem.
- **A sidecar with `gitoxide` (Rust)**, only if very large repos (for example monorepos with millions of commits) are a target.

**Rule:** TS first. If measurements show parsing or layout takes more than 100 ms, move only that part to Rust/WASM.

---

## 12. Inline blame (faint author note on the current line)

When the user clicks a line or the cursor moves onto it, show a faint note at the end of the line:

```
const [isOpen, setIsOpen] = useState(true);     Hadi Esmaeili, 2 hours ago • feat: new UI
```

### Implementation

- **Event:** `window.onDidChangeTextEditorSelection` with a debounce of about 150 ms.
- **Data:** `git blame --porcelain --incremental -- <file>` for the whole file, once, cached in memory by `path + HEAD`.
  - For an unsaved file: `git blame --contents -`, sending the current editor text on stdin so line numbers stay correct.
- **Display:** a `TextEditorDecorationType` with `after.contentText`:
  - Color: `new ThemeColor('editorCodeLens.foreground')` or `editorGhostText.foreground`, so it stays faint and fits any theme.
  - `fontStyle: 'italic'` and `margin: '0 0 0 3em'`.
  - Only on the current line, not on every line.
- **Hover:** a `HoverProvider` on the same line shows the full commit details: hash, full message, date, and an "Open in Git Graph" link.
- **Special cases:**
  - Uncommitted line: `You • Uncommitted changes`.
  - File outside the repo, binary file or large file: show nothing.
- **Cache invalidation:** on HEAD change, file save or a repository event.

### Settings

| Setting | Default |
| --- | --- |
| `gitWorkspace.inlineBlame.enabled` | `true` |
| `gitWorkspace.inlineBlame.format` | `${author}, ${timeAgo} • ${summary}` |
| `gitWorkspace.inlineBlame.delay` | `150` |

Also add a toggle command to the Command Palette.

**Phase:** add it in **Phase 2** next to commit details, because it uses the same `git show` service.
