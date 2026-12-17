/**
 * ApexFlow Offline-First IndexedDB Storage (Dexie.js) & Background Sync Engine
 */

class OfflineSyncManager {
  constructor() {
    this.LAST_SYNC_KEY = "apex_sync_last_time_v1";
    this.API_BASE_KEY = "apex_sync_api_url_v1";
    this.DEFAULT_API_URL = "http://localhost:8000";
    this.isSyncing = false;
    this.serverReachable = navigator.onLine;
    this.cloudConnected = false;
    this.cloudPushTimer = null;
    this.autoPollInterval = null;
    this.db = null;

    if (typeof window.Dexie === "function") {
      this.db = new window.Dexie("ApexFlowSyncDB");
      this.db.version(1).stores({
        products: "sku, name, stock_quantity, updated_at",
        pending_sync: "client_event_id, sku, movement_type, quantity_delta, reason, timestamp, status"
      });
      this.db.version(2).stores({
        products: "sku, name, stock_quantity, updated_at",
        pending_sync: "client_event_id, sku, movement_type, quantity_delta, reason, timestamp, status",
        dev_vault: "key"
      });
    } else {
      console.warn("Dexie.js is not loaded; IndexedDB offline queue unavailable.");
    }
  }

  getApiBaseUrl() {
    return (localStorage.getItem(this.API_BASE_KEY) || this.DEFAULT_API_URL).replace(/\/+$/, "");
  }

  setApiBaseUrl(url) {
    const clean = (url || "").trim().replace(/\/+$/, "") || this.DEFAULT_API_URL;
    localStorage.setItem(this.API_BASE_KEY, clean);
    return clean;
  }

  getLastSyncTime() {
    return localStorage.getItem(this.LAST_SYNC_KEY) || "";
  }

  setLastSyncTime(isoTimestamp) {
    if (isoTimestamp) localStorage.setItem(this.LAST_SYNC_KEY, isoTimestamp);
  }

  generateEventUUID() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  async init() {
    this.bindUI();
    await this.restoreVaultFromIndexedDB();
    await this.hydrateLocalProductsFromStore();
    await this.refreshSyncStatusUI();

    window.addEventListener("online", () => {
      this.refreshSyncStatusUI();
      this.syncNow();
    });
    window.addEventListener("offline", () => {
      this.serverReachable = false;
      this.cloudConnected = false;
      this.refreshSyncStatusUI();
    });

    if (navigator.onLine) {
      await this.syncNow();
    }

    if (!this.autoPollInterval) {
      this.autoPollInterval = setInterval(() => {
        if (navigator.onLine && !this.isSyncing && window.authManager && window.authManager.isLoggedIn()) {
          this.syncCloudWorkspace({ pullOnly: true });
        }
      }, 25000);
    }
  }

  async saveVaultToIndexedDB(vault) {
    if (!this.db || !this.db.dev_vault || !vault) return;
    try {
      await this.db.dev_vault.put({
        key: "main",
        vault,
        updated_at: new Date().toISOString()
      });
    } catch (e) {
      // Non-fatal IndexedDB mirror fallback
    }
  }

  async restoreVaultFromIndexedDB() {
    if (!this.db || !this.db.dev_vault || !window.authManager) return;
    try {
      const rec = await this.db.dev_vault.get("main");
      if (rec && rec.vault) {
        window.authManager.mergeExternalVault(rec.vault);
      }
    } catch (e) {
      // Non-fatal
    }
  }

  async pushUserToServer(userRecord) {
    if (!navigator.onLine || !userRecord) return false;
    try {
      const res = await fetch(`${this.getApiBaseUrl()}/developer-vault/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(userRecord)
      });
      return res.ok;
    } catch (e) {
      return false;
    }
  }

  async deleteUserFromServer(uniqueId) {
    if (!navigator.onLine || !uniqueId) return false;
    try {
      const res = await fetch(`${this.getApiBaseUrl()}/developer-vault/users/${encodeURIComponent(uniqueId)}`, {
        method: "DELETE"
      });
      return res.ok;
    } catch (e) {
      return false;
    }
  }

  async syncDeveloperVault() {
    if (!navigator.onLine || !window.authManager) return false;
    try {
      const localVault = window.authManager.getVault();
      const res = await fetch(`${this.getApiBaseUrl()}/developer-vault/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          users: localVault.users || [],
          transactionCopies: localVault.transactionCopies || [],
          activityLog: localVault.activityLog || []
        })
      });
      if (!res.ok) return false;
      const serverVault = await res.json();
      window.authManager.mergeExternalVault(serverVault, { skipServerSync: true });
      return true;
    } catch (e) {
      return false;
    }
  }

  hasCustomApiUrl() {
    return !!(localStorage.getItem(this.API_BASE_KEY) || "").trim();
  }

  isLocalHostEnv() {
    const h = (window.location && window.location.hostname) || "";
    return !h || h === "localhost" || h === "127.0.0.1" || window.location.protocol === "file:";
  }

  scheduleCloudPush(delayMs = 450) {
    if (!navigator.onLine) return;
    if (this.cloudPushTimer) clearTimeout(this.cloudPushTimer);
    this.cloudPushTimer = setTimeout(() => {
      this.cloudPushTimer = null;
      this.syncCloudWorkspace({ pullOnly: false });
    }, delayMs);
  }

  async pullCloudBeforeAuth() {
    if (!navigator.onLine) return false;
    return this.syncCloudWorkspace({ pullOnly: true });
  }

  collectFullWorkspaceSnapshot() {
    const store = window.appStore;
    const auth = window.authManager;
    const vault = auth ? auth.getVault() : {};
    const dev = vault.developer || {};
    return {
      workspace_id: "default",
      settings: store ? store.getSettings() : {},
      categories: store ? store.getCategories() : ["All"],
      products: store ? store.getProducts() : [],
      transactions: store ? store.getTransactions() : [],
      customers: store ? store.getRegisteredCustomers() : [],
      users: Array.isArray(vault.users) ? vault.users : [],
      transactionCopies: Array.isArray(vault.transactionCopies) ? vault.transactionCopies : [],
      activityLog: Array.isArray(vault.activityLog) ? vault.activityLog : [],
      developerMeta: {
        isConfigured: !!dev.isConfigured,
        developerId: dev.developerId || "",
        lastSearchQuery: dev.lastSearchQuery || "",
        deletedUserIds: Array.isArray(dev.deletedUserIds) ? dev.deletedUserIds : [],
        autoEmailUserTxns: dev.autoEmailUserTxns !== false
      }
    };
  }

  async applyCloudWorkspaceSnapshot(cloud) {
    if (!cloud || typeof cloud !== "object") return false;
    let changed = false;

    if (window.appStore) {
      const store = window.appStore;
      if (cloud.settings && typeof cloud.settings === "object" && Object.keys(cloud.settings).length > 0) {
        const mergedSettings = { ...store.getSettings(), ...cloud.settings };
        localStorage.setItem(store.STORAGE_KEYS.SETTINGS, JSON.stringify(mergedSettings));
        if (mergedSettings.theme) {
          document.documentElement.setAttribute("data-theme", mergedSettings.theme);
        }
        changed = true;
      }

      if (Array.isArray(cloud.categories) && cloud.categories.length > 0) {
        const mergedCats = Array.from(new Set(["All", ...store.getCategories(), ...cloud.categories]));
        localStorage.setItem(store.STORAGE_KEYS.CATEGORIES, JSON.stringify(mergedCats));
        changed = true;
      }

      if (Array.isArray(cloud.products) && cloud.products.length > 0) {
        const unresolved = this.db ? await this.db.pending_sync.toArray() : [];
        const unresolvedSkus = new Set(unresolved.map(u => u.sku));
        const localProds = store.getProducts();
        const prodMap = new Map(localProds.map(p => [p.sku || p.id, p]));
        for (const cp of cloud.products) {
          const key = cp.sku || cp.id;
          if (!key) continue;
          const prev = prodMap.get(key);
          if (!prev) {
            prodMap.set(key, cp);
            changed = true;
          } else {
            const keepStock = unresolvedSkus.has(cp.sku) ? prev.stock : (cp.stock !== undefined ? cp.stock : prev.stock);
            prodMap.set(key, { ...prev, ...cp, stock: keepStock });
            changed = true;
          }
        }
        const mergedProds = Array.from(prodMap.values());
        localStorage.setItem(store.STORAGE_KEYS.PRODUCTS, JSON.stringify(mergedProds));
        if (this.db) {
          await this.db.products.bulkPut(
            mergedProds.filter(p => p.sku).map(p => ({
              sku: p.sku,
              name: p.name,
              stock_quantity: Math.max(0, Number(p.stock !== undefined ? p.stock : (p.stock_quantity || 0))),
              updated_at: p.updated_at || new Date().toISOString()
            }))
          );
        }
      }

      if (Array.isArray(cloud.transactions) && cloud.transactions.length > 0) {
        const localTxns = store.getTransactions();
        const txnMap = new Map(localTxns.map(t => [t.id || t.invoiceNumber, t]));
        for (const ct of cloud.transactions) {
          const tid = ct.id || ct.invoiceNumber;
          if (!tid) continue;
          const prev = txnMap.get(tid);
          if (!prev) {
            txnMap.set(tid, ct);
            changed = true;
          } else {
            const status = (prev.status === "Refunded" || ct.status === "Refunded") ? "Refunded" : (ct.status || prev.status);
            txnMap.set(tid, { ...prev, ...ct, status });
            changed = true;
          }
        }
        const mergedTxns = Array.from(txnMap.values()).sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
        localStorage.setItem(store.STORAGE_KEYS.TRANSACTIONS, JSON.stringify(mergedTxns));
      }

      if (Array.isArray(cloud.customers) && cloud.customers.length > 0) {
        const localCusts = store.getRegisteredCustomers();
        const custMap = new Map(localCusts.map(c => [(c.name || "").trim().toLowerCase() || c.id, c]));
        for (const cc of cloud.customers) {
          const ck = (cc.name || "").trim().toLowerCase() || cc.id;
          if (!ck) continue;
          custMap.set(ck, { ...(custMap.get(ck) || {}), ...cc });
          changed = true;
        }
        localStorage.setItem(store.STORAGE_KEYS.CUSTOMERS, JSON.stringify(Array.from(custMap.values())));
      }
    }

    if (window.authManager) {
      window.authManager.mergeExternalVault({
        users: cloud.users,
        transactionCopies: cloud.transactionCopies,
        activityLog: cloud.activityLog,
        developerMeta: cloud.developerMeta
      }, { skipServerSync: true });
      if (window.authManager.syncStoreTransactionsToVault) {
        window.authManager.syncStoreTransactionsToVault();
      }
      if (window.authManager.syncExistingUsersToVault) {
        window.authManager.syncExistingUsersToVault();
      }
    }

    if (changed && window.appStore) {
      window.appStore.emit("store:reset", null);
      if (window.inventoryManager) {
        window.inventoryManager.render();
        window.inventoryManager.renderKPIs();
        window.inventoryManager.renderProcurementAlerts();
      }
      if (window.analyticsManager) window.analyticsManager.render();
      if (window.customerManager) window.customerManager.render();
    }
    if (window.authManager && window.authManager.isDeveloper()) {
      window.authManager.renderDeveloperConsole();
    }
    return true;
  }

  async syncCloudWorkspace({ pullOnly = false } = {}) {
    if (!navigator.onLine) {
      this.cloudConnected = false;
      await this.refreshSyncStatusUI();
      return false;
    }

    const customUrlSet = this.hasCustomApiUrl();
    const apiBase = this.getApiBaseUrl();
    const endpoints = [];

    if (!this.isLocalHostEnv() && !customUrlSet) {
      endpoints.push({ kind: "vercel", getUrl: "/api/cloud-sync", postUrl: "/api/cloud-sync" });
    }
    if (customUrlSet || this.isLocalHostEnv()) {
      endpoints.push({
        kind: "fastapi",
        getUrl: `${apiBase}/cloud-state`,
        postUrl: `${apiBase}/cloud-state/sync`
      });
    }
    if (!this.isLocalHostEnv() && customUrlSet) {
      endpoints.push({ kind: "vercel", getUrl: "/api/cloud-sync", postUrl: "/api/cloud-sync" });
    }

    const snapshot = pullOnly ? null : this.collectFullWorkspaceSnapshot();

    for (const ep of endpoints) {
      try {
        const res = await fetch(pullOnly ? ep.getUrl : ep.postUrl, {
          method: pullOnly ? "GET" : "POST",
          headers: pullOnly ? undefined : { "Content-Type": "application/json" },
          body: pullOnly ? undefined : JSON.stringify(snapshot)
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (ep.kind === "vercel" && data && data.configured === false) {
          continue;
        }
        await this.applyCloudWorkspaceSnapshot(data);
        if (data.server_time) this.setLastSyncTime(data.server_time);
        this.cloudConnected = true;
        this.serverReachable = true;
        await this.refreshSyncStatusUI();
        return true;
      } catch (e) {
        // Try next endpoint
      }
    }

    this.cloudConnected = false;
    await this.refreshSyncStatusUI();
    return false;
  }

  bindUI() {
    const pill = document.getElementById("sync-status-pill");
    const authPill = document.getElementById("auth-cloud-pill");
    const modal = document.getElementById("modal-sync-status");
    const apiInput = document.getElementById("sync-api-url-input");
    const btnSyncNow = document.getElementById("btn-sync-now");

    const openModal = async () => {
      if (apiInput) apiInput.value = this.hasCustomApiUrl() ? this.getApiBaseUrl() : (this.isLocalHostEnv() ? this.DEFAULT_API_URL : "");
      await this.renderSyncQueueModal();
      if (modal) modal.classList.add("active");
    };

    pill?.addEventListener("click", openModal);
    authPill?.addEventListener("click", openModal);

    btnSyncNow?.addEventListener("click", async () => {
      if (apiInput) {
        const val = apiInput.value.trim().replace(/\/+$/, "");
        if (val) {
          this.setApiBaseUrl(val);
        } else {
          localStorage.removeItem(this.API_BASE_KEY);
        }
      }
      await this.syncNow({ manual: true });
      await this.renderSyncQueueModal();
    });
  }

  async hydrateLocalProductsFromStore() {
    if (!this.db || !window.appStore) return;
    const storeProducts = window.appStore.getProducts() || [];
    if (storeProducts.length === 0) return;

    const existing = await this.db.products.toArray();
    const existingBySku = new Map(existing.map(p => [p.sku, p]));
    const toPut = [];
    const now = new Date().toISOString();

    for (const sp of storeProducts) {
      if (!sp.sku) continue;
      if (!existingBySku.has(sp.sku)) {
        toPut.push({
          sku: sp.sku,
          name: sp.name,
          stock_quantity: Math.max(0, Number(sp.stock || 0)),
          updated_at: now
        });
      }
    }
    if (toPut.length > 0) {
      await this.db.products.bulkPut(toPut);
    }
  }

  async upsertProductCache(product) {
    if (!this.db || !product || !product.sku) return;
    await this.db.products.put({
      sku: product.sku,
      name: product.name,
      stock_quantity: Math.max(0, Number(product.stock_quantity !== undefined ? product.stock_quantity : product.stock || 0)),
      updated_at: product.updated_at || new Date().toISOString()
    });
    await this.refreshSyncStatusUI();
  }

  async ensureProductOnServer(product) {
    if (!navigator.onLine || !product || !product.sku) return;
    try {
      await fetch(`${this.getApiBaseUrl()}/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku: product.sku,
          name: product.name,
          stock_quantity: Math.max(0, Number(product.stock || 0))
        })
      });
    } catch (e) {
      // Non-fatal when backend is offline
    }
  }

  async searchProductsOffline(query = "") {
    if (!this.db) return [];
    const q = query.trim().toLowerCase();
    const all = await this.db.products.toArray();
    if (!q) return all;
    return all.filter(p =>
      (p.sku || "").toLowerCase().includes(q) ||
      (p.name || "").toLowerCase().includes(q)
    );
  }

  /**
   * Optimistic UI workflow: update local IndexedDB products cache immediately
   * and enqueue an idempotent event into pending_sync.
   */
  async recordStockMovement({ sku, name = "", movement_type, quantity_delta, reason = "" }) {
    if (!this.db || !sku || !quantity_delta) return null;

    const cleanSku = String(sku).trim();
    const delta = parseInt(quantity_delta, 10);
    if (!delta) return null;

    const now = new Date().toISOString();
    const event = {
      client_event_id: this.generateEventUUID(),
      sku: cleanSku,
      movement_type: movement_type || (delta > 0 ? "IN" : "OUT"),
      quantity_delta: delta,
      reason: String(reason || "").slice(0, 200),
      timestamp: now,
      status: "pending"
    };

    await this.db.transaction("rw", this.db.products, this.db.pending_sync, async () => {
      const existing = await this.db.products.get(cleanSku);
      const storeProd = !existing && window.appStore
        ? window.appStore.getProducts().find(p => p.sku === cleanSku)
        : null;
      const baseStock = existing
        ? Number(existing.stock_quantity || 0)
        : Number(storeProd ? storeProd.stock : 0);

      await this.db.products.put({
        sku: cleanSku,
        name: (existing && existing.name) || name || (storeProd && storeProd.name) || cleanSku,
        stock_quantity: Math.max(0, baseStock + delta),
        updated_at: now
      });

      await this.db.pending_sync.put(event);
    });

    await this.refreshSyncStatusUI();
    if (navigator.onLine) {
      this.syncNow();
    }
    return event;
  }

  async syncNow({ manual = false } = {}) {
    if (!this.db || this.isSyncing) return;
    if (!navigator.onLine) {
      this.serverReachable = false;
      await this.refreshSyncStatusUI();
      return;
    }

    this.isSyncing = true;
    await this.refreshSyncStatusUI();

    const apiBase = this.getApiBaseUrl();
    let conflictCount = 0;

    try {
      // 1. Push local pending movements sorted chronologically
      const allQueued = await this.db.pending_sync.orderBy("timestamp").toArray();
      const pushable = allQueued.filter(ev => ev.status === "pending" || ev.status === "error");

      if (pushable.length > 0) {
        const res = await fetch(`${apiBase}/stock-movements/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ movements: pushable })
        });
        if (!res.ok) {
          throw new Error(`Sync push failed (HTTP ${res.status})`);
        }

        const data = await res.json();
        const results = Array.isArray(data.results) ? data.results : [];

        for (const item of results) {
          if (item.status === "applied" || item.status === "duplicate_ignored") {
            await this.db.pending_sync.delete(item.client_event_id);
          } else if (item.status === "conflict_insufficient_stock") {
            conflictCount++;
            await this.db.pending_sync.update(item.client_event_id, {
              status: "conflict_insufficient_stock",
              available_stock: item.available_stock,
              detail: item.detail || "Insufficient server stock"
            });
          } else {
            await this.db.pending_sync.update(item.client_event_id, {
              status: "error",
              detail: item.detail || "Sync error"
            });
          }
        }
      }

      // 2. Pull incremental server product updates
      const since = this.getLastSyncTime();
      const url = since
        ? `${apiBase}/products?since=${encodeURIComponent(since)}`
        : `${apiBase}/products`;

      const pullRes = await fetch(url);
      if (!pullRes.ok) {
        throw new Error(`Product pull failed (HTTP ${pullRes.status})`);
      }

      const pullData = await pullRes.json();
      const serverProducts = Array.isArray(pullData.products)
        ? pullData.products
        : (Array.isArray(pullData) ? pullData : []);

      if (serverProducts.length > 0) {
        const unresolved = await this.db.pending_sync.toArray();
        const unresolvedSkus = new Set(unresolved.map(u => u.sku));

        const cacheBatch = serverProducts.map(sp => ({
          sku: sp.sku,
          name: sp.name,
          stock_quantity: Number(sp.stock_quantity || 0),
          updated_at: sp.updated_at
        }));
        await this.db.products.bulkPut(cacheBatch);

        this.reconcileStoreProducts(serverProducts, unresolvedSkus);
      }

      if (pullData.server_time) {
        this.setLastSyncTime(pullData.server_time);
      }

      // 3. Connect & sync Developer Vault + full Cloud Workspace state across devices
      await this.syncDeveloperVault();
      await this.syncCloudWorkspace({ pullOnly: false });

      this.serverReachable = true;

      if (conflictCount > 0 && window.notifications) {
        window.notifications.warning(
          "Sync Conflict Detected",
          `${conflictCount} offline stock movement(s) exceeded server stock. Click Sync Status to review.`
        );
      } else if (manual && window.notifications) {
        window.notifications.success("Sync Complete", "Local IndexedDB cache and PostgreSQL backend are in sync.");
      }
    } catch (err) {
      this.serverReachable = false;
      if (manual && window.notifications) {
        window.notifications.warning("Sync Deferred", `Backend unavailable at ${apiBase}. Changes remain safely queued offline.`);
      }
    } finally {
      this.isSyncing = false;
      await this.refreshSyncStatusUI();
      if (document.getElementById("modal-sync-status")?.classList.contains("active")) {
        await this.renderSyncQueueModal();
      }
    }
  }

  reconcileStoreProducts(serverProducts, unresolvedSkus) {
    if (!window.appStore) return;
    const localProducts = window.appStore.getProducts();
    let modified = false;

    for (const sp of serverProducts) {
      if (unresolvedSkus.has(sp.sku)) continue;
      const idx = localProducts.findIndex(lp => lp.sku === sp.sku);
      if (idx !== -1 && Number(localProducts[idx].stock) !== Number(sp.stock_quantity)) {
        localProducts[idx].stock = Number(sp.stock_quantity);
        modified = true;
      }
    }

    if (modified) {
      localStorage.setItem(window.appStore.STORAGE_KEYS.PRODUCTS, JSON.stringify(localProducts));
      window.appStore.emit("products:updated", localProducts);
    }
  }

  async resolveConflictEvent(clientEventId) {
    if (!this.db) return;
    await this.db.pending_sync.delete(clientEventId);
    await this.refreshSyncStatusUI();
    await this.renderSyncQueueModal();
    if (navigator.onLine) await this.syncNow();
  }

  async getQueueStats() {
    if (!this.db) return { pending: 0, conflicts: 0, cachedProducts: 0, items: [] };
    const [items, cachedProducts] = await Promise.all([
      this.db.pending_sync.orderBy("timestamp").toArray(),
      this.db.products.count()
    ]);
    const conflicts = items.filter(i => i.status === "conflict_insufficient_stock").length;
    const pending = items.filter(i => i.status !== "conflict_insufficient_stock").length;
    return { pending, conflicts, total: items.length, cachedProducts, items };
  }

  async refreshSyncStatusUI() {
    const pill = document.getElementById("sync-status-pill");
    const dot = document.getElementById("sync-status-dot");
    const text = document.getElementById("sync-status-text");
    const badge = document.getElementById("sync-pending-badge");
    const authPill = document.getElementById("auth-cloud-pill");
    const authDot = document.getElementById("auth-cloud-dot");
    const authText = document.getElementById("auth-cloud-text");

    const stats = await this.getQueueStats();
    const online = navigator.onLine;

    let label = "Online";
    let modeClass = "";
    if (this.isSyncing) {
      label = "Syncing...";
      modeClass = "is-syncing";
    } else if (!online) {
      label = "Offline";
      modeClass = "is-offline";
    } else if (stats.conflicts > 0) {
      label = "Sync Conflict";
      modeClass = "is-conflict";
    } else if (this.cloudConnected) {
      label = "Cloud Synced";
    } else if (!this.serverReachable && stats.pending > 0) {
      label = "API Queued";
      modeClass = "is-offline";
    } else {
      label = "Local Mode";
      modeClass = "is-offline";
    }

    if (pill && dot && text && badge) {
      pill.classList.remove("is-offline", "is-syncing", "is-conflict");
      if (modeClass) pill.classList.add(modeClass);
      text.textContent = label;
      const totalUnsynced = stats.total;
      if (totalUnsynced > 0) {
        badge.textContent = String(totalUnsynced);
        badge.style.display = "inline-flex";
      } else {
        badge.style.display = "none";
      }
    }

    if (authPill && authDot && authText) {
      authPill.classList.remove("is-offline", "is-syncing", "is-conflict");
      if (modeClass) authPill.classList.add(modeClass);
      authText.textContent = this.cloudConnected ? "Cloud Synced" : (online ? "Connect Cloud Sync" : "Offline");
    }
  }

  escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async renderSyncQueueModal() {
    const stats = await this.getQueueStats();
    const stateEl = document.getElementById("sync-modal-conn-state");
    const lastEl = document.getElementById("sync-modal-last-time");
    const cachedEl = document.getElementById("sync-modal-cached-count");
    const tbody = document.getElementById("sync-queue-body");

    if (stateEl) {
      stateEl.textContent = navigator.onLine
        ? (this.cloudConnected ? "Cloud Synced" : (this.serverReachable ? "Online (Connected)" : "Local Mode Only"))
        : "Offline";
    }
    if (lastEl) {
      const ls = this.getLastSyncTime();
      lastEl.textContent = ls ? new Date(ls).toLocaleString() : "Not synced yet";
    }
    if (cachedEl) cachedEl.textContent = `${stats.cachedProducts} SKUs`;

    if (!tbody) return;
    if (stats.items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:1.5rem;color:var(--text-muted);">No pending or conflicted stock movements in IndexedDB queue.</td></tr>`;
      return;
    }

    tbody.innerHTML = stats.items.map(ev => {
      const isConflict = ev.status === "conflict_insufficient_stock";
      const badgeCls = isConflict ? "badge-danger" : (ev.status === "error" ? "badge-warning" : "badge-secondary");
      const safeId = this.escapeHtml(ev.client_event_id);
      return `
        <tr>
          <td style="font-family:var(--font-mono);font-size:0.75rem;">${this.escapeHtml(ev.sku)}</td>
          <td>${this.escapeHtml(ev.movement_type)} (${ev.quantity_delta > 0 ? "+" : ""}${Number(ev.quantity_delta)})</td>
          <td><span class="badge ${badgeCls}">${this.escapeHtml(ev.status)}</span>${ev.detail ? `<div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px;">${this.escapeHtml(ev.detail)}</div>` : ""}</td>
          <td style="font-size:0.74rem;color:var(--text-muted);">${new Date(ev.timestamp).toLocaleString()}</td>
          <td>
            <button type="button" class="btn btn-outline-danger btn-sm" onclick="syncManager.resolveConflictEvent('${safeId}')">Dismiss</button>
          </td>
        </tr>
      `;
    }).join("");
  }
}

window.syncManager = new OfflineSyncManager();
