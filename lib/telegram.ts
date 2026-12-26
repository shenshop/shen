import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { formatPrice } from "./format";
import { SITE_URL } from "./seo";
import type { OrderRequest } from "./types";
import { currentTarget, ownerChat } from "./owner-chat";

// Сповіщення про замовлення в Telegram. Працює, якщо в Cloudflare задано
// TELEGRAM_BOT_TOKEN (секрет) і TELEGRAM_CHAT_ID; інакше нічого не робить.
export function telegramEnabled() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Номер телефону посиланням: натиснув — і телефон пропонує подзвонити.
 *  Telegram не приймає посилання tel:, тож ведемо через сторінку сайту /tel/<номер>, яка відкриває дзвінок. */
export function phoneLink(phone: string) {
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("0")) d = "38" + d;
  if (d.length < 10 || d.length > 13) return esc(phone);
  return `<a href="${SITE_URL}/tel/${d}">+${d}</a>`;
}

// «Чоловічі зимові кросівки з натуральної шкіри чорні 40-45» → «чоловічі зимові кросівки»:
// обрізаємо назву після типу взуття, щоб текст клієнту був коротким.
const SHOE_TYPE = /(кросівк\S*|кросовк\S*|кеди|кедів|черевик\S*|напівчеревик\S*|чобот\S*|ботинк\S*|туфл\S*|мокасин\S*|лофер\S*|сліпон\S*|сандал\S*|босоніжк\S*|снікер\S*|челсі|уггі|угги|тапк\S*|шльопанц\S*)/i;
export function shortModel(name: string) {
  const lower = name.charAt(0).toLowerCase() + name.slice(1);
  const m = lower.match(SHOE_TYPE);
  if (m?.index != null) return lower.slice(0, m.index + m[0].length).trim();
  return lower.replace(/\s*\d{2}\s*[-–]\s*\d{2}\s*$/, "").trim();
}

/** Кнопки «скопіювати»: на iPhone Telegram не копіює номер телефону натиском навіть у <code>, а кнопка копіює завжди. */
export function copyButtons(phone: string) {
  return [{ text: "📋 Скопіювати телефон", copy_text: { text: phone } }];
}

export function orderMessage(order: OrderRequest, total: number, crmId: number | null) {
  const lines = [
    crmId != null
      ? `🛍 <b>Нове замовлення №${crmId}</b>`
      : "⚠️ <b>Нове замовлення НЕ потрапило в KeyCRM!</b> Внесіть його вручну.",
    order.quick ? "Швидке замовлення (передзвонити)" : "",
    "",
    `👤 ${esc(order.name)}`,
    `📞 Телефон:<pre>${esc(order.phone)}</pre>`,
    ...order.items.map((i) => `• ${esc(i.name)}, розмір ${esc(i.size)} × ${i.quantity} = ${formatPrice(i.price * i.quantity)}`),
    order.discount ? `🎁 Знижка за другу пару: −${formatPrice(order.discount)}` : "",
    `<b>Разом: ${formatPrice(total)}</b>`,
  ];
  if (order.delivery) {
    const service =
      order.delivery.service === "ukrposhta" ? "Укрпошта" : order.delivery.service === "novaposhta_courier" ? "Нова Пошта, курʼєр" : "Нова Пошта";
    lines.push("", `🚚 ${service}: ${esc(order.delivery.city)}, ${esc(order.delivery.point)}`);
    lines.push(order.payment === "prepay" ? "💳 Передоплата" : "💵 Накладений платіж");
  }
  if (order.comment) lines.push("", `💬 ${esc(order.comment)}`);
  // Готовий текст для уточнення розміру у Viber (натиснути, щоб скопіювати).
  const first = order.items[0];
  if (first) {
    const model = shortModel(first.name);
    const size = parseInt(first.size, 10);
    lines.push(
      "",
      "Текст для клієнта (натисніть, щоб скопіювати):",
      `<code>Доброго дня! Ви зробили замовлення на ${esc(model)}.\n\nВи носите зазвичай розмір ${esc(first.size)}?${
        Number.isFinite(size) ? ` Чи буває ${size - 1}?` : ""
      }</code>`,
    );
  }
  return lines.filter((l, i, arr) => l !== "" || arr[i - 1] !== "").join("\n");
}

// Фото замовлених товарів (без повторів, максимум 10, як дозволяє Telegram).
export function orderPhotos(order: OrderRequest) {
  return [...new Set(order.items.map((i) => i.image).filter((u) => u.startsWith("http")))].slice(0, 10);
}

// Коли команду дає Claude (/api/claude), записуємо все, що бот надіслав, щоб повернути це у відповіді.
export type SentToOwner = { method: string; message_id?: number; text?: string; buttons?: string[][]; ok: boolean };
const captured = new AsyncLocalStorage<SentToOwner[]>();
export async function captureTelegram(fn: () => Promise<void>) {
  const log: SentToOwner[] = [];
  await captured.run(log, fn);
  return log;
}

// Нові повідомлення можна покласти в тему групи; редагування й відповіді на кнопки — лише chat_id.
const SEND_METHODS = new Set(["sendMessage", "sendPhoto", "sendMediaGroup", "sendDocument"]);

async function post(method: string, payload: object) {
  return fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function telegramCall(method: string, body: object) {
  const target = currentTarget();
  const explicit = "chat_id" in body;
  const thread = !explicit && target.thread && SEND_METHODS.has(method) ? { message_thread_id: target.thread } : {};
  let res = await post(method, { chat_id: target.chat, ...thread, ...body });
  // Не дійшло в групу (тему видалили, бота прибрали з групи): надсилаємо в особистий чат, щоб нічого не загубилось.
  if (!res.ok && !explicit && target.chat !== ownerChat() && SEND_METHODS.has(method)) {
    console.error(`Telegram ${method} у групу: ${res.status} ${(await res.clone().text().catch(() => "")).slice(0, 300)}`);
    const rest = { ...body } as Record<string, unknown>;
    delete rest.reply_parameters;
    delete rest.reply_to_message_id;
    res = await post(method, { chat_id: ownerChat(), ...rest });
  }
  // Telegram відповідає помилкою, а не винятком: пишемо її в логи Cloudflare, щоб було видно, що не дійшло.
  if (!res.ok) console.error(`Telegram ${method}: ${res.status} ${(await res.clone().text().catch(() => "")).slice(0, 300)}`);
  const data = (await res.json().catch(() => ({}))) as { result?: { message_id?: number } };
  const log = captured.getStore();
  if (log && method !== "answerCallbackQuery") {
    const b = body as { text?: string; caption?: string; reply_markup?: { inline_keyboard?: { text: string; callback_data?: string; url?: string }[][] } };
    log.push({
      method,
      ok: res.ok,
      message_id: data.result?.message_id,
      text: b.text ?? b.caption,
      buttons: b.reply_markup?.inline_keyboard?.map((row) => row.map((k) => `${k.text} → ${k.callback_data ?? k.url ?? ""}`)),
    });
  }
  return { ok: res.ok, messageId: data.result?.message_id };
}

export async function telegram(method: string, body: object) {
  return (await telegramCall(method, body)).ok;
}

// Надсилає текст замовлення, а з ним фото товарів. Якщо фото не пройде,
// текст однаково надсилається окремо, щоб замовлення не загубилось.
export async function sendTelegram(text: string, photos: string[] = [], replyMarkup?: object): Promise<boolean> {
  const markup = replyMarkup ? { reply_markup: replyMarkup } : {};
  if (!telegramEnabled()) return false;
  try {
    // Одне фото і короткий текст: одне повідомлення з підписом.
    if (photos.length === 1 && text.length <= 1024) {
      if (await telegram("sendPhoto", { photo: photos[0], caption: text, parse_mode: "HTML", ...markup })) return true;
    } else if (photos.length === 1) {
      await telegram("sendPhoto", { photo: photos[0] }).catch(() => false);
    } else if (photos.length > 1) {
      await telegram("sendMediaGroup", { media: photos.map((url) => ({ type: "photo", media: url })) }).catch(
        () => false,
      );
    }
    return await telegram("sendMessage", { text, parse_mode: "HTML", ...markup });
  } catch (e) {
    console.error(e);
    return false;
  }
}
