# LabBench v2.0.0（第 2 期）架构设计、美学重塑与实施 SOP

> **适用对象**：本 SOP 供 Cursor 智能体执行第 2 期全面开发使用。
> **基线版本**：`v1.7.0`（`master` 分支 `e8746d8`，GitHub Release 已发布，现有 76 项单元测试与桌面验收脚本全绿）。
> **目标版本**：`v2.0.0`（单人本机便携桌面版，GitHub Release 下载解压双击即用；不涉及多人共享库或账号权限）。
> **工作分支**：请先从 `master` 切出新分支 `v2.0-phase2`，按 **S1 → S8** 顺序分步提交（每个子阶段独立中文 commit）。

---

## 0. 第 1 期（v1.7.0）验收结论与第 2 期定位

- **v1.7.0 已达标项**：稳定 id 分类/用途识别、13 类试剂配置化字段、台账检索与过期/低库存/开封超期预警、试剂用量扣减与退回、样本个体信息、材料模板与通用分装/派生、通用实验记录与流程注册、30 天回收站与修改日志、迁移前自动备份与恢复迁移、qPCR 现有计算与导出零回归。
- **v1.7.0 实测暴露的问题（本轮 P0 必修）**：
  - `static/app.js`（`takeAnalysisFiles` L1052–L1089 + `analysisMatchScore` L1385–L1393）在批量导入多块同日孔板的 Cq 文件时，若两块板仅靠日期得分相同（均为 3 分），严格 `score > bestScore` 会把两个文件先后都分配给列表中的第一块板，**后一份静默覆盖前一份且不给任何提示**。
- **第 2 期核心目标**：
  1. **P0 根治同日多板文件匹配静默覆盖缺陷**（抽离为可单测纯模块，供 qPCR 与 ELISA/BCA 共用）。
  2. **美学与交互体系大改造**：从“功能完整的表单工具”升级为 **「精密科研工作台 · Precision Lab Bench」**（重写视觉 Token、排版、SVG 图标系统、仪表盘首页、右侧滑出抽屉、`Ctrl+K` 全局检索、精绘 96 孔板与冻存盒网格）。
  3. **扩充试剂品类、多瓶管理、台账导入导出、冻存盒与方案库（SOP）**。
  4. **拓宽 4 大结构化实验模块**：**ELISA/生化比色**、**蛋白提取与 BCA 定量（含 WB 配平）**、**Western Blot 灰度分析**、**动物表型/OGTT 曲线与细胞培养日志**，均具备真实计算、出版级绘图与 Excel/PDF 导出能力。
  5. **单机零配置体验**：完全面向单人本地使用，新用户从 GitHub Release 下载打开即用全套 v2.0 品类与模块；老用户从 v1.7.0 升级时自动备份并无损增量迁移。

---

## 1. 工程结构与红线约束（开工前必读）

### 1.1 模块化防膨胀规范
当前 `server.py`（~3,036 行）与 `static/app.js`（~3,203 行）已较庞大，**严禁把第 2 期所有新代码继续堆进这两个单文件**。按以下边界拆出独立模块（零前端打包工具、零外部 CDN，完全兼容本机离线 WebView2 与 PyInstaller）：

| 层级 | 新增文件 | 职责 |
|---|---|---|
| 后端计算 | `calc_assays.py` | ELISA 线性/4PL 标曲拟合与浓度反算、BCA 定量与 WB 上样配平、WB 灰度归一化、动物时间序列/OGTT AUC 与组间 Welch t + BH（可复用 `calc.py` 的统计函数，但**绝不修改 `calc.py` 原有 qPCR 函数行为**） |
| 后端绘图 | `plot_assays.py` | ELISA 标曲图与柱状散点图、BCA 标曲图、WB 柱状散点图、动物体重/OGTT 分组折线图（`matplotlib` Agg，300 DPI，学术出版风） |
| 后端导出 | `xlsx_assays.py` | 各新实验模块的纯 Python `.xlsx` 工作簿导出（参考 `analysis_xlsx.py`，零新增第三方包） |
| 后端接口 | `assays_service.py`、`storage_service.py`（按需） | 冻存盒、多瓶台账、导入导出、SOP、新实验模块读写逻辑，由 `server.py` 的 `dispatch` 注册委托 |
| 前端样式 | `static/tokens.css` | 5 套主题三层表面色阶、语义色三元组、排版、阴影、圆角与动效 Token（在 `index.html` 中早于 `app.css` 引入） |
| 前端脚本 | `static/js/icons.js`、`static/js/file_match.js`、`static/js/dashboard.js`、`static/js/storage_box.js`、`static/js/sop.js`、`static/js/assays.js`、`static/js/cmdk.js` | `server.py` 的 `_static()` 已原生支持 `static/` 子目录，`build-windows.ps1` 的 `--add-data "static:static"` 会递归打包全部子文件，在 `index.html` 中按顺序 `<script src="js/...">` 引入即可 |

### 1.2 绝对红线
1. 只改 `D:\my_program_Lab\MASLD and GLP-1、DPP4\cursor\lab-bench` 仓库；**严禁碰 `D:\my_program_Lab\experiments`**。
2. **严禁读取或打印任何真实 `data/lab.sqlite` 数据行**；迁移测试只用脚本构造临时库。
3. **数据库只做增量迁移**：新增表或 `ensure_column()` 增列；禁止 `DROP` 已有表或改变已有列含义；`migration_pending()` 必须覆盖所有 v2.0 新表与新列，确保老库迁移前自动备份一次。
4. **qPCR 现有计算、IRC、Cq 质控、统计与导出行为 100% 保持不变**；原有 76 项单元测试必须持续全绿。
5. **所有类型判断一律按稳定 `id`**，不按显示名。
6. **前端交互纪律**：中文输入法（IME）防打断（监听 `isComposing` + `compositionend`，筛选/搜索仅重绘列表区不重绘整页）；表单读取使用 `form.elements.namedItem`；离线运行，不引入任何远程字体/图标/CDN 链接。
7. **禁止 push 到 GitHub，禁止打包发布 exe**（留待验收后由主控统一打包与发布）。

---

## 2. P0 修复：同日多板文件匹配防覆盖算法（S1）

### 2.1 缺陷根因
当前 `takeAnalysisFiles()` 逐个文件遍历孔板，取 `score > bestScore` 的第一块板并直接 `draft.files[target.id] = ...`。当同一天有两块孔板（如 `2026-12-02` 的 `孔板 1` 与 `孔板 2`），且导入的两个文件名都只命中日期（各得 3 分）时，两份文件都会打中第一块板，**后一份静默覆盖前一份且没有任何提示**。

### 2.2 目标算法（写入 `static/js/file_match.js`，供 qPCR / ELISA / BCA 共用）
暴露纯函数 `matchFilesToPlates(incomingFiles, plates, existingAssignedIds)`（同时在 Node/Python 测试中覆盖所有边界）：
1. **更精准的评分 `scoreFileForPlate(fileName, plate)`**：
   - 去扩展名并规范化（小写、去多余空格/下划线/短横线比较）；
   - 完整标题命中：`+10`；规范化标题命中：`+8`；
   - 序号/编号特征命中（如标题含 `板1`/`实验1`/`P1`/`#1`/`1号`，文件名也含对应 `板1`/`p1`/`plate1`/`_1` 等独立数字边界，不把 `1` 误匹配进 `12` 或日期 `20261201`）：`+6`；
   - 孔板上独有的基因名/靶标词命中文件名：`+4`；
   - 日期命中（`YYYY-MM-DD` 或 `YYYYMMDD`）：`+3`；
   - **单板特例**：仅当总孔板数 `plates.length === 1` 且本次仅拖入 1 个文件、且该板当前无已绑定文件时，才自动绑定；若该板已有文件或本次拖入 ≥ 2 个文件，仍进入冲突队列不静默覆盖。
2. **平局/歧义拦截（绝不盲猜第一块板）**：
   - 对单个文件计算所有孔板得分，若最高分 `maxScore === 0`，归入 `unmatched`（原因：`未找到匹配孔板`）；
   - 若并列取得 `maxScore` 的孔板数 **≥ 2**（例如同日两块板均仅靠日期得 3 分），**严禁分配给第一块板**，归入 `unmatched`（原因：`与多块孔板同分并列（如同一天多板），请手动指定`，并附候选孔板列表）。
3. **一对一冲突拦截（绝不静默覆盖）**：
   - 多个文件指向同一块目标板时：仅当其中一个文件严格高于其他竞争者且目标板此前**尚未绑定文件**时，允许最高分者绑定，其余归入 `unmatched`（原因：`目标孔板已被更高匹配文件占用`）；若多个文件对该板同分，**全部**归入 `unmatched`（原因：`多份文件同时匹配同一孔板，请手动确认`）。
   - 若目标板**此前已存在绑定文件**（`existingAssignedIds.has(plate.id)`）：**绝不静默覆盖**，新文件归入 `unmatched`（原因：`目标孔板「xxx」已有文件「yyy」，可点击覆盖或改派其它孔板`）。
4. **界面反馈**：
   - 批量导入结束后，明确 Toast 汇总：例如 `已自动匹配 1 块板；2 个文件因同日并列或已有文件未自动覆盖，请在下方手动指定`。
   - 待指定队列用醒目的琥珀色卡片渲染每个未分配文件：显示文件名 + 具体原因 + 孔板下拉框（标注各板是否已有文件）+ 「绑定 / 覆盖」「移除」按钮。
   - 单元测试：新增 `test_file_match.cjs`（若无 node 则提供 Python 等价校验或 `server.py` 侧测试 + JS 语法校验），必须覆盖：① 同日两板同分双文件不覆盖且均入待指定；② 已有文件不被新拖入静默覆盖；③ 标题/序号明确区分时一对一准确分配；④ 两文件争抢同一板时同分全拦截、高分胜出低分入待指定。

---

## 3. 美学与交互体系大改造方案（S2：Precision Lab Bench）

> **设计目标**：告别“粗糙 CRUD 表单”，打造沉静、精密、高信噪比的现代科研桌面工作台（对标 Benchling / Linear / Apple macOS 原生工具的秩序感，同时保留温润实验本气质）。**零外部 CDN、零构建依赖，全部纯 CSS + 轻量内联 SVG。**

### 3.1 视觉 Token 重构（`static/tokens.css`）
5 套主题（雾蓝 `mist`、灰蓝 `slate`、石青 `sea`、暖纸 `paper`、夜蓝 `night`）统一重构为三层表面 + 精细边框 + 语义三元组：

| Token 类别 | 核心变量 | 雾蓝 `mist`（默认浅色）参考值 | 夜蓝 `night`（精调深色）参考值 |
|---|---|---|---|
| 三层表面 | `--bg-canvas` / `--bg-surface` / `--bg-elevated` | `#EEF3F7` / `#FFFFFF` / `#F7FAFC` | `#0E151D` / `#16202B` / `#1E2B39` |
| 侧边栏 | `--nav-bg` / `--nav-surface` / `--nav-ink` / `--nav-muted` | `#162635` / `#223648` / `#F0F5F9` / `#9CB1C2` | `#090F15` / `#141F2A` / `#E6EEF5` / `#7E95A8` |
| 文字层级 | `--ink` / `--ink-2` / `--muted` | `#13222F` / `#384C5E` / `#64798C` | `#EAF1F7` / `#B8C7D4` / `#7F94A7` |
| 边框与分割 | `--line` / `--line-strong` | `rgba(20, 42, 62, 0.10)` / `rgba(20, 42, 62, 0.18)` | `rgba(210, 228, 245, 0.10)` / `rgba(210, 228, 245, 0.20)` |
| 主题强调色 | `--accent` / `--accent-hover` / `--accent-soft` | `#2E6689` / `#214F6C` / `rgba(46, 102, 137, 0.12)` | `#6CA9CF` / `#88BCDC` / `rgba(108, 169, 207, 0.16)` |
| 语义三元组 | `--ok-fg`/`--ok-bg`/`--ok-bd`（`warn`/`danger`/`info` 同理） | `#1F6E50` / `rgba(31,110,80,.11)` / `rgba(31,110,80,.26)` | `#6ED1A8` / `rgba(110,209,168,.14)` / `rgba(110,209,168,.30)` |
| 阴影与圆角 | `--shadow-sm` / `--shadow-md` / `--shadow-drawer`；`--r-sm: 6px` / `--r-md: 10px` / `--r-lg: 14px` | 柔和多层漫射阴影，避免黑重阴影 | 深度透明阴影 + 细高光内描边 |

其余 3 套主题（`slate` 灰蓝、`sea` 石青、`paper` 暖纸）遵循完全一致的明度差与对比度规范（正文对比度 ≥ 7:1，次要说明 ≥ 4.5:1）。

### 3.2 字体与排版系统
- **移除**与中文视觉割裂的 `Palatino` 衬线标题；
- **界面无衬线**：`--font-sans: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif;`
- **科研数据等宽**：`--font-mono: "Cascadia Mono", "Consolas", "SFMono-Regular", monospace;`
  - 统一用于：孔号（`A01`）、货号、批号、CAS 号、引物序列、样本/批次编号、Cq/OD/浓度/p 值与表格数值列，并加 `font-variant-numeric: tabular-nums`。
- **字阶规范**：
  - 页面主标题 `h1`：`22px` / `font-weight: 650` / `letter-spacing: -0.015em`
  - 区块标题 `h2`：`15.5px` / `font-weight: 620`
  - 卡片小标题 `h3` / 眉标（eyebrow）：`12px` / `font-weight: 600` / `letter-spacing: 0.04em` / `--muted`
  - 正文：`14px` / `line-height: 1.55`；辅助文案：`12.5px`

### 3.3 轻量内联 SVG 图标集（`static/js/icons.js`）
提供 `icon(name, size=16)` 函数（统一 `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.75"`, `stroke-linecap="round"`, `stroke-linejoin="round"`），至少涵盖：`home`（工作台）、`flask`（试剂台账）、`box`（冻存盒）、`book`（SOP方案库）、`folder`（项目）、`plus`、`search`、`sliders`（选项）、`upload`、`download`、`copy`、`trash`、`rotate`（恢复）、`alert`、`check`、`x`、`chevron-right`、`grid`（孔板）、`chart`（分析）、`layers`（WB）、`activity`（动物曲线）、`microscope`（细胞/染色）。

### 3.4 空间架构重塑
1. **精炼侧边栏（244px，桌面 `position: sticky; top: 0; height: 100vh`）**：
   - 顶部：品牌图标 + 「实验登记本」+ 版本胶囊 `v2.0`；
   - **快捷搜索入口按钮**：显示 `搜索…` + `Ctrl K` 键帽提示，点击或按 `Ctrl+K` 呼出全局命令/搜索面板（秒查试剂、样本、批次、冻存盒、SOP、实验记录并直达）；
   - **分组导航**（带 16px SVG 图标 + 3px 左侧强调激活条）：
     - `工作台`：工作台概览（新首页）
     - `实验室资产`：试剂台账（含预警徽标）、冻存盒位置、SOP 方案库
     - `实验项目`（右侧 `+` 新建按钮）+ 项目子列表
     - `系统`：选项与数据
   - **底部外观切换器**：用 **5 个精致圆点色块**（带悬停提示名与选中光环）直接切换 5 套主题，取代原有的 `<select>` 下拉框。
2. **新增「工作台概览（Dashboard）」默认首页（`static/js/dashboard.js`）**：
   - 顶部问候与日期 + 右侧 3 个高频快捷按钮（`+ 登记试剂`、`+ 新建实验`、`+ 批量入库`）；
   - **4 张 KPI 指标卡**（带淡彩图标底框与大号等宽数字）：在库试剂数、需关注预警数（临期/过期/低库存，点击直达筛选后的台账）、活跃项目数、进行中实验数；
   - **双栏主区**：左侧「需关注试剂 & 临期清单」（最多展示 8 条，一键点开抽屉处理）+ 右侧「最近实验动态 & 快速继续」（最近修改的 qPCR / ELISA / BCA / WB / 通用记录，点击直接进入）。
3. **顶部面包屑上下文栏（Topbar）**：
   - 所有二级/三级页面顶部显示清晰路径（如 `实验项目 › 人群 MASLD › ELISA 检测`），左侧可逐级点击返回，右侧放主操作按钮，不再零散堆放「返回」按钮。
4. **真正的右侧滑出工作抽屉（Right Slide-Over Drawer）**：
   - 替换现有居中 `.sheet` 弹窗：编辑试剂、查看/编辑样本与派生树、查看单次 run 详情、查看/操作冻存盒孔位，均从右侧平滑滑出（宽 `min(600px, 92vw)`，顶部固定标题栏 + 中部滚动内容区 + 底部固定主/次操作栏，`transform: translateX(100%) → 0`，`240ms cubic-bezier(0.22, 1, 0.36, 1)`，背景遮罩 `backdrop-filter: blur(4px)`）。
   - 多选样本器、新建项目弹窗、`Ctrl+K` 搜索面板保留精致居中 Modal。

### 3.5 控件与科研可视化重绘
1. **按钮层级**：圆角统一改为 `8px`（不再满屏 `999px` 药丸）：
   - `.btn`（主操作）：主题强调色填充 + 微妙顶部内高光 + 悬停抬升 1px；
   - `.btn-secondary`（次操作）：`--bg-surface` 底 + `--line-strong` 细边框；
   - `.btn-ghost`（轻量操作）：透明底，悬停浮现 `--accent-soft`；
   - `.btn-danger`（破坏操作）：克制红边，悬停柔和红底。
2. **分段式页签（Segmented Control）**：项目 `00 总览 | 01 分组 | 02 材料与冻存 | 03 实验` 和各实验流程步骤条改为柔和底槽 + 白色/浮层高亮滑块页签，层次远比散落边框按钮清晰。
3. **96 孔板精密微孔板重绘**：
   - 柔和磨砂深色/浅色自适应托盘，清晰 `A–H` / `1–12` 坐标轴，鼠标经过某孔时**同步高亮对应行号与列号**，并弹出轻量**悬浮 Tooltip**（显示孔号、样本编号、基因/靶标、稀释倍数、IRC/标准品角色），不必逐孔点击才能看清内容；
   - 扩充 12 色低饱和科研莫兰迪色板，多基因/多组同板时依然高雅不刺眼。
4. **图表输出同步升级**：
   - `plot_expr.py` 与新 `plot_assays.py` 统一使用现代出版级样式（无上右边框、浅灰水平参考网格、清晰散点抖动、半透明柱体+深色边框、高对比显著性横线与星号、300 DPI PNG）。

---

## 4. 功能扩展规格（第 2 期核心模块）

### 4.1 试剂台账深化（S3）
1. **扩充 6 个湿实验高频品类**（在 `options_store.DEFAULTS["reagent_categories"]` 与 `reagent_schema.py` 中新增，连同现有 13 类共 19 类；新分类专属字段继续存 `extra_json`）：
   - `small_molecule`（小分子药物/抑制剂/激动剂）：靶点 `target_pathway`、溶剂 `solvent`（DMSO/水/乙醇等）、母液浓度 `stock_conc`、分子量 `mw`；
   - `buffer`（缓冲液/裂解液/工作液）：pH `ph`、配方/组分 `recipe`、配制日期 `prep_date`、配制人 `prep_by`；
   - `virus`（病毒/慢病毒/AAV/腺病毒）：血清型/类型 `virus_type`、滴度 `titer`、荧光/标签 `reporter`、生物安全等级 `bsl`（BSL-1/BSL-2）；
   - `oligo`（siRNA/ASO/gRNA/探针）：靶基因 `target_gene`、序列 `sequence`、化学修饰 `modification`、浓度/规格 `oligo_spec`；
   - `stain_reagent`（染色/组织学试剂）：适用染色法 `stain_method`（H&E/油红O/天狼星红/Masson/IHC/IF）、切片类型 `section_type`（石蜡/冰冻）；
   - `anesthetic`（麻醉/镇痛/动物用药）：管制类别 `control_class`、给药途径 `route`（腹腔/吸入/灌胃/尾静脉）、推荐剂量 `dose_guide`。
2. **实验用途补充**（`kit_uses` 新增稳定 id）：`protein_extract`（蛋白提取）、`bca`（BCA定量）、`virus_transduction`（病毒感染/转染）、`animal_dosing`（动物造模/给药）、`coip`（Co-IP/免疫沉淀）、`metabolism`（代谢检测/OGTT）、`microbe`（微生物培养）。
3. **同货号多瓶/批管理（`reagent_bottles` 子表，兼容旧数据）**：
   - 新表 `reagent_bottles(id, reagent_id, lot, arrival_date, open_date, expiry_date, open_shelf_days, qty REAL, unit, location, status, note, created_at)`。
   - **无缝兼容策略**：旧试剂没有子瓶记录时，仍按原 `reagents` 单行工作；点击抽屉内 **「+ 添加新瓶/批」** 后，即为该试剂启用多瓶列表（每瓶独立记录批号、有效期、开封日、位置、余量与状态），系统自动把该试剂所有在用瓶的余量汇总同步到 `reagents.stock_qty`（同单位/μL-mL 可换算时），并将最早临期日作为预警依据；实验选试剂扣库存时可任选某瓶或默认按 FEFO（最早过期优先）从最早到期的在库瓶扣减！
4. **台账 CSV / XLSX 批量导入与整表导出**：
   - 新增「导出台账（CSV / Excel）」与「批量导入（支持下载标准模板 CSV + 上传后预览校验结果 + 一键入库）」，解决几十支试剂逐条手录的痛点。

### 4.2 样本、分组、材料模板与可视化冻存盒（S4）
1. **全局材料模板扩充**（`options_store.DEFAULTS["material_templates"]`）：补齐至 30+ 常用生物样本与短码（在原有 14 项基础上增加：PBMC `pb`、盲肠内容物 `ce`、附睾脂肪 `ew`、皮下脂肪 `iw`、棕色脂肪 `ba`、十二指肠 `du`、空肠 `je`、回肠 `il`、结肠 `co`、心脏 `he`、骨骼肌 `mu`、胰腺 `pa`、肿瘤 `tu`、石蜡块 `ff`、冰冻切片 `cr`、蛋白裂解液 `pr`、外泌体 `ex`、总DNA `dn`、总RNA `rn`）。
2. **分组多因子标注**：`groups` 新增 `factors_json TEXT DEFAULT '{}'`（例如 `{"处理": "HFD+TiO2", "剂量": "50mg/kg", "时间点": "12w"}`），创建/编辑分组时可选填 1–3 组键值对因子；样本板与统计页支持按因子筛选查看。
3. **可视化冻存盒管理（`storage_boxes` + `lots` 位置关联）**：
   - 新表 `storage_boxes(id, name, freezer, shelf, rack, rows INTEGER DEFAULT 9, cols INTEGER DEFAULT 9, temp, note, created_at)`；
   - `lots` 增列 `box_id INTEGER`、`box_pos TEXT DEFAULT ''`（如 `A1`、`I9`），与原有自由文本 `location` 兼容（绑定盒子孔位后自动生成可读摘要如 `-80℃ 1号冰箱 / A架 / 血清盒1 [B3]` 写入 `location`）；
   - 左侧导航「冻存盒位置」页：按冰箱/温度分组展示全部冻存盒卡片（显示已占/总孔数进度条），点开进入**交互式冻存盒网格（9×9 / 10×10 / 8×12）**：
     - 已占孔位显示样本编号与材料淡彩色块，悬停看详情，点击可打开样本抽屉或移位/移出；
     - 空位点击可直接绑定已有未定位批次，或在入库时点「选冻存盒空位」自动顺排连续空位（批量入库 40 个样本时可一键连续填入冻存盒！）。
4. **样本清单 CSV 导入 & 冻存管标签打印导出**：
   - 项目「材料与入库」页支持下载样本模板 CSV 并批量导入（编号、分组、材料、量、个体信息）；
   - 支持勾选批次导出**冻存管标签打印页（PDF/HTML）**（紧凑多列标签卡：样本编号、批次码、材料、分组、入库日期）。

### 4.3 SOP 方案模板库与项目总览时间线（S5）
1. **SOP 方案模板库（`sops` 表）**：
   - 新表 `sops(id, title, kind, version, objective, protocol, steps_json, default_reagents_json, params_note, tags, updated_at, deleted_at)`。
   - 左侧「SOP 方案库」独立管理：按实验类型筛选、新建/编辑/复制新版本、软删除可进回收站。
   - 新建或编辑通用实验记录时，顶部提供 **「从 SOP 套用」** 下拉，一键把目标、方案、步骤清单与默认试剂列表带入当前记录，并在记录中留痕引用了哪个 SOP 及版本号。
2. **项目「00 总览 / 时间线」视图**：
   - 项目详情默认或首项新增 `00 总览`：顶部 4 枚小统计卡（分组数、样本/批次数、实验流程与记录数、已完成率）+ 下方按日期倒序排列的**统一时间线**（聚合入库事件、各结构化实验运行、通用记录），按类型/状态筛选，点击直达对应记录或抽屉。

### 4.4 拓宽 4 大结构化实验模块（S6–S7）
> 全部通过 `options_store.IMPLEMENTED_WORKFLOWS` 与 `server.WORKFLOW_MODULES` 正式注册（`qpcr`、`elisa`、`bca`、`wb`、`animal_study`、`cell_culture`），与 qPCR 平级；其余未做专门模块的类型（如组织学染色、流式、DNA提取/PCR、通用记录）继续无缝走通用实验记录。
> 数据仍复用 `workflows` + `runs`（`calc_json` 存结构化配置/结果）+ `run_inputs` + `reagent_usage`，或按需新增轻量辅助表，**绝不破坏现有 qPCR 表结构**。

#### E1. ELISA / 生化比色检测（`kind = "elisa"`，覆盖 ALT/AST/TG/TC/GLP-1/DPP-4 等）
- **步骤 1 — 孔板设计（`elisa_plate`）**：
  - 复用升级后的 96 孔板组件；支持设定检测指标名（如 `GLP-1`、`ALT`）、浓度单位（`pg/mL`、`ng/mL`、`U/L`、`mmol/L`）、检测试剂盒（关联台账并可选扣库存）；
  - 孔位角色支持：`std`（标准品，带已知浓度梯度，如一键生成 2 倍/半对数稀释系列）、`blank`（空白对照）、`qc`（质控）、`sample`（从项目样本批次多选，支持复孔数 1–3 与稀释倍数）；
  - 支持打印/导出加样孔板 PDF。
- **步骤 2 — 导入 OD 与标曲定量（`elisa_analysis`）**：
  - 导入酶标仪导出的 OD 表（`.csv`/`.txt`/`.xlsx`，支持 `Well, OD` 两列或标准 8×12 矩阵格式！复用 S1 修好的防覆盖批量拖拽匹配）；
  - 拟合模式切换：**线性回归** 或 **4PL 四参数逻辑斯蒂拟合**（纯 Python/numpy 实现，不引 scipy 额外依赖！），自动扣减空白均值，输出拟合方程参数与 $R^2$；
  - 自动反算每个孔浓度并乘稀释倍数，按生物学样本聚合技术复孔（标出 CV% > 15% 与超出标曲上下限 `BLOQ`/`ALOQ` 的样本）；
  - 组间统计（相对对照组双侧 Welch t 检验 + BH 校正），绘制 **标准曲线图 + 组间柱状散点图**，支持导出 **PNG + CSV + Excel 多表工作簿**（标曲参数、孔位明细、样本汇总、组间检验）。

#### E2. 蛋白提取与 BCA 定量（`kind = "bca"`）
- **步骤 1 — 蛋白裂解与派生（`bca_extract`）**：
  - 从项目样本（`stock`/`aliquot`/`derived`）选择材料，扣减源材料，批量派生「蛋白裂解液」子批次（若项目尚无蛋白材料种类可一键自动创建短码 `pr`），记录裂解液试剂（关联台账）与体积。
- **步骤 2 — BCA 标曲、浓度回填与 WB 上样配平（`bca_quant`）**：
  - 支持录入/导入标准品梯度（如 BSA 0–2 μg/μL）与样本 OD562（支持 96 孔板或样本-OD 列表两种快捷方式），拟合标曲（线性/二次，$R^2$），乘样本稀释倍数算得每管蛋白浓度（μg/μL）；
  - **一键回填浓度**：点击按钮将计算出的浓度直接写入对应蛋白裂解液批次的 `lots.concentration`，在样本树和下游 WB 中立即可见；
  - **WB 上样配平计算器**：输入目标上样蛋白总量（默认 `20 μg`）、目标终体积（默认 `20 μL`）、上样缓冲液倍数（默认 `5×`，可改 `4×`/`6×`）→ 自动算出每管需取蛋白体积（μL）、Loading Buffer 体积（μL）、补齐裂解液/水体积（μL），超体积自动标红提示，支持导出/打印配平加样单 PDF 与 CSV。

#### E3. Western Blot（`kind = "wb"`）
- **步骤 1 — 上样与电泳转膜（`wb_gel`）**：
  - 支持「从本项目的 BCA 定量导入上样表」或手动从蛋白批次选泳道顺序（支持拖拽或上下移动泳道、插入 Marker 泳道、记录每泳道上样量 μg、胶浓度如 10%/4–20% 梯度胶、电泳与转膜条件）。
- **步骤 2 — 抗体孵育与曝光图（`wb_blot`）**：
  - 目的蛋白列表 + 内参蛋白（如 GAPDH / β-actin / Tubulin），每条带关联台账中的**抗体**（按稳定分类 `id === "antibody"` 过滤），记录稀释比（如 `1:1000`）、一抗/二抗孵育条件并可选扣减抗体用量；
  - 挂载曝光条带图片路径（桌面版支持文件框多选），页面内提供**条带图缩略预览与点击放大**（通过本机受限只读预览接口展示已登记的本机图片文件，仅允许图片扩展名）。
- **步骤 3 — 灰度定量与出图（`wb_quant`）**：
  - 表格录入各泳道目的蛋白灰度值与内参灰度值（支持直接粘贴 ImageJ/Fiji 导出的两列数值！）；
  - 自动计算 `Target / Reference` 比值，并以对照组均值归一化为相对表达（Fold Change），做双侧 Welch t + BH 校正；
  - 绘制出版级柱状散点图，支持导出 PNG + CSV + Excel 工作簿。

#### E4. 动物表型/OGTT 监测（`kind = "animal_study"`）与细胞培养处理（`kind = "cell_culture"`）
- **动物实验模块（`animal_study`）**：
  - 造模与给药记录（动物饮食/受试物关联台账如 HFD、TiO₂、GLP-1RA/DPP-4i，记录剂量、途径、频次、周期）；
  - 纵表监测（支持体重、摄食量、空腹血糖，或 OGTT/ITT 0/15/30/60/90/120 min 血糖矩阵，支持 CSV/Excel 粘贴导入）；
  - 自动绘制**分组时间序列折线图（均值 ± SD）**；OGTT/ITT 模式自动用梯形法计算每只动物的 **AUC（曲线下面积）** 并给出组间比较与导出 PNG/Excel。
- **细胞培养与处理模块（`cell_culture`）**：
  - 关联台账细胞系（按 `id === "cell_line"`），记录复苏/传代/代次/铺板密度/培养基与处理条件（药物、浓度、处理时长、复孔）；
  - 收获时提供 **「一键生成样本入库」**，直接把处理后的各组细胞收获物生成本项目样本与材料批次（如细胞沉淀/培养上清），无缝衔接下游 qPCR / BCA / WB / ELISA。

---

## 5. 分步实施顺序（S1 → S8，每步独立 Commit + 全量自检）

| 阶段 | 内容 | 验收测试 |
|---|---|---|
| **S1** | P0 修复：抽离 `static/js/file_match.js`，根治同日多板静默覆盖与歧义分配，升级分析待指定队列 UI | 新增匹配算法单测 + 全量现有测试通过 |
| **S2** | 美学与布局大改造：`static/tokens.css`、5 主题三层表面、排版、`static/js/icons.js`、固定分组侧栏 + 5 色点主题切换、面包屑顶栏、右侧滑出抽屉、`static/js/dashboard.js` 首页、`static/js/cmdk.js`（`Ctrl+K`）、96 孔板精密重绘 | 启动本地服务冒烟 + 无 JS 报错 + 5 主题/IME 检查 |
| **S3** | 试剂台账深化：6 个新分类与新用途、多瓶/批管理（`reagent_bottles`）、台账 CSV/XLSX 模板导入与整表导出 | 新增 `test_reagent_bottles_io.py` |
| **S4** | 样本与冻存盒深化：30+ 全局材料模板、分组多因子、可视化冻存盒（`storage_boxes` + 9×9/10×10 网格与批量顺排）、样本 CSV 导入与冻存管标签导出 | 新增 `test_storage_boxes.py` |
| **S5** | SOP 方案库（`sops`）与通用记录一键套用、项目「00 总览 / 时间线」视图 | 新增 `test_sops_timeline.py` |
| **S6** | 结构化实验模块 1 & 2：`calc_assays.py` / `plot_assays.py` / `xlsx_assays.py` + **ELISA/生化比色** + **蛋白提取与 BCA 定量（含浓度回填 & WB 配平）** | 新增 `test_elisa_bca.py`（验证线性 & 4PL 精度、$R^2$、配平算术、Excel 导出） |
| **S7** | 结构化实验模块 3 & 4：**Western Blot 灰度分析** + **动物表型/OGTT（含折线图与 AUC）** + **细胞培养处理（含一键生成样本）** | 新增 `test_wb_animal_cell.py` |
| **S8** | v1.7.0 → v2.0.0 全量迁移回归、版本号升至 `2.0.0`（`release_update.py`）、更新 `README.md` / `维护说明.md`、编写 `docs/CHANGELOG_v2.0.0.md` | 新增 `test_v20_migration.py`；`python server.py --check`、`python calc.py`、全部 `python -m unittest discover -v` 全绿 |

---

## 6. 最终交付汇报格式（Cursor 完成后必须提供）

1. 分支与完整 Commit 清单（`hash` + 中文说明）。
2. 新增/修改文件与数据库新表/新列清单。
3. 自动化测试全量结果摘要（原有 76 项 + 新增全部测试）。
4. 同日多板防覆盖修复的场景验证说明。
5. 美学大改造落地清单与 5 主题适配确认。
6. 任何降级或未尽事项说明，以及建议用户在界面上重点验收的操作路径清单。
