from __future__ import annotations

import os

from dotenv import load_dotenv

# Phải gọi TRƯỚC khi đọc os.getenv() bên dưới — bản gốc app.py gọi
# load_dotenv() ngay đầu file vì lý do tương tự. Không có dòng này, các
# biến trong backend/.env (SUPABASE_URL...) sẽ không được nạp khi chạy
# local (`python run.py`); trên Render biến môi trường đã có sẵn nên
# load_dotenv() không tìm thấy file .env và không làm gì (an toàn).
load_dotenv()


class Config:
    """Đọc toàn bộ biến môi trường dùng trong backend — tập trung một chỗ
    thay vì os.getenv() rải rác khắp routes/services. Không ép buộc giá trị
    phải có sẵn ở đây: các endpoint cần Supabase/Google vẫn tự báo lỗi rõ
    ràng lúc gọi (giữ đúng hành vi cũ của app.py), để backend khởi động
    được kể cả khi thiếu vài biến chưa cần dùng trong lần chạy đó.
    """

    DATABASE_URL = os.getenv(
        "DATABASE_URL", "postgresql://postgres:postgres@localhost:5433/webgis"
    )

    FRONTEND_URL = os.getenv("FRONTEND_URL", "*")
    IMPORT_TOKEN = os.getenv("IMPORT_TOKEN", "")
    # Mã riêng cho Ranh_GML_Tool (tool desktop xuất GML theo ranh, phát cho
    # máy khác) — CHỈ mở được /api/ranh-gml/*, khác IMPORT_TOKEN (mở mọi
    # endpoint nhập liệu/quản trị) nên phát ra ngoài an toàn hơn.
    RANH_GML_TOKEN = os.getenv("RANH_GML_TOKEN", "")
    # Mã riêng cho tool desktop thuadatgml chạy ở máy khác (GML, MPLIS, GCN,
    # Nhóm 3 theo ranh dự án, Ứng thửa) — CHỈ mở /api/tool/* (xem
    # routes/tool_routes.py), phát cho người dùng tool thay cho mật khẩu CSDL.
    TOOL_TOKEN = os.getenv("TOOL_TOKEN", "")
    # Khoá ký token đăng nhập tài khoản xã (app/services/auth_service.py). Bỏ
    # trống thì tự sinh 1 lần vào backend/data/.auth_secret (không đưa lên git).
    AUTH_SECRET = os.getenv("AUTH_SECRET", "")
    # Link Google Sheet danh mục hồ sơ gốc (chia sẻ "bất kỳ ai có link") — đồng bộ
    # định kỳ vào danh_muc_trong_kho, xem services/danh_muc_kho_service.py. Chỉ
    # đặt trong backend/.env (link chứa dữ liệu người sử dụng đất).
    DANH_MUC_KHO_SHEET_URL = os.getenv("DANH_MUC_KHO_SHEET_URL", "")

    GOOGLE_SERVICE_ACCOUNT_JSON = os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON", "")
    GOOGLE_DRIVE_ROOT_FOLDER_ID = os.getenv("GOOGLE_DRIVE_ROOT_FOLDER_ID", "")

    # Trang ẩn /nhom-4-ai: đọc hồ sơ quét bằng Google Gemini (xem
    # services/nhom4_ai_service.py). Không có key thì endpoint báo 503.
    GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
    GEMINI_MODEL = os.getenv("GEMINI_MODEL", "")

    PORT = int(os.getenv("PORT", "5000"))
    FLASK_DEBUG = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    RENDER_ENV = os.getenv("RENDER", "local")

    @property
    def allowed_origins(self):
        if self.FRONTEND_URL == "*":
            return "*"
        return [origin.strip() for origin in self.FRONTEND_URL.split(",") if origin.strip()]
