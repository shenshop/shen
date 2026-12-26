import { NextResponse } from "next/server";
import { seenUpdate } from "@/lib/tg-dedupe";
import { webhookSecret } from "@/lib/telegram-bot";
import { handleOwnerUpdate, type OwnerUpdate } from "@/lib/owner-update";
import { loadGroup, ownerChat, sendTo } from "@/lib/owner-chat";
import { connectGroup } from "@/lib/owner-group";

export const dynamic = "force-dynamic";

// Вебхук Telegram-бота: кнопки і команди власника магазину.
export async function POST(req: Request) {
  if (req.headers.get("x-telegram-bot-api-secret-token") !== (await webhookSecret())) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const update = (await req.json().catch(() => ({}))) as OwnerUpdate;
  const owner = ownerChat();
  const msg = update.message ?? update.callback_query?.message;
  const chatId = String(msg?.chat.id ?? "");
  const fromId = String(update.message?.from?.id ?? update.callback_query?.from?.id ?? "");
  // Відповідаємо лише власнику магазину: в особистому чаті або в його групі з темами (і лише на його повідомлення).
  let allowed = chatId === owner;
  if (!allowed && fromId === owner) {
    if (/^\/temy(@\w+)?\b/.test(update.message?.text ?? "")) {
      if (await seenUpdate("owner", update.update_id).catch(() => false)) return NextResponse.json({ ok: true });
      await connectGroup(update.message!.chat);
      return NextResponse.json({ ok: true });
    }
    allowed = String((await loadGroup())?.chat ?? "") === chatId;
  }
  if (!allowed) return NextResponse.json({ ok: true });
  if (await seenUpdate("owner", update.update_id).catch(() => false)) return NextResponse.json({ ok: true });
  // Відповідь іде туди, звідки прийшла команда: в особистий чат або в ту саму тему групи.
  const thread = update.message?.is_topic_message ? update.message.message_thread_id : update.callback_query?.message?.is_topic_message ? update.callback_query.message.message_thread_id : undefined;
  await sendTo({ chat: chatId, thread }, () => handleOwnerUpdate(update, new URL(req.url).origin));
  return NextResponse.json({ ok: true });
}
