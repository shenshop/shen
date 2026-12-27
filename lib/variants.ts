import type { Product, Variant } from "./types";

/** Кольори моделі в порядку появи; порожньо, якщо колір один або не вказаний. */
export function colorsOf(product: Product): string[] {
  const colors = [...new Set(product.variants.map((v) => v.color).filter((c): c is string => Boolean(c)))];
  return colors.length > 1 ? colors : [];
}

/** Назва для корзини й замовлення: з кольором, якщо модель має кілька кольорів. */
export function itemName(product: Product, variant: Variant): string {
  return colorsOf(product).length && variant.color ? `${product.name}, ${variant.color}` : product.name;
}

/** Фото кольору: перше фото варіанта цього кольору. */
export function colorImage(product: Product, color: string): string | undefined {
  return product.variants.find((v) => v.color === color && v.image)?.image;
}

/** Колір, обраний спочатку: той, що на головному фото, інакше перший. */
export function defaultColor(product: Product): string {
  const colors = colorsOf(product);
  return colors.find((c) => colorImage(product, c) === product.images[0]) ?? colors[0] ?? "";
}

/**
 * Фото одного кольору. Якщо різновиди кольору мають різні фото, беремо їх.
 * Якщо фото різновиду одне, шукаємо його в галереї товару (фото йдуть групами за кольорами)
 * і беремо фото від нього до початку групи наступного кольору.
 */
export function colorImages(product: Product, color: string): string[] {
  const own = [...new Set(product.variants.filter((v) => v.color === color && v.image).map((v) => v.image!))];
  // Різні фото в різновидах кольору — їх і показуємо, групи в галереї не потрібні.
  if (own.length > 1) return own;
  const starts = colorsOf(product)
    .map((c) => product.images.indexOf(colorImage(product, c) ?? ""))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  const start = product.images.indexOf(colorImage(product, color) ?? "");
  const group = start >= 0 ? product.images.slice(start, starts.find((i) => i > start) ?? product.images.length) : [];
  // Фото, що стоїть у різновидах іншого кольору, належить тому кольору.
  const others = new Set(product.variants.filter((v) => v.color !== color && v.image).map((v) => v.image!));
  return [...new Set([...group.filter((u) => !others.has(u) || own.includes(u)), ...own])];
}

/** Картки для каталогу: модель з кількома кольорами стає окремою карткою на кожен колір. */
export function cardsOf(products: Product[]): { product: Product; color?: string }[] {
  return products.flatMap((product) => {
    const colors = colorsOf(product);
    return colors.length ? colors.map((color) => ({ product, color })) : [{ product }];
  });
}
