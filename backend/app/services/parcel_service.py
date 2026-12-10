from __future__ import annotations

from flask import jsonify, request

from ..repositories import parcel_repository
from .auth_service import loc_thong_tin_chu
from ..utils.geometry import simplify_for_zoom
from ..utils.validators import read_bbox, read_nhom_list, read_optional_int

# Trần cứng số thửa mỗi lô. Vượt mức này Supabase dễ chạm statement_timeout
# khi phải sinh GeoJSON cho quá nhiều hình học trong một câu lệnh — từng
# thử nâng lên 4000 (kèm statement_timeout riêng 20s) để giảm số vòng phân
# trang, nhưng gây tốn tài nguyên Supabase rõ rệt (cảnh báo project vượt
# mức compute) — đã revert về 1000, không nâng lại nếu chưa nâng gói.
MAX_PAGE_SIZE = 1000
DEFAULT_PAGE_SIZE = 1000


def _read_paging():
    try:
        requested_limit = min(
            max(int(request.args.get("limit", DEFAULT_PAGE_SIZE)), 1),
            MAX_PAGE_SIZE,
        )
        page_offset = max(int(request.args.get("offset", 0)), 0)
    except (TypeError, ValueError):
        return None, None, (jsonify({"error": "limit hoặc offset không hợp lệ"}), 400)
    return requested_limit, page_offset, None


def _as_feature_collection(result):
    if not isinstance(result, dict):
        return {"type": "FeatureCollection", "features": []}
    result.setdefault("type", "FeatureCollection")
    result.setdefault("features", [])
    return result


def get_count():
    values, error_response = read_bbox()
    if error_response:
        return None, error_response

    ma_xa = request.args.get("ma_xa", "").strip()
    nhom_list = read_nhom_list()

    result, error_response = parcel_repository.count_in_view(
        values["west"], values["south"], values["east"], values["north"],
        ma_xa or None, nhom_list or None,
    )
    if error_response:
        return None, error_response

    try:
        total = int(result)
    except (TypeError, ValueError):
        total = 0

    return {"total": total}, None


def get_extent():
    result, error_response = parcel_repository.get_extent()
    if error_response:
        return None, error_response
    if not isinstance(result, dict):
        return None, (jsonify({"error": "Bảng thửa đất chưa có dữ liệu"}), 404)
    return result, None


def get_parcels():
    try:
        requested_limit = min(
            max(int(request.args.get("limit", DEFAULT_PAGE_SIZE)), 1),
            MAX_PAGE_SIZE,
        )
        page_offset = max(int(request.args.get("offset", 0)), 0)
        zoom = int(float(request.args.get("zoom", 16)))
    except (TypeError, ValueError):
        return None, (jsonify({"error": "limit, offset hoặc zoom không hợp lệ"}), 400)

    values, error_response = read_bbox()
    if error_response:
        return None, error_response

    ma_xa = request.args.get("ma_xa", "").strip()
    nhom_list = read_nhom_list()

    result, error_response = parcel_repository.get_in_view(
        values["west"], values["south"], values["east"], values["north"],
        values["center_lng"], values["center_lat"],
        requested_limit, page_offset,
        ma_xa or None, simplify_for_zoom(zoom), nhom_list or None,
    )
    if error_response:
        return None, error_response

    # Tên chủ/địa chỉ chỉ trả cho tài khoản xã của chính thửa đó (hoặc admin).
    return loc_thong_tin_chu(_as_feature_collection(result)), None


def list_xa():
    result, error_response = parcel_repository.list_xa_phuong()
    if error_response:
        return None, error_response

    rows = result if isinstance(result, list) else []
    items = [
        {"ma_xa": row.get("ma_xa"), "ten_xa": row.get("ten_xa")}
        for row in rows
        if row.get("ma_xa")
    ]
    return {"items": items}, None


def search():
    ma_xa = request.args.get("ma_xa", "").strip()
    if not ma_xa:
        return None, (jsonify({"error": "Thiếu mã xã"}), 400)

    nhom_list = read_nhom_list()

    so_to, error_response = read_optional_int("so_to")
    if error_response:
        return None, error_response

    so_thua, error_response = read_optional_int("so_thua")
    if error_response:
        return None, error_response

    requested_limit, page_offset, error_response = _read_paging()
    if error_response:
        return None, error_response

    ten_thon = request.args.get("ten_thon", "").strip() or None

    result, error_response = parcel_repository.search(
        ma_xa, nhom_list or None, so_to, so_thua, requested_limit, page_offset, 0, ten_thon
    )
    if error_response:
        return None, error_response

    # Tên chủ/địa chỉ chỉ trả cho tài khoản xã của chính thửa đó (hoặc admin).
    return loc_thong_tin_chu(_as_feature_collection(result)), None


# ---- Tìm thửa theo tọa độ Google Maps / mã định danh (02/12/2026) ----
import re as _re

_GEOHASH = _re.compile(r"^[0-9bcdefghjkmnpqrstuvwxyz]{7,12}$")
_SO = r"(-?\d{1,3}(?:[.,]\d+)?)"


def doc_vi_tri(text: str):
    """Hiểu chuỗi người dùng nhập: mã định danh (geohash), "vĩ độ, kinh độ" như Google Maps,
    "kinh độ, vĩ độ", hoặc dán nguyên link Google Maps (@lat,lng / q=lat,lng / 3dlat!4dlng).
    Trả ("ma", geohash) | ("toado", (lat, lng)) | (None, lý do)."""
    s = (text or "").strip()
    if not s:
        return None, "Nhập tọa độ, link Google Maps hoặc mã định danh thửa đất"
    if _GEOHASH.match(s.lower()):
        return "ma", s.lower()
    m = (_re.search(r"!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)", s) or _re.search(r"@(-?\d+\.\d+),(-?\d+\.\d+)", s)
         or _re.search(r"[?&](?:q|query|ll|destination)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)", s)
         or _re.search(_SO + r"\s*[,;\s]\s*" + _SO, s.replace(", ", ",") if s.count(",") == 1 else s))
    if not m:
        return None, "Không đọc được tọa độ. Nhập dạng 12.6801, 108.0412 hoặc dán link Google Maps"
    try:
        a, b = (float(x.replace(",", ".")) for x in m.groups())
    except ValueError:
        return None, "Tọa độ không hợp lệ"
    # Việt Nam: vĩ độ 8–24, kinh độ 102–110 -> tự đảo nếu nhập "kinh độ, vĩ độ"
    if 100 <= a <= 112 and 6 <= b <= 25:
        a, b = b, a
    if not (6 <= a <= 25 and 100 <= b <= 112):
        return None, "Tọa độ nằm ngoài Việt Nam (vĩ độ 6–25, kinh độ 100–112)"
    return "toado", (a, b)


def dinh_vi():
    from ..repositories import dinh_vi_repository

    loai, gt = doc_vi_tri(request.args.get("q", ""))
    if loai is None:
        return None, (jsonify({"error": gt}), 400)
    try:
        if loai == "ma":
            thua, lat, lng = dinh_vi_repository.tim_thua(ma=gt)
        else:
            thua, lat, lng = dinh_vi_repository.tim_thua(lat=gt[0], lng=gt[1])
    except Exception as exc:  # noqa: BLE001 — trả lỗi gọn cho người dùng
        return None, (jsonify({"error": f"Không tìm được: {exc}"}), 500)
    return {"loai": loai, "lat": lat, "lng": lng, "thua": thua}, None
