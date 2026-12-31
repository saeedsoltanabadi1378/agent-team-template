import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Activity, BarChart3, Terminal, Sparkles, Gauge, Wrench, Settings, PanelLeftClose, PanelLeftOpen, FolderGit2, House, Search, ChevronDown } from "lucide-react";
import { InfoTip } from "./kit";
import { monitorItems } from "./live-layout.mjs";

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

// Monitor items by id; which ones show comes from monitorItems() (Home and Live: platform only).
const MONITOR: Record<string, readonly [string, React.ElementType]> = {
  home: ["Home", House],
  live: ["Live", Activity], // the canvas's pulse line
  report: ["Report", BarChart3],
  sessions: ["Sessions", Terminal],
};
const monitor = (platform: boolean) => monitorItems(platform).map((id) => [id, ...MONITOR[id]] as const);
const OTHER_GROUPS = [
  ["Workspace", [["projects", "Projects", FolderGit2]]],
  [
    "Optimize",
    [
      ["skills", "Skills", Sparkles],
      ["models", "Models", Gauge],
    ],
  ],
] as const;
const GROUPS = [["Monitor", monitor(false)], ...OTHER_GROUPS] as const;
// Platform mode: Home and Live lead the Monitor group.
const PLATFORM_GROUPS = [["Monitor", monitor(true)], ...OTHER_GROUPS] as const;

// The shortcut as this platform writes it, for the Search button.
const MOD_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

// The brand mark: an accent tile with a rising line.
function BrandMark() {
  return (
    <svg className="brand-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="8" />
      <path d="M8 18l4-8 4 6 4-4" />
    </svg>
  );
}

// Platform mode: the "Project" select (all projects + registered ones). Used in the sidebar and,
// where the sidebar has no room for it (icon rail, phones), in the Home page header.
// A native select dressed as the switcher button (folder icon, name, chevron); `hideLabel`
// keeps "Project" as its accessible name without showing it (the sidebar).
export function ProjectSelect({ id, project, projects, setProject, selectRef, className, hideLabel = false }: {
  id: string;
  project: string;
  projects: { id: string; name: string }[];
  setProject: (id: string) => void;
  selectRef?: React.Ref<HTMLSelectElement>;
  className?: string;
  hideLabel?: boolean;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        Project
      </label>
      <span className="project-select">
        <FolderGit2 size={16} aria-hidden="true" />
        <select id={id} ref={selectRef} value={projects.some((p) => p.id === project) ? project : ""} onChange={(e) => setProject(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
    </div>
  );
}

// Platform mode: opens the command palette; the only way in without a keyboard.
function SearchButton({ rail, openPalette }: { rail: boolean; openPalette: () => void }) {
  return (
    <button
      type="button"
      className="sidebar-item sidebar-search"
      aria-label="Search or run commands"
      aria-keyshortcuts="Control+K Meta+K"
      aria-haspopup="dialog"
      title={rail ? `Search or run commands (${MOD_KEY}+K)` : undefined}
      onClick={openPalette}
    >
      <Search size={16} aria-hidden="true" />
      <span className="sidebar-text">Search or run…</span>
      <kbd className="sidebar-text" aria-hidden="true">
        {MOD_KEY === "⌘" ? "⌘K" : "Ctrl K"}
      </kbd>
    </button>
  );
}

// Platform mode: which project Home is scoped to ("" = all). The select needs room, so the
// icon rail shows a button that opens the sidebar and moves focus to it.
function ProjectSwitcher({ project, projects, setProject, rail, canToggle, toggle }: {
  project: string;
  projects: { id: string; name: string }[];
  setProject: (id: string) => void;
  rail: boolean;
  canToggle: boolean;
  toggle: () => void;
}) {
  const select = useRef<HTMLSelectElement>(null);
  const [focusNext, setFocusNext] = useState(false);
  useEffect(() => {
    if (!focusNext || rail) return;
    select.current?.focus();
    setFocusNext(false);
  }, [focusNext, rail]);
  const name = projects.find((p) => p.id === project)?.name || "All projects";
  if (rail) {
    if (!canToggle) return null;
    return (
      <button
        type="button"
        className="sidebar-item"
        aria-label={"Project: " + name + ". Open the sidebar to change it"}
        title={"Project: " + name}
        onClick={() => {
          setFocusNext(true);
          toggle();
        }}
      >
        <FolderGit2 size={16} aria-hidden="true" />
      </button>
    );
  }
  return <ProjectSelect id="sidebar-project" className="sidebar-project" hideLabel project={project} projects={projects} setProject={setProject} selectRef={select} />;
}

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
  platform = false,
  project = "",
  projects = [],
  setProject = () => {},
  openPalette = () => {},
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
  // Platform mode (MISSION_PLATFORM=1): Home item, Search button (palette), project switcher, brand goes Home.
  platform?: boolean;
  project?: string;
  projects?: { id: string; name: string }[];
  setProject?: (id: string) => void;
  openPalette?: () => void;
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
        <button type="button" className="brand-btn" title={rail ? "Mission Control" : undefined} onClick={() => goto(platform ? "home" : "report")}>
          <BrandMark />
          <span className="sidebar-text">Mission Control</span>
        </button>
        {canToggle && (
          <button type="button" className="collapse-btn" aria-expanded={!rail} aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} title={rail ? "Expand sidebar" : "Collapse sidebar"} onClick={toggle}>
            <Toggle size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {platform && <ProjectSwitcher project={project} projects={projects} setProject={setProject} rail={rail} canToggle={canToggle} toggle={toggle} />}
      {platform && <SearchButton rail={rail} openPalette={openPalette} />}
      <nav className="sidebar-nav" aria-label="Views">
        {(platform ? PLATFORM_GROUPS : GROUPS).map(([group, items]) => (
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
