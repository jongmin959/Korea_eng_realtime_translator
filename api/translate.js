const ALLOWED_MODES = new Set(["auto", "ko-en-ja", "ko-en", "en-ko", "multi", "ko-ja"]);

export function detectScriptLang(text) {
  const hangul = (text.match(/[\uac00-\ud7a3\u3131-\u318e]/g) || []).length;
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (hangul > 0 && (hangul >= latin * 0.25 || latin === 0)) return "ko";
  if (kana > 0 || (cjk > 0 && hangul === 0 && latin === 0)) return "ja";
  if (latin > 0) return "en";
  return "auto";
}

export async function translateGtx(text, sl, tl) {
  const params = new URLSearchParams({
    client: "gtx",
    sl,
    tl,
    dt: "t",
    q: text,
  });
  const res = await fetch(`https://translate.googleapis.com/translate_a/single?${params.toString()}`, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!res.ok) throw new Error(`gtx_${res.status}`);
  const data = await res.json();
  const translated = Array.isArray(data[0])
    ? data[0].map((part) => (part && part[0] ? part[0] : "")).join("").trim()
    : "";
  const detected = typeof data[2] === "string" ? data[2] : sl;
  return { text: translated, detected };
}

export async function translateMyMemory(text, sl, tl) {
  const src = ["ko", "en", "es", "ja"].includes(sl) ? sl : "ko";
  const params = new URLSearchParams({ q: text, langpair: `${src}|${tl}` });
  const res = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`);
  if (!res.ok) throw new Error(`mm_${res.status}`);
  const data = await res.json();
  const translated = ((data && data.responseData && data.responseData.translatedText) || "").trim();
  return { text: translated, detected: src };
}

export async function translateToTargets(text, srcHint, targets) {
  const src = srcHint || "auto";
  const results = [];
  let detectedFinal = src;

  for (const tl of targets) {
    let trText = "";
    let det = src;
    try {
      const out = await translateGtx(text, src, tl);
      trText = out.text;
      if (out.detected && out.detected !== "auto") det = out.detected;
    } catch {
      const out = await translateMyMemory(text, src === "auto" ? "ko" : src, tl);
      trText = out.text;
      if (out.detected) det = out.detected;
    }
    if (det && det !== "auto") detectedFinal = det;
    if (detectedFinal === tl) continue;
    if (trText && !results.some((x) => x.lang === tl)) {
      results.push({ lang: tl, text: trText });
    }
  }

  return { detectedFinal, results };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body || {};

  const rawText = typeof body.text === "string" ? body.text.trim() : "";
  const mode = ALLOWED_MODES.has(body.mode) ? body.mode : "auto";

  if (!rawText) {
    return res.status(400).json({ ok: false, error: "empty_text" });
  }
  const text = rawText.slice(0, 2000);
  const scriptLang = detectScriptLang(text);

  let src = "auto";
  let targets = ["en"];

  if (mode === "ko-en") {
    src = "ko";
    targets = ["en"];
  } else if (mode === "en-ko") {
    src = "en";
    targets = ["ko"];
  } else if (mode === "ko-ja") {
    if (scriptLang === "ja") {
      src = "ja";
      targets = ["ko"];
    } else {
      src = "ko";
      targets = ["ja"];
    }
  } else if (mode === "ko-en-ja") {
    src = ["ko", "en", "ja"].includes(scriptLang) ? scriptLang : "auto";
    if (src === "ko") targets = ["en", "ja"];
    else if (src === "ja") targets = ["ko", "en"];
    else if (src === "en") targets = ["ko", "ja"];
    else targets = ["ko", "en", "ja"];
  } else if (mode === "multi") {
    src = ["ko", "en", "ja"].includes(scriptLang) ? scriptLang : "auto";
    if (src === "ko") targets = ["en", "es"];
    else if (src === "ja") targets = ["ko", "en"];
    else targets = ["ko", "es"];
  } else {
    if (scriptLang === "ko") {
      src = "ko";
      targets = ["en"];
    } else if (scriptLang === "ja") {
      src = "ja";
      targets = ["ko"];
    } else if (scriptLang === "en") {
      src = "en";
      targets = ["ko"];
    } else {
      src = "auto";
      targets = ["en"];
    }
  }

  try {
    const results = [];
    let detectedFinal = src;

    for (let tl of targets) {
      let trText = "";
      let det = src;
      try {
        const out = await translateGtx(text, src, tl);
        trText = out.text;
        if (out.detected && out.detected !== "auto") det = out.detected;
      } catch {
        const out = await translateMyMemory(text, src === "auto" ? "ko" : src, tl);
        trText = out.text;
        if (out.detected) det = out.detected;
      }
      detectedFinal = det || detectedFinal;

      if (mode === "auto" && detectedFinal === tl) {
        const altTl = tl === "ko" ? "en" : "ko";
        try {
          const out = await translateGtx(text, detectedFinal, altTl);
          if (out.text) {
            trText = out.text;
            tl = altTl;
          }
        } catch {
          // keep original translation
        }
      }

      if (mode === "multi" && detectedFinal === "es" && tl === "es") {
        if (!results.some((x) => x.lang === "en")) {
          try {
            const out = await translateGtx(text, "es", "en");
            if (out.text) {
              trText = out.text;
              tl = "en";
            }
          } catch {
            continue;
          }
        } else {
          continue;
        }
      }

      if (mode === "ko-en-ja" && detectedFinal === tl) {
        continue;
      }

      if (trText && !results.some((x) => x.lang === tl)) {
        results.push({ lang: tl, text: trText });
      }
    }

    if (!detectedFinal || detectedFinal === "auto") {
      detectedFinal = ["ko", "en", "es", "ja"].includes(scriptLang) ? scriptLang : "ko";
    }

    return res.status(200).json({
      ok: true,
      original: text,
      source_lang: detectedFinal,
      mode,
      translations: results,
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: "번역 서버 응답이 잠시 지연되고 있어요. 다시 시도해 주세요.",
    });
  }
}
