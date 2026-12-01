import "server-only";
import { request } from "./keycrm";
import { esc } from "./telegram";

// «Розміри по моделі»: по кожному розміру — скільки пар відправлено і що з ними зараз
// (забрали, в дорозі, у відділенні, відмова — повернеться), плюс що ще не відправлено.
// Допомагає вирішити, які розміри дозамовити.

export const DAYS = 60;

type Named = { id: number; name: string; alias?: string; is_closing_order?: boolean };
type KOrder = {
  id: number;
  status_id: number;
  created_at?: string;
  shipping?: { tracking_code?: string | null } | null;
  products?: { name?: string; quantity?: number; offer?: { sku?: string } | null }[] | null;
};
type Res<T> = T[] | { data: T[]; next_page_url?: string | null };
const rows = <T>(r: Res<T>) => (Array.isArray(r) ? r : r.data);
const fresh = { cache: "no-store" as const };

export type Bucket = "done" | "transit" | "arrived" | "refused" | "canceled" | "ttn" | "waiting";

// Статус → що сталося з парою. Спершу відмову, бо «Відмова від отримання» теж містить «отриман».
export function bucketOf(s: Named): Bucket {
  const n = s.name.trim().toLowerCase();
  // Статуси Lurex — окремий бізнес, у звіт по взуттю не беремо.
  if (/lurex/.test(n)) return "canceled";
  if (/відмов|поверн|return/.test(n)) return "refused";
  if (/скасов|відмін|cancel|дубл|спам|тест|немає в наявн|нема в наявн|немає зв|нема зв|не відпов|недозвон/.test(n)) return "canceled";
  if (/прибул|прибув|у відділен|в відділен/.test(n)) return "arrived";
  if (/дороз|передано|відправлен|доставляєт/.test(n)) return "transit";
  if (/викон|отриман|забра|оплачен|заверш|успіш|complet/.test(n)) return "done";
  // Інші закриті статуси (без продажу) не рахуємо, щоб не вважати їх викупленими.
  if (s.is_closing_order) return "canceled";
  return "waiting";
}

// «221 кор-42» → модель «221 кор», розмір «42».
export function splitSku(sku: string) {
  const m = sku.trim().match(/^(.*?)[-\s]+(\d{2}(?:[.,]5)?)$/);
  return m ? { model: m[1].trim(), size: m[2].replace(",", ".") } : { model: sku.trim(), size: "—" };
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

async function load(days = DAYS, maxPages = 20) {
  const statuses = rows(await request<Res<Named>>("/order/status?limit=50", fresh));
  const bucket = new Map(statuses.map((s) => [s.id, bucketOf(s)]));
  const to = new Date();
  const from = new Date(Date.now() - days * 86400_000);
  const range = encodeURIComponent(`${ymd(from)} 00:00:00, ${ymd(to)} 23:59:59`);
  const orders: KOrder[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await request<Res<KOrder>>(
      `/order?filter[created_between]=${range}&include=products.offer,shipping&sort=-id&limit=50&page=${page}`,
      fresh,
    );
    orders.push(...rows(res));
    if (Array.isArray(res) || !res.next_page_url) break;
  }
  return { orders, bucket, statuses };
}

// callback_data у Telegram до 64 байт: обрізаємо назву моделі однаково і в кнопці, і при пошуку.
export function modelKey(model: string) {
  let key = model;
  while (new TextEncoder().encode(`sz:${key}`).length > 64) key = key.slice(0, -1);
  return key;
}

/** Моделі із замовлень за останні DAYS днів, найпопулярніші першими. */
export async function modelList() {
  const { orders, bucket } = await load();
  const count = new Map<string, number>();
  for (const o of orders) {
    if (bucket.get(o.status_id) === "canceled") continue;
    for (const p of o.products ?? []) {
      const { model } = splitSku(p.offer?.sku || p.name || "");
      if (model) count.set(model, (count.get(model) ?? 0) + (p.quantity || 1));
    }
  }
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([model, n]) => ({ model, n }));
}

// Вільний залишок на складі «Основний» (кількість мінус резерв) по кожному розміру моделі.
type KStock = { id: number; sku?: string; warehouse?: { name: string; quantity: number; reserve: number }[] };
async function stockBySize(key: string) {
  const out = new Map<string, number>();
  for (let page = 1; page <= 40; page++) {
    const res = await request<Res<KStock>>(`/offers/stocks?filter[details]=true&limit=50&page=${page}`, fresh);
    for (const st of rows(res)) {
      const { model, size } = splitSku(st.sku ?? "");
      if (!st.sku || modelKey(model) !== key) continue;
      const wh = st.warehouse?.find((w) => /основн/i.test(w.name));
      const free = wh ? Number(wh.quantity) - Number(wh.reserve || 0) : 0;
      if (Number.isFinite(free) && free > 0) out.set(size, (out.get(size) ?? 0) + free);
    }
    if (Array.isArray(res) || !res.next_page_url) break;
  }
  return out;
}

// Стани в порядку показу, текстом.
const LABEL: Record<Exclude<Bucket, "canceled">, string> = {
  arrived: "У відділенні",
  transit: "В дорозі",
  ttn: "Є ТТН, ще не в дорозі",
  waiting: "Замовлено, не відправлено",
  refused: "Відмова, повертається",
  done: "Забрали",
};
const KEYS = Object.keys(LABEL) as (keyof typeof LABEL)[];
const bySizeNum = (a: [string, unknown], b: [string, unknown]) => parseFloat(a[0]) - parseFloat(b[0]) || a[0].localeCompare(b[0]);
const sizesText = (m: Map<string, number>) => [...m].sort(bySizeNum).map(([size, n]) => `${esc(size)}-${n}`).join(", ");

// Частка відмов моделі: відмови / (відмови + забрали) за DAYS днів.
// Якщо закритих замовлень мало, беремо середнє по магазину (близько 35%).
function returnRate(byState: Map<Bucket, Map<string, number>>) {
  const sum = (b: Bucket) => [...(byState.get(b) ?? new Map<string, number>()).values()].reduce((a, n) => a + n, 0);
  const refused = sum("refused");
  const closed = refused + sum("done");
  const rate = closed >= 10 ? refused / closed : 0.35;
  return Math.min(0.6, Math.max(0.15, rate));
}

// Сезон: у грудні попит нижчий, ніж у листопаді (після 20-х зимове майже не беруть), у січні ще нижчий.
function seasonFactor(d: Date) {
  const m = d.getMonth();
  if (m === 11) return d.getDate() > 15 ? 0.5 : 0.75;
  if (m === 0) return 0.5;
  return 1;
}
function seasonNote(d: Date) {
  const f = seasonFactor(d);
  return f === 0.75 ? "у грудні беру 3/4 від звичайного попиту" : "зараз беру половину від звичайного попиту";
}

/** Звіт по одній моделі: залишок на складі і де зараз пари із замовлень, згруповано за станом. */
export async function sizeReport(key: string) {
  const [{ orders, bucket }, stock] = await Promise.all([load(), stockBySize(key)]);
  // Стан → розмір → кількість, і номери замовлень для кожного стану.
  const byState = new Map<Bucket, Map<string, number>>();
  const ids = new Map<Bucket, Set<number>>();
  const recent = new Map<string, number>(); // замовлення за останні 14 днів (без відмов)
  const since = Date.now() - 14 * 86400_000;
  let name = key;
  for (const o of orders) {
    let b = bucket.get(o.status_id) ?? "waiting";
    if (b === "canceled") continue;
    // ТТН уже створено, а статус ще не «в дорозі»: пара фактично відправляється.
    if (b === "waiting" && o.shipping?.tracking_code?.trim()) b = "ttn";
    for (const p of o.products ?? []) {
      const { model, size } = splitSku(p.offer?.sku || p.name || "");
      if (modelKey(model) !== key) continue;
      name = model;
      const m = byState.get(b) ?? new Map<string, number>();
      m.set(size, (m.get(size) ?? 0) + (p.quantity || 1));
      byState.set(b, m);
      ids.set(b, (ids.get(b) ?? new Set()).add(o.id));
      const at = o.created_at ? Date.parse(o.created_at.replace(" ", "T")) : NaN;
      if (b !== "refused" && at >= since) recent.set(size, (recent.get(size) ?? 0) + (p.quantity || 1));
    }
  }

  const out = [`👟 <b>${esc(name)}</b>`, ""];
  out.push(`<b>На складі:</b> ${stock.size ? sizesText(stock) : "немає"}`);
  const atBranch = byState.get("arrived");
  if (atBranch?.size) {
    const nums = [...(ids.get("arrived") ?? [])].sort((x, y) => x - y).map((n) => `№ <code>${n}</code>`);
    out.push(`<b>У відділенні (ще не забрали):</b> ${sizesText(atBranch)}`, `   ${nums.join(", ")}`);
  }
  const onWay = byState.get("transit");
  if (onWay?.size) {
    const nums = [...(ids.get("transit") ?? [])].sort((x, y) => x - y).map((n) => `№ <code>${n}</code>`);
    out.push(`<b>В дорозі:</b> ${sizesText(onWay)}`, `   ${nums.join(", ")}`);
  }

  // Продано за DAYS днів по розмірах: усі замовлення, крім скасованих і відмов, найходовіші першими.
  const sold = new Map<string, number>();
  for (const [b, m] of byState) {
    if (b === "refused") continue;
    for (const [size, n] of m) sold.set(size, (sold.get(size) ?? 0) + n);
  }
  const popular = [...sold].sort((x, y) => y[1] - x[1] || bySizeNum(x, y));
  const total = popular.reduce((sum, [, n]) => sum + n, 0);
  out.push("", `<b>Замовили за ${DAYS} днів:</b> ${total} пар`);
  if (popular.length) {
    out.push(popular.map(([size, n]) => `${esc(size)}-${n}`).join(", "));
    // Найходовіші — три перші розміри; порада: скільки їх розходиться за 2 тижні мінус склад.
    const top = popular.slice(0, 3).filter(([, n]) => n >= 2);
    if (top.length) {
      out.push("", `<b>Найбільше беруть:</b> ${top.map(([size, n]) => `${esc(size)} (${n})`).join(", ")}`);
      // Порада — по всіх розмірах, які замовляли хоча б двічі:
      // попит за 2 тижні (з поправкою на сезон) мінус склад мінус пари, які, мабуть, повернуться
      // з відмов (частка відмов цієї моделі × пари в дорозі й у відділенні).
      const rate = returnRate(byState);
      const season = seasonFactor(new Date());
      const pending = new Map<string, number>();
      for (const b of ["arrived", "transit"] as const)
        for (const [size, n] of byState.get(b) ?? []) pending.set(size, (pending.get(size) ?? 0) + n);
      const back = new Map([...pending].map(([size, n]) => [size, Math.round(n * rate)] as const).filter(([, k]) => k > 0));
      // Темп на 2 тижні: середнє між останніми 14 днями і всіма 60 днями, з поправкою на сезон.
      const perTwoWeeks = (size: string, n: number) => (((n * 14) / DAYS + (recent.get(size) ?? 0)) / 2) * season;
      const add = popular
        .filter(([, n]) => n >= 2)
        .map(([size, n]) => [size, Math.ceil(perTwoWeeks(size, n)) - (stock.get(size) ?? 0) - (back.get(size) ?? 0)] as const)
        .filter(([, k]) => k > 0);
      const forecast2 = popular.reduce((sum, [size, n]) => sum + perTwoWeeks(size, n), 0);
      const recentTotal = [...recent.values()].reduce((a, n) => a + n, 0);
      out.push(
        "",
        `<b>Прогноз продажів:</b> тиждень ~${Math.round(forecast2 / 2)} пар, 2 тижні ~${Math.round(forecast2)} пар`,
        `<i>За останні 14 днів замовили ${recentTotal} пар.</i>`,
      );
      const addTotal = add.reduce((sum, [, k]) => sum + k, 0);
      if (back.size) out.push(`<b>Мабуть, повернуться з відмов:</b> ${sizesText(back)}`);
      out.push(
        add.length
          ? `<b>Порада добрати:</b> ${add.map(([size, k]) => `${esc(size)}-${k}`).join(", ")} (${addTotal} пар)`
          : "<b>Порада:</b> усіх розмірів на складі поки вистачає.",
        `<i>Порада = прогноз продажів розміру на 2 тижні (темп останніх 14 днів і 60 днів${season < 1 ? `; ${seasonNote(new Date())}` : ""}) мінус склад мінус пари, які, мабуть, повернуться (відмов у цієї моделі ${Math.round(rate * 100)}%).</i>`,
      );
    }
  }
  return out.join("\n");
}

// Перевірка прогнозу на минулому: що бот порадив би 14 днів тому і скільки реально замовили
// за наступні 14 днів. Порівнюємо три способи рахувати темп. Рахуємо всі замовлення,
// крім скасованих (і з відмовами): так обидва періоди однакові.
export async function forecastCheck() {
  const { orders, bucket } = await load(DAYS + 14, 40);
  const DAY = 86400_000;
  const cut = Date.now() - 14 * DAY;
  type Agg = { long: Map<string, number>; d14: Map<string, number>; d7: Map<string, number>; actual: Map<string, number> };
  const models = new Map<string, Agg>();
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  for (const o of orders) {
    if (bucket.get(o.status_id) === "canceled" || !o.created_at) continue;
    const at = Date.parse(o.created_at.replace(" ", "T"));
    if (!Number.isFinite(at)) continue;
    for (const p of o.products ?? []) {
      const { model, size } = splitSku(p.offer?.sku || p.name || "");
      if (!model || size === "—") continue;
      const a = models.get(model) ?? { long: new Map(), d14: new Map(), d7: new Map(), actual: new Map() };
      models.set(model, a);
      const n = p.quantity || 1;
      if (at >= cut) add(a.actual, size, n);
      else {
        if (at >= cut - DAYS * DAY) add(a.long, size, n);
        if (at >= cut - 14 * DAY) add(a.d14, size, n);
        if (at >= cut - 7 * DAY) add(a.d7, size, n);
      }
    }
  }
  const METHODS: [string, (a: Agg, sz: string) => number][] = [
    ["60 і 14 днів (зараз)", (a, sz) => ((a.long.get(sz) ?? 0) * 14 / DAYS + (a.d14.get(sz) ?? 0)) / 2],
    ["останні 14 днів", (a, sz) => a.d14.get(sz) ?? 0],
    ["останні 7 днів ×2", (a, sz) => (a.d7.get(sz) ?? 0) * 2],
  ];
  const sum = (m: Map<string, number>) => [...m.values()].reduce((x, n) => x + n, 0);
  const list = [...models].filter(([, a]) => sum(a.long) + sum(a.actual) >= 10);
  const out = ["<b>Перевірка прогнозу</b>", "<i>Прогноз 14 днів тому → скільки реально замовили за ці 14 днів, трьома способами.</i>", ""];
  const total = list.reduce((x, [, a]) => x + sum(a.actual), 0);
  for (const [label, f] of METHODS) {
    let err = 0, sizeErr = 0, pred = 0;
    for (const [, a] of list) {
      const sizes = new Set([...a.long.keys(), ...a.actual.keys()]);
      let p = 0;
      for (const sz of sizes) {
        p += f(a, sz);
        sizeErr += Math.abs(Math.round(f(a, sz)) - (a.actual.get(sz) ?? 0));
      }
      pred += p;
      err += Math.abs(p - sum(a.actual));
    }
    out.push(`<b>${label}:</b> прогноз ${Math.round(pred)}, реально ${total}. Точність по моделях ~${Math.max(0, Math.round(100 - (err / total) * 100))}%, по розмірах ~${Math.max(0, Math.round(100 - (sizeErr / total) * 100))}%.`);
  }
  // Детально по моделях для другого способу (останні 14 днів).
  out.push("", "<b>По моделях (останні 14 днів):</b>");
  const rows = list
    .map(([model, a]) => ({ model, pred: sum(a.d14), actual: sum(a.actual) }))
    .sort((x, y) => y.actual + y.pred - (x.actual + x.pred))
    .slice(0, 12);
  for (const r of rows) out.push(`${esc(r.model)}: прогноз ${r.pred}, реально ${r.actual}`);
  return out.join("\n");
}
