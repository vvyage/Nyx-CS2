import { useState } from "react";
import type { Account, ProfileFields } from "./types";
import { errorText, Section } from "./shared";
import { Icon } from "./Icon";
import { PictureEditor, usePictureCrop } from "./PictureCrop";

// Steam's limits, enforced again by the main process.
const LIMITS = { personaName: 64, summary: 750 };
// Small picture previews, at the sizes Steam shows in lists and chats. The tile above shows the large size.
const PREVIEW_SIZES = [64, 32];

// Edits this account's Steam profile: nickname, summary, and picture. The values are read from
// Steam when the editor opens and nothing is sent until Save. Real name is not edited here; the
// value Steam holds is sent back unchanged.
export function PersonalizeSection({ account, onNotice }: { account: Account; onNotice: (text: string | null) => void }) {
  return (
    <Section icon="pencil" title="Personalize">
      <ThisAccountProfile account={account} onNotice={onNotice} />
    </Section>
  );
}

function ThisAccountProfile({ account, onNotice }: { account: Account; onNotice: (text: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The values Steam returned last. Null until the first read succeeds.
  const [saved, setSaved] = useState<ProfileFields | null>(null);
  const [personaName, setPersonaName] = useState("");
  const [summary, setSummary] = useState("");
  const [confirmingClear, setConfirmingClear] = useState(false);
  const picture = usePictureCrop(setError);

  const loginReady = account.loginSaved;

  function applyFields(fields: ProfileFields) {
    setSaved(fields);
    setPersonaName(fields.personaName);
    setSummary(fields.summary);
  }

  // Reads the profile from Steam into the form.
  async function load() {
    setBusy(true);
    setError(null);
    try {
      applyFields(await window.sah.getProfile(account.id));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !saved) void load();
  }

  const changed =
    saved !== null &&
    (personaName !== saved.personaName ||
      summary !== saved.summary ||
      picture.picked !== null);
  const nameMissing = personaName.trim().length === 0;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const result = await window.sah.saveProfile(account.id, {
        personaName,
        realName: saved?.realName ?? "",
        summary,
        avatarDataUrl: picture.picked?.dataUrl ?? null,
      });
      picture.clear();
      onNotice(result.message);
      applyFields(await window.sah.getProfile(account.id));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function clearHistory() {
    setConfirmingClear(false);
    setBusy(true);
    setError(null);
    try {
      const result = await window.sah.clearNameHistory(account.id);
      onNotice(result.message);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const previewSrc = picture.picked?.dataUrl ?? account.avatarUrl;

  if (!open) {
    return (
      <div className="personalize-closed">
        <p className="muted small">Edit this account's Steam name, summary, and picture.</p>
        <button
          className="block"
          disabled={!loginReady}
          onClick={toggle}
          title={loginReady ? undefined : "Save a login first"}
        >
          <Icon name="pencil" />
          Edit profile
        </button>
      </div>
    );
  }

  // Small previews of the picture at Steam's list sizes. Shown only when there is a picture to preview.
  const previews =
    previewSrc && !picture.cropping ? (
      <div className="pz-previews" aria-label="Picture previews">
        {PREVIEW_SIZES.map((size) => (
          <figure key={size}>
            <img src={previewSrc} alt="" width={size} height={size} />
            <figcaption>{size} px</figcaption>
          </figure>
        ))}
      </div>
    ) : null;

  return (
    <div className="pz">
      {error && (
        <div className="banner error">
          <span>{error}</span>
        </div>
      )}
      {saved === null ? (
        <p className="muted small">{busy ? "Reading the profile from Steam..." : "The profile could not be read."}</p>
      ) : (
        <>
          <div className="pz-fields">
            <label className="pz-field">
              <span className="pz-label">Nickname</span>
              <input
                value={personaName}
                maxLength={LIMITS.personaName}
                onChange={(e) => setPersonaName(e.target.value)}
                disabled={busy}
                autoComplete="off"
              />
            </label>
          </div>

          <div className="pz-field">
            <span className="pz-label">Picture</span>
            <PictureEditor
              picture={picture}
              busy={busy}
              size={112}
              layout="row"
              placeholder={
                account.avatarUrl ? <img src={account.avatarUrl} alt="Current picture" /> : <span className="muted small">No picture</span>
              }
              aside={previews}
            />
          </div>

          <label className="pz-field">
            <span className="pz-label">
              Summary <span className="pz-count">{summary.length}/{LIMITS.summary}</span>
            </span>
            <textarea
              className="notes"
              rows={3}
              maxLength={LIMITS.summary}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              disabled={busy}
            />
          </label>

          <button className="block" disabled={busy || picture.cropping || !changed || nameMissing} onClick={save}>
            <Icon name="check" />
            Save to Steam
          </button>

          {confirmingClear ? (
            <div className="profile-confirm">
              <span className="small">
                Clear this account's name history on Steam? Past nicknames are removed from the list. This cannot be
                undone.
              </span>
              <div className="row">
                <button className="danger" disabled={busy} onClick={clearHistory}>
                  <Icon name="trash" size={13} />
                  Clear name history
                </button>
                <button className="ghost" disabled={busy} onClick={() => setConfirmingClear(false)}>
                  <Icon name="x" size={13} />
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="pz-secondary">
              <button className="ghost small" disabled={busy} onClick={load}>
                <Icon name="refresh" size={13} />
                Reload
              </button>
              <button className="ghost small" disabled={busy || !loginReady} onClick={() => setConfirmingClear(true)}>
                <Icon name="trash" size={13} />
                Clear name history
              </button>
              <button className="ghost small" disabled={busy} onClick={toggle}>
                <Icon name="x" size={13} />
                Close
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
