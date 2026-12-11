/** Fixed-media screen tests. Browser codecs are represented by a small media shim. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM, VirtualConsole} from 'jsdom';

const ROOT=fileURLToPath(new URL('../../services/vote/static/',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
async function waitFor(condition,message='The screen reaches the expected state'){
  const until=Date.now()+1500;
  while(!condition()&&Date.now()<until)await pause(5);
  assert(condition(),message);
}
const fixture=()=>({title:'测试旦口',currentId:'c1',show:{slug:'default'},contestants:[{id:'c1',name:'导师甲',group:'特邀',order:0,role:'mentor',voting:'open',published:false,votes:null,posterUrl:'',posterFace:{x:50,y:28,scale:1.5}}],live:{mode:'standby',eggThresholds:[10,30,60],raffle:null,opening:{asset:'/media/opening.mp4',loop:true},audio:{asset:'/media/opening.mp3',playing:false,requestedPlaying:false,volume:.8,position:0,startedAt:0,revision:1,fadeUntil:0,sourceId:'',screenSeenAt:0},finale:{bpm:140.95,rhythm:'straight',auto:true,hue:210,saturation:75,density:80,speed:1,position:0,startedAt:Date.now(),playing:false,requestedPlaying:false,revision:1,clockSource:'server',offsetMs:0}}});
async function harness({cached=true,worker=true}={}){
  const virtualConsole=new VirtualConsole(),errors=[];virtualConsole.on('jsdomError',error=>errors.push(String(error)));
  const dom=new JSDOM(await fs.readFile(ROOT+'screen.html','utf8'),{url:'https://vote.billfan.cn/s/default/screen',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole});
  const w=dom.window,calls=[];let client;let playbackBlocked=false;let deniedClock=false;let requiresGesture=false,gestureActive=false;const unlocked=new WeakSet(),plays=[],loads=[];
  w.document.addEventListener('click',()=>{gestureActive=true;queueMicrotask(()=>{gestureActive=false;});},true);
  const media=new WeakMap();const properties=element=>{if(!media.has(element))media.set(element,{paused:true,currentTime:0,duration:12,readyState:4,ended:false,seeking:false,volume:1});return media.get(element);};
  for(const name of ['paused','currentTime','duration','readyState','ended','seeking','volume'])Object.defineProperty(w.HTMLMediaElement.prototype,name,{get(){return properties(this)[name];},set(value){properties(this)[name]=value;},configurable:true});
  w.HTMLMediaElement.prototype.play=async function(){plays.push(this.id);if(playbackBlocked||requiresGesture&&!gestureActive&&!unlocked.has(this))throw new w.DOMException('gesture required','NotAllowedError');if(gestureActive)unlocked.add(this);this.paused=false;this.dispatchEvent(new w.Event('playing'));};
  w.HTMLMediaElement.prototype.pause=function(){const wasPaused=this.paused;this.paused=true;if(!wasPaused)this.dispatchEvent(new w.Event('pause'));};
  w.HTMLMediaElement.prototype.load=function(){loads.push(this.id);Object.defineProperty(this,'error',{value:null,configurable:true});queueMicrotask(()=>this.dispatchEvent(new w.Event('loadedmetadata')));};
  w.matchMedia=()=>({matches:true});w.requestAnimationFrame=()=>1;w.cancelAnimationFrame=()=>{};w.HTMLCanvasElement.prototype.getContext=()=>({setTransform(){},fillRect(){},clearRect(){},beginPath(){},arc(){},fill(){},stroke(){},save(){},restore(){},translate(){},rotate(){},scale(){},moveTo(){},lineTo(){},closePath(){},createRadialGradient(){return {addColorStop(){}};},createLinearGradient(){return {addColorStop(){}};},fillStyle:'',globalAlpha:1});
  const assets=[{url:'/media/opening.mp4',role:'opening',kind:'video'}, {url:'/media/ending.mp4',role:'finale',kind:'video'}, {url:'/media/opening.mp3',role:'audio',kind:'audio'}].map(item=>({...item,label:item.role,version:'v1',bytes:4,available:true}));
  const manifest={version:'pack1',stage:{opening:assets[0].url,finale:assets[1].url,audio:assets[2].url},assets};
  const saved=new Map(),downloads=[];
  const assetResponse=item=>new Response('1234',{headers:{'Content-Type':item.kind==='audio'?'audio/mpeg':'video/mp4','Content-Length':'4','X-Dankou-Complete':'1','X-Dankou-Asset-Version':'v1'}});
  if(cached)for(const item of assets)saved.set(w.location.origin+item.url,assetResponse(item));
  w.caches={open:async()=>({match:async key=>saved.get(String(key))?.clone(),delete:async key=>saved.delete(String(key)),put:async(key,response)=>{const body=await response.arrayBuffer();saved.set(String(key),new Response(body,{status:response.status,headers:response.headers}));}})};
  Object.assign(w,{Response,Headers,ReadableStream});
  if(worker)Object.defineProperty(w.navigator,'serviceWorker',{value:{controller:{scriptURL:w.location.origin+'/screen-cache-sw.js'},register:async()=>({}),addEventListener(){},removeEventListener(){}}});
  let blobId=0;w.URL.createObjectURL=()=>`blob:https://vote.billfan.cn/cache-${++blobId}`;w.URL.revokeObjectURL=()=>{};
  w.fetch=async url=>{
    const path=new URL(url,w.location.origin).pathname;
    if(path==='/api/screen/assets')return Response.json(manifest);
    const item=assets.find(asset=>asset.url===path);if(item){downloads.push(path);return assetResponse(item);}
    return Response.json({version:1,duration:183.856,bpm:140.95,cues:[],beats:[]});
  };
  w.FakeVoteClient=class extends w.EventTarget{constructor(){super();client=this;this.state=fixture();this.showSlug='default';this.connection='live';this.live=true;}now(){return Date.now();}update(next){this.state={...this.state,...next};this.dispatchEvent(new w.CustomEvent('change'));}async start(){this.dispatchEvent(new w.CustomEvent('change'));this.dispatchEvent(new w.CustomEvent('connection'));}async api(path,options={}){const body=options.body?JSON.parse(options.body):null;calls.push({path,body});if(deniedClock&&path.includes('clock'))throw Object.assign(new Error('登录管理端'),{status:401});return {ok:true};}};
  const context=dom.getInternalVMContext(),cache=new Map();
  async function load(name){const clean=name.split('?')[0].replace(/^\.\//,'');if(cache.has(clean))return cache.get(clean);const source=clean==='api.js'?'export const VoteClient=globalThis.FakeVoteClient;export const requestId=()=>"screen-unique-test-id";':await fs.readFile(ROOT+clean,'utf8');const module=new vm.SourceTextModule(source,{context,identifier:clean});cache.set(clean,module);await module.link(specifier=>load(specifier));return module;}
  await(await load('screen.js')).evaluate();await pause(20);
  const changeLive=values=>{client.state.live={...client.state.live,...values};client.dispatchEvent(new w.CustomEvent('change'));};
  return {w,client,calls,errors,plays,loads,downloads,changeLive,setGestureRequired:value=>{requiresGesture=value;},close:()=>dom.window.close(),setBlocked:value=>{playbackBlocked=value;},setDenied:value=>{deniedClock=value;}};
}

test('screen follows standby, actor poster, published mentor results and capped raffle peers',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);assert.equal($('#scene-standby').hidden,false);h.changeLive({mode:'vote'});assert.equal($('#scene-performer').hidden,false);h.changeLive({mode:'mentor_result',resultContestantId:'c1'});h.client.state.contestants[0]={...h.client.state.contestants[0],published:true,votes:128};h.changeLive({});assert.equal($('#egg-count').textContent,'128');const peers=Array.from({length:200},(_,i)=>({id:'u'+i,username:'快乐的观众'+i,progress:i*2}));h.changeLive({mode:'raffle',raffle:{id:'r1',prize:{name:'快乐礼物'},status:'running',participants:200,endsAt:Date.now()+60000,peers,winners:[]}});assert.equal(h.w.document.querySelectorAll('.swimmer').length,8);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('screen uses fixed opening and ending media with no local upload control',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);assert.equal($('#local-mv'),null);assert.match($('#local-video').getAttribute('src'),/^blob:/);assert.equal($('#local-video').dataset.asset,'/media/ending.mp4');assert.match($('#opening-video').getAttribute('src'),/^blob:/);h.changeLive({mode:'opening'});await pause(20);assert.equal($('#opening-video').paused,false);assert.equal($('#opening-video').loop,true);assert.equal($('#opening-video').muted,false);assert.equal($('.opening-overlay'),null);h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});await pause(20);assert.equal($('#local-video').hidden,false);assert.equal($('#local-video').paused,false);assert.equal($('#opening-video').paused,true);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('remote audio controls start, change volume, fade and stop the fixed opening music',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);const audio=$('#stage-audio');h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2,volume:.55}});await pause(25);assert.equal(audio.paused,false);assert.equal(audio.volume,.55);h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:false,playing:true,fadeUntil:Date.now()+3000,revision:3}});await pause(30);assert(audio.volume<=.55);h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:false,playing:false,fadeUntil:0,revision:4}});await pause(20);assert.equal(audio.paused,true);assert.equal(audio.currentTime,0);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('audio autoplay rejection asks for one local activation and then resumes',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);h.setBlocked(true);h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}});await pause(25);assert.equal($('#media-blocked').hidden,false);assert.match($('#media-blocked-title').textContent,/启用现场音频/);h.setBlocked(false);$('#resume-media').click();await pause(25);assert.equal($('#media-blocked').hidden,true);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('clock still requires admin and uses the fixed ending media',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);h.setDenied(true);$('#screen-clock').checked=true;$('#screen-clock').dispatchEvent(new h.w.Event('change'));await pause(20);assert.equal($('#screen-clock').checked,false);assert.match($('#clock-help').textContent,/登录/);assert.equal($('#local-video').dataset.asset,'/media/ending.mp4');assert.match($('#local-video').src,/^blob:/);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('portrait crops use the full poster coordinates',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);h.client.state.contestants[0]={...h.client.state.contestants[0],posterUrl:'/media/posters/first.webp',posterFace:{x:52,y:20,scale:3},published:true,votes:1};h.changeLive({mode:'mentor_result',resultContestantId:'c1'});const face=$('#result-face');Object.defineProperty(face,'naturalWidth',{value:1000,configurable:true});Object.defineProperty(face,'naturalHeight',{value:1500,configurable:true});face.dispatchEvent(new h.w.Event('load'));assert.equal(face.style.width,'300%');assert.equal(face.style.height,'450%');assert.deepEqual(h.errors,[]);}finally{h.close();}
});


test('mentor result uses its complete level artwork, protects hidden counts and falls back without retry loops',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    const variants=Array.from({length:4},(_,i)=>'/media/posters/level-'+i+'.webp');
    h.client.state.contestants[0]={...h.client.state.contestants[0],posterUrl:'/media/posters/original.webp',eggVariants:variants,published:false,votes:95};
    h.changeLive({mode:'mentor_result',resultContestantId:'c1'});
    assert.equal($('#result-artwork').hidden,false);assert.equal($('#comic-performer').hidden,true);
    assert.match($('#result-art-image').src,/level-0.webp$/);assert.equal($('#egg-count').textContent,'—');
    h.client.state.contestants[0].published=true;h.client.state.contestants[0].votes=30;h.changeLive({});
    assert.match($('#result-art-image').src,/level-2.webp$/);assert.equal($('#egg-count').textContent,'30');
    assert.match($('#result-level-badge').textContent,/蛋花满身/);assert.equal($('#egg-environment').children.length,0);
    const image=$('#result-art-image');image.dispatchEvent(new h.w.Event('error'));
    assert.match(image.src,/original.webp$/);h.changeLive({});assert.match(image.src,/original.webp$/,'snapshot does not retry a broken asset');
    image.dispatchEvent(new h.w.Event('error'));assert.match(image.src,/mascot-sign.jpg$/);
    image.dispatchEvent(new h.w.Event('error'));assert.match(image.src,/mascot-sign.jpg$/);
    h.client.showSlug='next-show';h.client.update({currentId:null,contestants:[]});
    assert.equal($('#result-artwork').hidden,true);assert.equal($('#comic-performer').hidden,true);assert.equal($('#egg-count').textContent,'—');
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('projector six-image results select the new 80 and 100 tiers at the exact published counts',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    Object.assign(h.client.state.contestants[0],{eggVariants:Array.from({length:6},(_,i)=>'/media/posters/extended-'+i+'.webp'),published:false,votes:100});
    h.changeLive({mode:'mentor_result',resultContestantId:'c1',eggThresholds:[10,30,60,80,100]});
    assert.match($('#result-art-image').src,/extended-0.webp$/);assert.equal($('#egg-count').textContent,'—');
    h.client.state.contestants[0].published=true;
    for(const [count,level,label] of [[79,3,'全场蛋王'],[80,4,'蛋雨倾盆'],[99,4,'蛋雨倾盆'],[100,5,'蛋幕封神'],[500,5,'蛋幕封神']]){
      h.client.state.contestants[0].votes=count;h.changeLive({});
      assert.ok($('#result-art-image').src.endsWith('extended-'+level+'.webp'));
      assert.equal($('#result-level-badge').textContent,label);
      assert.equal($('#egg-count').textContent,String(count));
      assert.equal($('#comic-performer').hidden,true);
    }
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('an independent portrait keeps the complete subject and falls back to the configured poster crop',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    h.client.state.contestants[0]={...h.client.state.contestants[0],portraitUrl:'/media/posters/subject.webp',posterUrl:'/media/posters/poster.webp',posterFace:{x:52,y:20,scale:3},published:true,votes:5};
    h.changeLive({mode:'mentor_result',resultContestantId:'c1'});
    const image=$('#result-face');assert.match(image.src,/subject.webp$/);assert.equal(image.style.objectFit,'contain');assert.equal(image.style.width,'100%');
    image.dispatchEvent(new h.w.Event('error'));assert.match(image.src,/poster.webp$/);assert.equal(image.style.width,'300%');
    h.client.state.contestants[0].votes=6;h.changeLive({});assert.match(image.src,/poster.webp$/);
  }finally{h.close();}
});

test('renaming a revealed mentor updates the artwork caption and accessible name without changing the level',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    h.client.state.contestants[0]={...h.client.state.contestants[0],name:'原名字',published:true,votes:30,
      eggVariants:Array.from({length:4},(_,i)=>'/media/posters/rename-'+i+'.webp')};
    h.changeLive({mode:'mentor_result',resultContestantId:'c1'});
    const source=$('#result-art-image').src;
    assert.equal($('#result-art-name').textContent,'原名字');
    h.client.state.contestants[0].name='新名字';h.changeLive({});
    assert.equal($('#result-name').textContent,'新名字');
    assert.equal($('#result-art-name').textContent,'新名字');
    assert.equal($('#result-art-image').alt,'新名字 · 蛋花满身');
    assert.equal($('#result-art-image').src,source);assert.equal($('#egg-count').textContent,'30');
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});


test('standby gives the current competition title its main heading and follows renames',async()=>{
  const h=await harness();try{
    const title=h.w.document.querySelector('#standby-title');
    assert.equal(title.textContent,'测试旦口');
    h.client.update({title:'旦口喜剧大赛决赛'});
    assert.equal(title.textContent,'旦口喜剧大赛决赛');
    assert.equal(h.w.document.title,'旦口喜剧大赛决赛 · 现场大屏');
  }finally{h.close();}
});

test('awards standby follows the competition title and pauses the ending video',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});
    await pause(20);assert.equal($('#local-video').paused,false);
    h.changeLive({mode:'awards',awards:{currentId:null,currentAward:null}});
    assert.equal($('#projector-frame').dataset.scene,'awards');
    assert.equal($('#scene-awards').hidden,false);assert.equal($('#scene-finale').hidden,true);
    assert.equal($('#local-video').paused,true);assert.equal($('#opening-video').paused,true);
    assert.equal($('#awards-standby').hidden,false);assert.equal($('#award-reveal').hidden,true);
    assert.equal($('#awards-title').textContent,'测试旦口颁奖典礼');
    assert.equal($('#scene-awards').getAttribute('aria-labelledby'),'awards-title');
    h.client.update({title:'旦口喜剧大赛决赛'});
    assert.equal($('#awards-event-title').textContent,'旦口喜剧大赛决赛');
    const longTitle='旦口喜剧大赛'.repeat(12);
    h.client.update({title:longTitle});
    assert.equal($('#awards-event-title').textContent,longTitle);
    assert($('#awards-event-title').classList.contains('extra-long-title'));
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('awards reveal uses explicit award scores, escapes names and removes hidden counts',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    const award={id:'a1',name:'最佳喜剧奖 <img src=x>',showVotes:true,winners:[
      {id:'c1',name:'导师甲 <script>test</script>',posterUrl:'/media/posters/award.webp',votes:128},
      {id:'c2',name:'演员乙',posterUrl:'',votes:0}
    ]};
    const show=()=>h.changeLive({mode:'awards',awards:{currentId:award.id,currentAward:award}});
    show();
    assert.equal($('#awards-standby').hidden,true);assert.equal($('#award-reveal').hidden,false);
    assert.equal($('#scene-awards').getAttribute('aria-labelledby'),'award-name');
    assert.equal($('#award-name').textContent,award.name);assert.equal($('#award-name img'),null);
    assert.equal($('.award-winner-name').textContent,award.winners[0].name);
    assert.equal($('#award-winners script'),null);
    assert.deepEqual([...h.w.document.querySelectorAll('.award-winner-votes')].map(e=>e.textContent),['128票','0票']);
    assert.equal(h.client.state.contestants[0].published,false,'award scores do not need to publish contestant scores');
    const poster=$('.award-winner-poster');assert.match(poster.src,/award.webp$/);
    poster.dispatchEvent(new h.w.Event('error'));assert.match(poster.src,/mascot-sign.jpg$/);
    poster.dispatchEvent(new h.w.Event('error'));assert.match(poster.src,/mascot-sign.jpg$/);
    award.showVotes=false;show();
    assert.equal(h.w.document.querySelectorAll('.award-winner-votes').length,0);
    assert(!$('#award-winners').textContent.includes('128'));
    award.showVotes=true;award.winners[0].votes=null;award.winners[1].votes=undefined;show();
    assert.equal(h.w.document.querySelectorAll('.award-winner-votes').length,0,'unavailable scores never become zero');
    h.changeLive({mode:'awards',awards:{currentId:null,currentAward:null}});
    assert.equal($('#awards-standby').hidden,false);assert.equal($('#award-winners').children.length,0);
    assert.equal($('#award-name').textContent,'');assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('awards paginate the full roster and restart from page one on award and show changes',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);let clock=Date.now();h.w.Date.now=()=>clock;
    const award={id:'a1',name:'今晚每一位带来快乐的演员都值得全场最热烈掌声的特别奖',showVotes:false,
      winners:Array.from({length:50},(_,i)=>({id:'c'+i,name:'获奖演员'+i,posterUrl:'',votes:100+i}))};
    const show=()=>h.changeLive({mode:'awards',awards:{currentId:award.id,currentAward:award}});
    show();assert.equal($('#award-winners').children.length,6);
    assert.equal($('.award-winner-name').textContent,'获奖演员0');assert.match($('#award-page').textContent,/第 1 \/ 9 页.*50/);
    assert($('#award-name').classList.contains('very-long-title'));
    clock+=8000;show();assert.equal($('.award-winner-name').textContent,'获奖演员6');assert.match($('#award-page').textContent,/第 2 \/ 9 页/);
    award.winners[6].name='名字很长的双人喜剧演员组合'.repeat(3);show();
    assert.equal($('.award-winner-name').textContent,award.winners[6].name);
    assert($('.award-winner-name').classList.contains('very-long-name'));assert.match($('#award-page').textContent,/第 2 \/ 9 页/);
    clock+=56000;show();assert.equal($('#award-winners').children.length,2);
    assert.equal($('.award-winner-name').textContent,'获奖演员48');assert.match($('#award-page').textContent,/第 9 \/ 9 页/);
    award.id='a2';show();assert.equal($('.award-winner-name').textContent,'获奖演员0');assert.match($('#award-page').textContent,/第 1 \/ 9 页/);
    clock+=8000;show();assert.equal($('.award-winner-name').textContent,award.winners[6].name);
    h.client.showSlug='next-show';show();assert.equal($('.award-winner-name').textContent,'获奖演员0');
    clock+=8000;show();h.changeLive({mode:'awards',awards:{currentId:null,currentAward:null}});show();
    assert.equal($('.award-winner-name').textContent,'获奖演员0','returning from ceremony standby starts at page one');
    h.changeLive({mode:'standby'});assert.equal($('#award-winners').children.length,0);
    h.changeLive({mode:'awards',awards:{currentId:'missing',currentAward:award}});
    assert.equal($('#awards-standby').hidden,false,'a stale award cannot be displayed for a new selection');
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('one activation unlocks every media element in the same gesture and keeps requested audio playing',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);h.setGestureRequired(true);
    h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}});
    await pause(20);assert.equal($('#stage-audio').paused,true);
    $('#activate-media').click();await pause(25);
    assert.equal($('#stage-audio').paused,false);
    assert.equal($('#opening-video').paused,true);assert.equal($('#local-video').paused,true);
    assert.equal($('#media-blocked').hidden,true);
    h.changeLive({mode:'opening'});await pause(20);
    assert.equal($('#opening-video').paused,false);assert.equal($('#opening-video').muted,false);
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});await pause(20);
    assert.equal($('#opening-video').paused,true);assert.equal($('#local-video').paused,false);assert.equal($('#local-video').muted,false);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('finale retry activates the video itself and reloads a failed media source',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);h.setGestureRequired(true);
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});await pause(20);
    assert.equal($('#local-video').paused,true);assert.equal($('#media-blocked').hidden,false);
    $('#resume-media').click();await pause(20);assert.equal($('#local-video').paused,false);
    const video=$('#local-video');Object.defineProperty(video,'error',{value:{code:3},configurable:true});video.pause();video.dispatchEvent(new h.w.Event('error'));
    assert.match($('#media-blocked-title').textContent,/格式无法播放/);
    assert.match($('#media-blocked-copy').textContent,/网速提升无法修复/);
    $('#resume-media').click();await pause(20);
    assert(h.loads.includes('local-video'));assert.equal(video.paused,false);
    assert.equal($('#media-blocked').hidden,true);assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('metadata applies an earlier audio seek, and ended audio stays stopped awaiting backend acknowledgement',async()=>{
  const h=await harness();try{
    const audio=h.w.document.querySelector('#stage-audio');audio.readyState=0;audio.duration=NaN;
    h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,position:5,revision:2}});await pause(20);
    assert.equal(audio.dataset.pendingSeek,'5');audio.readyState=4;audio.duration=12;audio.dispatchEvent(new h.w.Event('loadedmetadata'));
    assert.equal(audio.currentTime,5);assert.equal(audio.dataset.pendingSeek,undefined);
    audio.currentTime=12;audio.ended=true;audio.pause();audio.dispatchEvent(new h.w.Event('ended'));
    const count=h.plays.filter(id=>id==='stage-audio').length;h.changeLive({});await pause(20);
    assert.equal(audio.paused,true);assert.equal(h.plays.filter(id=>id==='stage-audio').length,count);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('audio activation preserves an already playing track position',async()=>{
  const h=await harness();try{
    const audio=h.w.document.querySelector('#stage-audio');
    h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}});await pause(20);audio.currentTime=6;
    h.w.document.querySelector('#activate-media').click();await pause(25);
    assert.equal(audio.paused,false);assert.equal(audio.currentTime,6);assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('uncached stage media never downloads or plays on a remote cue or audio activation',async()=>{
  const h=await harness({cached:false});try{
    const $=s=>h.w.document.querySelector(s);
    h.changeLive({mode:'opening',audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}});
    $('#activate-media').click();await pause(25);
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});
    await pause(25);
    assert.deepEqual(h.downloads,[],'Scene cues and activation never start a stage-media download');
    assert.deepEqual(h.plays,[],'A media element must have a complete local file before play is attempted');
    for(const element of h.w.document.querySelectorAll('audio,video')){
      assert.equal(element.getAttribute('src'),null);assert.equal(element.dataset.cached,'false');
    }
    assert.equal($('#media-blocked').hidden,false);assert.match($('#media-blocked-copy').textContent,/缓存/);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('a browser without image-cache control never claims the whole projector is ready',async()=>{
  const h=await harness({worker:false});try{
    const status=h.w.document.querySelector('#cache-status');
    assert.equal(status.dataset.state,'partial');assert.match(status.textContent,/图片本机缓存未接管/);
    assert.doesNotMatch(status.textContent,/✓ 全部/);
    assert.match(h.w.document.querySelector('#local-video').src,/^blob:/,'Complete local media is still usable');
  }finally{h.close();}
});

test('the cache button downloads complete media once and later cues play only Blob URLs',async()=>{
  const h=await harness({cached:false});try{
    const $=s=>h.w.document.querySelector(s);
    assert.deepEqual(h.downloads,[]);
    $('#cache-assets').click();
    await waitFor(()=>$('#cache-status').dataset.state==='ready'&&[...h.w.document.querySelectorAll('audio,video')].every(element=>element.dataset.cached==='true'),'The full cache is bound to the media elements');
    assert.deepEqual([...h.downloads].sort(),['/media/opening.mp4','/media/ending.mp4','/media/opening.mp3'].sort());
    for(const element of h.w.document.querySelectorAll('audio,video'))assert.match(element.src,/^blob:/);
    const completeDownloads=[...h.downloads];
    h.setGestureRequired(true);$('#activate-media').click();
    await waitFor(()=>/已启用/.test($('#activate-media').textContent));
    h.changeLive({mode:'opening'});await waitFor(()=>!$('#opening-video').paused);
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});
    await waitFor(()=>!$('#local-video').paused);
    h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}});
    await waitFor(()=>!$('#stage-audio').paused);
    $('#cache-assets').click();await waitFor(()=>$('#cache-status').dataset.state==='ready'&&!$('#cache-assets').disabled);
    assert.deepEqual(h.downloads,completeDownloads,'Playback and a repeated cache check reuse complete stored files');
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('an inactive media activation failure becomes a recoverable prompt when its scene starts',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s),video=$('#local-video'),play=video.play;
    video.play=()=>Promise.reject(new h.w.DOMException('decoder rejected the file','NotSupportedError'));
    $('#activate-media').click();await waitFor(()=>/重新启用/.test($('#activate-media').textContent));
    assert.equal($('#scene-standby').hidden,false);
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});
    await waitFor(()=>!$('#media-blocked').hidden);
    assert.match($('#media-blocked-title').textContent,/片尾.*格式无法播放/);
    assert.equal(video.paused,true);
    video.play=play;$('#resume-media').click();
    await waitFor(()=>!video.paused&&$('#media-blocked').hidden,'The scene can recover directly from its retry button');
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('buffered stalled media keeps the mobile clock running and data recovery clears a real wait',async()=>{
  const h=await harness();try{
    const video=h.w.document.querySelector('#local-video');let stamp=Date.now()+10000;
    h.w.Date.now=()=>stamp;
    const reports=()=>h.calls.filter(call=>call.path==='/api/admin/finale/clock');
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});
    await waitFor(()=>!video.paused);
    video.currentTime=2;video.readyState=4;stamp+=2100;
    video.dispatchEvent(new h.w.Event('stalled'));await pause(5);
    assert.equal(reports().at(-1).body.playing,true,'Network stalled is not playback stalled while buffered frames remain');
    video.readyState=2;stamp+=2100;video.dispatchEvent(new h.w.Event('waiting'));await pause(5);
    assert.equal(reports().at(-1).body.playing,false,'A real buffer wait pauses the audience score');
    video.currentTime=3;video.readyState=4;stamp+=2100;video.dispatchEvent(new h.w.Event('timeupdate'));await pause(5);
    assert.equal(reports().at(-1).body.playing,true,'Advancing buffered playback recovers without requiring a second playing event');
    assert.equal(reports().at(-1).body.position,3);assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

for(const mediaId of ['opening-video','local-video','stage-audio']){
  test(`a late previous-show ${mediaId} play completion cannot pause the current activation`,async()=>{
    const h=await harness();try{
      const $=s=>h.w.document.querySelector(s),element=$('#'+mediaId),play=element.play,pending=deferred();let first=true;
      element.play=function(){if(first){first=false;this.paused=false;return pending.promise;}return play.call(this);};
      const command=mediaId==='opening-video'?{mode:'opening'}:mediaId==='local-video'?
        {mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}}:
        {audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}};
      h.changeLive(command);await pause(5);assert.equal(first,false);
      h.client.showSlug='next-show';h.client.update({show:{slug:'next-show'}});await pause(20);
      $('#activate-media').click();await waitFor(()=>/已启用/.test($('#activate-media').textContent));
      assert.equal(element.paused,false,'The current show has successfully activated its requested media');
      pending.resolve();await pause(20);
      assert.equal(element.paused,false,'A stale operation cannot pause a newer one');
      assert.equal($('#media-blocked').hidden,true);assert.deepEqual(h.errors,[]);
    }finally{h.close();}
  });
}

test('an unresolved activation expires, permits a retry, and its late completion cannot undo recovery',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s),video=$('#local-video'),play=video.play,pending=deferred();let first=true;
    const setTimeout=h.w.setTimeout.bind(h.w);
    h.w.setTimeout=(callback,delay,...args)=>setTimeout(callback,delay===12000?30:delay,...args);
    video.play=function(){if(first){first=false;this.paused=false;return pending.promise;}return play.call(this);};
    $('#activate-media').click();
    await waitFor(()=>/重新启用/.test($('#activate-media').textContent),'A hung inactive media element must release the activation button');
    assert.equal(video.paused,true,'The expired attempt is stopped');
    $('#activate-media').click();await waitFor(()=>/已启用/.test($('#activate-media').textContent));
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});
    await waitFor(()=>!video.paused);
    pending.resolve();await pause(20);
    assert.equal(video.paused,false);assert.equal($('#media-blocked').hidden,true);assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});
