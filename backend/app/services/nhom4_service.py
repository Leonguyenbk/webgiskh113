from __future__ import annotations

import logging

import re
import time
import uuid

from flask import current_app, jsonify

from ..repositories import local_file_storage, nhom4_repository
from ..repositories.nhom4_repository import NHOM4_MA_NGUON, NHOM4_TEN_NGUON
from ..utils.nhom4_validation import normalize_thoi_han_su_dung, validate_payload

MAX_PDF_BYTES = 20 * 1024 * 1024

# list_loai_dat_options() quét ~4 triệu dòng thua_dat (~7s) — cache 1 giờ
# trong bộ nhớ tiến trình, danh sách mã loại đất thực tế gần như không đổi
# theo giờ. Restart service (deploy code mới) thì cache tự làm mới.
_LOAI_DAT_CACHE: dict = {"items": None, "ts": 0.0}
_LOAI_DAT_CACHE_TTL_GIAY = 3600

# Thửa đã thuộc Nhóm 1/Nhóm 2 (KH 2959) coi như đã có dữ liệu từ trước —
# không cần nhập biểu Nhóm 4 nữa, giống quy ước đã dùng ở
# gcn_thu_thap_theo_xa (supabase/schema.sql).
NHOM_1_2 = {"NHÓM 1", "NHÓM 2"}


def _is_nhom_1_2(phan_loai) -> bool:
    return str(phan_loai or "").strip().upper() in NHOM_1_2


def _to_int(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _make_key(ma_xa: str, so_to, so_thua) -> str:
    # Phải khớp đúng công thức cột generated madvhc_soto_sothua trong
    # du_lieu_gcn (trim(madvhc) || '_' || normalize_so_text(soto) || '_' ||
    # normalize_so_text(sothua)) — so_to/so_thua ở đây luôn là số nguyên nên
    # normalize_so_text cho kết quả giống str(int) trong Python.
    return f"{ma_xa.strip()}_{so_to}_{so_thua}"


def check_trung_thua(ma_xa: str, so_to: str, so_thua: str):
    so_to_int = _to_int(so_to)
    so_thua_int = _to_int(so_thua)
    if not ma_xa or so_to_int is None or so_thua_int is None:
        return {"trung": False, "nhom_1_2": False, "ton_tai": False}, None

    ton_tai, error_response = nhom4_repository.exists_in_thua_dat(ma_xa, so_to_int, so_thua_int)
    if error_response:
        return None, error_response

    key = _make_key(ma_xa, so_to_int, so_thua_int)
    phan_loai_khoa, error_response = nhom4_repository.phan_loai_khoa_da_co([key])
    if error_response:
        return None, error_response
    trung = key in phan_loai_khoa[0]
    bo_sung_file = key in phan_loai_khoa[1]

    phan_loai, error_response = nhom4_repository.get_phan_loai(ma_xa, so_to_int, so_thua_int)
    if error_response:
        return None, error_response

    return {
        "trung": trung,
        "nhom_1_2": _is_nhom_1_2(phan_loai),
        "phan_loai": phan_loai,
        "ton_tai": ton_tai,
        "bo_sung_file": bo_sung_file,
    }, None


def get_dia_chi_thua_dat(ma_xa: str, so_to: str, so_thua: str):
    """Địa chỉ thửa đất tự sinh để điền sẵn ô "Địa chỉ thửa đất" ở biểu
    Nhóm 4. Thiếu tham số thì trả rỗng (frontend giữ nguyên ô đang có)."""
    ma_xa = (ma_xa or "").strip()
    so_to_int = _to_int(so_to)
    so_thua_int = _to_int(so_thua)
    if not ma_xa or so_to_int is None or so_thua_int is None:
        return {"dia_chi": ""}, None

    dia_chi, error_response = nhom4_repository.get_dia_chi_thua_dat(ma_xa, so_to_int, so_thua_int)
    if error_response:
        return None, error_response
    return {"dia_chi": dia_chi or ""}, None


def get_loai_dat_options():
    """Toàn bộ mã loại đất thực tế trong thua_dat, cho ô "Loại đất" ở biểu
    Nhóm 4 autocomplete — cache 1 giờ vì RPC quét ~4 triệu dòng (~7s)."""
    now = time.time()
    if _LOAI_DAT_CACHE["items"] is not None and now - _LOAI_DAT_CACHE["ts"] < _LOAI_DAT_CACHE_TTL_GIAY:
        return {"items": _LOAI_DAT_CACHE["items"]}, None

    rows, error_response = nhom4_repository.list_loai_dat_options()
    if error_response:
        # Còn cache cũ (dù hết hạn) thì trả tạm thay vì báo lỗi hẳn — danh
        # sách này đổi rất chậm, thà hơi cũ còn hơn ô "Loại đất" trống trơn.
        if _LOAI_DAT_CACHE["items"] is not None:
            return {"items": _LOAI_DAT_CACHE["items"]}, None
        return None, error_response

    items = sorted({r["ma_loai_dat"] for r in rows if r.get("ma_loai_dat")})
    _LOAI_DAT_CACHE["items"] = items
    _LOAI_DAT_CACHE["ts"] = now
    return {"items": items}, None


def _sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|]', "_", name).strip()
    return cleaned or "HSQ.pdf"


def _validate_pdf(file_storage, label: str) -> str | None:
    if not file_storage or not file_storage.filename:
        return None
    content_type = (file_storage.mimetype or "").lower()
    if content_type != "application/pdf":
        return f"{label}: chỉ cho phép file PDF."

    header = file_storage.stream.read(5)
    file_storage.stream.seek(0)
    if header[:4] != b"%PDF":
        return f"{label}: nội dung file không phải PDF hợp lệ."

    # Upload Drive nay chạy đồng bộ trong request — chặn file quá lớn để 1
    # hồ sơ không giữ thread xử lý cả phút.
    file_storage.stream.seek(0, 2)
    size = file_storage.stream.tell()
    file_storage.stream.seek(0)
    if size > MAX_PDF_BYTES:
        return f"{label}: file vượt {MAX_PDF_BYTES // (1024 * 1024)} MB."

    return None


def _default_so_phat_hanh(ma_xa: str, so_to, so_thua) -> str:
    # Quy ước giống bieumau/Validate.js cũ: khi "Chưa được cấp GCN" thì
    # sophathanhgcn không để trống mà đánh dấu bằng tiền tố này — phân biệt
    # được với số phát hành GCN thật khi tra cứu, không cần thêm cột riêng
    # lưu "chế độ hồ sơ" trong du_lieu_gcn.
    return f"CHUACOGIAY_{ma_xa}_{so_to}_{so_thua}"


def _build_rows(payload: dict, submission_id: str, file_info_list: list[dict]) -> list[dict]:
    """file_info_list: 1 phần tử cho mỗi thửa trong payload["thua_list"], CÙNG
    THỨ TỰ — mỗi thửa có bộ hồ sơ quét (file_chinh/file_phu/file_tbxn) RIÊNG,
    không dùng chung 1 bộ cho cả lô như trước (xem submit_ho_so)."""
    ma_xa = payload["ma_xa"]
    che_do = payload.get("che_do") or ""
    doi_tuong = payload.get("doi_tuong") or "Hộ gia đình, cá nhân"
    gcn = payload.get("gcn") or {}
    to_chuc = payload.get("to_chuc") or {}
    nguoi_hien_tai = payload.get("nguoi_su_dung_hien_tai") or {}
    parcels = payload.get("thua_list") or []
    da_co_gcn = che_do == "Đã có GCN"
    la_to_chuc = doi_tuong == "Tổ chức"

    if la_to_chuc:
        owners = [
            {
                "ho_ten": to_chuc.get("ho_ten_dai_dien", ""),
                "ngay_sinh": to_chuc.get("ngay_sinh_dai_dien", ""),
                "gioi_tinh": to_chuc.get("gioi_tinh_dai_dien", ""),
                "cccd": to_chuc.get("ma_dinh_danh_ca_nhan_dai_dien", ""),
                "dia_chi_thuong_tru": to_chuc.get("dia_chi_thuong_tru_dai_dien", ""),
                "phap_nhan": "Tổ chức",
                "vai_tro_phap_nhan": "",
            }
        ]
    else:
        owners = [
            owner
            for owner in (payload.get("owners") or [])
            if owner.get("ho_ten") or owner.get("cccd")
        ]

    rows = []
    for parcel, file_info in zip(parcels, file_info_list):
        thua = parcel.get("thua") or {}
        dat1 = parcel.get("dat1") or {}
        dat2 = parcel.get("dat2") or {}
        so_to = _to_int(thua.get("so_to"))
        so_thua = _to_int(thua.get("so_thua"))

        so_phat_hanh = gcn.get("so_phat_hanh") if da_co_gcn else _default_so_phat_hanh(ma_xa, so_to, so_thua)
        ten_file_quet = ", ".join(
            name
            for name in (
                file_info.get("chinh_name"),
                file_info.get("phu_name"),
                file_info.get("tbxn_name"),
            )
            if name
        )

        for owner in owners:
            rows.append(
                {
                    "ma_nguon": NHOM4_MA_NGUON,
                    "ten_nguon": NHOM4_TEN_NGUON,
                    "submission_id": submission_id,
                    "madvhc": ma_xa,
                    "soto": str(so_to),
                    "sothua": str(so_thua),
                    "madinhdanhthuadat": thua.get("ma_dinh_danh") or None,
                    "sophathanhgcn": so_phat_hanh,
                    "ngaycapgcn": gcn.get("ngay_cap") if da_co_gcn else None,
                    "sovaosogcn": gcn.get("so_vao_so") if da_co_gcn else None,
                    "soto_gcn": thua.get("so_to_gcn") if da_co_gcn else None,
                    "sothua_gcn": thua.get("so_thua_gcn") if da_co_gcn else None,
                    "tentochuc": to_chuc.get("ten_to_chuc") if la_to_chuc else None,
                    "madinhdanhtochuc": to_chuc.get("ma_dinh_danh_to_chuc") if la_to_chuc else None,
                    "hovatenchusudung": owner.get("ho_ten", ""),
                    "ngaythangnamsinh": owner.get("ngay_sinh", ""),
                    "gioitinh": owner.get("gioi_tinh", ""),
                    "sodinhdanhcanhan": owner.get("cccd", ""),
                    "diachithuongtru": owner.get("dia_chi_thuong_tru", ""),
                    "phapnhantrengcn": owner.get("phap_nhan", ""),
                    "vaitrophapnhan": owner.get("vai_tro_phap_nhan", ""),
                    "diachi_thuadat": thua.get("dia_chi_thua_dat", ""),
                    "dientichthuadat": thua.get("dien_tich_thua_dat"),
                    "loaidat1": dat1.get("loai_dat", ""),
                    "dientich1": dat1.get("dien_tich"),
                    "nguongoc1": dat1.get("nguon_goc_su_dung", ""),
                    "hinhthucsudung1": dat1.get("hinh_thuc_su_dung", ""),
                    "thoihansudung1": normalize_thoi_han_su_dung(dat1.get("loai_dat"), dat1.get("thoi_han_su_dung")),
                    "loaidat2": dat2.get("loai_dat"),
                    "dientich2": dat2.get("dien_tich"),
                    "nguongoc2": dat2.get("nguon_goc_su_dung"),
                    "hinhthucsudung2": dat2.get("hinh_thuc_su_dung"),
                    "thoihansudung2": normalize_thoi_han_su_dung(dat2.get("loai_dat"), dat2.get("thoi_han_su_dung"))
                    if dat2.get("loai_dat")
                    else dat2.get("thoi_han_su_dung"),
                    "ghichu": thua.get("ghi_chu") or payload.get("ghi_chu"),
                    "tenchusudunghientai": nguoi_hien_tai.get("ho_ten") or None,
                    "sodinhdanh_chusudunghientai": nguoi_hien_tai.get("cccd") or None,
                    "diachi_chusudunghientai": nguoi_hien_tai.get("dia_chi_thuong_tru") or None,
                    "lydothaydoi": nguoi_hien_tai.get("ly_do_thay_doi") or None,
                    "tenfilequet": ten_file_quet or None,
                    "file_chinh_drive_id": file_info.get("chinh_id"),
                    "file_chinh_ten_file": file_info.get("chinh_name"),
                    "file_phu_drive_id": file_info.get("phu_id"),
                    "file_phu_ten_file": file_info.get("phu_name"),
                    "file_tbxn_drive_id": file_info.get("tbxn_id"),
                    "file_tbxn_ten_file": file_info.get("tbxn_name"),
                }
            )

    return rows


def _reject_existing(seen_in_payload: set[str], parcel_keys: list[tuple[int, int, str]]):
    """2-4) public.du_lieu_gcn là NGUỒN DUY NHẤT xác định thửa đã có dữ liệu
    GCN. EXISTS 1 bản ghi cùng khóa madvhc_soto_sothua => thửa đã có dữ
    liệu (dù thửa đó có nhiều dòng do nhiều chủ) => không cho nộp. KHÔNG
    dùng bảng khóa phụ (nhom4_thua_da_nop đã bỏ) để quyết định."""
    # Ngoại lệ: thửa CHỈ có bản biểu Nhóm 4 không kèm file chính (nộp
    # 16/10–13/11 khi file từng bị nới thành tùy chọn) -> cho nộp lại để bổ
    # sung hồ sơ quét; bản cũ bị xóa sau khi bản mới ghi xong (submit_ho_so).
    phan_loai, err = nhom4_repository.phan_loai_khoa_da_co(list(seen_in_payload))
    if err:
        return err
    existing, _bo_sung = phan_loai
    for _so_to, _so_thua, _key in parcel_keys:
        if _key in existing:
            return (
                jsonify(
                    {
                        "error": (
                            f"Thửa {_so_thua}, tờ {_so_to} đã có dữ liệu GCN "
                            "và không được nộp lại."
                        )
                    }
                ),
                409,
            )
    return None


def _kiem_tra_thua(payload: dict):
    """Các bước kiểm tra thửa KHÔNG cần file (dùng chung cho submit_ho_so
    và kiem_tra_ho_so). Trả (seen_in_payload, parcel_keys, None) hoặc
    (None, None, error_response)."""
    ma_xa = payload["ma_xa"]
    parcels = payload.get("thua_list") or []

    # 1) Chuẩn hóa số tờ/số thửa + tạo khóa madvhc_soto_sothua cho từng
    #    thửa. Chặn trùng ngay trong danh sách nhập.
    seen_in_payload: set[str] = set()
    parcel_keys: list[tuple[int, int, str]] = []
    for parcel in parcels:
        thua = parcel.get("thua") or {}
        so_to = _to_int(thua.get("so_to"))
        so_thua = _to_int(thua.get("so_thua"))
        if so_to is None or so_thua is None:
            return None, None, (
                jsonify(
                    {"error": f"Số tờ/số thửa không hợp lệ: {thua.get('so_to')}/{thua.get('so_thua')}"}
                ),
                400,
            )
        key = _make_key(ma_xa, so_to, so_thua)
        if key in seen_in_payload:
            return None, None, (
                jsonify({"error": f"Danh sách thửa nhập bị trùng: thửa {so_thua}, tờ {so_to}"}),
                400,
            )
        seen_in_payload.add(key)
        parcel_keys.append((so_to, so_thua, key))

    # 2-4) Thửa đã có dữ liệu GCN => không cho nộp (xem _reject_existing).
    error_response = _reject_existing(seen_in_payload, parcel_keys)
    if error_response:
        return None, None, error_response

    # Chỉ nhận thửa CÓ THẬT trong public.thua_dat (đã nhập GML) — chặn nộp
    # nhầm số tờ/số thửa không tồn tại trên bản đồ. dong_bo_du_lieu/
    # du_lieu_gcn không tự phát hiện được lỗi này vì 2 bảng đó không bắt
    # buộc khớp với thua_dat (xem nhom4_repository.exists_in_thua_dat).
    cap_dang_nop = [(so_to, so_thua) for so_to, so_thua, _key in parcel_keys]
    thua_dat_keys, error_response = nhom4_repository.existing_thua_dat_keys(
        ma_xa, cap_dang_nop
    )
    if error_response:
        return None, None, error_response

    for so_to, so_thua, _key in parcel_keys:
        if (so_to, so_thua) not in thua_dat_keys:
            return None, None, (
                jsonify(
                    {
                        "error": (
                            f"Thửa {so_thua}, tờ {so_to} không tồn tại trong dữ liệu thửa đất "
                            "(thua_dat) — kiểm tra lại số tờ/số thửa."
                        )
                    }
                ),
                404,
            )

    phan_loai_by_key, error_response = nhom4_repository.phan_loai_for_keys(
        ma_xa, cap_dang_nop
    )
    if error_response:
        return None, None, error_response

    for parcel in parcels:
        thua = parcel.get("thua") or {}
        so_to = _to_int(thua.get("so_to"))
        so_thua = _to_int(thua.get("so_thua"))
        phan_loai = phan_loai_by_key.get((so_to, so_thua))
        if _is_nhom_1_2(phan_loai):
            return None, None, (
                jsonify(
                    {
                        "error": (
                            f"Thửa {so_to}_{so_thua} đã thuộc {phan_loai} — "
                            "coi như đã có dữ liệu từ trước, không cần nhập biểu Nhóm 4 nữa."
                        )
                    }
                ),
                409,
            )

    # 04/12/2026: thửa đã TRẢ LẠI, không ghi nhận (public.nhom12_loai_tru —
    # VD UBND phường BMT 24133, hồ sơ quét không đạt) -> không nhận nộp lại.
    khong_ghi_nhan, error_response = nhom4_repository.keys_khong_ghi_nhan(ma_xa, cap_dang_nop)
    if error_response:
        return None, None, error_response
    for so_to, so_thua, _key in parcel_keys:
        if (so_to, so_thua) in khong_ghi_nhan:
            return None, None, (
                jsonify(
                    {
                        "error": (
                            f"Thửa {so_thua}, tờ {so_to} đã bị trả lại (hồ sơ quét không đạt yêu cầu) "
                            "— không nhận nộp lại biểu. Liên hệ Chi nhánh để được hướng dẫn."
                        )
                    }
                ),
                409,
            )

    return seen_in_payload, parcel_keys, None


def kiem_tra_ho_so(payload: dict):
    """Kiểm tra trước toàn bộ phần KHÔNG cần file của 1 lượt nộp — frontend
    gọi trước khi gửi file PDF, để người dùng mạng chậm (đo thực tế: Viettel
    ~0,06 MB/s) không phải chờ tải hết file lên rồi mới biết thiếu thông
    tin/thửa đã có dữ liệu."""
    error = validate_payload(payload)
    if error:
        return None, (jsonify({"error": error}), 400)
    _seen, _keys, error_response = _kiem_tra_thua(payload)
    if error_response:
        return None, error_response
    return {"ok": True}, None


def submit_ho_so(payload: dict, files_by_parcel: list[dict] | None, shared_files: dict | None = None):
    """files_by_parcel: 1 phần tử cho MỖI thửa trong payload["thua_list"],
    CÙNG THỨ TỰ — mỗi phần tử là {"chinh": FileStorage, "phu": FileStorage|
    None, "tbxn": FileStorage|None}. Mỗi thửa có hồ sơ quét RIÊNG (kể cả khi
    thông tin chủ sử dụng giống nhau giữa các thửa trong cùng 1 lần nộp) —
    trừ khi payload["dung_chung_ho_so_quet"] = True (yêu cầu người dùng: 1
    đơn nhiều thửa) — khi đó files_by_parcel = None, dùng shared_files
    ({"chinh":.., "phu":.., "tbxn":..}): CHỈ ĐỌC bytes từ request 1 lần
    (tránh gửi lặp lại cùng 1 file qua mạng nhiều chục lần — payload phình
    to theo số thửa, từng khiến nộp 40 thửa thất bại trong khi ~10 thửa
    vẫn nộp được), nhưng vẫn GHI RA ĐĨA riêng cho từng thửa, đặt tên đúng
    quy ước cũ (khớp sophathanhgcn của chính thửa đó) — không phải 1 file
    dùng chung cho tất cả."""
    error = validate_payload(payload)
    if error:
        return None, (jsonify({"error": error}), 400)

    ma_xa = payload["ma_xa"]
    parcels = payload.get("thua_list") or []
    che_do = payload.get("che_do") or ""
    da_co_gcn = che_do == "Đã có GCN"
    dung_chung = bool(payload.get("dung_chung_ho_so_quet"))
    # Chủ dự án 13/11/2026: backend BẮT BUỘC có file chính (Đơn đăng ký /
    # Giấy chứng nhận) — chặn cả trang cũ chưa tải lại; còn KÝ SỐ chỉ kiểm ở
    # frontend (Nhom4FormPage.jsx), backend không kiểm ký số.
    label_chinh = "Giấy chứng nhận" if da_co_gcn else "Đơn đăng ký"

    if dung_chung:
        shared_files = shared_files or {}
        chinh = shared_files.get("chinh")
        if not chinh or not chinh.filename:
            return None, (
                jsonify({"error": f"Hồ sơ quét dùng chung: chưa chọn file PDF {label_chinh}."}),
                400,
            )
        for storage, label in (
            (shared_files.get("chinh"), "File chính"),
            (shared_files.get("phu"), "Giấy tờ"),
            (shared_files.get("tbxn"), "Thông báo xác nhận"),
        ):
            pdf_error = _validate_pdf(storage, label)
            if pdf_error:
                return None, (jsonify({"error": f"Hồ sơ quét dùng chung: {pdf_error}"}), 400)
    else:
        if files_by_parcel is None or len(files_by_parcel) != len(parcels):
            return None, (
                jsonify({"error": "Số bộ hồ sơ quét gửi lên không khớp số thửa."}),
                400,
            )

        for parcel, files in zip(parcels, files_by_parcel):
            thua = parcel.get("thua") or {}
            nhan_thua = f"thửa {thua.get('so_thua')}, tờ {thua.get('so_to')}"
            chinh = files.get("chinh")
            if not chinh or not chinh.filename:
                return None, (
                    jsonify({"error": f"{nhan_thua}: chưa chọn file PDF {label_chinh}."}),
                    400,
                )
            for storage, label in (
                (files.get("chinh"), "File chính"),
                (files.get("phu"), "Giấy tờ"),
                (files.get("tbxn"), "Thông báo xác nhận"),
            ):
                pdf_error = _validate_pdf(storage, label)
                if pdf_error:
                    return None, (jsonify({"error": f"{nhan_thua}: {pdf_error}"}), 400)

    seen_in_payload, parcel_keys, error_response = _kiem_tra_thua(payload)
    if error_response:
        return None, error_response

    # Tên file quét trên Drive khớp quy ước bieumau/Validate.js
    # (makeTenFileHsq_):
    #   - Đã có GCN    -> base = số phát hành GCN thật  -> "<sph>-GCN.pdf"
    #   - Chưa có giấy -> base = CHUACOGIAY_<mã xã>_<số tờ>_<số thửa>
    #     (đúng bằng _default_so_phat_hanh, tức là trùng luôn với giá trị
    #     cột sophathanhgcn ghi vào du_lieu_gcn cho thửa đó) ->
    #     "CHUACOGIAY_..-DDK.pdf".
    # NHIỀU THỬA cùng "Đã có GCN" thì so_phat_hanh (số GCN thật) giống hệt
    # nhau giữa các thửa trong 1 lần nộp -> phải thêm hậu tố số tờ/số thửa
    # để tên file trên Drive không trùng nhau (mỗi thửa 1 bộ hồ sơ quét
    # riêng, ghi đè lẫn nhau thì mất dữ liệu). Chỉ 1 thửa thì giữ nguyên
    # tên gốc (không hậu tố) cho khớp quy ước cũ.
    chinh_suffix = "GCN" if da_co_gcn else "DDK"

    # 13/11/2026: nhiều thửa cùng 1 GCN thì DÙNG CHUNG 1 file "<sph>-GCN.pdf"
    # (không nhân bản _T.._TH.. hay _2, _3...) — upload_pdf tự dùng lại file
    # sẵn có khi nội dung trùng hệt; nội dung khác mới lưu thêm bản _2.
    def _base_name_cho_thua(so_to, so_thua) -> str:
        if da_co_gcn:
            raw = str((payload.get("gcn") or {}).get("so_phat_hanh") or "").strip()
            return _sanitize_filename(raw)
        return _sanitize_filename(_default_so_phat_hanh(ma_xa, so_to, so_thua))

    submission_id = str(uuid.uuid4())

    # Upload PDF lên Drive NGAY (đồng bộ) TRƯỚC khi ghi du_lieu_gcn. File
    # ≤20MB nên chỉ vài giây mỗi lượt; đổi lấy việc người nộp biết CHẮC file
    # đã lên (cơ chế thread nền cũ nuốt lỗi -> file rớt âm thầm, dòng vẫn
    # "có dữ liệu" nhưng thiếu file quét). Ghi thửa chỉ khi mọi upload đều OK.
    if dung_chung:
        # "Dùng chung" (1 đơn nhiều thửa, yêu cầu người dùng) — chỉ ĐỌC bytes
        # từ request ĐÚNG 1 LẦN (đây mới là chỗ tốn băng thông/dễ lỗi khi
        # nhiều thửa — N thửa trước đây = N lần gửi cùng file qua mạng, từng
        # khiến nộp 40 thửa thất bại dù ~10 thửa vẫn được). Việc GHI ra đĩa
        # vẫn làm RIÊNG cho từng thửa như cũ — mỗi thửa 1 file, đặt tên ĐÚNG
        # theo quy ước cũ (khớp sophathanhgcn của chính thửa đó, xem
        # _base_name_cho_thua) — giữ nguyên tra cứu "số phát hành <-> tên
        # file" cho mọi thửa, không chỉ thửa đầu tiên. Ghi đĩa từ bytes có
        # sẵn trong bộ nhớ gần như miễn phí (không tốn mạng), nên lặp lại
        # không phải vấn đề — chỉ vòng gửi lên mới cần tránh lặp.
        shared_files = shared_files or {}
        chinh_bytes = (
            shared_files["chinh"].read()
            if (shared_files.get("chinh") and shared_files["chinh"].filename)
            else None
        )
        phu_bytes = (
            shared_files["phu"].read() if (shared_files.get("phu") and shared_files["phu"].filename) else None
        )
        tbxn_bytes = (
            shared_files["tbxn"].read()
            if (shared_files.get("tbxn") and shared_files["tbxn"].filename and not da_co_gcn)
            else None
        )

        if da_co_gcn:
            # Đã có GCN: mọi thửa cùng 1 số phát hành -> ghi ĐÚNG 1 bộ file
            # "<sph>-GCN.pdf", mọi thửa trỏ cùng bộ đó (quy định 13/11).
            thua0 = (parcels[0].get("thua") or {}) if parcels else {}
            file_info, error_response = _upload_files(
                ma_xa, payload.get("ten_xa"),
                _base_name_cho_thua(_to_int(thua0.get("so_to")), _to_int(thua0.get("so_thua"))),
                chinh_suffix, chinh_bytes, phu_bytes, tbxn_bytes,
            )
            if error_response:
                return None, error_response
            file_info_list = [dict(file_info) for _ in parcels]
        else:
            # Chưa có giấy (19/11/2026): 1 đơn kê khai nhiều thửa vẫn phải
            # NHÂN BẢN hồ sơ quét cho TỪNG thửa, tên file khớp sophathanhgcn
            # của chính thửa đó (CHUACOGIAY_<xã>_<tờ>_<thửa>-DDK/-GT/-TBXN.pdf)
            # — trước đây chỉ ghi 1 bộ theo tên thửa đầu nên các thửa sau
            # trỏ vào file mang tên thửa khác.
            file_info_list = []
            for parcel in parcels:
                thua = parcel.get("thua") or {}
                file_info, error_response = _upload_files(
                    ma_xa, payload.get("ten_xa"),
                    _base_name_cho_thua(_to_int(thua.get("so_to")), _to_int(thua.get("so_thua"))),
                    chinh_suffix, chinh_bytes, phu_bytes, tbxn_bytes,
                )
                if error_response:
                    return None, error_response
                file_info_list.append(file_info)
    else:
        file_info_list = []
        for parcel, files in zip(parcels, files_by_parcel):
            thua = parcel.get("thua") or {}
            so_to = _to_int(thua.get("so_to"))
            so_thua = _to_int(thua.get("so_thua"))
            base_name = _base_name_cho_thua(so_to, so_thua)

            # Đọc nội dung file NGAY (trong request), vì FileStorage của Flask
            # không dùng được nữa sau khi request kết thúc. chinh (file chính/
            # hồ sơ quét) không còn bắt buộc, đọc có điều kiện giống phu/tbxn.
            chinh_bytes = files["chinh"].read() if (files.get("chinh") and files["chinh"].filename) else None
            phu_bytes = files["phu"].read() if (files.get("phu") and files["phu"].filename) else None
            # Thông báo xác nhận (-TBXN) chỉ dùng ở chế độ "Chưa được cấp GCN" và
            # luôn là tùy chọn — không có thì bỏ qua, không chặn nộp.
            tbxn_bytes = (
                files["tbxn"].read()
                if (files.get("tbxn") and files["tbxn"].filename and not da_co_gcn)
                else None
            )

            file_info, error_response = _upload_files(
                ma_xa, payload.get("ten_xa"), base_name, chinh_suffix,
                chinh_bytes, phu_bytes, tbxn_bytes,
            )
            if error_response:
                return None, error_response
            file_info_list.append(file_info)

    rows = _build_rows(payload, submission_id, file_info_list)

    # Kiểm tra lại public.du_lieu_gcn NGAY TRƯỚC KHI INSERT — thu hẹp khe
    # race khi 2 request nộp gần đồng thời cùng 1 thửa (frontend đã khóa
    # nút Nộp, đây là lớp chặn cuối phía backend). Upload lỡ chạy trước mà
    # thửa bị chặn ở đây thì chỉ còn 1 file PDF thừa trên Drive — không ảnh
    # hưởng dữ liệu.
    error_response = _reject_existing(seen_in_payload, parcel_keys)
    if error_response:
        return None, error_response

    _, error_response = nhom4_repository.insert_rows(rows)
    if error_response:
        return None, error_response

    # Bản mới (có file chính) đã ghi -> xóa bản cũ không file của các thửa
    # nộp lại để bổ sung hồ sơ quét (xem _reject_existing). Lỗi ở bước này
    # không làm hỏng lượt nộp: chỉ còn dòng cũ thừa, log lại để dọn sau.
    so_dong_cu, err_xoa = nhom4_repository.xoa_ban_khong_file(
        [key for _so_to, _so_thua, key in parcel_keys], submission_id
    )
    if err_xoa:
        logging.getLogger(__name__).error("Xóa bản cũ không file thất bại: submission %s", submission_id)
        so_dong_cu = 0

    return {
        "ok": True,
        "message": f"Đã lưu {len(parcels)} thửa, tổng {len(rows)} dòng, kèm file quét trên máy chủ.",
        "so_thua": len(parcels),
        "so_dong": len(rows),
        "so_dong_cu_da_thay": so_dong_cu,
    }, None


def _upload_files(
    ma_xa: str, ten_xa, base_name: str, chinh_suffix: str,
    chinh_bytes: bytes | None, phu_bytes: bytes | None, tbxn_bytes: bytes | None,
) -> tuple[dict | None, tuple | None]:
    """Lưu PDF hồ sơ quét vào đĩa máy chủ ngay trong request. Trả
    (file_info, None) khi mọi file đã lưu, hoặc (None, (jsonify, 502)) nếu
    lỗi — caller dừng luôn, KHÔNG ghi thửa nào (khác cơ chế thread nền cũ:
    ghi trước rồi lưu file sau, lỗi thì file rớt âm thầm). chinh_bytes giờ
    có thể None (file chính không còn bắt buộc)."""
    file_info: dict = {}
    try:
        folder_id = local_file_storage.resolve_xa_folder(ma_xa, ten_xa)

        if chinh_bytes:
            uploaded_chinh = local_file_storage.upload_pdf(
                folder_id, f"{base_name}-{chinh_suffix}.pdf", chinh_bytes
            )
            file_info["chinh_id"] = uploaded_chinh["id"]
            file_info["chinh_name"] = uploaded_chinh["name"]

        if phu_bytes:
            uploaded_phu = local_file_storage.upload_pdf(folder_id, f"{base_name}-GT.pdf", phu_bytes)
            file_info["phu_id"] = uploaded_phu["id"]
            file_info["phu_name"] = uploaded_phu["name"]

        if tbxn_bytes:
            uploaded_tbxn = local_file_storage.upload_pdf(folder_id, f"{base_name}-TBXN.pdf", tbxn_bytes)
            file_info["tbxn_id"] = uploaded_tbxn["id"]
            file_info["tbxn_name"] = uploaded_tbxn["name"]
    except Exception as exc:
        current_app.logger.exception("Lưu file hồ sơ quét Nhóm 4 thất bại")
        return None, (
            jsonify(
                {
                    "error": (
                        "Lưu file quét vào máy chủ thất bại "
                        f"({exc}). Chưa ghi thửa nào — vui lòng thử nộp lại."
                    )
                }
            ),
            502,
        )

    return file_info, None
