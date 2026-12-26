/* Standalone, local-first field companion. A pack is always a read-only snapshot.
   The only outbound data path is a deliberate export of checked journal entries. */
(function(root) {
  "use strict";
  const two=x=>String(x).padStart(2,"0");
  const time=(d=new Date())=>two(d.getHours())+":"+two(d.getMinutes());
  const day=(d=new Date())=>[d.getFullYear(),two(d.getMonth()+1),two(d.getDate())].join("-");
  const label=(...xs)=>xs.filter(x=>x!=="" && x!=null && x!==false).join(" · ");
  const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const padTime=ms=>{
    const n=Math.max(0,Math.ceil(ms/1000));
    return [n>=3600 ? two(Math.floor(n/3600)):null,two(Math.floor(n/60)%60),two(n%60)].filter(Boolean).join(":");
  };
  const remaining=(timer,now=Date.now())=>timer.end!=null ? Math.max(0,timer.end-now):timer.left;
  function ordered(wells,order){
    const key=([a,...b])=>order==="col" ? Number(b.join(""))*10+a.charCodeAt(0) : a.charCodeAt(0)*20+Number(b.join(""));
    return [...wells].sort((a,b)=>key(a[0])-key(b[0]));
  }
  function matchTube(pack,code){
    const m=/^LB1:LOT:([1-9]\d*):([1-9]\d*):(.+)$/.exec(code);
    if (!m || !Number.isSafeInteger(+m[1]) || !Number.isSafeInteger(+m[2])) throw Error("请扫描 LabBench 冻存管标签");
    if(!pack?.project || Number(m[1])!==pack.project.id) throw Error("该标签不属于当前随身包的项目");
    const lot=pack.lots.find(t=>t.id===Number(m[2]));
    if(!lot || encodeURIComponent(lot.code)!==m[3]) throw Error("当前清单中没有此批次，请核对标签或更新随身包");
    return lot.id;
  }
  function queryList(rows,query){
    // Each pasted spreadsheet cell may be a complete ID, including its own punctuation.
    const cells=query.trim().toLocaleLowerCase().split(/[\t\r\n]+/).map(s=>s.trim()).filter(Boolean);
    const identifiers=new Set();
    if(cells.some(s=>/[,，；;]/.test(s))){
      for(const row of rows)for(const value of [row.sample,row.code,row.name,row.lot]){
        if(value)identifiers.add(String(value).toLocaleLowerCase());
      }
    }
    const terms=[...new Set(cells.flatMap(s=>identifiers.has(s)?[s]:s.split(/[,，；;]+/).map(t=>t.trim()).filter(Boolean)))];
    const seen=new Set(), exact=terms.length>1 || cells.length>1 || identifiers.has(terms[0]);
    const wanted=new Set(terms);
    const result=rows.filter(row=>{
      const fields=(exact ? [row.sample,row.code,row.name,row.lot] :
        [row.sample,row.code,row.name,row.lot,row.box,row.material,row.location,row.storage,row.pos]).filter(Boolean).map(x=>String(x).toLocaleLowerCase());
      if(!terms.length) return true;
      if(!exact) return fields.some(s=>s.includes(terms[0]));
      let ok=false;
      for(const field of fields) if(wanted.has(field)) {ok=true;seen.add(field);}
      return ok;
    });
    return {rows:result,missing:exact ? terms.filter(t=>!seen.has(t)):[]};
  }
  function progressList(pack){
    return !pack ? [] : [
      ...pack.plates.map((plate,i)=>({key:"p"+i,title:plate.title||"孔板 #"+plate.id,plate})),
      ...pack.sops.map((sop,i)=>({key:"s"+i,title:sop.title,sop}))
    ];
  }
  function replacePack(s,pack){
    s.pack=pack;
    s.track={}; s.checked=[]; s.taken=[];
    s.current=progressList(pack)[0]?.key||"";
    s.page=pack && !s.current && !pack.tasks.length ? "find":"home";
  }
  if(typeof module!=="undefined" && module.exports){
    module.exports={day,time,padTime,remaining,ordered,matchTube,queryList,replacePack,progressList}; return;
  }
  const T=root.LabTransfer,V=root.LabVault,R=root.LabRecordTools;
  const $=id=>document.getElementById(id);
  const ico=(name,n=20)=>root.LabIcons.icon(name,n);
  const dt=stamp=>{const d=new Date(stamp);return day(d)+" "+time(d);};
  const pages={home:["grid","现场"],find:["pin","查找"],timers:["clock","计时"],notes:["note","速记"],sync:["phone","收发"]};
  const init=()=>({schema:1,page:"home",pack:null,current:"",checked:[],taken:[],track:{},notes:[],draft:null,
    timers:[],theme:"auto",sound:false,preset:300000});
  const action=(id,body,cls="",extra="")=>`<button type="button" class="${cls}" data-do="${id}" ${extra}>${body}</button>`;
  const iconAction=(id,i,title,toggled)=>action(id,ico(i,22),"mini",`title="${title}" aria-label="${title}" ${toggled==null?"":`aria-pressed="${toggled}"`}`);
  const go=(page,body,cls="")=>`<button class="${cls}" data-jump="${page}">${body}</button>`;
  const heading=(text,meta="")=>`<div class="title-row"><h1>${text}</h1>${meta}</div>`;
  const noteBtn=(text="写速记")=>action("note",ico("note",17)+text,"soft");
  const receiveBtn=()=>action("receive",ico("scan")+"接收随身包","primary");
  const noPack=()=>`<p class="hint">在电脑的「手机助手」选好孔板、安排、冻存盒或 SOP，再用这部手机扫码或打开加密文件。</p>${receiveBtn()}`;
  let state, selected=new Set(), query="", category="lots", limit=40, spot=0;
  let wake=null,wantsWake=false,storage=false,ready=false,updateReady=false,saveId=0;
  let notifyTimer,writeTimer,photoJob=null,photoError="",hiddenAt=0,installPrompt,audio,active=false;
  let pageEl=$("page");
  const mode=matchMedia("(prefers-color-scheme: dark)");
  function theme(){
    const dark=state.theme==="dark" || state.theme==="auto" && mode.matches;
    document.documentElement.dataset.theme=dark?"dark":"light";
    document.querySelector('meta[name="theme-color"]').content=dark?"#121316":"#f4f4f5";
  }
  mode.addEventListener?.("change",()=>{if(state)theme();});
  function toast(message,danger=false){
    clearTimeout(notifyTimer);
    const el=$("notice");el.textContent=message;el.hidden=false;el.classList.toggle("error",danger);
    notifyTimer=setTimeout(()=>el.hidden=true,danger?5400:2600);
  }
  function warn(message){
    $("storage-warning").textContent=message;
    $("storage-warning").hidden=!message;
  }
  async function save(pass) {
    clearTimeout(writeTimer);writeTimer=null;
    if (!storage) return false;
    const seq=++saveId;
    try {await V.save(state,pass); if(seq===saveId) warn("");return true;}
    catch (e){warn("最新改动还未保存。"+e.message);return false;}
  }
  function schedule(){clearTimeout(writeTimer);writeTimer=setTimeout(()=>void save(),320);}
  function showActions(){
    $("actions").innerHTML=iconAction("math","calculator","实验计算器")+
      iconAction("wake","activity",wantsWake?"关闭常亮":"保持屏幕常亮",!!wake)+
      (V.protected?iconAction("lock","pin","锁定工作区"):iconAction("options","sliders","本机设置"));
  }
  function showRail(){
    $("rail").hidden=false;
    $("rail").innerHTML=Object.entries(pages).map(([k,[i,name]])=>`<button data-jump="${k}" ${state.page===k?'aria-current="page"':""}>
      ${ico(i,22)}<span>${name}</span>${k==="timers"&&state.timers.length ? '<i aria-label="有计时记录"></i>':""}</button>`).join("");
  }
  function draw(top=false){
    if(!active)return;
    showActions();showRail();
    pageEl.innerHTML=({home,find,timers,notes,sync})[state.page]();
    if(state.page==="find" && state.pack) renderList();
    if(state.page==="sync") offlineStatus();
    tick();
    if(top){window.scrollTo({top:0,behavior:"instant"});pageEl.focus({preventScroll:true});}
  }
  function jump(page,record=true){
    if(!(page in pages))return;
    if(state.page!==page && record && location.protocol!=="file:")history.pushState({page},"");
    state.page=page;draw(true);void save();
  }
  root.addEventListener("popstate",e=>{if(active)jump(e.state?.page||"home",false);});
  function intro() {
    return `<div class="intro"><div class="title-row"><h2>把电脑里的清单带到现场</h2>${ico("phone",24)}</div>${noPack()}</div>`;
  }
  function tasks(p){
    if(!p.tasks.length)return "";
    return `<section class="agenda"><div class="title-row"><h2>随身安排</h2><span>${state.checked.length} / ${p.tasks.length}</span></div>
      ${p.tasks.map((t,i)=>`<label class="task">
      <input type="checkbox" data-task="${i}" ${state.checked.includes(i)?"checked":""}>
      <span><b>${esc(t.title)}</b><small>${esc(label(t.date===day()?"今天":t.date,[t.start,t.end].filter(Boolean).join("–"),t.machine,t.status))}</small></span>
      </label>`).join("")}
      <div class="split"><small>勾选仅保存在本机</small>${action("task-note","抄入速记","text",state.checked.length?"":"disabled")}</div></section>`;
  }
  function home(){
    const p=state.pack,d=new Date();
    const now=`<span>${d.getMonth()+1} 月 ${d.getDate()} 日　周${"日一二三四五六"[d.getDay()]}</span>`;
    if (!p) return heading("现场",now)+`<section class="stopwatch">
      <div class="split"><h2>快速计时</h2>${go("timers","自定义 "+ico("chevron-right",16),"text")}</div>
      <div id="quick-clock">${padTime(state.preset)}</div>
      ${presets(false)}
      ${action("quick-start",ico("clock")+"开始计时","go")}
      </section>
      <div class="quick-pair">${action("note",ico("note")+"写速记","soft")}${action("photo",ico("scan")+"拍照记录","soft")}</div>${intro()}`;
    const items=progressList(p);
    return `<div class="title-row"><h1>${esc(p.project?.title||"现场")}</h1>${go("sync",dt(p.created).slice(5)+" 快照","text stamp")}</div>
      ${items.length ? `<label class="chooser"><span class="sr">选择孔板或方案</span><select id="current">
        ${items.map(j=>`<option value="${j.key}" ${j.key===state.current?"selected":""}>${j.plate?/孔板|板位|Plate/i.test(j.title)?"":"孔板 · ":"SOP · "}${esc(j.title)}${j.plate?" · #"+esc(j.plate.id):" · v"+esc(j.sop.version)}</option>`).join("")}
        </select></label>${follow()}` : ""}
      ${tasks(p)}
      ${p.lots.length || p.reagents.length ? go("find",`${ico("box")}<span>${label(!!p.lots.length&&p.lots.length+" 管",!!p.reagents.length&&p.reagents.length+" 种试剂")}</span>${ico("chevron-right")}`,"open-list"):""}
      ${!items.length ? `<div class="quick-pair">${noteBtn()}${go("timers",ico("clock")+"计时","soft")}</div>`:""}`;
  }


  function matrix(rows,cols,entries,lit,other,kind){
    const keys=new Set(entries);
    let html=`<div class="matrix ${kind}" style="--columns:${cols}" aria-hidden="true"><i></i>`;
    for(let i=1;i<=cols;i++)html+=`<i>${i}</i>`;
    for(let r=0;r<rows;r++){
      const ch=String.fromCharCode(65+r);
      html+=`<i>${ch}</i>`;
      for(let c=1;c<=cols;c++){
        const pos=ch+c;
        html+=`<b class="${pos===lit?"lit":other.has(pos)?"marked":keys.has(pos)?"filled":""}">${other.has(pos)?"✓":""}</b>`;
      }
    }
    return html+"</div>";
  }
  function current(){
    const item=progressList(state.pack).find(j=>j.key===state.current);
    if(!item) return null;
    const p=item.plate;
    const track=state.track[item.key] ||= {order:p?.orientation==="strip8"?"col":"row",done:[],focus:null};
    const list=p ? ordered(p.wells,track.order) : item.sop.steps.map((step,i)=>[String(i+1),step]);
    const done=new Set(track.done), rest=list.filter(w=>!done.has(w[0]));
    const selected=rest.find(w=>w[0]===track.focus) || rest[0];
    const next=rest.find(w=>w!==selected);
    return {...item,track,list,done,rest,selected,next};
  }
  function follow(){
    const f=current();
    if(!f)return "";
    const {plate:p,sop,track,done,list,selected:w,next,rest}=f;
    const unit=p?"孔":"步";
    const count=`<span class="count">${done.size} / ${list.length} ${unit}已核对${p?"<small>正面 · A1 在左上</small>":""}</span>`;
    const order=`<div class="seg" role="group" aria-label="跟读顺序">${["row","col"].map((value,i)=>
      action("order",i?"按列":"按行","",`aria-pressed="${track.order===value}" data-order="${value}"`)).join("")}</div>`;
    const map=p?matrix(8,12,list.map(a=>a[0]),w?.[0],done,"plate"):"";
    const stamp=p ? label(p.day,p.workflow) : label("v"+sop.version,sop.status);
    const stepMs=!p&&w&&R.durationMs(w[1]);
    const main=!list.length ? `<p class="step">${esc(sop.protocol||"此版本没有分步说明")}</p>` :
      !w ? `<div class="finished">${ico("check",34)}<b>已核对全部 ${list.length} ${unit}</b></div>` :
      p?`<div class="now-well"><strong>${w[0]}</strong><div><b>${esc(w[1]||w[4]||"无标签")}</b><span>${esc(label(w[2],w[3],w[4] && w[1]?w[4]:"",w[5]?"复孔 "+w[5]:""))}</span></div></div>` :
      `<p class="step"><b>第 ${w[0]} 步</b>${esc(w[1])}</p>${stepMs?action("step-timer",ico("clock")+R.formatDuration(stepMs)+" 计时","time-link"):""}`;
    const following=next?`<div class="following"><span>下一${unit}</span><b>${next[0]}</b><em>${esc(label(next[1],next[2]))}</em></div>`:"";
    const choose=w ? `<label class="position">跳至<select id="position" aria-label="跳至未核对的${unit}">
        ${rest.map(v=>`<option value="${v[0]}" ${v===w?"selected":""}>${v[0]}${v===w?"":"　"+esc(String(v[1]||"").slice(0,42))}</option>`).join("")}
      </select></label>`:"";
    return `<section class="guide">
      <div class="guide-head">${count}${p?order:`<span>${esc(stamp)}</span>`}</div>
      ${main}${map}${following}
      ${list.length ? `<div class="advance">${action("undo",ico("rotate",18)+"撤销","",done.size?"":"disabled")}
        ${w?action("next",ico("check")+`核对 ${p?w[0]:"第 "+w[0]+" 步"}`,"go",`data-expect="${w[0]}"`):
          action("summary",ico("note")+"记录进度","go")}</div>`:""}
      </section><div class="guide-tools">${choose}${noteBtn("速记")}${action("restart","重置","text",done.size?"":"disabled")}</div>
      ${p?`<small>${esc(label(stamp,p.orientation==="strip8"?"八联排":""))}</small>`:sop.protocol&&list.length?`<details><summary>查看方案内容</summary><p class="pre">${esc(sop.protocol)}</p></details>`:""}`;
  }
  function find(){
    const p=state.pack;
    if(!p || !(p.lots.length || p.reagents.length))return heading("查找")+`<h2>还没有位置清单</h2>${noPack()}`;
    if(!p[category].length) category=category==="lots"?"reagents":"lots";
    return heading("查找",p.lots.length?action("scan",ico("scan")+"扫标签","soft"):"")+`
      <div class="seg wide" role="group" aria-label="清单类型">${[["lots","冻存管"],["reagents","试剂"]].map(([k,title])=>action("category",title+" "+p[k].length,"",
        `data-kind="${k}" aria-pressed="${category===k}" ${p[k].length?"":"disabled"}`)).join("")}</div>
      <label class="search">${ico("search")}<textarea id="query" rows="1" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="搜索编号或位置" placeholder="输入位置，或粘贴一列编号">${esc(query)}</textarea>${iconAction("erase","x","清空搜索")}</label>
      <p class="hint">${dt(p.created)} 快照 · 多个编号按完整值查找</p>
      <div id="results"></div>`;
  }
  function renderList(){
    if(!$("results"))return;
    const p=state.pack,lots=category==="lots";
    const result=queryList(p[category],query);
    const rows=spot ? result.rows.filter(row=>row.id===spot) : result.rows;
    const activeLot=spot && rows[0];
    const coord=activeLot?.pos || "";
    const selected=new Set(state.taken);
    const near=activeLot?.box_id ? p.lots.filter(t=>t.box_id===activeLot.box_id && t.pos) : [];
    const map=near.length ? `<section class="locations"><div class="split"><b>${esc(activeLot.box)}</b><strong>${esc(coord)}</strong></div>
       ${matrix(activeLot.rows,activeLot.cols,near.map(t=>t.pos),coord,new Set(near.filter(t=>t.pos!==coord&&selected.has(t.id)).map(t=>t.pos)),"box-map")}
       <small>高亮为当前管位，空心格仅表示未列入此包。</small></section>`:"";
    $("results").innerHTML=`<div class="split">${spot?action("back-list","返回清单","text"):`<b>${rows.length} 条${lots?" · 已核对 "+selected.size:""}</b>`}
      ${lots&&selected.size?action("picked",ico("note",17)+"抄入速记","text"):""}</div>
      ${result.missing.length?`<p class="danger">未找到 ${result.missing.length} 项 · ${esc(result.missing.join("、"))}</p>`:""}
      ${map}<div class="result-list">${rows.slice(0,limit).map(row=>{
        const location=label(row.location || "未登记位置",lots?row.box:row.storage);
        const extra=lots?label(row.material,row.status):
          label(row.status,row.stock_qty!=null ? String(row.stock_qty)+(row.stock_unit||""):"",row.expiry_date?"到期 "+row.expiry_date:"");
        const title=lots?label(row.code,row.sample):label(row.name,row.lot);
        return `<div class="result">
          ${lots?`<label class="tick"><input type="checkbox" aria-label="已核对 ${esc(row.code)}" data-lot="${row.id}" ${selected.has(row.id)?"checked":""}></label>`:""}
          <div><b>${esc(title)}</b><span>${esc(location)}</span><small>${esc(extra)}</small></div>
          ${lots && !spot ? action("spot",esc(row.pos||"查看"),"soft mono",`data-id="${row.id}"`):
            action("item-note",ico("note"),"mini",`data-id="${row.id}" aria-label="为此条目写速记"`)}
        </div>`;
      }).join("")}</div>
      ${!rows.length?'<p class="hint">当前清单没有匹配内容，请核对编号或重新带入。</p>':""}
      ${rows.length>limit?action("more","再显示 "+Math.min(rows.length-limit,40)+" 条","soft"):""}
      ${lots?`<div class="split"><small>核对不会扣减库存</small>${selected.size?action("untake","清除勾选","text"):""}</div>`:""}`;
  }


  function presets(instant){
    return `<div class="presets">${[1,3,5,10,15,30].map(n=>action(instant?"timer-add":"preset",n+'<small>分</small>',"",
      `data-ms="${n*60000}" ${instant?"":`aria-pressed="${state.preset===n*60000}"`}`)).join("")}</div>`;
  }
  function timers(){
    return heading("计时",action("sound",state.sound?"提示音已开":"开启提示音","soft",`aria-pressed="${state.sound}"`))+
      `<section class="timer-list">${state.timers.map(t=>{
        const left=remaining(t);
        return `<article class="timer" data-timer="${t.id}"><div class="split"><b>${esc(t.name)}</b>
          ${iconAction("timer-delete","x","移除计时")}</div>
          <div class="split"><strong>${padTime(left)}</strong>
          ${action("timer-toggle",left?t.end?"暂停":"继续":"再计一次","timer-toggle soft")}</div>
          <progress value="${t.ms-left}" max="${t.ms}"></progress>
          <small>${R.formatDuration(t.ms)} · <span>${left?t.end?time(new Date(t.end))+" 到时":"已暂停":"时间到"}</span></small></article>`;
      }).join("")}</section>
      <section class="add-timer"><h2>添加计时</h2>
        <input id="timer-name" aria-label="计时名称" placeholder="名称（可选）" maxlength="80" autocomplete="off">
        ${presets(true)}
        <div class="timer-entry">
          <label><input aria-label="小时" inputmode="numeric" id="hours" value="0" maxlength="2">时</label>
          <label><input aria-label="分钟" inputmode="numeric" id="minutes" value="5" maxlength="2">分</label>
          <label><input aria-label="秒" inputmode="numeric" id="seconds" value="0" maxlength="2">秒</label>
        </div>
        ${action("timer-add",ico("plus")+"开始计时","primary full")}
      </section>
      <p class="hint">计时会按本机时钟恢复。锁屏、离开应用或系统静音时可能没有提醒。可点顶部波形图标保持屏幕常亮。</p>`;
  }
  function enableAudio(){
    if(!state.sound)return;
    try {
      audio ||= new (root.AudioContext||root.webkitAudioContext)();
      audio.resume().catch(()=>{});
    }catch{ toast("此设备无法启用提示音，请留意屏幕",true); }
  }
  function ring(){
    if(!state.sound)return;
    if(navigator.vibrate)navigator.vibrate([160,80,160]);
    if(audio?.state!=="running")return;
    for (const delay of [0,.30,.60]){
      const osc=audio.createOscillator(),gain=audio.createGain(),start=audio.currentTime+delay;
      osc.frequency.value=delay===.30?991:740;
      gain.gain.setValueAtTime(0,start);
      gain.gain.linearRampToValueAtTime(.17,start+.018);
      gain.gain.exponentialRampToValueAtTime(.001,start+.24);
      osc.connect(gain).connect(audio.destination);osc.start(start);osc.stop(start+.25);
    }
  }
  function addTimer(ms,name,stay=false){
    if(!Number.isInteger(ms) || ms<1000 || ms>86400000) throw Error("请设置 1 秒至 24 小时的时长");
    if(state.timers.length>=24)throw Error("最多保留 24 项计时，先移除已结束的计时");
    enableAudio();
    state.timers.unshift({name:(name||"计时 "+time()).slice(0,100),ms,end:Date.now()+ms,left:ms,id:T.hex(8)});
    if(stay){showRail();tick();void save();toast("已开始 "+R.formatDuration(ms)+" 计时");}
    else jump("timers");
  }
  function tick(){
    if (!active)return;
    const now=Date.now(), completed=state.timers.filter(t=>!remaining(t,now));
    let update=false;
    for(const timer of completed)if(!timer.rang && !document.hidden){ timer.rang=true;update=true; }
    if(update){ring();void save();}
    for(const timer of state.timers) {
      const el=document.querySelector(`[data-timer="${timer.id}"]`);
      if(!el)continue;
      const ms=remaining(timer,now),display=padTime(ms);
      if(el.querySelector("strong").textContent!==display)el.querySelector("strong").textContent=display;
      el.querySelector("progress").value=timer.ms-ms;
      el.classList.toggle("finished",!ms);
      if(!ms){
        el.querySelector(".timer-toggle").textContent="再计一次";
        el.querySelector("small span").textContent="时间到";
      }
    }
    const alarm=$("alarm");
    const running=state.timers.filter(t=>t.end && remaining(t,now)).sort((a,b)=>a.end-b.end);
    const t=completed[0]||running[0];
    alarm.hidden=!t || state.page==="timers";
    if (!alarm.hidden){
      alarm.classList.toggle("due",!!completed.length);
      const message=completed.length?`${completed.length} 项时间到 · ${t.name}`:t.name+"　"+padTime(remaining(t,now));
      if(alarm.textContent!==message)alarm.textContent=message;
    }
  }
  function draftFor(text="",context=""){
    return {text,context:context.slice(0,400),date:day(),time:time(),ref:state.pack?.project?.ref||"",
      project:state.pack?.project?.title||"",photo:""};
  }
  function beginNote(text="",context=""){
    if(text.length>12000)throw Error("所选内容超过 12,000 字，请分批记录");
    if(state.draft && (state.draft.text.trim()||state.draft.photo||state.draft.edit||photoJob)){
      if (text || context){
        if (state.draft.ref!==(state.pack?.project?.ref||"") || state.draft.edit) {
          jump("notes");toast("请先处理当前草稿，再记录新内容",true);return false;
        }
        const extra=[context,text].filter(Boolean).join("\n");
        if (state.draft.text.length+extra.length>=12000)throw Error("草稿偏长，请先保存再分条记录");
        state.draft.text=[state.draft.text,extra].filter(Boolean).join("\n");
      }
    } else state.draft=draftFor(text,context);
    jump("notes");$("body-text").focus();return true;
  }
  function notes(){
    const d=state.draft||draftFor();
    const entries=state.notes;
    return heading("速记",entries.length ? action("to-journal",`本机 ${entries.length} 条 · 回传 ${ico("chevron-right",16)}`,"text"):
      "<span>本机记录</span>")+`
      <section class="editor"><small>${esc(label(d.project||"未关联项目",d.context,d.edit?"正在修改":""))}</small>
        <textarea id="body-text" aria-label="速记内容" placeholder="记下现场变化、异常或交接事项…" rows="4" maxlength="12000">${esc(d.text)}</textarea>
        ${d.photo?`<div class="photo"><img alt="压缩照片预览" src="data:image/jpeg;base64,${esc(d.photo)}">${action("unphoto","移除","text")}</div>`:""}
        <details><summary>${esc(d.date)}　${esc(d.time)}　修改时间</summary>
          <div class="date-entry"><input id="note-day" aria-label="记录日期" type="date" value="${esc(d.date)}">
          <input id="note-time" aria-label="记录时间" type="time" value="${esc(d.time)}"></div>
        </details>
        <div class="split">
          <input type="file" accept="image/*" capture="environment" id="camera" hidden>
          <input type="file" accept="image/*" id="gallery" hidden>
          ${action("camera",ico("scan",18)+"拍照","text")}${action("gallery","相册","text")}
          ${action("reset-note","取消","text")}
          ${action("save-note",photoJob?"处理中":d.edit?"保存修改":"保存","primary",photoJob?"disabled":"")}
        </div>
        <small>照片将压缩并移除元数据，请另存原件。速记保存在此浏览器，记得及时回传。</small>
      </section>
      ${entries.length?`<div class="split note-tools">
        <label><input type="checkbox" id="all-notes" ${selected.size===entries.length?"checked":""}> 全选</label>
        ${action("return",ico("upload",18)+`回传电脑 · ${selected.size}`,"primary",selected.size?"":"disabled")}
      </div>
      <div id="journal">${entries.map(e=>`<article data-event="${e.id}">
        <label><input type="checkbox" data-choose="${e.id}" ${selected.has(e.id)?"checked":""}>
        <span><small>${esc(label(e.date,e.time,e.project))}</small>${e.context?`<b>${esc(e.context)}</b>`:""}
        <span class="pre">${esc(e.text)}</span>
        ${e.photo?`<img loading="lazy" alt="记录照片" src="data:image/jpeg;base64,${e.photo}">`:""}</span></label>
        <div class="note-options"><small>${e.issued?"已生成回传包，待电脑核对":"未打包"}</small>
          ${action("edit-note",e.issued?"复制新建":"修改","text")}${action("delete-note","删除","text danger")}</div></article>`).join("")}</div>
          ${selected.size?action("delete-selected","删除已选 "+selected.size+" 条","text danger"):""}`:""}`;
  }
  function storeNote(){
    if(photoJob)return;
    const d=state.draft||draftFor();
    d.text=$("body-text").value.trim();
    if(d.text.length>12000)throw Error("每条速记最多 12,000 字，请分批记录");
    if(!d.text && !d.photo)throw Error("请先输入文字或选择照片");
    if(!/^\d{4}-\d{2}-\d{2}$/.test(d.date)||!/^\d{2}:\d{2}$/.test(d.time))throw Error("请检查记录日期和时间");
    if(state.notes.length>=500 && !d.edit)throw Error("本机已有 500 条速记，请回传并整理后再添加");
    const {edit,...fields}=d;
    const newNote={...fields,id:edit||T.hex(16)};
    if(edit) {
      const i=state.notes.findIndex(n=>n.id===edit);
      if(i<0 || state.notes[i].issued)throw Error("原速记已删除或已打包，请取消后重新记录");
      state.notes[i]=newNote;
    } else state.notes.unshift(newNote);
    selected.add(newNote.id);state.draft=null;draw();
    void save().then(ok=>toast(ok?"已保存在本机":"仅保留在当前页面，请尽快回传",!ok));
  }
  async function compressPhoto(file){
    if(!file)return;
    if (file.size>32*1024*1024)throw Error("照片超过 32 MB，请选择较小的照片");
    if (!/^image\/(png|jpeg|jpg|webp|heic|heif|avif)$/i.test(file.type))throw Error("请选择手机照片或 PNG、JPEG、WebP 图片");
    const img=new Image(),url=URL.createObjectURL(file);
    try {
      img.src=url;
      try {await img.decode();}catch{throw Error("无法读取照片，请将照片存为 JPEG 后重试");}
      if(img.naturalWidth*img.naturalHeight>64000000)throw Error("照片像素过高，请先缩小图片");
      const canvas=document.createElement("canvas");
      for(const size of [1600,1280,1024,800]){
        const ratio=Math.min(1,size/Math.max(img.naturalWidth,img.naturalHeight));
        canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));
        canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
        const ctx=canvas.getContext("2d",{alpha:false});
        ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const raw=canvas.toDataURL("image/jpeg",.82).split(",")[1];
        if(raw?.startsWith("/9j/") && raw.length<=1500000) return raw;
      }
      throw Error("照片压缩后仍过大，请换一张");
    }finally{URL.revokeObjectURL(url);}
  }
  function showPhotoError(){
    if(!photoError || !active || document.hidden)return;
    toast(photoError,true);photoError="";
  }
  async function finishPhoto(job,file){
    let photo,error;
    try {photo=await compressPhoto(file);}
    catch(e){error=e.message||"照片未能保存，请重新选择";}
    // A cancelled or replaced draft no longer owns this asynchronous result.
    if(photoJob!==job || state?.draft!==job.draft)return;
    photoJob=null;
    if(photo)job.draft.photo=photo;
    else photoError=error;
    if(active && state.page==="notes")draw();
    showPhotoError();
    await save();
  }


  function packInfo(p) {
    return [["tasks","项安排"],["plates","块孔板"],["sops","份 SOP"],["lots","管材料"],["reagents","项试剂"]]
      .filter(([k])=>p[k].length).map(([k,n])=>p[k].length+" "+n).join(" · ");
  }
  function sync(){
    const p=state.pack;
    return heading("收发",`<span id="offline"></span>`)+`
      <section class="relay"><h2>电脑 → 手机</h2>
        ${p?`<div class="snapshot"><strong>${esc(p.project?.title||"全局清单")}</strong>
        <p>${esc(packInfo(p))}</p><small>${dt(p.created)} 生成 · 仅供核对</small></div>
        <div class="split">${receiveBtn()}${action("forget","删除此包","text danger")}</div>`:noPack()}
        <small>手机仅保存一份快照。更换时会重置逐孔、步骤与清单勾选，保留速记和计时。</small>
      </section>
      <section class="relay">${go("notes",`手机 → 电脑 ${ico("chevron-right")}`,"open-list")}
      <p>本机 ${state.notes.length} 条速记${state.draft?"，另有一份草稿":""}。勾选后生成回传包，在电脑的「手机助手 → 接收速记」核对并保存。</p>
      <small>无后台同步，不会自动扣减库存或更改电脑上的记录。</small></section>
      <details id="settings"><summary>本机设置与隐私</summary>
        <label class="split">外观<select id="theme">${Object.entries({auto:"跟随系统",light:"浅色",dark:"深色"}).map(([v,n])=>`<option value="${v}" ${v===state.theme?"selected":""}>${n}</option>`).join("")}</select></label>
        <p>${V.protected?"每次重开需要本机口令，忘记后无法找回。离开页面超过 5 分钟会自动锁定。":
          "默认使用保存在此浏览器的设备密钥加密，打开此页即可查看。共用设备请设置独立的本机口令。"}</p>
        ${storage?`<div class="split">${action("protect",V.protected?"修改口令":"设置本机口令","soft")}
          ${V.protected?action("lock","立即锁定","text"):""}</div>`:""}
        <p>清除站点数据、卸载或系统回收空间都可能丢失记录。请及时回传，避免把身份信息带入随身包或照片。</p>
        ${navigator.storage?.persist ? action("persist","申请保留本机数据","text"):""}
        ${action("clear","清空本机工作区","text danger")}
      </details>
      <details><summary>安装与使用</summary>
        ${installPrompt?action("install","添加到主屏幕","primary"):""}
        <p>在 Safari 的分享菜单中选择「添加到主屏幕」，或从 Chrome 菜单安装。安装后先打开一次，看到「离线就绪」再断网。请在同一浏览器或同一已安装应用中操作。</p>
        <p>接收小包时，用应用内相机扫描轮播资料码。收齐后单独输入口令或扫口令码。大包请使用加密文件，口令分开传递。</p>
        <p id="upgrade"></p>
      </details>
      <small class="version">LabBench　2.3.0</small>`;
  }
  function offlineStatus(){
    if ($("offline"))$("offline").textContent=ready?"离线就绪":navigator.onLine?"离线资源未就绪":"离线中";
    if ($("upgrade"))$("upgrade").textContent=updateReady?"有新版本，请关闭所有 LabBench 手机页后重开。":"";
  }
  async function setupWorker(){
    if (!navigator.serviceWorker || !/^https?:$/.test(location.protocol))return;
    try{
      const reg=await navigator.serviceWorker.register("./sw.js",{scope:"./",updateViaCache:"none"});
      const check=()=>{
        if(reg.waiting && reg.active)updateReady=true;
        offlineStatus();
      };
      reg.addEventListener("updatefound",()=>reg.installing?.addEventListener("statechange",check));
      await navigator.serviceWorker.ready;ready=true;check();
    }catch{offlineStatus();}
  }
  async function receive(pack){
    const message=`${pack.project?.title||"全局清单"}\n${packInfo(pack)}\n${dt(pack.created)} 生成\n\n`;
    if(!confirm(message+(state.pack?"替换本机快照并重置其逐孔与清单进度？速记和计时会保留。":"在此设备保存这份快照？")))return false;
    const previous={...state};
    replacePack(state,pack);
    if(storage && !await save()){
      state=previous;
      throw Error("未能保存，保留原随身包。请先检查空间或关闭其他页面。");
    }
    spot=0;query="";category="lots";limit=40;draw(true);
    toast(storage?"随身包已保存":"此浏览器未保存数据，关闭页面后需再次接收",!storage);
    return true;
  }
  async function sendNotes(){
    if(!selected.size)return;
    if(state.draft?.edit && selected.has(state.draft.edit))throw Error("请先保存或取消正在修改的速记");
    const entries=state.notes.filter(e=>selected.has(e.id));
    const events=entries.map(({id,date,time,text,context,photo,ref})=>({id,date,time,text,context,photo,ref}));
    if(events.length>200 || new TextEncoder().encode(JSON.stringify(events)).length>8900000)throw Error("请分批勾选，每次最多 200 条、约 9 MB");
    if(new Set(events.map(e=>e.ref)).size>1)throw Error("这些记录来自不同项目，请按项目分批勾选");
    if(!events.length)return;
    const result=await T.send({schema:1,kind:"notes",events});
    if(!result)return;
    for(const note of entries)note.issued=true;
    void save();draw();
  }
  function removeNotes(ids){
    if(ids.includes(state.draft?.edit))throw Error("请先处理正在修改的速记");
    if(!confirm(`永久删除本机 ${ids.length} 条速记及照片？请先确认电脑已收到所需内容。`))return;
    state.notes=state.notes.filter(e=>!ids.includes(e.id));
    ids.forEach(id=>selected.delete(id));draw();void save();
  }
  async function requestWake(){
    if (!wantsWake || document.hidden || wake)return;
    try{
      wake=await navigator.wakeLock.request("screen");
      wake.addEventListener("release",()=>{wake=null;if(active)showActions();},{once:true});
      if(!wantsWake)await wake.release();
      showActions();
    }catch{wantsWake=false;toast("无法保持常亮，请检查省电设置或浏览器支持",true);showActions();}
  }
  function passwordDialog(){
    const box=document.createElement("dialog");
    box.className="pass-box";
    box.innerHTML=`<h2>本机口令</h2><p>至少 10 个字符。与传输口令分开，忘记后无法恢复本机数据。</p>
      <input id="first-pass" type="password" autocomplete="new-password" placeholder="新口令" aria-label="新口令" maxlength="128">
      <input id="second-pass" type="password" autocomplete="new-password" placeholder="再次输入" aria-label="重复新口令" maxlength="128">
      <p role="alert"></p><div><button type="button">取消</button><button class="primary" type="button">设置并锁定</button></div>`;
    document.body.append(box);box.showModal();
    box.onclose=()=>box.remove();
    const [cancel,ok]=box.querySelectorAll("button");
    cancel.onclick=()=>box.close();
    ok.onclick=async()=>{
      const pass=$("first-pass").value,msg=box.querySelector('[role="alert"]');
      if(pass.trim().length<10 || pass!==$("second-pass").value){msg.textContent="请确认口令一致，且至少有 10 个字符";return;}
      ok.disabled=true;cancel.disabled=true;box.oncancel=e=>e.preventDefault();
    if(await save(pass)){box.close();await lockNow();}
      else {msg.textContent="无法保存新口令，原设置仍有效";ok.disabled=cancel.disabled=false;box.oncancel=null;}
    };
  }
  async function clearAll(){
    if(!confirm("清空这里的随身包、草稿、速记、照片、计时和设置？请先回传。电脑上的记录会保留。"))return;
    clearTimeout(writeTimer);
    active=false;photoJob=null;photoError="";
    try { if(storage)await V.clear();location.reload(); }
    catch(e){active=!!state;if(active)draw();toast(e.message,true);}
  }
  async function lockNow(){
    if(!active||!V.protected)return;
    active=false;
    document.body.style.visibility="hidden";
    for (const dialog of document.querySelectorAll("dialog[open]"))dialog.close();
    if(photoJob)await photoJob.done;
    if(writeTimer)await save();
    await V.suspend(state);
    state=null;query="";spot=0;selected.clear();wantsWake=false;
    await wake?.release().catch(()=>{});
    $("notice").hidden=$("alarm").hidden=true;
    unlockScreen();
    document.body.style.visibility="";
  }
  function unlockScreen(message=""){
    $("actions").replaceChildren();$("rail").hidden=true;
    pageEl.innerHTML=`<div class="gate"><h1>工作区已锁定</h1>
      <input id="passphrase" type="password" placeholder="本机口令" aria-label="本机口令" autocomplete="current-password" maxlength="128">
      <p role="alert" class="danger">${esc(message)}</p>
      ${action("unlock","解锁","primary full")}${action("clear","清空本机工作区","text danger")}</div>`;
    $("passphrase").onkeydown=e=>{if(e.key==="Enter"&&!e.isComposing)pageEl.querySelector('[data-do="unlock"]').click();};
  }
  async function start(pass){
    try {
      const opened=await V.load(pass);
      storage=true;
      if(V.locked){unlockScreen();return;}
      state=opened||init();
    }catch(e){
      if(V.locked){storage=true;unlockScreen(e.message);return;}
      state=init();storage=false;warn("临时模式。当前浏览器无法保存数据，离开前请回传速记。");
    }
    if(state.pack)T.validate(state.pack,"pack");
    active=true;theme();draw();showPhotoError();
    if(location.protocol!=="file:") history.replaceState({page:state.page},"");
    if(state.sound)document.addEventListener("pointerdown",enableAudio,{once:true});
  }


  let lastAdvance=0;
  async function perform(button){
    const what=button.dataset.do;
    if(what==="clear"){await clearAll();return;}
    if(what==="unlock"){
      button.disabled=true;
      await start($("passphrase").value);return;
    }
    if(!active)return;
    if(button.dataset.jump){jump(button.dataset.jump);return;}
    const f=current(), p=state.pack;
    const entry=state.notes.find(n=>n.id===button.closest("[data-event]")?.dataset.event);
    const timer=state.timers.find(t=>t.id===button.closest("[data-timer]")?.dataset.timer);
    switch(what) {
      case "math":root.LabMath.open();return;
      case "options":jump("sync");$("settings").open=true;$("settings").scrollIntoView({block:"start"});return;
      case "receive":T.receive("pack",receive);return;
      case "forget":
        if(confirm("删除本机的随身包和核对进度？已写的速记和计时会保留。")){
          replacePack(state,null);query="";spot=0;jump("sync");
        }
        return;
      case "persist":
        toast(await navigator.storage.persist()?"浏览器已同意保留本机数据，仍建议及时回传":"浏览器尚未授予持久存储，请及时回传");
        return;
      case "lock": await lockNow();return;
      case "protect":passwordDialog();return;
      case "install":if(installPrompt){await installPrompt.prompt();installPrompt=null;button.hidden=true;}return;
      case "wake":
        wantsWake=!wantsWake;
        if(!wantsWake){await wake?.release();toast("已恢复系统休眠设置");}
        else {await requestWake();if(wake)toast("当前页面将尽量保持常亮");}
        showActions();return;
      case "next":
        if(!f?.selected || f.selected[0]!==button.dataset.expect || Date.now()-lastAdvance<400)return;
        lastAdvance=Date.now();f.track.done.push(f.selected[0]);f.track.focus=null;break;
      case "order": f.track.order=button.dataset.order; f.track.focus=null;break;
      case "undo": f.track.focus=f.track.done.pop()||null;lastAdvance=0;break;
      case "restart":
        if(!confirm("清除当前条目的核对进度？"))return;
        f.track.done=[];f.track.focus=null;break;
      case "summary":beginNote(`已核对 ${f.done.size}/${f.list.length} ${f.plate?"孔":"步"}`,f.title);return;
      case "task-note":beginNote(p.tasks.filter((t,i)=>state.checked.includes(i))
        .map(t=>label(t.date,t.start,t.title,t.machine)).join("\n"),"已核对安排");return;
      case "step-timer":addTimer(R.durationMs(f.selected[1]),label(f.title,"第 "+f.selected[0]+" 步"),true);return;
      case "category":category=button.dataset.kind;spot=0;query="";limit=40;draw();return;
      case "more":limit+=40;renderList();return;
      case "erase":spot=0;query="";limit=40;$("query").value="";renderList();$("query").focus();return;
      case "back-list":spot=0;renderList();return;
      case "spot":spot=Number(button.dataset.id);renderList();$("results").scrollIntoView({block:"start"});return;
      case "scan":
        T.scan(code=>{
          const id=matchTube(p,code);
          spot=id;query="";category="lots";draw(true);return true;
        },"扫码核对冻存管");return;
      case "untake":if(confirm("清空本机的找管勾选？"))state.taken=[];break;
      case "picked":{
        const lines=p.lots.filter(l=>state.taken.includes(l.id)).map(l=>label(l.code,l.sample,l.location,l.pos)).join("\n");
        if(lines.length>12000)throw Error("选中的清单过长，请减少勾选后分次记录");
        beginNote(lines,"已核对 "+state.taken.length+" 管");return;
      }
      case "item-note":{
        const item=p[category].find(t=>t.id===Number(button.dataset.id));
        beginNote("",label(item.code,item.sample,item.name,item.lot,item.location,item.pos));return;
      }
      case "preset":state.preset=Number(button.dataset.ms);break;
      case "quick-start":addTimer(state.preset);return;
      case "timer-add":{
        const parts=["hours","minutes","seconds"].map(id=>$(id).value.trim());
        if (!button.dataset.ms && (parts.some(x=>!/^\d{0,2}$/.test(x))||parts[1]>59 || parts[2]>59))
          throw Error("请用整数填写，分和秒均在 0–59 之间");
        addTimer(Number(button.dataset.ms)||(Number(parts[0])*3600+Number(parts[1])*60+Number(parts[2]))*1000,$("timer-name").value.trim());return;
      }
      case "timer-delete":
        if(timer.end && remaining(timer)>0 && !confirm("移除进行中的计时？"))return;
        state.timers=state.timers.filter(t=>t!==timer);break;
      case "timer-toggle":
        enableAudio();
        if(!remaining(timer)){timer.end=Date.now()+timer.ms;timer.rang=false;}
        else if(timer.end){timer.left=remaining(timer);timer.end=null;}
        else timer.end=Date.now()+timer.left;
        break;
      case "sound":
        state.sound=!state.sound;enableAudio();
        if(state.sound)ring();button.textContent=state.sound?"提示音已开":"开启提示音";
        button.setAttribute("aria-pressed",String(state.sound));void save();return;
      case "note":
        beginNote("",state.page==="home"&&f ? label(f.title,f.plate?"#"+f.plate.id:null,
          f.selected?(f.plate?f.selected[0]:"第 "+f.selected[0]+" 步"):"",f.selected?.[1]):"");return;
      case "to-journal":pageEl.querySelector(".note-tools")?.scrollIntoView({block:"start"});return;
      case "photo":if(beginNote()&&!photoJob)$("camera").click();return;
      case "gallery":case "camera":if(!photoJob)$(what).click();return;
      case "unphoto":photoJob=null;if(state.draft)state.draft.photo="";break;
      case "reset-note":
        if(state.draft && (state.draft.text||state.draft.photo||photoJob) && !confirm("放弃这份草稿？已保存的速记不会被删除。"))return;
        photoJob=null;state.draft=null;break;
      case "save-note":storeNote();return;
      case "edit-note":
        if(state.draft && (state.draft.text||state.draft.photo||state.draft.edit||photoJob) && !confirm("替换当前未保存的草稿？"))return;
        photoJob=null;
        state.draft={...entry,edit:entry.issued?null:entry.id};
        delete state.draft.id;delete state.draft.issued;
        if(entry.issued){state.draft.date=day();state.draft.time=time();}
        draw(true);void save();return;
      case "delete-note":removeNotes([entry.id]);return;
      case "delete-selected":removeNotes([...selected]);return;
      case "return":button.disabled=true;try{await sendNotes();}finally{button.disabled=false;}return;
      default:return;
    }
    draw();void save();
  }
  $("pocket").addEventListener("click",e=>{
    const button=e.target.closest("button[data-do],button[data-jump]");
    if(!button || button.disabled)return;
    void perform(button).catch(err=>toast(err.message,true));
  });
  pageEl.addEventListener("input",e=>{
    if(!active)return;
    const t=e.target;
    if (t.id==="query"){query=t.value;limit=40;spot=0;renderList();return;}
    if (["body-text","note-day","note-time"].includes(t.id)){
      const d=state.draft ||= draftFor();
      d.text=$("body-text").value;d.date=$("note-day").value;d.time=$("note-time").value;
      schedule();
    }
  });
  pageEl.addEventListener("change",async e=>{
    if(!active)return;
    const t=e.target;
    const toggle=(arr,x)=>t.checked?[...new Set([...arr,x])]:arr.filter(k=>k!==x);
    if(t.id==="theme"){state.theme=t.value;theme();void save();return;}
    if(t.id==="current")state.current=t.value;
    else if(t.id==="position")current().track.focus=t.value;
    else if(t.dataset.task!=null)state.checked=toggle(state.checked,Number(t.dataset.task));
    else if(t.dataset.lot){state.taken=toggle(state.taken,Number(t.dataset.lot));renderList();void save();return;}
    else if(t.id==="all-notes")selected=t.checked?new Set(state.notes.map(e=>e.id)):new Set();
    else if(t.dataset.choose){if(t.checked)selected.add(t.dataset.choose);else selected.delete(t.dataset.choose);}
    else if(t.id==="camera" || t.id==="gallery"){
      if(!t.files[0] || photoJob)return;
      const d=state.draft ||= draftFor();
      if(d.photo&&!confirm("替换当前草稿中的照片？")){t.value="";return;}
      const saveBtn=pageEl.querySelector('[data-do="save-note"]');
      if(saveBtn){saveBtn.disabled=true;saveBtn.textContent="处理中";}
      const job=photoJob={draft:d};
      job.done=finishPhoto(job,t.files[0]);
      return job.done;
    }else return;
    draw();void save();
  });
  document.addEventListener("visibilitychange",async()=>{
    if (!active)return;
    if(document.hidden){
      hiddenAt=Date.now();if(writeTimer)await save();
    }else{
      if(V.protected && hiddenAt && Date.now()-hiddenAt>300000){
        await lockNow();
        return;
      }
      tick();void requestWake();showPhotoError();
    }
  });
  root.addEventListener("pagehide",()=>{if(active && writeTimer)void save();});
  root.addEventListener("beforeinstallprompt",e=>{e.preventDefault();installPrompt=e;});
  root.addEventListener("online",offlineStatus);
  root.addEventListener("offline",offlineStatus);
  if(root.self!==root.top){pageEl.textContent="请直接打开 LabBench。";return;}
  setInterval(tick,400);
  void setupWorker();
  void start().catch(e=>warn("工作区暂时无法打开。"+e.message));
})(globalThis);
