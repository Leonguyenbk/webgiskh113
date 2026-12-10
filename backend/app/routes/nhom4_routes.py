from __future__ import annotations

import json

from flask import Blueprint, jsonify, request, send_from_directory

from ..repositories.local_file_storage import SCANS_DIR
from ..services import nhom4_ai_service, nhom4_service
from ..utils.validators import check_import_token

nhom4_bp = Blueprint("nhom4", __name__)


# <path:...>: từ 29/11 file nằm trong <mã xã>/DA_DAY|CHUA_DAY/ (scripts/tach_hsq_trang_thai.py);
# send_from_directory tự chặn "../" thoát khỏi thư mục xã.
@nhom4_bp.get("/files/nhom4-scans/<ma_xa>/<path:filename>")
def get_nhom4_scan(ma_xa: str, filename: str):
    # Hồ sơ quét chứa CCCD/thông tin cá nhân — không public như tile bản đồ
    # nền, phải có đúng mã xác thực admin mới tải được.
    if not check_import_token():
        return jsonify({"error": "Mã xác thực không đúng"}), 401
    return send_from_directory(SCANS_DIR / ma_xa, filename)


@nhom4_bp.get("/api/nhom4/kiem-tra-trung-thua")
def kiem_tra_trung_thua():
    ma_xa = request.args.get("ma_xa", "").strip()
    so_to = request.args.get("so_to", "").strip()
    so_thua = request.args.get("so_thua", "").strip()

    data, error_response = nhom4_service.check_trung_thua(ma_xa, so_to, so_thua)
    if error_response:
        return error_response
    return jsonify(data)


@nhom4_bp.get("/api/nhom4/dia-chi-thua-dat")
def dia_chi_thua_dat():
    ma_xa = request.args.get("ma_xa", "").strip()
    so_to = request.args.get("so_to", "").strip()
    so_thua = request.args.get("so_thua", "").strip()

    data, error_response = nhom4_service.get_dia_chi_thua_dat(ma_xa, so_to, so_thua)
    if error_response:
        return error_response
    return jsonify(data)


@nhom4_bp.get("/api/nhom4/loai-dat-options")
def loai_dat_options():
    data, error_response = nhom4_service.get_loai_dat_options()
    if error_response:
        return error_response
    return jsonify(data)


@nhom4_bp.post("/api/nhom4/kiem-tra-ho-so")
def kiem_tra_ho_so():
    # Cùng payload với /api/nhom4/ho-so nhưng KHÔNG kèm file — frontend gọi
    # trước khi tải PDF lên (xem nhom4_service.kiem_tra_ho_so).
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Dữ liệu payload không phải JSON hợp lệ"}), 400
    data, error_response = nhom4_service.kiem_tra_ho_so(payload)
    if error_response:
        return error_response
    return jsonify(data)


@nhom4_bp.post("/api/nhom4/ho-so")
def submit_ho_so():
    raw_payload = request.form.get("payload", "")
    try:
        payload = json.loads(raw_payload) if raw_payload else {}
    except ValueError:
        return jsonify({"error": "Dữ liệu payload không phải JSON hợp lệ"}), 400

    # "Dùng chung hồ sơ quét" (yêu cầu người dùng: 1 đơn nhiều thửa) — thay
    # vì gửi N bộ file trùng nhau (1 bộ/thửa, payload phình to khi nhiều
    # thửa, có thể khiến nộp thất bại), frontend gửi ĐÚNG 1 bộ dưới field
    # cố định file_chinh_shared/file_phu_shared/file_tbxn_shared, áp dụng
    # cho MỌI thửa trong payload["thua_list"] — xem nhom4_service.submit_ho_so.
    if payload.get("dung_chung_ho_so_quet"):
        shared_files = {
            "chinh": request.files.get("file_chinh_shared"),
            "phu": request.files.get("file_phu_shared"),
            "tbxn": request.files.get("file_tbxn_shared"),
        }
        data, error_response = nhom4_service.submit_ho_so(payload, None, shared_files=shared_files)
    else:
        # Mỗi thửa trong payload["thua_list"] có 1 bộ hồ sơ quét riêng —
        # frontend gửi field name đánh số theo thứ tự:
        # file_chinh_0/file_phu_0/file_tbxn_0 cho thửa đầu,
        # file_chinh_1/... cho thửa kế tiếp, v.v.
        so_thua = len(payload.get("thua_list") or [])
        files_by_parcel = [
            {
                "chinh": request.files.get(f"file_chinh_{i}"),
                "phu": request.files.get(f"file_phu_{i}"),
                "tbxn": request.files.get(f"file_tbxn_{i}"),
            }
            for i in range(so_thua)
        ]
        data, error_response = nhom4_service.submit_ho_so(payload, files_by_parcel)
    if error_response:
        return error_response
    return jsonify(data)


# Loại file quét nhận cho AI đọc: cùng 3 ô hồ sơ quét của form Nhóm 4.
_AI_MIME = {"pdf": "application/pdf", "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


@nhom4_bp.post("/api/nhom4/ai-doc-ho-so")
def ai_doc_ho_so():
    # Trang ẩn /nhom-4-ai: gửi file quét cho AI đọc rồi trả dữ liệu để
    # frontend tự điền biểu — KHÔNG lưu gì (xem nhom4_ai_service).
    files = []
    for loai in ("chinh", "phu", "tbxn"):
        f = request.files.get(f"file_{loai}")
        if not f or not f.filename:
            continue
        duoi = f.filename.rsplit(".", 1)[-1].lower() if "." in f.filename else ""
        if duoi not in _AI_MIME:
            return jsonify({"error": f"File '{f.filename}' không phải PDF/ảnh (jpg, png, webp)"}), 400
        files.append((loai, _AI_MIME[duoi], f.read()))

    ip = request.headers.get("CF-Connecting-IP") or request.remote_addr or "-"
    data, error_response = nhom4_ai_service.doc_ho_so(
        request.form.get("ma_xa", "").strip(), request.form.get("ten_xa", "").strip(), files, ip
    )
    if error_response:
        return error_response
    return jsonify(data)
