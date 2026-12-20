"use client";

import Image from "next/image";
import Link from "next/link";
import { useRef, useState } from "react";
import type { Product } from "@/lib/types";
import { formatPrice } from "@/lib/format";
import { colorImage, colorImages, defaultColor } from "@/lib/variants";
import { CardBuy } from "./card-buy";

// fixedColor: окрема картка одного кольору (модель з кількома кольорами в каталозі).
export function ProductCard({ product, priority = false, fixedColor }: { product: Product; priority?: boolean; fixedColor?: string }) {
  const [color, setColor] = useState(() => fixedColor ?? defaultColor(product));
  const first = colorImage(product, color) ?? product.images[0];
  // Фото для гортання прямо в картці. Картка одного кольору гортає лише фото цього кольору,
  // інакше спершу фото обраного кольору, далі решта (до 8).
  const own = fixedColor ? colorImages(product, fixedColor) : [];
  const photos = (own.length ? own : [first, ...product.images.filter((u) => u !== first)]).slice(0, 8);
  const href = fixedColor ? `/product/${product.slug}?color=${encodeURIComponent(fixedColor)}` : `/product/${product.slug}`;
  const [index, setIndex] = useState(0);
  const image = photos[index] ?? first;
  const touchX = useRef<number | null>(null);
  const swiped = useRef(false);
  const go = (step: number) => setIndex((i) => (i + step + photos.length) % photos.length);
  const pickColor = (c: string) => {
    setColor(c);
    setIndex(0);
  };
  const arrow = (step: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    go(step);
  };
  const discount = product.oldPrice ? Math.round((1 - product.price / product.oldPrice) * 100) : 0;
  return (
    <div className="card">
      <Link
        href={href}
        className="card-link"
        onClickCapture={(e) => {
          // Після свайпу по фото не відкриваємо картку.
          if (swiped.current) {
            e.preventDefault();
            swiped.current = false;
          }
        }}
      >
        <div
          className="card-image"
          onTouchStart={(e) => {
            touchX.current = e.touches[0].clientX;
            swiped.current = false;
          }}
          onTouchEnd={(e) => {
            if (touchX.current == null || photos.length < 2) return;
            const dx = e.changedTouches[0].clientX - touchX.current;
            touchX.current = null;
            if (Math.abs(dx) > 35) {
              swiped.current = true;
              go(dx < 0 ? 1 : -1);
            }
          }}
        >
          <Image
            src={image}
            alt={product.name}
            fill
            sizes="(max-width: 700px) 50vw, (max-width: 1100px) 33vw, 25vw"
            priority={priority}
            unoptimized={image.endsWith(".svg")}
          />
          {discount > 0 && <span className="tag">−{discount}%</span>}
          {photos.length > 1 && (
            <>
              <button type="button" className="card-arrow card-arrow-prev" aria-label="Попереднє фото" onClick={arrow(-1)}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              <button type="button" className="card-arrow card-arrow-next" aria-label="Наступне фото" onClick={arrow(1)}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              <span className="card-dots" aria-hidden="true">
                {photos.map((u, i) => (
                  <span key={u} className={i === index ? "on" : undefined} />
                ))}
              </span>
            </>
          )}
        </div>
        <div className="card-body">
          <p className="card-name">{product.name}</p>
          {/* Рядок кольору є в кожній картці (порожній, якщо кольору нема), щоб картки були однакові й «Купити» стояли в лінію. */}
          <p className="card-color">{fixedColor ? `Колір: ${fixedColor.toLowerCase()}` : "\u00a0"}</p>
          <p className="card-price">
            <strong>{formatPrice(product.price)}</strong>
            {product.oldPrice && <s>{formatPrice(product.oldPrice)}</s>}
          </p>
        </div>
      </Link>
      <CardBuy product={product} color={color} onColor={pickColor} hideColors={Boolean(fixedColor)} />
    </div>
  );
}
