/**
 * ApexFlow Authentication, One-Time Developer Setup, Gmail Recovery & Developer Storage Vault
 */

class AuthManager {
  constructor() {
    this.VAULT_KEY = "apex_dev_vault_v1";
    this.SESSION_KEY = "apex_auth_session_v1";
    this.RECOVERY_EMAIL = "aatt46769@gmail.com";
    this.DEFAULT_EMAILJS = {
      serviceId: "service_nfs7ikt",
      templateId: "template_4zx1llv",
      userTemplateId: "",
      publicKey: "zYLWoKFTyuJwJ-jA5"
    };
    this.MAX_JSON_SNAPSHOTS = 10;
    this.selectedUserIds = new Set();
    this.userStatusFilter = "all";
    this.vaultChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("apex_vault_sync") : null;
    this.ensureVault();
  }

  defaultVault() {
    return {
      developer: {
        isConfigured: false,
        developerId: "",
        name: "Developer",
        recoveryEmail: this.RECOVERY_EMAIL,
        pendingUniqueId: null,
        pendingExpiresAt: 0,
        lastSearchQuery: "",
        deletedUserIds: [],
        autoEmailUserTxns: true,
        emailjs: { ...this.DEFAULT_EMAILJS }
      },
      users: [],
      transactionCopies: [],
      jsonSnapshots: [],
      activityLog: []
    };
  }

  getVault() {
    try {
      const raw = localStorage.getItem(this.VAULT_KEY);
      if (!raw) return this.defaultVault();
      const parsed = JSON.parse(raw);
      const def = this.defaultVault();
      const dev = { ...def.developer, ...(parsed.developer || {}) };
      dev.recoveryEmail = this.RECOVERY_EMAIL;
      const savedEjs = dev.emailjs || {};
      dev.emailjs = {
        serviceId: savedEjs.serviceId || this.DEFAULT_EMAILJS.serviceId,
        templateId: savedEjs.templateId || this.DEFAULT_EMAILJS.templateId,
        userTemplateId: savedEjs.userTemplateId || this.DEFAULT_EMAILJS.userTemplateId || "",
        publicKey: savedEjs.publicKey || this.DEFAULT_EMAILJS.publicKey
      };
      return {
        developer: dev,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        transactionCopies: Array.isArray(parsed.transactionCopies) ? parsed.transactionCopies : [],
        jsonSnapshots: Array.isArray(parsed.jsonSnapshots) ? parsed.jsonSnapshots : [],
        activityLog: Array.isArray(parsed.activityLog) ? parsed.activityLog : []
      };
    } catch (e) {
      return this.defaultVault();
    }
  }

  saveVault(vault, { skipBroadcast = false, skipIndexedDb = false, skipServerSync = false } = {}) {
    let persisted = false;
    try {
      localStorage.setItem(this.VAULT_KEY, JSON.stringify(vault));
      persisted = true;
    } catch (e) {
      const limits = [5, 2, 1, 0];
      for (const keep of limits) {
        try {
          if (vault.jsonSnapshots && vault.jsonSnapshots.length > keep) {
            vault.jsonSnapshots = vault.jsonSnapshots.slice(0, keep);
          }
          localStorage.setItem(this.VAULT_KEY, JSON.stringify(vault));
          persisted = true;
          break;
        } catch (innerErr) {
          // Try smaller snapshot retention to preserve users, transactions & activityLog
        }
      }
      if (!persisted) console.error("Failed to persist developer vault:", e);
    }

    if (!skipIndexedDb && window.syncManager && typeof window.syncManager.saveVaultToIndexedDB === "function") {
      window.syncManager.saveVaultToIndexedDB(vault);
    }
    if (!skipBroadcast && this.vaultChannel) {
      try { this.vaultChannel.postMessage({ type: "vault:updated", at: Date.now() }); } catch (e) { }
    }
    if (!skipServerSync && navigator.onLine && window.syncManager) {
      if (typeof window.syncManager.syncDeveloperVault === "function") {
        window.syncManager.syncDeveloperVault();
      }
      if (typeof window.syncManager.scheduleCloudPush === "function") {
        window.syncManager.scheduleCloudPush();
      }
    }
  }

  logDeveloperActivity(action, summary, meta = {}, existingVault = null) {
    const vault = existingVault || this.getVault();
    const session = this.getSession();
    const devId = (session && session.role === "developer" ? session.id : "") || vault.developer.developerId || "";
    const entry = {
      id: "ACT-" + Date.now() + "-" + Math.floor(100 + Math.random() * 900),
      timestamp: new Date().toISOString(),
      developerId: devId,
      action,
      summary,
      meta: meta || {}
    };
    if (!Array.isArray(vault.activityLog)) vault.activityLog = [];
    vault.activityLog.unshift(entry);
    if (vault.activityLog.length > 200) {
      vault.activityLog = vault.activityLog.slice(0, 200);
    }
    if (!existingVault) {
      this.saveVault(vault);
    }
    return entry;
  }

  mergeExternalVault(extVault, { skipServerSync = false } = {}) {
    if (!extVault || typeof extVault !== "object") return false;
    const local = this.getVault();
    let changed = false;

    const extMeta = extVault.developerMeta || {};
    if (extMeta && typeof extMeta === "object") {
      if (extMeta.isConfigured && !local.developer.isConfigured) {
        local.developer.isConfigured = true;
        changed = true;
      }
      if (extMeta.developerId && !local.developer.developerId) {
        local.developer.developerId = extMeta.developerId;
        changed = true;
      }
      if (extMeta.lastSearchQuery && !local.developer.lastSearchQuery) {
        local.developer.lastSearchQuery = extMeta.lastSearchQuery;
        changed = true;
      }
      if (Array.isArray(extMeta.deletedUserIds) && extMeta.deletedUserIds.length > 0) {
        const mergedDel = Array.from(new Set([...(local.developer.deletedUserIds || []), ...extMeta.deletedUserIds].map(id => String(id).toUpperCase())));
        if (mergedDel.length !== (local.developer.deletedUserIds || []).length) {
          local.developer.deletedUserIds = mergedDel;
          local.users = local.users.filter(u => !mergedDel.includes(String(u.uniqueId || "").toUpperCase()));
          changed = true;
        }
      }
    }

    const deletedSet = new Set((local.developer.deletedUserIds || []).map(id => String(id).toUpperCase()));
    const extUsers = Array.isArray(extVault.users) ? extVault.users : [];
    const localUserMap = new Map(local.users.map(u => [(u.uniqueId || "").toUpperCase(), u]));
    const userUpdatedMs = (u) => {
      const raw = (u && (u.statusUpdatedAt || u.permittedAt || u.createdAt)) || "";
      const ms = Date.parse(raw);
      return Number.isFinite(ms) ? ms : 0;
    };
    for (const eu of extUsers) {
      const uid = (eu.uniqueId || "").toUpperCase();
      if (!uid || deletedSet.has(uid)) continue;
      const existing = localUserMap.get(uid);
      if (!existing) {
        local.users.unshift(eu);
        localUserMap.set(uid, eu);
        changed = true;
      } else {
        const localTs = userUpdatedMs(existing);
        const extTs = userUpdatedMs(eu);
        const existingRank = existing.status === "pending" ? 0 : 1;
        const extRank = eu.status === "pending" ? 0 : 1;
        const extStatusWins = extTs > localTs || (extTs === localTs && extRank > existingRank);
        if (extStatusWins || (eu.lastLoginAt && (!existing.lastLoginAt || eu.lastLoginAt > existing.lastLoginAt))) {
          Object.assign(existing, {
            ...existing,
            status: extStatusWins ? eu.status : existing.status,
            statusUpdatedAt: extStatusWins ? (eu.statusUpdatedAt || eu.permittedAt || eu.createdAt || existing.statusUpdatedAt) : existing.statusUpdatedAt,
            permittedAt: eu.permittedAt || existing.permittedAt,
            lastLoginAt: (eu.lastLoginAt && (!existing.lastLoginAt || eu.lastLoginAt > existing.lastLoginAt)) ? eu.lastLoginAt : existing.lastLoginAt,
            email: existing.email || eu.email || "",
            passwordHash: existing.passwordHash || eu.passwordHash || ""
          });
          changed = true;
        }
      }
    }

    const extCopies = Array.isArray(extVault.transactionCopies) ? extVault.transactionCopies : [];
    const copyKeys = new Set(local.transactionCopies.map(c => c.copyId || `${c.eventType}:${c.invoiceNumber}`));
    for (const ec of extCopies) {
      const key = ec.copyId || `${ec.eventType}:${ec.invoiceNumber}`;
      if (key && !copyKeys.has(key)) {
        local.transactionCopies.push(ec);
        copyKeys.add(key);
        changed = true;
      }
    }
    local.transactionCopies.sort((a, b) => new Date(b.copiedAt || 0) - new Date(a.copiedAt || 0));

    const extLogs = Array.isArray(extVault.activityLog) ? extVault.activityLog : [];
    const logIds = new Set((local.activityLog || []).map(a => a.id));
    for (const ea of extLogs) {
      if (ea && ea.id && !logIds.has(ea.id)) {
        local.activityLog.push(ea);
        logIds.add(ea.id);
        changed = true;
      }
    }
    local.activityLog.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
    if (local.activityLog.length > 200) local.activityLog = local.activityLog.slice(0, 200);

    if (changed) {
      this.saveVault(local, { skipBroadcast: true, skipServerSync });
      if (this.isDeveloper()) this.renderDeveloperConsole();
    }
    return changed;
  }

  ensureVault() {
    if (!localStorage.getItem(this.VAULT_KEY)) {
      this.saveVault(this.defaultVault());
    }
  }

  async hashSecret(text) {
    const str = String(text || "");
    if (window.crypto && window.crypto.subtle) {
      try {
        const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
      } catch (e) {
        // Fallback below for restricted contexts
      }
    }
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return "fnv1a-" + (h >>> 0).toString(16);
  }

  getSession() {
    try {
      if (localStorage.getItem(this.SESSION_KEY)) {
        localStorage.removeItem(this.SESSION_KEY);
      }
      const raw = sessionStorage.getItem(this.SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw);
      if (!session || !session.role) return null;

      if (session.role === "user") {
        const vault = this.getVault();
        const user = vault.users.find(u => u.uniqueId === session.id);
        if (!user || user.status !== "permitted") {
          sessionStorage.removeItem(this.SESSION_KEY);
          return null;
        }
        session.name = user.name;
      } else if (session.role === "developer") {
        const vault = this.getVault();
        if (!vault.developer.isConfigured || (session.id || "").toUpperCase() !== (vault.developer.developerId || "").toUpperCase()) {
          sessionStorage.removeItem(this.SESSION_KEY);
          return null;
        }
      }
      return session;
    } catch (e) {
      return null;
    }
  }

  setSession(session) {
    sessionStorage.setItem(this.SESSION_KEY, JSON.stringify(session));
    localStorage.removeItem(this.SESSION_KEY);
    this.applyRoleBarrier();
  }

  logout() {
    const curr = this.getSession();
    if (curr && curr.role === "developer") {
      this.logDeveloperActivity("DEVELOPER_LOGOUT", `Developer (${curr.id}) signed out of Developer Vault.`);
    }
    sessionStorage.removeItem(this.SESSION_KEY);
    localStorage.removeItem(this.SESSION_KEY);
    this.showAuthGate();
  }

  isLoggedIn() {
    return !!this.getSession();
  }

  isDeveloper() {
    const s = this.getSession();
    return !!s && s.role === "developer";
  }

  hasPermission(perm) {
    const s = this.getSession();
    if (!s) return false;
    if (s.role === "developer") return true;
    // Users have access to all operational features & transaction history + JSON, EXCEPT the Developer section
    if (perm === "developer") return false;
    return true;
  }

  requireDeveloper(actionName = "accessing the Developer section") {
    if (this.isDeveloper()) return true;
    if (window.notifications) {
      window.notifications.danger("Developer Only", `Blocked: Only the Developer has permission for ${actionName}.`);
    }
    return false;
  }

  requirePermission(perm, actionName = "this action") {
    if (this.hasPermission(perm)) return true;
    return this.requireDeveloper(actionName);
  }

  randomToken(length = 6) {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let out = "";
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(length);
      window.crypto.getRandomValues(arr);
      for (let i = 0; i < length; i++) out += chars[arr[i] % chars.length];
    } else {
      for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  generateUniqueDeveloperId() {
    return `DEV-${this.randomToken(6)}`;
  }

  generateUniqueUserId() {
    const vault = this.getVault();
    let id = "";
    do {
      id = `USR-${this.randomToken(6)}`;
    } while (vault.users.some(u => u.uniqueId === id));
    return id;
  }

  generateRecoveryCode() {
    const digits = "0123456789";
    let otp = "";
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(6);
      window.crypto.getRandomValues(arr);
      for (let i = 0; i < 6; i++) otp += digits[arr[i] % 10];
    } else {
      for (let i = 0; i < 6; i++) otp += digits[Math.floor(Math.random() * 10)];
    }
    return otp;
  }

  async sendDeveloperUniqueId(emailInput) {
    const cleanEmail = (emailInput || "").trim().toLowerCase();
    if (!cleanEmail) {
      return { ok: false, error: "Please enter the Developer Email ID." };
    }
    if (cleanEmail !== this.RECOVERY_EMAIL.toLowerCase()) {
      return { ok: false, error: "Entered email does not match the authorized Developer Email ID." };
    }

    const vault = this.getVault();
    const ejs = vault.developer.emailjs || {};
    if (!this.isEmailJsConfigured(ejs)) {
      return { ok: false, error: "Email delivery service is not configured." };
    }

    const uniqueId = this.generateUniqueDeveloperId();
    try {
      await this.sendViaEmailJs(ejs, this.buildEmailJsParams(uniqueId, this.RECOVERY_EMAIL, {
        toName: "Developer",
        uniqueId,
        message: `Your ApexFlow Developer Unique ID is: ${uniqueId} (valid for 10 minutes).`
      }));
      vault.developer.pendingUniqueId = uniqueId;
      vault.developer.pendingExpiresAt = Date.now() + 10 * 60 * 1000;
      this.saveVault(vault);
      return { ok: true, emailed: true };
    } catch (err) {
      return { ok: false, error: `Email delivery failed: ${err.message || err.text || "Could not send Unique ID to Developer email."}` };
    }
  }

  verifyDeveloperUniqueId(uniqueIdInput) {
    const vault = this.getVault();
    const normalize = s => String(s || "").trim().toUpperCase().replace(/\s+/g, "");
    const bare = s => s.replace(/^DEV-/, "");
    const cleanInput = normalize(uniqueIdInput);
    const storedId = normalize(vault.developer.pendingUniqueId);

    if (!storedId) {
      return { ok: false, error: "Request a Unique ID with your Developer Email ID first." };
    }
    if (!cleanInput || (cleanInput !== storedId && bare(cleanInput) !== bare(storedId))) {
      return { ok: false, error: "Invalid Unique ID. Check the Unique ID sent to your Developer email." };
    }
    if (Date.now() > (vault.developer.pendingExpiresAt || 0)) {
      return { ok: false, error: "Unique ID expired (10 min limit). Send a new Unique ID to your email." };
    }

    vault.developer.isConfigured = true;
    vault.developer.developerId = storedId;
    vault.developer.pendingUniqueId = null;
    vault.developer.pendingExpiresAt = 0;
    this.logDeveloperActivity("DEVELOPER_LOGIN", `Developer signed in to Developer Vault (${storedId}).`, { developerId: storedId }, vault);
    this.saveVault(vault);

    this.setSession({
      role: "developer",
      id: storedId,
      name: "Developer",
      loginAt: new Date().toISOString()
    });
    return { ok: true, developerId: storedId };
  }

  isEmailJsConfigured(ejs = this.getVault().developer.emailjs) {
    return !!(ejs && ejs.serviceId && ejs.templateId && ejs.publicKey);
  }

  buildEmailJsParams(code, targetEmail, extra = {}) {
    const recipientEmail = (targetEmail || "").trim();
    if (!recipientEmail) {
      throw new Error("Recipient email address is required.");
    }
    return {
      to_email: recipientEmail,
      email: recipientEmail,
      user_email: recipientEmail,
      to: recipientEmail,
      recipient: recipientEmail,
      to_address: recipientEmail,
      email_to: recipientEmail,
      reply_to: recipientEmail,
      to_name: extra.toName || "Developer",
      unique_id: extra.uniqueId || "",
      user_id: extra.uniqueId || "",
      recovery_code: code,
      code: code,
      passcode: code,
      otp: code,
      message: extra.message || `Your ApexFlow Unique ID is: ${code} (valid for 10 minutes).`,
      app_name: "ApexFlow",
      expires_minutes: "10",
      time: "10 minutes"
    };
  }

  async sendViaEmailJs(ejs, templateParams) {
    const res = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service_id: ejs.serviceId,
        template_id: ejs.templateId,
        user_id: ejs.publicKey,
        template_params: templateParams
      })
    });
    if (res.ok) return;

    const restErr = await res.text();
    if (window.emailjs && typeof window.emailjs.send === "function") {
      try {
        await window.emailjs.send(ejs.serviceId, ejs.templateId, templateParams, { publicKey: ejs.publicKey });
        return;
      } catch (sdkErr) {
        throw new Error(sdkErr?.text || sdkErr?.message || restErr || `HTTP ${res.status}`);
      }
    }
    throw new Error(restErr || `HTTP ${res.status}`);
  }

  async loginUser({ uniqueId, email = "", password = "" }) {
    const cleanId = (uniqueId || "").trim().toUpperCase().replace(/\s+/g, "");
    const cleanEmail = (email || "").trim().toLowerCase();
    if (!cleanId) return { ok: false, error: "Please enter your Unique User ID." };
    if (!cleanEmail) return { ok: false, error: "Please enter your Email ID." };

    if (window.syncManager && typeof window.syncManager.pullCloudBeforeAuth === "function" && navigator.onLine) {
      await window.syncManager.pullCloudBeforeAuth();
    }

    const vault = this.getVault();
    const user = vault.users.find(u => u.uniqueId.toUpperCase() === cleanId);
    if (!user) {
      return { ok: false, error: `Unique ID "${cleanId}" was not found. Request access or contact the Developer.` };
    }
    if (user.status === "pending") {
      return { ok: false, error: `Unique ID "${cleanId}" is waiting for Developer permission.` };
    }
    if (user.status === "revoked") {
      return { ok: false, error: `Unique ID "${cleanId}" has been revoked by the Developer.` };
    }

    if (user.email) {
      if (user.email.toLowerCase() !== cleanEmail) {
        return { ok: false, error: "Email ID does not match this Unique User ID." };
      }
    } else {
      if (vault.users.some(u => u.uniqueId !== user.uniqueId && (u.email || "").toLowerCase() === cleanEmail)) {
        return { ok: false, error: "This Email ID is already registered to another user." };
      }
      user.email = cleanEmail;
    }

    if (user.passwordHash) {
      const hash = await this.hashSecret(password || "");
      if (hash !== user.passwordHash) {
        return { ok: false, error: "Incorrect password for this Unique ID." };
      }
    } else if (user.passcode) {
      if (user.passcode !== password) {
        return { ok: false, error: "Incorrect password/passcode for this Unique ID." };
      }
      user.passwordHash = await this.hashSecret(password);
      delete user.passcode;
    } else {
      if (!password || password.length < 4) {
        return { ok: false, error: "Please set a password (min 4 characters) for your first sign-in." };
      }
      user.passwordHash = await this.hashSecret(password);
    }

    user.lastLoginAt = new Date().toISOString();
    this.saveVault(vault);

    this.setSession({
      role: "user",
      id: user.uniqueId,
      name: user.name,
      email: user.email,
      loginAt: new Date().toISOString()
    });
    return { ok: true, user };
  }

  async sendUserRecoveryCode(emailInput) {
    const cleanEmail = (emailInput || "").trim().toLowerCase();
    if (!cleanEmail) return { ok: false, error: "Please enter your registered Email ID." };

    if (window.syncManager && typeof window.syncManager.pullCloudBeforeAuth === "function" && navigator.onLine) {
      await window.syncManager.pullCloudBeforeAuth();
    }

    const vault = this.getVault();
    const user = vault.users.find(u => (u.email || "").toLowerCase() === cleanEmail);
    if (!user) {
      return { ok: false, error: "No user account found for this Email ID." };
    }
    if (user.status === "pending") {
      return { ok: false, error: "Your account is waiting for Developer permission." };
    }
    if (user.status === "revoked") {
      return { ok: false, error: "Access for this account has been revoked by the Developer." };
    }

    const ejs = vault.developer.emailjs || {};
    if (!this.isEmailJsConfigured(ejs)) {
      return { ok: false, error: "EmailJS relay is not configured by the Developer yet." };
    }

    const userEmail = (user.email || cleanEmail || "").trim().toLowerCase();
    if (!userEmail) {
      return { ok: false, error: "No Email ID is saved on this user account." };
    }

    const userEjs = {
      ...ejs,
      templateId: (ejs.userTemplateId || ejs.templateId || "").trim()
    };

    const code = this.generateRecoveryCode();
    try {
      await this.sendViaEmailJs(userEjs, this.buildEmailJsParams(code, userEmail, {
        toName: user.name,
        uniqueId: user.uniqueId,
        message: `Your ApexFlow Unique User ID is: ${user.uniqueId} | One-time recovery code: ${code} (valid for 10 minutes).`
      }));
      user.recoveryCode = code;
      user.recoveryExpiresAt = Date.now() + 10 * 60 * 1000;
      this.saveVault(vault);
      return { ok: true, emailed: true, sentTo: userEmail };
    } catch (err) {
      return { ok: false, error: `EmailJS delivery failed: ${err.message || err.text || "Could not send recovery email."}` };
    }
  }

  async resetUserPassword({ email, code, newUniqueId = "", newPassword, confirmPassword }) {
    const cleanEmail = (email || "").trim().toLowerCase();
    const vault = this.getVault();
    const user = vault.users.find(u => (u.email || "").toLowerCase() === cleanEmail);
    if (!user || user.status !== "permitted") {
      return { ok: false, error: "Permitted user account not found for this email." };
    }
    const normalizeCode = s => String(s || "").trim().toUpperCase().replace(/\s+/g, "").replace(/^REC-/, "");
    const cleanCode = normalizeCode(code);
    const storedCode = normalizeCode(user.recoveryCode);
    if (!storedCode || cleanCode !== storedCode) {
      return { ok: false, error: "Invalid recovery code. Check the 6-digit code sent to your email." };
    }
    if (Date.now() > user.recoveryExpiresAt) {
      return { ok: false, error: "Recovery code expired (10 min limit). Request a new code." };
    }
    const cleanNewId = (newUniqueId || "").trim().toUpperCase().replace(/\s+/g, "");
    if (cleanNewId) {
      if (cleanNewId.length < 3) {
        return { ok: false, error: "New Unique User ID must be at least 3 characters." };
      }
      if (vault.users.some(u => u.id !== user.id && u.uniqueId.toUpperCase() === cleanNewId)) {
        return { ok: false, error: `Unique ID "${cleanNewId}" is already assigned to another user.` };
      }
      user.uniqueId = cleanNewId;
    }
    if (!newPassword || newPassword.length < 4) {
      return { ok: false, error: "New Password must be at least 4 characters." };
    }
    if (newPassword !== confirmPassword) {
      return { ok: false, error: "Passwords do not match." };
    }

    user.passwordHash = await this.hashSecret(newPassword);
    delete user.passcode;
    user.recoveryCode = null;
    user.recoveryExpiresAt = 0;
    user.lastLoginAt = new Date().toISOString();
    this.saveVault(vault);

    this.setSession({
      role: "user",
      id: user.uniqueId,
      name: user.name,
      email: user.email,
      loginAt: new Date().toISOString()
    });
    return { ok: true, user };
  }

  async requestUserAccess({ name, email = "", password = "", notes = "" }) {
    const cleanName = (name || "").trim();
    const cleanEmail = (email || "").trim().toLowerCase();
    if (!cleanName) return { ok: false, error: "Please enter your full name." };
    if (!cleanEmail) return { ok: false, error: "Please enter your Email ID." };
    if (window.syncManager && typeof window.syncManager.pullCloudBeforeAuth === "function" && navigator.onLine) {
      await window.syncManager.pullCloudBeforeAuth();
    }
    const vault = this.getVault();
    const existing = vault.users.find(u => (u.email || "").toLowerCase() === cleanEmail);
    if (existing) {
      if (existing.status === "pending") return { ok: false, error: "An access request for this Email ID is already pending Developer permission." };
      if (existing.status === "permitted") return { ok: false, error: "This Email ID already has a permitted account. Use Forgot Password / Unique ID if needed." };
      return { ok: false, error: "Access for this Email ID has been revoked by the Developer." };
    }
    const now = new Date().toISOString();
    const uniqueId = this.generateUniqueUserId();
    const passwordHash = password && password.trim() ? await this.hashSecret(password.trim()) : "";
    const record = {
      id: "u-" + Date.now() + "-" + this.randomToken(4),
      uniqueId,
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      status: "pending",
      notes: notes.trim(),
      createdAt: now,
      permittedAt: null,
      statusUpdatedAt: now,
      lastLoginAt: null
    };
    if (!Array.isArray(vault.developer.deletedUserIds)) vault.developer.deletedUserIds = [];
    vault.developer.deletedUserIds = vault.developer.deletedUserIds.filter(id => id !== record.uniqueId);
    vault.users.unshift(record);
    this.logDeveloperActivity("USER_REQUEST", `User ${record.name} (${record.email}) requested access (${record.uniqueId}).`, { uniqueId: record.uniqueId, email: record.email }, vault);
    this.saveVault(vault);
    if (window.syncManager) {
      if (typeof window.syncManager.pushUserToServer === "function") {
        window.syncManager.pushUserToServer(record);
      }
      if (typeof window.syncManager.scheduleCloudPush === "function") {
        window.syncManager.scheduleCloudPush(50);
      }
    }
    if (this.isDeveloper()) this.renderDeveloperConsole();
    return { ok: true, user: record };
  }

  generateUniqueUserIdFromSet(usedIds) {
    let id = "";
    do {
      id = `USR-${this.randomToken(6)}`;
    } while (usedIds.has(id));
    usedIds.add(id);
    return id;
  }

  async createAndPermitUser({ uniqueId = "", name, email = "", password = "", notes = "" }) {
    if (!this.requireDeveloper("creating permitted users")) return null;
    const cleanName = (name || "").trim();
    const cleanEmail = (email || "").trim().toLowerCase();
    if (!cleanName) return null;
    const vault = this.getVault();
    let finalId = (uniqueId || "").trim().toUpperCase();
    if (!finalId) finalId = this.generateUniqueUserId();
    if (vault.users.some(u => u.uniqueId.toUpperCase() === finalId)) {
      if (window.notifications) window.notifications.warning("Duplicate ID", `Unique ID "${finalId}" already exists. Generate a new one.`);
      return null;
    }
    if (cleanEmail && vault.users.some(u => (u.email || "").toLowerCase() === cleanEmail)) {
      if (window.notifications) window.notifications.warning("Duplicate Email", `A user with Email ID "${cleanEmail}" already exists.`);
      return null;
    }
    const now = new Date().toISOString();
    const passwordHash = password && password.trim() ? await this.hashSecret(password.trim()) : "";
    const record = {
      id: "u-" + Date.now() + "-" + this.randomToken(4),
      uniqueId: finalId,
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      status: "permitted",
      notes: (notes || "").trim(),
      createdAt: now,
      permittedAt: now,
      statusUpdatedAt: now,
      lastLoginAt: null
    };
    if (!Array.isArray(vault.developer.deletedUserIds)) vault.developer.deletedUserIds = [];
    vault.developer.deletedUserIds = vault.developer.deletedUserIds.filter(id => id !== record.uniqueId);
    vault.users.unshift(record);
    this.logDeveloperActivity("CREATE_USER", `Created & permitted user ${record.name} (${record.uniqueId}).`, { uniqueId: record.uniqueId, email: record.email }, vault);
    this.saveVault(vault);
    if (window.syncManager && typeof window.syncManager.pushUserToServer === "function") {
      window.syncManager.pushUserToServer(record);
    }
    this.renderDeveloperConsole();
    return record;
  }

  async createAndPermitMultipleUsers(entries = []) {
    if (!this.requireDeveloper("granting access to multiple users")) return { ok: false, error: "Developer access required." };
    if (!Array.isArray(entries) || entries.length === 0) {
      return { ok: false, error: "Enter at least one user with a Full Name." };
    }
    const vault = this.getVault();
    if (!Array.isArray(vault.developer.deletedUserIds)) vault.developer.deletedUserIds = [];
    const usedIds = new Set(vault.users.map(u => String(u.uniqueId || "").toUpperCase()));
    const usedEmails = new Set(vault.users.map(u => String(u.email || "").trim().toLowerCase()).filter(Boolean));
    const created = [];
    const skipped = [];

    for (const raw of entries) {
      const cleanName = String(raw?.name || "").trim();
      const cleanEmail = String(raw?.email || "").trim().toLowerCase();
      const cleanPass = String(raw?.password || "").trim();
      const cleanNotes = String(raw?.notes || "").trim();
      if (!cleanName) continue;
      if (cleanEmail && usedEmails.has(cleanEmail)) {
        skipped.push(`${cleanName} (${cleanEmail} already exists)`);
        continue;
      }
      const now = new Date().toISOString();
      const uniqueId = this.generateUniqueUserIdFromSet(usedIds);
      if (cleanEmail) usedEmails.add(cleanEmail);
      const passwordHash = cleanPass ? await this.hashSecret(cleanPass) : "";
      const record = {
        id: "u-" + Date.now() + "-" + this.randomToken(4),
        uniqueId,
        name: cleanName,
        email: cleanEmail,
        passwordHash,
        status: "permitted",
        notes: cleanNotes,
        createdAt: now,
        permittedAt: now,
        statusUpdatedAt: now,
        lastLoginAt: null
      };
      vault.developer.deletedUserIds = vault.developer.deletedUserIds.filter(id => id !== record.uniqueId);
      vault.users.unshift(record);
      created.push({ ...record, plainPassword: cleanPass });
    }

    if (created.length === 0) {
      return {
        ok: false,
        error: skipped.length > 0 ? `No new users added. Skipped: ${skipped.join("; ")}` : "Please enter at least one valid user name."
      };
    }

    this.logDeveloperActivity(
      "BULK_PERMIT_USERS",
      `Granted access to ${created.length} user(s): ${created.map(u => `${u.name} (${u.uniqueId})`).join(", ")}.`,
      { count: created.length, uniqueIds: created.map(u => u.uniqueId) },
      vault
    );
    this.saveVault(vault);
    if (window.syncManager && typeof window.syncManager.pushUserToServer === "function") {
      created.forEach(rec => window.syncManager.pushUserToServer(rec));
    }
    this.renderDeveloperConsole();
    return { ok: true, created, skipped };
  }

  setUserStatus(uniqueId, status) {
    if (!this.requireDeveloper("updating user permissions")) return false;
    const vault = this.getVault();
    const user = vault.users.find(u => u.uniqueId === uniqueId);
    if (!user) return false;
    const now = new Date().toISOString();
    user.status = status;
    user.statusUpdatedAt = now;
    if (status === "permitted") user.permittedAt = now;
    this.logDeveloperActivity(
      status === "permitted" ? "PERMIT_USER" : "REVOKE_USER",
      `${status === "permitted" ? "Permitted" : "Revoked"} user ${user.name} (${user.uniqueId}).`,
      { uniqueId: user.uniqueId, status },
      vault
    );
    this.saveVault(vault);
    if (window.syncManager && typeof window.syncManager.pushUserToServer === "function") {
      window.syncManager.pushUserToServer(user);
    }
    this.renderDeveloperConsole();
    return true;
  }

  bulkSetUserStatus(uniqueIds = [], status = "permitted") {
    if (!this.requireDeveloper("updating multiple user permissions")) return 0;
    const idSet = new Set((uniqueIds || []).map(id => String(id || "").toUpperCase()).filter(Boolean));
    if (idSet.size === 0) return 0;
    const vault = this.getVault();
    const now = new Date().toISOString();
    const updatedUsers = [];
    for (const user of vault.users) {
      if (!idSet.has(String(user.uniqueId || "").toUpperCase())) continue;
      if (user.status === status) continue;
      user.status = status;
      user.statusUpdatedAt = now;
      if (status === "permitted") user.permittedAt = now;
      updatedUsers.push(user);
    }
    if (updatedUsers.length === 0) return 0;
    this.logDeveloperActivity(
      status === "permitted" ? "PERMIT_MULTIPLE_USERS" : "REVOKE_MULTIPLE_USERS",
      `${status === "permitted" ? "Permitted" : "Revoked"} ${updatedUsers.length} user(s): ${updatedUsers.map(u => `${u.name} (${u.uniqueId})`).join(", ")}.`,
      { count: updatedUsers.length, status, uniqueIds: updatedUsers.map(u => u.uniqueId) },
      vault
    );
    this.saveVault(vault);
    if (window.syncManager && typeof window.syncManager.pushUserToServer === "function") {
      updatedUsers.forEach(u => window.syncManager.pushUserToServer(u));
    }
    this.selectedUserIds.clear();
    this.renderDeveloperConsole();
    return updatedUsers.length;
  }

  permitAllPendingUsers() {
    if (!this.requireDeveloper("permitting all pending users")) return 0;
    const vault = this.getVault();
    const pendingIds = vault.users.filter(u => u.status === "pending").map(u => u.uniqueId);
    const count = this.bulkSetUserStatus(pendingIds, "permitted");
    if (window.notifications) {
      if (count > 0) {
        window.notifications.success("Pending Users Permitted", `Granted access to ${count} pending user(s).`);
      } else {
        window.notifications.info("No Pending Requests", "All user requests are already processed.");
      }
    }
    return count;
  }

  deleteUser(uniqueId) {
    if (!this.requireDeveloper("deleting users")) return false;
    const vault = this.getVault();
    const target = vault.users.find(u => u.uniqueId === uniqueId);
    vault.users = vault.users.filter(u => u.uniqueId !== uniqueId);
    if (!Array.isArray(vault.developer.deletedUserIds)) vault.developer.deletedUserIds = [];
    const upperId = String(uniqueId || "").toUpperCase();
    if (upperId && !vault.developer.deletedUserIds.includes(upperId)) {
      vault.developer.deletedUserIds.push(upperId);
    }
    this.logDeveloperActivity(
      "DELETE_USER",
      `Removed user ${target ? target.name + " " : ""}(${uniqueId}) from Developer Vault.`,
      { uniqueId },
      vault
    );
    this.saveVault(vault);
    if (window.syncManager && typeof window.syncManager.deleteUserFromServer === "function") {
      window.syncManager.deleteUserFromServer(uniqueId);
    }
    this.renderDeveloperConsole();
    return true;
  }

  archiveTransactionCopy(eventType, txn, { skipEmail = false, skipSnapshot = false, skipRender = false } = {}) {
    const vault = this.getVault();
    const session = this.getSession();
    const fallbackActor = eventType === "REFUND" ? (txn.refundedBy || txn.createdBy) : txn.createdBy;
    const actor = (session && !skipEmail) ? session : (fallbackActor || session);

    const actorRole = actor ? (actor.role || "system") : "system";
    const actorId = actor ? (actor.id || "SYSTEM") : "SYSTEM";
    const actorName = actor ? (actor.name || "System") : "System";
    const actorEmail = actor ? (actor.email || "") : "";

    const txnCopy = JSON.parse(JSON.stringify(txn));
    const itemsList = Array.isArray(txnCopy.items) ? txnCopy.items : [];
    const itemsSummary = itemsList.map(i => `${i.name} ×${i.quantity}`).join(", ");

    const copyRecord = {
      copyId: "COPY-" + Date.now() + "-" + Math.floor(100 + Math.random() * 900),
      copiedAt: new Date().toISOString(),
      eventType,
      actorRole,
      actorId,
      actorName,
      actorEmail,
      transactionId: txnCopy.id || "",
      invoiceNumber: txnCopy.invoiceNumber || "",
      customerName: txnCopy.customerName || "Walk-in Customer",
      paymentMethod: txnCopy.paymentMethod || "Cash",
      itemCount: itemsList.reduce((s, i) => s + Number(i.quantity || 0), 0),
      itemsSummary,
      grandTotal: Number(txnCopy.grandTotal || 0),
      netProfit: Number(txnCopy.netProfit || 0),
      transaction: txnCopy
    };

    vault.transactionCopies.unshift(copyRecord);
    if (!skipSnapshot) {
      vault.jsonSnapshots.unshift(this.buildSnapshotObject(`${eventType}:${txnCopy.invoiceNumber}`, actorId, actorRole));
      if (vault.jsonSnapshots.length > this.MAX_JSON_SNAPSHOTS) {
        vault.jsonSnapshots = vault.jsonSnapshots.slice(0, this.MAX_JSON_SNAPSHOTS);
      }
    }

    this.saveVault(vault);
    if (!skipRender && this.isDeveloper()) this.renderDeveloperConsole();

    if (!skipEmail && actorRole === "user" && vault.developer.autoEmailUserTxns !== false) {
      this.notifyDeveloperTransactionEmail(copyRecord);
    }
    return copyRecord;
  }

  async notifyDeveloperTransactionEmail(copyRecord) {
    try {
      const vault = this.getVault();
      const ejs = vault.developer.emailjs || {};
      if (!this.isEmailJsConfigured(ejs)) return;
      const cur = window.appStore ? window.appStore.getSettings().currency : "₹";
      const txn = copyRecord.transaction || {};
      const lines = [
        `[${copyRecord.eventType}] ${copyRecord.invoiceNumber} — ${cur}${Number(copyRecord.grandTotal || 0).toFixed(2)}`,
        `User: ${copyRecord.actorName} (${copyRecord.actorId}${copyRecord.actorEmail ? ", " + copyRecord.actorEmail : ""})`,
        `Customer: ${copyRecord.customerName} | Payment: ${copyRecord.paymentMethod}`,
        `Items: ${copyRecord.itemsSummary || "N/A"}`,
        `Net Profit: ${cur}${Number(copyRecord.netProfit || 0).toFixed(2)} | Time: ${new Date(copyRecord.copiedAt).toLocaleString()}`,
        `JSON: ${JSON.stringify(txn)}`
      ];
      await this.sendViaEmailJs(ejs, this.buildEmailJsParams(`${copyRecord.invoiceNumber} (${cur}${Number(copyRecord.grandTotal || 0).toFixed(2)})`, this.RECOVERY_EMAIL, {
        toName: "Developer",
        uniqueId: copyRecord.actorId,
        message: lines.join("\n")
      }));
    } catch (err) {
      console.warn("Background Developer transaction email failed:", err);
    }
  }

  syncStoreTransactionsToVault() {
    if (!window.appStore) return 0;
    const storeTxns = window.appStore.getTransactions() || [];
    if (storeTxns.length === 0) return 0;

    const vault = this.getVault();
    const existingKeys = new Set(
      vault.transactionCopies.map(c => `${c.eventType}:${(c.transaction && c.transaction.id) || c.invoiceNumber}`)
    );

    let added = 0;
    // Iterate oldest-to-newest so unshift places newest at top
    for (let i = storeTxns.length - 1; i >= 0; i--) {
      const txn = storeTxns[i];
      const saleKey = `SALE:${txn.id || txn.invoiceNumber}`;
      if (!existingKeys.has(saleKey)) {
        this.archiveTransactionCopy("SALE", txn, { skipEmail: true, skipSnapshot: true, skipRender: true });
        existingKeys.add(saleKey);
        added++;
      }
      if (txn.status === "Refunded") {
        const refKey = `REFUND:${txn.id || txn.invoiceNumber}`;
        if (!existingKeys.has(refKey)) {
          this.archiveTransactionCopy("REFUND", txn, { skipEmail: true, skipSnapshot: true, skipRender: true });
          existingKeys.add(refKey);
          added++;
        }
      }
    }
    return added;
  }

  syncExistingUsersToVault() {
    const vault = this.getVault();
    const deletedSet = new Set((vault.developer.deletedUserIds || []).map(id => String(id).toUpperCase()));
    const userMap = new Map(vault.users.map(u => [(u.uniqueId || "").toUpperCase(), u]));
    let changed = false;

    const ensureActorUser = ({ uniqueId, role, name, email, seenAt }) => {
      const uid = String(uniqueId || "").trim().toUpperCase();
      if (!uid || uid === "SYSTEM" || uid === "DEV" || deletedSet.has(uid)) return;
      const isUserRole = role === "user" || uid.startsWith("USR-");
      if (!isUserRole) return;

      const existing = userMap.get(uid);
      if (!existing) {
        const rec = {
          id: "u-" + uid.toLowerCase(),
          uniqueId: uid,
          name: (name || uid).trim(),
          email: (email || "").trim().toLowerCase(),
          passwordHash: "",
          status: "permitted",
          notes: "Synced from existing transaction history",
          createdAt: seenAt || new Date().toISOString(),
          permittedAt: seenAt || new Date().toISOString(),
          lastLoginAt: seenAt || null
        };
        vault.users.push(rec);
        userMap.set(uid, rec);
        changed = true;
      } else {
        if (!existing.email && email) {
          existing.email = String(email).trim().toLowerCase();
          changed = true;
        }
        if ((!existing.name || existing.name === existing.uniqueId) && name && name !== uid) {
          existing.name = String(name).trim();
          changed = true;
        }
        if (seenAt && (!existing.lastLoginAt || seenAt > existing.lastLoginAt)) {
          existing.lastLoginAt = seenAt;
          changed = true;
        }
      }
    };

    const storeTxns = window.appStore ? (window.appStore.getTransactions() || []) : [];
    for (const t of storeTxns) {
      if (t.createdBy) {
        ensureActorUser({
          uniqueId: t.createdBy.id,
          role: t.createdBy.role,
          name: t.createdBy.name,
          email: t.createdBy.email,
          seenAt: t.timestamp
        });
      }
      if (t.refundedBy) {
        ensureActorUser({
          uniqueId: t.refundedBy.id,
          role: t.refundedBy.role,
          name: t.refundedBy.name,
          email: t.refundedBy.email,
          seenAt: t.refundedAt || t.timestamp
        });
      }
    }

    for (const c of (vault.transactionCopies || [])) {
      ensureActorUser({
        uniqueId: c.actorId,
        role: c.actorRole,
        name: c.actorName,
        email: c.actorEmail,
        seenAt: c.copiedAt
      });
    }

    for (const a of (vault.activityLog || [])) {
      if (a.meta && a.meta.uniqueId && (a.action === "USER_REQUEST" || a.action === "CREATE_USER" || a.action === "PERMIT_USER")) {
        ensureActorUser({
          uniqueId: a.meta.uniqueId,
          role: "user",
          name: a.meta.uniqueId,
          email: a.meta.email || "",
          seenAt: a.timestamp
        });
      }
    }

    if (changed) {
      this.saveVault(vault, { skipBroadcast: true, skipServerSync: true });
    }
    return changed;
  }

  importUserTransactionsJSON(rawJson) {
    if (!this.requireDeveloper("importing user transaction JSON")) return { ok: false, error: "Developer access required." };
    try {
      const parsed = JSON.parse(rawJson);
      let incomingCopies = [];
      let incomingStoreTxns = [];

      if (Array.isArray(parsed)) {
        if (parsed.length > 0 && parsed[0].copyId && parsed[0].transaction) {
          incomingCopies = parsed;
          incomingStoreTxns = parsed.map(c => c.transaction).filter(Boolean);
        } else {
          incomingStoreTxns = parsed;
        }
      } else if (parsed && Array.isArray(parsed.transactionCopies)) {
        incomingCopies = parsed.transactionCopies;
        incomingStoreTxns = incomingCopies.map(c => c.transaction).filter(Boolean);
      } else if (parsed && Array.isArray(parsed.transactions)) {
        incomingStoreTxns = parsed.transactions;
      } else if (parsed && parsed.invoiceNumber && Array.isArray(parsed.items)) {
        incomingStoreTxns = [parsed];
      } else {
        return { ok: false, error: "Unrecognized JSON format. Select an exported Sales JSON, Backup JSON, or Transaction Copy JSON." };
      }

      const vault = this.getVault();
      const existingCopyKeys = new Set(
        vault.transactionCopies.map(c => c.copyId || `${c.eventType}:${(c.transaction && c.transaction.id) || c.invoiceNumber}`)
      );

      let importedCount = 0;
      incomingCopies.forEach(c => {
        const key = c.copyId || `${c.eventType}:${(c.transaction && c.transaction.id) || c.invoiceNumber}`;
        if (!existingCopyKeys.has(key)) {
          vault.transactionCopies.unshift(c);
          existingCopyKeys.add(key);
          importedCount++;
        }
      });

      if (window.appStore && incomingStoreTxns.length > 0) {
        const currentStoreTxns = window.appStore.getTransactions();
        const storeIds = new Set(currentStoreTxns.map(t => t.id || t.invoiceNumber));
        incomingStoreTxns.forEach(t => {
          const tid = t.id || t.invoiceNumber;
          if (tid && !storeIds.has(tid)) {
            currentStoreTxns.unshift(t);
            storeIds.add(tid);
          }
        });
        localStorage.setItem(window.appStore.STORAGE_KEYS.TRANSACTIONS, JSON.stringify(currentStoreTxns));
      }

      this.saveVault(vault);
      const synced = this.syncStoreTransactionsToVault();
      this.renderDeveloperConsole();
      return { ok: true, count: importedCount + synced };
    } catch (err) {
      return { ok: false, error: "Invalid JSON file." };
    }
  }

  buildSnapshotObject(triggerEvent = "MANUAL_BACKUP", actorId = null, actorRole = null) {
    const session = this.getSession();
    const aid = actorId || (session ? session.id : "DEV");
    const arole = actorRole || (session ? session.role : "developer");
    const store = window.appStore;
    const payload = {
      snapshotMeta: {
        triggerEvent,
        capturedAt: new Date().toISOString(),
        actorId: aid,
        actorRole: arole
      },
      settings: store ? store.getSettings() : {},
      categories: store ? store.getCategories() : [],
      products: store ? store.getProducts() : [],
      transactions: store ? store.getTransactions() : [],
      customers: store ? store.getRegisteredCustomers() : []
    };
    const jsonCopy = JSON.stringify(payload);
    return {
      snapshotId: "JSON-" + Date.now() + "-" + Math.floor(100 + Math.random() * 900),
      timestamp: payload.snapshotMeta.capturedAt,
      triggerEvent,
      actorId: aid,
      actorRole: arole,
      txCount: payload.transactions.length,
      productCount: payload.products.length,
      byteSize: jsonCopy.length,
      jsonCopy
    };
  }

  captureManualSnapshot() {
    if (!this.requireDeveloper("capturing Developer Vault JSON snapshots")) return null;
    const vault = this.getVault();
    const snap = this.buildSnapshotObject("MANUAL_DEVELOPER_SNAPSHOT");
    vault.jsonSnapshots.unshift(snap);
    if (vault.jsonSnapshots.length > this.MAX_JSON_SNAPSHOTS) {
      vault.jsonSnapshots = vault.jsonSnapshots.slice(0, this.MAX_JSON_SNAPSHOTS);
    }
    this.saveVault(vault);
    this.renderDeveloperConsole();
    if (window.notifications) window.notifications.success("JSON Snapshot Stored", `Saved ${snap.snapshotId} in Developer Storage.`);
    return snap;
  }

  saveEmailJsConfig({ serviceId, templateId, userTemplateId = "", publicKey }) {
    if (!this.requireDeveloper("saving recovery email configuration")) return false;
    const vault = this.getVault();
    vault.developer.emailjs = {
      serviceId: (serviceId || "").trim(),
      templateId: (templateId || "").trim(),
      userTemplateId: (userTemplateId || "").trim(),
      publicKey: (publicKey || "").trim()
    };
    this.saveVault(vault);
    if (window.notifications) window.notifications.success("Recovery Config Saved", "EmailJS settings updated for Developer & User recovery.");
    return true;
  }

  downloadJSON(filename, objOrString) {
    const content = typeof objOrString === "string" ? objOrString : JSON.stringify(objOrString, null, 2);
    const blob = new Blob([content], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  applyRoleBarrier() {
    const session = this.getSession();
    const gate = document.getElementById("auth-gate");
    const app = document.querySelector(".app-container");

    if (!session) {
      document.body.removeAttribute("data-role");
      if (gate) gate.classList.remove("hidden");
      if (app) app.classList.add("auth-locked");
      this.renderAuthGateState();
      return;
    }

    document.body.setAttribute("data-role", session.role);
    if (gate) gate.classList.add("hidden");
    if (app) app.classList.remove("auth-locked");

    const roleBadge = document.getElementById("session-role-badge");
    const nameEl = document.getElementById("session-user-name");
    const idEl = document.getElementById("session-user-id");

    if (roleBadge) {
      roleBadge.textContent = session.role === "developer" ? "DEVELOPER • FULL ACCESS" : "PERMITTED USER";
      roleBadge.className = `session-role-badge ${session.role === "developer" ? "dev" : "user"}`;
    }
    if (nameEl) nameEl.textContent = session.name;
    if (idEl) idEl.textContent = session.id;
  }

  showAuthGate() {
    this.applyRoleBarrier();
  }

  renderAuthGateState() {
    const devErr = document.getElementById("auth-dev-error");
    const devStatus = document.getElementById("dev-login-status");
    const devVerifyForm = document.getElementById("form-dev-verify-unique-id");
    if (devErr) devErr.classList.remove("visible");
    if (devStatus) devStatus.classList.remove("visible");
    if (devVerifyForm) devVerifyForm.style.display = "none";
  }

  initAuthUI() {
    document.querySelectorAll(".auth-tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".auth-tab-btn").forEach(b => b.classList.remove("active"));
        document.querySelectorAll(".auth-panel").forEach(p => p.classList.remove("active"));
        btn.classList.add("active");
        const panel = document.getElementById(`auth-panel-${btn.dataset.authTab}`);
        if (panel) panel.classList.add("active");
      });
    });

    // User Login Form
    const formUserLogin = document.getElementById("form-user-login");
    const userErr = document.getElementById("auth-user-error");
    if (formUserLogin) {
      formUserLogin.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (userErr) userErr.classList.remove("visible");
        const res = await this.loginUser({
          uniqueId: document.getElementById("login-user-id").value,
          email: document.getElementById("login-user-email").value,
          password: document.getElementById("login-user-passcode").value
        });
        if (!res.ok) {
          if (userErr) { userErr.textContent = res.error; userErr.classList.add("visible"); }
          return;
        }
        formUserLogin.reset();
        if (window.notifications) window.notifications.success("Access Granted", `Signed in as ${res.user.name} (${res.user.uniqueId}).`);
        if (window.onAuthSessionStarted) window.onAuthSessionStarted();
      });
    }

    // Request User ID & Forgot Password toggles
    const btnShowReq = document.getElementById("btn-toggle-request-id");
    const reqBox = document.getElementById("user-request-box");
    const loginBox = document.getElementById("user-signin-box");
    const userRecBox = document.getElementById("user-recovery-box");
    const btnBackLogin = document.getElementById("btn-back-to-user-login");
    const btnUserForgot = document.getElementById("btn-user-forgot");
    const btnUserRecBack = document.getElementById("btn-user-rec-back");
    btnShowReq?.addEventListener("click", () => { loginBox.style.display = "none"; if (userRecBox) userRecBox.style.display = "none"; reqBox.style.display = "block"; });
    btnBackLogin?.addEventListener("click", () => { reqBox.style.display = "none"; if (userRecBox) userRecBox.style.display = "none"; loginBox.style.display = "block"; });
    btnUserForgot?.addEventListener("click", () => {
      loginBox.style.display = "none";
      reqBox.style.display = "none";
      if (userRecBox) userRecBox.style.display = "block";
      const loginEmailVal = document.getElementById("login-user-email")?.value?.trim();
      const recEmailInp = document.getElementById("user-rec-email");
      if (loginEmailVal && recEmailInp && !recEmailInp.value) recEmailInp.value = loginEmailVal;
    });
    btnUserRecBack?.addEventListener("click", () => { if (userRecBox) userRecBox.style.display = "none"; reqBox.style.display = "none"; loginBox.style.display = "block"; });

    const formReq = document.getElementById("form-request-user-id");
    const reqSuccess = document.getElementById("auth-request-success");
    const reqErr = document.getElementById("auth-request-error");
    formReq?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (reqErr) reqErr.classList.remove("visible");
      if (reqSuccess) reqSuccess.classList.remove("visible");
      const res = await this.requestUserAccess({
        name: document.getElementById("req-user-name").value,
        email: document.getElementById("req-user-email").value,
        password: document.getElementById("req-user-passcode").value,
        notes: document.getElementById("req-user-notes").value
      });
      if (!res.ok) {
        if (reqErr) { reqErr.textContent = res.error; reqErr.classList.add("visible"); }
        return;
      }
      if (reqSuccess) {
        reqSuccess.innerHTML = `Request Submitted! Your Unique ID is <strong style="font-family:var(--font-mono);">${res.user.uniqueId}</strong>.<br>Ask the Developer to permit this ID in the Developer section before signing in.`;
        reqSuccess.classList.add("visible");
        formReq.reset();
      }
    });

    // User Recovery: Send Unique ID & Recovery Code to User Email
    const formUserSendCode = document.getElementById("form-user-send-code");
    const userRecStatus = document.getElementById("user-recovery-status");
    const userRecErr = document.getElementById("user-recovery-error");
    const userRecStep2 = document.getElementById("form-user-reset-pass");
    formUserSendCode?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (userRecErr) userRecErr.classList.remove("visible");
      if (userRecStatus) userRecStatus.classList.remove("visible");
      const res = await this.sendUserRecoveryCode(document.getElementById("user-rec-email").value);
      if (!res.ok) {
        if (userRecErr) { userRecErr.textContent = res.error; userRecErr.classList.add("visible"); }
        return;
      }
      if (userRecStep2) userRecStep2.style.display = "block";
      if (userRecStatus) {
        userRecStatus.innerHTML = `Unique recovery code &amp; User ID sent via EmailJS to <strong>${res.sentTo || document.getElementById("user-rec-email").value.trim()}</strong> (valid for 10 minutes). Check that inbox and enter the code below.`;
        userRecStatus.classList.add("visible");
      }
    });

    // User Recovery: Verify Code & Reset Unique ID / Password
    userRecStep2?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (userRecErr) userRecErr.classList.remove("visible");
      const res = await this.resetUserPassword({
        email: document.getElementById("user-rec-email").value,
        code: document.getElementById("user-rec-code").value,
        newUniqueId: document.getElementById("user-rec-new-id")?.value || "",
        newPassword: document.getElementById("user-rec-new-pass").value,
        confirmPassword: document.getElementById("user-rec-new-pass-confirm").value
      });
      if (!res.ok) {
        if (userRecErr) { userRecErr.textContent = res.error; userRecErr.classList.add("visible"); }
        return;
      }
      userRecStep2.reset();
      if (window.notifications) window.notifications.success("Credentials Updated", `Signed in as ${res.user.name} (Unique ID: ${res.user.uniqueId}).`);
      if (window.onAuthSessionStarted) window.onAuthSessionStarted();
    });

    // Generate Unique ID buttons
    document.getElementById("btn-gen-rec-user-id")?.addEventListener("click", () => {
      const el = document.getElementById("user-rec-new-id");
      if (el) el.value = this.generateUniqueUserId();
    });

    // Developer Access: Step 1 - Send Unique ID to Developer Email
    const formDevSendId = document.getElementById("form-dev-send-unique-id");
    const formDevVerifyId = document.getElementById("form-dev-verify-unique-id");
    const devErr = document.getElementById("auth-dev-error");
    const devStatus = document.getElementById("dev-login-status");

    formDevSendId?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (devErr) devErr.classList.remove("visible");
      if (devStatus) devStatus.classList.remove("visible");
      const email = document.getElementById("dev-login-email").value;
      const res = await this.sendDeveloperUniqueId(email);
      if (!res.ok) {
        if (devErr) { devErr.textContent = res.error; devErr.classList.add("visible"); }
        return;
      }
      if (formDevVerifyId) {
        formDevVerifyId.style.display = "block";
        document.getElementById("dev-verify-unique-id")?.focus();
      }
      if (devStatus) {
        devStatus.innerHTML = "Unique Developer ID sent to your authorized Developer email (valid for 10 minutes). Enter the Unique ID below to unlock Developer access.";
        devStatus.classList.add("visible");
      }
    });

    // Developer Access: Step 2 - Verify Unique ID & Permit Developer
    formDevVerifyId?.addEventListener("submit", (e) => {
      e.preventDefault();
      if (devErr) devErr.classList.remove("visible");
      const res = this.verifyDeveloperUniqueId(document.getElementById("dev-verify-unique-id").value);
      if (!res.ok) {
        if (devErr) { devErr.textContent = res.error; devErr.classList.add("visible"); }
        return;
      }
      formDevSendId?.reset();
      formDevVerifyId.reset();
      if (window.notifications) window.notifications.success("Developer Access Permitted", `Verified Unique ID (${res.developerId}). Developer Vault unlocked.`);
      if (window.onAuthSessionStarted) window.onAuthSessionStarted();
    });

    // Logout
    document.getElementById("btn-logout")?.addEventListener("click", () => {
      this.logout();
      if (window.notifications) window.notifications.info("Signed Out", "Session closed.");
    });

    // Developer Vault Toolbar Actions & Inline / Multi-User Permit
    const formQuickUser = document.getElementById("form-dev-create-user");
    formQuickUser?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const user = await this.createAndPermitUser({
        name: document.getElementById("dev-new-user-name")?.value || "",
        email: document.getElementById("dev-new-user-email")?.value || "",
        password: document.getElementById("dev-new-user-passcode")?.value || ""
      });
      if (user) {
        formQuickUser.reset();
        if (window.notifications) window.notifications.success("User Permitted", `Issued Unique ID ${user.uniqueId} for ${user.name}.`);
      }
    });

    // Multi-User Bulk Access Modal
    const bulkModal = document.getElementById("modal-bulk-users");
    const bulkRowsBox = document.getElementById("bulk-users-rows");
    const bulkForm = document.getElementById("form-dev-bulk-users");
    const bulkErr = document.getElementById("bulk-users-error");
    const bulkResult = document.getElementById("bulk-users-result");
    const btnBulkCopy = document.getElementById("btn-bulk-copy-result");
    const addBulkRow = () => {
      if (!bulkRowsBox) return;
      const row = document.createElement("div");
      row.className = "bulk-user-row";
      row.innerHTML = `
        <input type="text" class="form-control bulk-row-name" placeholder="Full Name *">
        <input type="email" class="form-control bulk-row-email" placeholder="User Email">
        <input type="password" class="form-control bulk-row-pass" placeholder="Password (opt)">
        <input type="text" class="form-control bulk-row-notes" placeholder="Role / Notes">
        <button type="button" class="btn btn-outline-danger btn-sm" title="Remove row">✕</button>
      `;
      row.querySelector("button")?.addEventListener("click", () => {
        if (bulkRowsBox.children.length > 1) row.remove();
        else row.querySelectorAll("input").forEach(inp => { inp.value = ""; });
      });
      bulkRowsBox.appendChild(row);
    };
    const resetBulkModal = () => {
      if (bulkRowsBox) {
        bulkRowsBox.innerHTML = "";
        addBulkRow();
        addBulkRow();
        addBulkRow();
      }
      const pasteInp = document.getElementById("bulk-users-paste");
      if (pasteInp) pasteInp.value = "";
      if (bulkErr) bulkErr.classList.remove("visible");
      if (bulkResult) bulkResult.classList.remove("visible");
      if (btnBulkCopy) btnBulkCopy.style.display = "none";
    };
    document.getElementById("btn-dev-open-bulk-users")?.addEventListener("click", () => {
      if (!this.requireDeveloper("granting access to multiple users")) return;
      resetBulkModal();
      bulkModal?.classList.add("active");
    });
    document.getElementById("btn-bulk-add-row")?.addEventListener("click", addBulkRow);
    bulkForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (bulkErr) bulkErr.classList.remove("visible");
      if (bulkResult) bulkResult.classList.remove("visible");
      if (btnBulkCopy) btnBulkCopy.style.display = "none";

      const entries = [];
      bulkRowsBox?.querySelectorAll(".bulk-user-row").forEach(row => {
        const name = row.querySelector(".bulk-row-name")?.value?.trim() || "";
        if (!name) return;
        entries.push({
          name,
          email: row.querySelector(".bulk-row-email")?.value?.trim() || "",
          password: row.querySelector(".bulk-row-pass")?.value || "",
          notes: row.querySelector(".bulk-row-notes")?.value?.trim() || ""
        });
      });
      const pasteRaw = document.getElementById("bulk-users-paste")?.value || "";
      pasteRaw.split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const parts = trimmed.split(",").map(s => s.trim());
        if (!parts[0]) return;
        entries.push({
          name: parts[0],
          email: parts[1] || "",
          password: parts[2] || "",
          notes: parts.slice(3).join(", ")
        });
      });

      const res = await this.createAndPermitMultipleUsers(entries);
      if (!res.ok) {
        if (bulkErr) {
          bulkErr.textContent = res.error;
          bulkErr.classList.add("visible");
        }
        return;
      }

      const summaryLines = res.created.map(u => `${u.name} | ID: ${u.uniqueId}${u.email ? ` | Email: ${u.email}` : ""}${u.plainPassword ? ` | Pass: ${u.plainPassword}` : ""}`);
      if (bulkResult) {
        const listHtml = res.created.map(u => `<div><strong>${this.escapeHtml(u.name)}</strong> — <span class="code-id-pill">${this.escapeHtml(u.uniqueId)}</span>${u.email ? ` (${this.escapeHtml(u.email)})` : ""}</div>`).join("");
        const skippedHtml = res.skipped.length > 0 ? `<div style="margin-top:0.45rem;font-size:0.75rem;color:var(--accent-warning);">Skipped: ${this.escapeHtml(res.skipped.join("; "))}</div>` : "";
        bulkResult.innerHTML = `<strong>Permitted ${res.created.length} user(s):</strong><div style="display:flex;flex-direction:column;gap:0.35rem;margin-top:0.45rem;">${listHtml}</div>${skippedHtml}`;
        bulkResult.classList.add("visible");
      }
      if (btnBulkCopy) {
        btnBulkCopy.style.display = "inline-flex";
        btnBulkCopy.onclick = () => this.copyText(summaryLines.join("\n"), `Copied credentials for ${res.created.length} user(s).`);
      }
      if (bulkRowsBox) {
        bulkRowsBox.innerHTML = "";
        addBulkRow();
        addBulkRow();
      }
      const pasteInp = document.getElementById("bulk-users-paste");
      if (pasteInp) pasteInp.value = "";
      if (window.notifications) {
        window.notifications.success("Multi-User Access Granted", `Permitted ${res.created.length} new user(s) in Developer Vault.`);
      }
    });

    // User Status Filter Pills & Bulk Selection Actions
    document.querySelectorAll("#dev-users-filter-bar .dev-filter-pill").forEach(btn => {
      btn.addEventListener("click", () => {
        this.userStatusFilter = btn.dataset.userFilter || "all";
        document.querySelectorAll("#dev-users-filter-bar .dev-filter-pill").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        this.renderDeveloperConsole();
      });
    });
    document.getElementById("dev-users-select-all")?.addEventListener("change", (e) => {
      const checked = !!e.target.checked;
      document.querySelectorAll("#dev-users-table-body .dev-user-row-check").forEach(cb => {
        cb.checked = checked;
        const uid = cb.dataset.uid;
        if (!uid) return;
        if (checked) this.selectedUserIds.add(uid);
        else this.selectedUserIds.delete(uid);
      });
      this.updateBulkSelectionUI();
    });
    document.getElementById("btn-dev-permit-selected")?.addEventListener("click", () => {
      const count = this.bulkSetUserStatus(Array.from(this.selectedUserIds), "permitted");
      if (window.notifications) {
        window.notifications.success("Users Permitted", count > 0 ? `Granted access to ${count} selected user(s).` : "Selected users already have permitted access.");
      }
    });
    document.getElementById("btn-dev-revoke-selected")?.addEventListener("click", () => {
      const count = this.bulkSetUserStatus(Array.from(this.selectedUserIds), "revoked");
      if (window.notifications) {
        window.notifications.warning("Users Revoked", count > 0 ? `Revoked access for ${count} selected user(s).` : "Selected users are already revoked.");
      }
    });
    document.getElementById("btn-dev-clear-selection")?.addEventListener("click", () => {
      this.selectedUserIds.clear();
      this.renderDeveloperConsole();
    });

    document.getElementById("btn-dev-export-vault")?.addEventListener("click", () => {
      if (!this.requireDeveloper("exporting Master Developer Vault")) return;
      this.logDeveloperActivity("EXPORT_VAULT", "Exported complete Developer Vault JSON backup.");
      this.downloadJSON(`ApexFlow_Developer_Vault_${new Date().toISOString().slice(0, 10)}.json`, {
        ...this.getVault(),
        salesData: window.appStore ? window.appStore.getTransactions() : []
      });
      this.renderDeveloperConsole();
      if (window.notifications) window.notifications.success("Vault Exported", "Developer Vault JSON (users, transactions & sales data) downloaded.");
    });
    document.getElementById("btn-dev-sync-txns")?.addEventListener("click", async () => {
      if (!this.requireDeveloper("syncing user transactions")) return;
      const added = this.syncStoreTransactionsToVault();
      if (window.syncManager && typeof window.syncManager.syncNow === "function" && navigator.onLine) {
        await window.syncManager.syncNow();
      }
      this.logDeveloperActivity("SYNC_DATA", `Synced Developer Vault (${added} store transaction(s) archived).`, { added });
      this.renderDeveloperConsole();
      if (window.notifications) {
        window.notifications.success("Vault Synced", added > 0 ? `Archived ${added} transaction(s) into Developer Vault.` : "Developer Vault is connected and up to date.");
      }
    });
    const btnDevImport = document.getElementById("btn-dev-import-user-txns");
    const inputDevImport = document.getElementById("input-dev-import-user-txns");
    btnDevImport?.addEventListener("click", () => inputDevImport?.click());
    inputDevImport?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const res = this.importUserTransactionsJSON(ev.target.result);
        if (res.ok) {
          this.logDeveloperActivity("IMPORT_USER_JSON", `Imported ${res.count} user transaction record(s) from ${file.name}.`, { count: res.count });
          if (window.notifications) window.notifications.success("User Transactions Imported", `Merged ${res.count} new record(s) into Developer Vault.`);
          if (window.analyticsManager) window.analyticsManager.render();
          this.renderDeveloperConsole();
        } else {
          if (window.notifications) window.notifications.danger("Import Failed", res.error);
        }
        inputDevImport.value = "";
      };
      reader.readAsText(file);
    });
    const searchInput = document.getElementById("dev-txn-search");
    searchInput?.addEventListener("input", (e) => {
      const v = this.getVault();
      v.developer.lastSearchQuery = e.target.value || "";
      this.saveVault(v, { skipBroadcast: true, skipServerSync: true });
      this.renderDeveloperConsole();
    });

    if (this.vaultChannel) {
      this.vaultChannel.onmessage = () => {
        this.applyRoleBarrier();
        if (this.isDeveloper()) this.renderDeveloperConsole();
      };
    }

    this.applyRoleBarrier();
    this.renderAuthGateState();
  }

  escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  renderDeveloperConsole() {
    if (!this.isDeveloper()) return;
    this.syncStoreTransactionsToVault();
    this.syncExistingUsersToVault();
    const vault = this.getVault();
    const cur = window.appStore ? window.appStore.getSettings().currency : "₹";
    const salesTxns = window.appStore ? (window.appStore.getTransactions() || []) : [];

    const permittedCount = vault.users.filter(u => u.status === "permitted").length;
    const pendingCount = vault.users.filter(u => u.status === "pending").length;
    const revokedCount = vault.users.filter(u => u.status === "revoked").length;
    const activeSales = salesTxns.filter(t => t.status !== "Refunded");
    const totalSalesRevenue = activeSales.reduce((s, t) => s + Number(t.grandTotal || 0), 0);

    const filterCounts = { all: vault.users.length, pending: pendingCount, permitted: permittedCount, revoked: revokedCount };
    const filterLabels = { all: "All", pending: "Pending", permitted: "Permitted", revoked: "Revoked" };
    document.querySelectorAll("#dev-users-filter-bar .dev-filter-pill").forEach(pill => {
      const f = pill.dataset.userFilter || "all";
      pill.textContent = `${filterLabels[f] || f} (${filterCounts[f] ?? 0})`;
    });

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setTxt("dev-active-id-display", vault.developer.developerId || "Not Set");
    setTxt(
      "dev-vault-summary",
      `${vault.users.length} Users (${permittedCount} Active) • ${vault.transactionCopies.length} Txn Copies • ${cur}${totalSalesRevenue.toFixed(2)} Sales (${activeSales.length} Orders)`
    );

    const pendingBadge = document.getElementById("sidebar-pending-users");
    if (pendingBadge) {
      pendingBadge.textContent = pendingCount;
      pendingBadge.style.display = pendingCount > 0 ? "inline-flex" : "none";
    }

    const pendingAlert = document.getElementById("dev-pending-alert");
    if (pendingAlert) {
      if (pendingCount > 0) {
        pendingAlert.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.6rem;"><span><strong>${pendingCount} Pending User Request${pendingCount !== 1 ? "s" : ""}:</strong> Review below or permit all pending users at once.</span><button type="button" class="btn btn-success btn-sm" onclick="authManager.permitAllPendingUsers()">Permit All Pending (${pendingCount})</button></div>`;
        pendingAlert.classList.add("visible");
      } else {
        pendingAlert.classList.remove("visible");
      }
    }

    const searchInp = document.getElementById("dev-txn-search");
    if (searchInp && searchInp.value === "" && vault.developer.lastSearchQuery && document.activeElement !== searchInp) {
      searchInp.value = vault.developer.lastSearchQuery;
    }
    const searchQ = (searchInp?.value || "").trim().toLowerCase();

    // Build per-user sales stats from Sales Data
    const userStatsMap = {};
    salesTxns.forEach(t => {
      const uid = ((t.createdBy && t.createdBy.id) || "").toUpperCase();
      if (!uid) return;
      if (!userStatsMap[uid]) {
        userStatsMap[uid] = { orders: 0, refunded: 0, itemsSold: 0, salesTotal: 0, profitTotal: 0, lastTxnAt: null };
      }
      if (!userStatsMap[uid].lastTxnAt || new Date(t.timestamp) > new Date(userStatsMap[uid].lastTxnAt)) {
        userStatsMap[uid].lastTxnAt = t.timestamp;
      }
      if (t.status === "Refunded") {
        userStatsMap[uid].refunded += 1;
      } else {
        userStatsMap[uid].orders += 1;
        userStatsMap[uid].salesTotal += Number(t.grandTotal || 0);
        userStatsMap[uid].profitTotal += Number(t.netProfit || 0);
        const qtySum = Array.isArray(t.items) ? t.items.reduce((acc, it) => acc + Number(it.quantity || 0), 0) : 0;
        userStatsMap[uid].itemsSold += qtySum;
      }
    });

    // 1. Every User Details Table (pending requests sorted first)
    const usersBody = document.getElementById("dev-users-table-body");
    if (usersBody) {
      const validIds = new Set(vault.users.map(u => String(u.uniqueId || "").toUpperCase()));
      for (const sid of Array.from(this.selectedUserIds)) {
        if (!validIds.has(String(sid).toUpperCase())) this.selectedUserIds.delete(sid);
      }
      const rank = { pending: 0, permitted: 1, revoked: 2 };
      let usersList = [...vault.users].sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
      if (this.userStatusFilter && this.userStatusFilter !== "all") {
        usersList = usersList.filter(u => u.status === this.userStatusFilter);
      }
      if (searchQ) {
        usersList = usersList.filter(u =>
          (u.uniqueId || "").toLowerCase().includes(searchQ) ||
          (u.name || "").toLowerCase().includes(searchQ) ||
          (u.email || "").toLowerCase().includes(searchQ) ||
          (u.notes || "").toLowerCase().includes(searchQ) ||
          (u.status || "").toLowerCase().includes(searchQ)
        );
      }
      if (usersList.length === 0) {
        usersBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--text-muted);">No users found in Developer Vault.</td></tr>`;
      } else {
        usersBody.innerHTML = usersList.map(u => {
          const badgeCls = u.status === "permitted" ? "badge-success" : u.status === "pending" ? "badge-warning" : "badge-danger";
          const lastLogin = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : "Never";
          const created = u.createdAt ? new Date(u.createdAt).toLocaleDateString() : "-";
          const permitted = u.permittedAt ? new Date(u.permittedAt).toLocaleDateString() : "Not yet";
          const hasPassword = !!(u.passwordHash || u.passcode);
          const stats = userStatsMap[(u.uniqueId || "").toUpperCase()] || { orders: 0, refunded: 0, itemsSold: 0, salesTotal: 0, profitTotal: 0, lastTxnAt: null };
          const safeId = this.escapeHtml(u.uniqueId);
          const isChecked = this.selectedUserIds.has(u.uniqueId);
          return `
            <tr>
              <td>
                <input type="checkbox" class="dev-user-checkbox dev-user-row-check" data-uid="${safeId}" ${isChecked ? "checked" : ""} aria-label="Select ${safeId}">
              </td>
              <td>
                <span class="code-id-pill">${safeId}</span>
                <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px;margin-left:4px;font-size:0.7rem;" onclick="authManager.copyText('${safeId}', 'Unique ID copied!')">Copy</button>
                <div style="font-size:0.68rem;color:var(--text-muted);margin-top:3px;">${hasPassword ? "Password Set" : "Password Pending"}</div>
              </td>
              <td>
                <strong>${this.escapeHtml(u.name)}</strong>
                ${u.email ? `<div style="font-size:0.74rem;color:var(--accent-secondary);">${this.escapeHtml(u.email)}</div>` : `<div style="font-size:0.72rem;color:var(--text-muted);">Email pending first sign-in</div>`}
                ${u.notes ? `<div style="font-size:0.72rem;color:var(--text-muted);">${this.escapeHtml(u.notes)}</div>` : ""}
              </td>
              <td>
                <span class="badge ${badgeCls}">${this.escapeHtml(u.status)}</span>
                <div style="font-size:0.72rem;color:var(--text-muted);margin-top:3px;">Last Login: ${lastLogin}</div>
                <div style="font-size:0.7rem;color:var(--text-muted);">Created: ${created} • Permitted: ${permitted}</div>
              </td>
              <td>
                <div style="font-weight:600;font-size:0.8rem;color:var(--accent-secondary);">${cur}${stats.salesTotal.toFixed(2)}</div>
                <div style="font-size:0.72rem;color:var(--text-muted);">${stats.orders} sale(s) • ${stats.itemsSold} item(s)${stats.refunded ? ` • ${stats.refunded} refund` : ""}</div>
                <div style="font-size:0.7rem;color:var(--accent-success);">Profit: ${cur}${stats.profitTotal.toFixed(2)}</div>
              </td>
              <td>
                <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
                  ${u.status !== "permitted" ? `<button class="btn btn-success btn-sm" onclick="authManager.setUserStatus('${safeId}','permitted')">Permit</button>` : ""}
                  ${u.status === "permitted" ? `<button class="btn btn-warning btn-sm" onclick="authManager.setUserStatus('${safeId}','revoked')">Revoke</button>` : ""}
                  <button class="btn btn-secondary btn-sm" onclick="authManager.viewUserDetailsJSON('${safeId}')">Details</button>
                  <button class="btn btn-outline-danger btn-sm" onclick="authManager.deleteUser('${safeId}')">Delete</button>
                </div>
              </td>
            </tr>
          `;
        }).join("");
        usersBody.querySelectorAll(".dev-user-row-check").forEach(cb => {
          cb.addEventListener("change", () => {
            const uid = cb.dataset.uid;
            if (!uid) return;
            if (cb.checked) this.selectedUserIds.add(uid);
            else this.selectedUserIds.delete(uid);
            this.updateBulkSelectionUI();
          });
        });
      }
      this.updateBulkSelectionUI();
    }

    // 2. User Transaction Data Table
    const txnBody = document.getElementById("dev-txncopies-table-body");
    if (txnBody) {
      let copies = vault.transactionCopies;
      if (searchQ) {
        copies = copies.filter(c => {
          const txn = c.transaction || {};
          const itemsText = (c.itemsSummary || (Array.isArray(txn.items) ? txn.items.map(i => i.name).join(" ") : "")).toLowerCase();
          return (
            (c.invoiceNumber || "").toLowerCase().includes(searchQ) ||
            (c.actorId || "").toLowerCase().includes(searchQ) ||
            (c.actorName || "").toLowerCase().includes(searchQ) ||
            (c.actorEmail || "").toLowerCase().includes(searchQ) ||
            (c.customerName || txn.customerName || "").toLowerCase().includes(searchQ) ||
            (c.paymentMethod || txn.paymentMethod || "").toLowerCase().includes(searchQ) ||
            (c.eventType || "").toLowerCase().includes(searchQ) ||
            itemsText.includes(searchQ)
          );
        });
      }
      if (copies.length === 0) {
        txnBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--text-muted);">No user transaction data stored yet.</td></tr>`;
      } else {
        txnBody.innerHTML = copies.map(c => {
          const txn = c.transaction || {};
          const items = Array.isArray(txn.items) ? txn.items : [];
          const itemsPreview = c.itemsSummary || items.map(i => `${i.name} ×${i.quantity}`).join(", ") || "—";
          const customer = c.customerName || txn.customerName || "Walk-in Customer";
          const payMethod = c.paymentMethod || txn.paymentMethod || "Cash";
          const netProfit = c.netProfit !== undefined ? Number(c.netProfit) : Number(txn.netProfit || 0);
          const safeCopyId = this.escapeHtml(c.copyId);
          return `
            <tr>
              <td>
                <span class="code-id-pill">${safeCopyId}</span>
                <div style="font-size:0.72rem;color:var(--text-muted);margin-top:3px;">${new Date(c.copiedAt).toLocaleString()}</div>
              </td>
              <td><span class="badge ${c.eventType === "REFUND" ? "badge-danger" : "badge-success"}">${this.escapeHtml(c.eventType)}</span></td>
              <td>
                <div style="font-weight:600;font-size:0.8rem;">${this.escapeHtml(c.actorName)}</div>
                <div style="font-size:0.7rem;color:var(--text-muted);font-family:var(--font-mono);">${this.escapeHtml((c.actorRole || "system").toUpperCase())} • ${this.escapeHtml(c.actorId)}</div>
                ${c.actorEmail ? `<div style="font-size:0.7rem;color:var(--accent-secondary);">${this.escapeHtml(c.actorEmail)}</div>` : ""}
              </td>
              <td>
                <div style="font-weight:600;font-size:0.8rem;">${this.escapeHtml(customer)} <span class="badge badge-secondary" style="margin-left:4px;">${this.escapeHtml(payMethod)}</span></div>
                <div style="font-size:0.74rem;color:var(--text-secondary);margin-top:2px;max-width:260px;white-space:normal;">${this.escapeHtml(itemsPreview)}</div>
              </td>
              <td>
                <strong>${this.escapeHtml(c.invoiceNumber)}</strong>
                <div style="font-size:0.78rem;color:var(--accent-secondary);font-weight:600;">${cur}${Number(c.grandTotal || 0).toFixed(2)}</div>
                <div style="font-size:0.7rem;color:var(--text-muted);">Profit: ${cur}${netProfit.toFixed(2)}</div>
              </td>
              <td>
                <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
                  <button class="btn btn-secondary btn-sm" onclick="authManager.viewCopyJSON('${safeCopyId}')">View JSON</button>
                  <button class="btn btn-secondary btn-sm" onclick="authManager.downloadCopyJSON('${safeCopyId}')">Download</button>
                </div>
              </td>
            </tr>
          `;
        }).join("");
      }
    }

    // 3. Sales Data Table
    const salesBody = document.getElementById("dev-sales-table-body");
    if (salesBody) {
      let filteredSales = salesTxns;
      if (searchQ) {
        filteredSales = filteredSales.filter(t => {
          const itemsStr = Array.isArray(t.items) ? t.items.map(i => i.name).join(" ").toLowerCase() : "";
          const cb = t.createdBy || {};
          return (
            (t.invoiceNumber || "").toLowerCase().includes(searchQ) ||
            (t.customerName || "").toLowerCase().includes(searchQ) ||
            (t.paymentMethod || "").toLowerCase().includes(searchQ) ||
            (t.status || "").toLowerCase().includes(searchQ) ||
            (cb.name || "").toLowerCase().includes(searchQ) ||
            (cb.id || "").toLowerCase().includes(searchQ) ||
            (cb.email || "").toLowerCase().includes(searchQ) ||
            itemsStr.includes(searchQ)
          );
        });
      }
      if (filteredSales.length === 0) {
        salesBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--text-muted);">No sales data recorded yet.</td></tr>`;
      } else {
        salesBody.innerHTML = filteredSales.map(t => {
          const cb = t.createdBy || { role: "system", id: "SYSTEM", name: "System", email: "" };
          const items = Array.isArray(t.items) ? t.items : [];
          const itemsPreview = items.map(i => `${i.name} ×${i.quantity}`).join(", ") || "—";
          const isRefunded = t.status === "Refunded";
          return `
            <tr style="${isRefunded ? "opacity:0.65;" : ""}">
              <td>
                <strong>${this.escapeHtml(t.invoiceNumber)}</strong>
                <div style="font-size:0.72rem;color:var(--text-muted);">${new Date(t.timestamp).toLocaleString()}</div>
              </td>
              <td>
                <div style="font-weight:600;font-size:0.8rem;">${this.escapeHtml(cb.name || "User")}</div>
                <div style="font-size:0.7rem;color:var(--text-muted);font-family:var(--font-mono);">${this.escapeHtml((cb.role || "user").toUpperCase())} • ${this.escapeHtml(cb.id || "-")}</div>
                ${cb.email ? `<div style="font-size:0.7rem;color:var(--accent-secondary);">${this.escapeHtml(cb.email)}</div>` : ""}
              </td>
              <td>
                <div style="font-weight:600;font-size:0.8rem;">${this.escapeHtml(t.customerName || "Walk-in Customer")}</div>
                <span class="badge badge-secondary" style="margin-top:2px;">${this.escapeHtml(t.paymentMethod || "Cash")}</span>
              </td>
              <td style="font-size:0.75rem;color:var(--text-secondary);max-width:240px;white-space:normal;">${this.escapeHtml(itemsPreview)}</td>
              <td style="font-size:0.74rem;color:var(--text-secondary);">
                <div>Sub: ${cur}${Number(t.subtotal || 0).toFixed(2)} • Tax: ${cur}${Number(t.taxAmount || 0).toFixed(2)}</div>
                <div>Disc: -${cur}${Number(t.discountAmount || 0).toFixed(2)} • <strong style="color:var(--accent-success);">Profit: ${cur}${Number(t.netProfit || 0).toFixed(2)}</strong></div>
              </td>
              <td>
                <div style="font-weight:700;font-size:0.85rem;color:var(--accent-secondary);">${cur}${Number(t.grandTotal || 0).toFixed(2)}</div>
                <span class="badge ${isRefunded ? "badge-danger" : "badge-success"}">${this.escapeHtml(t.status || "Completed")}</span>
              </td>
            </tr>
          `;
        }).join("");
      }
    }

    // 4. Saved Developer Activities & Audit Log Table
    const actBody = document.getElementById("dev-activity-table-body");
    if (actBody) {
      let logs = Array.isArray(vault.activityLog) ? vault.activityLog : [];
      if (searchQ) {
        logs = logs.filter(a =>
          (a.action || "").toLowerCase().includes(searchQ) ||
          (a.summary || "").toLowerCase().includes(searchQ) ||
          (a.developerId || "").toLowerCase().includes(searchQ)
        );
      }
      if (logs.length === 0) {
        actBody.innerHTML = `<tr><td colspan="4" style="text-align:center;padding:1.5rem;color:var(--text-muted);">No Developer activities recorded yet.</td></tr>`;
      } else {
        actBody.innerHTML = logs.slice(0, 60).map(a => `
          <tr>
            <td style="font-size:0.74rem;color:var(--text-muted);">${new Date(a.timestamp).toLocaleString()}</td>
            <td><span class="badge badge-secondary">${this.escapeHtml(a.action)}</span></td>
            <td style="font-family:var(--font-mono);font-size:0.74rem;">${this.escapeHtml(a.developerId || "-")}</td>
            <td style="font-size:0.78rem;color:var(--text-primary);">${this.escapeHtml(a.summary)}</td>
          </tr>
        `).join("");
      }
    }
  }

  updateBulkSelectionUI() {
    const bulkBar = document.getElementById("dev-users-bulk-bar");
    const countEl = document.getElementById("dev-selected-count");
    const selectAll = document.getElementById("dev-users-select-all");
    const rowChecks = Array.from(document.querySelectorAll("#dev-users-table-body .dev-user-row-check"));
    const n = this.selectedUserIds.size;
    if (bulkBar) bulkBar.style.display = n > 0 ? "flex" : "none";
    if (countEl) countEl.textContent = `${n} selected`;
    if (selectAll) {
      selectAll.checked = rowChecks.length > 0 && rowChecks.every(cb => cb.checked);
      selectAll.indeterminate = rowChecks.some(cb => cb.checked) && !selectAll.checked;
    }
  }

  copyText(text, toastMsg = "Copied to clipboard") {
    navigator.clipboard?.writeText(text).then(() => {
      if (window.notifications) window.notifications.info("Copied", toastMsg);
    }).catch(() => { });
  }

  openJsonViewer(title, jsonString, filename) {
    const modal = document.getElementById("modal-json-viewer");
    const titleEl = document.getElementById("json-viewer-title");
    const preEl = document.getElementById("json-viewer-pre");
    const btnCopy = document.getElementById("btn-json-copy");
    const btnDl = document.getElementById("btn-json-download");
    if (!modal || !preEl) return;

    if (titleEl) titleEl.textContent = title;
    preEl.textContent = jsonString;
    if (btnCopy) btnCopy.onclick = () => this.copyText(jsonString, "JSON copied to clipboard.");
    if (btnDl) btnDl.onclick = () => this.downloadJSON(filename, jsonString);
    modal.classList.add("active");
  }

  viewCopyJSON(copyId) {
    if (!this.requireDeveloper("viewing Developer Vault copies")) return;
    const copy = this.getVault().transactionCopies.find(c => c.copyId === copyId);
    if (copy) this.openJsonViewer(`Transaction Copy: ${copy.invoiceNumber}`, JSON.stringify(copy, null, 2), `${copy.invoiceNumber}_copy.json`);
  }

  viewUserDetailsJSON(uniqueId) {
    if (!this.requireDeveloper("viewing complete user details")) return;
    const vault = this.getVault();
    const upperId = String(uniqueId || "").toUpperCase();
    const user = vault.users.find(u => (u.uniqueId || "").toUpperCase() === upperId);
    if (!user) return;
    const userCopies = vault.transactionCopies.filter(c => (c.actorId || "").toUpperCase() === upperId);
    const salesTxns = window.appStore
      ? window.appStore.getTransactions().filter(t => ((t.createdBy && t.createdBy.id) || "").toUpperCase() === upperId)
      : [];
    const userActivities = (vault.activityLog || []).filter(a => a.meta && String(a.meta.uniqueId || "").toUpperCase() === upperId);
    const fullRecord = {
      userProfile: {
        id: user.id,
        uniqueId: user.uniqueId,
        name: user.name,
        email: user.email || "",
        status: user.status,
        hasPassword: !!(user.passwordHash || user.passcode),
        notes: user.notes || "",
        createdAt: user.createdAt,
        permittedAt: user.permittedAt,
        lastLoginAt: user.lastLoginAt
      },
      summary: {
        totalSalesOrders: salesTxns.filter(t => t.status !== "Refunded").length,
        refundedOrders: salesTxns.filter(t => t.status === "Refunded").length,
        totalSalesRevenue: Number(salesTxns.filter(t => t.status !== "Refunded").reduce((s, t) => s + Number(t.grandTotal || 0), 0).toFixed(2)),
        totalNetProfit: Number(salesTxns.filter(t => t.status !== "Refunded").reduce((s, t) => s + Number(t.netProfit || 0), 0).toFixed(2)),
        archivedTransactionCopies: userCopies.length
      },
      salesData: salesTxns,
      transactionCopies: userCopies,
      activityHistory: userActivities
    };
    this.openJsonViewer(
      `User Vault Details: ${user.name} (${user.uniqueId})`,
      JSON.stringify(fullRecord, null, 2),
      `User_${user.uniqueId}_details.json`
    );
  }

  downloadCopyJSON(copyId) {
    if (!this.requireDeveloper("downloading Developer Vault copies")) return;
    const copy = this.getVault().transactionCopies.find(c => c.copyId === copyId);
    if (copy) this.downloadJSON(`${copy.invoiceNumber}_${copy.copyId}.json`, copy);
  }

  viewSnapshotJSON(snapshotId) {
    if (!this.requireDeveloper("viewing JSON snapshots")) return;
    const snap = this.getVault().jsonSnapshots.find(s => s.snapshotId === snapshotId);
    if (!snap) return;
    let pretty = snap.jsonCopy;
    try { pretty = JSON.stringify(JSON.parse(snap.jsonCopy), null, 2); } catch (e) { }
    this.openJsonViewer(`JSON Snapshot: ${snap.snapshotId}`, pretty, `${snap.snapshotId}.json`);
  }

  downloadSnapshotJSON(snapshotId) {
    if (!this.requireDeveloper("downloading JSON snapshots")) return;
    const snap = this.getVault().jsonSnapshots.find(s => s.snapshotId === snapshotId);
    if (!snap) return;
    let pretty = snap.jsonCopy;
    try { pretty = JSON.stringify(JSON.parse(snap.jsonCopy), null, 2); } catch (e) { }
    this.downloadJSON(`${snap.snapshotId}.json`, pretty);
  }
}

window.authManager = new AuthManager();
