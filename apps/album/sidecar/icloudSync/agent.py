#!/usr/bin/env python3
"""
iCloud Sync sidecar agent skeleton (line-JSON over stdin/stdout).

职责：
- 读取宿主逐行 JSON 命令并输出逐行 JSON 事件。
- 提供 ICLOUD_SYNC_MOCK=1 的离线路径，确保无网络环境可验证协议。
- 将 pyicloud_ipd（icloudpd）异常映射到稳定机读错误码。

适用场景：
- Task 1 协议联调与离线测试。
- 后续 Task 5/6 在此骨架上接入真实 catalog/download。
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Sequence

from protocol import (
    CODE_ACCOUNT_LOCKED,
    CODE_AUTH_FAILED,
    CODE_CATALOG_SORT_MISSING,
    CODE_DELETE_FAILED,
    CODE_DOMAIN_MISMATCH,
    CODE_DOWNLOAD_FAILED,
    CODE_ICLOUD_SETUP_INCOMPLETE,
    CODE_INVALID_REQUEST,
    CODE_LIVE_BIND_MISSING,
    CODE_NEED_2FA,
    CODE_NETWORK_ERROR,
    CODE_PREVIEW_SIZE_MISSING,
    CODE_PREVIEW_TOO_LARGE,
    CODE_RATE_LIMITED,
    CODE_SESSION_EXPIRED,
    CatalogSortMissingError,
    LiveBindMissingError,
    done_event,
    error_event,
    need_2fa_event,
    version_event,
)

import authDiagnostic as auth_diag
import icloudAuth as ipd_auth
import ipdPhotos as ipd_photos

CATALOG_VIEWS = {"library", "recents"}

# 宿主把 stderr 每一行转入主日志；此处只打命令名与结果，不写密码/验证码
_LOG = logging.getLogger("icloud.agent")

MOCK_SHARED_CATALOG_ITEMS: list[dict[str, Any]] = [
    {
        "asset_id": "S1",
        "filename": "IMG_SHARED.HEIC",
        "media_kind": "photo",
        "live_pair_id": None,
        "capture_at": "2024-04-01T10:00:00Z",
        "added_at": "2024-04-02T10:00:00Z",
        "parts": ["still"],
        "catalog_scope": "shared",
        "library_type": "shared",
        "library_zone": "SharedLibrary-MOCK",
        "zone_owner_record_name": "_mockZoneOwner",
        "contributors": ["__defaultOwner__"],
        "contributed_by": "__defaultOwner__",
        "catalog_sources": [
            {
                "catalog_scope": "shared",
                "library_type": "shared",
                "library_zone": "SharedLibrary-MOCK",
            }
        ],
        "seen_in_primary_sync": False,
    }
]

MOCK_HIDDEN_CATALOG_ITEMS: list[dict[str, Any]] = [
    {
        "asset_id": "H1",
        "filename": "IMG_HIDDEN.HEIC",
        "media_kind": "photo",
        "live_pair_id": None,
        "capture_at": "2024-03-01T10:00:00Z",
        "added_at": "2024-03-02T10:00:00Z",
        "parts": ["still"],
        "catalog_scope": "hidden",
        "library_type": "private",
        "library_zone": "PrimarySync",
    }
]

MOCK_CATALOG_ITEMS: list[dict[str, Any]] = [
    {
        "asset_id": "A1",
        "filename": "IMG_1.HEIC",
        "media_kind": "live",
        "live_pair_id": "L1",
        "capture_at": "2024-01-01T12:00:00Z",
        "added_at": "2024-01-02T12:00:00Z",
        "catalog_scope": "library",
        "library_type": "private",
        "library_zone": "PrimarySync",
        "parts": ["still", "mov"],
        "cpl_asset_record_name": "CPL-A1",
        "cpl_asset_change_tag": "tag-a1",
    },
    {
        "asset_id": "A2",
        "filename": "IMG_2.JPG",
        "media_kind": "photo",
        "live_pair_id": None,
        "capture_at": "2024-01-03T12:00:00Z",
        "added_at": "2024-01-04T12:00:00Z",
        "catalog_scope": "library",
        "library_type": "private",
        "library_zone": "PrimarySync",
        "parts": ["still"],
        "cpl_asset_record_name": "CPL-A2",
        "cpl_asset_change_tag": "tag-a2",
    },
]


@dataclass
class AuthState:
    """缓存当前 sidecar 进程内的认证状态与待提交 2FA 会话。"""

    api: Any | None = None
    apple_id: str = ""
    session_dir: str = ""
    waiting_2fa: bool = False
    # 是否已对当前 challenge 触发过 request_2fa；避免重复推送导致设备弹窗风暴
    mfa_delivery_kicked_off: bool = False
    # auth 阶段记录的投递方式；bridge 超时后 pyicloud 可能丢 delivery_method
    delivery_method: str = ""
    last_kickoff_path: str = ""
    last_validate_path: str = ""
    # SMS 路径：pyicloud_ipd validate_2fa_code_sms 所需 device id
    sms_device_id: int | None = None
    # 当前会话使用的 iCloud 根域（com / cn）
    icloud_domain: str = ""
    # download 前 records/lookup 写入的 asset_id → PhotoAsset（仅进程内缓存）
    photo_cache: dict[str, Any] | None = None
    # 每个 asset_id 最近一次 lookup 时刻（monotonic）；10min 内复用，410 后 invalidate
    photo_url_fetched_at: dict[str, float] = field(default_factory=dict)


_AUTH_STATE = AuthState()

# 2FA 收尾：单次 trust_session（社区 icloudpd 标准）；establish 阶段不再循环打 Apple API
_WEBAUTH_SETTLE_SEC = 1.0
# 同 asset 在窗口内不重复 records/lookup，降 Apple API 压力；410 会强制刷新
PHOTO_URL_CACHE_TTL_SEC = 600
_PHOTO_URL_REFRESH_LOCK = threading.Lock()
# preview_probe 体积门禁：防止误拉超大衍生或 CDN 异常响应撑爆磁盘
PREVIEW_PROBE_MAX_BYTES = {
    "thumb": 2 * 1024 * 1024,
    "medium": 8 * 1024 * 1024,
    # 灯箱按需原图/原片；视频原片常大于展示体积，由宿主转码后再给 WebView
    "original": 512 * 1024 * 1024,
}


def _configure_stdio_utf8() -> None:
    """
    Windows 下 PyInstaller 子进程 stdout 默认可能是 GBK，catalog 含 emoji/中文文件名时会
    UnicodeEncodeError 直接杀进程（宿主侧表现为 stdout reader disconnected）。
    """
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if hasattr(sys.stderr, "reconfigure"):
        try:
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if hasattr(sys.stdin, "reconfigure"):
        try:
            sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _write_event(event: dict[str, Any]) -> None:
    """
    输出单行 JSON 事件并立即 flush。

    @note line-JSON flush 是宿主端实时读取与状态机推进的前提。
    @note 优先写 UTF-8 bytes，避免 Windows 管道默认 GBK 编码崩溃。
    """
    payload = json.dumps(event, ensure_ascii=False) + "\n"
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is not None:
        buffer.write(payload.encode("utf-8"))
        buffer.flush()
        return
    sys.stdout.write(payload)
    sys.stdout.flush()


def _read_cmd(line: str) -> dict[str, Any]:
    """解析输入命令 JSON。"""
    payload = json.loads(line)
    if not isinstance(payload, dict):
        raise ValueError("command payload must be a JSON object")
    return payload


def _is_mock_mode() -> bool:
    """判断是否启用离线 mock 模式。"""
    return os.environ.get("ICLOUD_SYNC_MOCK", "").strip() == "1"


def _load_pycloud_service() -> Any:
    """延迟导入 pyicloud_ipd.PyiCloudService（icloudpd 同源库）。"""
    return ipd_auth.load_service_class()


_PYICLOUD_2FA_EXCEPTIONS: tuple[type[BaseException], ...] | None = None


def _get_pycloud_2fa_exception_classes() -> tuple[type[BaseException], ...]:
    """延迟加载 pyicloud_ipd 2FA/2SA 相关异常类型。"""
    global _PYICLOUD_2FA_EXCEPTIONS
    if _PYICLOUD_2FA_EXCEPTIONS is not None:
        return _PYICLOUD_2FA_EXCEPTIONS
    _PYICLOUD_2FA_EXCEPTIONS = ipd_auth.load_2fa_exception_classes()
    return _PYICLOUD_2FA_EXCEPTIONS


def _is_2fa_required_exception(exc: BaseException) -> bool:
    """
    判断异常是否表示需要 2FA/2SA 验证。

    @note pyicloud 有时抛 PyiCloud2SARequiredException 而非设置 requires_2fa 标志。
    """
    for exc_cls in _get_pycloud_2fa_exception_classes():
        if isinstance(exc, exc_cls):
            return True

    exc_type = type(exc).__name__
    if exc_type in ("PyiCloud2SARequiredException",):
        return True
    if "2SARequired" in exc_type or "2FARequired" in exc_type:
        return True
    return False


def _code_to_str(raw_code: Any) -> str:
    """统一将异常 code 规整为字符串。"""
    if raw_code is None:
        return ""
    return str(raw_code)


def _looks_like_network_error(exc: BaseException) -> bool:
    """连接失败 / 超时 / DNS / 代理等，与密码错误区分。"""
    exc_type = type(exc).__name__
    if exc_type in (
        "ConnectionError",
        "ConnectTimeout",
        "ReadTimeout",
        "Timeout",
        "TimeoutError",
        "ProxyError",
        "SSLError",
        "URLError",
        "NewConnectionError",
        "MaxRetryError",
        "ConnectTimeoutError",
        "ReadTimeoutError",
    ):
        return True
    msg = str(exc).lower()
    return any(
        phrase in msg
        for phrase in (
            "timed out",
            "timeout",
            "unreachable",
            "name or service not known",
            "temporary failure in name resolution",
            "failed to establish a new connection",
            "nodename nor servname",
            "getaddrinfo",
            "network is unreachable",
            "connection refused",
            "connection reset",
            "cannot connect",
            "max retries exceeded",
            "failed to resolve",
            "no route to host",
            "proxyerror",
            "ssl:",
            "handshake failure",
        )
    )


def _user_message(exc: BaseException, code: str) -> str:
    """用户可见错误文案；原始异常链只进日志 / diagnostic。"""
    return ipd_auth.user_facing_message(exc, code)


def _map_exception(exc: BaseException) -> str:
    """
    将异常映射到稳定机读错误码。

    @note session_expired 仅用于「会话/令牌已死」的明确信号；未知 API 错默认 auth_failed，
          避免把验码/限流误清盘或整 job paused_session。
    """
    exc_type = type(exc).__name__
    msg = str(exc)
    code = _code_to_str(getattr(exc, "code", None))
    lowered_msg = msg.lower()

    if _is_2fa_required_exception(exc):
        return CODE_NEED_2FA
    if _is_mfa_rate_limited(exc):
        return CODE_RATE_LIMITED
    # 区域不匹配：须能解析出 Apple 要求的域，避免把纯网络失败当成选错区
    if isinstance(exc, ipd_auth.IcloudDomainMismatchError):
        return CODE_DOMAIN_MISMATCH
    if ipd_auth.is_domain_mismatch_exception(exc) and ipd_auth.parse_required_domain(exc):
        return CODE_DOMAIN_MISMATCH
    if _looks_like_icloud_setup_incomplete(msg, code):
        return CODE_ICLOUD_SETUP_INCOMPLETE
    if _looks_like_network_error(exc):
        return CODE_NETWORK_ERROR
    # PyiCloudConnectionException 无明确区域信息时，按网络不可达处理（大陆节点）
    if exc_type == "PyiCloudConnectionException" or ipd_auth.is_domain_mismatch_exception(exc):
        return CODE_NETWORK_ERROR
    mapped = ipd_auth.map_api_exception(exc, is_2fa_required=_is_2fa_required_exception)
    if mapped:
        return mapped
    if exc_type in ("PyiCloudFailedLoginException",):
        return CODE_AUTH_FAILED
    if _is_stale_download_url_error(exc):
        return CODE_DOWNLOAD_FAILED
    if exc_type in ("PyiCloudAPIResponseException",):
        if code in ("410", "404", "GONE") or "gone (410)" in lowered_msg:
            return CODE_DOWNLOAD_FAILED
        if code in ("AUTHENTICATION_FAILED", "421", "450", "500"):
            return CODE_SESSION_EXPIRED
        if code == "ACCESS_DENIED":
            return CODE_RATE_LIMITED
        if code in ("ZONE_NOT_FOUND",) or _looks_like_icloud_setup_incomplete(msg, code):
            return CODE_ICLOUD_SETUP_INCOMPLETE
        if code == "-20209" or "-20209" in code:
            return CODE_ACCOUNT_LOCKED
        if _looks_like_session_death(msg, code):
            return CODE_SESSION_EXPIRED
        # 未知 Photos/idmsa API 错：勿默认 session_expired（曾误清 2FA pending）
        return CODE_AUTH_FAILED
    if "-20209" in code or "-20209" in msg:
        return CODE_ACCOUNT_LOCKED
    if any(
        phrase in lowered_msg
        for phrase in (
            "account locked",
            "security reasons",
            "temporarily disabled",
            "your account has been disabled",
        )
    ):
        return CODE_ACCOUNT_LOCKED
    # 裸「401」子串过宽（验码/CDN 都可能出现）；仅明确会话死信号才 session_expired
    if _looks_like_session_death(msg, code):
        return CODE_SESSION_EXPIRED
    return CODE_AUTH_FAILED


def _looks_like_icloud_setup_incomplete(msg: str, code: str = "") -> bool:
    """Photos zone 未创建 / 网页端未完成 iCloud 开通（勿提示「检查密码」）。"""
    code_u = (code or "").upper()
    if code_u == "ZONE_NOT_FOUND":
        return True
    lowered = msg.lower()
    return (
        "zone_not_found" in lowered
        or "icloud setup is not complete" in lowered
        or ("manually finish setting up" in lowered and "icloud" in lowered)
    )


def _looks_like_session_death(msg: str, code: str = "") -> bool:
    """
    是否像 WEBAUTH/session_token 已失效（可 paused_session / 清盘）。

    @note 不含裸 HTTP 401；验码 401 走 soft-fail / auth_failed。
    """
    lowered = msg.lower()
    code_u = (code or "").upper()
    if code_u in ("AUTHENTICATION_FAILED", "421", "450", "500"):
        return True
    return any(
        phrase in msg or phrase.lower() in lowered
        for phrase in (
            "Authentication required",
            "Invalid authentication token",
            "Missing X-APPLE-WEBAUTH",
            "Invalid session token",
            "session has expired",
            "请重新登录",
        )
    )


def _is_mfa_rate_limited(exc: BaseException) -> bool:
    """
    Apple MFA 限流/锁码（body 字段名或文案）。

    @note idmsa：tooManyCodesSent / tooManyCodesValidated / securityCodeLocked /
          securityCodeCooldown；命中须 rate_limited 硬停，禁止继续盲试。
    """
    msg = str(exc)
    code = _code_to_str(getattr(exc, "code", None))
    reason = str(getattr(exc, "reason", "") or "")
    compact = f"{msg}\n{reason}\n{code}".lower().replace("_", "").replace(" ", "").replace("-", "")
    if any(
        n in compact
        for n in (
            "toomanycodessent",
            "toomanycodesvalidated",
            "securitycodelocked",
            "securitycodecooldown",
        )
    ):
        return True
    lowered = f"{msg} {reason}".lower()
    if "too many" in lowered and ("code" in lowered or "verification" in lowered):
        return True
    if "security code" in lowered and ("lock" in lowered or "cooldown" in lowered):
        return True
    if code.upper() == "ACCESS_DENIED":
        return True
    return False


def _is_2fa_validate_soft_failure(exc: BaseException) -> bool:
    """
    验码 HTTP 失败是否应按「码错/挑战过期」处理（保留 pending，勿清盘）。

    @note Apple 对错码常回 -21669；实机亦见裸 `(401)`。二者都不应映射成整段 session_expired。
    @note MFA 限流不算软失败（须 rate_limited 硬停）。
    """
    if _is_mfa_rate_limited(exc):
        return False
    code = _code_to_str(getattr(exc, "code", None))
    msg = str(exc)
    if code in ("-21669", "401"):
        return True
    if "(401)" in msg or msg.strip() == "401" or " 401" in f" {msg}":
        return True
    lowered = msg.lower()
    return "code verification failed" in lowered or "incorrect verification code" in lowered


def _is_stale_download_url_error(exc: BaseException) -> bool:
    """
    iCloud Photos CDN 签名 URL 过期（HTTP 410/404 或 Gone）。

    @note 与 session_expired 不同：此时 WEBAUTH / trustedSession 往往仍有效。
    """
    msg = str(exc).lower()
    code = _code_to_str(getattr(exc, "code", None))
    if code in ("410", "404", "GONE"):
        return True
    if "gone (410)" in msg or "http 410" in msg or "http 404" in msg:
        return True
    return False


def _map_download_exception(exc: BaseException) -> str:
    """下载阶段异常映射，避免 CDN 410 误判为 session_expired 导致整 job 暂停。"""
    if _is_stale_download_url_error(exc):
        return CODE_DOWNLOAD_FAILED
    return _map_exception(exc)


def _photo_cache_bucket() -> dict[str, Any]:
    """获取可写的 asset_id → PhotoAsset 缓存桶。"""
    cache = _AUTH_STATE.photo_cache
    if not isinstance(cache, dict):
        cache = {}
        _AUTH_STATE.photo_cache = cache
    return cache


def _merge_photos_into_cache(photos: dict[str, Any]) -> None:
    """将 lookup PhotoAsset 写入进程内 cache（仅服务 download URL；删云不读此 cache）。"""
    if not photos:
        return
    cache = _photo_cache_bucket()
    now = time.monotonic()
    for asset_id, photo in photos.items():
        normalized = str(asset_id).strip()
        if normalized:
            cache[normalized] = photo
            _AUTH_STATE.photo_url_fetched_at[normalized] = now


def _asset_lookup_is_fresh(asset_id: str) -> bool:
    """cache 中已有且 lookup 未超过 PHOTO_URL_CACHE_TTL_SEC。"""
    normalized = str(asset_id).strip()
    if not normalized:
        return False
    cache = _AUTH_STATE.photo_cache
    if not isinstance(cache, dict) or normalized not in cache:
        return False
    fetched_at = _AUTH_STATE.photo_url_fetched_at.get(normalized, 0.0)
    if fetched_at <= 0:
        return False
    return (time.monotonic() - fetched_at) <= PHOTO_URL_CACHE_TTL_SEC


def _lookup_needed_asset_ids(asset_ids: Sequence[str], *, force: bool = False) -> list[str]:
    """筛选需要 records/lookup 的 asset_id（缺失、过期或 force）。"""
    needed: list[str] = []
    seen: set[str] = set()
    for asset_id in asset_ids:
        normalized = str(asset_id).strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        if force or not _asset_lookup_is_fresh(normalized):
            needed.append(normalized)
    return needed


def _invalidate_asset_lookup(asset_id: str) -> None:
    """410/404 后清除 lookup 时间戳，强制下次 refresh。"""
    normalized = str(asset_id).strip()
    if normalized:
        _AUTH_STATE.photo_url_fetched_at.pop(normalized, None)


def _unique_asset_ids_from_items(items: Iterable[dict[str, Any]]) -> list[str]:
    """从 download_batch items 提取去重后的 asset_id 列表（保持首次出现顺序）。"""
    ordered: list[str] = []
    seen: set[str] = set()
    for item in items:
        asset_id = str(item.get("asset_id", "")).strip()
        if asset_id and asset_id not in seen:
            seen.add(asset_id)
            ordered.append(asset_id)
    return ordered


def _library_context_from_item(item: dict[str, Any]) -> tuple[str, str]:
    library_type = str(item.get("library_type") or "private").strip().lower()
    library_zone = str(item.get("library_zone") or "PrimarySync").strip()
    return library_type, library_zone


def _refresh_asset_urls(
    api: Any,
    asset_ids: Sequence[str],
    *,
    library_type: str = "private",
    library_zone: str = "PrimarySync",
    force: bool = False,
) -> None:
    """
    经 records/lookup 拉取 downloadURL。

    @note 10min 内同 asset 复用 cache；force=True 或 410 invalidate 后必 lookup。
    """
    unique = list(dict.fromkeys(str(asset_id).strip() for asset_id in asset_ids if str(asset_id).strip()))
    if not unique:
        return
    with _PHOTO_URL_REFRESH_LOCK:
        needed = _lookup_needed_asset_ids(unique, force=force)
        if not needed:
            return
        photos = ipd_photos.fetch_photo_assets_by_ids(
            api,
            needed,
            library_type=library_type,
            library_zone=library_zone,
        )
        _merge_photos_into_cache(photos)


def _ensure_batch_download_assets(api: Any, items: list[dict[str, Any]]) -> None:
    """download_batch 开始前：按 library zone 分组 lookup（10min 内跳过已缓存）。"""
    grouped: dict[tuple[str, str], list[str]] = {}
    for item in items:
        asset_id = str(item.get("asset_id", "")).strip()
        if not asset_id:
            continue
        key = _library_context_from_item(item)
        grouped.setdefault(key, []).append(asset_id)
    for (library_type, library_zone), asset_ids in grouped.items():
        _refresh_asset_urls(
            api,
            asset_ids,
            library_type=library_type,
            library_zone=library_zone,
        )


def _refresh_photo_cache_on_stale_url(api: Any, asset_ids: Sequence[str]) -> None:
    """遇 410/404 时 invalidate 并强制重新 lookup。"""
    for asset_id in asset_ids:
        _invalidate_asset_lookup(asset_id)
    _refresh_asset_urls(api, asset_ids, force=True)


def _session_files_present(session_dir: str, apple_id: str) -> bool:
    """session 目录是否已有当前账号落盘文件。"""
    if not session_dir or not apple_id.strip():
        return False
    stem = "".join(c for c in apple_id.strip() if c.isalnum() or c == "_")
    base = Path(session_dir)
    return (base / f"{stem}.session").is_file() or (base / stem).is_file()


def _build_diagnostic(
    *,
    stage: str,
    code: str,
    message: str,
    exc: Exception | None = None,
    apple_id: str | None = None,
    session_dir: str | None = None,
    api: Any | None = None,
) -> dict[str, Any]:
    """封装 authDiagnostic.build_auth_diagnostic，注入 agent 侧依赖。"""
    resolved_apple = (apple_id if apple_id is not None else _AUTH_STATE.apple_id).strip()
    resolved_session = (session_dir if session_dir is not None else _AUTH_STATE.session_dir).strip()
    resolved_api = _AUTH_STATE.api if api is None else api
    return auth_diag.build_auth_diagnostic(
        stage=stage,
        code=code,
        message=message,
        apple_id=resolved_apple,
        session_dir=resolved_session,
        api=resolved_api,
        auth_state=_AUTH_STATE,
        has_webauth=_has_webauth_token,
        session_auth_snapshot=_session_auth_snapshot,
        supports_bridge=_supports_trusted_device_bridge,
        delivery_method=_two_factor_delivery_method,
        session_files_present=_session_files_present(resolved_session, resolved_apple),
        validate_path=_AUTH_STATE.last_validate_path,
        kickoff_path=_AUTH_STATE.last_kickoff_path,
        exc=exc,
    )


def _record_diagnostic(
    stage: str,
    code: str,
    message: str,
    *,
    exc: Exception | None = None,
    apple_id: str | None = None,
    session_dir: str | None = None,
    api: Any | None = None,
) -> dict[str, Any]:
    """
    全流程诊断落盘；成功 / 挑战 / 失败均覆盖 auth-diagnostic.json。

    @returns 诊断 dict；session_dir 为空时跳过落盘并返回空 dict
    """
    resolved_session = (session_dir if session_dir is not None else _AUTH_STATE.session_dir).strip()
    if not resolved_session:
        return {}
    return _build_diagnostic(
        stage=stage,
        code=code,
        message=message,
        exc=exc,
        apple_id=apple_id,
        session_dir=session_dir,
        api=api,
    )


def _record_auth_success(stage: str, message: str, *, api: Any | None = None) -> dict[str, Any]:
    """登录 / probe / catalog 成功节点落盘，覆盖先前的 need_2fa 快照。"""
    if not _AUTH_STATE.session_dir.strip():
        return {}
    return auth_diag.record_success_snapshot(
        stage=stage,
        message=message,
        apple_id=_AUTH_STATE.apple_id,
        session_dir=_AUTH_STATE.session_dir,
        api=_AUTH_STATE.api if api is None else api,
        auth_state=_AUTH_STATE,
        has_webauth=_has_webauth_token,
        session_auth_snapshot=_session_auth_snapshot,
        supports_bridge=_supports_trusted_device_bridge,
        delivery_method=_two_factor_delivery_method,
    )


def _auth_error(
    cmd: str,
    code: str,
    message: str,
    *,
    stage: str,
    exc: Exception | None = None,
    apple_id: str | None = None,
    session_dir: str | None = None,
) -> dict[str, Any]:
    """
    构造带 diagnostic 的 error 事件并落盘。

    @note 调用方若已 `_reset_auth_state()`，须显式传入 apple_id/session_dir，否则无法落盘。
    """
    diagnostic = _build_diagnostic(
        stage=stage,
        code=code,
        message=message,
        exc=exc,
        apple_id=apple_id,
        session_dir=session_dir,
    )
    return error_event(cmd, code, message, diagnostic=diagnostic)


def _reset_auth_state() -> None:
    """清空进程内认证状态，等待用户显式重新 auth。"""
    _clear_mfa_kickoff_marker()
    _AUTH_STATE.api = None
    _AUTH_STATE.apple_id = ""
    _AUTH_STATE.session_dir = ""
    _AUTH_STATE.waiting_2fa = False
    _AUTH_STATE.mfa_delivery_kicked_off = False
    _AUTH_STATE.delivery_method = ""
    _AUTH_STATE.last_kickoff_path = ""
    _AUTH_STATE.last_validate_path = ""
    _AUTH_STATE.sms_device_id = None
    _AUTH_STATE.icloud_domain = ""
    _AUTH_STATE.photo_cache = None
    _AUTH_STATE.photo_url_fetched_at = {}


def _has_webauth_token(api: Any) -> bool:
    return ipd_auth.has_webauth_token(api)


def _session_auth_snapshot(api: Any) -> dict[str, Any]:
    """读取 pyicloud_ipd 当前鉴权快照。"""
    if hasattr(api, "get_auth_status"):
        status = api.get_auth_status()
        if isinstance(status, dict):
            return dict(status)
    return ipd_auth.auth_snapshot(api)


def _is_fully_authenticated(api: Any) -> bool:
    """登录是否完成到可访问 Photos 的程度（含 WEBAUTH cookie）。"""
    snap = _session_auth_snapshot(api)
    if snap.get("authenticated"):
        return True
    return _has_webauth_token(api) and bool(snap.get("trusted_session"))


def _mfa_still_required(api: Any) -> bool:
    """
    是否仍处于 MFA 未完成态。

    @note 主号「受信任设备弹窗」时 requires_2fa 可能为 False，但 WEBAUTH 仍缺失。
    """
    if _is_fully_authenticated(api):
        return False
    snap = _session_auth_snapshot(api)
    if snap.get("requires_2fa") or snap.get("requires_2sa"):
        return True
    if bool(getattr(api, "_requires_mfa", False)):
        return True
    try:
        sd = ipd_auth.session_data(api)
        if sd.get("session_token") and not _has_webauth_token(api):
            return True
    except Exception:
        pass
    return False


def _two_factor_delivery_method(api: Any) -> str:
    """当前 HSA2 验证投递方式（对齐 icloudpd infer）。"""
    return ipd_auth.infer_delivery_method(api, _AUTH_STATE.delivery_method)


def _delivery_detail(api: Any) -> str:
    """面向用户的 2FA 引导文案；短信与设备验证综合表述（投递方式推断不可靠）。"""
    method = _two_factor_delivery_method(api)
    if method == "security_key":
        return "此账号需使用安全密钥完成验证，当前客户端暂不支持"
    return (
        "请在手机上完成验证（设备弹窗点「允许」，或查收短信），"
        "再将 6 位验证码输入下方"
    )


def _trigger_2fa_push_notification(api: Any) -> bool:
    """icloudpd trigger_push_notification 包装。"""
    return ipd_auth.kickoff_2fa_push(api)


def _supports_trusted_device_bridge(api: Any) -> bool:
    return ipd_auth.supports_trusted_device_bridge(api)


def _kickoff_mfa_delivery(api: Any, *, force: bool = False) -> None:
    """
    触发 2FA 推送（对齐 icloudpd request_2fa / request_2fa_web）。

    @param force True 时忽略已推送标记（仅显式「重发验证码」）
    @note 仅 trigger_push_notification（PUT）；不再叠加 bridge / request_2fa_code。
    """
    if not force and (
        _AUTH_STATE.mfa_delivery_kicked_off
        or _read_mfa_kickoff_marker(_AUTH_STATE.session_dir, _AUTH_STATE.apple_id)
    ):
        _AUTH_STATE.mfa_delivery_kicked_off = True
        return
    ok = ipd_auth.kickoff_2fa_push(api)
    _AUTH_STATE.last_kickoff_path = "ipd_put" if ok else "ipd_put_failed"
    if force and ok:
        _AUTH_STATE.last_kickoff_path = "ipd_put_resend"
    _AUTH_STATE.mfa_delivery_kicked_off = True
    _write_mfa_kickoff_marker(_AUTH_STATE.session_dir, _AUTH_STATE.apple_id)


def _try_finalize_trusted_session(api: Any) -> bool:
    """
    2FA 验证码接受后，单次 trust_session 换取 WEBAUTH cookie。

    @note trust_session = GET /2sv/trust + accountLogin；仅 session_token，不走 SRP 密码登录。
    @note pyicloud validate_2fa_code 内置 trust 可能失败但仍返回 True，调用方需补调本函数。
    @returns trust_session 是否返回 True
    """
    if not hasattr(api, "trust_session"):
        return False
    return bool(api.trust_session())


def _try_account_login_with_token(api: Any) -> bool:
    """
    仅用 session_token + trust_token 走 setup accountLogin（不触发 SRP 密码登录）。

    @note 当 validate POST 已写入 trust_token 但 trust_session 内 GET /2sv/trust 失败时的兜底。
    """
    session_data = getattr(getattr(api, "session", None), "data", None)
    if session_data is None:
        session_data = getattr(api, "session_data", {}) or {}
    if not session_data.get("session_token"):
        return False
    auth_fn = getattr(api, "_authenticate_with_token", None)
    if not callable(auth_fn):
        return False
    try:
        auth_fn()
        return True
    except Exception:
        return False


def _persist_session_cookies(api: Any) -> None:
    """将 pyicloud cookie jar 落盘，供后续 catalog/download 复用。"""
    try:
        cookies = api.session.cookies
        if hasattr(cookies, "save"):
            cookies.save()
    except Exception:
        pass


def _establish_webauth_after_2fa(
    api: Any,
    *,
    allow_trust_retry: bool = False,
    validate_stage: str = "",
) -> bool:
    """
    验证码路径完成后确认 WEBAUTH（锁号优先）。

    @param allow_trust_retry validate 已成功但 WEBAUTH 仍缺失时，至多再补一轮 token 登录 / trust。
    @note pyicloud validate_2fa_code 内已含一次 trust_session；此处优先 accountLogin（不重复 /2sv/trust），
          仅 token 路径失败时再补一次 trust，避免双 trust 打 Apple。
    """
    import time

    if _is_fully_authenticated(api):
        _persist_session_cookies(api)
        return True

    time.sleep(_WEBAUTH_SETTLE_SEC)
    if _is_fully_authenticated(api):
        _persist_session_cookies(api)
        return True

    if not allow_trust_retry:
        return False

    # 优先用 validate 已写入的 session_token / trust_token（不二次 GET /2sv/trust）
    if _try_account_login_with_token(api):
        suffix = f"{validate_stage}:account_login_retry" if validate_stage else "account_login_retry"
        _AUTH_STATE.last_validate_path = suffix
    if _is_fully_authenticated(api):
        _persist_session_cookies(api)
        return True

    if _try_finalize_trusted_session(api):
        suffix = f"{validate_stage}:trust_retry" if validate_stage else "trust_retry"
        _AUTH_STATE.last_validate_path = suffix
    if _is_fully_authenticated(api):
        _persist_session_cookies(api)
        return True

    if validate_stage:
        _AUTH_STATE.last_validate_path = f"{validate_stage}:webauth_pending"
    return False


def _maybe_rekickoff_mfa_for_retry(api: Any) -> None:
    """
    已废弃：禁止在 auth_2fa 失败路径自动再推送。

    @note 2026-09 实机：自动 rekickoff 会导致连收多条短信验证码。换码须走显式 `auth_2fa_resend`。
    """
    return


def _mfa_kickoff_marker_path(session_dir: str, apple_id: str) -> Path:
    """同 challenge 已推送标记（跨 sidecar 进程重启仍生效）。"""
    cookiejar, _session = ipd_auth.session_artifact_paths(session_dir, apple_id)
    return cookiejar.parent / f"{cookiejar.name}.mfa-kicked"


def _read_mfa_kickoff_marker(session_dir: str, apple_id: str) -> bool:
    """磁盘上是否已为当前账号做过 2FA 推送。"""
    if not session_dir.strip() or not apple_id.strip():
        return False
    return _mfa_kickoff_marker_path(session_dir, apple_id).is_file()


def _write_mfa_kickoff_marker(session_dir: str, apple_id: str) -> None:
    """落盘「本 challenge 已推送」标记。"""
    if not session_dir.strip() or not apple_id.strip():
        return
    path = _mfa_kickoff_marker_path(session_dir, apple_id)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("1", encoding="utf-8")
    except OSError:
        pass


def _clear_mfa_kickoff_marker(session_dir: str = "", apple_id: str = "") -> None:
    """登录成功 / 登出时清除推送标记。"""
    sd = (session_dir or _AUTH_STATE.session_dir).strip()
    aid = (apple_id or _AUTH_STATE.apple_id).strip()
    if not sd or not aid:
        return
    try:
        _mfa_kickoff_marker_path(sd, aid).unlink(missing_ok=True)
    except OSError:
        pass


def _auth_2fa_failure_message() -> str:
    """按 last_validate_path 返回更精确的 auth_2fa 失败文案。"""
    path = _AUTH_STATE.last_validate_path
    if path == "validate_2fa_code:false" or path == "sms:false":
        return "验证码错误；请确认手机上最新的 6 位数字后重试（不会自动重发）"
    if path.startswith("validate_exception:"):
        return (
            "验证码无效或已过期；请使用最新一条短信/设备弹窗中的 6 位码，"
            "或点「重发验证码」后再试（不会自动重发）"
        )
    if path.endswith(":webauth_pending") or path.endswith(":trust_retry") or path.endswith(
        ":account_login_retry"
    ):
        return (
            "验证码已被接受但 Photos session 未就绪；请点击「重发验证码」，"
            "在手机上点「允许」后输入新码（不会自动重发）"
        )
    if path == "validate_2fa_code":
        return (
            "验证码已被接受但 session 未完全建立；请点击「重发验证码」后再试"
        )
    return "验证码无效或 session 未就绪；需要新码时请点击「重发验证码」"


def _submit_2fa_code(api: Any, code: str, delivery_method: str) -> bool:
    """
    提交 2FA 验证码（锁号优先 · pyicloud 社区标准）。

    @note trusted_device / unknown：validate_2fa_code（bridge 或 legacy POST + 内置单次 trust）。
    @note sms：_validate_sms_code + 至多一次补 trust。
    """
    method = (delivery_method or _two_factor_delivery_method(api) or "unknown").strip()

    try:
        if method == "sms":
            _AUTH_STATE.last_validate_path = "sms"
            if not ipd_auth.submit_sms_code(api, code, _AUTH_STATE.sms_device_id):
                _AUTH_STATE.last_validate_path = "sms:false"
                return False
            return _establish_webauth_after_2fa(api, allow_trust_retry=True)
        if hasattr(api, "validate_2fa_code"):
            _AUTH_STATE.last_validate_path = "validate_2fa_code"
            if not bool(api.validate_2fa_code(code)):
                _AUTH_STATE.last_validate_path = "validate_2fa_code:false"
                return False
        else:
            _AUTH_STATE.last_validate_path = "validate:unsupported"
            return False
    except Exception as exc:
        _AUTH_STATE.last_validate_path = f"validate_exception:{type(exc).__name__}"
        if _is_fully_authenticated(api):
            _persist_session_cookies(api)
            return True
        # 401/-21669：保留 waiting_2fa；限流不走此分支（上抛 → rate_limited）
        if _is_2fa_validate_soft_failure(exc):
            return False
        raise

    if _is_fully_authenticated(api):
        _persist_session_cookies(api)
        return True
    return _establish_webauth_after_2fa(
        api,
        allow_trust_retry=True,
        validate_stage="validate_2fa_code",
    )


def _poll_trusted_device_completion(
    api: Any,
    *,
    timeout_sec: float = 6.0,
    interval_sec: float = 2.0,
) -> bool:
    """
    轮询受信任设备「允许」后的 session 完成态。

    @note UI 始终要求输入验证码，此路径极少触发；限制轮次与 trust 调用，避免长时间打 Apple API。
    """
    import time

    deadline = time.monotonic() + timeout_sec
    trusted_once = False
    while time.monotonic() < deadline:
        if _is_fully_authenticated(api):
            return True
        if not trusted_once:
            trusted_once = True
            _try_finalize_trusted_session(api)
        if _is_fully_authenticated(api):
            return True
        time.sleep(interval_sec)
    return False


def _need_2fa_response(api: Any, cmd: str) -> dict[str, Any]:
    """构造 need_2fa 事件并缓存 delivery_method 供后续 auth_2fa 使用。"""
    method = _AUTH_STATE.delivery_method or _two_factor_delivery_method(api)
    if method and method != "unknown":
        _AUTH_STATE.delivery_method = method
    return need_2fa_event(cmd, _delivery_detail(api), delivery_method=method or "unknown")


def _finalize_auth_or_need_2fa(api: Any, cmd: str, *, kickoff_delivery: bool = True) -> dict[str, Any]:
    """
    auth/auth_2fa 共用：已完全登录则 done，否则进入 need_2fa。

    @param kickoff_delivery 为 False 时不再 request_2fa，避免重复推送（如同步前 probe、待输入验证码时）。
    """
    if _is_fully_authenticated(api):
        _AUTH_STATE.waiting_2fa = False
        _AUTH_STATE.mfa_delivery_kicked_off = False
        _AUTH_STATE.delivery_method = ""
        _clear_mfa_kickoff_marker()
        _record_auth_success(cmd, f"{cmd} completed; session ready", api=api)
        return done_event(cmd)

    _AUTH_STATE.waiting_2fa = True
    # 跨进程恢复：磁盘标记视为本 challenge 已推过，禁止再自动 PUT
    if _read_mfa_kickoff_marker(_AUTH_STATE.session_dir, _AUTH_STATE.apple_id):
        _AUTH_STATE.mfa_delivery_kicked_off = True
    if kickoff_delivery and not _AUTH_STATE.mfa_delivery_kicked_off:
        try:
            _kickoff_mfa_delivery(api, force=False)
            method = _two_factor_delivery_method(api)
            if method and method != "unknown":
                _AUTH_STATE.delivery_method = method
        except Exception:
            pass
    return _attach_challenge_diagnostic(_need_2fa_response(api, cmd), api, cmd)


def _attach_challenge_diagnostic(event: dict[str, Any], api: Any, stage: str) -> dict[str, Any]:
    """need_2fa 事件附带 challenge 快照，便于与后续失败一次对比。"""
    event["diagnostic"] = auth_diag.record_challenge_snapshot(
        stage=stage,
        apple_id=_AUTH_STATE.apple_id,
        session_dir=_AUTH_STATE.session_dir,
        api=api,
        auth_state=_AUTH_STATE,
        has_webauth=_has_webauth_token,
        session_auth_snapshot=_session_auth_snapshot,
        supports_bridge=_supports_trusted_device_bridge,
        delivery_method=_two_factor_delivery_method,
        kickoff_path=_AUTH_STATE.last_kickoff_path,
    )
    return event


def _to_iso8601(value: Any) -> str | None:
    """将 pyicloud 可能返回的时间值统一成 UTC ISO8601 字符串。"""
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        dt = value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    if isinstance(value, (int, float)):
        dt = datetime.fromtimestamp(float(value) / 1000.0, tz=timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    if isinstance(value, str):
        return value
    return None


def _photo_asset_id(photo: Any) -> str:
    """读取 PhotoAsset 稳定 id（pyicloud_ipd PhotoAsset.id）。"""
    if ipd_photos.is_ipd_photo_asset(photo):
        return ipd_photos.photo_asset_id(photo)
    for attr in ("id", "asset_id"):
        value = getattr(photo, attr, None)
        if value:
            return str(value).strip()
    return ""


def _photo_library_class(photos: Any) -> type[Any]:
    """从 PhotosService MRO 取 PhotoLibrary 类（构造 shared zone 用）。"""
    for base in type(photos).__mro__:
        if base is not type(photos) and base.__name__ == "PhotoLibrary":
            return base
    raise RuntimeError("PhotoLibrary class not found on photos service")


def _list_cloudkit_zones(photos: Any, library_type: str) -> list[dict[str, Any]]:
    """
    直接 POST `{private|shared}/zones/list`，失败上抛。

    @note 不走 photos.shared_libraries / private_libraries：vendor `_fetch_libraries`
          吞异常后返回 {}，会造成「开关已开、刷新成功、共享 0 条」。
    @note Shared Photo Library 的 SharedSync-* 常在 **private** zones/list，
          仅扫 shared 端会漏（与 icloudpd --list-libraries 并集一致）。
    """
    kind = str(library_type).strip().lower()
    if kind not in ("private", "shared"):
        raise RuntimeError(f"unsupported library_type for zones/list: {library_type}")

    get_endpoint = getattr(photos, "get_service_endpoint", None)
    session = getattr(photos, "session", None)
    if not callable(get_endpoint) or session is None:
        raise RuntimeError("photos service missing zones/list API")

    service_endpoint = str(get_endpoint(kind)).rstrip("/")
    url = f"{service_endpoint}/zones/list"
    request = session.post(url, data="{}", headers={"Content-type": "text/plain"})
    status = int(getattr(request, "status_code", 0) or 0)
    if status >= 400:
        raise RuntimeError(f"{kind} zones/list HTTP {status}")

    try:
        response = request.json()
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"{kind} zones/list invalid JSON: {exc}") from exc
    if not isinstance(response, dict):
        raise RuntimeError(f"{kind} zones/list: unexpected payload")

    reason = str(response.get("reason") or response.get("serverErrorCode") or "").strip()
    if reason:
        raise RuntimeError(f"{kind} zones/list: {reason}")

    zones = response.get("zones")
    if not isinstance(zones, list):
        raise RuntimeError(f"{kind} zones/list missing zones array")

    out: list[dict[str, Any]] = []
    for zone in zones:
        if not isinstance(zone, dict) or zone.get("deleted"):
            continue
        zone_id = zone.get("zoneID")
        if not isinstance(zone_id, dict):
            continue
        name = str(zone_id.get("zoneName") or "").strip()
        # PrimarySync 由 photos.all 覆盖；此处只收 SharedSync 等额外 zone
        if not name or name == "PrimarySync":
            continue
        out.append(zone)
    return out


def _list_shared_library_zones(photos: Any) -> list[dict[str, Any]]:
    """仅 shared 端 zones/list（单测与诊断用）。"""
    return _list_cloudkit_zones(photos, "shared")


def _enumerate_zone_photos(
    photos: Any,
    zones: list[dict[str, Any]],
    library_type: str,
) -> tuple[list[tuple[str, str, Any]], dict[str, Any], list[str]]:
    """
    打开并枚举一组 CloudKit zone。
    @returns (zone,library_type,photo) 列表、已打开 library 缓存、逐 zone 错误
    """
    if not zones:
        return [], {}, []

    photo_library_cls = _photo_library_class(photos)
    service_endpoint = str(photos.get_service_endpoint(library_type)).rstrip("/")
    params = getattr(photos, "params", {}) or {}
    session = photos.session

    out: list[tuple[str, str, Any, str | None]] = []
    opened: dict[str, Any] = {}
    zone_errors: list[str] = []

    for zone in zones:
        zone_id = zone["zoneID"]
        zone_name = str(zone_id.get("zoneName") or "").strip()
        if not zone_name:
            continue
        zone_owner = _zone_owner_record_name(zone)
        try:
            library = photo_library_cls(
                service_endpoint, params, session, zone_id, library_type
            )
        except Exception as exc:  # noqa: BLE001
            zone_errors.append(f"{library_type}/{zone_name} open: {exc}")
            continue
        opened[zone_name] = library
        try:
            for photo in library.all:
                out.append((zone_name, library_type, photo, zone_owner))
        except Exception as exc:  # noqa: BLE001
            zone_errors.append(f"{library_type}/{zone_name} enumerate: {exc}")

    return out, opened, zone_errors


def _iter_shared_library_assets(api: Any) -> list[tuple[str, str, Any, str | None]]:
    """
    Shared Photo Library：private + shared 两端 zones/list，跳过 PrimarySync，逐 zone 枚举 .all。

    @returns (zone_name, library_type, photo, zone_owner_record_name)；无额外 zone 时返回 []
    @raises RuntimeError zones/list 失败，或有 zone 但全部无法打开/枚举
    @note library_type 必须与 CloudKit endpoint 一致，供 download/delete 路由
    """
    photos = getattr(api, "photos", None)
    if photos is None:
        raise RuntimeError("photos service unavailable")

    private_zones = _list_cloudkit_zones(photos, "private")
    shared_zones = _list_cloudkit_zones(photos, "shared")

    private_items, private_opened, private_errors = _enumerate_zone_photos(
        photos, private_zones, "private"
    )
    shared_items, shared_opened, shared_errors = _enumerate_zone_photos(
        photos, shared_zones, "shared"
    )

    # 写入缓存，供 resolve_photos_service 命中，避免再走会吞错的 property
    try:
        existing_private = getattr(photos, "_private_libraries", None) or {}
        if not isinstance(existing_private, dict):
            existing_private = {}
        photos._private_libraries = {**existing_private, **private_opened}
        photos._shared_libraries = shared_opened
    except Exception:  # noqa: BLE001
        pass

    out = private_items + shared_items
    zone_errors = private_errors + shared_errors
    zone_count = len(private_zones) + len(shared_zones)

    if zone_count == 0:
        return []

    if not out and zone_errors:
        sample = "; ".join(zone_errors[:3])
        raise RuntimeError(
            f"shared library zones found ({zone_count}) but enumeration failed: {sample}"
        )
    return out


def _iter_hidden_assets(api: Any) -> Any:
    """
    Hidden 智能相册枚举（与 library 互斥，需单独 CloudKit 查询）。
    @note 部分账号/网页端未开放 Hidden 相册 API 时返回空，勿拖垮整次 catalog
    """
    photos = getattr(api, "photos", None)
    if photos is None:
        return []
    albums = getattr(photos, "albums", None) or {}
    album = albums.get("Hidden")
    if not album:
        return []
    return album


def _zone_owner_record_name(zone: dict[str, Any]) -> str | None:
    """CloudKit zoneID.ownerRecordName（共享区创建者/主账号 recordName）。"""
    zone_id = zone.get("zoneID")
    if not isinstance(zone_id, dict):
        return None
    owner = str(zone_id.get("ownerRecordName") or "").strip()
    return owner or None


def _catalog_item_from_photo(
    photo: Any,
    view: str,
    catalog_scope: str = "library",
    library_type: str = "private",
    library_zone: str = "PrimarySync",
    zone_owner_record_name: str | None = None,
) -> dict[str, Any]:
    """将 pyicloud_ipd PhotoAsset 转换为 sidecar catalog item。"""
    if not ipd_photos.is_ipd_photo_asset(photo):
        raise RuntimeError("unsupported photo asset type; expected pyicloud_ipd PhotoAsset")

    capture_at = _to_iso8601(getattr(photo, "asset_date", None))
    added_at = _to_iso8601(getattr(photo, "added_date", None))
    media_kind, live_pair_id = ipd_photos.ipd_media_kind(photo)

    if view == "library" and not capture_at:
        raise CatalogSortMissingError("missing capture_at for library view")
    if view == "recents" and not added_at:
        raise CatalogSortMissingError("missing added_at for recents view")

    parts = ["still", "mov"] if media_kind == "live" else (["video"] if media_kind == "video" else ["still"])

    asset_id = _photo_asset_id(photo)
    if not asset_id:
        raise LiveBindMissingError("asset id missing")

    item: dict[str, Any] = {
        "asset_id": asset_id,
        "filename": getattr(photo, "filename", "") or f"{asset_id}.bin",
        "media_kind": media_kind,
        "live_pair_id": live_pair_id,
        "capture_at": capture_at,
        "added_at": added_at,
        "parts": parts,
        "catalog_scope": catalog_scope,
        "library_type": library_type,
        "library_zone": library_zone,
        **ipd_photos.cpl_asset_meta_from_photo(photo),
    }
    latitude, longitude = ipd_photos.catalog_location_from_photo(photo)
    if latitude is not None and longitude is not None:
        item["latitude"] = latitude
        item["longitude"] = longitude
    contributors = ipd_photos.contributors_from_photo(photo)
    if contributors:
        item["contributors"] = contributors
    contributed_by = contributors[0] if contributors else None
    if contributed_by:
        item["contributed_by"] = contributed_by
    if zone_owner_record_name:
        item["zone_owner_record_name"] = zone_owner_record_name
    item["catalog_sources"] = [
        {
            "catalog_scope": catalog_scope,
            "library_type": library_type,
            "library_zone": library_zone,
        }
    ]
    return item


def _iter_view_assets(api: Any, view: str) -> Any:
    """按视图返回 pyicloud 资产可迭代对象。"""
    photos = getattr(api, "photos", None)
    if photos is None:
        raise RuntimeError("photos service unavailable")
    if view == "library":
        return photos.all
    root_library = getattr(photos, "_root_library", None)
    if root_library is not None and hasattr(root_library, "recently_added"):
        return root_library.recently_added()
    if hasattr(photos, "recently_added"):
        return photos.recently_added()
    albums = getattr(photos, "albums", None) or {}
    album = albums.get("Recents") or albums.get("Recently Added")
    if not album:
        raise RuntimeError("recents album unavailable")
    return album


def _active_api() -> Any:
    """获取当前认证会话（仅内存态，无则抛错）。"""
    api = _AUTH_STATE.api
    if api is None:
        raise RuntimeError("not authenticated")
    return api


def _ensure_api(apple_id: str = "", session_dir: str = "") -> Any:
    """
    获取已认证 pyicloud 客户端。

    优先复用进程内 _AUTH_STATE（须 apple_id 一致）；否则用 session_dir 恢复。
    @note sidecar 进程重启后 catalog/download 仍可通过 session 文件续用登录态。
    """
    aid = (apple_id or _AUTH_STATE.apple_id).strip()
    sd = (session_dir or _AUTH_STATE.session_dir).strip()
    if not aid or not sd:
        raise RuntimeError("not authenticated")

    if (
        _AUTH_STATE.api is not None
        and _AUTH_STATE.apple_id.strip() == aid
        and _AUTH_STATE.session_dir.strip() == sd
        and not _AUTH_STATE.waiting_2fa
    ):
        ipd_photos.ensure_shared_sync_contributor_keys_patch()
        return _AUTH_STATE.api

    if _AUTH_STATE.api is not None and _AUTH_STATE.apple_id.strip() != aid:
        _reset_auth_state()

    ipd_photos.ensure_shared_sync_contributor_keys_patch()
    api = _build_api(
        apple_id=aid,
        password="",
        session_dir=sd,
        icloud_domain=_AUTH_STATE.icloud_domain
        or ipd_auth.load_domain_hint(sd, aid)
        or ipd_auth.DEFAULT_ICLOUD_DOMAIN,
    )
    _AUTH_STATE.api = api
    _AUTH_STATE.apple_id = aid
    _AUTH_STATE.session_dir = sd
    _AUTH_STATE.waiting_2fa = False
    return api


def _resolve_icloud_domain(cmd: dict[str, Any], session_dir: str, apple_id: str) -> str:
    """从 auth 命令或落盘偏好解析 iCloud 根域（默认 com）。"""
    explicit = ipd_auth.normalize_icloud_domain(cmd.get("icloud_domain"))
    if explicit:
        return explicit
    return ipd_auth.load_domain_hint(session_dir, apple_id) or ipd_auth.DEFAULT_ICLOUD_DOMAIN


def _build_api(
    apple_id: str,
    password: str,
    session_dir: str,
    *,
    icloud_domain: str,
    allow_domain_fallback: bool = False,
) -> Any:
    """创建 pyicloud_ipd API 客户端（icloudpd 同源）。"""
    return ipd_auth.build_api(
        apple_id,
        password,
        session_dir,
        icloud_domain=icloud_domain,
        allow_domain_fallback=allow_domain_fallback,
    )


def _write_stream_atomic(response: Any, dest_path: str) -> None:
    """
    原子落盘：先写 .partial，再 os.replace 到最终文件。

    @note 失败会清理残留 partial，避免 Rust 将损坏文件误判为已完成。
    """
    destination = Path(dest_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial_path = destination.with_name(destination.name + ".partial")

    try:
        with partial_path.open("wb") as fh:
            if hasattr(response, "iter_content"):
                for chunk in response.iter_content(chunk_size=1024 * 128):
                    if chunk:
                        fh.write(chunk)
            elif hasattr(response, "raw") and hasattr(response.raw, "read"):
                while True:
                    chunk = response.raw.read(1024 * 128)
                    if not chunk:
                        break
                    fh.write(chunk)
            elif hasattr(response, "content"):
                fh.write(response.content)
            else:
                raise RuntimeError("unsupported response payload")
        os.replace(str(partial_path), str(destination))
    except Exception:
        if partial_path.exists():
            partial_path.unlink()
        raise


def _response_content_type(response: Any) -> str:
    """从 HTTP Response 读取 Content-Type（缺省空串）。"""
    headers = getattr(response, "headers", None)
    if headers is None:
        return ""
    try:
        return str(headers.get("Content-Type") or headers.get("content-type") or "").strip()
    except Exception:  # noqa: BLE001
        return ""


def _consume_preview_stream(
    response: Any,
    *,
    dest_path: str,
    max_bytes: int,
) -> tuple[int, str]:
    """
    消费预览流：可选落盘，并强制体积上限。

    @returns (byte_length, content_type)
    @raises RuntimeError 超上限时 message 含 `preview too large`
    """
    content_type = _response_content_type(response)
    destination: Path | None = Path(dest_path) if dest_path else None
    partial_path: Path | None = None
    total = 0
    fh = None
    try:
        if destination is not None:
            destination.parent.mkdir(parents=True, exist_ok=True)
            partial_path = destination.with_name(destination.name + ".partial")
            fh = partial_path.open("wb")

        def write_chunk(chunk: bytes) -> None:
            nonlocal total
            if not chunk:
                return
            total += len(chunk)
            if total > max_bytes:
                raise RuntimeError(f"preview too large: {total} > {max_bytes}")
            if fh is not None:
                fh.write(chunk)

        if hasattr(response, "iter_content"):
            for chunk in response.iter_content(chunk_size=1024 * 64):
                write_chunk(chunk)
        elif hasattr(response, "content"):
            write_chunk(bytes(response.content))
        else:
            raise RuntimeError("unsupported response payload")

        if fh is not None and partial_path is not None and destination is not None:
            fh.close()
            fh = None
            os.replace(str(partial_path), str(destination))
            partial_path = None
        return total, content_type
    except Exception:
        if fh is not None:
            try:
                fh.close()
            except Exception:  # noqa: BLE001
                pass
        if partial_path is not None and partial_path.exists():
            partial_path.unlink()
        raise


def _locate_photo_by_asset_id(api: Any, asset_id: str) -> Any | None:
    """按 asset_id 从 cache 取 PhotoAsset；缺失由 download_batch 预取负责。"""
    cache = _AUTH_STATE.photo_cache
    if isinstance(cache, dict):
        return cache.get(asset_id)
    return None


def _download_response(api: Any, photo: Any, part: str) -> Any:
    """按 part 拉取 HTTP Response（stream）；含 P1 有限重试。"""
    if not ipd_photos.is_ipd_photo_asset(photo):
        raise RuntimeError("unsupported photo asset type; expected pyicloud_ipd PhotoAsset")
    return ipd_photos.ipd_download_response_with_retry(api, photo, part)


def _execute_download_item(api: Any, item: dict[str, Any]) -> dict[str, Any]:
    """
    下载单条资产并落盘。

    @returns 供 download_batch 聚合的结果 dict（不含敏感信息）
    """
    asset_id = str(item.get("asset_id", "")).strip()
    part = str(item.get("part", "")).strip()
    dest_path = str(item.get("dest_path", "")).strip()
    row_id = item.get("row_id")
    base: dict[str, Any] = {
        "row_id": row_id,
        "asset_id": asset_id,
        "part": part,
    }
    if not asset_id or not part or not dest_path:
        return {**base, "ok": False, "code": CODE_INVALID_REQUEST, "message": "asset_id, part and dest_path are required"}

    refreshed_url = False
    while True:
        try:
            photo = _locate_photo_by_asset_id(api, asset_id)
            if photo is None:
                return {
                    **base,
                    "ok": False,
                    "code": CODE_INVALID_REQUEST,
                    "message": f"asset not found: {asset_id}",
                }
            response = _download_response(api, photo, part)
            _write_stream_atomic(response, dest_path)
            return {**base, "ok": True}
        except ValueError as exc:
            return {**base, "ok": False, "code": CODE_INVALID_REQUEST, "message": _user_message(exc, CODE_INVALID_REQUEST)}
        except LiveBindMissingError as exc:
            return {**base, "ok": False, "code": CODE_LIVE_BIND_MISSING, "message": _user_message(exc, CODE_LIVE_BIND_MISSING)}
        except RuntimeError as exc:
            if str(exc) == "not authenticated":
                return {
                    **base,
                    "ok": False,
                    "code": CODE_SESSION_EXPIRED,
                    "message": "登录状态已失效，请重新登录后再继续",
                }
            if not refreshed_url and _is_stale_download_url_error(exc):
                _refresh_photo_cache_on_stale_url(api, [asset_id])
                refreshed_url = True
                continue
            return {**base, "ok": False, "code": CODE_DOWNLOAD_FAILED, "message": _user_message(exc, CODE_DOWNLOAD_FAILED)}
        except Exception as exc:  # noqa: BLE001
            if not refreshed_url and _is_stale_download_url_error(exc):
                _refresh_photo_cache_on_stale_url(api, [asset_id])
                refreshed_url = True
                continue
            mapped = _map_download_exception(exc)
            return {**base, "ok": False, "code": mapped, "message": _user_message(exc, mapped)}


def _handle_delete_assets(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    批量删云（P3）：软删 CPLAsset → 「最近删除」。

    @note 宿主必须传入 catalog 落库的 cpl_asset_record_name；禁止 cache / 扫库补齐。
    @note Live still/mov 共享同一 CPLAsset recordName，同一 name 只删一次。
    """
    raw_items = cmd.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        return error_event("delete_assets", CODE_INVALID_REQUEST, "没有可移除的照片")

    items = [item for item in raw_items if isinstance(item, dict)]
    if not items:
        return error_event("delete_assets", CODE_INVALID_REQUEST, "没有可移除的照片")

    if _is_mock_mode():
        mock_results = [
            {
                "asset_id": str(item.get("asset_id", "")),
                "part": str(item.get("part", "")),
                "ok": True,
                "mock": True,
            }
            for item in items
        ]
        return done_event("delete_assets", results=mock_results)

    try:
        api = _ensure_api(
            str(cmd.get("apple_id", "")).strip(),
            str(cmd.get("session_dir", "")).strip(),
        )
    except RuntimeError as exc:
        if str(exc) == "not authenticated":
            return error_event(
                "delete_assets",
                CODE_SESSION_EXPIRED,
                "登录状态已失效，请重新登录后再继续",
            )
        return error_event("delete_assets", CODE_DELETE_FAILED, _user_message(exc, CODE_DELETE_FAILED))

    # record_name → 首次出现的 change_tag（同 Live 多 part 去重）
    delete_by_name: dict[str, str | None] = {}
    delete_ctx_by_name: dict[str, tuple[str, str]] = {}
    ordered: list[dict[str, Any]] = []
    for item in items:
        asset_id = str(item.get("asset_id", "")).strip()
        part = str(item.get("part", "")).strip()
        record_name = str(item.get("cpl_asset_record_name") or "").strip()
        change_tag = str(item.get("cpl_asset_change_tag") or "").strip() or None
        library_type, library_zone = _library_context_from_item(item)
        ordered.append(
            {
                "asset_id": asset_id,
                "part": part,
                "cpl_asset_record_name": record_name or None,
                "cpl_asset_change_tag": change_tag,
                "library_type": library_type,
                "library_zone": library_zone,
            }
        )
        if record_name and record_name not in delete_by_name:
            delete_by_name[record_name] = change_tag
            delete_ctx_by_name[record_name] = (library_type, library_zone)

    name_results: dict[str, dict[str, Any]] = {}
    try:
        for record_name, change_tag in delete_by_name.items():
            try:
                library_type, library_zone = delete_ctx_by_name.get(
                    record_name, ("private", "PrimarySync")
                )
                ipd_photos.delete_cpl_asset_by_record(
                    api,
                    record_name,
                    change_tag,
                    library_type=library_type,
                    library_zone=library_zone,
                )
                name_results[record_name] = {"ok": True}
            except Exception as exc:  # noqa: BLE001
                mapped = _map_exception(exc)
                if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
                    _record_diagnostic("delete_assets", mapped, str(exc)[:500], exc=exc)
                    _reset_auth_state()
                    return error_event("delete_assets", mapped, _user_message(exc, mapped))
                name_results[record_name] = {
                    "ok": False,
                    "code": CODE_DELETE_FAILED if mapped == CODE_AUTH_FAILED else mapped,
                    "message": _user_message(exc, CODE_DELETE_FAILED if mapped == CODE_AUTH_FAILED else mapped),
                }
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            _record_diagnostic("delete_assets", mapped, str(exc)[:500], exc=exc)
            _reset_auth_state()
        delete_code = mapped if mapped != CODE_AUTH_FAILED else CODE_DELETE_FAILED
        return error_event(
            "delete_assets",
            delete_code,
            _user_message(exc, delete_code),
        )

    results: list[dict[str, Any]] = []
    for row in ordered:
        asset_id = row["asset_id"] or ""
        part = row["part"] or ""
        record_name = row["cpl_asset_record_name"]
        base = {"asset_id": asset_id, "part": part}
        if not asset_id or not part:
            results.append(
                {
                    **base,
                    "ok": False,
                    "code": CODE_INVALID_REQUEST,
                    "message": "asset_id and part required",
                }
            )
            continue
        if not record_name:
            results.append(
                {
                    **base,
                    "ok": False,
                    "code": CODE_INVALID_REQUEST,
                    "message": "cpl_asset_record_name missing; re-run catalog",
                }
            )
            continue
        outcome = name_results.get(record_name) or {
            "ok": False,
            "code": CODE_DELETE_FAILED,
            "message": "delete result missing",
        }
        if outcome.get("ok"):
            results.append({**base, "ok": True})
            _invalidate_asset_lookup(asset_id)
        else:
            results.append(
                {
                    **base,
                    "ok": False,
                    "code": str(outcome.get("code") or CODE_DELETE_FAILED),
                    "message": str(outcome.get("message") or "")[:500],
                }
            )

    return done_event("delete_assets", results=results)


def _handle_download(cmd: dict[str, Any]) -> dict[str, Any]:
    """处理 download 命令（单条；测试与 mock 用）。"""
    asset_id = str(cmd.get("asset_id", "")).strip()
    part = str(cmd.get("part", "")).strip()
    dest_path = str(cmd.get("dest_path", "")).strip()

    if _is_mock_mode():
        return done_event("download", asset_id=asset_id, part=part, dest_path=dest_path, mock=True)
    if not asset_id or not part or not dest_path:
        return error_event("download", CODE_INVALID_REQUEST, "下载参数不完整")

    try:
        api = _ensure_api(
            str(cmd.get("apple_id", "")).strip(),
            str(cmd.get("session_dir", "")).strip(),
        )
        item = {"asset_id": asset_id, "part": part, "dest_path": dest_path}
        _ensure_batch_download_assets(api, [item])
        result = _execute_download_item(api, item)
        if result.get("ok"):
            return done_event("download", asset_id=asset_id, part=part, dest_path=dest_path)
        code = str(result.get("code") or CODE_DOWNLOAD_FAILED)
        message = str(result.get("message") or "")
        if code in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            _record_diagnostic("download", code, message)
            _reset_auth_state()
        return error_event("download", code, message)
    except RuntimeError as exc:
        if str(exc) == "not authenticated":
            return error_event("download", CODE_SESSION_EXPIRED, "登录状态已失效，请重新登录后再继续")
        return error_event("download", CODE_DOWNLOAD_FAILED, _user_message(exc, CODE_DOWNLOAD_FAILED))
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            _record_diagnostic("download", mapped, str(exc)[:500], exc=exc)
            _reset_auth_state()
        return error_event("download", mapped, _user_message(exc, mapped))


def _handle_preview_probe(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    在线预览探针：thumb/medium 拉衍生流；original 拉 ORIGINAL（灯箱按需）。

    @note 可选 dest_path 落盘。成功返回 content_type / byte_length。
    @note thumb/medium 仍不回落 ORIGINAL，避免列表误拉原片。
    """
    asset_id = str(cmd.get("asset_id", "")).strip()
    size = str(cmd.get("size", "")).strip().lower()
    dest_path = str(cmd.get("dest_path", "")).strip()

    if size not in ("thumb", "medium", "original"):
        return error_event(
            "preview_probe",
            CODE_INVALID_REQUEST,
            "预览尺寸无效",
        )
    if not asset_id:
        return error_event("preview_probe", CODE_INVALID_REQUEST, "预览参数不完整")

    if _is_mock_mode():
        mock_bytes = 12_345 if size == "thumb" else (98_765 if size == "medium" else 456_789)
        payload: dict[str, Any] = {
            "asset_id": asset_id,
            "size": size,
            "content_type": "image/jpeg",
            "byte_length": mock_bytes,
            "mock": True,
        }
        if dest_path:
            payload["dest_path"] = dest_path
        return done_event("preview_probe", **payload)

    max_bytes = PREVIEW_PROBE_MAX_BYTES[size]
    refreshed_url = False
    try:
        api = _ensure_api(
            str(cmd.get("apple_id", "")).strip(),
            str(cmd.get("session_dir", "")).strip(),
        )
        _refresh_asset_urls(api, [asset_id])
        while True:
            photo = _locate_photo_by_asset_id(api, asset_id)
            if photo is None:
                return error_event(
                    "preview_probe",
                    CODE_INVALID_REQUEST,
                    f"asset not found: {asset_id}",
                )
            try:
                if size == "original":
                    kind, _live = ipd_photos.ipd_media_kind(photo)
                    part = "video" if kind == "video" else "still"
                    response = ipd_photos.ipd_download_response_with_retry(api, photo, part)
                else:
                    response = ipd_photos.ipd_preview_response_with_retry(api, photo, size)
                byte_length, content_type = _consume_preview_stream(
                    response,
                    dest_path=dest_path,
                    max_bytes=max_bytes,
                )
                result: dict[str, Any] = {
                    "asset_id": asset_id,
                    "size": size,
                    "content_type": content_type,
                    "byte_length": byte_length,
                }
                if dest_path:
                    result["dest_path"] = dest_path
                return done_event("preview_probe", **result)
            except ValueError as exc:
                return error_event("preview_probe", CODE_INVALID_REQUEST, _user_message(exc, CODE_INVALID_REQUEST))
            except RuntimeError as exc:
                message = str(exc)
                if "preview size missing" in message or "original version missing" in message:
                    return error_event(
                        "preview_probe",
                        CODE_PREVIEW_SIZE_MISSING,
                        _user_message(exc, CODE_PREVIEW_SIZE_MISSING),
                    )
                if "preview too large" in message:
                    return error_event(
                        "preview_probe",
                        CODE_PREVIEW_TOO_LARGE,
                        _user_message(exc, CODE_PREVIEW_TOO_LARGE),
                    )
                if not refreshed_url and _is_stale_download_url_error(exc):
                    _refresh_photo_cache_on_stale_url(api, [asset_id])
                    refreshed_url = True
                    continue
                return error_event("preview_probe", CODE_DOWNLOAD_FAILED, _user_message(exc, CODE_DOWNLOAD_FAILED))
            except Exception as exc:  # noqa: BLE001
                if not refreshed_url and _is_stale_download_url_error(exc):
                    _refresh_photo_cache_on_stale_url(api, [asset_id])
                    refreshed_url = True
                    continue
                mapped = _map_download_exception(exc)
                if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
                    _record_diagnostic("preview_probe", mapped, str(exc)[:500], exc=exc)
                    _reset_auth_state()
                return error_event("preview_probe", mapped, _user_message(exc, mapped))
    except RuntimeError as exc:
        if str(exc) == "not authenticated":
            return error_event(
                "preview_probe",
                CODE_SESSION_EXPIRED,
                "登录状态已失效，请重新登录后再继续",
            )
        return error_event("preview_probe", CODE_DOWNLOAD_FAILED, _user_message(exc, CODE_DOWNLOAD_FAILED))
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            _record_diagnostic("preview_probe", mapped, str(exc)[:500], exc=exc)
            _reset_auth_state()
        return error_event("preview_probe", mapped, _user_message(exc, mapped))


def _handle_download_batch(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    批量并行 download（P1 并发）。

    @note sidecar 内 ThreadPoolExecutor；Rust 仍单进程单 sidecar 会话。
    """
    raw_items = cmd.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        return error_event("download_batch", CODE_INVALID_REQUEST, "没有可下载的照片")

    concurrency = min(3, max(1, int(cmd.get("concurrency", 1))))
    items = [item for item in raw_items if isinstance(item, dict)]

    if _is_mock_mode():
        mock_results = [
            {
                "row_id": item.get("row_id"),
                "asset_id": item.get("asset_id"),
                "part": item.get("part"),
                "ok": True,
                "mock": True,
            }
            for item in items
        ]
        return done_event("download_batch", results=mock_results)

    try:
        api = _ensure_api(
            str(cmd.get("apple_id", "")).strip(),
            str(cmd.get("session_dir", "")).strip(),
        )
    except RuntimeError as exc:
        if str(exc) == "not authenticated":
            return error_event("download_batch", CODE_SESSION_EXPIRED, "登录状态已失效，请重新登录后再继续")
        return error_event("download_batch", CODE_DOWNLOAD_FAILED, _user_message(exc, CODE_DOWNLOAD_FAILED))

    view = str(cmd.get("view", "library")).strip()
    try:
        _ensure_batch_download_assets(api, items)
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        diagnostic = _record_diagnostic("download_batch", mapped, str(exc)[:500], exc=exc)
        if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            _reset_auth_state()
        return error_event("download_batch", mapped, _user_message(exc, mapped), diagnostic=diagnostic or None)

    results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        futures = [pool.submit(_execute_download_item, api, item) for item in items]
        for future in as_completed(futures):
            results.append(future.result())

    if any(r.get("code") in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED) for r in results):
        auth_hit = next(
            r for r in results if r.get("code") in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED)
        )
        _record_diagnostic(
            "download_batch",
            str(auth_hit.get("code") or CODE_SESSION_EXPIRED),
            str(auth_hit.get("message") or "download auth failure"),
        )
        _reset_auth_state()

    results.sort(key=lambda r: (r.get("row_id") is None, r.get("row_id") or 0))
    return done_event("download_batch", results=results)


def _handle_auth(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    处理 auth 命令。

    @note 非 mock 走 pyicloud 登录并复用 session_dir；如需 2FA，则返回 need_2fa，等待显式 auth_2fa。
    """
    apple_id = str(cmd.get("apple_id", "")).strip()
    session_dir = str(cmd.get("session_dir", "")).strip()
    # 明确读取但不输出 password，避免日志泄漏凭据。
    password = str(cmd.get("password", ""))

    if _is_mock_mode():
        return done_event("auth", mock=True)
    if not apple_id or not session_dir:
        return error_event("auth", CODE_INVALID_REQUEST, "请先填写 Apple ID")

    if (
        _AUTH_STATE.api is not None
        and _AUTH_STATE.apple_id == apple_id
        and _AUTH_STATE.session_dir == session_dir
    ):
        if _is_fully_authenticated(_AUTH_STATE.api):
            _AUTH_STATE.waiting_2fa = False
            _record_auth_success("auth", "auth session reused")
            return done_event("auth", reused=True)
        if _AUTH_STATE.waiting_2fa:
            # 已有 pending challenge：不再 request_2fa，避免 iPhone 重复弹窗
            return _attach_challenge_diagnostic(
                _need_2fa_response(_AUTH_STATE.api, "auth"),
                _AUTH_STATE.api,
                "auth",
            )
        return _finalize_auth_or_need_2fa(_AUTH_STATE.api, "auth")

    if _AUTH_STATE.api is not None and _AUTH_STATE.apple_id.strip() != apple_id:
        _reset_auth_state()

    Path(session_dir).mkdir(parents=True, exist_ok=True)
    icloud_domain = _resolve_icloud_domain(cmd, session_dir, apple_id)

    api: Any | None = None
    try:
        api = _build_api(
            apple_id=apple_id,
            password=password,
            session_dir=session_dir,
            icloud_domain=icloud_domain,
        )
        _AUTH_STATE.api = api
        _AUTH_STATE.apple_id = apple_id
        _AUTH_STATE.session_dir = session_dir
        _AUTH_STATE.icloud_domain = ipd_auth.api_domain(api)

        if _is_fully_authenticated(api):
            _AUTH_STATE.waiting_2fa = False
            _AUTH_STATE.mfa_delivery_kicked_off = False
            _AUTH_STATE.delivery_method = ""
            _clear_mfa_kickoff_marker()
            _record_auth_success("auth", "password login completed; session ready", api=api)
            return done_event("auth")

        if _mfa_still_required(api) or not _has_webauth_token(api):
            return _finalize_auth_or_need_2fa(api, "auth")

        _AUTH_STATE.waiting_2fa = False
        _record_auth_success("auth", "auth completed without additional 2FA", api=api)
        return done_event("auth")
    except Exception as exc:  # noqa: BLE001
        if isinstance(exc, ipd_auth.IcloudIncompleteAuthError) or ipd_auth._is_dsinfo_key_error(exc):
            if session_dir and apple_id:
                ipd_auth.clear_session_artifacts(session_dir, apple_id)
            _reset_auth_state()
            return _auth_error(
                "auth",
                CODE_SESSION_EXPIRED,
                "登录会话已损坏或不完整（旧版缓存不兼容），请退出登录后重新输入密码",
                stage="auth",
                exc=exc,
                apple_id=apple_id,
                session_dir=session_dir,
            )
        if isinstance(exc, ipd_auth.IcloudSrpInitError) or ipd_auth._is_srp_init_field_error(exc):
            if session_dir and apple_id:
                ipd_auth.clear_session_artifacts(session_dir, apple_id)
            _reset_auth_state()
            return _auth_error(
                "auth",
                CODE_AUTH_FAILED,
                "Apple 暂时拒绝登录初始化，请稍后再试",
                stage="auth",
                exc=exc,
                apple_id=apple_id,
                session_dir=session_dir,
            )
        if _is_2fa_required_exception(exc):
            # pyicloud 可能在构造/鉴权阶段直接抛 2SA 异常而非设置 requires_2fa 标志。
            if api is not None:
                _AUTH_STATE.api = api
                _AUTH_STATE.apple_id = apple_id
                _AUTH_STATE.session_dir = session_dir
                return _finalize_auth_or_need_2fa(api, "auth")

        # 密码错误 / 网络失败等：清盘，避免伪 session 被当成已登录
        if session_dir and apple_id:
            ipd_auth.clear_session_artifacts(session_dir, apple_id)
        _reset_auth_state()
        code = _map_exception(exc)
        # 用户文案禁止带 Python 异常链；cause 仍写入 diagnostic.exceptionDetail
        message = _user_message(exc, code)
        if ipd_auth._is_dsinfo_key_error(exc) or isinstance(exc, ipd_auth.IcloudIncompleteAuthError):
            message = "登录会话已损坏或不完整（旧版缓存不兼容），请退出登录后重新输入密码"
        elif isinstance(exc, ipd_auth.IcloudDomainMismatchError):
            message = str(exc)
        elif ipd_auth.is_domain_mismatch_exception(exc):
            required = ipd_auth.parse_required_domain(exc) or "cn"
            message = ipd_auth.format_domain_mismatch_message(icloud_domain, required)
        return _auth_error(
            "auth",
            code,
            message,
            stage="auth",
            exc=exc,
            apple_id=apple_id,
            session_dir=session_dir,
        )


def _handle_auth_2fa(cmd: dict[str, Any]) -> dict[str, Any]:
    """处理 auth_2fa 命令。"""
    code = str(cmd.get("code", "")).strip()
    if _is_mock_mode():
        return done_event("auth_2fa", mock=True)
    if _AUTH_STATE.api is None or not _AUTH_STATE.waiting_2fa:
        return _auth_error(
            "auth_2fa",
            CODE_SESSION_EXPIRED,
            "二次验证已失效（无 pending challenge），请退出后重新登录一次（勿连点）",
            stage="auth_2fa",
        )

    delivery_method = _AUTH_STATE.delivery_method or _two_factor_delivery_method(_AUTH_STATE.api)

    try:
        if code:
            if not _submit_2fa_code(_AUTH_STATE.api, code, delivery_method):
                # 禁止自动再推送；需要新码由用户点「重发验证码」；pending 保留可重试
                return _auth_error(
                    "auth_2fa",
                    CODE_AUTH_FAILED,
                    _auth_2fa_failure_message(),
                    stage="auth_2fa",
                )
        elif delivery_method == "trusted_device":
            if not _poll_trusted_device_completion(_AUTH_STATE.api):
                return _auth_error(
                    "auth_2fa",
                    CODE_AUTH_FAILED,
                    "受信任设备确认超时；请在设备上点「允许」后重试",
                    stage="auth_2fa",
                )
        else:
            return _auth_error(
                "auth_2fa",
                CODE_INVALID_REQUEST,
                "请输入 6 位验证码",
                stage="auth_2fa",
            )

        if not _is_fully_authenticated(_AUTH_STATE.api):
            return _auth_error(
                "auth_2fa",
                CODE_AUTH_FAILED,
                "验证码已接受但 Photos session 未就绪；请在 iPhone 上重新点「允许」并尽快输入新验证码",
                stage="auth_2fa",
            )

        _persist_session_cookies(_AUTH_STATE.api)
        _AUTH_STATE.waiting_2fa = False
        _AUTH_STATE.mfa_delivery_kicked_off = False
        _AUTH_STATE.delivery_method = ""
        _clear_mfa_kickoff_marker()
        _record_auth_success("auth_2fa", "2FA completed; session ready")
        return done_event("auth_2fa", delivery_method=delivery_method)
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        # 先组 diagnostic（仍含 waiting2fa），再决定是否清盘，避免误报 NO_PENDING_2FA
        if mapped == CODE_RATE_LIMITED or _is_mfa_rate_limited(exc):
            mapped = CODE_RATE_LIMITED
            message = (
                "验证码请求过于频繁或已被临时锁定；请停止在本工具内重试，"
                "等待数小时后再登录（请勿连点登录/重发）"
            )
            should_reset = True
        elif mapped == CODE_SESSION_EXPIRED and _is_2fa_validate_soft_failure(exc):
            mapped = CODE_AUTH_FAILED
            message = _auth_2fa_failure_message()
            should_reset = False
        elif mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            message = _user_message(exc, mapped)
            should_reset = True
        else:
            message = _user_message(exc, mapped)
            should_reset = False
        event = _auth_error("auth_2fa", mapped, message, stage="auth_2fa", exc=exc)
        if should_reset:
            _reset_auth_state()
        return event


def _handle_auth_2fa_resend(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    用户显式重发 2FA：仅 pending challenge 时 PUT 一次。

    @note 禁止在 auth_2fa 失败路径自动调用；同步 / auth_probe 永不走此命令。
    """
    if _is_mock_mode():
        return done_event("auth_2fa_resend", mock=True, resent=True)
    if _AUTH_STATE.api is None or not _AUTH_STATE.waiting_2fa:
        return _auth_error(
            "auth_2fa_resend",
            CODE_SESSION_EXPIRED,
            "二次验证已失效（无 pending challenge），请退出后重新登录一次（勿连点）",
            stage="auth_2fa_resend",
        )
    try:
        _kickoff_mfa_delivery(_AUTH_STATE.api, force=True)
        method = _AUTH_STATE.delivery_method or _two_factor_delivery_method(_AUTH_STATE.api)
        if method and method != "unknown":
            _AUTH_STATE.delivery_method = method
        return done_event(
            "auth_2fa_resend",
            resent=True,
            delivery_method=_AUTH_STATE.delivery_method or "unknown",
            kickoff_path=_AUTH_STATE.last_kickoff_path,
        )
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        return _auth_error(
            "auth_2fa_resend",
            mapped,
            _user_message(exc, mapped),
            stage="auth_2fa_resend",
            exc=exc,
        )


def _handle_auth_diagnostic(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    返回最近一次认证诊断（无需再次登录、不触发 Apple API）。

    @note 优先读请求 session_dir 落盘文件；内存态仅在同目录时 fallback。
    """
    session_dir = str(cmd.get("session_dir", "")).strip() or _AUTH_STATE.session_dir
    diagnostic: dict[str, Any] | None = None
    if session_dir:
        diagnostic = auth_diag.load_auth_diagnostic_from_disk(session_dir)
    if diagnostic is None and (
        not session_dir or session_dir == _AUTH_STATE.session_dir.strip()
    ):
        diagnostic = auth_diag.get_last_auth_diagnostic()
    if diagnostic is None:
        diagnostic = {
            "stage": "auth_diagnostic",
            "code": "no_data",
            "message": "尚无认证诊断记录；请先尝试登录或提交验证码",
        }
    return done_event("auth_diagnostic", diagnostic=diagnostic)


def _handle_auth_probe(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    探测 session 是否可用于 catalog/download（不发送密码、不触发 SRP 重登）。

    @note 供 start_job / resume 前置检查；符合设计铁律「之后全程靠 session」。
    """
    apple_id = str(cmd.get("apple_id", "")).strip()
    session_dir = str(cmd.get("session_dir", "")).strip()

    if _is_mock_mode():
        return done_event("auth_probe", mock=True)

    if not apple_id or not session_dir:
        return error_event("auth_probe", CODE_INVALID_REQUEST, "请先填写 Apple ID")

    icloud_domain = _resolve_icloud_domain(cmd, session_dir, apple_id)

    if (
        _AUTH_STATE.api is not None
        and _AUTH_STATE.apple_id == apple_id
        and _AUTH_STATE.session_dir == session_dir
    ):
        api = _AUTH_STATE.api
    else:
        if _AUTH_STATE.api is not None and _AUTH_STATE.apple_id.strip() != apple_id:
            _reset_auth_state()
        try:
            api = _build_api(
                apple_id=apple_id,
                password="",
                session_dir=session_dir,
                icloud_domain=icloud_domain,
            )
            _AUTH_STATE.api = api
            _AUTH_STATE.apple_id = apple_id
            _AUTH_STATE.session_dir = session_dir
            _AUTH_STATE.icloud_domain = ipd_auth.api_domain(api)
        except Exception as exc:  # noqa: BLE001
            # 冷启动 / 网络抖动也会进这里；清盘会让「重启即退出」
            code = _map_exception(exc)
            _reset_auth_state()
            diagnostic = _record_diagnostic(
                "auth_probe",
                code,
                str(exc)[:500],
                exc=exc,
                apple_id=apple_id,
                session_dir=session_dir,
            )
            return error_event(
                "auth_probe",
                code,
                _user_message(exc, code),
                diagnostic=diagnostic or None,
            )

    if _is_fully_authenticated(api):
        _AUTH_STATE.waiting_2fa = False
        _record_auth_success("auth_probe", "session valid for catalog/download", api=api)
        return done_event("auth_probe", has_webauth=True)

    if _mfa_still_required(api) or _AUTH_STATE.waiting_2fa:
        return _finalize_auth_or_need_2fa(api, "auth_probe", kickoff_delivery=False)

    # 不在 probe 清盘：sidecar 刚重启时 cookie 尚未判为 WEBAUTH 也会进这里
    _reset_auth_state()
    diagnostic = _record_diagnostic(
        "auth_probe",
        CODE_SESSION_EXPIRED,
        "session invalid or expired; explicit login required",
        apple_id=apple_id,
        session_dir=session_dir,
        api=None,
    )
    return error_event(
        "auth_probe",
        CODE_SESSION_EXPIRED,
        "session invalid or expired; explicit login required",
        diagnostic=diagnostic or None,
    )


def _handle_logout(_cmd: dict[str, Any]) -> dict[str, Any]:
    """清空进程内认证态；宿主换号 / 登出时调用。"""
    _record_diagnostic("logout", "logout", "sidecar auth state cleared")
    _reset_auth_state()
    return done_event("logout")


def _validate_catalog_items(items: list[dict[str, Any]], view: str) -> tuple[bool, str]:
    """
    校验目录数据排序关键字段与 Live 强绑定字段。

    @returns (is_valid, error_code)
    """
    sort_field = "capture_at" if view == "library" else "added_at"
    for item in items:
        if item.get(sort_field) in (None, ""):
            return False, CODE_CATALOG_SORT_MISSING
        if item.get("media_kind") == "live" and not item.get("live_pair_id"):
            return False, CODE_LIVE_BIND_MISSING
    return True, ""


def _parse_bool_flag(cmd: dict[str, Any], key: str) -> bool:
    raw = cmd.get(key)
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        return raw.strip().lower() in ("1", "true", "yes", "on")
    return False


def _parse_include_hidden(cmd: dict[str, Any]) -> bool:
    """是否合并 Hidden 相册枚举（仅 view=library 时生效）。"""
    return _parse_bool_flag(cmd, "include_hidden")


def _parse_include_shared_library(cmd: dict[str, Any]) -> bool:
    """是否合并 Shared Photo Library 枚举（仅 view=library 时生效）。"""
    return _parse_bool_flag(cmd, "include_shared_library")


def _merge_catalog_sources(group: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """合并同 asset_id 多枚举来源，去重 catalog_sources。"""
    seen: set[tuple[str, str, str]] = set()
    out: list[dict[str, Any]] = []
    for item in group:
        sources = item.get("catalog_sources")
        if not isinstance(sources, list):
            continue
        for src in sources:
            if not isinstance(src, dict):
                continue
            key = (
                str(src.get("catalog_scope") or "").strip().lower(),
                str(src.get("library_type") or "").strip().lower(),
                str(src.get("library_zone") or "").strip(),
            )
            if key in seen:
                continue
            seen.add(key)
            out.append(
                {
                    "catalog_scope": src.get("catalog_scope"),
                    "library_type": src.get("library_type"),
                    "library_zone": src.get("library_zone"),
                }
            )
    return out


def _seen_in_primary_sync_from_sources(sources: list[dict[str, Any]]) -> bool:
    """本次 catalog 是否在 PrimarySync（photos.all / library+PrimarySync）出现过。"""
    for src in sources:
        scope = str(src.get("catalog_scope") or "library").strip().lower()
        zone = str(src.get("library_zone") or "PrimarySync").strip()
        if scope == "library" and zone in ("", "PrimarySync"):
            return True
    return False


def _dedupe_catalog_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """同 asset_id 多 scope 冲突时保留 shared > hidden > library，并合并研判字段。"""
    priority = {"shared": 3, "hidden": 2, "library": 1}
    for item in items:
        if not isinstance(item.get("catalog_sources"), list) or not item["catalog_sources"]:
            item["catalog_sources"] = [
                {
                    "catalog_scope": item.get("catalog_scope", "library"),
                    "library_type": item.get("library_type", "private"),
                    "library_zone": item.get("library_zone", "PrimarySync"),
                }
            ]
    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in items:
        asset_id = str(item.get("asset_id", "")).strip()
        if not asset_id:
            continue
        grouped.setdefault(asset_id, []).append(item)

    out: list[dict[str, Any]] = []
    for group in grouped.values():
        winner = max(
            group,
            key=lambda i: priority.get(
                str(i.get("catalog_scope") or "library").strip().lower(), 0
            ),
        )
        merged = dict(winner)
        sources = _merge_catalog_sources(group)
        if sources:
            merged["catalog_sources"] = sources
            merged["seen_in_primary_sync"] = _seen_in_primary_sync_from_sources(sources)
        else:
            merged["seen_in_primary_sync"] = False

        if not merged.get("zone_owner_record_name"):
            for item in group:
                zone_owner = str(item.get("zone_owner_record_name") or "").strip()
                if zone_owner:
                    merged["zone_owner_record_name"] = zone_owner
                    break

        contrib_seen: set[str] = set()
        merged_contributors: list[str] = []
        for item in group:
            raw = item.get("contributors")
            if not isinstance(raw, list):
                continue
            for name in raw:
                s = str(name or "").strip()
                if not s or s in contrib_seen:
                    continue
                contrib_seen.add(s)
                merged_contributors.append(s)
        if merged_contributors:
            merged["contributors"] = merged_contributors
            merged["contributed_by"] = merged_contributors[0]
        out.append(merged)
    return out


def _collect_catalog_items(
    api: Any,
    view: str,
    include_hidden: bool,
    include_shared_library: bool,
) -> list[dict[str, Any]]:
    """
    按 view 枚举图库；library 时可追加 Hidden / Shared Library（多枚举、单响应）。
    @note Hidden 与 library 在 CloudKit 为互斥查询，无法一次参数拉全。
    """
    items = [
        _catalog_item_from_photo(photo, view, "library", "private", "PrimarySync")
        for photo in _iter_view_assets(api, view)
    ]
    if include_hidden and view == "library":
        items.extend(
            _catalog_item_from_photo(photo, "library", "hidden", "private", "PrimarySync")
            for photo in _iter_hidden_assets(api)
        )
    if include_shared_library and view == "library":
        for zone_name, library_type, photo, zone_owner in _iter_shared_library_assets(api):
            items.append(
                _catalog_item_from_photo(
                    photo,
                    "library",
                    "shared",
                    library_type,
                    zone_name,
                    zone_owner_record_name=zone_owner,
                )
            )
    return _dedupe_catalog_items(items)


def _handle_catalog(cmd: dict[str, Any]) -> dict[str, Any]:
    """
    处理 catalog 命令。

    @note 目录结果事件风格锁定为单个 done：{"type":"done","cmd":"catalog","items":[...]}。
    """
    view = str(cmd.get("view", "")).strip()
    if view not in CATALOG_VIEWS:
        return error_event("catalog", CODE_INVALID_REQUEST, "图库视图无效")

    include_hidden = _parse_include_hidden(cmd) and view == "library"
    include_shared_library = _parse_include_shared_library(cmd) and view == "library"

    cloudkit_user_record_id: str | None = None
    try:
        if _is_mock_mode():
            items = [dict(item) for item in MOCK_CATALOG_ITEMS]
            if include_hidden:
                items.extend(dict(item) for item in MOCK_HIDDEN_CATALOG_ITEMS)
            if include_shared_library:
                items.extend(dict(item) for item in MOCK_SHARED_CATALOG_ITEMS)
            items = _dedupe_catalog_items(items)
        else:
            api = _ensure_api(
                str(cmd.get("apple_id", "")).strip(),
                str(cmd.get("session_dir", "")).strip(),
            )
            items = _collect_catalog_items(api, view, include_hidden, include_shared_library)
            photos = getattr(api, "photos", None)
            if photos is not None:
                cloudkit_user_record_id = ipd_photos.cloudkit_user_record_name_from_photos(photos)

        ok, err_code = _validate_catalog_items(items, view)
        if not ok:
            return error_event("catalog", err_code, "图库数据校验失败，请稍后重试")
        if not _is_mock_mode():
            scope_bits = []
            if include_hidden:
                scope_bits.append("hidden")
            if include_shared_library:
                scope_bits.append("shared")
            scope_note = f" +{'+'.join(scope_bits)}" if scope_bits else ""
            shared_n = sum(1 for i in items if str(i.get("catalog_scope") or "") == "shared")
            hidden_n = sum(1 for i in items if str(i.get("catalog_scope") or "") == "hidden")
            shared_zones = sorted(
                {
                    str(i.get("library_zone") or "").strip()
                    for i in items
                    if str(i.get("catalog_scope") or "") == "shared"
                    and str(i.get("library_zone") or "").strip()
                }
            )
            zones_note = f" zones={','.join(shared_zones)}" if shared_zones else " zones=none"
            _record_auth_success(
                "catalog",
                f"catalog completed: {len(items)} items "
                f"(view={view}{scope_note}; hidden={hidden_n} shared={shared_n}{zones_note})",
            )
        extra: dict[str, Any] = {"items": items}
        if cloudkit_user_record_id:
            extra["cloudkit_user_record_id"] = cloudkit_user_record_id
        return done_event("catalog", **extra)
    except CatalogSortMissingError as exc:
        return error_event("catalog", CODE_CATALOG_SORT_MISSING, _user_message(exc, CODE_CATALOG_SORT_MISSING))
    except LiveBindMissingError as exc:
        return error_event("catalog", CODE_LIVE_BIND_MISSING, _user_message(exc, CODE_LIVE_BIND_MISSING))
    except RuntimeError as exc:
        if str(exc) == "not authenticated":
            return error_event("catalog", CODE_SESSION_EXPIRED, "登录状态已失效，请重新登录后再继续")
        return error_event("catalog", CODE_AUTH_FAILED, _user_message(exc, CODE_AUTH_FAILED))
    except Exception as exc:  # noqa: BLE001
        mapped = _map_exception(exc)
        diagnostic = _record_diagnostic("catalog", mapped, str(exc)[:500], exc=exc)
        if mapped in (CODE_SESSION_EXPIRED, CODE_ACCOUNT_LOCKED):
            _reset_auth_state()
        return error_event("catalog", mapped, _user_message(exc, mapped), diagnostic=diagnostic or None)


def _handle_vendor_probe(_cmd: dict[str, Any]) -> dict[str, Any]:
    """验证 PyInstaller 包内 pyicloud_ipd / vendor 可被加载（构建冒烟用）。"""
    from icloudAuth import load_service_class

    service_cls = load_service_class()
    return {"type": "vendor_probe", "ok": True, "service": service_cls.__name__}


def _dispatch(cmd: dict[str, Any]) -> dict[str, Any]:
    """按 cmd 路由到对应处理器。"""
    name = str(cmd.get("cmd", "")).strip()
    if name and name != "version":
        _LOG.info("cmd=%s", name)
    if name == "version":
        return version_event()
    if name == "vendor_probe":
        return _handle_vendor_probe(cmd)
    if name == "auth":
        return _handle_auth(cmd)
    if name == "auth_probe":
        return _handle_auth_probe(cmd)
    if name == "auth_diagnostic":
        return _handle_auth_diagnostic(cmd)
    if name == "auth_2fa":
        return _handle_auth_2fa(cmd)
    if name == "auth_2fa_resend":
        return _handle_auth_2fa_resend(cmd)
    if name == "logout":
        return _handle_logout(cmd)
    if name == "catalog":
        return _handle_catalog(cmd)
    if name == "download":
        return _handle_download(cmd)
    if name == "download_batch":
        return _handle_download_batch(cmd)
    if name == "preview_probe":
        return _handle_preview_probe(cmd)
    if name == "delete_assets":
        return _handle_delete_assets(cmd)
    return error_event(name or "unknown", CODE_INVALID_REQUEST, "不支持的操作")


def run() -> int:
    """
    sidecar 主循环：逐行读命令，逐行写事件。

    @returns 进程退出码；正常处理到 EOF 返回 0。
    @note stdin 必须按 UTF-8 读：Windows 管道默认 GBK 会把 dest_path 里的中文路径写错文件名。
    """
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            cmd = _read_cmd(line)
            event = _dispatch(cmd)
            event_type = str(event.get("type") or "")
            if event_type == "error":
                _LOG.error(
                    "cmd=%s code=%s message=%s",
                    event.get("cmd") or cmd.get("cmd"),
                    event.get("code"),
                    str(event.get("message") or "")[:300],
                )
        except Exception as exc:  # noqa: BLE001
            _LOG.exception("dispatch failed: %s", str(exc)[:300])
            mapped = _map_exception(exc)
            event = error_event("unknown", mapped, _user_message(exc, mapped))
        try:
            _write_event(event)
        except Exception as exc:  # noqa: BLE001
            # 二次兜底：写 stdout 仍失败时尽量输出 ASCII 错误行
            fallback = error_event("unknown", "sidecar_crashed", "下载引擎异常退出，请重新登录后继续")
            sys.stdout.buffer.write(
                (json.dumps(fallback, ensure_ascii=True) + "\n").encode("ascii", errors="replace")
            )
            sys.stdout.buffer.flush()
    return 0


def _configure_logging() -> None:
    """把 sidecar 运行日志打到 stderr，供宿主转入主日志文件。"""
    logging.basicConfig(
        stream=sys.stderr,
        level=logging.INFO,
        format="%(levelname)s %(name)s: %(message)s",
    )


if __name__ == "__main__":
    _configure_stdio_utf8()
    _configure_logging()
    raise SystemExit(run())
