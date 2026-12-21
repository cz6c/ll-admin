"""
Protocol contract tests for icloudSync sidecar.

职责：锁定 Task 1 协议常量与关键事件结构，防止后续实现阶段改坏握手/目录事件格式。
"""

from __future__ import annotations

import importlib
import json
import os
import sys
from pathlib import Path

import icloudAuth as ipd_auth


PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))


def _load_agent(mock: bool) -> object:
    """按 mock 开关重载 agent 模块，避免环境变量在测试间串扰。"""
    if mock:
        os.environ["ICLOUD_SYNC_MOCK"] = "1"
    else:
        os.environ.pop("ICLOUD_SYNC_MOCK", None)
    if "agent" in sys.modules:
        return importlib.reload(sys.modules["agent"])
    return importlib.import_module("agent")


def test_version_payload() -> None:
    from protocol import version_event

    ev = version_event()
    assert ev["type"] == "version"
    assert ev["protocol"] == 1
    assert ev["agent"] == "0.1.0"


def test_catalog_done_event_style_in_mock() -> None:
    agent = _load_agent(mock=True)

    ev = agent._dispatch({"cmd": "catalog", "view": "library"})
    assert ev["type"] == "done"
    assert ev["cmd"] == "catalog"
    assert isinstance(ev["items"], list)
    assert len(ev["items"]) == 2


def test_catalog_include_hidden_merges_mock_hidden_items() -> None:
    agent = _load_agent(mock=True)

    ev = agent._dispatch({"cmd": "catalog", "view": "library", "include_hidden": True})
    assert ev["type"] == "done"
    assert ev["cmd"] == "catalog"
    asset_ids = {item["asset_id"] for item in ev["items"]}
    assert asset_ids == {"A1", "A2", "H1"}
    hidden = [item for item in ev["items"] if item.get("catalog_scope") == "hidden"]
    assert len(hidden) == 1
    assert hidden[0]["asset_id"] == "H1"


def test_catalog_include_shared_library_merges_mock_items() -> None:
    agent = _load_agent(mock=True)

    ev = agent._dispatch({"cmd": "catalog", "view": "library", "include_shared_library": True})
    assert ev["type"] == "done"
    asset_ids = {item["asset_id"] for item in ev["items"]}
    assert "S1" in asset_ids
    shared = [item for item in ev["items"] if item.get("catalog_scope") == "shared"]
    assert len(shared) == 1
    assert shared[0]["library_type"] == "shared"


def test_list_shared_library_zones_skips_primary_and_deleted() -> None:
    agent = _load_agent(mock=False)

    class _Resp:
        status_code = 200

        def json(self):
            return {
                "zones": [
                    {"deleted": True, "zoneID": {"zoneName": "SharedSync-DEAD"}},
                    {"zoneID": {"zoneName": "PrimarySync"}},
                    {"zoneID": {"zoneName": "SharedSync-ABC"}},
                ]
            }

    class _Session:
        def post(self, *_a, **_k):
            return _Resp()

    class _Photos:
        session = _Session()

        def get_service_endpoint(self, library_type: str) -> str:
            return f"https://example.test/{library_type}"

    zones = agent._list_shared_library_zones(_Photos())
    assert len(zones) == 1
    assert zones[0]["zoneID"]["zoneName"] == "SharedSync-ABC"


def test_list_shared_library_zones_http_error_raises() -> None:
    agent = _load_agent(mock=False)

    class _Resp:
        status_code = 500

        def json(self):
            return {}

    class _Session:
        def post(self, *_a, **_k):
            return _Resp()

    class _Photos:
        session = _Session()

        def get_service_endpoint(self, library_type: str) -> str:
            return f"https://example.test/{library_type}"

    try:
        agent._list_shared_library_zones(_Photos())
        raise AssertionError("expected RuntimeError")
    except RuntimeError as exc:
        assert "HTTP 500" in str(exc)


def test_iter_hidden_assets_returns_empty_when_album_missing() -> None:
    """Hidden 相册未开放时不应抛错，避免整次 catalog 被标成 auth_failed。"""
    agent = _load_agent(mock=False)

    class _Api:
        photos = None

    assert list(agent._iter_hidden_assets(_Api())) == []

    class _Photos:
        albums = {"Recents": object()}

    class _Api2:
        photos = _Photos()

    assert list(agent._iter_hidden_assets(_Api2())) == []


def test_iter_shared_library_assets_raises_when_zones_unopenable() -> None:
    """有 zone 但 PhotoLibrary 全打不开时必须失败，禁止静默 0 条。"""
    agent = _load_agent(mock=False)

    class _Resp:
        status_code = 200

        def __init__(self, payload):
            self._payload = payload

        def json(self):
            return self._payload

    class _Session:
        def post(self, url, *_a, **_k):
            # private 端有 SharedSync；shared 端空
            if "/private/zones/list" in str(url):
                return _Resp({"zones": [{"zoneID": {"zoneName": "SharedSync-X"}}]})
            return _Resp({"zones": []})

    class PhotoLibrary:
        def __init__(self, *_a, **_k):
            raise RuntimeError("indexing not finished")

    class _PhotosService:
        session = _Session()
        params = {}
        _shared_libraries = None
        _private_libraries = None

        def get_service_endpoint(self, library_type: str) -> str:
            return f"https://example.test/database/1/com.apple.photos.cloud/production/{library_type}"

    class _FakePhotos(_PhotosService, PhotoLibrary):
        def __init__(self) -> None:
            pass

    class _Api:
        photos = _FakePhotos()

    try:
        agent._iter_shared_library_assets(_Api())
        raise AssertionError("expected RuntimeError")
    except RuntimeError as exc:
        assert "enumeration failed" in str(exc)


def test_iter_shared_library_assets_reads_private_sharedsync() -> None:
    """SharedSync 在 private zones/list 时必须枚举出来（icloudpd --list-libraries 同源）。"""
    agent = _load_agent(mock=False)

    class _Photo:
        pass

    class _Album:
        def __iter__(self):
            yield _Photo()

    class _Resp:
        status_code = 200

        def __init__(self, payload):
            self._payload = payload

        def json(self):
            return self._payload

    class _Session:
        def post(self, url, *_a, **_k):
            if "/private/zones/list" in str(url):
                return _Resp(
                    {
                        "zones": [
                            {"zoneID": {"zoneName": "PrimarySync"}},
                            {"zoneID": {"zoneName": "SharedSync-ABC"}},
                        ]
                    }
                )
            return _Resp({"zones": []})

    class PhotoLibrary:
        def __init__(self, *_a, **_k):
            self.all = _Album()

    class _PhotosService:
        session = _Session()
        params = {}
        _shared_libraries = None
        _private_libraries = None

        def get_service_endpoint(self, library_type: str) -> str:
            return f"https://example.test/database/1/com.apple.photos.cloud/production/{library_type}"

    class _FakePhotos(_PhotosService, PhotoLibrary):
        def __init__(self) -> None:
            pass

    class _Api:
        photos = _FakePhotos()

    rows = agent._iter_shared_library_assets(_Api())
    assert len(rows) == 1
    zone_name, library_type, photo, zone_owner = rows[0]
    assert zone_owner is None
    assert zone_name == "SharedSync-ABC"
    assert library_type == "private"
    assert isinstance(photo, _Photo)
    assert "SharedSync-ABC" in (_Api.photos._private_libraries or {})


def test_catalog_include_hidden_ignored_for_recents_view() -> None:
    agent = _load_agent(mock=True)

    ev = agent._dispatch({"cmd": "catalog", "view": "recents", "include_hidden": True})
    assert ev["type"] == "done"
    assert len(ev["items"]) == 2
    assert all(item.get("catalog_scope", "library") == "library" for item in ev["items"])


def test_catalog_live_binding_error_code() -> None:
    agent = _load_agent(mock=True)
    original_items = list(agent.MOCK_CATALOG_ITEMS)
    agent.MOCK_CATALOG_ITEMS = [
        {
            "asset_id": "A1",
            "filename": "IMG_1.HEIC",
            "media_kind": "live",
            "live_pair_id": "",
            "capture_at": "2024-01-01T12:00:00Z",
            "added_at": "2024-01-02T12:00:00Z",
            "parts": ["still", "mov"],
        }
    ]
    try:
        ev = agent._dispatch({"cmd": "catalog", "view": "library"})
    finally:
        agent.MOCK_CATALOG_ITEMS = original_items
    assert ev["type"] == "error"
    assert ev["cmd"] == "catalog"
    assert ev["code"] == "live_bind_missing"


def test_catalog_library_sort_missing_returns_catalog_sort_missing() -> None:
    agent = _load_agent(mock=True)
    original_items = list(agent.MOCK_CATALOG_ITEMS)
    agent.MOCK_CATALOG_ITEMS = [
        {
            "asset_id": "A1",
            "filename": "IMG_1.HEIC",
            "media_kind": "live",
            "live_pair_id": "L1",
            "capture_at": "",
            "added_at": "2024-01-02T12:00:00Z",
            "parts": ["still", "mov"],
        }
    ]
    try:
        ev = agent._dispatch({"cmd": "catalog", "view": "library"})
    finally:
        agent.MOCK_CATALOG_ITEMS = original_items
    assert ev["type"] == "error"
    assert ev["cmd"] == "catalog"
    assert ev["code"] == "catalog_sort_missing"


def test_catalog_recents_sort_missing_returns_catalog_sort_missing() -> None:
    agent = _load_agent(mock=True)
    original_items = list(agent.MOCK_CATALOG_ITEMS)
    agent.MOCK_CATALOG_ITEMS = [
        {
            "asset_id": "A1",
            "filename": "IMG_1.HEIC",
            "media_kind": "live",
            "live_pair_id": "L1",
            "capture_at": "2024-01-01T12:00:00Z",
            "added_at": None,
            "parts": ["still", "mov"],
        }
    ]
    try:
        ev = agent._dispatch({"cmd": "catalog", "view": "recents"})
    finally:
        agent.MOCK_CATALOG_ITEMS = original_items
    assert ev["type"] == "error"
    assert ev["cmd"] == "catalog"
    assert ev["code"] == "catalog_sort_missing"


def test_invalid_catalog_view_returns_invalid_request() -> None:
    agent = _load_agent(mock=True)
    ev = agent._dispatch({"cmd": "catalog", "view": "wrong"})
    assert ev["type"] == "error"
    assert ev["cmd"] == "catalog"
    assert ev["code"] == "invalid_request"


def test_non_mock_requires_explicit_auth_before_catalog_download() -> None:
    agent = _load_agent(mock=False)
    catalog_ev = agent._dispatch({"cmd": "catalog", "view": "library"})
    download_ev = agent._dispatch(
        {"cmd": "download", "asset_id": "A1", "part": "still", "dest_path": "out/IMG_1.HEIC"}
    )
    assert catalog_ev["code"] == "session_expired"
    assert download_ev["code"] == "session_expired"


def test_non_mock_auth_validates_required_fields_without_network() -> None:
    agent = _load_agent(mock=False)
    auth_ev = agent._dispatch({"cmd": "auth", "apple_id": "", "password": "", "session_dir": ""})
    assert auth_ev["code"] == "invalid_request"


def test_logout_clears_auth_state() -> None:
    agent = _load_agent(mock=False)
    agent._AUTH_STATE.api = object()
    agent._AUTH_STATE.apple_id = "a@b.com"
    agent._AUTH_STATE.session_dir = "/tmp/session"
    ev = agent._dispatch({"cmd": "logout"})
    assert ev["type"] == "done"
    assert ev["cmd"] == "logout"
    assert agent._AUTH_STATE.api is None
    assert agent._AUTH_STATE.apple_id == ""


def test_need_2fa_event_includes_delivery_method() -> None:
    from protocol import need_2fa_event

    ev = need_2fa_event("auth", "approve on device", delivery_method="trusted_device")
    assert ev["type"] == "need_2fa"
    assert ev["delivery_method"] == "trusted_device"
    assert ev["detail"] == "approve on device"


def test_is_fully_authenticated_requires_webauth() -> None:
    agent = _load_agent(mock=False)

    class _Cookies:
        def get(self, key: str) -> str | None:
            return "token" if key == "X-APPLE-WEBAUTH-TOKEN" else None

    class _Session:
        data: dict[str, str] = {"session_token": "abc"}

        def __init__(self) -> None:
            self.cookies = _Cookies()

    class _Api:
        session = _Session()

        def get_auth_status(self) -> dict[str, bool]:
            return {
                "authenticated": True,
                "trusted_session": True,
                "requires_2fa": False,
                "requires_2sa": False,
            }

    api = _Api()
    assert agent._is_fully_authenticated(api) is True
    assert agent._mfa_still_required(api) is False


def test_mfa_still_required_when_webauth_missing() -> None:
    agent = _load_agent(mock=False)

    class _Cookies:
        def get(self, _key: str) -> None:
            return None

    class _Session:
        data = {"session_token": "partial"}

        def __init__(self) -> None:
            self.cookies = _Cookies()

    class _Api:
        session = _Session()
        _requires_mfa = False
        requires_2fa = False
        requires_2sa = False

        def get_auth_status(self) -> dict[str, bool]:
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": False,
                "requires_2sa": False,
            }

    api = _Api()
    assert agent._is_fully_authenticated(api) is False
    assert agent._mfa_still_required(api) is True


def test_auth_2fa_failure_does_not_auto_rekickoff(monkeypatch) -> None:
    agent = _load_agent(mock=False)
    agent._reset_auth_state()
    kickoffs: list[str] = []

    class _Api:
        pass

    api = _Api()
    agent._AUTH_STATE.api = api
    agent._AUTH_STATE.waiting_2fa = True
    agent._AUTH_STATE.apple_id = "a@b.c"
    agent._AUTH_STATE.session_dir = str(__import__("tempfile").mkdtemp())
    agent._AUTH_STATE.mfa_delivery_kicked_off = True

    monkeypatch.setattr(agent, "_submit_2fa_code", lambda *_a, **_k: False)
    monkeypatch.setattr(
        agent,
        "_kickoff_mfa_delivery",
        lambda *_a, **_k: kickoffs.append("kick"),
    )
    monkeypatch.setattr(agent, "_auth_2fa_failure_message", lambda: "no auto resend")

    ev = agent._dispatch({"cmd": "auth_2fa", "code": "123456"})
    assert ev["type"] == "error"
    assert kickoffs == []
    # 码错/软失败后仍保留 pending，允许用户改码重试
    assert agent._AUTH_STATE.waiting_2fa is True
    assert agent._AUTH_STATE.api is api


def test_submit_2fa_treats_http_401_as_soft_failure(monkeypatch) -> None:
    """实机验码常抛 (401)；不得上抛成 session_expired 清盘。"""
    agent = _load_agent(mock=False)
    agent._reset_auth_state()

    class _Exc(Exception):
        code = "401"

    class _Api:
        def validate_2fa_code(self, _code: str) -> bool:
            raise _Exc("(401)")

        def get_auth_status(self) -> dict[str, bool]:
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": True,
                "requires_2sa": False,
            }

    api = _Api()
    agent._AUTH_STATE.api = api
    agent._AUTH_STATE.waiting_2fa = True
    agent._AUTH_STATE.apple_id = "a@b.c"
    agent._AUTH_STATE.session_dir = str(__import__("tempfile").mkdtemp())

    assert agent._submit_2fa_code(api, "077429", "trusted_device") is False
    assert agent._AUTH_STATE.last_validate_path.startswith("validate_exception:")

    ev = agent._dispatch({"cmd": "auth_2fa", "code": "077429"})
    assert ev["type"] == "error"
    assert ev.get("code") == "auth_failed"
    assert agent._AUTH_STATE.waiting_2fa is True
    assert agent._AUTH_STATE.api is api
    hints = (ev.get("diagnostic") or {}).get("hints") or []
    assert "NO_PENDING_2FA" not in hints


def test_auth_2fa_without_pending_is_session_expired() -> None:
    agent = _load_agent(mock=False)
    agent._reset_auth_state()
    ev = agent._dispatch({"cmd": "auth_2fa", "code": "123456"})
    assert ev["type"] == "error"
    assert ev.get("code") == "session_expired"
    assert "pending challenge" in str(ev.get("message", "")).lower() or "pending" in str(
        ev.get("message", "")
    ).lower()


def test_map_exception_bare_401_is_auth_failed_not_session_expired() -> None:
    """P0-2：裸 (401) 不再默认 session_expired（验码误清盘）。"""
    agent = _load_agent(mock=False)

    class _Exc(Exception):
        code = "401"

    assert agent._map_exception(_Exc("(401)")) == "auth_failed"
    assert agent._is_2fa_validate_soft_failure(_Exc("(401)")) is True


def test_map_exception_authentication_required_is_session_expired() -> None:
    agent = _load_agent(mock=False)

    class _Exc(Exception):
        code = "421"

    assert agent._map_exception(_Exc("Authentication required")) == "session_expired"


def test_map_exception_zone_not_found_is_setup_incomplete() -> None:
    """ZONE_NOT_FOUND = 网页端未完成 iCloud 开通，勿映射成检查密码。"""
    agent = _load_agent(mock=False)

    class PyiCloudAPIResponseException(Exception):
        def __init__(self, message: str) -> None:
            super().__init__(message)
            self.code = "ZONE_NOT_FOUND"

    msg = (
        "Apple iCloud setup is not complete. Please log into https://icloud.com/ "
        "to manually finish setting up your iCloud service (ZONE_NOT_FOUND)"
    )
    assert agent._map_exception(PyiCloudAPIResponseException(msg)) == "icloud_setup_incomplete"
    assert agent._looks_like_icloud_setup_incomplete(msg, "ZONE_NOT_FOUND") is True


def test_map_exception_mfa_rate_limit_fields() -> None:
    """P0-3：tooManyCodes* / securityCodeLocked → rate_limited。"""
    agent = _load_agent(mock=False)

    class _Exc(Exception):
        code = None
        reason = "tooManyCodesSent"

    assert agent._is_mfa_rate_limited(_Exc("securityCodeLocked")) is True
    assert agent._map_exception(_Exc("tooManyCodesValidated")) == "rate_limited"
    assert agent._is_2fa_validate_soft_failure(_Exc("tooManyCodesSent")) is False


def test_auth_2fa_rate_limited_resets_pending(monkeypatch) -> None:
    agent = _load_agent(mock=False)
    agent._reset_auth_state()

    class _Exc(Exception):
        code = "ACCESS_DENIED"
        reason = "tooManyCodesSent"

    class _Api:
        def validate_2fa_code(self, _code: str) -> bool:
            raise _Exc("tooManyCodesSent")

        def get_auth_status(self) -> dict[str, bool]:
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": True,
                "requires_2sa": False,
            }

    api = _Api()
    agent._AUTH_STATE.api = api
    agent._AUTH_STATE.waiting_2fa = True
    agent._AUTH_STATE.apple_id = "a@b.c"
    agent._AUTH_STATE.session_dir = str(__import__("tempfile").mkdtemp())

    ev = agent._dispatch({"cmd": "auth_2fa", "code": "123456"})
    assert ev["type"] == "error"
    assert ev.get("code") == "rate_limited"
    assert agent._AUTH_STATE.waiting_2fa is False
    assert agent._AUTH_STATE.api is None


def test_auth_2fa_resend_force_kickoff(monkeypatch) -> None:
    agent = _load_agent(mock=False)
    agent._reset_auth_state()
    calls: list[bool] = []

    class _Api:
        pass

    agent._AUTH_STATE.api = _Api()
    agent._AUTH_STATE.waiting_2fa = True
    agent._AUTH_STATE.apple_id = "a@b.c"
    agent._AUTH_STATE.session_dir = str(__import__("tempfile").mkdtemp())
    agent._AUTH_STATE.mfa_delivery_kicked_off = True

    def _kick(_api: object, *, force: bool = False) -> None:
        calls.append(force)

    monkeypatch.setattr(agent, "_kickoff_mfa_delivery", _kick)
    monkeypatch.setattr(agent, "_two_factor_delivery_method", lambda _api: "trusted_device")

    ev = agent._dispatch({"cmd": "auth_2fa_resend"})
    assert ev["type"] == "done"
    assert ev["cmd"] == "auth_2fa_resend"
    assert calls == [True]


def test_mfa_kickoff_marker_blocks_second_auto_push(monkeypatch, tmp_path) -> None:
    agent = _load_agent(mock=False)
    agent._reset_auth_state()
    agent._AUTH_STATE.apple_id = "a@b.c"
    agent._AUTH_STATE.session_dir = str(tmp_path)
    pushes: list[str] = []

    class _Api:
        def trigger_push_notification(self) -> bool:
            pushes.append("put")
            return True

    monkeypatch.setattr(
        agent.ipd_auth,
        "kickoff_2fa_push",
        lambda api: bool(api.trigger_push_notification()),
    )

    api = _Api()
    agent._kickoff_mfa_delivery(api, force=False)
    assert pushes == ["put"]
    assert agent._read_mfa_kickoff_marker(str(tmp_path), "a@b.c") is True

    agent._AUTH_STATE.mfa_delivery_kicked_off = False
    agent._kickoff_mfa_delivery(api, force=False)
    assert pushes == ["put"]  # blocked by disk marker

    agent._kickoff_mfa_delivery(api, force=True)
    assert pushes == ["put", "put"]


def test_finalize_auth_does_not_rekickoff_mfa_when_already_waiting() -> None:
    agent = _load_agent(mock=False)

    kickoff_calls: list[str] = []

    class _Api:
        requires_2fa = True

        def get_auth_status(self) -> dict[str, bool]:
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": True,
                "requires_2sa": False,
            }

        def request_2fa_code(self) -> bool:
            kickoff_calls.append("kickoff")
            return True

        def two_factor_delivery_method(self) -> str:
            return "trusted_device"

    api = _Api()
    agent._AUTH_STATE.api = api
    agent._AUTH_STATE.waiting_2fa = True
    agent._AUTH_STATE.mfa_delivery_kicked_off = True
    agent._AUTH_STATE.delivery_method = "trusted_device"

    ev = agent._finalize_auth_or_need_2fa(api, "auth_probe", kickoff_delivery=False)
    assert ev["type"] == "need_2fa"
    assert ev["delivery_method"] == "trusted_device"
    assert kickoff_calls == []


def test_auth_probe_mock_mode() -> None:
    agent = _load_agent(mock=True)
    ev = agent._dispatch(
        {
            "cmd": "auth_probe",
            "apple_id": "a@b.com",
            "session_dir": "/tmp/session",
        }
    )
    assert ev["type"] == "done"
    assert ev["cmd"] == "auth_probe"


def test_auth_probe_build_failure_keeps_session_files(tmp_path: Path) -> None:
    """冷启动 restore 失败不得删 cookie，否则重启开发进程会把仍有效的登录态清掉。"""
    agent = _load_agent(mock=False)
    apple_id = "user@example.com"
    cookiejar_path, session_path = ipd_auth.session_artifact_paths(str(tmp_path), apple_id)
    cookiejar_path.write_text("cookies", encoding="utf-8")
    session_path.write_text("{}", encoding="utf-8")

    def _boom(*_args, **_kwargs):
        raise RuntimeError("network down")

    agent._build_api = _boom  # type: ignore[method-assign]
    ev = agent._handle_auth_probe(
        {
            "apple_id": apple_id,
            "session_dir": str(tmp_path),
            "icloud_domain": "cn",
        }
    )
    assert ev["type"] == "error"
    assert cookiejar_path.exists()
    assert session_path.exists()


def test_auth_probe_incomplete_auth_keeps_session_files(tmp_path: Path) -> None:
    """有落盘但尚未判为 WEBAUTH 时只报 session_expired，不清盘。"""
    agent = _load_agent(mock=False)
    apple_id = "user@example.com"
    cookiejar_path, session_path = ipd_auth.session_artifact_paths(str(tmp_path), apple_id)
    cookiejar_path.write_text("cookies", encoding="utf-8")
    session_path.write_text("{}", encoding="utf-8")

    class _PartialApi:
        def get_auth_status(self) -> dict[str, bool]:
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": False,
                "requires_2sa": False,
            }

    agent._build_api = lambda **_kwargs: _PartialApi()  # type: ignore[method-assign]
    ev = agent._handle_auth_probe(
        {
            "apple_id": apple_id,
            "session_dir": str(tmp_path),
            "icloud_domain": "cn",
        }
    )
    assert ev["type"] == "error"
    assert ev.get("code") == "session_expired"
    assert cookiejar_path.exists()
    assert session_path.exists()


def test_auth_error_persists_diagnostic_after_reset(tmp_path: Path) -> None:
    """登录失败会先 reset 内存态；须仍能按传入 session_dir 落盘，否则排查网络错误无据。"""
    agent = _load_agent(mock=False)
    agent._reset_auth_state()
    exc = ConnectionError("timed out connecting to idmsa.apple.com")
    ev = agent._auth_error(
        "auth",
        "network_error",
        str(exc),
        stage="auth",
        exc=exc,
        apple_id="user@example.com",
        session_dir=str(tmp_path),
    )
    assert ev["type"] == "error"
    disk = tmp_path / "auth-diagnostic.json"
    assert disk.is_file()
    report = json.loads(disk.read_text(encoding="utf-8"))
    assert report["code"] == "network_error"
    assert report["exceptionType"] == "ConnectionError"
    assert "timed out" in (report.get("exceptionDetail") or "")


def test_auth_login_network_failure_writes_diagnostic(tmp_path: Path) -> None:
    """auth 命令 ConnectionError → network_error，且诊断落盘含 exceptionDetail。"""
    agent = _load_agent(mock=False)
    apple_id = "user@example.com"

    def _boom(**_kwargs):
        raise ConnectionError("failed to establish a new connection: icloud.com.cn")

    agent._build_api = _boom  # type: ignore[method-assign]
    ev = agent._handle_auth(
        {
            "cmd": "auth",
            "apple_id": apple_id,
            "password": "secret",
            "session_dir": str(tmp_path),
            "icloud_domain": "cn",
        }
    )
    assert ev["type"] == "error"
    assert ev.get("code") == "network_error"
    disk = tmp_path / "auth-diagnostic.json"
    assert disk.is_file()
    report = json.loads(disk.read_text(encoding="utf-8"))
    assert report["stage"] == "auth"
    assert report["code"] == "network_error"
    assert report.get("exceptionType") == "ConnectionError"


def test_trigger_2fa_push_notification_puts_securitycode() -> None:
    agent = _load_agent(mock=False)

    class _Api:
        last_trigger = False

        def trigger_push_notification(self) -> bool:
            self.last_trigger = True
            return True

    api = _Api()
    assert ipd_auth.kickoff_2fa_push(api) is True
    assert api.last_trigger is True


def test_auth_diagnostic_cmd_returns_report(tmp_path: Path) -> None:
    agent = _load_agent(mock=True)
    agent._reset_auth_state()
    session_dir = str(tmp_path)
    ev = agent._dispatch(
        {
            "cmd": "auth_diagnostic",
            "apple_id": "a@b.com",
            "session_dir": session_dir,
        }
    )
    assert ev["type"] == "done"
    assert ev["cmd"] == "auth_diagnostic"
    diagnostic = ev.get("diagnostic")
    assert isinstance(diagnostic, dict)
    assert diagnostic.get("code") == "no_data"
    assert diagnostic.get("hints") in (None, [])
    assert not (tmp_path / "auth-diagnostic.json").is_file()


def test_auth_error_includes_diagnostic() -> None:
    agent = _load_agent(mock=True)
    agent._AUTH_STATE.apple_id = "user@icloud.com"
    agent._AUTH_STATE.session_dir = "/tmp/fake-session"
    ev = agent._auth_error("auth_2fa", "auth_failed", "验证码无效", stage="auth_2fa")
    assert ev["type"] == "error"
    assert ev["code"] == "auth_failed"
    diagnostic = ev.get("diagnostic")
    assert isinstance(diagnostic, dict)
    assert diagnostic.get("stage") == "auth_2fa"
    assert isinstance(diagnostic.get("hints"), list)


def test_has_webauth_token_accepts_ww_prefix() -> None:
    agent = _load_agent(mock=False)

    class _Cookies:
        def get(self, key: str) -> str | None:
            if key == "X-APPLE-WWEBAUTH-TOKEN":
                return "token-value"
            return None

        def __iter__(self):
            return iter([])

    class _Api:
        session = type("S", (), {"cookies": _Cookies()})()

    assert agent._has_webauth_token(_Api()) is True


def test_submit_2fa_retries_trust_when_validate_ok_but_webauth_missing(monkeypatch) -> None:
    """account_login 不可用时再补 trust（避免 validate 后再双 trust）。"""
    agent = _load_agent(mock=False)
    monkeypatch.setattr(agent, "_WEBAUTH_SETTLE_SEC", 0)
    trust_calls: list[str] = []

    class _Cookies:
        def get(self, _key: str) -> None:
            return None

        def save(self) -> None:
            return None

        def __iter__(self):
            return iter([])

    class _Session:
        data = {"session_token": "tok", "trust_token": "trust"}

        def __init__(self) -> None:
            self.cookies = _Cookies()

    class _Api:
        webauth_ready = False

        def __init__(self) -> None:
            self.session = _Session()
            self.session_data = {"session_token": "tok", "trust_token": "trust"}

        def validate_2fa_code(self, _code: str) -> bool:
            return True

        def get_auth_status(self) -> dict[str, bool]:
            if self.webauth_ready:
                return {
                    "authenticated": True,
                    "trusted_session": True,
                    "requires_2fa": False,
                    "requires_2sa": False,
                }
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": False,
                "requires_2sa": False,
            }

        def trust_session(self) -> bool:
            trust_calls.append("trust")
            self.webauth_ready = True
            return True

    api = _Api()
    original_has = agent._has_webauth_token
    agent._has_webauth_token = lambda a: bool(getattr(a, "webauth_ready", False))  # type: ignore[method-assign]
    # 无 _authenticate_with_token → account_login 跳过，再走 trust
    try:
        assert agent._submit_2fa_code(api, "123456", "unknown") is True
    finally:
        agent._has_webauth_token = original_has  # type: ignore[method-assign]

    assert trust_calls == ["trust"]
    assert agent._AUTH_STATE.last_validate_path == "validate_2fa_code:trust_retry"


def test_submit_2fa_prefers_account_login_before_trust_retry(monkeypatch) -> None:
    """validate 后优先 token accountLogin，成功则不再 GET /2sv/trust。"""
    agent = _load_agent(mock=False)
    monkeypatch.setattr(agent, "_WEBAUTH_SETTLE_SEC", 0)
    trust_calls: list[str] = []

    class _Cookies:
        def get(self, _key: str) -> None:
            return None

        def save(self) -> None:
            return None

        def __iter__(self):
            return iter([])

    class _Session:
        data = {"session_token": "tok", "trust_token": "trust"}

        def __init__(self) -> None:
            self.cookies = _Cookies()

    class _Api:
        webauth_ready = False

        def __init__(self) -> None:
            self.session = _Session()
            self.session_data = {"session_token": "tok", "trust_token": "trust"}

        def validate_2fa_code(self, _code: str) -> bool:
            return True

        def get_auth_status(self) -> dict[str, bool]:
            if self.webauth_ready:
                return {
                    "authenticated": True,
                    "trusted_session": True,
                    "requires_2fa": False,
                    "requires_2sa": False,
                }
            return {
                "authenticated": False,
                "trusted_session": False,
                "requires_2fa": False,
                "requires_2sa": False,
            }

        def _authenticate_with_token(self) -> None:
            self.webauth_ready = True

        def trust_session(self) -> bool:
            trust_calls.append("trust")
            self.webauth_ready = True
            return True

    api = _Api()
    original_has = agent._has_webauth_token
    agent._has_webauth_token = lambda a: bool(getattr(a, "webauth_ready", False))  # type: ignore[method-assign]
    try:
        assert agent._submit_2fa_code(api, "123456", "unknown") is True
    finally:
        agent._has_webauth_token = original_has  # type: ignore[method-assign]

    assert trust_calls == []
    assert agent._AUTH_STATE.last_validate_path == "validate_2fa_code:account_login_retry"


def test_delete_assets_mock_returns_ok_per_item() -> None:
    agent = _load_agent(mock=True)
    ev = agent._dispatch(
        {
            "cmd": "delete_assets",
            "items": [
                {"asset_id": "A1", "part": "still"},
                {"asset_id": "A1", "part": "mov"},
            ],
        }
    )
    assert ev["type"] == "done"
    assert ev["cmd"] == "delete_assets"
    assert len(ev["results"]) == 2
    assert all(row.get("ok") is True for row in ev["results"])


def test_delete_assets_live_dedupes_and_maps_parts(monkeypatch) -> None:
    agent = _load_agent(mock=False)
    agent._reset_auth_state()
    agent._AUTH_STATE.api = object()
    agent._AUTH_STATE.apple_id = "a@b.com"
    agent._AUTH_STATE.session_dir = "/tmp/s"
    agent._AUTH_STATE.waiting_2fa = False

    calls: list[tuple[str, str | None]] = []

    def _fake_delete(
        _api: object,
        record_name: str,
        change_tag: str | None = None,
        **_: object,
    ) -> None:
        calls.append((record_name, change_tag))

    monkeypatch.setattr(agent.ipd_photos, "delete_cpl_asset_by_record", _fake_delete)
    monkeypatch.setattr(agent, "_ensure_api", lambda *_a, **_k: object())

    ev = agent._dispatch(
        {
            "cmd": "delete_assets",
            "apple_id": "a@b.com",
            "session_dir": "/tmp/s",
            "items": [
                {
                    "asset_id": "A1",
                    "part": "still",
                    "cpl_asset_record_name": "CPL-A1",
                    "cpl_asset_change_tag": "t1",
                },
                {
                    "asset_id": "A1",
                    "part": "mov",
                    "cpl_asset_record_name": "CPL-A1",
                    "cpl_asset_change_tag": "t1",
                },
            ],
        }
    )
    assert ev["type"] == "done"
    assert [r["ok"] for r in ev["results"]] == [True, True]
    assert calls == [("CPL-A1", "t1")]

    agent = _load_agent(mock=True)
    agent._reset_auth_state()

    refreshed: list[list[str]] = []

    def _fake_fetch(_api: object, asset_ids: list[str], **_kwargs: object) -> dict[str, object]:
        refreshed.append(list(asset_ids))
        return {asset_id: object() for asset_id in asset_ids}

    monkeypatch.setattr(agent.ipd_photos, "fetch_photo_assets_by_ids", _fake_fetch)
    agent._ensure_batch_download_assets(
        object(),
        [
            {"asset_id": "asset-a", "part": "still"},
            {"asset_id": "asset-b", "part": "still"},
        ],
    )

    assert refreshed == [["asset-a", "asset-b"]]
    cache = agent._AUTH_STATE.photo_cache
    assert cache is not None
    assert set(cache.keys()) == {"asset-a", "asset-b"}


def test_batch_download_skips_fresh_lookup_within_ttl(monkeypatch) -> None:
    agent = _load_agent(mock=True)
    agent._reset_auth_state()
    agent._merge_photos_into_cache({"asset-a": object()})
    agent._AUTH_STATE.photo_url_fetched_at["asset-a"] = __import__("time").monotonic()

    refreshed: list[list[str]] = []

    def _fake_fetch(_api: object, asset_ids: list[str], **_kwargs: object) -> dict[str, object]:
        refreshed.append(list(asset_ids))
        return {asset_id: object() for asset_id in asset_ids}

    monkeypatch.setattr(agent.ipd_photos, "fetch_photo_assets_by_ids", _fake_fetch)
    agent._ensure_batch_download_assets(object(), [{"asset_id": "asset-a", "part": "still"}])
    assert refreshed == []

    agent._ensure_batch_download_assets(object(), [{"asset_id": "asset-b", "part": "mov"}])
    assert refreshed == [["asset-b"]]


def test_stale_url_forces_lookup_even_when_fresh(monkeypatch) -> None:
    agent = _load_agent(mock=True)
    agent._reset_auth_state()
    agent._merge_photos_into_cache({"asset-a": object()})
    agent._AUTH_STATE.photo_url_fetched_at["asset-a"] = __import__("time").monotonic()

    refreshed: list[list[str]] = []

    def _fake_fetch(_api: object, asset_ids: list[str], **_kwargs: object) -> dict[str, object]:
        refreshed.append(list(asset_ids))
        return {asset_id: object() for asset_id in asset_ids}

    monkeypatch.setattr(agent.ipd_photos, "fetch_photo_assets_by_ids", _fake_fetch)
    agent._refresh_photo_cache_on_stale_url(object(), ["asset-a"])

    assert refreshed == [["asset-a"]]


def test_preview_probe_mock_returns_byte_stats() -> None:
    agent = _load_agent(mock=True)
    ev = agent._dispatch({"cmd": "preview_probe", "asset_id": "A1", "size": "thumb"})
    assert ev["type"] == "done"
    assert ev["cmd"] == "preview_probe"
    assert ev["mock"] is True
    assert ev["size"] == "thumb"
    assert ev["content_type"] == "image/jpeg"
    assert ev["byte_length"] == 12_345


def test_preview_probe_mock_original_returns_byte_stats() -> None:
    agent = _load_agent(mock=True)
    ev = agent._dispatch({"cmd": "preview_probe", "asset_id": "A1", "size": "original"})
    assert ev["type"] == "done"
    assert ev["size"] == "original"
    assert ev["byte_length"] == 456_789


def test_preview_probe_rejects_invalid_size() -> None:
    agent = _load_agent(mock=True)
    ev = agent._dispatch({"cmd": "preview_probe", "asset_id": "A1", "size": "huge"})
    assert ev["type"] == "error"
    assert ev["code"] == "invalid_request"


def test_preview_probe_requires_auth_when_not_mock() -> None:
    agent = _load_agent(mock=False)
    ev = agent._dispatch({"cmd": "preview_probe", "asset_id": "A1", "size": "medium"})
    assert ev["type"] == "error"
    assert ev["code"] == "session_expired"


def test_preview_probe_maps_missing_size(monkeypatch, tmp_path) -> None:
    agent = _load_agent(mock=False)
    agent._AUTH_STATE.api = object()
    agent._AUTH_STATE.apple_id = "a@b.c"
    agent._AUTH_STATE.session_dir = str(tmp_path)
    agent._merge_photos_into_cache({"A1": object()})
    agent._AUTH_STATE.photo_url_fetched_at["A1"] = __import__("time").monotonic()

    monkeypatch.setattr(agent, "_refresh_asset_urls", lambda *_a, **_k: None)

    def _raise_missing(_api: object, _photo: object, _size: str) -> object:
        raise RuntimeError("preview size missing: thumb")

    monkeypatch.setattr(agent.ipd_photos, "ipd_preview_response_with_retry", _raise_missing)
    ev = agent._dispatch({"cmd": "preview_probe", "asset_id": "A1", "size": "thumb"})
    assert ev["type"] == "error"
    assert ev["code"] == "preview_size_missing"