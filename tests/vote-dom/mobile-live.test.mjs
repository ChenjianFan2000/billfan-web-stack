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
  w.requestAnimationFrame=()=>1;w.cancelAnimationFrame=()=>{};
  w.HTMLCanvasElement.prototype.getContext=()=>({setTransform(){}});
  w.fetch=async()=>({ok:true,json:async()=>({version:1,duration:180,bpm:140,cues:[],beats:[]})});
  w.addEventListener('error',event=>errors.push(event.error?.stack||event.message));
  const context=dom.getInternalVMContext(),modules=new Map();
  async function load(file){
    if(!modules.has(file))modules.set(file,(async()=>{
      const module=new vm.SourceTextModule(await fs.readFile(file,'utf8'),{context,identifier:file,importModuleDynamically:async(specifier,reference)=>{
        const imported=await load(path.resolve(path.dirname(reference.identifier),specifier.split('?')[0]));
        if(imported.status==='linked')await imported.evaluate();return imported;
      }});
      await module.link((specifier,reference)=>load(path.resolve(path.dirname(reference.identifier),specifier.split('?')[0])));return module;
    })());
    return modules.get(file);
  }
  const module=await load(path.join(ROOT,'mobile-live.js'));await module.evaluate();
  const client=new w.EventTarget();
  Object.assign(client,{state:initial,live:true,identityEpoch:0,contextEpoch:0,pending:new Set(),nextVoteAt:0,progressCalls:[],joinCalls:[],voteCalls:[],recoveryCalls:[],accepted:[]});
  client.now=()=>Date.now();
  client.raffleProgress=payload=>{const wait=deferred();client.progressCalls.push({payload,...wait});return wait.promise;};
  client.joinRaffle=roundId=>{const wait=deferred();client.joinCalls.push({roundId,...wait});return wait.promise;};
  client.vote=(actor,voted)=>{const wait=deferred();client.voteCalls.push({actor,voted,...wait});return wait.promise;};
  client.api=endpoint=>{const wait=deferred();client.recoveryCalls.push({endpoint,...wait});return wait.promise;};
  client.acceptRaffleMe=progress=>{client.accepted.push(progress);client.state.me.raffle=progress;};
  const mobile=new module.namespace.LiveMobile(client,{editNickname(){}});mobile.render();w.clearInterval(mobile.tickTimer);
  const change=state=>{client.state=state;client.dispatchEvent(new w.CustomEvent('change',{detail:state}));};
  const close=()=>{mobile.sensor.destroy();mobile.starfield?.destroy?.();w.clearInterval(mobile.tickTimer);dom.window.close();assert.deepEqual(errors,[],'No UI runtime errors');};
  return {client,mobile,change,close,w,window:w};
}

const mentorSnapshot=(id='c_mentor')=>{
  const state=snapshot();state.live.mode='vote';state.currentId=id;
  state.contestants=[{id,name:'本场导师',role:'mentor',voting:'open',epoch:1,posterUrl:'/media/posters/portrait.webp',posterFace:{x:42,y:24,scale:4}}];
  return state;
};

test('confirmed egg waits for the gesture to settle, and replay never submits another vote',async()=>{
  const f=await fixture(mentorSnapshot());let stamp=1000;f.w.Date.now=()=>stamp;
  try{
    await f.mobile.arm();const throwing=f.mobile.throwEgg('motion');
    assert.equal(f.client.voteCalls.length,1);assert.equal(f.mobile.throwing,true);
    assert.equal(f.mobile.mentor.classList.contains('replaying'),false,'Unconfirmed votes never play a hit');
    f.client.state.me.votes=['c_mentor'];f.client.voteCalls[0].resolve(true);await throwing;
    assert.equal(f.mobile.replayPhase,'waiting');
    stamp=2150;f.mobile.lastStrongMotionAt=2100;f.mobile.tryEggReplay();
    assert.equal(f.mobile.replayPhase,'waiting','Moving phone still gets a brief settling beat');
    stamp=2500;f.mobile.tryEggReplay();
    assert.equal(f.mobile.replayPhase,'flying');assert.equal(f.mobile.mentor.classList.contains('replaying'),true);
    assert.ok(f.mobile.mentor.querySelector('.egg-target-body .egg-impact'),'Every splat stays clipped to the character body');
    f.mobile.clearEggReplay();f.mobile.replayEgg();
    assert.equal(f.mobile.replayPhase,'flying');assert.equal(f.client.voteCalls.length,1,'Watch again is animation only');
  }finally{f.close();}
});

test('egg replay survives going into the background and waits until the phone is visible again',async()=>{
  const f=await fixture(mentorSnapshot());let stamp=1000;f.w.Date.now=()=>stamp;
  try{
    await f.mobile.arm();const throwing=f.mobile.throwEgg('motion');
    f.w.document.hidden=true;f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
    f.client.state.me.votes=['c_mentor'];f.client.voteCalls[0].resolve(true);await throwing;
    stamp=10000;f.mobile.tryEggReplay();assert.equal(f.mobile.replayPhase,'waiting');
    assert.equal(f.mobile.replayTimer,0,'No animation/timer keeps running behind another app');
    f.w.document.hidden=false;f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
    assert.equal(f.mobile.replayPhase,'flying');assert.equal(f.client.voteCalls.length,1);
  }finally{f.close();}
});

test('old mentor replies cannot animate or release a new mentor throw, and failed votes have no hit',async()=>{
  const f=await fixture(mentorSnapshot());
  try{
    await f.mobile.arm();const first=f.mobile.throwEgg();
    f.change(mentorSnapshot('c_next'));await f.mobile.arm();const second=f.mobile.throwEgg();
    const request=f.mobile.throwRequest;assert.equal(f.client.voteCalls.length,2);
    f.client.voteCalls[0].resolve(true);await first;
    assert.equal(f.mobile.throwRequest,request);assert.equal(f.mobile.throwing,true);assert.equal(f.mobile.eggReplay,null);
    f.client.voteCalls[1].reject(new Error('已锁票'));await second;
    assert.equal(f.mobile.eggReplay,null);assert.equal(f.mobile.mentor.classList.contains('hit'),false);
  }finally{f.close();}
});

test('queued egg is cleared when identity or show changes even with the same mentor ID',async()=>{
  const f=await fixture(mentorSnapshot());
  try{
    await f.mobile.arm();const throwing=f.mobile.throwEgg('motion');
    f.client.state.me.votes=['c_mentor'];f.client.voteCalls[0].resolve(true);await throwing;
    assert.ok(f.mobile.eggReplay);
    f.client.contextEpoch++;f.client.identityEpoch++;f.change(mentorSnapshot());
    assert.equal(f.mobile.eggReplay,null);assert.equal(f.mobile.replayTimer,0);assert.equal(f.mobile.mentor.classList.contains('hit'),false);
  }finally{f.close();}
});

test('raffle updates retain swimmer nodes and show the collection notice without replaying winners',async()=>{
  const state=snapshot();state.live.raffle.peers=[{id:'u_peer',username:'同行的观众',progress:5}];
  const f=await fixture(state);
  try{
    const peer=f.mobile.panel.querySelector('.peer-swimmer');
    state.live.raffle.peers[0].progress=20;f.change(state);
    assert.equal(f.mobile.panel.querySelector('.peer-swimmer'),peer,'Position changes can animate on the existing node');
    state.live.raffle.status='finished';state.live.raffle.winners=[{id:'u_first',username:'开心的小猫'}];f.change(state);
    const winner=f.mobile.panel.querySelector('.raffle-winners li');
    assert.equal(f.mobile.panel.querySelector('.raffle-collection').textContent,'结束后到台侧领取');
    assert.equal(f.mobile.panel.querySelector('.raffle-result-title').textContent,'幸运是你！');
    f.change(state);assert.equal(f.mobile.panel.querySelector('.raffle-winners li'),winner,'Unchanged broadcasts do not restart the award reveal');
  }finally{f.close();}
});

test('phone finale starts from actual media state without a second mobile click or preroll',async()=>{
  const state=snapshot();state.live.mode='finale';
  state.live.finale={revision:1,position:0,startedAt:Date.now(),offsetMs:0,requestedPlaying:true,playing:false,clockSource:'screen',screenSeenAt:Date.now()};
  const f=await fixture(state);
  try{
    await f.mobile.renderFinale();
    const view=f.mobile.panel.querySelector('.phone-finale');
    assert.ok(f.mobile.starfield,'The real starfield module loads automatically');
    assert.equal(view.classList.contains('playing'),false,'Phones wait while the MV has not started');
    assert.match(f.mobile.panel.querySelector('.finale-play-status').textContent,/MV 起播/);
    state.live.finale={...state.live.finale,playing:true,position:0.03,startedAt:Date.now()};f.change(state);
    await f.mobile.renderFinale();
    assert.equal(view.classList.contains('playing'),true);
    assert.equal(f.mobile.starfield.final.position,0.03);assert.equal(f.mobile.starfield.final.offsetMs,0);
    assert.equal(f.mobile.starfield.running,true,'Actual playback immediately reaches the mobile renderer');
    state.live.finale={...state.live.finale,playing:false,requestedPlaying:false,position:5};f.change(state);
    await f.mobile.renderFinale();assert.equal(view.classList.contains('playing'),false);assert.equal(f.mobile.starfield.final.position,5);
    assert.match(f.mobile.panel.querySelector('.finale-play-status').textContent,/已暂停/);
    assert.equal(f.mobile.panel.querySelector('audio,video'),null,'The phone needs no autoplay permission or media download');
  }finally{f.close();}
});

test('touch parallax eases into a drag and back to centre without moving a paused song clock',async()=>{
  const state=snapshot();state.live.mode='finale';
  state.live.finale={playing:false,position:30,startedAt:Date.now(),auto:true};
  const f=await fixture(state);
  try{
    await f.mobile.renderFinale();
    const field=f.mobile.starfield,frames=[];let stamp=100;
    f.w.performance.now=()=>stamp;
    field.renderer.draw=(show,options)=>frames.push({seconds:show.seconds,x:options.motion.x,y:options.motion.y});
    field.setMotion(1,-1);field.draw();
    assert(frames[0].x>0&&frames[0].x<.5,'A touch does not jump immediately to the screen edge');
    assert.equal(frames[0].x,-frames[0].y);
    field.setMotion(0,0);stamp+=33;field.draw();
    assert(frames[1].x>0&&frames[1].x<frames[0].x,'Releasing a touch returns smoothly rather than snapping');
    for(let i=0;i<30;i++){stamp+=33;field.draw();}
    assert(frames.at(-1).x<.001,'Parallax settles back to the middle');
    assert(frames.every(frame=>frame.seconds===30),'Touch easing never advances the shared playhead');
  }finally{f.close();}
});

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

test('finale detaches previously authorized sensors and ignores late motion without disabling game input',async()=>{
  const f=await fixture();
  try{
    let permissionRequests=0;
    f.w.DeviceMotionEvent={requestPermission(){permissionRequests++;return Promise.resolve('granted');}};
    f.w.DeviceOrientationEvent={requestPermission(){permissionRequests++;return Promise.resolve('granted');}};
    f.mobile.sensor.allowed=true;f.mobile.sensor.setActive(true);
    assert.equal(f.mobile.sensor.attached,true,'A previously authorized raffle can use sensors');
    f.mobile.starfield=fakeStars();f.change(finaleSnapshot());
    const area=f.mobile.finalePanel;
    assert.equal(area.querySelector('.enable-motion'),null,'The finale offers no motion authorization');
    assert.equal(f.mobile.sensor.wanted,false);assert.equal(f.mobile.sensor.attached,false);
    assert.equal(f.mobile.starfield.motion.x,0);assert.equal(f.mobile.starfield.motion.y,0);
    for(const type of ['tilt','frame'])f.mobile.sensor.dispatchEvent(new f.w.CustomEvent(type,{detail:{x:1,y:-1,force:15,spin:300}}));
    assert.equal(f.mobile.starfield.motion.x,0);assert.equal(f.mobile.starfield.motion.y,0,'Late sensor events cannot jerk the sea');
    area.querySelector('.join-finale').click();
    f.mobile.panel.querySelector('.raffle-controls .enable-motion').click();
    assert.equal(permissionRequests,0,'Neither joining the song nor a stale game action requests sensors');
    f.w.document.hidden=true;f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
    f.w.document.hidden=false;f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
    assert.equal(f.mobile.sensor.attached,false,'Returning to the song never reattaches old motion permissions');
    f.change(snapshot());assert.equal(f.mobile.sensor.attached,true,'Returning to a game preserves its existing permission');
  }finally{f.close();}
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


test('phone mentor results use the same published level, with original artwork before revelation and no voting writes',async()=>{
  const state=mentorSnapshot();state.live.mode='mentor_result';state.live.resultContestantId=state.currentId;
  state.live.eggThresholds=[10,30,60];
  Object.assign(state.contestants[0],{published:false,votes:78,eggVariants:Array.from({length:4},(_,i)=>'/media/posters/result-'+i+'.webp')});
  const f=await fixture(state);try{
    const $=selector=>f.w.document.querySelector(selector);
    assert.equal($('.mentor-result-mobile').hidden,false);assert.equal($('.live-wait').hidden,true);
    assert.equal($('.phone-egg-count').textContent,'—');assert.match($('.phone-result-image').src,/result-0.webp$/);
    f.client.state.contestants[0].published=true;f.mobile.render();
    assert.equal($('.phone-egg-count').textContent,'78');assert.match($('.phone-result-image').src,/result-3.webp$/);
    assert.equal($('.phone-result-level').textContent,'全场蛋王');assert.equal(f.client.voteCalls.length,0);
    const replacement=mentorSnapshot('c_next');replacement.live.mode='mentor_result';replacement.live.resultContestantId='c_next';
    replacement.contestants[0].name='下一位导师';f.client.contextEpoch++;f.change(replacement);
    assert.equal($('#phone-result-name').textContent,'下一位导师');assert.equal($('.phone-egg-count').textContent,'—');assert.match($('.phone-result-image').src,/portrait.webp$/);
  }finally{f.close();}
});

test('phone six-image results cross 80 and 100 exactly and never expose an unpublished result',async()=>{
  const state=mentorSnapshot();state.live.mode='mentor_result';state.live.resultContestantId=state.currentId;
  state.live.eggThresholds=[10,30,60,80,100];
  Object.assign(state.contestants[0],{published:false,votes:100,eggVariants:Array.from({length:6},(_,i)=>'/media/posters/extended-'+i+'.webp')});
  const f=await fixture(state);try{
    const $=selector=>f.w.document.querySelector(selector);
    assert.match($('.phone-result-image').src,/extended-0.webp$/);
    assert.equal($('.phone-egg-count').textContent,'—');
    f.client.state.contestants[0].published=true;
    for(const [count,level,label] of [[79,3,'全场蛋王'],[80,4,'蛋雨倾盆'],[99,4,'蛋雨倾盆'],[100,5,'蛋幕封神'],[1000,5,'蛋幕封神']]){
      f.client.state.contestants[0].votes=count;f.mobile.render();
      assert.equal($('.mentor-result-mobile').dataset.eggLevel,String(level));
      assert.ok($('.phone-result-image').src.endsWith('extended-'+level+'.webp'));
      assert.equal($('.phone-result-level').textContent,label);
    }
    assert.equal(f.client.voteCalls.length,0);
  }finally{f.close();}
});
