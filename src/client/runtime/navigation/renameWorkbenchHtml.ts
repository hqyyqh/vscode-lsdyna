export interface PreviewRowPayload {
    line: number;
    keywordHeader: string;
    firstCol: number;
    oldHtml: string;
    newHtml: string;
    widthText?: string;
    ariaLabel: string;
}

export interface PreviewFilePayload {
    file: string;
    label: string;
    readonly: boolean;
    hasOverflow: boolean;
    sharedBy?: { label: string; detail: string };
    editCount: number;
    rows: PreviewRowPayload[];
    keywords: string[];
    more: boolean;
}

export interface PreviewExcludedPayload {
    file: string;
    label: string;
    line: number;
    reasonText: string;
}

export interface WorkbenchStatePayload {
    type: 'state';
    evalSeq: number;
    locale: string;
    root: string;
    rootLabel: string;
    casesHeading?: string;
    directNotice?: string;
    cases?: { name: string; path: string; file?: string; line?: number; definition: string }[];
    from: string;
    value: string;
    maxAllowedLength: number;
    bottleneckTip?: string;
    kind: 'ready' | 'same' | 'invalid' | 'collision' | 'overflow' | 'readonly' | 'shared';
    joinLabel?: string;
    alertMessage?: string;
    alertTarget?: { file: string; line: number };
    canApply: boolean;
    applyText: string;
    summaryText: string;
    files: PreviewFilePayload[];
    excluded: PreviewExcludedPayload[];
}

export interface WorkbenchLabels {
    title: string;
    placeholder: string;
    changeRootTitle: string;
    filterPlaceholder: string;
    expand: string;
    collapse: string;
    apply: string;
    cancel: string;
    unchanged: string;
    open: string;
    recheck: string;
    noMatch: string;
    clear: string;
    working: string;
    saving: string;
    more: string;
}

const WORKBENCH_CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;height:100%}
body{display:flex;flex-direction:column;font-size:var(--vscode-font-size,13px);color:var(--vscode-foreground);background:var(--vscode-editor-background);overflow-wrap:anywhere}
.top{flex:none;padding:10px 14px;border-bottom:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background);display:flex;flex-direction:column;gap:8px}
.input-row{display:flex;align-items:center;gap:8px;min-width:0}
.from-wrap{display:flex;align-items:center;gap:6px;flex:none;font-family:var(--vscode-editor-font-family);font-size:.95em}
.from-name{font-weight:600}
.arrow{color:var(--vscode-descriptionForeground)}
.input-group{max-width:28ch;display:flex;align-items:center;gap:8px;flex:1;min-width:0}
#nameInput{flex:1;min-width:0;padding:4px 8px;border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:3px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font-family:var(--vscode-editor-font-family);font-size:.95em}
#nameInput.err{border-color:var(--vscode-errorForeground)}
.budget{flex:none;font-family:var(--vscode-editor-font-family);font-size:.88em;color:var(--vscode-descriptionForeground);white-space:nowrap}
.budget.err{color:var(--vscode-errorForeground);font-weight:600}
.meta-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:.9em;color:var(--vscode-descriptionForeground)}
.meta-left{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.meta-right{display:flex;align-items:center;gap:8px;min-width:0}
.root-btn{max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border:1px solid var(--vscode-panel-border);border-radius:3px;background:transparent;color:var(--vscode-foreground);cursor:pointer;font:inherit}
.root-btn:hover{background:var(--vscode-list-hoverBackground)}
#filterInput{width:140px;padding:2px 6px;border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:3px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font:inherit;font-size:.92em}
.link-btn{background:none;border:0;padding:0;color:var(--vscode-textLink-foreground);cursor:pointer;font:inherit;white-space:nowrap}
.link-btn:hover{text-decoration:underline}
.alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:3px;font-size:.9em;line-height:1.4}
.alert.err{background:color-mix(in srgb,var(--vscode-errorForeground) 12%,transparent);color:var(--vscode-errorForeground)}
.alert.warn{background:color-mix(in srgb,var(--vscode-editorWarning-foreground) 14%,transparent);color:var(--vscode-editorWarning-foreground)}
.alert-actions{display:flex;align-items:center;gap:10px;flex:none}
.alert-actions button{background:none;border:0;padding:0;color:inherit;text-decoration:underline;cursor:pointer;font:inherit}
.body{flex:1;min-height:0;display:flex;overflow:hidden}
.sidebar{display:none;width:196px;flex:none;border-right:1px solid var(--vscode-panel-border);background:var(--vscode-sideBar-background,var(--vscode-editor-background));overflow-y:auto;padding:8px}
.nav-item{width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;border:0;border-radius:3px;background:none;color:var(--vscode-foreground);text-align:left;cursor:pointer;font:inherit;font-size:.9em}
.nav-item:hover{background:var(--vscode-list-hoverBackground)}
.nav-item.active{background:var(--vscode-list-activeSelectionBackground,var(--vscode-list-hoverBackground));font-weight:500}
.nav-item.muted{color:var(--vscode-descriptionForeground)}
.nav-left{display:flex;align-items:center;gap:6px;min-width:0}
.nav-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--vscode-descriptionForeground);opacity:.45}
.dot.err{background:var(--vscode-errorForeground);opacity:1}
.nav-count{font-family:var(--vscode-editor-font-family);font-size:.86em;color:var(--vscode-descriptionForeground);flex:none}
.nav-sep{margin:8px 0 4px;padding-top:6px;border-top:1px solid var(--vscode-panel-border);font-size:.84em;color:var(--vscode-descriptionForeground);padding-left:6px}
.pane{flex:1;min-width:0;overflow-y:auto;padding:10px 14px;display:flex;flex-direction:column;gap:8px}
.card{border:1px solid var(--vscode-panel-border);border-radius:4px;overflow:clip;background:var(--vscode-editor-background);flex:none}
.card.ro{border-color:var(--vscode-errorForeground)}
.card-head{position:sticky;top:0;z-index:2;width:100%;display:flex;align-items:baseline;gap:6px;padding:6px 10px;border:0;background:var(--vscode-editorWidget-background,var(--vscode-sideBar-background,var(--vscode-editor-background)));color:var(--vscode-foreground);cursor:pointer;font:inherit;font-size:.92em;font-weight:600;text-align:left}
.card-head-left{display:flex;flex:1;min-width:0;flex-wrap:wrap;align-items:baseline;gap:2px 8px}
.shared-tag{color:var(--vscode-descriptionForeground);font-weight:400}
.caret{color:var(--vscode-descriptionForeground);font-size:.85em;flex:none}
.row{display:block;width:100%;padding:6px 10px;border:0;border-top:1px solid var(--vscode-panel-border);background:none;color:inherit;text-align:left;cursor:pointer;font:inherit}
.row:hover{background:var(--vscode-list-hoverBackground)}
.row-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;font-size:.85em;color:var(--vscode-descriptionForeground);font-family:var(--vscode-editor-font-family)}
.row-loc{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row-kw{color:var(--vscode-foreground)}
.row-w.err{color:var(--vscode-errorForeground);font-weight:600;flex:none}
.code{overflow-x:auto;font-family:var(--vscode-editor-font-family);font-size:.92em;line-height:1.5;border-radius:2px}
.line{display:flex;white-space:pre;min-width:100%;width:max-content;padding:0 6px}
.line.del{background:color-mix(in srgb,var(--vscode-diffEditor-removedTextBackground) 21%,transparent)}
.line.ins{background:color-mix(in srgb,var(--vscode-diffEditor-insertedTextBackground) 21%,transparent)}
.sign{width:1.3em;flex:none;opacity:.6;user-select:none}
mark{color:inherit;font-weight:inherit;border-radius:2px}
mark.d{background:var(--vscode-diffEditor-removedTextBackground)}
mark.a{background:var(--vscode-diffEditor-insertedTextBackground)}
mark.spill{background:color-mix(in srgb,var(--vscode-errorForeground) 30%,transparent);color:var(--vscode-errorForeground);text-decoration:underline wavy var(--vscode-errorForeground)}
.cell{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--vscode-foreground) 18%,transparent);border-radius:2px}
.ex-narrow{display:flex;flex-direction:column;gap:6px;padding-top:2px}
.ex-btn{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--vscode-panel-border);border-radius:4px;background:none;color:var(--vscode-descriptionForeground);cursor:pointer;font:inherit;font-size:.88em;text-align:left}
.ex-btn:hover{background:var(--vscode-list-hoverBackground)}
.empty{padding:24px 8px;text-align:center;color:var(--vscode-descriptionForeground);font-size:.92em}
footer{flex:none;padding:9px 14px;border-top:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background);display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.btn{padding:5px 12px;border:1px solid var(--vscode-contrastBorder,transparent);border-radius:2px;cursor:pointer;font:inherit}
.btn-primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
.btn-primary:disabled{opacity:.45;cursor:not-allowed}
.btn-secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:1px}
@media (min-width:720px){.sidebar{display:block}.ex-narrow{display:none}}
body.small .sidebar{display:none}
body.small .ex-narrow{display:flex}
.alert>span{min-width:0;overflow-wrap:anywhere}
#cases{grid-column:1/-1;max-height:24vh;overflow:auto}
#cases:not(:empty){margin-top:8px;padding:6px 10px;background:var(--vscode-textCodeBlock-background);border-left:3px solid var(--vscode-focusBorder)}
.cases-head{font-size:.84em;color:var(--vscode-descriptionForeground);margin-bottom:4px}
.case-row{width:100%;display:grid;grid-template-columns:minmax(0,1fr) fit-content(50%);align-items:start;gap:12px;padding:3px 4px;border:0;border-radius:2px;background:none;color:inherit;text-align:left;cursor:pointer;font:inherit;overflow-wrap:anywhere}
.case-row:hover{background:var(--vscode-list-hoverBackground)}
#cases code{white-space:pre-wrap;color:var(--vscode-foreground)}
body.vscode-high-contrast #cases code,body.vscode-high-contrast-light #cases code,body.vscode-light #cases code{background:transparent;color:inherit}
#alertBox{max-height:26vh;overflow:auto}
.card-head:hover{background:var(--vscode-list-hoverBackground)}
.more{padding:8px 12px}
footer{align-items:center}
#progress{margin-right:auto;color:var(--vscode-descriptionForeground)}
#progress.warn{color:var(--vscode-editorWarning-foreground);font-weight:500}
#apply{font-weight:600}
.btn-primary:not(:disabled):hover{background:var(--vscode-button-hoverBackground)}
.card-head:focus-visible,.row:focus-visible{outline-offset:-2px}
[hidden]{display:none!important}
@media (min-width:720px){.top{display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 20px;align-items:center}.input-group{width:27ch}.input-row{width:fit-content}.meta-row{min-width:0}#alertBox{grid-column:1/-1}#alertBox:not(:empty){margin-top:8px}}
@media (max-width:479px){.input-group{max-width:none}.input-row{flex-direction:column;align-items:stretch}.meta-right{width:100%}#filterInput{flex:1;width:auto}}
`;

const WORKBENCH_SCRIPT = `
const api=acquireVsCodeApi();
const L=JSON.parse(document.getElementById('wb-labels').textContent);
const $=id=>document.getElementById(id);
let evalSeq=0,composing=false,debounce=null,filter='',selectedFile=null,lastState=null,staleInfo=null;
const collapsed=new Set();
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

const fileLabel=name=>esc(name).replace(/_/g,'_<wbr>');
const input=$('nameInput');
let busy=false, pending=true;
function lock(on){
  busy=on;
  if(!on)$('cancel').disabled=false;
  input.readOnly=on;
  $('rootBtn').disabled=on;
  $('apply').disabled=true;
  const p=$('progress');
  p.textContent=on?L.working:(lastState?.directNotice||'');
  p.classList.toggle('warn',!on&&!!lastState?.directNotice);
}
function request(type,file){
  if(busy||composing||(type==='more'&&(staleInfo||pending||lastState?.checking)))return;
  clearTimeout(debounce);
  lock(true);
  api.postMessage({type,file,value:input.value,evalSeq:++evalSeq});
}
function sendUpdate(immediate){
  clearTimeout(debounce);
  pending=true;
  $('apply').disabled=true;
  const seq=++evalSeq;
  if(composing||busy||staleInfo)return;
  const run=()=>{
    if(seq===evalSeq&&!composing&&!busy&&!staleInfo)api.postMessage({type:'updateName',value:input.value,evalSeq:seq});
  };
  if(immediate)run();else debounce=setTimeout(run,100);
}

function renderAlert(){
  const box=$('alertBox');
  if(staleInfo){
    box.innerHTML='<div role="alert" class="alert warn"><span>'+esc(staleInfo.message)+'</span><div class="alert-actions"><button type="button" id="recheckBtn">'+esc(L.recheck)+'</button></div></div>';
    $('recheckBtn').onclick=()=>request('recheck');
    return;
  }
  if(!lastState||!lastState.alertMessage){box.innerHTML='';return;}
  let actions='';
  if(lastState.alertTarget){
    actions+='<button type="button" id="alertOpen">'+esc(L.open)+'</button>';
  }
  if(lastState.joinLabel){
    actions+='<button type="button" id="joinBtn" aria-describedby="alertMessage">'+esc(lastState.joinLabel)+'</button>';
  }
  if(lastState.kind==='readonly'){
    actions+='<button type="button" id="alertRecheck">'+esc(L.recheck)+'</button>';
  }
  box.innerHTML='<div role="alert" class="alert '+(lastState.kind==='same'||lastState.canApply?'warn':'err')+'"><span id="alertMessage">'+esc(lastState.alertMessage)+'</span>'+(actions?'<div class="alert-actions">'+actions+'</div>':'')+'</div>';
  if($('joinBtn'))$('joinBtn').onclick=()=>request('join');
  if($('alertOpen'))$('alertOpen').onclick=()=>api.postMessage({type:'reveal',file:lastState.alertTarget.file,line:lastState.alertTarget.line,col:0});
  if($('alertRecheck'))$('alertRecheck').onclick=()=>request('recheck');
}

function renderList(){
  if(!lastState)return;
  const active=document.activeElement;
  const focusKey=active?.dataset.toggle||active?.dataset.nav;
  const scrollTop=$('pane').scrollTop;
  const q=filter.trim().toLowerCase();
  const files=lastState.files.filter(f=>!q||f.label.toLowerCase().includes(q)||f.keywords.some(k=>k.toLowerCase().includes(q)));
  const excluded=lastState.excluded.filter(e=>!q||e.label.toLowerCase().includes(q));
  document.body.classList.toggle('small',lastState.files.length<5);
  $('summary').textContent=(q?files.length+' / ':'')+lastState.summaryText;
  $('toggleAll').onclick=()=>{
    if(allClosed)files.forEach(f=>collapsed.delete(f.file));else files.forEach(f=>collapsed.add(f.file));
    renderList();
  };
  const showFilter=lastState.files.length>=5;
  const showToggle=lastState.files.length>=6;
  $('filterInput').hidden=!showFilter;
  $('apply').disabled=pending||busy||!!staleInfo||!lastState.canApply||!files.length;
  $('toggleAll').hidden=!showToggle||files.length<=1;
  const allClosed=files.length>0&&files.every(f=>collapsed.has(f.file));
  $('toggleAll').textContent=allClosed?L.expand:L.collapse;

  $('sidebar').innerHTML=files.map(f=>{
    const dot=f.readonly||f.hasOverflow?'err':'';
    const act=selectedFile===f.file?' active':'';
    return '<button type="button" class="nav-item'+act+'" data-nav="'+esc(f.file)+'"><span class="nav-left"><span class="dot '+dot+'"></span><span class="nav-name" title="'+esc(f.file)+'">'+esc(f.label)+'</span></span><span class="nav-count">'+f.editCount+'</span></button>';
  }).join('')+(excluded.length?'<div class="nav-sep">'+esc(L.unchanged)+'</div>'+excluded.map(e=>
    '<button type="button" class="nav-item muted" data-file="'+esc(e.file)+'" data-line="'+e.line+'" data-col="0"><span class="nav-name" title="'+esc(e.file)+'">'+esc(e.label)+'</span><span class="nav-count">L'+(e.line+1)+' · '+esc(e.reasonText)+'</span></button>'
  ).join(''):'');

  const cards=files.length?files.map(f=>{
    const closed=collapsed.has(f.file);
    const rows=closed?'':f.rows.map(r=>{
      const wHtml=r.widthText?'<span class="row-w err">'+esc(r.widthText)+'</span>':'';
      return '<button type="button" class="row" data-file="'+esc(f.file)+'" data-line="'+r.line+'" data-col="'+r.firstCol+'" aria-label="'+esc(r.ariaLabel)+'">'+
        '<div class="row-head"><span class="row-loc">L'+(r.line+1)+(r.keywordHeader?' · <span class="row-kw">'+esc(r.keywordHeader)+'</span>':'')+'</span>'+wHtml+'</div>'+
        '<div class="code">'+(r.oldHtml===r.newHtml?'<div class="line"><span class="sign"></span><span>'+r.oldHtml+'</span></div>':
        '<div class="line del"><span class="sign" aria-hidden="true">−</span><span>'+r.oldHtml+'</span></div>'+
        '<div class="line ins"><span class="sign" aria-hidden="true">+</span><span>'+r.newHtml+'</span></div>')+'</div></button>';
    }).join('');
    const tag=f.sharedBy?'<span class="shared-tag" title="'+esc(f.sharedBy.detail)+'">'+esc(f.sharedBy.label)+'</span>':'';
    const description=f.sharedBy?f.file+'\\n'+f.sharedBy.detail:f.file;
    return '<section class="card'+(f.readonly?' ro':'')+'" data-card="'+esc(f.file)+'">'+
      '<button type="button" class="card-head" aria-description="'+esc(description)+'" aria-expanded="'+(!closed)+'" data-toggle="'+esc(f.file)+'"><span class="caret" aria-hidden="true">'+(closed?'▸':'▾')+'</span><span class="card-head-left"><span class="card-name" title="'+esc(f.file)+'">'+fileLabel(f.label)+'</span>'+tag+'</span><span class="nav-count">'+f.editCount+'</span></button>'+rows+(!closed&&f.more?'<button class="more link-btn" data-more="'+esc(f.file)+'">'+esc(L.more)+'</button>':'')+'</section>';
  }).join(''):'<div class="empty">'+esc(L.noMatch)+' <button id="clear" class="link-btn">'+esc(L.clear)+'</button></div>';

  const exNarrow=excluded.length?'<div class="ex-narrow">'+excluded.map(e=>
    '<button type="button" class="ex-btn" data-file="'+esc(e.file)+'" data-line="'+e.line+'" data-col="0"><span class="nav-name" title="'+esc(e.file)+'">'+esc(e.label)+'</span><span class="nav-count">L'+(e.line+1)+' · '+esc(e.reasonText)+'</span></button>'
  ).join('')+'</div>':'';

  $('pane').innerHTML=cards+exNarrow;
  $('pane').scrollTop=scrollTop;
  if($('clear'))$('clear').onclick=()=>{filter=$('filterInput').value='';renderList();$('filterInput').focus()};
  for(const b of document.querySelectorAll('[data-more]'))b.onclick=()=>request('more',b.dataset.more);
  if(focusKey){
    const key=active.dataset.toggle?'toggle':'nav';
    document.querySelector('[data-'+key+'="'+CSS.escape(focusKey)+'"]')?.focus({preventScroll:true});
  }
  for(const code of document.querySelectorAll('.code')){
    const change=code.querySelector('.spill')||code.querySelector('mark');
    if(change&&code.scrollWidth>code.clientWidth){
      const x=change.getBoundingClientRect().left-code.getBoundingClientRect().left;
      if(x>code.clientWidth-90)code.scrollLeft=x-code.clientWidth/3;
    }
  }
  for(const b of document.querySelectorAll('[data-nav]'))b.onclick=()=>{
    selectedFile=b.dataset.nav;collapsed.delete(selectedFile);renderList();
    const card=document.querySelector('[data-card="'+CSS.escape(selectedFile)+'"]');
    if(card)card.scrollIntoView({behavior:'smooth',block:'nearest'});
  };
  for(const b of document.querySelectorAll('[data-toggle]'))b.onclick=()=>{
    const f=b.dataset.toggle;if(collapsed.has(f))collapsed.delete(f);else collapsed.add(f);renderList();
  };
  for(const b of document.querySelectorAll('[data-file]'))b.onclick=()=>{
    api.postMessage({type:'reveal',file:b.dataset.file,line:Number(b.dataset.line),col:Number(b.dataset.col)});
  };
}

function applyState(s){
  if(s.reset){
    input.focus();
    staleInfo=null;
    filter=$('filterInput').value='';
    selectedFile=null;collapsed.clear();$('pane').scrollTop=0;
  }
  if(staleInfo){lock(false);renderAlert();return}
  pending=false;
  lock(false);
  lastState=s;
  const p=$('progress');
  p.textContent=s.checking?L.working:(s.directNotice||'');
  p.classList.toggle('warn',!s.checking&&!!s.directNotice);
  $('fromName').textContent=s.from;

  const len=input.value.length;
  const err=s.kind==='invalid'||s.kind==='collision'||s.kind==='overflow';
  input.className=err?'err':'';
  const budget=$('budget');
  budget.textContent=len+'/'+s.maxAllowedLength;
  budget.title=s.bottleneckTip||'';
  budget.className='budget'+(len>s.maxAllowedLength?' err':'');
  const casesBox=$('cases');
  casesBox.replaceChildren();
  if((s.cases||[]).length){
    if(s.casesHeading){
      const head=document.createElement('div');
      head.className='cases-head';
      head.textContent=s.casesHeading;
      casesBox.append(head);
    }
    for(const item of s.cases){
      const row=document.createElement('button');
      row.type='button';
      row.className='case-row';
      row.title=item.path;row.setAttribute('aria-label',item.path+' · '+item.definition);
      if(item.file){row.onclick=()=>api.postMessage({type:'reveal',file:item.file,line:Number(item.line)||0,col:0});}
      const label=document.createElement('span'), val=document.createElement('code');
      label.innerHTML=fileLabel(item.name);
      val.textContent=item.definition;
      row.append(label,val);casesBox.append(row);
    }
  }
  $('rootBtn').textContent=s.rootLabel+' ▾';
  $('rootBtn').title=s.root+' — '+L.changeRootTitle;
  $('summary').textContent=s.summaryText;
  $('apply').textContent=s.applyText;
  $('apply').disabled=!s.canApply;
  renderAlert();
  renderList();
}

window.addEventListener('message',e=>{
  const msg=e.data;
  if(!msg)return;
  if(msg.type==='stale'){
    clearTimeout(debounce);lock(false);staleInfo=msg;renderAlert();return;
  }
  if(msg.type==='writing'){
    $('cancel').disabled=true;$('progress').textContent=L.saving;return;
  }
  if(msg.type==='state'&&msg.evalSeq===evalSeq&&msg.value===input.value)applyState(msg);
});

function apply(){
  if(composing||busy||staleInfo)return;
  if(pending||!lastState||lastState.value!==input.value){sendUpdate(true);return}
  if($('apply').disabled)return;
  lock(true);
  api.postMessage({type:'apply',value:input.value,evalSeq,revision:lastState.revision});
}
input.addEventListener('compositionstart',()=>{composing=true;sendUpdate(false)});
input.addEventListener('compositionend',()=>{composing=false;sendUpdate(true)});
input.addEventListener('blur',()=>{if(composing){composing=false;sendUpdate(true)}});
input.addEventListener('input',()=>{
  if(lastState)$('budget').textContent=input.value.length+'/'+lastState.maxAllowedLength;
  sendUpdate(false);
});
$('filterInput').addEventListener('input',e=>{filter=e.target.value;renderList()});
$('rootBtn').onclick=()=>request('changeRoot');
$('cancel').onclick=()=>api.postMessage({type:'cancel'});
$('apply').onclick=apply;
document.onkeydown=e=>{
  if(composing||e.isComposing||e.keyCode===229)return;
  if(e.key==='Escape'&&!$('cancel').disabled){api.postMessage({type:'cancel'});return}
  if(e.key==='Enter'&&(e.target===input||((e.ctrlKey||e.metaKey)&&e.target!==$('cancel')))){
    e.preventDefault();
    if(!e.repeat)apply();
  }
};
input.focus();
input.select();
api.postMessage({type:'ready'});
`;

export function renderWorkbenchShell(nonce: string, locale: string, labels: WorkbenchLabels, initialValue: string): string {
    const safeLabels = JSON.stringify(labels).replace(/</g, '\\u003c');
    const safeVal = initialValue.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<!doctype html><html lang="${locale}"><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">${WORKBENCH_CSS}</style></head><body>
<div class="top">
  <div class="input-row">
    <span class="from-wrap"><span class="from-name" id="fromName"></span><span class="arrow" aria-hidden="true">→</span></span>
    <div class="input-group">
      <input id="nameInput" type="text" value="${safeVal}" placeholder="${labels.placeholder.replace(/"/g, '&quot;')}" aria-label="${labels.title.replace(/"/g, '&quot;')}" spellcheck="false" autocomplete="off" />
      <span class="budget" id="budget"></span>
    </div>
  </div>
  <div class="meta-row">
    <div class="meta-left">
      <button type="button" class="root-btn" id="rootBtn"></button>
      <span id="summary"></span>
    </div>
    <div class="meta-right">
      <input id="filterInput" type="search" hidden placeholder="${labels.filterPlaceholder.replace(/"/g, '&quot;')}" aria-label="${labels.filterPlaceholder.replace(/"/g, '&quot;')}" />
      <button type="button" class="link-btn" id="toggleAll" hidden></button>
    </div>
  </div>
  <div id="cases"></div>
  <div id="alertBox"></div>
</div>
<div class="body">
  <aside class="sidebar" id="sidebar"></aside>
  <main class="pane" id="pane"></main>
</div>
<footer>
  <span id="progress" role="status"></span>
  <button type="button" class="btn btn-secondary" id="cancel">${labels.cancel}</button>
  <button type="button" class="btn btn-primary" id="apply" disabled>${labels.apply}</button>
</footer>
<script id="wb-labels" type="application/json" nonce="${nonce}">${safeLabels}</script>
<script nonce="${nonce}">${WORKBENCH_SCRIPT}</script></body></html>`;
}
