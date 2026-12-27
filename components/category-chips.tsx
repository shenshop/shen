import Link from "next/link";
import type { Category } from "@/lib/types";

const short = (name: string) => name.replace(/\s+взуття$/i, "");

/**
 * Два рядки: зверху перемикач розділів (Усе / Жіноче / Чоловіче),
 * під ним лише категорії вибраного розділу. Так клієнт, гортаючи жіночі категорії,
 * не потрапляє раптом у чоловічі.
 */
export function CategoryChips({ categories, active }: { categories: Category[]; active?: number }) {
  const current = categories.find((c) => c.id === active);
  const rootId = current ? (current.parentId ?? current.id) : null;
  const roots = categories.filter((c) => c.parentId == null);
  const root = roots.find((r) => r.id === rootId);
  const subs = rootId != null ? categories.filter((c) => c.parentId === rootId) : [];
  return (
    <>
      <nav className="sections" aria-label="Розділи">
        <Link href="/catalog" className={rootId == null ? "section-tab section-tab-active" : "section-tab"}>
          Усе
        </Link>
        {roots.map((r) => (
          <Link
            key={r.id}
            href={`/catalog/${r.slug}`}
            className={r.id === rootId ? "section-tab section-tab-active" : "section-tab"}
          >
            {short(r.name)}
          </Link>
        ))}
      </nav>
      {root && subs.length > 0 && (
        <div className="chips">
          <Link href={`/catalog/${root.slug}`} className={active === root.id ? "chip chip-active" : "chip"}>
            Усі
          </Link>
          {subs.map((c) => (
            <Link key={c.id} href={`/catalog/${c.slug}`} className={c.id === active ? "chip chip-active" : "chip"}>
              {c.name}
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
