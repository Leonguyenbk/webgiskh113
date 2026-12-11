from __future__ import annotations

from flask import Blueprint, jsonify

from ..services import auth_service, parcel_service, quy_hoach_service

parcel_bp = Blueprint("parcel", __name__)


@parcel_bp.get("/api/parcels/count")
def parcels_count():
    data, error_response = parcel_service.get_count()
    if error_response:
        return error_response
    return jsonify(data)


@parcel_bp.get("/api/parcels/extent")
def parcels_extent():
    data, error_response = parcel_service.get_extent()
    if error_response:
        return error_response
    return jsonify(data)


@parcel_bp.get("/api/parcels")
def parcels():
    data, error_response = parcel_service.get_parcels()
    if error_response:
        return error_response
    return jsonify(data)


@parcel_bp.get("/api/parcels/xa-list")
def parcels_xa_list():
    data, error_response = parcel_service.list_xa()
    if error_response:
        return error_response
    return jsonify(data)


@parcel_bp.get("/api/parcels/search")
def parcels_search():
    data, error_response = parcel_service.search()
    if error_response:
        return error_response
    return jsonify(data)


@parcel_bp.get("/api/parcels/dinh-vi")
def parcels_dinh_vi():
    """?q=<vĩ độ, kinh độ | link Google Maps | mã định danh thửa> -> thửa chứa điểm đó."""
    data, error_response = parcel_service.dinh_vi()
    if error_response:
        return error_response
    return jsonify(data)


# Quy hoạch sử dụng đất cắt theo thửa (bảng quy_hoach) — khung "Thông tin
# thửa đất" gọi khi bấm 1 thửa (chỉ admin) để hiện/tô phần nào của thửa quy hoạch gì.
@parcel_bp.get("/api/quy-hoach/thua/<int:thua_id>")
def quy_hoach_thua(thua_id: int):
    # Chỉ tài khoản quản trị (vai_tro = 'admin') được xem quy hoạch.
    tk = auth_service.nguoi_dung_hien_tai()
    if not tk or tk["vai_tro"] != "admin":
        return jsonify({"error": "Chỉ tài khoản quản trị được xem quy hoạch"}), 403
    data, error_response = quy_hoach_service.cat_theo_thua(thua_id)
    if error_response:
        return error_response
    return jsonify(data)
