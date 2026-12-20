"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { useScrollLock } from "@/lib/scroll-lock";
import { useCart } from "./cart";
import { BagIcon, CloseIcon, MenuIcon, SearchIcon } from "./icons";
import type { Category } from "@/lib/types";

export function Header({ categories, shopName, contacts }: { categories: Category[]; shopName: string; contacts: React.ReactNode }) {
  const { count, setOpen } = useCart();
  const [menu, setMenu] = useState(false);
  useScrollLock(menu);
  const roots = categories.filter((c) => c.parentId == null);
  const path = usePathname();
  // Рядок розділів під шапкою (телефон): не на каталозі (там свої кнопки), не на товарі (клієнт з реклами одразу бачить фото) і не на оформленні.
  const showQuick = !/^\/(catalog|product|checkout|dyakuiemo)/.test(path);
  const quick = [
    ...roots.map((r) => ({ href: `/catalog/${r.slug}`, label: r.name.replace(/\s+взуття$/i, "") })),
    ...roots.flatMap((r) =>
      categories
        .filter((c) => c.parentId === r.id)
        .map((c) => ({ href: `/catalog/${c.slug}`, label: `${genderWord(r.name)} ${c.name.charAt(0).toLowerCase()}${c.name.slice(1)}`.trim() })),
    ),
  ];

  return (
    <>
      <header className="header">
        <div className="container header-inner">
          <button className="icon-btn only-mobile" onClick={() => setMenu(true)} aria-label="Меню">
            <MenuIcon />
          </button>
          <Link href="/" className="logo" aria-label="На головну">
            {shopName}
          </Link>
          <nav className="nav only-desktop">
            {roots.map((c) => (
              <Link key={c.id} href={`/catalog/${c.slug}`}>
                {c.name}
              </Link>
            ))}
            <Link href="/catalog">Весь каталог</Link>
            <Link href="/#vidguky">Відгуки</Link>
          </nav>
          <Link href="/poshuk" className="icon-btn" aria-label="Пошук">
            <SearchIcon />
          </Link>
          <button className="icon-btn cart-btn" onClick={() => setOpen(true)} aria-label={`Корзина, товарів: ${count}`}>
            <BagIcon />
            {count > 0 && <span className="badge">{count}</span>}
          </button>
        </div>

        {menu && (
          <div className="sheet-backdrop" onClick={() => setMenu(false)}>
            <aside className="sheet sheet-left" onClick={(e) => e.stopPropagation()}>
              <div className="sheet-head">
                <span className="logo">{shopName}</span>
                <button className="icon-btn" onClick={() => setMenu(false)} aria-label="Закрити">
                  <CloseIcon />
                </button>
              </div>
              <nav className="mobile-nav" onClick={() => setMenu(false)}>
                <Link href="/catalog">Весь каталог</Link>
                {roots.map((root) => (
                  <div key={root.id}>
                    <Link href={`/catalog/${root.slug}`} className="mobile-nav-root">
                      {root.name}
                    </Link>
                    {categories
                      .filter((c) => c.parentId === root.id)
                      .map((c) => (
                        <Link key={c.id} href={`/catalog/${c.slug}`} className="mobile-nav-sub">
                          {c.name}
                        </Link>
                      ))}
                  </div>
                ))}
                <Link href="/#vidguky">Відгуки</Link>
                <Link href="/#kontakty">Звʼязок</Link>
              </nav>
              {contacts}
            </aside>
          </div>
        )}
      </header>
      {showQuick && quick.length > 0 && (
        <nav className="quick-nav only-mobile" aria-label="Розділи">
          {quick.map((q) => (
            <Link key={q.href} href={q.href} className="chip">
              {q.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}

/** «Жіноче взуття» → «Жіночі», «Чоловіче взуття» → «Чоловічі» (для «Жіночі черевики»). */
function genderWord(rootName: string) {
  if (/жіно/i.test(rootName)) return "Жіночі";
  if (/чолов/i.test(rootName)) return "Чоловічі";
  return "";
}
