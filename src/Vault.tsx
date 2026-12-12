import { useEffect, useState } from "react";
import type { VaultStatus } from "./types";
import { UpdateButton } from "./shared";
import { Icon } from "./Icon";
import { copyToClipboard } from "./clipboard";

const MIN_PASSWORD = 12;

// The recovery code is clickable and has a copy button underneath. Both copy through the clipboard
// helper, so the value is cleared after a minute like other copied secrets.
function RecoveryCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  async function copy() {
    try {
      await copyToClipboard(code);
      setFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`recovery recovery-copy${copied ? " copied" : ""}`}
        onClick={copy}
        aria-label="Copy recovery code"
      >
        {code}
      </button>
      <button
        className={`ghost copy-btn${copied ? " copied" : ""}`}
        onClick={copy}
        aria-label="Copy recovery code"
      >
        {/* The key changes on each copy, so the icon animates again. */}
        <span key={copied ? "done" : "idle"} className="copy-icon">
          <Icon name={copied ? "check" : "copy"} size={14} />
        </span>
        {copied ? "Copied" : failed ? "Could not copy" : "Copy code"}
      </button>
    </>
  );
}

// First run: set the master password and show the recovery code once.
export function VaultSetup({ onDone }: { onDone: (status: VaultStatus) => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create() {
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await window.sah.vaultSetup(password);
      setPassword("");
      setConfirm("");
      setRecoveryCode(result.recoveryCode);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gate">
      <div className="gate-card">
        <h1>Create vault</h1>
        {recoveryCode ? (
          <>
            <p className="muted small">
              Write this recovery code down and keep it somewhere safe. It is shown only once. If you forget
              the master password, this code is the only way to open the vault.
            </p>
            <RecoveryCode code={recoveryCode} />
            <button onClick={() => onDone({ exists: true, unlocked: true })}>I saved the code</button>
          </>
        ) : (
          <>
            <p className="muted small">
              Saved Steam logins are encrypted with this master password. The app keeps nothing readable on disk.
            </p>
            <input
              type="password"
              placeholder="Master password (12+ characters)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <input
              type="password"
              placeholder="Repeat master password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && create()}
            />
            {error && <p className="error-text">{error}</p>}
            <button onClick={create} disabled={busy || !password || !confirm}>
              {busy ? "Creating..." : "Create vault"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// Shown after a recovery-code unlock. Sets a new master password, then shows the new recovery
// code once. The old recovery code no longer works.
export function VaultReset({ onDone }: { onDone: (status: VaultStatus) => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reset() {
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await window.sah.vaultResetPassword(password);
      setPassword("");
      setConfirm("");
      setRecoveryCode(result.recoveryCode);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gate">
      <div className="gate-card">
        <h1>{recoveryCode ? "New recovery code" : "Set new master password"}</h1>
        {recoveryCode ? (
          <>
            <p className="muted small">
              Your master password has been changed. The old recovery code no longer works. Write this new one
              down. It is shown only once.
            </p>
            <RecoveryCode code={recoveryCode} />
            <button onClick={() => onDone({ exists: true, unlocked: true })}>I saved the code</button>
          </>
        ) : (
          <>
            <p className="muted small">
              Choose a new master password. Saved Steam logins stay as they are. A new recovery code is issued
              after this.
            </p>
            <input
              type="password"
              placeholder="New master password (12+ characters)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <input
              type="password"
              placeholder="Repeat new master password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && reset()}
            />
            {error && <p className="error-text">{error}</p>}
            <button onClick={reset} disabled={busy || !password || !confirm}>
              {busy ? "Saving..." : "Set master password"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// Message for a failed IPC call. Electron prefixes errors from the main process; strip that.
function cleanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

// Each launch: unlock with the master password, or with the recovery code. With Windows Hello on,
// a Hello button unlocks without typing. With it off, the password field can set Hello up.
export function VaultUnlock({
  onDone,
  helloEnabled = false,
}: {
  onDone: (status: VaultStatus) => void;
  helloEnabled?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [useCode, setUseCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which action is running. Only one runs at a time, and each shows its own label.
  const [pending, setPending] = useState<"unlock" | "hello" | "setup" | null>(null);
  const busy = pending !== null;
  // null until the check finishes. Hello controls show only when this PC supports it.
  const [helloAvailable, setHelloAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    window.sah
      .vaultHelloAvailable()
      .then((ok) => active && setHelloAvailable(ok))
      .catch(() => active && setHelloAvailable(false));
    return () => {
      active = false;
    };
  }, []);

  async function unlockHello() {
    setPending("hello");
    setError(null);
    try {
      onDone(await window.sah.vaultUnlockHello());
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setPending(null);
    }
  }

  async function unlock() {
    setPending("unlock");
    setError(null);
    try {
      const status = useCode
        ? await window.sah.vaultUnlockRecovery(code)
        : await window.sah.vaultUnlock(password);
      setPassword("");
      setCode("");
      onDone(status);
    } catch (e) {
      // The main process reports a wrong secret with one generic message. Show a short one per mode.
      const raw = cleanError(e);
      setError(/Wrong master password/.test(raw) ? (useCode ? "Incorrect recovery code." : "Incorrect password.") : raw);
    } finally {
      setPending(null);
    }
  }

  // Unlocks with the password and adds the Hello unlock. Hello is approved in its own prompt.
  async function setupHello() {
    setPending("setup");
    setError(null);
    try {
      const status = await window.sah.vaultHelloSetup(password);
      setPassword("");
      onDone(status);
    } catch (e) {
      const raw = cleanError(e);
      setError(/Wrong master password/.test(raw) ? "Incorrect password." : raw);
    } finally {
      setPending(null);
    }
  }

  function toggleMode() {
    setUseCode(!useCode);
    setError(null);
  }

  return (
    <div className="gate">
      <div className="gate-card">
        <h1>{useCode ? "Recover" : "Unlock vault"}</h1>
        {useCode ? (
          <input
            placeholder="Recovery code"
            value={code}
            disabled={busy}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && unlock()}
          />
        ) : (
          <input
            type="password"
            placeholder="Master password"
            value={password}
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && unlock()}
          />
        )}
        {error && <p className="error-text">{error}</p>}
        <button onClick={unlock} disabled={busy || (useCode ? !code : !password)}>
          <Icon name={useCode ? "rotateCcw" : "lock"} size={14} />
          {useCode
            ? pending === "unlock" ? "Recovering..." : "Recover Nyx"
            : pending === "unlock" ? "Unlocking..." : "Unlock"}
        </button>
        {!useCode && helloAvailable === false && (
          <p className="muted small">Windows Hello is not available on this PC. Use the master password.</p>
        )}
        {!useCode && helloAvailable === true && helloEnabled && (
          <button className="ghost" onClick={unlockHello} disabled={busy}>
            <Icon name="key" size={14} />
            {pending === "hello" ? "Waiting for Windows Hello..." : "Unlock with Windows Hello"}
          </button>
        )}
        {!useCode && helloAvailable === true && !helloEnabled && (
          <>
            <p className="muted small">
              Windows Hello unlocks without typing the password. Enter the master password above, then set it up.
            </p>
            <button className="ghost" onClick={setupHello} disabled={busy || !password}>
              <Icon name="key" size={14} />
              {pending === "setup" ? "Waiting for Windows Hello..." : "Set up Windows Hello"}
            </button>
          </>
        )}
        <button className="ghost small" onClick={toggleMode} disabled={busy}>
          <Icon name={useCode ? "lock" : "shield"} size={13} />
          {useCode ? "Use master password" : "Use recovery code instead"}
        </button>
        <UpdateButton onError={setError} />
      </div>
    </div>
  );
}
