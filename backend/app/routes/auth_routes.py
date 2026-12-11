from __future__ import annotations

from flask import Blueprint, jsonify, request

from ..services import auth_service

auth_bp = Blueprint("auth", __name__)


@auth_bp.post("/api/auth/dang-nhap")
def dang_nhap():
    body = request.get_json(silent=True) or {}
    data, loi = auth_service.dang_nhap(body.get("ten_dang_nhap", ""), body.get("mat_khau", ""))
    if loi:
        return jsonify({"error": loi[0]}), loi[1]
    return jsonify(data)


@auth_bp.get("/api/auth/toi")
def toi():
    info = auth_service.thong_tin_hien_tai()
    if not info:
        return jsonify({"error": "Chưa đăng nhập hoặc phiên đã hết hạn"}), 401
    return jsonify(info)


@auth_bp.post("/api/auth/doi-mat-khau")
def doi_mat_khau():
    body = request.get_json(silent=True) or {}
    data, loi = auth_service.doi_mat_khau(body.get("mat_khau_cu", ""), body.get("mat_khau_moi", ""))
    if loi:
        return jsonify({"error": loi[0]}), loi[1]
    return jsonify(data)
