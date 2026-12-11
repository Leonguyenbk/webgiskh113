"""Tài khoản xã/phường — đăng nhập để xem thông tin chủ sử dụng trên bản đồ.

- Bảng public.tai_khoan_xa (xem supabase/schema.sql): mỗi xã 1 tài khoản
  (ma_xa), tài khoản quản trị có ma_xa = null + vai_tro = 'admin'.
- Mật khẩu băm bằng werkzeug (pbkdf2/scrypt), không lưu bản rõ.
- Token ký bằng itsdangerous (khoá AUTH_SECRET trong .env, thiếu thì tự sinh
  1 lần vào backend/data/.auth_secret — file này không đưa lên git). Token
  mang id tài khoản + mat_khau_ver: đổi/đặt lại mật khẩu là token cũ hết hiệu
  lực ngay.
- Quy tắc xem (yêu cầu người dùng 22/11/2026): chưa đăng nhập -> ẩn tên chủ,
  địa chỉ; tài khoản xã chỉ thấy thửa thuộc xã mình; admin thấy toàn tỉnh.
"""
from __future__ import annotations

import os
import secrets
import threading
import time

from flask import current_app, request
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash

from ..repositories.supabase_client import _CursorCtx

TOKEN_TUOI_GIAY = 7 * 24 * 3600
_SALT = "tai-khoan-xa"
_SECRET_FILE = os.path.join(os.path.dirname(__file__), "..", "..", "data", ".auth_secret")

# Chống dò mật khẩu: sai quá _SAI_TOI_DA lần trong _KHOA_GIAY giây (theo IP +
# tên đăng nhập) thì tạm khoá đăng nhập tới hết khoảng đó.
_SAI_TOI_DA = 8
_KHOA_GIAY = 10 * 60
_sai: dict[tuple[str, str], list[float]] = {}
_sai_lock = threading.Lock()

_secret_cache: str | None = None


def _secret() -> str:
    global _secret_cache
    if _secret_cache:
        return _secret_cache
    s = (current_app.config.get("AUTH_SECRET") or "").strip()
    if not s:
        path = os.path.abspath(_SECRET_FILE)
        if os.path.exists(path):
            with open(path, encoding="utf-8") as fh:
                s = fh.read().strip()
        if not s:
            s = secrets.token_urlsafe(48)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(s)
    _secret_cache = s
    return s


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(_secret(), salt=_SALT)


def hash_mat_khau(mat_khau: str) -> str:
    return generate_password_hash(mat_khau)


def _ip() -> str:
    fwd = request.headers.get("CF-Connecting-IP") or request.headers.get("X-Forwarded-For", "")
    return (fwd.split(",")[0].strip() if fwd else "") or (request.remote_addr or "")


def _bi_khoa(key) -> bool:
    now = time.time()
    with _sai_lock:
        ds = [t for t in _sai.get(key, []) if now - t < _KHOA_GIAY]
        _sai[key] = ds
        return len(ds) >= _SAI_TOI_DA


def _ghi_sai(key) -> None:
    with _sai_lock:
        _sai.setdefault(key, []).append(time.time())


def _lay_tai_khoan(where: str, value):
    with _CursorCtx(timeout=10) as cur:
        cur.execute(
            f"""select t.id, t.ten_dang_nhap, t.mat_khau_hash, t.mat_khau_ver, t.ma_xa, t.vai_tro, t.kich_hoat,
                       coalesce(d.ten_xa, '') ten_xa
                from public.tai_khoan_xa t left join public.danhsachxaphuong d on d.ma_xa = t.ma_xa
                where {where} = %s""",
            (value,),
        )
        return cur.fetchone()


def _thong_tin(tk) -> dict:
    return {
        "ten_dang_nhap": tk["ten_dang_nhap"],
        "ma_xa": tk["ma_xa"],
        "ten_xa": tk["ten_xa"] if tk["ma_xa"] else "Toàn tỉnh",
        "vai_tro": tk["vai_tro"],
    }


def dang_nhap(ten_dang_nhap: str, mat_khau: str):
    """Trả (data, None) hoặc (None, (thông báo, http_status))."""
    ten = (ten_dang_nhap or "").strip().lower()
    if not ten or not mat_khau:
        return None, ("Nhập tên đăng nhập và mật khẩu", 400)
    key = (_ip(), ten)
    if _bi_khoa(key):
        return None, ("Sai mật khẩu quá nhiều lần, thử lại sau 10 phút", 429)
    tk = _lay_tai_khoan("lower(t.ten_dang_nhap)", ten)
    if not tk or not tk["kich_hoat"] or not check_password_hash(tk["mat_khau_hash"], mat_khau):
        _ghi_sai(key)
        return None, ("Tên đăng nhập hoặc mật khẩu không đúng", 401)
    with _CursorCtx(timeout=10) as cur:
        cur.execute("update public.tai_khoan_xa set lan_dang_nhap_cuoi = now() where id = %s", (tk["id"],))
    token = _serializer().dumps({"id": tk["id"], "v": tk["mat_khau_ver"]})
    return {"token": token, "het_han_giay": TOKEN_TUOI_GIAY, **_thong_tin(tk)}, None


def nguoi_dung_hien_tai():
    """Tài khoản đang gọi API (từ header Authorization: Bearer <token>), hoặc None.
    Cache theo request để mỗi request chỉ tra CSDL 1 lần."""
    from flask import g

    if "tai_khoan" in g:
        return g.tai_khoan
    g.tai_khoan = None
    auth = request.headers.get("Authorization", "")
    if not auth.lower().startswith("bearer "):
        return None
    try:
        data = _serializer().loads(auth[7:].strip(), max_age=TOKEN_TUOI_GIAY)
    except (BadSignature, SignatureExpired):
        return None
    tk = _lay_tai_khoan("t.id", data.get("id"))
    if not tk or not tk["kich_hoat"] or tk["mat_khau_ver"] != data.get("v"):
        return None
    g.tai_khoan = tk
    return tk


def thong_tin_hien_tai():
    tk = nguoi_dung_hien_tai()
    return _thong_tin(tk) if tk else None


def duoc_xem_chu(ma_xa) -> bool:
    tk = nguoi_dung_hien_tai()
    if not tk:
        return False
    if tk["vai_tro"] == "admin":
        return True
    return bool(tk["ma_xa"]) and str(tk["ma_xa"]) == str(ma_xa or "")


def doi_mat_khau(mat_khau_cu: str, mat_khau_moi: str):
    tk = nguoi_dung_hien_tai()
    if not tk:
        return None, ("Chưa đăng nhập", 401)
    if not check_password_hash(tk["mat_khau_hash"], mat_khau_cu or ""):
        return None, ("Mật khẩu hiện tại không đúng", 400)
    if len(mat_khau_moi or "") < 8:
        return None, ("Mật khẩu mới phải có ít nhất 8 ký tự", 400)
    with _CursorCtx(timeout=10) as cur:
        cur.execute(
            """update public.tai_khoan_xa set mat_khau_hash = %s, mat_khau_ver = mat_khau_ver + 1,
                      cap_nhat_luc = now() where id = %s returning mat_khau_ver""",
            (hash_mat_khau(mat_khau_moi), tk["id"]),
        )
        ver = cur.fetchone()["mat_khau_ver"]
    token = _serializer().dumps({"id": tk["id"], "v": ver})
    return {"token": token, "het_han_giay": TOKEN_TUOI_GIAY, **_thong_tin(tk)}, None


# Trường thông tin chủ sử dụng trong properties thửa đất (RPC get_parcels_in_view,
# search_parcels — xem supabase/schema.sql).
TRUONG_CHU = ("ten_chu", "ten_chu_dk", "dia_chi")


def loc_thong_tin_chu(feature_collection):
    """Xoá tên chủ/địa chỉ khỏi các thửa người gọi không được xem; đánh dấu
    an_thong_tin_chu = true để giao diện hiện lời nhắc đăng nhập."""
    if not isinstance(feature_collection, dict):
        return feature_collection
    tk = nguoi_dung_hien_tai()
    la_admin = bool(tk) and tk["vai_tro"] == "admin"
    xa_cua_tk = str(tk["ma_xa"]) if tk and tk["ma_xa"] else None
    for f in feature_collection.get("features") or []:
        p = f.get("properties") if isinstance(f, dict) else None
        if not isinstance(p, dict):
            continue
        if la_admin or (xa_cua_tk and str(p.get("ma_xa") or "") == xa_cua_tk):
            continue
        co_du_lieu = any(p.get(k) for k in TRUONG_CHU)
        for k in TRUONG_CHU:
            if k in p:
                p[k] = None
        p["an_thong_tin_chu"] = co_du_lieu
    return feature_collection
