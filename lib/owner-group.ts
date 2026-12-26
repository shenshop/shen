import "server-only";
import { telegram } from "./telegram";
import { forgetGroup, loadGroup, ownerChat, saveGroup, sendTo, TOPICS, type OwnerGroup } from "./owner-chat";
import { KEYBOARD } from "./telegram-bot";

type Chat = { id: number; type?: string; is_forum?: boolean; title?: string };

async function tg<T>(method: string, body: object) {
  const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: T };
}

/** Дрон написав /temy у своїй групі: бот сам створює теми й далі пише туди. Повторно — лише додає теми, яких бракує. */
export async function connectGroup(chat: Chat) {
  const here = (text: string) => tg("sendMessage", { chat_id: chat.id, text });
  if (chat.type !== "supergroup" || !chat.is_forum) {
    await here("Спершу увімкніть теми: налаштування групи → «Теми» (Topics) → увімкнути. Потім знову напишіть /temy.");
    return;
  }
  const old = await loadGroup();
  const group: OwnerGroup = { chat: chat.id, topics: old?.chat === chat.id ? { ...old.topics } : {} };
  for (const t of TOPICS) {
    if (group.topics[t.key]) continue;
    const r = await tg<{ message_thread_id: number }>("createForumTopic", { chat_id: chat.id, name: t.name, icon_color: t.icon_color });
    if (!r.ok || !r.result) {
      await here(`⚠️ Не вдалося створити тему «${t.name}»: ${r.description ?? "помилка"}. Зробіть бота адміністратором з правом «Керувати темами» і знову напишіть /temy.`);
      if (Object.keys(group.topics).length) await saveGroup(group);
      return;
    }
    group.topics[t.key] = r.result.message_thread_id;
    await tg("sendMessage", { chat_id: chat.id, message_thread_id: r.result.message_thread_id, text: t.hello });
  }
  await saveGroup(group);
  await sendTo({ chat: String(chat.id) }, () =>
    telegram("sendMessage", {
      text: "✅ Групу підключено. Нові повідомлення бота тепер ідуть у свої теми, а кнопки внизу працюють тут так само, як в особистому чаті. Якщо щось не дійде в групу, бот надішле це в особистий чат.",
      reply_markup: KEYBOARD,
    }),
  );
  await sendTo({ chat: ownerChat() }, () =>
    telegram("sendMessage", { text: `✅ Підключив групу «${chat.title ?? ""}» з темами. Далі повідомлення бота йдуть туди. Щоб повернути все сюди, напишіть тут /bezgrupy.` }),
  );
}

/** /bezgrupy в особистому чаті: усе знову йде лише сюди. */
export async function disconnectGroup() {
  await forgetGroup();
  await sendTo({ chat: ownerChat() }, () => telegram("sendMessage", { text: "Добре, групу відключив. Усі повідомлення бота знову приходять сюди." }));
}
