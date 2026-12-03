# Windows 构建与发布

使用 Windows x64、PowerShell 7、CPython 3.14 x64 构建。使用者不需要安装 Python。

把 release_update.py 中的 VERSION 改为要发布的版本（不含 v），并确保以下命令的版本号一致：

    python -m venv .venv
    .\.venv\Scripts\python.exe -m pip install -r requirements-windows-build.txt
    pwsh -NoProfile -File .\archive-windows.ps1 -Version v1.2.0 -Python .\.venv\Scripts\python.exe

脚本用隔离数据做验收，将版本化 ZIP 和 SHA-256 保存到下载目录的 LabBench-版本包，或用 -ArchiveDir 指定归档位置。测试需要 Edge WebView2。已归档的版本不能被不同内容覆盖。

将已验证的同一份 ZIP 和 .sha256 上传到对应提交的 GitHub Release。升级和卸载见 README；不要把任何真实 data、导出文件或本地路径设置放进 ZIP。
