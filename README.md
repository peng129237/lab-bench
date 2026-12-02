# 实验登记本

本机使用的试剂台账和 qPCR 实验登记。数据保存在这台电脑的 `data/lab.sqlite`，不会上传。

## 安装

1. 安装 [Python 3](https://www.python.org/downloads/)，安装时勾选 Add python.exe to PATH。
2. 安装 [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 通常已经自带）。
3. 在这个文件夹打开终端，执行：

```bat
pip install -r requirements.txt
```

4. 双击 `启动实验登记本.bat`。

窗口只连接本机 `127.0.0.1:8731`。关闭窗口后服务会一起退出。调试时可以双击 `启动预览.bat`，用浏览器打开该地址。

## 里面有什么

试剂台账记录购买、开封、位置和状态。实验登记按项目、分组和材料编号往下做 RNA 提取、反转录和 qPCR。孔板可以按样本行、基因行或八联排排布，并可以加跨板对照 IRC。分析步骤按孔号读入 Cq，计算 2^(−ΔΔCq)。

打印和 PDF 放在本机的 `打印` 文件夹，方便拿到另一台电脑上出纸。
