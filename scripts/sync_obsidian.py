#!/usr/bin/env python3
"""
M2 Obsidian Allowlist-Only Sync (`scripts/sync_obsidian.py`).
- Reads `data/catalogue.json` and checks mirror status of allowlisted published
  works under `/Users/kimwonho/ObsidianVault/30_문우방/작품/` ONLY.
- Strictly enforces §1.1 exclusion boundaries (never opens `투고`, `합평록`,
  `파편함`, `인물`, `인물기억`, `동인지`, `40_iCloud_Notes`, `90_AI_Chats`,
  `MEMORY.md`, or thesis/critique drafts).
- Updates `data/obsidian-sync-manifest.json` with sync timestamp, allowlisted
  work SHA-256 hashes, and vault mirror status.
- Optional `--write-vault` flag exports a read-only summary note to
  `/Users/kimwonho/ObsidianVault/10_Projects/kimwonho-poet-catalogue-sync.md`
  (dry-run by default so CI/tests never mutate the Obsidian vault).
"""

import argparse
import datetime
import hashlib
import json
import unicodedata
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CATALOGUE_PATH = REPO_ROOT / "data" / "catalogue.json"
MANIFEST_PATH = REPO_ROOT / "data" / "obsidian-sync-manifest.json"

VAULT_ROOT = Path("/Users/kimwonho/ObsidianVault")
VAULT_WORKS_DIR = VAULT_ROOT / "30_문우방" / "작품"
VAULT_SYNC_NOTE = VAULT_ROOT / "10_Projects" / "kimwonho-poet-catalogue-sync.md"

EXCLUDED_DIRS = {
    "투고",
    "합평록",
    "파편함",
    "인물",
    "인물기억",
    "동인지",
    "40_iCloud_Notes",
    "90_AI_Chats",
}
EXCLUDED_FILE_TOKENS = ("MEMORY.md", "_시평.md", "석사논문", "발제_김원호", "김원호_0220")


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def is_safe_vault_path(p: Path) -> bool:
    parts = {unicodedata.normalize("NFC", part) for part in p.parts}
    if parts & EXCLUDED_DIRS:
        return False
    name = unicodedata.normalize("NFC", p.name)
    if any(tok in name for tok in EXCLUDED_FILE_TOKENS):
        return False
    return True


def index_allowlisted_vault_mirrors(allowlisted_titles: set[str]) -> dict[str, dict]:
    """Scan ONLY `30_문우방/작품/*.md` filenames matching allowlisted published titles."""
    mirrors: dict[str, dict] = {}
    if not VAULT_WORKS_DIR.exists():
        return mirrors
    for p in sorted(VAULT_WORKS_DIR.iterdir()):
        if not p.is_file() or p.suffix.lower() != ".md":
            continue
        if not is_safe_vault_path(p):
            continue
        stem = unicodedata.normalize("NFC", p.stem)
        # Match ONLY exact allowlisted published title or 살림글5회차 (verified mirror)
        matched_title = None
        for t in allowlisted_titles:
            if stem == t:
                matched_title = t
                break
        if stem == "살림글5회차":
            matched_title = "www.youtube.com/@awouldbepoetsvlog2240"
        if matched_title:
            content = p.read_text(encoding="utf-8", errors="ignore")
            mirrors[matched_title] = {
                "vaultRelativePath": str(p.relative_to(VAULT_ROOT)),
                "sha256": sha256_text(content),
                "bytes": p.stat().st_size,
            }
    return mirrors


def render_summary_note(cat: dict, manifest: dict) -> str:
    works = [e for e in cat["entries"] if e["tocGroup"] != "record"]
    records = [e for e in cat["entries"] if e["tocGroup"] == "record"]
    lines = [
        "---",
        'title: "김원호 문학 도록 동기화 요약"',
        f'updated: "{manifest["syncedAt"]}"',
        f'schemaVersion: "{cat["schemaVersion"]}"',
        'tags: ["catalogue", "portfolio", "sync"]',
        "---",
        "",
        "# 김원호 문학 도록 (`kimwonho-poet.github.io`) 동기화 현황",
        "",
        f"- **동기화 시각:** `{manifest['syncedAt']}`",
        f"- **연보 항목:** {len(cat['chronology'])}건",
        f"- **수록 창작작(시·산문·희곡):** {len(works)}편",
        f"- **수록 기록(심사평·소감·인터뷰):** {len(records)}건",
        f"- **아카이브 도판:** {len(cat['plates'])}점",
        f"- **볼트 허용 목록 미러 확인:** {manifest['vaultMirrorCount']}건",
        "",
        "> 본 노트는 공개 허용 목록(`data/catalogue.json`) 기준으로 자동 생성된 읽기 전용 요약이며, 미발표 투고작·합평록·석사논문 초고는 일절 참조하지 않습니다.",
        "",
        "## 수록 작품 목록",
        "",
    ]
    for w in works:
        lines.append(f"- **{w['title']}** ({w['kind']}, {w['venue']} {w['year']}) — `{w['id']}`")
    lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Allowlist-only Obsidian sync for kimwonho-poet catalogue")
    parser.add_argument("--write-vault", action="store_true", help="Write summary note into ObsidianVault/10_Projects/")
    args = parser.parse_args()

    cat = json.loads(CATALOGUE_PATH.read_text(encoding="utf-8"))
    works = [e for e in cat["entries"] if e["tocGroup"] != "record"]
    allowlisted_titles = {unicodedata.normalize("NFC", w["title"]) for w in works}

    mirrors = index_allowlisted_vault_mirrors(allowlisted_titles)
    synced_at = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()

    work_entries_manifest = []
    for w in works:
        title_nfc = unicodedata.normalize("NFC", w["title"])
        work_entries_manifest.append(
            {
                "id": w["id"],
                "title": w["title"],
                "kind": w["kind"],
                "venue": w["venue"],
                "chronologyId": w["chronologyId"],
                "bodySha256": sha256_text(w["body"]),
                "vaultMirror": mirrors.get(title_nfc),
            }
        )

    manifest = {
        "schemaVersion": "2.0.0",
        "syncedAt": synced_at,
        "catalogueSha256": sha256_text(CATALOGUE_PATH.read_text(encoding="utf-8")),
        "vaultAvailable": VAULT_ROOT.exists(),
        "dryRun": not args.write_vault,
        "allowlistedWorkCount": len(work_entries_manifest),
        "vaultMirrorCount": sum(1 for item in work_entries_manifest if item["vaultMirror"] is not None),
        "excludedBoundariesEnforced": sorted(EXCLUDED_DIRS),
        "works": work_entries_manifest,
    }

    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if args.write_vault and VAULT_ROOT.exists():
        VAULT_SYNC_NOTE.parent.mkdir(parents=True, exist_ok=True)
        VAULT_SYNC_NOTE.write_text(render_summary_note(cat, manifest), encoding="utf-8")
        print(f"Wrote vault summary note: {VAULT_SYNC_NOTE}")

    print(
        f"Updated {MANIFEST_PATH.relative_to(REPO_ROOT)}: "
        f"{manifest['allowlistedWorkCount']} allowlisted works, "
        f"{manifest['vaultMirrorCount']} vault mirrors (dryRun={manifest['dryRun']})."
    )


if __name__ == "__main__":
    main()
