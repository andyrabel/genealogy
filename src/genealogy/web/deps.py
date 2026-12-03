"""Per-request SQLite connection dependency.

Opens a fresh connection per request rather than sharing one across
requests -- simplest safe option for a local single-user tool, and avoids
sqlite3's same-thread restriction under uvicorn.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator

from fastapi import Request

from genealogy.db.connection import connect


def get_conn(request: Request) -> Iterator[sqlite3.Connection]:
    # FastAPI may run a sync dependency's setup and teardown on different
    # threadpool threads; the connection is still only used by this one
    # request, so sqlite3's same-thread check just gets in the way.
    conn = connect(request.app.state.db_path, check_same_thread=False)
    try:
        yield conn
    finally:
        conn.close()
