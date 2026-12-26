# Windows 构建与发布

使用 Windows x64、PowerShell 7、CPython 3.14 x64 构建。使用者不需要安装 Python。

把 release_update.py 中的 VERSION 改为要发布的版本（不含 v），并确保以下命令的版本号一致：

    python -m venv .venv
    .\.venv\Scripts\python.exe -m pip install -r requirements-windows-build.txt
    pwsh -NoProfile -File .\archive-windows.ps1 -Version v1.3.0 -Python .\.venv\Scripts\python.exe

构建会取得微软 x64 Evergreen Standalone Installer，校验官方 Authenticode 签名与固定 SHA-256，并原样放入 ZIP。已有同版本离线安装器可用 -WebViewInstaller 指定。更新离线依赖时需同时更新 get-webview2-runtime.ps1 和 webview_runtime.py 中的版本锁定，并重新验证。解压后不用联网下载 WebView2；运行库为共享依赖，不随 LabBench 卸载。

脚本用隔离数据做验收并保留版本化 ZIP 和 SHA-256。-ArchiveDir 可指定归档位置；-TestedZip 可复用已经验收的构建。把同一份 ZIP 和 .sha256 发布到对应提交的 GitHub Release。不要发布真实台账、设置、导出物或签名凭据。

## 正式 EXE 签名（可选）

已有受信任的签名证书和私钥、证书在 Windows 当前用户证书库可用时，为 archive-windows.ps1 或 build-windows.ps1 传 -SigningThumbprint 和 Windows SDK SignTool 路径（-SignTool）。构建会在生成卸载清单和归档前对两个 EXE 签名、加可信时间戳并验证，失败即停止。没有凭据时默认无签名，不会导入证书或改变 Windows 信任设置。也可以按 [Azure Artifact Signing 官方说明](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations) 配置组织的云签名流程。自签名不能替代公开信任证书；正式签名也不保证 SmartScreen 或企业策略立即放行。


## 手机版静态资源

在仓库根目录运行 `python -B -X utf8 build_mobile.py`，生成 `dist/mobile-site/` 与 `dist/LabBench-Mobile.zip`。检查 `python -B -X utf8 -m unittest test_build_mobile` 和 `node --test test_mobile.cjs`。可用 HTTPS 在独立的可信源提供整个 mobile-site 目录，保持路径、文件名和字节不变。发布目录只含白名单静态资源。上传前核对 `.nojekyll`、两份第三方许可证和清单，不要把桌面源目录、用户数据或交接包放入公开站点。

更新时一起发布全部静态文件。服务工作线程会校验资源，只有完整的新版本可以替换旧缓存。关闭所有手机版页面并重新打开，核对安装、离线刷新和模拟包往返。发布附件名使用 `LabBench-v<版本号>-Mobile.zip` 及同名 `.sha256` 文件。

测试项目周报的浏览器集成需要本机 Chrome、Node.js、Playwright 和 Python。设置环境变量 `LABBENCH_BROWSER_TESTS=1` 后运行 `node --test test_progress_report.cjs`。模拟数据在临时目录生成。
