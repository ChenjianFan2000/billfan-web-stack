/* Local-only audition: no live show client, identity, control API or media upload. */
import {Starfield, loadFinaleCues, choreographyAt} from './finale.js?v=8';

const $=selector=>document.querySelector(selector);
const audio=$('#rehearsal-audio'),play=$('#rehearsal-play'),slider=$('#rehearsal-seek');
const baseSettings={auto:true,saturation:86,density:108,speed:1,offsetMs:0,playing:false};
const requestedTime=Number(new URLSearchParams(location.search).get('t')??33.5);
let position=Number.isFinite(requestedTime)?Math.max(0,requestedTime):33.5;
let cues=null,ready=false,simulationPlaying=false,simulationAnchor=0,localUrl='',fileName='';
let loadingAudio=false,playPending=false,mediaWaiting=false,mediaGeneration=0;
let frame=0,lastPaint=0,lastUi=0,destroyed=false;
const preference=window.matchMedia?.('(prefers-reduced-motion: reduce)');
let reduced=Boolean(preference?.matches);
const stars=[...document.querySelectorAll('.phone canvas')].map(canvas=>new Starfield(canvas,{mobile:true,seed:canvas.dataset.seed}));

function duration(){return localUrl&&Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:cues?.duration||183.856;}
function clampTime(value){return Math.max(0,Math.min(duration(),Number(value)||0));}
function currentTime(){
  // The actual media element is the only clock when a local song is selected.
  // Pauses, seeks, stalls and ended events cannot leave a synthetic beat running.
  return localUrl?Math.max(0,Number(audio.currentTime)||0):clampTime(position+(simulationPlaying?(performance.now()-simulationAnchor)/1000:0));
}
function isPlaying(){return localUrl?!audio.paused&&!audio.ended&&!mediaWaiting&&audio.readyState>=3:simulationPlaying;}
function timeLabel(value){const tenths=Math.max(0,Math.round(value*10)),minutes=Math.floor(tenths/600);return `${String(minutes).padStart(2,'0')}:${String(Math.floor(tenths/10)%60).padStart(2,'0')}.${tenths%10}`;}
function rgb(color){return `rgb(${color.map(v=>Math.round(v*255)).join(',')})`;}
function error(message=''){$('#rehearsal-error').textContent=message;$('#rehearsal-error').hidden=!message;}
function reportPlaybackError(cause){
  if(cause?.name==='AbortError')return;
  error(cause?.name==='NotAllowedError'?'浏览器尚未开启声音，请再次点击「播放歌曲」。':
    cause?.name==='NotSupportedError'||audio.error?.code===4?'浏览器无法解码这份音频，请重新选择 MP3 或其他可播放格式。':'音频播放中断，请重新选择文件后再试。');
}
function renderControls(){
  const active=isPlaying(),requested=localUrl&&!audio.paused&&!audio.ended;
  play.disabled=!ready||loadingAudio||playPending;
  play.textContent=!ready?'正在准备星海…':loadingAudio?'正在读取音频…':playPending?'正在开启声音…':active||requested?'Ⅱ 暂停彩排':localUrl?'▶ 播放歌曲':'▶ 播放无声预演';
  slider.disabled=!ready||loadingAudio;
  slider.max=duration();
  $('#rehearsal-reduced').setAttribute('aria-pressed',String(reduced));
  $('#rehearsal-reduced').textContent=reduced?'恢复动效':'减弱动效';
  $('#clear-audio').hidden=!localUrl;
  document.documentElement.dataset.playing=String(active);
  document.documentElement.dataset.audioSource=localUrl?'local-file':'silent-preview';
  if(localUrl){
    const state=loadingAudio?'正在读取':audio.ended?'已播放完毕':mediaWaiting?'正在缓冲，星海随声音停留':active?'正在播放':'已就绪，点击播放开启声音';
    $('#audio-status').textContent=`${fileName} · ${state}`;
  }else $('#audio-status').textContent='当前为无声预演。选择附件歌曲后，点击播放即可让原声驱动彩排。';
}
function paint(force=false){
  if(destroyed)return;
  const time=currentTime();
  if(!localUrl&&simulationPlaying&&time>=duration()){position=duration();simulationPlaying=false;renderControls();}
  const config={...baseSettings,position:time};
  for(const field of stars){
    field.reduced=reduced;
    field.update(config,()=>0);
    if(field.canvas.getBoundingClientRect().width>0)field.draw();
  }
  const now=performance.now();
  if(!force&&now-lastUi<80)return;
  lastUi=now;
  document.documentElement.dataset.playhead=time.toFixed(3);
  slider.value=time;
  $('#rehearsal-time').value=`${timeLabel(time)} / ${timeLabel(duration())}`;
  const visible=stars.filter(field=>field.canvas.getBoundingClientRect().width>0);
  const backends=new Set(visible.map(field=>field.canvas.dataset.renderer));
  const unavailable=visible.some(field=>field.renderer.backend==='canvas2d'&&!field.renderer.ctx);
  $('#renderer-status').textContent=unavailable?'画布不可用，请换浏览器':(backends.has('canvas2d')?'Canvas 2D · 兼容模式':'WebGL · 星海')+` · ${visible.length} 屏`;
  if(!cues)return;
  const cue=choreographyAt(cues,time,baseSettings);
  $('#section-name').textContent=cue.section;
  $('#palette-name').textContent=cue.palette.name;
  $('#palette-swatch').style.background=rgb(cue.palette.crest);
  $('#previous-swatch').style.background=rgb(cue.previousPalette.crest);
  $('#phrase-label').textContent=`乐句 ${Math.max(0,cue.phraseIndex+1)}`;
  $('#beat-fill').style.transform=`scaleX(${cue.beat.toFixed(3)})`;
  $('#beat-value').textContent=`${Math.round(cue.beat*100)}%`;
  document.documentElement.dataset.palette=cue.palette.name;
  document.documentElement.dataset.phrase=String(cue.phraseIndex);
  const chapters=[...document.querySelectorAll('[data-time]')];
  chapters.forEach((button,index)=>button.setAttribute('aria-current',String(time>=Number(button.dataset.time)&&(!chapters[index+1]||time<Number(chapters[index+1].dataset.time)))));
}
function animate(stamp){
  if(destroyed||document.hidden)return;
  frame=requestAnimationFrame(animate);
  if(stamp-lastPaint<(reduced?80:1000/30)-1)return;
  lastPaint=stamp;paint();
}
function resumeAnimation(){
  cancelAnimationFrame(frame);
  if(!destroyed&&!document.hidden){lastPaint=0;frame=requestAnimationFrame(animate);}
}
function pause(){
  position=currentTime();simulationPlaying=false;
  if(localUrl)audio.pause();
  renderControls();paint(true);
}
function seek(value){
  const next=clampTime(value);
  if(localUrl){
    if(loadingAudio)return;
    try{audio.currentTime=next;}catch{error('音频还未准备好，请稍后再拖动进度。');return;}
  }else{position=next;simulationAnchor=performance.now();}
  paint(true);
}
async function prepareScore(){
  cues=await loadFinaleCues();
  if(destroyed)return;
  ready=Boolean(cues.cues?.length&&cues.hits?.length);
  $('#retry-cues').hidden=ready;
  if(ready){
    for(const field of stars)field.cues=cues;
    position=clampTime(position);error();
  }else error('歌曲编排尚未载入。恢复网络后点击「重新载入编排」。');
  renderControls();paint(true);
}
play.addEventListener('click',async()=>{
  if(!ready||loadingAudio||playPending)return;
  if(isPlaying()||localUrl&&!audio.paused){pause();return;}
  if(currentTime()>=duration()-.01)seek(0);
  error();
  if(localUrl){
    const generation=mediaGeneration;
    playPending=true;renderControls();
    try{
      // This is the only audio.play() call; it is entered directly from a click.
      await audio.play();
      // An old promise must not pause a newer file that the user has since played.
      if(generation===mediaGeneration&&document.hidden)audio.pause();
    }catch(cause){if(generation===mediaGeneration)reportPlaybackError(cause);}
    finally{if(generation===mediaGeneration){playPending=false;renderControls();}}
  }else{simulationAnchor=performance.now();simulationPlaying=true;renderControls();}
});
slider.addEventListener('input',()=>seek(slider.value));
document.querySelectorAll('[data-time]').forEach(button=>button.addEventListener('click',()=>seek(button.dataset.time)));
$('#rehearsal-reduced').addEventListener('click',()=>{reduced=!reduced;renderControls();paint(true);});
preference?.addEventListener?.('change',event=>{reduced=event.matches;renderControls();paint(true);});
$('#retry-cues').addEventListener('click',prepareScore);

$('#rehearsal-audio-file').addEventListener('change',event=>{
  const file=event.target.files?.[0];if(!file)return;
  pause();++mediaGeneration;playPending=false;mediaWaiting=false;loadingAudio=true;
  const prior=localUrl;localUrl=URL.createObjectURL(file);fileName=file.name;
  audio.src=localUrl;audio.load();
  if(prior)URL.revokeObjectURL(prior);
  error();renderControls();paint(true);
});
$('#clear-audio').addEventListener('click',()=>{
  pause();++mediaGeneration;
  const prior=localUrl;localUrl='';loadingAudio=false;playPending=false;mediaWaiting=false;fileName='';
  audio.removeAttribute('src');audio.load();
  if(prior)URL.revokeObjectURL(prior);
  $('#rehearsal-audio-file').value='';position=clampTime(position);
  error();renderControls();paint(true);
});
audio.addEventListener('loadedmetadata',()=>{
  loadingAudio=false;renderControls();paint(true);
  if(cues&&Math.abs(audio.duration-cues.duration)>.6)error('这份音频的长度与本曲编排不同；选择附件的同一录音版本，才能准确对齐。');
});
audio.addEventListener('waiting',()=>{mediaWaiting=true;renderControls();paint(true);});
audio.addEventListener('stalled',()=>{if(audio.readyState<3){mediaWaiting=true;renderControls();}});
audio.addEventListener('playing',()=>{mediaWaiting=false;renderControls();});
audio.addEventListener('canplay',()=>{mediaWaiting=false;renderControls();});
for(const name of ['pause','seeked','ended'])audio.addEventListener(name,()=>{renderControls();paint(true);});
audio.addEventListener('error',()=>{loadingAudio=false;playPending=false;reportPlaybackError(audio.error);renderControls();});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){pause();cancelAnimationFrame(frame);}
  else{paint(true);resumeAnimation();}
});
window.addEventListener('resize',()=>paint(true));
window.addEventListener('pagehide',event=>{
  pause();cancelAnimationFrame(frame);
  if(event.persisted)return;
  destroyed=true;for(const field of stars)field.destroy();
  if(localUrl)URL.revokeObjectURL(localUrl);
});
window.addEventListener('pageshow',event=>{if(event.persisted)resumeAnimation();});
renderControls();prepareScore();resumeAnimation();
