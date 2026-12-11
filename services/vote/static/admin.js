import {VoteClient} from './api.js?v=9';
import {$,$$,node,button,toast,timeText,dateText,voteStatus,showStatus,errorMessage,setupModals,openModal,closeModal,renderConnection} from './ui.js?v=9';
import {initAdminLive} from './admin-live.js?v=11';
import {applyPortrait} from './portrait.js?v=9';

const client=new VoteClient(true);
let busy=false, selected=new Set(), activeTab='lineup', confirmedAction=null;
let liveControls,posterBusy=false,posterFile=null,posterUrl='',posterObjectUrl='',posterGeneration=0;
let contestantSignature='', messageSignature='', auditSignature='', optionsSignature='';
let authAttempt=0;
let showCatalog=null, showBusy=false, catalogLoading=false;
setupModals();
const contestants=()=>client.state?.contestants||[];
const getContestant=id=>contestants().find(c=>c.id===id);
const current=()=>getContestant(client.state?.currentId);
const actionNames={apply_actor_pack:'导入决赛海报与导师状态',upsert_contestant:'保存选手',import_contestants:'批量导入',remove_contestant:'删除选手',select:'切换当前选手',open:'开启投票',lock:'锁定投票',lock_all:'全部锁票',set_status:'修改演出状态',publish:'调整票数展示',adjust:'调整票数',message:'管理员弹幕',delete_message:'删除弹幕',ban:'调整发言权限',settings:'修改活动设置',live_mode:'切换全场画面',live_settings:'设置鸡蛋画面梯度',nickname_review:'审核观众昵称',raffle_prize:'保存抽奖奖种',raffle_delete_prize:'删除奖种',raffle_start:'开始游泳抽奖',raffle_select:'指定获奖名单',raffle_finish:'结束抽奖',finale_settings:'调整片尾曲星空',finale_transport:'控制片尾曲播放',audio_transport:'音控台控制'};
Object.assign(actionNames,{award_save:'保存颁奖奖种',award_delete:'删除颁奖奖种',award_reorder:'调整颁奖顺序',award_select:'跳转颁奖奖种',award_next:'展示下一奖种',award_standby:'返回颁奖待机'});

function updateBusy(){
  $('#show-select').disabled=busy||showBusy||posterBusy;
  if($('#activate-show'))$('#activate-show').disabled=busy||showBusy||!client.live||!showCatalog;
  if($('#create-show-submit'))$('#create-show-submit').disabled=busy||showBusy||!client.live;
  const c=current();
  $('#open-voting').disabled=busy||showBusy||!client.live||!c||c.voting==='open';
  $('#open-voting').textContent=c?.voting==='locked'?'重新开票':'开启投票';
  $('#lock-voting').disabled=busy||showBusy||!client.live||!c||c.voting!=='open';
  $('#lock-voting').textContent=c?.voting==='locked'?'本轮已锁票':'立即锁票';
  $('#publish-current').disabled=busy||showBusy||!client.live||!c;
  $('#publish-current').textContent=c?.published?'隐藏当前票数':c?.role==='mentor'?'公布当前鸡蛋数':'公布当前票数';
  $('#switch-submit').disabled=busy||showBusy||!client.live||!contestants().length;
  $$('.admin-panel button:not([data-local]),.modal form button[type="submit"]').forEach(b=>b.disabled=busy||showBusy||!client.live);
  $('#add-contestant').disabled=busy||posterBusy;$('#import-contestants').disabled=busy||posterBusy;
  $('#contestant-form button[type="submit"]').disabled=busy||showBusy||posterBusy||!client.live;
  $$('#contestant-form input,#contestant-form select,#contestant-form button[data-local]').forEach(input=>input.disabled=posterBusy);
  liveControls?.setBusy(busy||showBusy||posterBusy);
}
async function act(action,values={},success='操作已同步到现场'){
  if(busy||showBusy)return false;
  if(!client.live){toast('正在恢复连接，请同步完成后再操作。');return false;}
  busy=true;updateBusy();
  try{await client.action(action,values);toast(success);return true;}
  catch(error){
    if(error.code==='revision_conflict'){
      if(error.body?.state)client.accept(error.body.state);
      toast('其他管理员刚刚更新了现场。已同步最新状态，请核对后再操作。',6500);
    }else{
      await client.refresh().catch(()=>client.setConnection('reconnecting'));
      toast(errorMessage(error),5500);
    }
    return false;
  }finally{busy=false;updateBusy();renderContestants(true);}
}
function confirm(title,text,handler){
  $('#confirm-title').textContent=title;$('#confirm-text').textContent=text;
  const epoch=client.contextEpoch,slug=client.showSlug;
  confirmedAction=async()=>{if(epoch!==client.contextEpoch||slug!==client.showSlug){toast('管理场次已改变，请核对后重新操作。');return;}await handler();};openModal($('#confirm-dialog'));
}
$('#confirm-cancel').addEventListener('click',()=>{confirmedAction=null;closeModal();});
$('#confirm-submit').addEventListener('click',async()=>{
  const action=confirmedAction;confirmedAction=null;closeModal();if(action)await action();
});

function rebuildOptions(){
  const signature=JSON.stringify(contestants().map(c=>[c.id,c.name,c.group,c.order]));
  if(signature===optionsSignature)return;optionsSignature=signature;
  ['#switch-contestant','#adjust-contestant'].forEach(selector=>{
    const select=$(selector), previous=select.value;
    select.replaceChildren(new Option('请选择选手',''));
    [...contestants()].sort((a,b)=>a.order-b.order).forEach(c=>select.add(new Option(String(c.order+1).padStart(2,'0')+' · '+c.name+(c.group?' / '+c.group:''),c.id)));
    if(getContestant(previous))select.value=previous;
    else if(selector==='#switch-contestant'&&client.state.currentId)select.value=client.state.currentId;
  });
}
function renderHeader(){
  const state=client.state;if(!state)return;
  $('#event-title').textContent=state.title;document.title='现场控制台 · '+state.title;
  const c=current();
  $('#admin-current-name').textContent=c?.name||'尚未选择选手';
  $('#admin-current-group').textContent=c?((c.role==='mentor'?'导师 · ':c.role==='contestant'?'选手 · ':'')+(c.group?c.group+' · ':'')+'第 '+(c.order+1)+' 位'):'先导入选手，再选择当前选手';
  $('#admin-current-state').textContent=voteStatus(c);
  $('#admin-current-state').className='badge '+(c?.voting||'pending');
  $('#stat-contestants').textContent=contestants().length;
  $('#stat-open').textContent=contestants().filter(c=>c.voting==='open').length;
  $('#stat-performed').textContent=contestants().filter(c=>c.status==='performed').length;
  $('#stat-revision').textContent=state.revision;
  if(!$('#title-input').dataset.dirty)$('#title-input').value=state.title;
  rebuildOptions();updateBusy();
}
function renderContestants(force=false){
  if(!client.state)return;
  const rows=[...contestants()].sort((a,b)=>a.order-b.order), ids=new Set(rows.map(c=>c.id));
  selected=new Set([...selected].filter(id=>ids.has(id)));
  $('#select-all').checked=rows.length>0&&selected.size===rows.length;
  $('#select-all').indeterminate=selected.size>0&&selected.size<rows.length;
  const signature=JSON.stringify([rows,client.state.currentId,[...selected],busy,client.live]);
  if(!force&&signature===contestantSignature)return;contestantSignature=signature;
  const list=$('#admin-contestants');list.replaceChildren();
  if(!rows.length){list.append(node('div','empty-card','名单还空着，添加第一位选手吧。'));return;}
  for(const c of rows){
    const row=node('article','admin-contestant'),checkbox=node('input');checkbox.type='checkbox';checkbox.checked=selected.has(c.id);
    checkbox.setAttribute('aria-label','选择 '+c.name);
    checkbox.addEventListener('change',()=>{if(checkbox.checked)selected.add(c.id);else selected.delete(c.id);renderContestants(true);});
    const info=node('div'),title=node('h3','',String(c.order+1).padStart(2,'0')+' · '+c.name);
    if(c.posterUrl){const poster=node('img','admin-poster-thumb');poster.src=c.posterUrl;poster.alt=c.name+'的海报';poster.loading='lazy';info.append(poster);}
    if(c.role==='mentor')title.append(node('span','badge open','导师'));else if(c.role==='contestant')title.append(node('span','badge pending','选手'));
    if(c.id===client.state.currentId)title.append(node('span','badge current','当前'));
    info.append(title,node('p','',(c.group||'未分组')+' · '+showStatus(c)+' · '+voteStatus(c)+' · '+(c.published?'已公布票数':'票数隐藏')));
    const actions=node('div','admin-row-actions');
    actions.append(button('编辑','button compact',()=>editContestant(c)));
    if(c.role==='mentor'){
      const preview=button('预览谢幕','button compact',()=>liveControls?.previewActor(c.id));preview.dataset.local='';actions.append(preview);
    }
    if(c.id!==client.state.currentId)actions.append(button('设为当前','button compact',()=>act('select',{contestantId:c.id,lockPrevious:$('#lock-previous').checked},'已切换到 '+c.name)));
    actions.append(button(c.voting==='open'?'锁票':c.voting==='locked'?'重开':'开票','button compact'+(c.voting==='open'?' danger':''),()=>{
      if(c.voting==='locked')confirm('重新开启 '+c.name+' 的投票？',c.role==='mentor'?'重新开票后，未投的观众可以继续砸蛋；已投的鸡蛋仍不可撤回。':'重新开票后，观众可以继续投票或取消之前的投票。',()=>act('open',{contestantId:c.id},'已重新开票'));
      else act(c.voting==='open'?'lock':'open',{contestantId:c.id},c.voting==='open'?'已锁票，服务器已停止接受更改':'已开启投票');
    }));
    actions.append(button(c.status==='performed'?'标记待上场':'标记已演出','button compact',()=>act('set_status',{contestantId:c.id,status:c.status==='performed'?'upcoming':'performed'},'演出状态已更新')));
    actions.append(button('删除','button compact',()=>confirm('删除 '+c.name+'？','仅可删除非当前、没有任何投票或调整记录的选手。',()=>act('remove_contestant',{contestantId:c.id},'已删除选手'))));
    $$('button',actions).forEach(b=>b.disabled=busy||!client.live);
    info.append(actions);
    const tally=node('div','admin-side-actions');tally.append(node('div','admin-vote-total',c.votes??0),node('p','raw-votes-note','原始 '+c.rawVotes+' · 调整 '+(c.adjustmentTotal>0?'+':'')+c.adjustmentTotal));
    row.append(checkbox,info,tally);list.append(row);
  }
}
function renderAdjust(){
  const target=$('#adjust-detail'),c=getContestant($('#adjust-contestant').value);target.replaceChildren();
  target.className=c?'':'empty-card';
  if(!c){target.textContent='选择一位选手查看明细。';return;}
  const summary=node('div','lineup-summary');
  [['原始票数',c.rawVotes],['调整合计',(c.adjustmentTotal>0?'+':'')+c.adjustmentTotal],['显示票数',c.votes]].forEach(([label,value])=>{
    const item=node('div');item.append(node('strong','',value),node('span','',label));summary.append(item);
  });
  target.append(summary);
  if(!c.adjustments.length){target.append(node('p','panel-description','还没有票数调整记录。'));return;}
  const list=node('ul','audit-list');
  for(const a of c.adjustments.slice().reverse()){
    const li=node('li');li.append(node('strong','',(a.delta>0?'+':'')+a.delta+' 票 · '+(a.public?'公开理由':'仅后台记录')),node('time','',dateText(a.createdAt)),node('p','',a.reason||'未填写内部备注'));
    list.append(li);
  }target.append(list);
}
function openBan(message){
  $('#ban-user').value=message.userId;$('#ban-seconds').value='300';
  $('#ban-target').textContent=(message.username||'现场观众')+' · '+message.userId.slice(-8)+' · “'+message.text+'”';
  openModal($('#ban-dialog'));
}
function renderMessages(){
  const messages=(client.state?.messages||[]).filter(m=>!m.deleted).slice().reverse();
  const signature=JSON.stringify([messages,busy,client.live]);if(signature===messageSignature)return;messageSignature=signature;
  const list=$('#admin-messages');list.replaceChildren();
  if(!messages.length){list.append(node('div','empty-card','现场还没有弹幕，发出第一条通知吧。'));return;}
  for(const m of messages){
    const card=node('article','admin-message'+(m.highlight?' highlight':''));
    const meta=node('div','admin-message-meta');
    meta.append(node('span','',m.userId?(m.username||'现场观众')+' · '+m.userId.slice(-8):(m.highlight?'主持人 · 醒目弹幕':'管理员弹幕')),node('time','',timeText(m.createdAt)));
    const actions=node('div','admin-message-actions');
    actions.append(button('删除弹幕','',()=>act('delete_message',{messageId:m.id},'弹幕已从现场移除')));
    if(m.userId){actions.append(button('禁言…','',()=>openBan(m)),button('解除禁言','',()=>act('ban',{userId:m.userId,seconds:0},'已恢复这位观众的发言权限')));}
    $$('button',actions).forEach(b=>b.disabled=busy||!client.live);
    card.append(meta,node('p','',m.text),actions);list.append(card);
  }
}
function auditDescription(item){
  const d=item.detail||{},c=getContestant(d.contestantId||d.id),name=c?.name||d.contestantId||'';
  if(item.action==='adjust')return name+' '+(d.delta>0?'+':'')+d.delta+' 票 · '+(d.public?'公开理由':'仅后台记录')+' · '+(d.reason||'无备注');
  if(item.action==='message')return (d.highlight===false?'普通弹幕':'醒目弹幕')+' · '+d.text;
  if(item.action==='ban')return '观众 '+String(d.userId||'').slice(-8)+' · '+(d.seconds?'禁言 '+Math.round(d.seconds/60)+' 分钟':'解除禁言');
  if(item.action==='import_contestants')return '新增 '+d.count+' 位选手';
  if(item.action==='upsert_contestant')return (d.contestant?.name||name)+' · '+(d.contestant?.group||'未分组');
  if(item.action==='publish')return (d.visible?'公布':'隐藏')+' '+(d.contestantIds?.length||0)+' 位选手的票数';
  if(item.action==='settings')return d.title||'';
  if(item.action==='set_status')return name+' · '+showStatus({status:d.status});
  if(item.action==='delete_message')return '已移除弹幕 '+(d.messageId||'');
  if(item.action==='nickname_review')return '观众 '+String(d.userId||'').slice(-8)+' · '+(d.decision==='reject'?'退回':'通过')+(d.reason?' · '+d.reason:'');
  if(item.action==='raffle_select')return '指定 '+(d.userIds?.length||0)+' 位获奖者 · '+(d.userIds||[]).map(id=>String(id).slice(-8)).join('、');
  if(item.action==='raffle_prize')return (d.prize?.name||'奖种')+' · '+(d.prize?.duration||'')+' 秒';
  if(item.action==='live_mode')return ({vote:'投票 / 砸蛋',standby:'待机',mentor_result:'导师谢幕',raffle:'抽奖',finale:'片尾曲'})[d.mode]||d.mode;
  if(item.action==='live_settings')return '画面升级梯度：'+(d.eggThresholds||[]).join('、');
  if(item.action==='finale_transport')return ({play:'播放',pause:'暂停',seek:'跳转',reset:'回到开头'})[d.command]+(d.position!==undefined?' · '+d.position+' 秒':'');
  if(item.action==='finale_settings')return d.settings?.auto?'自动节奏与情绪':'手动星空 · '+(d.settings?.bpm||'')+' BPM';
  if(item.action==='audio_transport')return ({start:'开始播放',fade_stop:'3 秒减弱停止',stop:'立刻停止',volume:'音量 '+Math.round(Number(d.volume||0)*100)+'%'}[d.command]||d.command);
  return name||'已同步到现场';
}
function renderAudit(){
  const audit=client.state?.audit||[],signature=JSON.stringify(audit);if(signature===auditSignature)return;auditSignature=signature;
  const list=$('#audit-list');list.replaceChildren();
  if(!audit.length){list.append(node('li','muted','还没有管理操作记录。'));return;}
  for(const item of audit){const li=node('li');li.append(node('strong','',actionNames[item.action]||item.action),node('time','',dateText(item.createdAt)),node('p','',auditDescription(item)));list.append(li);}
}
function render(){renderHeader();renderContestants();renderAdjust();renderMessages();renderAudit();renderShows();liveControls?.render();}
function renderShows(){
  const state=client.state;if(!state)return;
  if(!showCatalog&&!catalogLoading)loadShows();
  $('#show-summary').textContent='本场观众 '+(state.analytics?.audienceCount??'—')+' 人 · 当前演员上台后新入场 '+(state.analytics?.currentStageNewAudience??'—')+' 人';
  if(!showCatalog)return;
  const slug=client.showSlug||state.show?.slug||showCatalog.activeSlug;
  $('#share-show-title').textContent=state.title;
  const select=$('#show-select'),signature=JSON.stringify([showCatalog.shows,slug]);
  if(select.dataset.signature!==signature){
    select.replaceChildren();for(const show of showCatalog.shows){const option=node('option','',show.title+' / '+show.slug);option.value=show.slug;select.append(option);}
    select.value=slug;select.dataset.signature=signature;
  }
  const active=showCatalog.shows.find(show=>show.slug===showCatalog.activeSlug);
  const currentShow=showCatalog.shows.find(show=>show.slug===slug);
  if(currentShow&&state.title!==currentShow.title)currentShow.title=state.title;
  $('#homepage-show').textContent='首页当前进入：'+(active?.title||showCatalog.activeSlug);
  $('#show-public-url').href='/s/'+encodeURIComponent(slug);$('#show-public-url').textContent=location.origin+'/s/'+slug;
  const qr=$('#show-qr'),qrKey=slug+':'+state.title;
  if(qr.dataset.key!==qrKey){
    qr.dataset.key=qrKey;qr.alt=state.title+' · 微信扫一扫进入本场';
    qr.src='/api/admin/shows/'+encodeURIComponent(slug)+'/qr.png?title='+encodeURIComponent(state.title);
    $('#download-show-qr').href=qr.src;$('#download-show-qr').download='vote-'+slug+'.png';
    $('#copy-show-status').textContent='';
  }
  $('#export-show').href='/api/admin/export-all?show='+encodeURIComponent(slug);
  $$('.admin-title-row a').forEach(a=>a.href='/s/'+encodeURIComponent(slug));
  $$('a[download]').filter(a=>!['export-show','download-show-qr'].includes(a.id)).forEach(a=>a.href='/api/admin/export?show='+encodeURIComponent(slug));
}
$('#copy-show-url').addEventListener('click',async()=>{
  const url=location.origin+$('#show-public-url').getAttribute('href');
  try{await navigator.clipboard.writeText(url);$('#copy-show-status').textContent='已复制';}
  catch(_){
    const field=document.createElement('textarea');field.value=url;field.readOnly=true;field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();
    try{const copied=document.execCommand('copy');$('#copy-show-status').textContent=copied?'已复制':'请长按上方网址复制';}
    catch(_){$('#copy-show-status').textContent='请长按上方网址复制';}
    field.remove();
  }
});
$('#show-qr').addEventListener('error',()=>{$('#qr-status').textContent='二维码暂未载入，请点击重试';});
$('#show-qr').addEventListener('load',()=>{$('#qr-status').textContent='微信扫一扫，直接进入本场';});
$('#retry-show-qr').addEventListener('click',()=>{const url=new URL($('#show-qr').src);url.searchParams.set('retry',Date.now());$('#show-qr').src=url.href;});
async function loadShows(){
  catalogLoading=true;
  try{showCatalog=await client.api('/api/admin/shows');renderShows();}
  catch(error){toast(errorMessage(error));}
  finally{catalogLoading=false;updateBusy();}
}
client.addEventListener('catalog',event=>{showCatalog=event.detail;renderShows();});
$('#show-select').addEventListener('change',async()=>{
  if(busy||showBusy||posterBusy)return;
  showBusy=true;updateBusy();
  try{
    selected.clear();contestantSignature='';messageSignature='';auditSignature='';optionsSignature='';closeModal();
    await client.selectShow($('#show-select').value);
    const url=new URL(location.href);url.searchParams.set('show',client.showSlug);history.replaceState(null,'',url.pathname+url.search);
    toast('已切换管理场次；首页入口保持当前设置。');render();
  }catch(error){toast(errorMessage(error));}
  finally{showBusy=false;updateBusy();}
});
async function manageShow(action,values){
  if(showBusy||busy||posterBusy||!showCatalog)return;
  showBusy=true;updateBusy();
  try{
    showCatalog=await client.api('/api/admin/shows',{method:'POST',body:JSON.stringify({action,...values,expectedRevision:showCatalog.revision,requestId:crypto.randomUUID()})});
    if(action==='create'){
      selected.clear();contestantSignature='';messageSignature='';auditSignature='';optionsSignature='';closeModal();
      const slug=showCatalog.managedSlug||values.slug;
      if(!slug)throw new Error('场次已创建，请从场次列表中选择。');
      $('#show-create-form').reset();await client.selectShow(slug);
      const url=new URL(location.href);url.searchParams.set('show',slug);history.replaceState(null,'',url.pathname+url.search);
    }
    toast(action==='activate'?'首页入口已切换，独立场次链接继续可用。':'场次已创建，当前正在管理新场次。');render();
  }catch(error){toast(errorMessage(error));await loadShows();}
  finally{showBusy=false;updateBusy();}
}
$('#activate-show').addEventListener('click',()=>confirm('将首页切到这个场次？','从首页进入及正在首页观看的观众将进入当前管理场次；独立场次链接不受影响。',()=>manageShow('activate',{slug:client.showSlug||showCatalog.activeSlug})));
$('#show-create-form').addEventListener('submit',event=>{
  event.preventDefault();manageShow('create',{slug:$('#show-slug').value.trim(),title:$('#show-title').value.trim()});
});
client.addEventListener('change',render);
client.addEventListener('connection',()=>{renderConnection(client);updateBusy();renderContestants();renderMessages();});
client.addEventListener('expired',()=>showLogin('管理会话已结束，请重新打开专属链接或输入密码。'));
$('#connection').addEventListener('click',()=>{if(client.state&&!client.stopped)client.resume();else autoLogin();});
$$('[data-tab]').forEach(tab=>tab.addEventListener('click',()=>{
  activeTab=tab.dataset.tab;
  $$('[data-tab]').forEach(other=>{other.classList.toggle('active',other===tab);other.setAttribute('aria-pressed',String(other===tab));});
  $$('.admin-panel').forEach(panel=>panel.hidden=panel.id!=='panel-'+activeTab);
}));
$('#open-voting').addEventListener('click',()=>{const c=current();if(!c)return;if(c.voting==='locked')confirm('重新开放本轮投票？',c.role==='mentor'?'未投的观众将可以继续砸蛋，已投鸡蛋不可撤回。':'观众将可以修改这位选手的投票，已保存的票不会清空。',()=>act('open',{contestantId:c.id},'本轮已重新开票'));else act('open',{contestantId:c.id},'本轮已开票');});
$('#lock-voting').addEventListener('click',()=>{const c=current();if(c)act('lock',{contestantId:c.id},'本轮已锁票，服务器已停止接受更改');});
$('#publish-current').addEventListener('click',()=>{const c=current();if(c)act('publish',{contestantIds:[c.id],visible:!c.published},c.published?'当前票数已隐藏':'当前票数已向全场公布');});
$('#switch-form').addEventListener('submit',event=>{event.preventDefault();const id=$('#switch-contestant').value;if(id)act('select',{contestantId:id,lockPrevious:$('#lock-previous').checked},'当前选手已切换；请按需要开启投票');});
$('#select-all').addEventListener('change',event=>{selected=event.target.checked?new Set(contestants().map(c=>c.id)):new Set();renderContestants(true);});
async function publish(visible){
  if(!selected.size){toast('请先勾选需要操作的选手。');return;}
  await act('publish',{contestantIds:[...selected],visible},visible?'所选票数已向观众公布':'所选票数已隐藏');
}
$('#publish-selected').addEventListener('click',()=>publish(true));
$('#hide-selected').addEventListener('click',()=>publish(false));
$('#lock-all').addEventListener('click',()=>confirm('锁定全部正在进行的投票？','所有已开票选手将立即停止接受投票和取消。未开票的选手保持未开票。',()=>act('lock_all',{},'所有开票中的选手已锁票')));
function renderPosterPreview(){
  const source=posterObjectUrl||posterUrl;
  $('#contestant-poster-preview-wrap').hidden=!source;
  const poster=$('#contestant-poster-preview');
  if(poster.getAttribute('src')!==source)poster.src=source||'';
  const face={x:Number($('#contestant-face-x').value),y:Number($('#contestant-face-y').value),scale:Number($('#contestant-face-scale').value)};
  const wrap=$('#contestant-poster-preview-wrap');
  wrap.style.setProperty('--face-x',face.x+'%');wrap.style.setProperty('--face-y',face.y+'%');
  wrap.style.setProperty('--face-scale',face.scale);
  const saved=getContestant($('#contestant-id').value);
  applyPortrait($('#contestant-face-preview'),{posterUrl:source,portraitUrl:saved?.portraitUrl,posterFace:face,name:$('#contestant-name').value||'导师'});
  $('#contestant-art-note').textContent=saved?.portraitUrl?'已配置独立头像，右侧使用完整主体图；下方裁切位置作为海报备用。'+([4,6].includes(saved.eggVariants?.length)?' 谢幕状态图可在「互动配置」中逐一预览。':''):[4,6].includes(saved?.eggVariants?.length)?'已配置谢幕状态图，可在「互动配置」中逐一预览。':'';
  ['x','y','scale'].forEach(key=>$('#contestant-face-'+key+'-value').textContent=face[key]+(key==='scale'?'×':'%'));
  updateFaceGuide();
}
function updateFaceGuide(){
  const image=$('#contestant-poster-preview'),guide=$('.poster-face-guide'),box=image.getBoundingClientRect();
  if(!image.naturalWidth||!image.naturalHeight||!box.width||!box.height)return;
  const ratio=Math.min(box.width/image.naturalWidth,box.height/image.naturalHeight);
  const width=image.naturalWidth*ratio,height=image.naturalHeight*ratio;
  const scale=Number($('#contestant-face-scale').value),diameter=Math.min(width,height)/scale;
  const x=Number($('#contestant-face-x').value)/100,y=Number($('#contestant-face-y').value)/100;
  const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
  guide.style.width=diameter+'px';guide.style.height=diameter+'px';
  guide.style.left=((box.width-width)/2+clamp(x*width,diameter/2,width-diameter/2))+'px';
  guide.style.top=((box.height-height)/2+clamp(y*height,diameter/2,height-diameter/2))+'px';
}
$('#contestant-poster-preview').addEventListener('load',updateFaceGuide);
window.addEventListener('resize',updateFaceGuide);
$('#contestant-poster-preview').addEventListener('click',event=>{
  if(posterBusy)return;
  const image=event.currentTarget,box=image.getBoundingClientRect();
  if(!image.naturalWidth||!image.naturalHeight||!box.width||!box.height)return;
  const ratio=Math.min(box.width/image.naturalWidth,box.height/image.naturalHeight);
  const width=image.naturalWidth*ratio,height=image.naturalHeight*ratio;
  const x=(event.clientX-box.left-(box.width-width)/2)/width*100;
  const y=(event.clientY-box.top-(box.height-height)/2)/height*100;
  if(x<0||x>100||y<0||y>100)return;
  $('#contestant-face-x').value=Math.round(x);$('#contestant-face-y').value=Math.round(y);renderPosterPreview();
});
function clearPosterObjectUrl(){if(posterObjectUrl){URL.revokeObjectURL(posterObjectUrl);posterObjectUrl='';}}
function editContestant(c=null){
  ++posterGeneration;clearPosterObjectUrl();posterFile=null;posterUrl=c?.posterUrl||'';
  $('#contestant-dialog-title').textContent=c?'编辑演员':'添加演员';
  $('#contestant-id').value=c?.id||'';$('#contestant-name').value=c?.name||'';$('#contestant-group').value=c?.group||'';
  $('#contestant-order').value=c?c.order+1:Math.max(0,...contestants().map(x=>x.order+1))+1;
  $('#contestant-role').value=c?.role||'contestant';$('#contestant-poster').value='';
  $('#contestant-face-x').value=c?.posterFace?.x??50;$('#contestant-face-y').value=c?.posterFace?.y??30;$('#contestant-face-scale').value=c?.posterFace?.scale??1.5;
  $('#contestant-upload-status').textContent='';renderPosterPreview();openModal($('#contestant-dialog'));
}
$('#add-contestant').addEventListener('click',()=>editContestant());
['x','y','scale'].forEach(key=>$('#contestant-face-'+key).addEventListener('input',renderPosterPreview));
$('#remove-contestant-poster').addEventListener('click',()=>{++posterGeneration;clearPosterObjectUrl();posterFile=null;posterUrl='';$('#contestant-poster').value='';renderPosterPreview();});
$('#contestant-poster').addEventListener('change',()=>{
  const file=$('#contestant-poster').files?.[0];if(!file)return;
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>25*1024*1024){toast('请选择不超过 25 MB 的 JPG、PNG 或 WebP 图片。');$('#contestant-poster').value='';return;}
  ++posterGeneration;clearPosterObjectUrl();posterFile=file;posterObjectUrl=URL.createObjectURL(file);
  $('#contestant-face-x').value='50';$('#contestant-face-y').value='30';$('#contestant-face-scale').value='3';renderPosterPreview();
  $('#contestant-upload-status').textContent='已换上新海报。请点击海报中的人脸定位，核对右侧头像后保存；手机与大屏会使用同一头像。';
});
async function compressPoster(file){
  const url=URL.createObjectURL(file);
  try{
    const img=new Image();await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(new Error('图片无法解码，请换一张 JPG、PNG 或 WebP。'));img.src=url;});
    if(!img.naturalWidth||!img.naturalHeight)throw new Error('图片尺寸无效。');
    const ratio=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('当前浏览器无法处理海报，请使用电脑浏览器。');
    ctx.fillStyle='#fffaf3';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.86));
    if(!blob||blob.size>3*1024*1024)throw new Error('压缩后的海报仍超过 3 MB，请缩小图片后重试。');return blob;
  }finally{URL.revokeObjectURL(url);}
}
async function uploadPoster(file){
  const data=await compressPoster(file),controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
  try{
    const response=await fetch(client.endpoint('/api/admin/posters'),{method:'POST',credentials:'same-origin',headers:{'Content-Type':data.type,'Accept':'application/json'},body:data,signal:controller.signal});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error?.message||'海报上传失败，请稍后重试。');
    if(!result.url||typeof result.url!=='string')throw new Error('海报已上传但未收到地址，请重新同步后检查。');return result.url;
  }finally{clearTimeout(timeout);}
}
$('#contestant-form').addEventListener('submit',async event=>{
  event.preventDefault();if(busy||showBusy||posterBusy||!client.live)return;
  const generation=posterGeneration;
  const value={name:$('#contestant-name').value.trim(),group:$('#contestant-group').value.trim(),order:Number($('#contestant-order').value)-1,role:$('#contestant-role').value,posterFace:{x:Number($('#contestant-face-x').value),y:Number($('#contestant-face-y').value),scale:Number($('#contestant-face-scale').value)}};
  if($('#contestant-id').value)value.id=$('#contestant-id').value;
  if(posterFile){
    posterBusy=true;updateBusy();$('#contestant-upload-status').textContent='正在压缩并上传海报…';
    try{const url=await uploadPoster(posterFile);if(generation!==posterGeneration)return;posterUrl=url;posterFile=null;$('#contestant-upload-status').textContent='海报已上传，正在保存演员信息…';}
    catch(error){$('#contestant-upload-status').textContent=errorMessage(error);toast(errorMessage(error));return;}
    finally{posterBusy=false;updateBusy();}
  }
  value.posterUrl=posterUrl;
  if(await act('upsert_contestant',{contestant:value},'演员信息已保存')){closeModal();clearPosterObjectUrl();}
});
$('#import-contestants').addEventListener('click',()=>openModal($('#import-dialog')));
$('#import-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const lines=$('#import-input').value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(!lines.length||lines.length>100){toast('每次可以导入 1 至 100 位选手。');return;}
  const base=Math.max(-1,...contestants().map(c=>c.order))+1;
  const values=lines.map((line,index)=>{
    const parts=line.split(/\t|,|，/);return {name:parts[0].trim(),group:parts.slice(1).join(' ').trim(),order:base+index};
  });
  if(values.some(c=>!c.name||c.name.length>60||c.group.length>40)){toast('请检查名单：选手姓名最多 60 个字符，组别最多 40 个字符。');return;}
  if(await act('import_contestants',{contestants:values},'已添加 '+values.length+' 位选手')){$('#import-input').value='';closeModal();}
});
$('#adjust-contestant').addEventListener('change',renderAdjust);
$$('input[name="adjust-public"]').forEach(radio=>radio.addEventListener('change',()=>{
  const isPublic=$('input[name="adjust-public"]:checked').value==='public';
  $('#adjust-reason').required=isPublic;
  $('#adjust-reason').placeholder=isPublic?'公开调整必须填写理由，例如现场互动奖励':'可填写内部备注，仅管理员可见';
  $('#adjust-explanation').textContent=isPublic?'票数公布后，观众会同时看到调整数量和理由。所有操作都会记录在管理日志中。':'调整会计入最终显示票数，观众看不到这次调整的明细；管理日志会完整保留。';
}));
$('#adjust-form').addEventListener('submit',event=>{
  event.preventDefault();const c=getContestant($('#adjust-contestant').value),delta=Number($('#adjust-delta').value);
  if(!c||!Number.isSafeInteger(delta)||!delta){toast('请选择选手，并输入非零整数。');return;}
  const values={contestantId:c.id,delta,reason:$('#adjust-reason').value.trim(),public:$('input[name="adjust-public"]:checked').value==='public'};
  confirm('为 '+c.name+' '+(delta>0?'增加 ':'扣除 ')+Math.abs(delta)+' 票？',(values.public?'公开理由：':'仅后台记录：')+(values.reason||'无备注'),async()=>{
    if(await act('adjust',values,'票数调整已保存')){$('#adjust-delta').value='';$('#adjust-reason').value='';}
  });
});
$('#admin-message-form').addEventListener('submit',async event=>{
  event.preventDefault();const text=$('#admin-message-text').value.trim();if(!text)return;
  if(await act('message',{text,highlight:$('#admin-message-highlight').checked},'管理员弹幕已发送到全场'))$('#admin-message-text').value='';
});
$('#ban-form').addEventListener('submit',async event=>{
  event.preventDefault();const seconds=Number($('#ban-seconds').value);
  if(await act('ban',{userId:$('#ban-user').value,seconds},seconds?'禁言设置已生效':'已解除禁言'))closeModal();
});
$('#title-input').addEventListener('input',()=>$('#title-input').dataset.dirty='true');
$('#title-form').addEventListener('submit',async event=>{
  event.preventDefault();if(await act('settings',{title:$('#title-input').value.trim()},'活动名称已保存'))delete $('#title-input').dataset.dirty;
});

function showLogin(message=''){
  client.stopped=true;client.stopStream();client.setConnection('paused');
  $('#login-view').hidden=false;$('#admin-main').hidden=true;$('#logout').hidden=true;
  $('#network-banner').hidden=true;$('#login-error').hidden=!message;$('#login-error').textContent=message;
}
function showAdmin(){
  client.stopped=false;$('#login-view').hidden=true;$('#admin-main').hidden=false;$('#logout').hidden=false;
  $('#admin-password').value='';render();
}
async function login(password){
  const attempt=++authAttempt;
  $('#login-button').disabled=true;$('#login-error').hidden=true;client.stopped=false;
  try{await client.login(password,$('#remember-admin').checked);if(attempt===authAttempt)showAdmin();}
  catch(error){if(attempt===authAttempt)showLogin(errorMessage(error));}
  finally{if(attempt===authAttempt)$('#login-button').disabled=false;password='';}
}
$('#login-form').addEventListener('submit',async event=>{event.preventDefault();let password=$('#admin-password').value;$('#admin-password').value='';await login(password);password='';});
$('#logout').addEventListener('click',async()=>{
  ++authAttempt;
  client.stopped=true;client.stopStream();
  try{await client.api('/api/admin/logout',{method:'POST',body:'{}'});showLogin();toast('已退出现场控制台');}
  catch(error){toast(errorMessage(error));client.stopped=false;client.resume();}
});
async function autoLogin(){
  const attempt=++authAttempt;
  try{client.stopped=false;await client.start();if(attempt===authAttempt)showAdmin();}
  catch(error){if(attempt===authAttempt)showLogin(error.status===401?'':errorMessage(error));}
}
liveControls=initAdminLive(client,{act,confirm});
let key=new URLSearchParams(location.hash.slice(1)).get('key')||new URLSearchParams(location.search).get('key')||'';
if(location.hash||location.search)history.replaceState(null,'',location.pathname);
if(key){const password=key;key='';login(password);}
else autoLogin();

