import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";

// Ключ входу для Claude (/api/claude). Генерує бот на команду /claudekey і надсилає лише Дрону в Telegram;
// Дрон вставляє його в налаштування середовища Claude (Network secret для khoda.com.ua, заголовок x-claude-key).
// Нова команда /claudekey робить новий ключ, старий перестає працювати.
type KV = { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> };
const kv = () => (getCloudflareContext().env as unknown as { NEXT_INC_CACHE_KV: KV }).NEXT_INC_CACHE_KV;
const KEY = "claude:api-key";

export async function newClaudeKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  await kv().put(KEY, key);
  return key;
}

export async function claudeKeyMatches(got: string) {
  const key = (await kv().get(KEY)) ?? process.env.CLAUDE_API_KEY ?? "";
  if (key.length < 24 || got.length !== key.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
