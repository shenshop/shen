import { NextResponse } from "next/server";
import { telegram } from "@/lib/telegram";
import { seenUpdate } from "@/lib/tg-dedupe";
import { markRefusalDone, REASONS } from "@/lib/refusals";
import { markReminded } from "@/lib/pickup-reminder";
import { looksLikeOrder } from "@/lib/manual-order";
import { looksLikeAddressUpdate } from "@/lib/order-address";
import { handleExtend, handlePauseApply, handlePausePreview, handleResume, looksLikePause } from "@/lib/pause";
import { relayOwnerReply } from "@/lib/shop-bot";
import { handleSupplierAdd, handleSupplierDelete, handleSupplierDeleteAsk, handleSupplierHistory, handleSupplierPreview, handleSuppliers, handleSuppliersCsv, looksLikeSupplierEntry, SUPPLIERS_BUTTON } from "@/lib/suppliers";
import { looksLikeProduct, photoUpdateSku, rememberPhoto } from "@/lib/new-product";
import { CHECK_BUTTON, handleAddressApply, handleAddressPreview, handleCheck, handleMove, handleMoveNew, handleManualCreate, handleManualPreview, handleProductCreate, handleProductPreview, handlePhotoPreview, handlePhotoReplace, handlePickups, handleReturns, handleReturnsAudit, handleReturnTaken, RETURNS_BUTTON, handleReasonButton, handleReasonText, handleRefresh, handleTtnReason, looksLikeTtnReason, handleRefusals, handleSent, handleForecastCheck, handleSizeModels, handleSizeReport, handleTtnList, STATUS_BUTTONS, KEYBOARD, PICKUP_BUTTON, PICKUP3_BUTTON, PICKUP5_BUTTON, REASON_PROMPT, REFRESH_BUTTON, REFUSALS_BUTTON, SIZES_BUTTON, TTN_BUTTON, webhookSecret } from "@/lib/telegram-bot";

export const dynamic = "force-dynamic";

type Update = {
  update_id?: number;
  message?: {
    message_id: number;
    chat: { id: number };
    text?: string;
    caption?: string;
    media_group_id?: string;
    photo?: { file_id: string; width: number }[];
    reply_to_message?: { message_id?: number; text?: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat: { id: number }; message_id: number; reply_to_message?: { message_id?: number; text?: string; caption?: string } };
  };
};

// Вебхук Telegram-бота: кнопка «Перевірити склад» і підтвердження переведення замовлень.
export async function POST(req: Request) {
  if (req.headers.get("x-telegram-bot-api-secret-token") !== (await webhookSecret())) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const update = (await req.json().catch(() => ({}))) as Update;
  const owner = String(process.env.TELEGRAM_CHAT_ID);
  const chatId = String(update.message?.chat.id ?? update.callback_query?.message?.chat.id ?? "");
  // Відповідаємо лише власнику магазину.
  if (chatId !== owner) return NextResponse.json({ ok: true });
  if (await seenUpdate("owner", update.update_id).catch(() => false)) return NextResponse.json({ ok: true });

  try {
    const cb = update.callback_query;
    if (cb) {
      await telegram("answerCallbackQuery", { callback_query_id: cb.id });
      if (cb.data === "noop") return NextResponse.json({ ok: true });
      // Постачальники: історія, файл, видалення запису (кнопки під повідомленням лишаються).
      const sup = cb.data?.match(/^sup:(\d+)$/);
      if (sup) return (await handleSupplierHistory(Number(sup[1])), NextResponse.json({ ok: true }));
      if (cb.data === "supcsv") return (await handleSuppliersCsv(), NextResponse.json({ ok: true }));
      const supdel = cb.data?.match(/^supdel:(\d+):(\d+)$/);
      if (supdel) return (await handleSupplierDeleteAsk(Number(supdel[1]), Number(supdel[2])), NextResponse.json({ ok: true }));
      const ret = cb.data?.match(/^ret(take|undo):(\d{14})$/);
      if (ret) return (await handleReturnTaken(ret[2], cb.message?.message_id, ret[1] === "undo"), NextResponse.json({ ok: true }));
      if (cb.data?.startsWith("sz:")) {
        await handleSizeReport(cb.data.slice(3));
        return NextResponse.json({ ok: true });
      }
      // Кнопки причини відмови не прибираємо: повідомлення лишається, щоб можна було ще написати клієнту.
      const why = cb.data?.match(/^why:(\d+):(\w+)$/);
      if (why) {
        await handleReasonButton(Number(why[1]), why[2]);
        return NextResponse.json({ ok: true });
      }
      const sent = cb.data?.match(/^sent:(\d+)(:a)?$/);
      // Спочатку ставимо тег у KeyCRM, щоб позначка в чаті не зʼявилась, якщо тег не поставився.
      if (sent) await handleSent(Number(sent[1]), Boolean(sent[2]));
      const refused = cb.data?.match(/^refused:(\d+)$/);
      if (refused) await markRefusalDone(Number(refused[1]));
      const reminded = cb.data?.match(/^reminded:(\d+)(:f)?$/);
      if (reminded) await markReminded(Number(reminded[1]), Boolean(reminded[2]));
      // Прибираємо кнопки, щоб не натиснути двічі; після «Надіслано» лишаємо позначку.
      if (cb.message) {
        await telegram("editMessageReplyMarkup", {
          message_id: cb.message.message_id,
          reply_markup: { inline_keyboard: sent
            ? [[{ text: "✅ Надіслано клієнту", callback_data: "noop" }]]
            : refused
              // Причину клієнт пише пізніше, тож кнопки причини лишаємо.
              ? [
                  [{ text: "✅ Написали клієнту", callback_data: "noop" }],
                  [
                    ...Object.entries(REASONS).map(([code, label]) => ({ text: label, callback_data: `why:${refused[1]}:${code}` })),
                    { text: "✍️ Своя", callback_data: `why:${refused[1]}:own` },
                  ],
                ]
              : reminded
                ? [[{ text: "✅ Написали клієнту", callback_data: "noop" }]]
                : [] },
        });
      }
      const supdelok = cb.data?.match(/^supdelok:(\d+):(\d+)$/);
      if (supdelok) await handleSupplierDelete(Number(supdelok[1]), Number(supdelok[2]));
      const suppick = cb.data?.match(/^suppick:(\d+)$/);
      const original = cb.message?.reply_to_message;
      if (suppick && original?.text && original.message_id) await handleSupplierPreview(original.text, original.message_id, Number(suppick[1]));
      const supadd = cb.data?.match(/^supadd(?::(\d+))?$/);
      if (supadd) {
        if (original?.text) await handleSupplierAdd(original.text, supadd[1] ? Number(supadd[1]) : undefined);
        else await telegram("sendMessage", { text: "⚠️ Не бачу вихідного повідомлення. Напишіть запис ще раз." });
      }
      if (cb.data === "pause") {
        const original = cb.message?.reply_to_message?.text;
        if (original) await handlePauseApply(original);
        else await telegram("sendMessage", { text: "⚠️ Не бачу вихідного повідомлення. Напишіть ще раз, наприклад «3767 пауза до 15.12»." });
      }
      const pres = cb.data?.match(/^pres:(\d+)$/);
      if (pres) await handleResume(Number(pres[1]));
      const pext = cb.data?.match(/^pext:(\d+)$/);
      if (pext) await handleExtend(Number(pext[1]));
      if (cb.data === "setaddr") {
        const original = cb.message?.reply_to_message?.text;
        if (original) await handleAddressApply(original);
        else await telegram("sendMessage", { text: "⚠️ Не бачу вихідного повідомлення. Напишіть номер замовлення і доставку ще раз." });
      }
      if (cb.data === "mkorder") {
        const original = cb.message?.reply_to_message?.text;
        if (original) await handleManualCreate(original);
        else await telegram("sendMessage", { text: "⚠️ Не бачу вихідного повідомлення. Надішліть дані замовлення ще раз." });
      }
      const mkprod = cb.data?.match(/^mkprod:(.*)$/);
      if (mkprod) {
        const original = cb.message?.reply_to_message?.caption ?? cb.message?.reply_to_message?.text;
        if (original) await handleProductCreate(original, mkprod[1], new URL(req.url).origin, cb.message?.reply_to_message?.message_id);
        else await telegram("sendMessage", { text: "⚠️ Не бачу вихідного повідомлення. Надішліть товар ще раз." });
      }
      const mkphoto = cb.data?.match(/^mkphoto:([^:]+)(?::(\d+))?$/);
      if (mkphoto) {
        const original = cb.message?.reply_to_message?.caption;
        if (original) await handlePhotoReplace(original, mkphoto[1], new URL(req.url).origin, cb.message?.reply_to_message?.message_id, mkphoto[2] ? Number(mkphoto[2]) : undefined);
        else await telegram("sendMessage", { text: "⚠️ Не бачу вихідного альбому. Надішліть його ще раз." });
      }
      const newmv = cb.data?.match(/^newmv:(\d+)$/);
      if (newmv) await handleMoveNew(Number(newmv[1]));
      if (cb.data === "newskip") await telegram("sendMessage", { text: "Добре, залишаю як є." });
      if (cb.data === "move") await handleMove();
      else if (cb.data === "cancel") await telegram("sendMessage", { text: "Добре, нічого не змінюю." });
    } else if (update.message?.photo?.length) {
      // Фото нового товару. Альбом приходить окремими повідомленнями, підпис лише в одному з них.
      const msg = update.message;
      const group = msg.media_group_id ?? `m${msg.message_id}`;
      const biggest = [...msg.photo!].sort((a, b) => b.width - a.width)[0];
      await rememberPhoto(group, msg.message_id, biggest.file_id);
      if (msg.caption && looksLikeProduct(msg.caption)) {
        // Чекаємо, поки дійдуть решта фото альбому, щоб у перевірці була правильна кількість.
        await new Promise((r) => setTimeout(r, 4000));
        await handleProductPreview(msg.caption, msg.message_id, group);
      } else if (msg.caption && photoUpdateSku(msg.caption)) {
        await new Promise((r) => setTimeout(r, 4000));
        await handlePhotoPreview(msg.caption, msg.message_id, group);
      }
    } else {
      const text = update.message?.text?.trim() ?? "";
      // Відповідь на питання клієнта з бота SHEN: пересилаємо її клієнту.
      if (await relayOwnerReply(update.message?.reply_to_message?.message_id, update.message?.text ?? "")) {
        return NextResponse.json({ ok: true });
      }
      const reasonFor = update.message?.reply_to_message?.text?.match(REASON_PROMPT);
      if (reasonFor && text) {
        await handleReasonText(Number(reasonFor[1]), text);
        return NextResponse.json({ ok: true });
      }
      // /start лише повертає кнопки внизу чату (якщо чат очистили або кнопки згорнулись).
      if (text.startsWith("/start") || text.startsWith("/knopky")) {
        await telegram("sendMessage", { text: "Кнопки повернув 👇", reply_markup: KEYBOARD });
      } else if (text === CHECK_BUTTON || text.startsWith("/sklad")) await handleCheck();
      else if (text === TTN_BUTTON || text.startsWith("/ttn")) await handleTtnList(new URL(req.url).origin);
      else if (Object.hasOwn(STATUS_BUTTONS, text)) await handleTtnList(new URL(req.url).origin, STATUS_BUTTONS[text]);
      else if (text === REFUSALS_BUTTON || text.startsWith("/vidmovy")) await handleRefusals(new URL(req.url).origin);
      else if (text === SUPPLIERS_BUTTON || text.startsWith("/postachalnyky")) await handleSuppliers();
      else if (looksLikeTtnReason(text)) await handleTtnReason(text);
      else if (looksLikeSupplierEntry(text)) await handleSupplierPreview(text, update.message!.message_id);
      else if (looksLikeProduct(text)) await handleProductPreview(text, update.message!.message_id, null);
      else if (looksLikePause(text)) await handlePausePreview(text, update.message!.message_id);
      else if (looksLikeAddressUpdate(text)) await handleAddressPreview(text, update.message!.message_id);
      else if (looksLikeOrder(text)) await handleManualPreview(text, update.message!.message_id);
      else if (text === PICKUP3_BUTTON || text.startsWith("/den3")) await handlePickups(new URL(req.url).origin, false, "first");
      else if (text === PICKUP5_BUTTON || text.startsWith("/den5")) await handlePickups(new URL(req.url).origin, false, "final");
      else if (text === PICKUP_BUTTON || text.startsWith("/nezabraly")) await handlePickups(new URL(req.url).origin);
      else if (text === RETURNS_BUTTON || text.startsWith("/povernennia")) await handleReturns();
      else if (text.startsWith("/zvirka") || /^звірк/i.test(text)) await handleReturnsAudit();
      else if (text === REFRESH_BUTTON || text.startsWith("/refresh")) await handleRefresh();
      else if (text === SIZES_BUTTON || text.startsWith("/rozmiry")) await handleSizeModels();
      else if (text.startsWith("/prognoz") || /^перевір\S* прогноз/i.test(text)) await handleForecastCheck();
      // Схоже на замовлення, але телефон не впізнано: не мовчимо.
      else if (text.split("\n").length >= 2 || /\d{5,}/.test(text)) {
        await telegram("sendMessage", {
          text: "🤔 Не зрозумів. Якщо це замовлення, перевірте телефон (напр. 0671234567) і напишіть: імʼя, телефон, місто з відділенням або індекс Укрпошти, модель і розмір.",
        });
      }
    }
  } catch (e) {
    console.error(e);
    await telegram("sendMessage", { text: `⚠️ Помилка: ${String(e instanceof Error ? e.message : e).slice(0, 300)}` });
  }
  return NextResponse.json({ ok: true });
}
