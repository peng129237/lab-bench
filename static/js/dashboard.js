/* 工作台首页。只重画这一页，筛选仍留在台账自己的表格里。 */
(function (root) {
  function hello() {
    var hour = new Date().getHours();
    if (hour < 11) return "早上好";
    if (hour < 18) return "下午好";
    return "晚上好";
  }

  function dateLine() {
    var date = new Date();
    return date.getFullYear() + "年" + (date.getMonth() + 1) + "月" + date.getDate() + "日";
  }

  function alertText(flags) {
    var names = { expiring: "30天内过期", expired: "已过期", low: "低库存", opened: "开封超期" };
    return (flags || []).map(function (flag) { return names[flag] || flag; }).join(" · ");
  }

  function renderFeed(feed) {
    var bridge = root.LabBridge;
    var attention = (feed && feed.attention) || [];
    var recent = (feed && feed.recent) || [];
    var attentionHtml = attention.length ? attention.map(function (item) {
      return '<button type="button" class="dash-row" data-act="edit-reagent" data-id="' + item.id + '"><strong>' + bridge.esc(item.name) + '</strong><span>' + bridge.esc(alertText(item.alerts)) + '</span></button>';
    }).join("") : '<p class="help">现在没有需要关注的试剂。</p>';
    var recentHtml = recent.length ? recent.map(function (item) {
      var kind = item.record_id ? "record" : "workflow";
      return '<button type="button" class="dash-row" data-act="dash-open" data-kind="' + kind + '" data-id="' + (item.record_id || item.workflow_id) + '" data-project="' + item.project_id + '"><strong>' + bridge.esc(item.title || "未命名") + '</strong><span>' + bridge.esc((item.date || "未填日期") + " · " + (item.project_title || "") + " · " + (item.kind || "")) + '</span></button>';
    }).join("") : '<p class="help">还没有实验记录。建好项目后，从下属实验开始。</p>';
    var box = document.getElementById("dash-feed");
    if (!box) return;
    box.innerHTML = '<section class="card stack"><h2>需关注试剂</h2>' + attentionHtml + '</section><section class="card stack"><h2>最近实验</h2>' + recentHtml + '</section>';
  }

  function render() {
    var bridge = root.LabBridge;
    var reagents = bridge.visibleReagents();
    var alertCount = reagents.filter(function (item) { return bridge.reagentAlerts(item).length; }).length;
    var projects = bridge.state.projects || [];
    var active = projects.reduce(function (sum, item) {
      return sum + (item.counts?.workflows || 0) + (item.counts?.records || 0);
    }, 0);
    var icon = root.LabIcons ? root.LabIcons.icon : function () { return ""; };
    bridge.main().innerHTML = ''
      + '<div class="page-head"><div><p class="eyebrow">工作台</p><h1>' + hello() + '</h1><p class="lede">' + dateLine() + ' · 试剂、样本和实验都在这台电脑上。</p></div>'
      + '<div class="row"><button type="button" class="btn" data-act="new-reagent">' + icon("plus", 14) + ' 登记试剂</button>'
      + '<button type="button" class="btn-secondary" data-act="open-project-dialog">' + icon("plus", 14) + ' 新建实验</button>'
      + '<button type="button" class="btn-secondary" data-act="dash-batch">' + icon("upload", 14) + ' 批量入库</button></div></div>'
      + '<div class="kpi-grid">'
      + kpi(icon("flask", 16), reagents.length, "在库试剂", "")
      + '<button type="button" class="kpi" data-act="dash-alerts">' + kpiInner(icon("alert", 16), alertCount, "需关注", "warn") + '</button>'
      + kpi(icon("folder", 16), projects.length, "活跃项目", "")
      + kpi(icon("chart", 16), active, "实验与记录", "")
      + '</div><div class="dash-grid" id="dash-feed"><section class="card"><p class="help">正在整理最近动态…</p></section></div>';
    bridge.api("GET", "/api/dashboard").then(renderFeed).catch(function () {
      renderFeed({ attention: reagents.filter(function (item) { return bridge.reagentAlerts(item).length; }).slice(0, 8).map(function (item) {
        return { id: item.id, name: item.name, alerts: bridge.reagentAlerts(item) };
      }), recent: [] });
    });
  }

  function kpi(iconHtml, value, label) {
    return '<article class="kpi">' + kpiInner(iconHtml, value, label, "") + '</article>';
  }

  function kpiInner(iconHtml, value, label, tone) {
    return '<span class="kpi-icon ' + tone + '">' + iconHtml + '</span><b>' + value + '</b><span>' + label + '</span>';
  }

  root.LabDashboard = { render: render };
})(typeof globalThis !== "undefined" ? globalThis : this);
