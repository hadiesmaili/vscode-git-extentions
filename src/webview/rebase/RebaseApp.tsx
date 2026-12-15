import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { REBASE_ACTIONS, rebaseError, type RebaseAction, type RebasePlan, type RebaseStep } from '../../shared/protocol';
import { Avatar, Empty, Icon, ProgressBar } from '../components/ui';
import { act, call, onEvent } from '../lib/rpc';
import { cx, timeAgo } from '../lib/util';

interface Item {
  hash: string;
  action: RebaseAction;
  /** Message for reword; starts as the original. */
  message: string;
}

const KEYS: Record<string, RebaseAction> = { p: 'pick', r: 'reword', e: 'edit', s: 'squash', f: 'fixup', d: 'drop' };

const HINT: Record<RebaseAction, string> = {
  pick: 'Keep the commit',
  reword: 'Keep the commit, change its message',
  edit: 'Stop at the commit to amend it',
  squash: 'Join into the commit below, keep both messages',
  fixup: 'Join into the commit below, discard this message',
  drop: 'Remove the commit',
};

/** GitLens-style editor for `git rebase -i`. Rows are newest first; git's todo is oldest first. */
export function RebaseApp() {
  const [plan, setPlan] = useState<RebasePlan | null | undefined>(undefined);
  const [items, setItems] = useState<Item[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);

  const load = useCallback(() => {
    call('getRebasePlan')
      .then((p) => {
        setPlan(p);
        setItems(p ? p.commits.map((c, i) => ({ hash: c.hash, action: p.todo?.[i] ?? 'pick', message: c.message })).reverse() : []);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, []);

  useEffect(load, [load]);
  useEffect(
    () =>
      onEvent((e) => {
        if (e.name === 'repoChanged') load();
        else if (e.name === 'busy') setBusy(e.busy);
      }),
    [load],
  );

  const byHash = useMemo(() => new Map(plan?.commits.map((c) => [c.hash, c])), [plan]);
  const steps: RebaseStep[] = useMemo(
    () => [...items].reverse().map((it) => ({ hash: it.hash, action: it.action, message: it.action === 'reword' ? it.message : undefined })),
    [items],
  );
  const invalid = rebaseError(steps);
  const changed = !!plan && steps.some((s, i) => s.action !== (plan.todo?.[i] ?? 'pick') || s.hash !== plan.commits[i].hash);
  // A todo from `git rebase -i` can start unchanged: git is already waiting.
  const canStart = !invalid && (changed || !!plan?.todo) && !busy;

  const start = () => {
    if (canStart) act('startRebase', { steps });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const update = (i: number, patch: Partial<Item>) => setItems((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    setItems((xs) => {
      const next = [...xs];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
  };

  const onRowKey = (e: React.KeyboardEvent, i: number) => {
    if (e.target !== e.currentTarget) return; // typing in the select or message box
    const up = e.key === 'ArrowUp';
    if (up || e.key === 'ArrowDown') {
      e.preventDefault();
      const to = i + (up ? -1 : 1);
      if (e.altKey) move(i, to);
      requestAnimationFrame(() => rows.current[to]?.focus());
      return;
    }
    const a = KEYS[e.key.toLowerCase()];
    if (a && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      update(i, { action: a });
    }
  };

  if (loadError) {
    return (
      <Empty icon="error" title="Could not load commits">
        <p>{loadError}</p>
        <button className="btn btn-ghost" onClick={load}>
          <Icon name="refresh" /> Retry
        </button>
      </Empty>
    );
  }
  if (plan === undefined) return <ProgressBar show />;
  if (plan === null) {
    return (
      <Empty icon="git-pull-request" title="Nothing to rebase">
        <p>In the Git Graph, right-click a commit and choose Interactive rebase.</p>
      </Empty>
    );
  }

  const n = items.length;
  return (
    <div className="rb-app">
      <ProgressBar show={busy} />
      <header className="rb-header">
        <h1>Interactive Rebase</h1>
        <span className="rb-meta">
          <Icon name="git-branch" /> {plan.branch ?? 'HEAD'}
          <span className="muted">onto</span>
          <Icon name="git-commit" /> <span className="mono">{plan.onto}</span>
        </span>
        <span className="muted">
          {n} commit{n === 1 ? '' : 's'}
        </span>
        <div className="grow" />
        <button
          className="btn btn-ghost"
          disabled={n < 2}
          title="Squash every commit into the oldest one"
          onClick={() => setItems((xs) => xs.map((x, i) => ({ ...x, action: i === xs.length - 1 ? 'pick' : 'squash' })))}
        >
          <Icon name="fold-down" /> Squash all
        </button>
        <button className="btn btn-ghost" onClick={load} disabled={!changed} title="Undo all edits">
          <Icon name="discard" /> Reset
        </button>
        <button className="btn btn-ghost" onClick={() => act('closeRebase')} title={plan.todo ? 'Abort the rebase' : undefined}>
          {plan.todo ? 'Abort' : 'Cancel'}
        </button>
        <button className="btn btn-primary" onClick={start} disabled={!canStart} title={invalid ?? 'Start rebase (Ctrl+Enter)'}>
          <Icon name="play" /> Start Rebase
        </button>
      </header>

      {plan.todo && (
        <div className="rb-banner info">
          <Icon name="info" /> Git is waiting for this editor. Closing the tab starts the rebase with the list as it was opened.
        </div>
      )}
      {plan.merges > 0 && (
        <div className="rb-banner warn">
          <Icon name="warning" /> {plan.merges} merge commit{plan.merges > 1 ? 's' : ''} in this range will be flattened: their commits are replayed one by one.
        </div>
      )}
      {invalid && changed && (
        <div className="rb-banner error">
          <Icon name="error" /> {invalid}
        </div>
      )}

      {n === 0 ? (
        <Empty icon="git-commit" title="No commits to rebase">
          <p>
            '{plan.branch ?? 'HEAD'}' has no commits after {plan.onto}.
          </p>
        </Empty>
      ) : (
        <div className="rb-list" role="list">
          {items.map((it, i) => {
            const c = byHash.get(it.hash)!;
            const joins = it.action === 'squash' || it.action === 'fixup';
            return (
              <div
                key={it.hash}
                ref={(el) => {
                  rows.current[i] = el;
                }}
                role="listitem"
                tabIndex={0}
                className={cx('rb-row', `act-${it.action}`, drag === i && 'dragging')}
                onKeyDown={(e) => onRowKey(e, i)}
                onDragOver={(e) => {
                  if (drag === null) return;
                  e.preventDefault();
                  if (drag !== i) {
                    move(drag, i);
                    setDrag(i);
                  }
                }}
                onDrop={(e) => e.preventDefault()}
              >
                <span
                  className="rb-grip"
                  draggable
                  title="Drag to reorder (Alt+↑/↓)"
                  onDragStart={(e) => {
                    setDrag(i);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', it.hash);
                    if (rows.current[i]) e.dataTransfer.setDragImage(rows.current[i]!, 12, 16);
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <Icon name="gripper" />
                </span>
                <select
                  className="rb-action"
                  value={it.action}
                  title={HINT[it.action]}
                  aria-label={`Action for ${c.subject}`}
                  onChange={(e) => update(i, { action: e.target.value as RebaseAction })}
                >
                  {REBASE_ACTIONS.map((a) => (
                    <option key={a} value={a} title={HINT[a]}>
                      {a}
                    </option>
                  ))}
                </select>
                <div className="rb-main">
                  <span className="rb-subject" title={c.message}>
                    {joins && <Icon name="arrow-down" className="rb-join" />}
                    {c.subject}
                  </span>
                  {it.action === 'reword' && (
                    <textarea
                      className="rb-message"
                      value={it.message}
                      rows={Math.min(8, Math.max(2, it.message.split('\n').length))}
                      spellCheck={false}
                      aria-label="New commit message"
                      onChange={(e) => update(i, { message: e.target.value })}
                    />
                  )}
                </div>
                <span className="rb-author">
                  <Avatar name={c.author} email={c.email} size={18} card={false} />
                  <span>{c.author}</span>
                </span>
                <span className="rb-date num" title={new Date(c.date * 1000).toLocaleString()}>
                  {timeAgo(c.date)}
                </span>
                <span className="rb-hash mono">{c.hash.slice(0, 7)}</span>
              </div>
            );
          })}
          <div className="rb-row rb-base" aria-label="Base commit">
            <span className="rb-grip" />
            <span className="rb-onto">onto</span>
            <div className="rb-main">
              <span className="rb-subject">{plan.ontoSubject}</span>
            </div>
            <span className="rb-author" />
            <span className="rb-date" />
            <span className="rb-hash mono">{plan.onto}</span>
          </div>
        </div>
      )}

      <footer className="rb-help muted">
        Keys: <span className="kbd">p</span> pick <span className="kbd">r</span> reword <span className="kbd">e</span> edit{' '}
        <span className="kbd">s</span> squash <span className="kbd">f</span> fixup <span className="kbd">d</span> drop · <span className="kbd">Alt+↑↓</span> move ·{' '}
        <span className="kbd">Ctrl+Enter</span> start. Squash and fixup join the commit below.
      </footer>
    </div>
  );
}
