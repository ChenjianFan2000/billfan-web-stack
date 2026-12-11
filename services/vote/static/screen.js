import {VoteClient, requestId} from './api.js?v=8';
import {Starfield, finaleTime, loadFinaleCues} from './finale.js?v=8';
import {applyPortrait} from './portrait.js?v=8';
import {eggLevel, hasEggArtwork, applyEggArtwork} from './egg-art.js?v=8';

const $ = selector => document.querySelector(selector);
const make = (tag, className = '', text) => {const e=document.createElement(tag);e.className=className;if(text!==undefined)e.textContent=String(text);return e;};
const clamp = (n,a,b) => Math.min(b,Math.max(a,Number(n)||0));
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const client = new VoteClient();
const clockSourceId = requestId();
const frame = $('#projector-frame');
const video = $('#local-video');
const stars = new Starfield($('#screen-stars'));
let activeScene='',noticeTimer,booting=false,bootTimer,bootAttempts=0;
let localUrl='',mediaWaiting=false,playPending=false,clockEnabled=false,clockInFlight=false,lastClockAt=0;
let appliedFinaleRevision=null,appliedFinaleShow='',lastMediaControl='',resultKey='',resultActorId='',scoreFrame=0;
let raffleId='',winnerKey='',winnerPage=-1,winnersSince=0,performerKey='';
let clockClaiming=false,clockOptOut=false,lastClaimAt=0,clockPending=false,clockTimer=0,lastClockSignature='',clockShow='',clockRetryAt=0;
const swimmers=new Map();

function notice(message,duration=5000){clearTimeout(noticeTimer);$('#screen-notice').textContent=message;$('#screen-notice').hidden=false;noticeTimer=setTimeout(()=>{$('#screen-notice').hidden=true;},duration);}
function imageUrl(value,fallback='/assets/mascot-jump.jpg'){
  if(!value)return fallback;
  try{const u=new URL(value,location.origin);return u.origin===location.origin&&/^https?:$/.test(u.protocol)?u.href:fallback;}catch{return fallback;}
}
function setImage(element,value,fallback){const next=imageUrl(value,fallback);if(element.getAttribute('src')!==next)element.setAttribute('src',next);}
function replay(element,className){
  if(reduced||!element)return;
  element.classList.remove(className);void element.offsetWidth;element.classList.add(className);
}
function actor(){return client.state?.contestants?.find(c=>c.id===client.state?.currentId)||null;}
function live(){return client.state?.live||{};}
function setScene(name){
  if(name===activeScene)return;
  for(const section of document.querySelectorAll('.scene'))section.hidden=section.id!=='scene-'+name;
  frame.dataset.scene=name;activeScene=name;replay($('#scene-'+name),'scene-enter');
  if(name==='finale'){stars.start();appliedFinaleRevision=null;if(localUrl&&!clockOptOut&&!clockEnabled)claimClock(false,{automatic:true});}
  else{stars.stop();video.pause();$('#media-blocked').hidden=true;appliedFinaleRevision=null;}
  winnerKey='';winnerPage=-1;
}
function render(){
  const state=client.state;if(!state)return;
  if(clockShow!==client.showSlug){clockShow=client.showSlug;clockEnabled=false;lastClaimAt=0;lastClockSignature='';$('#screen-clock').checked=false;if(localUrl&&!clockOptOut)claimClock(false,{automatic:true});}
  $('#event-title').textContent=state.title||state.show?.title||'旦口喜剧现场';
  $('#admin-link').href='/admin'+(client.showSlug?'?show='+encodeURIComponent(client.showSlug):'');
  const mode=live().mode||'vote';
  const scene=mode==='vote'?(actor()?'performer':'standby'):mode==='mentor_result'?'result':mode;
  setScene(['standby','performer','result','raffle','finale'].includes(scene)?scene:'standby');
  if(activeScene==='performer')renderPerformer();
  if(activeScene==='result')renderResult();
  if(activeScene==='raffle')renderRaffle();
  if(activeScene==='finale')renderFinale();
}
function renderPerformer(){
  const current=actor();if(!current)return;
  const nextKey=[current.id,current.posterUrl].join(':');
  if(nextKey!==performerKey){performerKey=nextKey;replay($('#scene-performer'),'actor-arriving');}
  $('#screen-performer-name').textContent=current.name;
  $('#screen-performer-name').classList.toggle('long-name',Array.from(current.name||'').length>6);
  $('#screen-performer-group').textContent=current.group||'';
  $('#screen-role').textContent=current.role==='mentor'?'导师':'选手';
  $('#screen-number').textContent='NO. '+String((Number(current.order)||0)+1).padStart(2,'0');
  $('#screen-performer-instruction').textContent=current.role==='mentor'?'喜欢这场表演？让手机里的鸡蛋飞起来！':'把这一票，送给你的快乐。';
  $('#screen-vote-status').classList.toggle('is-open',current.voting==='open');
  $('#screen-vote-status').textContent=({open:current.role==='mentor'?'手机砸蛋通道已开启':'手机投票通道已开启',locked:'本轮已锁票',pending:'精彩正在发生 · 等待开票'})[current.voting]||'请欣赏表演';
  setImage($('#screen-poster'),current.posterUrl);
  setImage($('#performer-backdrop'),current.posterUrl);
  $('#screen-poster').alt=current.name+'的完整演出海报';
  $('#screen-poster').style.objectPosition='center';
}
function countTo(target){
  cancelAnimationFrame(scoreFrame);const element=$('#egg-count');
  const previous=Number(element.textContent.replace(/,/g,''))||0;const start=performance.now();
  if(reduced){element.textContent=target.toLocaleString('zh-CN');return;}
  const draw=now=>{const fraction=clamp((now-start)/1700,0,1);const value=Math.round(previous+(target-previous)*(1-Math.pow(1-fraction,3)));element.textContent=value.toLocaleString('zh-CN');if(fraction<1)scoreFrame=requestAnimationFrame(draw);};
  scoreFrame=requestAnimationFrame(draw);
}
function renderResult(){
  const current=client.state.contestants?.find(c=>c.id===live().resultContestantId)||actor();
  if(!current){
    cancelAnimationFrame(scoreFrame);resultKey='';resultActorId='';
    $('#result-name').textContent='等待导师结果';$('#result-waiting').hidden=false;$('#egg-count').textContent='—';
    $('#result-artwork').hidden=true;$('#comic-performer').hidden=true;$('#result-level-badge').hidden=true;
    $('#egg-level-title').textContent='快乐已经送达，即将为你揭晓。';return;
  }
  $('#result-name').textContent=current.name;
  $('#result-name').classList.toggle('long-name',Array.from(current.name||'').length>10);
  const published=current.published&&current.votes!==null&&current.votes!==undefined;
  $('#result-waiting').hidden=published;
  const count=published?Math.max(0,Number(current.votes)||0):0;
  const {grade,level,label,caption}=eggLevel(count,live().eggThresholds);
  const artwork=hasEggArtwork(current);
  const key=JSON.stringify([client.showSlug,client.state.streamId,current.id,current.name,count,published,grade,level,current.posterUrl,current.portraitUrl,current.posterFace,current.eggVariants]);
  if(key===resultKey)return;resultKey=key;
  const actorKey=[client.showSlug,current.id].join(':');
  if(resultActorId!==actorKey){resultActorId=actorKey;$('#egg-count').textContent='0';}
  frame.dataset.eggLevel=String(level);frame.style.setProperty('--egg-heat',String(44-grade*2));if(published)countTo(count);else{$('#egg-count').textContent='—';cancelAnimationFrame(scoreFrame);}
  $('#egg-level-title').textContent=published?caption:'快乐已经送达，即将为你揭晓。';
  $('#result-level-badge').textContent=label;$('#result-level-badge').hidden=!published;
  $('#result-artwork').hidden=!artwork;$('#comic-performer').hidden=artwork;
  if(artwork){
    applyEggArtwork($('#result-art-image'),current,level);
    $('#result-art-label').textContent=published?label:'等待揭晓';
    $('#result-art-name').textContent=current.name;
    replay($('#result-artwork'),'art-reveal');
  }
  applyPortrait($('#result-face'),current);
  const environment=$('#egg-environment');environment.replaceChildren();
  if(!published||!count||artwork)return;
  // Every splat belongs to the clipped torso, so none can land in the scenery.
  // The number is represented by the counter; cap decoration for distant readability.
  const amount=Math.min(count,24,3+grade*6);
  for(let i=0;i<amount;i++){
    const splat=make('i','body-splat landed-egg');
    splat.style.left=(7+(i*31)%65)+'%';splat.style.top=(8+(i*23)%67)+'%';
    splat.style.setProperty('--turn',((i*37)%95-40)+'deg');
    splat.style.setProperty('--delay',(.48+i*.075)+'s');
    environment.append(splat);
  }
  replay($('#comic-performer'),'takes-hit');
}
function renderRaffle(){
  const round=live().raffle;
  if(!round){$('#raffle-title').textContent='下一份幸运，即将出发';$('#raffle-description').textContent='准备好你的小旦口，等待主持人开始。';$('#raffle-players').textContent='等待后台开始抽奖';$('#winner-overlay').hidden=true;return;}
  const id=round.id||round.roundId;
  if(id!==raffleId){raffleId=id;swimmers.clear();$('#swim-course').replaceChildren();winnerKey='';winnerPage=-1;}
  $('#raffle-title').textContent=round.prize?.name||'小旦口，向前游！';
  const bias=Number(round.prize?.rankingBias);
  $('#raffle-description').textContent=round.prize?.description||(bias===0?'加入这一轮，每个人都有同等的中奖机会。':bias===100?'尽情向前游，按已确认进度取前几名。':'摇动手机向前游，越靠前越有机会得到幸运。');
  $('#raffle-players').textContent=`${Number(round.participants)||0} 位小旦口正在现场`;
  $('#winner-overlay').hidden=round.status!=='finished';
  if(round.status==='finished'){renderWinners(round);return;}
  const peers=(round.peers||[]).slice(0,8);const ids=new Set(peers.map(p=>p.id));
  for(const [id,item] of swimmers)if(!ids.has(id)){item.remove();swimmers.delete(id);}
  const maximum=Math.max(25,...peers.map(p=>(Number(p.progress)||0)*1.12));
  const course=$('#swim-course');course.style.setProperty('--swimmer-size',peers.length>6?'3.3cqw':'4.5cqw');
  peers.forEach((peer,index)=>{
    let item=swimmers.get(peer.id);
    if(!item){
      item=make('div','swimmer');item.append(make('span','swimmer-bubbles','° ○'));
      const img=make('img');img.src='/assets/mascot-jump.jpg';img.alt='';item.append(img);
      const label=make('span','swimmer-label');label.append(make('span','',peer.username||'现场观众'),make('b',''));item.append(label);
      item.style.setProperty('--delay',(-index*.21)+'s');course.append(item);swimmers.set(peer.id,item);
    }
    const advanced=Number(peer.progress)>Number(item.dataset.progress||0);
    if(advanced)replay(item,'is-advancing');item.dataset.progress=String(Number(peer.progress)||0);
    item.style.left=(2+clamp(peer.progress/maximum,0,1)*80)+'%';
    item.style.top=(index*90/Math.max(1,peers.length))+'%';
    item.querySelector('.swimmer-label span').textContent=peer.username||'现场观众';item.querySelector('b').textContent=String(Number(peer.progress)||0);
  });
  updateCountdown();
}
function renderWinners(round){
  const winners=round.winners||[];const key=(round.id||round.roundId)+':'+winners.map(w=>w.id+':'+w.username).join('|');
  if(key!==winnerKey){winnerKey=key;winnerPage=-1;winnersSince=Date.now();}
  const pageSize=24;const pages=Math.max(1,Math.ceil(winners.length/pageSize));
  const page=Math.floor((Date.now()-winnersSince)/11000)%pages;
  if(page===winnerPage)return;winnerPage=page;
  $('#winner-title').textContent=winners.length?'幸运，接住了！':'这次幸运，还在路上';
  $('#winner-prize-name').textContent=round.prize?.name||'现场幸运奖';
  const grid=$('#winner-grid');grid.replaceChildren();
  const selected=winners.slice(page*pageSize,(page+1)*pageSize);
  grid.dataset.density=selected.length===1?'single':selected.length>6?'many':'normal';
  grid.classList.toggle('crowd',selected.length>12);
  grid.style.setProperty('--columns',String(selected.length<=3?Math.max(1,selected.length):selected.length<=6?3:selected.length<=12?4:6));
  selected.forEach((winner,index)=>{
    const card=make('article','winner-card');card.style.setProperty('--delay',(Math.min(index,8)*.1)+'s');
    const img=make('img');img.src='/assets/mascot-jump.jpg';img.alt='小旦口接住礼物';
    const parcel=make('span','prize-parcel');parcel.setAttribute('aria-hidden','true');card.append(img,parcel,make('h3','',winner.username||'现场观众'),make('p','',`幸运获奖者 · ${Number(winner.progress)||0} 次有效前进`));grid.append(card);
  });
  if(!selected.length)grid.append(make('p','','本轮没有符合条件的参与者，请等待下一轮。'));
  $('.winner-footer').textContent=winners.length?(pages>1?`第 ${page+1} / ${pages} 页 · 共 ${winners.length} 位幸运观众 · `:'')+'结束后到台侧领取':'下一轮，再一起迎接幸运。';
  const confetti=$('#winner-confetti');confetti.replaceChildren();
  if(winners.length)for(let i=0;i<50;i++){const piece=make('i','confetti-piece');piece.style.left=((i*43)%100)+'%';piece.style.setProperty('--delay',(-i*.18)+'s');piece.style.setProperty('--static-top',((i*13)%100)+'%');piece.style.setProperty('--color',['#e65a36','#f1b945','#fbe8a8','#a03d29','#d88d57'][i%5]);confetti.append(piece);}
}
function updateCountdown(){
  if(activeScene!=='raffle')return;const round=live().raffle;if(!round){$('#raffle-seconds').textContent='—';return;}
  const remaining=Math.max(0,Math.ceil(((Number(round.endsAt)||0)-client.now())/1000));
  const next=round.status==='finished'?'✓':String(remaining),counter=$('#raffle-seconds');
  if(counter.textContent!==next){counter.textContent=next;if(remaining<=10&&round.status==='running')replay(counter,'countdown-tick');}
  $('.raffle-timer').classList.toggle('is-ending',round.status==='running'&&remaining<=10);
  $('#raffle-timer-label').textContent=round.status==='finished'?'幸运已揭晓':remaining?'秒后揭晓':'正在揭晓';
  if(round.status==='finished')renderWinners(round);
}
function desiredPlaying(finale=live().finale||{}){return finale.requestedPlaying??finale.playing;}
function renderFinale(){
  const finale=live().finale||{};stars.update(finale,()=>client.now());
  const opening=!desiredPlaying(finale)&&Number(finale.position||0)<.1;
  frame.dataset.playing=String(!opening&&!!localUrl);
  $('#finale-intro').hidden=!!localUrl&&!opening;
  video.hidden=!localUrl||opening;
  $('#media-paused').hidden=opening||desiredPlaying(finale)||!localUrl;
  $('#media-paused').textContent=video.ended?'歌曲已播放完毕':'已暂停 · 等待后台继续';
  $('#finale-wait').textContent=opening?'抬起手机，让我们成为同一片星空。':!localUrl?'星空已经点亮，等待投影电脑加载 MV。':'让我们成为同一片星空。';
  syncVideo();
}
function showMediaProblem(title,copy,buttonText='点击继续播放'){
  $('#media-blocked-title').textContent=title;$('#media-blocked-copy').textContent=copy;$('#resume-media').textContent=buttonText;$('#media-blocked').hidden=false;
}
function showUnreadableMedia(){
  showMediaProblem('这段 MV 暂时无法播放','请在电脑上确认视频可播放，优先使用 H.264 视频 / AAC 音频的 MP4，然后重新选择。','重新选择 MV');
}
function seekVideo(position){
  if(!Number.isFinite(video.duration)||video.readyState<1){video.dataset.pendingSeek=String(position);return;}
  const target=clamp(position,0,Math.max(0,video.duration-.01));
  if(Math.abs(video.currentTime-target)>.12)try{video.currentTime=target;}catch{/* Metadata is not ready yet; loadedmetadata will retry. */}
}
async function playVideo(){
  if(playPending||!localUrl||document.hidden||!client.live)return;
  const context=client.showSlug,source=localUrl;
  playPending=true;mediaWaiting=true;
  try{
    await video.play();
    if(context!==client.showSlug||source!==localUrl)return;
    $('#media-blocked').hidden=true;
    if(document.hidden||!client.live||activeScene!=='finale'||!desiredPlaying())video.pause();
  }catch(error){
    if(context===client.showSlug&&source===localUrl&&activeScene==='finale'&&desiredPlaying()&&error?.name!=='AbortError'){
      if(video.error||error?.name==='NotSupportedError')showUnreadableMedia();
      else if(error?.name==='NotAllowedError')showMediaProblem('点击一次，让 MV 开始播放','浏览器需要一次本机点击才能开启有声播放。此后将继续跟随后台。');
      else showMediaProblem('MV 播放暂时中断','请重试播放；若仍无法继续，请检查本机视频文件并重新选择。','重试播放');
    }
  }finally{playPending=false;}
}
function syncVideo(){
  if(activeScene!=='finale'||document.hidden){video.pause();return;}
  // Returning from a hidden tab must await the new authoritative snapshot.
  if(!client.live)return;
  const finale=live().finale||{};const shouldPlay=!!desiredPlaying(finale);
  if(!localUrl){if(shouldPlay)showMediaProblem('请先选择本机 MV','文件只在这台电脑读取，不会上传服务器。选择完成后即可跟随后台播放。','选择本机 MV');else $('#media-blocked').hidden=true;return;}
  const signature=`${client.showSlug}:${finale.revision}`;
  const newCommand=lastMediaControl!==signature||appliedFinaleRevision!==finale.revision||appliedFinaleShow!==client.showSlug;
  if(newCommand){
    appliedFinaleRevision=finale.revision;appliedFinaleShow=client.showSlug;lastMediaControl=signature;
    seekVideo(finaleTime(finale,client.now()));
  }else if(!clockEnabled&&shouldPlay&&!mediaWaiting&&video.readyState>=3&&Math.abs(video.currentTime-finaleTime(finale,client.now()))>2){seekVideo(finaleTime(finale,client.now()));}
  if(!shouldPlay){video.pause();$('#media-blocked').hidden=true;return;}
  if(video.ended&&!newCommand)return;
  if(video.paused)playVideo();
}
function actualMediaPlaying(){
  return !!desiredPlaying()&&!video.paused&&!video.ended&&!video.seeking&&!mediaWaiting&&video.readyState>=3&&!document.hidden;
}
function scheduleClock(delay){
  clearTimeout(clockTimer);clockTimer=setTimeout(()=>sendClock(true),Math.max(0,delay));
}
async function sendClock(force=false){
  if(!clockEnabled||activeScene!=='finale')return;
  if(force)clockPending=true;
  if(clockInFlight)return;
  const finale=live().finale||{};if(!Number.isInteger(finale.revision))return;
  // Scheduled/retried reports re-sample both the playhead and its calibrated time.
  const body={sourceId:clockSourceId,ended:video.ended,revision:finale.revision,position:Number(video.currentTime)||0,sampledAt:client.now(),playing:actualMediaPlaying()};
  const signature=[body.revision,body.playing,body.ended].join(':');
  const urgent=force||clockPending,minimum=urgent?(signature!==lastClockSignature?160:720):2000;
  const elapsed=Date.now()-lastClockAt;
  if(elapsed<minimum){if(urgent)scheduleClock(minimum-elapsed+5);return;}
  clearTimeout(clockTimer);clockPending=false;lastClockAt=Date.now();lastClockSignature=signature;clockInFlight=true;
  const context=client.showSlug;
  try{
    await client.api('/api/admin/finale/clock',{method:'POST',body:JSON.stringify(body)});
  }catch(error){
    if(context!==client.showSlug||error.name==='AbortError')return;
    if(error.status===401||error.status===403){clockEnabled=false;$('#screen-clock').checked=false;$('#clock-help').textContent='管理会话已失效。本页仍可显示；请登录管理端后重新启用本机 MV 同步。';notice('本机 MV 同步需要有效的管理会话。');}
    else if(error.code==='clock_in_use'){clockEnabled=false;$('#screen-clock').checked=false;$('#takeover-clock').hidden=false;$('#clock-help').textContent='另一台大屏正在同步手机。如需改用本机，请明确点击“接管本机同步时钟”。';}
    else if(error.status===429){clockPending=true;}
    else if(error.status!==409)$('#clock-help').textContent='本机节奏时钟正在重连，网络恢复后会自动继续同步。';
  }finally{
    clockInFlight=false;
    if(clockPending&&clockEnabled)scheduleClock(170);
  }
}
$('#local-mv').addEventListener('change',()=>{
  const file=$('#local-mv').files?.[0];if(!file)return;
  if(file.type&&!file.type.startsWith('video/')&&!/\.(mp4|webm|mov|m4v)$/i.test(file.name)){notice('请选择可播放的视频文件，例如 MP4。');return;}
  video.pause();if(localUrl)URL.revokeObjectURL(localUrl);localUrl=URL.createObjectURL(file);video.src=localUrl;video.load();mediaWaiting=false;$('#activate-media').textContent='② 激活画面与声音';appliedFinaleRevision=null;lastMediaControl='';
  $('#local-mv-status').textContent=`已选择：${file.name}（${(file.size/1048576).toFixed(1)} MB，仅本机读取）`;
  $('#media-blocked').hidden=true;
  if(!clockOptOut)claimClock(false,{automatic:true});
  if(activeScene==='finale'&&desiredPlaying())playVideo();
  render();
});
video.addEventListener('loadedmetadata',()=>{
  if(video.dataset.pendingSeek){seekVideo(Number(video.dataset.pendingSeek));delete video.dataset.pendingSeek;}
  $('#local-mv-status').textContent+=' · '+Math.floor(video.duration/60)+':'+String(Math.floor(video.duration%60)).padStart(2,'0');
  syncVideo();
});
video.addEventListener('error',()=>{mediaWaiting=true;showUnreadableMedia();sendClock(true);});
video.addEventListener('waiting',()=>{mediaWaiting=true;sendClock(true);});
video.addEventListener('stalled',()=>{mediaWaiting=true;sendClock(true);});
video.addEventListener('playing',()=>{mediaWaiting=false;$('#media-blocked').hidden=true;sendClock(true);});
video.addEventListener('pause',()=>sendClock(true));
video.addEventListener('seeking',()=>sendClock(true));
video.addEventListener('seeked',()=>sendClock(true));
video.addEventListener('ended',()=>{$('#media-paused').textContent='歌曲已播放完毕';$('#media-paused').hidden=false;sendClock(true);});
$('#activate-media').addEventListener('click',async()=>{
  if(!localUrl){$('#local-mv').click();return;}
  if(!clockOptOut&&!clockEnabled)claimClock(false,{automatic:true});
  const prior=video.currentTime,context=client.showSlug,source=localUrl,revision=live().finale?.revision;
  try{
    await video.play();
    if(context!==client.showSlug||source!==localUrl)return;
    if(document.hidden||!client.live||activeScene!=='finale'||!desiredPlaying()){
      video.pause();
      // A newer seek/reset command wins over this delayed preview completion.
      if(revision===live().finale?.revision&&!desiredPlaying())seekVideo(prior);
    }
    notice('画面与声音已激活。后台点击播放时，大屏将自动跟随。');$('#activate-media').textContent='✓ 画面与声音已激活';
  }catch{if(context===client.showSlug&&source===localUrl)notice('视频未能播放，请检查文件格式，或使用最新版 Chrome / Edge。');}
});
$('#resume-media').addEventListener('click',()=>{if(!localUrl||video.error){$('#local-mv').click();return;}playVideo();});
async function claimClock(takeover=false,{automatic=false,renew=false}={}){
  if(clockClaiming||clockOptOut&&!takeover)return false;
  const context=client.showSlug,checkbox=$('#screen-clock');clockClaiming=true;lastClaimAt=Date.now();clockRetryAt=0;
  checkbox.disabled=true;$('#takeover-clock').disabled=true;
  try{
    await client.api('/api/admin/finale/clock-claim',{method:'POST',body:JSON.stringify({sourceId:clockSourceId,takeover})});
    if(context!==client.showSlug)return false;
    clockEnabled=true;checkbox.checked=true;if(!renew)lastClockAt=0;$('#takeover-clock').hidden=true;
    $('#clock-help').textContent='已自动同步手机：从 MV 第 0 秒直接开始；后台点击播放后，手机跟随视频实际播放、暂停和缓冲。';
    if(!renew)sendClock(true);return true;
  }catch(error){
    if(context!==client.showSlug||error.name==='AbortError')return false;
    checkbox.checked=false;clockEnabled=false;
    if(error.code==='clock_in_use'){$('#takeover-clock').hidden=false;$('#clock-help').textContent='另一台大屏正在同步手机。如需改用本机，请明确点击“接管本机同步时钟”。';}
    else if(error.status===401||error.status===403){$('#clock-help').textContent='请先点击“打开管理端”，在同一个浏览器完成登录，再点击“激活画面与声音”，即可自动同步手机。';if(!automatic)notice('请先在此浏览器登录管理端，再启用本机 MV 同步。');}
    else{clockRetryAt=Date.now()+5000;$('#clock-help').textContent='本机同步正在重连，网络恢复后将自动重试。';if(!automatic&&!renew)notice(error.message||'同步时钟未就绪，请稍后重试。');}
    return false;
  }finally{
    clockClaiming=false;checkbox.disabled=false;$('#takeover-clock').disabled=false;
    if(context!==client.showSlug&&localUrl&&!clockOptOut)claimClock(false,{automatic:true});
  }
}
$('#screen-clock').addEventListener('change',async()=>{
  if(!$('#screen-clock').checked){
    const context=client.showSlug,checkbox=$('#screen-clock');clockOptOut=true;clockEnabled=false;clockPending=false;clearTimeout(clockTimer);clockRetryAt=0;checkbox.disabled=true;
    try{
      // Let an already-sent report finish before releasing its lease.
      while(clockInFlight)await new Promise(resolve=>setTimeout(resolve,80));
      if(context!==client.showSlug)return;
      await client.api('/api/admin/finale/clock-claim',{method:'POST',body:JSON.stringify({sourceId:clockSourceId,release:true})});
      if(context!==client.showSlug)return;
      $('#clock-help').textContent='本机同步已停用，手机已从当前位置恢复使用服务器播放时钟。';
    }catch(error){
      if(context!==client.showSlug||error.name==='AbortError')return;
      if(error.code==='clock_in_use')$('#clock-help').textContent='本机已停止上报，另一台大屏正在同步手机。';
      else{checkbox.checked=true;clockEnabled=true;clockOptOut=false;notice('暂未能释放同步时钟，已保持本机同步，请稍后重试。');}
    }finally{checkbox.disabled=clockClaiming;}
    return;
  }
  clockOptOut=false;claimClock(false);
});
$('#takeover-clock').addEventListener('click',()=>{clockOptOut=false;claimClock(true);});
async function toggleFullscreen(){
  try{if(document.fullscreenElement)await document.exitFullscreen();else if(document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen();else notice('当前浏览器不支持网页全屏，请使用浏览器菜单或 F11。');}
  catch{notice('全屏未开启，请点击全屏按钮，或使用浏览器的 F11。');}
}
$('#enter-fullscreen').addEventListener('click',toggleFullscreen);$('#exit-fullscreen').addEventListener('click',toggleFullscreen);
let wakeLock;
async function keepAwake(){try{if(document.fullscreenElement&&!document.hidden&&navigator.wakeLock){wakeLock=await navigator.wakeLock.request('screen');}else if(wakeLock){await wakeLock.release();wakeLock=null;}}catch{/* Screen lock is optional; the presentation still works. */}}
document.addEventListener('fullscreenchange',keepAwake);
document.addEventListener('keydown',event=>{if(event.altKey||event.metaKey||event.ctrlKey||/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||''))return;if(event.key.toLowerCase()==='f'){event.preventDefault();toggleFullscreen();}if(event.key.toLowerCase()==='m'){event.preventDefault();$('#local-mv').click();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden){video.pause();sendClock(true);stars.stop();}else{if(activeScene==='finale')stars.start();syncVideo();keepAwake();}});
client.addEventListener('change',render);
client.addEventListener('connection',()=>{$('#screen-connection').textContent=({live:'● 已连接现场',polling:'● 兼容同步模式',offline:'○ 网络断开，正在等待恢复',reconnecting:'○ 正在重新连接',connecting:'○ 正在同步现场',paused:'○ 页面后台，暂停同步'})[client.connection]||'正在连接';if(client.live)syncVideo();});
client.addEventListener('expired',()=>boot());client.addEventListener('show-changed',()=>{resultKey='';winnerKey='';boot();});
async function boot(){
  if(booting)return;booting=true;clearTimeout(bootTimer);
  try{await client.start();bootAttempts=0;render();}
  catch(error){$('#screen-connection').textContent=error.message||'连接失败，正在重试';bootTimer=setTimeout(boot,Math.min(30000,1500*2**Math.min(bootAttempts++,4))*(.8+Math.random()*.4));}
  finally{booting=false;}
}
window.addEventListener('online',()=>{if(!client.state)boot();});
window.addEventListener('pagehide',()=>{stars.stop();video.pause();});
setInterval(()=>{
  if(document.hidden)return;updateCountdown();
  if(activeScene==='finale'){syncVideo();sendClock();}
  else if(clockEnabled&&Date.now()-lastClaimAt>4000)claimClock(false,{automatic:true,renew:true});
  if(localUrl&&!clockEnabled&&!clockOptOut&&clockRetryAt&&Date.now()>=clockRetryAt)claimClock(false,{automatic:true});
},500);
loadFinaleCues().then(data=>{if(data.title)document.title=data.title+' · 旦口现场大屏';});
boot();
