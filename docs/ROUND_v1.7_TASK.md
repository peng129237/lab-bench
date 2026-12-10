# LabBench v1.7.0 第 1 期实施任务书

> 给接手的智能体：你之前没有维护过这个仓库。先读 `维护说明.md`，再读 `server.py` 的 `schema()`/`init_db()`/`dispatch()`、`options_store.py`、`static/app.js` 顶部常量与 `renderLedger`/`reagentFormHtml`/`samplesSection`/`studiesSection`/`renderWorkflow`。`app.js` 约 2150 行、`server.py` 约 1870 行，按需分段读，不要整文件读入。

## 0. 环境与边界

- 仓库：`D:\my_program_Lab\MASLD and GLP-1、DPP4\cursor\lab-bench`（从 v1.6.0 `57abe3c` 克隆，已切至分支 `v1.7-phase1`）。**每个子任务单独一个 commit**（中文提交信息）。
- 运行与自检：`python server.py --check`、`python calc.py`、`python -m pytest -q`（或逐个运行 `python test_*.py`），本机 Python 3.14 已带 matplotlib。前端改动后可用 `node --check static/app.js`（若已装 node）并启动 `python server.py` 对 `http://127.0.0.1:8731/api/bootstrap` 等接口做冒烟测试后关闭。
- **禁止**：碰 `D:\my_program_Lab\experiments`；DROP 已有表或改变已有列的含义；读取或打印用户真实 `data/lab.sqlite` 内容；推送到 GitHub；打包发布（打包留到用户验收后再做）。
- **qPCR 行为不变**：RNA/RT/孔板/IRC/Cq 质控/ΔΔCq/Welch+BH/导出逻辑不改；已有测试必须全部通过。
- 前端约束：中文输入时不要每次按键整页重绘；读表单字段用 `form.elements.namedItem`；面板开关用 `.open`。

## 1. 已定决策（用户已批准方案，未答复项按默认）

1. 本轮只做第 1 期；ELISA/WB 等专门模块与「试剂两级（品类→瓶/批）」放第 2 期。
2. 新增试剂分类包含「受试物/暴露物」（如 TiO₂ 颗粒：粒径、晶型、分散介质/方法、表面修饰）。
3. 单人使用；修改日志表保留 `actor` 列（默认空串）以备将来多人。
4. 所有类型判断按稳定 `id`，不按显示名。

## 2. 子任务（按顺序做）

### T1 修复：按稳定 id 过滤试剂（bug，最先做）
- `options_store.DEFAULTS["kit_uses"]` 改为 `{id,label}` 对：`rna_extract/RNA提取`、`rt/逆转录`、`qpcr/qPCR`、`other/其他`，并扩充（见 T2）。旧 `options.json` 里是纯字符串时，`load_options` 按 label 映射回 id；未知字符串生成 `custom-*` id。
- `reagents` 新增列 `uses TEXT DEFAULT ''`（JSON 数组，存 use id，可多选）；迁移：由旧 `kit_for` 文本映射填入。`kit_for` 列保留并继续写入首个用途的 label，兼容旧代码/导出。
- `app.js` L758、L782、L1061、L1880 以及所有 `item.category === "试剂盒"/"引物"`、`kit_for === ...` 改成 `categoryId(item.category) === "kit"` / `usesOf(item).includes("rt")` 这类按 id 的判断。后端 `reagent_fields` 同理。
- 测试：新增 `test_option_ids.py`：把「试剂盒」改名为「Kit」、「逆转录」改名为「RT」后，RT/qPCR 步骤可选试剂列表不为空（可测后端辅助函数或 `/api/bootstrap` 数据 + 前端同名纯函数的等价逻辑）。

### T2 试剂分类与字段配置化（A2–A5）
- 新建 `reagent_schema.py`（或放进 `options_store.py`）：`CATEGORY_FIELDS = {category_id: [field defs]}`，field def 含 `name,label,type(text/number/date/select/textarea),placeholder,options`。前端从 `/api/bootstrap` 拿到后动态渲染专属字段，替换 `reagentFormHtml` 里写死的 4 个 `data-kind` 块（保留现有 4 类字段名不变，旧数据可直接显示）。
- 新增分类 id：`consumable` 耗材、`cell_line` 细胞系/菌株、`enzyme` 酶/蛋白、`plasmid` 质粒/载体、`chemical` 化学品/危化品、`standard` 标准品/对照品、`medium` 培养基/血清、`diet` 动物饲料、`exposure` 受试物/暴露物。新专属字段统一存进新列 `extra_json TEXT DEFAULT '{}'`（不要为每个字段加列）。旧 4 类的现有列保持原样使用。
- 通用新列：`expiry_date`、`open_shelf_days`（开封后有效天数）、`supplier`、`price`、`purchaser`、`owner`、`stock_qty REAL`、`stock_unit`、`min_qty REAL`、`cas_no`、`hazard`、`attachments TEXT DEFAULT '[]'`（本机文件路径数组）、`light_protect INTEGER DEFAULT 0`、`deleted_at TEXT DEFAULT ''`（T7 用）。全部用 `ensure_column()` 增量迁移（写一个通用 helper 替代零散的 `ensure_*`，旧 helper 可保留调用）。
- 状态 `REAGENT_STATUS` 扩为：未开封/使用中/快用完/用完/已过期/报废/借出（前后端同步；pill 配色补齐）。「已过期」不自动写库，而是显示时按 `expiry_date` 计算出提示标记。
- 保存条件默认项补：液氮、干燥、危化品柜；「避光」用独立勾选 `light_protect`。旧 `options.json` 不强制合并新项，但「选项」页提供「补全默认项」按钮（只追加缺失项，不改用户已有名称）。
- 用途（kit_uses → 界面文字改为「实验用途」，键名不变）默认补：WB、ELISA、IHC/IF、细胞培养、生化检测、DNA提取、PCR、流式、染色；对所有分类可选（多选），不再只限试剂盒。

### T3 台账检索与提醒（A6）
- 台账顶部加搜索框（名称/货号/批号/基因/靶标/CAS/位置，前端过滤，输入时只重绘表体）。
- 新增筛选/徽标：「30 天内过期」「已过期」「低于最低库存」「开封超期」（`open_date + open_shelf_days < today`）。左侧导航「试剂台账」旁显示需关注数量。
- `COLUMNS` 增加 有效期、库存、供应商 等可选列。

### T4 试剂使用记录（A9）
- 新表 `reagent_usage(id, reagent_id, run_id NULL, record_id NULL, amount REAL, unit, used_at, note)`。
- 实验记录（T6 的通用记录；qPCR 的 RNA/RT/qPCR 步骤可选填）选试剂时可填用量：若试剂有 `stock_qty` 且单位可换算（μL/mL 互换，其余同单位），扣减并写日志；删除记录时退回。不能换算时只写日志不扣。
- 试剂编辑面板下方显示「使用记录」列表（日期、实验、用量）。

### T5 样本与材料泛化（B-1、B-3、B-4、B-6）
- `samples` 新列：`subject_id`、`sex`、`birth_or_age`、`weight`、`timepoint`、`batch`、`status DEFAULT '在库'`、`status_date`、`status_note`、`attrs_json DEFAULT '{}'`（自定义键值）。样本面板按项目类型显示字段：人群（受试者 ID、性别、年龄、采样时间）、动物（动物 ID、品系→放 attrs、性别、周龄/出生日期、体重、笼号→attrs、处死日期→attrs）、细胞（细胞系、代次、处理、收获时间→attrs）。项目类型判断：给 `project_types` 也加稳定 id（`human/animal/cell`），同 T1 方式迁移。单个/批量入库表单可选填这些字段；样本面板可编辑。
- 全局材料模板：`options_store` 新增 `material_templates`（名称+短码：全血 b、血清 s、血浆 p、尿 u、粪便 f、肝组织 l、脂肪 a、肠段 i、细胞沉淀 c、上清 n…），项目「材料种类」区可「从模板添加」（多选），仍可自定义。
- 通用分装/派生：`lots.level` 保持现有 `stock/rna/cdna` 不变；新增 level 值 `aliquot`（分装，材料类型同父批次）与 `derived`（派生，需选择新的 material_type）。新接口 `POST /api/lots/:id/aliquot`（份数、每份量 → 扣父批次，子编号 `父编号-a1…`）与 `POST /api/lots/:id/derive`（材料种类、取用量、得到量、浓度可选 → 子编号 `父编号+短码`，复用 `unique_code`）。样本面板树（`lotBranch`）显示这些子批次并提供按钮；`stock`/`aliquot`/`derived` 都可作为通用记录的输入。qPCR 的 RNA 提取候选材料扩展为 stock/aliquot/derived 均可。
- 批次状态：`lots.status` 取值扩为 在库/已用完/外送检测/销毁/丢失，可在面板修改并记原因（写 `note` 或新列 `status_note`）。

### T6 通用实验记录与流程注册（C1、C3）
- 新表 `records(id, project_id, kind, title, record_date, status, objective, protocol, steps_json, results, results_table_json, conclusion, attachments, tags, created_at, updated_at, deleted_at)`，`record_inputs(id, record_id, lot_id, amount, unit)` 扣样本批次量（复用 `adjust_remaining`），试剂用量走 T4。状态：计划中/进行中/已完成/失败需重做。
- 流程注册：后端 `WORKFLOW_MODULES = {"qpcr": ...}`；`POST /api/projects/:id/workflows` 按请求的 `kind` 写入（修复 B2）。`kind` 在 `IMPLEMENTED_WORKFLOWS` 中 → 走专门模块（现只有 qPCR，原逻辑不变）；否则 → 建一条通用记录（`records.kind = kind`）。前端「下属实验」页同时列出 workflows 与 records，按日期排序，卡片标明类型和状态。
- 选项默认 `workflow_types` 补充：通用记录 `generic`、ELISA、WB、生化检测、细胞培养、动物实验、组织学染色、DNA提取/PCR、流式（都走通用记录，界面注明「结构化模块将在后续版本提供」）。
- 通用记录编辑页：基本信息、目的、方案（多行文本）、步骤清单（可增删、可勾选完成）、所用样本（复用现有 picker：`pickerSheet` 需支持通用记录的候选批次）+ 用量、所用试剂（从台账搜索选择）+ 用量、结果（文本 + 简单表格：可增删行列的键值表）、结论、附件路径（文本列表，可点击用系统打开——若实现复杂则仅显示路径）。可修改、删除（软删除，退回扣量）。
- 支持把通用记录导出为 PDF（复用 `pdf_export.py` 的方式）——若复杂度过高可降级为导出 Markdown/CSV，须在报告里说明。

### T7 回收站与备份（E3、E4）
- 软删除：试剂、项目、通用记录用 `deleted_at`；列表默认过滤。qPCR 的 run/workflow 现有硬删除逻辑（含退回体积）保持，但删除前把被删行序列化写入 `trash(id, entity, entity_id, payload_json, deleted_at)`，回收站里可查看，可恢复的类型（试剂/项目/通用记录）提供「恢复」，30 天后启动时清理。
- 修改日志：`audit_log(id, at, actor DEFAULT '', entity, entity_id, action, diff_json)`，在试剂、样本、批次、通用记录的增改删处写入；「选项」页可查看最近 200 条。
- 备份：「选项 → 数据」加「立即备份」（`sqlite3` 的 `backup()` API 写到导出目录 `备份/lab-YYYYMMDD-HHMMSS.sqlite` 并连同 `options.json` 打 zip）与「从备份恢复」（先自动备份当前库）。`init_db()` 检测到需要迁移新列/新表时，**迁移前自动备份一次**。

## 3. 验收（全部满足才算完成）

1. 改分类显示名（试剂盒→Kit、引物→Primer）和用途名后，qPCR 各步骤仍能选到试剂盒、自动匹配到引物。
2. 新增的 9 个分类各自显示专属字段，保存后再打开字段值不丢。
3. 搜索、过期/低库存/开封超期筛选和导航徽标工作正常。
4. 任一入库材料可分装和派生，子批次出现在样本树中，量正确扣减；删除用到它的记录时退回。
5. 在选项里新增「ELISA」后能直接建通用记录、选样本与试剂并扣量，删除后量退回；回收站可恢复。
6. 用 v1.6 结构的旧库（用 `server.py` 自带 demo 或 self_check 生成的临时库模拟，**不要用真实 data**）启动后自动备份 + 迁移，原 qPCR 记录可打开、分析可导出。
7. `python server.py --check`、`python calc.py`、所有 `test_*.py` 通过；新增功能至少各有一个测试（建议 `test_v17_migration.py`、`test_lots_generic.py`、`test_records.py`、`test_trash_backup.py`、`test_option_ids.py`）。`server.py --check` 的 self_check 增补对新表的冒烟检查。
8. 更新 `README.md`（功能说明）与 `维护说明.md`（新表、模块注册、加新流程的步骤），版本号升到 1.7.0（检查 `release_update.py` / 打包脚本里的版本常量），写 `docs/CHANGELOG_v1.7.0.md` 中文更新说明。

## 4. 完成后汇报

列出：每个 commit、改动的文件、新表/新列、测试结果摘要、未完成或降级的点及原因、需要用户手动验证的界面操作清单。
