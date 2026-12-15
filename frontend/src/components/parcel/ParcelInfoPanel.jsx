import { useEffect, useState } from "react";

import { DU_AN_COLOR, DU_AN_LABEL, GCN_COLOR, GCN_LABEL, GROUP_LABELS, NGOAI_DS_COLOR, NGOAI_DS_LABEL, THAM_CHIEU_KG_COLOR, THAM_CHIEU_KG_LABEL, NONG_LAM_TRUONG_COLOR, NONG_LAM_TRUONG_LABEL, THUA_TRUNG_COLOR, getGroupColor, getGroupKey, isNgoaiDsGuiXa, isNhom12, isNongLamTruong, isThamChieuKg, isThuaTrung } from "../../utils/constants";
import { googleMapsDirectionsUrl } from "../../utils/geometry";
import ParcelMissingInfo from "./ParcelMissingInfo";
import { mauLoaiQuyHoach } from "../../services/quyHoachService";

function EmptyValue({ children }) {
  return children ? children : <span className="empty">Chưa có</span>;
}

// Phần quy hoạch của thửa (chỉ admin — App.jsx chỉ truyền quyHoach khi
// tài khoản quản trị): mỗi dòng 1 loại đất quy hoạch, màu khớp phần tô
// trên bản đồ, diện tích tính theo hình thể thửa.
function QuyHoachThua({ quyHoach, tieuDe = "Quy hoạch", ghiChu = "" }) {
  const { loading, data, error } = quyHoach;
  const fmt = (v) => Number(v || 0).toLocaleString("vi-VN", { maximumFractionDigits: 0 });
  const nguon = data?.phan?.find((p) => p.nguon)?.nguon;
  return (
    <div className="quyHoachThua" style={{ margin: "6px 0", fontSize: 12, lineHeight: 1.35 }}>
      <div
        style={{ fontWeight: 600, color: "#475569", marginBottom: 2 }}
        title={data?.co_quy_hoach ? `Nguồn ${nguon}; diện tích theo hình thể thửa (${fmt(data.dien_tich_hinh_the)} m²)` : undefined}
      >
        {tieuDe}{nguon ? ` (${nguon})` : ""}
        {ghiChu && <span style={{ fontWeight: 400, color: "#64748b" }}> · {ghiChu}</span>}
      </div>
      {loading && !data && <div className="empty">Đang tải…</div>}
      {error && <div style={{ color: "#b91c1c" }}>{error}</div>}
      {!loading && !error && data && !data.co_quy_hoach && <div className="empty">Ngoài vùng quy hoạch đã nạp</div>}
      {!error && data?.co_quy_hoach &&
        data.phan.map((p, i) => (
          <div
            key={i}
            style={{ display: "flex", alignItems: "center", gap: 5, padding: "1px 0" }}
            title={p.so_thua ? `${p.ten_nhom || "Ngoài quy hoạch"} · có trong ${p.so_thua} thửa` : p.ten_nhom ? `${p.ten_nhom}${p.giai_doan ? ` · ${p.giai_doan}` : ""}` : "Phần thửa không nằm trong vùng quy hoạch nào (thường là đường)"}
          >
            <span
              style={{
                flex: "0 0 10px", height: 10,
                border: p.loai_dat ? "1px solid #111827" : "1px dashed #111827",
                backgroundColor: mauLoaiQuyHoach(p.loai_dat),
              }}
            />
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {p.loai_dat ? p.ten_loai : "Ngoài QH (đường…)"}
            </span>
            <span style={{ whiteSpace: "nowrap", color: "#334155" }}>
              {fmt(p.dien_tich)} m² · <strong>{fmt(p.ty_le)}%</strong>
            </span>
          </div>
        ))}
    </div>
  );
}

// Khung "Thông tin thửa đất" bên phải bản đồ (desktop) / bottom-sheet
// (điện thoại, xem @media max-width:760px trong styles.css) — chỉ bố trí
// giao diện và truyền dữ liệu xuống component con (ParcelMissingInfo),
// không tự chứa logic gọi API/validate.
export default function ParcelInfoPanel({
  parcel,
  feature,
  xaNameByCode,
  onClose,
  onZoom,
  onNhapNhom4,
  quyHoach,
  quyHoachTongHop,
}) {
  // Trên điện thoại mặc định thu gọn (chỉ hiện số tờ/số thửa) — đỡ che
  // bản đồ. Đổi sang thửa khác thì thu gọn lại từ đầu, không giữ trạng
  // thái mở rộng của thửa trước. Nút "Xem chi tiết" trong drawerHeader
  // (chỉ hiện trên điện thoại) là cách duy nhất mở rộng/thu gọn.
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [parcel?.id]);

  if (!parcel) return null;

  const dangNhom12 = isNhom12(parcel.dong_bo?.phan_loai_ke_hoach_2959);

  return (
    <aside className={`parcelDrawer${expanded ? " expanded" : " collapsed"}`}>
      <div className="drawerHeader">
        <div>
          <strong>Thông tin thửa đất</strong>
          <span>Chi tiết thửa đang chọn</span>
        </div>

        <button
          type="button"
          className="drawerExpandButton"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
        >
          {expanded ? "▴ Thu gọn" : "▾ Xem chi tiết"}
        </button>

        <button type="button" className="drawerCloseButton" onClick={onClose} aria-label="Đóng thông tin thửa đất">
          ×
        </button>
      </div>

      <div className="parcelCard">
        <div className="parcelId">
          <div>
            <small>Số tờ</small>
            <strong>{parcel.so_to}</strong>
          </div>

          <span>/</span>

          <div>
            <small>Số thửa</small>
            <strong>{parcel.so_thua}</strong>
          </div>
        </div>

        <div className="drawerDetails">
        <dl>
          <div>
            <dt>Xã / phường</dt>
            <dd>
              <EmptyValue>{xaNameByCode[parcel.ma_xa] || parcel.ma_xa}</EmptyValue>
            </dd>
          </div>

          <div>
            <dt>Mục đích</dt>
            <dd>
              <span className="tag">{parcel.muc_dich_su_dung}</span>
            </dd>
          </div>

          <div>
            <dt>Diện tích</dt>
            <dd>{Number(parcel.dien_tich).toLocaleString("vi-VN")} m²</dd>
          </div>

          {[
            ["Tên chủ sử dụng", parcel.ten_chu],
            ["Tên chủ ĐK (sổ mục kê cũ)", parcel.ten_chu_dk],
          ].map(([nhan, giaTri]) => (
            <div key={nhan}>
              <dt>{nhan}</dt>
              <dd>
                {parcel.an_thong_tin_chu ? (
                  <span className="empty">🔒 Đăng nhập tài khoản xã để xem</span>
                ) : (
                  <EmptyValue>{giaTri}</EmptyValue>
                )}
              </dd>
            </div>
          ))}

          <div>
            <dt>Phân loại KH 2959</dt>
            <dd>
              <span
                className="tag"
                style={{
                  color: "white",
                  backgroundColor: getGroupColor(parcel.dong_bo?.phan_loai_ke_hoach_2959),
                }}
              >
                {parcel.dong_bo?.phan_loai_ke_hoach_2959 ||
                  GROUP_LABELS[getGroupKey(parcel.dong_bo?.phan_loai_ke_hoach_2959)]}
              </span>
            </dd>
          </div>

          {isThamChieuKg(parcel) && (
            <div>
              <dt>Ghi chú</dt>
              <dd>
                <span className="tag" style={{ color: "#14532d", backgroundColor: THAM_CHIEU_KG_COLOR }}>
                  {THAM_CHIEU_KG_LABEL}
                </span>
              </dd>
            </div>
          )}

          {!dangNhom12 && (
            <div>
              <dt>Dữ liệu GCN</dt>
              <dd>
                <span
                  className="tag"
                  style={{
                    color: parcel.co_gcn ? "white" : "#334155",
                    backgroundColor: parcel.co_gcn ? GCN_COLOR : "#e2e8f0",
                  }}
                >
                  {parcel.co_gcn ? GCN_LABEL : "Thửa đất chưa nhập biểu"}
                </span>
              </dd>
            </div>
          )}

          {isNongLamTruong(parcel) && (
            <div>
              <dt>Nông lâm trường</dt>
              <dd>
                <span className="tag" style={{ color: "white", backgroundColor: NONG_LAM_TRUONG_COLOR }}>
                  {NONG_LAM_TRUONG_LABEL}
                </span>
              </dd>
            </div>
          )}

          {isThuaTrung(parcel) && (
            <div>
              <dt>Thửa trùng</dt>
              <dd>
                <span className="tag" style={{ color: "#1c1917", backgroundColor: THUA_TRUNG_COLOR, whiteSpace: "normal" }}>
                  {parcel.thua_trung_ghi_chu}
                </span>
              </dd>
            </div>
          )}

          {isNgoaiDsGuiXa(parcel) && (
            <div>
              <dt>Danh sách gửi xã</dt>
              <dd>
                <span className="tag" style={{ color: "white", backgroundColor: NGOAI_DS_COLOR }}>
                  {NGOAI_DS_LABEL}
                </span>
              </dd>
            </div>
          )}

          {!dangNhom12 && parcel.thuoc_du_an && (
            <div>
              <dt>Ranh vùng dự án</dt>
              <dd>
                <span className="tag" style={{ color: "white", backgroundColor: DU_AN_COLOR }}>
                  {DU_AN_LABEL}
                </span>
              </dd>
            </div>
          )}
        </dl>

        {quyHoachTongHop && (
          <QuyHoachThua
            quyHoach={quyHoachTongHop}
            tieuDe={`Quy hoạch ${quyHoachTongHop.so_thua} thửa đã chọn`}
            ghiChu={
              quyHoachTongHop.loading
                ? `đang tải ${quyHoachTongHop.da_tai}/${quyHoachTongHop.so_thua}`
                : quyHoachTongHop.bi_cat
                  ? "chỉ tính 300 thửa đầu"
                  : ""
            }
          />
        )}
        {quyHoach && <QuyHoachThua quyHoach={quyHoach} tieuDe={quyHoachTongHop ? "Quy hoạch thửa đang xem" : "Quy hoạch"} />}

        <ParcelMissingInfo dongBo={parcel.dong_bo} />

        <button type="button" className="zoomButton" onClick={onZoom}>
          Phóng đến thửa
        </button>

        {!dangNhom12 && (
          <button type="button" className="zoomButton nhom4EntryButton" onClick={() => onNhapNhom4?.(parcel)}>
            📝 Nhập dữ liệu (biểu Nhóm 4)
          </button>
        )}

        {feature && (
          <a
            className="directionsButton"
            href={googleMapsDirectionsUrl(feature)}
            target="_blank"
            rel="noopener noreferrer"
          >
            🧭 Chỉ đường Google Maps
          </a>
        )}
        </div>
      </div>
    </aside>
  );
}
