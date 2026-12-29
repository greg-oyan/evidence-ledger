"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";

export type CommandEntry = {
  id: string;
  label: string;
  keywords?: string;
  shortcut?: string;
  detail?: ReactNode;
  disabled?: boolean;
  action: () => void;
};

export const LANDING_COMMANDS = [
  { id: "demo", label: "Watch the free demo", keywords: "synthetic sample replay" },
  { id: "sample", label: "Load synthetic sample", keywords: "example" },
  { id: "editor", label: "Jump to document editor", keywords: "paste textarea" },
  { id: "rubric", label: "Open Rubric v1.0", keywords: "scoring" },
] as const;

export const LANDING_COMMAND_PARAM = "ux-command";
export type LandingCommand = (typeof LANDING_COMMANDS)[number]["id"];

const HIDE_KEYBOARD_HINTS = "(width < 768px), (hover: none), (pointer: coarse)";

function subscribeToKeyboardHints(onChange: () => void) {
  const media = window.matchMedia(HIDE_KEYBOARD_HINTS);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function canShowKeyboardHints() {
  return !window.matchMedia(HIDE_KEYBOARD_HINTS).matches;
}

export function useCommandShortcuts() {
  const [dialog, setDialog] = useState<"palette" | "shortcuts" | null>(null);
  const showKeyboardHints = useSyncExternalStore(subscribeToKeyboardHints, canShowKeyboardHints, () => false);
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      const blocked = document.querySelector("dialog[open]:not([data-command-dialog])");
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!blocked) setDialog("palette");
      } else if (event.key === "?" && !event.metaKey && !event.ctrlKey && canShowKeyboardHints()) {
        const target = event.target;
        if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select"))) return;
        event.preventDefault();
        if (!blocked) setDialog("shortcuts");
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
  return [dialog === "shortcuts" && !showKeyboardHints ? null : dialog, setDialog, showKeyboardHints] as const;
}

export function AccuracyCommands() {
  const router = useRouter();
  const [dialog, setDialog, showKeyboardHints] = useCommandShortcuts();
  if (dialog === "shortcuts") {
    return <KeyboardShortcuts onClose={() => setDialog((current) => current === "shortcuts" ? null : current)} />;
  }
  if (dialog !== "palette") return null;
  return <CommandPalette onClose={() => setDialog((current) => current === "palette" ? null : current)} entries={[
    ...LANDING_COMMANDS.map((command) => ({
      ...command,
      action: () => router.push(`/?${LANDING_COMMAND_PARAM}=${command.id}`),
    })),
    { id: "accuracy", label: "View Accuracy page", keywords: "evaluation", action: () => {} },
    ...(showKeyboardHints ? [{ id: "shortcuts", label: "Keyboard shortcuts", shortcut: "?", action: () => setDialog("shortcuts") }] : []),
  ]} />;
}

function matches(query: string, label: string) {
  const words = label.toLowerCase().split(/\s+/);
  return query.toLowerCase().trim().split(/\s+/).every((term) => words.some((word) => {
    let matched = 0;
    for (const letter of word) {
      if (letter === term[matched]) matched++;
    }
    return matched === term.length;
  }));
}

const DIALOG_STYLE = "m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-xl border border-primary/50 bg-surface p-4 text-foreground backdrop:bg-black/70";
const CLOSE_STYLE = "min-h-[44px] rounded px-2 text-sm text-muted hover:text-foreground";

export function CommandPalette({ entries, onClose }: { entries: CommandEntry[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const listboxId = `${headingId}-results`;
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const results = entries.filter(({ label, keywords }) => matches(query, `${label} ${keywords ?? ""}`));
  const enabled = results.filter(({ disabled }) => !disabled);
  const activeIndex = Math.min(selected, enabled.length - 1);
  const current = enabled[activeIndex];

  useEffect(() => {
    dialog.current?.showModal();
    input.current?.focus();
  }, []);

  function select(entry: CommandEntry) {
    dialog.current?.close();
    entry.action();
  }

  return (
    <dialog ref={dialog} data-command-dialog className={DIALOG_STYLE} aria-labelledby={headingId} onClose={onClose}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold">Command palette</h2>
        <button type="button" onClick={() => dialog.current?.close()} className={CLOSE_STYLE}>Close</button>
      </div>
      <label className="sr-only" htmlFor={`${headingId}-query`}>Search actions and claims</label>
      <input ref={input} id={`${headingId}-query`} value={query} placeholder="Search actions and claims…"
        role="combobox" aria-autocomplete="list" aria-expanded={results.length > 0} aria-controls={listboxId}
        aria-activedescendant={current ? `${listboxId}-${current.id}` : undefined}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
        onKeyDown={(event) => {
          if (!enabled.length) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length;
            setSelected(next);
            window.document.getElementById(`${listboxId}-${enabled[next].id}`)?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter" && current) {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            select(current);
          }
        }}
        className="mb-3 w-full rounded border border-border-subtle bg-background p-3 text-sm placeholder:text-muted" />
      <ul id={listboxId} role="listbox" aria-label="Matching actions and claims" hidden={!results.length} className="space-y-1">
        {results.map((entry) => (
          <li key={entry.id} id={`${listboxId}-${entry.id}`} role="option" aria-selected={current === entry} aria-disabled={entry.disabled}
            className={`flex min-h-[44px] w-full items-start justify-between gap-2 rounded border px-3 py-2 text-left text-sm ${entry.disabled ? "opacity-50" : "cursor-pointer hover:border-primary/50"} ${current === entry ? "border-primary/50 bg-primary/10" : "border-transparent"}`}
            onClick={() => { if (!entry.disabled) select(entry); }}>
            <span className="min-w-0 break-words">{entry.label}{entry.detail}</span>
            <kbd className="keyboard-hint shrink-0 text-xs text-muted">{entry.shortcut ?? "Enter"}</kbd>
          </li>
        ))}
      </ul>
      {!results.length && <p role="status" className="px-2 py-3 text-sm text-muted">No matching actions or claims. Try a different search.</p>}
    </dialog>
  );
}

export function KeyboardShortcuts({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog ref={dialog} data-command-dialog className={DIALOG_STYLE} aria-labelledby={headingId} onClose={onClose}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold">Keyboard shortcuts</h2>
        <button type="button" onClick={() => dialog.current?.close()} className={CLOSE_STYLE}>Close</button>
      </div>
      <dl className="divide-y divide-border-subtle text-sm">
        {[
          ["Ctrl/Cmd+K", "Open the command palette"],
          ["?", "Open this shortcut sheet"],
          ["Esc", "Close a dialog or source card"],
          ["Enter/Space", "Expand or collapse the focused claim"],
        ].map(([key, meaning]) => (
          <div className="flex items-baseline justify-between gap-3 py-3" key={key}>
            <dt className="shrink-0 text-primary"><kbd>{key}</kbd></dt>
            <dd>{meaning}</dd>
          </div>
        ))}
      </dl>
    </dialog>
  );
}
