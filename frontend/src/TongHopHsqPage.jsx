import { useEffect, useMemo, useState } from "react";

import { getTongHopHsq } from "./services/parcelService";

// Trang "/tong-hop-hsq" — tổng hợp hồ sơ quét theo khu vực/xã (danh sách xã
// trong backend/scripts/bao_cao_hsq_xa.py KHU_VUC — yêu cầu 04/12/2026). Không hiện link. Số liệu do
// backend/scripts/bao_cao_hsq_xa.py tính định kỳ vào bao_cao_hsq_xa_cache.

const COLUMNS = [
  { key: "so_nhap_bieu", label: "Số đã nhập biểu (trên webgis)" },
  { key: "ds_tai_ve", label: "DS tải về" },
  { key: "thieu_hsq", label: "Thiếu HSQ - gửi xã" },
  { key: "thieu_hsq_chinh", label: "Thiếu HSQ (GCN/ĐĐK) - gửi xã" },
  { key: "thieu_tbxn_chua_day", label: "Thiếu TBXN (chưa đẩy)" },
  { key: "thieu_tbxn_da_day", label: "Thiếu TBXN (nhưng đã đẩy)" },
  { key: "chua_ky_so", label: "Chưa ký số" },
  { key: "vuot_dung_luong", label: "File vượt dung lượng" },
];

const GHI_CHU = {
  so_nhap_bieu: "Số thửa có biểu trên webgis (nộp qua form + nạp từ Google Sheet).",
  ds_tai_ve: "Số thửa có hồ sơ quét (ít nhất 1 file) trên máy chủ.",
  thieu_hsq: "Thửa chưa có file hồ sơ quét nào trên máy chủ (kể cả thửa nhập qua Google Sheet chưa tải HSQ từ Drive). DS tải về + Thiếu HSQ = số thửa đã nhập biểu.",
  thieu_hsq_chinh: "Trong số thửa đã có HSQ: thiếu file chính (GCN hoặc đơn đăng ký).",
  thieu_tbxn_chua_day: "Trong số thửa đã có HSQ: đơn đăng ký (chưa có GCN) thiếu Thông báo xác nhận, chưa đẩy VBDLIS.",
  thieu_tbxn_da_day: "Trong số thửa đã có HSQ: đơn đăng ký thiếu Thông báo xác nhận nhưng đã đẩy VBDLIS / đã lên Nhóm 1-2.",
  chua_ky_so: "Trong số thửa đã có HSQ: file chính không có chữ ký số.",
  vuot_dung_luong: "Trong số thửa đã có HSQ: có file lớn hơn 15 MB.",
};

function formatSo(v) {
  return v ? Number(v).toLocaleString("vi-VN") : "";
}

function formatCapNhatLuc(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

function cong(rows) {
  const t = {};
  COLUMNS.forEach(({ key }) => {
    t[key] = rows.reduce((s, r) => s + (r[key] || 0), 0);
  });
  return t;
}

export default function TongHopHsqPage({ onNavigateHome }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    getTongHopHsq({ signal: controller.signal })
      .then((body) => setData(body))
      .catch((err) => {
        if (err.name !== "AbortError") setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  // Gom theo khu vực (cột nhom), giữ thứ tự thu_tu; mỗi khu vực có dòng cộng riêng.
  const { nhomList, tongAll } = useMemo(() => {
    const all = data?.theo_xa || [];
    const list = [];
    all.forEach((r) => {
      const ten = r.nhom || "Khác";
      let g = list.find((x) => x.ten === ten);
      if (!g) list.push((g = { ten, rows: [] }));
      g.rows.push(r);
    });
    list.forEach((g) => {
      g.tong = cong(g.rows);
    });
    return { nhomList: list, tongAll: cong(all) };
  }, [data]);

  const oSo = (row, key) => <td key={key}>{formatSo(row[key])}</td>;
  let stt = 0;

  return (
    <main className="toolsShell">
      <header className="topbar">
        <div className="brandMark">GIS</div>
        <div>
          <h1>
            Tổng hợp hồ sơ quét theo xã
            {data?.cap_nhat_luc && (
              <span
                title="Số liệu tự làm mới định kỳ"
                style={{ marginLeft: 10, fontSize: "0.6em", fontWeight: 500, opacity: 0.75, whiteSpace: "nowrap" }}
              >
                🕒 cập nhật lúc {formatCapNhatLuc(data.cap_nhat_luc)}
              </span>
            )}
          </h1>
          <p>Mọi cột đếm theo thửa đất — 1 thửa có nhiều file hoặc nhiều dòng biểu chỉ tính 1 lần.</p>
        </div>
        <a
          className="backLink"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            onNavigateHome?.();
          }}
        >
          ← Về bản đồ
        </a>
      </header>

      <section className="dashboardWrap">
        {loading && <div className="notice">Đang tải số liệu…</div>}
        {error && (
          <div className="notice error">
            <strong>Không tải được số liệu</strong>
            <span>{error}</span>
          </div>
        )}

        {!loading && !error && (
          <div className="statsTableWrap">
            <table className="statsTable">
              <thead>
                <tr>
                  <th>STT</th>
                  <th>Xã/phường</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} title={GHI_CHU[c.key]} style={{ whiteSpace: "normal", maxWidth: 120 }}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {nhomList.map((g) => [
                  <tr key={`kv-${g.ten}`} style={{ fontWeight: 700, background: "#f1f5f9" }}>
                    <td />
                    <td>
                      {g.ten} ({g.rows.length} xã/phường)
                    </td>
                    {COLUMNS.map((c) => oSo(g.tong, c.key))}
                  </tr>,
                  ...g.rows.map((r) => (
                    <tr key={r.ma_xa}>
                      <td>{++stt}</td>
                      <td style={{ paddingLeft: 18 }}>{r.ten_xa || r.ma_xa}</td>
                      {COLUMNS.map((c) => oSo(r, c.key))}
                    </tr>
                  )),
                ])}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td colSpan={2}>Tổng cộng</td>
                  {COLUMNS.map((c) => oSo(tongAll, c.key))}
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        <ul className="importHint" style={{ marginTop: 12, lineHeight: 1.6 }}>
          {COLUMNS.map((c) => (
            <li key={c.key}>
              <strong>{c.label}:</strong> {GHI_CHU[c.key]}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
