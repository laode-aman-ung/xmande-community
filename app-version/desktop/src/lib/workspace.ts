export const NO_WORKSPACE_LABEL = "No Workspace";

export function defaultWorkspacePathFromHome(homeDir: string): string {
  const sep = homeDir.includes("\\") ? "\\" : "/";
  return homeDir.endsWith(sep) ? `${homeDir}XMANDE` : `${homeDir}${sep}XMANDE`;
}

function normalizePathKey(p: string): string {
  return p.replace(/[\\/]+$/, "").toLowerCase();
}

export function isDefaultWorkspacePath(path: string | null | undefined, defaultPath: string | null): boolean {
  if (!path) return true;
  if (!defaultPath) return false;
  return normalizePathKey(path) === normalizePathKey(defaultPath);
}

export function folderNameFromPath(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function activeWorkspaceStorageKey(userId: number): string {
  return `xone.activeWorkspace.u${userId}`;
}

export function activeThreadStorageKey(userId: number): string {
  return `xone.activeThreadId.u${userId}`;
}

export function savedWorkspacesStorageKey(userId: number): string {
  return `xone.workspaces.u${userId}`;
}
