import { NextResponse } from "next/server";
import { seenUpdate } from "@/lib/tg-dedupe";
import { webhookSecret } from "@/lib/telegram-bot";
import { handleOwnerUpdate, type OwnerUpdate } from "@/lib/owner-update";

export const dynamic = "force-dynamic";

// Вебхук Telegram-бота: кнопки і команди власника магазину.
export async function POST(req: Request) {
  if (req.headers.get("x-telegram-bot-api-secret-token") !== (await webhookSecret())) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const update = (await req.json().catch(() => ({}))) as OwnerUpdate;
  const owner = String(process.env.TELEGRAM_CHAT_ID);
  const chatId = String(update.message?.chat.id ?? update.callback_query?.message?.chat.id ?? "");
  // Відповідаємо лише власнику магазину.
  if (chatId !== owner) return NextResponse.json({ ok: true });
  if (await seenUpdate("owner", update.update_id).catch(() => false)) return NextResponse.json({ ok: true });
  await handleOwnerUpdate(update, new URL(req.url).origin);
  return NextResponse.json({ ok: true });
}
