import type { Category, Product } from "./types";

// Пошук по назві, артикулу, кольору й категорії товару.
// Кожне слово запиту має знайтися як початок слова, закінчення не важливі:
// «черевики» знайде «черевик», «кросівки» — «кросівок».
const norm = (s: string) =>
  s.toLowerCase().replace(/[’ʼ‘`´]/g, "'").replace(/ё/g, "е").replace(/ы/g, "и").replace(/э/g, "е").replace(/ъ/g, "");
const split = (s: string) => norm(s).split(/[^a-zа-яіїєґ0-9']+/).filter(Boolean);
const stem = (w: string) => (/^\d+$/.test(w) ? w : w.length >= 6 ? w.slice(0, -2) : w.length >= 4 ? w.slice(0, -1) : w);
const hasAll = (hay: string[], words: string[]) => words.every((w) => hay.some((h) => h.startsWith(w)));

export function searchProducts(products: Product[], categories: Category[], q: string): Product[] {
  const words = split(q).map(stem);
  if (!words.length) return [];
  const byId = new Map(categories.map((c) => [c.id, c]));
  const catNames = (id: number | null) => {
    const names: string[] = [];
    for (let c = id != null ? byId.get(id) : undefined; c; c = c.parentId != null ? byId.get(c.parentId) : undefined) names.push(c.name);
    return names.join(" ");
  };
  // Спершу збіг у назві чи категорії, далі за артикулом чи кольором
  const main: Product[] = [], extra: Product[] = [];
  for (const p of products) {
    const head = split(`${p.name} ${catNames(p.categoryId)}`);
    if (hasAll(head, words)) main.push(p);
    else if (hasAll([...head, ...split(p.variants.map((v) => `${v.sku} ${v.color ?? ""}`).join(" "))], words)) extra.push(p);
  }
  return [...main, ...extra];
}
