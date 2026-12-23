# -*- coding: utf-8 -*-
"""把旧包名 com.ll.admin 的应用数据迁移到 com.cz6.icloudsync。

只复制，不删除旧目录。默认只预览，加 --apply 才写入。
新目录里已经有对应数据时跳过，避免覆盖。
应用正在运行时拒绝写入。

用法（先退出云相册备份助手）：
  python apps/album/scripts/migrate_legacy_appdata.py
  python apps/album/scripts/migrate_legacy_appdata.py --apply
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

OLD_ID = "com.ll.admin"
NEW_ID = "com.cz6.icloudsync"
PATH_COLUMNS = ("thumb_path", "preview_path", "playback_path", "video_path")
SKIP_ALBUM_NAMES = {"media.db", "media.db-wal", "media.db-shm"}
SKIP_ICLOUD_NAMES = {"state.db", "state.db-wal", "state.db-shm"}


def roaming_root() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise SystemExit("找不到 APPDATA，无法定位应用数据目录")
    return Path(appdata)


def album_has_data(album_dir: Path) -> bool:
    return (album_dir / "media.db").is_file() or (album_dir / "settings.json").is_file()


def icloud_has_data(icloud_dir: Path) -> bool:
    if not icloud_dir.is_dir():
        return False
    markers = ("state.db", "settings.json", "accountBook.json")
    if any((icloud_dir / name).is_file() for name in markers):
        return True
    session = icloud_dir / "session"
    return session.is_dir() and any(session.iterdir())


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


def copy_sqlite(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    source = sqlite3.connect(f"file:{src.as_posix()}?mode=ro", uri=True)
    try:
        target = sqlite3.connect(dst)
        try:
            source.backup(target)
            target.commit()
        finally:
            target.close()
    finally:
        source.close()


def copy_tree_except(src: Path, dst: Path, skip_names: set[str]) -> int:
    copied = 0
    dst.mkdir(parents=True, exist_ok=True)
    for item in src.iterdir():
        if item.name in skip_names:
            continue
        target = dst / item.name
        if item.is_dir():
            shutil.copytree(item, target, dirs_exist_ok=True)
            copied += sum(1 for p in target.rglob("*") if p.is_file())
        elif item.is_file():
            shutil.copy2(item, target)
            copied += 1
    return copied


def rewrite_cached_path(value: str, new_root: Path) -> str | None:
    """把路径里的 \\com.ll.admin\\ 换成新应用数据目录，保留后面的相对部分。"""
    marker = "\\" + OLD_ID + "\\"
    lower = value.lower()
    index = lower.find(marker.lower())
    if index < 0:
        return None
    suffix = value[index + len(marker) :]
    return str(new_root / suffix) if suffix else str(new_root)


def rewrite_album_paths(db_path: Path, new_root: Path) -> int:
    changed = 0
    conn = sqlite3.connect(db_path)
    try:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(media)")}
        for column in PATH_COLUMNS:
            if column not in columns:
                continue
            rows = conn.execute(
                f"SELECT rowid, [{column}] FROM media WHERE [{column}] IS NOT NULL AND trim([{column}]) != ''"
            ).fetchall()
            for rowid, value in rows:
                if not isinstance(value, str):
                    continue
                updated = rewrite_cached_path(value, new_root)
                if updated is None or updated == value:
                    continue
                conn.execute(
                    f"UPDATE media SET [{column}] = ? WHERE rowid = ?",
                    (updated, rowid),
                )
                changed += 1
        conn.commit()
    finally:
        conn.close()
    return changed


def count_files(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        return 1
    return sum(1 for p in path.rglob("*") if p.is_file())


def migrate_album(old_base: Path, new_base: Path, apply: bool) -> None:
    old_album = old_base / "album"
    new_album = new_base / "album"
    print(f"相册：{old_album}")
    if not old_album.is_dir():
        print("  跳过：旧相册目录不存在")
        return
    if album_has_data(new_album):
        print(f"  跳过：新目录已有相册数据 {new_album}")
        return
    print(f"  将复制到 {new_album}，文件约 {count_files(old_album)} 个")
    print("  将把 media.db 中指向旧应用数据目录的缓存路径改到新目录")
    if not apply:
        return
    staging = new_base / "album.migrating"
    if staging.exists():
        shutil.rmtree(staging)
    copy_tree_except(old_album, staging, SKIP_ALBUM_NAMES)
    old_db = old_album / "media.db"
    if old_db.is_file():
        copy_sqlite(old_db, staging / "media.db")
        changed = rewrite_album_paths(staging / "media.db", new_base)
        print(f"  已改写缓存路径 {changed} 处")
    if new_album.exists():
        new_album.rmdir()
    staging.rename(new_album)
    print("  相册迁移完成")


def migrate_icloud(old_base: Path, new_base: Path, apply: bool) -> None:
    old_icloud = old_base / "icloud-sync"
    new_icloud = new_base / "icloud-sync"
    print(f"iCloud 同步：{old_icloud}")
    if not old_icloud.is_dir():
        print("  跳过：旧 iCloud 同步目录不存在")
        return
    if icloud_has_data(new_icloud):
        print(f"  跳过：新目录已有 iCloud 同步数据 {new_icloud}")
        return
    print(f"  将复制到 {new_icloud}，文件约 {count_files(old_icloud)} 个")
    if not apply:
        return
    staging = new_base / "icloud-sync.migrating"
    if staging.exists():
        shutil.rmtree(staging)
    copy_tree_except(old_icloud, staging, SKIP_ICLOUD_NAMES)
    old_db = old_icloud / "state.db"
    if old_db.is_file():
        copy_sqlite(old_db, staging / "state.db")
    if new_icloud.exists():
        # 仅当目录为空时移除，已有数据的情况上面已经跳过
        if any(new_icloud.iterdir()):
            shutil.rmtree(staging)
            print("  跳过：新 iCloud 目录在复制期间出现了数据")
            return
        new_icloud.rmdir()
    staging.rename(new_icloud)
    print("  iCloud 同步迁移完成")


def migrate_app_settings(old_base: Path, new_base: Path, apply: bool) -> None:
    old_settings = old_base / "app-settings.json"
    new_settings = new_base / "app-settings.json"
    print(f"应用设置：{old_settings}")
    if not old_settings.is_file():
        print("  跳过：旧应用设置不存在")
        return
    if new_settings.is_file():
        print(f"  跳过：新目录已有应用设置 {new_settings}")
        return
    print(f"  将复制到 {new_settings}")
    if apply:
        new_base.mkdir(parents=True, exist_ok=True)
        shutil.copy2(old_settings, new_settings)
        print("  应用设置迁移完成")


def main() -> int:
    parser = argparse.ArgumentParser(description="迁移 com.ll.admin 应用数据到 com.cz6.icloudsync")
    parser.add_argument("--apply", action="store_true", help="实际写入。不加时只预览")
    parser.add_argument("--roaming", help="覆盖 Roaming 目录，仅用于测试")
    args = parser.parse_args()

    roaming = Path(args.roaming) if args.roaming else roaming_root()
    old_base = roaming / OLD_ID
    new_base = roaming / NEW_ID
    print(f"旧目录：{old_base}")
    print(f"新目录：{new_base}")
    print("模式：" + ("写入" if args.apply else "预览，不会写入"))

    if not old_base.is_dir():
        print("旧目录不存在，无需迁移")
        return 0

    running = app_is_running()
    if running:
        print("检测到应用正在运行，请先退出后再迁移：")
        for path in running:
            print(f"  {path}")
        if args.apply:
            return 2
        print("预览继续。写入时会因此停止。")

    new_base.mkdir(parents=True, exist_ok=True) if args.apply else None
    migrate_album(old_base, new_base, args.apply)
    migrate_icloud(old_base, new_base, args.apply)
    migrate_app_settings(old_base, new_base, args.apply)
    print("不会迁移 QQ 空间数据和网页缓存，也不会删除旧目录。")
    if not args.apply:
        print("确认无误后加 --apply 执行。")
    return 0


if __name__ == "__main__":
    sys.exit(main())