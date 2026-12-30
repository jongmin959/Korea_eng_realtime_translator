const ALLOWED_LANGS = new Set(["ko", "en", "ja", "zh", "es", "de", "vi", "th", "pt", "id", "sv", "it"]);
const DEFAULT_TARGET_LANGS = ["ko", "en", "ja"];

function toGoogleLang(code) {
  return code === "zh" ? "zh-CN" : code;
}

function fromGoogleLang(code) {
  const c = String(code || "").trim().toLowerCase();
  if (c.startsWith("zh")) return "zh";
  return c.slice(0, 2);
}

export function detectScriptLang(text) {
  const hangul = (text.match(/[\uac00-\ud7a3\u3131-\u318e]/g) || []).length;
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  const thai = (text.match(/[\u0e00-\u0e7f]/g) || []).length;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const hasViChars = /[ăâđêôơưĂÂĐÊÔƠƯảãạắằẳẵặấầẩẫậẻẽẹếềểễệỉĩịỏõọốồổỗộớờởỡợủũụứừửữựỳỷỹỵ]/i.test(text);
  const hasViExclusive = /[ăđơưạảấầẩẫậắằẳẵặẻẽẹếềểễệỉĩịọốồổỗộớờởỡợụứừửữựỳỷỹỵ]/i.test(text);
  const hasPtChars = /[ãõ]/i.test(text);
  const hasSvChars = /[åÅ]/.test(text);
  const svWords = text.match(/\b(och|jag|inte|är|det|som|hej|tack|vad|hur|kan|du|en|ett|för|med|till|från|var|där|här|bra|nej|mycket|också|bara|ska|vill|skulle|kunde)\b/gi) || [];
  const hasItChars = /[àèìòùÀÈÌÒÙ]/.test(text);
  const itWords = text.match(/\b(ciao|grazie|buongiorno|buonasera|buonanotte|arrivederci|prego|scusa|scusi|stai|sono|che|non|il|gli|della|dello|degli|questo|questa|dove|molto|bene|anche|più|perché|puoi|vorrei|siamo|hanno|essere|fare|oggi|domani|adesso)\b/gi) || [];
  const hasEsChars = /[ñ¿¡áéíóúü]/i.test(text);
  const hasDeChars = /[äöüß]/i.test(text);
  const idWords = text.match(/\b(yang|tidak|saya|anda|dengan|kabar|selamat|terima|kasih|bagaimana|maaf|adalah|sudah|belum|bisa|siapa|kapan|untuk|dari|dan|ini|itu|apa)\b/gi) || [];
  const latin = (text.match(/[A-Za-z]/g) || []).length;

  if (hangul > 0 && (hangul >= latin * 0.25 || latin === 0)) return "ko";
  if (thai > 0) return "th";
  if (kana > 0) return "ja";
  if (cjk > 0 && hangul === 0 && kana === 0) return "zh";
  if (hasViExclusive) return "vi";
  if (hasPtChars) return "pt";
  if (hasViChars) return "vi";
  if (idWords.length >= 2 || /\b(yang|tidak)\b/i.test(text)) return "id";
  if (hasSvChars || svWords.length >= 2) return "sv";
  if (hasItChars || itWords.length >= 2) return "it";
  if (hasDeChars && !hasEsChars) return "de";
  if (hasEsChars && !hasDeChars) return "es";
  return "auto";
}

export function sanitizeTargetLangs(raw) {
  if (!Array.isArray(raw)) return DEFAULT_TARGET_LANGS.slice();
  const out = [];
  for (const item of raw) {
    const code = fromGoogleLang(item);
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
    sl: sl === "auto" ? "auto" : toGoogleLang(sl),
    tl: toGoogleLang(tl),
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
  const detected = typeof data[2] === "string" ? fromGoogleLang(data[2]) : sl;
  return { text: translated, detected };
}

export async function translateMyMemory(text, sl, tl) {
  const src = ALLOWED_LANGS.has(sl) ? toGoogleLang(sl) : "ko";
  const params = new URLSearchParams({ q: text, langpair: `${src}|${toGoogleLang(tl)}` });
  const res = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`);
  if (!res.ok) throw new Error(`mm_${res.status}`);
  const data = await res.json();
  const translated = ((data && data.responseData && data.responseData.translatedText) || "").trim();
  return { text: translated, detected: fromGoogleLang(src) };
}

export async function translateToTargets(text, srcHint, targets) {
  const src = srcHint || "auto";
  const settled = await Promise.all(
    targets.map(async (tl) => {
      try {
        const out = await translateGtx(text, src, tl);
        return { tl, text: out.text, det: out.detected };
      } catch {
        try {
          const out = await translateMyMemory(text, src === "auto" ? "ko" : src, tl);
          return { tl, text: out.text, det: out.detected };
        } catch {
          return { tl, text: "", det: src };
        }
      }
    })
  );

  let detectedFinal = src;
  for (const r of settled) {
    if (r.det && r.det !== "auto") {
      detectedFinal = fromGoogleLang(r.det);
      break;
    }
  }

  const results = [];
  for (const r of settled) {
    if (r.tl === detectedFinal) continue;
    if (r.text && !results.some((x) => x.lang === r.tl)) {
      results.push({ lang: r.tl, text: r.text });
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
