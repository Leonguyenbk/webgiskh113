import { request } from "./api";

// Token đăng nhập tài khoản xã lưu ở localStorage (mỗi trình duyệt riêng).
// Bọc try/catch: chế độ ẩn danh/chặn lưu trữ thì coi như chưa đăng nhập.
const KEY = "webgis_tai_khoan_xa";

export function layPhien() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function layToken() {
  return layPhien()?.token || "";
}

function luuPhien(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* không lưu được thì chỉ đăng nhập trong lần tải trang này */
  }
}

export function xoaPhien() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* bỏ qua */
  }
}

export async function dangNhap(tenDangNhap, matKhau) {
  const data = await request("/api/auth/dang-nhap", {
    method: "POST",
    body: { ten_dang_nhap: tenDangNhap, mat_khau: matKhau },
    errorFallback: "Không đăng nhập được",
  });
  luuPhien(data);
  return data;
}

export async function kiemTraPhien() {
  if (!layToken()) return null;
  try {
    const info = await request("/api/auth/toi");
    return info;
  } catch {
    xoaPhien();
    return null;
  }
}

export async function doiMatKhau(matKhauCu, matKhauMoi) {
  const data = await request("/api/auth/doi-mat-khau", {
    method: "POST",
    body: { mat_khau_cu: matKhauCu, mat_khau_moi: matKhauMoi },
    errorFallback: "Không đổi được mật khẩu",
  });
  luuPhien(data);
  return data;
}
