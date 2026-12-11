"""Database connection pool and schema migration helper using psycopg (v3)."""

from contextlib import contextmanager
import os
from pathlib import Path
from typing import Iterator

from dotenv import load_dotenv
from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://postgres:postgres@localhost:5432/inventory_db",
)
MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"

pool = ConnectionPool(
    conninfo=DATABASE_URL,
    min_size=1,
    max_size=10,
    open=False,
    kwargs={"row_factory": dict_row},
)


def init_pool() -> None:
    """Open the PostgreSQL connection pool."""
    pool.open(wait=True)


def close_pool() -> None:
    """Close the PostgreSQL connection pool gracefully."""
    pool.close()


def apply_migrations() -> None:
    """Execute SQL migration files idempotently."""
    init_sql = (MIGRATIONS_DIR / "001_init.sql").read_text(encoding="utf-8")
    with pool.connection() as conn:
        with conn.transaction():
            conn.execute(init_sql)


@contextmanager
def get_conn() -> Iterator[Connection]:
    """Yield a pooled psycopg connection with dict_row enabled."""
    with pool.connection() as conn:
        yield conn
