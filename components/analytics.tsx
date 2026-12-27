"use client";

import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { settings } from "@/data/settings";

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
  }
}

const PIXEL_ID = process.env.NEXT_PUBLIC_FB_PIXEL_ID || settings.facebookPixelId;
const UTM_KEY = "shen-utm";
const UTM_FIELDS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

export function track(event: string, data?: Record<string, unknown>, eventId?: string) {
  window.fbq?.("track", event, data, eventId ? { eventID: eventId } : undefined);
}

export function getUtm(): Record<string, string> | undefined {
  try {
    const saved = localStorage.getItem(UTM_KEY);
    return saved ? JSON.parse(saved) : undefined;
  } catch {
    return undefined;
  }
}

function Tracker() {
  const pathname = usePathname();
  const params = useSearchParams();

  // Запамʼятовуємо UTM-мітки з реклами, щоб вони потрапили в замовлення в KeyCRM.
  useEffect(() => {
    const utm: Record<string, string> = {};
    for (const key of UTM_FIELDS) {
      const value = params.get(key);
      if (value) utm[key] = value.slice(0, 200);
    }
    if (Object.keys(utm).length) {
      try {
        localStorage.setItem(UTM_KEY, JSON.stringify(utm));
      } catch {}
    }
  }, [params]);

  useEffect(() => {
    window.fbq?.("track", "PageView");
  }, [pathname]);

  return null;
}

/** Код пікселя: вставляється в <head> до гідрації, тож події з useEffect (PageView, ViewContent) не губляться. */
export function PixelScript() {
  if (!PIXEL_ID) return null;
  return (
    <Script id="fb-pixel" strategy="beforeInteractive">
      {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${PIXEL_ID}');`}
    </Script>
  );
}

const CLARITY_ID = process.env.NEXT_PUBLIC_CLARITY_ID || settings.clarityId;

/** Microsoft Clarity: час на сайті, шлях по сторінках, прокрутка, записи візитів. Вантажиться після показу сторінки, швидкість не страждає. */
function ClarityScript() {
  if (!CLARITY_ID) return null;
  return (
    <Script id="ms-clarity" strategy="afterInteractive">
      {`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${CLARITY_ID}");`}
    </Script>
  );
}

export function Analytics() {
  return (
    <Suspense fallback={null}>
      <Tracker />
      <ClarityScript />
    </Suspense>
  );
}
