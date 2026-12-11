/* Local audition transport regressions; rendering is checked separately. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {JSDOM, VirtualConsole} from 'jsdom';

const root=new URL('../../services/vote/static/',import.meta.url);
const turn=()=>new Promise(resolve=>setTimeout(resolve,0));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

async function fixture(){
  const errors=[],virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',error=>errors.push(String(error)));
  const dom=new JSDOM(await fs.readFile(new URL('finale-rehearsal.html',root),'utf8'),{url:'https://vote.billfan.cn/finale-rehearsal.html',runScripts:'outside-only',virtualConsole});
  const w=dom.window,document=w.document,audio=document.querySelector('audio'),fields=[],playCalls=[],revoked=[];
  Object.defineProperty(document,'hidden',{value:false,writable:true,configurable:true});
  let now=1000,nextFrame=0,nextUrl=0,pauseCalls=0;
  const frames=new Map();w.performance.now=()=>now;
  w.requestAnimationFrame=callback=>{frames.set(++nextFrame,callback);return nextFrame;};
  w.cancelAnimationFrame=id=>frames.delete(id);
  w.URL.createObjectURL=()=>`blob:local-only-${++nextUrl}`;w.URL.revokeObjectURL=url=>revoked.push(url);
  const media={currentTime:0,duration:183.856,paused:true,ended:false,readyState:4,error:null};
  for(const key of Object.keys(media))Object.defineProperty(audio,key,{get:()=>media[key],set:value=>{media[key]=value;},configurable:true});
  audio.pause=()=>{pauseCalls++;media.paused=true;audio.dispatchEvent(new w.Event('pause'));};
  audio.load=()=>{media.currentTime=0;media.paused=true;};
  audio.play=()=>{const request=deferred();playCalls.push(request);media.paused=false;return request.promise;};
  const data={version:2,duration:183.856,cues:[[0,.5,.5]],hits:[[0,1,1,1,1]]};
  class Starfield{
    constructor(canvas){this.canvas=canvas;this.renderer={backend:'webgl'};canvas.dataset.renderer='webgl';canvas.getBoundingClientRect=()=>({width:200,height:370});fields.push(this);}
    update(config){this.config=config;}
    draw(){this.position=this.config.position;}
    destroy(){}
  }
  const palette={name:'测试青',crest:[.3,.9,.8]};
  const context=dom.getInternalVMContext();
  const finale=new vm.SyntheticModule(['Starfield','loadFinaleCues','choreographyAt'],function(){
    this.setExport('Starfield',Starfield);this.setExport('loadFinaleCues',async()=>data);
    this.setExport('choreographyAt',()=>({section:'测试段落',palette,previousPalette:palette,phraseIndex:0,beat:.5}));
  },{context});
  const script=new vm.SourceTextModule(await fs.readFile(new URL('finale-rehearsal.js',root),'utf8'),{context});
  await script.link(()=>finale);await script.evaluate();await turn();
  const select=name=>{
    const input=document.querySelector('#rehearsal-audio-file');
    Object.defineProperty(input,'files',{value:[new w.File(['audio fixture'],name,{type:'audio/mpeg'})],configurable:true});
    input.dispatchEvent(new w.Event('change'));audio.dispatchEvent(new w.Event('loadedmetadata'));
  };
  const advance=milliseconds=>{
    now+=milliseconds;
    const callbacks=[...frames];frames.clear();for(const [,callback]of callbacks)callback(now);
  };
  const close=()=>{dom.window.close();assert.deepEqual(errors,[]);};
  return {w,document,audio,media,fields,playCalls,revoked,select,advance,close,pauseCount:()=>pauseCalls,click:selector=>document.querySelector(selector).click()};
}

test('local rehearsal never autoplays a chosen file, and a late old-file play cannot pause a newer song',async()=>{
  const f=await fixture();
  try{
    f.select('first.mp3');assert.equal(f.playCalls.length,0,'File selection only prepares audio');
    f.click('#rehearsal-play');assert.equal(f.playCalls.length,1);
    f.select('second.mp3');assert.equal(f.playCalls.length,1,'Replacement still needs its own play click');
    f.click('#rehearsal-play');assert.equal(f.playCalls.length,2);
    const before=f.pauseCount();f.playCalls[0].resolve();await turn();
    assert.equal(f.pauseCount(),before,'Stale completion does not pause the current media source');
    assert.equal(f.media.paused,false);
    f.playCalls[1].resolve();await turn();
    assert.equal(f.document.querySelector('#rehearsal-play').textContent,'Ⅱ 暂停彩排');
    assert.equal(f.revoked.length,1,'Replaced local object URLs are released');
  }finally{f.close();}
});

test('local audio time remains the sole shared clock through pause, buffer, seek and hidden-tab transitions',async()=>{
  const f=await fixture();
  try{
    f.select('song.mp3');f.click('#rehearsal-play');f.playCalls[0].resolve();await turn();
    f.media.currentTime=12.345;f.advance(100);
    assert(f.fields.every(field=>field.position===12.345),'All four screens sample the exact same media time');
    f.audio.pause();f.advance(30000);
    assert(f.fields.every(field=>field.position===12.345),'A paused source does not extrapolate');
    f.media.paused=false;f.media.readyState=2;f.audio.dispatchEvent(new f.w.Event('waiting'));f.advance(30000);
    assert(f.fields.every(field=>field.position===12.345),'A buffering source does not invent advancing beats');
    const slider=f.document.querySelector('#rehearsal-seek');slider.value='92.4';slider.dispatchEvent(new f.w.Event('input'));
    assert(f.fields.every(field=>field.position===92.4),'Seek updates every screen immediately');
    f.document.hidden=true;f.document.dispatchEvent(new f.w.Event('visibilitychange'));
    assert.equal(f.media.paused,true,'Hiding the audition pauses local audio');
    f.document.hidden=false;f.document.dispatchEvent(new f.w.Event('visibilitychange'));f.advance(500);
    assert.equal(f.playCalls.length,1,'Returning never restarts audio without a play gesture');
  }finally{f.close();}
});
