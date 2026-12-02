/** Live App-In Context Bridge: shares open App-In tab state & buffers with the Assistant. */

export interface OpenAppContextItem {
  tab_id: string;
  app: string;
  label: string;
  active: boolean;
  file_path: string | null;
  content?: string;
}

interface TabSummary {
  tab_id: string;
  app: string;
  label: string;
  active: boolean;
  file_path: string | null;
}

const contentBuffers = new Map<string, { file_path?: string | null; content: string }>();
const writers = new Map<string, (content: string) => void>();
let tabSummaries: TabSummary[] = [];

export function setOpenAppTabsSnapshot(tabs: TabSummary[]): void {
  tabSummaries = tabs;
  const validIds = new Set(tabs.map((t) => t.tab_id));
  for (const id of contentBuffers.keys()) {
    if (!validIds.has(id)) contentBuffers.delete(id);
  }
}

export function publishAppContext(
  tabId: string | undefined,
  data: { file_path?: string | null; content: string },
): void {
  if (!tabId) return;
  contentBuffers.set(tabId, data);
}

export function registerAppContentWriter(tabId: string | undefined, writer: (content: string) => void): () => void {
  if (!tabId) return () => {};
  writers.set(tabId, writer);
  return () => {
    if (writers.get(tabId) === writer) {
      writers.delete(tabId);
    }
  };
}

export function getOpenAppsContext(): OpenAppContextItem[] {
  return tabSummaries.map((t) => {
    const buf = contentBuffers.get(t.tab_id);
    const maxChars = t.active ? 12000 : 2000;
    const raw = buf?.content;
    const content = typeof raw === "string" ? (raw.length > maxChars ? raw.slice(0, maxChars) + "\n[...truncated...]" : raw) : undefined;
    return {
      tab_id: t.tab_id,
      app: t.app,
      label: t.label,
      active: t.active,
      file_path: buf?.file_path !== undefined ? buf.file_path : t.file_path,
      content,
    };
  });
}

export function applyOpenAppContentUpdate(params: {
  content: string;
  app?: string;
  tab_id?: string;
}): boolean {
  if (params.tab_id && writers.has(params.tab_id)) {
    writers.get(params.tab_id)!(params.content);
    return true;
  }
  const activeMatch = tabSummaries.find(
    (t) => t.active && (!params.app || t.app === params.app) && writers.has(t.tab_id),
  );
  if (activeMatch) {
    writers.get(activeMatch.tab_id)!(params.content);
    return true;
  }
  const anyMatch = tabSummaries.find((t) => (!params.app || t.app === params.app) && writers.has(t.tab_id));
  if (anyMatch) {
    writers.get(anyMatch.tab_id)!(params.content);
    return true;
  }
  return false;
}
