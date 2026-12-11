/** Actual screen HTML/modules with an in-memory client and media shim.
 * These tests verify control/media behavior, not browser rendering or codecs.
 * node --experimental-vm-modules --test tests/vote-dom/screen.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM, VirtualConsole} from 'jsdom';

const ROOT=fileURLToPath(new URL('../../services/vote/static/',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,label){for(let i=0;i<200;i++){if(check())return;await pause(10);}throw new Error('Timed out: '+label);}
const fixture=()=>({title:'测试旦口',currentId:'c1',show:{slug:'default'},contestants:[{id:'c1',name:'导师甲',group:'特邀',order:0,role:'mentor',voting:'open',published:false,votes:null,posterUrl:'',posterFace:{x:50,y:28,scale:1.5}}],live:{mode:'standby',eggThresholds:[10,30,60],raffle:null,finale:{bpm:140.95,rhythm:'straight',auto:true,hue:210,saturation:75,density:80,speed:1,position:0,startedAt:Date.now(),playing:false,requestedPlaying:false,revision:1,clockSource:'server',offsetMs:0}}});
async function harness(){
  const virtualConsole=new VirtualConsole();const errors=[];
  virtualConsole.on('jsdomError',error=>errors.push(String(error)));
  const dom=new JSDOM(await fs.readFile(ROOT+'screen.html','utf8'),{url:'https://vote.billfan.cn/s/default/screen',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole});
  const w=dom.window;const calls=[];let client;let playbackBlocked=false;let playbackFailure='';let deniedClock=false;let leaseBusy=false;
  const media=new WeakMap();
  const properties=element=>{if(!media.has(element))media.set(element,{paused:true,currentTime:0,duration:12,readyState:4,ended:false,seeking:false});return media.get(element);};
  for(const name of ['paused','currentTime','duration','readyState','ended','seeking'])Object.defineProperty(w.HTMLMediaElement.prototype,name,{get(){return properties(this)[name];},set(value){properties(this)[name]=value;},configurable:true});
  w.HTMLMediaElement.prototype.play=async function(){if(playbackFailure)throw new w.DOMException('playback failed',playbackFailure);if(playbackBlocked)throw new w.DOMException('gesture required','NotAllowedError');this.paused=false;this.dispatchEvent(new w.Event('playing'));};
  w.HTMLMediaElement.prototype.pause=function(){const wasPaused=this.paused;this.paused=true;if(!wasPaused)this.dispatchEvent(new w.Event('pause'));};
  w.HTMLMediaElement.prototype.load=function(){queueMicrotask(()=>this.dispatchEvent(new w.Event('loadedmetadata')));};
  w.URL.createObjectURL=()=> 'blob:https://vote.billfan.cn/local-only';w.URL.revokeObjectURL=()=>{};
  w.matchMedia=()=>({matches:true});w.requestAnimationFrame=()=>1;w.cancelAnimationFrame=()=>{};
  w.HTMLCanvasElement.prototype.getContext=()=>({setTransform(){}});
  w.fetch=async()=>({ok:true,json:async()=>({version:1,duration:183.856,bpm:140.95,cues:[],beats:[]})});
  w.FakeVoteClient=class extends w.EventTarget{
    constructor(){super();client=this;this.state=fixture();this.showSlug='default';this.connection='live';this.live=true;}
    now(){return Date.now();}
    async start(){this.dispatchEvent(new w.CustomEvent('change'));this.dispatchEvent(new w.CustomEvent('connection'));}
    async api(path,options={}){
      const body=options.body?JSON.parse(options.body):null;calls.push({path,body});
      if(deniedClock&&path.includes('clock'))throw Object.assign(new Error('登录管理端'),{status:401,code:'admin_required'});
      if(leaseBusy&&path.includes('clock')&&!body?.takeover)throw Object.assign(new Error('另一台大屏正在同步'),{status:409,code:'clock_in_use'});
      if(body?.takeover)leaseBusy=false;
      return {ok:true};
    }
    update(values){Object.assign(this.state,values);this.dispatchEvent(new w.CustomEvent('change'));}
  };
  const context=dom.getInternalVMContext();const cache=new Map();
  async function load(name){
    const clean=name.split('?')[0].replace(/^\.\//,'');if(cache.has(clean))return cache.get(clean);
    const source=clean==='api.js'?'export const VoteClient=globalThis.FakeVoteClient;export const requestId=()=>"screen-unique-test-id";':await fs.readFile(ROOT+clean,'utf8');
    const module=new vm.SourceTextModule(source,{context,identifier:clean});cache.set(clean,module);
    await module.link(specifier=>load(specifier));return module;
  }
  await(await load('screen.js')).evaluate();await pause(15);
  const changeLive=values=>client.update({live:{...client.state.live,...values}});
  const selectFile=()=>{Object.defineProperty(w.document.querySelector('#local-mv'),'files',{value:[new w.File(['private bytes'],'local-only.mp4',{type:'video/mp4'})],configurable:true});w.document.querySelector('#local-mv').dispatchEvent(new w.Event('change'));};
  return {w,dom,client,calls,errors,changeLive,selectFile,close:()=>dom.window.close(),setBlocked:value=>{playbackBlocked=value;},setFailure:value=>{playbackFailure=value;},setDenied:value=>{deniedClock=value;},setBusy:value=>{leaseBusy=value;}};
}

test('screen follows standby, actor poster, published mentor results and capped raffle peers',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    assert.equal($('#scene-standby').hidden,false);
    h.changeLive({mode:'vote'});assert.equal($('#scene-performer').hidden,false);assert.equal($('#screen-performer-name').textContent,'导师甲');
    h.changeLive({mode:'mentor_result',resultContestantId:'c1'});assert.equal($('#egg-count').textContent,'—');
    h.client.state.contestants[0]={...h.client.state.contestants[0],published:true,votes:128};h.changeLive({mode:'mentor_result'});
    assert.equal($('#egg-count').textContent,'128');assert.equal($('#projector-frame').dataset.eggLevel,'3');assert($('#result-face').style.transform.includes('1.5'));
    const peers=Array.from({length:200},(_,i)=>({id:'u'+i,username:'快乐的观众'+i,progress:i*2}));
    h.changeLive({mode:'raffle',raffle:{id:'r1',prize:{name:'快乐礼物',description:'一份惊喜'},status:'running',participants:200,endsAt:Date.now()+60000,peers,winners:[]}});
    assert.equal(h.w.document.querySelectorAll('.swimmer').length,8);
    assert.equal($('#raffle-players').textContent,'200 位小旦口正在现场');
    h.changeLive({raffle:{...h.client.state.live.raffle,status:'finished',winners:peers.slice(0,40)}});
    assert.equal($('#winner-overlay').hidden,false);assert.equal(h.w.document.querySelectorAll('.winner-card').length,24);assert.match($('.winner-footer').textContent,/第 1 \/ 2 页/);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('local MV stays in blob memory and follows pause/seek without replaying on clock echoes',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);h.changeLive({mode:'finale'});h.selectFile();await pause(20);
    assert.match($('#local-video').src,/^blob:/);assert.equal(h.calls.some(c=>c.body instanceof h.w.File),false);
    const f=h.client.state.live.finale;
    h.changeLive({finale:{...f,playing:true,requestedPlaying:true,position:2,startedAt:Date.now(),revision:2}});await pause(20);
    const v=$('#local-video');assert.equal(v.paused,false);assert(Math.abs(v.currentTime-2)<.15);
    // Buffering is effective playing=false; requestedPlaying remains true.
    v.currentTime=2.8;v.dispatchEvent(new h.w.Event('waiting'));
    h.changeLive({finale:{...h.client.state.live.finale,playing:false,requestedPlaying:true,position:2.8}});
    assert.equal(v.paused,false,'effective buffering state must not pause the MV and prevent natural recovery');
    h.changeLive({finale:{...h.client.state.live.finale,playing:false,requestedPlaying:false,position:4,revision:3}});
    assert.equal(v.paused,true);assert.equal(v.currentTime,4);
    h.changeLive({finale:{...h.client.state.live.finale,position:7,revision:4}});assert.equal(v.currentTime,7);
    v.ended=true;v.paused=true;h.changeLive({finale:{...h.client.state.live.finale,requestedPlaying:true}});await pause(20);assert.equal(v.paused,true,'ended MV must not restart on a same-revision clock update');
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('autoplay rejection shows a click-to-resume control and missing MV has a local picker',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,playing:true,requestedPlaying:true,revision:2}});
    assert.equal($('#media-blocked').hidden,false);assert.match($('#media-blocked-title').textContent,/选择本机/);
    h.setBlocked(true);h.selectFile();await pause(25);assert.match($('#media-blocked-title').textContent,/点击一次/);
    h.setBlocked(false);$('#resume-media').click();await pause(25);assert.equal($('#local-video').paused,false);assert.equal($('#media-blocked').hidden,true);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('an unsupported local MV keeps its file-reselection guidance after the host presses play',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    h.changeLive({mode:'finale'});h.selectFile();await pause(20);
    h.setFailure('NotSupportedError');
    Object.defineProperty($('#local-video'),'error',{value:{code:4},configurable:true});
    $('#local-video').dispatchEvent(new h.w.Event('error'));
    assert.match($('#media-blocked-title').textContent,/无法播放/);
    h.changeLive({finale:{...h.client.state.live.finale,playing:true,requestedPlaying:true,revision:2}});
    await pause(20);
    assert.match($('#media-blocked-title').textContent,/无法播放/);
    assert.match($('#media-blocked-copy').textContent,/H\.264/);
    assert.equal($('#resume-media').textContent,'重新选择 MV');
    assert.equal($('#media-blocked').hidden,false);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('an interrupted local play request does not claim that autoplay permission is missing',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);
    h.changeLive({mode:'finale'});h.selectFile();await pause(20);
    h.setFailure('AbortError');
    h.changeLive({finale:{...h.client.state.live.finale,playing:true,requestedPlaying:true,revision:2}});
    await pause(20);
    assert.equal($('#media-blocked').hidden,true);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});

test('clock requires admin, explicit takeover, stable source ID, buffering reports, and lease release',async()=>{
  const h=await harness();try{
    const $=s=>h.w.document.querySelector(s);const clock=$('#screen-clock');
    h.setDenied(true);clock.checked=true;clock.dispatchEvent(new h.w.Event('change'));await pause(20);assert.equal(clock.checked,false);assert.match($('#clock-help').textContent,/登录/);
    h.setDenied(false);h.setBusy(true);clock.checked=true;clock.dispatchEvent(new h.w.Event('change'));await pause(20);
    assert.equal($('#takeover-clock').hidden,false);assert.equal(clock.checked,false);
    $('#takeover-clock').click();await pause(20);assert.equal(clock.checked,true);assert(h.calls.some(c=>c.body?.takeover===true));
    h.client.now=()=>Date.now()+125;
    const sampledAfter=Date.now()+125;
    h.changeLive({mode:'finale',finale:{...h.client.state.live.finale,playing:true,requestedPlaying:true,revision:2}});h.selectFile();await pause(25);
    await until(()=>h.calls.some(c=>c.path.endsWith('/clock')),'clock report');
    const report=h.calls.find(c=>c.path.endsWith('/clock'));assert.equal(report.body.sourceId,'screen-unique-test-id');assert.equal(report.body.revision,2);assert.equal(typeof report.body.playing,'boolean');
    assert(report.body.sampledAt>=sampledAfter&&report.body.sampledAt<=Date.now()+125,'projector sends the calibrated server time of its media sample');
    clock.checked=false;clock.dispatchEvent(new h.w.Event('change'));await pause(20);assert(h.calls.some(c=>c.body?.release===true));assert.match($('#clock-help').textContent,/已停用/);
    assert.deepEqual(h.errors,[]);
  }finally{h.close();}
});
