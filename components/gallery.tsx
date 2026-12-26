"use client";

import Image from "next/image";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// byColor: фото кожного кольору. Галерея показує лише фото вибраного кольору
// (?color=… в адресі або вибір на сторінці), інакше всі фото товару.
export function Gallery({
  images,
  name,
  byColor = {},
  defaultColor = "",
}: {
  images: string[];
  name: string;
  byColor?: Record<string, string[]>;
  defaultColor?: string;
}) {
  const [color, setColor] = useState(defaultColor);
  const [index, setIndex] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const shown = byColor[color]?.length ? byColor[color] : images;

  const go = (i: number) => {
    setIndex(i);
    const el = track.current;
    if (el) el.scrollTo({ left: el.clientWidth * i, behavior: "smooth" });
  };

  // Колір з адреси ставимо до першого кадру, щоб не було видно фото іншого кольору.
  useLayoutEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("color");
    if (wanted && byColor[wanted]?.length) setColor(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images]);

  // Інший колір: нові фото, з першого, без прогортання.
  useLayoutEffect(() => {
    setIndex(0);
    track.current?.scrollTo({ left: 0, behavior: "instant" });
  }, [color]);

  useEffect(() => {
    const pick = (e: Event) => setColor((e as CustomEvent<string>).detail ?? "");
    window.addEventListener("shen:color", pick);
    return () => window.removeEventListener("shen:color", pick);
  }, []);

  return (
    <div className="gallery">
      <div
        className="gallery-track"
        ref={track}
        onScroll={(e) => {
          const el = e.currentTarget;
          const i = Math.round(el.scrollLeft / el.clientWidth);
          if (i !== index) setIndex(i);
        }}
      >
        {shown.map((src, i) => (
          <div className="gallery-slide" key={src}>
            <Image
              src={src}
              alt={`${name}, фото ${i + 1}`}
              fill
              priority={i === 0}
              sizes="(max-width: 900px) 100vw, 55vw"
              unoptimized={src.endsWith(".svg")}
            />
          </div>
        ))}
      </div>
      {shown.length > 1 && (
        <div className="gallery-thumbs">
          {shown.map((src, i) => (
            <button key={src} className={i === index ? "thumb thumb-active" : "thumb"} onClick={() => go(i)} aria-label={`Фото ${i + 1}`}>
              <Image src={src} alt="" width={72} height={90} unoptimized={src.endsWith(".svg")} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
