"""API cho tool desktop thuadatgml (D:\\QUANGTUAN\\thuadatgml) chạy ở MÁY KHÁC.

Trước đây tool nối thẳng PostgreSQL (database_url + mật khẩu CSDL trong
config.local.json) nên chỉ chạy được trên máy chủ: máy ngoài không vào được
cổng 5433 (máy chủ ra Internet qua Cloudflare Tunnel, chỉ chuyển HTTP) và
không được phát mật khẩu CSDL. Nay tool gọi qua HTTPS:

- Mã xác thực riêng TOOL_TOKEN (header X-Tool-Token) — CHỈ mở /api/tool/*,
  khác IMPORT_TOKEN (mở mọi endpoint quản trị). IMPORT_TOKEN vẫn được nhận
  (dùng trên máy chủ).
- Chỉ gọi được các hàm Postgres trong TOOL_RPC (đúng các hàm tool đang dùng)
  và các thao tác đặt tên sẵn trong _OPS — KHÔNG có SQL tự do.
- Mọi lệnh chạy NỀN (thread riêng, kết nối CSDL riêng): POST /api/tool/run
  chờ tối đa ~20s, xong thì trả luôn kết quả, chưa xong thì trả job_id để
  tool hỏi lại GET /api/tool/job/<id> (mỗi lần chờ tối đa ~20s). Nhờ vậy lệnh
  dài (dò ranh dự án tới 600s) không bị Cloudflare cắt ở mốc 100s.
- POST /api/tool/job/<id>/cancel: pg_cancel_backend đúng kết nối của lệnh đó
  (thay cho nút "Dừng" trước đây gọi conn.cancel() trực tiếp).
"""
from __future__ import annotations

import datetime as _dt
import decimal
import json
import re
import threading
import time
import uuid

import psycopg2
import psycopg2.errors
import psycopg2.extras
from flask import Blueprint, Response, current_app, jsonify, request

tool_bp = Blueprint("tool", __name__)

# Hàm Postgres tool được gọi (tab GML, MPLIS, Nhóm 3 theo ranh dự án, Ứng thửa).
TOOL_RPC = {
    "list_xa_phuong",
    "list_ma_xa",
    "delete_thua_dat_not_in",
    "upsert_thua_dat_diff",
    "batch_upsert_dong_bo_du_lieu",
    "cap_nhat_ten_chu_mplis",
    "thua_dat_nhom3_trong_ranh",
    "luu_ranh_du_an_va_danh_dau_nhom3",
    "danh_sach_ranh_du_an",
    "huy_danh_dau_du_an_nhom3",
    "thua_dat_ung_thua_cu",
}

MAX_TIMEOUT_S = 900          # trần statement_timeout cho 1 lệnh
WAIT_S = 20                  # mỗi request HTTP chờ tối đa (< 100s của Cloudflare)
JOB_TTL_S = 15 * 60          # giữ kết quả chưa lấy tối đa 15 phút
MAX_RUNNING = 8              # số lệnh nền chạy đồng thời tối đa

_jobs: dict[str, dict] = {}
_lock = threading.Lock()
_IDENT = re.compile(r"^[a-z_][a-z0-9_]*$")


def _check_token() -> bool:
    tool = current_app.config.get("TOOL_TOKEN", "")
    if tool and request.headers.get("X-Tool-Token", "") == tool:
        return True
    imp = current_app.config.get("IMPORT_TOKEN", "")
    # Khác check_import_token(): KHÔNG mở cửa khi chưa cấu hình mã nào.
    return bool(imp) and request.headers.get("X-Import-Token", "") == imp


def _unauthorized():
    return jsonify({"error": "Mã xác thực tool (tool_token) không đúng"}), 401


def _json_default(v):
    if isinstance(v, decimal.Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, (_dt.datetime, _dt.date, _dt.time)):
        return v.isoformat()
    if isinstance(v, (bytes, memoryview)):
        return bytes(v).hex()
    return str(v)


def _adapt(value):
    """Giống db._adapt của tool: dict / list-các-dict -> jsonb; list thường -> mảng."""
    if isinstance(value, dict):
        return psycopg2.extras.Json(value)
    if isinstance(value, (list, tuple)) and any(isinstance(x, (dict, list)) for x in value):
        return psycopg2.extras.Json(list(value))
    return value


def _pg_msg(exc: Exception) -> str:
    msg = (getattr(exc, "pgerror", None) or str(exc) or exc.__class__.__name__).strip()
    return msg.splitlines()[0] if msg else "Lỗi cơ sở dữ liệu"


# ---------------- thao tác chạy trong thread nền ----------------

def _rpc(cur, fn: str, args: dict):
    cur.execute(
        "select proretset from pg_proc where proname = %s and pronamespace = 'public'::regnamespace limit 1",
        (fn,),
    )
    row = cur.fetchone()
    if row is None:
        raise ValueError(f"Không có hàm public.{fn}")
    is_set = bool(row["proretset"])
    args_sql = ", ".join(f"{k} => %({k})s" for k in args)
    cur.execute(f"select * from public.{fn}({args_sql})", {k: _adapt(v) for k, v in args.items()})
    rows = cur.fetchall()
    if is_set:
        return [dict(r) for r in rows]
    if not rows:
        return None
    values = list(rows[0].values())
    return values[0] if len(values) == 1 else dict(rows[0])


def _op_ping(cur, conn, args):
    cur.execute("select current_database() as db, (select count(*) from public.thua_dat) as n")
    return dict(cur.fetchone())


def _op_nguon_list(cur, conn, args):
    where = " where kich_hoat" if args.get("only_active") else ""
    cur.execute(f"select ma_nguon, ten_nguon, url, kich_hoat from public.nguon_gcn{where} order by ma_nguon")
    return [dict(r) for r in cur.fetchall()]


def _op_nguon_create(cur, conn, args):
    cur.execute(
        "insert into public.nguon_gcn (ma_nguon, ten_nguon, url, kich_hoat) values (%s, %s, %s, %s)",
        (str(args["ma_nguon"]), str(args.get("ten_nguon") or ""), str(args["url"]), bool(args.get("kich_hoat", True))),
    )
    return cur.rowcount


def _op_nguon_update(cur, conn, args):
    fields = {k: v for k, v in (args.get("fields") or {}).items() if k in ("ten_nguon", "url", "kich_hoat")}
    if not fields:
        return 0
    sets = ", ".join(f"{k} = %s" for k in fields) + ", updated_at = now()"
    cur.execute(f"update public.nguon_gcn set {sets} where ma_nguon = %s", list(fields.values()) + [str(args["ma_nguon"])])
    return cur.rowcount


def _op_nguon_delete(cur, conn, args):
    cur.execute("delete from public.nguon_gcn where ma_nguon = %s", (str(args["ma_nguon"]),))
    return cur.rowcount


def _op_nguon_import(cur, conn, args):
    """Thêm nhiều nguồn trong 1 giao dịch (tất cả hoặc không gì cả) — như
    gcn_sync.import_nguon_gcn_csv của tool (tool tự lọc nguồn đã có)."""
    rows = args.get("rows") or []
    conn.autocommit = False
    try:
        psycopg2.extras.execute_values(
            cur,
            "insert into public.nguon_gcn (ma_nguon, ten_nguon, url, kich_hoat) values %s",
            [(str(r["ma_nguon"]), str(r.get("ten_nguon") or ""), str(r["url"]), bool(r.get("kich_hoat", True))) for r in rows],
            page_size=500,
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.autocommit = True
    return len(rows)


def _op_gcn_sync_source(cur, conn, args, app=None):
    """Đồng bộ 1 nguồn Google Sheet NGAY TRÊN MÁY CHỦ (service account của
    máy chủ) — máy tool không cần service_account.json, không phải tải cả
    chục nghìn dòng lên. Cùng hàm với lịch đồng bộ mỗi giờ."""
    import gcn_sync  # backend/gcn_sync.py

    with app.app_context():
        return gcn_sync.sync_source(str(args["ma_nguon"]), str(args.get("ten_nguon") or ""), str(args["url"]))


_OPS = {
    "op.ping": _op_ping,
    "op.nguon_list": _op_nguon_list,
    "op.nguon_create": _op_nguon_create,
    "op.nguon_update": _op_nguon_update,
    "op.nguon_delete": _op_nguon_delete,
    "op.nguon_import": _op_nguon_import,
    "op.gcn_sync_source": _op_gcn_sync_source,
}


def _worker(job: dict, dsn: str, app) -> None:
    conn = None
    try:
        conn = psycopg2.connect(dsn, connect_timeout=10)
        conn.autocommit = True
        job["pid"] = conn.get_backend_pid()
        if job["cancel"]:
            raise psycopg2.errors.QueryCanceled("canceling statement due to user request")
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("set statement_timeout = %s", (int(job["timeout"] * 1000),))
            fn, args = job["fn"], job["args"]
            if fn == "op.gcn_sync_source":
                result = _op_gcn_sync_source(cur, conn, args, app=app)
            elif fn in _OPS:
                result = _OPS[fn](cur, conn, args)
            else:
                result = _rpc(cur, fn, args)
        job["result_json"] = json.dumps(result, default=_json_default, ensure_ascii=False)
        job["status"] = "done"
    except psycopg2.errors.QueryCanceled:
        job["status"] = "error"
        job["error"] = "Lệnh đã bị huỷ" if job["cancel"] else f"Câu lệnh chạy quá {job['timeout']}s nên bị huỷ"
        job["canceled"] = True
    except psycopg2.Error as exc:
        job["status"] = "error"
        job["error"] = _pg_msg(exc)
    except Exception as exc:  # noqa: BLE001 - lỗi nghiệp vụ (đọc Sheet, tham số sai...) phải báo rõ về tool
        job["status"] = "error"
        job["error"] = str(exc) or exc.__class__.__name__
        app.logger.warning("tool job %s (%s) loi: %s", job["id"], job["fn"], exc)
    finally:
        job["finished"] = time.time()
        if conn is not None:
            try:
                conn.close()
            except psycopg2.Error:
                pass
        job["event"].set()


def _cleanup() -> None:
    now = time.time()
    with _lock:
        for k in [k for k, j in _jobs.items() if j.get("finished") and now - j["finished"] > JOB_TTL_S]:
            _jobs.pop(k, None)


def _reply(job: dict, wait: float):
    job["event"].wait(timeout=max(0.0, min(wait, WAIT_S)))
    if job["status"] == "running":
        return jsonify({"done": False, "job_id": job["id"], "elapsed": round(time.time() - job["started"], 1)})
    with _lock:
        _jobs.pop(job["id"], None)
    if job["status"] == "error":
        return jsonify({"done": True, "error": job["error"], "canceled": bool(job.get("canceled"))}), 200
    body = '{"done": true, "result": ' + job["result_json"] + "}"
    return Response(body, mimetype="application/json")


# ---------------- endpoint ----------------

@tool_bp.get("/api/tool/kiem-tra")
def kiem_tra():
    if not _check_token():
        return _unauthorized()
    return jsonify({"ok": True, "rpc": sorted(TOOL_RPC), "ops": sorted(_OPS)})


@tool_bp.post("/api/tool/run")
def run():
    if not _check_token():
        return _unauthorized()
    body = request.get_json(silent=True) or {}
    fn = str(body.get("fn") or "")
    args = body.get("args") or {}
    if not isinstance(args, dict):
        return jsonify({"error": "args phải là object"}), 400
    if fn not in TOOL_RPC and fn not in _OPS:
        return jsonify({"error": f"Không được phép gọi '{fn}' qua tool"}), 403
    for k in args:
        if not _IDENT.match(str(k)):
            return jsonify({"error": f"Tên tham số không hợp lệ: {k!r}"}), 400
    try:
        timeout = max(5, min(int(body.get("timeout") or 60), MAX_TIMEOUT_S))
    except (TypeError, ValueError):
        timeout = 60

    _cleanup()
    with _lock:
        running = sum(1 for j in _jobs.values() if j["status"] == "running")
        if running >= MAX_RUNNING:
            return jsonify({"error": f"Máy chủ đang bận ({running} lệnh tool đang chạy), thử lại sau ít phút"}), 429
        job = {
            "id": uuid.uuid4().hex, "fn": fn, "args": args, "timeout": timeout, "status": "running",
            "started": time.time(), "finished": None, "pid": None, "cancel": False,
            "event": threading.Event(), "ip": request.headers.get("CF-Connecting-IP") or request.remote_addr,
        }
        _jobs[job["id"]] = job
    current_app.logger.info("tool run %s fn=%s ip=%s", job["id"], fn, job["ip"])
    threading.Thread(
        target=_worker, args=(job, current_app.config["DATABASE_URL"], current_app._get_current_object()),
        name=f"tool-{fn}", daemon=True,
    ).start()
    # Lần đầu chờ ngắn (tool gửi wait=3) để tool sớm có job_id — nút "Dừng"
    # huỷ được ngay thay vì đợi hết lượt chờ 20s.
    try:
        wait = float(body.get("wait", WAIT_S))
    except (TypeError, ValueError):
        wait = WAIT_S
    return _reply(job, wait)


@tool_bp.get("/api/tool/job/<job_id>")
def job_status(job_id: str):
    if not _check_token():
        return _unauthorized()
    with _lock:
        job = _jobs.get(job_id)
    if job is None:
        return jsonify({"error": "Không tìm thấy lệnh (đã lấy kết quả hoặc quá hạn 15 phút)"}), 404
    try:
        wait = float(request.args.get("wait", WAIT_S))
    except ValueError:
        wait = WAIT_S
    return _reply(job, wait)


@tool_bp.post("/api/tool/job/<job_id>/cancel")
def job_cancel(job_id: str):
    if not _check_token():
        return _unauthorized()
    with _lock:
        job = _jobs.get(job_id)
    if job is None:
        return jsonify({"ok": False, "error": "Không tìm thấy lệnh"}), 404
    job["cancel"] = True
    pid = job.get("pid")
    if pid and job["status"] == "running":
        c = None
        try:
            c = psycopg2.connect(current_app.config["DATABASE_URL"], connect_timeout=10)
            c.autocommit = True
            with c.cursor() as cur:
                cur.execute("select pg_cancel_backend(%s)", (pid,))
        except psycopg2.Error as exc:
            return jsonify({"ok": False, "error": _pg_msg(exc)}), 500
        finally:
            if c is not None:
                c.close()
    return jsonify({"ok": True})
