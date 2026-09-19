var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// ../src/lib/distance.js
var MAX_ROAD_METERS = 500;
var MAX_ROAD_POINTS = 500;
var coordinates = /* @__PURE__ */ __name((point) => Array.isArray(point) ? { lat: Number(point[0]), lng: Number(point[1]) } : { lat: Number(point?.lat), lng: Number(point?.lng ?? point?.lon) }, "coordinates");
function distanceMeters(a, b) {
  const start = coordinates(a), end = coordinates(b), radians = Math.PI / 180;
  const x = (end.lng - start.lng) * radians * Math.cos((start.lat + end.lat) * radians / 2);
  const y = (end.lat - start.lat) * radians;
  return Math.sqrt(x * x + y * y) * 6371e3;
}
__name(distanceMeters, "distanceMeters");
function pathDistanceMeters(points) {
  return points.slice(1).reduce((total, point, index) => total + distanceMeters(points[index], point), 0);
}
__name(pathDistanceMeters, "pathDistanceMeters");

// index.js
var CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};
var MAX_SUBMISSION_BYTES = 128 * 1024;
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" }
  });
}
__name(json, "json");
function parseReport(r) {
  const legacyDifficulty = Number(r.difficulty) <= 2 ? 0 : Number(r.difficulty) <= 4 ? 1 : Number(r.difficulty) <= 6 ? 2 : Number(r.difficulty) <= 8 ? 3 : 4;
  let roadGeometry = null;
  try {
    roadGeometry = r.road_geometry ? JSON.parse(r.road_geometry) : null;
  } catch {
  }
  return {
    ...r,
    difficulty: r.difficulty_level ?? legacyDifficulty,
    road_geometry: roadGeometry
  };
}
__name(parseReport, "parseReport");
async function readBytes(request, maxBytes) {
  const declaredLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new RangeError("request too large");
  const reader = request.body?.getReader();
  const chunks = [];
  let length = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      throw new RangeError("request too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
__name(readBytes, "readBytes");
async function readSubmission(request) {
  const bytes = await readBytes(request, MAX_SUBMISSION_BYTES);
  if (request.headers.get("Content-Type")?.includes("multipart/form-data")) {
    const formData = await new Response(bytes, { headers: { "Content-Type": request.headers.get("Content-Type") } }).formData();
    const report = formData.get("report");
    if (typeof report !== "string") return null;
    return { body: JSON.parse(report), hasPhoto: formData.has("photo") };
  }
  return { body: JSON.parse(new TextDecoder().decode(bytes)), hasPhoto: false };
}
__name(readSubmission, "readSubmission");
async function readJson(request) {
  return JSON.parse(new TextDecoder().decode(await readBytes(request, 16 * 1024)));
}
__name(readJson, "readJson");
async function anonymizeIp(request, env, purpose) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return null;
  const secret = env.IP_HASH_SECRET;
  if (!secret) throw new Error("IP hash secret is not configured");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${purpose}\0${ip}`));
  return `v1:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
__name(anonymizeIp, "anonymizeIp");
function isDomesticRequest(request) {
  return request.cf?.country === "JP";
}
__name(isDomesticRequest, "isDomesticRequest");
async function isAdmin(request, env) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || !env.ADMIN_TOKEN) return false;
  const digest = /* @__PURE__ */ __name(async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), "digest");
  const [actual, expected] = await Promise.all([digest(token), digest(env.ADMIN_TOKEN)]);
  return actual.reduce((difference, byte, index) => difference | byte ^ expected[index], 0) === 0;
}
__name(isAdmin, "isAdmin");
async function handleRequest(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: CORS });
  }
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith("/api/admin/") && !await isAdmin(request, env)) {
    return json({ error: "\u7BA1\u7406\u8005\u8A8D\u8A3C\u306B\u5931\u6557\u3057\u307E\u3057\u305F" }, 401);
  }
  if (path === "/api/reports" && request.method === "GET") {
    const names = ["south", "west", "north", "east"];
    const bounds = names.map((name) => Number(url.searchParams.get(name)));
    const hasBounds = names.every((name) => url.searchParams.has(name)) && bounds.every(Number.isFinite);
    if (hasBounds && (bounds[0] < -90 || bounds[2] > 90 || bounds[1] < -180 || bounds[3] > 180 || bounds[0] > bounds[2] || bounds[1] > bounds[3])) return json({ error: "\u5730\u56F3\u7BC4\u56F2\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("limit") || "200", 10) || 200));
    let cursor;
    try {
      cursor = url.searchParams.get("cursor") ? JSON.parse(atob(url.searchParams.get("cursor"))) : null;
    } catch {
      return json({ error: "\u30DA\u30FC\u30B8\u6307\u5B9A\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    }
    if (cursor && (!Array.isArray(cursor) || cursor.length !== 2 || cursor.some((value) => typeof value !== "string"))) return json({ error: "\u30DA\u30FC\u30B8\u6307\u5B9A\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    let where = "moderation_status = 'published'";
    const values = [];
    if (hasBounds) {
      where += " AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?";
      values.push(bounds[0], bounds[2], bounds[1], bounds[3]);
    }
    if (cursor) {
      where += " AND (created_at < ? OR (created_at = ? AND id < ?))";
      values.push(cursor[0], cursor[0], cursor[1]);
    }
    const { results } = await env.DB.prepare(
      `SELECT id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty,
                difficulty_level, road_geometry, created_at, report_type,
                category, title, description, moderation_status, helpful_count,
                (SELECT COUNT(*) FROM report_confirmations c WHERE c.report_id = reports.id AND c.created_at > datetime('now', '-30 days')) AS confirmation_count
         FROM reports WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
    ).bind(...values, limit + 1).all();
    const page = results.slice(0, limit);
    const last = page.at(-1);
    return json({ reports: page.map(parseReport), next_cursor: results.length > limit ? btoa(JSON.stringify([last.created_at, last.id])) : null });
  }
  if (path === "/api/reports" && request.method === "POST") {
    if (!isDomesticRequest(request)) return json({ error: "\u6295\u7A3F\u306F\u65E5\u672C\u56FD\u5185\u306E\u30CD\u30C3\u30C8\u30EF\u30FC\u30AF\u304B\u3089\u5229\u7528\u3067\u304D\u307E\u3059" }, 403);
    let submission;
    try {
      submission = await readSubmission(request);
    } catch (error) {
      return json({ error: error instanceof RangeError ? "\u6295\u7A3F\u30C7\u30FC\u30BF\u304C\u5927\u304D\u3059\u304E\u307E\u3059" : "\u6295\u7A3F\u30C7\u30FC\u30BF\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, error instanceof RangeError ? 413 : 400);
    }
    if (!submission?.body || typeof submission.body !== "object" || Array.isArray(submission.body)) return json({ error: "\u6295\u7A3F\u30C7\u30FC\u30BF\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    if (submission.hasPhoto) return json({ error: "\u5199\u771F\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u306F\u5EC3\u6B62\u3055\u308C\u307E\u3057\u305F" }, 400);
    const { body } = submission;
    const { lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, road_geometry, hcaptcha_token, report_type = "road", category, title, description } = body;
    const coordinates2 = [lat, lng, start_lat, start_lng, end_lat, end_lng];
    if (coordinates2.some((value, index) => typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > (index % 2 ? 180 : 90))) {
      return json({ error: "\u4F4D\u7F6E\u60C5\u5831\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    }
    const difficultyLevel = difficulty;
    if (!["road", "information"].includes(report_type) || report_type === "road" && (!Number.isInteger(difficultyLevel) || difficultyLevel < 0 || difficultyLevel > 4)) {
      return json({ error: "\u6295\u7A3F\u5185\u5BB9\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    }
    const roadPoints = Array.isArray(road_geometry) ? road_geometry : road_geometry?.points;
    const invalidRoad = report_type === "road" && (!Array.isArray(roadPoints) || roadPoints.length < 2 || roadPoints.length > MAX_ROAD_POINTS || roadPoints.some((point) => !Array.isArray(point) || point.length !== 2 || point.some((value) => typeof value !== "number" || !Number.isFinite(value)) || Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) || pathDistanceMeters(roadPoints) > MAX_ROAD_METERS);
    if (invalidRoad) return json({ error: "\u9053\u8DEF\u306F500m\u4EE5\u5185\u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044" }, 400);
    if (report_type === "information" && !["promenade", "bicycle_parking", "repair", "water", "toilet", "other"].includes(category)) {
      return json({ error: "\u4FBF\u5229\u60C5\u5831\u306E\u7A2E\u985E\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    }
    if (title != null && typeof title !== "string" || description != null && typeof description !== "string" || (title?.length || 0) > 80 || (description?.length || 0) > 500) return json({ error: "\u5165\u529B\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    if (typeof hcaptcha_token !== "string" || !hcaptcha_token || hcaptcha_token.length > 8192) return json({ error: "hCaptcha\u8A8D\u8A3C\u304C\u5FC5\u8981\u3067\u3059" }, 400);
    if (!env.HCAPTCHA_SECRET || !env.HCAPTCHA_SITE_KEY || !env.IP_HASH_SECRET) return json({ error: "\u30B5\u30FC\u30D0\u30FC\u306E\u30BB\u30AD\u30E5\u30EA\u30C6\u30A3\u8A2D\u5B9A\u304C\u4E0D\u8DB3\u3057\u3066\u3044\u307E\u3059" }, 503);
    const clientIp = request.headers.get("CF-Connecting-IP") || "";
    const clientId = await anonymizeIp(request, env, "reports");
    const cutoff = new Date(Date.now() - 10 * 60 * 1e3).toISOString();
    if (clientId) {
      const recent = await env.DB.prepare("SELECT COUNT(*) AS count FROM reports WHERE ip_address = ? AND created_at > ?").bind(clientId, cutoff).first();
      if (Number(recent?.count) >= 5) return json({ error: "\u6295\u7A3F\u56DE\u6570\u304C\u591A\u3059\u304E\u307E\u3059\u3002\u3057\u3070\u3089\u304F\u5F85\u3063\u3066\u304F\u3060\u3055\u3044" }, 429);
    }
    let verifyRes;
    try {
      verifyRes = await fetch("https://api.hcaptcha.com/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ secret: env.HCAPTCHA_SECRET, response: hcaptcha_token, remoteip: clientIp, sitekey: env.HCAPTCHA_SITE_KEY })
      });
    } catch (error) {
      console.error("hCaptcha request failed:", error);
      return json({ error: "hCaptcha\u8A8D\u8A3C\u30B5\u30FC\u30D3\u30B9\u306B\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093" }, 502);
    }
    if (!verifyRes.ok) return json({ error: "hCaptcha\u8A8D\u8A3C\u30B5\u30FC\u30D3\u30B9\u306B\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093" }, 502);
    let verifyData;
    try {
      verifyData = await verifyRes.json();
    } catch {
      return json({ error: "hCaptcha\u8A8D\u8A3C\u30B5\u30FC\u30D3\u30B9\u306E\u5FDC\u7B54\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 502);
    }
    if (!verifyData.success) {
      return json({ error: "hCaptcha\u8A8D\u8A3C\u306B\u5931\u6557\u3057\u307E\u3057\u305F" }, 400);
    }
    const id = crypto.randomUUID();
    const geomStr = report_type === "road" ? JSON.stringify({ points: roadPoints.map(([pointLat, pointLng]) => [Number(pointLat), Number(pointLng)]), usage_label: null }) : null;
    const insert = env.DB.prepare(`
        INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, difficulty_level, road_geometry, ip_address, created_at, report_type, category, title, description)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
      id,
      ...coordinates2,
      report_type === "information" ? 1 : difficultyLevel * 2 + 1,
      report_type === "information" ? 0 : difficultyLevel,
      geomStr,
      clientId,
      (/* @__PURE__ */ new Date()).toISOString(),
      report_type,
      category || null,
      title?.trim() || null,
      description?.trim() || null
    );
    const verifierId = await anonymizeIp(request, env, "confirmations");
    await env.DB.batch([
      insert,
      env.DB.prepare("INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)").bind(id, verifierId, (/* @__PURE__ */ new Date()).toISOString()),
      env.DB.prepare("UPDATE reports SET ip_address = NULL WHERE ip_address IS NOT NULL AND created_at <= ?").bind(cutoff)
    ]);
    return json({ id }, 201);
  }
  const confirmMatch = path.match(/^\/api\/reports\/([^/]+)\/confirm$/);
  if (confirmMatch && request.method === "POST") {
    if (!isDomesticRequest(request)) return json({ error: "\u78BA\u8A8D\u306F\u65E5\u672C\u56FD\u5185\u306E\u30CD\u30C3\u30C8\u30EF\u30FC\u30AF\u304B\u3089\u5229\u7528\u3067\u304D\u307E\u3059" }, 403);
    if (!env.IP_HASH_SECRET) return json({ error: "\u30B5\u30FC\u30D0\u30FC\u306E\u30BB\u30AD\u30E5\u30EA\u30C6\u30A3\u8A2D\u5B9A\u304C\u4E0D\u8DB3\u3057\u3066\u3044\u307E\u3059" }, 503);
    const reportId = decodeURIComponent(confirmMatch[1]);
    const report = await env.DB.prepare("SELECT id FROM reports WHERE id = ? AND moderation_status = 'published'").bind(reportId).first();
    if (!report) return json({ error: "\u6295\u7A3F\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093" }, 404);
    const confirmerId = await anonymizeIp(request, env, "confirmations");
    const recent = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_confirmations WHERE confirmer_id = ? AND created_at > datetime('now', '-10 minutes')").bind(confirmerId).first();
    if (Number(recent?.count) >= 20) return json({ error: "\u78BA\u8A8D\u56DE\u6570\u304C\u591A\u3059\u304E\u307E\u3059\u3002\u3057\u3070\u3089\u304F\u5F85\u3063\u3066\u304F\u3060\u3055\u3044" }, 429);
    try {
      await env.DB.prepare("INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)").bind(reportId, confirmerId, (/* @__PURE__ */ new Date()).toISOString()).run();
    } catch (error) {
      if (error?.message?.includes("UNIQUE constraint failed")) return json({ error: "\u3053\u306E\u6295\u7A3F\u306F\u78BA\u8A8D\u6E08\u307F\u3067\u3059" }, 409);
      throw error;
    }
    const total = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_confirmations WHERE report_id = ? AND created_at > datetime('now', '-30 days')").bind(reportId).first();
    return json({ confirmation_count: Number(total?.count || 0), verified: Number(total?.count || 0) >= 3 });
  }
  const flagMatch = path.match(/^\/api\/reports\/([^/]+)\/flags$/);
  if (flagMatch && request.method === "POST") {
    if (!env.IP_HASH_SECRET) return json({ error: "\u30B5\u30FC\u30D0\u30FC\u306E\u30BB\u30AD\u30E5\u30EA\u30C6\u30A3\u8A2D\u5B9A\u304C\u4E0D\u8DB3\u3057\u3066\u3044\u307E\u3059" }, 503);
    const reportId = decodeURIComponent(flagMatch[1]);
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json({ error: "\u901A\u5831\u30C7\u30FC\u30BF\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, error instanceof RangeError ? 413 : 400);
    }
    const reason = body?.reason;
    if (!["\u865A\u507D\u30FB\u53E4\u3044\u60C5\u5831", "\u8AA4\u3063\u305F\u5834\u6240", "\u4E0D\u9069\u5207\u306A\u5185\u5BB9", "\u500B\u4EBA\u60C5\u5831\u30FB\u6A29\u5229\u4FB5\u5BB3", "\u91CD\u8907\u30FB\u30B9\u30D1\u30E0"].includes(reason)) return json({ error: "\u901A\u5831\u7406\u7531\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    const exists = await env.DB.prepare("SELECT id FROM reports WHERE id = ?").bind(reportId).first();
    if (!exists) return json({ error: "\u6295\u7A3F\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093" }, 404);
    const reporterIp = await anonymizeIp(request, env, "flags") || "unknown";
    const flagCutoff = new Date(Date.now() - 10 * 60 * 1e3).toISOString();
    const recentFlags = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_flags WHERE reporter_ip = ? AND created_at > ?").bind(reporterIp, flagCutoff).first();
    if (Number(recentFlags?.count) >= 20) return json({ error: "\u901A\u5831\u56DE\u6570\u304C\u591A\u3059\u304E\u307E\u3059\u3002\u3057\u3070\u3089\u304F\u5F85\u3063\u3066\u304F\u3060\u3055\u3044" }, 429);
    try {
      await env.DB.prepare("INSERT INTO report_flags (id, report_id, reason, reporter_ip, status, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), reportId, reason, reporterIp, "queued", (/* @__PURE__ */ new Date()).toISOString()).run();
    } catch (error) {
      if (error?.message?.includes("UNIQUE constraint failed")) return json({ error: "\u3053\u306E\u6295\u7A3F\u306F\u901A\u5831\u6E08\u307F\u3067\u3059" }, 409);
      console.error("\u901A\u5831\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F:", error);
      return json({ error: "\u901A\u5831\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F" }, 500);
    }
    const total = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_flags WHERE report_id = ? AND status = 'queued'").bind(reportId).first();
    if (Number(total?.count) >= 3) await env.DB.prepare("UPDATE reports SET moderation_status = 'review' WHERE id = ?").bind(reportId).run();
    return json({ ok: true, queued: true }, 201);
  }
  const helpfulMatch = path.match(/^\/api\/reports\/([^/]+)\/helpful$/);
  if (helpfulMatch && request.method === "POST") {
    if (!env.IP_HASH_SECRET) return json({ error: "\u30B5\u30FC\u30D0\u30FC\u306E\u30BB\u30AD\u30E5\u30EA\u30C6\u30A3\u8A2D\u5B9A\u304C\u4E0D\u8DB3\u3057\u3066\u3044\u307E\u3059" }, 503);
    const reportId = decodeURIComponent(helpfulMatch[1]);
    const report = await env.DB.prepare("SELECT id FROM reports WHERE id = ? AND report_type = 'information' AND moderation_status = 'published'").bind(reportId).first();
    if (!report) return json({ error: "\u60C5\u5831\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093" }, 404);
    const voterIp = await anonymizeIp(request, env, "helpful") || "unknown";
    const helpfulCutoff = new Date(Date.now() - 10 * 60 * 1e3).toISOString();
    const recentHelpful = await env.DB.prepare("SELECT COUNT(*) AS count FROM helpful_votes WHERE voter_ip = ? AND created_at > ?").bind(voterIp, helpfulCutoff).first();
    if (Number(recentHelpful?.count) >= 60) return json({ error: "\u8A55\u4FA1\u56DE\u6570\u304C\u591A\u3059\u304E\u307E\u3059\u3002\u3057\u3070\u3089\u304F\u5F85\u3063\u3066\u304F\u3060\u3055\u3044" }, 429);
    await env.DB.prepare("INSERT OR IGNORE INTO helpful_votes (report_id, voter_ip, created_at) VALUES (?, ?, ?)").bind(reportId, voterIp, (/* @__PURE__ */ new Date()).toISOString()).run();
    await env.DB.prepare("UPDATE reports SET helpful_count = (SELECT COUNT(*) FROM helpful_votes WHERE report_id = ?) WHERE id = ?").bind(reportId, reportId).run();
    const updated = await env.DB.prepare("SELECT helpful_count FROM reports WHERE id = ?").bind(reportId).first();
    return json({ helpful_count: Number(updated?.helpful_count || 0) });
  }
  if (path === "/api/admin/flags" && request.method === "GET") {
    const { results } = await env.DB.prepare(`
        SELECT f.id AS flag_id, f.report_id, f.reason, f.created_at AS flagged_at,
               r.report_type, r.category, r.title, r.description,
               r.lat, r.lng, r.created_at, r.moderation_status
        FROM report_flags f JOIN reports r ON r.id = f.report_id
        WHERE f.status = 'queued' ORDER BY f.created_at DESC
      `).all();
    return json(results);
  }
  const moderationMatch = path.match(/^\/api\/admin\/reports\/([^/]+)\/moderate$/);
  if (moderationMatch && request.method === "POST") {
    const reportId = decodeURIComponent(moderationMatch[1]);
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json({ error: "\u7BA1\u7406\u64CD\u4F5C\u30C7\u30FC\u30BF\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, error instanceof RangeError ? 413 : 400);
    }
    const action = body?.action;
    if (!["keep", "hide", "delete"].includes(action)) return json({ error: "\u7BA1\u7406\u64CD\u4F5C\u304C\u6B63\u3057\u304F\u3042\u308A\u307E\u305B\u3093" }, 400);
    const exists = await env.DB.prepare("SELECT id FROM reports WHERE id = ?").bind(reportId).first();
    if (!exists) return json({ error: "\u6295\u7A3F\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093" }, 404);
    if (action === "delete") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM report_flags WHERE report_id = ?").bind(reportId),
        env.DB.prepare("DELETE FROM helpful_votes WHERE report_id = ?").bind(reportId),
        env.DB.prepare("DELETE FROM report_confirmations WHERE report_id = ?").bind(reportId),
        env.DB.prepare("DELETE FROM reports WHERE id = ?").bind(reportId)
      ]);
    } else {
      await env.DB.batch([
        env.DB.prepare("UPDATE reports SET moderation_status = ? WHERE id = ?").bind(action === "keep" ? "published" : "hidden", reportId),
        env.DB.prepare("UPDATE report_flags SET status = ? WHERE report_id = ? AND status = 'queued'").bind(action === "keep" ? "dismissed" : "resolved", reportId)
      ]);
    }
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}
__name(handleRequest, "handleRequest");
async function purgeExpiredReportIdentifiers(env, now = Date.now()) {
  const cutoff = new Date(now - 10 * 60 * 1e3).toISOString();
  const confirmationCutoff = new Date(now - 30 * 24 * 60 * 60 * 1e3).toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE reports SET ip_address = NULL WHERE ip_address IS NOT NULL AND created_at <= ?").bind(cutoff),
    env.DB.prepare("DELETE FROM report_confirmations WHERE created_at <= ?").bind(confirmationCutoff)
  ]);
}
__name(purgeExpiredReportIdentifiers, "purgeExpiredReportIdentifiers");
var index_default = {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      console.error("Unhandled request error:", error);
      return json({ error: "\u30B5\u30FC\u30D0\u30FC\u5185\u90E8\u3067\u30A8\u30E9\u30FC\u304C\u767A\u751F\u3057\u307E\u3057\u305F" }, 500);
    }
  },
  async scheduled(_controller, env, _ctx) {
    await purgeExpiredReportIdentifiers(env);
  }
};
export {
  index_default as default,
  handleRequest,
  isAdmin,
  purgeExpiredReportIdentifiers
};
//# sourceMappingURL=index.js.map
