import { NextResponse } from "next/server";
import { inTopic } from "@/lib/owner-chat";
import { telegram } from "@/lib/telegram";
import { autoRefusals, webhookSecret } from "@/lib/telegram-bot";
import { SITE_URL } from "@/lib/seo";
import { remindSilent } from "@/lib/shop-bot";

export const dynamic = "force-dynamic";

// Кожні 15 хвилин (cron у worker.js): клієнтам, які мовчать 2+ години, бот перепитує. ТТН — лише кнопкою «📮 ТТН клієнтам» (так хоче Дрон).
export async function POST(req: Request) {
  if (req.headers.get("x-telegram-bot-api-secret-token") !== (await webhookSecret())) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  await inTopic(null, async () => {
    try {
      await remindSilent();
    } catch (e) {
      console.error(e);
      await telegram("sendMessage", { text: `⚠️ Нагадування клієнтам у Telegram: ${String(e instanceof Error ? e.message : e).slice(0, 300)}` });
    }
  });
  // Відмови — у тему «Відмови й повернення», якщо група підключена.
  await inTopic("refusals", async () => {
    try {
      await autoRefusals(SITE_URL);
    } catch (e) {
      console.error(e);
    }
  });
  return NextResponse.json({ ok: true });
}
