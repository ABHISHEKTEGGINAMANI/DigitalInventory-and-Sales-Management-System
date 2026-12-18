/**
 * ApexFlow Master Application Coordinator
 */

document.addEventListener("DOMContentLoaded", () => {
  // 0. Initialize Auth Gate & Offline Sync Engine
  if (window.authManager) {
    window.authManager.initAuthUI();
  }
  if (window.syncManager) {
    window.syncManager.init().then(() => {
      refreshAllViews();
      if (window.authManager && window.authManager.isDeveloper()) {
        switchView("developer");
      }
    });
  }

  // 1. Initialize Components
  window.initPOS();
  window.initInventory();
  window.initAnalytics();
  window.initCustomers();

  // 2. Tab Navigation
  const navItems = document.querySelectorAll(".nav-item[data-view]");
  const viewSections = document.querySelectorAll(".view-section");
  const pageTitle = document.getElementById("header-page-title");
  const pageSubtitle = document.getElementById("header-page-subtitle");

  const viewMeta = {
    dashboard: { title: "Executive Dashboard", subtitle: "Real-time store performance, revenue & inventory alerts" },
    pos: { title: "POS Billing Terminal", subtitle: "Scan items, apply discounts & generate tax invoices" },
    inventory: { title: "Inventory & Stock Catalog", subtitle: "Manage products, costs, profit margins & restock levels" },
    alerts: { title: "Low-Stock Alert & Procurement Center", subtitle: "Urgent inventory warnings and purchase reorder planning" },
    customers: { title: "Regular Customers & VIP Intelligence", subtitle: "Customer lifetime value, maximum purchases & loyalty rankings" },
    analytics: { title: "Sales Analytics & Reports", subtitle: "Revenue trends, best sellers & financial ledgers" },
    settings: { title: "Store Settings & Preferences", subtitle: "Configure store details, tax rates & backup data" },
    developer: { title: "Developer Vault", subtitle: "Every user details, user transaction data & sales data" }
  };

  function switchView(viewName) {
    if (window.authManager && window.authManager.isLoggedIn()) {
      if (window.authManager.isDeveloper()) {
        viewName = "developer";
      } else if (viewName === "developer" && !window.authManager.requireDeveloper("opening the Developer section")) {
        return;
      }
    }

    navItems.forEach(item => {
      item.classList.toggle("active", item.dataset.view === viewName);
    });

    viewSections.forEach(sec => {
      const isTarget = sec.id === `view-${viewName}`;
      sec.classList.toggle("active", isTarget);
    });

    if (viewMeta[viewName]) {
      if (pageTitle) pageTitle.textContent = viewMeta[viewName].title;
      if (pageSubtitle) pageSubtitle.textContent = viewMeta[viewName].subtitle;
    }

    // Close mobile sidebar if open
    closeMobileSidebar();

    // Contextual renders on tab activation
    if (viewName === "inventory") {
      window.inventoryManager.render();
    } else if (viewName === "analytics") {
      window.analyticsManager.render();
    } else if (viewName === "customers") {
      window.customerManager.render();
    } else if (viewName === "pos") {
      window.posTerminal.renderProducts();
      window.posTerminal.renderCart();
      const barcodeInput = document.getElementById("pos-barcode-input");
      if (barcodeInput && window.matchMedia("(pointer: fine)").matches && window.innerWidth > 1024) {
        setTimeout(() => barcodeInput.focus(), 150);
      }
    } else if (viewName === "developer") {
      if (window.authManager) window.authManager.renderDeveloperConsole();
    } else if (viewName === "dashboard") {
      window.inventoryManager.renderKPIs();
      window.inventoryManager.renderProcurementAlerts();
      window.analyticsManager.renderDashboardMirror();
      if (window.customerManager) window.customerManager.renderDashboardMirror();
    }
  }

  navItems.forEach(item => {
    item.addEventListener("click", (e) => {
      e.preventDefault();
      const targetView = item.dataset.view;
      if (targetView) switchView(targetView);
    });
  });

  // Global links to specific views
  document.querySelectorAll("[data-navigate]").forEach(el => {
    el.addEventListener("click", () => {
      switchView(el.dataset.navigate);
    });
  });

  // Global action handlers (e.g. data-action="add-product")
  document.addEventListener("click", (e) => {
    const actionEl = e.target.closest("[data-action='add-product']");
    if (actionEl) {
      e.preventDefault();
      window.openAddProductModal();
    }
  });

  window.openAddProductModal = function (initialData = {}) {
    if (window.inventoryManager) {
      window.inventoryManager.openAddModal(initialData);
    }
  };

  // 3. Theme Toggle (App Header & Login Gate)
  const themeToggleBtn = document.getElementById("btn-theme-toggle");
  const authThemeToggleBtn = document.getElementById("btn-auth-theme-toggle");
  const storedTheme = window.appStore.getSettings().theme || "dark";
  document.documentElement.setAttribute("data-theme", storedTheme);

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    window.appStore.updateSettings({ theme: next });
    window.notifications.info("Theme Updated", `Switched to ${next} mode.`);
  }

  if (themeToggleBtn) themeToggleBtn.addEventListener("click", toggleTheme);
  if (authThemeToggleBtn) authThemeToggleBtn.addEventListener("click", toggleTheme);

  // 4. Mobile Menu Toggle & Backdrop
  const menuToggleBtn = document.querySelector(".menu-toggle");
  const sidebar = document.querySelector(".app-sidebar");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");

  function closeMobileSidebar() {
    if (sidebar) sidebar.classList.remove("open");
    if (sidebarBackdrop) sidebarBackdrop.classList.remove("active");
  }

  if (menuToggleBtn && sidebar) {
    menuToggleBtn.addEventListener("click", () => {
      const isOpen = sidebar.classList.toggle("open");
      if (sidebarBackdrop) sidebarBackdrop.classList.toggle("active", isOpen);
    });
  }
  if (sidebarBackdrop) {
    sidebarBackdrop.addEventListener("click", closeMobileSidebar);
  }

  // 5. Global Modal Closing
  document.querySelectorAll(".modal-close-btn, .modal-cancel-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".modal-overlay").forEach(m => m.classList.remove("active"));
    });
  });

  document.querySelectorAll(".modal-overlay").forEach(overlay => {
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) {
        overlay.classList.remove("active");
      }
    });
  });

  // 6. Settings Page Form Handlers
  const formSettings = document.getElementById("form-settings");
  if (formSettings) {
    const s = window.appStore.getSettings();
    document.getElementById("set-store-name").value = s.storeName || "";
    document.getElementById("set-tagline").value = s.tagline || "";
    document.getElementById("set-address").value = s.address || "";
    document.getElementById("set-phone").value = s.phone || "";
    document.getElementById("set-email").value = s.email || "";
    document.getElementById("set-tax-id").value = s.taxId || "";
    document.getElementById("set-currency").value = s.currency || "₹";
    document.getElementById("set-tax-rate").value = s.taxRate || 8.5;
    document.getElementById("set-reorder-threshold").value = s.lowStockThresholdDefault || 8;
    document.getElementById("set-sound-alerts").checked = s.soundAlerts !== false;
    const autoPrintToggle = document.getElementById("set-auto-print-receipt");
    if (autoPrintToggle) autoPrintToggle.checked = s.autoPrintReceipt !== false;

    formSettings.addEventListener("submit", (e) => {
      e.preventDefault();
      const updated = {
        storeName: document.getElementById("set-store-name").value.trim(),
        tagline: document.getElementById("set-tagline").value.trim(),
        address: document.getElementById("set-address").value.trim(),
        phone: document.getElementById("set-phone").value.trim(),
        email: document.getElementById("set-email").value.trim(),
        taxId: document.getElementById("set-tax-id").value.trim(),
        currency: document.getElementById("set-currency").value,
        taxRate: parseFloat(document.getElementById("set-tax-rate").value) || 0,
        lowStockThresholdDefault: parseInt(document.getElementById("set-reorder-threshold").value, 10) || 5,
        soundAlerts: document.getElementById("set-sound-alerts").checked,
        autoPrintReceipt: document.getElementById("set-auto-print-receipt")?.checked !== false,
        autoPrintConfigured: true,
        autoPrintExplicit: true
      };

      window.appStore.updateSettings(updated);
      window.notifications.success("Settings Saved", "Store configuration updated successfully.");

      // Refresh headers
      document.querySelectorAll(".currency-label").forEach(el => el.textContent = updated.currency);
      const brandName = document.querySelector(".brand-name");
      if (brandName) brandName.textContent = updated.storeName;
    });
  }

  // Backup & Restore Actions
  const btnExportBackup = document.getElementById("btn-export-backup");
  if (btnExportBackup) {
    btnExportBackup.addEventListener("click", () => {
      const json = window.appStore.exportBackupJSON();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ApexFlow_Backup_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.notifications.success("Backup Exported", "Complete database JSON backup downloaded.");
    });
  }

  const btnImportBackup = document.getElementById("btn-import-backup");
  const fileImportInput = document.getElementById("input-import-backup");
  if (btnImportBackup && fileImportInput) {
    btnImportBackup.addEventListener("click", () => fileImportInput.click());
    fileImportInput.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        const success = window.appStore.importBackupJSON(event.target.result);
        if (success) {
          window.notifications.success("Data Restored", "All products, sales, and settings loaded.");
          setTimeout(() => location.reload(), 1000);
        } else {
          window.notifications.danger("Import Failed", "Invalid backup file.");
        }
      };
      reader.readAsText(file);
    });
  }

  const btnResetDemo = document.getElementById("btn-reset-demo");
  if (btnResetDemo) {
    btnResetDemo.addEventListener("click", () => {
      if (confirm("Reset everything back to default demo data? All new products and transactions will be re-initialized.")) {
        window.appStore.resetToDefaults();
        window.notifications.info("Reset Complete", "Default inventory and demo sales restored.");
        setTimeout(() => location.reload(), 800);
      }
    });
  }

  // Restock All button in Alert Center
  const btnRestockAll = document.getElementById("btn-restock-all-alerts");
  if (btnRestockAll) {
    btnRestockAll.addEventListener("click", () => {
      window.inventoryManager.restockAllLowItems();
    });
  }

  // Dedicated Print Receipt Engine (synchronous direct print via dedicated #apex-print-root)
  window.printCurrentReceipt = function () {
    const receiptContainer = document.getElementById("receipt-preview-content");
    if (!receiptContainer || !receiptContainer.innerHTML.trim()) {
      window.notifications.warning("No Receipt", "There is no receipt content to print.");
      return;
    }

    const modalReceipt = document.getElementById("modal-receipt");
    document.body.classList.add("is-printing-receipt", "has-print-root");
    if (modalReceipt) modalReceipt.classList.add("active");

    // Close any other modals
    document.querySelectorAll(".modal-overlay:not(#modal-receipt)").forEach(m => m.classList.remove("active"));

    // Remove any legacy hidden iframe
    const staleFrame = document.getElementById("apex-print-frame");
    if (staleFrame) staleFrame.remove();

    // Populate clean top-level print root directly under <body>
    let printRoot = document.getElementById("apex-print-root");
    if (!printRoot) {
      printRoot = document.createElement("div");
      printRoot.id = "apex-print-root";
      document.body.appendChild(printRoot);
    }
    printRoot.innerHTML = receiptContainer.innerHTML;

    // Flush DOM layout immediately before invoking browser print
    if (modalReceipt) void modalReceipt.offsetHeight;
    void printRoot.offsetHeight;

    const prevTitle = document.title;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.title = prevTitle;
      document.body.classList.remove("is-printing-receipt", "has-print-root");
      const root = document.getElementById("apex-print-root");
      if (root) root.innerHTML = "";
    };

    window.addEventListener("afterprint", cleanup, { once: true });
    document.title = "Customer Receipt";
    try {
      window.print();
    } catch (err) {
      cleanup();
      if (window.notifications) {
        window.notifications.danger("Print Failed", err.message || "Browser print dialog could not be opened.");
      }
      return;
    }
    setTimeout(cleanup, 3000);
  };

  // Print Receipt Button in modal
  const btnPrintReceipt = document.getElementById("btn-print-receipt");
  if (btnPrintReceipt) {
    btnPrintReceipt.addEventListener("click", () => {
      window.printCurrentReceipt();
    });
  }

  // Keyboard Shortcuts
  window.addEventListener("keydown", (e) => {
    if (window.authManager && !window.authManager.isLoggedIn()) return;
    // Ctrl + P -> Print Receipt if modal open
    if ((e.ctrlKey || e.metaKey) && (e.key === "p" || e.key === "P")) {
      const modalReceipt = document.getElementById("modal-receipt");
      if (modalReceipt && modalReceipt.classList.contains("active")) {
        e.preventDefault();
        window.printCurrentReceipt();
        return;
      }
    }

    // ESC to close modal or mobile sidebar
    if (e.key === "Escape") {
      document.querySelectorAll(".modal-overlay").forEach(m => m.classList.remove("active"));
      closeMobileSidebar();
    }
    if (window.authManager && window.authManager.isDeveloper()) return;
    // Ctrl + Enter -> Complete Sale & Direct Print on POS view
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      const posView = document.getElementById("view-pos");
      if (posView && posView.classList.contains("active") && window.posTerminal) {
        e.preventDefault();
        window.posTerminal.handleCheckout();
        return;
      }
    }
    // F1 -> POS
    if (e.key === "F1") {
      e.preventDefault();
      switchView("pos");
    }
    // F2 -> Inventory
    if (e.key === "F2") {
      e.preventDefault();
      switchView("inventory");
    }
    // F3 -> Analytics
    if (e.key === "F3") {
      e.preventDefault();
      switchView("analytics");
    }
    // F4 -> Low Stock Alerts
    if (e.key === "F4") {
      e.preventDefault();
      switchView("alerts");
    }
    // F6 -> Regular Customers
    if (e.key === "F6") {
      e.preventDefault();
      switchView("customers");
    }
    // F7 or Alt+N -> Add New Product
    if (e.key === "F7" || (e.altKey && e.key.toLowerCase() === "n")) {
      e.preventDefault();
      window.openAddProductModal();
    }
  });

  // Initial checks and render
  function refreshAllViews() {
    window.inventoryManager.renderKPIs();
    window.inventoryManager.renderProcurementAlerts();
    window.analyticsManager.renderDashboardMirror();
    if (window.customerManager) window.customerManager.render();
    if (window.authManager && window.authManager.isDeveloper()) {
      window.authManager.renderDeveloperConsole();
    }
  }

  window.onAuthSessionStarted = async () => {
    if (window.authManager) window.authManager.applyRoleBarrier();
    const isDev = window.authManager && window.authManager.isDeveloper();
    refreshAllViews();
    switchView(isDev ? "developer" : "dashboard");
    if (window.syncManager && navigator.onLine) {
      await window.syncManager.syncNow();
      refreshAllViews();
    }
  };

  // Live sync across tabs when another tab records a sale, refund, or vault update
  window.addEventListener("storage", (e) => {
    if (!e.key) return;
    if (
      e.key === "apex_dev_vault_v1" ||
      e.key === window.appStore?.STORAGE_KEYS?.TRANSACTIONS ||
      e.key === window.appStore?.STORAGE_KEYS?.PRODUCTS
    ) {
      refreshAllViews();
      if (window.analyticsManager) window.analyticsManager.render();
      if (window.inventoryManager) window.inventoryManager.render();
    }
  });

  refreshAllViews();
  if (window.authManager && window.authManager.isDeveloper()) {
    switchView("developer");
  }

  // Initial Welcome notification
  setTimeout(() => {
    if (window.authManager && (!window.authManager.isLoggedIn() || window.authManager.isDeveloper())) return;
    const alerts = window.appStore.getAllAlerts();
    if (alerts.totalAlerts > 0) {
      window.notifications.warning(
        "Low Stock Notice",
        `Attention: ${alerts.totalAlerts} products are currently below reorder levels.`
      );
    }
  }, 1000);
});
