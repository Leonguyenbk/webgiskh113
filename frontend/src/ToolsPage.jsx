export default function ToolsPage({
  onNavigateHome,
  onNavigateExportGcnNhom3,
  onNavigateNhom4,
  onNavigateRanhThon,
  onNavigateBanDoNen,
  onNavigateDanhSachThuaDat,
  onNavigateThongKeNguonNhap,
  onNavigateNhom3ConThieu,
  onNavigateNhom3Dashboard,
  onNavigateKhuVucDongHoa,
  onNavigateNhom3TyLe,
  onNavigateTongHopHsq,
  onNavigateDanhMucHoSo,
  onNavigateDanhMucKho,
}) {
  const ADMIN_TOOLS = [
    {
      name: "🗂 Tổng hợp hồ sơ quét",
      description: "Theo xã: số biểu đã nhập, file scan, thiếu hồ sơ quét, thiếu TBXN, chưa ký số, file vượt dung lượng.",
      onNavigate: onNavigateTongHopHsq,
    },
    {
      name: "⬇ Xuất Excel Nhóm 3",
      description: "Xuất thông tin thu thập được theo mẫu.",
      onNavigate: onNavigateExportGcnNhom3,
    },
    {
      name: "📝 Nhập biểu Nhóm 4",
      description: "Nhập biểu mẫu thu thập dữ liệu thửa đất (Hộ gia đình/Tổ chức), lưu vào cơ sở dữ liệu, hồ sơ quét lên Google Drive.",
      onNavigate: onNavigateNhom4,
    },
    {
      name: "📦 Danh mục trong kho",
      description: "Gửi file biểu tách dòng CSDL (danh mục hồ sơ đưa lên VBDLIS), cập nhật danh mục trong kho theo hồ sơ — gửi lại file để cập nhật tờ/thửa mới.",
      onNavigate: onNavigateDanhMucKho,
    },
    {
      name: "🗺️ Nhập ranh giới thôn",
      description: "Nhập file Shapefile (.zip) ranh giới thôn vào cơ sở dữ liệu, hiển thị dạng viền trên bản đồ.",
      onNavigate: onNavigateRanhThon,
    },
    {
      name: "🗺️ Quản lý bản đồ nền",
      description: "Quản lý tờ bản đồ raster chuyển đổi từ DGN (mã xã + số tờ), tải tile lên máy chủ lưu trữ.",
      onNavigate: onNavigateBanDoNen,
    },
    {
      name: "📋 Danh sách thửa đã nhập",
      description: "Tra cứu từng dòng dữ liệu GCN (du_lieu_gcn) theo xã/phường — tên xã, số tờ, số thửa, mã định danh, ngày nhập.",
      onNavigate: onNavigateDanhSachThuaDat,
    },
    {
      name: "📈 Thống kê nguồn nhập",
      description: "Tổng số thửa đã nhập toàn dự án, tách số thửa nhập từ biểu Nhóm 4 (form) và số thửa nhập từ nguồn khác (đồng bộ Google Sheet).",
      onNavigate: onNavigateThongKeNguonNhap,
    },
    {
      name: "📉 Nhóm 3 — thửa còn thiếu dữ liệu",
      description: "Đối chiếu danh sách thửa cần thu thập (Nhóm 3) với Nhóm 1 và dữ liệu đã thu thập — lọc theo xã, tách thửa có/không có bản đồ.",
      onNavigate: onNavigateNhom3ConThieu,
    },
    {
      name: "📊 Nhóm 3 — Dashboard tỉ lệ & tốc độ",
      description: "So sánh tỉ lệ hoàn thành và tốc độ xử lý (thửa/ngày) giữa các xã/phường, kèm trend theo thời gian.",
      onNavigate: onNavigateNhom3Dashboard,
    },
    {
      name: "📋 Nhóm 3 — tỷ lệ so với số gửi xuống",
      description: "Theo xã: số lượng gửi xuống (đã trừ dự án), Nhóm 1 và đã nhập biểu trong danh sách, tổng và tỷ lệ.",
      onNavigate: onNavigateNhom3TyLe,
    },
    {
      name: "🥧 Khu vực Đông Hòa — tiến độ nhập biểu",
      description: "Tốc độ nhập biểu, tỷ lệ hoàn thành và biểu đồ bánh của 3 đơn vị khu vực Đông Hòa.",
      onNavigate: onNavigateKhuVucDongHoa,
    },
    {
      name: "🗂️ Danh mục hồ sơ lưu trữ",
      description: "Nhập và tra cứu danh mục hồ sơ lưu trữ theo mẫu MAUFILE.xlsx — chặn nhập trùng số sêri GCN đã có trên hệ thống.",
      onNavigate: onNavigateDanhMucHoSo,
    },
  ];

  return (
    <main className="toolsShell">
      <header className="topbar">
        <div className="brandMark">GIS</div>
        <div>
          <h1>Công cụ</h1>
          <p>Tải công cụ ngoài và các trang nhập/quản lý dữ liệu</p>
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

      <section className="toolsGrid">
        {ADMIN_TOOLS.map((tool) => (
          <article className="toolCard" key={tool.name}>
            <h2>{tool.name}</h2>
            <p>{tool.description}</p>
            <a
              className="downloadButton"
              href="#"
              onClick={(event) => {
                event.preventDefault();
                tool.onNavigate?.();
              }}
            >
              Mở
            </a>
          </article>
        ))}
      </section>
    </main>
  );
}
