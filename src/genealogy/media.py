"""Image files for media (OBJE) records: copying into the media folder,
duplicate detection, cached display-size derivatives, and age-in-photo
estimates.

Originals are copied untouched into ``<db dir>/media/`` and the OBJE
record's FILE value is the path relative to the database's directory
(e.g. ``media/andrew-abel-1a2b3c4d5e.jpg``), so a GEDCOM exported next to
the database still points at the right files. Resized copies for the web
UI live in ``media/.cache/`` and can be deleted at any time.
"""

from __future__ import annotations

import hashlib
import re
import shutil
import sqlite3
from dataclasses import dataclass
from pathlib import Path

from genealogy.db import edits
from genealogy.gedcom.dates import parse_gedcom_date

MEDIA_DIRNAME = "media"
CACHE_DIRNAME = ".cache"

# Longest edge in pixels for each display size.
SIZES = {"thumb": 320, "web": 1600}

_FORMS = {
    ".jpg": "jpg", ".jpeg": "jpg", ".png": "png", ".gif": "gif", ".bmp": "bmp",
    ".tif": "tif", ".tiff": "tif", ".webp": "webp", ".heic": "heic",
}
# Browsers can display these directly, so "original" can be served as-is.
_BROWSER_FORMS = {"jpg", "png", "gif", "webp", "bmp"}


class MediaError(Exception):
    pass


def media_root_for(db_path: str | Path) -> Path:
    return Path(db_path).resolve().parent / MEDIA_DIRNAME


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _slug(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:60] or "photo"


def resolve_media_file(media_root: Path, file_value: str | None) -> Path | None:
    """Turn an OBJE FILE value into an absolute path, refusing anything that
    would escape the media folder."""
    if not file_value:
        return None
    candidate = (media_root.parent / file_value).resolve()
    root = media_root.resolve()
    if root != candidate and root not in candidate.parents:
        return None
    if CACHE_DIRNAME in candidate.relative_to(root).parts:
        return None
    return candidate


def find_duplicate(conn: sqlite3.Connection, media_root: Path, sha256: str) -> sqlite3.Row | None:
    for row in conn.execute("SELECT * FROM media ORDER BY id"):
        path = resolve_media_file(media_root, row["file"])
        if path is not None and path.is_file() and file_sha256(path) == sha256:
            return row
    return None


@dataclass
class AddResult:
    media_id: int
    file: str
    duplicate: bool          # the image was already in the tree
    newly_linked: bool       # the person was linked to it by this call


def add_image(
    conn: sqlite3.Connection,
    media_root: Path,
    source: str | Path,
    *,
    individual_id: int,
    date_raw: str | None = None,
    title: str | None = None,
    note: str | None = None,
    primary: bool = False,
) -> AddResult:
    """Copy an image into the media folder and attach it to a person.

    If an identical image (by content hash) is already in the tree, it is
    reused rather than copied again.
    """
    source = Path(source)
    if not source.is_file():
        raise MediaError(f"file not found: {source}")
    form = _FORMS.get(source.suffix.lower())
    if form is None:
        raise MediaError(f"unsupported image type: {source.suffix or '(none)'}")
    _check_is_image(source)

    indi = conn.execute("SELECT * FROM individuals WHERE id = ?", (individual_id,)).fetchone()
    if indi is None:
        raise edits.NotFoundError(f"individual {individual_id} not found")

    sha = file_sha256(source)
    existing = find_duplicate(conn, media_root, sha)
    if existing is not None:
        already = conn.execute(
            "SELECT 1 FROM media_links WHERE media_id = ? AND individual_id = ?",
            (existing["id"], individual_id),
        ).fetchone()
        if not already or primary:
            edits.link_media(conn, existing["id"], individual_id, primary=primary)
        return AddResult(existing["id"], existing["file"], duplicate=True, newly_linked=not already)

    name_part = _slug(" ".join(p for p in (indi["given_names"], indi["surname"]) if p) or source.stem)
    filename = f"{name_part}-{sha[:10]}{source.suffix.lower()}"
    media_root.mkdir(parents=True, exist_ok=True)
    dest = media_root / filename
    if not dest.exists():
        shutil.copy2(source, dest)
    file_value = f"{MEDIA_DIRNAME}/{filename}"

    media_id = edits.add_media(
        conn,
        file=file_value,
        form=form,
        title=title,
        date_raw=date_raw,
        note=note,
        individual_id=individual_id,
        primary=primary,
    )
    return AddResult(media_id, file_value, duplicate=False, newly_linked=True)


def _check_is_image(path: Path) -> None:
    from PIL import Image, UnidentifiedImageError

    try:
        with Image.open(path) as img:
            img.verify()
    except (UnidentifiedImageError, OSError) as exc:
        raise MediaError(f"not a readable image: {path} ({exc})") from exc


def derivative_path(media_root: Path, original: Path, size: str) -> Path:
    """Return a cached JPEG of `original` scaled to `size`, generating it if
    missing or older than the original. EXIF rotation is applied."""
    from PIL import Image, ImageOps

    max_edge = SIZES[size]
    rel = original.resolve().relative_to(media_root.resolve())
    out = media_root / CACHE_DIRNAME / size / rel.with_suffix(".jpg")
    if out.exists() and out.stat().st_mtime >= original.stat().st_mtime:
        return out

    out.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(original) as img:
        img = ImageOps.exif_transpose(img)
        img.thumbnail((max_edge, max_edge))
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        tmp = out.with_suffix(".tmp.jpg")
        img.save(tmp, "JPEG", quality=85, optimize=True)
        tmp.replace(out)
    return out


def needs_conversion(form: str | None) -> bool:
    return (form or "").lower() not in _BROWSER_FORMS


# ---------------------------------------------------------------------
# Age in photo
# ---------------------------------------------------------------------

_YEAR_RE = re.compile(r"\b(\d{3,4})\b")


def photo_age(date_raw: str | None, birth_sort: str | None, death_sort: str | None) -> dict:
    """Estimate a person's age in a photo from its (possibly approximate) date.

    Returns {"age": "~22" | "17–27" | None, "warning": str | None}.
    """
    result: dict = {"age": None, "warning": None}
    if not date_raw:
        return result
    years = [int(y) for y in _YEAR_RE.findall(date_raw)]
    if not years:
        return result
    lo, hi = min(years), max(years)
    birth = int(birth_sort[:4]) if birth_sort and birth_sort[:4].isdigit() else None
    death = int(death_sort[:4]) if death_sort and death_sort[:4].isdigit() else None
    approx = bool(re.match(r"\s*(ABT|EST|CAL|BEF|AFT)\b", date_raw, re.IGNORECASE))

    if birth is not None:
        if hi < birth:
            result["warning"] = f"Photo date is before birth ({birth})"
        else:
            a_lo, a_hi = max(lo - birth, 0), hi - birth
            if a_lo == a_hi and approx:
                result["age"] = f"~{a_lo}"
            elif a_lo == a_hi:
                exact = _exact_age(date_raw, birth_sort)
                if exact is not None:
                    result["age"] = str(exact)
                else:
                    result["age"] = f"{a_lo - 1}–{a_lo}" if a_lo > 0 else "0"
            else:
                result["age"] = f"{a_lo}–{a_hi}"
    if death is not None and lo > death:
        result["warning"] = f"Photo date is after death ({death})"
    return result


def _exact_age(date_raw: str, birth_sort: str | None) -> int | None:
    """Whole-year age when both dates are precise enough to tell whether the
    birthday had passed; otherwise None."""
    photo = parse_gedcom_date(date_raw)
    if not photo or not birth_sort:
        return None
    py, pm, pd = (int(x) for x in photo.split("-"))
    by, bm, bd = (int(x) for x in birth_sort.split("-"))
    if not pm or not bm:
        return None
    if pm != bm:
        return py - by - (pm < bm)
    if pd and bd:
        return py - by - (pd < bd)
    return None
