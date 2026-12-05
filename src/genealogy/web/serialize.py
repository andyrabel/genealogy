"""Shared row -> dict serialization helpers used by multiple route modules."""

from __future__ import annotations

import sqlite3


def display_name(row: sqlite3.Row) -> str:
    parts = [row["name_prefix"], row["given_names"], row["surname"], row["name_suffix"]]
    name = " ".join(p for p in parts if p)
    return name or "(unknown)"


def year_of(date_sort: str | None) -> str | None:
    """Extract the "YYYY" year from a "YYYY-MM-DD" sort key, or None."""
    if not date_sort:
        return None
    year = date_sort[:4]
    return year if year.isdigit() else None


def individual_summary(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "xref_id": row["xref_id"],
        "name": display_name(row),
        "given_names": row["given_names"],
        "surname": row["surname"],
        "sex": row["sex"],
        "birth_date_raw": row["birth_date_raw"],
        "birth_year": year_of(row["birth_date_sort"]),
        "birth_place": row["birth_place"],
        "death_date_raw": row["death_date_raw"],
        "death_year": year_of(row["death_date_sort"]),
        "death_place": row["death_place"],
        "is_living": bool(row["is_living"]),
    }


def main_photo_ids(conn: sqlite3.Connection, individual_ids: list[int]) -> dict[int, int]:
    """Main photo per person, same rule as the gallery: the _PRIM link, else the first link."""
    if not individual_ids:
        return {}
    marks = ",".join("?" * len(individual_ids))
    rows = conn.execute(
        f"SELECT individual_id, media_id FROM media_links WHERE individual_id IN ({marks}) "
        "ORDER BY individual_id, is_primary DESC, sort_order",
        individual_ids,
    ).fetchall()
    main: dict[int, int] = {}
    for row in rows:
        main.setdefault(row["individual_id"], row["media_id"])
    return main


def thumb_url(media_id: int | None) -> str | None:
    return f"/api/media/{media_id}/file?size=thumb" if media_id else None
