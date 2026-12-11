"""Quy hoạch sử dụng đất theo từng thửa (bảng public.quy_hoach, nạp bằng
backend/scripts/import_quy_hoach.py).

cat_theo_thua(id): cắt thửa đất theo các vùng quy hoạch, gộp theo loại đất
quy hoạch, trả diện tích/tỷ lệ và hình học từng phần (GeoJSON EPSG:4326)
để bản đồ tô màu phần nào của thửa quy hoạch cái gì. Phần thửa không nằm
trong vùng quy hoạch nào (thường là đường giao thông — lớp QH không vẽ
đường) trả riêng với loai_dat = None. Chỉ đọc.
"""
from __future__ import annotations

import json

import psycopg2

from ..repositories.supabase_client import _CursorCtx, _pg_error_response

_TEN_NHOM = {
    "DAT_DD": "Đất dân dụng",
    "DAT_NDD": "Đất ngoài dân dụng",
    "DAT_NNK": "Đất nông nghiệp và đất khác",
    "DAT_CTHTKT": "Đất công trình hạ tầng kỹ thuật",
}

_TEN_LOAI = {
    "Donvio": "Đất đơn vị ở",
    "Honhop": "Đất hỗn hợp",
    "CayxanhCCdothi": "Cây xanh công cộng đô thị",
    "DVCCdothi": "Dịch vụ công cộng đô thị",
    "NongnghiepCNC": "Nông nghiệp công nghệ cao",
    "Congnghiep": "Công nghiệp",
    "DancuNT": "Dân cư nông thôn",
    "Rungsanxuat": "Rừng sản xuất",
    "Songsuoi": "Sông suối",
    "Dulich": "Du lịch",
    "CayxanhCD": "Cây xanh chuyên dụng",
    "Vanhoathethaongoaidothi": "Văn hoá, thể thao ngoài đô thị",
    "Vanhoathethao": "Văn hoá, thể thao",
    "Trungtamdoimoisangtao": "Trung tâm đổi mới sáng tạo",
    "HTkhacdoingoai": "Hạ tầng khác (ngoài đô thị)",
    "HTkhacdothi": "Hạ tầng khác đô thị",
    "Nghiatrang": "Nghĩa trang",
    "Honuoc": "Hồ nước",
    "Yte": "Y tế",
    "Anninh": "An ninh",
    "Coquandothi": "Cơ quan đô thị",
    "Quocphong": "Quốc phòng",
    "Coquan": "Cơ quan",
    "CayxanhSDHC": "Cây xanh sử dụng hạn chế",
    "Daotao": "Đào tạo",
    "Giaothongdothi": "Giao thông đô thị",
    "TruonghocTHPT": "Trường THPT",
    "DVCC ngoai do thi": "Dịch vụ công cộng ngoài đô thị",
    "YteNDT": "Y tế ngoài đô thị",
}


def ten_nhom(ma: str | None) -> str | None:
    return _TEN_NHOM.get(ma or "", ma)


def ten_loai(ma: str | None) -> str | None:
    return _TEN_LOAI.get(ma or "", ma)


_SQL = """
with t as (
    select id, dien_tich,
           case when ST_IsValid(geom) then geom
                else ST_CollectionExtract(ST_MakeValid(geom), 3) end g
    from public.thua_dat where id = %(id)s
),
p as (
    select q.nguon, q.nhom_dat, q.loai_dat, q.ten_nhom, q.ten_loai, q.giai_doan,
           ST_CollectionExtract(ST_Intersection(t.g, q.geom), 3) g
    from t join public.quy_hoach q on q.geom && t.g and ST_Intersects(q.geom, t.g)
),
gp as (
    select nguon, nhom_dat, loai_dat, ten_nhom, ten_loai,
           string_agg(distinct giai_doan, ', ') giai_doan,
           ST_Union(g) g
    from p where not ST_IsEmpty(g)
    group by 1, 2, 3, 4, 5
),
ngoai as (
    select ST_CollectionExtract(ST_Difference((select g from t),
                                              (select ST_Union(g) from p)), 3) g
    where exists (select 1 from p)
),
tat_ca as (
    select nguon, nhom_dat, loai_dat, ten_nhom, ten_loai, giai_doan, g from gp
    union all
    select null, null, null, null, null, null, g from ngoai where not ST_IsEmpty(g)
)
select (select ST_Area(g::geography) from t) dt_hinh,
       (select dien_tich from t) dt_phap_ly,
       nguon, nhom_dat, loai_dat, ten_nhom, ten_loai, giai_doan,
       ST_Area(g::geography) dt,
       ST_AsGeoJSON(g, 7) gj
from tat_ca
where ST_Area(g::geography) >= 0.5
order by loai_dat is null, ST_Area(g::geography) desc
"""


def cat_theo_thua(thua_id: int):
    """Trả (data, None) hoặc (None, response_lỗi)."""
    try:
        with _CursorCtx(timeout=20) as cur:
            cur.execute("select exists(select 1 from public.thua_dat where id = %(id)s) co, "
                        "to_regclass('public.quy_hoach') is not null bang", {"id": thua_id})
            r = cur.fetchone()
            if not r["co"]:
                return {"thua_id": thua_id, "co_quy_hoach": False, "phan": []}, None
            if not r["bang"]:
                return {"thua_id": thua_id, "co_quy_hoach": False, "phan": []}, None
            cur.execute(_SQL, {"id": thua_id})
            rows = cur.fetchall()
    except psycopg2.Error as exc:
        return None, _pg_error_response(exc)

    phan = []
    dt_hinh = float(rows[0]["dt_hinh"] or 0) if rows else 0.0
    for r in rows:
        dt = float(r["dt"] or 0)
        phan.append({
            "nguon": r["nguon"],
            "nhom_dat": r["nhom_dat"],
            "loai_dat": r["loai_dat"],
            "ten_nhom": r["ten_nhom"],
            "ten_loai": r["ten_loai"] or "Ngoài vùng quy hoạch (đường, chưa quy hoạch)",
            "giai_doan": r["giai_doan"],
            "dien_tich": round(dt, 1),
            "ty_le": round(dt / dt_hinh * 100, 1) if dt_hinh else None,
            "geometry": json.loads(r["gj"]),
        })
    co_qh = any(x["loai_dat"] for x in phan)
    return {
        "thua_id": thua_id,
        "co_quy_hoach": co_qh,
        "dien_tich_hinh_the": round(dt_hinh, 1),
        "dien_tich_phap_ly": float(rows[0]["dt_phap_ly"]) if rows and rows[0]["dt_phap_ly"] is not None else None,
        "phan": phan if co_qh else [],
    }, None
