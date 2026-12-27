// SMS клієнту з Telegram: бот не може дати посилання sms: напряму, тож відкриваємо цю сторінку,
// а вона — «Повідомлення» з номером і готовим текстом (?t=). Надсилає Дрон сам, зі свого номера.
export async function GET(req: Request, { params }: { params: Promise<{ phone: string }> }) {
  const digits = (await params).phone.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 13) return new Response("Невірний номер", { status: 400 });
  const text = (new URL(req.url).searchParams.get("t") ?? "").slice(0, 300);
  const body = encodeURIComponent(text);
  // iPhone чекає «&body=», Android — «?body=».
  const ios = /iPhone|iPad|iPod/i.test(req.headers.get("user-agent") ?? "");
  const link = `sms:+${digits}${text ? `${ios ? "&" : "?"}body=${body}` : ""}`;
  const safe = text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SMS</title><meta name="robots" content="noindex">
<body style="font-family:system-ui;text-align:center;padding:40px 16px">
<p><a href="${link}" style="display:inline-block;background:#1976d2;color:#fff;padding:14px 24px;border-radius:10px;text-decoration:none;font-size:18px">✉️ Написати SMS +${digits}</a></p>
<p style="color:#555;max-width:360px;margin:16px auto">${safe}</p>
<script>location.href=${JSON.stringify(link)}</script></body>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
