import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { getCatalog, getProduct, productAlias } from "@/lib/catalog";
import { ProductBuy } from "@/components/product-buy";
import { Gallery } from "@/components/gallery";
import { Benefits } from "@/components/benefits";
import { ProductCard } from "@/components/product-card";
import { cardsOf, colorImage, colorsOf } from "@/lib/variants";
import { formatPrice } from "@/lib/format";
import { siteUrl } from "@/lib/seo";
import { settings } from "@/data/settings";
import { SaleTimer } from "@/components/sale-timer";

export const revalidate = 3600;

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams() {
  const { products } = await getCatalog();
  return products.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = await getProduct((await params).slug);
  if (!product) return {};
  const first = product.description.split("\n")[0].trim();
  const full = `${product.name} — ${formatPrice(product.price)}. Доставка по Україні, оплата при отриманні, обмін 14 днів. ${first}`.trim();
  const description = full.length > 300 ? full.slice(0, 300).replace(/\s+\S*$/, "") + "…" : full;
  return {
    title: `${product.name} — купити, ціна ${formatPrice(product.price)}`,
    description,
    alternates: { canonical: `/product/${product.slug}` },
    openGraph: { title: product.name, description, images: product.images.filter((i) => i.startsWith("http")).slice(0, 1) },
  };
}

export default async function ProductPage({ params }: Props) {
  const { slug } = await params;
  const product = await getProduct(slug);
  if (!product) {
    // Товар став кольором спільної картки моделі: ведемо на неї з цим кольором.
    const alias = await productAlias(slug);
    if (alias) permanentRedirect(`/product/${alias.product.slug}?color=${encodeURIComponent(alias.color)}`);
    notFound();
  }
  const { products } = await getCatalog();
  const related = products.filter((p) => p.id !== product.id && p.categoryId === product.categoryId).slice(0, 4);
  const more = related.length ? related : products.filter((p) => p.id !== product.id).slice(0, 4);

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    brand: { "@type": "Brand", name: settings.shopName },
    image: product.images,
    description: product.description,
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: "UAH",
      lowPrice: product.price,
      highPrice: Math.max(...product.variants.map((v) => v.price), product.price),
      offerCount: product.variants.length,
      url: siteUrl(`/product/${product.slug}`),
      availability: product.variants.some((v) => v.inStock) ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    },
  };

  return (
    <>
      <section className="container product">
        <Link className="back-link" href="/catalog">
          ← Повернутись до каталогу
        </Link>
        <div className="product-grid">
          <Gallery
            images={product.images}
            name={product.name}
            colorImages={Object.fromEntries(colorsOf(product).flatMap((c) => {
              const img = colorImage(product, c);
              return img ? [[c, img]] : [];
            }))}
          />
          <div className="product-info">
            <h1>{product.name}</h1>
            <p className="product-price">
              <strong>{formatPrice(product.price)}</strong>
              {product.oldPrice && <s>{formatPrice(product.oldPrice)}</s>}
            </p>
            {product.oldPrice && <SaleTimer />}
            <ProductBuy product={product} />
            <Benefits compact />
            {product.description && (
              <div className="description">
                {product.description.split("\n").map((line, i) => (line.trim() ? <p key={i}>{line}</p> : null))}
              </div>
            )}
            <figure className="insole-guide">
              <img src="/yak-miryaty-ustilku.jpg" width={1170} height={756} loading="lazy" alt="Як вибрати розмір: виміряйте довжину устілки зручного взуття до вигину, а якщо вигину немає, то цілком" />
            </figure>
            <Link className="btn btn-light back-btn" href="/catalog">
              ← Повернутись до каталогу
            </Link>
          </div>
        </div>
      </section>
      {more.length > 0 && (
        <section className="container section">
          <h2>Вам може сподобатись</h2>
          <div className="grid">
            {cardsOf(more).map(({ product: p, color }) => (
              <ProductCard key={`${p.id}-${color ?? ""}`} product={p} fixedColor={color} />
            ))}
          </div>
        </section>
      )}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
    </>
  );
}
