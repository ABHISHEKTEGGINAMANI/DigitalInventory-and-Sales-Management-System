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
    this.MAX_JSON_SNAPSHOTS = 30;
    this.ensureVault();
  }

  defaultVault() {
    return {
      developer: {
        isConfigured: false,
        developerId: "",
        passwordHash: "",
        name: "Developer",
        recoveryEmail: this.RECOVERY_EMAIL,
        recoveryCode: null,
        recoveryExpiresAt: 0,
        emailjs: { ...this.DEFAULT_EMAILJS }
      },
      users: [],
      transactionCopies: [],
      jsonSnapshots: []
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
        jsonSnapshots: Array.isArray(parsed.jsonSnapshots) ? parsed.jsonSnapshots : []
      };
    } catch (e) {
      return this.defaultVault();
    }
  }

  saveVault(vault) {
    try {
      localStorage.setItem(this.VAULT_KEY, JSON.stringify(vault));
    } catch (e) {
      if (vault.jsonSnapshots && vault.jsonSnapshots.length > 5) {
        vault.jsonSnapshots = vault.jsonSnapshots.slice(0, 5);
        localStorage.setItem(this.VAULT_KEY, JSON.stringify(vault));
      } else {
        console.error("Failed to persist developer vault:", e);
      }
    }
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
      const raw = localStorage.getItem(this.SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw);
      if (!session || !session.role) return null;

      if (session.role === "user") {
        const vault = this.getVault();
        const user = vault.users.find(u => u.uniqueId === session.id);
        if (!user || user.status !== "permitted") {
          localStorage.removeItem(this.SESSION_KEY);
          return null;
        }
        session.name = user.name;
      } else if (session.role === "developer") {
        const vault = this.getVault();
        if (!vault.developer.isConfigured || (session.id || "").toUpperCase() !== (vault.developer.developerId || "").toUpperCase()) {
          localStorage.removeItem(this.SESSION_KEY);
          return null;
        }
      }
      return session;
    } catch (e) {
      return null;
    }
  }

  setSession(session) {
    localStorage.setItem(this.SESSION_KEY, JSON.stringify(session));
    this.applyRoleBarrier();
  }

  logout() {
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

  async setupDeveloperOnce({ developerId, password, confirmPassword, emailjs = {} }) {
    const vault = this.getVault();
    if (vault.developer.isConfigured) {
      return { ok: false, error: "Developer ID and Password have already been created (one-time setup complete)." };
    }
    const cleanId = (developerId || "").trim().toUpperCase();
    if (cleanId.length < 3) {
      return { ok: false, error: "Developer ID must be at least 3 characters." };
    }
    if (!password || password.length < 4) {
      return { ok: false, error: "Password must be at least 4 characters." };
    }
    if (password !== confirmPassword) {
      return { ok: false, error: "Passwords do not match." };
    }

    vault.developer.isConfigured = true;
    vault.developer.developerId = cleanId;
    vault.developer.passwordHash = await this.hashSecret(password);
    vault.developer.recoveryEmail = this.RECOVERY_EMAIL;
    if (emailjs.serviceId || emailjs.templateId || emailjs.publicKey) {
      vault.developer.emailjs = {
        serviceId: (emailjs.serviceId || "").trim() || this.DEFAULT_EMAILJS.serviceId,
        templateId: (emailjs.templateId || "").trim(),
        publicKey: (emailjs.publicKey || "").trim()
      };
    }
    this.saveVault(vault);

    this.setSession({
      role: "developer",
      id: cleanId,
      name: "Developer",
      loginAt: new Date().toISOString()
    });
    return { ok: true };
  }

  async loginDeveloper({ developerId, password }) {
    const vault = this.getVault();
    if (!vault.developer.isConfigured) {
      return { ok: false, error: "Complete the one-time Developer ID & Password setup first." };
    }
    const cleanId = (developerId || "").trim().toUpperCase();
    const storedId = (vault.developer.developerId || "").trim().toUpperCase();
    const hash = await this.hashSecret(password || "");
    if (cleanId !== storedId || hash !== vault.developer.passwordHash) {
      return { ok: false, error: "Invalid Developer ID or Password." };
    }

    this.setSession({
      role: "developer",
      id: storedId,
      name: "Developer",
      loginAt: new Date().toISOString()
    });
    return { ok: true };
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
      message: extra.message || `Your ApexFlow one-time Developer recovery code is: ${code} (valid for 10 minutes).`,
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

  async sendDeveloperRecoveryCode(emailInput, emailjsOverride = {}) {
    const cleanEmail = (emailInput || "").trim().toLowerCase();
    if (cleanEmail !== this.RECOVERY_EMAIL.toLowerCase()) {
      return { ok: false, error: "Entered email does not match the registered Developer recovery Gmail." };
    }

    const vault = this.getVault();
    if (emailjsOverride.serviceId || emailjsOverride.templateId || emailjsOverride.publicKey) {
      vault.developer.emailjs = {
        serviceId: (emailjsOverride.serviceId || vault.developer.emailjs?.serviceId || this.DEFAULT_EMAILJS.serviceId).trim(),
        templateId: (emailjsOverride.templateId || vault.developer.emailjs?.templateId || "").trim(),
        publicKey: (emailjsOverride.publicKey || vault.developer.emailjs?.publicKey || "").trim()
      };
      this.saveVault(vault);
    }

    const ejs = vault.developer.emailjs || {};
    if (!this.isEmailJsConfigured(ejs)) {
      return {
        ok: false,
        error: "EmailJS relay is not configured. Enter your Template ID and Public Key (Service ID: service_nfs7ikt) to send recovery codes via Gmail."
      };
    }

    const code = this.generateRecoveryCode();

    try {
      await this.sendViaEmailJs(ejs, this.buildEmailJsParams(code, this.RECOVERY_EMAIL));
      vault.developer.recoveryCode = code;
      vault.developer.recoveryExpiresAt = Date.now() + 10 * 60 * 1000;
      this.saveVault(vault);
      return { ok: true, emailed: true };
    } catch (err) {
      return { ok: false, error: `EmailJS delivery failed: ${err.message || err.text || "Check EmailJS Service ID, Template ID, and Public Key."}` };
    }
  }

  async testEmailJsRelay() {
    if (!this.requireDeveloper("testing EmailJS relay")) return false;
    const vault = this.getVault();
    const ejs = vault.developer.emailjs || {};
    if (!this.isEmailJsConfigured(ejs)) {
      if (window.notifications) window.notifications.warning("Missing Keys", "Enter and save EmailJS Service ID, Template ID, and Public Key first.");
      return false;
    }
    try {
      await this.sendViaEmailJs(ejs, this.buildEmailJsParams("TEST-123456", this.RECOVERY_EMAIL));
      if (window.notifications) window.notifications.success("EmailJS Relay Working", "Test recovery email sent to your registered Developer Gmail.");
      return true;
    } catch (err) {
      if (window.notifications) window.notifications.danger("EmailJS Test Failed", err.message || err.text || "Could not send test email.");
      return false;
    }
  }

  async resetDeveloperCredentials({ code, newDeveloperId, newPassword, confirmPassword }) {
    const vault = this.getVault();
    const normalizeCode = s => String(s || "").trim().toUpperCase().replace(/\s+/g, "").replace(/^REC-/, "");
    const cleanCode = normalizeCode(code);
    const storedCode = normalizeCode(vault.developer.recoveryCode);
    if (!storedCode || cleanCode !== storedCode) {
      return { ok: false, error: "Invalid recovery code. Please check the 6-digit code sent to your Gmail." };
    }
    if (Date.now() > vault.developer.recoveryExpiresAt) {
      return { ok: false, error: "Recovery code expired (10 min limit). Request a new code." };
    }
    const cleanId = (newDeveloperId || "").trim().toUpperCase();
    if (cleanId.length < 3) {
      return { ok: false, error: "New Developer ID must be at least 3 characters." };
    }
    if (!newPassword || newPassword.length < 4) {
      return { ok: false, error: "New Password must be at least 4 characters." };
    }
    if (newPassword !== confirmPassword) {
      return { ok: false, error: "New Passwords do not match." };
    }

    vault.developer.isConfigured = true;
    vault.developer.developerId = cleanId;
    vault.developer.passwordHash = await this.hashSecret(newPassword);
    vault.developer.recoveryCode = null;
    vault.developer.recoveryExpiresAt = 0;
    this.saveVault(vault);

    this.setSession({
      role: "developer",
      id: cleanId,
      name: "Developer",
      loginAt: new Date().toISOString()
    });
    return { ok: true };
  }

  async loginUser({ uniqueId, email = "", password = "" }) {
    const cleanId = (uniqueId || "").trim().toUpperCase().replace(/\s+/g, "");
    const cleanEmail = (email || "").trim().toLowerCase();
    if (!cleanId) return { ok: false, error: "Please enter your Unique User ID." };
    if (!cleanEmail) return { ok: false, error: "Please enter your Email ID." };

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
    const vault = this.getVault();
    const existing = vault.users.find(u => (u.email || "").toLowerCase() === cleanEmail);
    if (existing) {
      if (existing.status === "pending") return { ok: false, error: "An access request for this Email ID is already pending Developer permission." };
      if (existing.status === "permitted") return { ok: false, error: "This Email ID already has a permitted account. Use Forgot Password / Unique ID if needed." };
      return { ok: false, error: "Access for this Email ID has been revoked by the Developer." };
    }
    const uniqueId = this.generateUniqueUserId();
    const passwordHash = password && password.trim() ? await this.hashSecret(password.trim()) : "";
    const record = {
      id: "u-" + Date.now(),
      uniqueId,
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      status: "pending",
      notes: notes.trim(),
      createdAt: new Date().toISOString(),
      permittedAt: null,
      lastLoginAt: null
    };
    vault.users.unshift(record);
    this.saveVault(vault);
    if (this.isDeveloper()) this.renderDeveloperConsole();
    return { ok: true, user: record };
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
    const passwordHash = password && password.trim() ? await this.hashSecret(password.trim()) : "";
    const record = {
      id: "u-" + Date.now(),
      uniqueId: finalId,
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      status: "permitted",
      notes: (notes || "").trim(),
      createdAt: new Date().toISOString(),
      permittedAt: new Date().toISOString(),
      lastLoginAt: null
    };
    vault.users.unshift(record);
    this.saveVault(vault);
    this.renderDeveloperConsole();
    return record;
  }

  setUserStatus(uniqueId, status) {
    if (!this.requireDeveloper("updating user permissions")) return false;
    const vault = this.getVault();
    const user = vault.users.find(u => u.uniqueId === uniqueId);
    if (!user) return false;
    user.status = status;
    if (status === "permitted") user.permittedAt = new Date().toISOString();
    this.saveVault(vault);
    this.renderDeveloperConsole();
    return true;
  }

  deleteUser(uniqueId) {
    if (!this.requireDeveloper("deleting users")) return false;
    const vault = this.getVault();
    vault.users = vault.users.filter(u => u.uniqueId !== uniqueId);
    this.saveVault(vault);
    this.renderDeveloperConsole();
    return true;
  }

  archiveTransactionCopy(eventType, txn) {
    const vault = this.getVault();
    const session = this.getSession();
    const actorRole = session ? session.role : "system";
    const actorId = session ? session.id : "SYSTEM";
    const actorName = session ? session.name : "System";

    const copyRecord = {
      copyId: "COPY-" + Date.now() + "-" + Math.floor(100 + Math.random() * 900),
      copiedAt: new Date().toISOString(),
      eventType,
      actorRole,
      actorId,
      actorName,
      invoiceNumber: txn.invoiceNumber,
      grandTotal: txn.grandTotal,
      transaction: JSON.parse(JSON.stringify(txn))
    };

    vault.transactionCopies.unshift(copyRecord);
    vault.jsonSnapshots.unshift(this.buildSnapshotObject(`${eventType}:${txn.invoiceNumber}`, actorId, actorRole));
    if (vault.jsonSnapshots.length > this.MAX_JSON_SNAPSHOTS) {
      vault.jsonSnapshots = vault.jsonSnapshots.slice(0, this.MAX_JSON_SNAPSHOTS);
    }

    this.saveVault(vault);
    if (this.isDeveloper()) this.renderDeveloperConsole();
    return copyRecord;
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
    const jsonCopy = JSON.stringify(payload, null, 2);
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
    const vault = this.getVault();
    const setupBox = document.getElementById("dev-onetime-setup-box");
    const signinBox = document.getElementById("dev-signin-box");
    const recBox = document.getElementById("dev-recovery-box");

    if (!vault.developer.isConfigured) {
      if (setupBox) setupBox.style.display = "block";
      if (signinBox) signinBox.style.display = "none";
      if (recBox) recBox.style.display = "none";
      const setupDevId = document.getElementById("setup-dev-id");
      if (setupDevId && !setupDevId.value) setupDevId.value = this.generateUniqueDeveloperId();
    } else {
      if (setupBox) setupBox.style.display = "none";
      if (signinBox) signinBox.style.display = "block";
      if (recBox) recBox.style.display = "none";
    }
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
    document.getElementById("btn-gen-setup-dev-id")?.addEventListener("click", () => {
      const el = document.getElementById("setup-dev-id");
      if (el) el.value = this.generateUniqueDeveloperId();
    });
    document.getElementById("btn-gen-rec-dev-id")?.addEventListener("click", () => {
      const el = document.getElementById("rec-new-dev-id");
      if (el) el.value = this.generateUniqueDeveloperId();
    });
    document.getElementById("btn-gen-new-user-id")?.addEventListener("click", () => {
      const el = document.getElementById("dev-new-user-id");
      if (el) el.value = this.generateUniqueUserId();
    });

    // Developer One-Time Setup Form
    const formDevSetup = document.getElementById("form-dev-setup");
    const setupErr = document.getElementById("auth-dev-setup-error");
    formDevSetup?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (setupErr) setupErr.classList.remove("visible");
      const res = await this.setupDeveloperOnce({
        developerId: document.getElementById("setup-dev-id").value,
        password: document.getElementById("setup-dev-pass").value,
        confirmPassword: document.getElementById("setup-dev-pass-confirm").value
      });
      if (!res.ok) {
        if (setupErr) { setupErr.textContent = res.error; setupErr.classList.add("visible"); }
        return;
      }
      formDevSetup.reset();
      if (window.notifications) window.notifications.success("Developer Account Created", "One-time setup complete. Full Developer access unlocked.");
      if (window.onAuthSessionStarted) window.onAuthSessionStarted();
    });

    // Developer Sign-In Form
    const formDevLogin = document.getElementById("form-dev-login");
    const devErr = document.getElementById("auth-dev-error");
    formDevLogin?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (devErr) devErr.classList.remove("visible");
      const res = await this.loginDeveloper({
        developerId: document.getElementById("login-dev-id").value,
        password: document.getElementById("login-dev-password").value
      });
      if (!res.ok) {
        if (devErr) { devErr.textContent = res.error; devErr.classList.add("visible"); }
        return;
      }
      formDevLogin.reset();
      if (window.notifications) window.notifications.success("Developer Access Active", "Developer section & Vault unlocked.");
      if (window.onAuthSessionStarted) window.onAuthSessionStarted();
    });

    // Forgot Developer ID / Password Toggle
    const signinBox = document.getElementById("dev-signin-box");
    const recBox = document.getElementById("dev-recovery-box");
    document.getElementById("btn-dev-forgot")?.addEventListener("click", () => {
      if (signinBox) signinBox.style.display = "none";
      if (recBox) recBox.style.display = "block";
    });
    document.getElementById("btn-dev-back-signin")?.addEventListener("click", () => {
      if (recBox) recBox.style.display = "none";
      if (signinBox) signinBox.style.display = "block";
    });

    // Send Unique Recovery Code to Gmail
    const formSendCode = document.getElementById("form-dev-send-code");
    const recStatus = document.getElementById("dev-recovery-status");
    const recErr = document.getElementById("dev-recovery-error");
    const recStep2 = document.getElementById("form-dev-reset-creds");
    formSendCode?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (recErr) recErr.classList.remove("visible");
      if (recStatus) recStatus.classList.remove("visible");
      const email = document.getElementById("rec-dev-email").value;
      const res = await this.sendDeveloperRecoveryCode(email);
      if (!res.ok) {
        if (recErr) { recErr.textContent = res.error; recErr.classList.add("visible"); }
        return;
      }
      if (recStep2) {
        recStep2.style.display = "block";
        const newDevInp = document.getElementById("rec-new-dev-id");
        if (newDevInp && !newDevInp.value) newDevInp.value = this.generateUniqueDeveloperId();
      }
      if (recStatus) {
        recStatus.innerHTML = "Unique recovery code sent via EmailJS to your registered Developer Gmail (valid for 10 minutes). Check your inbox and enter it below.";
        recStatus.classList.add("visible");
      }
    });

    // Verify Code & Change Developer ID + Password
    recStep2?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (recErr) recErr.classList.remove("visible");
      const res = await this.resetDeveloperCredentials({
        code: document.getElementById("rec-code-input").value,
        newDeveloperId: document.getElementById("rec-new-dev-id").value,
        newPassword: document.getElementById("rec-new-dev-pass").value,
        confirmPassword: document.getElementById("rec-new-dev-pass-confirm").value
      });
      if (!res.ok) {
        if (recErr) { recErr.textContent = res.error; recErr.classList.add("visible"); }
        return;
      }
      recStep2.reset();
      if (window.notifications) window.notifications.success("Credentials Updated", "Developer ID & Password changed. Signed in with full access.");
      if (window.onAuthSessionStarted) window.onAuthSessionStarted();
    });

    // Logout
    document.getElementById("btn-logout")?.addEventListener("click", () => {
      this.logout();
      if (window.notifications) window.notifications.info("Signed Out", "Session closed.");
    });

    // Developer Console: Create & Permit User
    const formCreateUser = document.getElementById("form-dev-create-user");
    formCreateUser?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const user = await this.createAndPermitUser({
        uniqueId: document.getElementById("dev-new-user-id")?.value || "",
        name: document.getElementById("dev-new-user-name").value,
        email: document.getElementById("dev-new-user-email")?.value || "",
        password: document.getElementById("dev-new-user-passcode").value,
        notes: document.getElementById("dev-new-user-notes").value
      });
      if (user) {
        formCreateUser.reset();
        const uidInp = document.getElementById("dev-new-user-id");
        if (uidInp) uidInp.value = this.generateUniqueUserId();
        if (window.notifications) window.notifications.success("User ID Permitted", `Created ${user.name} with Unique ID: ${user.uniqueId}`);
      }
    });

    // Vault Snapshot & Export buttons
    document.getElementById("btn-dev-capture-snapshot")?.addEventListener("click", () => this.captureManualSnapshot());
    document.getElementById("btn-dev-export-txns")?.addEventListener("click", () => {
      if (!this.requireDeveloper("exporting Developer transaction archive")) return;
      this.downloadJSON(`ApexFlow_Dev_Transaction_Copies_${new Date().toISOString().slice(0, 10)}.json`, this.getVault().transactionCopies);
      if (window.notifications) window.notifications.success("Archive Downloaded", "All transaction history copies exported as JSON.");
    });
    document.getElementById("btn-dev-export-vault")?.addEventListener("click", () => {
      if (!this.requireDeveloper("exporting Master Developer Vault")) return;
      this.downloadJSON(`ApexFlow_Master_Developer_Vault_${new Date().toISOString().slice(0, 10)}.json`, this.getVault());
      if (window.notifications) window.notifications.success("Vault Exported", "Complete Developer Storage JSON downloaded.");
    });
    document.getElementById("dev-txn-search")?.addEventListener("input", () => this.renderDeveloperConsole());

    this.applyRoleBarrier();
    this.renderAuthGateState();
  }

  renderDeveloperConsole() {
    if (!this.isDeveloper()) return;
    const vault = this.getVault();
    const cur = window.appStore ? window.appStore.getSettings().currency : "₹";

    const permittedCount = vault.users.filter(u => u.status === "permitted").length;
    const pendingCount = vault.users.filter(u => u.status === "pending").length;
    const vaultKB = ((localStorage.getItem(this.VAULT_KEY) || "").length / 1024).toFixed(1);

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setTxt("dev-kpi-users", `${permittedCount} Active`);
    setTxt("dev-kpi-pending", `${pendingCount} Pending Request${pendingCount !== 1 ? "s" : ""}`);
    setTxt("dev-kpi-txn-copies", vault.transactionCopies.length);
    setTxt("dev-kpi-json-copies", vault.jsonSnapshots.length);
    setTxt("dev-kpi-storage-kb", `${vaultKB} KB`);
    setTxt("dev-active-id-display", vault.developer.developerId || "Not Set");
    const newUserIdInp = document.getElementById("dev-new-user-id");
    if (newUserIdInp && !newUserIdInp.value) newUserIdInp.value = this.generateUniqueUserId();

    const pendingBadge = document.getElementById("sidebar-pending-users");
    if (pendingBadge) {
      pendingBadge.textContent = pendingCount;
      pendingBadge.style.display = pendingCount > 0 ? "inline-flex" : "none";
    }

    const usersBody = document.getElementById("dev-users-table-body");
    if (usersBody) {
      if (vault.users.length === 0) {
        usersBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--text-muted);">No users created or requested yet. Create a permitted user above to issue a Unique ID.</td></tr>`;
      } else {
        usersBody.innerHTML = vault.users.map(u => {
          const badgeCls = u.status === "permitted" ? "badge-success" : u.status === "pending" ? "badge-warning" : "badge-danger";
          const lastLogin = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : "Never";
          return `
            <tr>
              <td>
                <span class="code-id-pill">${u.uniqueId}</span>
                <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px;margin-left:4px;font-size:0.7rem;" onclick="authManager.copyText('${u.uniqueId}', 'Unique ID copied!')">Copy</button>
              </td>
              <td>
                <strong>${u.name}</strong>
                ${u.email ? `<div style="font-size:0.73rem;color:var(--accent-secondary);">${u.email}</div>` : `<div style="font-size:0.72rem;color:var(--text-muted);">Email pending first sign-in</div>`}
                ${u.notes ? `<div style="font-size:0.72rem;color:var(--text-muted);">${u.notes}</div>` : ""}
              </td>
              <td><span class="badge ${badgeCls}">${u.status}</span></td>
              <td style="font-size:0.75rem;color:var(--text-secondary);">All Features + Txn JSON<br><span style="color:var(--text-muted);">(No Developer Section)</span></td>
              <td style="font-size:0.75rem;color:var(--text-muted);">${lastLogin}</td>
              <td>
                <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
                  ${u.status !== "permitted" ? `<button class="btn btn-success btn-sm" onclick="authManager.setUserStatus('${u.uniqueId}','permitted')">Permit</button>` : ""}
                  ${u.status === "permitted" ? `<button class="btn btn-warning btn-sm" onclick="authManager.setUserStatus('${u.uniqueId}','revoked')">Revoke</button>` : ""}
                  <button class="btn btn-outline-danger btn-sm" onclick="authManager.deleteUser('${u.uniqueId}')">Delete</button>
                </div>
              </td>
            </tr>
          `;
        }).join("");
      }
    }

    const txnBody = document.getElementById("dev-txncopies-table-body");
    const searchQ = (document.getElementById("dev-txn-search")?.value || "").trim().toLowerCase();
    if (txnBody) {
      let copies = vault.transactionCopies;
      if (searchQ) {
        copies = copies.filter(c =>
          c.invoiceNumber.toLowerCase().includes(searchQ) ||
          c.actorId.toLowerCase().includes(searchQ) ||
          c.actorName.toLowerCase().includes(searchQ) ||
          c.eventType.toLowerCase().includes(searchQ)
        );
      }
      if (copies.length === 0) {
        txnBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--text-muted);">No transaction history copies stored yet. Every sale or refund automatically saves a copy here.</td></tr>`;
      } else {
        txnBody.innerHTML = copies.map(c => `
          <tr>
            <td><span class="code-id-pill">${c.copyId}</span></td>
            <td style="font-size:0.78rem;">${new Date(c.copiedAt).toLocaleString()}</td>
            <td><span class="badge ${c.eventType === "REFUND" ? "badge-danger" : "badge-success"}">${c.eventType}</span></td>
            <td>
              <div style="font-weight:600;font-size:0.8rem;">${c.actorName}</div>
              <div style="font-size:0.7rem;color:var(--text-muted);font-family:var(--font-mono);">${c.actorRole.toUpperCase()} • ${c.actorId}</div>
            </td>
            <td><strong>${c.invoiceNumber}</strong><div style="font-size:0.75rem;color:var(--accent-secondary);">${cur}${Number(c.grandTotal || 0).toFixed(2)}</div></td>
            <td>
              <div style="display:flex;gap:0.35rem;">
                <button class="btn btn-secondary btn-sm" onclick="authManager.viewCopyJSON('${c.copyId}')">View JSON</button>
                <button class="btn btn-secondary btn-sm" onclick="authManager.downloadCopyJSON('${c.copyId}')">Download</button>
              </div>
            </td>
          </tr>
        `).join("");
      }
    }

    const snapBody = document.getElementById("dev-snapshots-table-body");
    if (snapBody) {
      if (vault.jsonSnapshots.length === 0) {
        snapBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--text-muted);">No JSON snapshots stored yet.</td></tr>`;
      } else {
        snapBody.innerHTML = vault.jsonSnapshots.map(s => `
          <tr>
            <td><span class="code-id-pill">${s.snapshotId}</span></td>
            <td style="font-size:0.78rem;">${new Date(s.timestamp).toLocaleString()}</td>
            <td><strong>${s.triggerEvent}</strong></td>
            <td style="font-family:var(--font-mono);font-size:0.75rem;">${s.actorId}</td>
            <td style="font-size:0.78rem;">${s.productCount} SKUs • ${s.txCount} Txns (${(s.byteSize / 1024).toFixed(1)} KB)</td>
            <td>
              <div style="display:flex;gap:0.35rem;">
                <button class="btn btn-secondary btn-sm" onclick="authManager.viewSnapshotJSON('${s.snapshotId}')">View JSON</button>
                <button class="btn btn-secondary btn-sm" onclick="authManager.downloadSnapshotJSON('${s.snapshotId}')">Download</button>
              </div>
            </td>
          </tr>
        `).join("");
      }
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

  downloadCopyJSON(copyId) {
    if (!this.requireDeveloper("downloading Developer Vault copies")) return;
    const copy = this.getVault().transactionCopies.find(c => c.copyId === copyId);
    if (copy) this.downloadJSON(`${copy.invoiceNumber}_${copy.copyId}.json`, copy);
  }

  viewSnapshotJSON(snapshotId) {
    if (!this.requireDeveloper("viewing JSON snapshots")) return;
    const snap = this.getVault().jsonSnapshots.find(s => s.snapshotId === snapshotId);
    if (snap) this.openJsonViewer(`JSON Snapshot: ${snap.snapshotId}`, snap.jsonCopy, `${snap.snapshotId}.json`);
  }

  downloadSnapshotJSON(snapshotId) {
    if (!this.requireDeveloper("downloading JSON snapshots")) return;
    const snap = this.getVault().jsonSnapshots.find(s => s.snapshotId === snapshotId);
    if (snap) this.downloadJSON(`${snap.snapshotId}.json`, snap.jsonCopy);
  }
}

window.authManager = new AuthManager();
