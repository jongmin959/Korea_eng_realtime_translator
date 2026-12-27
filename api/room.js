import { detectScriptLang, translateGtx, translateMyMemory } from "./translate.js";

const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "";

function isConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

function supabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function sanitizeRoom(raw) {
  const cleaned = String(raw || "MAIN")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  return (cleaned || "MAIN").slice(0, 24);
}

function sanitizeLang(raw) {
  const code = String(raw || "ko").trim().toLowerCase().slice(0, 2);
  return ["ko", "en", "ja", "es"].includes(code) ? code : "ko";
}

async function translateForRoom(text, senderLang) {
  const scriptLang = detectScriptLang(text);
  const srcHint = ["ko", "en", "ja", "es"].includes(scriptLang) ? scriptLang : senderLang || "auto";
  const allTargets = ["ko", "en", "ja"];
  if (senderLang === "es") allTargets.push("es");

  let detected = srcHint;
  const translations = [];

  for (const tl of allTargets) {
    let trText = "";
    let det = srcHint;
    try {
      const out = await translateGtx(text, srcHint, tl);
      trText = out.text;
      if (out.detected && out.detected !== "auto") det = out.detected;
    } catch {
      try {
        const out = await translateMyMemory(text, srcHint === "auto" ? "ko" : srcHint, tl);
        trText = out.text;
        if (out.detected) det = out.detected;
      } catch {
        continue;
      }
    }
    if (det && det !== "auto") detected = det;
    if (detected === tl) continue;
    if (trText && !translations.some((x) => x.lang === tl)) {
      translations.push({ lang: tl, text: trText });
    }
  }

  if (!detected || detected === "auto") {
    detected = ["ko", "en", "ja", "es"].includes(scriptLang) ? scriptLang : senderLang || "ko";
  }
  return { source_lang: detected, translations };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (!isConfigured()) {
    return res.status(200).json({
      ok: false,
      configured: false,
      error: "웹 대화방 서버(Supabase)가 아직 연결되지 않았어요.",
    });
  }

  try {
    if (req.method === "GET") {
      const room = sanitizeRoom(req.query && req.query.room);
      const afterRaw = Number((req.query && req.query.after) || 0);
      const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0;

      const params = new URLSearchParams({
        select: "id,room_code,sender_id,sender_name,sender_lang,original,source_lang,translations,created_at",
        room_code: `eq.${room}`,
        order: "id.asc",
        limit: "120",
      });
      if (after > 0) params.set("id", `gt.${after}`);

      const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages?${params.toString()}`, {
        headers: supabaseHeaders(),
      });
      if (!r.ok) {
        const errText = await r.text();
        return res.status(502).json({ ok: false, configured: true, error: `db_read_${r.status}`, detail: errText.slice(0, 200) });
      }
      const rows = await r.json();
      return res.status(200).json({
        ok: true,
        configured: true,
        room,
        messages: Array.isArray(rows) ? rows : [],
      });
    }

    if (req.method === "POST") {
      let body = req.body;
      if (typeof body === "string") {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      body = body || {};

      const action = body.action || "send";
      const room = sanitizeRoom(body.room);

      if (action === "clear") {
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/translator_messages?room_code=eq.${encodeURIComponent(room)}`,
          { method: "DELETE", headers: supabaseHeaders() }
        );
        if (!r.ok) {
          return res.status(502).json({ ok: false, configured: true, error: `db_clear_${r.status}` });
        }
        return res.status(200).json({ ok: true, configured: true, room });
      }

      const text = typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
      if (!text) {
        return res.status(400).json({ ok: false, configured: true, error: "empty_text" });
      }
      const senderId = String(body.senderId || "anon").slice(0, 64);
      const senderName = String(body.senderName || "익명").trim().slice(0, 24) || "익명";
      const senderLang = sanitizeLang(body.senderLang);

      const { source_lang, translations } = await translateForRoom(text, senderLang);

      const insertPayload = {
        room_code: room,
        sender_id: senderId,
        sender_name: senderName,
        sender_lang: senderLang,
        original: text,
        source_lang,
        translations,
      };

      const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages`, {
        method: "POST",
        headers: supabaseHeaders({ Prefer: "return=representation" }),
        body: JSON.stringify(insertPayload),
      });
      if (!r.ok) {
        const errText = await r.text();
        return res.status(502).json({ ok: false, configured: true, error: `db_insert_${r.status}`, detail: errText.slice(0, 200) });
      }
      const rows = await r.json();
      const item = Array.isArray(rows) && rows[0] ? rows[0] : insertPayload;
      return res.status(200).json({ ok: true, configured: true, room, item });
    }

    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, configured: true, error: "server_error" });
  }
}
