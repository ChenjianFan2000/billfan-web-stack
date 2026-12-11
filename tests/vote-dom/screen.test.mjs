/** Fixed-media screen tests. Browser codecs are represented by a small media shim. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM, VirtualConsole} from 'jsdom';

const ROOT=fileURLToPath(new URL('../../services/vote/static/',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const fixture=()=>({title:'测试旦口',currentId:'c1',show:{slug:'default'},contestants:[{id:'c1',name:'导师甲',group:'特邀',order:0,role:'mentor',voting:'open',published:false,votes:null,posterUrl:'',posterFace:{x:50,y:28,scale:1.5}}],live:{mode:'standby',eggThresholds:[10,30,60],raffle:null,opening:{asset:'/media/opening.mp4',loop:true},audio:{asset:'/media/opening.mp3',playing:false,requestedPlaying:false,volume:.8,position:0,startedAt:0,revision:1,fadeUntil:0,sourceId:'',screenSeenAt:0},finale:{bpm:140.95,rhythm:'straight',auto:true,hue:210,saturation:75,density:80,speed:1,position:0,startedAt:Date.now(),playing:false,requestedPlaying:false,revision:1,clockSource:'server',offsetMs:0}}});
async function harness(){
  const virtualConsole=new VirtualConsole(),errors=[];virtualConsole.on('jsdomError',error=>errors.push(String(error)));
  const dom=new JSDOM(await fs.readFile(ROOT+'screen.html','utf8'),{url:'https://vote.billfan.cn/s/default/screen',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole});
  const w=dom.window,calls=[];let client;let playbackBlocked=false;let deniedClock=false;
  const media=new WeakMap();const properties=element=>{if(!media.has(element))media.set(element,{paused:true,currentTime:0,duration:12,readyState:4,ended:false,seeking:false,volume:1});return media.get(element);};
  for(const name of ['paused','currentTime','duration','readyState','ended','seeking','volume'])Object.defineProperty(w.HTMLMediaElement.prototype,name,{get(){return properties(this)[name];},set(value){properties(this)[name]=value;},configurable:true});
  w.HTMLMediaElement.prototype.play=async function(){if(playbackBlocked)throw new w.DOMException('gesture required','NotAllowedError');this.paused=false;this.dispatchEvent(new w.Event('playing'));};
  w.HTMLMediaElement.prototype.pause=function(){const wasPaused=this.paused;this.paused=true;if(!wasPaused)this.dispatchEvent(new w.Event('pause'));};
  w.HTMLMediaElement.prototype.load=function(){queueMicrotask(()=>this.dispatchEvent(new w.Event('loadedmetadata')));};
  w.matchMedia=()=>({matches:true});w.requestAnimationFrame=()=>1;w.cancelAnimationFrame=()=>{};w.HTMLCanvasElement.prototype.getContext=()=>({setTransform(){},fillRect(){},clearRect(){},beginPath(){},arc(){},fill(){},stroke(){},save(){},restore(){},translate(){},rotate(){},scale(){},moveTo(){},lineTo(){},closePath(){},createRadialGradient(){return {addColorStop(){}};},createLinearGradient(){return {addColorStop(){}};},fillStyle:'',globalAlpha:1});
  w.fetch=async()=>({ok:true,json:async()=>({version:1,duration:183.856,bpm:140.95,cues:[],beats:[]})});
  w.FakeVoteClient=class extends w.EventTarget{constructor(){super();client=this;this.state=fixture();this.showSlug='default';this.connection='live';this.live=true;}now(){return Date.now();}update(next){this.state={...this.state,...next};this.dispatchEvent(new w.CustomEvent('change'));}async start(){this.dispatchEvent(new w.CustomEvent('change'));this.dispatchEvent(new w.CustomEvent('connection'));}async api(path,options={}){const body=options.body?JSON.parse(options.body):null;calls.push({path,body});if(deniedClock&&path.includes('clock'))throw Object.assign(new Error('登录管理端'),{status:401});return {ok:true};}};
  const context=dom.getInternalVMContext(),cache=new Map();
  async function load(name){const clean=name.split('?')[0].replace(/^\.\//,'');if(cache.has(clean))return cache.get(clean);const source=clean==='api.js'?'export const VoteClient=globalThis.FakeVoteClient;export const requestId=()=>"screen-unique-test-id";':await fs.readFile(ROOT+clean,'utf8');const module=new vm.SourceTextModule(source,{context,identifier:clean});cache.set(clean,module);await module.link(specifier=>load(specifier));return module;}
  await(await load('screen.js')).evaluate();await pause(20);
  const changeLive=values=>{client.state.live={...client.state.live,...values};client.dispatchEvent(new w.CustomEvent('change'));};
  return {w,client,calls,errors,changeLive,close:()=>dom.window.close(),setBlocked:value=>{playbackBlocked=value;},setDenied:value=>{deniedClock=value;}};
}

test('screen follows standby, actor poster, published mentor results and capped raffle peers',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);assert.equal($('#scene-standby').hidden,false);h.changeLive({mode:'vote'});assert.equal($('#scene-performer').hidden,false);h.changeLive({mode:'mentor_result',resultContestantId:'c1'});h.client.state.contestants[0]={...h.client.state.contestants[0],published:true,votes:128};h.changeLive({});assert.equal($('#egg-count').textContent,'128');const peers=Array.from({length:200},(_,i)=>({id:'u'+i,username:'快乐的观众'+i,progress:i*2}));h.changeLive({mode:'raffle',raffle:{id:'r1',prize:{name:'快乐礼物'},status:'running',participants:200,endsAt:Date.now()+60000,peers,winners:[]}});assert.equal(h.w.document.querySelectorAll('.swimmer').length,8);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('screen uses fixed opening and ending media with no local upload control',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);assert.equal($('#local-mv'),null);assert.match($('#local-video').getAttribute('src'),/\/media\/ending\.mov$/);assert.match($('#opening-video').getAttribute('src'),/\/media\/opening\.mp4$/);h.changeLive({mode:'opening'});await pause(20);assert.equal($('#opening-video').paused,false);assert.equal($('#opening-video').loop,true);h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,requestedPlaying:true,playing:true,revision:2}});await pause(20);assert.equal($('#local-video').hidden,false);assert.equal($('#local-video').paused,false);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('remote audio controls start, change volume, fade and stop the fixed opening music',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);const audio=$('#stage-audio');h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2,volume:.55}});await pause(25);assert.equal(audio.paused,false);assert.equal(audio.volume,.55);h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:false,playing:true,fadeUntil:Date.now()+3000,revision:3}});await pause(30);assert(audio.volume<=.55);h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:false,playing:false,fadeUntil:0,revision:4}});await pause(20);assert.equal(audio.paused,true);assert.equal(audio.currentTime,0);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('audio autoplay rejection asks for one local activation and then resumes',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);h.setBlocked(true);h.changeLive({audio:{...h.client.state.live.audio,requestedPlaying:true,playing:true,revision:2}});await pause(25);assert.equal($('#media-blocked').hidden,false);assert.match($('#media-blocked-title').textContent,/启用现场音频/);h.setBlocked(false);$('#resume-media').click();await pause(25);assert.equal($('#media-blocked').hidden,true);assert.deepEqual(h.errors,[]);}finally{h.close();}
});

test('clock still requires admin and uses the fixed ending media',async()=>{
  const h=await harness();try{const $=s=>h.w.document.querySelector(s);h.setDenied(true);$('#screen-clock').checked=true;$('#screen-clock').dispatchEvent(new h.w.Event('change'));await pause(20);assert.equal($('#screen-clock').checked,false);assert.match($('#clock-help').textContent,/登录/);assert.match($('#local-video').src,/ending\.mov/);assert.deepEqual(h.errors,[]);}finally{h.close();}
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
