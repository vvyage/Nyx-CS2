export type CooldownSource = "steam-page" | "manual";


export interface Cooldown {
  source: CooldownSource;
  // Absolute UTC ISO timestamp, or null when the page had no readable value.
  expiresAt: string | null;
  parsedStatus: "cooldown" | "expired" | "clear" | "unknown" | null;
  reason: string;
  checkedAt: string;
}

export interface SteamInfo {
  accountName: string;
  personaName: string;
  rememberPassword: boolean;
}

export interface Account {
  id: string;
  name: string;
  steamId64: string;
  // Steam avatar URL from the public profile; null when unknown.
  avatarUrl: string | null;
  // null = never checked; shown as unknown, never as clear.
  cooldown: Cooldown | null;
  displayName: string;
  // Present when Steam lists this account on this machine.
  steam: SteamInfo | null;
  // True when Steam is running and currently signed in as this account.
  steamSignedIn: boolean;
  // True when a refresh token for this account is stored in the encrypted vault.
  loginSaved: boolean;
  passwordSaved: boolean;
  // The Steam login name saved in the vault, or null when none is saved.
  loginName: string | null;
  // Free text written by the user. Empty string when none.
  notes: string;
  // Competitive unlock: true (unlocked), false (locked; the default). Set by hand, or to true
  // when a competitive match is found in the match history.
  competitiveUnlocked: boolean;
  // Set when the match history showed a competitive match; null otherwise.
  competitiveMatch: { checkedAt: string; tab: string; count: number } | null;
}

export interface CooldownProgress {
  // What is running: a cooldown check, a Steam sync, or nothing.
  kind: "idle" | "refresh" | "sync";
  running: boolean;
  // Accounts finished out of the total in the current run. total is 0 until it is known.
  done: number;
  total: number;
  currentName: string | null;
  // The step in progress, e.g. "gingerbottom: applying the saved login".
  phase: string | null;
  // Most recent step results, oldest first.
  log: CooldownLogEntry[];
}

export interface CooldownLogEntry {
  // Time of the step in epoch ms. The dashboard formats it in the chosen clock format.
  at: number;
  text: string;
  // Expiry shown after the text, in epoch ms, or null.
  until: number | null;
}

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  // True after a recovery-code unlock, until the user sets a new master password.
  resetRequired?: boolean;
  // True when a Windows Hello unlock is set up for this vault.
  helloEnabled?: boolean;
}

export interface LoginStart {
  pendingId: string;
  // Steam Guard methods Steam needs, e.g. "DeviceCode", "EmailCode",
  // "DeviceConfirmation", "EmailConfirmation". Empty when no code is needed.
  guards: string[];
  // True when the Steam Guard email code was read from the saved mailbox and submitted already.
  codeFromMail?: boolean;
  // Why the code was not read from the mailbox, when it was needed and the user must type it.
  mailNote?: string | null;
}

// Mailbox (IMAP) settings used to read the Steam verification code. Stored encrypted only if the user chooses to save them.
export interface MailSettings {
  host: string;
  port: number;
  user: string;
  password: string;
}

// Generated for the signup; shown while it is open so the user can review and edit them.
export type SignupMode = "browser" | "embedded";

// Saved Steam login details for the Saved login section, filled in after a signup. The password is never stored on disk.
export interface LoginDraft {
  accountName: string;
  password: string;
}

// Saved mailbox settings without the password, which stays in the vault.
// A Steam Guard code found in the saved mailbox. receivedAt is ms since epoch.
export interface MailGuardCode {
  code: string;
  receivedAt: number;
  folder: string;
}

export interface SavedMail {
  email: string;
  host: string;
  port: number;
  user: string;
}

export interface SignupCredentials {
  username: string;
  password: string;
  mode: SignupMode;
}

export interface SignupStatus {
  open: boolean;
  message: string | null;
}

export type DisplayStatus =
  | { kind: "unknown"; detail: string }
  | { kind: "blocked"; until: Date }
  | { kind: "expired"; until: Date }
  | { kind: "clear"; detail: string };

// idle: nothing to show. available: a newer release exists. downloading: fetching it.
// downloaded: ready to install on restart.
// Notification preferences (both off by default) and the launch options kept on every account.
export interface AppSettings {
  notifyCooldownEnd: boolean;
  notifyCheckFailed: boolean;
  autoLaunchOptions: boolean;
  launchOptionsText: string;
  // Hides Nyx windows from screen capture and screen sharing.
  streamproof: boolean;
  // Interface size multiplier, 0.8 to 1.5 in steps of 0.05.
  uiScale: number;
  // Accent color as #rrggbb.
  accentColor: string;
  // Window background color as #rrggbb. The top glow is derived from it.
  backgroundColor: string;
  // Accounts hidden from sync from Steam. The name is kept so Settings can show it.
  hiddenSteamIds: HiddenAccount[];
}

export interface HiddenAccount {
  steamId64: string;
  name: string;
  // Steam picture URL at the time the account was hidden. Null when it had none.
  avatarUrl: string | null;
}

export interface UpdateStatus {
  state: "idle" | "available" | "downloading" | "downloaded";
  version: string | null;
  percent: number;
}

// One CS2 settings backup. bindingCount is null when the keys file could not be read (see bindingNote).
export interface Cs2Snapshot {
  id: string;
  createdAt: string;
  bindingCount: number | null;
  bindingNote: string | null;
  // Set on backups made by saving edits: the backup the edits started from, and how many values changed.
  basedOn?: string;
  changedSettings?: number;
  files: { name: string; size: number; sha256: string }[];
}

// One editable setting of a backup: a video option or a convar. Values are strings, as in the file.
export interface Cs2Setting {
  key: string;
  value: string;
}

// Editable settings of one backup. A file missing from the backup is null.
export interface Cs2Settings {
  video: Cs2Setting[] | null;
  convars: Cs2Setting[] | null;
}

export interface Cs2State {
  // True when Steam has CS2 settings for this account on this PC.
  available: boolean;
  // Newest first.
  snapshots: Cs2Snapshot[];
}

export interface Cs2Binding {
  key: string;
  command: string;
}

// Tabs of the CS2 window.
export type Cs2TabId = "video" | "crosshair" | "mouse" | "keybinds" | "launch";

// Changes sent to the main process. Each group maps a setting name (or key name for bindings)
// to its new value.
export interface Cs2Changes {
  video?: Record<string, string>;
  convars?: Record<string, string>;
  bindings?: Record<string, string>;
}

// Editable fields of the Steam profile (Personalize). Empty strings when Steam has none.
export interface ProfileFields {
  personaName: string;
  realName: string;
  summary: string;
}

// A profile picture picked for upload. dataUrl is a PNG, JPG, or GIF data: URL.
export interface ProfileAvatar {
  name: string;
  dataUrl: string;
}

export interface ProfileInput extends ProfileFields {
  avatarDataUrl: string | null;
}

// Nickname, optional summary, and picture for several accounts at once (the Personalization card).
// Real name is always kept. The summary is changed only when given as a string.
export interface ProfileBatchInput {
  personaName: string;
  summary?: string;
  avatarDataUrl: string | null;
}

export interface ProfileApplyResult {
  id: string;
  name: string;
  ok: boolean;
  message: string;
}

export interface DataFolderInfo {
  dir: string;
  isDefault: boolean;
}

export interface SahApi {
  getDataFolder(): Promise<DataFolderInfo>;
  chooseDataFolder(): Promise<string | null>;
  moveDataFolder(dir: string): Promise<void>;
  openDataFolder(): Promise<void>;
  listAccounts(): Promise<Account[]>;
  importRemembered(): Promise<Account[]>;
  removeAccount(id: string): Promise<Account[]>;
  hideAccount(id: string): Promise<Account[]>;
  unhideAccount(steamId64: string): Promise<AppSettings>;
  fillHiddenPictures(): Promise<AppSettings>;
  setNotes(id: string, text: string): Promise<Account[]>;
  setCompetitive(id: string, unlocked: boolean): Promise<Account[]>;
  clearCooldown(id: string): Promise<Account[]>;
  refreshCooldown(id: string): Promise<Account[]>;
  refreshAllCooldowns(): Promise<Account[]>;
  signIn(steamId64: string): Promise<{ message: string }>;
  getProfile(id: string): Promise<ProfileFields>;
  pickProfileAvatar(): Promise<ProfileAvatar | null>;
  saveProfile(id: string, input: ProfileInput): Promise<{ message: string }>;
  clearNameHistory(id: string): Promise<{ message: string }>;
  applyProfile(ids: string[], input: ProfileBatchInput): Promise<ProfileApplyResult[]>;
  vaultStatus(): Promise<VaultStatus>;
  vaultSetup(password: string): Promise<{ recoveryCode: string; status: VaultStatus }>;
  vaultUnlock(password: string): Promise<VaultStatus>;
  vaultUnlockRecovery(code: string): Promise<VaultStatus>;
  vaultResetPassword(password: string): Promise<{ recoveryCode: string; status: VaultStatus }>;
  vaultUnlockHello(): Promise<VaultStatus>;
  vaultHelloSetup(password: string): Promise<VaultStatus>;
  vaultHelloAvailable(): Promise<boolean>;
  vaultHelloEnable(): Promise<VaultStatus>;
  vaultHelloDisable(): Promise<VaultStatus>;
  vaultLock(): Promise<VaultStatus>;
  clipboardWrite(text: string): Promise<void>;
  clipboardRead(): Promise<string>;
  clipboardClear(): Promise<void>;
  reportActivity(): Promise<boolean>;
  onVaultLocked(callback: (reason: string) => void): () => void;
  // accountId is omitted when the sign-in adds a new account.
  loginStart(input: { accountId?: string; accountName: string; password: string }): Promise<LoginStart>;
  loginCode(input: { pendingId: string; code: string }): Promise<{ ok: true }>;
  loginFinish(input: { pendingId: string; accountId?: string }): Promise<{ message: string; accounts: Account[] }>;
  signupOpen(input: { email: string; mode: SignupMode; mail: MailSettings }): Promise<SignupCredentials>;
  signupStatus(): Promise<SignupStatus>;
  signupComplete(input: { username: string; password: string }): Promise<LoginStart>;
  signupCancel(): Promise<{ ok: true }>;
  getAppVersion(): Promise<string>;
  getLoginDraft(id: string): Promise<LoginDraft | null>;
  cs2List(id: string): Promise<Cs2State>;
  cs2Import(id: string): Promise<Cs2State>;
  cs2View(id: string, snapshotId: string): Promise<Cs2Binding[]>;
  cs2Settings(id: string, snapshotId: string): Promise<Cs2Settings>;
  cs2SaveSettings(
    id: string,
    snapshotId: string,
    changes: Cs2Changes,
  ): Promise<{ state: Cs2State; snapshotId: string }>;
  cs2ApplyToSteam(
    id: string,
    changes: Cs2Changes,
  ): Promise<{ state: Cs2State; backupId: string | null; changedCount: number }>;
  cs2LaunchOptions(id: string): Promise<{ available: boolean; value: string; reason: string | null; pending: string | null }>;
  cs2SetLaunchOptions(id: string, value: string): Promise<{ queued: boolean; value: string }>;
  cs2CancelLaunchOptions(id: string): Promise<{ ok: boolean }>;
  cs2Open(id: string, tab?: Cs2TabId): Promise<void>;
  onCs2Select(callback: (id: string) => void): () => void;
  onCs2Tab(callback: (tab: Cs2TabId) => void): () => void;
  getSettings(): Promise<AppSettings>;
  saveSettings(change: Partial<AppSettings>): Promise<AppSettings>;
  getMailSettings(): Promise<SavedMail | null>;
  saveMailSettings(input: { email: string; mail: MailSettings }): Promise<{ ok: true }>;
  clearMailSettings(): Promise<{ ok: true }>;
  getSteamKeyStatus(): Promise<{ saved: boolean } | null>;
  saveSteamKey(key: string): Promise<{ saved: true }>;
  clearSteamKey(): Promise<{ saved: false }>;
  getGuardCode(): Promise<{ code: string | null; note: string }>;
  getRecentGuardCodes(): Promise<{ codes: MailGuardCode[]; checkedAt: number }>;
  getAccountPassword(id: string): Promise<{ password: string }>;
  getUpdateStatus(): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  installUpdate(): Promise<{ ok: true }>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
  onAccountsChanged(callback: (accounts: Account[]) => void): () => void;
  onNotice(callback: (text: string) => void): () => void;
  onLaunchChanged(callback: (steamId64: string) => void): () => void;
  getCooldownProgress(): Promise<CooldownProgress>;
  onCooldownProgress(callback: (progress: CooldownProgress) => void): () => void;
  minimizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  revealWindow(): Promise<void>;
  setMainBoxed(boxed: boolean): Promise<void>;
  moveWindowGroup(dx: number, dy: number): Promise<void>;
  // Maximizes or restores the dashboard window. Resolves to the new state.
  toggleMaximize(): Promise<boolean>;
  onMaximizeChange(callback: (maximized: boolean) => void): () => void;
  // Switches the dashboard window in or out of fullscreen (F11). Resolves to the new state.
  toggleFullscreen(): Promise<boolean>;
}

declare global {
  interface Window {
    sah: SahApi;
  }
}
