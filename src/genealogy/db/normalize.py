"""Build the normalized query tables (individuals, families, events, ...)
from the raw GEDCOM tree stored in `gedcom_records` / `gedcom_nodes`.

The raw tree is the source of truth for export; these tables exist purely
so the web UI and gap analysis can query efficiently without walking the
tree every time. They are fully rebuilt on every import/edit -- never
hand-edited directly.
"""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date

from genealogy.gedcom.dates import parse_gedcom_date

# Nobody on record has lived this long; a birth this far back with no death
# fact is presumed to predate the person's death being recorded, not proof
# they're still alive.
PRESUMED_DECEASED_AGE_YEARS = 110

# Tuples, not sets: iteration order here determines events.id assignment on
# every rebuild (a full DELETE+re-INSERT), and Python's per-process string
# hash randomization makes set iteration order vary from run to run -- a set
# here previously caused the same BIRT/DEAT pair to swap which id it got
# between separate process invocations, silently misdirecting edits/citations
# made against a previously-fetched event id.
INDI_EVENT_TAGS = (
    "BIRT", "CHR", "DEAT", "BURI", "CREM", "ADOP", "BAPM", "BARM", "BASM",
    "BLES", "CHRA", "CONF", "FCOM", "ORDN", "NATU", "EMIG", "IMMI", "CENS",
    "PROB", "WILL", "GRAD", "RETI", "EVEN",
    "CAST", "DSCR", "EDUC", "IDNO", "NATI", "NCHI", "NMR", "OCCU", "PROP",
    "RELI", "RESI", "SSN", "TITL", "FACT",
)

FAM_EVENT_TAGS = (
    "ANUL", "CENS", "DIV", "DIVF", "ENGA", "MARB", "MARC", "MARR", "MARL",
    "MARS", "RESI", "EVEN",
)


@dataclass
class _Tree:
    """In-memory view of one record's gedcom_nodes, grouped by parent."""

    children_by_parent: dict[int | None, list[sqlite3.Row]] = field(default_factory=dict)

    def children(self, parent_id: int | None, tag: str | None = None) -> list[sqlite3.Row]:
        rows = self.children_by_parent.get(parent_id, [])
        return [r for r in rows if tag is None or r["tag"] == tag]

    def first(self, parent_id: int | None, tag: str) -> sqlite3.Row | None:
        for row in self.children(parent_id, tag):
            return row
        return None


def _load_tree(conn: sqlite3.Connection, record_id: int) -> _Tree:
    rows = conn.execute(
        "SELECT id, parent_node_id, level, tag, value FROM gedcom_nodes "
        "WHERE record_id = ? ORDER BY sort_order",
        (record_id,),
    ).fetchall()
    grouped: dict[int | None, list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        grouped[row["parent_node_id"]].append(row)
    return _Tree(children_by_parent=grouped)


def rebuild_normalized_tables(conn: sqlite3.Connection) -> None:
    for table in (
        "media_links",
        "media",
        "citations",
        "events",
        "family_children",
        "families",
        "notes",
        "individuals",
        "sources",
    ):
        conn.execute(f"DELETE FROM {table}")

    xref_to_individual_id = _rebuild_individuals(conn)
    _rebuild_sources(conn)
    _rebuild_notes(conn)
    _rebuild_families(conn, xref_to_individual_id)
    _rebuild_individual_events_and_citations(conn)
    _rebuild_media(conn, xref_to_individual_id)


def _resolve_pointer(value: str | None) -> str | None:
    if value and value.startswith("@") and value.endswith("@"):
        return value
    return None


def _extract_date_place(tree: _Tree, event_node_id: int) -> tuple[str | None, str | None, str | None]:
    date_row = tree.first(event_node_id, "DATE")
    place_row = tree.first(event_node_id, "PLAC")
    date_raw = date_row["value"] if date_row else None
    place = place_row["value"] if place_row else None
    return date_raw, parse_gedcom_date(date_raw), place


def _parse_name(tree: _Tree, name_node: sqlite3.Row | None) -> tuple[str | None, str | None, str | None, str | None]:
    if name_node is None:
        return None, None, None, None

    givn = tree.first(name_node["id"], "GIVN")
    surn = tree.first(name_node["id"], "SURN")
    npfx = tree.first(name_node["id"], "NPFX")
    nsfx = tree.first(name_node["id"], "NSFX")

    if givn or surn:
        return (
            givn["value"] if givn else None,
            surn["value"] if surn else None,
            npfx["value"] if npfx else None,
            nsfx["value"] if nsfx else None,
        )

    # Fall back to parsing "Given Names /Surname/" from the NAME value.
    raw = name_node["value"] or ""
    if "/" in raw:
        given, _, rest = raw.partition("/")
        surname, _, suffix = rest.partition("/")
        return (given.strip() or None, surname.strip() or None, None, suffix.strip() or None)
    return raw.strip() or None, None, None, None


def _is_presumed_deceased(birth_sort: str | None) -> bool:
    """True if a birth date, though undated by DEAT, is old enough that the
    person can't plausibly still be alive."""
    if not birth_sort:
        return False
    birth_year = int(birth_sort[:4])
    return date.today().year - birth_year >= PRESUMED_DECEASED_AGE_YEARS


def _rebuild_individuals(conn: sqlite3.Connection) -> dict[str, int]:
    xref_to_id: dict[str, int] = {}
    records = conn.execute(
        "SELECT id, xref_id FROM gedcom_records WHERE record_type = 'INDI'"
    ).fetchall()

    for record in records:
        record_id, xref_id = record["id"], record["xref_id"]
        tree = _load_tree(conn, record_id)

        name_node = tree.first(None, "NAME")
        given, surname, prefix, suffix = _parse_name(tree, name_node)

        sex_row = tree.first(None, "SEX")
        sex = sex_row["value"] if sex_row else None

        birth_row = tree.first(None, "BIRT")
        death_row = tree.first(None, "DEAT")
        birth_raw = birth_sort = birth_place = None
        death_raw = death_sort = death_place = None
        if birth_row:
            birth_raw, birth_sort, birth_place = _extract_date_place(tree, birth_row["id"])
        if death_row:
            death_raw, death_sort, death_place = _extract_date_place(tree, death_row["id"])

        is_living = death_row is None and not _is_presumed_deceased(birth_sort)

        cursor = conn.execute(
            """
            INSERT INTO individuals (
                record_id, xref_id, given_names, surname, name_prefix, name_suffix, sex,
                birth_date_raw, birth_date_sort, birth_place,
                death_date_raw, death_date_sort, death_place, is_living
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record_id, xref_id, given, surname, prefix, suffix, sex,
                birth_raw, birth_sort, birth_place,
                death_raw, death_sort, death_place, int(is_living),
            ),
        )
        xref_to_id[xref_id] = cursor.lastrowid

    return xref_to_id


def _rebuild_sources(conn: sqlite3.Connection) -> None:
    records = conn.execute(
        "SELECT id, xref_id FROM gedcom_records WHERE record_type = 'SOUR'"
    ).fetchall()
    for record in records:
        tree = _load_tree(conn, record["id"])
        titl = tree.first(None, "TITL")
        auth = tree.first(None, "AUTH")
        publ = tree.first(None, "PUBL")
        repo = tree.first(None, "REPO")
        url = tree.first(None, "_URL")
        conn.execute(
            """
            INSERT INTO sources (record_id, xref_id, title, author, publication_info, repository_note, url)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record["id"], record["xref_id"],
                titl["value"] if titl else None,
                auth["value"] if auth else None,
                publ["value"] if publ else None,
                repo["value"] if repo else None,
                url["value"] if url else None,
            ),
        )


def _rebuild_notes(conn: sqlite3.Connection) -> None:
    records = conn.execute(
        "SELECT id, value FROM gedcom_records WHERE record_type = 'NOTE'"
    ).fetchall()
    for record in records:
        if record["value"] is not None:
            conn.execute(
                "INSERT INTO notes (record_id, text) VALUES (?, ?)",
                (record["id"], record["value"]),
            )


def _rebuild_families(conn: sqlite3.Connection, xref_to_individual_id: dict[str, int]) -> None:
    records = conn.execute(
        "SELECT id, xref_id FROM gedcom_records WHERE record_type = 'FAM'"
    ).fetchall()

    for record in records:
        record_id, xref_id = record["id"], record["xref_id"]
        tree = _load_tree(conn, record_id)

        husb = tree.first(None, "HUSB")
        wife = tree.first(None, "WIFE")
        husband_id = xref_to_individual_id.get(husb["value"]) if husb else None
        wife_id = xref_to_individual_id.get(wife["value"]) if wife else None

        marr_row = tree.first(None, "MARR")
        marr_raw = marr_sort = marr_place = None
        if marr_row:
            marr_raw, marr_sort, marr_place = _extract_date_place(tree, marr_row["id"])

        cursor = conn.execute(
            """
            INSERT INTO families (
                record_id, xref_id, husband_id, wife_id,
                marriage_date_raw, marriage_date_sort, marriage_place
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (record_id, xref_id, husband_id, wife_id, marr_raw, marr_sort, marr_place),
        )
        family_id = cursor.lastrowid

        for seq, chil in enumerate(tree.children(None, "CHIL")):
            child_id = xref_to_individual_id.get(chil["value"])
            if child_id is not None:
                conn.execute(
                    "INSERT OR IGNORE INTO family_children (family_id, child_id, sort_order) "
                    "VALUES (?, ?, ?)",
                    (family_id, child_id, seq),
                )

        for event_tag in FAM_EVENT_TAGS:
            for event_row in tree.children(None, event_tag):
                date_raw, date_sort, place = _extract_date_place(tree, event_row["id"])
                event_cursor = conn.execute(
                    """
                    INSERT INTO events (owner_type, owner_id, node_id, event_type, date_raw, date_sort, place)
                    VALUES ('FAM', ?, ?, ?, ?, ?, ?)
                    """,
                    (family_id, event_row["id"], event_tag, date_raw, date_sort, place),
                )
                _insert_citations_for_node(conn, tree, event_row["id"], event_id=event_cursor.lastrowid)


def _rebuild_individual_events_and_citations(conn: sqlite3.Connection) -> None:
    individuals = conn.execute("SELECT id, record_id, xref_id FROM individuals").fetchall()
    for indi in individuals:
        tree = _load_tree(conn, indi["record_id"])

        for event_tag in INDI_EVENT_TAGS:
            for event_row in tree.children(None, event_tag):
                date_raw, date_sort, place = _extract_date_place(tree, event_row["id"])
                event_cursor = conn.execute(
                    """
                    INSERT INTO events (owner_type, owner_id, node_id, event_type, date_raw, date_sort, place)
                    VALUES ('INDI', ?, ?, ?, ?, ?, ?)
                    """,
                    (indi["id"], event_row["id"], event_tag, date_raw, date_sort, place),
                )
                _insert_citations_for_node(conn, tree, event_row["id"], event_id=event_cursor.lastrowid)

        # Citations attached directly to the individual (not to a specific event).
        for sour_row in tree.children(None, "SOUR"):
            _insert_one_citation(conn, tree, sour_row, event_id=None, individual_id=indi["id"])


def _insert_citations_for_node(conn: sqlite3.Connection, tree: _Tree, node_id: int, *, event_id: int) -> None:
    for sour_row in tree.children(node_id, "SOUR"):
        _insert_one_citation(conn, tree, sour_row, event_id=event_id, individual_id=None)


def _insert_one_citation(
    conn: sqlite3.Connection,
    tree: _Tree,
    sour_row: sqlite3.Row,
    *,
    event_id: int | None,
    individual_id: int | None,
) -> None:
    pointer = _resolve_pointer(sour_row["value"])
    source_id = None
    if pointer:
        row = conn.execute("SELECT id FROM sources WHERE xref_id = ?", (pointer,)).fetchone()
        source_id = row["id"] if row else None

    page_row = tree.first(sour_row["id"], "PAGE")
    quay_row = tree.first(sour_row["id"], "QUAY")
    note_row = tree.first(sour_row["id"], "NOTE")

    conn.execute(
        """
        INSERT INTO citations (source_id, node_id, event_id, individual_id, page, quality, note)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            source_id, sour_row["id"], event_id, individual_id,
            page_row["value"] if page_row else None,
            quay_row["value"] if quay_row else None,
            note_row["value"] if note_row else None,
        ),
    )


def _rebuild_media(conn: sqlite3.Connection, xref_to_individual_id: dict[str, int]) -> None:
    xref_to_media_id: dict[str, int] = {}
    for record in conn.execute(
        "SELECT id, xref_id FROM gedcom_records WHERE record_type = 'OBJE'"
    ).fetchall():
        tree = _load_tree(conn, record["id"])
        file_row = tree.first(None, "FILE")
        form_row = tree.first(file_row["id"], "FORM") if file_row else None
        # GEDCOM 5.5.1 puts TITL under FILE; 5.5 had it at level 1.
        titl_row = (tree.first(file_row["id"], "TITL") if file_row else None) or tree.first(None, "TITL")
        date_row = tree.first(None, "_DATE")
        note_row = tree.first(None, "NOTE")
        date_raw = date_row["value"] if date_row else None
        # media.id is pinned to the OBJE record's id so it stays the same
        # across rebuilds: the web UI and CLI hand media ids back to edits.
        cursor = conn.execute(
            """
            INSERT INTO media (id, record_id, xref_id, file, form, title, date_raw, date_sort, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record["id"], record["id"], record["xref_id"],
                file_row["value"] if file_row else None,
                form_row["value"] if form_row else None,
                titl_row["value"] if titl_row else None,
                date_raw, parse_gedcom_date(date_raw),
                note_row["value"] if note_row else None,
            ),
        )
        xref_to_media_id[record["xref_id"]] = cursor.lastrowid

    for record in conn.execute(
        "SELECT id, xref_id FROM gedcom_records WHERE record_type = 'INDI'"
    ).fetchall():
        individual_id = xref_to_individual_id.get(record["xref_id"])
        if individual_id is None:
            continue
        tree = _load_tree(conn, record["id"])
        for seq, obje in enumerate(tree.children(None, "OBJE")):
            media_id = xref_to_media_id.get(_resolve_pointer(obje["value"]) or "")
            if media_id is None:
                continue  # inline (non-pointer) OBJE or dangling pointer
            prim = tree.first(obje["id"], "_PRIM")
            is_primary = bool(prim and (prim["value"] or "").strip().upper() in ("Y", "YES"))
            conn.execute(
                "INSERT INTO media_links (media_id, individual_id, node_id, is_primary, sort_order) "
                "VALUES (?, ?, ?, ?, ?)",
                (media_id, individual_id, obje["id"], int(is_primary), seq),
            )
