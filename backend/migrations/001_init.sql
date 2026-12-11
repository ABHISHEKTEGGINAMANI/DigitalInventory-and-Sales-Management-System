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
