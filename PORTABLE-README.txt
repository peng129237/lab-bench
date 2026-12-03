实验登记本 | Windows x64 便携版

## Windows 便携版

从 [GitHub Releases](https://github.com/peng129237/lab-bench/releases/latest) 下载对应版本的 Windows x64 ZIP，全部解压后双击 LabBench.exe。保留旁边的 _internal 文件夹。无需安装 Python；系统需安装 Microsoft Edge WebView2。

- **第一次从 v1.1.0 或更早版本升级：** 退出旧版。如果新版程序在旧 data 旁边，会在固定目录尚无台账时自动导入；若新版解压到别处，首次启动时选择旧版的 data 目录。导入会保留原件，不会覆盖固定目录已有的台账。不同台账不能靠覆盖文件合并。若需要继续用另一份台账，先分别备份再处理。
- **以后更新：** 退出后解压并打开新版即可。台账、选项和个人设置固定在当前 Windows 用户的 %LOCALAPPDATA%\LabBench\data。不要往新版 ZIP 塞 data，也不用每次手动拷贝。换电脑或换 Windows 用户时仍需备份迁移。
- **导出：** PDF、PNG、CSV 共用「选项 → 个人设置」里的导出位置。默认 %LOCALAPPDATA%\LabBench\导出；已有自定义路径会保留，旧导出文件不会被移动。
- **检查更新：** 软件只检查公开的 GitHub 版本号，不发送台账，也不下载或安装。可以在「选项」关闭自动检查，仍可手动检查。
- **卸载：** 先退出所有版本。只移除程序时，删除解压出来的程序文件和你建立的快捷方式；如果旧版仍在这个目录内保留了 data 或 导出 文件，先单独保存。彻底清理当前用户的记录和设置时，确认有备份，另行删除 %LOCALAPPDATA%\LabBench\data。默认导出、外部导出、旧版本数据和备份是独立文件，确认不再需要后分别处理，不会被自动删除。
- **维护者：** 见 [Windows 构建与发布](BUILD-WINDOWS.md)。本地保留各版本 ZIP 与 SHA-256，再发布同一份 ZIP。

如果打不开：先确认完整解压并装有 WebView2。此 EXE 未签名，单位电脑若拦截，请联系管理员。
