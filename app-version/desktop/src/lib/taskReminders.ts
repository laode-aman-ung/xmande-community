/** Fires a notification when a task falls due. Polled from the App (mounted once),
 * so reminders work whichever app is open — or while XMANDE sits in the tray. */

import { type TaskItem, listTasks, updateTask } from "./api";
import { notify } from "./clock";

/** Date-only tasks remind at this local hour on their day. */
const DATE_ONLY_REMIND_HOUR = 8;

export function taskDueTime(task: TaskItem): number | null {
  if (!task.due) return null;
  const [datePart, timePart] = task.due.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart ? timePart.split(":").map(Number) : [DATE_ONLY_REMIND_HOUR, 0];
  return new Date(y, m - 1, d, hh, mm).getTime();
}

export function formatDue(due: string): string {
  const [datePart, timePart] = due.split("T");
  const date = new Date(`${datePart}T00:00`);
  const label = date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return timePart ? `${label} ${timePart}` : label;
}

let inFlight = false;

export async function tickTaskReminders(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const now = Date.now();
    for (const task of await listTasks()) {
      if (task.done || task.reminded) continue;
      const due = taskDueTime(task);
      if (due === null || due > now) continue;
      notify("Task due", task.title);
      await updateTask(task.id, { reminded: true });
    }
  } catch {
    // agent-core not reachable yet (still starting); the next tick retries.
  } finally {
    inFlight = false;
  }
}
