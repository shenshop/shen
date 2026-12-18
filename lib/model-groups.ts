import { modelGroups } from "@/data/model-groups";
import type { Product } from "./types";
import { productSlug } from "./slug";

/**
 * Зводить окремі товари KeyCRM однієї моделі в один товар з кольорами.
 * Кожен розмір лишається своїм різновидом (свій артикул), тож замовлення потрапляє на правильний товар.
 * Фото йдуть групами: спершу всі фото першого кольору, далі другого і т. д.
 */
export function mergeModelGroups(products: Product[]): { products: Product[]; aliases: Map<number, { id: number; color: string }> } {
  const aliases = new Map<number, { id: number; color: string }>();
  const merged = new Map<number, Product>();
  const absorbed = new Set<number>();
  for (const group of modelGroups) {
    const parts = group.members
      .map((m) => ({ ...m, product: products.find((p) => p.id === m.id) }))
      .filter((m): m is typeof m & { product: Product } => Boolean(m.product));
    if (parts.length < 2) continue;
    const main = parts[0];
    const images = [...new Set(parts.flatMap((m) => m.product.images))];
    const variants = parts.flatMap((m) =>
      // Фото кольору = перше фото його товару: з нього починається його група в галереї.
      m.product.variants.map((v) => ({ ...v, color: m.color, image: m.product.images[0] })),
    );
    const price = Math.min(...parts.map((m) => m.product.price));
    const oldPrice = main.product.oldPrice;
    merged.set(main.id, {
      ...main.product,
      name: group.name,
      slug: productSlug(main.id, group.name),
      images,
      variants,
      price,
      oldPrice: oldPrice != null && oldPrice > price ? oldPrice : null,
      hit: parts.some((m) => m.product.hit),
      hitColors: parts.filter((m) => m.product.hit).map((m) => m.color),
    });
    for (const m of parts) {
      aliases.set(m.id, { id: main.id, color: m.color });
      if (m !== main) absorbed.add(m.id);
    }
  }
  return {
    products: products.filter((p) => !absorbed.has(p.id)).map((p) => merged.get(p.id) ?? p),
    aliases,
  };
}
