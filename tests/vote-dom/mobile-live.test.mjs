/** Race regressions for real LiveMobile code, with deferred network responses. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM, VirtualConsole} from 'jsdom';

const ROOT=fileURLToPath(new URL('../../services/vote/static/',import.meta.url));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const turn=()=>new Promise(resolve=>setTimeout(resolve,0));
const snapshot=(roundId='r_first',userId='u_first',progress=0,sequence=0,joined=true)=>({
  revision:1,streamId:'mobile-test',serverTime:Date.now(),currentId:null,contestants:[],messages:[],
  me:{id:userId,username:'开心的小猫',version:1,votes:[],needsNickname:false,raffle:{roundId,progress,sequence,joined}},
  live:{mode:'raffle',raffle:{id:roundId,roundId,prizeId:'p_one',prize:{name:'快乐大奖'},status:'running',startedAt:Date.now(),endsAt:Date.now()+300000,participants:1,peers:[],winners:[]}}
});
async function fixture(initial=snapshot()){
  const errors=[],virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',error=>errors.push(String(error)));
  const dom=new JSDOM(await fs.readFile(path.join(ROOT,'index.html'),'utf8'),{url:'https://vote.billfan.cn/s/default',runScripts:'outside-only',virtualConsole});
  const w=dom.window;Object.defineProperty(w.document,'hidden',{value:false,writable:true,configurable:true});
  w.addEventListener('error',event=>errors.push(event.error?.stack||event.message));
  const context=dom.getInternalVMContext(),modules=new Map();
  async function load(file){
    if(modules.has(file))return modules.get(file);
    const module=new vm.SourceTextModule(await fs.readFile(file,'utf8'),{context,identifier:file});modules.set(file,module);
    await module.link((specifier,reference)=>load(path.resolve(path.dirname(reference.identifier),specifier.split('?')[0])));return module;
  }
  const module=await load(path.join(ROOT,'mobile-live.js'));await module.evaluate();
  const client=new w.EventTarget();
  Object.assign(client,{state:initial,live:true,identityEpoch:0,contextEpoch:0,pending:new Set(),nextVoteAt:0,progressCalls:[],joinCalls:[],recoveryCalls:[],accepted:[]});
  client.now=()=>Date.now();
  client.raffleProgress=payload=>{const wait=deferred();client.progressCalls.push({payload,...wait});return wait.promise;};
  client.joinRaffle=roundId=>{const wait=deferred();client.joinCalls.push({roundId,...wait});return wait.promise;};
  client.api=endpoint=>{const wait=deferred();client.recoveryCalls.push({endpoint,...wait});return wait.promise;};
  client.acceptRaffleMe=progress=>{client.accepted.push(progress);client.state.me.raffle=progress;};
  const mobile=new module.namespace.LiveMobile(client,{editNickname(){}});mobile.render();w.clearInterval(mobile.tickTimer);
  const change=state=>{client.state=state;client.dispatchEvent(new w.CustomEvent('change',{detail:state}));};
  const close=()=>{mobile.sensor.destroy();w.clearInterval(mobile.tickTimer);dom.window.close();assert.deepEqual(errors,[],'No UI runtime errors');};
  return {client,mobile,change,close,window:w};
}

test('mobile progress: new round can submit while old round awaits network, and old finally preserves new slot',async()=>{
  const f=await fixture();
  try{
    f.mobile.localProgress=3;const oldFlush=f.mobile.flush();assert.equal(f.client.progressCalls.length,1);
    f.change(snapshot('r_second'));f.mobile.localProgress=4;const newFlush=f.mobile.flush();
    assert.equal(f.client.progressCalls.length,2,'Old network request does not block the new round');
    const newSlot=f.mobile.inFlight;
    f.client.progressCalls[0].resolve({me:{roundId:'r_first',joined:true,sequence:1,progress:3}});await oldFlush;
    assert.equal(f.mobile.inFlight,newSlot,'Old completion cannot release a new request');assert.equal(f.mobile.localProgress,4);
    f.client.progressCalls[1].resolve({me:{roundId:'r_second',joined:true,sequence:1,progress:4}});await newFlush;
    assert.equal(f.mobile.inFlight,null);assert.equal(f.mobile.ackProgress,4);assert.equal(f.mobile.sequence,1);
  }finally{f.close();}
});
test('mobile recovery: a delayed old-identity snapshot never replaces the new audience progress',async()=>{
  const f=await fixture();
  try{
    f.mobile.localProgress=3;const flush=f.mobile.flush();
    f.client.progressCalls[0].reject(Object.assign(new Error('sequence conflict'),{status:409}));await turn();
    assert.equal(f.client.recoveryCalls.length,1);
    f.client.identityEpoch++;f.change(snapshot('r_first','u_second',7,2));
    f.client.recoveryCalls[0].resolve({me:{roundId:'r_first',joined:true,sequence:9,progress:80}});await flush;
    assert.equal(f.client.accepted.length,0,'Recovery checks identity again after its await');assert.equal(f.mobile.ackProgress,7);assert.equal(f.mobile.sequence,2);assert.equal(f.mobile.localProgress,7);
  }finally{f.close();}
});
test('mobile join: new round joins immediately and a stale join response cannot unlock a later join',async()=>{
  const f=await fixture(snapshot('r_first','u_first',0,0,false));
  try{
    const oldJoin=f.mobile.join();assert.equal(f.client.joinCalls.length,1);assert.equal(f.mobile.joining,true);
    f.change(snapshot('r_second','u_first',0,0,false));const newJoin=f.mobile.join();assert.equal(f.client.joinCalls.length,2);
    const newSlot=f.mobile.joinRequest;f.client.joinCalls[0].resolve({me:{roundId:'r_first',joined:true,progress:0,sequence:0}});await oldJoin;
    assert.equal(f.mobile.joinRequest,newSlot);assert.equal(f.mobile.joining,true);
    f.client.joinCalls[1].resolve({me:{roundId:'r_second',joined:true,progress:0,sequence:0}});await newJoin;
    assert.equal(f.mobile.joinRequest,null);assert.equal(f.mobile.joining,false);
  }finally{f.close();}
});
test('mobile progress: a show-context change with identical user and round IDs invalidates pending writes',async()=>{
  const f=await fixture();
  try{
    f.mobile.localProgress=5;const oldFlush=f.mobile.flush();f.client.contextEpoch++;f.change(snapshot('r_first','u_first',2,1));
    assert.equal(f.mobile.inFlight,null);f.client.progressCalls[0].resolve({me:{roundId:'r_first',joined:true,progress:50,sequence:5}});await oldFlush;
    assert.equal(f.mobile.localProgress,2);assert.equal(f.mobile.sequence,1);
  }finally{f.close();}
});

const finaleSnapshot=()=>({
  ...snapshot(),live:{mode:'finale',finale:{playing:true,requestedPlaying:true,position:30,startedAt:Date.now(),auto:true,speed:1.6,density:110}}
});
const fakeStars=()=>({
  cues:{beats:[.2]},starts:0,stops:0,
  update(config){this.config=config;},start(){this.starts++;},stop(){this.stops++;},setMotion(x,y){this.motion={x,y};}
});

test('finale audience controls disappear into the sea, return by tap/keyboard, and soft motion keeps the shared song',async()=>{
  const f=await fixture();
  try{
    f.mobile.starfield=fakeStars();f.change(finaleSnapshot());
    const area=f.mobile.finalePanel,find=selector=>area.querySelector(selector);
    assert(!area.classList.contains('immersed'),'New audience sees the invitation first');
    f.mobile.finaleUiUntil=Date.now()-1;f.mobile.updateFinaleControls();
    assert(area.classList.contains('immersed'));
    assert.equal(find('.finale-reveal').getAttribute('aria-expanded'),'false');
    assert.equal(find('.join-finale').tabIndex,-1,'Invisible actions do not trap keyboard focus');
    find('.finale-reveal').click();
    assert(!area.classList.contains('immersed'));
    assert.equal(find('.join-finale').tabIndex,0);
    find('.finale-calm').click();
    assert.equal(f.mobile.starfield.reduced,true);
    assert.equal(f.mobile.starfield.config.auto,true,'Soft motion does not switch off the song score');
    assert.equal(f.mobile.starfield.config.speed,1.6);
    assert.equal(f.mobile.starfield.config.density,110);
    area.dispatchEvent(new f.window.KeyboardEvent('keydown',{key:'Tab',bubbles:true}));
    find('.finale-calm').focus();f.mobile.finaleUiUntil=Date.now()-1;f.mobile.updateFinaleControls();
    assert(!area.classList.contains('immersed'),'Keyboard users retain the focused controls');
    const paused=finaleSnapshot();paused.live.finale.playing=false;paused.live.finale.requestedPlaying=false;f.change(paused);
    assert(!area.classList.contains('immersed'),'A pause restores visible controls');
  }finally{f.close();}
});

test('finale fullscreen and wake lock follow explicit entry, visibility, and leaving the show',async()=>{
  const f=await fixture();
  try{
    const w=f.window,locks=[];let fullscreen=null,fullscreenRequests=0,fullscreenExits=0;
    Object.defineProperty(w.document,'fullscreenElement',{get:()=>fullscreen,configurable:true});
    f.mobile.finalePanel.requestFullscreen=()=>{fullscreenRequests++;fullscreen=f.mobile.finalePanel;return Promise.resolve();};
    w.document.exitFullscreen=()=>{fullscreenExits++;fullscreen=null;return Promise.resolve();};
    Object.defineProperty(w.navigator,'wakeLock',{value:{request:async()=>{
      const lock={released:0,release(){this.released++;return Promise.resolve();},addEventListener(){}};
      locks.push(lock);return lock;
    }},configurable:true});
    f.mobile.starfield=fakeStars();f.change(finaleSnapshot());
    assert.equal(locks.length,0,'Entering the scene does not request wake lock or fullscreen');
    f.mobile.finalePanel.querySelector('.join-finale').click();await turn();
    assert.equal(fullscreenRequests,1);assert.equal(locks.length,1);
    w.document.hidden=true;w.document.dispatchEvent(new w.Event('visibilitychange'));
    assert.equal(locks[0].released,1);assert(f.mobile.starfield.stops>0);
    w.document.hidden=false;w.document.dispatchEvent(new w.Event('visibilitychange'));await turn();
    assert.equal(locks.length,2,'Returning to the show reacquires the requested screen lock');
    f.change(snapshot());await turn();
    assert.equal(locks[1].released,1);assert.equal(fullscreenExits,1);
    assert.equal(f.mobile.finaleAwakeWanted,false);
  }finally{f.close();}
});

test('a late wake-lock grant is released when the audience has already left the finale',async()=>{
  const f=await fixture();
  try{
    const pending=deferred();let releases=0;
    Object.defineProperty(f.window.navigator,'wakeLock',{value:{request:()=>pending.promise},configurable:true});
    f.mobile.starfield=fakeStars();f.change(finaleSnapshot());f.mobile.joinFinale();
    f.change(snapshot());
    pending.resolve({release(){releases++;return Promise.resolve();}});await turn();
    assert.equal(releases,1);assert.equal(f.mobile.wakeLock,null);
  }finally{f.close();}
});
