import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { InlineError } from "../../components/ui/inline-error";
import { Input } from "../../components/ui/input";
import { Modal } from "../../components/ui/modal";
import { errorText } from "../../engine/pi-events";
import { canChangeSession } from "../../engine/pi-workspace-state";
import type { usePiWorkspace } from "../../engine/use-pi-workspace";
import { type HistoryFilter, HistoryFilters } from "./history-filters";
import { HistoryPreview } from "./history-preview";
import { HistoryRenameForm } from "./history-rename-form";
import { HistoryResults } from "./history-results";
import { HistorySelectionActions } from "./history-selection-actions";
import {
  type ConversationResult,
  conversationTarget,
  readConversation,
  renameConversation,
  visitedConversations,
} from "./history-state";
import type {
  ConversationNavigation,
  HistoryMode,
} from "./use-conversation-navigation";

export function ConversationHistoryDialog({
  pi,
  history,
  mode,
  onClose,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  history: ConversationNavigation;
  mode: HistoryMode;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [content, setContent] = useState(true);
  const [filter, setFilter] = useState<HistoryFilter>(
    mode === "archived" ? "archived" : "all",
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [manage, setManage] = useState(false);
  const [revision, setRevision] = useState(0);
  const [index, setIndex] = useState<{
    request: string;
    results: ConversationResult[];
    error?: string;
  }>();
  const [preview, setPreview] = useState<{ title: string; markdown: string }>();
  const [copied, setCopied] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const previewBack = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (preview) previewBack.current?.focus();
  }, [preview]);
  const [editing, setEditing] = useState<{
    item: ConversationResult;
    name: string;
  }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const request = JSON.stringify([query.trim(), content, revision]);
  const search = useEffectEvent(() =>
    invoke<ConversationResult[]>("search_conversations", {
      query: query.trim(),
      includeContent: content,
      checkouts: pi.mentionCheckouts(),
    }),
  );
  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(() => {
      void search().then(
        (results) => {
          if (!stale) setIndex({ request, results });
        },
        (failure: unknown) => {
          if (!stale)
            setIndex({
              request,
              results: [],
              error: errorText(failure, "Could not search conversations."),
            });
        },
      );
    }, 140);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [request]);
  const current = index?.request === request ? index : undefined;
  const visits = mode === "recent" ? visitedConversations() : null;
  const matches = (current?.results ?? []).filter(
    (item) =>
      (filter !== "active" || !item.archived) &&
      (filter !== "archived" || item.archived) &&
      (filter !== "pinned" || history.pins.includes(item.id)) &&
      (!visits || visits.includes(item.id)),
  );
  if (visits)
    matches.sort((a, b) => visits.indexOf(a.id) - visits.indexOf(b.id));
  const available = matches.filter((item) => item.available);
  const unavailable = matches.filter((item) => !item.available);
  const picked = matches.filter((item) => selected.includes(item.id));
  const selectedProjectMatches =
    picked.length > 0 &&
    picked.every(
      (item) =>
        item.available &&
        item.root &&
        item.mainRoot === pi.state.workspace?.mainRoot,
    );
  const canMutate = selectedProjectMatches && canChangeSession(pi.state);

  async function act(action: () => Promise<void>) {
    setError(undefined);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure, "Could not update the conversation."));
    } finally {
      setBusy(false);
    }
  }

  async function change(action: "archive" | "restore") {
    try {
      if (action === "archive") {
        const byCheckout = new Map<string, string[]>();
        for (const { id, root } of picked) {
          if (!root) continue;
          const ids = byCheckout.get(root);
          if (ids) ids.push(id);
          else byCheckout.set(root, [id]);
        }
        for (const [root, ids] of byCheckout) {
          const failure = await pi.archiveWorktreeSessions(root, ids);
          if (failure) throw new Error(failure);
        }
      } else {
        for (const { id, root } of picked) {
          if (!root) continue;
          const failure = await pi.changeSessionHistory(root, id, action);
          if (failure) throw new Error(failure);
        }
      }
      setSelected([]);
    } finally {
      setRevision((value) => value + 1);
    }
  }

  function select(id: string) {
    setSelected((previous) =>
      previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous, id],
    );
  }

  function openResult(item: ConversationResult) {
    return act(async () => {
      const target = item.archived ? null : conversationTarget(item);
      if (target) {
        await history.open(target);
      } else {
        setPreview({
          title: item.title,
          markdown: await readConversation({
            checkoutKey: item.checkoutKey,
            id: item.id,
          }),
        });
      }
    });
  }

  function resultDisabled(item: ConversationResult) {
    return (
      busy || (!item.archived && item.available && !canChangeSession(pi.state))
    );
  }

  async function restoreResult(item: ConversationResult) {
    if (!item.root) return;
    const failure = await pi.changeSessionHistory(
      item.root,
      item.id,
      "restore",
    );
    if (failure) throw new Error(failure);
    setRevision((value) => value + 1);
  }

  function renderRows(items: ConversationResult[]) {
    return (
      <HistoryResults
        items={items}
        pinned={history.pins}
        selected={manage ? selected : null}
        disabled={resultDisabled}
        canRestore={(item) =>
          item.archived &&
          item.available &&
          Boolean(item.root) &&
          item.mainRoot === pi.state.workspace?.mainRoot &&
          !busy &&
          canChangeSession(pi.state)
        }
        onOpen={(item) => void openResult(item)}
        onToggleSelection={select}
        onRestore={(item) => void act(() => restoreResult(item))}
      />
    );
  }

  const title =
    mode === "recent"
      ? "Recently visited conversations"
      : mode === "archived"
        ? "Archived conversations"
        : "Find conversations";
  return (
    <Modal
      open
      onClose={onClose}
      title={preview?.title ?? title}
      initialFocus="[data-history-search]"
      closeDisabled={busy}
      className="h-[min(42rem,calc(100%-2rem))] w-[min(45rem,calc(100%-2rem))]"
    >
      {preview ? (
        <HistoryPreview
          markdown={preview.markdown}
          copied={copied}
          busy={busy}
          error={error}
          backRef={previewBack}
          onBack={() => {
            setPreview(undefined);
            setCopied(false);
            setError(undefined);
            requestAnimationFrame(() => searchInput.current?.focus());
          }}
          onCopy={() =>
            void act(async () => {
              await navigator.clipboard.writeText(preview.markdown);
              setCopied(true);
            })
          }
        />
      ) : (
        <>
          <div className="space-y-2 border-b border-border p-3">
            <Input
              ref={searchInput}
              data-history-search
              type="search"
              aria-label="Search conversations"
              placeholder={
                content
                  ? "Search titles, projects, and messages…"
                  : "Search by title or project…"
              }
              value={query}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing)
                  return;
                const first = available[0] ?? unavailable[0];
                if (first && !resultDisabled(first)) {
                  event.preventDefault();
                  void openResult(first);
                }
              }}
              onChange={(event) => {
                setSelected([]);
                setQuery(event.target.value);
              }}
            />
            <HistoryFilters
              filter={filter}
              content={content}
              manage={manage}
              onFilterChange={(value) => {
                setSelected([]);
                setFilter(value);
              }}
              onContentChange={(value) => {
                setSelected([]);
                setContent(value);
              }}
              onManageChange={(value) => {
                setManage(value);
                setSelected([]);
                setEditing(undefined);
              }}
            />
            {manage && (
              <HistorySelectionActions
                matches={matches}
                selected={picked}
                ready={canMutate}
                busy={busy}
                pinned={history.pins}
                onSelect={setSelected}
                onRename={(item) => setEditing({ item, name: item.title })}
                onTogglePin={history.togglePin}
                onChangeArchive={change}
                run={act}
              />
            )}
            {editing && (
              <HistoryRenameForm
                name={editing.name}
                busy={busy}
                onNameChange={(name) => setEditing({ ...editing, name })}
                onCancel={() => setEditing(undefined)}
                onSave={() =>
                  void act(async () => {
                    await renameConversation(
                      {
                        checkoutKey: editing.item.checkoutKey,
                        id: editing.item.id,
                      },
                      editing.name,
                    );
                    setEditing(undefined);
                    void pi.refreshSessions();
                    setRevision((value) => value + 1);
                  })
                }
              />
            )}
          </div>
          <div
            className="min-h-0 flex-1 overflow-auto p-3"
            aria-busy={!current}
          >
            {error && <InlineError className="mb-2" message={error} />}
            {!current ? (
              <p role="status" className="p-2 text-sm text-muted-foreground">
                Searching…
              </p>
            ) : current.error ? (
              <InlineError
                message={current.error}
                action={{
                  label: "Retry",
                  onClick: () => setRevision((value) => value + 1),
                }}
              />
            ) : matches.length === 0 ? (
              <p role="status" className="p-2 text-sm text-muted-foreground">
                No conversations match.
              </p>
            ) : (
              <>
                {renderRows(available)}
                {unavailable.length > 0 && (
                  <section
                    aria-label="Removed or unavailable worktrees"
                    className="mt-3"
                  >
                    <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">
                      Removed or unavailable worktrees · Read only
                    </h3>
                    {renderRows(unavailable)}
                  </section>
                )}
              </>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
