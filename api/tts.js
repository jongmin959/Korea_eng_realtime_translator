const ALLOWED_LANGS = new Set(["ko", "en", "ja", "es", "de"]);

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  const rawLang = typeof req.query.lang === "string" ? req.query.lang.trim().toLowerCase() : "en";
  const lang = ALLOWED_LANGS.has(rawLang) ? rawLang : "en";
  const rawText = typeof req.query.text === "string" ? req.query.text.trim() : "";

  if (!rawText) {
    return res.status(400).json({ ok: false, error: "empty_text" });
  }

  const text = rawText.slice(0, 190);
  const params = new URLSearchParams({
    ie: "UTF-8",
    client: "tw-ob",
    tl: lang,
    q: text,
  });

  try {
    const upstream = await fetch(`https://translate.googleapis.com/translate_tts?${params.toString()}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://translate.google.com/",
      },
    });
    if (!upstream.ok) {
      return res.status(502).json({ ok: false, error: `tts_upstream_${upstream.status}` });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).json({ ok: false, error: "tts_failed" });
  }
}
