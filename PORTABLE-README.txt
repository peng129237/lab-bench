实验登记本 | Windows x64 便携版

## Windows 便携版

从 [GitHub Releases](https://github.com/peng129237/lab-bench/releases/latest) 下载 Windows x64 ZIP，全部解压后双击 LabBench.exe。保留旁边的 _internal 文件夹。不需要装 Python。缺少 WebView2 时，软件会使用随包附带的微软官方离线安装程序；已有则跳过。单位电脑如禁止安装运行库或阻止未签名程序，请联系管理员。

- **台账：** 新用户第一次打开会直接创建空白台账。已有台账和个人设置位于 %LOCALAPPDATA%\LabBench\data；以后打开、更新或换解压目录均会直接读取，不重复询问。
- **旧版迁移：** 固定目录没有台账、且新版程序旁有旧 data 时，会自动复制，不会改动旧文件。如果是从 v1.1.0 或更早升级且旧 data 在别处，请先备份，优先把旧 data 复制到新版 EXE 旁再打开；也可在首次打开前从新版目录运行 LabBench.exe --import-legacy 选择旧文件夹。直接双击且找不到旧台账会先建空白台账。已有固定台账时不会覆盖或合并。换电脑或 Windows 用户仍需迁移。
- **qPCR 孔板 IRC：** 可选独立混合对照，不必绑定到单个样本。各板同一份对照使用相同名称，孔位可放在样本前、后，或按实际孔位手动填入。修改旧孔板时可移动已选的 IRC 孔，不会挪动普通孔。
- **导出：** PDF、PNG、CSV 的保存位置在「选项 → 个人设置」；默认 %LOCALAPPDATA%\LabBench\导出，已有自定义路径将保留。
- **更新：** 软件只检查公开的 GitHub 版本号，不发送台账，不自动安装。在「选项」可关闭自动检查或手动检查。
- **卸载：** 退出 LabBench，双击同目录的 Uninstall.exe。默认只卸载程序。也可明确选择清除当前台账和设置；导出文件、旧备份及共用的 WebView2 不会被删除。
