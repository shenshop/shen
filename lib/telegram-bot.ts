import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { esc, telegram } from "./telegram";
import { buildPlan, MAX_MOVES, moveNewOrder, moveOrders, type PlannedOrder } from "./stock-check";
import { customerText, markSent, messengerButtons, ordersToNotify, stats, STATUS_LISTS, type StatusListId } from "./ttn-notify";
import { awaitingReason, findRefusalByTtn, REASONS, refusals, refusalText, saveRefusalReason } from "./refusals";
import { pickupsWaiting, pickupText } from "./pickup-reminder";
import { markReturnsSeen, markReturnTaken, returnsNow, type ReturnParcel } from "./returns";
import { createManualOrder, parseManualOrder } from "./manual-order";
import { applyAddressUpdate, describeDelivery, planAddressUpdate } from "./order-address";
import { applyRedirect, planRedirect } from "./np-redirect";
import { autoSendPickups, autoSendTtns } from "./shop-bot-jobs";
import { createNewProduct, findProduct, groupPhotos, MAX_PHOTOS, parseNewProduct, photoUpdateSku, photoUrl, replacePhotos } from "./new-product";
import { formatPrice } from "./format";
import { DAYS, forecastCheck, modelKey, modelList, sizeReport } from "./size-report";
import { SUPPLIERS_BUTTON } from "./suppliers";

export const CHECK_BUTTON = "📦 Перевірити склад";
export const TTN_BUTTON = "📮 ТТН клієнтам";
export const REFRESH_BUTTON = "🔄 Оновити сайт";
export const REFUSALS_BUTTON = "↩️ Відмови";
export const PICKUP_BUTTON = "📬 Не забрали";
// Дрон, 2026-12-14: «Не забрали» розділив на дві кнопки — 3-й день і 5-й день.
export const PICKUP3_BUTTON = "📬 3-й день у відділенні";
export const PICKUP5_BUTTON = "⏰ 5-й день у відділенні";
export const SIZES_BUTTON = "👟 Розміри по моделі";
export const RETURNS_BUTTON = "📥 Повернення";
// Кнопки списку ТТН для Дрона за статусом KeyCRM.
// Дрон, 2026-12-08: лишив тільки «Прибуло у відділення» (кнопки «Передано в доставку» і «У дорозі» прибрав).
export const STATUS_BUTTONS: Record<string, StatusListId> = {
  "🏤 Прибуло у відділення": 20,
};
export const KEYBOARD = {
  keyboard: [
    [{ text: CHECK_BUTTON }, { text: TTN_BUTTON }],
    Object.keys(STATUS_BUTTONS).map((text) => ({ text })),
    [{ text: PICKUP3_BUTTON }, { text: PICKUP5_BUTTON }],
    // «↩️ Відмови» прибрано з клавіатури (Дрон, 2026-12-14): картки відмов приходять самі; команда /vidmovy лишилась.
    [{ text: RETURNS_BUTTON }, { text: SIZES_BUTTON }],
    [{ text: SUPPLIERS_BUTTON }, { text: REFRESH_BUTTON }],
  ],
  resize_keyboard: true,
};

// Секрет вебхука виводимо з токена бота, щоб не заводити ще одну змінну в Cloudflare.
export async function webhookSecret() {
  const data = new TextEncoder().encode(`shen-webhook:${process.env.TELEGRAM_BOT_TOKEN}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const line = (o: PlannedOrder) =>
  `№${o.id}${o.awaitingDelivery ? " (чекаєм поставку)" : ""} · ${o.lines.map((l) => esc(l.sku) + (l.qty > 1 ? ` ×${l.qty}` : "")).join(", ")}${o.buyer ? ` · ${esc(o.buyer)}` : ""}`;

// Артикул «221 кор-42» = модель «221 кор» + розмір «42». Групуємо, скільки пар кожного розміру треба.
function needSummary(orders: PlannedOrder[]) {
  const byModel = new Map<string, Map<string, number>>();
  for (const o of orders) {
    for (const l of o.lines) {
      const m = l.sku.trim().match(/^(.*?)[-\s]+(\d{2}(?:[.,]5)?)$/);
      const model = m ? m[1].trim() : l.sku.trim();
      const size = m ? m[2] : "—";
      const sizes = byModel.get(model) ?? new Map<string, number>();
      sizes.set(size, (sizes.get(size) ?? 0) + l.qty);
      byModel.set(model, sizes);
    }
  }
  return [...byModel]
    .map(([model, sizes]) => {
      const list = [...sizes].sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]) || a[0].localeCompare(b[0]));
      return { model, sizes: list, total: list.reduce((sum, [, n]) => sum + n, 0) };
    })
    .sort((a, b) => a.model.localeCompare(b.model, "uk"));
}

const send = (text: string, extra: object = {}) =>
  telegram("sendMessage", { text: text.slice(0, 4000), parse_mode: "HTML", ...extra });

export async function handleCheck() {
  await send("⏳ Перевіряю склад у KeyCRM, це може зайняти до хвилини…");
  const plan = await buildPlan();
  const lines = [`<b>Склад «Основний», замовлення «Виготовляється»${plan.hasNewStatus ? ", «Чекаєм поставку» і «Новий»" : " і «Чекаєм поставку»"}</b>`, ""];
  if (plan.ready.length) {
    lines.push(`✅ <b>Товар є, Нова Пошта, можна в «Готово до відгрузки» (${plan.ready.length}):</b>`, ...plan.ready.map(line));
  } else lines.push("✅ Поки немає замовлень з Новою Поштою, для яких є товар на складі.");
  if (plan.readyOther.length) {
    lines.push(
      "",
      `📦 <b>Товар є, але інша доставка, переведіть вручну (${plan.readyOther.length}):</b>`,
      ...plan.readyOther.map((o) => `${line(o)} · ${esc(o.service)}`),
    );
  }
  if (plan.badWarehouse.length) {
    lines.push(
      "",
      `⚠️ <b>Товар є, але не переводжу: перевірте склад у замовленні (${plan.badWarehouse.length}):</b>`,
      ...plan.badWarehouse.map((o) => `${line(o)} · ${esc(o.problem ?? "")}`),
    );
  }
  if (plan.waiting.length) {
    const groups = needSummary(plan.waiting);
    const pairs = groups.reduce((sum, g) => sum + g.total, 0);
    lines.push("", `⏳ <b>Треба замовити (${pairs} пар, ${plan.waiting.length} замовлень):</b>`);
    for (const g of groups) {
      lines.push(`<b>${esc(g.model)}</b>: ${g.sizes.map(([size, n]) => `${esc(size)} — ${n}`).join(", ")}${g.sizes.length > 1 ? ` (разом ${g.total})` : ""}`);
    }
  }
  if (plan.newReady.length) lines.push("", `🆕 <b>Нові замовлення, для яких є товар (${plan.newReady.length}):</b> нижче окремо, з кнопками.`);
  if (plan.newWaiting) lines.push("", `🆕 Нових замовлень без товару: ${plan.newWaiting} (у «Треба замовити» не рахую, поки розмір не уточнено).`);
  const n = Math.min(plan.ready.length, MAX_MOVES);
  await send(
    lines.join("\n"),
    n
      ? {
          reply_markup: {
            inline_keyboard: [[
              { text: `✅ Так, перевести ${n}`, callback_data: "move" },
              { text: "Ні", callback_data: "cancel" },
            ]],
          },
        }
      : {},
  );
  await handleCheckNew(plan.newReady);
}

export async function handleCheckNew(newReady: PlannedOrder[]) {
  // Кожне нове замовлення з товаром — окремим повідомленням, щоб вирішити по кожному.
  for (const o of newReady.slice(0, 10)) {
    const head = `🆕 <b>Нове замовлення ${line(o)}</b>\nТовар є на «Основному». ${esc(o.service)}.${o.problem ? `\n⚠️ ${esc(o.problem)}` : ""}\nЩо робимо?`;
    await send(head, {
      reply_markup: {
        inline_keyboard: [
          o.np && !o.problem
            ? [{ text: "✅ В «Готово до відгрузки»", callback_data: `newmv:${o.id}` }, { text: "⏸ Залишити «Новий»", callback_data: "newskip" }]
            : [{ text: "Зрозуміло, переведу вручну", callback_data: "newskip" }],
        ],
      },
    });
  }
  if (newReady.length > 10) await send(`…і ще ${newReady.length - 10} нових з товаром. Натисніть «${CHECK_BUTTON}» ще раз пізніше.`);
}

export async function handleMoveNew(id: number) {
  const r = await moveNewOrder(id);
  if (r.ok) await send(`✅ №${id} переведено в «Готово до відгрузки».`);
  else await send(`⚠️ №${id} не переведено: ${esc(r.reason)}.`);
}

export async function handleMove() {
  // Перераховуємо заново: склад міг змінитись після перевірки.
  const plan = await buildPlan();
  if (!plan.ready.length) return send("Зараз немає замовлень з Новою Поштою, для яких є товар. Нічого не змінено.");
  const { moved, error } = await moveOrders(plan);
  const lines = [`✅ <b>Переведено в «Готово до відгрузки»: ${moved.length}</b>`, ...moved.map(line)];
  const left = plan.ready.length - moved.length;
  if (error) lines.push("", `⚠️ KeyCRM не прийняв зміну: ${esc(error.slice(0, 300))}`);
  if (left > 0) lines.push("", `Ще ${left} можна перевести. Натисніть «${CHECK_BUTTON}» через хвилину (ліміт KeyCRM).`);
  await send(lines.join("\n"));
}

// Кожне відправлене замовлення окремим повідомленням: текст для клієнта (торкнутися, щоб скопіювати),
// кнопки чату у Viber, Telegram, WhatsApp і кнопка «Надіслано», яка ставить тег у KeyCRM.
export async function handleTtnList(origin: string, statusId?: StatusListId) {
  const where = statusId ? `«${STATUS_LISTS[statusId]}»` : "«Передано в доставку» і «У дорозі»";
  await send(`⏳ Шукаю ТТН (${statusId ? where : "у KeyCRM"}), це може зайняти до хвилини…`);
  const all = await ordersToNotify(statusId);
  // Тим, хто підключив бот для клієнтів, ТТН іде туди автоматично; у списку лишаються решта.
  const auto = new Set(await autoSendTtns(all));
  const list = all.filter((n) => !auto.has(n.id));
  if (!list.length) {
    return send(
      `📮 Немає замовлень з ТТН, яким ще не надіслали номер.\n\n` +
        `${where}: ${stats.inStatus}, з ТТН і телефоном: ${stats.withTtn}, ` +
        `без тегу «${statusId === 20 ? "Прибуло надіслано" : "ТТН надіслано"}»: ${stats.notSent}${statusId === 20 ? "" : `, за останні 5 днів: ${stats.recent}`}` +
        (stats.inStatus && !stats.withTtn ? `\n${esc(stats.sample)}` : ""),
    );
  }
  const MAX = 30;
  await send(
    `📮 <b>${statusId ? `${STATUS_LISTS[statusId]}: ` : ""}з ТТН, клієнтам ще не надіслано: ${list.length}</b>\nТоркніться тексту, щоб скопіювати, відкрийте Viber, Telegram або WhatsApp і вставте.` +
      (list.length > MAX ? `\nПоказую перші ${MAX}; після «✅ Надіслано» натисніть кнопку ще раз, щоб побачити решту.` : ""),
  );
  for (const n of list.slice(0, MAX)) {
    await send(`<b>№${n.id}</b>${n.buyer ? ` · ${esc(n.buyer)}` : ""} · ${esc(n.phone)}${n.items ? `\n👟 ${esc(n.items)}` : ""}\n\n<code>${esc(customerText(n))}</code>`, {
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [
          messengerButtons(n.phone, origin),
          [{ text: "✅ Надіслано", callback_data: `sent:${n.id}${n.arrived ? ":a" : ""}` }],
        ],
      },
    });
  }
}

// Щоденне нагадування (10:00 Київ): скільки замовлень за 5 днів без тегу «ТТН надіслано», по кожному статусу.
export async function remindUnsentTtns() {
  const counts: [string, number][] = [];
  for (const [text, id] of Object.entries(STATUS_BUTTONS)) counts.push([text, (await ordersToNotify(id)).length]);
  if (!counts.some(([, n]) => n)) return;
  await send(
    `⏰ <b>Клієнтам не повідомили, що посилка прибула</b> (без тегу «Прибуло надіслано»):\n` +
      counts.filter(([, n]) => n).map(([text, n]) => `${text}: ${n}`).join("\n") +
      `\n\nНатисніть потрібну кнопку внизу, щоб побачити список.`,
  );
}

// Відмови від отримання: текст для клієнта, кнопки месенджерів і «Написав» (тег у KeyCRM).
export async function handleRefusals(origin: string) {
  const [{ list, statuses }, waiting] = await Promise.all([refusals(), awaitingReason()]);
  if (!list.length) await send(`↩️ Нових відмов немає (статуси: ${esc(statuses.join(", "))}).`);
  else {
    await send(`↩️ <b>Відмови від отримання: ${list.length}</b>\nТоркніться тексту, щоб скопіювати, відкрийте Viber, Telegram або WhatsApp і вставте.`);
    for (const r of list) await sendRefusal(r, origin);
  }
  if (!waiting.length) return;
  await send(`⏳ <b>Чекають причину: ${waiting.length}</b>\nКлієнту вже написали. Натисніть причину або напишіть боту ТТН і причину, наприклад:\n<code>20451234567890 великі</code>`);
  for (const r of waiting) {
    await send(`<b>№${r.id}</b>${r.buyer ? ` · ${esc(r.buyer)}` : ""}${r.ttn ? `\nТТН: <code>${esc(r.ttn)}</code>` : ""}${r.items ? `\n👟 ${esc(r.items)}` : ""}`, {
      reply_markup: {
        inline_keyboard: [
          [
            ...Object.entries(REASONS).map(([code, label]) => ({ text: label, callback_data: `why:${r.id}:${code}` })),
            { text: "✍️ Своя", callback_data: `why:${r.id}:own` },
          ],
        ],
      },
    });
  }
}

// Кожні 15 хвилин: нові «Відмова від отримання» бот надсилає сам, кожну один раз.
// Вночі (22:00–8:00 за Києвом) не турбуємо: вони прийдуть зранку.
export async function autoRefusals(origin: string) {
  const hour = Number(new Date().toLocaleString("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", hour12: false }));
  if (hour < 8 || hour >= 22) return;
  const { list } = await refusals(24);
  const kv = (getCloudflareContext().env as unknown as { NEXT_INC_CACHE_KV: { get(k: string): Promise<string | null>; put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void> } }).NEXT_INC_CACHE_KV;
  const fresh: typeof list = [];
  for (const r of list) if (!(await kv.get(`refusal:auto:${r.id}`))) fresh.push(r);
  if (!fresh.length) return;
  for (const r of fresh) await kv.put(`refusal:auto:${r.id}`, "1", { expirationTtl: 60 * 60 * 24 * 30 });
  await send(`↩️ <b>Нова відмова від отримання${fresh.length > 1 ? `: ${fresh.length}` : ""}</b>\nНапишіть клієнту, чому відмовився.`);
  for (const r of fresh) await sendRefusal(r, origin);
}

async function sendRefusal(r: Awaited<ReturnType<typeof refusals>>["list"][number], origin: string) {
    await send(
      `<b>№${r.id}</b>${r.buyer ? ` · ${esc(r.buyer)}` : ""}${r.ttn ? `\nТТН: <code>${esc(r.ttn)}</code> · <a href="${/^\d{14}$/.test(r.ttn) ? `https://novaposhta.ua/tracking/?cargo_number=${r.ttn}` : `https://track.ukrposhta.ua/tracking_UA.html?barcode=${encodeURIComponent(r.ttn)}`}">відстежити</a>` : ""}\n📞 <code>${esc(r.phone)}</code>${r.items ? `\n👟 ${esc(r.items)}` : ""}\n\n<code>${esc(refusalText)}</code>`,
      {
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [
            messengerButtons(r.phone, origin),
            [{ text: "✅ Написав", callback_data: `refused:${r.id}` }],
            [
              ...Object.entries(REASONS).map(([code, label]) => ({ text: label, callback_data: `why:${r.id}:${code}` })),
              { text: "✍️ Своя", callback_data: `why:${r.id}:own` },
            ],
          ],
        },
      },
    );
}

// Посилки, що лежать у відділенні з 3-го дня. quiet: щоденна перевірка мовчить, коли список порожній.
// which: "first" — перше нагадування (3-й–4-й день), "final" — 5-й день і далі; без нього — обидва.
export async function handlePickups(origin: string, quiet = false, which?: "first" | "final") {
  const all = (await pickupsWaiting()).filter((p) => !which || (which === "final") === Boolean(p.final));
  const auto = new Set(await autoSendPickups(all));
  const list = all.filter((p) => !auto.has(p.id));
  const empty = which === "first"
    ? "📬 Немає посилок, яким треба нагадати на 3-й день."
    : which === "final"
    ? "⏰ Немає посилок, яким треба нагадати на 5-й день."
    : "📬 Немає посилок, які лежать у відділенні 3-й день і довше.";
  if (!list.length) return quiet ? undefined : send(empty);
  const title = which === "first" ? "📬 <b>3-й день у відділенні, нагадати" : which === "final" ? "⏰ <b>5-й день у відділенні, останнє нагадування" : "📬 <b>Посилки чекають у відділенні, клієнт не забрав";
  await send(`${title}: ${list.length}</b>\nТоркніться тексту, щоб скопіювати, відкрийте Viber, Telegram або WhatsApp і вставте.`);
  for (const p of list) {
    await send(
      `${p.final ? "⏰ <b>Друге нагадування</b>\n" : ""}<b>№${p.id}</b>${p.buyer ? ` · ${esc(p.buyer)}` : ""} · ${p.days}-й день у відділенні${p.ukr ? " Укрпошти (з дня зміни статусу в KeyCRM)" : ""}${p.storageFrom ? `, платне зберігання з ${esc(p.storageFrom)}` : ""}\n📞 <code>${esc(p.phone)}</code>${p.items ? `\n👟 ${esc(p.items)}` : ""}\n\n<code>${esc(pickupText(p))}</code>`,
      {
        reply_markup: {
          inline_keyboard: [
            messengerButtons(p.phone, origin),
            [{ text: "✅ Написав", callback_data: `reminded:${p.id}${p.final ? ":f" : ""}` }],
          ],
        },
      },
    );
  }
}

// Повернення НП: що їде назад, що лежить у відділенні, що отримано (отримані — один раз).
const returnLine = (p: ReturnParcel, when: string) =>
  `${p.isNew ? "🆕 " : ""}<b>№${p.orderId}</b>${p.buyer ? ` · ${esc(p.buyer)}` : ""}${p.items ? `\n👟 ${esc(p.items)}` : ""}\nПовернення <code>${esc(p.returnTtn)}</code> (первинна <code>${esc(p.ttn)}</code>)${when ? `\n${when}` : ""}`;

export async function handleReturns() {
  const { travelling, inBranch, received } = await returnsNow();
  if (!travelling.length && !inBranch.length && !received.length) {
    return send("📥 Зараз немає повернень, які їдуть до вас, лежать у відділенні чи отримані й не відмічені.");
  }
  const parts: string[] = [];
  // Від найстаріших до найновіших: 11.12, потім 12.12, потім 13.12.
  const byDate = (a: ReturnParcel, b: ReturnParcel) => (a.arrivedTs || Infinity) - (b.arrivedTs || Infinity) || a.orderId - b.orderId;
  const takenButtons = (p: ReturnParcel) => ({
    reply_markup: {
      inline_keyboard: [
        p.taken
          ? [{ text: "☑️ Забрав фізично", callback_data: "noop" }, { text: "↩ Помилково", callback_data: `retundo:${p.returnTtn}` }]
          : [{ text: "✅ Забрав", callback_data: `rettake:${p.returnTtn}` }],
      ],
    },
  });
  // Відмічені «Забрав» (у відділенні чи вже отримані) більше не показуємо, лише рахуємо.
  const taken = received.filter((p) => p.taken).length;
  const toCheck = received.filter((p) => !p.taken);
  const branch = inBranch.filter((p) => !p.taken);
  if (received.length) {
    await send(
      `✅ <b>Отримані НП, не відмічені: ${toCheck.length}</b>${taken ? `, вже забрав ${taken}` : ""}${toCheck.length ? "\nЗвірте з купкою і натисніть «Забрав» під кожною парою, яка в руках." : ""}`,
    );
    for (const p of toCheck.sort(byDate)) await send(returnLine(p, `Отримано ${p.arrivedAt}`), takenButtons(p));
  }
  if (branch.length) {
    await send(`🏤 <b>Лежать у відділенні, треба забрати: ${branch.length}</b>\nЗабрали — натисніть «Забрав».`);
    for (const p of branch.sort(byDate)) {
      await send(
        returnLine(p, `Прибула ${p.arrivedAt}${p.storageFrom ? `, платне зберігання з ${esc(p.storageFrom)}` : ""}${p.warehouse ? `\n${esc(p.warehouse)}` : ""}`),
        takenButtons(p),
      );
    }
  }
  if (travelling.length) {
    parts.push(
      `🚚 <b>Їдуть назад до вас: ${travelling.length}</b>\n\n` +
        travelling.map((p) => returnLine(p, `${esc(p.status)}${p.createdAt ? ` · повернення від ${p.createdAt}` : ""}`)).join("\n\n"),
    );
  }
  // Telegram приймає до 4096 символів: шлемо частинами.
  for (const part of parts) {
    let chunk = "";
    for (const block of part.split("\n\n")) {
      if (chunk && chunk.length + block.length > 3800) {
        await send(chunk);
        chunk = "";
      }
      chunk += (chunk ? "\n\n" : "") + block;
    }
    if (chunk) await send(chunk);
  }
  await markReturnsSeen(received.filter((p) => p.isNew));
}

export async function handleReturnTaken(ttn: string, messageId: number | undefined, undo: boolean) {
  await markReturnTaken(ttn, undo);
  if (messageId) {
    await telegram("editMessageReplyMarkup", {
      message_id: messageId,
      reply_markup: {
        inline_keyboard: undo
          ? [[{ text: "✅ Забрав", callback_data: `rettake:${ttn}` }]]
          : [[{ text: "☑️ Забрав фізично", callback_data: "noop" }, { text: "↩ Помилково", callback_data: `retundo:${ttn}` }]],
      },
    });
  }
}

// Причина відмови: кнопка з готовою причиною або «Своя» — тоді бот просить написати текст у відповідь.
export const REASON_PROMPT = /Причина відмови №(\d+)/;

export async function handleReasonButton(orderId: number, code: string) {
  if (code === "own") {
    return send(`✍️ Причина відмови №${orderId}: напишіть у відповідь на це повідомлення.`, {
      reply_markup: { force_reply: true, input_field_placeholder: "Наприклад: замала колодка" },
    });
  }
  const reason = REASONS[code];
  if (reason) await handleReasonText(orderId, reason);
}

// «20451234567890 великі» — ТТН і причина: бот знаходить відмову за ТТН і записує причину в KeyCRM.
const TTN_REASON = /^\s*(?:відмова\s+)?(\d{14}|\d{13}|[A-Z]{2}\d{9}[A-Z]{2})[\s,.:—-]+(.+)$/is;
export const looksLikeTtnReason = (text: string) => TTN_REASON.test(text.trim());

function normalizeReason(r: string) {
  const t = r.trim().replace(/[.!]+$/, "");
  if (/^мал/i.test(t)) return "Малі";
  if (/^велик/i.test(t)) return "Великі";
  if (/^не\s*сподоб/i.test(t)) return "Не сподобались";
  return t;
}

export async function handleTtnReason(text: string) {
  const [, ttn, rest] = text.trim().match(TTN_REASON)!;
  const found = await findRefusalByTtn(ttn);
  if (!found.length) return send(`⚠️ Не знайшов відмову з ТТН <code>${esc(ttn)}</code> за останні 2 тижні. Перевірте номер.`);
  const r = found[0];
  const reason = normalizeReason(rest);
  await saveRefusalReason(r.id, reason);
  await send(`📝 №${r.id}${r.buyer ? ` · ${esc(r.buyer)}` : ""}: записав у KeyCRM «Причина відмови: ${esc(reason)}».`);
}

export async function handleReasonText(orderId: number, reason: string) {
  await saveRefusalReason(orderId, reason);
  await send(`📝 №${orderId}: записав у KeyCRM «Причина відмови: ${esc(reason.trim())}».`);
}

// Замовлення з повідомлення: спершу перевірка з кнопками, а створюємо лише після «Так».
// Перевірка йде відповіддю на повідомлення Дрона, тож на «Так» беремо текст звідти і розбираємо ще раз.
export async function handleManualPreview(text: string, messageId: number) {
  const { order, error } = await parseManualOrder(text);
  if (!order) return send(`⚠️ Замовлення не створено. ${esc(error ?? "")}`, { reply_parameters: { message_id: messageId } });
  const total = order.items.reduce((s, i) => s + i.price, 0);
  await send(
    [
      "🧾 <b>Перевірте замовлення (джерело «Дзвінок»):</b>",
      `👤 ${esc(order.name)}`,
      `📞 ${esc(order.phone)}`,
      order.delivery.service === "ukrposhta"
        ? `🚚 Укрпошта: ${order.delivery.city ? `${esc(order.delivery.city)}, ` : ""}індекс ${esc(order.delivery.zip)}`
        : `🚚 Нова Пошта: ${esc(order.delivery.city)}, ${esc(order.delivery.warehouse.name)}`,
      ...order.items.map((i) => `• ${esc(i.name)}, розмір ${esc(i.size)} (${esc(i.sku)}) = ${formatPrice(i.price)}`),
      `<b>Разом: ${formatPrice(total)}</b>, накладений платіж`,
    ].join("\n"),
    {
      reply_parameters: { message_id: messageId },
      reply_markup: { inline_keyboard: [[{ text: "✅ Створити в KeyCRM", callback_data: "mkorder" }, { text: "Ні", callback_data: "cancel" }]] },
    },
  );
}

export async function handleManualCreate(originalText: string) {
  const { order, error } = await parseManualOrder(originalText);
  if (!order) return send(`⚠️ Замовлення не створено. ${esc(error ?? "")}`);
  const created = await createManualOrder(order);
  await send(`✅ Замовлення №${created.id} створено в KeyCRM: ${esc(order.name)}, ${order.items.length} ${order.items.length === 1 ? "пара" : order.items.length < 5 ? "пари" : "пар"}.`);
}

// Доставка в існуюче замовлення: «3767 Київ 74» або «3767 Київ 29016». Спершу перевірка, змінюємо після «Так».
// Як і з новим замовленням, на «Так» беремо текст з повідомлення Дрона і розбираємо ще раз.
export async function handleAddressPreview(text: string, messageId: number) {
  const { plan, error } = await planAddressUpdate(text);
  if (!plan) return send(`⚠️ Доставку не змінено. ${esc(error ?? "")}`, { reply_parameters: { message_id: messageId } });
  await send(
    [
      `🚚 <b>Замовлення №${plan.orderId}</b>${plan.buyer ? ` · ${esc(plan.buyer)}` : ""}`,
      plan.current ? `Було: ${esc(plan.current)}` : "Було: доставка не вказана",
      `<b>Стане: ${esc(describeDelivery(plan.delivery))}</b>`,
      "Зберегти в KeyCRM?",
    ].join("\n"),
    {
      reply_parameters: { message_id: messageId },
      reply_markup: { inline_keyboard: [[{ text: "✅ Так, зберегти", callback_data: "setaddr" }, { text: "Ні", callback_data: "cancel" }]] },
    },
  );
}

export async function handleAddressApply(originalText: string) {
  const { plan, error } = await planAddressUpdate(originalText);
  if (!plan) return send(`⚠️ Доставку не змінено. ${esc(error ?? "")}`);
  await applyAddressUpdate(plan);
  await send(`✅ №${plan.orderId}: записав у KeyCRM ${esc(describeDelivery(plan.delivery))}.`);
}

// Переадресація посилки в дорозі: «Переадресуй 20451620900494 Чудель 1». Спершу перевірка, заявка в НП після «Так».
export async function handleRedirectPreview(text: string, messageId: number) {
  const { plan, error } = await planRedirect(text);
  if (!plan) return send(`⚠️ Не переадресовано. ${esc(error ?? "")}`, { reply_parameters: { message_id: messageId } });
  await send(
    [
      `🔀 <b>ТТН ${plan.ttn}</b>${plan.recipient ? ` · ${esc(plan.recipient)}` : ""}`,
      plan.now ? `Зараз: ${esc(plan.now)}` : "",
      `<b>Стане: ${esc(plan.city)}, ${esc(plan.warehouse.name)}</b>`,
      `Переадресацію оплачує: ${plan.senderPays ? "відправник (безготівково)" : "отримувач"}`,
      "Створити заявку в Новій Пошті? Послуга платна.",
    ].filter(Boolean).join("\n"),
    {
      reply_parameters: { message_id: messageId },
      reply_markup: { inline_keyboard: [[{ text: "✅ Так, переадресувати", callback_data: "redir" }, { text: "Ні", callback_data: "cancel" }]] },
    },
  );
}

export async function handleRedirectApply(originalText: string) {
  const { plan, error } = await planRedirect(originalText);
  if (!plan) return send(`⚠️ Не переадресовано. ${esc(error ?? "")}`);
  const order = await applyRedirect(plan);
  await send(`✅ ТТН ${plan.ttn} переадресовано: ${esc(plan.city)}, ${esc(plan.warehouse.name)}.${order?.Number ? ` Заявка НП №${esc(order.Number)}.` : ""}`);
}

export async function handleSent(orderId: number, arrived = false) {
  await markSent(orderId, arrived);
}

// Те саме, що /api/revalidate: скидаємо збережені відповіді KeyCRM і готові сторінки,
// щоб нові фото й ціни зʼявились одразу, а не через годину.
export async function handleRefresh() {
  revalidateTag("catalog", { expire: 0 });
  revalidatePath("/", "layout");
  await send("🔄 Сайт оновлено. Відкрийте сторінку товару ще раз: перше відкриття підтягне свіжі дані з KeyCRM.");
}

// Новий товар: фото альбомом з підписом (або просто текст). Спершу перевірка, створюємо після «Створити».
// group — альбом, з якого беремо фото; на кнопці він записаний, а підпис беремо з повідомлення Дрона.
export async function handleProductPreview(text: string, messageId: number, group: string | null) {
  const { product, error } = await parseNewProduct(text);
  if (!product) return send(`⚠️ Товар не створено. ${esc(error ?? "")}`, { reply_parameters: { message_id: messageId } });
  const photos = group ? await groupPhotos(group, messageId) : [];
  await send(
    [
      product.existingId
        ? `👟 <b>Товар з артикулом ${esc(product.sku)} уже є в KeyCRM без розмірів (ID ${product.existingId}). Додам у нього розміри:</b>`
        : "👟 <b>Перевірте новий товар для KeyCRM:</b>",
      `<b>${esc(product.name)}</b>`,
      `Артикул: ${esc(product.sku)}`,
      `Розміри: ${product.sizes.join(", ")} (артикули ${esc(product.sku)}-${product.sizes[0]} … ${esc(product.sku)}-${product.sizes.at(-1)})`,
      `Ціна: ${formatPrice(product.price)}, закупка ${formatPrice(product.purchasedPrice)}`,
      "Коробка: 2000 г, 30×20×20 см",
      product.category ? `Категорія: ${esc(product.category.name)}` : "Категорія: без категорії",
      group
        ? `Фото: ${photos.length}${photos.length < 2 ? " (решта фото альбому підтягнеться при створенні)" : ""}, перше фото і в кожному розмірі`
        : "Фото: немає (надішліть фото альбомом з цим текстом у підписі)",
      "Галочка «На сайт»: так",
      `\nОпис:\n${esc(product.description)}`,
    ].join("\n"),
    {
      reply_parameters: { message_id: messageId },
      reply_markup: { inline_keyboard: [[{ text: "✅ Створити в KeyCRM", callback_data: `mkprod:${group ?? ""}` }, { text: "Ні", callback_data: "cancel" }]] },
    },
  );
}

export async function handleProductCreate(originalText: string, group: string, origin: string, captionId?: number) {
  const { product, error } = await parseNewProduct(originalText);
  if (!product) return send(`⚠️ Товар не створено. ${esc(error ?? "")}`);
  const pictures = group ? await Promise.all((await groupPhotos(group, captionId)).map((id) => photoUrl(origin, id))) : [];
  const r = await createNewProduct(product, pictures);
  if (!r.checked) {
    return send(
      `✅ Товар «${esc(product.name)}» ${r.reused ? "доповнено розмірами" : "створено"} в KeyCRM (ID ${r.id}), але KeyCRM ще не віддає його для перевірки. Гляньте картку: розміри, фото, «На сайт».`,
    );
  }
  const warn = [
    r.sizes.length !== product.sizes.length ? `⚠️ Розмірів збереглося ${r.sizes.length} з ${product.sizes.length}.` : "",
    !r.reused && r.photos < pictures.length ? `⚠️ Фото збереглося ${r.photos} з ${pictures.length}.` : "",
    pictures.length && r.sizePhotos < r.sizes.length ? `⚠️ Фото є в ${r.sizePhotos} розмірах з ${r.sizes.length}.` : "",
    r.blank ? "⚠️ У картці лишився варіант без розміру, видаліть його вручну." : "",
    r.onSite ? "" : "⚠️ Галочка «На сайт» не поставилась, поставте її в картці вручну.",
  ].filter(Boolean);
  await send(
    [
      `✅ Товар «${esc(product.name)}» ${r.reused ? "доповнено розмірами" : "створено"} в KeyCRM (ID ${r.id}).`,
      `Розміри: ${r.sizes.join(", ") || "—"} · фото: ${r.photos} (у розмірах: ${r.sizePhotos}) · на сайт: ${r.onSite ? "так" : "ні"}`,
      ...warn,
      "",
      `На сайті зʼявиться протягом години, або одразу після «${REFRESH_BUTTON}».`,
    ].join("\n"),
  );
}

// Заміна фото в наявному товарі: перевірка з кнопкою, міняємо після «Замінити».
export async function handlePhotoPreview(caption: string, messageId: number, group: string) {
  const sku = photoUpdateSku(caption);
  if (!sku) return;
  const { product, offers, error, candidates } = await findProduct(sku);
  if (candidates) {
    // Кілька товарів з однаковим артикулом: Дрон вибирає кнопкою, і натискання одразу міняє фото.
    return send(
      [
        `🖼 <b>Під «${esc(sku)}» підходить кілька товарів.</b> У який поставити нові фото?`,
        ...candidates.map((c, i) => `${i + 1}. ${esc(c.name)} (артикули ${esc(c.code)}…, ID ${c.id})`),
        "",
        "Старі фото картки зміняться на нові, перше фото стане головним і стоятиме в усіх розмірах.",
      ].join("\n"),
      {
        reply_parameters: { message_id: messageId },
        reply_markup: {
          inline_keyboard: [
            ...candidates.map((c, i) => [{ text: `✅ ${i + 1}. ${c.name.slice(0, 40)}`, callback_data: `mkphoto:${group}:${c.id}` }]),
            [{ text: "Ні", callback_data: "cancel" }],
          ],
        },
      },
    );
  }
  if (!product) return send(`⚠️ Фото не замінено. ${esc(error ?? "")}`, { reply_parameters: { message_id: messageId } });
  const photos = await groupPhotos(group, messageId);
  await send(
    [
      `🖼 <b>Замінити фото в товарі?</b>`,
      `<b>${esc(product.name)}</b> (ID ${product.id})`,
      `Зараз у картці фото: ${product.attachments_data?.length ?? 0}, розмірів: ${offers?.length ?? 0}`,
      `Нові фото: ${photos.length}${photos.length < 2 ? " (решта фото альбому підтягнеться при заміні)" : ""}, максимум ${MAX_PHOTOS}`,
      "Старі фото картки зміняться на нові, перше фото стане головним і стоятиме в усіх розмірах.",
    ].join("\n"),
    {
      reply_parameters: { message_id: messageId },
      reply_markup: { inline_keyboard: [[{ text: "✅ Замінити", callback_data: `mkphoto:${group}` }, { text: "Ні", callback_data: "cancel" }]] },
    },
  );
}

export async function handlePhotoReplace(caption: string, group: string, origin: string, captionId?: number, productId?: number) {
  const sku = photoUpdateSku(caption);
  const { product, error } = sku ? await findProduct(sku, productId) : { product: undefined, error: "Не бачу артикула в підписі." };
  if (!product) return send(`⚠️ Фото не замінено. ${esc(error ?? "")}`);
  const pictures = await Promise.all((await groupPhotos(group, captionId)).map((id) => photoUrl(origin, id)));
  if (!pictures.length) return send("⚠️ Не бачу фото альбому. Надішліть альбом з підписом ще раз.");
  const r = await replacePhotos(product.id, pictures, caption);
  if ("error" in r) return send(`⚠️ Фото не замінено. ${esc(r.error ?? "")}`);
  await send(
    [
      r.colour
        ? `✅ Фото розмірів кольору «${esc(r.colour)}» у «${esc(product.name)}» замінено на перше фото альбому. Фото картки не чіпав: там фото всіх кольорів.`
        : `✅ Фото в «${esc(product.name)}» замінено.`,
      `${r.colour ? "" : `У картці: ${r.photos ?? "?"} з ${pictures.length} · `}у розмірах: ${r.sizePhotos} з ${r.sizes}`,
      r.photos != null && r.photos < pictures.length ? "⚠️ Не всі фото збереглися, гляньте картку." : "",
      "",
      `На сайті оновиться протягом години, або одразу після «${REFRESH_BUTTON}».`,
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n"),
  );
}

// «Розміри по моделі»: спершу кнопки з моделями, потім звіт по розмірах обраної.
export async function handleSizeModels() {
  const list = await modelList();
  if (!list.length) return send(`👟 За ${DAYS} днів замовлень немає.`);
  const buttons = list.map((m) => ({ text: `${m.model} (${m.n})`, callback_data: `sz:${modelKey(m.model)}` }));
  const keyboard: (typeof buttons)[] = [];
  for (let i = 0; i < buttons.length; i += 2) keyboard.push(buttons.slice(i, i + 2));
  await send(`👟 Оберіть модель (у дужках — пар замовлено за ${DAYS} днів):`, { reply_markup: { inline_keyboard: keyboard } });
}

export async function handleSizeReport(key: string) {
  await send(await sizeReport(key));
}

export async function handleForecastCheck() {
  await send("Перевіряю прогноз на минулих замовленнях, це займе до хвилини…");
  await send(await forecastCheck());
}
