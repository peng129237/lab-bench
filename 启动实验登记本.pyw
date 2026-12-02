"""打开实验登记本的桌面窗口。

更新程序时改这个文件夹里的源码，然后重新双击本文件。
不要把它编译成无法阅读的安装包。
"""

import ctypes
import socket
import subprocess
import sys
import time
import traceback
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:8731"
EDGE = (
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
)


def port_open():
    with socket.socket() as sock:
        sock.settimeout(0.4)
        return sock.connect_ex(("127.0.0.1", 8731)) == 0


def ensure_server():
    if port_open():
        return None
    process = subprocess.Popen([sys.executable, str(ROOT / "server.py")], cwd=ROOT)
    for _ in range(50):
        if port_open():
            return process
        if process.poll() is not None:
            raise SystemExit("实验登记本没有启动起来。可以先双击“启动预览.bat”看报错。")
        time.sleep(0.15)
    process.terminate()
    raise SystemExit("实验登记本没有在本机 8731 端口准备好。")


def open_window():
    log_path = ROOT / "data" / "window.log"
    if sys.stdout is None:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        sys.stdout = open(log_path, "a", encoding="utf-8")
    if sys.stderr is None:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        sys.stderr = open(log_path, "a", encoding="utf-8")
    try:
        import webview

        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("LabBench.ExperimentNotebook")
        webview.create_window("实验登记本", URL, width=1280, height=860)
        webview.start(gui="edgechromium", icon=str(ROOT / "static" / "app.ico"))
        return "webview"
    except BaseException:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as log:
            log.write(traceback.format_exc() + "\n")
        edge = next((path for path in EDGE if path.exists()), None)
        if edge is not None:
            subprocess.Popen([str(edge), f"--app={URL}", "--new-window"])
            return "edge"
        webbrowser.open(URL)
        return "browser"


def main():
    process = ensure_server()
    kind = open_window()
    if process is None or kind == "webview":
        if process is not None:
            process.terminate()
        return
    # Edge 窗口和这个启动程序是分开的，服务留在后台，下次打开会直接连上。


if __name__ == "__main__":
    main()
