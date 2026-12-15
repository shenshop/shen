import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { request } from "./keycrm";
import { settings } from "@/data/settings";

// Повернення Нової Пошти: клієнт відмовився, НП створює нову ТТН повернення
// («повернення відправлення 2045…») і везе посилку назад до нас.
// Беремо замовлення KeyCRM за останні DAYS днів з ТТН НП, питаємо в НП, чи створено на них повернення,
// і де зараз ця ТТН повернення: їде, лежить у відділенні чи вже отримана.
// Шукаємо серед замовлень за DAYS днів, а показуємо поточний стан ТТН повернення.

const DAYS = 20;
// Отримані: за сьогодні, вчора і позавчора (у понеділок видно суботу й неділю).
const RECEIVED_DAYS = 2;
const TAKEN_SINCE = "2026-12-14";
const IN_BRANCH = new Set(["7", "8"]);
const RECEIVED = new Set(["9", "10", "11"]);
const GONE = new Set(["2", "3"]); // видалена / номер не знайдено

type KV = { get(k: string): Promise<string | null>; put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void> };
const kv = () => (getCloudflareContext().env as unknown as { NEXT_INC_CACHE_KV: KV }).NEXT_INC_CACHE_KV;
const seenKey = (ttn: string) => `return:seen:${ttn}`;
const takenKey = (ttn: string) => `return:taken:${ttn}`;

type KOrder = {
  id: number;
  status_id?: number;
  created_at?: string | null;
  buyer?: { full_name?: string } | null;
  shipping?: { tracking_code?: string | null } | null;
  products?: { name?: string; quantity?: number; offer?: { sku?: string } | null }[] | null;
};
type NpDoc = {
  Number: string;
  StatusCode: string;
  Status: string;
  LastCreatedOnTheBasisNumber?: string;
  LastCreatedOnTheBasisDocumentType?: string;
  LastCreatedOnTheBasisDateTime?: string;
  RecipientDateTime?: string;
  ActualDeliveryDate?: string;
  WarehouseRecipient?: string;
  DatePayedKeeping?: string;
};

export type ReturnParcel = {
  orderId: number;
  buyer: string;
  items: string;
  ttn: string; // первинна ТТН
  returnTtn: string;
  status: string;
  createdAt: string; // коли створено повернення
  arrivedAt: string; // прибула у відділення / отримана
  arrivedTs: number; // те саме числом, для сортування
  warehouse: string;
  storageFrom: string;
  isNew?: boolean; // отримана, а бот її ще не показував
  taken?: boolean; // Дрон натиснув «Забрав»: пара фізично в нього
};

const fresh = { cache: "no-store" as const };
const parseUtc = (v: string) => Date.parse(/[TZ+]/.test(v) ? v : v.replace(" ", "T") + "Z");
// НП пише час за Києвом у двох форматах: «2026-12-08 10:15:00» або «08.12.2026 10:15:00».
function npTime(v?: string) {
  if (!v) return NaN;
  const m = v.match(/^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?/);
  const iso = m ? `${m[3]}-${m[2]}-${m[1]}T${m[4] ?? "00:00"}` : v.replace(" ", "T");
  // Київ узимку UTC+2, улітку UTC+3; для «за останні 72 години» година різниці не важлива.
  return Date.parse(iso + "+02:00");
}
const dayMonth = (v?: string) => {
  const t = npTime(v);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString("uk-UA", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

const itemsOf = (o: KOrder) =>
  (o.products ?? [])
    .map((p) => {
      const sku = (p.offer?.sku || p.name || "").trim();
      return sku && (p.quantity ?? 1) > 1 ? `${sku} ×${p.quantity}` : sku;
    })
    .filter(Boolean)
    .join(", ");

async function npStatuses(ttns: string[]): Promise<NpDoc[]> {
  const phone = settings.phone.replace(/\D/g, "");
  const out: NpDoc[] = [];
  for (let i = 0; i < ttns.length; i += 100) {
    const res = await fetch("https://api.novaposhta.ua/v2.0/json/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        apiKey: process.env.NOVAPOSHTA_API_KEY ?? "",
        modelName: "TrackingDocument",
        calledMethod: "getStatusDocuments",
        methodProperties: { Documents: ttns.slice(i, i + 100).map((n) => ({ DocumentNumber: n, Phone: phone })) },
      }),
    });
    const json = (await res.json()) as { success: boolean; data: NpDoc[]; errors: string[] };
    if (!json.success) throw new Error(`Нова Пошта: ${json.errors.join(", ")}`);
    out.push(...json.data);
  }
  return out;
}

async function recentNpOrders(days = DAYS): Promise<KOrder[]> {
  const since = Date.now() - days * 86400_000;
  const out: KOrder[] = [];
  for (let page = 1; page <= 30; page++) {
    const res = await request<{ data: KOrder[]; next_page_url?: string | null }>(
      `/order?include=buyer,shipping,products.offer&sort=-id&limit=50&page=${page}`,
      fresh,
    );
    out.push(...res.data);
    const last = res.data.at(-1)?.created_at;
    if (!res.next_page_url || (last && parseUtc(last) < since)) break;
  }
  return out.filter((o) => {
    const t = o.created_at ? parseUtc(o.created_at) : NaN;
    return /^\d{14}$/.test(o.shipping?.tracking_code?.trim() ?? "") && (Number.isNaN(t) || t >= since);
  });
}

export async function returnsNow() {
  const orders = await recentNpOrders();
  const byTtn = new Map(orders.map((o) => [o.shipping!.tracking_code!.trim(), o]));
  const originals = await npStatuses([...byTtn.keys()]);
  const made = originals.filter(
    (d) => d.LastCreatedOnTheBasisNumber && !/redirect|переадрес/i.test(d.LastCreatedOnTheBasisDocumentType ?? ""),
  );
  if (!made.length) return { travelling: [], inBranch: [], received: [] };
  const rets = new Map((await npStatuses(made.map((d) => d.LastCreatedOnTheBasisNumber!))).map((d) => [d.Number, d]));
  const travelling: ReturnParcel[] = [];
  const inBranch: ReturnParcel[] = [];
  const received: ReturnParcel[] = [];
  const kyivDay = (t: number) => new Date(t).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
  const fromDay = kyivDay(Date.now() - RECEIVED_DAYS * 86400_000);
  for (const d of made) {
    const o = byTtn.get(d.Number);
    const r = rets.get(d.LastCreatedOnTheBasisNumber!);
    if (!o || !r || GONE.has(String(r.StatusCode))) continue;
    const p: ReturnParcel = {
      orderId: o.id,
      buyer: o.buyer?.full_name?.trim() || "",
      items: itemsOf(o),
      ttn: d.Number,
      returnTtn: r.Number,
      status: r.Status,
      createdAt: dayMonth(d.LastCreatedOnTheBasisDateTime),
      arrivedAt: dayMonth(r.RecipientDateTime || r.ActualDeliveryDate),
      arrivedTs: npTime(r.RecipientDateTime || r.ActualDeliveryDate) || 0,
      warehouse: r.WarehouseRecipient ?? "",
      storageFrom: r.DatePayedKeeping?.slice(0, 10) ?? "",
    };
    const code = String(r.StatusCode);
    if (RECEIVED.has(code)) {
      const t = npTime(r.RecipientDateTime || r.ActualDeliveryDate);
      // Дрон, 2026-12-14: не відмічені «Забрав» показуємо без обмеження за датою, доки не відмітить.
      p.taken = Boolean(await kv().get(takenKey(r.Number)));
      if (p.taken && (Number.isNaN(t) || kyivDay(t) < fromDay)) continue;
      // Отримані до початку відміток не показуємо: Дрон почав відмічати «Забрав» 14.12.2026.
      if (Number.isNaN(t) || kyivDay(t) < TAKEN_SINCE) continue;
      p.isNew = !(await kv().get(seenKey(r.Number)));
      received.push(p);
    } else if (IN_BRANCH.has(code)) {
      p.taken = Boolean(await kv().get(takenKey(r.Number)));
      inBranch.push(p);
    }
    else travelling.push(p);
  }
  return { travelling, inBranch, received };
}

// Отримані, які вже показали: наступного разу без позначки «нова».
export async function markReturnsSeen(list: ReturnParcel[]) {
  for (const p of list) await kv().put(seenKey(p.returnTtn), "1", { expirationTtl: 60 * 86400 });
}

// «Забрав»: пара повернення фізично в Дрона. undo — якщо натиснув помилково.
export async function markReturnTaken(ttn: string, undo = false) {
  await kv().put(takenKey(ttn), undo ? "" : "1", { expirationTtl: undo ? 60 : 90 * 86400 });
}

// Звірка: повернення, які НП вже віддала (отримано), з поточним статусом замовлення в KeyCRM.
// Якщо статус не «повернення/відмова», KeyCRM не повернув пару на склад — звідти «зайві» пари в офісі.
export async function returnsAudit(days = 40) {
  const orders = await recentNpOrders(days);
  const byTtn = new Map(orders.map((o) => [o.shipping!.tracking_code!.trim(), o]));
  const originals = await npStatuses([...byTtn.keys()]);
  const made = originals.filter(
    (d) => d.LastCreatedOnTheBasisNumber && !/redirect|переадрес/i.test(d.LastCreatedOnTheBasisDocumentType ?? ""),
  );
  const rets = made.length ? new Map((await npStatuses(made.map((d) => d.LastCreatedOnTheBasisNumber!))).map((d) => [d.Number, d])) : new Map<string, NpDoc>();
  type Named = { id: number; name: string };
  const st = await request<Named[] | { data: Named[] }>("/order/status?limit=50", fresh);
  const names = new Map((Array.isArray(st) ? st : st.data).map((s) => [s.id, s.name]));
  const byStatus = new Map<string, { orderId: number; items: string; received: string }[]>();
  for (const d of made) {
    const o = byTtn.get(d.Number);
    const r = rets.get(d.LastCreatedOnTheBasisNumber!);
    if (!o || !r || !RECEIVED.has(String(r.StatusCode))) continue;
    const status = names.get(o.status_id ?? -1) ?? `статус ${o.status_id ?? "?"}`;
    const list = byStatus.get(status) ?? [];
    list.push({ orderId: o.id, items: itemsOf(o), received: dayMonth(r.RecipientDateTime || r.ActualDeliveryDate) });
    byStatus.set(status, list);
  }
  return { days, byStatus };
}
