// The worker publishes separate discovery records for its socket and the installed command's executable.
import { closeSync, fchmodSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { conductorStateRoot, currentFile } from "../shared/paths";
import { CLIENT_BIN } from "../shared/client-help";

export { currentFile };

export function clientPathsFile(home: string): string {
  return join(dirname(currentFile(home)), "client-paths");
}

function replaceFile(file: string, text: string, pid: number, mode: number): void {
  const temp = `${file}.${pid}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fchmodSync(fd, mode);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Preserve the original write or rename failure.
    }
    throw error;
  }
}

/** Publish the launcher sentinel first, then the socket, then the usable launcher. */
export function writeCurrent(home: string, info: { socket: string; pluginRoot: string; node: string; pid: number }, log: (message: string) => void = console.warn): void {
  mkdirSync(conductorStateRoot(home), { recursive: true, mode: 0o700 });
  const { socket, pluginRoot, node, pid } = info;
  const launcher = resolve(pluginRoot, "bin", CLIENT_BIN);
  const fallback = resolve(node);
  const paths = clientPathsFile(home);
  replaceFile(paths, `${pid}\n\n\n`, pid, 0o600);
  replaceFile(currentFile(home), `${JSON.stringify({ socket, pluginRoot, pid, startedAt: new Date().toISOString() }, null, 2)}\n`, pid, 0o600);
  if (/[\r\n]/.test(launcher) || /[\r\n]/.test(fallback)) {
    log(`${CLIENT_BIN}: launcher metadata is unavailable because an executable path contains CR or LF`);
    return;
  }
  replaceFile(paths, `${pid}\n${launcher}\n${fallback}\n`, pid, 0o600);
}

const shellQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

const windowsMetadataCheck = String.raw`
$ErrorActionPreference = 'Stop'
try {
  try { $root = Get-Item -LiteralPath $env:CONDUCTOR_STATE_ROOT -Force }
  catch [System.Management.Automation.ItemNotFoundException] { exit 2 }
  if (($root.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $root -isnot [IO.DirectoryInfo]) { exit 1 }
  try { $file = Get-Item -LiteralPath $env:CONDUCTOR_CLIENT_PATHS -Force }
  catch [System.Management.Automation.ItemNotFoundException] { exit 2 }
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file -isnot [IO.FileInfo]) { exit 1 }

  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class ConductorFileMetadata {
  [StructLayout(LayoutKind.Sequential)]
  private struct FileInfo {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll")]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);

  public static bool IsSingleLinkFile(string path) {
    // Attribute handle, no access to the contents; do not follow a reparse point.
    using (var handle = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero)) {
      FileInfo info;
      return !handle.IsInvalid && GetFileInformationByHandle(handle, out info)
        && (info.Attributes & 0x410) == 0 && info.Links == 1;
    }
  }
}
'@
  if (-not [ConductorFileMetadata]::IsSingleLinkFile($file.FullName)) { exit 1 }
  exit 0
} catch { exit 1 }
`;

function clientScript(file: string): string {
  const windows = process.platform === "win32";
  const metadata = windows ? file.replaceAll("\\", "/") : file;
  const ownerStat = process.platform === "darwin" ? "stat -f '%u %Lp'" : "stat -c '%u %a'";
  const linkStat = process.platform === "darwin" ? "stat -f '%l'" : "stat -c '%h'";
  return [
    "#!/bin/sh",
    "# Installed by Conductor. Runs the public CLI of the plugin currently published by Orca.",
    `info=${shellQuote(metadata)}`,
    'root=${info%/*}',
    'unsafe() { echo "orca-conductor: unsafe launcher metadata path" >&2; exit 1; }',
    'absent() { echo "orca-conductor: start the plugin in Orca first" >&2; exit 2; }',
    ...(windows ? [
      'CONDUCTOR_STATE_ROOT="$root" CONDUCTOR_CLIENT_PATHS="$info" MSYS2_ENV_CONV_EXCL=CONDUCTOR_STATE_ROOT\\;CONDUCTOR_CLIENT_PATHS MSYS2_ARG_CONV_EXCL="*" \\',
      `  powershell.exe -NoProfile -NonInteractive -Command ${shellQuote(windowsMetadataCheck)} >/dev/null 2>&1`,
      'case "$?" in 0) ;; 2) absent ;; *) unsafe ;; esac',
    ] : [
      '[ ! -L "$root" ] || unsafe',
      '[ -e "$root" ] || absent',
      '[ -d "$root" ] && [ -r "$root" ] && [ -x "$root" ] || unsafe',
      'uid=$(id -u 2>/dev/null) || unsafe',
      `owner=$(${ownerStat} "$root" 2>/dev/null) || unsafe`,
      'case "$owner" in "$uid "*[0-7]00) ;; *) unsafe ;; esac',
      '[ ! -L "$info" ] || unsafe',
      '[ -e "$info" ] || absent',
      '[ -f "$info" ] || unsafe',
      `links=$(${linkStat} "$info" 2>/dev/null) || unsafe`,
      '[ "$links" = 1 ] || unsafe',
    ]),
    "read_paths() {",
    "  IFS= read -r pid && IFS= read -r bin && IFS= read -r node || return 1",
    "  extra=",
    '  ! IFS= read -r extra && [ -z "$extra" ]',
    "}",
    'read_paths 2>/dev/null < "$info" || absent',
    'case "$pid" in [1-9]*) ;; *) absent ;; esac',
    'case "$pid" in *[!0-9]*) absent ;; esac',
    'if [ -z "$bin" ] && [ -z "$node" ]; then',
    '  echo "orca-conductor: launcher metadata is unavailable" >&2',
    "  exit 1",
    "fi",
    "cr=$(printf '\\r')",
    'case "$bin$node" in *"$cr"*) absent ;; esac',
    ...(windows ? [
      String.raw`absolute() { case "$1" in [a-zA-Z]:[\\/]*|\\\\*|//*) return 0 ;; *) return 1 ;; esac; }`,
      'absolute "$bin" && absolute "$node" || absent',
      'bin=$(cygpath -m -- "$bin" 2>/dev/null) || absent',
      'node=$(cygpath -m -- "$node" 2>/dev/null) || absent',
    ] : [
      'case "$bin" in /*) ;; *) absent ;; esac',
      'case "$node" in /*) ;; *) absent ;; esac',
    ]),
    '[ -f "$bin" ] && [ -x "$bin" ] || absent',
    'if [ "${AGENT_TEAM_NODE+x}" != x ]; then',
    '  AGENT_TEAM_NODE=$node',
    '  export AGENT_TEAM_NODE',
    'fi',
    'exec "$bin" "$@"',
    "",
  ].join("\n");
}

/** Installs a fresh wrapper for the current host and returns its path. */
export function installClientCommand(home: string): string {
  const dir = join(home, ".local", "bin");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, CLIENT_BIN);
  replaceFile(path, clientScript(resolve(clientPathsFile(home))), process.pid, 0o755);
  return path;
}
