"""Command-line entry point for genealogy: import/export GEDCOM <-> SQLite."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from genealogy.db.connection import connect, init_db
from genealogy.db.exporter import export_gedcom_file
from genealogy.db.importer import import_gedcom_file

DEFAULT_DB = "data/tree.db"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000


def cmd_import(args: argparse.Namespace) -> int:
    db_path = Path(args.db)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect(db_path)
    init_db(conn)
    document = import_gedcom_file(conn, args.gedcom_file)
    print(f"Imported {len(document.records)} records from {args.gedcom_file} into {db_path}")
    return 0


def cmd_export(args: argparse.Namespace) -> int:
    conn = connect(args.db)
    export_gedcom_file(conn, args.gedcom_file)
    print(f"Exported {args.db} to {args.gedcom_file}")
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from genealogy.web.app import create_app

    db_path = Path(args.db)
    if not db_path.exists():
        print(f"Database not found: {db_path} (run `genealogy import` first)", file=sys.stderr)
        return 1

    conn = connect(db_path)
    init_db(conn)  # idempotent: adds any tables newer than this database (e.g. media)
    conn.close()

    app = create_app(db_path)
    uvicorn.run(app, host=args.host, port=args.port)
    return 0


def _open_existing_db(db: str):
    db_path = Path(db)
    if not db_path.exists():
        print(f"Database not found: {db_path} (run `genealogy import` first)", file=sys.stderr)
        return None, None
    conn = connect(db_path)
    init_db(conn)
    return conn, db_path


def _resolve_person(conn, person: str):
    """Accept an xref (@I12@ or I12) or a numeric individuals.id."""
    text = person.strip()
    if text.isdigit():
        row = conn.execute("SELECT * FROM individuals WHERE id = ?", (int(text),)).fetchone()
    else:
        xref = text if text.startswith("@") else f"@{text}@"
        row = conn.execute("SELECT * FROM individuals WHERE xref_id = ?", (xref,)).fetchone()
    if row is None:
        print(f"No individual matches {person!r}", file=sys.stderr)
    return row


def _describe_person(row) -> str:
    from genealogy.web.serialize import display_name

    years = " - ".join(p for p in (row["birth_date_raw"], row["death_date_raw"]) if p)
    return f"{display_name(row)} {row['xref_id']}" + (f" ({years})" if years else "")


def cmd_media_add(args: argparse.Namespace) -> int:
    from genealogy import media

    conn, db_path = _open_existing_db(args.db)
    if conn is None:
        return 1
    person = _resolve_person(conn, args.person)
    if person is None:
        return 1
    try:
        result = media.add_image(
            conn,
            media.media_root_for(db_path),
            args.image,
            individual_id=person["id"],
            date_raw=args.date,
            title=args.title,
            note=args.note,
            primary=args.primary,
        )
    except media.MediaError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    if result.duplicate and not result.newly_linked:
        print(f"Already attached: this image is {result.file}, already on {_describe_person(person)}")
    elif result.duplicate:
        print(f"Image already in the tree as {result.file}; linked it to {_describe_person(person)}")
    else:
        print(f"Added {result.file} to {_describe_person(person)}")
    _print_person_media(conn, person)
    return 0


def _print_person_media(conn, person) -> None:
    from genealogy.web.routes.media import media_for_individual

    items = media_for_individual(conn, person)
    print(f"{len(items)} photo(s):")
    for m in items:
        bits = [m["date_raw"] or "undated"]
        if m["age"]:
            bits.append(f"aged {m['age']}")
        line = f"  {'*' if m['is_primary'] else ' '} [{m['id']}] {m['title'] or '(untitled)'} - {', '.join(bits)}"
        print(line)
        if m["warning"]:
            print(f"      WARNING: {m['warning']}")


def cmd_media_list(args: argparse.Namespace) -> int:
    conn, _ = _open_existing_db(args.db)
    if conn is None:
        return 1
    person = _resolve_person(conn, args.person)
    if person is None:
        return 1
    print(_describe_person(person))
    _print_person_media(conn, person)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="genealogy")
    subparsers = parser.add_subparsers(dest="command", required=True)

    import_parser = subparsers.add_parser("import", help="Import a GEDCOM file into the database")
    import_parser.add_argument("gedcom_file", help="Path to the .ged file to import")
    import_parser.add_argument("--db", default=DEFAULT_DB, help=f"SQLite DB path (default: {DEFAULT_DB})")
    import_parser.set_defaults(func=cmd_import)

    export_parser = subparsers.add_parser("export", help="Export the database to a GEDCOM file")
    export_parser.add_argument("gedcom_file", help="Path to write the .ged file to")
    export_parser.add_argument("--db", default=DEFAULT_DB, help=f"SQLite DB path (default: {DEFAULT_DB})")
    export_parser.set_defaults(func=cmd_export)

    serve_parser = subparsers.add_parser("serve", help="Run the local web viewer/editor")
    serve_parser.add_argument("--db", default=DEFAULT_DB, help=f"SQLite DB path (default: {DEFAULT_DB})")
    serve_parser.add_argument("--host", default=DEFAULT_HOST, help=f"Host to bind (default: {DEFAULT_HOST})")
    serve_parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Port to bind (default: {DEFAULT_PORT})")
    serve_parser.set_defaults(func=cmd_serve)

    media_parser = subparsers.add_parser("media", help="Manage photos")
    media_sub = media_parser.add_subparsers(dest="media_command", required=True)

    add_parser = media_sub.add_parser("add", help="Copy an image into the media folder and attach it to a person")
    add_parser.add_argument("image", help="Path to the image file")
    add_parser.add_argument("--person", required=True, help="Person xref (e.g. @I12@ or I12) or numeric id")
    add_parser.add_argument("--date", help='Estimated date taken, as a GEDCOM date (e.g. "ABT 1915", "BET 1910 AND 1920")')
    add_parser.add_argument("--title", help="Caption")
    add_parser.add_argument("--note", help="Longer note (provenance, studio stamp, ...)")
    add_parser.add_argument("--primary", action="store_true", help="Make this the person's main photo")
    add_parser.add_argument("--db", default=DEFAULT_DB, help=f"SQLite DB path (default: {DEFAULT_DB})")
    add_parser.set_defaults(func=cmd_media_add)

    list_parser = media_sub.add_parser("list", help="List a person's photos (* = main)")
    list_parser.add_argument("--person", required=True, help="Person xref (e.g. @I12@ or I12) or numeric id")
    list_parser.add_argument("--db", default=DEFAULT_DB, help=f"SQLite DB path (default: {DEFAULT_DB})")
    list_parser.set_defaults(func=cmd_media_list)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
