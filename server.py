import json
import os
import subprocess
import sys
import threading
import time
from urllib.parse import quote


def _run_file_picker_cli(initial_dir):
    """子进程模式：弹出 Windows 原生文件选择框并将选中路径输出到 stdout（兼容 PyInstaller .exe）。"""
    import tkinter as tk
    from tkinter import filedialog

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    path = filedialog.askopenfilename(
        title="选择 Word 简历 (.docx)",
        initialdir=initial_dir if initial_dir and os.path.isdir(initial_dir) else os.path.expanduser("~"),
        filetypes=[("Word 文档", "*.docx"), ("所有文件", "*.*")],
    )
    root.destroy()
    print(path or "", end="", flush=True)


if len(sys.argv) >= 2 and sys.argv[1] == "--pick-file":
    _run_file_picker_cli(sys.argv[2] if len(sys.argv) >= 3 else "")
    sys.exit(0)

import pythoncom
import win32com.client
from flask import Flask, jsonify, make_response, request, send_file
from flask_cors import CORS
from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer

if getattr(sys, "frozen", False):
    BASE_DIR = os.path.dirname(os.path.abspath(sys.executable))
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))

CONFIG_PATH = os.path.join(BASE_DIR, "config.json")
DEFAULT_CONFIG = {
    "docx_path": "",
    "pdf_path": "",
    "upload_filename": "",
    "host": "127.0.0.1",
    "port": 5000,
}


def load_config():
    if not os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(DEFAULT_CONFIG, f, ensure_ascii=False, indent=2)
            f.write("\n")

    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    raw_docx = (cfg.get("docx_path") or "").strip()
    raw_pdf = (cfg.get("pdf_path") or "").strip()

    if raw_docx:
        docx_path = os.path.abspath(raw_docx)
        if raw_pdf:
            pdf_path = os.path.abspath(raw_pdf)
        else:
            stem, _ = os.path.splitext(docx_path)
            pdf_path = stem + ".pdf"
        upload_filename = (cfg.get("upload_filename") or "").strip() or os.path.basename(pdf_path)
    else:
        docx_path = ""
        pdf_path = os.path.abspath(raw_pdf) if raw_pdf else ""
        upload_filename = (cfg.get("upload_filename") or "").strip() or (
            os.path.basename(pdf_path) if pdf_path else ""
        )

    host = cfg.get("host", "127.0.0.1")
    port = int(cfg.get("port", 5000))

    return {
        "docx_path": docx_path,
        "pdf_path": pdf_path,
        "upload_filename": upload_filename,
        "host": host,
        "port": port,
    }


CONFIG = load_config()
_config_lock = threading.Lock()


def get_config():
    """每次按需热加载 config.json，修改简历路径后无需重启服务。"""
    global CONFIG
    with _config_lock:
        try:
            CONFIG = load_config()
        except Exception as e:
            print(f"[{time.strftime('%H:%M:%S')}] 读取 config.json 失败，继续使用上一次配置: {e}")
        return dict(CONFIG)


app = Flask(__name__)
CORS(app, expose_headers=["X-Resume-Filename"])

_convert_lock = threading.Lock()
_watcher_lock = threading.Lock()
_observer = None
_watched_dir = None


def wait_until_readable(path, retries=15, delay=0.25):
    """等待 Word/WPS 释放文件写入锁。"""
    for _ in range(retries):
        if os.path.exists(path):
            try:
                with open(path, "rb"):
                    return True
            except OSError:
                pass
        time.sleep(delay)
    return False


def _create_office_app():
    """优先使用 DispatchEx 启动独立 COM 实例，避免退出时误关用户正在编辑的 Word/WPS 窗口。"""
    for prog_id in ("kwps.Application", "Word.Application"):
        try:
            app_com = win32com.client.DispatchEx(prog_id)
            return app_com, prog_id
        except Exception:
            continue
    raise RuntimeError("未检测到可用的 WPS (kwps.Application) 或 Microsoft Word (Word.Application)")


def convert_to_pdf(docx_path, pdf_path):
    if not os.path.exists(docx_path):
        print(f"[{time.strftime('%H:%M:%S')}] 跳过转换，源文件不存在: {docx_path}")
        return False

    if not wait_until_readable(docx_path):
        print(f"[{time.strftime('%H:%M:%S')}] 源文件持续被占用，转换取消: {docx_path}")
        return False

    os.makedirs(os.path.dirname(pdf_path), exist_ok=True)
    tmp_pdf = pdf_path + ".tmp.pdf"

    with _convert_lock:
        pythoncom.CoInitialize()
        app_com = None
        doc = None
        try:
            app_com, prog_id = _create_office_app()
            app_com.Visible = False
            try:
                app_com.DisplayAlerts = 0
            except Exception:
                pass

            doc = app_com.Documents.Open(docx_path, ReadOnly=True)
            # 17 = wdFormatPDF
            doc.SaveAs(tmp_pdf, FileFormat=17)
            doc.Close(False)
            doc = None

            # 原子替换，防止插件读取到未写完的 PDF
            os.replace(tmp_pdf, pdf_path)
            print(f"[{time.strftime('%H:%M:%S')}] 已更新 PDF ({prog_id}): {pdf_path}")
            return True
        except Exception as e:
            print(f"[{time.strftime('%H:%M:%S')}] 转换失败: {e}")
            if os.path.exists(tmp_pdf):
                try:
                    os.remove(tmp_pdf)
                except OSError:
                    pass
            return False
        finally:
            if doc is not None:
                try:
                    doc.Close(False)
                except Exception:
                    pass
            if app_com is not None:
                try:
                    app_com.Quit()
                except Exception:
                    pass
            pythoncom.CoUninitialize()


class ResumeHandler(FileSystemEventHandler):
    """兼容 Word/WPS 的直接修改与「临时文件+重命名」原子保存方式，并做防抖处理。"""

    def __init__(self, debounce_seconds=1.2):
        self.debounce_seconds = debounce_seconds
        self._timer = None
        self._timer_lock = threading.Lock()

    def _is_target(self, path):
        if not path:
            return False
        name = os.path.basename(path)
        if name.startswith("~$"):
            return False
        cfg = get_config()
        if not cfg["docx_path"]:
            return False
        target = os.path.normcase(os.path.abspath(cfg["docx_path"]))
        return os.path.normcase(os.path.abspath(path)) == target

    def _schedule_convert(self):
        cfg = get_config()
        docx_path = cfg["docx_path"]
        pdf_path = cfg["pdf_path"]
        with self._timer_lock:
            if self._timer is not None:
                self._timer.cancel()
            self._timer = threading.Timer(
                self.debounce_seconds, convert_to_pdf, args=(docx_path, pdf_path)
            )
            self._timer.daemon = True
            self._timer.start()

    def on_modified(self, event):
        if not event.is_directory and self._is_target(event.src_path):
            self._schedule_convert()

    def on_created(self, event):
        if not event.is_directory and self._is_target(event.src_path):
            self._schedule_convert()

    def on_moved(self, event):
        if not event.is_directory and self._is_target(event.dest_path):
            self._schedule_convert()


def ensure_latest_pdf(cfg):
    docx_path = cfg["docx_path"]
    pdf_path = cfg["pdf_path"]
    if not docx_path or not os.path.exists(docx_path):
        return bool(pdf_path and os.path.exists(pdf_path))
    need_convert = (
        not pdf_path
        or not os.path.exists(pdf_path)
        or os.path.getmtime(docx_path) > os.path.getmtime(pdf_path)
    )
    if need_convert and pdf_path:
        return convert_to_pdf(docx_path, pdf_path)
    return True


@app.route("/health", methods=["GET"])
def health():
    cfg = get_config()
    pdf_exists = bool(cfg["pdf_path"] and os.path.exists(cfg["pdf_path"]))
    return jsonify(
        {
            "status": "ok",
            "docx_path": cfg["docx_path"],
            "docx_exists": bool(cfg["docx_path"] and os.path.exists(cfg["docx_path"])),
            "pdf_path": cfg["pdf_path"],
            "pdf_exists": pdf_exists,
            "filename": cfg["upload_filename"],
            "pdf_mtime": os.path.getmtime(cfg["pdf_path"]) if pdf_exists else None,
        }
    )


@app.route("/convert", methods=["POST"])
def manual_convert():
    cfg = get_config()
    if not cfg["docx_path"]:
        return jsonify({"error": "尚未配置 Word 简历路径，请先点击「浏览选择」"}), 400
    ok = convert_to_pdf(cfg["docx_path"], cfg["pdf_path"])
    if not ok:
        return jsonify({"error": "转换失败，请查看服务端控制台日志"}), 500
    return jsonify({"status": "ok", "pdf_path": cfg["pdf_path"]})


@app.route("/latest-resume", methods=["GET"])
def get_resume():
    cfg = get_config()
    if not cfg["docx_path"] and not cfg["pdf_path"]:
        return jsonify({"error": "尚未选择简历文件，请先点击浏览器右上角插件图标选择 .docx 简历"}), 400

    ensure_latest_pdf(cfg)

    pdf_path = cfg["pdf_path"]
    if not pdf_path or not os.path.exists(pdf_path):
        return jsonify({"error": f"PDF 不存在: {pdf_path or '未配置'}"}), 404

    resp = make_response(send_file(pdf_path, mimetype="application/pdf"))
    resp.headers["X-Resume-Filename"] = quote(cfg["upload_filename"])
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


EXTENSION_DIR = os.path.join(BASE_DIR, "boss-resume-sync")
EXTENSION_WATCH_EXTS = {".js", ".json", ".css", ".html"}


def get_extension_version():
    """计算插件目录文件的版本指纹，供 Chrome 插件判断是否需要自动重载。"""
    if not os.path.isdir(EXTENSION_DIR):
        return None
    parts = []
    for root, _dirs, files in os.walk(EXTENSION_DIR):
        for name in sorted(files):
            if os.path.splitext(name)[1].lower() not in EXTENSION_WATCH_EXTS:
                continue
            full_path = os.path.join(root, name)
            try:
                st = os.stat(full_path)
                rel = os.path.relpath(full_path, EXTENSION_DIR)
                parts.append(f"{rel}:{st.st_mtime_ns}:{st.st_size}")
            except OSError:
                continue
    return "|".join(parts)


@app.route("/extension-version", methods=["GET"])
def extension_version():
    version = get_extension_version()
    if version is None:
        return jsonify({"error": "插件目录不存在"}), 404
    resp = jsonify({"version": version})
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


def list_sibling_docx_files(docx_path):
    folder = os.path.dirname(docx_path) if docx_path else ""
    if not folder or not os.path.isdir(folder):
        return []
    result = []
    try:
        for name in sorted(os.listdir(folder)):
            if name.startswith("~$") or not name.lower().endswith(".docx"):
                continue
            full = os.path.join(folder, name)
            if os.path.isfile(full):
                result.append({"name": name, "path": full})
    except OSError:
        return []
    return result


def build_config_response(cfg):
    return {
        "docx_path": cfg["docx_path"],
        "pdf_path": cfg["pdf_path"],
        "upload_filename": cfg["upload_filename"],
        "docx_exists": bool(cfg["docx_path"] and os.path.exists(cfg["docx_path"])),
        "pdf_exists": bool(cfg["pdf_path"] and os.path.exists(cfg["pdf_path"])),
        "sibling_docx_files": list_sibling_docx_files(cfg["docx_path"]),
    }


def save_config(docx_path, pdf_path="", upload_filename=""):
    docx_abs = os.path.abspath(docx_path.strip().strip('"'))
    if pdf_path and pdf_path.strip():
        pdf_abs = os.path.abspath(pdf_path.strip().strip('"'))
    else:
        stem, _ = os.path.splitext(docx_abs)
        pdf_abs = stem + ".pdf"

    final_filename = (upload_filename or "").strip() or os.path.basename(pdf_abs)

    with _config_lock:
        raw = {}
        if os.path.exists(CONFIG_PATH):
            try:
                with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                    raw = json.load(f)
            except Exception:
                raw = {}
        raw["docx_path"] = docx_abs
        raw["pdf_path"] = pdf_abs
        raw["upload_filename"] = final_filename
        raw.setdefault("host", "127.0.0.1")
        raw.setdefault("port", 5000)

        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
            f.write("\n")

    cfg = get_config()
    ensure_watcher_for_dir(os.path.dirname(cfg["docx_path"]))
    return cfg


@app.route("/config", methods=["GET"])
def api_get_config():
    cfg = get_config()
    resp = jsonify(build_config_response(cfg))
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


@app.route("/config", methods=["POST"])
def api_update_config():
    data = request.get_json(silent=True) or {}
    docx_path = (data.get("docx_path") or "").strip()
    if not docx_path:
        return jsonify({"error": "docx_path 不能为空"}), 400

    pdf_path = data.get("pdf_path") or ""
    upload_filename = data.get("upload_filename") or ""
    cfg = save_config(docx_path, pdf_path, upload_filename)

    if data.get("auto_convert", True) and os.path.exists(cfg["docx_path"]):
        threading.Thread(
            target=convert_to_pdf, args=(cfg["docx_path"], cfg["pdf_path"]), daemon=True
        ).start()

    print(f"[{time.strftime('%H:%M:%S')}] 已更新配置 -> {cfg['docx_path']}")
    return jsonify(build_config_response(cfg))


@app.route("/pick-file", methods=["POST"])
def api_pick_file():
    """弹出 Windows 原生文件选择框选择 .docx 简历并返回完整绝对路径（同时兼容 .py 与 PyInstaller .exe）。"""
    cfg = get_config()
    initial_dir = os.path.dirname(cfg["docx_path"]) if cfg["docx_path"] else ""
    if not initial_dir or not os.path.isdir(initial_dir):
        initial_dir = os.path.expanduser("~")

    if getattr(sys, "frozen", False):
        cmd = [sys.executable, "--pick-file", initial_dir]
    else:
        cmd = [sys.executable, os.path.abspath(__file__), "--pick-file", initial_dir]

    try:
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
            env=env,
        )
        if proc.returncode != 0:
            err = (proc.stderr or "无法打开系统文件选择框").strip()
            return jsonify({"error": err}), 500
        selected = (proc.stdout or "").strip()
        if not selected:
            return jsonify({"cancelled": True})
        selected_abs = os.path.abspath(selected)
        data = request.get_json(silent=True) or {}
        if data.get("auto_save", True):
            new_cfg = save_config(selected_abs)
            if os.path.exists(new_cfg["docx_path"]):
                threading.Thread(
                    target=convert_to_pdf,
                    args=(new_cfg["docx_path"], new_cfg["pdf_path"]),
                    daemon=True,
                ).start()
            print(f"[{time.strftime('%H:%M:%S')}] 已通过文件选择框切换简历 -> {new_cfg['docx_path']}")
            return jsonify({"cancelled": False, "path": selected_abs, "config": build_config_response(new_cfg)})
        return jsonify({"cancelled": False, "path": selected_abs})
    except subprocess.TimeoutExpired:
        return jsonify({"cancelled": True, "error": "选择文件超时"}), 408
    except Exception as e:
        return jsonify({"error": f"打开文件选择框失败: {e}"}), 500


@app.route("/debug-dom", methods=["POST"])
def debug_dom():
    data = request.get_json(silent=True) or {}
    out_path = os.path.join(BASE_DIR, "debug_dom.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"[{time.strftime('%H:%M:%S')}] 已保存页面诊断信息: {out_path}")
    return jsonify({"status": "ok", "path": out_path})


def ensure_watcher_for_dir(watch_dir):
    global _observer, _watched_dir
    if not watch_dir or not os.path.isdir(watch_dir):
        print(f"警告: 监听目录不存在，请检查 config.json -> {watch_dir}")
        return None

    norm_dir = os.path.normcase(os.path.abspath(watch_dir))
    with _watcher_lock:
        if _observer is not None and _watched_dir == norm_dir:
            return _observer
        if _observer is not None:
            try:
                _observer.stop()
                _observer.join(timeout=2)
            except Exception:
                pass
            _observer = None

        observer = Observer()
        observer.schedule(ResumeHandler(), watch_dir, recursive=False)
        observer.start()
        _observer = observer
        _watched_dir = norm_dir
        print(f"正在监听目录变化: {watch_dir}")
        return _observer


def start_watcher():
    cfg = get_config()
    if not cfg["docx_path"]:
        return None
    return ensure_watcher_for_dir(os.path.dirname(cfg["docx_path"]))


if __name__ == "__main__":
    cfg = get_config()
    print("=" * 52)
    print("  Boss 直聘简历自动同步服务（免 Python .exe 版）")
    print("=" * 52)
    print(f"配置文件: {CONFIG_PATH}")

    if cfg["docx_path"] and os.path.exists(cfg["docx_path"]):
        print(f"监听文档: {cfg['docx_path']}")
        print(f"导出 PDF: {cfg['pdf_path']}")
        print(f"上传文件名: {cfg['upload_filename']}")
        convert_to_pdf(cfg["docx_path"], cfg["pdf_path"])
    else:
        print("尚未选择简历文件：请点击浏览器右上角插件图标，点「浏览选择」指定你的 .docx 简历。")

    start_watcher()
    print(f"本地服务已启动: http://{cfg['host']}:{cfg['port']} （请保持本窗口开启）")
    try:
        app.run(host=cfg["host"], port=cfg["port"], threaded=True)
    except KeyboardInterrupt:
        pass
    finally:
        with _watcher_lock:
            if _observer is not None:
                _observer.stop()
                _observer.join(timeout=2)
        sys.exit(0)
