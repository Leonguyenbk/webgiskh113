import { request } from "./api";
import { layPhien } from "./authService";

// Quy hoạch sử dụng đất cắt theo thửa — CHỈ tài khoản quản trị (backend
// cũng chặn 403 với người khác, kiểm tra ở đây chỉ để khỏi gọi thừa).
export function laAdmin() {
  return layPhien()?.vai_tro === "admin";
}

export function getQuyHoachThua(thuaId, { signal } = {}) {
  return request(`/api/quy-hoach/thua/${encodeURIComponent(thuaId)}`, {
    signal,
    errorFallback: "Không tải được quy hoạch của thửa",
  });
}

// Màu theo loại đất quy hoạch (gần quy ước bản vẽ quy hoạch: ở = vàng/cam,
// cây xanh = xanh lá, công cộng = đỏ/hồng, nước = xanh dương...).
const MAU_LOAI = {
  Donvio: "#f6c343",
  DancuNT: "#e9b872",
  Honhop: "#f08c3a",
  CayxanhCCdothi: "#3fa34d",
  CayxanhCD: "#2e7d32",
  CayxanhSDHC: "#7cb342",
  Rungsanxuat: "#1b5e20",
  DVCCdothi: "#e53935",
  "DVCC ngoai do thi": "#ef6c6c",
  Coquan: "#c2185b",
  Coquandothi: "#c2185b",
  Yte: "#d81b60",
  YteNDT: "#d81b60",
  Daotao: "#ad1457",
  TruonghocTHPT: "#ad1457",
  Vanhoathethao: "#8e24aa",
  Vanhoathethaongoaidothi: "#8e24aa",
  Dulich: "#ab47bc",
  Trungtamdoimoisangtao: "#5e35b1",
  Congnghiep: "#6d4c41",
  NongnghiepCNC: "#9ccc65",
  Songsuoi: "#1e88e5",
  Honuoc: "#42a5f5",
  Anninh: "#455a64",
  Quocphong: "#37474f",
  Nghiatrang: "#757575",
  HTkhacdoingoai: "#90a4ae",
  HTkhacdothi: "#90a4ae",
  Giaothongdothi: "#bdbdbd",
};

export const MAU_NGOAI_QH = "#ffffff";

export function mauLoaiQuyHoach(loaiDat) {
  if (!loaiDat) return MAU_NGOAI_QH;
  return MAU_LOAI[loaiDat] || "#00acc1";
}
