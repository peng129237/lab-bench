# LabBench v1.7.0 复核修复与体验美学打磨清单

> 接续 `v1.7-phase1` 分支（当前 HEAD `d796ee6`）。在发布 v1.7.0 之前，请按以下两大部分（A. 边界 Bug 与小缺口修复；B. 操作便捷度与界面美学/交互流畅性优化）逐项实现，每个部分独立 commit（简体中文提交信息），并补齐对应单元测试与全量回归验证。

---

## A. 复核查出的 5 个 Bug + 3 处小缺口（全部修复）

### A1. 前端试剂库存与提醒角标实时刷新（高）
- 问题：`save-record`、`delete-record`、`save-rna`、`save-rt`、`save-plate`、`delete-run`、`delete-workflow` 扣减或退回试剂库存后，只调用了 `reloadProject()`，没有调用 `refreshLists()`；且点左侧 `data-nav="ledger"` 也不拉最新试剂列表，导致台账库存和低库存数字在重启前显示旧值。
- 修复：上述涉及试剂库存变化的操作完成后同步 `await refreshLists()` 并 `updateNavBadge()`；切回试剂台账时按需确保状态一致。

### A2. 恢复旧版备份后自动迁移（高）
- 问题：`restore_backup()` 写回 `.sqlite` 后没有调用 `init_db()`；若用户恢复的是 v1.6 备份，软件重启前访问新接口会因缺少新列报错。
- 修复：`restore_backup()` 写完目标库和 `options.json` 后，调用 `init_db()`（确保触发增量迁移且不二次覆盖当前刚做的备份，或按顺序处理好锁，避免 `LOCK` 重入死锁——`restore_backup` 释放 `LOCK` 后再调 `init_db()`）。补一个恢复 v1.6 备份立即查询 `/api/bootstrap` 的测试。

### A3. 软删除的通用记录不出现在试剂「使用记录」中（中）
- 问题：`delete_record()` 将 `reagent_usage.applied` 置 `0`，但 `reagent_usage_rows()` 查询未过滤。
- 修复：`reagent_usage_rows()` 改为 `WHERE reagent_id=? AND COALESCE(applied, 1)=1`；恢复记录（`applied` 变回 `1`）后自动重新显示。在 `test_reagent_usage.py` 或 `test_trash_backup.py` 补测。

### A4. 编辑通用记录时已用完的样本批次仍可见（中）
- 问题：`reservedAmount(lotId)` 只计算了 `state.editRun`（qPCR），没算当前编辑中的通用记录 `inputs`。
- 修复：`reservedAmount(lotId)` 同时支持通用记录：当 `state.recordId` 存在时，从当前 `record.inputs` 汇总该 `lot_id` 已占用量，使 `candidateLots("record")` 与 `addedRows("record")` 显示正确可用量。

### A5. 选项删除实验类型时校验 `records` 表（中）
- 问题：`options_store.apply_options()` 只检查了 `workflows` 表。
- 修复：删除 `workflow_types` 时同时检查 `records` 表（`WHERE kind=? AND COALESCE(deleted_at, '')=''`），有未删除的通用记录在使用时阻止删除并给出中文提示。补测。

### A6. 3 处小缺口补齐
1. **项目卡片计数**：`project_list()` 的 `counts` 新增 `records`（统计未软删除的 `records`）或将「流程」改为 `流程 X · 记录 Y`（无记录时保持简洁），避免只有通用记录的项目显示「流程 0」。
2. **分装/派生写修改日志**：`aliquot_lot()` 和 `derive_lot()` 完成后调用 `audit(connection, "lot", ...)`。
3. **字段补全**：
   - `reagent_schema.py`：细胞系 `cell_line` 补 `mycoplasma_date`（支原体检测日期，`date`）；质粒 `plasmid` 补 `seq_verified`（测序验证，`select`: 已验证/未验证/未知）；化学品 `chemical` 补 `mw`（分子量）和 `controlled`（是否管控，`select`: 否/易制毒/易制爆/剧毒/其他）。
   - 通用记录编辑页补充「标签」输入框（`record-tags`，逗号或空格分隔），读写 `records.tags`，并在卡片上显示为小胶囊标签。
   - `app.js` 的 `compositionend` 同时绑定 `#reagent-query`（修复中文输入法选词后通用记录搜试剂不触发筛选的问题）。

---

## B. 操作便捷度与界面美学/交互流畅度优化

> 保持原有 5 套主题（雾蓝/灰蓝/石青/暖纸/夜蓝）的沉静实验笔记本风格，不引入外部 CDN 或前端框架，不破坏输入法体验，不改变 qPCR 计算与导出逻辑。

### B1. qPCR 分析导入体验大幅减步（重点）
1. **统一批量拖拽 / 多选上传区（Dropzone）**：
   - 在「分析」页的孔板文件区顶部增加一个醒目但克制的拖拽上传区：「把一块或多块板的 Cq 文件（`.xlsx` / `.csv` / `.txt`）拖到这里，或点此一次多选」。
   - **自动匹配孔板**：
     - 如果拖入/选入多个文件：按文件名与孔板标题、日期的匹配度自动绑定到对应孔板（同时自动勾选尚未勾选的匹配孔板）；若只有 1 块孔板且拖入 1 个文件，直接绑定。
     - 匹配结果即时在每块板行内显示文件名 + 绿色「已匹配」标签 + 一键「更换 / 清除」按钮；也保留每块板单独拖拽或点击上传的能力。
     - 若有无法自动归属的文件，提示用户点选对应孔板分配，不静默丢弃。
2. **智能默认值**：
   - 仅存在 1 块孔板且新建分析时，默认自动勾选该板；多块板时在标题旁提供「全选 / 清空」快捷按钮。
   - 内参自动记忆与识别：优先预选本项目上次分析用过的内参（存 `localStorage` 按 `projectId` 记）；若无历史且已测基因中包含常见内参（`GAPDH`、`ACTB`、`β-actin`、`ACTIN`、`18S`、`RPLP0`、`HPRT1`、`TBP`，不区分大小写），提供一键「预选常见内参」或自动高亮提示。
   - 对照组智能默认：优先选中短码或名称包含 `C` / `Ctrl` / `Control` / `NC` / `Mock` / `对照` 的分组。
3. **快捷保存并导出**：在「计算并看图」「保存这次分析」旁增加「保存并导出」，一次点击完成保存 + 导出图片和 Excel。

### B2. 高频操作的便捷度优化
1. **样本选择器（`pickerSheet`）批量效率**：
   - 弹窗顶部增加按编号/材料名实时过滤的搜索框（支持中文输入法 `compositionend`）。
   - 提供「全选当前」「清空已选」按钮，并在每个**分组标题右侧加「全选本组 / 取消本组」**按钮，40 个样本一次点完。
2. **试剂台账效率**：
   - **表头点击排序**：名称、分类、保存条件、有效期、库存、到货日期支持点击表头升/降序切换（带 ↑/↓ 指示）。
   - **「复制为新试剂」**：编辑已有试剂时底部增加「复制为新试剂」按钮，带出名称/分类/专属字段/用途/品牌/货号/保存条件/供应商/位置，清空批号、到货、开封、有效期，方便复购登记。
   - **表单分层折叠**：`reagentFormHtml` 将核心高频字段放主区，把低频扩展信息（供应商、价格、采购人、保管人、CAS、危险性、开封有效天数、附件路径）收进 `<details class="form-more">`「更多信息（采购 / 安全 / 附件）」；编辑已有试剂时如果其中任意字段有值则自动展开。
3. **桌面版原生文件选择（免手贴路径）**：
   - 在 `desktop_launcher.py` 的 `DesktopDialogs` 补充 `pick_backup_file()`（筛选 `*.sqlite;*.zip`）与 `pick_attachment_files()`（多选任意文件），前端在 `pywebviewready` 后显示「选择文件」按钮填入对应输入框（浏览器预览模式自动隐藏，保留手填）。
   - 通用记录附件区：将每行附件渲染为可点击的小条目列表，每条都能单独点「打开」，不再只能打开第一条。
4. **通用记录选试剂更顺手**：聚焦 `#reagent-query` 且为空时，直接展示最近/前 8 条可用试剂方便快选，输入关键词后实时过滤。

### B3. 界面美学与交互流畅性全面打磨
1. **固定侧边栏 + 清晰激活指示**：
   - `aside` 改为 `position: sticky; top: 0; height: 100vh; overflow-y: auto`（桌面宽屏下），滚动长页面时导航始终可见。
   - 导航按钮增加柔和过渡与左侧 3px 激活指示条；子项目列表增加平滑滚动。
2. **平滑的微交互与视图过渡**：
   - 给所有 `.btn`、`.btn-ghost`、`.btn-danger`、`.steps button`、`aside nav button`、`tr.clickable`、`.pick-lot`、`.project-card` 增加 `150ms–180ms` 统一平滑过渡（背景、边框、阴影、微位移与 `:active` 按压缩放）。
   - 视图/步骤切换时给主内容区加轻量淡入微移（`@keyframes view-in`，140ms，`opacity: 0→1` + `translateY(4px→0)`），并遵循 `@media (prefers-reduced-motion: reduce)` 自动关闭动画。
   - `#toast` 改为平滑滑入淡出（用 `.show` class 控制 `opacity` 与 `transform`，不再硬闪）。
   - 弹窗与抽屉遮罩加轻微毛玻璃 `backdrop-filter: blur(4px)`。
3. **异步操作加载反馈（防连点、不发懵）**：
   - 封装轻量 `withBusy(button, asyncFn)`：点击「计算并看图」「保存」「导出 PDF」「导出图片和 Excel」「立即备份」「从备份恢复」等异步按钮时，按钮自动禁用并显示轻量加载旋转指示（纯 CSS spinner），完成后恢复。
4. **视觉层次与精致度**：
   - **实验用途胶囊芯片**：把试剂表单里多选实验用途做成可点击的胶囊芯片（未选柔边，选中高亮填充），比密密麻麻的原生复选框直观清爽得多。
   - **状态药丸（`.pill`）柔和着色**：给 `.pill.ok` / `.pill.warn` / `.pill.bad` / `.pill.teal` 加上基于主题变量 `color-mix` 的低饱和度柔和底色，5 套主题（含夜蓝）下都高对比、一眼分辨。
   - **表格容器与细节**：长表格外包 `.table-wrap`（`overflow-x: auto`，圆角轻边框），防止列多时横向撑破；回收站与修改日志卡片列表限制 `max-height: 320px; overflow-y: auto` 避免拉爆「选项」页，并将回收站和修改日志中的英文实体/动作（`reagent`/`project`/`record`/`run`/`workflow`/`sample`/`lot`；`create`/`update`/`delete`/`restore`）映射为中文显示。
   - **自定义细腻滚动条**：在 Chromium/WebView2 下用 `::-webkit-scrollbar` 替换粗糙的系统默认滚动条。
   - **排版微调**：保留优雅标题质感，优化中英文混排字重与字距，数字/编号统一 `tabular-nums`，表单内小节间距与对齐更均衡。

---

## C. 约束与验收

1. **红线不变**：只改 `cursor\lab-bench`；严禁碰 `D:\my_program_Lab\experiments`；严禁读取真实 `data/lab.sqlite`；不修改 `calc.py`；不 push；不打包发布（由主控 agent 统一验收后打包发布）。
2. **代码与测试**：
   - 保持 `form.elements.namedItem`、中文输入法防打断、稳定 id 过滤。
   - 补齐 A2、A3、A5、A6 的单元测试；运行 `python server.py --check`、`python calc.py`、全部 `python -m unittest discover -v` 全部通过；如有 `node` 则跑 `node --check static/app.js` 与 `node test_plate_irc.cjs`。
   - 更新 `docs/CHANGELOG_v1.7.0.md` 纳入本轮便捷度与界面优化说明。
3. **完成后汇报**：列出新增 commit、每项 Bug 修复与体验优化的改动文件、全部测试结果。
