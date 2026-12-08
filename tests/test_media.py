import sqlite3

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from genealogy import media
from genealogy.db import edits
from genealogy.db.connection import connect, init_db
from genealogy.db.exporter import export_gedcom_text
from genealogy.db.importer import import_document
from genealogy.gedcom.parser import parse_gedcom
from genealogy.web.app import create_app
from tests.fixtures.sample_gedcom import SAMPLE_GEDCOM
from tests.gedcom_helpers import doc_to_tuple


@pytest.fixture
def conn():
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    init_db(connection)
    import_document(connection, parse_gedcom(SAMPLE_GEDCOM), source_file="test-fixture")
    yield connection
    connection.close()


def _individual_id(conn, xref):
    return conn.execute("SELECT id FROM individuals WHERE xref_id = ?", (xref,)).fetchone()["id"]


def _make_image(path, color=(200, 100, 50), size=(400, 600)):
    Image.new("RGB", size, color).save(path)
    return path


def _links(conn, individual_id):
    return conn.execute(
        "SELECT media_id, is_primary FROM media_links WHERE individual_id = ? ORDER BY sort_order",
        (individual_id,),
    ).fetchall()


# ---------------------------------------------------------------------
# Raw tree edits
# ---------------------------------------------------------------------


def test_add_media_writes_obje_record_and_link(conn):
    john = _individual_id(conn, "@I1@")
    media_id = edits.add_media(
        conn, file="media/john.jpg", form="jpg", title="John in uniform",
        date_raw="ABT 1915", note="Studio stamp", individual_id=john,
    )
    row = conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone()
    assert row["xref_id"].startswith("@M")
    assert (row["file"], row["form"], row["title"], row["date_raw"], row["note"]) == (
        "media/john.jpg", "jpg", "John in uniform", "ABT 1915", "Studio stamp",
    )
    assert row["date_sort"] == "1915-00-00"
    assert [tuple(r) for r in _links(conn, john)] == [(media_id, 1)]

    document = parse_gedcom(export_gedcom_text(conn))
    obje = document.by_xref(row["xref_id"])
    assert obje.record_type == "OBJE"
    assert obje.sub("FILE").value == "media/john.jpg"
    assert obje.sub("FILE").sub("FORM").value == "jpg"
    assert obje.sub("FILE").sub("TITL").value == "John in uniform"
    assert obje.sub("_DATE").value == "ABT 1915"
    link = document.by_xref("@I1@").sub("OBJE")
    assert link.value == row["xref_id"]
    assert link.sub("_PRIM").value == "Y"


def test_first_photo_is_primary_later_ones_are_not(conn):
    john = _individual_id(conn, "@I1@")
    first = edits.add_media(conn, file="media/a.jpg", individual_id=john)
    second = edits.add_media(conn, file="media/b.jpg", individual_id=john)
    assert [tuple(r) for r in _links(conn, john)] == [(first, 1), (second, 0)]


def test_set_primary_moves_the_flag(conn):
    john = _individual_id(conn, "@I1@")
    first = edits.add_media(conn, file="media/a.jpg", individual_id=john)
    second = edits.add_media(conn, file="media/b.jpg", individual_id=john)
    edits.set_primary_media(conn, john, second)
    assert [tuple(r) for r in _links(conn, john)] == [(first, 0), (second, 1)]
    prim_count = conn.execute("SELECT COUNT(*) FROM gedcom_nodes WHERE tag = '_PRIM'").fetchone()[0]
    assert prim_count == 1


def test_add_with_primary_overrides_existing(conn):
    john = _individual_id(conn, "@I1@")
    first = edits.add_media(conn, file="media/a.jpg", individual_id=john)
    second = edits.add_media(conn, file="media/b.jpg", individual_id=john, primary=True)
    assert [tuple(r) for r in _links(conn, john)] == [(first, 0), (second, 1)]


def test_update_media(conn):
    john = _individual_id(conn, "@I1@")
    media_id = edits.add_media(conn, file="media/a.jpg", title="Old", date_raw="1900", individual_id=john)
    edits.update_media(conn, media_id, title="New", date_raw="BET 1905 AND 1910", note=None)
    row = conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone()
    assert (row["title"], row["date_raw"], row["note"]) == ("New", "BET 1905 AND 1910", None)


def test_unlink_primary_promotes_next_and_deletes_orphan_record(conn):
    john = _individual_id(conn, "@I1@")
    first = edits.add_media(conn, file="media/a.jpg", individual_id=john)
    second = edits.add_media(conn, file="media/b.jpg", individual_id=john)
    deleted = edits.unlink_media(conn, first, john)
    assert deleted is True
    assert [tuple(r) for r in _links(conn, john)] == [(second, 1)]
    assert conn.execute("SELECT COUNT(*) FROM media").fetchone()[0] == 1
    parse_gedcom(export_gedcom_text(conn))  # no dangling pointers / malformed output


def test_unlink_keeps_record_still_used_by_someone_else(conn):
    john = _individual_id(conn, "@I1@")
    mary = _individual_id(conn, "@I2@")
    media_id = edits.add_media(conn, file="media/a.jpg", individual_id=john)
    edits.link_media(conn, media_id, mary)
    assert edits.unlink_media(conn, media_id, john) is False
    assert [tuple(r) for r in _links(conn, mary)] == [(media_id, 1)]


def test_media_survives_export_reimport_roundtrip(conn):
    john = _individual_id(conn, "@I1@")
    edits.add_media(conn, file="media/a.jpg", form="jpg", title="T", date_raw="ABT 1915", individual_id=john)
    edits.add_media(conn, file="media/b.jpg", individual_id=john)
    first_text = export_gedcom_text(conn)

    other = sqlite3.connect(":memory:")
    other.row_factory = sqlite3.Row
    init_db(other)
    import_document(other, parse_gedcom(first_text), source_file="roundtrip")
    assert doc_to_tuple(parse_gedcom(export_gedcom_text(other))) == doc_to_tuple(parse_gedcom(first_text))
    assert other.execute("SELECT COUNT(*) FROM media").fetchone()[0] == 2
    assert other.execute("SELECT COUNT(*) FROM media_links WHERE is_primary = 1").fetchone()[0] == 1


def test_records_created_after_import_export_before_trailer(conn):
    edits.add_media(conn, file="media/a.jpg", individual_id=_individual_id(conn, "@I1@"))
    edits.create_individual(conn, given_names="New", surname="Person")
    lines = export_gedcom_text(conn).strip().splitlines()
    assert lines[-1] == "0 TRLR"
    assert sum(1 for line in lines if line == "0 TRLR") == 1


# ---------------------------------------------------------------------
# Image files
# ---------------------------------------------------------------------


def test_add_image_copies_file_and_dedupes(conn, tmp_path):
    root = tmp_path / "media"
    src = _make_image(tmp_path / "Scan 01.JPG")
    john = _individual_id(conn, "@I1@")
    mary = _individual_id(conn, "@I2@")

    result = media.add_image(conn, root, src, individual_id=john, date_raw="1900", title="Portrait")
    assert not result.duplicate
    assert result.file.startswith("media/john-smith-") and result.file.endswith(".jpg")
    assert (tmp_path / result.file).is_file()
    assert src.is_file()  # original untouched

    again = media.add_image(conn, root, src, individual_id=john)
    assert again.duplicate and not again.newly_linked and again.media_id == result.media_id
    assert conn.execute("SELECT COUNT(*) FROM media").fetchone()[0] == 1

    shared = media.add_image(conn, root, src, individual_id=mary)
    assert shared.duplicate and shared.newly_linked
    assert [tuple(r) for r in _links(conn, mary)] == [(result.media_id, 1)]


def test_add_image_rejects_non_images(conn, tmp_path):
    bad = tmp_path / "notes.jpg"
    bad.write_text("not an image")
    with pytest.raises(media.MediaError):
        media.add_image(conn, tmp_path / "media", bad, individual_id=_individual_id(conn, "@I1@"))
    with pytest.raises(media.MediaError):
        media.add_image(conn, tmp_path / "media", tmp_path / "missing.jpg", individual_id=1)
    assert conn.execute("SELECT COUNT(*) FROM media").fetchone()[0] == 0


def test_resolve_media_file_refuses_escape(tmp_path):
    root = tmp_path / "media"
    root.mkdir()
    assert media.resolve_media_file(root, "media/a.jpg") == (root / "a.jpg").resolve()
    assert media.resolve_media_file(root, "../etc/passwd") is None
    assert media.resolve_media_file(root, "media/../tree.db") is None
    assert media.resolve_media_file(root, "/etc/passwd") is None
    assert media.resolve_media_file(root, "media/.cache/web/a.jpg") is None


def test_derivative_is_resized_jpeg(tmp_path):
    root = tmp_path / "media"
    root.mkdir()
    original = _make_image(root / "big.png", size=(3000, 2000))
    thumb = media.derivative_path(root, original, "thumb")
    with Image.open(thumb) as img:
        assert img.format == "JPEG"
        assert max(img.size) == media.SIZES["thumb"]


@pytest.mark.parametrize(
    ("date_raw", "birth", "death", "age", "warning"),
    [
        ("ABT 1915", "1893-00-00", None, "~22", None),
        ("1915", "1893-04-02", None, "21–22", None),
        ("AUG 1915", "1893-01-06", None, "22", None),
        ("FEB 1915", "1893-03-00", None, "21", None),
        ("3 MAR 1915", "1893-03-00", None, "21–22", None),
        ("BET 1910 AND 1920", "1893-00-00", None, "17–27", None),
        ("1880", "1893-00-00", None, None, "Photo date is before birth (1893)"),
        ("1950", "1893-00-00", "1940-00-00", "56–57", "Photo date is after death (1940)"),
        (None, "1893-00-00", None, None, None),
        ("ABT 1915", None, None, None, None),
    ],
)
def test_photo_age(date_raw, birth, death, age, warning):
    result = media.photo_age(date_raw, birth, death)
    assert result == {"age": age, "warning": warning}


# ---------------------------------------------------------------------
# API
# ---------------------------------------------------------------------


@pytest.fixture
def client_and_db(tmp_path):
    db_path = tmp_path / "test.db"
    c = connect(db_path)
    init_db(c)
    import_document(c, parse_gedcom(SAMPLE_GEDCOM), source_file="test-fixture")
    john = _individual_id(c, "@I1@")
    first = media.add_image(
        c, media.media_root_for(db_path), _make_image(tmp_path / "a.png", (10, 20, 30)),
        individual_id=john, date_raw="ABT 1880", title="Young John",
    )
    second = media.add_image(
        c, media.media_root_for(db_path), _make_image(tmp_path / "b.jpg", (90, 90, 90)),
        individual_id=john, date_raw="ABT 1870",
    )
    c.close()
    return TestClient(create_app(db_path)), john, first.media_id, second.media_id


def test_person_detail_includes_media_sorted_by_date(client_and_db):
    client, john, first, second = client_and_db
    body = client.get(f"/api/individuals/{john}").json()
    assert [m["id"] for m in body["media"]] == [second, first]
    assert [m["is_primary"] for m in body["media"]] == [False, True]
    assert body["media"][1]["age"] == "~30"


def test_serve_media_sizes(client_and_db):
    client, _, first, _ = client_and_db
    thumb = client.get(f"/api/media/{first}/file?size=thumb")
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/jpeg"
    original = client.get(f"/api/media/{first}/file?size=original")
    assert original.status_code == 200 and original.headers["content-type"] == "image/png"
    assert client.get(f"/api/media/{first}/file?size=huge").status_code == 400
    assert client.get("/api/media/9999/file").status_code == 404


def test_api_set_primary_update_and_unlink(client_and_db):
    client, john, first, second = client_and_db
    assert client.put(f"/api/individuals/{john}/media/{second}/primary").status_code == 204
    media_list = client.get(f"/api/individuals/{john}").json()["media"]
    assert next(m for m in media_list if m["is_primary"])["id"] == second

    resp = client.put(f"/api/media/{second}", json={"title": "Older", "date_raw": "1871", "note": None})
    assert resp.status_code == 200 and resp.json()["title"] == "Older"

    assert client.delete(f"/api/individuals/{john}/media/{second}").status_code == 204
    media_list = client.get(f"/api/individuals/{john}").json()["media"]
    assert [(m["id"], m["is_primary"]) for m in media_list] == [(first, True)]


def test_person_without_media_has_empty_list(client_and_db):
    client, john, _, _ = client_and_db
    results = client.get("/api/individuals").json()["results"]
    other = next(r["id"] for r in results if r["id"] != john)
    assert client.get(f"/api/individuals/{other}").json()["media"] == []


def test_individual_list_includes_main_photo_thumb(client_and_db):
    client, john, first, second = client_and_db
    results = client.get("/api/individuals", params={"page_size": 200}).json()["results"]
    by_id = {r["id"]: r for r in results}
    assert by_id[john]["thumb_url"] == f"/api/media/{first}/file?size=thumb"
    assert all(r["thumb_url"] is None for r in results if r["id"] != john)

    client.put(f"/api/individuals/{john}/media/{second}/primary")
    results = client.get("/api/individuals", params={"page_size": 200}).json()["results"]
    assert next(r for r in results if r["id"] == john)["thumb_url"] == f"/api/media/{second}/file?size=thumb"


def test_ancestors_chart_includes_main_photo_thumb(client_and_db):
    client, john, first, _ = client_and_db
    alice = next(
        r["id"] for r in client.get("/api/individuals", params={"page_size": 200}).json()["results"]
        if r["name"] == "Alice Smith"
    )
    root = client.get(f"/api/reports/ancestors/{alice}").json()["root"]
    assert root["father"]["id"] == john
    assert root["father"]["thumb_url"] == f"/api/media/{first}/file?size=thumb"
    assert root["mother"]["thumb_url"] is None


def test_descendant_chart_includes_main_photo_thumb(client_and_db):
    client, john, first, _ = client_and_db
    root = client.get(f"/api/reports/descendant-chart/{john}").json()["root"]
    assert root["thumb_url"] == f"/api/media/{first}/file?size=thumb"
    (union,) = root["unions"]
    assert union["spouse"]["thumb_url"] is None
    assert union["children"][0]["thumb_url"] is None


def test_spouse_and_child_lists_include_main_photo_thumb(client_and_db):
    client, john, first, _ = client_and_db
    john_url = f"/api/media/{first}/file?size=thumb"
    john_detail = client.get(f"/api/individuals/{john}").json()

    # John's own family: spouse and child have no photos.
    (own,) = john_detail["families_as_spouse"]
    assert own["spouse"]["thumb_url"] is None
    assert all(c["thumb_url"] is None for c in own["children"])

    # From his wife's page, John is the spouse with a photo.
    wife = client.get(f"/api/individuals/{own['spouse']['id']}").json()
    assert wife["families_as_spouse"][0]["spouse"]["thumb_url"] == john_url

    # In his parents' family view, John is a child with a photo.
    parents = client.get(f"/api/families/{john_detail['family_as_child']['family_id']}").json()
    assert next(c for c in parents["children"] if c["id"] == john)["thumb_url"] == john_url


def test_list_individuals_has_photo_filter(client_and_db):
    client, john, _, _ = client_and_db
    body = client.get("/api/individuals", params={"has_photo": "true"}).json()
    assert body["total"] == 1
    assert body["results"][0]["id"] == john


def test_list_individuals_sort_by_photo(client_and_db):
    client, john, _, _ = client_and_db
    first = client.get("/api/individuals", params={"sort": "photo_desc"}).json()["results"]
    assert first[0]["id"] == john
    last = client.get("/api/individuals", params={"sort": "photo_asc"}).json()["results"]
    assert last[-1]["id"] == john
