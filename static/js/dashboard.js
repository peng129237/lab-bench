/* Projects, stock warnings and recent records share the same local navigation. */
(function (root) {
  const bridge = () => root.LabBridge;
  const esc = s => bridge().esc(s);
  const icon = (id,size=16) => root.LabIcons.icon(id,size);
  const num = n => String(n).padStart(2,"0");
  const groupIcons = {人群:"users",动物:"activity",细胞:"layers"};
  const warnings = {expired:"已过期",low:"低库存",opened:"开封超期",expiring:"30 天内到期"};
  const steps = {rna:"RNA 提取",rt:"反转录",qpcr:"孔板",analysis:"表达分析",elisa_plate:"孔板与标曲",
    elisa_analysis:"定量分析", bca_extract:"裂解派生", bca_quant:"定量与配平", wb_gel:"上样",
    wb_blot:"抗体与曝光",wb_quant:"灰度定量",animal_plan:"给药方案",animal_series:"纵表与曲线",cell_log:"处理与收获"};
  let query = "";

  // Isometric, purely decorative wire drawing. The 12 × 8 array never represents saved wells.
  function plate() {
    const holes = Array.from({length:12},(_,x)=>`<circle cx="${14+x*20}" cy="14" r="6.6"/>`).join("");
    const rows = Array.from({length:8},(_,i)=>`<use href="#plate-line" y="${20*i}"/>`).join("");
    const ticks = Array.from({length:50},(_,i)=>`M${i*10} 0v${i%5?4:8}`).join("");
    return `<svg class="plate-art" viewBox="0 0 500 212" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="blueprint" x2=".85" y2=".8">
          <stop stop-color="var(--art-light)" stop-opacity=".45"/><stop offset=".55" stop-color="var(--art)" stop-opacity=".55"/>
          <stop offset="1" stop-color="var(--art-light)" stop-opacity=".12"/>
        </linearGradient>
        <linearGradient id="edge"><stop stop-color="var(--art)" stop-opacity=".12"/>
          <stop offset=".52" stop-color="var(--art-light)" stop-opacity=".45"/><stop offset="1" stop-color="var(--art)"/></linearGradient>
        <g id="plate-line">${holes}</g>
        <g id="wells">${rows}</g>
        <path id="outline" d="M0 12 12 0H244V168H0Z"/>
        <radialGradient id="fade"><stop offset=".55" stop-color="white"/><stop offset="1" stop-color="black"/></radialGradient>
        <mask id="mesh-edges"><path fill="url(#fade)" d="M0 -35h500v290H0z"/></mask>
        <pattern id="draft-grid" width="38" height="19" patternUnits="userSpaceOnUse">
          <path d="M0 0 38 19M0 19 38 0" stroke="var(--art-light)" stroke-width=".6" opacity=".35"/>
        </pattern>
      </defs>
      <path fill="url(#draft-grid)" mask="url(#mesh-edges)" d="M0 0h500v212H0z"/>
      <g stroke="var(--art-light)" stroke-width=".75" opacity=".6">
        <path d="M48 110l422-151M26 25l392 176M72 180 479 35M164 0l355 158" stroke-dasharray="5 5"/>
        <path d="M53 46h14m-7-7v14m345 121h14m-7-7v14M84 169h10m-5-5v10M440 32h12m-6-6v12"/>
        <path d="${ticks}" transform="translate(0 212) scale(1 -1)"/>
      </g>
      <g stroke="var(--art-light)" stroke-width="1.3">
        <g transform="translate(66 93) matrix(.98 -.35 1 .45 0 0)">
          <use href="#outline" fill="url(#blueprint)"/>
          <use href="#wells" opacity=".6"/>
        </g>
        <path d="M66 93v34l168 75 239-85V83L234 168Z" fill="url(#edge)" opacity=".56"/>
        <path d="M66 102l168 75 239-85M66 112l168 75 239-85M234 168v34" opacity=".65"/>
        <g transform="translate(66 127) matrix(.98 -.35 1 .45 0 0)">
          <use href="#outline" fill="url(#blueprint)"/>
          <use href="#wells" opacity=".38"/>
        </g>
        <g transform="translate(66 93) matrix(.98 -.35 1 .45 0 0)">
          <use href="#wells" fill="var(--hero)" fill-opacity=".78" stroke-width="1.8"/>
          <use href="#outline" stroke="#fff" stroke-width="2"/>
        </g>
      </g>
      <g stroke="var(--art-light)" stroke-width=".9"><path d="m66 93-19-8v43l19 9M473 83l16 6v29l-16 6" stroke-dasharray="3 3"/>
        <path d="M168 72 116 30H32"/></g>
      <circle cx="168" cy="72" r="3" fill="var(--art-light)"/>
      <text x="32" y="24" fill="var(--art-light)" font-family="monospace" font-size="11" letter-spacing="2">12 × 08</text>
    </svg>`;
  }

  function metric(label,n,warn=false) {
    return `<div class="instrument-stat${warn && n ? " warn" : ""}"><b>${num(n)}</b><span>${label}</span></div>`;
  }

  function projectRow(item) {
    const c = item.counts || {};
    return `<div class="project-line">
      <button type="button" class="project-link" data-act="open-project" data-id="${item.id}">
        <span class="project-symbol">${icon(groupIcons[item.project_type] || "folder",20)}</span>
        <span><strong>${esc(item.title)}</strong>
        <small>${esc(item.project_type)}　/　${c.samples || 0} 样本　·　${(c.workflows||0)+(c.records||0)} 实验</small></span>
      </button>
      <div class="line-actions">
        <button type="button" class="btn-ghost small" data-act="project-task" data-id="${item.id}" data-section="samples" data-mode="batch">入库</button>
        <button type="button" class="btn-secondary small" data-act="project-task" data-id="${item.id}" data-section="studies">实验 ${icon("chevron-right",13)}</button>
      </div></div>`;
  }
  function recentRow(item) {
    const kind = item.record_id ? "record":"workflow";
    const type = bridge().workflowLabel(item.kind);
    const detail = [type,steps[item.step]].filter(Boolean).join(" / ");
    return `<button type="button" class="recent-line" data-act="dash-open" data-kind="${kind}" data-id="${item.record_id || item.workflow_id}"
      data-run="${item.run_id || ""}" data-project="${item.project_id}">
      <span><strong>${esc(item.title || detail)}</strong><small>${esc(item.project_title)} · ${esc(detail)}</small></span>
      <time>${esc(item.date || "未填日期")}</time></button>`;
  }

  function render() {
    const projects = bridge().state.projects;
    const reagents = bridge().visibleReagents();
    const attention = reagents.map(item=>({...item,flags:bridge().reagentAlerts(item)})).filter(r=>r.flags.length);
    const active = projects.reduce((n,p) => n+(p.counts?.workflows||0)+(p.counts?.records||0),0);
    const host = bridge().main();
    const date = new Date();
    const stamp = `${date.getFullYear()}.${num(date.getMonth()+1)}.${num(date.getDate())}　星期${"日一二三四五六"[date.getDay()]}`;
    if (!projects.length) query = "";
    host.innerHTML = `<div class="dashboard-hero">
      ${plate()}
      <div class="hero-content">
        <div class="instrument-code">${stamp}</div>
        <h1>项目工作台</h1>
        <div class="instrument-stats">${metric("实验项目",projects.length)}${metric("实验与记录",active)}
          ${metric("在库试剂",reagents.length)}${metric("需关注",attention.length,true)}
        </div>
      </div></div>
      <div class="desk-grid">
        <div class="stack">
          <section class="card desk-panel">
            <div class="desk-heading"><h2>实验项目</h2>
              <input type="search" id="project-find" aria-label="筛选项目" placeholder="筛选项目" value="${esc(query)}" ${projects.length ? "" : "hidden"}>
              <button type="button" class="btn small" data-act="open-project-dialog">${icon("plus",14)} 新建项目</button>
            </div>
            <div id="project-rows"></div>
          </section>
          <section class="card desk-panel">
            <div class="desk-heading"><h2>试剂预警</h2>
              ${attention.length ? `<button type="button" class="text-action" data-act="dash-alerts">查看全部 ${attention.length} 项 ${icon("chevron-right",13)}</button>` : ""}
            </div>
            <div class="warning-toggles">${Object.entries(warnings).map(([flag,label])=>{
              const count = attention.filter(r=>r.flags.includes(flag)).length;
              return `<button type="button" data-act="dash-alerts" data-alert="${flag}" ${count?"":"disabled"}>${label} <b>${count}</b></button>`;
            }).join("")}</div>
            ${attention.sort((a,b)=>Number(b.flags.includes("expired"))-Number(a.flags.includes("expired")))
              .slice(0,4).map(r=>`<button type="button" class="alert-line" data-act="edit-reagent" data-id="${r.id}">
              ${icon("alert")}<strong>${esc(r.name)}</strong><span>${esc(r.flags.map(f=>warnings[f]||f).join(" · "))}</span></button>`).join("")}
          </section>
        </div>
        <section class="card desk-panel">
          <div class="desk-heading"><h2>最近实验</h2>${icon("activity",20)}</div>
          <div id="recent-list"><p class="desk-empty">正在读取…</p></div>
        </section>
      </div>`;
    const search = document.getElementById("project-find");
    const list = document.getElementById("project-rows");
    function filter() {
      query = search.value;
      const matched = projects.filter(p=>[p.title,p.project_type,p.note].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
      list.innerHTML = matched.map(projectRow).join("") || `<p class="desk-empty">${projects.length ? "未找到匹配项目，请更换关键词。" : "新建项目后，在这里管理样本和实验。"}</p>`;
    }
    search.addEventListener("input",e=>{ if (!e.isComposing) filter(); });
    search.addEventListener("compositionend",filter);
    filter();
    const recent = document.getElementById("recent-list");
    bridge().api("GET","/api/dashboard").then(data=>{
      if (recent.isConnected) recent.innerHTML = data.recent.map(recentRow).join("") ||
        '<p class="desk-empty">保存实验后，这里会按实验日期显示最近记录。</p>';
    }).catch(error=>{
      if (recent.isConnected) recent.innerHTML = `<p role="alert" class="desk-empty">${esc(error.message)}
        <button type="button" class="btn-secondary" data-nav="dashboard">重试</button></p>`;
    });
  }
  root.LabDashboard = {render};
})(globalThis);
