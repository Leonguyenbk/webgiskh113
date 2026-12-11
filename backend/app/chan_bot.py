"""Chặn trang ngoài kéo số liệu của webgis bằng Google Apps Script / Google Sheet (05/12/2026).

kh113.info.vn (Apps Script) lấy số Nhóm 3 của mình rồi cộng/trừ, hiển thị số không đúng
(đối chiếu: BAOCAO/DOI_CHIEU_KH113_INFO_VN_VOI_CSDL_20261205_2315.xlsx). Log cho thấy dải IP
Google (34.116.x, 34.127.x, 107.178.x) gọi /api/nhom3-con-thieu/*, /api/gcn-danh-sach,
/api/parcels/search... Hệ thống của mình không có Apps Script nào gọi /api của webgis.

UrlFetchApp luôn gửi User-Agent chứa "Google-Apps-Script" (không tự bỏ được); IMPORTDATA/
IMPORTHTML/IMPORTXML của Google Sheet gửi "GoogleDocs; apps-spreadsheets". Chặn cả hai ở /api,
ghi log từng lượt bị chặn vào logs/chan_bot.log.
"""
from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path

from flask import Flask, jsonify, request

CHAN_UA = re.compile(r"Google-Apps-Script|apps-spreadsheets|GoogleDocs", re.I)
# Đường dẫn (tiền tố) vẫn cho Apps Script/Google Sheet gọi — user mở lại 06/12/2026.
CHO_PHEP = ("/api/gcn-danh-sach", "/api/nhom3-con-thieu/")
LOG_PATH = Path(__file__).resolve().parent.parent / "logs" / "chan_bot.log"
_logger = logging.getLogger("webgis.chan_bot")


def init_chan_bot(app: Flask) -> None:
    if not _logger.handlers:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        h = logging.FileHandler(LOG_PATH, encoding="utf-8")
        h.setFormatter(logging.Formatter("%(message)s"))
        _logger.addHandler(h)
        _logger.setLevel(logging.INFO)
        _logger.propagate = False

    @app.before_request
    def _chan_google_script():
        if not request.path.startswith("/api/") or request.path.startswith(CHO_PHEP):
            return None
        ua = request.headers.get("User-Agent", "")
        if not CHAN_UA.search(ua):
            return None
        try:
            _logger.info(json.dumps({
                "luc": time.strftime("%Y-%m-%d %H:%M:%S"),
                "ip": request.headers.get("CF-Connecting-IP") or request.remote_addr,
                "path": request.full_path if request.query_string else request.path,
                "ua": ua[:300],
            }, ensure_ascii=False))
        except Exception:
            pass
        return jsonify({"error": "Không cho phép truy cập tự động."}), 403
