import "server-only";
import { request } from "./keycrm";
import { esc, telegram } from "./telegram";

// Пауза замовлення (Дрон, 2026-12-07): клієнт просить не відправляти, бо поїхав, — щоб не забути і не відправити.
//   «3767 пауза до 15.12 у відрядженні»  «3767 пауза у відрядженні» (без дати — на 3 дні)  «3767 відкласти на 5 днів»
// Бот переводить замовлення в статус «Відкладено» (група «Погодження», не «Готово до відгрузки», тож ТТН не створиться),
// пише в коментар менеджера рядок «⏸ Відкладено до 15.12.2026 (було: Виготовляється): у відрядженні»,
// а щодня о 10:00 нагадує про ті, в яких настала дата, з кнопками «Повернути в роботу» і «Ще на 3 дні».
// Дату і попередній статус зберігаємо лише в цьому рядку коментаря, без окремої бази.

const fresh = { cache: "no-store" as const };
type Named = { id: number; name: string };
type List<T> = T[] | { data: T[] };
const rows = <T>(r: List<T>) => (Array.isArray(r) ? r : r.data);
const send = (text: string, extra: object = {}) => telegram("sendMessage", { text: text.slice(0, 4000), parse_mode: "HTML", ...extra });

const PAUSED = /^відклад/i;
const CMD = /^\s*(?:№|#)?\s*(\d{4,6})[\s,.:—-]+(?:пауза|на\s+паузу|постав\S*\s+на\s+паузу|відклад\S*|відклас\S*|не\s+відправля\S*)(?![а-яіїєґ])\s*(.*)$/is;
const LINE = /^⏸ Відкладено до (\d{2})\.(\d{2})\.(\d{4})(?: \(було: ([^)]*)\))?:?\s*(.*)$/m;

export const looksLikePause = (text: string) => CMD.test(text);

// День у Києві як «2026-12-15».
const kyivDay = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" });
const addDays = (day: string, n: number) => kyivDay(Date.parse(day + "T12:00:00Z") + n * 86400000);
const show = (day: string) => day.split("-").reverse().join(".");

const MONTHS = ["січ", "лют", "берез", "квіт", "трав", "черв", "лип", "серп", "верес", "жовт", "листоп", "груд"];

/** «до 15.12», «до 15.12.26», «до 15 грудня», «на 5 днів». Без дати — 3 дні. */
function parseUntil(rest: string): { until: string; reason: string } {
  const today = kyivDay(Date.now());
  let reason = rest;
  let until = "";
  const num = rest.match(/(?:до|по)\s+(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/i);
  const word = rest.match(new RegExp(`(?:до|по)\\s+(\\d{1,2})\\s+(${MONTHS.join("|")})[а-яіїєґ]*`, "i"));
  const days = rest.match(/на\s+(\d{1,2})\s+(?:дн|день|дні)[а-яіїєґ]*/i);
  const make = (d: number, m: number, y?: number) => {
    let year = y ?? Number(today.slice(0, 4));
    let day = `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (!y && day < today) day = `${++year}${day.slice(4)}`;
    return day;
  };
  if (num) {
    const y = num[3] ? Number(num[3].length === 2 ? "20" + num[3] : num[3]) : undefined;
    until = make(Number(num[1]), Number(num[2]), y);
    reason = reason.replace(num[0], " ");
  } else if (word) {
    until = make(Number(word[1]), MONTHS.findIndex((m) => word[2].toLowerCase().startsWith(m)) + 1);
    reason = reason.replace(word[0], " ");
  } else if (days) {
    until = addDays(today, Number(days[1]));
    reason = reason.replace(days[0], " ");
  }
  if (!until || until <= today) until = addDays(today, 3);
  return { until, reason: reason.replace(/^[\s,.:—-]+|[\s,.]+$/g, "").replace(/\s+/g, " ") };
}

async function statuses() {
  return rows(await request<List<Named>>("/order/status?limit=50", fresh));
}
async function pausedStatusId(list?: Named[]) {
  const all = list ?? (await statuses());
  const s = all.find((x) => PAUSED.test(x.name.trim()));
  if (!s) throw new Error("У KeyCRM немає статусу «Відкладено».");
  return s.id;
}

type KOrder = {
  id: number;
  status_id?: number;
  manager_comment?: string | null;
  buyer?: { full_name?: string | null } | null;
  shipping?: { tracking_code?: string | null } | null;
};
const getOrder = (id: number) => request<KOrder>(`/order/${id}?include=buyer,shipping`, fresh);
const withLine = (comment: string | null | undefined, line: string) =>
  [(comment ?? "").replace(LINE, "").trim(), line].filter(Boolean).join("\n");

export async function handlePausePreview(text: string, messageId: number) {
  const [, id, rest] = text.match(CMD)!;
  const { until, reason } = parseUntil(rest);
  let o: KOrder;
  try {
    o = await getOrder(Number(id));
  } catch {
    return send(`⚠️ Не знайшов у KeyCRM замовлення №${id}.`, { reply_parameters: { message_id: messageId } });
  }
  const all = await statuses();
  const cur = all.find((s) => s.id === o.status_id)?.name ?? "";
  const lines = [
    `⏸ <b>Замовлення №${o.id}</b>${o.buyer?.full_name ? ` · ${esc(o.buyer.full_name)}` : ""}`,
    `Зараз: ${esc(cur || "—")}`,
    `<b>Стане: «Відкладено» до ${show(until)}</b>${reason ? `\nПричина: ${esc(reason)}` : ""}`,
    `${show(until)} о 10:00 нагадаю.`,
  ];
  if (o.shipping?.tracking_code) lines.push(`⚠️ Уже є ТТН ${esc(o.shipping.tracking_code)}. Якщо посилку відправили, пауза її не зупинить.`);
  if (PAUSED.test(cur)) lines.push("Замовлення вже на паузі, оновлю дату й причину.");
  await send([...lines, "Поставити на паузу?"].join("\n"), {
    reply_parameters: { message_id: messageId },
    reply_markup: { inline_keyboard: [[{ text: "✅ Так, на паузу", callback_data: "pause" }, { text: "Ні", callback_data: "cancel" }]] },
  });
}

export async function handlePauseApply(originalText: string) {
  const m = originalText.match(CMD);
  if (!m) return send("⚠️ Не бачу вихідного повідомлення. Напишіть ще раз, наприклад «3767 пауза до 15.12 у відрядженні».");
  const { until, reason } = parseUntil(m[2]);
  const o = await getOrder(Number(m[1]));
  const all = await statuses();
  const pausedId = await pausedStatusId(all);
  // Якщо вже на паузі, «було» беремо зі старого рядка, щоб повернути в правильний статус.
  const old = (o.manager_comment ?? "").match(LINE);
  const was = o.status_id === pausedId ? old?.[4] ?? "" : all.find((s) => s.id === o.status_id)?.name ?? "";
  const line = `⏸ Відкладено до ${show(until)}${was ? ` (було: ${was})` : ""}${reason ? `: ${reason}` : ""}`;
  await request(`/order/${o.id}`, {
    method: "PUT",
    body: JSON.stringify({ status_id: pausedId, manager_comment: withLine(o.manager_comment, line) }),
    ...fresh,
  });
  await send(`⏸ №${o.id} на паузі до ${show(until)}. Нагадаю того дня о 10:00.`);
}

/** Повертає в статус, який був до паузи (якщо його не знайдено — «Новий»). */
export async function handleResume(id: number) {
  const o = await getOrder(id);
  const all = await statuses();
  const m = (o.manager_comment ?? "").match(LINE);
  const was = m?.[4]?.trim();
  const target = (was && all.find((s) => s.name.trim().toLowerCase() === was.toLowerCase())) || all.find((s) => /^нов/i.test(s.name.trim()));
  if (!target) throw new Error("Не знайшов, у який статус повернути.");
  const note = `▶ Знято з паузи ${show(kyivDay(Date.now()))}`;
  await request(`/order/${id}`, {
    method: "PUT",
    body: JSON.stringify({ status_id: target.id, manager_comment: withLine(o.manager_comment, note) }),
    ...fresh,
  });
  await send(`▶ №${id} повернув у «${esc(target.name)}».`);
}

export async function handleExtend(id: number, days = 3) {
  const o = await getOrder(id);
  const m = (o.manager_comment ?? "").match(LINE);
  const until = addDays(kyivDay(Date.now()), days);
  const line = `⏸ Відкладено до ${show(until)}${m?.[4] ? ` (було: ${m[4]})` : ""}${m?.[5] ? `: ${m[5]}` : ""}`;
  await request(`/order/${id}`, { method: "PUT", body: JSON.stringify({ manager_comment: withLine(o.manager_comment, line) }), ...fresh });
  await send(`⏸ №${id} ще на паузі до ${show(until)}.`);
}

/** Щодня о 10:00: замовлення на паузі, в яких настала дата (або дату не записано). */
export async function remindPaused() {
  const pausedId = await pausedStatusId();
  const res = await request<{ data: KOrder[] }>(`/order?filter[status_id]=${pausedId}&include=buyer,shipping&sort=-id&limit=50`, fresh);
  const today = kyivDay(Date.now());
  for (const o of res.data) {
    const m = (o.manager_comment ?? "").match(LINE);
    const until = m ? `${m[3]}-${m[2]}-${m[1]}` : "";
    if (until && until > today) continue;
    await send(
      [
        `⏰ <b>Замовлення №${o.id}</b>${o.buyer?.full_name ? ` · ${esc(o.buyer.full_name)}` : ""} на паузі${until ? ` до ${show(until)}` : ""}.`,
        m?.[5] ? `Причина: ${esc(m[5])}` : "",
        "Можна відправляти?",
      ].filter(Boolean).join("\n"),
      { reply_markup: { inline_keyboard: [[{ text: "▶ Повернути в роботу", callback_data: `pres:${o.id}` }, { text: "Ще на 3 дні", callback_data: `pext:${o.id}` }]] } },
    );
  }
}
