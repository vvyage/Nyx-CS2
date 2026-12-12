// Windows Hello key for the vault, via Windows.Security.Credentials.KeyCredentialManager.
// The WinRT calls run in a short PowerShell 5.1 helper, since Electron's main process cannot call
// WinRT directly. The helper creates the key, or opens it, and signs a challenge. Hello shows its
// prompt for each sign. The signature (not the key) is used to derive the vault's wrap key.
// Electron-free so it can be tested with the child process mocked.

const { execFile } = require("node:child_process");

const KEY_NAME = "NyxVault";
const TIMEOUT_MS = 120000;

// Mode comes from NYX_HELLO_MODE (enroll | sign | remove); the challenge from NYX_HELLO_CHALLENGE (base64).
// Output is "OK" or "OK:<base64 signature>" on success, "ERR:<detail>" with exit code 1 on failure.
const SCRIPT = `
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType = WindowsRuntime]
[void][Windows.Security.Cryptography.CryptographicBuffer, Windows.Security.Cryptography, ContentType = WindowsRuntime]
$name = "${KEY_NAME}"
$asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq "IAsyncOperation\`\`1"
} | Select-Object -First 1
$asTaskAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq "IAsyncAction"
} | Select-Object -First 1
function Await($op, [Type]$resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}
function AwaitAction($op) {
  $task = $asTaskAction.Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
}
$mode = $env:NYX_HELLO_MODE
if ($mode -eq "remove") {
  AwaitAction ([Windows.Security.Credentials.KeyCredentialManager]::DeleteAsync($name))
  Write-Output "OK"
  exit 0
}
if (-not (Await ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool]))) {
  Write-Output "ERR:unsupported"
  exit 1
}
if ($mode -eq "check") {
  Write-Output "OK"
  exit 0
}
if ($mode -eq "enroll") {
  $r = Await ([Windows.Security.Credentials.KeyCredentialManager]::RequestCreateAsync($name, [Windows.Security.Credentials.KeyCredentialCreationOption]::ReplaceExisting)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
} else {
  $r = Await ([Windows.Security.Credentials.KeyCredentialManager]::OpenAsync($name)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
}
if ($r.Status -ne "Success") {
  Write-Output ("ERR:retrieve:" + $r.Status)
  exit 1
}
$challenge = [Windows.Security.Cryptography.CryptographicBuffer]::CreateFromByteArray([Convert]::FromBase64String($env:NYX_HELLO_CHALLENGE))
$op = $r.Credential.GetType().GetMethod("RequestSignAsync").Invoke($r.Credential, @($challenge))
$s = Await $op ([Windows.Security.Credentials.KeyCredentialOperationResult])
if ($s.Status -ne "Success") {
  Write-Output ("ERR:sign:" + $s.Status)
  exit 1
}
$out = @($s.Result, $null)
[Windows.Security.Cryptography.CryptographicBuffer].GetMethod("CopyToByteArray").Invoke($null, $out) | Out-Null
Write-Output ("OK:" + [Convert]::ToBase64String([byte[]]$out[1]))
`;

const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

const GENERIC_FAILURE = "Windows Hello could not complete. Try again or use the master password.";

// Turns an "ERR:<stage>:<KeyCredentialStatus>" line (or "ERR:unsupported") into a message for the user.
// Status names are from Windows.Security.Credentials.KeyCredentialStatus.
function failureMessage(line) {
  if (line === "ERR:unsupported") return "Windows Hello is not available on this PC.";
  const status = line.split(":")[2] || "";
  switch (status) {
    case "UserCanceled":
      return "Windows Hello was cancelled.";
    case "UserPrefersPassword":
      return "Windows Hello is turned off for this sign-in. Use the master password.";
    case "NotConfiguredForUser":
      return "Windows Hello is not set up for this Windows account.";
    case "NotFound":
      return "The Windows Hello key for Nyx is missing. Set up Windows Hello again.";
    case "SecurityDeviceLocked":
      return "The security device is locked. Unlock Windows and try again.";
    case "":
      return GENERIC_FAILURE;
    default:
      return `Windows Hello could not complete (${status}).`;
  }
}

function run(mode, challenge) {
  const env = { ...process.env, NYX_HELLO_MODE: mode, NYX_HELLO_CHALLENGE: challenge ? challenge.toString("base64") : "" };
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", ENCODED],
      { env, windowsHide: true, timeout: TIMEOUT_MS },
      (error, stdout) => {
        const line = String(stdout || "").trim().split(/\r?\n/).pop() || "";
        if (line.startsWith("OK:")) return resolve(Buffer.from(line.slice(3), "base64"));
        if (line === "OK") return resolve(null);
        if (line.startsWith("ERR:")) return reject(new Error(failureMessage(line)));
        reject(new Error(GENERIC_FAILURE));
      },
    );
  });
}

// True when this PC supports Windows Hello for the app (KeyCredentialManager.IsSupportedAsync).
// Never prompts and never rejects; any failure to check counts as not available.
function available() {
  return run("check", null).then(
    () => true,
    () => false,
  );
}

// Creates the Hello key (replacing any earlier one) and signs the challenge. Returns the signature.
function enroll(challenge) {
  return run("enroll", challenge);
}

// Signs the challenge with the existing key. Returns the signature.
function sign(challenge) {
  return run("sign", challenge);
}

function remove() {
  return run("remove", null);
}

module.exports = { available, enroll, sign, remove, failureMessage, KEY_NAME };
