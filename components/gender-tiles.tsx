import Link from "next/link";
import Image from "next/image";
import type { Category, Product } from "@/lib/types";
import { productsInCategory } from "@/lib/catalog";

/** Великі плитки «Жіноче / Чоловіче» на головній: клієнт одним дотиком потрапляє у свій розділ. */
export function GenderTiles({ products, categories }: { products: Product[]; categories: Category[] }) {
  const tiles = categories
    .filter((c) => c.parentId == null)
    .map((c) => {
      const items = productsInCategory(products, categories, c.id);
      const cover = items.find((p) => p.hit && p.images[0]) ?? items.find((p) => p.images[0]);
      return { c, count: items.length, image: cover?.images[0] };
    })
    .filter((t) => t.count > 0);
  if (tiles.length < 2) return null;
  return (
    <div className="gender-tiles">
      {tiles.map(({ c, count, image }) => (
        <Link key={c.id} href={`/catalog/${c.slug}`} className="gender-tile">
          <span className="gender-photo">{image && <Image src={image} alt="" fill sizes="(max-width: 900px) 50vw, 400px" />}</span>
          <span className="gender-label">
            <strong>{c.name}</strong>
            <span>{models(count)} →</span>
          </span>
        </Link>
      ))}
    </div>
  );
}

function models(n: number) {
  const d = n % 10, dd = n % 100;
  const w = d === 1 && dd !== 11 ? "модель" : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? "моделі" : "моделей";
  return `${n} ${w}`;
}
