import "server-only";
import { findPoint } from "./novaposhta";

// Переадресація посилки, яка вже їде (Дрон, 2026-12-18):
//   «Переадресуй 20451620900494 Чудель 1»              → на відділення №1 у Чуделі, переадресацію оплачує отримувач
//   «Переадресуй 20451620900494 Чудель 1 плачу я»      → оплачує відправник (безготівково)
// Бот спершу питає Нову Пошту, чи можна переадресувати, показує, що зрозумів, і створює заявку лише після «Так».
// Потрібен API-ключ кабінету відправника в Cloudflare (секрет NOVAPOSHTA_API_KEY).

const CMD = /^\s*переадрес\S*\s+(?:ттн\s*)?(\d{14})[\s,.:—-]+([^\n]+)$/i;
const SENDER_PAYS = /\b(?:плачу\s+я|я\s+плачу|за\s+мій\s+рахунок|відправник)\b/i;

export const looksLikeRedirect = (text: string) => CMD.test(text);

async function np<T>(calledMethod: string, methodProperties: Record<string, unknown>): Promise<T[]> {
  const res = await fetch("https://api.novaposhta.ua/v2.0/json/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey: process.env.NOVAPOSHTA_API_KEY ?? "", modelName: "AdditionalService", calledMethod, methodProperties }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Нова Пошта ${calledMethod} → ${res.status}`);
  const json = (await res.json()) as { success: boolean; data: T[]; errors: string[] };
  if (!json.success) throw new Error(`Нова Пошта: ${json.errors.join(", ")}`);
  return json.data;
}

type Possibility = {
  Number: string;
  WarehouseDescription?: string;
  CityRecipientDescription?: string;
  SettlementRecipientDescription?: string;
  CounterpartyRecipientRef?: string;
  RecipientName?: string;
  PhoneRecipient?: string;
};

export type RedirectPlan = {
  ttn: string;
  now: string;
  city: string;
  warehouse: { name: string; ref: string };
  recipient: string;
  recipientRef?: string;
  phone: string;
  senderPays: boolean;
};

export async function planRedirect(text: string): Promise<{ plan?: RedirectPlan; error?: string }> {
  const m = text.match(CMD);
  if (!m) return { error: "Напишіть так: «Переадресуй 20451620900494 Чудель 1»." };
  if (!process.env.NOVAPOSHTA_API_KEY) {
    return { error: "У Cloudflare немає API-ключа Нової Пошти (секрет NOVAPOSHTA_API_KEY), без нього переадресувати не можу." };
  }
  const ttn = m[1];
  let rest = m[2];
  const senderPays = SENDER_PAYS.test(rest);
  rest = rest.replace(SENDER_PAYS, " ").replace(/плачу|оплачу/gi, " ");
  const n = rest.match(/(?:№|#|відділення|поштомат)?\s*(?<!\d)(\d{1,5})(?!\d)/i);
  if (!n) return { error: "Не бачу номер відділення. Напишіть, наприклад, «Переадресуй 20451620900494 Чудель 1»." };
  const city = rest
    .replace(n[0], " ")
    .replace(/нова\s+пошта|нп|відділення|поштомат|на\b/gi, " ")
    .replace(/[,;:.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!city) return { error: "Не бачу місто. Напишіть, наприклад, «Переадресуй 20451620900494 Чудель 1»." };

  let can: Possibility | undefined;
  try {
    can = (await np<Possibility>("checkPossibilityForRedirecting", { Number: ttn }))[0];
  } catch (e) {
    return { error: `Нова Пошта не дозволяє переадресувати ТТН ${ttn}: ${e instanceof Error ? e.message : e}` };
  }
  if (!can) return { error: `Нова Пошта не дозволяє переадресувати ТТН ${ttn} (можливо, ще не відправлена або вже у відділенні).` };

  const point = await findPoint(city, n[1]);
  if (!point.city || !point.warehouse) return { error: point.error };
  return {
    plan: {
      ttn,
      now: [can.SettlementRecipientDescription || can.CityRecipientDescription, can.WarehouseDescription].filter(Boolean).join(", "),
      city: point.city.name,
      warehouse: { name: point.warehouse.name, ref: point.warehouse.ref },
      recipient: can.RecipientName ?? "",
      recipientRef: can.CounterpartyRecipientRef || undefined,
      phone: (can.PhoneRecipient ?? "").replace(/\D/g, ""),
      senderPays,
    },
  };
}

export async function applyRedirect(p: RedirectPlan) {
  const [order] = await np<{ Number?: string; Ref?: string }>("save", {
    OrderType: "orderRedirecting",
    IntDocNumber: p.ttn,
    Customer: "Sender",
    ServiceType: "WarehouseWarehouse",
    RecipientWarehouse: p.warehouse.ref,
    ...(p.recipientRef ? { Recipient: p.recipientRef } : {}),
    RecipientContactName: p.recipient,
    RecipientPhone: p.phone,
    PayerType: p.senderPays ? "Sender" : "Recipient",
    PaymentMethod: p.senderPays ? "NonCash" : "Cash",
    Note: "Переадресація на прохання клієнта",
  });
  return order;
}
