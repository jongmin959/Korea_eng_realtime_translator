const ALLOWED_LANGS = new Set(["ko", "en", "ja", "es", "de"]);
const DEFAULT_TARGET_LANGS = ["ko", "en", "ja"];

export function detectScriptLang(text) {
  const hangul = (text.match(/[\uac00-\ud7a3\u3131-\u318e]/g) || []).length;
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const hasSpanishChars = /[áéíóúüñ¿¡]/i.test(text);
  const hasGermanChars = /[äöüß]/i.test(text);
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (hangul > 0 && (hangul >= latin * 0.25 || latin === 0)) return "ko";
  if (kana > 0 || (cjk > 0 && hangul === 0 && latin === 0)) return "ja";
  if (hasGermanChars && !hasSpanishChars) return "de";
  if (hasSpanishChars && !hasGermanChars) return "es";
  if (latin > 0) return "auto";
  return "auto";
}

export function sanitizeTargetLangs(raw) {
  if (!Array.isArray(raw)) return DEFAULT_TARGET_LANGS.slice();
  const out = [];
  for (const item of raw) {
    const code = String(item || "").trim().toLowerCase().slice(0, 2);
    if (ALLOWED_LANGS.has(code) && !out.includes(code)) {
      out.push(code);
    }
    if (out.length >= 4) break;
  }
  return out.length ? out : DEFAULT_TARGET_LANGS.slice();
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
  const detected = typeof data[2] === "string" ? data[2].slice(0, 2).toLowerCase() : sl;
  return { text: translated, detected };
}

export async function translateMyMemory(text, sl, tl) {
  const src = ALLOWED_LANGS.has(sl) ? sl : "ko";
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
      try {
        const out = await translateMyMemory(text, src === "auto" ? "ko" : src, tl);
        trText = out.text;
        if (out.detected) det = out.detected;
      } catch {
        continue;
      }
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
  if (!rawText) {
    return res.status(400).json({ ok: false, error: "empty_text" });
  }
  const text = rawText.slice(0, 2000);
  const scriptLang = detectScriptLang(text);

  let selectedLangs;
  if (Array.isArray(body.targets) && body.targets.length > 0) {
    selectedLangs = sanitizeTargetLangs(body.targets);
  } else {
    const mode = String(body.mode || "custom");
    if (mode === "ko-en" || mode === "en-ko" || mode === "auto") selectedLangs = ["ko", "en"];
    else if (mode === "ko-ja") selectedLangs = ["ko", "ja"];
    else if (mode === "multi") selectedLangs = ["ko", "en", "es"];
    else selectedLangs = DEFAULT_TARGET_LANGS.slice();
  }

  const srcHint = scriptLang !== "auto" ? scriptLang : "auto";

  try {
    const { detectedFinal: detRaw, results } = await translateToTargets(text, srcHint, selectedLangs);
    let detectedFinal = detRaw;
    if (!detectedFinal || detectedFinal === "auto") {
      detectedFinal = ALLOWED_LANGS.has(scriptLang) ? scriptLang : "ko";
    }

    // Ensure at least one translation if user only picked the same language as input
    if (results.length === 0) {
      const fallback = selectedLangs.find((l) => l !== detectedFinal) || (detectedFinal === "en" ? "ko" : "en");
      try {
        const out = await translateGtx(text, detectedFinal, fallback);
        if (out.text) results.push({ lang: fallback, text: out.text });
      } catch {}
    }

    return res.status(200).json({
      ok: true,
      original: text,
      source_lang: detectedFinal,
      targets: selectedLangs,
      translations: results,
    });
  } catch {
    return res.status(502).json({
      ok: false,
      error: "번역 서버 응답이 잠시 지연되고 있어요. 다시 시도해 주세요.",
    });
  }
}
