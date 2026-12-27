import { SITE_URL } from "@/lib/seo";
import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import "./globals.css";
import { CartProvider } from "@/components/cart";
import { Header } from "@/components/header";
import { CartDrawer } from "@/components/cart-drawer";
import { Analytics, PixelScript } from "@/components/analytics";
import { getCatalog } from "@/lib/catalog";
import { Contacts, contactLinks } from "@/components/contacts";
import { ChatButton } from "@/components/chat-button";
import { settings } from "@/data/settings";

const font = Manrope({ subsets: ["latin", "cyrillic"], display: "swap", variable: "--font" });
// Заголовки й логотип: елегантний шрифт із засічками (стиль «Шкіряна майстерня»).
const display = Cormorant_Garamond({ subsets: ["latin", "cyrillic"], weight: ["600", "700"], display: "swap", variable: "--font-display" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "SHEN-SHOP — взуття з натуральної шкіри", template: "%s — SHEN-SHOP" },
  description: "Жіноче та чоловіче взуття з натуральної шкіри. Доставка Новою Поштою та Укрпоштою, оплата при отриманні, обмін 14 днів.",
  openGraph: { type: "website", locale: "uk_UA", siteName: settings.shopName, images: [{ url: "/og.jpg", width: 1200, height: 630, alt: "SHEN-SHOP — взуття з натуральної шкіри" }] },
};

export const viewport: Viewport = { themeColor: "#f4ede3", width: "device-width", initialScale: 1, maximumScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { categories } = await getCatalog();
  return (
    <html lang="uk" data-scroll-behavior="smooth" className={`${font.variable} ${display.variable}`}>
      <body>
        <PixelScript />
        <CartProvider>
          <Header categories={categories} shopName={settings.shopName} contacts={<Contacts />} />
          <main>{children}</main>
          <footer className="footer" id="kontakty">
            <div className="container footer-inner">
              <div>
                <p className="logo">{settings.shopName}</p>
                <p className="muted">Взуття з натуральної шкіри</p>
              </div>
              <Contacts />
            </div>
            <div className="container muted small">© {new Date().getFullYear()} {settings.shopName}</div>
          </footer>
          <CartDrawer />
          <ChatButton links={contactLinks().filter((l) => ["Viber", "Telegram", "WhatsApp"].includes(l.label))} />
        </CartProvider>
        <Analytics />
      </body>
    </html>
  );
}
