"""Pydantic schemas for Inventory products and stock movement sync API."""

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

MovementType = Literal["IN", "OUT", "ADJUSTMENT"]
SyncStatus = Literal[
    "applied",
    "duplicate_ignored",
    "conflict_insufficient_stock",
    "error",
]


class ProductOut(BaseModel):
    """Serialized product record returned by the API."""

    id: int
    sku: str
    name: str
    stock_quantity: int
    updated_at: datetime


class ProductsSyncResponse(BaseModel):
    """Incremental product sync payload with authoritative server timestamp."""

    products: list[ProductOut]
    server_time: datetime


class ProductUpsertRequest(BaseModel):
    """Create or seed a product SKU in PostgreSQL."""

    sku: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=160)
    stock_quantity: int = Field(default=0, ge=0)


class StockMovementRequest(BaseModel):
    """Single stock movement event payload."""

    model_config = ConfigDict(extra="ignore")

    client_event_id: str = Field(..., min_length=1, max_length=100)
    sku: str = Field(..., min_length=1, max_length=64)
    movement_type: MovementType
    quantity_delta: int
    reason: Optional[str] = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def validate_delta_matches_type(self) -> "StockMovementRequest":
        """Ensure quantity_delta is non-zero and consistent with movement_type."""
        if self.quantity_delta == 0:
            raise ValueError("quantity_delta must be non-zero")
        if self.movement_type == "IN" and self.quantity_delta < 0:
            raise ValueError("IN movements must have a positive quantity_delta")
        if self.movement_type == "OUT" and self.quantity_delta > 0:
            raise ValueError("OUT movements must have a negative quantity_delta")
        return self


class StockMovementResponse(BaseModel):
    """Response for single POST /stock-movements endpoint."""

    client_event_id: str
    status: Literal["applied", "duplicate_ignored"]
    product: Optional[ProductOut] = None
    detail: Optional[str] = None


class StockMovementSyncRequest(BaseModel):
    """Batch offline-queued stock movement sync request."""

    movements: list[StockMovementRequest] = Field(default_factory=list)


class SyncItemResult(BaseModel):
    """Per-event result returned from batch POST /stock-movements/sync."""

    client_event_id: str
    sku: str
    status: SyncStatus
    available_stock: Optional[int] = None
    updated_stock: Optional[int] = None
    detail: Optional[str] = None


class StockMovementSyncResponse(BaseModel):
    """Batch sync summary with per-event status outcomes."""

    results: list[SyncItemResult]
    server_time: datetime


class VaultUserSchema(BaseModel):
    """Developer Vault user or pending access request record."""

    model_config = ConfigDict(extra="ignore")

    id: str
    uniqueId: str
    name: str
    email: Optional[str] = ""
    passwordHash: Optional[str] = ""
    status: Literal["pending", "permitted", "revoked"] = "pending"
    notes: Optional[str] = ""
    createdAt: Optional[str] = None
    permittedAt: Optional[str] = None
    lastLoginAt: Optional[str] = None
    statusUpdatedAt: Optional[str] = None


class VaultActivitySchema(BaseModel):
    """Saved Developer activity / audit log entry."""

    model_config = ConfigDict(extra="ignore")

    id: str
    timestamp: str
    developerId: Optional[str] = ""
    action: str
    summary: str
    meta: dict = Field(default_factory=dict)


class DeveloperVaultSyncRequest(BaseModel):
    """Full Developer Vault sync payload."""

    model_config = ConfigDict(extra="ignore")

    users: list[VaultUserSchema] = Field(default_factory=list)
    transactionCopies: list[dict] = Field(default_factory=list)
    activityLog: list[VaultActivitySchema] = Field(default_factory=list)


class DeveloperVaultSyncResponse(BaseModel):
    """Merged authoritative Developer Vault state."""

    users: list[dict]
    transactionCopies: list[dict]
    activityLog: list[dict]
    server_time: datetime


class CloudWorkspaceSyncRequest(BaseModel):
    """Complete multi-device cloud state snapshot payload."""

    model_config = ConfigDict(extra="ignore")

    workspace_id: str = Field(default="default", min_length=1, max_length=64)
    settings: dict = Field(default_factory=dict)
    categories: list[str] = Field(default_factory=lambda: ["All"])
    products: list[dict] = Field(default_factory=list)
    transactions: list[dict] = Field(default_factory=list)
    customers: list[dict] = Field(default_factory=list)
    users: list[VaultUserSchema] = Field(default_factory=list)
    transactionCopies: list[dict] = Field(default_factory=list)
    activityLog: list[VaultActivitySchema] = Field(default_factory=list)
    developerMeta: dict = Field(default_factory=dict)


class CloudWorkspaceSyncResponse(BaseModel):
    """Merged multi-device cloud state returned to any client/device."""

    workspace_id: str
    settings: dict
    categories: list[str]
    products: list[dict]
    transactions: list[dict]
    customers: list[dict]
    users: list[dict]
    transactionCopies: list[dict]
    activityLog: list[dict]
    developerMeta: dict
    server_time: datetime
