"""Photo (OBJE media) endpoints: serving image files and per-person gallery edits."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from genealogy import media as media_files
from genealogy.db import edits
from genealogy.db.edits import NotFoundError
from genealogy.web.deps import get_conn
from genealogy.web.schemas import MediaUpdate

router = APIRouter(prefix="/api", tags=["media"])


def media_for_individual(conn: sqlite3.Connection, individual: sqlite3.Row) -> list[dict]:
    """The person's photos, oldest first, with the main one flagged.

    If no link is explicitly marked _PRIM, the first linked photo is main.
    """
    rows = conn.execute(
        "SELECT m.*, ml.is_primary, ml.sort_order AS link_order FROM media_links ml "
        "JOIN media m ON m.id = ml.media_id WHERE ml.individual_id = ? ORDER BY ml.sort_order",
        (individual["id"],),
    ).fetchall()
    if not rows:
        return []
    primary_id = next((r["id"] for r in rows if r["is_primary"]), rows[0]["id"])
    items = []
    for r in rows:
        age = media_files.photo_age(r["date_raw"], individual["birth_date_sort"], individual["death_date_sort"])
        items.append(
            {
                "id": r["id"],
                "xref_id": r["xref_id"],
                "title": r["title"],
                "date_raw": r["date_raw"],
                "date_sort": r["date_sort"],
                "note": r["note"],
                "is_primary": r["id"] == primary_id,
                "age": age["age"],
                "warning": age["warning"],
                "thumb_url": f"/api/media/{r['id']}/file?size=thumb",
                "web_url": f"/api/media/{r['id']}/file?size=web",
                "original_url": f"/api/media/{r['id']}/file?size=original",
            }
        )
    # Undated photos last; ties keep link order.
    items.sort(key=lambda m: (m["date_sort"] is None, m["date_sort"] or ""))
    return items


def _media_root(request: Request) -> Path:
    return media_files.media_root_for(request.app.state.db_path)


@router.get("/media/{media_id}/file")
def get_media_file(
    media_id: int, request: Request, size: str = "web", conn: sqlite3.Connection = Depends(get_conn)
) -> FileResponse:
    if size not in ("thumb", "web", "original"):
        raise HTTPException(status_code=400, detail="size must be thumb, web or original")
    row = conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="media not found")
    root = _media_root(request)
    path = media_files.resolve_media_file(root, row["file"])
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="image file missing")
    if size == "original" and not media_files.needs_conversion(row["form"]):
        return FileResponse(path)
    out = media_files.derivative_path(root, path, "web" if size == "original" else size)
    return FileResponse(out, media_type="image/jpeg")


@router.put("/media/{media_id}")
def update_media(media_id: int, body: MediaUpdate, conn: sqlite3.Connection = Depends(get_conn)) -> dict:
    try:
        edits.update_media(conn, media_id, **body.model_dump())
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return dict(conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone())


@router.put("/individuals/{individual_id}/media/{media_id}/primary", status_code=204)
def set_primary(individual_id: int, media_id: int, conn: sqlite3.Connection = Depends(get_conn)) -> None:
    try:
        edits.set_primary_media(conn, individual_id, media_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/individuals/{individual_id}/media/{media_id}", status_code=204)
def unlink(individual_id: int, media_id: int, conn: sqlite3.Connection = Depends(get_conn)) -> None:
    try:
        edits.unlink_media(conn, media_id, individual_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
