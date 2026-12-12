import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Account, LoginStart } from "./types";
import { displayStatus } from "./status";
import { Avatar, DetailStatus, errorText, guardNotice, Section, signInBlock } from "./shared";
import { Icon, RestrictedIcon } from "./Icon";
import { copyToClipboard } from "./clipboard";
import { PersonalizeSection } from "./PersonalizeSection";

const COMPETITIVE_OPTIONS: { label: string; value: boolean }[] = [
  { label: "Unlocked", value: true },
  { label: "Locked", value: false },
];

const DRAWER_WIDTH_KEY = "nyx.drawerWidth";
const DRAWER_MIN_WIDTH = 300;

// The width the user last dragged the drawer to, or null for the default (CSS) width.
function readDrawerWidth(): number | null {
  const saved = Number(localStorage.getItem(DRAWER_WIDTH_KEY));
  return Number.isFinite(saved) && saved >= DRAWER_MIN_WIDTH ? saved : null;
}

// The account drawer beside the dashboard's account list. It always stays on screen. With no
// account selected it shows a hint; selecting a card fills it in. Removing the account clears the
// selection through onRemoved. Notices (copied, saved, and so on) are shown at the top of the
// dashboard through onNotice, not inside the drawer. Errors stay in the drawer banner.
export function AccountDrawer({
  account,
  now,
  onAccounts,
  onRemoved,
  onNotice,
}: {
  account: Account | null;
  now: Date;
  onAccounts: (accounts: Account[]) => void;
  onRemoved: () => void;
  onNotice: (text: string | null) => void;
}) {
  const asideRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | null>(readDrawerWidth);

  // Dragging the left edge sets the width in pixels. It stays between DRAWER_MIN_WIDTH and 70% of
  // the dashboard, and the last width is saved for the next time the drawer opens.
  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    const aside = asideRef.current;
    if (!aside) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = aside.getBoundingClientRect().width;
    const maxWidth = Math.max(DRAWER_MIN_WIDTH, (aside.parentElement?.clientWidth ?? 1000) * 0.7);
    let current = startWidth;
    const onMove = (ev: PointerEvent) => {
      current = Math.min(maxWidth, Math.max(DRAWER_MIN_WIDTH, startWidth + (startX - ev.clientX)));
      setWidth(current);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      localStorage.setItem(DRAWER_WIDTH_KEY, String(Math.round(current)));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  return (
    <aside className="drawer" aria-label="Account details" ref={asideRef} style={width ? { width } : undefined}>
      <div
        className="drawer-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize account panel"
        title="Drag to resize"
        onPointerDown={startResize}
      />
      <div className="drawer-head">
        <span>Account</span>
      </div>
      {account ? (
        /* key resets the form state when another account is selected. */
        <AccountPanel key={account.id} account={account} now={now} onAccounts={onAccounts} onRemoved={onRemoved} onNotice={onNotice} />
      ) : (
        <div className="drawer-empty">
          <p>Select an account to see its cooldown, login details, competitive status, and notes.</p>
        </div>
      )}
    </aside>
  );
}

function AccountPanel({
  account,
  now,
  onAccounts,
  onRemoved,
  onNotice,
}: {
  account: Account;
  now: Date;
  onAccounts: (accounts: Account[]) => void;
  onRemoved: () => void;
  onNotice: (text: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingHide, setConfirmingHide] = useState(false);
  // Login fields. Name and password are edited with the pencil buttons. Accounts without a
  // saved login start with both open. The password is cleared after use.
  const [loginName, setLoginName] = useState(account.steam?.accountName || account.loginName || "");
  const [loginPassword, setLoginPassword] = useState("");
  const [editingName, setEditingName] = useState(!account.loginSaved);
  const [editingPassword, setEditingPassword] = useState(!account.loginSaved);
  // True when the fields were filled with the login generated during signup.
  const [fromSignup, setFromSignup] = useState(false);

  // Fills the form with the signup's generated login, if this account was just created. The
  // fields show as saved values; the pencil buttons open them for editing.
  useEffect(() => {
    window.sah
      .getLoginDraft(account.id)
      .then((draft) => {
        if (!draft) return;
        setLoginName(draft.accountName);
        setLoginPassword(draft.password);
        setFromSignup(true);
        setEditingName(false);
        setEditingPassword(false);
      })
      .catch(() => undefined);
  }, [account.id]);
  const [loginGuard, setLoginGuard] = useState<LoginStart | null>(null);
  const [guardCode, setGuardCode] = useState("");
  // Notes text being edited. Reset when the saved notes change or another account is shown.
  const savedNotes = account.notes ?? "";
  const [notesValue, setNotesValue] = useState(savedNotes);
  useEffect(() => setNotesValue(savedNotes), [account.id, savedNotes]);
  const [mailCodeBusy, setMailCodeBusy] = useState(false);

  // Password shown in the panel. Loaded from the vault only when the user asks for it.
  const [shownPassword, setShownPassword] = useState<string | null>(null);

  async function copyText(text: string, what: string) {
    try {
      await copyToClipboard(text);
      onNotice(`${what} copied. Clears from the clipboard in 1 min.`);
    } catch {
      setError(`Could not copy the ${what.toLowerCase()}.`);
    }
  }

  // Loads the stored password. With copy=true it goes to the clipboard, otherwise it is shown.
  async function revealPassword(copy: boolean) {
    try {
      setError(null);
      const { password } = await window.sah.getAccountPassword(account.id);
      if (copy) await copyText(password, "Password");
      else setShownPassword(password);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Fills the Steam Guard field with the newest Steam code from the saved mailbox.
  async function fillGuardFromMail() {
    setMailCodeBusy(true);
    setError(null);
    try {
      const result = await window.sah.getGuardCode();
      if (result.code) {
        setGuardCode(result.code);
        onNotice("Steam Guard code filled from the mailbox.");
      } else {
        setError(result.note);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setMailCodeBusy(false);
    }
  }

  // Runs an IPC call with busy/error handling. Returns true on success.
  async function run(action: () => Promise<Account[]>): Promise<boolean> {
    setBusy(true);
    try {
      setError(null);
      onAccounts(await action());
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveCompetitive(unlocked: boolean) {
    if (account.competitiveUnlocked === unlocked) return;
    if (await run(() => window.sah.setCompetitive(account.id, unlocked))) onNotice("Competitive status saved.");
  }

  async function saveNotes() {
    if (await run(() => window.sah.setNotes(account.id, notesValue))) onNotice("Notes saved.");
  }

  async function refreshOne() {
    if (await run(() => window.sah.refreshCooldown(account.id))) onNotice("Cooldown checked.");
  }

  // Finishes a sign-in: waits for Steam, then saves the refresh token in the vault.
  async function finishSavedLogin(pendingId: string) {
    const result = await window.sah.loginFinish({ pendingId, accountId: account.id });
    onAccounts(result.accounts);
    onNotice(result.message);
    setLoginGuard(null);
    setGuardCode("");
    setFromSignup(false);
    setEditingName(false);
    setEditingPassword(false);
  }

  async function startSavedLogin() {
    setError(null);
    onNotice(null);
    if (/^\d{17}$/.test(loginName.trim())) {
      setError("Enter the Steam account name (login name), not the SteamID64.");
      return;
    }
    setBusy(true);
    try {
      const start = await window.sah.loginStart({
        accountId: account.id,
        accountName: loginName.trim(),
        password: loginPassword,
      });
      setLoginPassword("");
      if (start.codeFromMail) {
        await finishSavedLogin(start.pendingId);
        return;
      }
      if (start.guards.some((g) => g === "DeviceCode" || g === "EmailCode")) {
        setLoginGuard(start);
        onNotice(guardNotice(start));
        return;
      }
      // No code needed, or only approval in the Steam app is required.
      if (start.guards.length > 0) onNotice("Approve the sign-in in your Steam mobile app.");
      await finishSavedLogin(start.pendingId);
    } catch (e) {
      setLoginPassword("");
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitGuardCode() {
    if (!loginGuard) return;
    setBusy(true);
    setError(null);
    try {
      await window.sah.loginCode({ pendingId: loginGuard.pendingId, code: guardCode.trim() });
      await finishSavedLogin(loginGuard.pendingId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    // Closing the drawer after removal also clears the selection in the dashboard.
    if (await run(() => window.sah.removeAccount(account.id))) {
      onRemoved();
    }
  }

  // Removes the account and keeps sync from Steam from adding it back. Settings can show it again.
  async function hide() {
    if (await run(() => window.sah.hideAccount(account.id))) {
      setConfirmingHide(false);
      onRemoved();
    }
  }

  const status = displayStatus(account, now);
  // The Steam login name: from Steam's list when it has the account, else the name saved in the vault.
  const steamName = account.steam?.accountName || account.loginName || null;
  const editingLogin = editingName || editingPassword;

  return (
    <div className="panel">
      {error && (
        <div className="banner error">
          <span>{error}</span>
          <button
            className="icon-btn small"
            title="Dismiss"
            aria-label="Dismiss"
            onClick={() => setError(null)}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      <div className="panel-hero">
        <Avatar url={account.avatarUrl} name={account.displayName} size="lg" />
        <div className="hero-text">
          <h2>{account.displayName}</h2>
          <span className="sid sid-copy">
            <button
              type="button"
              className="sid-value"
              title="Copy SteamID64"
              onClick={() => copyText(account.steamId64, "SteamID64")}
            >
              {account.steamId64}
            </button>
            <button
              type="button"
              className="icon-btn small"
              title="Copy SteamID64"
              aria-label="Copy SteamID64"
              onClick={() => copyText(account.steamId64, "SteamID64")}
            >
              <Icon name="copy" size={12} />
            </button>
          </span>
        </div>
      </div>

      <div className={`cooldown-box ${status.kind}`}>
        <span className="cooldown-label">
          <RestrictedIcon size={12} />
          Cooldown
        </span>
        <DetailStatus status={status} />
      </div>

      <Section icon="key" title="Login details">
        <div className="row">
          <span className="muted small">Name</span>
          {editingName ? (
            <input
              placeholder="Steam account name"
              value={loginName}
              onChange={(e) => setLoginName(e.target.value)}
              autoComplete="off"
              autoFocus
            />
          ) : (
            <code>{steamName ?? "Unknown"}</code>
          )}
          <button
            className="icon-btn small"
            title={editingName ? "Stop editing the name" : "Change the login name"}
            aria-label={editingName ? "Stop editing the name" : "Change the login name"}
            aria-pressed={editingName}
            onClick={() => setEditingName(!editingName)}
          >
            <Icon name="pencil" size={12} />
          </button>
          {!editingName && (
            <button disabled={!steamName} onClick={() => copyText(steamName ?? "", "Name")}>
              Copy
            </button>
          )}
        </div>
        <div className="row">
          <span className="muted small">Password</span>
          {editingPassword ? (
            <input
              type="password"
              placeholder="Password"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && loginName.trim() && loginPassword && startSavedLogin()}
              autoComplete="new-password"
              autoFocus
            />
          ) : (
            <code>{account.passwordSaved ? (shownPassword ?? "••••••••") : "Not saved"}</code>
          )}
          <button
            className="icon-btn small"
            title={editingPassword ? "Stop editing the password" : "Change the password"}
            aria-label={editingPassword ? "Stop editing the password" : "Change the password"}
            aria-pressed={editingPassword}
            onClick={() => setEditingPassword(!editingPassword)}
          >
            <Icon name="pencil" size={12} />
          </button>
          {!editingPassword && (
            <>
              <button
                disabled={!account.passwordSaved}
                onClick={() => (shownPassword !== null ? setShownPassword(null) : revealPassword(false))}
              >
                {shownPassword !== null ? "Hide" : "Show"}
              </button>
              <button disabled={!account.passwordSaved} onClick={() => revealPassword(true)}>
                Copy
              </button>
            </>
          )}
        </div>
        <p className="muted small">
          {fromSignup
            ? "Filled with the login generated during signup. Save login again to keep it current."
            : account.loginSaved
              ? "Refresh token saved in the encrypted vault. Save again if it is rejected."
              : "Password and refresh token are kept encrypted in the vault."}
        </p>
        {loginGuard ? (
          <div className="row">
            <input
              placeholder="Steam Guard code"
              value={guardCode}
              onChange={(e) => setGuardCode(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && guardCode.trim() && submitGuardCode()}
            />
            <button
              className="ghost"
              title="Read the newest Steam code from the saved mailbox (last 15 min)"
              onClick={fillGuardFromMail}
              disabled={mailCodeBusy || busy}
            >
              <Icon name="key" />
              {mailCodeBusy ? "Reading..." : "From mailbox"}
            </button>
            <button onClick={submitGuardCode} disabled={busy || !guardCode.trim()}>
              <Icon name="check" />
              Submit
            </button>
          </div>
        ) : (
          editingLogin && (
            <div className="stack">
              <button
                className="block"
                disabled={busy || !loginName.trim() || !loginPassword}
                onClick={startSavedLogin}
              >
                <Icon name="key" />
                {account.loginSaved ? "Save login again" : "Save login"}
              </button>
              {!loginPassword && (
                <p className="muted small">
                  {editingPassword
                    ? "Type the password to save the login."
                    : "Saving needs the password. Use the pencil beside Password."}
                </p>
              )}
            </div>
          )
        )}
      </Section>

      <Section icon="monitor" title="Steam">
        <p className="muted small">
          {account.steamSignedIn
            ? "Steam is currently signed in as this account."
            : (signInBlock(account) ?? "Not the active Steam account. Sign in restarts Steam as this account.")}
        </p>
      </Section>

      <PersonalizeSection account={account} onNotice={onNotice} />

      <Section icon="key" title="Competitive">
        <p className="muted small">
          {account.competitiveMatch && account.competitiveUnlocked
            ? `Unlocked: a competitive match was found on the ${account.competitiveMatch.tab} tab (checked ${new Date(account.competitiveMatch.checkedAt).toLocaleString()}).`
            : "Nyx marks this unlocked when a competitive match shows in the match history. You can also set it by hand."}
        </p>
        <div className="seg" role="group" aria-label="Competitive status">
          {COMPETITIVE_OPTIONS.map((option) => (
            <button
              key={option.label}
              className={account.competitiveUnlocked === option.value ? "on" : ""}
              aria-pressed={account.competitiveUnlocked === option.value}
              disabled={busy}
              onClick={() => saveCompetitive(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </Section>

      <Section icon="key" title="Notes">
        <textarea
          className="notes"
          rows={3}
          maxLength={1000}
          placeholder="Anything you want to remember about this account"
          value={notesValue}
          onChange={(e) => setNotesValue(e.target.value)}
        />
        <div className="row">
          <button onClick={saveNotes} disabled={busy || notesValue.trim() === savedNotes}>
            Save notes
          </button>
        </div>
      </Section>

      <div className="panel-footer">
        {confirmingHide ? (
          <>
            <span className="small">
              Hide this account? Nyx removes it and its saved login. Sync from Steam will skip it until you add it again.
            </span>
            <button className="danger" disabled={busy} onClick={hide}>
              <Icon name="x" />
              Hide account
            </button>
            <button className="ghost" disabled={busy} onClick={() => setConfirmingHide(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="ghost" disabled={busy || !account.loginSaved} onClick={refreshOne} title={account.loginSaved ? undefined : "Save a login first"}>
              <Icon name="refresh" />
              Check now
            </button>
            <button className="ghost" disabled={busy} onClick={() => run(() => window.sah.clearCooldown(account.id))}>
              <Icon name="rotateCcw" />
              Clear cooldown
            </button>
            <button className="ghost" disabled={busy} onClick={() => setConfirmingHide(true)} title="Remove from Nyx and keep sync from adding it back">
              <Icon name="x" />
              Hide
            </button>
            <button className="danger" disabled={busy} onClick={remove}>
              <Icon name="trash" />
              Remove
            </button>
          </>
        )}
      </div>
    </div>
  );
}
