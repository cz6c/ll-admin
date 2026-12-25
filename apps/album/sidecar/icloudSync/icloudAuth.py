#!/usr/bin/env python3
"""
iCloud 认证适配层（icloudpd / pyicloud_ipd）

职责：
- 构造 pyicloud_ipd.PyiCloudService（与 icloudpd authentication.py 同源）。
- 对齐 icloudpd request_2fa：trigger_push_notification → validate_2fa_code / SMS 路径。
- 提供 session 快照、WEBAUTH 检测，供 agent 与 authDiagnostic 复用。

适用：sidecar agent.py；Mock 模式不 import 本模块。
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Callable

ICLOUDPD_VENDOR_TAG = "1.32.3"
ICLOUDPD_VENDOR_DIR = "icloud_photos_downloader-1.32.3"
# 产品仅支持中国大陆 iCloud（icloud.com.cn）；国际区 com 不再作为可选根域
DEFAULT_ICLOUD_DOMAIN = "cn"
SUPPORTED_ICLOUD_DOMAINS = ("cn",)


def _sidecar_root() -> Path:
    """
    sidecar 根目录：开发态为源码目录；PyInstaller onefile 为 _MEIPASS 解压目录。

    @note frozen 时 __file__ 指向临时目录，vendor/ 未必存在；优先走已打入包的 pyicloud_ipd。
    """
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        return Path(meipass)
    return Path(__file__).resolve().parent


def _ensure_vendor_path() -> None:
    """
    将 vendored icloudpd src 加入 sys.path（含 pyicloud_ipd + foundation）。

    @note PyInstaller 已通过 collect-submodules 打入时直接 import；开发态回退 vendor/ 目录。
    """
    try:
        import pyicloud_ipd.base  # type: ignore  # noqa: F401
        return
    except ImportError:
        pass

    vendor_src = _sidecar_root() / "vendor" / ICLOUDPD_VENDOR_DIR / "src"
    if not vendor_src.is_dir():
        raise RuntimeError(
            f"icloudpd vendor missing at {vendor_src}; run build.ps1 or extract v{ICLOUDPD_VENDOR_TAG} zip"
        )
    path = str(vendor_src)
    if path not in sys.path:
        sys.path.insert(0, path)


def load_service_class() -> type[Any]:
    """延迟导入 pyicloud_ipd.PyiCloudService。"""
    _ensure_vendor_path()
    try:
        from pyicloud_ipd.base import PyiCloudService  # type: ignore
    except Exception as exc:
        raise RuntimeError(f"pyicloud_ipd import failed: {exc}") from exc
    return PyiCloudService


def load_connection_exception_class() -> type[BaseException]:
    """延迟导入 PyiCloudConnectionException（domain 不匹配时抛出）。"""
    _ensure_vendor_path()
    from pyicloud_ipd.exceptions import PyiCloudConnectionException  # type: ignore

    return PyiCloudConnectionException


class IcloudIncompleteAuthError(RuntimeError):
    """
    accountLogin / validate 后缺少 dsInfo（常见于旧 pyicloud 半成品 session）。

    @note agent 应引导用户退出登录后重新输入密码，而非重复点登录。
    """


class IcloudDomainMismatchError(RuntimeError):
    """
    Apple 账号根域与本产品支持的中国大陆区不一致。

    @note 常见于国际区 Apple ID；勿静默换到 com 重试。
    """

    def __init__(self, selected: str, required: str | None = None) -> None:
        self.selected = selected.strip().lower() or DEFAULT_ICLOUD_DOMAIN
        self.required = (required or "com").strip().lower()
        super().__init__(format_domain_mismatch_message(self.selected, self.required))


class IcloudSrpInitError(RuntimeError):
    """
    Apple 拒绝 signin/init，或成功响应缺少 SRP 字段。

    @note vendor 1.32.3 只把 401 当拒绝，其它拒绝会 KeyError('salt') 直接甩给用户。
    """


# vendor _authenticate_srp 在 init 成功体上直接取这些键
_SRP_INIT_FIELDS = ("salt", "b", "c", "iteration", "protocol")


def format_domain_mismatch_message(selected: str, required: str) -> str:
    """根域不匹配时的用户文案（产品仅 cn）。"""
    _ = selected
    required_norm = required.strip().lower()
    if required_norm == "com":
        return "本产品仅支持中国大陆 Apple ID（icloud.com.cn），国际区账号无法登录"
    return "该 Apple ID 与中国大陆 iCloud（icloud.com.cn）不匹配，无法登录"


def normalize_icloud_domain(raw: Any) -> str | None:
    """
    规整 iCloud 根域参数。

    @returns `cn`（显式或兼容传入）/ None（未指定）
    @note 历史 `com` 与其它非法值一律视为未指定，由调用方回退到 DEFAULT（cn）。
    """
    value = str(raw or "").strip().lower()
    if not value:
        return None
    if value == "cn":
        return "cn"
    # com / 其它：不认作合法域，避免继续打国际节点
    return None


def _session_file_stem(apple_id: str) -> str:
    """与 pyicloud_ipd 一致的 session / cookiejar 文件名 stem。"""
    return "".join(c for c in apple_id.strip() if re.match(r"\w", c))


def session_artifact_paths(session_dir: str, apple_id: str) -> tuple[Path, Path]:
    """返回 (cookiejar_path, session_json_path)。"""
    stem = _session_file_stem(apple_id)
    base = Path(session_dir)
    return base / stem, base / f"{stem}.session"


def clear_session_artifacts(session_dir: str, apple_id: str, *, include_cookies: bool = True) -> None:
    """
    删除指定 Apple ID 的落盘 session / cookiejar。

    @note 从 pyicloud 2.x 迁移到 pyicloud_ipd 时，旧 token 可能触发 authenticate() 内 KeyError('dsInfo')。
    """
    cookiejar_path, session_path = session_artifact_paths(session_dir, apple_id)
    targets = [session_path]
    if include_cookies:
        targets.append(cookiejar_path)
    for target in targets:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass


def domain_hint_path(session_dir: str, apple_id: str) -> Path:
    """落盘的 iCloud 根域偏好（com / cn）。"""
    stem = _session_file_stem(apple_id)
    return Path(session_dir) / f"{stem}.icloud-domain"


def load_domain_hint(session_dir: str, apple_id: str) -> str | None:
    """
    读取上次成功登录使用的 iCloud 域。

    @returns `cn` / None（含历史 com 落盘，一律忽略）
    """
    path = domain_hint_path(session_dir, apple_id)
    try:
        value = path.read_text(encoding="utf-8").strip().lower()
    except OSError:
        return None
    return value if value in SUPPORTED_ICLOUD_DOMAINS else None


def save_domain_hint(session_dir: str, apple_id: str, domain: str) -> None:
    """持久化账号对应的 iCloud 根域（仅 cn）。"""
    normalized = domain.strip().lower()
    if normalized not in SUPPORTED_ICLOUD_DOMAINS:
        return
    path = domain_hint_path(session_dir, apple_id)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(normalized, encoding="utf-8")
    except OSError:
        pass


def parse_required_domain(exc: BaseException) -> str | None:
    """
    从 PyiCloudConnectionException 解析 Apple 要求的根域。

    @note 典型消息：Apple insists on using iCloud.com.cn for your request.
    @note 禁止仅因 URL 含 icloud.com.cn 就判区域错误（连接失败文案也会带该域名）。
    """
    msg = str(exc).lower()
    insists_cn = (
        "insists on using icloud.com.cn" in msg
        or ("icloud.com.cn" in msg and "domain parameter" in msg)
        or ("icloud.com.cn" in msg and "please use" in msg)
    )
    if insists_cn:
        return "cn"
    insists_com = (
        "insists on using icloud.com" in msg
        and "icloud.com.cn" not in msg
        and ("domain parameter" in msg or "please use" in msg)
    )
    if insists_com:
        return "com"
    if "domain" in msg and " cn" in f" {msg}" and "parameter" in msg:
        return "cn"
    return None


def is_domain_mismatch_exception(exc: BaseException) -> bool:
    """是否为 iCloud 根域不匹配（产品仅 cn；国际账号会映射 domain_mismatch）。"""
    if parse_required_domain(exc) is not None:
        return True
    try:
        conn_exc = load_connection_exception_class()
        if isinstance(exc, conn_exc):
            return "domain parameter" in str(exc).lower()
    except Exception:
        pass
    return type(exc).__name__ == "PyiCloudConnectionException"


def build_domain_attempt_order(session_dir: str, apple_id: str) -> list[str]:
    """构造 domain 尝试顺序：仅中国大陆 cn。"""
    _ = session_dir, apple_id
    return [DEFAULT_ICLOUD_DOMAIN]


def api_domain(api: Any) -> str:
    """读取 PyiCloudService 当前使用的根域。"""
    value = str(getattr(api, "domain", DEFAULT_ICLOUD_DOMAIN) or DEFAULT_ICLOUD_DOMAIN).lower()
    return value if value in SUPPORTED_ICLOUD_DOMAINS else DEFAULT_ICLOUD_DOMAIN


def _is_dsinfo_key_error(exc: BaseException) -> bool:
    return isinstance(exc, KeyError) and exc.args and exc.args[0] == "dsInfo"


def _is_srp_init_field_error(exc: BaseException) -> bool:
    """vendor 在 signin/init 响应上取 salt/b/c 等字段失败。"""
    return isinstance(exc, KeyError) and bool(exc.args) and exc.args[0] in _SRP_INIT_FIELDS


def _looks_technical_error_text(msg: str) -> bool:
    """是否像未翻译的异常/协议原文（不应直接展示给用户）。"""
    text = (msg or "").strip()
    if not text:
        return False
    lowered = text.lower()
    technical_markers = (
        "keyerror",
        "traceback",
        "pyicloud",
        "typeerror",
        "valueerror",
        "serviceerrors",
        "exception",
        "errno",
        "os error",
    )
    if any(marker in lowered for marker in technical_markers):
        return True
    has_chinese = any("\u4e00" <= ch <= "\u9fff" for ch in text)
    # 本产品用户文案均为中文；无中文的 sidecar/Apple/requests 原文一律不直接展示
    return not has_chinese


def user_facing_message(exc: BaseException, code: str) -> str:
    """
    把 sidecar 异常收成用户可读中文；诊断原文仍走 auth-diagnostic。

    @param code protocol 错误码，用于无可用中文时的兜底
    """
    if isinstance(exc, IcloudSrpInitError) or _is_srp_init_field_error(exc):
        return "Apple 暂时拒绝登录初始化，请稍后再试"
    if isinstance(exc, IcloudIncompleteAuthError) or _is_dsinfo_key_error(exc):
        return "登录会话已损坏或不完整（旧版缓存不兼容），请退出登录后重新输入密码"
    if isinstance(exc, IcloudDomainMismatchError):
        return str(exc)

    msg = str(exc).strip()
    lowered = msg.lower()
    exc_type = type(exc).__name__
    if exc_type == "PyiCloudFailedLoginException" or "-20101" in msg or "invalid email/password" in lowered:
        return "Apple ID 或密码不正确"
    if code == "account_locked" or "-20209" in msg:
        return "账号可能被临时锁定，请前往 Apple 官方页面解锁后再试"
    if code == "rate_limited":
        return "请求过于频繁，请稍后再试"
    if code == "network_error":
        return "无法连接 Apple iCloud，请检查网络后重试"
    if code == "session_expired":
        return "登录状态已失效，请重新登录后再继续"
    if code == "domain_mismatch":
        return "本产品仅支持中国大陆 Apple ID（icloud.com.cn），国际区账号无法登录"
    if code == "icloud_setup_incomplete":
        return "iCloud 尚未在网页端完成初始设置，请先打开 icloud.com.cn 完成照片开通"
    if msg and not _looks_technical_error_text(msg):
        return msg[:500]

    fallback = {
        "auth_failed": "登录失败，请稍后重试",
        "download_failed": "下载失败，请稍后重试",
        "delete_failed": "从 iCloud 移除失败，请稍后重试",
        "need_2fa": "登录未完成，请重新登录并完成二次验证",
        "catalog_sort_missing": "目录缺少排序字段，无法创建下载任务",
        "live_bind_missing": "Live Photo 缺少强绑定字段，无法创建下载任务",
        "invalid_request": "请求无效，请稍后重试",
        "preview_size_missing": "预览图暂不可用，请稍后重试",
        "preview_too_large": "预览图过大，无法在线查看",
        "sidecar_crashed": "下载引擎异常退出，请重新登录后继续",
    }
    return fallback.get(code, "操作失败，请稍后重试")


def _persist_session_data(api: Any) -> None:
    """将 session_data 写回 .session 文件（丢弃 stale token 时用）。"""
    session_path = getattr(api, "session_path", None)
    data = session_data(api)
    if not session_path or not isinstance(data, dict):
        return
    try:
        with open(session_path, "w", encoding="utf-8") as outfile:
            json.dump(data, outfile)
    except OSError:
        pass


def _drop_stale_session_tokens(api: Any) -> None:
    """清除 validate 路径残留的 session_token，强制走完整 SRP。"""
    data = session_data(api)
    data.pop("session_token", None)
    data.pop("trust_token", None)
    _persist_session_data(api)


def load_sidecar_service_class() -> type[Any]:
    """
    返回 sidecar 专用 PyiCloudService 子类。

    @note 修复 vendor authenticate() 在 stale session 上 KeyError('dsInfo')、以及 signin/init 缺 salt 时 KeyError 直接甩给用户的问题。
    """
    base_cls = load_service_class()

    class SidecarPyiCloudService(base_cls):  # type: ignore[misc,valid-type]
        def _authenticate_srp(self, password: str) -> None:
            """
            覆盖 vendor SRP：init 被拒或缺 salt 时立刻再试一次，仍失败则抛中文错误。

            @note Apple 对部分账号首次 signin/init 会 400/-900007 且无 salt；浏览器会马上重发。
            @note 只重试字段缺失/解码失败；401 密码错误仍走 vendor FailedLogin，避免连打登录。
            """
            last_exc: BaseException | None = None
            for attempt in range(2):
                try:
                    super()._authenticate_srp(password)
                    return
                except KeyError as exc:
                    if not _is_srp_init_field_error(exc):
                        raise
                    last_exc = exc
                except (TypeError, ValueError) as exc:
                    # init 体不是对象，或 salt 不是合法 base64
                    last_exc = exc
                if attempt == 0:
                    continue
                break
            raise IcloudSrpInitError("Apple 暂时拒绝登录初始化，请稍后再试") from last_exc

        def authenticate(self, force_refresh: bool = False) -> None:
            try:
                super().authenticate(force_refresh)
            except KeyError as exc:
                if _is_srp_init_field_error(exc):
                    raise IcloudSrpInitError("Apple 暂时拒绝登录初始化，请稍后再试") from exc
                if not _is_dsinfo_key_error(exc):
                    raise
                # validate 复用了旧 session_token，但响应缺少 dsInfo — 清 token 后重走 SRP
                if self.session_data.get("session_token") and not force_refresh:
                    _drop_stale_session_tokens(self)
                    super().authenticate(force_refresh=True)
                    return
                raise IcloudIncompleteAuthError(
                    "Apple 登录响应缺少 dsInfo（旧 session 不兼容或 2FA 未完成）"
                ) from exc

        @property
        def requires_2fa(self) -> bool:
            data = getattr(self, "data", None)
            if not isinstance(data, dict):
                return False
            ds_info = data.get("dsInfo")
            if not isinstance(ds_info, dict):
                return False
            return (
                ds_info.get("hsaVersion", 0) == 2
                and (data.get("hsaChallengeRequired", False) or not self.is_trusted_session)
                and ds_info.get("hasICloudQualifyingDevice", False)
            )

    return SidecarPyiCloudService


def build_api(
    apple_id: str,
    password: str,
    session_dir: str,
    *,
    icloud_domain: str | None = None,
    allow_domain_fallback: bool = False,
) -> Any:
    """
    创建 icloudpd PyiCloudService 客户端。

    @param icloud_domain 显式根域；仅 `cn` 生效，其它值回退默认 cn。
    @param allow_domain_fallback 保留参数兼容调用方；产品仅 cn，无跨域重试。
    @note stale session 导致 IcloudIncompleteAuthError 时会清盘并重试一次（同域内）。
    """
    _ = allow_domain_fallback
    Service = load_sidecar_service_class()
    pwd = password
    aid = apple_id.strip()

    def password_provider() -> str | None:
        return pwd or None

    domain = (
        normalize_icloud_domain(icloud_domain)
        or load_domain_hint(session_dir, aid)
        or DEFAULT_ICLOUD_DOMAIN
    )

    last_exc: Exception | None = None
    for stale_attempt in range(2):
        try:
            api = Service(
                domain,
                aid,
                password_provider,
                None,
                cookie_directory=session_dir,
            )
            save_domain_hint(session_dir, aid, domain)
            return api
        except IcloudIncompleteAuthError as exc:
            last_exc = exc
            if stale_attempt == 0:
                clear_session_artifacts(session_dir, aid)
                continue
            raise
        except Exception as exc:
            if is_domain_mismatch_exception(exc):
                required = parse_required_domain(exc) or "com"
                clear_session_artifacts(session_dir, aid)
                raise IcloudDomainMismatchError(domain, required) from exc
            raise
    if last_exc is not None:
        raise last_exc
    raise RuntimeError("build_api failed without exception")


def session_data(api: Any) -> dict[str, Any]:
    """读取 pyicloud_ipd session_data（scnt / session_token / trust_token 等）。"""
    data = getattr(api, "session_data", None)
    if isinstance(data, dict):
        return data
    session = getattr(api, "session", None)
    legacy = getattr(session, "data", None) if session is not None else None
    return legacy if isinstance(legacy, dict) else {}


def has_webauth_token(api: Any) -> bool:
    """session 是否已写入 Photos 所需的 X-APPLE-WWEBAUTH-* cookie。"""
    try:
        session = getattr(api, "session", None)
        if session is None:
            return False
        cookies = session.cookies
        getter = getattr(cookies, "get", None)
        if callable(getter):
            if getter("X-APPLE-WWEBAUTH-TOKEN") or getter("X-APPLE-WEBAUTH-TOKEN"):
                return True
        for cookie in cookies:
            name = str(getattr(cookie, "name", "") or "")
            if "WEBAUTH" in name.upper():
                return True
    except Exception:
        return False
    return False


def _safe_bool_property(api: Any, name: str) -> bool:
    """读取 pyicloud_ipd 布尔 property；KeyError('dsInfo') 时视为 MFA 未完成。"""
    try:
        return bool(getattr(api, name, False))
    except KeyError as exc:
        if _is_dsinfo_key_error(exc):
            return name == "requires_2fa"
        raise


def auth_snapshot(api: Any) -> dict[str, Any]:
    """
    pyicloud_ipd 鉴权快照（无 get_auth_status 时的等价实现）。

    @note authenticated 以 WEBAUTH + trusted_session 为准，与 agent 登录完成判定一致。
    """
    trusted = bool(getattr(api, "is_trusted_session", False))
    webauth = has_webauth_token(api)
    return {
        "authenticated": webauth and trusted,
        "trusted_session": trusted,
        "requires_2fa": _safe_bool_property(api, "requires_2fa"),
        "requires_2sa": _safe_bool_property(api, "requires_2sa"),
    }


def kickoff_2fa_push(api: Any) -> bool:
    """
    触发受信任设备 2FA 推送（icloudpd request_2fa / request_2fa_web 第一步）。

    @note 对应 pyicloud_ipd.trigger_push_notification；失败非致命。
    """
    fn = getattr(api, "trigger_push_notification", None)
    if not callable(fn):
        return False
    try:
        return bool(fn())
    except Exception:
        return False


def infer_delivery_method(api: Any, cached: str = "") -> str:
    """
    推断 2FA 投递方式。

    @note pyicloud_ipd 无 two_factor_delivery_method；icloudpd 默认 PUT 后走设备验证码。
    @returns `sms` / `trusted_device` / `unknown`
    """
    if cached.strip():
        return cached.strip()
    legacy = getattr(api, "two_factor_delivery_method", None)
    if callable(legacy):
        value = str(legacy() or "").strip()
        if value:
            return value
    try:
        phones_fn = getattr(api, "get_trusted_phone_numbers", None)
        if callable(phones_fn):
            phones = phones_fn()
            if phones:
                # 账号支持 SMS，但 icloudpd 默认仍先 PUT 设备验证；UI 按 trusted_device 引导
                return "trusted_device"
    except Exception:
        pass
    return "trusted_device"


def supports_trusted_device_bridge(api: Any) -> bool:
    """icloudpd 路径不使用 pyicloud bridge 二次推送；诊断字段保留为 False。"""
    fn = getattr(api, "_supports_trusted_device_bridge", None)
    if callable(fn):
        return bool(fn())
    return False


def submit_sms_code(api: Any, code: str, device_id: int | None) -> bool:
    """
    SMS 2FA：send_2fa_code_sms + validate_2fa_code_sms（icloudpd request_2fa SMS 分支）。

    @param device_id 为空时取第一个受信手机号。
    """
    validate_fn = getattr(api, "validate_2fa_code_sms", None)
    if not callable(validate_fn):
        return False
    resolved_id = device_id
    phones_fn = getattr(api, "get_trusted_phone_numbers", None)
    if resolved_id is None and callable(phones_fn):
        phones = phones_fn()
        if phones:
            resolved_id = int(getattr(phones[0], "id", 0) or 0) or None
    if resolved_id is None:
        return False
    send_fn = getattr(api, "send_2fa_code_sms", None)
    if callable(send_fn):
        send_fn(resolved_id)
    return bool(validate_fn(resolved_id, code))


def load_2fa_exception_classes() -> tuple[type[BaseException], ...]:
    """pyicloud_ipd 2FA/2SA 相关异常类型。"""
    _ensure_vendor_path()
    classes: list[type[BaseException]] = []
    try:
        from pyicloud_ipd.exceptions import PyiCloud2SARequiredException  # type: ignore

        classes.append(PyiCloud2SARequiredException)
    except Exception:
        pass
    for attr in ("PyiCloud2FARequiredException", "PyiCloudTwoStepAuthRequiredException"):
        try:
            module = __import__("pyicloud_ipd.exceptions", fromlist=[attr])
            exc_cls = getattr(module, attr, None)
            if isinstance(exc_cls, type) and issubclass(exc_cls, BaseException):
                classes.append(exc_cls)
        except Exception:
            pass
    return tuple(classes)


def map_api_exception(exc: BaseException, *, is_2fa_required: Callable[[BaseException], bool]) -> str | None:
    """
    将 pyicloud_ipd 异常映射为 protocol 错误码；无法识别时返回 None 交 agent 兜底。
    """
    from protocol import (
        CODE_ACCOUNT_LOCKED,
        CODE_AUTH_FAILED,
        CODE_DOMAIN_MISMATCH,
        CODE_DOWNLOAD_FAILED,
        CODE_NEED_2FA,
        CODE_NETWORK_ERROR,
        CODE_RATE_LIMITED,
        CODE_SESSION_EXPIRED,
    )

    if is_2fa_required(exc):
        return CODE_NEED_2FA

    exc_type = type(exc).__name__
    if exc_type == "IcloudIncompleteAuthError" or _is_dsinfo_key_error(exc):
        return CODE_SESSION_EXPIRED
    if exc_type == "IcloudSrpInitError" or _is_srp_init_field_error(exc):
        return CODE_AUTH_FAILED
    if exc_type == "IcloudDomainMismatchError":
        return CODE_DOMAIN_MISMATCH
    if is_domain_mismatch_exception(exc) and parse_required_domain(exc):
        return CODE_DOMAIN_MISMATCH
    msg = str(exc)
    code = str(getattr(exc, "code", "") or "")
    lowered = msg.lower()
    if exc_type in (
        "ConnectionError",
        "TimeoutError",
        "ProxyError",
        "SSLError",
        "URLError",
        "MaxRetryError",
        "NewConnectionError",
    ) or any(
        p in lowered
        for p in (
            "timed out",
            "timeout",
            "unreachable",
            "connection refused",
            "connection reset",
            "max retries exceeded",
            "failed to resolve",
            "getaddrinfo",
            "no route to host",
            "cannot connect",
        )
    ):
        return CODE_NETWORK_ERROR
    # ConnectionException 无明确区域要求时按网络失败（大陆节点连通性）
    if exc_type == "PyiCloudConnectionException" or is_domain_mismatch_exception(exc):
        return CODE_NETWORK_ERROR

    if exc_type in ("PyiCloudFailedLoginException",):
        return CODE_AUTH_FAILED
    if exc_type in ("PyiCloudFailedMFAException",):
        return CODE_AUTH_FAILED
    if exc_type in ("PyiCloudAPIResponseException",):
        if code in ("410", "404", "GONE") or "gone (410)" in msg.lower():
            return CODE_DOWNLOAD_FAILED
        if code in ("AUTHENTICATION_FAILED", "421", "450", "500"):
            return CODE_SESSION_EXPIRED
        if code == "ACCESS_DENIED":
            return CODE_RATE_LIMITED
        compact = f"{msg}\n{code}".lower().replace("_", "").replace(" ", "")
        if any(
            n in compact
            for n in (
                "toomanycodessent",
                "toomanycodesvalidated",
                "securitycodelocked",
                "securitycodecooldown",
            )
        ):
            return CODE_RATE_LIMITED
        if "Authentication required" in msg or "Invalid authentication token" in msg:
            return CODE_SESSION_EXPIRED
        # 未知 API 错勿默认 session_expired（验码/限流误清盘）
        return CODE_AUTH_FAILED
    if "-20209" in code or "-20209" in msg:
        return CODE_ACCOUNT_LOCKED
    return None
