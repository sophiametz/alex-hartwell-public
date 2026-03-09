import { config } from "../config";

// Confirmed working endpoint (api/v1 not rest/v2 which is deprecated)
const BASE_URL = "https://api.todoist.com/api/v1";

/**
 * Create a task in Todoist.
 * Returns true on success, false on failure (or if token not configured).
 */
export async function createTodoistTask(
  content: string,
  description?: string
): Promise<boolean> {
  if (!config.TODOIST_API_TOKEN) return false;

  try {
    const res = await fetch(`${BASE_URL}/tasks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.TODOIST_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content, description }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.error(`[todoist] HTTP ${res.status} creating task "${content}": ${text.slice(0, 200)}`);
      return false;
    }

    const data = await res.json().catch(() => ({})) as { id?: string };
    console.log(`[todoist] Task created OK, id=${data.id ?? "?"}, content="${content}"`);
    return true;
  } catch (err) {
    console.error(`[todoist] Network error creating task "${content}":`, (err as Error).message);
    return false;
  }
}
