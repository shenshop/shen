import "server-only";

const URL = "https://api.novaposhta.ua/v2.0/json/";

async function call<T>(modelName: string, calledMethod: string, methodProperties: Record<string, unknown>): Promise<T[]> {
  const res = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey: process.env.NOVAPOSHTA_API_KEY ?? "", modelName, calledMethod, methodProperties }),
    next: { revalidate: 60 * 60 * 24 },
  });
  if (!res.ok) throw new Error(`Nova Poshta ${calledMethod} → ${res.status}`);
  const json = (await res.json()) as { success: boolean; data: T[]; errors: string[] };
  if (!json.success) throw new Error(`Nova Poshta ${calledMethod}: ${json.errors.join(", ")}`);
  return json.data;
}

export type NpCity = { ref: string; name: string; area: string };
export type NpWarehouse = { ref: string; name: string; number: string; postomat: boolean };

// Нова Пошта пише апостроф звичайним «'»: «Тур'я Поляна». З телефона приходить «’» або «ʼ» — тоді місто не знаходиться.
const apostrophe = (s: string) => s.replace(/[’ʼ‘`´]/g, "'");

export async function searchCities(query: string): Promise<NpCity[]> {
  query = apostrophe(query);
  const data = await call<{ Ref: string; Description: string; AreaDescription: string; SettlementTypeDescription: string }>(
    "Address",
    "getCities",
    { FindByString: query, Limit: "20", Page: "1" },
  );
  return data.map((c) => ({ ref: c.Ref, name: c.Description, area: c.AreaDescription }));
}

export async function searchWarehouses(cityRef: string, query: string): Promise<NpWarehouse[]> {
  const data = await call<{ Ref: string; Description: string; Number: string; CategoryOfWarehouse: string }>(
    "Address",
    "getWarehouses",
    { CityRef: cityRef, FindByString: query, Limit: "50", Page: "1" },
  );
  return data.map((w) => ({ ref: w.Ref, name: w.Description, number: w.Number, postomat: w.CategoryOfWarehouse === "Postomat" }));
}

/** Відділення за номером. Пошук за текстом не бачить «Пункт приймання-видачі» без «№1» у назві, тому, якщо треба, беремо весь список міста. */
export async function findWarehouse(cityRef: string, number: string): Promise<NpWarehouse | undefined> {
  const quick = (await searchWarehouses(cityRef, number)).find((w) => w.number === number);
  if (quick) return quick;
  const data = await call<{ Ref: string; Description: string; Number: string; CategoryOfWarehouse: string }>(
    "Address",
    "getWarehouses",
    { CityRef: cityRef, Limit: "500", Page: "1" },
  );
  const w = data.find((x) => x.Number === number);
  return w && { ref: w.Ref, name: w.Description, number: w.Number, postomat: w.CategoryOfWarehouse === "Postomat" };
}

const base = (name: string) => apostrophe(name).replace(/\s*\(.*$/, "").trim().toLowerCase();

/**
 * Місто + номер відділення → конкретне відділення. Сіл з однаковою назвою багато («Городище» — 16 штук),
 * тож звужуємо за областю і вулицею, якщо клієнт їх написав; якщо однаково лишається кілька — питаємо, а не вгадуємо.
 */
export async function findPoint(
  city: string,
  number: string,
  hints: { region?: string; street?: string; exact?: boolean } = {},
): Promise<{ city?: NpCity; warehouse?: NpWarehouse; error?: string }> {
  const list = await searchCities(city);
  const same = list.filter((c) => base(c.name) === base(city));
  // exact — місто вгадуємо зі слів повідомлення: прізвище не має «схоже» збігтися з якимось селом.
  let pool = same.length ? same : hints.exact ? [] : list.slice(0, 1);
  if (!pool.length) return { error: `Нова Пошта не знайшла місто «${city}».` };
  const region = (hints.region ?? "").trim().toLowerCase().slice(0, 5);
  if (region) {
    const r = pool.filter((c) => c.area.toLowerCase().startsWith(region) || c.name.toLowerCase().includes(region));
    if (r.length) pool = r;
  }
  let found: { city: NpCity; warehouse: NpWarehouse }[] = [];
  for (const c of pool.slice(0, 8)) {
    const w = await findWarehouse(c.ref, number);
    if (w) found.push({ city: c, warehouse: w });
  }
  const street = apostrophe(hints.street ?? "").trim().toLowerCase().slice(0, 5);
  if (street && found.length > 1) {
    const s = found.filter((f) => apostrophe(f.warehouse.name).toLowerCase().includes(street));
    if (s.length) found = s;
  }
  if (!found.length) return { error: `У місті ${pool[0].name} немає відділення чи поштомата №${number}.` };
  if (found.length > 1) {
    return {
      error: `Знайшов кілька населених пунктів «${city}» з відділенням №${number}: ${found
        .map((f) => `${f.city.name}, ${f.city.area} обл. (${f.warehouse.name.replace(/^.*?:\s*/, "")})`)
        .join("; ")}. Допишіть область або вулицю відділення.`,
    };
  }
  return found[0];
}
