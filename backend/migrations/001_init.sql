-- PostgreSQL Schema for Inventory Management & Offline-First Sync
-- Ensures atomic stock integrity and idempotent client event tracking

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  sku VARCHAR(64) UNIQUE NOT NULL,
  name VARCHAR(160) NOT NULL,
  stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  client_event_id VARCHAR(100) UNIQUE NOT NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE RESTRICT,
  movement_type VARCHAR(16) CHECK (movement_type IN ('IN', 'OUT', 'ADJUSTMENT')),
  quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
  reason VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_id
  ON stock_movements (product_id);

CREATE INDEX IF NOT EXISTS idx_stock_movements_created_at
  ON stock_movements (created_at);

-- Connected Developer Vault tables (users/requests, transaction copies, activity audit log)
CREATE TABLE IF NOT EXISTS vault_users (
  unique_id VARCHAR(64) PRIMARY KEY,
  internal_id VARCHAR(100) NOT NULL,
  name VARCHAR(160) NOT NULL,
  email VARCHAR(200) DEFAULT '',
  password_hash VARCHAR(128) DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'permitted', 'revoked')),
  notes VARCHAR(300) DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  permitted_at TIMESTAMPTZ NULL,
  last_login_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vault_transaction_copies (
  copy_id VARCHAR(100) PRIMARY KEY,
  event_type VARCHAR(24) NOT NULL,
  actor_role VARCHAR(24) NOT NULL DEFAULT 'system',
  actor_id VARCHAR(64) NOT NULL DEFAULT 'SYSTEM',
  actor_name VARCHAR(160) NOT NULL DEFAULT 'System',
  actor_email VARCHAR(200) DEFAULT '',
  invoice_number VARCHAR(64) NOT NULL,
  grand_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  copied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS developer_activity_log (
  activity_id VARCHAR(100) PRIMARY KEY,
  developer_id VARCHAR(64) NOT NULL DEFAULT '',
  action VARCHAR(64) NOT NULL,
  summary TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vault_users_status
  ON vault_users (status);

CREATE INDEX IF NOT EXISTS idx_dev_activity_created_at
  ON developer_activity_log (created_at DESC);

-- Full cross-device cloud workspace snapshot (settings, categories, full catalog, transactions, customers, developer state)
CREATE TABLE IF NOT EXISTS cloud_workspace_state (
  workspace_id VARCHAR(64) PRIMARY KEY DEFAULT 'default',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  categories JSONB NOT NULL DEFAULT '["All"]'::jsonb,
  catalog_products JSONB NOT NULL DEFAULT '[]'::jsonb,
  transactions JSONB NOT NULL DEFAULT '[]'::jsonb,
  customers JSONB NOT NULL DEFAULT '[]'::jsonb,
  developer_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
