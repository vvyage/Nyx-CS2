import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { Account, DisplayStatus, LoginStart, UpdateStatus } from "./types";
import { formatDuration } from "./status";
import logo from "./assets/logo.png";
import { Starfield } from "./Starfield";
import { Icon, RestrictedIcon, type IconName } from "./Icon";

// A titled group of related controls in the account panel.
export function Section({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <section className="sec">
      <div className="sec-head">
        <Icon name={icon} size={14} />
        <span>{title}</span>
      </div>
      {children}
    </section>
  );
}

// Settings: title and one-line description at the top of the selected section.
export function SettingsPaneHead({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <div className="pane-head">
      <div className="pane-title">
        <Icon name={icon} size={15} />
        <h3>{title}</h3>
      </div>
      <p>{text}</p>
    </div>
  );
}

// Rounded card that groups related settings; each SettingItem is one row.
export function SettingCard({ children }: { children: ReactNode }) {
  return <div className="set-card">{children}</div>;
}

// One setting: icon, title and hint on the left, the control on the right.
// wide puts the control on its own line under the text, for sliders and key fields.
export function SettingItem({
  icon,
  title,
  hint,
  wide,
  children,
}: {
  icon: IconName;
  title: ReactNode;
  hint?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`set-item${wide ? " wide" : ""}`}>
      <span className="set-icon">
        <Icon name={icon} size={15} />
      </span>
      <div className="set-text">
        <span className="set-title">{title}</span>
        {hint && <span className="set-hint">{hint}</span>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

// On/off switch. The label is the accessible name, since the row title is not inside the button.
export function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`switch${checked ? " on" : ""}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" />
    </button>
  );
}

// Duration of the left-to-right wipe when a window opens.
const WIPE_MS = 320;

const SHOWN_CLIP = "inset(0 0 0 0)";
const HIDDEN_CLIP = "inset(0 100% 0 0)";

// Wipes the whole window (box and content) from left to right. Opening reveals it from the
// left edge; closing hides it back toward the left. The window is opaque (dark base colour), so
// the clipped area shows that colour, not the desktop.
function playWipe(win: HTMLElement, open: boolean): Promise<void> {
  const anim = win.animate(
    [{ clipPath: open ? HIDDEN_CLIP : SHOWN_CLIP }, { clipPath: open ? SHOWN_CLIP : HIDDEN_CLIP }],
    { duration: WIPE_MS, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "forwards" },
  );
  return anim.finished.then(
    () => undefined,
    () => undefined,
  );
}

// Window chrome shared by the main window and the account panel: a slim title bar on top.
// A locked title bar cannot drag its window (used by the attached panel), and the panel
// has no minimize button.
// The window is wiped in from left to right when it mounts, and wiped out the same way
// in reverse when the main process asks it to close.
export function Frame({
  children,
  title = "Nyx",
  draggable = true,
  minimizable = true,
  closable = true,
  showVersion = false,
  groupDrag = false,
  boxed = false,
  maximizable = false,
  onLock,
}: {
  children: ReactNode;
  title?: string;
  draggable?: boolean;
  minimizable?: boolean;
  closable?: boolean;
  showVersion?: boolean;
  // Dragging the title bar moves the main window, and with it every attached window.
  groupDrag?: boolean;
  // Shows the frame as a centred box inside the full-size window (the vault screens).
  boxed?: boolean;
  // Adds a maximize button, double-click on the title bar to maximize, and F11 for fullscreen.
  // Only the dashboard passes it.
  maximizable?: boolean;
  // Adds a lock button to the title bar. Only the dashboard passes it.
  onLock?: () => void;
}) {
  const windowRef = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const dragPoint = useRef<{ x: number; y: number } | null>(null);
  // Maximize is off in the vault box, which is a fixed size.
  const canMaximize = maximizable && !boxed;
  // The dashboard title bar drags through the pointer path too: Electron's native drag region
  // never sends double-clicks to the page, so the double-click needs the pointer path.
  const pointerDrag = groupDrag || canMaximize;

  function toggleMaximize() {
    window.sah
      .toggleMaximize()
      .then(setMaximized)
      .catch(() => undefined);
  }

  function toggleFullscreen() {
    window.sah.toggleFullscreen().catch(() => undefined);
  }

  function onTitleDoubleClick(event: ReactMouseEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest(".window-controls")) return;
    toggleMaximize();
  }

  // Group drag: sends the pointer movement to the main process, which moves the main window.
  // The attached windows follow through its move event.
  function onGroupPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    // Pointer capture would retarget the click away from the window buttons, so they are skipped.
    if ((event.target as HTMLElement).closest(".window-controls")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragPoint.current = { x: event.screenX, y: event.screenY };
  }
  function onGroupPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const last = dragPoint.current;
    if (!last) return;
    // Whole pixels; the remainder stays in the anchor so the drag does not drift.
    const dx = Math.round(event.screenX - last.x);
    const dy = Math.round(event.screenY - last.y);
    if (dx === 0 && dy === 0) return;
    dragPoint.current = { x: last.x + dx, y: last.y + dy };
    window.sah.moveWindowGroup(dx, dy).catch(() => undefined);
  }
  function onGroupPointerUp(event: ReactPointerEvent<HTMLElement>) {
    dragPoint.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  useEffect(() => {
    if (!showVersion) return;
    window.sah
      .getAppVersion()
      .then(setVersion)
      .catch(() => undefined);
  }, [showVersion]);

  // Keeps the maximize button in step with the window, and maps F11 to fullscreen.
  useEffect(() => {
    if (!canMaximize) return;
    const offMaximize = window.sah.onMaximizeChange(setMaximized);
    function onKey(event: KeyboardEvent) {
      if (event.key !== "F11" || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      toggleFullscreen();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      offMaximize();
      document.removeEventListener("keydown", onKey);
    };
  }, [canMaximize]);

  useEffect(() => {
    const el = windowRef.current;
    if (!el) return;
    let cancelled = false;
    // Shrinks the main window to the vault box first (only the vault gate is boxed), then shows
    // it, so the window never appears at dashboard size. IPC calls run in order.
    const sized = boxed ? window.sah.setMainBoxed(true).catch(() => undefined) : Promise.resolve();
    sized
      .then(() => window.sah.revealWindow())
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) void playWipe(el, true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className={boxed ? "window boxed" : "window"} ref={windowRef}>
      <header
        className={pointerDrag ? "titlebar group-drag" : draggable ? "titlebar" : "titlebar locked"}
        onPointerDown={pointerDrag ? onGroupPointerDown : undefined}
        onPointerMove={pointerDrag ? onGroupPointerMove : undefined}
        onPointerUp={pointerDrag ? onGroupPointerUp : undefined}
        onPointerCancel={pointerDrag ? onGroupPointerUp : undefined}
        onDoubleClick={canMaximize ? onTitleDoubleClick : undefined}
      >
        <div className="titlebar-brand">
          <img className="titlebar-logo" src={logo} alt="" />
          <span>{title}</span>
          {version && <span className="titlebar-version">v{version}</span>}
        </div>
        <div className="window-controls">
          {onLock && (
            <button className="window-btn" title="Lock vault (Ctrl+L)" aria-label="Lock vault" onClick={onLock}>
              <Icon name="lock" size={12} />
            </button>
          )}
          {minimizable && (
            <button
              className="window-btn"
              title="Minimize"
              aria-label="Minimize"
              onClick={() => window.sah.minimizeWindow()}
            >
              <Icon name="minus" size={12} />
            </button>
          )}
          {canMaximize && (
            <button
              className="window-btn"
              title={maximized ? "Restore (double-click title bar)" : "Maximize (double-click title bar)"}
              aria-label={maximized ? "Restore" : "Maximize"}
              onClick={toggleMaximize}
            >
              <Icon name="maximize" size={12} />
            </button>
          )}
          {closable && (
            <button
              className="window-btn close"
              title="Close"
              aria-label="Close"
              onClick={() => window.sah.closeWindow()}
            >
              <Icon name="x" size={12} />
            </button>
          )}
        </div>
      </header>
      <div className="content">
        <Starfield />
        {children}
      </div>
    </div>
  );
}

// Update button for the toolbar and the unlock screen. Renders nothing unless an update is
// found or downloaded. Available: download. Downloaded: restart and install.
export function UpdateButton({ onError }: { onError?: (message: string) => void }) {
  const [update, setUpdate] = useState<UpdateStatus>({ state: "idle", version: null, percent: 0 });

  useEffect(() => {
    window.sah.getUpdateStatus().then(setUpdate).catch(() => undefined);
    return window.sah.onUpdateStatus(setUpdate);
  }, []);

  async function clicked() {
    try {
      if (update.state === "downloaded") {
        await window.sah.installUpdate();
        return;
      }
      await window.sah.downloadUpdate();
    } catch (e) {
      onError?.(errorText(e));
    }
  }

  if (update.state === "available") {
    return (
      <button className="update-btn" onClick={clicked} title={`Download Nyx ${update.version}`}>
        <Icon name="download" size={14} />
        Update to {update.version}
      </button>
    );
  }
  if (update.state === "downloading") {
    return (
      <button className="update-btn" disabled title="Downloading the update">
        <Icon name="download" size={14} />
        Downloading {update.percent}%
      </button>
    );
  }
  if (update.state === "downloaded") {
    return (
      <button className="update-btn" onClick={clicked} title="Close Nyx and install the update">
        <Icon name="rotateCcw" size={14} />
        Restart to update
      </button>
    );
  }
  return null;
}

export function isClear(status: DisplayStatus): boolean {
  return status.kind === "expired" || status.kind === "clear";
}

// Why Sign in is unavailable for an account, or null when it is available.
export function signInBlock(account: Account): string | null {
  if (account.steamSignedIn) return "Steam is already signed in as this account.";
  if (!account.steam) return "Steam does not list this account on this machine.";
  if (!account.steam.rememberPassword) {
    return "Steam does not remember this account's password. Sign in once manually with 'Remember my password'.";
  }
  return null;
}

// Short text shown on the card beside a disabled Sign in button, or null when none is needed.
// The full reason from signInBlock is kept as the button's tooltip.
export function signInHint(account: Account): string | null {
  if (account.steamSignedIn) return null;
  if (!account.steam) return null;
  if (!account.steam.rememberPassword) return "Needs Remember my password";
  return null;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function Avatar({ url, name, size }: { url: string | null; name: string; size: "sm" | "lg" }) {
  if (url) {
    return <img className={`avatar ${size}`} src={url} alt="" />;
  }
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return <span className={`avatar ${size} fallback`}>{initial}</span>;
}

// Summary count in the toolbar, e.g. "1 cooldown".
export function Count({
  icon,
  value,
  label,
  tone,
}: {
  icon: IconName | "cooldown";
  value: number;
  label: string;
  tone: "warn" | "ok" | "muted";
}) {
  return (
    <div className={`count ${tone}`}>
      {icon === "cooldown" ? <RestrictedIcon size={14} /> : <Icon name={icon} size={14} />}
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

// Small status chip on a card: Steam, saved login.
export function Badge({
  icon,
  label,
  state,
  title,
}: {
  icon: IconName;
  label: string;
  state: "on" | "off" | "active";
  title?: string;
}) {
  return (
    <span className={`badge ${state}`} title={title}>
      <Icon name={icon} size={12} />
      {label}
    </span>
  );
}

// Message shown while a sign-in waits for a Steam Guard code the user must type.
export function guardNotice(start: LoginStart): string {
  if (!start.guards.includes("EmailCode")) return "Enter the code from your Steam mobile app.";
  const ask = "Enter the Steam Guard code from the email Steam sent.";
  return start.mailNote ? `${start.mailNote} ${ask}` : ask;
}

// The "now" used for status checks. It changes only when a stored cooldown ends (plus the
// accounts list changing), so cards are not re-rendered every second. Countdown text ticks
// on its own (see Countdown).
export function useCooldownClock(accounts: Account[]): Date {
  const [tick, setTick] = useState(0);
  const now = useMemo(() => new Date(), [accounts, tick]);
  useEffect(() => {
    const current = Date.now();
    let next = Infinity;
    for (const account of accounts) {
      const expires = account.cooldown?.expiresAt;
      const until = expires ? Date.parse(expires) : NaN;
      if (Number.isFinite(until) && until > current && until < next) next = until;
    }
    if (next === Infinity) return;
    // setTimeout tops out near 24.8 days. A longer wait fires early and reschedules.
    const delay = Math.min(next - current + 50, 2147483647);
    const timer = window.setTimeout(() => setTick((value) => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [accounts, tick]);
  return now;
}

// Remaining time until a date, redrawn every second. Only this span re-renders.
export function Countdown({ until }: { until: Date }) {
  const [current, setCurrent] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setCurrent(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatDuration(until.getTime() - current)}</>;
}

export function Pill({ status }: { status: DisplayStatus }) {
  if (status.kind === "blocked") {
    return (
      <span className="pill warn">
        <RestrictedIcon size={14} />
        <Countdown until={status.until} />
      </span>
    );
  }
  if (isClear(status)) {
    return (
      <span className="pill ok">
        <Icon name="check" size={12} />
        None
      </span>
    );
  }
  return (
    <span className="pill muted">
      <Icon name="help" size={12} />
      Unknown
    </span>
  );
}

export function DetailStatus({ status }: { status: DisplayStatus }) {
  if (status.kind === "blocked") {
    return (
      <>
        <span className="detail-main warn-text">
          <Countdown until={status.until} /> left
        </span>
        <span className="detail-sub">Until {status.until.toLocaleString()}</span>
      </>
    );
  }
  if (status.kind === "expired") {
    return (
      <>
        <span className="detail-main ok-text">None</span>
        <span className="detail-sub">Expired {status.until.toLocaleString()}</span>
      </>
    );
  }
  if (status.kind === "clear") {
    return (
      <>
        <span className="detail-main ok-text">None</span>
        <span className="detail-sub">No matchmaking data on this account</span>
      </>
    );
  }
  return (
    <>
      <span className="detail-main muted">Unknown</span>
      <span className="detail-sub">{status.detail}</span>
    </>
  );
}
