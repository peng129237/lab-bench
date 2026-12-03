# Windows 构建与发布

使用 Windows x64、PowerShell 7、CPython 3.14 x64 构建。解压后使用 EXE 的人不需要安装 Python。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-windows-build.txt
pwsh -NoProfile -File .\archive-windows.ps1 -Version v1.1.0 -Python .\.venv\Scripts\python.exe
```

把示例版本号改成要发布的新版本。脚本会构建、从干净 ZIP 验收，并把版本化 ZIP 和 SHA-256 保存到「下载」里的 `LabBench-版本包`。可通过 `-ArchiveDir` 改到你自己的归档目录。已归档的版本不会被不同内容覆盖。测试需要 Windows 有 Edge WebView2。

确认同一提交已推到 GitHub 后，在 Releases 以该提交建立版本标签，上传归档目录里**同一份 ZIP** 和它的 `.sha256`。确认 GitHub 资产大小及 SHA-256 一致再发布；不要用旧版本号覆盖先前的 ZIP。只发程序包，不上传 `data` 或任何历史导出。

## 使用者更新现有安装

完全退出两版，先备份旧文件夹，再解压新版到一个新文件夹。把旧 `data` 整个复制到新版 EXE 旁。如果两份目录都有工作记录，先分别备份并合并，不能直接覆盖。历史导出文件不在库内，请单独复制。默认导出目录随安装目录迁移；自定义路径在另一台机器不存在时，到「选项 → 个人设置」重新选目录或恢复默认。
