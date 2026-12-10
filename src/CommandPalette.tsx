import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { IconName } from "./Icon";
import { Icon } from "./Icon";

export interface PaletteCommand {
  id: string;
  label: string;
  // Second line of text, for example the account's SteamID64 or the current setting value.
  hint?: string;
  icon?: IconName;
  run: () => void;
}

// Ctrl+K palette. Type to filter the commands; arrow keys move, Enter runs, Escape or a click outside closes.
export function CommandPalette({ commands, onClose }: { commands: PaletteCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const matches = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return commands;
    return commands.filter((command) => {
      const haystack = `${command.label} ${command.hint ?? ""}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [commands, query]);

  // Typing changes the list, so the highlight goes back to the first match.
  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Keeps the highlighted row in view while the arrow keys move it.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function runAt(index: number) {
    const command = matches[index];
    if (!command) return;
    onClose();
    command.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (matches.length > 0) setActive((index) => (index + 1) % matches.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length > 0) setActive((index) => (index - 1 + matches.length) % matches.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      runAt(active);
    }
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Type a screen, account, or action"
          aria-label="Command palette search"
          aria-controls="palette-list"
          aria-activedescendant={matches[active] ? `palette-item-${matches[active].id}` : undefined}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoComplete="off"
        />
        {matches.length === 0 ? (
          <div className="palette-empty">No matches</div>
        ) : (
          <ul id="palette-list" className="palette-list" role="listbox" ref={listRef}>
            {matches.map((command, index) => (
              <li
                key={command.id}
                id={`palette-item-${command.id}`}
                data-index={index}
                role="option"
                aria-selected={index === active}
                className={`palette-item${index === active ? " active" : ""}`}
                onMouseMove={() => setActive(index)}
                onClick={() => runAt(index)}
              >
                {command.icon && <Icon name={command.icon} size={14} />}
                <span className="palette-label">{command.label}</span>
                {command.hint && <span className="palette-hint">{command.hint}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
