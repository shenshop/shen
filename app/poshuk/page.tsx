import type { Metadata } from "next";
import Link from "next/link";
import { getCatalog } from "@/lib/catalog";
import { searchProducts } from "@/lib/search";
import { ProductCard } from "@/components/product-card";
import { cardsOf } from "@/lib/variants";

export const metadata: Metadata = { title: "Пошук", robots: { index: false } };

type Props = { searchParams: Promise<{ q?: string }> };

export default async function SearchPage({ searchParams }: Props) {
  const q = ((await searchParams).q ?? "").trim().slice(0, 100);
  const { products, categories } = await getCatalog();
  const found = q ? cardsOf(searchProducts(products, categories, q)) : [];
  return (
    <section className="container section">
      <h1 className="page-title">{q ? `Пошук: «${q}»` : "Пошук"}</h1>
      <form action="/poshuk" role="search" className="search-form">
        <input type="search" name="q" defaultValue={q} placeholder="Кросівки, черевики, 221…" aria-label="Пошук товарів" enterKeyHint="search" autoFocus={!q} />
        <button type="submit" className="btn btn-dark">Знайти</button>
      </form>
      {q && !found.length && (
        <p className="muted">
          Нічого не знайшли. Спробуйте інше слово або перегляньте <Link href="/catalog">весь каталог</Link>.
        </p>
      )}
      {found.length > 0 && <p className="muted">Знайдено: {found.length}</p>}
      <div className="grid">
        {found.map(({ product: p, color }, i) => (
          <ProductCard key={`${p.id}-${color ?? ""}`} product={p} fixedColor={color} priority={i < 4} />
        ))}
      </div>
    </section>
  );
}
