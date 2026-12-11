import {VoteClient, requestId} from './api.js?v=4';
import {Starfield, finaleTime, loadFinaleCues} from './finale.js?v=6';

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
let raffleId='',winnerKey='',winnerPage=-1,winnersSince=0;
const swimmers=new Map();

function notice(message,duration=5000){clearTimeout(noticeTimer);$('#screen-notice').textContent=message;$('#screen-notice').hidden=false;noticeTimer=setTimeout(()=>{$('#screen-notice').hidden=true;},duration);}
function imageUrl(value,fallback='/assets/mascot-jump.jpg'){
  if(!value)return fallback;
  try{const u=new URL(value,location.origin);return u.origin===location.origin&&/^https?:$/.test(u.protocol)?u.href:fallback;}catch{return fallback;}
}
function setImage(element,value,fallback){const next=imageUrl(value,fallback);if(element.getAttribute('src')!==next)element.setAttribute('src',next);}
function actor(){return client.state?.contestants?.find(c=>c.id===client.state?.currentId)||null;}
function live(){return client.state?.live||{};}
function setScene(name){
  if(name===activeScene)return;
  for(const section of document.querySelectorAll('.scene'))section.hidden=section.id!=='scene-'+name;
  frame.dataset.scene=name;activeScene=name;
  if(name==='finale'){stars.start();appliedFinaleRevision=null;}
  else{stars.stop();video.pause();$('#media-blocked').hidden=true;appliedFinaleRevision=null;}
  winnerKey='';winnerPage=-1;
}
function render(){
  const state=client.state;if(!state)return;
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
  $('#screen-performer-name').textContent=current.name;
  $('#screen-performer-name').classList.toggle('long-name',Array.from(current.name||'').length>6);
  $('#screen-performer-group').textContent=current.group||'';
  $('#screen-role').textContent=current.role==='mentor'?'导师':'选手';
  $('#screen-number').textContent='NO. '+String((Number(current.order)||0)+1).padStart(2,'0');
  $('#screen-performer-instruction').textContent=current.role==='mentor'?'喜欢这场表演？让手机里的鸡蛋飞起来！':'把这一票，送给你的快乐。';
  $('#screen-vote-status').textContent=({open:current.role==='mentor'?'手机砸蛋通道已开启':'手机投票通道已开启',locked:'本轮已锁票',pending:'精彩正在发生 · 等待开票'})[current.voting]||'请欣赏表演';
  setImage($('#screen-poster'),current.posterUrl);
  setImage($('#performer-backdrop'),current.posterUrl);
  $('#screen-poster').style.objectPosition=`${clamp(current.posterFace?.x??50,0,100)}% ${clamp(current.posterFace?.y??35,0,100)}%`;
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
  if(!current){$('#result-name').textContent='等待导师结果';$('#result-waiting').hidden=false;$('#egg-count').textContent='—';return;}
  $('#result-name').textContent=current.name;
  const published=current.published&&current.votes!==null&&current.votes!==undefined;
  $('#result-waiting').hidden=published;
  const count=published?Math.max(0,Number(current.votes)||0):0;
  const thresholds=(live().eggThresholds||[10,30,60]).filter(n=>Number.isFinite(Number(n))).map(Number).sort((a,b)=>a-b);
  const grade=thresholds.filter(n=>count>=n).length;
  const level=Math.min(3,grade);
  const key=[current.id,count,published,grade,current.posterUrl,JSON.stringify(current.posterFace)].join(':');
  if(key===resultKey)return;resultKey=key;
  if(resultActorId!==current.id){resultActorId=current.id;$('#egg-count').textContent='0';}
  frame.dataset.eggLevel=String(level);frame.style.setProperty('--egg-heat',String(44-grade*2));if(published)countTo(count);else{$('#egg-count').textContent='—';cancelAnimationFrame(scoreFrame);}
  $('#egg-level-title').textContent=published?['一颗颗喜欢，全部接住。','快乐开花，鸡蛋雨来啦！','全场热爱，正在沸腾。','今晚，你是鸡蛋宇宙的中心！'][level]:'快乐已经送达，即将为你揭晓。';
  setImage($('#result-face'),current.posterUrl);
  $('#result-face').style.objectPosition=`${clamp(current.posterFace?.x??50,0,100)}% ${clamp(current.posterFace?.y??35,0,100)}%`;
  $('#result-face').style.transform=`scale(${clamp(current.posterFace?.scale??1,1,3)})`;
  const environment=$('#egg-environment');environment.replaceChildren();
  if(!published||!count)return;
  for(let i=0;i<Math.min(35,3+grade*4);i++){
    const splat=make('i','ground-splat');splat.style.left=(7+(i*29)%87)+'%';splat.style.top=(i%3===0?78+(i*5)%11:20+(i*17)%65)+'%';splat.style.setProperty('--turn',((i*37)%95-40)+'deg');splat.style.scale=String(.5+(i%4)*.24);environment.append(splat);
  }
  if(!reduced)for(let i=0;i<Math.min(20,4+grade*2);i++){
    const egg=make('i','flying-egg');egg.style.left=(60+(i*11)%24)+'%';egg.style.top=(20+(i*13)%52)+'%';egg.style.setProperty('--delay',(-i*.37)+'s');environment.append(egg);
  }
}
function renderRaffle(){
  const round=live().raffle;
  if(!round){$('#raffle-title').textContent='下一份幸运，即将出发';$('#raffle-description').textContent='准备好你的小旦口，等待主持人开始。';$('#raffle-players').textContent='等待后台开始抽奖';$('#winner-overlay').hidden=true;return;}
  const id=round.id||round.roundId;
  if(id!==raffleId){raffleId=id;swimmers.clear();$('#swim-course').replaceChildren();winnerKey='';winnerPage=-1;}
  $('#raffle-title').textContent=round.prize?.name||'小旦口，向前游！';
  $('#raffle-description').textContent=round.prize?.description||'摇动手机向前游，越靠前越有机会得到幸运。';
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
  $('.winner-footer').textContent=pages>1?`第 ${page+1} / ${pages} 页 · 共 ${winners.length} 位幸运观众 · 名单自动轮播`:'让我们把掌声，送给这些幸运的小旦口。';
  const confetti=$('#winner-confetti');confetti.replaceChildren();
  if(winners.length)for(let i=0;i<50;i++){const piece=make('i','confetti-piece');piece.style.left=((i*43)%100)+'%';piece.style.setProperty('--delay',(-i*.18)+'s');piece.style.setProperty('--static-top',((i*13)%100)+'%');piece.style.setProperty('--color',['#e65a36','#f1b945','#fbe8a8','#a03d29','#d88d57'][i%5]);confetti.append(piece);}
}
function updateCountdown(){
  if(activeScene!=='raffle')return;const round=live().raffle;if(!round){$('#raffle-seconds').textContent='—';return;}
  const remaining=Math.max(0,Math.ceil(((Number(round.endsAt)||0)-client.now())/1000));
  $('#raffle-seconds').textContent=round.status==='finished'?'✓':String(remaining);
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
  if(playPending||!localUrl||document.hidden)return;
  playPending=true;
  try{
    await video.play();$('#media-blocked').hidden=true;
    if(activeScene!=='finale'||!desiredPlaying())video.pause();
  }catch(error){
    if(activeScene==='finale'&&desiredPlaying()&&error?.name!=='AbortError'){
      if(video.error||error?.name==='NotSupportedError')showUnreadableMedia();
      else if(error?.name==='NotAllowedError')showMediaProblem('点击一次，让 MV 开始播放','浏览器需要一次本机点击才能开启有声播放。此后将继续跟随后台。');
      else showMediaProblem('MV 播放暂时中断','请重试播放；若仍无法继续，请检查本机视频文件并重新选择。','重试播放');
    }
  }finally{playPending=false;}
}
function syncVideo(){
  if(activeScene!=='finale'){video.pause();return;}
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
async function sendClock(force=false){
  if(!clockEnabled||clockInFlight||activeScene!=='finale')return;
  if(Date.now()-lastClockAt<(force?900:2000))return;
  const finale=live().finale||{};if(!Number.isInteger(finale.revision))return;
  lastClockAt=Date.now();clockInFlight=true;
  try{
    const position=Number(video.currentTime)||0;
    const sampledAt=client.now();
    await client.api('/api/admin/finale/clock',{method:'POST',body:JSON.stringify({sourceId:clockSourceId,ended:video.ended,revision:finale.revision,position,sampledAt,playing:!!desiredPlaying(finale)&&!video.paused&&!video.ended&&!video.seeking&&!mediaWaiting&&video.readyState>=3&&!document.hidden})});
  }catch(error){
    if(error.status===401||error.status===403){clockEnabled=false;$('#screen-clock').checked=false;$('#clock-help').textContent='管理会话已失效。本页仍可显示；请登录管理端后重新启用本机 MV 同步。';notice('本机 MV 同步需要有效的管理会话。');}
    else if(error.code==='clock_in_use'){clockEnabled=false;$('#screen-clock').checked=false;$('#takeover-clock').hidden=false;$('#clock-help').textContent='另一台大屏正在同步手机。如需改用本机，请明确点击“接管本机同步时钟”。';}
    else if(error.status!==409)$('#clock-help').textContent='本机节奏时钟正在重连，网络恢复后会自动继续同步。';
  }finally{clockInFlight=false;}
}
$('#local-mv').addEventListener('change',()=>{
  const file=$('#local-mv').files?.[0];if(!file)return;
  if(file.type&&!file.type.startsWith('video/')&&!/\.(mp4|webm|mov|m4v)$/i.test(file.name)){notice('请选择可播放的视频文件，例如 MP4。');return;}
  video.pause();if(localUrl)URL.revokeObjectURL(localUrl);localUrl=URL.createObjectURL(file);video.src=localUrl;video.load();mediaWaiting=false;$('#activate-media').textContent='② 激活画面与声音';appliedFinaleRevision=null;lastMediaControl='';
  $('#local-mv-status').textContent=`已选择：${file.name}（${(file.size/1048576).toFixed(1)} MB，仅本机读取）`;
  $('#media-blocked').hidden=true;
  if(activeScene==='finale'&&desiredPlaying())playVideo();
  render();
});
video.addEventListener('loadedmetadata',()=>{
  if(video.dataset.pendingSeek){seekVideo(Number(video.dataset.pendingSeek));delete video.dataset.pendingSeek;}
  $('#local-mv-status').textContent+=' · '+Math.floor(video.duration/60)+':'+String(Math.floor(video.duration%60)).padStart(2,'0');
  syncVideo();
});
video.addEventListener('error',()=>{mediaWaiting=true;showUnreadableMedia();});
video.addEventListener('waiting',()=>{mediaWaiting=true;sendClock(true);});
video.addEventListener('stalled',()=>{mediaWaiting=true;sendClock(true);});
video.addEventListener('playing',()=>{mediaWaiting=false;$('#media-blocked').hidden=true;sendClock(true);});
video.addEventListener('pause',()=>sendClock(true));
video.addEventListener('seeked',()=>sendClock(true));
video.addEventListener('ended',()=>{$('#media-paused').textContent='歌曲已播放完毕';$('#media-paused').hidden=false;sendClock(true);});
$('#activate-media').addEventListener('click',async()=>{
  if(!localUrl){$('#local-mv').click();return;}
  const prior=video.currentTime;
  try{await video.play();if(activeScene!=='finale'||!desiredPlaying()){video.pause();seekVideo(prior);}notice('画面与声音已激活。后台点击播放时，大屏将自动跟随。');$('#activate-media').textContent='✓ 画面与声音已激活';}
  catch{notice('视频未能播放，请检查文件格式，或使用最新版 Chrome / Edge。');}
});
$('#resume-media').addEventListener('click',()=>{if(!localUrl||video.error){$('#local-mv').click();return;}playVideo();});
async function claimClock(takeover=false){
  const checkbox=$('#screen-clock');checkbox.disabled=true;$('#takeover-clock').disabled=true;
  try{
    await client.api('/api/admin/finale/clock-claim',{method:'POST',body:JSON.stringify({sourceId:clockSourceId,takeover})});
    clockEnabled=true;checkbox.checked=true;lastClockAt=0;$('#takeover-clock').hidden=true;
    $('#clock-help').textContent='本机 MV 同步已启用：视频暂停或缓冲时，手机星空也会跟随暂停；每两秒同步一次时间。';sendClock(true);
  }catch(error){
    checkbox.checked=false;clockEnabled=false;
    if(error.code==='clock_in_use'){$('#takeover-clock').hidden=false;$('#clock-help').textContent='另一台大屏正在同步手机。如需改用本机，请明确点击“接管本机同步时钟”。';}
    else if(error.status===401||error.status===403){$('#clock-help').textContent='请先点击“打开管理端”，在同一个浏览器完成登录，然后回到此页勾选本机 MV 同步。';notice('请先在此浏览器登录管理端，再启用本机 MV 同步。');}
    else notice(error.message||'同步时钟未就绪，请稍后重试。');
  }finally{checkbox.disabled=false;$('#takeover-clock').disabled=false;}
}
$('#screen-clock').addEventListener('change',async()=>{
  if(!$('#screen-clock').checked){
    const checkbox=$('#screen-clock');clockEnabled=false;checkbox.disabled=true;
    try{
      // Let an already-sent report finish before releasing its lease.
      while(clockInFlight)await new Promise(resolve=>setTimeout(resolve,80));
      await client.api('/api/admin/finale/clock-claim',{method:'POST',body:JSON.stringify({sourceId:clockSourceId,release:true})});
      $('#clock-help').textContent='本机同步已停用，手机已从当前位置恢复使用服务器播放时钟。';
    }catch(error){
      if(error.code==='clock_in_use')$('#clock-help').textContent='本机已停止上报，另一台大屏正在同步手机。';
      else{checkbox.checked=true;clockEnabled=true;notice('暂未能释放同步时钟，已保持本机同步，请稍后重试。');}
    }finally{checkbox.disabled=false;}
    return;
  }
  claimClock(false);
});
$('#takeover-clock').addEventListener('click',()=>claimClock(true));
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
client.addEventListener('connection',()=>{$('#screen-connection').textContent=({live:'● 已连接现场',polling:'● 兼容同步模式',offline:'○ 网络断开，正在等待恢复',reconnecting:'○ 正在重新连接',connecting:'○ 正在同步现场',paused:'○ 页面后台，暂停同步'})[client.connection]||'正在连接';});
client.addEventListener('expired',()=>boot());client.addEventListener('show-changed',()=>{resultKey='';winnerKey='';boot();});
async function boot(){
  if(booting)return;booting=true;clearTimeout(bootTimer);
  try{await client.start();bootAttempts=0;render();}
  catch(error){$('#screen-connection').textContent=error.message||'连接失败，正在重试';bootTimer=setTimeout(boot,Math.min(30000,1500*2**Math.min(bootAttempts++,4))*(.8+Math.random()*.4));}
  finally{booting=false;}
}
window.addEventListener('online',()=>{if(!client.state)boot();});
window.addEventListener('pagehide',()=>{stars.stop();video.pause();});
setInterval(()=>{if(document.hidden)return;updateCountdown();if(activeScene==='finale'){syncVideo();sendClock();}},500);
loadFinaleCues().then(data=>{if(data.title)document.title=data.title+' · 旦口现场大屏';});
boot();
