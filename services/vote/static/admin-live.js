import {$,$$,node,button,toast,dateText,errorMessage,openModal,closeModal} from './ui.js?v=9';
import {initAdminAwards} from './admin-awards.js?v=10';
import {finaleTime} from './finale.js?v=9';
import {EGG_LEVELS, DEFAULT_EGG_THRESHOLDS, eggRanges, eggArtworkCount, hasEggArtwork, applyEggArtwork} from './egg-art.js?v=11';

const MODE_NAMES={vote:'投票 / 导师砸蛋',standby:'全场待机',opening:'片头曲循环',mentor_result:'导师鸡蛋揭晓',raffle:'小旦口游泳抽奖',awards:'颁奖典礼',finale:'片尾曲星空'};
const NICK_NAMES={active:'可展示',approved:'已通过',pending:'待审核',rejected:'已退回',unset:'未设置',legacy:'需更新格式'};
const finite=(value,min,max)=>Math.min(max,Math.max(min,Number(value)||0));
const timeLabel=seconds=>{const s=Math.max(0,Math.floor(seconds||0));return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');};

export function initAdminLive(client,{act,confirm}){
  let busy=false,showSlug='',prizeSignature='',mentorSignature='',lastSettings='',roundId='';
  let players=[],playerSignature='',rosterLoading=false,rosterRequest=0,rosterAt=0;
  let selectedIds=new Set(),selectionDirty=false,selectionExpired=false,remoteSelectionSignature='';
  let audienceOffset=0,audienceTotal=0,audienceLoading=false,audienceRequest=0,audienceLoadedFor='';
  let tick=0,lastRosterPoll=0,homeMode='',workflowBusy=false;
  let previewRoster='',previewSignature='',previewLevel=0;
  let actorPack=null,packLoading=false,packRequest=0;
  const live=()=>client.state?.live||{};
  const raffle=()=>live().raffle;
  const finale=()=>live().finale||{};
  const prizes=()=>live().prizes||[];
  const chosenPrize=()=>prizes().find(p=>p.id===$('#raffle-prize-select').value);
  const hasLive=()=>Boolean(client.state?.live);
  const canAct=()=>client.live&&!busy&&!workflowBusy&&hasLive();
  const activePanel=()=>!$('#admin-main').hidden;
  const context=()=>({slug:client.showSlug||client.state?.show?.slug||'default',epoch:client.contextEpoch,roundId});
  const sameContext=token=>token.slug===(client.showSlug||client.state?.show?.slug||'default')&&token.epoch===client.contextEpoch;
  const sameRound=token=>sameContext(token)&&token.roundId===roundId&&raffle()?.status==='running';
  const awardControls=initAdminAwards(client,{act,confirm,canAct});
  const ruleLabel=p=>p?.rankingBias===undefined?'沿用旧概率梯度':Number(p.rankingBias)===0?'完全等概率':Number(p.rankingBias)===100?'严格取前 '+p.winnerCount+' 名':'排名倾向 '+Number(p.rankingBias)+' / 100';

  function setBusy(value){busy=value;availability();renderPlayers();}
  function availability(){
    const ready=canAct(),round=raffle(),running=round?.status==='running';
    $$('[data-scene], [data-scene-tab]').forEach(b=>b.disabled=!ready);
    ['#raffle-start','#edit-raffle-prize','#delete-raffle-prize'].forEach(sel=>$(sel).disabled=!ready||!chosenPrize()||(running&&(sel==='#raffle-start'||chosenPrize()?.id===round.prizeId)));
    $('#raffle-finish').disabled=!ready||!running;
    $('#save-raffle-selected').disabled=!ready||!running||!selectionDirty;
    $('#save-and-finish-raffle').disabled=!ready||!running||!selectionDirty;
    $('#raffle-prize-select').disabled=!ready||running;
    $('#clear-raffle-selected').disabled=!ready||!running;
    $('#finale-play').disabled=!ready||live().mode!=='finale'||Boolean(finale().requestedPlaying??finale().playing);
    $('#finale-pause').disabled=!ready||live().mode!=='finale'||!(finale().requestedPlaying??finale().playing);
    $('#finale-reset').disabled=!ready||live().mode!=='finale';
    $('#finale-prepare').disabled=!ready||running;
    $('#finale-seek-form button').disabled=!ready||live().mode!=='finale';
    const audio=live().audio||{},audioBusy=Boolean(audio.requestedPlaying||audio.playing||audio.fadeUntil);
    $('#audio-start').disabled=!ready||audioBusy;
    $('#audio-fade-stop').disabled=!ready||!audioBusy;
    $('#audio-stop').disabled=!ready||!audioBusy;
    $('#audio-volume').disabled=!ready;
    $('#mentor-result-select').disabled=!ready||running;
    $('#mentor-result-form button').disabled=!ready||running||!$('#mentor-result-select').value;
    $('#inspect-actor-pack').disabled=!ready||packLoading;
    $('#apply-actor-pack').disabled=!ready||packLoading||!actorPack?.ready||actorPack.revision!==client.state?.revision;
    if(actorPack?.ready&&actorPack.revision!==client.state?.revision)$('#actor-pack-status').textContent='现场状态已更新，请点击「导入决赛海报与谢幕图」重新检查后再导入。';
    $('#audience-previous').disabled=audienceLoading||audienceOffset===0;
    $('#audience-next').disabled=audienceLoading||audienceOffset+50>=audienceTotal;
    $('#refresh-audience').disabled=audienceLoading||!client.live;
    $$('[data-review]', $('#audience-list')).forEach(b=>b.disabled=!ready);
    awardControls.availability();
  }
  function render(){
    if(!client.state)return;
    const slug=client.showSlug||client.state.show?.slug||'default';
    if(slug!==showSlug){
      showSlug=slug;homeMode='';prizeSignature='';mentorSignature='';lastSettings='';roundId='';players=[];
      previewRoster='';previewSignature='';previewLevel=0;$('#egg-preview-select').replaceChildren();
      actorPack=null;packLoading=false;++packRequest;$('#actor-pack-panel').hidden=true;$('#actor-pack-matches').replaceChildren();
      playerSignature='';selectedIds.clear();selectionDirty=false;selectionExpired=false;audienceOffset=0;audienceTotal=0;audienceLoadedFor='';
      ++audienceRequest;++rosterRequest;audienceLoading=false;rosterLoading=false;
      $('#raffle-prize-form').hidden=true;delete $('#finale-settings-form').dataset.dirty;delete $('#egg-threshold-form').dataset.dirty;
      $('#audience-list').replaceChildren();$('#audience-count').textContent='切到此页时加载观众名单。';
    }
    $('#open-stage-screen').href='/s/'+encodeURIComponent(slug)+'/screen';
    $('#inspect-actor-pack').hidden=slug!=='show-e13d592d';
    const mode=live().mode||'vote';
    $('#live-mode-status').textContent=hasLive()?'当前：'+(MODE_NAMES[mode]||mode)+(mode==='awards'?' · 大屏跟随后台':' · 手机与大屏跟随后台'):'当前服务器尚未启用现场互动，请更新后端后重试。';
    $$('[data-scene]').forEach(b=>{b.classList.toggle('is-current',b.dataset.scene===mode);b.setAttribute('aria-pressed',String(b.dataset.scene===mode));});
    $('[data-scene-tab="raffle"]').classList.toggle('is-current',mode==='raffle');
    renderMentors();renderPrizes();renderRound();renderFinale();renderAudio();renderHome();awardControls.render();availability();
    if(!$('#panel-audience').hidden&&audienceLoadedFor!==showSlug&&!audienceLoading&&hasLive())loadAudience();
  }
  function renderHome(){
    const mode=live().mode||'vote',c=(client.state?.contestants||[]).find(item=>item.id===client.state?.currentId);
    $('#live-home').dataset.mode=mode;
    $('#home-mentor').hidden=!(client.state?.contestants||[]).some(item=>item.role==='mentor');
    $('#live-home-status').textContent=hasLive()?'当前环节：'+(MODE_NAMES[mode]||mode):'等待现场连接';
    const scene=mode+(mode==='vote'?':'+(c?.id||''):'');
    if(homeMode!==scene){
      homeMode=scene;
      $('#home-mentor').open=mode==='mentor_result'||(mode==='vote'&&c?.role==='mentor');
      $('#home-raffle').open=mode==='raffle';
      $('#home-finale').open=mode==='finale';
    }
    $('#home-mentor-status').textContent=c?.role==='mentor'?c.name+' · '+(c.published?'鸡蛋数已公布':'准备揭晓鸡蛋数'):'选择导师，一键锁票并揭晓';
    $('#home-finale .fine-print').textContent='大屏首次点击“启用现场音频”后，再点击「全场播放」。手机跟随固定片尾视频实际播放，从第一拍同步。';
    $('#home-finale-status').textContent=mode==='finale'?$('#finale-playing-status').textContent:'固定片尾媒体已就绪';
    $('#raffle-participants-panel').hidden=!raffle();
  }
  function renderMentors(){
    const mentors=(client.state?.contestants||[]).filter(c=>c.role==='mentor');
    const signature=JSON.stringify([client.state.currentId,mentors.map(c=>[c.id,c.name,c.published,c.voting])]);
    if(signature!==mentorSignature){
      mentorSignature=signature;const select=$('#mentor-result-select'),previous=select.value;
      select.replaceChildren(new Option('请选择导师',''));
      mentors.forEach(c=>select.add(new Option(c.name+(c.published?' · 已公布':' · 尚未公布'),c.id)));
      if(mentors.some(c=>c.id===client.state.currentId))select.value=client.state.currentId;
      else if(mentors.some(c=>c.id===previous))select.value=previous;
    }
    if(!$('#egg-threshold-form').dataset.dirty)$('#egg-thresholds').value=(live().eggThresholds||DEFAULT_EGG_THRESHOLDS).join(',');
    renderEggPreview(mentors);
  }
  function renderEggPreview(mentors=(client.state?.contestants||[]).filter(c=>c.role==='mentor')){
    const select=$('#egg-preview-select'),roster=JSON.stringify(mentors.map(c=>[c.id,c.name]));
    if(roster!==previewRoster){
      previewRoster=roster;const previous=select.value;select.replaceChildren();
      mentors.forEach(c=>select.add(new Option(c.name,c.id)));
      if(mentors.some(c=>c.id===previous))select.value=previous;
      else if(mentors.some(c=>c.id===client.state?.currentId))select.value=client.state.currentId;
    }
    const actor=mentors.find(c=>c.id===select.value);
    select.disabled=!actor;$('#egg-preview-content').hidden=!actor;
    if(!actor){$('#egg-preview-status').textContent='将演员身份设为导师后，可在这里检查谢幕效果。';previewSignature='';return;}
    const levelCount=eggArtworkCount(actor),ranges=eggRanges(live().eggThresholds,levelCount),artwork=hasEggArtwork(actor);
    previewLevel=Math.min(previewLevel,levelCount-1);
    const signature=JSON.stringify([showSlug,actor.id,actor.name,actor.posterUrl,actor.eggVariants,ranges,previewLevel]);
    if(signature===previewSignature)return;previewSignature=signature;
    $('#egg-preview-status').textContent=artwork?levelCount+' 档素材已就绪 · 完整构图展示':'尚未配置状态图 · 当前预览完整原海报';
    $('#egg-preview-name').textContent=actor.name;
    $('#egg-preview-stage').dataset.eggLevel=String(previewLevel);
    $('#egg-preview-amount').textContent=ranges[previewLevel].minimum===null?'—':ranges[previewLevel].minimum.toLocaleString('zh-CN');
    $('#egg-preview-label').textContent=EGG_LEVELS[previewLevel].label+' · '+ranges[previewLevel].label;
    applyEggArtwork($('#egg-preview-image'),actor,previewLevel);
    const grid=$('#egg-variant-grid');grid.replaceChildren();grid.setAttribute('aria-label',levelCount+' 档谢幕画面');
    EGG_LEVELS.slice(0,levelCount).forEach((level,index)=>{
      const card=node('button','egg-variant-card'+(index===previewLevel?' is-selected':''));
      card.type='button';card.dataset.local='';card.dataset.eggLevel=String(index);
      card.setAttribute('aria-pressed',String(index===previewLevel));
      card.setAttribute('aria-label','预览 '+actor.name+' · '+level.label+' · '+ranges[index].label);
      const picture=node('img');picture.loading='lazy';applyEggArtwork(picture,actor,index);
      card.append(picture,node('strong','',level.label),node('span','',ranges[index].label));
      card.addEventListener('click',()=>{previewLevel=index;renderEggPreview();$('#egg-variant-grid [data-egg-level="'+index+'"]').focus();});grid.append(card);
    });
  }
  function previewActor(id){
    const actor=(client.state?.contestants||[]).find(c=>c.id===id&&c.role==='mentor');if(!actor)return;
    $('[data-tab="live"]').click();$('#egg-preview-select').value=id;previewLevel=0;renderEggPreview();
    $('#egg-preview-select').focus();$('#egg-preview-heading').scrollIntoView?.({behavior:'smooth',block:'start'});
  }
  async function inspectActorPack(){
    if(!canAct()||packLoading||showSlug!=='show-e13d592d')return;
    const token=context(),request=++packRequest;actorPack=null;packLoading=true;
    $('#actor-pack-panel').hidden=false;$('#actor-pack-matches').replaceChildren();
    $('#actor-pack-status').textContent='正在按姓名核对本场演员与全部海报…';availability();
    try{
      const pack=await client.api('/api/admin/actor-packs/finals-2026');
      if(request!==packRequest||!sameContext(token))return;
      actorPack=pack;$('#actor-pack-heading').textContent=pack.title||'决赛海报导入检查';
      $('#actor-pack-status').textContent=pack.ready?'已逐一匹配 '+pack.matchedCount+' 位演员，每位包含完整海报与谢幕状态图。现有票数保持不变。'+packThresholdNote(pack):'匹配 '+pack.matchedCount+' / '+pack.actorCount+' 位演员，请先处理下列问题再导入。';
      const list=$('#actor-pack-matches');
      for(const actor of pack.actors||[]){
        const row=node('div','actor-pack-match');
        row.append(node('strong','',actor.name),node('span','',actor.roleChanges?'选手 → 导师':'导师 · 保持'),node('small','',actor.variantCount+' 档素材'));
        list.append(row);
      }
      for(const issue of pack.issues||[])list.append(node('p','actor-pack-issue',(issue.name?issue.name+'：':'')+issue.message));
    }catch(error){if(request===packRequest&&sameContext(token))$('#actor-pack-status').textContent=errorMessage(error);}
    finally{if(request===packRequest){packLoading=false;availability();}}
  }
  $('#inspect-actor-pack').addEventListener('click',inspectActorPack);
  $('#close-actor-pack').addEventListener('click',()=>{$('#actor-pack-panel').hidden=true;});
  function packThresholdNote(pack){
    const change=pack.eggThresholds;
    return change?.changed?' 原默认梯度 '+change.before.join(' / ')+' 将升级为 '+change.after.join(' / ')+'。':
      change?' 当前梯度 '+change.before.join(' / ')+' 保持不变。':'';
  }
  $('#apply-actor-pack').addEventListener('click',()=>{
    if(!canAct()||!actorPack?.ready||actorPack.revision!==client.state?.revision)return;
    const pack=actorPack,token=context();
    confirm('导入 '+pack.matchedCount+' 位决赛演员的海报？','将逐一配置海报和谢幕状态图，并将这些演员设为导师。现有投票、票数、顺序及现场状态保持不变；导师之后送出的鸡蛋不可撤回。'+packThresholdNote(pack),async()=>{
      if(!sameContext(token)||actorPack!==pack||pack.revision!==client.state?.revision){toast('场次或现场状态已更新，请重新检查导入名单。');return;}
      const applyButton=$('#apply-actor-pack');applyButton.textContent='正在处理全部海报，请稍候…';
      $('#actor-pack-status').textContent='正在保存完整海报与谢幕状态图，完成后会自动更新演员。';
      try{
        if(await act('apply_actor_pack',{packId:'finals-2026',migrateRoles:true},'决赛海报和谢幕状态图已全部导入')){
          actorPack=null;$('#actor-pack-panel').hidden=true;renderEggPreview();
        }
      }finally{
        applyButton.textContent='确认导入海报与谢幕状态';
        if(sameContext(token)&&actorPack===pack){$('#actor-pack-status').textContent='本次导入尚未确认完成，请重新检查名单与素材状态。';availability();}
      }
    });
  });
  function renderPrizes(){
    const list=prizes(),signature=JSON.stringify(list);
    if(signature!==prizeSignature){
      prizeSignature=signature;const select=$('#raffle-prize-select'),previous=select.value;
      select.replaceChildren();if(!list.length)select.add(new Option('还没有奖种',''));
      list.forEach(p=>select.add(new Option(p.name+' · '+p.winnerCount+' 人',p.id)));
      if(list.some(p=>p.id===previous))select.value=previous;
      else if(list.some(p=>p.id===raffle()?.prizeId))select.value=raffle().prizeId;
    }
    if(raffle()?.status==='running'&&list.some(p=>p.id===raffle().prizeId))$('#raffle-prize-select').value=raffle().prizeId;
    const p=raffle()?.status==='running'?raffle().prize||chosenPrize():chosenPrize();
    $('#raffle-prize-summary').textContent=p?p.name+' · '+p.duration+' 秒 · '+p.winnerCount+' 个名额 · '+ruleLabel(p)+(p.description?'\n'+p.description:''):'先设置一个奖种，再开启比赛。';
  }
  function renderRound(){
    const round=raffle(),nextId=round?.roundId||round?.id||'';
    if(nextId!==roundId){
      roundId=nextId;players=[];playerSignature='';rosterAt=0;selectedIds=new Set(round?.selectedUserIds||[]);selectionDirty=false;selectionExpired=false;
      remoteSelectionSignature=JSON.stringify(round?.selectedUserIds||[]);
      ++rosterRequest;rosterLoading=false;
      if(roundId&&round?.status==='running'&&hasLive())loadRoster();
    }
    if(round?.status==='finished'&&selectionDirty){
      const saved=new Set(round.selectedUserIds||[]);
      selectionExpired=saved.size!==selectedIds.size||[...selectedIds].some(id=>!saved.has(id));
      selectedIds=saved;selectionDirty=false;
    }
    const incoming=JSON.stringify(round?.selectedUserIds||[]);
    if(incoming!==remoteSelectionSignature){
      if(!selectionDirty)selectedIds=new Set(round?.selectedUserIds||[]);
      else $('#raffle-selection-hint').textContent='另一位管理员更新了指定名单。当前保留你的勾选；保存会替换服务器名单，请先核对。';
      remoteSelectionSignature=incoming;
    }
    const winners=$('#raffle-winners'),signature=JSON.stringify([nextId,round?.winners]);
    if(winners.dataset.signature!==signature){
      winners.dataset.signature=signature;winners.replaceChildren();
      if(round?.status==='finished'){
        if(!round.winners?.length)winners.append(node('p','fine-print','本轮没有符合条件的获奖者。'));
        for(const [index,winner] of (round.winners||[]).entries()){
          const item=node('div','raffle-winner');item.append(node('span','',String(index+1).padStart(2,'0')+' · '),node('strong','',winner.username||'现场的观众'));winners.append(item);
        }
      }
    }
    renderPlayers();renderTime();
  }
  async function loadRoster(){
    if(rosterLoading||!roundId||!client.live)return;
    rosterLoading=true;const request=++rosterRequest,context=showSlug,id=roundId;
    try{
      const data=await client.api('/api/admin/raffle/players');
      if(request===rosterRequest&&showSlug===context&&roundId===id)acceptRoster(data);
    }catch(error){if(request===rosterRequest)$('#raffle-selection-hint').textContent='名单暂未同步：'+errorMessage(error);}
    finally{if(request===rosterRequest)rosterLoading=false;}
  }
  function acceptRoster(data){
    if((data?.roundId||data?.id)!==roundId)return;
    if(data.streamId!==client.state?.streamId||data.revision!==client.state?.revision||data.serverTime<rosterAt)return;
    rosterAt=data.serverTime;
    players=Array.isArray(data.activePlayers)?data.activePlayers:[];
    if(!selectionDirty&&Array.isArray(data.selectedUserIds))selectedIds=new Set(data.selectedUserIds);
    renderPlayers();availability();
  }
  function renderPlayers(force=false){
    const round=raffle(),running=round?.status==='running',query=$('#raffle-player-search').value.trim().toLocaleLowerCase();
    const onlyActive=$('#raffle-active-only').checked;
    $('#raffle-player-count').textContent=players.length+' 人 · 活跃 '+players.filter(p=>p.active).length;
    $('#raffle-selected-count').textContent='已'+(selectionDirty?'勾选':'指定')+' '+selectedIds.size+' 人';
    if(!selectionDirty)$('#raffle-selection-hint').textContent=running?'指定名单已与服务器同步。勾选后需点击「保存指定名单」。':selectionExpired?'本轮已开奖，未保存的勾选没有生效。已显示本轮实际指定名单。':round?.status==='finished'?'本轮已结束，显示已保存的指定名单。':'只可在本轮进行中修改指定名单。';
    const signature=JSON.stringify([players,[...selectedIds],query,onlyActive,running,busy,workflowBusy,client.live]);
    if(!force&&signature===playerSignature)return;playerSignature=signature;
    const list=$('#raffle-player-list');list.replaceChildren();
    const farthest=Math.max(1,...players.map(p=>Number(p.progress)||0));
    const visible=players.filter(p=>(!query||String(p.username||'').toLocaleLowerCase().includes(query))&&(!onlyActive||p.active));
    if(!visible.length){list.append(node('div','empty-card',roundId?'暂无符合条件的玩家。':'开场后，这里会出现参与者。'));return;}
    for(const p of visible){
      const row=node('label','raffle-player'+(selectedIds.has(p.id)?' is-selected':'')+(p.active?'':' is-inactive'));
      const check=node('input');check.type='checkbox';check.checked=selectedIds.has(p.id);
      check.disabled=!canAct()||!running||(!p.active&&!check.checked);
      check.setAttribute('aria-label','指定 '+(p.username||'现场的观众')+' 获奖');
      check.addEventListener('change',()=>{
        const limit=round.prize?.winnerCount||prizes().find(item=>item.id===round.prizeId)?.winnerCount||50;
        if(check.checked&&selectedIds.size>=limit){check.checked=false;toast('指定人数不能超过本轮 '+limit+' 个获奖名额。');return;}
        if(check.checked)selectedIds.add(p.id);else selectedIds.delete(p.id);
        selectionDirty=true;$('#raffle-selection-hint').textContent='勾选尚未保存，点击「保存指定名单」后生效。';renderPlayers(true);availability();
      });
      const info=node('span');info.append(node('strong','',p.username||'现场的观众'),node('small','',(p.active?'活跃':'暂未活动')+' · '+String(p.id).slice(-8)));
      const progress=node('div','swim-progress'),bar=node('span');bar.style.width=finite(Number(p.progress)/farthest*100,0,100)+'%';progress.append(bar);info.append(progress);
      row.append(check,info,node('span','progress-number',String(Math.max(0,Number(p.progress)||0))+' m'));list.append(row);
    }
  }
  function renderFinale(){
    const f=finale(),settings=[f.auto,f.bpm,f.rhythm,f.hue,f.saturation,f.density,f.speed,f.offsetMs];
    const signature=JSON.stringify(settings);
    if(signature!==lastSettings&&!$('#finale-settings-form').dataset.dirty){
      lastSettings=signature;
      const values={auto:String(f.auto!==false),bpm:f.bpm||120,rhythm:f.rhythm||'straight',hue:f.hue??220,saturation:f.saturation??70,density:f.density??70,speed:f.speed??1,offset:f.offsetMs??0};
      Object.entries(values).forEach(([key,value])=>$('#finale-'+key).value=value);renderRanges();
    }
    renderTime();
  }
  function renderAudio(){
    const audio=live().audio||{};
    const value=Math.round(Math.max(0,Math.min(1,Number(audio.volume??.8)))*100);
    if(!$('#audio-volume').matches(':active')&&!$('#audio-volume').dataset.dirty)$('#audio-volume').value=String(value/100);
    $('#audio-volume-value').textContent=value+'%';
    const fading=Number(audio.fadeUntil)>client.now();
    const status=fading?'正在减弱停止':audio.playing?'正在播放':audio.requestedPlaying?'等待大屏播放':Number(audio.position)>0?'已停止':'已停止';
    $('#audio-status').textContent=status;
    $('#audio-status').className='badge '+(audio.playing?'open':'pending');
  }
  function renderRanges(){
    ['hue','saturation','density','speed'].forEach(key=>$('#finale-'+key+'-value').textContent=$('#finale-'+key).value+({hue:'°',saturation:'%',speed:'×'}[key]||''));
    const automatic=$('#finale-auto').value==='true';
    ['bpm','rhythm','hue'].forEach(key=>$('#finale-'+key).disabled=automatic);
    $('#finale-auto-hint').textContent=automatic?'自动模式使用这首歌的实测鼓点与分段配色：大色浪交替覆盖屏幕，全场共用音乐时间。BPM、节奏型、主色由歌曲控制；饱和度、密度、流速仍可调整。音画偏移每次可微调 20 毫秒，保存后全场生效。':'手动模式按设定 BPM、节奏型和主色编排星海。演出过程中修改后点击「应用到全场」即可同步；切回自动可恢复本曲鼓点与分段配色。';
  }
  function renderTime(){
    const now=client.now(),r=raffle(),p=r?.prize||prizes().find(item=>item.id===r?.prizeId);
    $('#raffle-round-status').textContent=!r?'尚未开始抽奖':r.status==='running'?(p?.name||'本轮抽奖')+' · 剩余 '+timeLabel(((r.endsAt||now)-now)/1000)+' · 已参与 '+(r.participants??players.length)+' 人':(p?.name||'本轮抽奖')+' · 已结束，'+(r.winners?.length||0)+' 人获奖';
    const f=finale(),position=finaleTime(f,now);
    const stale=Boolean(f.clockStale)||(f.clockSource==='screen'&&Number(f.screenSeenAt)>0&&now-f.screenSeenAt>8000);
    $('#finale-playing-status').textContent=stale?'大屏时钟暂时中断':f.playing?'正在播放':f.requestedPlaying?'等待大屏播放 / 缓冲':f.position>0?'已暂停':'准备播放';
    $('#finale-playing-status').className='badge '+(!stale&&f.playing?'open':'pending');
    $('#finale-time').textContent=timeLabel(position);
    $('#home-raffle-status').textContent=$('#raffle-round-status').textContent;
    $('#home-finale-status').textContent=live().mode==='finale'?$('#finale-playing-status').textContent+' · '+timeLabel(position):'固定片尾媒体已就绪';
    renderAudio();
  }
  function reloadAudience(){++audienceRequest;audienceLoading=false;loadAudience();}
  async function loadAudience(){
    if(audienceLoading||!client.live||!hasLive())return;
    audienceLoading=true;availability();const request=++audienceRequest,context=showSlug;
    $('#audience-count').textContent='正在读取观众名单…';
    const query=new URLSearchParams({offset:String(audienceOffset),limit:'50',q:$('#audience-search').value.trim()});
    if($('#audience-active').checked)query.set('active','true');
    try{
      const data=await client.api('/api/admin/audience?'+query);
      if(request!==audienceRequest||showSlug!==context)return;
      audienceTotal=Number(data.total||0);audienceLoadedFor=context;
      $('#audience-count').textContent='共 '+audienceTotal+' 位'+($('#audience-active').checked?'活跃':'')+'观众 · 只加载当前页，点击刷新获取最新昵称。';
      $('#audience-page').textContent='第 '+(Math.floor(audienceOffset/50)+1)+' / '+Math.max(1,Math.ceil(audienceTotal/50))+' 页';
      const list=$('#audience-list');list.replaceChildren();
      if(!data.users?.length)list.append(node('div','empty-card','还没有符合条件的观众。'));
      for(const user of data.users||[]){
        const row=node('article','audience-card'),info=node('div'),heading=node('h3','',user.username||'尚未设置昵称');
        heading.append(node('span','badge '+(user.nicknameStatus==='active'?'approved':user.nicknameStatus||'pending'),NICK_NAMES[user.nicknameStatus]||'待审核'));
        if(user.active)heading.append(node('span','badge online','活跃'));
        info.append(heading,node('p','',String(user.id).slice(-8)+(user.lastSeenAt?' · 最近活动 '+dateText(user.lastSeenAt):'')));
        if(user.nicknameReason)info.append(node('p','',user.nicknameReason));
        const actions=node('div','audience-actions');
        if(user.username&&!['active','approved','legacy','unset'].includes(user.nicknameStatus)){
          const approve=button('通过','button compact',async()=>{if(await act('nickname_review',{userId:user.id,decision:'approve'},'昵称已通过'))reloadAudience();});approve.dataset.review='approve';actions.append(approve);
        }
        if(user.username&&user.nicknameStatus!=='rejected'){
          const reject=button('退回昵称','button compact danger',()=>{
            $('#nickname-review-user').value=user.id;$('#nickname-review-target').textContent=user.username+' · '+String(user.id).slice(-8);
            $('#nickname-review-reason').value='';openModal($('#nickname-review-dialog'));
          });reject.dataset.review='reject';actions.append(reject);
        }
        row.append(info,actions);list.append(row);
      }
    }catch(error){if(request===audienceRequest)$('#audience-count').textContent='读取失败：'+errorMessage(error);}
    finally{if(request===audienceRequest){audienceLoading=false;availability();}}
  }
  function editPrize(prize=null){
    $('#raffle-editor-title').textContent=prize?'编辑奖种':'创建新奖种';
    $('#raffle-prize-id').value=prize?.id||'';$('#raffle-prize-name').value=prize?.name||'';
    $('#raffle-prize-description').value=prize?.description||'';$('#raffle-duration').value=prize?.duration||45;
    $('#raffle-winner-count').value=prize?.winnerCount||3;
    $('#raffle-ranking-bias').value=prize?.rankingBias??50;
    $('#raffle-legacy-hint').hidden=!(prize&&prize.rankingBias===undefined);renderBias();
    $('#raffle-prize-error').hidden=true;$('#raffle-prize-form').hidden=false;$('#raffle-prize-name').focus();
  }
  function renderBias(){
    const value=Number($('#raffle-ranking-bias').value),count=Number($('#raffle-winner-count').value)||1;
    const label=value===0?'完全等概率':value===100?'严格取前 '+count+' 名':'偏向领先者 · '+value+' / 100';
    $('#raffle-ranking-bias-value').textContent=value+' / 100';
    $('#raffle-ranking-bias').setAttribute('aria-valuetext',label);
    $('#raffle-ranking-bias-help').textContent=value===0?'每位参与者的抽取机会相同，游动进度不影响概率。':value===100?'按服务器确认的进度取前 '+count+' 名；同分时先加入者优先。已指定者先占用名额。':'滑条越向右，领先者越容易中奖；每位参与者仍有机会。同分参与者机会相同，已指定者先占用名额。';
  }
  $('#raffle-ranking-bias').addEventListener('input',renderBias);
  $('#raffle-winner-count').addEventListener('input',renderBias);
  async function goMode(mode){
    if(!canAct())return;
    const perform=()=>act('live_mode',{mode},'全场已切换：'+MODE_NAMES[mode]);
    if(raffle()?.status==='running'&&mode!=='raffle'){toast('请先结束本轮抽奖，再切换全场画面。');$('#home-raffle').open=true;$('#home-raffle').scrollIntoView?.({behavior:'smooth',block:'start'});}
    else await perform();
  }
  $$('[data-scene]').forEach(b=>b.addEventListener('click',()=>goMode(b.dataset.scene)));
  $('[data-scene-tab="raffle"]').addEventListener('click',()=>{$('#home-raffle').open=true;$('#home-raffle').scrollIntoView?.({behavior:'smooth',block:'start'});});
  $('#mentor-result-select').addEventListener('change',availability);
  $('#egg-preview-select').addEventListener('change',()=>{previewLevel=0;renderEggPreview();});
  $('#mentor-result-form').addEventListener('submit',event=>{
    event.preventDefault();const c=(client.state?.contestants||[]).find(item=>item.id===$('#mentor-result-select').value&&item.role==='mentor');if(!c)return;
    if(!canAct()||raffle()?.status==='running')return;const token=context(),actorId=client.state.currentId;
    confirm('公布 '+c.name+' 的鸡蛋数？','这会锁定导师投票、公布获得的鸡蛋数，并将全场切换到谢幕画面。',async()=>{
      const target=()=>(client.state?.contestants||[]).find(item=>item.id===c.id);
      const stillCurrent=()=>sameContext(token)&&client.state.currentId===actorId&&target()?.role==='mentor'&&raffle()?.status!=='running';
      if(!stillCurrent()){toast('场次或当前演员已改变，请重新选择导师。');return;}
      if(target().voting!=='locked'&&!await act('lock',{contestantId:c.id},'导师投票已锁定'))return;
      if(!stillCurrent())return;
      if(!target().published&&!await act('publish',{contestantIds:[c.id],visible:true},'导师鸡蛋数已公布'))return;
      if(!stillCurrent())return;
      await act('live_mode',{mode:'mentor_result',contestantId:c.id},'导师谢幕已在大屏展示');
    });
  });
  $('#egg-thresholds').addEventListener('input',()=>$('#egg-threshold-form').dataset.dirty='true');
  $('#egg-threshold-form').addEventListener('submit',async event=>{
    event.preventDefault();const values=$('#egg-thresholds').value.split(/[,，\s]+/).filter(Boolean).map(Number);
    if(values.length<1||values.length>8||values.some((v,i)=>!Number.isSafeInteger(v)||v<1||v>1000000||(i&&v<=values[i-1]))){toast('请填写 1–8 个递增的正整数，用逗号分隔。');return;}
    if(await act('live_settings',{eggThresholds:values},'鸡蛋画面梯度已更新')){delete $('#egg-threshold-form').dataset.dirty;renderMentors();}
  });
  $('#raffle-prize-select').addEventListener('change',()=>{renderPrizes();availability();});
  $('#new-raffle-prize').addEventListener('click',()=>editPrize());
  $('#edit-raffle-prize').addEventListener('click',()=>{if(chosenPrize())editPrize(chosenPrize());});
  $('#cancel-raffle-prize').addEventListener('click',()=>$('#raffle-prize-form').hidden=true);
  $('#raffle-prize-form').addEventListener('submit',async event=>{
    event.preventDefault();const error=$('#raffle-prize-error');error.hidden=true;
    const duration=Number($('#raffle-duration').value),winnerCount=Number($('#raffle-winner-count').value);
    const rankingBias=Number($('#raffle-ranking-bias').value);
    if(!Number.isFinite(rankingBias)||rankingBias<0||rankingBias>100){error.textContent='请把抽取倾向设为 0–100。';error.hidden=false;return;}
    if(!Number.isInteger(duration)||duration<10||duration>600||!Number.isInteger(winnerCount)||winnerCount<1||winnerCount>50){error.textContent='游玩时长为 10–600 秒整数，获奖人数为 1–50 人。';error.hidden=false;return;}
    const prize={name:$('#raffle-prize-name').value.trim(),description:$('#raffle-prize-description').value.trim(),duration,winnerCount,rankingBias};
    const id=$('#raffle-prize-id').value;if(id)prize.id=id;
    const known=new Set(prizes().map(p=>p.id));
    if(await act('raffle_prize',{prize},'奖种已保存')){
      $('#raffle-prize-form').hidden=true;
      const saved=id||prizes().find(p=>!known.has(p.id))?.id;if(saved)$('#raffle-prize-select').value=saved;
      renderPrizes();availability();
    }
  });
  $('#delete-raffle-prize').addEventListener('click',()=>{const p=chosenPrize();if(p)confirm('删除 '+p.name+'？','已结束的抽奖记录仍保留，删除后不能再为此奖种开新一轮。',()=>act('raffle_delete_prize',{prizeId:p.id},'奖种已删除'));});
  $('#raffle-start').addEventListener('click',()=>{const p=chosenPrize();if(p)confirm('开始「'+p.name+'」？','手机和大屏将切换到游泳抽奖。时长 '+p.duration+' 秒，抽取 '+p.winnerCount+' 位获奖者；点击确认后立即计时。',()=>act('raffle_start',{prizeId:p.id},'本轮抽奖已开始'));});
  function confirmDraw(){
    if(!canAct()||raffle()?.status!=='running')return;
    const token=context(),pending=selectionDirty,ids=[...selectedIds];
    const wording=pending?'将先保存当前勾选的 '+ids.length+' 位指定获奖者，再立即开奖。':'使用已保存的指定名单立即开奖。';
    confirm(pending?'保存勾选并立即开奖？':'立即结束并开奖？',wording+' 其余名额按「'+ruleLabel(raffle().prize||chosenPrize())+'」抽取；以服务器已确认进度为准，开奖后无法修改。',async()=>{
      if(!sameRound(token)){toast('本轮状态已改变，请同步后核对。');return;}
      workflowBusy=true;availability();renderPlayers();
      try{
        const drawn=await act('raffle_finish',pending?{userIds:ids}:{},'本轮已结束，获奖结果已同步到全场');
        if(drawn&&sameContext(token)&&token.roundId===roundId){
          selectionDirty=false;selectedIds=new Set(raffle()?.selectedUserIds||ids);
        }
      }finally{workflowBusy=false;renderRound();availability();}
    });
  }
  $('#raffle-finish').addEventListener('click',confirmDraw);
  $('#save-and-finish-raffle').addEventListener('click',confirmDraw);
  $('#raffle-player-search').addEventListener('input',()=>renderPlayers());
  $('#raffle-active-only').addEventListener('change',()=>renderPlayers());
  $('#clear-raffle-selected').addEventListener('click',()=>{selectedIds.clear();selectionDirty=true;renderPlayers();availability();});
  $('#save-raffle-selected').addEventListener('click',async()=>{
    if(!canAct()||raffle()?.status!=='running')return;const token=context();
    if(await act('raffle_select',{userIds:[...selectedIds]},'指定获奖名单已保存，开奖时生效')&&sameRound(token)){selectionDirty=false;renderRound();availability();}
  });
  $('#finale-prepare').addEventListener('click',()=>goMode('finale'));
  $('#finale-play').addEventListener('click',()=>act('finale_transport',{command:'play'},'播放指令已发送，手机将跟随固定片尾起播'));
  $('#finale-pause').addEventListener('click',()=>act('finale_transport',{command:'pause'},'片尾曲已暂停'));
  $('#finale-reset').addEventListener('click',()=>confirm('让片尾曲回到开头？','播放将暂停，手机星空和大屏视频都回到起点。',()=>act('finale_transport',{command:'reset'},'片尾曲已回到开头')));
  $('#finale-seek-form').addEventListener('submit',async event=>{event.preventDefault();const position=Number($('#finale-seek').value);if(Number.isFinite(position)&&position>=0&&position<=3600)await act('finale_transport',{command:'seek',position},'播放位置已同步');});
  $('#audio-start').addEventListener('click',()=>act('audio_transport',{command:'start'},'开场音乐已开始播放'));
  $('#audio-fade-stop').addEventListener('click',()=>act('audio_transport',{command:'fade_stop'},'开场音乐将在 3 秒内减弱停止'));
  $('#audio-stop').addEventListener('click',()=>act('audio_transport',{command:'stop'},'开场音乐已立刻停止'));
  $('#audio-volume').addEventListener('input',()=>{$('#audio-volume').dataset.dirty='true';$('#audio-volume-value').textContent=Math.round(Number($('#audio-volume').value)*100)+'%';});
  $('#audio-volume').addEventListener('change',async()=>{const value=Number($('#audio-volume').value);if(await act('audio_transport',{command:'volume',volume:value},'音量已调整'))delete $('#audio-volume').dataset.dirty;});
  $('#finale-settings-form').addEventListener('input',()=>{$('#finale-settings-form').dataset.dirty='true';renderRanges();});
  $('#finale-settings-form').addEventListener('change',()=>{$('#finale-settings-form').dataset.dirty='true';renderRanges();});
  $$('[data-finale-offset]').forEach(button=>button.addEventListener('click',()=>{
    $('#finale-offset').value=finite(Number($('#finale-offset').value)+Number(button.dataset.finaleOffset),-60000,60000);
    $('#finale-settings-form').dataset.dirty='true';renderRanges();
  }));
  $('#finale-settings-form').addEventListener('submit',async event=>{
    event.preventDefault();const settings={auto:$('#finale-auto').value==='true',bpm:Number($('#finale-bpm').value),rhythm:$('#finale-rhythm').value,hue:Number($('#finale-hue').value),saturation:Number($('#finale-saturation').value),density:Number($('#finale-density').value),speed:Number($('#finale-speed').value),offsetMs:Number($('#finale-offset').value)};
    if(await act('finale_settings',{settings},'星空参数已同步到全场')){delete $('#finale-settings-form').dataset.dirty;lastSettings='';renderFinale();}
  });
  $('#refresh-audience').addEventListener('click',loadAudience);
  $('#audience-search-form').addEventListener('submit',event=>{event.preventDefault();audienceOffset=0;loadAudience();});
  $('#audience-active').addEventListener('change',()=>{audienceOffset=0;loadAudience();});
  $('#audience-previous').addEventListener('click',()=>{audienceOffset=Math.max(0,audienceOffset-50);loadAudience();});
  $('#audience-next').addEventListener('click',()=>{audienceOffset+=50;loadAudience();});
  $('#nickname-review-form').addEventListener('submit',async event=>{
    event.preventDefault();const reason=$('#nickname-review-reason').value.trim();if(!reason){toast('请填写退回原因。');return;}
    if(await act('nickname_review',{userId:$('#nickname-review-user').value,decision:'reject',reason},'昵称已退回，观众会收到重新设置提示')){closeModal();reloadAudience();}
  });
  $$('[data-tab]').forEach(b=>b.addEventListener('click',()=>{
    if(b.dataset.tab==='audience'&&hasLive())loadAudience();
    if(b.dataset.tab==='live'&&raffle()?.status==='running')loadRoster();
  }));
  client.addEventListener('raffle_admin',event=>acceptRoster(event.detail));
  client.addEventListener('connection',()=>{availability();if(client.live&&hasLive()&&activePanel()&&raffle()?.status==='running')loadRoster();});
  function startTicker(){
    if(tick)return;
    tick=setInterval(()=>{
      if(document.hidden||client.stopped)return;
      if(activePanel())renderTime();
      // SSE is authoritative. Only polling fallback fetches the complete admin roster.
      if(client.connection==='polling'&&activePanel()&&raffle()?.status==='running'&&Date.now()-lastRosterPoll>=5000){lastRosterPoll=Date.now();loadRoster();}
    },1000);
  }
  startTicker();
  window.addEventListener('pagehide',()=>{clearInterval(tick);tick=0;});
  window.addEventListener('pageshow',startTicker);
  return {render,setBusy,previewActor};
}
