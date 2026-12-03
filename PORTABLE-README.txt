实验登记本 | Windows x64 便携版

1. 右键 ZIP，选择“全部解压缩”。不要在 ZIP 预览内运行。
2. 打开解压后的 LabBench 文件夹，双击 LabBench.exe。
3. 请将 LabBench.exe 与 _internal 文件夹保留在一起。可以给 EXE 建桌面快捷方式。
4. 无需安装 Python、无需运行批处理。需要 Microsoft Edge WebView2 运行库；多数 Windows 11 已有。
   若本机没有，由管理员从 Microsoft 安装：https://developer.microsoft.com/microsoft-edge/webview2/
5. 这个包不含任何实验记录。首次启动会在 EXE 旁自动创建 data 文件夹。
   备份或迁移：完全关闭软件后复制整个 data 文件夹，再粘贴到新版本 EXE 旁。
   不要把有记录的 data 文件夹发给同事。不要多人通过共享盘同时使用同一个 data 文件夹。
6. 导出 PDF、PNG、CSV：打开左侧「选项」，顶部「个人设置」可以选择文件夹。
   默认保存在 LabBench.exe 旁边的「导出」文件夹。更改路径不会移动任何旧文件，
   也不会改变实验数据的存放位置。配置可随 data 迁移，换电脑后如果自定义路径
   不再可用，请重新选择文件夹或恢复默认。
7. 升级：把新版本解压到新文件夹；完全退出两个版本；只复制旧版整个 data 文件夹
   到新版 EXE 旁，然后启动新版核对。原有导出文件不在 data 里，请单独保留。
8. 如打不开，请确认已经完整解压到有写权限的文件夹，查看 data\window.log。
   此 EXE 尚无发布者数字签名。若单位电脑阻止运行，请联系管理员，不要关闭安全保护。
