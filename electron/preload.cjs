const { contextBridge, ipcRenderer } = require("electron");

// Narrow API surface: the renderer cannot reach Node or arbitrary IPC channels.
contextBridge.exposeInMainWorld("sah", {
  listAccounts: () => ipcRenderer.invoke("accounts:list"),
  importRemembered: () => ipcRenderer.invoke("accounts:importRemembered"),
  removeAccount: (id) => ipcRenderer.invoke("accounts:remove", id),
  // Removes the account and keeps sync from Steam from adding it back.
  hideAccount: (id) => ipcRenderer.invoke("accounts:hide", id),
  // Lets a hidden account be added by sync again. Resolves with the saved settings.
  unhideAccount: (steamId64) => ipcRenderer.invoke("accounts:unhide", steamId64),
  // Fetches pictures for hidden accounts that have none. Resolves with the saved settings.
  fillHiddenPictures: () => ipcRenderer.invoke("accounts:fillHiddenPictures"),
  setNotes: (id, text) => ipcRenderer.invoke("accounts:setNotes", id, text),
  setCompetitive: (id, unlocked) => ipcRenderer.invoke("accounts:setCompetitive", id, unlocked),
  clearCooldown: (id) => ipcRenderer.invoke("accounts:clearCooldown", id),
  refreshCooldown: (id) => ipcRenderer.invoke("accounts:refreshOne", id),
  refreshAllCooldowns: () => ipcRenderer.invoke("accounts:refreshAll"),
  signIn: (steamId64) => ipcRenderer.invoke("steam:signIn", steamId64),
  // Steam profile editor (Personalize).
  getProfile: (id) => ipcRenderer.invoke("profile:get", id),
  pickProfileAvatar: () => ipcRenderer.invoke("profile:pickAvatar"),
  saveProfile: (id, input) => ipcRenderer.invoke("profile:save", id, input),
  clearNameHistory: (id) => ipcRenderer.invoke("profile:clearNameHistory", id),
  applyProfile: (ids, input) => ipcRenderer.invoke("profile:applyToAccounts", ids, input),
  vaultStatus: () => ipcRenderer.invoke("vault:status"),
  vaultSetup: (password) => ipcRenderer.invoke("vault:setup", password),
  vaultUnlock: (password) => ipcRenderer.invoke("vault:unlock", password),
  vaultUnlockRecovery: (code) => ipcRenderer.invoke("vault:unlockRecovery", code),
  vaultResetPassword: (password) => ipcRenderer.invoke("vault:resetPassword", password),
  vaultUnlockHello: () => ipcRenderer.invoke("vault:unlockHello"),
  vaultHelloSetup: (password) => ipcRenderer.invoke("vault:helloSetup", password),
  vaultHelloAvailable: () => ipcRenderer.invoke("vault:helloAvailable"),
  vaultHelloEnable: () => ipcRenderer.invoke("vault:helloEnable"),
  vaultHelloDisable: () => ipcRenderer.invoke("vault:helloDisable"),
  vaultLock: () => ipcRenderer.invoke("vault:lock"),
  clipboardWrite: (text) => ipcRenderer.invoke("clipboard:write", text),
  clipboardRead: () => ipcRenderer.invoke("clipboard:read"),
  clipboardClear: () => ipcRenderer.invoke("clipboard:clear"),
  // Tells the main process the user is active, which restarts the idle auto-lock countdown.
  reportActivity: () => ipcRenderer.invoke("vault:activity"),
  // Fired when the vault locks by itself (idle, screen lock, or sleep). Returns an unsubscribe function.
  onVaultLocked: (callback) => {
    const listener = (_event, reason) => callback(reason);
    ipcRenderer.on("vault:locked", listener);
    return () => ipcRenderer.removeListener("vault:locked", listener);
  },
  loginStart: (input) => ipcRenderer.invoke("login:start", input),
  loginCode: (input) => ipcRenderer.invoke("login:code", input),
  loginFinish: (input) => ipcRenderer.invoke("login:finish", input),
  signupOpen: (input) => ipcRenderer.invoke("signup:open", input),
  signupStatus: () => ipcRenderer.invoke("signup:status"),
  signupComplete: (input) => ipcRenderer.invoke("signup:complete", input),
  signupCancel: () => ipcRenderer.invoke("signup:cancel"),
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  getLoginDraft: (id) => ipcRenderer.invoke("accounts:loginDraft", id),
  cs2List: (id) => ipcRenderer.invoke("cs2:list", id),
  cs2Import: (id) => ipcRenderer.invoke("cs2:import", id),
  cs2View: (id, snapshotId) => ipcRenderer.invoke("cs2:view", id, snapshotId),
  cs2Settings: (id, snapshotId) => ipcRenderer.invoke("cs2:settings", id, snapshotId),
  cs2SaveSettings: (id, snapshotId, changes) => ipcRenderer.invoke("cs2:saveSettings", id, snapshotId, changes),
  cs2ApplyToSteam: (id, changes) => ipcRenderer.invoke("cs2:applyToSteam", id, changes),
  cs2LaunchOptions: (id) => ipcRenderer.invoke("cs2:launchOptions", id),
  cs2SetLaunchOptions: (id, value) => ipcRenderer.invoke("cs2:setLaunchOptions", id, value),
  cs2CancelLaunchOptions: (id) => ipcRenderer.invoke("cs2:cancelLaunchOptions", id),
  // Opens (or re-targets) the CS2 window across the top of the main window.
  cs2Open: (id, tab) => ipcRenderer.invoke("cs2:open", id, tab),
  // Fired in the CS2 window when the main window asks for another account.
  onCs2Select: (callback) => {
    const listener = (_event, id) => callback(id);
    ipcRenderer.on("cs2:select", listener);
    return () => ipcRenderer.removeListener("cs2:select", listener);
  },
  // Fired in an already-open CS2 window when the main window asks for another tab.
  onCs2Tab: (callback) => {
    const listener = (_event, tab) => callback(tab);
    ipcRenderer.on("cs2:tab", listener);
    return () => ipcRenderer.removeListener("cs2:tab", listener);
  },
  // Where Nyx keeps its data, whether that is the default folder, and the folder pickers.
  getDataFolder: () => ipcRenderer.invoke("data:get"),
  chooseDataFolder: () => ipcRenderer.invoke("data:choose"),
  // Copies the data to the chosen folder and restarts Nyx. The promise does not resolve on success.
  moveDataFolder: (dir) => ipcRenderer.invoke("data:move", dir),
  openDataFolder: () => ipcRenderer.invoke("data:open"),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (change) => ipcRenderer.invoke("settings:save", change),
  getMailSettings: () => ipcRenderer.invoke("mail:get"),
  saveMailSettings: (input) => ipcRenderer.invoke("mail:save", input),
  clearMailSettings: () => ipcRenderer.invoke("mail:clear"),
  // Steam Web API key for profile sync. The status is null while the vault is locked.
  getSteamKeyStatus: () => ipcRenderer.invoke("steamKey:status"),
  saveSteamKey: (key) => ipcRenderer.invoke("steamKey:save", key),
  clearSteamKey: () => ipcRenderer.invoke("steamKey:clear"),
  getGuardCode: () => ipcRenderer.invoke("mail:guardCode"),
  getRecentGuardCodes: () => ipcRenderer.invoke("mail:recentCodes"),
  getAccountPassword: (id) => ipcRenderer.invoke("accounts:password", id),
  getUpdateStatus: () => ipcRenderer.invoke("update:status"),
  downloadUpdate: () => ipcRenderer.invoke("update:download"),
  installUpdate: () => ipcRenderer.invoke("update:install"),
  // Fired as the update check and download change. Returns an unsubscribe function.
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("update:status", listener);
    return () => ipcRenderer.removeListener("update:status", listener);
  },
  getCooldownProgress: () => ipcRenderer.invoke("cooldowns:progressState"),
  minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: () => ipcRenderer.invoke("window:toggleMaximize"),
  // Fired when the dashboard is maximized or restored. Returns an unsubscribe function.
  onMaximizeChange: (callback) => {
    const listener = (_event, maximized) => callback(maximized === true);
    ipcRenderer.on("window:maximized", listener);
    return () => ipcRenderer.removeListener("window:maximized", listener);
  },
  toggleFullscreen: () => ipcRenderer.invoke("window:toggleFullscreen"),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  // Shows the window once it has mounted. Resolves when the call is handled.
  revealWindow: () => ipcRenderer.invoke("window:reveal"),
  setMainBoxed: (boxed) => ipcRenderer.invoke("window:setMainBoxed", boxed),
  // Moves the main window by a pixel offset.
  moveWindowGroup: (dx, dy) => ipcRenderer.invoke("window:moveGroup", dx, dy),
  // Fired when a background task finishes (for example the CS2 license request). Returns an unsubscribe function.
  onNotice: (callback) => {
    const listener = (_event, text) => callback(text);
    ipcRenderer.on("app:notice", listener);
    return () => ipcRenderer.removeListener("app:notice", listener);
  },
  // Fired with a SteamID64 when Nyx writes that account's launch options while Steam is closed.
  onLaunchChanged: (callback) => {
    const listener = (_event, steamId64) => callback(steamId64);
    ipcRenderer.on("cs2:launchChanged", listener);
    return () => ipcRenderer.removeListener("cs2:launchChanged", listener);
  },
  // Fired as each account read starts and finishes. Returns an unsubscribe function.
  onCooldownProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("cooldowns:progress", listener);
    return () => ipcRenderer.removeListener("cooldowns:progress", listener);
  },
  // Fired after automatic or manual page reads finish. Returns an unsubscribe function.
  onAccountsChanged: (callback) => {
    const listener = (_event, accounts) => callback(accounts);
    ipcRenderer.on("accounts:changed", listener);
    return () => ipcRenderer.removeListener("accounts:changed", listener);
  },
});
