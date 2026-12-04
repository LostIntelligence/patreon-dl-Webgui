#!/usr/bin/env python3
"""Seed a local patreon-dl content database with clearly fictional demo posts."""

import argparse
import json
import random
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path


DEMO_CAMPAIGN_ID = "demo-fixture-campaign"
TITLE_STARTS = ["A Small Study in", "Notes from", "The Shape of", "Field Guide:", "After Hours:"]
TITLE_ENDINGS = ["Green Light", "Quiet Machines", "Soft Weather", "Paper Moons", "Blue Hour", "Hidden Gardens"]
CAPTIONS = [
    "A fictional sample post generated for checking the hosted content browser.",
    "Demo entry only. This image and its caption are local test data.",
    "A small visual note from the imaginary Fern & Form studio archive.",
    "Synthetic preview content for verifying campaign, post, and media pages.",
]
PALETTES = [
    ("#cbe2d2", "#31614a", "#f3c878"),
    ("#d9e3ed", "#3e5a78", "#efaa7b"),
    ("#f0dfc9", "#7b5541", "#86a898"),
    ("#d7d2e7", "#554d78", "#e4ad9c"),
    ("#e6d9ce", "#67584f", "#a9c5c0"),
]


def build_art(title: str, colors: tuple[str, str, str], seed: int) -> str:
    background, foreground, accent = colors
    rng = random.Random(seed)
    circles = "\n".join(
        f'<circle cx="{rng.randint(80, 820)}" cy="{rng.randint(70, 530)}" '
        f'r="{rng.randint(24, 115)}" fill="{accent}" opacity="{rng.uniform(.22, .58):.2f}" />'
        for _ in range(7)
    )
    safe_title = title.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="0 0 900 600">
  <rect width="900" height="600" fill="{background}" />
  <g>{circles}</g>
  <path d="M0 448 C180 355 281 558 457 434 S710 330 900 432 V600 H0Z" fill="{foreground}" opacity=".88" />
  <path d="M0 500 C208 408 317 581 519 481 S733 405 900 479 V600 H0Z" fill="{accent}" opacity=".9" />
  <text x="52" y="76" fill="{foreground}" font-family="sans-serif" font-size="16" letter-spacing="3">FERN &amp; FORM / DEMO ARCHIVE</text>
  <text x="52" y="540" fill="white" font-family="sans-serif" font-size="30" font-weight="700">{safe_title}</text>
</svg>'''


def repair_demo_post_ids(db: sqlite3.Connection) -> int:
    rows = db.execute(
        "SELECT content_id, details FROM content WHERE content_type = 'post' AND content_id LIKE 'demo-post-%'"
    ).fetchall()
    if not rows:
        return 0

    db.execute("PRAGMA foreign_keys = OFF")
    repaired = 0
    for old_id, details_json in rows:
        post = json.loads(details_json)
        post_number = old_id.split("-")[2]
        new_id = f"demopost{post_number}{uuid.uuid4().hex[:8]}"
        post["id"] = new_id
        post["url"] = f"https://www.patreon.com/posts/{new_id}"
        db.execute("UPDATE content_media SET content_id = ? WHERE content_id = ?", (new_id, old_id))
        db.execute("UPDATE post_comments SET post_id = ? WHERE post_id = ?", (new_id, old_id))
        db.execute("UPDATE post_tier SET post_id = ? WHERE post_id = ?", (new_id, old_id))
        db.execute("UPDATE post_collection SET post_id = ? WHERE post_id = ?", (new_id, old_id))
        db.execute("UPDATE post_tag_post SET post_id = ? WHERE post_id = ?", (new_id, old_id))
        db.execute(
            "UPDATE content SET content_id = ?, details = ? WHERE content_id = ? AND content_type = 'post'",
            (new_id, json.dumps(post), old_id),
        )
        repaired += 1
    db.commit()
    return repaired


def main() -> int:
    project_root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "downloads_dir",
        nargs="?",
        default=str(project_root / "data" / "downloads"),
        help="Downloads directory (default: ./data/downloads)",
    )
    parser.add_argument(
        "--schema-template",
        help="Copy an initialized, empty patreon-dl database from this path when the target DB does not exist",
    )
    args = parser.parse_args()
    downloads_dir = Path(args.downloads_dir).expanduser().resolve()
    db_path = downloads_dir / ".patreon-dl" / "db.sqlite"
    if not db_path.is_file():
        if not args.schema_template:
            print(f"Content database not found: {db_path}. Start the web app once first, or pass --schema-template.", file=sys.stderr)
            return 1
        template_path = Path(args.schema_template).expanduser().resolve()
        if not template_path.is_file():
            print(f"Schema template not found: {template_path}", file=sys.stderr)
            return 1
        template = sqlite3.connect(f"file:{template_path}?mode=ro", uri=True)
        try:
            if template.execute("SELECT COUNT(*) FROM content").fetchone()[0]:
                print("Schema template contains content; refusing to copy it.", file=sys.stderr)
                return 1
            downloads_dir.mkdir(parents=True, exist_ok=True)
            db_path.parent.mkdir(parents=True, exist_ok=True)
            target = sqlite3.connect(db_path)
            try:
                template.backup(target)
            finally:
                target.close()
        finally:
            template.close()

    db = sqlite3.connect(db_path)
    created_files: list[Path] = []
    try:
        if db.execute("SELECT 1 FROM campaign WHERE campaign_id = ?", (DEMO_CAMPAIGN_ID,)).fetchone():
            repaired = repair_demo_post_ids(db)
            if repaired:
                print(f"Repaired {repaired} demo post IDs for detail-page routing.")
            else:
                print("Demo campaign already exists; no changes made.")
            return 0
        content_count = db.execute("SELECT COUNT(*) FROM content").fetchone()[0]
        if content_count:
            print("Database already contains content; refusing to mix demo data into it.", file=sys.stderr)
            return 1

        rng = random.SystemRandom()
        user_id = f"demo-user-{uuid.uuid4().hex[:10]}"
        now = datetime.now(timezone.utc)
        user_image = {
            "type": "image", "id": f"user:{user_id}:image", "filename": "avatar.svg",
            "mimeType": None, "imageType": "single", "imageURL": None, "thumbnailURL": None,
        }
        user_thumbnail = {**user_image, "id": f"user:{user_id}:thumbnail"}
        user = {
            "type": "user", "id": user_id, "firstName": "Mira", "lastName": "Vale",
            "fullName": "Mira Vale", "createdAt": now.isoformat(), "image": user_image,
            "thumbnail": user_thumbnail, "url": "https://www.patreon.com/fernandform",
            "vanity": "fernandform", "raw": {"demo": True},
        }
        blank_image = {
            "type": "image", "id": "demo-empty-image", "filename": None, "mimeType": None,
            "imageType": "default", "createdAt": None, "downloadURL": None,
            "imageURLs": {key: None for key in ("default", "defaultSmall", "original", "thumbnail", "thumbnailLarge", "thumbnailSmall")},
            "thumbnailURL": None,
        }
        campaign_cover = {
            "type": "image", "id": "demo-empty-cover", "filename": None, "mimeType": None,
            "imageType": "campaignCoverPhoto",
            "imageURLs": {key: None for key in ("large", "medium", "small", "xlarge", "xsmall")},
        }
        campaign = {
            "type": "campaign", "id": DEMO_CAMPAIGN_ID, "name": "Fern & Form | Demo Archive",
            "createdAt": (now - timedelta(days=500)).isoformat(),
            "publishedAt": (now - timedelta(days=500)).isoformat(),
            "avatarImage": blank_image, "coverPhoto": campaign_cover,
            "summary": "Fictional creator and sample posts for testing the hosted content browser.",
            "url": "https://www.patreon.com/fernandform", "currency": "USD",
            "rewards": [], "creator": user, "raw": {"demo": True},
        }

        db.execute("BEGIN")
        db.execute(
            "INSERT INTO user (user_id, full_name, vanity, details) VALUES (?, ?, ?, ?)",
            (user_id, user["fullName"], user["vanity"], json.dumps(user)),
        )
        db.execute(
            "INSERT INTO campaign (campaign_id, creator_id, campaign_name, last_download, details) VALUES (?, ?, ?, ?, ?)",
            (DEMO_CAMPAIGN_ID, user_id, campaign["name"], int(now.timestamp() * 1000), json.dumps(campaign)),
        )

        used_titles: set[str] = set()
        inserted = []
        for index in range(8):
            title = f"{rng.choice(TITLE_STARTS)} {rng.choice(TITLE_ENDINGS)}"
            while title in used_titles:
                title = f"{rng.choice(TITLE_STARTS)} {rng.choice(TITLE_ENDINGS)}"
            used_titles.add(title)
            post_id = f"demopost{index + 1}{uuid.uuid4().hex[:8]}"
            published_at = now - timedelta(days=rng.randint(1, 150), hours=rng.randint(0, 23))
            image_id = f"demo-image-{index + 1}-{uuid.uuid4().hex[:8]}"
            relative_image_path = Path("Demo Archive") / "posts" / post_id / "images" / f"sample-{index + 1}.svg"
            absolute_image_path = downloads_dir / relative_image_path
            absolute_image_path.parent.mkdir(parents=True, exist_ok=True)
            absolute_image_path.write_text(build_art(title, rng.choice(PALETTES), index + 29), encoding="utf-8")
            created_files.append(absolute_image_path)
            image = {
                "type": "image", "id": image_id, "index": 0, "filename": f"sample-{index + 1}.svg",
                "mimeType": "image/svg+xml", "imageType": "default", "createdAt": published_at.isoformat(),
                "downloadURL": None,
                "imageURLs": {key: None for key in ("default", "defaultSmall", "original", "thumbnail", "thumbnailLarge", "thumbnailSmall")},
                "thumbnailURL": None,
                "downloaded": {"mimeType": "image/svg+xml", "path": relative_image_path.as_posix()},
            }
            caption = rng.choice(CAPTIONS)
            post = {
                "type": "post", "id": post_id, "postType": "image_file", "isViewable": True,
                "url": f"https://www.patreon.com/posts/demo-{post_id}", "title": title,
                "content": f"<p>{caption}</p>", "contentText": caption, "teaserText": caption,
                "publishedAt": published_at.isoformat(), "editedAt": None, "commentCount": rng.randint(0, 24),
                "coverImage": None, "thumbnail": None, "tiers": [], "collections": [], "tags": [],
                "embed": None, "attachments": [], "linkedAttachments": [], "audio": None,
                "audioPreview": None, "images": [image], "videoPreview": None, "video": None,
                "campaign": campaign, "raw": {"demo": True},
            }
            db.execute(
                "INSERT INTO media (media_id, media_type, mime_type, thumbnail_mime_type, download_path, thumbnail_download_path, thumbnail_width, thumbnail_height) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (image_id, "image", "image/svg+xml", None, relative_image_path.as_posix(), None, None, None),
            )
            db.execute(
                "INSERT INTO content (content_id, content_type, campaign_id, title, content_subtype, is_viewable, published_at, details) VALUES (?, 'post', ?, ?, 'image_file', 1, ?, ?)",
                (post_id, DEMO_CAMPAIGN_ID, title, int(published_at.timestamp() * 1000), json.dumps(post)),
            )
            db.execute(
                "INSERT INTO content_media (media_id, content_id, content_type, media_index, campaign_id, is_preview) VALUES (?, ?, 'post', 0, ?, 0)",
                (image_id, post_id, DEMO_CAMPAIGN_ID),
            )
            inserted.append(title)

        db.commit()
        print(f"Seeded one fictional campaign and {len(inserted)} demo posts in {downloads_dir}")
        print("Campaign: Fern & Form | Demo Archive")
        print("Sample posts: " + "; ".join(inserted[:3]))
        print("Restart the content server if it was already running.")
        return 0
    except Exception:
        db.rollback()
        for created_file in created_files:
            created_file.unlink(missing_ok=True)
            parent = created_file.parent
            while parent != downloads_dir and parent.is_relative_to(downloads_dir):
                try:
                    parent.rmdir()
                except OSError:
                    break
                parent = parent.parent
        raise
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())