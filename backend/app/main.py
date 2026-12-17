"""FastAPI backend for offline-first inventory sync with PostgreSQL row locking."""

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import os
from typing import Optional

from fastapi import FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from psycopg import Connection
from psycopg.types.json import Jsonb

from .db import apply_migrations, close_pool, get_conn, init_pool
from .schemas import (
    CloudWorkspaceSyncRequest,
    CloudWorkspaceSyncResponse,
    DeveloperVaultSyncRequest,
    DeveloperVaultSyncResponse,
    ProductOut,
    ProductsSyncResponse,
    ProductUpsertRequest,
    StockMovementRequest,
    StockMovementResponse,
    StockMovementSyncRequest,
    StockMovementSyncResponse,
    SyncItemResult,
    VaultUserSchema,
)


class InsufficientStockConflict(Exception):
    """Raised when applying a movement would drop stock_quantity below zero."""

    def __init__(self, sku: str, available: int, delta: int) -> None:
        self.sku = sku
        self.available = available
        self.delta = delta
        super().__init__(
            f"Insufficient stock for SKU '{sku}': available={available}, delta={delta}"
        )


class ProductNotFoundError(Exception):
    """Raised when a stock movement references an unknown product SKU."""

    def __init__(self, sku: str) -> None:
        self.sku = sku
        super().__init__(f"Product SKU '{sku}' not found")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize DB connection pool and optionally apply schema migrations."""
    init_pool()
    if os.getenv("AUTO_MIGRATE", "true").lower() == "true":
        apply_migrations()
    try:
        yield
    finally:
        close_pool()


app = FastAPI(
    title="ApexFlow Inventory Sync API",
    version="1.0.0",
    lifespan=lifespan,
)

raw_origins = os.getenv("CORS_ORIGINS", "*").strip()
allowed_origins = (
    ["*"]
    if raw_origins == "*"
    else [o.strip() for o in raw_origins.split(",") if o.strip()]
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _parse_iso_timestamp(since: str) -> datetime:
    """Parse an ISO-8601 timestamp string (supporting trailing Z)."""
    normalized = since.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid ISO timestamp for 'since': {since}",
        ) from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _apply_movement_atomic(
    conn: Connection,
    item: StockMovementRequest,
) -> tuple[str, Optional[dict]]:
    """
    Execute a single stock movement inside a nested savepoint.

    Uses SELECT ... FOR UPDATE row-level locking on products and enforces
    idempotency via stock_movements.client_event_id.
    """
    with conn.transaction():
        existing = conn.execute(
            "SELECT id, product_id FROM stock_movements WHERE client_event_id = %s",
            (item.client_event_id,),
        ).fetchone()
        if existing is not None:
            product_row = conn.execute(
                """
                SELECT id, sku, name, stock_quantity, updated_at
                FROM products
                WHERE id = %s
                """,
                (existing["product_id"],),
            ).fetchone()
            return "duplicate_ignored", product_row

        product = conn.execute(
            """
            SELECT id, sku, name, stock_quantity, updated_at
            FROM products
            WHERE sku = %s
            FOR UPDATE
            """,
            (item.sku,),
        ).fetchone()
        if product is None:
            raise ProductNotFoundError(item.sku)

        new_stock = product["stock_quantity"] + item.quantity_delta
        if new_stock < 0:
            raise InsufficientStockConflict(
                sku=item.sku,
                available=product["stock_quantity"],
                delta=item.quantity_delta,
            )

        inserted = conn.execute(
            """
            INSERT INTO stock_movements (
                client_event_id,
                product_id,
                movement_type,
                quantity_delta,
                reason
            )
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (client_event_id) DO NOTHING
            RETURNING id
            """,
            (
                item.client_event_id,
                product["id"],
                item.movement_type,
                item.quantity_delta,
                item.reason,
            ),
        ).fetchone()

        if inserted is None:
            # Concurrent transaction inserted this client_event_id first; do not mutate stock
            return "duplicate_ignored", product

        updated_product = conn.execute(
            """
            UPDATE products
            SET stock_quantity = %s,
                updated_at = NOW()
            WHERE id = %s
            RETURNING id, sku, name, stock_quantity, updated_at
            """,
            (new_stock, product["id"]),
        ).fetchone()
        return "applied", updated_product


@app.get("/health")
def health_check() -> dict[str, str]:
    """Verify PostgreSQL connectivity."""
    with get_conn() as conn:
        conn.execute("SELECT 1")
    return {"status": "ok"}


@app.get("/products", response_model=ProductsSyncResponse)
def list_products(
    since: Optional[str] = Query(
        default=None,
        description="Optional ISO-8601 timestamp for incremental product sync",
    ),
) -> ProductsSyncResponse:
    """Return all products or only products updated since the provided timestamp."""
    since_dt = _parse_iso_timestamp(since) if since else None

    with get_conn() as conn:
        server_time_row = conn.execute("SELECT NOW() AS server_time").fetchone()
        server_time = server_time_row["server_time"]

        if since_dt is not None:
            rows = conn.execute(
                """
                SELECT id, sku, name, stock_quantity, updated_at
                FROM products
                WHERE updated_at >= %s
                ORDER BY updated_at ASC, id ASC
                """,
                (since_dt,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, sku, name, stock_quantity, updated_at
                FROM products
                ORDER BY id ASC
                """
            ).fetchall()

    return ProductsSyncResponse(
        products=[ProductOut(**row) for row in rows],
        server_time=server_time,
    )


@app.post("/products", response_model=ProductOut, status_code=status.HTTP_201_CREATED)
def ensure_product(payload: ProductUpsertRequest) -> ProductOut:
    """Create a product SKU if missing (useful for initial catalog registration)."""
    with get_conn() as conn:
        with conn.transaction():
            conn.execute(
                """
                INSERT INTO products (sku, name, stock_quantity)
                VALUES (%s, %s, %s)
                ON CONFLICT (sku) DO NOTHING
                """,
                (payload.sku.strip(), payload.name.strip(), payload.stock_quantity),
            )
            row = conn.execute(
                """
                SELECT id, sku, name, stock_quantity, updated_at
                FROM products
                WHERE sku = %s
                """,
                (payload.sku.strip(),),
            ).fetchone()
    return ProductOut(**row)


@app.post("/stock-movements", response_model=StockMovementResponse)
def create_stock_movement(payload: StockMovementRequest) -> StockMovementResponse:
    """Apply a single stock movement atomically with row-level locking."""
    with get_conn() as conn:
        try:
            with conn.transaction():
                event_status, product_row = _apply_movement_atomic(conn, payload)
        except InsufficientStockConflict as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc
        except ProductNotFoundError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(exc),
            ) from exc

    return StockMovementResponse(
        client_event_id=payload.client_event_id,
        status=event_status,
        product=ProductOut(**product_row) if product_row else None,
        detail=(
            "Movement already processed"
            if event_status == "duplicate_ignored"
            else "Stock updated atomically"
        ),
    )


@app.post("/stock-movements/sync", response_model=StockMovementSyncResponse)
def sync_stock_movements(payload: StockMovementSyncRequest) -> StockMovementSyncResponse:
    """
    Process offline-queued stock movements inside a transaction using per-item savepoints.
    Returns per-event statuses without aborting valid events on individual conflicts.
    """
    results: list[SyncItemResult] = []

    with get_conn() as conn:
        with conn.transaction():
            server_time_row = conn.execute("SELECT NOW() AS server_time").fetchone()
            server_time = server_time_row["server_time"]

            for item in payload.movements:
                try:
                    item_status, product_row = _apply_movement_atomic(conn, item)
                    results.append(
                        SyncItemResult(
                            client_event_id=item.client_event_id,
                            sku=item.sku,
                            status=item_status,
                            updated_stock=(
                                product_row["stock_quantity"] if product_row else None
                            ),
                            detail=(
                                "Duplicate event ignored"
                                if item_status == "duplicate_ignored"
                                else "Applied"
                            ),
                        )
                    )
                except InsufficientStockConflict as exc:
                    results.append(
                        SyncItemResult(
                            client_event_id=item.client_event_id,
                            sku=item.sku,
                            status="conflict_insufficient_stock",
                            available_stock=exc.available,
                            detail=str(exc),
                        )
                    )
                except ProductNotFoundError as exc:
                    results.append(
                        SyncItemResult(
                            client_event_id=item.client_event_id,
                            sku=item.sku,
                            status="error",
                            detail=str(exc),
                        )
                    )
                except Exception as exc:
                    results.append(
                        SyncItemResult(
                            client_event_id=item.client_event_id,
                            sku=item.sku,
                            status="error",
                            detail=f"Unexpected error: {exc}",
                        )
                    )

    return StockMovementSyncResponse(
        results=results,
        server_time=server_time,
    )


def _read_developer_vault(conn: Connection) -> DeveloperVaultSyncResponse:
    """Load merged users/requests, transaction copies, and developer activity logs."""
    server_time = conn.execute("SELECT NOW() AS server_time").fetchone()["server_time"]

    # Ensure every existing user referenced in transaction copies exists in vault_users
    conn.execute(
        """
        INSERT INTO vault_users (unique_id, internal_id, name, email, status, notes, created_at, permitted_at, last_login_at)
        SELECT DISTINCT ON (UPPER(actor_id))
            UPPER(actor_id),
            'u-' || LOWER(actor_id),
            COALESCE(NULLIF(actor_name, ''), UPPER(actor_id)),
            COALESCE(actor_email, ''),
            'permitted',
            'Synced from existing transaction history',
            copied_at,
            copied_at,
            copied_at
        FROM vault_transaction_copies
        WHERE actor_id IS NOT NULL
          AND UPPER(actor_id) NOT IN ('', 'SYSTEM', 'DEV')
          AND (actor_role = 'user' OR UPPER(actor_id) LIKE 'USR-%')
        ORDER BY UPPER(actor_id), copied_at DESC
        ON CONFLICT (unique_id) DO NOTHING
        """
    )

    user_rows = conn.execute(
        """
        SELECT internal_id, unique_id, name, email, password_hash, status,
               notes, created_at, permitted_at, last_login_at, updated_at
        FROM vault_users
        ORDER BY
          CASE WHEN status = 'pending' THEN 0 WHEN status = 'permitted' THEN 1 ELSE 2 END,
          created_at DESC
        """
    ).fetchall()
    users = [
        {
            "id": r["internal_id"],
            "uniqueId": r["unique_id"],
            "name": r["name"],
            "email": r["email"] or "",
            "passwordHash": r["password_hash"] or "",
            "status": r["status"],
            "notes": r["notes"] or "",
            "createdAt": r["created_at"].isoformat() if r["created_at"] else None,
            "permittedAt": r["permitted_at"].isoformat() if r["permitted_at"] else None,
            "lastLoginAt": r["last_login_at"].isoformat() if r["last_login_at"] else None,
            "statusUpdatedAt": r["updated_at"].isoformat() if r["updated_at"] else None,
        }
        for r in user_rows
    ]

    copy_rows = conn.execute(
        """
        SELECT payload
        FROM vault_transaction_copies
        ORDER BY copied_at DESC
        LIMIT 500
        """
    ).fetchall()
    transaction_copies = [r["payload"] for r in copy_rows if isinstance(r["payload"], dict)]

    act_rows = conn.execute(
        """
        SELECT activity_id, developer_id, action, summary, meta, created_at
        FROM developer_activity_log
        ORDER BY created_at DESC
        LIMIT 200
        """
    ).fetchall()
    activity_log = [
        {
            "id": r["activity_id"],
            "timestamp": r["created_at"].isoformat() if r["created_at"] else "",
            "developerId": r["developer_id"] or "",
            "action": r["action"],
            "summary": r["summary"],
            "meta": r["meta"] or {},
        }
        for r in act_rows
    ]

    return DeveloperVaultSyncResponse(
        users=users,
        transactionCopies=transaction_copies,
        activityLog=activity_log,
        server_time=server_time,
    )


@app.get("/developer-vault", response_model=DeveloperVaultSyncResponse)
def get_developer_vault() -> DeveloperVaultSyncResponse:
    """Return connected Developer Vault users, pending requests, transactions, and activity logs."""
    with get_conn() as conn:
        return _read_developer_vault(conn)


@app.post("/developer-vault/users", status_code=status.HTTP_201_CREATED)
def upsert_vault_user(payload: VaultUserSchema) -> dict[str, str]:
    """Save a pending user request or permitted user immediately to PostgreSQL."""
    with get_conn() as conn:
        with conn.transaction():
            conn.execute(
                """
                INSERT INTO vault_users (
                    unique_id, internal_id, name, email, password_hash,
                    status, notes, created_at, permitted_at, last_login_at, updated_at
                )
                VALUES (
                    %s, %s, %s, %s, %s, %s, %s,
                    COALESCE(%s::timestamptz, NOW()),
                    %s::timestamptz,
                    %s::timestamptz,
                    NOW()
                )
                ON CONFLICT (unique_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    email = COALESCE(NULLIF(EXCLUDED.email, ''), vault_users.email),
                    password_hash = COALESCE(NULLIF(EXCLUDED.password_hash, ''), vault_users.password_hash),
                    status = EXCLUDED.status,
                    notes = EXCLUDED.notes,
                    permitted_at = COALESCE(EXCLUDED.permitted_at, vault_users.permitted_at),
                    last_login_at = COALESCE(EXCLUDED.last_login_at, vault_users.last_login_at),
                    updated_at = NOW()
                """,
                (
                    payload.uniqueId.upper(),
                    payload.id,
                    payload.name,
                    payload.email or "",
                    payload.passwordHash or "",
                    payload.status,
                    payload.notes or "",
                    payload.createdAt,
                    payload.permittedAt,
                    payload.lastLoginAt,
                ),
            )
    return {"status": "ok", "uniqueId": payload.uniqueId.upper()}


@app.delete("/developer-vault/users/{unique_id}")
def delete_vault_user(unique_id: str) -> dict[str, str]:
    """Delete a user record from PostgreSQL Developer Vault."""
    with get_conn() as conn:
        with conn.transaction():
            conn.execute(
                "DELETE FROM vault_users WHERE unique_id = %s",
                (unique_id.strip().upper(),),
            )
    return {"status": "deleted", "uniqueId": unique_id.strip().upper()}


def _sync_vault_entities_in_tx(
    conn: Connection,
    users: list[VaultUserSchema],
    transaction_copies: list[dict],
    activity_log: list,
    deleted_user_ids: Optional[list[str]] = None,
) -> None:
    """Upsert vault users, transaction copies, and developer activity logs inside an open transaction."""
    deleted_set = {str(uid).upper() for uid in (deleted_user_ids or []) if uid}

    for u in users:
        if u.uniqueId.upper() in deleted_set:
            continue
        conn.execute(
            """
            INSERT INTO vault_users (
                unique_id, internal_id, name, email, password_hash,
                status, notes, created_at, permitted_at, last_login_at, updated_at
            )
            VALUES (
                %s, %s, %s, %s, %s, %s, %s,
                COALESCE(%s::timestamptz, NOW()),
                %s::timestamptz,
                %s::timestamptz,
                NOW()
            )
            ON CONFLICT (unique_id) DO UPDATE SET
                name = EXCLUDED.name,
                email = COALESCE(NULLIF(EXCLUDED.email, ''), vault_users.email),
                password_hash = COALESCE(NULLIF(EXCLUDED.password_hash, ''), vault_users.password_hash),
                status = EXCLUDED.status,
                notes = EXCLUDED.notes,
                permitted_at = COALESCE(EXCLUDED.permitted_at, vault_users.permitted_at),
                last_login_at = GREATEST(vault_users.last_login_at, EXCLUDED.last_login_at),
                updated_at = NOW()
            """,
            (
                u.uniqueId.upper(),
                u.id,
                u.name,
                u.email or "",
                u.passwordHash or "",
                u.status,
                u.notes or "",
                u.createdAt,
                u.permittedAt,
                u.lastLoginAt,
            ),
        )

    for c in transaction_copies:
        copy_id = str(c.get("copyId") or "")
        if not copy_id:
            continue
        conn.execute(
            """
            INSERT INTO vault_transaction_copies (
                copy_id, event_type, actor_role, actor_id, actor_name,
                actor_email, invoice_number, grand_total, payload, copied_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, COALESCE(%s::timestamptz, NOW()))
            ON CONFLICT (copy_id) DO NOTHING
            """,
            (
                copy_id,
                str(c.get("eventType") or "SALE"),
                str(c.get("actorRole") or "system"),
                str(c.get("actorId") or "SYSTEM"),
                str(c.get("actorName") or "System"),
                str(c.get("actorEmail") or ""),
                str(c.get("invoiceNumber") or ""),
                float(c.get("grandTotal") or 0),
                Jsonb(c),
                c.get("copiedAt"),
            ),
        )

    for a in activity_log:
        conn.execute(
            """
            INSERT INTO developer_activity_log (
                activity_id, developer_id, action, summary, meta, created_at
            )
            VALUES (%s, %s, %s, %s, %s, COALESCE(%s::timestamptz, NOW()))
            ON CONFLICT (activity_id) DO NOTHING
            """,
            (
                a.id,
                a.developerId or "",
                a.action,
                a.summary,
                Jsonb(a.meta or {}),
                a.timestamp or None,
            ),
        )


def _merge_dict_items(existing: list[dict], incoming: list[dict], key_fn, sort_key=None) -> list[dict]:
    """Merge lists of JSON records by key without losing existing records."""
    merged: dict[str, dict] = {}
    for item in existing:
        if isinstance(item, dict):
            k = key_fn(item)
            if k:
                merged[k] = item
    for item in incoming:
        if isinstance(item, dict):
            k = key_fn(item)
            if k:
                merged[k] = {**merged.get(k, {}), **item}
    result = list(merged.values())
    if sort_key:
        result.sort(key=sort_key, reverse=True)
    return result


def _read_cloud_workspace(conn: Connection, workspace_id: str = "default") -> CloudWorkspaceSyncResponse:
    """Read merged cloud workspace state + Developer Vault from PostgreSQL."""
    vault = _read_developer_vault(conn)
    row = conn.execute(
        """
        SELECT settings, categories, catalog_products, transactions, customers, developer_meta
        FROM cloud_workspace_state
        WHERE workspace_id = %s
        """,
        (workspace_id,),
    ).fetchone()

    if row is None:
        return CloudWorkspaceSyncResponse(
            workspace_id=workspace_id,
            settings={},
            categories=["All"],
            products=[],
            transactions=[],
            customers=[],
            users=vault.users,
            transactionCopies=vault.transactionCopies,
            activityLog=vault.activityLog,
            developerMeta={},
            server_time=vault.server_time,
        )

    return CloudWorkspaceSyncResponse(
        workspace_id=workspace_id,
        settings=row["settings"] or {},
        categories=row["categories"] or ["All"],
        products=row["catalog_products"] or [],
        transactions=row["transactions"] or [],
        customers=row["customers"] or [],
        users=vault.users,
        transactionCopies=vault.transactionCopies,
        activityLog=vault.activityLog,
        developerMeta=row["developer_meta"] or {},
        server_time=vault.server_time,
    )


@app.post("/developer-vault/sync", response_model=DeveloperVaultSyncResponse)
def sync_developer_vault(payload: DeveloperVaultSyncRequest) -> DeveloperVaultSyncResponse:
    """Merge local users/requests, transaction copies, and developer activity logs with PostgreSQL."""
    with get_conn() as conn:
        with conn.transaction():
            _sync_vault_entities_in_tx(
                conn,
                payload.users,
                payload.transactionCopies,
                payload.activityLog,
            )
            return _read_developer_vault(conn)


@app.get("/cloud-state", response_model=CloudWorkspaceSyncResponse)
def get_cloud_state(
    workspace_id: str = Query(default="default", min_length=1, max_length=64),
) -> CloudWorkspaceSyncResponse:
    """Fetch complete cloud workspace state for cross-device login & restore."""
    with get_conn() as conn:
        return _read_cloud_workspace(conn, workspace_id)


@app.post("/cloud-state/sync", response_model=CloudWorkspaceSyncResponse)
def sync_cloud_state(payload: CloudWorkspaceSyncRequest) -> CloudWorkspaceSyncResponse:
    """Merge and persist complete store + user history + Developer Vault state to PostgreSQL."""
    with get_conn() as conn:
        with conn.transaction():
            conn.execute(
                "INSERT INTO cloud_workspace_state (workspace_id) VALUES (%s) ON CONFLICT (workspace_id) DO NOTHING",
                (payload.workspace_id,),
            )
            current = conn.execute(
                """
                SELECT settings, categories, catalog_products, transactions, customers, developer_meta
                FROM cloud_workspace_state
                WHERE workspace_id = %s
                FOR UPDATE
                """,
                (payload.workspace_id,),
            ).fetchone()

            cur_settings = (current and current["settings"]) or {}
            cur_cats = (current and current["categories"]) or ["All"]
            cur_prods = (current and current["catalog_products"]) or []
            cur_txns = (current and current["transactions"]) or []
            cur_custs = (current and current["customers"]) or []
            cur_dev_meta = (current and current["developer_meta"]) or {}

            merged_settings = {**cur_settings, **(payload.settings or {})}
            merged_cats = list(dict.fromkeys(["All", *cur_cats, *(payload.categories or [])]))
            merged_prods = _merge_dict_items(
                cur_prods,
                payload.products or [],
                lambda p: str(p.get("sku") or p.get("id") or ""),
            )
            merged_txns = _merge_dict_items(
                cur_txns,
                payload.transactions or [],
                lambda t: str(t.get("id") or t.get("invoiceNumber") or ""),
                sort_key=lambda t: str(t.get("timestamp") or ""),
            )
            refunded_ids = {
                str(t.get("id") or t.get("invoiceNumber") or "")
                for t in (*cur_txns, *(payload.transactions or []))
                if isinstance(t, dict) and t.get("status") == "Refunded"
            }
            for txn in merged_txns:
                tid = str(txn.get("id") or txn.get("invoiceNumber") or "")
                if tid in refunded_ids:
                    txn["status"] = "Refunded"

            merged_custs = _merge_dict_items(
                cur_custs,
                payload.customers or [],
                lambda c: str(c.get("name") or "").strip().lower() or str(c.get("id") or ""),
            )

            deleted_uids = list(
                dict.fromkeys(
                    [
                        *(cur_dev_meta.get("deletedUserIds") or []),
                        *((payload.developerMeta or {}).get("deletedUserIds") or []),
                    ]
                )
            )
            merged_dev_meta = {
                **cur_dev_meta,
                **(payload.developerMeta or {}),
                "deletedUserIds": deleted_uids,
            }

            for p in merged_prods:
                sku = str(p.get("sku") or "").strip()
                name = str(p.get("name") or sku).strip()
                if not sku:
                    continue
                stock_qty = max(0, int(p.get("stock", p.get("stock_quantity", 0)) or 0))
                conn.execute(
                    """
                    INSERT INTO products (sku, name, stock_quantity)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (sku) DO NOTHING
                    """,
                    (sku[:64], name[:160], stock_qty),
                )

            _sync_vault_entities_in_tx(
                conn,
                payload.users,
                payload.transactionCopies,
                payload.activityLog,
                deleted_uids,
            )

            conn.execute(
                """
                UPDATE cloud_workspace_state
                SET settings = %s,
                    categories = %s,
                    catalog_products = %s,
                    transactions = %s,
                    customers = %s,
                    developer_meta = %s,
                    updated_at = NOW()
                WHERE workspace_id = %s
                """,
                (
                    Jsonb(merged_settings),
                    Jsonb(merged_cats),
                    Jsonb(merged_prods),
                    Jsonb(merged_txns),
                    Jsonb(merged_custs),
                    Jsonb(merged_dev_meta),
                    payload.workspace_id,
                ),
            )
            return _read_cloud_workspace(conn, payload.workspace_id)
