import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { getCloudflareContext } from "@opennextjs/cloudflare";

// Куди бот власника надсилає повідомлення.
// Без групи все йде в особистий чат з Дроном (TELEGRAM_CHAT_ID), як і раніше.
// Коли Дрон підключив свою групу з темами (команда /temy у групі), кожне повідомлення йде у свою тему:
// нові замовлення, посилки, відмови й повернення, постачальники. Решта — у «General» групи.
// Якщо надіслати в групу не вдалося (тему видалили, бота вигнали), повідомлення йде в особистий чат (lib/telegram.ts).

export type Topic = "orders" | "parcels" | "refusals" | "suppliers";

export const TOPICS: { key: Topic; name: string; icon_color: number; hello: string }[] = [
  { key: "orders", name: "🛍 Нові замовлення", icon_color: 0x6fb9f0, hello: "Сюди приходять нові замовлення з сайту й від клієнтів у боті SHEN, а також «📦 Перевірити склад»." },
  { key: "parcels", name: "🚚 Посилки", icon_color: 0xffd67e, hello: "Сюди приходять ТТН клієнтам, «Прибуло у відділення», «3-й / 5-й день у відділенні» і щоденні нагадування о 10:00." },
  { key: "refusals", name: "↩️ Відмови й повернення", icon_color: 0xff93b2, hello: "Сюди приходять відмови (сами кожні 15 хвилин), причини відмов і «📥 Повернення»." },
  { key: "suppliers", name: "🧾 Постачальники", icon_color: 0x8eee98, hello: "Тут розрахунки з постачальниками: «🧾 Постачальники», прихід, оплата, борг." },
];

export type OwnerGroup = { chat: number; topics: Partial<Record<Topic, number>> };
export type Target = { chat: string; thread?: number };

type KV = { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void>; delete(k: string): Promise<void> };
const kv = () => (getCloudflareContext().env as unknown as { NEXT_INC_CACHE_KV: KV }).NEXT_INC_CACHE_KV;
const GROUP_KEY = "owner:group:v1";

export const ownerChat = () => String(process.env.TELEGRAM_CHAT_ID);

export async function loadGroup(): Promise<OwnerGroup | null> {
  try {
    const raw = await kv().get(GROUP_KEY);
    return raw ? (JSON.parse(raw) as OwnerGroup) : null;
  } catch (e) {
    console.error(e);
    return null;
  }
}
export async function saveGroup(g: OwnerGroup) {
  await kv().put(GROUP_KEY, JSON.stringify(g));
}
export async function forgetGroup() {
  await kv().delete(GROUP_KEY);
}

const current = new AsyncLocalStorage<Target>();

/** Куди зараз надсилати. Без обгортки — особистий чат. */
export const currentTarget = (): Target => current.getStore() ?? { chat: ownerChat() };

/** Усе, що бот надішле всередині fn, піде в target. */
export function sendTo<T>(target: Target, fn: () => Promise<T>) {
  return current.run(target, fn);
}

/** Тема групи для автоматичних повідомлень (cron, замовлення з сайту). Немає групи — особистий чат. */
export async function topicTarget(topic: Topic | null): Promise<Target> {
  const g = await loadGroup();
  if (!g) return { chat: ownerChat() };
  return { chat: String(g.chat), thread: topic ? g.topics[topic] : undefined };
}

export async function inTopic<T>(topic: Topic | null, fn: () => Promise<T>) {
  return sendTo(await topicTarget(topic), fn);
}

/** Відповідь на кнопку клавіатури: якщо Дрон натиснув її в групі, список іде у свою тему; в особистому чаті — туди ж, де натиснув. */
export async function replyInTopic<T>(topic: Topic, fn: () => Promise<T>) {
  const here = currentTarget();
  if (here.chat === ownerChat()) return fn();
  const g = await loadGroup();
  if (!g || String(g.chat) !== here.chat) return fn();
  return sendTo({ chat: here.chat, thread: g.topics[topic] }, fn);
}
