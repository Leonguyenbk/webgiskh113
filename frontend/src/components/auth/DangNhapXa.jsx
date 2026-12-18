import { useEffect, useState } from "react";

import { dangNhap, doiMatKhau, kiemTraPhien, layPhien, xoaPhien } from "../../services/authService";

// Nút đăng nhập tài khoản xã trên thanh đầu trang bản đồ. Đăng nhập/đăng
// xuất xong tải lại trang để các lô thửa đã tải lấy lại đúng quyền xem tên
// chủ (backend lọc theo token — xem backend/app/services/auth_service.py).
export default function DangNhapXa() {
  const [phien, setPhien] = useState(() => layPhien());
  const [moForm, setMoForm] = useState(null); // null | "dang-nhap" | "doi-mat-khau"
  const [moMenu, setMoMenu] = useState(false);
  const [ten, setTen] = useState("");
  const [mk, setMk] = useState("");
  const [mkMoi, setMkMoi] = useState("");
  const [mkMoi2, setMkMoi2] = useState("");
  const [loi, setLoi] = useState("");
  const [dangGui, setDangGui] = useState(false);

  useEffect(() => {
    if (!phien) return;
    kiemTraPhien().then((info) => {
      if (!info) {
        setPhien(null);
        window.location.reload();
      }
    });
    // chỉ kiểm tra 1 lần khi mở trang
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dong = () => {
    setMoForm(null);
    setLoi("");
    setMk("");
    setMkMoi("");
    setMkMoi2("");
  };

  async function guiDangNhap(event) {
    event.preventDefault();
    setLoi("");
    setDangGui(true);
    try {
      await dangNhap(ten.trim(), mk);
      window.location.reload();
    } catch (err) {
      setLoi(err.message);
      setDangGui(false);
    }
  }

  async function guiDoiMatKhau(event) {
    event.preventDefault();
    setLoi("");
    if (mkMoi !== mkMoi2) {
      setLoi("Hai lần nhập mật khẩu mới không khớp");
      return;
    }
    setDangGui(true);
    try {
      const data = await doiMatKhau(mk, mkMoi);
      setPhien(data);
      setDangGui(false);
      dong();
    } catch (err) {
      setLoi(err.message);
      setDangGui(false);
    }
  }

  function dangXuat() {
    xoaPhien();
    window.location.reload();
  }

  return (
    <div className="dangNhapXa">
      {phien ? (
        <button type="button" className="backLink dangNhapNut" onClick={() => setMoMenu((v) => !v)} title="Tài khoản đang đăng nhập">
          👤 {phien.ten_xa || phien.ten_dang_nhap} ▾
        </button>
      ) : (
        <button type="button" className="backLink dangNhapNut" onClick={() => setMoForm("dang-nhap")}>
          🔒 Đăng nhập xã
        </button>
      )}

      {phien && moMenu && (
        <div className="dangNhapMenu" onMouseLeave={() => setMoMenu(false)}>
          <div className="dangNhapMenuTen">
            <strong>{phien.ten_xa}</strong>
            <span>Tài khoản: {phien.ten_dang_nhap}</span>
          </div>
          <button type="button" onClick={() => { setMoMenu(false); setMoForm("doi-mat-khau"); }}>Đổi mật khẩu</button>
          <button type="button" onClick={dangXuat}>Đăng xuất</button>
        </div>
      )}

      {moForm && (
        <div className="dangNhapNen" onMouseDown={(e) => { if (e.target === e.currentTarget) dong(); }}>
          <form className="dangNhapHop" onSubmit={moForm === "dang-nhap" ? guiDangNhap : guiDoiMatKhau}>
            <h2>{moForm === "dang-nhap" ? "Đăng nhập tài khoản xã" : "Đổi mật khẩu"}</h2>
            {moForm === "dang-nhap" ? (
              <>
                <p className="dangNhapGhiChu">Đăng nhập để xem tên chủ sử dụng, địa chỉ của các thửa thuộc xã/phường mình.</p>
                <label>
                  Tên đăng nhập (mã xã)
                  <input value={ten} onChange={(e) => setTen(e.target.value)} autoFocus autoComplete="username" inputMode="text" />
                </label>
                <label>
                  Mật khẩu
                  <input type="password" value={mk} onChange={(e) => setMk(e.target.value)} autoComplete="current-password" />
                </label>
              </>
            ) : (
              <>
                <label>
                  Mật khẩu hiện tại
                  <input type="password" value={mk} onChange={(e) => setMk(e.target.value)} autoFocus autoComplete="current-password" />
                </label>
                <label>
                  Mật khẩu mới (ít nhất 8 ký tự)
                  <input type="password" value={mkMoi} onChange={(e) => setMkMoi(e.target.value)} autoComplete="new-password" />
                </label>
                <label>
                  Nhập lại mật khẩu mới
                  <input type="password" value={mkMoi2} onChange={(e) => setMkMoi2(e.target.value)} autoComplete="new-password" />
                </label>
              </>
            )}
            {loi && <div className="dangNhapLoi">{loi}</div>}
            <div className="dangNhapNutBar">
              <button type="button" onClick={dong} disabled={dangGui}>Huỷ</button>
              <button type="submit" className="chinh" disabled={dangGui || (moForm === "dang-nhap" ? !ten || !mk : !mk || !mkMoi)}>
                {dangGui ? "Đang gửi…" : moForm === "dang-nhap" ? "Đăng nhập" : "Đổi mật khẩu"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
