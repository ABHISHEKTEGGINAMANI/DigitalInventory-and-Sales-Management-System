/**
 * Vercel Serverless Cloud Workspace Sync Relay (/api/cloud-sync)
 *
 * Bridges any browser/device directly to persistent cloud storage using one of:
 *  1) BACKEND_API_URL (hosted FastAPI + PostgreSQL backend)
 *  2) UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (Vercel Redis integration)
 */

const WORKSPACE_REDIS_KEY = "apexflow:cloud_workspace:v1";

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function mergeByKey(existingList = [], incomingList = [], getKey, sortFn = null) {
  const map = new Map();
  for (const item of existingList) {
    if (!item || typeof item !== "object") continue;
    const k = getKey(item);
    if (k) map.set(k, item);
  }
  for (const item of incomingList) {
    if (!item || typeof item !== "object") continue;
    const k = getKey(item);
    if (!k) continue;
    const prev = map.get(k);
    if (!prev) {
      map.set(k, item);
    } else {
      map.set(k, { ...prev, ...item });
    }
  }
  const merged = Array.from(map.values());
  if (sortFn) merged.sort(sortFn);
  return merged;
}

function mergeWorkspaces(current = {}, incoming = {}) {
  const categories = Array.from(
    new Set([
      "All",
      ...(Array.isArray(current.categories) ? current.categories : []),
      ...(Array.isArray(incoming.categories) ? incoming.categories : []),
    ])
  );

  const products = mergeByKey(
    current.products,
    incoming.products,
    (p) => p.sku || p.id
  );

  const transactions = mergeByKey(
    current.transactions,
    incoming.transactions,
    (t) => t.id || t.invoiceNumber,
    (a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0)
  );
  // Preserve Refunded status if either copy is refunded
  const txnRefundSet = new Set(
    [...(current.transactions || []), ...(incoming.transactions || [])]
      .filter((t) => t && t.status === "Refunded")
      .map((t) => t.id || t.invoiceNumber)
  );
  for (const t of transactions) {
    if (txnRefundSet.has(t.id || t.invoiceNumber)) {
      t.status = "Refunded";
    }
  }

  const customers = mergeByKey(
    current.customers,
    incoming.customers,
    (c) => (c.name || "").trim().toLowerCase() || c.id
  );

  const deletedSet = new Set([
    ...((current.developerMeta && current.developerMeta.deletedUserIds) || []),
    ...((incoming.developerMeta && incoming.developerMeta.deletedUserIds) || []),
  ].map((s) => String(s).toUpperCase()));

  const userMap = new Map();
  const userUpdatedMs = (u) => {
    const raw = u.statusUpdatedAt || u.permittedAt || u.createdAt || "";
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  };
  for (const u of [...(current.users || []), ...(incoming.users || [])]) {
    if (!u || !u.uniqueId) continue;
    const uid = String(u.uniqueId).toUpperCase();
    if (deletedSet.has(uid)) continue;
    const prev = userMap.get(uid);
    if (!prev) {
      userMap.set(uid, u);
      continue;
    }
    const prevTs = userUpdatedMs(prev);
    const incTs = userUpdatedMs(u);
    let keepStatus = prev.status;
    let keepUpdatedAt = prev.statusUpdatedAt || prev.permittedAt || prev.createdAt || null;
    if (incTs > prevTs) {
      keepStatus = u.status;
      keepUpdatedAt = u.statusUpdatedAt || u.permittedAt || u.createdAt || keepUpdatedAt;
    } else if (incTs === prevTs) {
      const rank = { pending: 0, permitted: 1, revoked: 1 };
      keepStatus = (rank[u.status] ?? 0) >= (rank[prev.status] ?? 0) ? u.status : prev.status;
    }
    const newerLogin =
      u.lastLoginAt && (!prev.lastLoginAt || u.lastLoginAt > prev.lastLoginAt)
        ? u.lastLoginAt
        : prev.lastLoginAt;
    userMap.set(uid, {
      ...prev,
      ...u,
      status: keepStatus,
      statusUpdatedAt: keepUpdatedAt,
      email: u.email || prev.email || "",
      passwordHash: u.passwordHash || prev.passwordHash || "",
      permittedAt: u.permittedAt || prev.permittedAt || null,
      lastLoginAt: newerLogin || null,
    });
  }
  const users = Array.from(userMap.values());

  const transactionCopies = mergeByKey(
    current.transactionCopies,
    incoming.transactionCopies,
    (c) => c.copyId || `${c.eventType}:${c.invoiceNumber}`,
    (a, b) => new Date(b.copiedAt || 0) - new Date(a.copiedAt || 0)
  );

  const activityLog = mergeByKey(
    current.activityLog,
    incoming.activityLog,
    (a) => a.id,
    (a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0)
  ).slice(0, 200);

  return {
    workspace_id: incoming.workspace_id || current.workspace_id || "default",
    settings: { ...(current.settings || {}), ...(incoming.settings || {}) },
    categories,
    products,
    transactions,
    customers,
    users,
    transactionCopies,
    activityLog,
    developerMeta: {
      ...(current.developerMeta || {}),
      ...(incoming.developerMeta || {}),
      deletedUserIds: Array.from(deletedSet),
    },
    server_time: new Date().toISOString(),
  };
}

async function upstashCommand(url, token, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Upstash HTTP ${res.status}`);
  }
  return res.json();
}

module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const backendUrl = (process.env.BACKEND_API_URL || "").trim().replace(/\/+$/, "");
  const upstashUrl = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const upstashToken = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();

  // Option 1: Proxy to hosted FastAPI + PostgreSQL backend
  if (backendUrl) {
    try {
      const target =
        req.method === "POST"
          ? `${backendUrl}/cloud-state/sync`
          : `${backendUrl}/cloud-state`;
      const upstream = await fetch(target, {
        method: req.method,
        headers: { "Content-Type": "application/json" },
        body: req.method === "POST" ? JSON.stringify(req.body || {}) : undefined,
      });
      const text = await upstream.text();
      res.status(upstream.status);
      res.setHeader("Content-Type", "application/json");
      return res.send(text);
    } catch (err) {
      return res.status(502).json({
        configured: true,
        error: `Cloud backend proxy error: ${err.message}`,
      });
    }
  }

  // Option 2: Direct Vercel + Upstash Redis REST persistence
  if (upstashUrl && upstashToken) {
    try {
      const existingResp = await upstashCommand(upstashUrl, upstashToken, [
        "GET",
        WORKSPACE_REDIS_KEY,
      ]);
      let currentState = {};
      if (existingResp && existingResp.result) {
        try {
          currentState = JSON.parse(existingResp.result);
        } catch (e) {
          currentState = {};
        }
      }

      if (req.method === "GET") {
        return res.status(200).json({
          configured: true,
          ...mergeWorkspaces(currentState, {}),
        });
      }

      if (req.method === "POST") {
        const incoming = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
        const merged = mergeWorkspaces(currentState, incoming);
        await upstashCommand(upstashUrl, upstashToken, [
          "SET",
          WORKSPACE_REDIS_KEY,
          JSON.stringify(merged),
        ]);
        return res.status(200).json({
          configured: true,
          ...merged,
        });
      }

      return res.status(405).json({ error: "Method not allowed" });
    } catch (err) {
      return res.status(500).json({
        configured: true,
        error: `Cloud storage error: ${err.message}`,
      });
    }
  }

  // Not yet bound to cloud DB on Vercel
  return res.status(200).json({
    configured: false,
    message:
      "Set BACKEND_API_URL or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN in Vercel Environment Variables (or enter your hosted FastAPI URL in Cloud Sync).",
  });
}
