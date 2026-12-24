# -*- coding: utf-8 -*-
"""把旧混放缓存和 iCloud media-cache 迁到主目录新布局。

目标：
  <appData>/thumbs/         宫格 WebP
  <appData>/previewCache/   HEIC JPEG、播放代理、iCloud 云预览

会改写 album/media.db 里的 thumb_path / preview_path / playback_path。
默认只预览，加 --apply 才写入。应用正在运行时拒绝写入。

用法（先退出云相册备份助手）：
  python apps/album/scripts/migrateCacheLayout.py
  python apps/album/scripts/migrateCacheLayout.py --apply
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

APP_ID = "com.cz6.icloudsync"
PATH_COLUMNS = ("thumb_path", "preview_path", "playback_path")


def roaming_root() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise SystemExit("找不到 APPDATA，无法定位应用数据目录")
    return Path(appdata)


def app_is_running() -> list[str]:
    command = (
        "Get-Process | Where-Object { $_.Path } | "
        "ForEach-Object { $_.Path }"
    )
    try:
        output = subprocess.check_output(
            ["powershell", "-NoProfile", "-Command", command],
            text=True,
            encoding="utf-8",
            errors="replace",
        )
    except (OSError, subprocess.CalledProcessError):
        return []
    hits = []
    for line in output.splitlines():
        path = line.strip()
        if not path:
            continue
        lower = path.lower()
        name = Path(path).name.lower()
        if name in {"云相册备份助手.exe", "本地相册.exe"}:
            hits.append(path)
        elif name == "app.exe" and ("\\apps\\album\\" in lower or "icloudsync" in lower):
            hits.append(path)
    return hits


def is_thumb_name(name: str) -> bool:
    lower = name.lower()
    return lower.endswith(".webp") or lower.endswith(".webp.partial")


def is_album_preview_name(name: str) -> bool:
    lower = name.lower()
    return (
        lower.endswith("_full.jpg")
        or lower.endswith("_full.jpg.partial")
        or lower.endswith("_play.mp4")
        or lower.endswith("_play.mp4.partial")
    )


def path_key(value: str) -> str:
    return value.replace("/", "\\")


def rewrite_prefix(value: str, old_dir: Path, new_dir: Path) -> str | None:
    old_norm = path_key(str(old_dir))
    new_norm = path_key(str(new_dir))
    normalized = path_key(value)
    if len(normalized) < len(old_norm):
        return None
    if normalized[: len(old_norm)].lower() != old_norm.lower():
        return None
    rest = normalized[len(old_norm) :]
    if rest and not rest.startswith("\\"):
        return None
    return new_norm + rest


def collect_legacy_dirs(app_data: Path) -> list[Path]:
    dirs: list[Path] = []
    album_thumbs = app_data / "album" / "thumbs"
    if album_thumbs.is_dir():
        dirs.append(album_thumbs)
        dirs.extend(sorted(p for p in album_thumbs.iterdir() if p.is_dir()))
    thumbs = app_data / "thumbs"
    if thumbs.is_dir():
        dirs.extend(sorted(p for p in thumbs.iterdir() if p.is_dir() and p.name.lower().startswith("v")))
    media_cache = app_data / "icloud-sync" / "media-cache"
    if media_cache.is_dir():
        dirs.append(media_cache)
    return dirs


def plan_moves(app_data: Path) -> list[tuple[Path, Path]]:
    thumbs = app_data / "thumbs"
    preview = app_data / "previewCache"
    planned: list[tuple[Path, Path]] = []
    seen: set[Path] = set()
    for src_dir in collect_legacy_dirs(app_data):
        if not src_dir.is_dir():
            continue
        for entry in src_dir.iterdir():
            if not entry.is_file() or entry in seen:
                continue
            seen.add(entry)
            name = entry.name
            if src_dir.name == "media-cache" or src_dir.parent.name == "media-cache":
                dest = preview / name
            elif is_thumb_name(name):
                dest = thumbs / name
            elif is_album_preview_name(name):
                dest = preview / name
            else:
                continue
            if dest.resolve() == entry.resolve():
                continue
            planned.append((entry, dest))
    return planned


def move_file(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        src.unlink()
        return
    try:
        src.rename(dest)
    except OSError:
        shutil.copy2(src, dest)
        src.unlink()


def rewrite_db(db_path: Path, app_data: Path, apply: bool) -> int:
    if not db_path.is_file():
        print("  跳过：没有 media.db")
        return 0
    thumbs = app_data / "thumbs"
    preview = app_data / "previewCache"
    # 先匹配更深的旧目录（如 album/thumbs/v5），避免被父目录 album/thumbs 截成 thumbs/v5
    old_dirs = sorted(collect_legacy_dirs(app_data), key=lambda p: len(p.parts), reverse=True)
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(
            "SELECT path, thumb_path, preview_path, playback_path FROM media"
        ).fetchall()
        changed = 0
        for media_path, thumb, preview_path, playback in rows:
            updates: dict[str, str] = {}
            mapping = {
                "thumb_path": (thumb, thumbs),
                "preview_path": (preview_path, preview),
                "playback_path": (playback, preview),
            }
            for column, (old, dest_dir) in mapping.items():
                if not old or not str(old).strip():
                    continue
                current = str(old).strip()
                next_path = None
                for old_dir in old_dirs:
                    rewritten = rewrite_prefix(current, old_dir, dest_dir)
                    if rewritten:
                        next_path = rewritten
                        break
                if next_path and next_path != current:
                    updates[column] = next_path
            if not updates:
                continue
            changed += 1
            if apply:
                assignments = ", ".join(f"{col} = ?" for col in updates)
                conn.execute(
                    f"UPDATE media SET {assignments} WHERE path = ?",
                    [*updates.values(), media_path],
                )
        if apply:
            conn.commit()
        print(f"  将改写 {changed} 条缓存路径" if not apply else f"  已改写 {changed} 条缓存路径")
        return changed
    finally:
        conn.close()


def remove_empty_dirs(paths: list[Path]) -> None:
    for path in sorted(paths, key=lambda p: len(p.parts), reverse=True):
        if path.is_dir() and not any(path.iterdir()):
            path.rmdir()


def main() -> int:
    parser = argparse.ArgumentParser(description="迁移相册缩略图与预览缓存到主目录新布局")
    parser.add_argument("--apply", action="store_true", help="实际写入。不加时只预览")
    parser.add_argument("--roaming", help="覆盖 Roaming 目录，仅用于测试")
    args = parser.parse_args()

    roaming = Path(args.roaming) if args.roaming else roaming_root()
    app_data = roaming / APP_ID
    print(f"主目录：{app_data}")
    print("模式：" + ("写入" if args.apply else "预览，不会写入"))

    if not app_data.is_dir():
        print("主目录不存在，无需迁移")
        return 0

    running = app_is_running()
    if running:
        print("检测到应用正在运行，请先退出后再迁移：")
        for path in running:
            print(f"  {path}")
        if args.apply:
            return 2
        print("预览继续。写入时会因此停止。")

    moves = plan_moves(app_data)
    print(f"将移动 {len(moves)} 个文件")
    for src, dest in moves[:20]:
        print(f"  {src} -> {dest}")
    if len(moves) > 20:
        print(f"  ... 还有 {len(moves) - 20} 个")

    if args.apply:
        (app_data / "thumbs").mkdir(parents=True, exist_ok=True)
        (app_data / "previewCache").mkdir(parents=True, exist_ok=True)
        for src, dest in moves:
            move_file(src, dest)
        print("文件迁移完成")

    print("media.db：")
    rewrite_db(app_data / "album" / "media.db", app_data, args.apply)

    if args.apply:
        remove_empty_dirs(collect_legacy_dirs(app_data))

    if not args.apply:
        print("确认无误后加 --apply 执行。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
