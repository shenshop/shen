// Дзвінок клієнту з Telegram: бот не може дати посилання tel: напряму, тож відкриваємо цю сторінку, а вона — дзвінок.
export async function GET(_req: Request, { params }: { params: Promise<{ phone: string }> }) {
  const digits = (await params).phone.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 13) return new Response("Невірний номер", { status: 400 });
  const link = `tel:+${digits}`;
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Подзвонити</title><meta name="robots" content="noindex">
<body style="font-family:system-ui;text-align:center;padding:40px 16px">
<p><a href="${link}" style="display:inline-block;background:#2e7d32;color:#fff;padding:14px 24px;border-radius:10px;text-decoration:none;font-size:18px">📞 Подзвонити +${digits}</a></p>
<script>location.href=${JSON.stringify(link)}</script></body>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
