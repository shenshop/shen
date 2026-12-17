import { NextResponse } from "next/server";
import { captureTelegram, telegram, telegramCall } from "@/lib/telegram";
import { handleOwnerUpdate } from "@/lib/owner-update";
import { claudeKeyMatches } from "@/lib/claude-key";

export const dynamic = "force-dynamic";

// Вхід для Claude: ті самі команди й кнопки, що й у Telegram-боті власника, але без телефона.
// Захищено ключем з lib/claude-key.ts (команда боту /claudekey). Усе, що бот відповідає, Дрон бачить у Telegram,
// а Claude отримує те саме у відповіді (тексти, номери повідомлень, кнопки).
//
// Команда:  POST {"text": "прихід ..."}  — як повідомлення Дрона боту.
// Кнопка:   POST {"button": "<callback_data>", "message_id": N, "reply_to_message_id": M, "reply_to_text": "..."}
//           message_id — повідомлення бота з кнопкою; reply_to_* — команда, на яку бот відповів цією кнопкою.
type Body = { text?: string; button?: string; message_id?: number; reply_to_message_id?: number; reply_to_text?: string };

export async function POST(req: Request) {
  if (!(await claudeKeyMatches(req.headers.get("x-claude-key") ?? ""))) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as Body;
  const chat = { id: Number(process.env.TELEGRAM_CHAT_ID) };
  const origin = new URL(req.url).origin;
  const text = body.text?.trim();

  // Ключ міняє лише Дрон сам у Telegram.
  if (text?.startsWith("/claudekey")) return NextResponse.json({ ok: false, error: "only the owner can rotate the key" }, { status: 403 });

  if (text) {
    // Показуємо Дрону команду в чаті бота: точно тим самим текстом, щоб кнопки під відповіддю працювали і в нього.
    await telegram("sendMessage", { text: "🤖 Команда від Claude:" });
    const echo = await telegramCall("sendMessage", { text });
    if (!echo.messageId) return NextResponse.json({ ok: false, error: "telegram send failed" }, { status: 502 });
    const sent = await captureTelegram(() => handleOwnerUpdate({ message: { message_id: echo.messageId!, chat, text } }, origin));
    return NextResponse.json({ ok: true, command_message_id: echo.messageId, sent, understood: sent.length > 0 });
  }

  if (body.button && body.message_id) {
    const sent = await captureTelegram(() =>
      handleOwnerUpdate(
        {
          callback_query: {
            id: `claude:${Date.now()}`,
            data: body.button,
            message: {
              chat,
              message_id: body.message_id!,
              reply_to_message: body.reply_to_message_id
                ? { message_id: body.reply_to_message_id, text: body.reply_to_text, caption: body.reply_to_text }
                : undefined,
            },
          },
        },
        origin,
      ),
    );
    return NextResponse.json({ ok: true, sent });
  }

  return NextResponse.json({ ok: false, error: "need text or button+message_id" }, { status: 400 });
}
