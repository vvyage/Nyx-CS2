import { useState } from "react";
import type { Account, ProfileApplyResult } from "./types";
import { Avatar, errorText, Switch } from "./shared";
import { Icon } from "./Icon";
import { PictureEditor, usePictureCrop } from "./PictureCrop";

// Steam's limits, enforced again by the main process.
const NAME_MAX = 64;
const SUMMARY_MAX = 750;

// Which confirmation is open in the footer, if any.
type Confirm = "apply" | "clear" | null;

// Sets one nickname, picture, and (optionally) summary on the Steam profiles of the selected
// accounts, or clears their name history. Real name is never changed here. Accounts without a
// saved login cannot be selected.
export function ProfileCard({
  accounts,
  onNotice,
  onClose,
}: {
  accounts: Account[];
  onNotice: (text: string | null) => void;
  onClose: () => void;
}) {
  const [personaName, setPersonaName] = useState("");
  const [withSummary, setWithSummary] = useState(false);
  const [summary, setSummary] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<ProfileApplyResult[] | null>(null);
  const picture = usePictureCrop(setError);

  const eligible = accounts.filter((account) => account.loginSaved);
  const nameReady = personaName.trim().length > 0;
  const count = selected.length;
  const allChosen = eligible.length > 0 && count === eligible.length;
  const canApply = !busy && !picture.cropping && count > 0 && nameReady;
  const canClear = !busy && count > 0;
  const countLabel = `${count} account${count === 1 ? "" : "s"}`;

  // Why Apply is off, shown beside it.
  const hint =
    count === 0
      ? "Select at least one account."
      : !nameReady
        ? "Enter a nickname."
        : picture.cropping
          ? "Finish cropping the picture first."
          : null;

  function toggle(id: string) {
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
    setConfirm(null);
  }

  function toggleAll() {
    setSelected(allChosen ? [] : eligible.map((account) => account.id));
    setConfirm(null);
  }

  async function apply() {
    setConfirm(null);
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const list = await window.sah.applyProfile(selected, {
        personaName: personaName.trim(),
        ...(withSummary ? { summary } : {}),
        avatarDataUrl: picture.picked?.dataUrl ?? null,
      });
      setResults(list);
      const okCount = list.filter((item) => item.ok).length;
      if (okCount === list.length) {
        onNotice(`Profile updated on ${okCount} account${okCount === 1 ? "" : "s"}.`);
      } else {
        setError(`Updated ${okCount} of ${list.length}. The rest failed, see below.`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // Clears the name history of each selected account, one after another.
  async function clearHistory() {
    setConfirm(null);
    setBusy(true);
    setError(null);
    setResults(null);
    const list: ProfileApplyResult[] = [];
    for (const id of selected) {
      const account = accounts.find((item) => item.id === id);
      const name = account?.name ?? id;
      try {
        const result = await window.sah.clearNameHistory(id);
        list.push({ id, name, ok: true, message: result.message });
      } catch (e) {
        list.push({ id, name, ok: false, message: errorText(e) });
      }
    }
    setResults(list);
    const okCount = list.filter((item) => item.ok).length;
    if (okCount === list.length) {
      onNotice(`Name history cleared on ${okCount} account${okCount === 1 ? "" : "s"}.`);
    } else {
      setError(`Cleared ${okCount} of ${list.length}. The rest failed, see below.`);
    }
    setBusy(false);
  }

  return (
    <section className="add-card profile-card" aria-label="Personalization">
      <header className="profile-card-head">
        <div className="profile-card-heading">
          <span className="profile-card-title">Personalization</span>
          <span className="muted small">Sets the nickname, picture, and summary on the selected accounts.</span>
        </div>
        <button className="ghost icon-only" title="Close" aria-label="Close profile" onClick={onClose} disabled={busy}>
          <Icon name="x" size={14} />
        </button>
      </header>

      {error && (
        <div className="banner error">
          <span>{error}</span>
        </div>
      )}

      <div className="profile-card-body">
        <div className="profile-panel">
          <span className="profile-panel-title">Identity</span>
          <PictureEditor
            picture={picture}
            busy={busy}
            size={150}
            placeholder={<span className="muted small">No picture</span>}
          />
          <label className="stack">
            <span className="profile-field-label">
              Nickname <span className="muted">({personaName.length}/{NAME_MAX})</span>
            </span>
            <input
              value={personaName}
              maxLength={NAME_MAX}
              placeholder="Steam nickname"
              disabled={busy}
              autoComplete="off"
              onChange={(e) => {
                setPersonaName(e.target.value);
                setConfirm(null);
              }}
            />
          </label>
          <div className="profile-summary">
            <div className="profile-summary-head">
              <span className="profile-field-label">
                Summary <span className="muted">({summary.length}/{SUMMARY_MAX})</span>
              </span>
              <Switch
                checked={withSummary}
                disabled={busy}
                label="Also set the summary"
                onChange={(on) => {
                  setWithSummary(on);
                  setConfirm(null);
                }}
              />
            </div>
            <textarea
              className="profile-summary-text"
              maxLength={SUMMARY_MAX}
              value={summary}
              disabled={busy || !withSummary}
              placeholder={withSummary ? "Summary text" : "Off: each account keeps its current summary"}
              onChange={(e) => {
                setSummary(e.target.value);
                setConfirm(null);
              }}
            />
          </div>
          <button className="ghost small profile-clear" disabled={!canClear} onClick={() => setConfirm("clear")}>
            <Icon name="trash" size={13} />
            Clear name history
          </button>
        </div>

        <div className="profile-panel">
          <div className="profile-panel-row">
            <span className="profile-panel-title">Accounts</span>
            <span className="muted small">
              {count} of {eligible.length} selected
            </span>
            <button className="ghost small" disabled={busy || eligible.length === 0} onClick={toggleAll}>
              {allChosen ? "Clear" : "Select all"}
            </button>
          </div>
          {accounts.length === 0 ? (
            <p className="muted small">No accounts yet.</p>
          ) : (
            <ul className="profile-accounts">
              {accounts.map((account) => {
                const checked = selected.includes(account.id);
                const usable = account.loginSaved;
                return (
                  <li key={account.id}>
                    <label className={`profile-account${checked ? " on" : ""}${usable ? "" : " off"}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy || !usable}
                        onChange={() => toggle(account.id)}
                      />
                      <Avatar url={account.avatarUrl} name={account.displayName} size="sm" />
                      <span className="profile-account-name">{account.name}</span>
                      {!usable && <span className="chip">No saved login</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {results && (
        <ul className="profile-results" aria-label="Results">
          {results.map((item) => (
            <li key={item.id} className={item.ok ? "ok" : "bad"}>
              <span className="profile-result-name">{item.name}</span>
              <span className="muted small">{item.message}</span>
            </li>
          ))}
        </ul>
      )}

      <footer className="profile-card-foot">
        {confirm === "apply" ? (
          <span className="profile-status small">
            Change the public Steam profile of {countLabel}?
            {withSummary && (
              <>
                {" "}
                {summary.trim() === ""
                  ? "The summary is set to empty on each, which clears it."
                  : "The summary is replaced on each."}
              </>
            )}
          </span>
        ) : confirm === "clear" ? (
          <span className="profile-status small">
            Clear the name history of {countLabel}? Past nicknames are removed from the list. This cannot be undone.
          </span>
        ) : (
          <span className="profile-status muted small">{busy ? "Working, one account at a time..." : hint}</span>
        )}
        <div className="profile-card-buttons">
          {confirm === "apply" && (
            <>
              <button className="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                <Icon name="x" size={13} />
                Cancel
              </button>
              <button disabled={busy} onClick={apply}>
                <Icon name="check" />
                Apply
              </button>
            </>
          )}
          {confirm === "clear" && (
            <>
              <button className="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                <Icon name="x" size={13} />
                Cancel
              </button>
              <button className="danger" disabled={busy} onClick={clearHistory}>
                <Icon name="trash" size={13} />
                Clear name history
              </button>
            </>
          )}
          {confirm === null && (
            <>
              <button disabled={!canApply} onClick={() => setConfirm("apply")}>
                <Icon name="check" />
                Apply to {countLabel}
              </button>
            </>
          )}
        </div>
      </footer>
    </section>
  );
}
