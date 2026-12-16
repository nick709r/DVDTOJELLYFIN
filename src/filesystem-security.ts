import { access, lstat, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function normalizeAbsoluteConfiguredPath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
    throw new Error("Path must be an absolute filesystem path");
  }
  if (value.includes("\0")) throw new Error("Path must not contain NUL characters");

  if (process.platform === "win32") {
    if (!/^[A-Za-z]:[\\/]/.test(value)) throw new Error("Path must be an absolute Windows filesystem path");
  } else if (!value.startsWith("/") || value.includes("\\")) {
    throw new Error("Path must be an absolute Linux filesystem path");
  }

  const parts = value.split(/[\\/]+/);
  if (parts.includes("..") || parts.includes(".")) {
    throw new Error("Path must not contain traversal components");
  }
  const normalized = resolve(value);
  if (!isAbsolute(normalized)) throw new Error("Path must be absolute");
  return normalized;
}

export async function assertNoSymlinkComponents(path: string): Promise<void> {
  const normalized = normalizeAbsoluteConfiguredPath(path);
  let current = process.platform === "win32"
    ? normalized.slice(0, normalized.indexOf(sep) + 1)
    : sep;
  if (process.platform === "win32") {
    const rest = normalized.slice(current.length);
    for (const part of rest.split(sep).filter(Boolean)) {
      current = resolve(current, part);
      const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      // lgtm[js/path-injection] - path is normalized and traversal/symlink components are rejected above.
      if (info?.isSymbolicLink()) throw new Error(`Configured path resolves through a symbolic link: ${normalized}`);
    }
  } else {
    for (const part of normalized.split(sep).filter(Boolean)) {
      current = resolve(current, part);
      const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      // lgtm[js/path-injection] - path is normalized and traversal/symlink components are rejected above.
      if (info?.isSymbolicLink()) throw new Error(`Configured path resolves through a symbolic link: ${normalized}`);
    }
  }
}

export async function assertSafeConfiguredDirectory(
  value: unknown,
  options: { writable: boolean; create?: boolean } = { writable: false }
): Promise<string> {
  const path = normalizeAbsoluteConfiguredPath(value);
  if (resolve(path) === sep) throw new Error("Filesystem root cannot be a configured directory");
  await assertNoSymlinkComponents(path);
  if (options.create) {
    const { mkdir } = await import("node:fs/promises");
    // lgtm[js/path-injection] - options.create receives only the canonical absolute path.
    await mkdir(path, { recursive: true, mode: 0o750 });
  }
  await assertNoSymlinkComponents(path);
  // lgtm[js/path-injection] - path has passed normalizeAbsoluteConfiguredPath and symlink-chain validation.
  const info = await stat(path);
  if (!info.isDirectory()) throw new Error(`Configured path is not a directory: ${path}`);
  await access(path, constants.R_OK | constants.X_OK | (options.writable ? constants.W_OK : 0));
  return path;
}

export function isPathWithin(root: string, target: string): boolean {
  const rootResolved = resolve(root);
  const targetResolved = resolve(target);
  const path = relative(rootResolved, targetResolved);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function assertDirectoryWithin(
  rootValue: unknown,
  targetValue: unknown
): Promise<{ root: string; target: string }> {
  const root = normalizeAbsoluteConfiguredPath(rootValue);
  const target = normalizeAbsoluteConfiguredPath(targetValue);
  await assertNoSymlinkComponents(root);
  await assertNoSymlinkComponents(target);
  if (!isPathWithin(await realpath(root), await realpath(target))) {
    throw new Error("Published output must remain inside its destination directory");
  }
  return { root, target };
}
