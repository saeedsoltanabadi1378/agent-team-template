import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Radar, BarChart3, Terminal, Sparkles, Gauge, Wrench, Settings, PanelLeftClose, PanelLeftOpen, FolderGit2 } from "lucide-react";
import { InfoTip } from "./kit";

// The app shell pieces: sidebar, page header, modal dialogs and overlay focus handling.

export function useMedia(query: string) {
  const subscribe = useCallback(
    (changed: () => void) => {
      const m = matchMedia(query);
      m.addEventListener("change", changed);
      return () => m.removeEventListener("change", changed);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}

// A native modal <dialog>: focus moves in, Escape or a backdrop click closes it,
// and focus returns to whatever opened it.
export function Modal({ onClose, className, children, ...rest }: React.ComponentProps<"dialog"> & { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => {
      d.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);
  // A drag that starts inside the dialog and ends on the backdrop is not a backdrop click.
  const pressed = useRef(false);
  return (
    <dialog
      {...rest}
      ref={ref}
      className={"modal " + (className || "")}
      onClose={onClose}
      onPointerDown={(e) => (pressed.current = e.target === e.currentTarget)}
      onClick={(e) => pressed.current && e.target === e.currentTarget && onClose()}
    >
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

// Same focus rules for the panels that only overlay the page at some widths
// (tablet sidebar flyout, list drawer).
// `fallback` receives focus on close when the panel was opened from inside the sidebar.
export function useOverlay(open: boolean, box: React.RefObject<HTMLElement | null>, onClose: () => void, fallback?: string) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const el = box.current;
    const trigger = document.activeElement as HTMLElement | null;
    if (!el?.contains(trigger)) el?.querySelector<HTMLElement>("button:not(:disabled), input, a[href]")?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("keydown", esc);
      // Don't steal focus if the user already moved somewhere else.
      const now = document.activeElement;
      if (now && now !== document.body && !el?.contains(now)) return;
      const back = (fallback && trigger?.closest(".sidebar") && document.querySelector<HTMLElement>(fallback)) || trigger;
      if (back?.isConnected && back !== document.body) back.focus();
      else document.getElementById("content")?.focus();
    };
  }, [open]);
}

// Whatever the shell wants in front of every page title (the list drawer button).
export const ShellLead = createContext<React.ReactNode>(null);

export function PageHeader({
  title,
  badge,
  actions,
  subtitle,
  meta,
}: {
  title: React.ReactNode;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  subtitle?: React.ReactNode;
  meta?: React.ReactNode;
}) {
  const lead = useContext(ShellLead);
  return (
    <header className="page-header">
      <div className="page-header-top">
        {lead}
        <h1 title={typeof title === "string" ? title : undefined}>{title}</h1>
        {subtitle && <InfoTip label={typeof title === "string" ? title : "Page"}>{subtitle}</InfoTip>}
        {badge}
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      {meta && <div className="meta-strip">{meta}</div>}
    </header>
  );
}

const GROUPS = [
  [
    "Monitor",
    [
      ["report", "Report", BarChart3],
      ["sessions", "Sessions", Terminal],
    ],
  ],
  ["Workspace", [["projects", "Projects", FolderGit2]]],
  [
    "Optimize",
    [
      ["skills", "Skills", Sparkles],
      ["models", "Models", Gauge],
    ],
  ],
] as const;

export function Sidebar({
  ref,
  view,
  rail,
  canToggle,
  toggle,
  goto,
  setup,
  setupPending,
  setupLabel,
  online,
  bell,
  openSettings,
}: {
  ref: React.Ref<HTMLElement>;
  view: string;
  rail: boolean; // icons only
  canToggle: boolean;
  toggle: () => void;
  goto: (v: string) => void;
  setup: boolean;
  setupPending: boolean;
  setupLabel?: string;
  online: boolean;
  bell: React.ReactNode;
  openSettings: () => void;
}) {
  const item = (id: string, name: string, Icon: React.ElementType, extra?: React.ReactNode) => (
    <button key={id} type="button" className="sidebar-item" aria-current={view === id ? "page" : undefined} title={rail ? name : undefined} onClick={() => goto(id)}>
      <Icon size={16} aria-hidden="true" />
      <span className="sidebar-text">{name}</span>
      {extra}
    </button>
  );
  const Toggle = rail ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside ref={ref} className="sidebar" aria-label="Sidebar">
      <div className="sidebar-head">
        <button type="button" className="brand-btn" title={rail ? "Mission Control" : undefined} onClick={() => goto("report")}>
          <Radar size={20} aria-hidden="true" />
          <span className="sidebar-text">Mission Control</span>
        </button>
        {canToggle && (
          <button type="button" className="collapse-btn" aria-expanded={!rail} aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} title={rail ? "Expand sidebar" : "Collapse sidebar"} onClick={toggle}>
            <Toggle size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <nav className="sidebar-nav" aria-label="Views">
        {GROUPS.map(([group, items]) => (
          <div key={group} className="sidebar-group" role="group" aria-label={group}>
            <div className="sidebar-group-label" aria-hidden="true">
              {group}
            </div>
            {items.map(([id, name, Icon]) => item(id, name, Icon))}
          </div>
        ))}
      </nav>
      {setup && <div className="sidebar-setup">{item("setup", setupLabel || "Set up", Wrench, setupPending && <i className="setup-dot" aria-hidden="true" />)}</div>}
      <div className="sidebar-foot">
        <div className={"live " + (online ? "on" : "off")} role="status" title={online ? "Updating every 2 seconds" : "Lost connection to the local server"}>
          <i aria-hidden="true" />
          <span className="sidebar-text">{online ? "Live" : "Reconnecting…"}</span>
        </div>
        {bell}
        <button type="button" className="sidebar-item" title={rail ? "Settings" : undefined} onClick={openSettings}>
          <Settings size={16} aria-hidden="true" />
          <span className="sidebar-text">Settings</span>
        </button>
      </div>
    </aside>
  );
}
