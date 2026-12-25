# -*- coding: utf-8 -*-
"""给已有 album/media.db 增加 origin_filename 列。

新库由程序建表时自带该列。已有库打开时不改表，需手工执行本脚本。
只加列，不回填旧行；之后新下载会写入云侧原始文件名。
默认只预览，加 --apply 才写入。应用正在运行时拒绝写入。

用法（先退出云相册备份助手）：
  python apps/album/scripts/migrateOriginFilename.py
  python apps/album/scripts/migrateOriginFilename.py --apply
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

APP_ID = "com.cz6.icloudsync"
COLUMN = "origin_filename"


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


def media_columns(db_path: Path) -> list[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        return [row[1] for row in conn.execute("PRAGMA table_info(media)")]
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="给 media.db 增加 origin_filename 列")
    parser.add_argument("--apply", action="store_true", help="实际写入。不加时只预览")
    parser.add_argument("--roaming", help="覆盖 Roaming 目录，仅用于测试")
    args = parser.parse_args()

    roaming = Path(args.roaming) if args.roaming else roaming_root()
    db_path = roaming / APP_ID / "album" / "media.db"
    print(f"数据库：{db_path}")
    print("模式：" + ("写入" if args.apply else "预览，不会写入"))

    if not db_path.is_file():
        print("media.db 不存在，无需迁移")
        return 0

    running = app_is_running()
    if running:
        print("检测到应用正在运行，请先退出后再迁移：")
        for path in running:
            print(f"  {path}")
        if args.apply:
            return 2
        print("预览继续。写入时会因此停止。")

    columns = media_columns(db_path)
    if COLUMN in columns:
        print(f"已有列 {COLUMN}，无需迁移")
        return 0

    print(f"将执行：ALTER TABLE media ADD COLUMN {COLUMN} TEXT")
    print("不回填旧行")
    if not args.apply:
        print("确认无误后加 --apply 执行。")
        return 0

    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(f"ALTER TABLE media ADD COLUMN {COLUMN} TEXT")
        conn.commit()
    finally:
        conn.close()
    print(f"已增加列 {COLUMN}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
