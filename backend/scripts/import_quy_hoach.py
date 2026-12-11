# Nạp (thay toàn bộ theo mã nguồn) lớp quy hoạch sử dụng đất từ shapefile
# VN-2000 (vd QH06_CHI_LOP_QUY_HOACH_EPSG9218.zip) vào bảng public.quy_hoach.
# API GET /api/quy-hoach/thua/<id> cắt lớp này theo từng thửa đất để khung
# "Thông tin thửa đất" hiện phần nào của thửa thuộc loại quy hoạch nào.
#
# - Đầu vào: file .zip (chứa .shp/.shx/.dbf/.prj) hoặc file .shp.
# - Hệ toạ độ: đọc .prj, mặc định VN-2000 TM-3 kinh tuyến 108°30' (Đắk Lắk,
#   EPSG:9218). Chuyển sang WGS84 bằng 7 tham số chuẩn VN-2000 (giống SRID
#   5899 trong spatial_ref_sys) — prj của file không kèm TOWGS84 nên KHÔNG
#   để PostGIS tự đoán (lệch hàng trăm mét).
# - Trường shapefile: ID, Layer, GiaiDoan, NhomDat, LoaiDat, DienTich.
# - Hình lỗi được sửa bằng ST_MakeValid.
# - Chạy trong 1 transaction: lỗi giữa chừng thì bảng giữ nguyên bản cũ.
#
# Chạy: cd backend && .venv\Scripts\python.exe scripts\import_quy_hoach.py "<.zip hoặc .shp>" QH06
import io
import json
import os
import re
import sys
import zipfile

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BACKEND_DIR)
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:  # noqa: BLE001
    pass

import psycopg2  # noqa: E402
import shapefile  # noqa: E402
from pyproj import Transformer  # noqa: E402

from app.config import Config  # noqa: E402
from app.services.quy_hoach_service import ten_loai, ten_nhom  # noqa: E402

TOWGS84 = "-191.90441429,-39.30318279,-111.45032835,0.00928836,-0.01975479,0.00427372,0.252906278"

DDL = """
create table if not exists public.quy_hoach (
    id bigserial primary key,
    nguon text not null,
    id_goc integer,
    layer text,
    giai_doan text,
    nhom_dat text,
    loai_dat text,
    ten_nhom text,
    ten_loai text,
    dien_tich_goc numeric,
    geom geometry(MultiPolygon, 4326) not null,
    cap_nhat_luc timestamptz not null default now()
);
create index if not exists quy_hoach_geom_idx on public.quy_hoach using gist (geom);
create index if not exists quy_hoach_nguon_idx on public.quy_hoach (nguon);
"""


def _doc_shapefile(path: str):
    if path.lower().endswith(".zip"):
        z = zipfile.ZipFile(path)
        names = {os.path.splitext(n)[1].lower(): n for n in z.namelist()}
        for ext in (".shp", ".shx", ".dbf"):
            if ext not in names:
                raise SystemExit(f"Zip thiếu file {ext}")
        prj = z.read(names[".prj"]).decode("utf-8", "replace") if ".prj" in names else ""
        rd = shapefile.Reader(
            shp=io.BytesIO(z.read(names[".shp"])),
            shx=io.BytesIO(z.read(names[".shx"])),
            dbf=io.BytesIO(z.read(names[".dbf"])),
            encoding="utf-8",
        )
        return rd, prj
    base = os.path.splitext(path)[0]
    prj = open(base + ".prj", encoding="utf-8").read() if os.path.exists(base + ".prj") else ""
    return shapefile.Reader(base, encoding="utf-8"), prj


def _transformer(prj: str) -> Transformer:
    def tham_so(ten, mac_dinh):
        m = re.search(r'PARAMETER\["%s",\s*([-0-9.]+)\]' % ten, prj, re.I)
        return float(m.group(1)) if m else mac_dinh

    if prj and "Transverse_Mercator" not in prj:
        raise SystemExit("Chỉ hỗ trợ VN-2000 Transverse Mercator (TM-3)")
    lon0 = tham_so("Central_Meridian", 108.5)
    k = tham_so("Scale_Factor", 0.9999)
    x0 = tham_so("False_Easting", 500000.0)
    src = (
        f"+proj=tmerc +lat_0=0 +lon_0={lon0} +k={k} +x_0={x0} +y_0=0 "
        f"+ellps=WGS84 +towgs84={TOWGS84} +units=m +no_defs"
    )
    print(f"Hệ toạ độ nguồn: VN-2000 TM kinh tuyến {lon0}, k={k}")
    return Transformer.from_crs(src, "EPSG:4326", always_xy=True)


def _chuyen(geo: dict, tr: Transformer) -> dict:
    def ring(r):
        xs, ys = zip(*r)
        lo, la = tr.transform(xs, ys)
        return [[a, b] for a, b in zip(lo, la)]

    polys = [geo["coordinates"]] if geo["type"] == "Polygon" else geo["coordinates"]
    return {"type": "MultiPolygon", "coordinates": [[ring(r) for r in p] for p in polys]}


def main(path: str, nguon: str) -> int:
    rd, prj = _doc_shapefile(path)
    tr = _transformer(prj)
    rows = []
    for sr in rd.iterShapeRecords():
        if not sr.shape.points:
            continue
        d = sr.record.as_dict()
        rows.append((
            d.get("ID"), d.get("Layer"), d.get("GiaiDoan"), d.get("NhomDat"), d.get("LoaiDat"),
            d.get("DienTich"), json.dumps(_chuyen(sr.shape.__geo_interface__, tr)),
        ))
    print(f"Đọc {len(rows)} vùng quy hoạch")

    conn = psycopg2.connect(Config.DATABASE_URL)
    try:
        with conn, conn.cursor() as cur:
            cur.execute(DDL)
            cur.execute("delete from public.quy_hoach where nguon = %s", (nguon,))
            for id_goc, layer, gd, nhom, loai, dt, gj in rows:
                cur.execute(
                    """
                    insert into public.quy_hoach
                        (nguon, id_goc, layer, giai_doan, nhom_dat, loai_dat, ten_nhom, ten_loai, dien_tich_goc, geom)
                    select %s, %s, %s, %s, %s, %s, %s, %s, %s, g
                    from (select ST_Multi(ST_CollectionExtract(ST_MakeValid(
                              ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)), 3)) g) x
                    where not ST_IsEmpty(g)
                    """,
                    (nguon, id_goc, layer, gd, nhom, loai, ten_nhom(nhom), ten_loai(loai), dt, gj),
                )
            cur.execute(
                "select count(*), round(sum(ST_Area(geom::geography))::numeric / 1e4, 1) from public.quy_hoach where nguon = %s",
                (nguon,),
            )
            n, ha = cur.fetchone()
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute("analyze public.quy_hoach")
        print(f"Đã nạp {n} vùng ({ha} ha) nguồn {nguon}")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("Cách dùng: import_quy_hoach.py <file .zip|.shp> <MÃ_NGUỒN, vd QH06>")
    raise SystemExit(main(sys.argv[1], sys.argv[2]))
