import "server-only";
import { request } from "./keycrm";
import { cleanCity, NP_MARK, NP_WORD, UKR_WORD, ZIP } from "./manual-order";
import { findWarehouse, searchCities } from "./novaposhta";

// Доставка в існуюче замовлення одним рядком у боті (Дрон, 2026-12-07):
//   «3767 Київ 74»              → Нова Пошта, Київ, відділення №74
//   «3767 Київ 29016 Укрпошта»  → Укрпошта, Київ, індекс 29016 (5 цифр — це індекс, слово «Укрпошта» не обовʼязкове)
// Спершу бот показує, що зрозумів, а змінює в KeyCRM лише після «Так».

const fresh = { cache: "no-store" as const };
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

// Номер замовлення (4–6 цифр, щоб «221 кор 42» не плутати) на початку, далі місто з відділенням або індекс. Без телефону й без нових рядків.
const CMD = /^\s*(?:№|#|замовлення\s*№?)?\s*(\d{4,6})[\s,.:—-]+([^\n]+)$/i;

export function looksLikeAddressUpdate(text: string) {
  const m = text.match(CMD);
  if (!m) return false;
  const rest = m[2];
  if (/\d{9,}/.test(rest.replace(/[\s()+-]/g, ""))) return false; // телефон — це нове замовлення
  // Потрібна ознака доставки: індекс, слово «Укрпошта»/«НП»/«відділення» або «місто число».
  return ZIP.test(rest) || UKR_WORD.test(rest) || NP_MARK.test(rest) || /^[^\d]*[а-яіїєґa-z][^\d]*\s+\d{1,5}\s*$/i.test(rest);
}

type Delivery =
  | { service: "novaposhta"; city: string; warehouse: { name: string; ref: string } }
  | { service: "ukrposhta"; city: string; zip: string };

type KOrder = {
  id: number;
  buyer?: { full_name?: string | null; phone?: string | null } | null;
  shipping?: {
    delivery_service_id?: number | null;
    tracking_code?: string | null;
    shipping_address_city?: string | null;
    shipping_receive_point?: string | null;
    recipient_full_name?: string | null;
    recipient_phone?: string | null;
  } | null;
};

export type AddressPlan = {
  orderId: number;
  buyer: string;
  phone: string;
  current: string;
  delivery: Delivery;
};

const words = (s: string) => s.replace(/[,;:.]+/g, " ").replace(/\s+/g, " ").trim();

async function parseDelivery(rest: string): Promise<{ delivery?: Delivery; error?: string }> {
  let line = rest;
  const z = line.match(ZIP);
  const ukr = UKR_WORD.test(line) || (!!z && !NP_MARK.test(line));
  if (ukr) {
    if (!z) return { error: "Для Укрпошти потрібен індекс з 5 цифр, наприклад «3767 Київ 29016»." };
    line = line.replace(z[0], " ").replace(new RegExp(UKR_WORD.source, "gi"), " ").replace(/індекс/gi, " ");
    return { delivery: { service: "ukrposhta", city: cleanCity(words(line)), zip: z[1] } };
  }
  let number = "";
  const n = line.match(NP_MARK);
  if (n) {
    number = n[1] ?? n[2];
    line = line.replace(n[0], " ");
  } else {
    const t = line.match(/(?<!\d)(\d{1,5})(?!\d)/);
    if (t) {
      number = t[1];
      line = line.replace(t[0], " ");
    }
  }
  line = line.replace(NP_WORD, " ").replace(/відділення|поштомат|пункт(?:\s+(?:видачі|приймання-видачі))?|ппв/gi, " ");
  const city = cleanCity(words(line));
  if (!number) return { error: "Не бачу номер відділення. Напишіть, наприклад, «3767 Київ 74»." };
  if (!city) return { error: "Не бачу місто. Напишіть, наприклад, «3767 Київ 74»." };
  const list = await searchCities(city);
  const found = list.find((c) => norm(c.name) === norm(city)) ?? list[0];
  if (!found) return { error: `Нова Пошта не знайшла місто «${city}».` };
  const warehouse = await findWarehouse(found.ref, number);
  if (!warehouse) return { error: `У місті ${found.name} немає відділення чи поштомата №${number}.` };
  return { delivery: { service: "novaposhta", city: found.name, warehouse: { name: warehouse.name, ref: warehouse.ref } } };
}

const serviceName = (id?: number | null) =>
  id == null ? "" : id === Number(process.env.KEYCRM_UKRPOSHTA_ID) ? "Укрпошта" : id === Number(process.env.KEYCRM_NOVAPOSHTA_ID) ? "Нова Пошта" : `служба ${id}`;

export function describeDelivery(d: Delivery) {
  return d.service === "ukrposhta"
    ? `Укрпошта: ${d.city ? `${d.city}, ` : ""}індекс ${d.zip}`
    : `Нова Пошта: ${d.city}, ${d.warehouse.name}`;
}

export async function planAddressUpdate(text: string): Promise<{ plan?: AddressPlan; error?: string }> {
  const m = text.match(CMD);
  if (!m) return { error: "Напишіть номер замовлення і доставку, наприклад «3767 Київ 74» або «3767 Київ 29016»." };
  const orderId = Number(m[1]);
  let order: KOrder;
  try {
    order = await request<KOrder>(`/order/${orderId}?include=buyer,shipping`, fresh);
  } catch {
    return { error: `Не знайшов у KeyCRM замовлення №${orderId}.` };
  }
  if (order.shipping?.tracking_code) {
    return { error: `У замовленні №${orderId} вже є ТТН ${order.shipping.tracking_code}. Адресу треба міняти разом з ТТН вручну в KeyCRM.` };
  }
  const { delivery, error } = await parseDelivery(m[2]);
  if (!delivery) return { error };
  const s = order.shipping;
  const current = [serviceName(s?.delivery_service_id), s?.shipping_address_city, s?.shipping_receive_point].filter(Boolean).join(", ");
  return {
    plan: {
      orderId,
      buyer: s?.recipient_full_name || order.buyer?.full_name || "",
      phone: s?.recipient_phone || order.buyer?.phone || "",
      current,
      delivery,
    },
  };
}

export async function applyAddressUpdate(p: AddressPlan) {
  const d = p.delivery;
  const shipping =
    d.service === "ukrposhta"
      ? {
          delivery_service_id: Number(process.env.KEYCRM_UKRPOSHTA_ID) || undefined,
          shipping_address_city: d.city || undefined,
          shipping_address_country: "Ukraine",
          shipping_address_zip: d.zip,
          shipping_receive_point: `Відділення ${d.zip}`,
          warehouse_ref: null,
        }
      : {
          delivery_service_id: Number(process.env.KEYCRM_NOVAPOSHTA_ID) || undefined,
          shipping_address_city: d.city,
          shipping_address_country: "Ukraine",
          shipping_address_zip: null,
          shipping_receive_point: d.warehouse.name,
          warehouse_ref: d.warehouse.ref,
        };
  await request(`/order/${p.orderId}`, {
    method: "PUT",
    body: JSON.stringify({
      shipping: { ...shipping, recipient_full_name: p.buyer || undefined, recipient_phone: p.phone || undefined },
    }),
    ...fresh,
  });
}
