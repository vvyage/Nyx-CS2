import { useEffect, useMemo, useRef, useState } from "react";
import type { Account, AppSettings, Cs2TabId, CooldownProgress, DataFolderInfo, LoginStart, MailGuardCode, SavedMail, SignupCredentials, SignupMode, VaultStatus } from "./types";
import { presetForEmail } from "./mailPresets";
import { ACCENT_PRESETS, BACKGROUND_PRESETS, DEFAULT_ACCENT, DEFAULT_BACKGROUND, UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP, applyAppearance } from "./appearance";
import { displayStatus } from "./status";
import { VaultReset, VaultSetup, VaultUnlock } from "./Vault";
import { AccountDrawer } from "./AccountPanel";
import { ProfileCard } from "./ProfileCard";
import { Cs2Window, cs2TabFrom } from "./Cs2Window";
import { Avatar, Badge, Count, Frame, Pill, SettingCard, SettingItem, SettingsPaneHead, Switch, UpdateButton, errorText, guardNotice, isClear, signInBlock, signInHint, useCooldownClock } from "./shared";
import { Icon, type IconName } from "./Icon";
import { copyToClipboard } from "./clipboard";
import { CommandPalette, ShortcutsDialog, type PaletteCommand } from "./CommandPalette";

// The same bundle serves the main window and the CS2 settings window (?cs2=<id>).
const params = new URLSearchParams(window.location.search);
const cs2Id = params.get("cs2");

// Shown over the add card while a Steam sign-in runs. A Steam Guard email can add a wait of up to a minute.
const SIGNING_IN_MESSAGE = "Signing in to Steam. This can take up to a minute.";
const SIGNUP_NEXT_STEP =
  "Next: open Steam, sign in to this account, and tick 'Remember my password'.";
// Toolbar notices clear after NOTICE_MS, or longer for long text (noticeDuration). The last
// NOTICE_FADE_MS of that is a fade out.
const NOTICE_MS = 3500;
const NOTICE_FADE_MS = 300;
const NOTICE_MAX_MS = 9000;

// Reading time for a notice: at least NOTICE_MS, plus time for each character past the short ones.
function noticeDuration(text: string): number {
  return Math.min(NOTICE_MAX_MS, Math.max(NOTICE_MS, 2000 + text.length * 35));
}

export function App() {
  // Colors come from the saved settings. Every Nyx window applies them, so the CS2 window matches.
  useEffect(() => {
    window.sah.getSettings().then((saved) => applyAppearance(saved)).catch(() => undefined);
  }, []);
  if (cs2Id) {
    return (
      <Frame title="CS2 settings">
        <Cs2Window initialId={cs2Id} initialTab={cs2TabFrom(params.get("tab"))} />
      </Frame>
    );
  }
  return <MainApp />;
}

// Time for the frame to grow from the vault box to the full window. Matches the .window transition.
const GROW_MS = 320;
// Minimum gap between activity reports to the main process. Well under the 15 min idle limit.
const ACTIVITY_REPORT_MS = 30 * 1000;

// Shows the vault setup or unlock screen until the vault is open, then the dashboard.
// The vault screens are a centred box. Unlocking grows the box to the full window (CSS transition),
// then the dashboard replaces the vault screen.
function MainApp() {
  const [vault, setVault] = useState<VaultStatus | null>(null);
  // False while the vault screens are shown as a box. Set on unlock to start the grow.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    window.sah.vaultStatus().then(setVault).catch(() => setVault({ exists: true, unlocked: false }));
  }, []);

  // The main process can lock the vault itself (idle, screen lock, sleep) or the user can press Ctrl+L.
  // Return to the unlock screen and shrink the window back to the box. The Frame is reused rather than
  // remounted on lock, so its mount-time resize does not run; the resize has to be requested here.
  useEffect(() => {
    return window.sah.onVaultLocked(() => {
      window.sah.setMainBoxed(true).catch(() => undefined);
      setExpanded(false);
      setVault({ exists: true, unlocked: false });
    });
  }, []);

  // Input restarts the idle countdown in the main process. Reports are throttled to one per 30 s.
  const unlocked = vault?.unlocked === true;
  useEffect(() => {
    if (!unlocked) return;
    let last = 0;
    const report = () => {
      const now = Date.now();
      if (now - last < ACTIVITY_REPORT_MS) return;
      last = now;
      window.sah.reportActivity().catch(() => undefined);
    };
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const name of events) window.addEventListener(name, report, { passive: true });
    report();
    return () => {
      for (const name of events) window.removeEventListener(name, report);
    };
  }, [unlocked]);

  function onVaultOpened(status: VaultStatus) {
    if (!status.unlocked) return setVault(status);
    // The window grows to dashboard size at once; the box stays centred and CSS grows it to fill.
    window.sah.setMainBoxed(false).catch(() => undefined);
    setExpanded(true);
    window.setTimeout(() => setVault(status), GROW_MS);
  }

  if (!vault) return <Frame showVersion boxed><div className="gate" /></Frame>;
  if (!vault.exists) {
    return (
      <Frame showVersion boxed={!expanded}>
        <VaultSetup onDone={onVaultOpened} />
      </Frame>
    );
  }
  if (!vault.unlocked) {
    return (
      <Frame showVersion boxed={!expanded}>
        <VaultUnlock onDone={onVaultOpened} helloEnabled={vault.helloEnabled === true} />
      </Frame>
    );
  }
  if (vault.resetRequired) {
    return (
      <Frame showVersion boxed={!expanded}>
        <VaultReset onDone={onVaultOpened} />
      </Frame>
    );
  }
  return (
    <Frame showVersion maximizable onLock={lockVault}>
      <Dashboard />
    </Frame>
  );
}

// Locks the vault from the title bar or Ctrl+L. The main process sends vault:locked, which shows the unlock screen.
function lockVault() {
  window.sah.vaultLock().catch((e: unknown) => console.warn("Lock failed", e));
}

// Local date and time to the second, for the mail code list. clock24 picks 24-hour or 12-hour time.
function formatMailTime(ms: number, clock24: boolean): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: !clock24,
  });
}

// Time of day for the progress log, in the chosen clock format.
function formatLogTime(ms: number, clock24: boolean): string {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: clock24 ? "h23" : "h12",
  });
}

// How many of the newest Steam Guard codes the mail codes section lists.
const MAIL_CODES_SHOWN = 3;
// Settings that have a custom color picker and a live preview while it is dragged.
type ColorKey = "accentColor" | "backgroundColor";
const CLOCK24_KEY = "nyx.clock24";
// Sections of the Settings page, shown in the left rail in this order.
type SettingsTab = "general" | "appearance" | "security" | "data" | "accounts";
const SETTINGS_TABS: { id: SettingsTab; label: string; icon: IconName }[] = [
  { id: "general", label: "General", icon: "sliders" },
  { id: "appearance", label: "Appearance", icon: "palette" },
  { id: "security", label: "Security", icon: "shield" },
  { id: "data", label: "Data", icon: "folder" },
  { id: "accounts", label: "Accounts", icon: "users" },
];

function rank(status: ReturnType<typeof displayStatus>): number {
  if (status.kind === "blocked") return 0;
  if (status.kind === "unknown") return 1;
  return 2;
}

function Dashboard() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const now = useCooldownClock(accounts);
  // The account shown in the drawer beside the account list, or null when none is selected.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The toolbar notice fades out and clears after NOTICE_MS. The last NOTICE_FADE_MS are the fade.
  const [noticeFading, setNoticeFading] = useState(false);
  // While the cursor is on the notice it stays put and brightens. The timer starts again on leave.
  const [noticeHover, setNoticeHover] = useState(false);
  useEffect(() => {
    if (!error && !notice) return;
    if (noticeHover) return;
    const ms = noticeDuration([error, notice].filter(Boolean).join(" "));
    setNoticeFading(false);
    const fade = window.setTimeout(() => setNoticeFading(true), ms - NOTICE_FADE_MS);
    const clear = window.setTimeout(() => {
      setError(null);
      setNotice(null);
    }, ms);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(clear);
    };
  }, [error, notice, noticeHover]);
  const [busy, setBusy] = useState(false);
  // A sync or full cooldown check was requested and is waiting in the main process queue, or running.
  // Its button stays usable so another click is ignored rather than refused.
  const [syncPending, setSyncPending] = useState(false);
  const [refreshPending, setRefreshPending] = useState(false);
  // Height of the progress log in px, set by dragging it. Null uses the default height.
  const [logHeight, setLogHeight] = useState<number | null>(null);
  // The card whose CS2 options menu is open, or null.
  const [cs2MenuId, setCs2MenuId] = useState<string | null>(null);
  // Add-account card: closed by default, with a sign-in tab and a create tab.
  const [profileOpen, setProfileOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  // Windows Hello unlock state for the settings row. Null until the vault status loads.
  const [helloOn, setHelloOn] = useState<boolean | null>(null);
  // null until checked. False when this PC does not support Windows Hello.
  const [helloSupported, setHelloSupported] = useState<boolean | null>(null);
  const [helloPending, setHelloPending] = useState(false);
  // Ctrl+K command palette. Dashboard unmounts on lock, which closes it.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Ctrl+/ keyboard shortcut list.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Where the data lives, and the folder picked for a move that the user has not confirmed yet.
  const [dataFolder, setDataFolder] = useState<DataFolderInfo | null>(null);
  const [dataMoveTarget, setDataMoveTarget] = useState<string | null>(null);
  // Mail codes section: Steam Guard codes from the saved mailbox, read on open and on demand.
  const [mailCodesOpen, setMailCodesOpen] = useState(false);
  const [mailCodes, setMailCodes] = useState<{ codes: MailGuardCode[]; checkedAt: number } | null>(null);
  const [mailCodesBusy, setMailCodesBusy] = useState(false);
  // Time format for the mail codes list. Remembered on this PC.
  const [clock24, setClock24] = useState(() => localStorage.getItem(CLOCK24_KEY) === "1");
  // Notification preferences, loaded once. Null until the saved values arrive.
  const [settings, setSettings] = useState<AppSettings | null>(null);
  // Interface size and custom color drafts while the control is being dragged.
  const [scaleDraft, setScaleDraft] = useState<number | null>(null);
  const [colorDraft, setColorDraft] = useState<Partial<Record<ColorKey, string>>>({});
  const colorTimers = useRef<Partial<Record<ColorKey, number>>>({});
  const [addTab, setAddTab] = useState<"login" | "create">("create");
  // Set while a sign-in runs: shown on the add card in place of the form. Null when idle.
  const [signingIn, setSigningIn] = useState<string | null>(null);
  // Add-with-login form state.
  const [newLoginName, setNewLoginName] = useState("");
  const [newLoginPassword, setNewLoginPassword] = useState("");
  const [newLoginGuard, setNewLoginGuard] = useState<LoginStart | null>(null);
  const [newGuardCode, setNewGuardCode] = useState("");
  // Assisted signup form state. The mailbox password is cleared after the signup opens.
  const [signupEmail, setSignupEmail] = useState("");
  const [signupMode, setSignupMode] = useState<SignupMode>("embedded");
  // The mail server fields appear only after the email field loses focus, and only for
  // a valid address whose domain is not a known provider.
  const [signupEmailDone, setSignupEmailDone] = useState(false);
  const [signupMailHost, setSignupMailHost] = useState("");
  const [signupMailPort, setSignupMailPort] = useState("993");
  const [signupMailUser, setSignupMailUser] = useState("");
  const [signupMailPassword, setSignupMailPassword] = useState("");
  // Mailbox settings saved in the vault (without the password), and whether to save the next ones.
  const [savedMail, setSavedMail] = useState<SavedMail | null>(null);
  const [saveMailChoice, setSaveMailChoice] = useState(false);
  // Whether a Steam Web API key is saved in the vault (null while locked), and the key being typed.
  const [steamKeySaved, setSteamKeySaved] = useState<boolean | null>(null);
  const [steamKeyInput, setSteamKeyInput] = useState("");
  // The open signup. Username and password are editable, so they are kept apart from it.
  const [signup, setSignup] = useState<SignupCredentials | null>(null);
  const [signupUser, setSignupUser] = useState("");
  const [signupPass, setSignupPass] = useState("");
  const [signupMessage, setSignupMessage] = useState<string | null>(null);
  // Set while a finished signup is still signing in, so the success notice can say what to do next.
  const signupJustDone = useRef(false);
  const [progress, setProgress] = useState<CooldownProgress>({
    kind: "idle",
    running: false,
    done: 0,
    total: 0,
    currentName: null,
    phase: null,
    log: [],
  });
  // Progress log list. It is kept scrolled to the newest entry at the bottom.
  const progressLogRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = progressLogRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [progress.log.length, logHeight]);

  // Keyboard shortcuts. The listener is registered once and calls the latest handler from shortcutRef,
  // which is assigned on every render so it sees current state (see SHORTCUTS in CommandPalette.tsx).
  const shortcutRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => shortcutRef.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    window.sah.getDataFolder().then(setDataFolder).catch(() => undefined);
    window.sah.listAccounts().then(setAccounts).catch((e: Error) => setError(e.message));
    // Fill the signup mailbox from the vault. The saved password is used when the field is blank.
    window.sah
      .getMailSettings()
      .then((saved) => {
        if (!saved) return;
        setSavedMail(saved);
        setSignupEmail(saved.email);
        setSignupEmailDone(true);
        setSignupMailHost(saved.host);
        setSignupMailPort(String(saved.port));
        setSignupMailUser(saved.user);
      })
      .catch(() => {});
    // Automatic reads push fresh accounts from the main process.
    const offAccounts = window.sah.onAccountsChanged(setAccounts);
    // Steam sign-in state changes outside Nyx (for example after "Remember my password" in the
    // Steam client). Reload the list when the window is focused again so the card hints stay current.
    const reloadOnFocus = () => window.sah.listAccounts().then(setAccounts).catch(() => {});
    window.addEventListener("focus", reloadOnFocus);
    // Progress for both manual and automatic refreshes. Read the current state too, in
    // case a refresh started before this view mounted.
    window.sah.getCooldownProgress().then(setProgress).catch(() => {});
    const offProgress = window.sah.onCooldownProgress(setProgress);
    // Results of background tasks, such as the CS2 license request after a signup.
    const offNotice = window.sah.onNotice((text) => setNotice(text));
    return () => {
      window.removeEventListener("focus", reloadOnFocus);
      offAccounts();
      offProgress();
      offNotice();
    };
  }, []);

  // Closes the CS2 options menu on a click outside it.
  useEffect(() => {
    if (!cs2MenuId) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest(".cs2-menu-wrap")) setCs2MenuId(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [cs2MenuId]);

  const rows = useMemo(
    () =>
      accounts
        .map((account) => ({ account, status: displayStatus(account, now) }))
        .sort((a, b) => rank(a.status) - rank(b.status)),
    [accounts, now],
  );

  const selectedAccount = useMemo(
    () => (selectedId ? accounts.find((account) => account.id === selectedId) ?? null : null),
    [accounts, selectedId],
  );

  const counts = useMemo(() => {
    const result = { blocked: 0, clear: 0, unknown: 0 };
    for (const account of accounts) {
      const status = displayStatus(account, now);
      if (status.kind === "blocked") result.blocked += 1;
      else if (isClear(status)) result.clear += 1;
      else result.unknown += 1;
    }
    return result;
  }, [accounts, now]);

  // Runs a sync or cooldown check. The main process queues it behind any run already in progress.
  async function queuedRun(
    kind: "sync" | "refresh",
    action: () => Promise<Account[]>,
    doneText: string,
  ) {
    if (kind === "sync" ? syncPending : refreshPending) return;
    if (progress.running) setNotice("Queued. It starts when the current run finishes.");
    const setPending = kind === "sync" ? setSyncPending : setRefreshPending;
    setPending(true);
    try {
      setError(null);
      setAccounts(await action());
      setNotice(doneText);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }

  function syncFromSteam() {
    return queuedRun("sync", () => window.sah.importRemembered(), "Synced accounts from Steam.");
  }

  function refreshAll() {
    return queuedRun(
      "refresh",
      () => window.sah.refreshAllCooldowns(),
      "Cooldowns refreshed for accounts with a saved login.",
    );
  }

  // Dragging the grip under the progress log up or down changes the log's height.
  function startLogResize(event: React.PointerEvent<HTMLDivElement>) {
    const list = progressLogRef.current;
    if (!list || event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = list.getBoundingClientRect().height;
    const minHeight = 48;
    const maxHeight = window.innerHeight * 0.6;
    const move = (e: PointerEvent) => {
      const next = Math.min(maxHeight, Math.max(minHeight, startHeight + e.clientY - startY));
      setLogHeight(Math.round(next));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("log-resizing");
    };
    document.body.classList.add("log-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // Clicking a card shows that account in the drawer.
  function openAccount(id: string) {
    setSelectedId(id);
  }

  // Runs one entry of the CS2 options menu. Import reads Steam's files directly; the others open the window.
  async function cs2Action(id: string, action: Cs2TabId | "import") {
    setCs2MenuId(null);
    setError(null);
    setNotice(null);
    if (action !== "import") {
      window.sah.cs2Open(id, action).catch((e) => setError(errorText(e)));
      return;
    }
    setBusy(true);
    try {
      await window.sah.cs2Import(id);
      setNotice("Imported the current CS2 settings from Steam.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function signIn(account: Account) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await window.sah.signIn(account.steamId64);
      setNotice(result.message);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // Finishes a sign-in for a new account, then saves its refresh token. After a signup the
  // notice also says what to do next, because Sign in needs Steam to remember the password.
  async function finishAddWithLogin(pendingId: string) {
    const afterSignup = signupJustDone.current;
    signupJustDone.current = false;
    const result = await window.sah.loginFinish({ pendingId });
    setAccounts(result.accounts);
    setNotice(afterSignup ? `${result.message} ${SIGNUP_NEXT_STEP}` : result.message);
    setNewLoginName("");
    setNewLoginGuard(null);
    setNewGuardCode("");
    setAddOpen(false);
  }

  async function addWithLogin() {
    setError(null);
    setNotice(null);
    if (/^\d{17}$/.test(newLoginName.trim())) {
      setError("Enter the Steam account name (login name), not the SteamID64.");
      return;
    }
    setBusy(true);
    setSigningIn(SIGNING_IN_MESSAGE);
    try {
      const start = await window.sah.loginStart({
        accountName: newLoginName.trim(),
        password: newLoginPassword,
      });
      setNewLoginPassword("");
      if (start.codeFromMail) {
        await finishAddWithLogin(start.pendingId);
        return;
      }
      if (start.guards.some((g) => g === "DeviceCode" || g === "EmailCode")) {
        setNewLoginGuard(start);
        setNotice(guardNotice(start));
        return;
      }
      if (start.guards.length > 0) setNotice("Approve the sign-in in your Steam mobile app.");
      await finishAddWithLogin(start.pendingId);
    } catch (e) {
      setNewLoginPassword("");
      setError(errorText(e));
    } finally {
      setBusy(false);
      setSigningIn(null);
    }
  }

  async function submitNewGuardCode() {
    if (!newLoginGuard) return;
    setBusy(true);
    setSigningIn("Checking the Steam Guard code...");
    setError(null);
    try {
      await window.sah.loginCode({ pendingId: newLoginGuard.pendingId, code: newGuardCode.trim() });
      await finishAddWithLogin(newLoginGuard.pendingId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setSigningIn(null);
    }
  }

  // Ends the signup view and drops the credentials from renderer state.
  function clearSignupView() {
    setSignup(null);
    setSignupUser("");
    setSignupPass("");
    setSignupMessage(null);
  }

  // Reads the Steam Guard codes from the saved mailbox. Shows an error banner if the mailbox fails.
  function setClock(on: boolean) {
    localStorage.setItem(CLOCK24_KEY, on ? "1" : "0");
    setClock24(on);
  }

  async function loadMailCodes() {
    setMailCodesBusy(true);
    try {
      setMailCodes(await window.sah.getRecentGuardCodes());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setMailCodesBusy(false);
    }
  }

  function toggleMailCodes() {
    const next = !mailCodesOpen;
    if (next) setSettingsOpen(false);
    setMailCodesOpen(next);
    if (next && savedMail) loadMailCodes();
  }

  async function copySignupValue(text: string, what: string) {
    try {
      await copyToClipboard(text);
      setNotice(`${what} copied. Clears from the clipboard in 1 min.`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Editing the email hides the mail server fields until the field loses focus again.
  function changeSignupEmail(value: string) {
    setSignupEmail(value);
    setSignupEmailDone(false);
  }

  // Mail server settings: a known provider is looked up from the email domain; any other
  // valid address uses the server fields the user fills in.
  const signupEmailValid = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(signupEmail.trim());
  const signupKnownPreset = signupEmailDone && signupEmailValid ? presetForEmail(signupEmail.trim()) : null;
  const signupShowCustomMail = signupEmailDone && signupEmailValid && !signupKnownPreset;
  const signupHost = signupKnownPreset ? signupKnownPreset.host : signupMailHost.trim();
  const signupPort = signupKnownPreset ? signupKnownPreset.port : Number(signupMailPort) || 993;

  async function forgetMail() {
    try {
      await window.sah.clearMailSettings();
      setSavedMail(null);
      setNotice("Saved mailbox login removed.");
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Opens Steam's signup page in the chosen mode. The generated credentials are shown,
  // editable, until the signup ends.
  async function openSignup() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const creds = await window.sah.signupOpen({
        email: signupEmail.trim(),
        mode: signupMode,
        mail: {
          host: signupHost,
          port: signupPort,
          user: signupMailUser.trim(),
          password: signupMailPassword,
        },
      });
      setSignup(creds);
      setSignupUser(creds.username);
      setSignupPass(creds.password);
      if (saveMailChoice && signupMailPassword) {
        const mail = {
          host: signupHost,
          port: signupPort,
          user: signupMailUser.trim(),
        };
        await window.sah.saveMailSettings({ email: signupEmail.trim(), mail: { ...mail, password: signupMailPassword } });
        setSavedMail({ email: signupEmail.trim(), ...mail });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSignupMailPassword("");
      setBusy(false);
    }
  }

  // Keeps the on-screen status in step with the main process. Ends the view when the signup
  // is cancelled, completed, or times out.
  useEffect(() => {
    if (!signup) return;
    let active = true;
    const timer = setInterval(() => {
      window.sah
        .signupStatus()
        .then((status) => {
          if (!active) return;
          if (!status.open) {
            clearSignupView();
            return;
          }
          setSignupMessage(status.message);
        })
        .catch(() => {});
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // clearSignupView only sets state, so it does not need to re-run this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signup]);

  async function cancelSignup() {
    setBusy(true);
    try {
      await window.sah.signupCancel();
    } catch (e) {
      setError(errorText(e));
    } finally {
      clearSignupView();
      setBusy(false);
    }
  }

  // Called after the user has created the account on Steam's page. Starts the sign-in with the
  // username and password in the card (which the user may have edited), then continues with
  // the usual Steam Guard step.
  async function finishSignup() {
    setBusy(true);
    setSigningIn(SIGNING_IN_MESSAGE);
    setError(null);
    setNotice(null);
    signupJustDone.current = true;
    try {
      const start = await window.sah.signupComplete({ username: signupUser.trim(), password: signupPass });
      clearSignupView();
      if (start.codeFromMail) {
        await finishAddWithLogin(start.pendingId);
        return;
      }
      if (start.guards.some((g) => g === "DeviceCode" || g === "EmailCode")) {
        setNewLoginGuard(start);
        setNotice(guardNotice(start));
        return;
      }
      if (start.guards.length > 0) setNotice("Approve the sign-in in your Steam mobile app.");
      await finishAddWithLogin(start.pendingId);
    } catch (e) {
      signupJustDone.current = false;
      setError(errorText(e));
    } finally {
      setBusy(false);
      setSigningIn(null);
    }
  }

  // Picks a folder for the data. Nothing moves until the user confirms in the settings card.
  async function chooseDataTarget() {
    setError(null);
    try {
      const dir = await window.sah.chooseDataFolder();
      if (dir) setDataMoveTarget(dir);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Copies the data and restarts. On success the app quits, so the busy state is only cleared on failure.
  async function moveData() {
    if (!dataMoveTarget) return;
    setBusy(true);
    setError(null);
    setNotice("Copying Nyx data. Nyx will restart in the new folder.");
    try {
      await window.sah.moveDataFolder(dataMoveTarget);
    } catch (e) {
      setError(errorText(e));
      setNotice(null);
      setBusy(false);
    }
  }

  function openDataFolder() {
    window.sah.openDataFolder().catch((e) => setError(errorText(e)));
  }

  // Opens or closes the settings card. The saved notification values load on first open.
  function toggleSettings() {
    if (!settingsOpen) {
      // Settings takes the panel area, so the other side panels close when it opens.
      setProfileOpen(false);
      setMailCodesOpen(false);
      setAddOpen(false);
    }
    setSettingsOpen((open) => !open);
    window.sah.vaultStatus().then((s) => setHelloOn(s.helloEnabled === true)).catch(() => undefined);
    window.sah.vaultHelloAvailable().then(setHelloSupported).catch(() => setHelloSupported(false));
    if (!settings) window.sah.getSettings().then(setSettings).catch(() => undefined);
    window.sah
      .getSteamKeyStatus()
      .then((status) => setSteamKeySaved(status ? status.saved : null))
      .catch(() => setSteamKeySaved(null));
  }

  // Saves the Steam Web API key in the vault. The key is cleared from the field once saved.
  async function saveSteamKey() {
    try {
      await window.sah.saveSteamKey(steamKeyInput);
      setSteamKeyInput("");
      setSteamKeySaved(true);
      setNotice("Steam Web API key saved. Sync from Steam uses it while the vault is unlocked.");
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function clearSteamKey() {
    try {
      await window.sah.clearSteamKey();
      setSteamKeySaved(false);
      setNotice("Steam Web API key removed.");
    } catch (err) {
      setError(errorText(err));
    }
  }

  // Saves preferences. The controls change at once and are reverted if saving fails. The colors are
  // applied to the page as soon as they change, so the saved value and the screen always match.
  async function changeSettings(change: Partial<AppSettings>) {
    if (!settings) return;
    const previous = settings;
    const optimistic = { ...settings, ...change };
    setSettings(optimistic);
    applyAppearance(optimistic);
    try {
      const saved = await window.sah.saveSettings(change);
      setSettings(saved);
      applyAppearance(saved);
    } catch (err) {
      setSettings(previous);
      applyAppearance(previous);
      setError(errorText(err));
    }
  }

  function changeSetting<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    return changeSettings({ [key]: value } as Partial<AppSettings>);
  }

  // Takes an account off the hidden list. Sync from Steam can add it again on its next run.
  async function showHiddenAccount(steamId64: string) {
    try {
      setSettings(await window.sah.unhideAccount(steamId64));
    } catch (err) {
      setError(errorText(err));
    }
  }

  // When the Accounts tab opens, fetches pictures for hidden accounts saved without one.
  // Only the hidden list is merged, so other settings changed meanwhile are kept.
  useEffect(() => {
    if (!settingsOpen || settingsTab !== "accounts") return;
    let active = true;
    window.sah
      .fillHiddenPictures()
      .then((updated) => {
        if (active) setSettings((current) => (current ? { ...current, hiddenSteamIds: updated.hiddenSteamIds } : updated));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [settingsOpen, settingsTab]);

  // Interface size: the slider moves a draft, and the value is saved (which resizes the windows)
  // when the slider is released.
  function commitScale() {
    if (scaleDraft === null) return;
    const value = scaleDraft;
    setScaleDraft(null);
    if (settings && value !== settings.uiScale) changeSetting("uiScale", value);
  }

  // Custom accent or background color: the color previews at once and is saved after the picker settles.
  function previewColor(key: ColorKey, hex: string) {
    if (!settings) return;
    const next = { ...colorDraft, [key]: hex };
    setColorDraft(next);
    applyAppearance({ ...settings, ...next });
    window.clearTimeout(colorTimers.current[key]);
    colorTimers.current[key] = window.setTimeout(() => {
      colorTimers.current[key] = undefined;
      setColorDraft((draft) => {
        const rest = { ...draft };
        delete rest[key];
        return rest;
      });
      changeSetting(key, hex);
    }, 400);
  }

  const refreshing = progress.running && progress.kind === "refresh";
  const syncing = progress.running && progress.kind === "sync";
  const checkingLabel = `Checking ${progress.done} of ${progress.total}`;

  // The window tints by activity: orange while checking cooldowns, deep blue while syncing.
  useEffect(() => {
    const activity = progress.running ? progress.kind : "idle";
    document.documentElement.dataset.activity = activity;
    return () => {
      delete document.documentElement.dataset.activity;
    };
  }, [progress.running, progress.kind]);

  // Turns the Windows Hello unlock on (or replaces its key) or off. Enabling shows a Hello prompt;
  // the master password is unchanged. Used by the settings row and the palette.
  async function setHelloUnlock(enable: boolean) {
    setHelloPending(true);
    setError(null);
    try {
      const status = enable ? await window.sah.vaultHelloEnable() : await window.sah.vaultHelloDisable();
      setHelloOn(status.helloEnabled === true);
      setNotice(status.helloEnabled ? "Windows Hello unlock is on." : "Windows Hello unlock is off.");
    } catch (e) {
      setError(errorText(e));
      // A failed enable or disable can still change the stored state (for example, a cancelled
      // re-enroll turns Hello off), so read it back.
      window.sah.vaultStatus().then((s) => setHelloOn(s.helloEnabled === true)).catch(() => undefined);
    } finally {
      setHelloPending(false);
    }
  }

  // Palette entry: flips the current state.
  async function toggleHelloUnlock() {
    try {
      const status = await window.sah.vaultStatus();
      await setHelloUnlock(!status.helloEnabled);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Entries for the command palette. Actions that the toolbar disables while a check runs are left out.
  const idle = !busy && !progress.running;
  const paletteCommands: PaletteCommand[] = [
    ...(idle
      ? [
          { id: "refresh", label: "Refresh cooldowns", hint: "Accounts with a saved login", icon: "refresh" as const, run: refreshAll },
          { id: "sync", label: "Sync from Steam", hint: "Add accounts Steam remembers", icon: "download" as const, run: syncFromSteam },
        ]
      : []),
    { id: "add", label: addOpen ? "Close add account" : "Add account", icon: "userPlus" as const, run: () => setAddOpen((open) => !open) },
    ...(savedMail
      ? [{ id: "mail", label: mailCodesOpen ? "Hide mail codes" : "Mail codes", hint: "Steam Guard codes from the saved mailbox", icon: "mail" as const, run: toggleMailCodes }]
      : []),
    { id: "profile", label: profileOpen ? "Close personalization" : "Personalization", hint: "Nickname and picture for accounts", icon: "pencil" as const, run: () => setProfileOpen((open) => !open) },
    { id: "settings", label: settingsOpen ? "Close settings" : "Settings", icon: "settings" as const, run: toggleSettings },
    { id: "shortcuts", label: "Keyboard shortcuts", hint: "Ctrl+/", icon: "help" as const, run: () => setShortcutsOpen(true) },
    {
      id: "time-12h",
      label: "Use 12-hour time",
      hint: clock24 ? undefined : "Current",
      icon: "clock" as const,
      run: () => setClock(false),
    },
    {
      id: "time-24h",
      label: "Use 24-hour time",
      hint: clock24 ? "Current" : undefined,
      icon: "clock" as const,
      run: () => setClock(true),
    },
    ...(settings
      ? [
          {
            id: "notify-end",
            label: settings.notifyCooldownEnd ? "Turn off cooldown-end notifications" : "Turn on cooldown-end notifications",
            hint: "Windows notification when a cooldown ends",
            icon: "bell" as const,
            run: () => changeSetting("notifyCooldownEnd", !settings.notifyCooldownEnd),
          },
        ]
      : []),
    {
      id: "hello",
      label: "Toggle Windows Hello unlock",
      hint: "Adds or removes Windows Hello as an unlock option (master password stays)",
      icon: "key" as const,
      run: toggleHelloUnlock,
    },
    {
      id: "lock",
      label: "Lock vault",
      hint: "Return to the unlock screen (Ctrl+L)",
      icon: "key" as const,
      run: () => {
        window.sah.vaultLock().catch((e) => setError(errorText(e)));
      },
    },
    {
      id: "data-folder",
      label: "Open data folder",
      hint: dataFolder?.dir,
      icon: "globe" as const,
      run: openDataFolder,
    },
    ...accounts.map((account) => ({
      id: `account-${account.id}`,
      label: `Open ${account.name}`,
      hint: account.steamId64,
      icon: "logIn" as const,
      run: () => openAccount(account.id),
    })),
  ];

  // Ctrl (Cmd on macOS) shortcuts. Ctrl+K toggles the palette; the others are ignored while it is open.
  shortcutRef.current = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "k" && !event.shiftKey) {
      event.preventDefault();
      setPaletteOpen((open) => !open);
      return;
    }
    if (paletteOpen || event.shiftKey) return;
    if (key === "n") {
      event.preventDefault();
      setAddOpen((open) => !open);
    } else if (key === "m" && savedMail) {
      event.preventDefault();
      toggleMailCodes();
    } else if (key === ",") {
      event.preventDefault();
      toggleSettings();
    } else if (key === "/") {
      event.preventDefault();
      setShortcutsOpen((open) => !open);
    } else if (key === "l") {
      event.preventDefault();
      lockVault();
    }
  };

  return (
    <div className="shell">
      {paletteOpen && <CommandPalette commands={paletteCommands} onClose={() => setPaletteOpen(false)} />}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {/* Fixed header: stays put while the account list scrolls under its divider */}
      <header className="dash-head">
      <div className="toolbar">
        <div className="toolbar-start">
          <div className="counts">
            <Count icon="cooldown" value={counts.blocked} label="on cooldown" tone="warn" />
            <Count icon="check" value={counts.clear} label="none" tone="ok" />
            <Count icon="help" value={counts.unknown} label="unknown" tone="muted" />
          </div>
          {(error || notice) && (
            <div
              className={`toolbar-notice${error ? " error" : ""}${noticeFading ? " fading" : ""}${noticeHover ? " hovered" : ""}`}
              role="status"
              aria-label={error ?? notice ?? undefined}
              onMouseEnter={() => {
                setNoticeHover(true);
                setNoticeFading(false);
              }}
              onMouseLeave={() => setNoticeHover(false)}
            >
              <span>{error ?? notice}</span>
              <button
                className="icon-btn small"
                title="Dismiss"
                aria-label="Dismiss"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                }}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
        </div>
        <div className="actions">
          <UpdateButton onError={setError} />
          <button
            className={`icon-btn labelled${refreshing ? " spin" : ""}`}
            title={refreshing ? checkingLabel : "Refresh cooldowns"}
            aria-label="Refresh cooldowns"
            onClick={refreshAll}
            disabled={refreshPending}
          >
            <Icon name="refresh" />
            <span>Refresh cooldowns</span>
          </button>
          <button
            className={`icon-btn labelled${syncing ? " bob" : ""}`}
            title={syncing ? "Syncing from Steam..." : "Sync from Steam"}
            aria-label="Sync from Steam"
            onClick={syncFromSteam}
            disabled={syncPending}
          >
            <Icon name="download" />
            <span>Sync from Steam</span>
          </button>
          {savedMail && (
            <button
              className={`icon-btn labelled${mailCodesOpen ? " active" : ""}`}
              title="Steam Guard codes from the saved mailbox"
              aria-label="Mail codes"
              onClick={toggleMailCodes}
            >
              <Icon name="mail" />
              <span>Mail codes</span>
            </button>
          )}
          <button
            className={`icon-btn labelled${addOpen ? " active" : ""}`}
            title="Add account"
            aria-label="Add account"
            onClick={() => {
              setSettingsOpen(false);
              setAddOpen((open) => !open);
            }}
          >
            <Icon name="userPlus" />
            <span>Add account</span>
          </button>
          <button
            className={`icon-btn labelled settings-btn${settingsOpen ? " active" : ""}`}
            title="Settings"
            aria-label="Settings"
            onClick={toggleSettings}
          >
            <Icon name="settings" />
            <span>Settings</span>
          </button>
          <button
            className={`icon-btn labelled${profileOpen ? " active" : ""}`}
            title="Personalization"
            aria-label="Personalization"
            onClick={() => {
              setSettingsOpen(false);
              setProfileOpen((open) => !open);
            }}
          >
            <Icon name="pencil" />
            <span>Personalization</span>
          </button>
          <button
            className={`icon-btn${paletteOpen ? " active" : ""}`}
            title="Search"
            aria-label="Search"
            onClick={() => setPaletteOpen((open) => !open)}
          >
            <Icon name="search" />
          </button>
          <button
            className={`icon-btn${shortcutsOpen ? " active" : ""}`}
            title="Keyboard shortcuts"
            aria-label="Keyboard shortcuts"
            onClick={() => setShortcutsOpen((open) => !open)}
          >
            <Icon name="help" />
          </button>
        </div>
      </div>
      </header>

      {/* The account drawer sits beside the list on the right; the list reflows into the remaining width. */}
      <div className="dash-split">
      <div className="dash-body">
      {settingsOpen && (
        <section className="settings-page" aria-label="Settings">
          <div className="settings-page-head">
            <div className="settings-title">
              <Icon name="settings" size={16} />
              <h2 className="settings-page-title">Settings</h2>
            </div>
            <button className="ghost icon-only" title="Close settings" aria-label="Close settings" onClick={toggleSettings}>
              <Icon name="x" size={14} />
            </button>
          </div>

          <div className="settings-body">
            <nav className="settings-nav" aria-label="Settings sections">
              {SETTINGS_TABS.map((tab) => (
                <button
                  key={tab.id}
                  className={`settings-nav-item${settingsTab === tab.id ? " on" : ""}`}
                  aria-current={settingsTab === tab.id ? "page" : undefined}
                  onClick={() => setSettingsTab(tab.id)}
                >
                  <Icon name={tab.icon} size={15} />
                  <span>{tab.label}</span>
                </button>
              ))}
            </nav>

            <div className="settings-pane">
              {settingsTab === "general" && (
                <>
                  <SettingsPaneHead icon="sliders" title="General" text="How times are shown and when Nyx alerts you." />
                  <SettingCard>
                    <SettingItem icon="clock" title="Time format" hint="Cooldown times and mail codes.">
                      <div className="seg" role="group" aria-label="Time format">
                        <button className={!clock24 ? "on" : ""} aria-pressed={!clock24} onClick={() => setClock(false)}>
                          12h
                        </button>
                        <button className={clock24 ? "on" : ""} aria-pressed={clock24} onClick={() => setClock(true)}>
                          24h
                        </button>
                      </div>
                    </SettingItem>
                  </SettingCard>
                  <SettingCard>
                    <SettingItem icon="bell" title="Notify when a cooldown ends" hint="Windows notification when an account is ready to use.">
                      <Switch
                        label="Notify when a cooldown ends"
                        checked={settings?.notifyCooldownEnd ?? false}
                        disabled={!settings}
                        onChange={(on) => changeSetting("notifyCooldownEnd", on)}
                      />
                    </SettingItem>
                    <SettingItem icon="alert" title="Notify when a check fails" hint="Windows notification when a cooldown check cannot finish.">
                      <Switch
                        label="Notify when a cooldown check fails"
                        checked={settings?.notifyCheckFailed ?? false}
                        disabled={!settings}
                        onChange={(on) => changeSetting("notifyCheckFailed", on)}
                      />
                    </SettingItem>
                  </SettingCard>
                  <SettingCard>
                    <SettingItem icon="monitor" title="Hide from screen capture" hint="Keeps Nyx out of screenshots and screen sharing.">
                      <Switch
                        label="Hide Nyx from screenshots and screen sharing"
                        checked={settings?.streamproof ?? false}
                        disabled={!settings}
                        onChange={(on) => changeSetting("streamproof", on)}
                      />
                    </SettingItem>
                  </SettingCard>
                </>
              )}

              {settingsTab === "appearance" && (
                <>
                  <SettingsPaneHead icon="palette" title="Appearance" text="Size and colors of the interface." />
                  <SettingCard>
                    <SettingItem
                      wide
                      icon="maximize"
                      title="Interface size"
                      hint="Scales text and controls on top of Windows display scaling. The window resizes to match."
                    >
                      <div className="scale-row">
                        <input
                          type="range"
                          className="scale-slider"
                          aria-label="Interface size"
                          min={UI_SCALE_MIN}
                          max={UI_SCALE_MAX}
                          step={UI_SCALE_STEP}
                          value={scaleDraft ?? settings?.uiScale ?? 1}
                          disabled={!settings}
                          onChange={(e) => setScaleDraft(Number(e.target.value))}
                          onPointerUp={commitScale}
                          onKeyUp={commitScale}
                          onBlur={commitScale}
                        />
                        <span className="scale-value">{Math.round((scaleDraft ?? settings?.uiScale ?? 1) * 100)}%</span>
                        <button
                          className="ghost small"
                          disabled={!settings || (settings.uiScale === 1 && scaleDraft === null)}
                          onClick={() => {
                            setScaleDraft(null);
                            changeSetting("uiScale", 1);
                          }}
                        >
                          Reset
                        </button>
                      </div>
                    </SettingItem>
                  </SettingCard>
                  <SettingCard>
                    <SettingItem icon="palette" title="Accent" hint="Buttons, highlights and the active state.">
                      <div className="swatches" role="group" aria-label="Accent color">
                        {ACCENT_PRESETS.map((preset) => (
                          <button
                            key={preset.hex}
                            className={`swatch${settings?.accentColor === preset.hex ? " on" : ""}`}
                            style={{ background: preset.hex }}
                            title={preset.label}
                            aria-label={`Accent ${preset.label}`}
                            aria-pressed={settings?.accentColor === preset.hex}
                            disabled={!settings}
                            onClick={() => changeSetting("accentColor", preset.hex)}
                          />
                        ))}
                        <label className="swatch swatch-custom" title="Custom accent color">
                          <input
                            type="color"
                            aria-label="Custom accent color"
                            value={colorDraft.accentColor ?? settings?.accentColor ?? DEFAULT_ACCENT}
                            disabled={!settings}
                            onChange={(e) => previewColor("accentColor", e.target.value)}
                          />
                        </label>
                      </div>
                    </SettingItem>
                    <SettingItem icon="layers" title="Background" hint="Window background behind the account list.">
                      <div className="swatches" role="group" aria-label="Background color">
                        {BACKGROUND_PRESETS.map((preset) => (
                          <button
                            key={preset.hex}
                            className={`swatch${settings?.backgroundColor === preset.hex ? " on" : ""}`}
                            style={{ background: preset.hex }}
                            title={preset.label}
                            aria-label={`Background ${preset.label}`}
                            aria-pressed={settings?.backgroundColor === preset.hex}
                            disabled={!settings}
                            onClick={() => changeSetting("backgroundColor", preset.hex)}
                          />
                        ))}
                        <label className="swatch swatch-custom" title="Custom background color">
                          <input
                            type="color"
                            aria-label="Background color"
                            value={colorDraft.backgroundColor ?? settings?.backgroundColor ?? DEFAULT_BACKGROUND}
                            disabled={!settings}
                            onChange={(e) => previewColor("backgroundColor", e.target.value)}
                          />
                        </label>
                      </div>
                      <button
                        className="ghost small"
                        disabled={!settings}
                        onClick={() => changeSettings({ accentColor: DEFAULT_ACCENT, backgroundColor: DEFAULT_BACKGROUND })}
                      >
                        <Icon name="rotateCcw" size={13} />
                        Reset colors
                      </button>
                    </SettingItem>
                  </SettingCard>
                </>
              )}

              {settingsTab === "security" && (
                <>
                  <SettingsPaneHead
                    icon="shield"
                    title="Security"
                    text="Ways to unlock the vault. The master password and recovery code always work."
                  />
                  <SettingCard>
                    <SettingItem
                      icon="lock"
                      title={
                        <>
                          Windows Hello
                          <span className={`set-status${helloOn ? " ok" : ""}`}>
                            {helloOn === null
                              ? "Checking"
                              : helloOn
                                ? "On"
                                : helloSupported === false
                                  ? "Unavailable"
                                  : "Off"}
                          </span>
                        </>
                      }
                      hint={
                        helloOn === null
                          ? "Checking Windows Hello..."
                          : helloSupported === false && !helloOn
                            ? "Windows Hello is not available on this PC. The master password and recovery code still work."
                          : helloOn
                            ? "Unlock the vault from the lock screen with Windows Hello."
                            : "Unlock with the master password or recovery code. Turn on to unlock with Windows Hello instead."
                      }
                    >
                      <div className="data-actions">
                        {helloOn ? (
                          <>
                            <button
                              className="ghost small"
                              title="Creates a new Windows Hello key and replaces the old one"
                              onClick={() => setHelloUnlock(true)}
                              disabled={busy || helloPending}
                            >
                              Set up again
                            </button>
                            <button className="ghost small" onClick={() => setHelloUnlock(false)} disabled={busy || helloPending}>
                              Turn off
                            </button>
                          </>
                        ) : helloSupported === false ? null : (
                          <button className="small" onClick={() => setHelloUnlock(true)} disabled={busy || helloPending || helloOn === null || helloSupported === null}>
                            <Icon name="key" size={13} />
                            Set up Windows Hello
                          </button>
                        )}
                      </div>
                      {helloPending && <span className="set-note">Approve the Windows Hello prompt to continue.</span>}
                    </SettingItem>
                  </SettingCard>
                </>
              )}

              {settingsTab === "data" && (
                <>
                  <SettingsPaneHead icon="folder" title="Data" text="Where Nyx keeps the vault and its files, and the Steam API key." />
                  <SettingCard>
                    <SettingItem
                      wide
                      icon="folder"
                      title="Data folder"
                      hint={
                        <span className="data-path" title={dataFolder?.dir}>
                          {dataFolder ? dataFolder.dir : "Loading..."}
                        </span>
                      }
                    >
                      <div className="data-actions">
                        <button className="ghost small" onClick={openDataFolder} disabled={!dataFolder}>
                          <Icon name="globe" size={13} />
                          Open folder
                        </button>
                        <button className="ghost small" onClick={chooseDataTarget} disabled={busy || !dataFolder}>
                          <Icon name="download" size={13} />
                          Move data...
                        </button>
                      </div>
                      {dataMoveTarget && (
                        <div className="data-move">
                          <span>
                            Copy Nyx data to <span className="data-path">{dataMoveTarget}</span> and restart? The current copy is kept as a backup.
                          </span>
                          <div className="data-actions">
                            <button className="small" onClick={moveData} disabled={busy}>
                              Move and restart
                            </button>
                            <button className="ghost small" onClick={() => setDataMoveTarget(null)} disabled={busy}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </SettingItem>
                  </SettingCard>
                  <SettingCard>
                    <SettingItem
                      wide
                      icon="key"
                      title={
                        <>
                          Steam Web API key
                          {steamKeySaved !== null && (
                            <span className={`set-status${steamKeySaved ? " ok" : ""}`}>{steamKeySaved ? "Saved" : "Not set"}</span>
                          )}
                        </>
                      }
                      hint={
                        steamKeySaved === null
                          ? "Unlock the vault to see or change the key."
                          : steamKeySaved
                            ? "Sync from Steam reads names and avatars in one request."
                            : "Without a key, Sync from Steam reads each profile page, which Steam rate-limits."
                      }
                    >
                      {steamKeySaved !== null && (
                        <div className="data-actions">
                          <input
                            type="password"
                            aria-label="Steam Web API key"
                            placeholder={steamKeySaved ? "Replace key" : "32-character key"}
                            value={steamKeyInput}
                            onChange={(e) => setSteamKeyInput(e.target.value)}
                            autoComplete="off"
                          />
                          <button className="small" onClick={saveSteamKey} disabled={busy || steamKeyInput.trim() === ""}>
                            Save key
                          </button>
                          {steamKeySaved && (
                            <button className="ghost small" onClick={clearSteamKey} disabled={busy}>
                              Remove key
                            </button>
                          )}
                        </div>
                      )}
                    </SettingItem>
                  </SettingCard>
                </>
              )}

              {settingsTab === "accounts" && (
                <>
                  <SettingsPaneHead
                    icon="users"
                    title="Accounts"
                    text="Accounts hidden from the panel. Sync from Steam skips them until you show them again."
                  />
                  <SettingCard>
                    {settings && settings.hiddenSteamIds.length > 0 ? (
                      settings.hiddenSteamIds.map((hidden) => (
                        <div className="hidden-row" key={hidden.steamId64}>
                          <Avatar url={hidden.avatarUrl} name={hidden.name} size="sm" />
                          <div className="set-text">
                            <span className="hidden-name">{hidden.name || "Unnamed account"}</span>
                            <span className="data-path">{hidden.steamId64}</span>
                          </div>
                          <button className="ghost small" onClick={() => showHiddenAccount(hidden.steamId64)}>
                            <Icon name="eye" size={13} />
                            Show again
                          </button>
                        </div>
                      ))
                    ) : (
                      <div className="set-empty">
                        <Icon name="eye" size={18} />
                        <span>No hidden accounts.</span>
                      </div>
                    )}
                  </SettingCard>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {mailCodesOpen && !settingsOpen && (
        <section className="add-card mail-codes" aria-label="Mail codes">
          <div className="mail-codes-head">
            <span className="mail-codes-title">Latest Steam Guard codes, last 24 hours</span>
            <div className="mail-codes-actions">
              <button
                className={`icon-btn labelled${mailCodesBusy ? " spin" : ""}`}
                title="Check the mailbox again"
                aria-label="Check the mailbox again"
                onClick={loadMailCodes}
                disabled={mailCodesBusy || !savedMail}
              >
                <Icon name="refresh" />
                <span>Check again</span>
              </button>
              <button
                className="ghost icon-only"
                title="Close mail codes"
                aria-label="Close mail codes"
                onClick={() => setMailCodesOpen(false)}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          </div>
          {!savedMail ? (
            <p className="muted small">No mailbox saved. Save one in the Add card's Create tab first.</p>
          ) : mailCodes === null ? (
            <p className="muted small">{mailCodesBusy ? "Reading the mailbox..." : "Not checked yet."}</p>
          ) : mailCodes.codes.length === 0 ? (
            <p className="muted small">
              No Steam Guard email in the last 24 hours. Checked {formatMailTime(mailCodes.checkedAt, clock24)}.
            </p>
          ) : (
            <ul className="mail-code-list">
              {mailCodes.codes.slice(0, MAIL_CODES_SHOWN).map((item) => (
                <li key={`${item.receivedAt}-${item.code}-${item.folder}`}>
                  <span className="mail-code">{item.code}</span>
                  <span className="mail-code-time" title="Time the mail server received the email">
                    {formatMailTime(item.receivedAt, clock24)}
                  </span>
                  <span className="chip">{item.folder === "INBOX" ? "Inbox" : "Spam"}</span>
                  <button
                    className="ghost icon-only"
                    title="Copy code"
                    aria-label="Copy code"
                    onClick={() => copySignupValue(item.code, "Code")}
                  >
                    <Icon name="copy" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {profileOpen && !settingsOpen && (
        <ProfileCard accounts={accounts} onNotice={setNotice} onClose={() => setProfileOpen(false)} />
      )}

      {addOpen && !settingsOpen && (
        <section className={`add-card${signingIn ? " busy" : ""}`} aria-busy={signingIn ? true : undefined}>
          {signingIn && (
            <div className="busy-overlay" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>{signingIn}</span>
            </div>
          )}
          <div className="add-head">
            <div className="tabs">
              <button className={addTab === "login" ? "tab active" : "tab"} onClick={() => setAddTab("login")}>
                Sign in
              </button>
              <button className={addTab === "create" ? "tab active" : "tab"} onClick={() => setAddTab("create")}>
                Create
              </button>
            </div>
            <div className="add-head-end">
              {addTab === "create" && !newLoginGuard && !signup && (
                <div className="seg" role="group" aria-label="Signup window">
                  <button
                    className={signupMode === "browser" ? "on" : ""}
                    aria-pressed={signupMode === "browser"}
                    onClick={() => setSignupMode("browser")}
                  >
                    In-Browser
                  </button>
                  <button
                    className={signupMode === "embedded" ? "on" : ""}
                    aria-pressed={signupMode === "embedded"}
                    onClick={() => setSignupMode("embedded")}
                  >
                    Pop-Up Window
                  </button>
                </div>
              )}
              <button
                className="ghost icon-only"
                title="Close add account"
                aria-label="Close add account"
                onClick={() => setAddOpen(false)}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          </div>

          {newLoginGuard ? (
            <div className="row">
              <input
                placeholder="Steam Guard code"
                value={newGuardCode}
                onChange={(e) => setNewGuardCode(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && newGuardCode.trim() && submitNewGuardCode()}
              />
              <button onClick={submitNewGuardCode} disabled={busy || !newGuardCode.trim()}>
                <Icon name="check" />
                Submit code
              </button>
            </div>
          ) : addTab === "create" ? (
            signup ? (
              <>
                <div className="row">
                  <input
                    placeholder="Account name"
                    value={signupUser}
                    onChange={(e) => setSignupUser(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    className="ghost icon-only"
                    title="Copy account name"
                    aria-label="Copy account name"
                    disabled={!signupUser}
                    onClick={() => copySignupValue(signupUser, "Account name")}
                  >
                    <Icon name="copy" size={14} />
                  </button>
                </div>
                <div className="row">
                  <input
                    placeholder="Password"
                    value={signupPass}
                    onChange={(e) => setSignupPass(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    className="ghost icon-only"
                    title="Copy password"
                    aria-label="Copy password"
                    disabled={!signupPass}
                    onClick={() => copySignupValue(signupPass, "Password")}
                  >
                    <Icon name="copy" size={14} />
                  </button>
                </div>
                <p className="muted small">Steam's join page does not accept auto-fill for the password. Copy it manually.</p>
                {signupMessage && <p className="warn-text small">{signupMessage}</p>}
                <div className="row">
                  <button onClick={finishSignup} disabled={busy || !signupUser.trim() || !signupPass}>
                    <Icon name="logIn" />
                    Sign in now
                  </button>
                  <button className="ghost" onClick={cancelSignup} disabled={busy}>
                    Cancel signup
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="row">
                  <input
                    type="email"
                    placeholder="Email for the new account"
                    value={signupEmail}
                    onChange={(e) => changeSignupEmail(e.target.value)}
                    onBlur={() => setSignupEmailDone(true)}
                    autoComplete="off"
                  />
                </div>
                {signupShowCustomMail && (
                  <div className="row">
                    <input
                      placeholder="Mail server (IMAP), e.g. imap.example.com"
                      value={signupMailHost}
                      onChange={(e) => setSignupMailHost(e.target.value)}
                      autoComplete="off"
                    />
                    <input
                      className="narrow"
                      placeholder="Port"
                      value={signupMailPort}
                      onChange={(e) => setSignupMailPort(e.target.value)}
                      autoComplete="off"
                    />
                  </div>
                )}
                <div className="row">
                  <input
                    placeholder="Mailbox login"
                    value={signupMailUser}
                    onChange={(e) => setSignupMailUser(e.target.value)}
                    autoComplete="off"
                  />
                  <input
                    type="password"
                    placeholder={savedMail ? "Saved in vault (leave blank to use it)" : "Mailbox or app password"}
                    value={signupMailPassword}
                    onChange={(e) => setSignupMailPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                  <button
                    disabled={
                      busy ||
                      !signupEmailValid ||
                      !signupHost ||
                      !signupMailUser.trim() ||
                      (!signupMailPassword && !savedMail)
                    }
                    title="Makes a login, opens Steam's signup, and reads the confirmation email from your mailbox"
                    onClick={openSignup}
                  >
                    <Icon name="userPlus" />
                    Open signup
                  </button>
                </div>
                <div className="add-foot">
                  {savedMail ? (
                    <span className="chip" title={`Mailbox ${savedMail.email}. The password comes from the vault.`}>
                      <Icon name="key" size={12} />
                      Saved mailbox
                    </span>
                  ) : (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={saveMailChoice}
                        onChange={(e) => setSaveMailChoice(e.target.checked)}
                      />
                      Save mailbox in vault
                    </label>
                  )}
                  {signupEmailDone && signupKnownPreset?.id === "gmail" && (
                    <span
                      className="muted"
                      title="Gmail needs a 16-character app password (2-Step Verification must be on), not your Google password"
                    >
                      Gmail: app password
                    </span>
                  )}
                  {savedMail && (
                    <button className="ghost small" onClick={forgetMail} disabled={busy}>
                      Forget
                    </button>
                  )}
                </div>
              </>
            )
          ) : (
            <div className="row">
              <input
                placeholder="Steam account name"
                value={newLoginName}
                onChange={(e) => setNewLoginName(e.target.value)}
                autoComplete="off"
              />
              <input
                type="password"
                placeholder="Password"
                title="Not stored. Only a refresh token is kept in the encrypted vault."
                value={newLoginPassword}
                onChange={(e) => setNewLoginPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && newLoginName.trim() && newLoginPassword && addWithLogin()}
                autoComplete="new-password"
              />
              <button disabled={busy || !newLoginName.trim() || !newLoginPassword} onClick={addWithLogin}>
                <Icon name="logIn" />
                Sign in
              </button>
            </div>
          )}
        </section>
      )}

      {progress.running && !settingsOpen && (
        <div className={`banner progress ${progress.kind}`} role="status" aria-live="polite">
          <div className="progress-head">
            <span className="progress-title">{syncing ? "Syncing from Steam" : "Checking cooldowns"}</span>
            {progress.total > 0 && (
              <span className="progress-count">
                {progress.done} of {progress.total}
              </span>
            )}
          </div>
          <span className="progress-phase">{progress.phase ?? "Working..."}</span>
          <div className={`progress-track${progress.total ? "" : " indeterminate"}`} aria-hidden="true">
            <div
              className="progress-fill"
              style={progress.total ? { width: `${(progress.done / progress.total) * 100}%` } : undefined}
            />
          </div>
          {progress.log.length > 0 && (
            <ol
              ref={progressLogRef}
              className="progress-log"
              style={logHeight ? { height: logHeight, maxHeight: "none" } : undefined}
            >
              {progress.log.map((entry, index) => (
                <li key={`${index}-${entry.at}`}>
                  <span className="log-time">{formatLogTime(entry.at, clock24)}</span>
                  <span className="log-text">
                    {entry.text}
                    {entry.until !== null && ` until ${formatMailTime(entry.until, clock24)}`}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {progress.log.length > 0 && (
            <div
              className="progress-grip"
              onPointerDown={startLogResize}
              title="Drag to resize"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize progress log"
            />
          )}
        </div>
      )}

      {settingsOpen ? null : rows.length === 0 ? (
        <div className="empty">
          <p>No accounts yet. Sync from Steam or add an account.</p>
        </div>
      ) : (
        <div className="grid">
          {rows.map(({ account, status }) => (
            <article
              key={account.id}
              className={`card ${status.kind}${account.id === selectedId ? " selected" : ""}${cs2MenuId === account.id ? " menu-open" : ""}`}
              onClick={() => openAccount(account.id)}
            >
              <div className="card-head">
                <Avatar url={account.avatarUrl} name={account.displayName} size="sm" />
                <div className="card-title">
                  <span className="name">{account.displayName}</span>
                  <span className="sid">{account.steamId64}</span>
                </div>
                <Pill status={status} />
              </div>
              <div className="card-foot">
                <div className="badges">
                <Badge
                  icon="monitor"
                  label={account.steamSignedIn ? "Active" : "Steam"}
                  state={account.steamSignedIn ? "active" : account.steam ? "on" : "off"}
                  title={
                    account.steamSignedIn
                      ? "Steam is signed in as this account"
                      : account.steam
                        ? "Listed in Steam on this machine"
                        : "Not listed in Steam on this machine"
                  }
                />
                <Badge
                  icon="key"
                  label="Login"
                  state={account.loginSaved ? "on" : "off"}
                  title={account.loginSaved ? "Saved login in the vault" : "No saved login"}
                />
                <Badge
                  icon={account.competitiveUnlocked ? "check" : "x"}
                  label="Competitive"
                  state={account.competitiveUnlocked ? "on" : "off"}
                  title={
                    account.competitiveUnlocked
                      ? "Competitive unlocked (from match history or set by hand in the account panel)"
                      : "Competitive locked (set by hand in the account panel)"
                  }
                />
                </div>

                <div className="cs2-menu-wrap" onClick={(e) => e.stopPropagation()}>
                  <button
                    className={`icon-btn small${cs2MenuId === account.id ? " active" : ""}`}
                    title="CS2 options"
                    aria-label="CS2 options"
                    aria-haspopup="menu"
                    aria-expanded={cs2MenuId === account.id}
                    onClick={() => setCs2MenuId(cs2MenuId === account.id ? null : account.id)}
                  >
                    <Icon name="settings" size={15} />
                  </button>
                  {cs2MenuId === account.id && (
                    <div className="cs2-menu" role="menu">
                      <button role="menuitem" onClick={() => cs2Action(account.id, "video")}>
                        <Icon name="settings" size={13} />
                        CS2 settings
                      </button>
                      <button role="menuitem" onClick={() => cs2Action(account.id, "import")} disabled={busy}>
                        <Icon name="download" size={13} />
                        Import from Steam
                      </button>
                    </div>
                  )}
                </div>
                {signInHint(account) && (
                  <span className="sign-in-hint" title={signInBlock(account) ?? undefined}>
                    {signInHint(account)}
                  </span>
                )}
                <button
                  className="ghost small sign-in"
                  disabled={busy || !!signInBlock(account)}
                  title={signInBlock(account) ?? "Restart Steam signed in as this account"}
                  onClick={(e) => {
                    e.stopPropagation();
                    signIn(account);
                  }}
                >
                  <Icon name="logIn" size={13} />
                  Sign in
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      </div>
      {!settingsOpen && (
        <AccountDrawer
          account={selectedAccount}
          now={now}
          onAccounts={setAccounts}
          onRemoved={() => setSelectedId(null)}
          onNotice={setNotice}
        />
      )}
      </div>
    </div>
  );
}
