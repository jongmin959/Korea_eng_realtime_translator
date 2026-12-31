import crypto from "crypto";
import { detectScriptLang, translateToTargets } from "./translate.js";

const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "";

function hashPin(room, pin) {
  return crypto.createHash("sha256").update(`${room}:${String(pin || "").trim()}`).digest("hex");
}

function extractMeta(rows) {
  let pinHash = "";
  const visible = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && row.sender_id === "__meta__") {
      const trs = Array.isArray(row.translations) ? row.translations : [];
      const meta = trs.find(t => t && t.lang === "_meta");
      if (meta && typeof meta.pin_hash === "string") pinHash = meta.pin_hash;
      continue;
    }
    visible.push(row);
  }
  return { pinHash, visible };
}

async function getRoomMeta(room) {
  const params = new URLSearchParams({
    select: "id,translations",
    room_code: `eq.${room}`,
    sender_id: "eq.__meta__",
    order: "id.desc",
    limit: "1",
  });
  const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages?${params.toString()}`, {
    headers: supabaseHeaders(),
  });
  if (!r.ok) return { pinHash: "", ownerId: "" };
  const rows = await r.json();
  if (!Array.isArray(rows) || !rows[0]) return { pinHash: "", ownerId: "" };
  const trs = Array.isArray(rows[0].translations) ? rows[0].translations : [];
  const meta = trs.find(t => t && t.lang === "_meta");
  return {
    pinHash: meta && typeof meta.pin_hash === "string" ? meta.pin_hash : "",
    ownerId: meta && typeof meta.owner_id === "string" ? meta.owner_id : "",
  };
}

async function getRoomPinHash(room) {
  return (await getRoomMeta(room)).pinHash;
}

const LOCKED_PREVIEW = "🔒 비밀번호로 보호된 대화방";

function parseRoomCodes(raw, max = 24) {
  const out = [];
  for (const part of String(raw || "").split(",")) {
    const c = String(part || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
    if (!c || c.startsWith("__")) continue;
    if (!out.includes(c)) out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

function metaOfRow(row) {
  const trs = Array.isArray(row && row.translations) ? row.translations : [];
  const meta = trs.find(t => t && t.lang === "_meta") || {};
  return {
    pinHash: typeof meta.pin_hash === "string" ? meta.pin_hash : "",
    ownerId: typeof meta.owner_id === "string" ? meta.owner_id : "",
  };
}

// Fetch __meta__ rows (latest first). Returns a Map of room code -> { pinHash, ownerId }.
async function fetchRoomMetaMap(filter = {}) {
  const params = new URLSearchParams({
    select: "id,room_code,translations",
    sender_id: "eq.__meta__",
    order: "id.desc",
    limit: "1000",
    ...filter,
  });
  const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages?${params.toString()}`, {
    headers: supabaseHeaders(),
  });
  const map = new Map();
  if (!r.ok) return map;
  const rows = await r.json();
  if (!Array.isArray(rows)) return map;
  for (const row of rows) {
    const code = sanitizeRoom(row && row.room_code);
    if (!code || code.startsWith("__") || map.has(code)) continue;
    map.set(code, metaOfRow(row));
  }
  return map;
}

// Last message + exact message count for one room.
async function fetchRoomSummary(room) {
  const params = new URLSearchParams({
    select: "id,room_code,sender_name,original,created_at",
    room_code: `eq.${room}`,
    sender_id: "neq.__meta__",
    order: "id.desc",
    limit: "1",
  });
  const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages?${params.toString()}`, {
    headers: supabaseHeaders({ Prefer: "count=exact" }),
  });
  if (!r.ok) return null;
  const range = r.headers.get("content-range") || "";
  let total = parseInt(range.split("/")[1], 10);
  if (!Number.isFinite(total)) total = 0;
  let rows = [];
  try { rows = await r.json(); } catch { rows = []; }
  const last = Array.isArray(rows) && rows[0] ? rows[0] : null;
  return { total, last };
}

async function saveRoomMeta(room, { pinHash = "", ownerId = "" }) {
  await fetch(
    `${SUPABASE_URL}/rest/v1/translator_messages?room_code=eq.${encodeURIComponent(room)}&sender_id=eq.__meta__`,
    { method: "DELETE", headers: supabaseHeaders() }
  );
  if (!pinHash && !ownerId) return true;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages`, {
    method: "POST",
    headers: supabaseHeaders(),
    body: JSON.stringify({
      room_code: room,
      sender_id: "__meta__",
      sender_name: "__meta__",
      sender_lang: "ko",
      original: "__meta__",
      source_lang: "ko",
      translations: [{ lang: "_meta", pin_hash: pinHash, owner_id: ownerId }],
    }),
  });
  return r.ok;
}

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
  const s = String(raw || "ko").trim().toLowerCase();
  const code = s.startsWith("zh") ? "zh" : s.slice(0, 2);
  return ["ko", "en", "ja", "zh", "es", "de", "vi", "th", "pt", "id", "sv", "it"].includes(code) ? code : "ko";
}

function sanitizeAttachment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const dataUrl = typeof raw.data_url === "string" ? raw.data_url.trim() : "";
  if (!dataUrl || !dataUrl.startsWith("data:") || dataUrl.length > 3200000) return null;
  const safeName = String(raw.name || "file")
    .replace(/[\\/\r\n\0]/g, "_")
    .trim()
    .slice(0, 120) || "file";
  const mimeMatch = dataUrl.match(/^data:([^;,]+)/i);
  const mime = String(raw.mime || (mimeMatch ? mimeMatch[1] : "application/octet-stream"))
    .trim()
    .slice(0, 120);
  const sizeNum = Number(raw.size || 0);
  const size = Number.isFinite(sizeNum) && sizeNum > 0 ? Math.floor(sizeNum) : 0;
  return { lang: "_file", name: safeName, mime, size, data_url: dataUrl };
}

async function translateForRoom(text, senderLang) {
  const scriptLang = detectScriptLang(text);
  const srcHint = ["ko", "en", "ja", "zh", "es", "de", "vi", "th", "pt", "id", "sv", "it"].includes(scriptLang)
    ? scriptLang
    : (senderLang || "auto");
  const allTargets = ["ko", "en", "ja", "zh", "es", "de", "vi", "th", "pt", "id", "sv", "it"];

  const { detectedFinal, results } = await translateToTargets(text, srcHint, allTargets);
  const detected = !detectedFinal || detectedFinal === "auto"
    ? (["ko", "en", "ja", "zh", "es", "de", "vi", "th", "pt", "id", "sv", "it"].includes(scriptLang) ? scriptLang : (senderLang || "ko"))
    : detectedFinal;
  return { source_lang: detected, translations: results };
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
      if (req.query && req.query.list === "1") {
        // Private room list: only rooms the caller already knows about (rooms=R1,R2)
        // or owns (uid=...) are returned. With neither, nothing is returned.
        const requested = parseRoomCodes(req.query.rooms, 24);
        const uid = String(req.query.uid || "").slice(0, 64);
        if (!requested.length && !uid) {
          return res.status(200).json({ ok: true, configured: true, rooms: [] });
        }

        let metaMap;
        if (uid) {
          metaMap = await fetchRoomMetaMap();
        } else {
          metaMap = await fetchRoomMetaMap({ room_code: `in.(${requested.join(",")})` });
        }

        const codes = requested.slice();
        if (uid) {
          for (const [code, meta] of metaMap.entries()) {
            if (codes.length >= 24) break;
            if (meta.ownerId && meta.ownerId === uid && !codes.includes(code)) codes.push(code);
          }
        }
        if (!codes.length) {
          return res.status(200).json({ ok: true, configured: true, rooms: [] });
        }

        const summaries = await Promise.all(
          codes.map(async (code) => {
            const meta = metaMap.get(code) || { pinHash: "", ownerId: "" };
            const locked = Boolean(meta.pinHash);
            const summary = await fetchRoomSummary(code);
            if (!summary) return null;
            const exists = summary.total > 0 || metaMap.has(code);
            if (!exists) return null;
            const givenPin = String((req.query && req.query["p_" + code]) || "").trim();
            const unlocked = !locked || (Boolean(givenPin) && hashPin(code, givenPin) === meta.pinHash);
            const last = summary.last || {};
            return {
              room_code: code,
              last_message: unlocked ? String(last.original || "").slice(0, 80) : LOCKED_PREVIEW,
              last_sender: unlocked ? String(last.sender_name || "") : "",
              last_at: last.created_at || "",
              message_count: summary.total,
              locked,
            };
          })
        );

        return res.status(200).json({
          ok: true,
          configured: true,
          rooms: summaries.filter(Boolean),
        });
      }

      const room = sanitizeRoom(req.query && req.query.room);
      const pin = String((req.query && req.query.pin) || "").trim();
      const afterRaw = Number((req.query && req.query.after) || 0);
      const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0;

      const roomMeta = await getRoomMeta(room);
      const pinHash = roomMeta.pinHash;
      if (pinHash && (!pin || hashPin(room, pin) !== pinHash)) {
        return res.status(403).json({
          ok: false,
          configured: true,
          room,
          locked: true,
          error: pin ? "wrong_pin" : "pin_required",
        });
      }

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
      const { visible } = extractMeta(rows);
      return res.status(200).json({
        ok: true,
        configured: true,
        room,
        locked: Boolean(pinHash),
        owner_id: roomMeta.ownerId || "",
        messages: visible,
      });
    }

    if (req.method === "POST") {
      let body = req.body;
      if (typeof body === "string") {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      body = body || {};

      const action = body.action || "send";

      if (action === "login") {
        const email = String(body.email || "").trim().toLowerCase().slice(0, 100);
        const password = String(body.password || "").trim();
        if (!email || !password) {
          return res.status(400).json({ ok: false, configured: true, error: "missing_credentials" });
        }
        const params = new URLSearchParams({
          select: "sender_id,translations",
          room_code: "eq.__USERS__",
          order: "id.desc",
          limit: "200",
        });
        const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages?${params.toString()}`, {
          headers: supabaseHeaders(),
        });
        if (!r.ok) {
          return res.status(502).json({ ok: false, configured: true, error: `db_login_${r.status}` });
        }
        const rows = await r.json();
        const wantHash = hashPin(email, password);
        const hit = (Array.isArray(rows) ? rows : []).find(row => {
          const trs = Array.isArray(row.translations) ? row.translations : [];
          const p = trs.find(t => t && t.lang === "_profile");
          return p && String(p.email || "").trim().toLowerCase() === email && p.pw_hash === wantHash;
        });
        if (!hit) {
          return res.status(401).json({ ok: false, configured: true, error: "invalid_login" });
        }
        const p = hit.translations.find(t => t && t.lang === "_profile") || {};
        return res.status(200).json({
          ok: true,
          configured: true,
          uid: hit.sender_id,
          profile: {
            name: p.name || "",
            nickname: p.nickname || "",
            email: p.email || email,
            phone: p.phone || "",
            uiLang: p.uiLang || "ko",
          },
        });
      }

      if (action === "profile") {
        const uid = String(body.uid || "anon").slice(0, 64);
        const name = String(body.name || "").trim().slice(0, 40);
        const nickname = String(body.nickname || "").trim().slice(0, 24);
        const email = String(body.email || "").trim().toLowerCase().slice(0, 100);
        const phone = String(body.phone || "").trim().slice(0, 30);
        const password = String(body.password || "").trim();
        const uiLang = sanitizeLang(body.uiLang || "ko");
        if (!name || !nickname || !email) {
          return res.status(400).json({ ok: false, configured: true, error: "missing_profile_fields" });
        }
        let existingPwHash = "";
        try {
          const ep = new URLSearchParams({
            select: "translations",
            room_code: "eq.__USERS__",
            sender_id: `eq.${uid}`,
            order: "id.desc",
            limit: "1",
          });
          const er = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages?${ep.toString()}`, {
            headers: supabaseHeaders(),
          });
          if (er.ok) {
            const erows = await er.json();
            const ep0 = erows && erows[0] && Array.isArray(erows[0].translations)
              ? erows[0].translations.find(t => t && t.lang === "_profile")
              : null;
            if (ep0 && ep0.pw_hash) existingPwHash = ep0.pw_hash;
          }
        } catch {}
        const pwHash = password ? hashPin(email, password) : existingPwHash;
        if (!pwHash) {
          return res.status(400).json({ ok: false, configured: true, error: "password_required" });
        }
        await fetch(
          `${SUPABASE_URL}/rest/v1/translator_messages?room_code=eq.__USERS__&sender_id=eq.${encodeURIComponent(uid)}`,
          { method: "DELETE", headers: supabaseHeaders() }
        );
        const r = await fetch(`${SUPABASE_URL}/rest/v1/translator_messages`, {
          method: "POST",
          headers: supabaseHeaders({ Prefer: "return=representation" }),
          body: JSON.stringify({
            room_code: "__USERS__",
            sender_id: uid,
            sender_name: nickname,
            sender_lang: uiLang,
            original: name,
            source_lang: uiLang,
            translations: [{ lang: "_profile", name, nickname, email, phone, uiLang, pw_hash: pwHash }],
          }),
        });
        if (!r.ok) {
          return res.status(502).json({ ok: false, configured: true, error: `db_profile_${r.status}` });
        }
        return res.status(200).json({
          ok: true,
          configured: true,
          profile: { name, nickname, email, phone, uiLang },
        });
      }

      const room = sanitizeRoom(body.room);
      const pin = String(body.pin || "").trim();

      const roomMeta = await getRoomMeta(room);
      const currentHash = roomMeta.pinHash;
      const currentOwner = roomMeta.ownerId;
      const reqSenderId = String(body.senderId || body.uid || "").slice(0, 64);

      if (action === "set_pin") {
        const oldPin = String(body.oldPin || "").trim();
        if (currentHash && (!oldPin || hashPin(room, oldPin) !== currentHash)) {
          return res.status(403).json({ ok: false, configured: true, room, locked: true, error: "wrong_pin" });
        }
        if (currentOwner && reqSenderId && reqSenderId !== currentOwner) {
          return res.status(403).json({ ok: false, configured: true, room, error: "only_owner_can_edit" });
        }
        const newHash = pin ? hashPin(room, pin) : "";
        const ownerToKeep = currentOwner || reqSenderId;
        const okMeta = await saveRoomMeta(room, { pinHash: newHash, ownerId: ownerToKeep });
        if (!okMeta) {
          return res.status(502).json({ ok: false, configured: true, error: "db_pin_failed" });
        }
        return res.status(200).json({ ok: true, configured: true, room, locked: Boolean(newHash), owner_id: ownerToKeep });
      }

      if (currentHash && (!pin || hashPin(room, pin) !== currentHash)) {
        return res.status(403).json({
          ok: false,
          configured: true,
          room,
          locked: true,
          error: pin ? "wrong_pin" : "pin_required",
        });
      }

      if (action === "clear") {
        if (currentOwner && (!reqSenderId || reqSenderId !== currentOwner)) {
          return res.status(403).json({ ok: false, configured: true, room, error: "only_owner_can_clear" });
        }
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/translator_messages?room_code=eq.${encodeURIComponent(room)}`,
          { method: "DELETE", headers: supabaseHeaders() }
        );
        if (!r.ok) {
          return res.status(502).json({ ok: false, configured: true, error: `db_clear_${r.status}` });
        }
        return res.status(200).json({ ok: true, configured: true, room });
      }

      if (!currentOwner && reqSenderId) {
        await saveRoomMeta(room, { pinHash: currentHash, ownerId: reqSenderId });
      }

      const text = typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
      const attachment = sanitizeAttachment(body.attachment);
      if (!text && !attachment) {
        return res.status(400).json({ ok: false, configured: true, error: "empty_text" });
      }
      const senderId = String(body.senderId || "anon").slice(0, 64);
      const senderName = String(body.senderName || "익명").trim().slice(0, 24) || "익명";
      const senderLang = sanitizeLang(body.senderLang);

      let source_lang = senderLang;
      let translations = [];
      if (text) {
        const resTr = await translateForRoom(text, senderLang);
        source_lang = resTr.source_lang;
        translations = Array.isArray(resTr.translations) ? resTr.translations : [];
      }
      if (attachment) {
        translations = [...translations, attachment];
      }

      const insertPayload = {
        room_code: room,
        sender_id: senderId,
        sender_name: senderName,
        sender_lang: senderLang,
        original: text || `📎 ${attachment.name}`,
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
