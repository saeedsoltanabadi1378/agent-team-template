import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronRight, FolderGit2, House, Search, Terminal } from "lucide-react";
import { Modal } from "./shell";
import { groupCommands, optionDomId, rankCommands } from "./home-data.mjs";

// Ctrl/Cmd+K (or the sidebar's Search button) in platform mode: a combobox over every view,
// project, recent session and action. ↑/↓ move, Enter runs, Escape closes (the native dialog),
// the mouse picks too. Results come in labelled sections; an option's name is just its label.

export type Command = { id: string; label: string; group: string; keywords?: string; run: () => void };

const LIMIT = 50;
// The tile in front of each row, by section (decorative; the label carries the meaning).
const GROUP_ICONS: Record<string, React.ElementType> = { "Go to": ArrowRight, Actions: Search, Projects: FolderGit2, "Show on Home": House, "Recent sessions": Terminal };

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const sections = groupCommands(rankCommands(commands, query, LIMIT));
  const flat: Command[] = sections.flatMap((s) => s.items); // visual order = arrow-key order
  const current = Math.min(active, flat.length - 1);
  const activeId = current >= 0 ? optionDomId(flat[current].id) : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  // Close first so the dialog hands focus back, then run (which may open another dialog or move focus).
  const choose = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      return onClose();
    }
    const n = flat.length;
    const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (move && n) {
      e.preventDefault();
      setActive((current + move + n) % n);
    } else if (e.key === "Home" && n && !query) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End" && n && !query) {
      e.preventDefault();
      setActive(n - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(flat[current]);
    }
  };
  let index = 0;
  return (
    <Modal className="palette" aria-label="Search and commands" onClose={onClose}>
      <label className="palette-input">
        <Search size={18} aria-hidden="true" />
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-label="Type a command, view, project or session"
          aria-expanded={flat.length > 0}
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          placeholder="Go to a view, project or session…"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={keys}
        />
        <kbd aria-hidden="true">esc</kbd>
      </label>
      <div ref={list} id="palette-list" className="palette-list" role="listbox" aria-label="Commands">
        {sections.map((s, g) => (
          <div key={s.group} role="group" aria-labelledby={"palette-group-" + g} className="palette-section">
            <div id={"palette-group-" + g} role="presentation" className="palette-group">
              {s.group}
            </div>
            {s.items.map((c) => {
              const i = index++;
              const Icon = GROUP_ICONS[c.group] || ChevronRight;
              return (
                <div
                  key={c.id}
                  id={optionDomId(c.id)}
                  role="option"
                  aria-selected={i === current}
                  onMouseMove={() => i !== current && setActive(i)}
                  // Keep focus in the input; the click runs the command.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(c)}
                >
                  <span className="palette-icon" aria-hidden="true">
                    <Icon size={16} />
                  </span>
                  <span className="palette-label">{c.label}</span>
                  {i === current && <kbd aria-hidden="true">↵</kbd>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {!flat.length && <p className="empty-line palette-empty">No matches for “{query.trim()}”.</p>}
      {/* Always mounted, so screen readers hear the count change as you type. */}
      <p className="sr-only" role="status">
        {flat.length ? `${flat.length} ${flat.length === 1 ? "result" : "results"}` : "No matches"}
      </p>
      <div className="palette-help" aria-hidden="true">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>↵</kbd> run
        </span>
        <span className="palette-help-end">
          <kbd>esc</kbd> close
        </span>
      </div>
    </Modal>
  );
}
