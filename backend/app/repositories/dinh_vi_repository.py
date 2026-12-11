"""Tìm thửa đất theo tọa độ (kinh độ, vĩ độ WGS84 — như Google Maps) hoặc mã định danh thửa.

Mã định danh thửa đất là geohash 12 ký tự (vd w6hz4x5hrfe0) nên giải mã ra điểm
rồi tìm thửa chứa điểm đó bằng index GIST thua_dat_geom_gix (không quét bảng).
Chỉ đọc.
"""
from __future__ import annotations

from .supabase_client import _CursorCtx

_SQL = """
with p as (select %(diem)s::geometry g)
select t.ma_xa, coalesce(d.ten_xa, '') ten_xa, t.so_to, t.so_thua,
       coalesce(t.ma_thua_dat, '') ma_thua_dat,
       ST_Contains(t.geom, p.g) chua_diem,
       round(ST_Distance(t.geom::geography, p.g::geography)::numeric, 1)::float8 cach_m
from p
join public.thua_dat t on t.geom && ST_Expand(p.g, 0.0005) and ST_DWithin(t.geom, p.g, 0.0005)
left join public.danhsachxaphuong d using (ma_xa)
order by (%(ma)s <> '' and t.ma_thua_dat = %(ma)s) desc, ST_Contains(t.geom, p.g) desc,
         ST_Distance(t.geom, p.g)
limit 1
"""


def tim_thua(lat: float | None = None, lng: float | None = None, ma: str = "", timeout_s: int = 30):
    """Trả (thua | None, lat, lng). ma (geohash) ưu tiên hơn lat/lng."""
    with _CursorCtx(timeout=timeout_s) as cur:
        cur.execute("set transaction read only")
        if ma:
            cur.execute("select ST_Y(c) lat, ST_X(c) lng from (select ST_PointFromGeoHash(%s) c) x", (ma,))
            r = cur.fetchone()
            lat, lng = r["lat"], r["lng"]
            diem = f"SRID=4326;POINT({lng} {lat})"
        else:
            diem = f"SRID=4326;POINT({float(lng)} {float(lat)})"
        cur.execute(_SQL, {"diem": diem, "ma": ma or ""})
        row = cur.fetchone()
        return (dict(row) if row else None), lat, lng
