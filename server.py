import json
import os
import sys
import threading
import time
from urllib.parse import quote

import pythoncom
import win32com.client
from flask import Flask, jsonify, make_response, request, send_file
from flask_cors import CORS
from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "config.json")


def load_config():
    if not os.path.exists(CONFIG_PATH):
        raise FileNotFoundError(f"未找到配置文件: {CONFIG_PATH}")
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    docx_path = os.path.abspath(cfg["docx_path"])
    pdf_path = cfg.get("pdf_path")
    if pdf_path:
        pdf_path = os.path.abspath(pdf_path)
    else:
        stem, _ = os.path.splitext(docx_path)
        pdf_path = stem + ".pdf"

    upload_filename = cfg.get("upload_filename") or os.path.basename(pdf_path)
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
    if not os.path.exists(docx_path):
        return os.path.exists(pdf_path)
    need_convert = (
        not os.path.exists(pdf_path)
        or os.path.getmtime(docx_path) > os.path.getmtime(pdf_path)
    )
    if need_convert:
        return convert_to_pdf(docx_path, pdf_path)
    return True


@app.route("/health", methods=["GET"])
def health():
    cfg = get_config()
    pdf_exists = os.path.exists(cfg["pdf_path"])
    return jsonify(
        {
            "status": "ok",
            "docx_path": cfg["docx_path"],
            "docx_exists": os.path.exists(cfg["docx_path"]),
            "pdf_path": cfg["pdf_path"],
            "pdf_exists": pdf_exists,
            "filename": cfg["upload_filename"],
            "pdf_mtime": os.path.getmtime(cfg["pdf_path"]) if pdf_exists else None,
        }
    )


@app.route("/convert", methods=["POST"])
def manual_convert():
    cfg = get_config()
    ok = convert_to_pdf(cfg["docx_path"], cfg["pdf_path"])
    if not ok:
        return jsonify({"error": "转换失败，请查看服务端控制台日志"}), 500
    return jsonify({"status": "ok", "pdf_path": cfg["pdf_path"]})


@app.route("/latest-resume", methods=["GET"])
def get_resume():
    cfg = get_config()
    ensure_latest_pdf(cfg)

    pdf_path = cfg["pdf_path"]
    if not os.path.exists(pdf_path):
        return jsonify({"error": f"PDF 不存在: {pdf_path}"}), 404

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


@app.route("/debug-dom", methods=["POST"])
def debug_dom():
    data = request.get_json(silent=True) or {}
    out_path = os.path.join(BASE_DIR, "debug_dom.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"[{time.strftime('%H:%M:%S')}] 已保存页面诊断信息: {out_path}")
    return jsonify({"status": "ok", "path": out_path})


def start_watcher():
    cfg = get_config()
    watch_dir = os.path.dirname(cfg["docx_path"])
    if not os.path.isdir(watch_dir):
        print(f"警告: 监听目录不存在，请检查 config.json -> {watch_dir}")
        return None
    observer = Observer()
    observer.schedule(ResumeHandler(), watch_dir, recursive=False)
    observer.start()
    print(f"正在监听目录变化: {watch_dir}")
    return observer


if __name__ == "__main__":
    cfg = get_config()
    print(f"配置文件: {CONFIG_PATH}")
    print(f"监听文档: {cfg['docx_path']}")
    print(f"导出 PDF: {cfg['pdf_path']}")
    print(f"上传文件名: {cfg['upload_filename']}")

    if os.path.exists(cfg["docx_path"]):
        convert_to_pdf(cfg["docx_path"], cfg["pdf_path"])
    else:
        print(f"提示: 当前未找到源文件 {cfg['docx_path']}，请修改 config.json 后重试。")

    observer = start_watcher()
    try:
        app.run(host=cfg["host"], port=cfg["port"], threaded=True)
    except KeyboardInterrupt:
        pass
    finally:
        if observer:
            observer.stop()
            observer.join()
        sys.exit(0)
