import "server-only";
import { request } from "./keycrm";

// Відправлені замовлення, клієнтам яких ще не написали номер ТТН.
// «Надіслано» позначаємо тегом у KeyCRM, тож список не повторюється.

// «Передано в доставку» (8) і «У дорозі» (9): у обох посилка вже з ТТН.
const SHIPPED_STATUS_IDS = [8, 9];
const SENT_TAG = "ттн надіслано";
const RECENT_DAYS = 5; // Дрон, 2026-12-08: було 4

type Named = { id: number; name: string };
type KOrder = {
  id: number;
  updated_at?: string;
  created_at?: string;
  buyer?: { full_name?: string; phone?: string } | null;
  shipping?: { delivery_service_id?: number | null; tracking_code?: string | null } | null;
  tags?: Named[] | null;
  products?: { name?: string; quantity?: number; offer?: { sku?: string } | null }[] | null;
};
type List<T> = T[] | { data: T[] };
const rows = <T>(r: List<T>) => (Array.isArray(r) ? r : r.data);
const fresh = { cache: "no-store" as const };
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export let stats = { inStatus: 0, withTtn: 0, notSent: 0, recent: 0, sample: "" };

// Час у KeyCRM в UTC: «2026-10-28 21:15:00» або ISO з «Z».
function parseTime(v?: string) {
  if (!v) return NaN;
  return Date.parse(/[TZ+]/.test(v) ? v : v.replace(" ", "T") + "Z");
}

export type TtnNotice = { id: number; buyer: string; phone: string; ttn: string; nova: boolean; arrived?: boolean; items?: string };

// Тег «ТТН надіслано» — для «Передано в доставку» і «У дорозі»; окремий тег «Прибуло надіслано» — для «Прибуло у відділення»,
// щоб після першого повідомлення клієнт з'явився ще раз, коли посилка прибуде (Дрон, 2026-12-07).
const ARRIVED_TAG = "прибуло надіслано";
// Id тегів не змінюються: запамʼятовуємо, щоб кожне «✅ Надіслано» коштувало 1 запит до KeyCRM, а не 2.
const cachedTagIds = new Map<string, number>();
async function tagId(name: string) {
  const hit = cachedTagIds.get(name);
  if (hit) return hit;
  const tags = rows(await request<List<Named>>("/order/tag?limit=50", fresh));
  const id = tags.find((t) => norm(t.name) === name)?.id;
  if (!id) {
    const shown = name[0].toUpperCase() + name.slice(1);
    throw new Error(`У KeyCRM немає тегу «${shown}». Створіть його в налаштуваннях тегів замовлень.`);
  }
  cachedTagIds.set(name, id);
  return id;
}
const sentTagId = (arrived = false) => tagId(arrived ? ARRIVED_TAG : SENT_TAG);

export async function ordersToNotify(statusId?: StatusListId): Promise<TtnNotice[]> {
  // «Передано в доставку» у KeyCRM — статус №8 (за назвою шукати не можна: є схожі назви).
  // Замовлення, які змінювались за останні 5 днів (передали в доставку, поїхали), з ТТН і без тегу «ТТН надіслано» (Дрон, 2026-11-04).
  const arrivedList = statusId === 20;
  const doneTag = await sentTagId(arrivedList);
  const services = rows(await request<List<Named>>("/order/delivery-service?limit=50", fresh));
  const novaIds = new Set(services.filter((s) => /^нп$|нова\s*пошта/i.test(s.name.trim())).map((s) => s.id));

  // «Прибуло у відділення» шукаємо за назвою, як у «Не забрали».
  let ids: number[] = statusId ? [statusId] : SHIPPED_STATUS_IDS;
  if (statusId === 20) {
    const statuses = rows(await request<List<Named>>("/order/status?limit=50", fresh));
    const found = statuses.filter((s) => /прибул|прибув/i.test(s.name.trim())).map((s) => s.id);
    if (found.length) ids = found;
  }
  const orders: KOrder[] = [];
  for (let page = 1; page <= 3; page++) {
    const res = await request<List<KOrder> & { next_page_url?: string | null }>(
      `/order?filter[status_id]=${ids.join(",")}&include=buyer,shipping.deliveryService,tags,products.offer&sort=-id&limit=50&page=${page}`,
      fresh,
    );
    orders.push(...rows(res));
    if (Array.isArray(res) || !res.next_page_url) break;
  }
  const withTtn = orders.filter((o) => o.shipping?.tracking_code && o.buyer?.phone);
  // «Прибуло у відділення»: якщо вже нагадали на 3-й чи 5-й день (тег «Нагадали забрати»), клієнт знає — не показуємо (Дрон, 2026-12-15).
  const remindedTag = arrivedList ? await tagId("нагадали забрати").catch(() => undefined) : undefined;
  const notSent = withTtn.filter((o) => !(o.tags ?? []).some((t) => t.id === doneTag || (remindedTag && t.id === remindedTag)));
  const since = Date.now() - RECENT_DAYS * 86400_000;
  // «Прибуло у відділення» показуємо всі, без обмеження 5 днями: посилка там лежить недовго.
  const recent = arrivedList ? notSent : notSent.filter((o) => {
    const t = parseTime(o.updated_at ?? o.created_at);
    return Number.isNaN(t) || t >= since;
  });
  // Коли список порожній, пояснюємо чому: так легше помітити, якщо KeyCRM віддає дані інакше.
  stats = {
    inStatus: orders.length,
    withTtn: withTtn.length,
    notSent: notSent.length,
    recent: recent.length,
    sample: orders[0] ? `shipping: ${Object.keys(orders[0].shipping ?? {}).join(",")}; buyer: ${Object.keys(orders[0].buyer ?? {}).join(",")}` : "",
  };
  return recent
    .reverse()
    .map((o) => ({
      id: o.id,
      buyer: o.buyer?.full_name?.trim() || "",
      phone: o.buyer!.phone!,
      ttn: o.shipping!.tracking_code!.trim(),
      nova: novaIds.has(o.shipping?.delivery_service_id ?? -1),
      arrived: statusId === 20,
      // Артикул із розміром, як у KeyCRM («221 кор-42»), кілька пар через кому.
      items: (o.products ?? [])
        .map((p) => {
          const sku = (p.offer?.sku || p.name || "").trim();
          return sku && (p.quantity ?? 1) > 1 ? `${sku} ×${p.quantity}` : sku;
        })
        .filter(Boolean)
        .join(", "),
    }));
}

export async function markSent(orderId: number, arrived = false) {
  await request(`/order/${orderId}/tag/${await sentTagId(arrived)}`, { method: "POST", ...fresh });
}

/** Номер для посилання у Viber: лише цифри, з кодом країни. */
export function viberDigits(phone: string) {
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("0")) d = "38" + d;
  return d;
}

/** Кнопки написати клієнту: Viber (через сторінку сайту, бо Telegram не відкриває viber://), Telegram за номером і WhatsApp. */
export function messengerButtons(phone: string, origin: string) {
  const d = viberDigits(phone);
  return [
    { text: "💜 Viber", url: `${origin}/viber/${d}` },
    { text: "✈️ Telegram", url: `https://t.me/+${d}` },
    { text: "💚 WhatsApp", url: `https://wa.me/${d}` },
  ];
}

export function customerText(n: TtnNotice) {
  if (n.arrived) return `Доброго дня! Ваша посилка вже у відділенні ${n.nova ? "Нової Пошти" : "Укрпошти"} 📦\nНомер ТТН: ${n.ttn}\n\nДякуємо за покупку! SHEN`;
  return `Доброго дня! Ваше замовлення передано в доставку ${n.nova ? "Новою Поштою" : "Укрпоштою"} 📦\nНомер ТТН: ${n.ttn}\n\nДякуємо за покупку! SHEN`;
}

/** Коротка SMS з ТТН: без емодзі, до 70 символів, щоб кирилицею влізла в одну SMS. */
export function smsText(n: TtnNotice) {
  const service = n.nova ? "Нової Пошти" : "Укрпошти";
  const t = n.arrived ? `Посилка SHEN у відділенні ${service}. ТТН: ${n.ttn}` : `Замовлення SHEN відправлено. ТТН ${service}: ${n.ttn}`;
  return t.length <= 70 ? t : `SHEN: ТТН ${n.ttn}`;
}

/** Кнопка SMS клієнту зі свого телефона (через сторінку сайту, бо Telegram не відкриває sms:). */
export function smsButton(phone: string, text: string, origin: string) {
  return { text: "✉️ SMS", url: `${origin}/sms/${viberDigits(phone)}?t=${encodeURIComponent(text)}` };
}

// Окремі кнопки бота для Дрона: той самий список «ТТН клієнтам», але лише одного статусу.
export const STATUS_LISTS = {
  8: "Передано в доставку",
  9: "У дорозі",
  20: "Прибуло у відділення",
} as const;
export type StatusListId = keyof typeof STATUS_LISTS;
