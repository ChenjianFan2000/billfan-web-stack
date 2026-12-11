import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {setMaxListeners} from 'node:events';

globalThis.document=new EventTarget();
document.hidden=false;
globalThis.window=new EventTarget();
// The test fixture shares browser targets across isolated client instances.
setMaxListeners(64, document, window);
window.crypto=webcrypto;
globalThis.BroadcastChannel=class {postMessage(){} close(){}};
Object.defineProperty(globalThis,'navigator',{value:{onLine:true},configurable:true});
const {VoteClient}=await import('../services/vote/static/api.js');
const snapshot=(options={})=>({
  revision:1,streamId:'server-a',serverTime:1000,title:'测试',currentId:'c',
  contestants:[{id:'c',name:'测试选手',order:0,epoch:2,voting:'open',published:true,votes:1}],
  messages:[],limits:{voteMs:1,messageMs:5000},
  me:{id:'u',version:1,votes:[],bannedUntil:0},...options
});
function makeClient(){
  const c=new VoteClient();c.connect=()=>{};c.accept(snapshot());c.setConnection('live');return c;
}

test('late snapshot cannot roll back a newer personal vote',()=>{
  const c=makeClient();
  c.consume('me',{id:'u',version:3,votes:['c'],bannedUntil:0});
  c.accept(snapshot({serverTime:1200,me:{id:'u',version:2,votes:[],bannedUntil:0}}));
  assert.deepEqual(c.state.me.votes,['c']);
  assert.equal(c.state.me.version,3);
});

test('stale control snapshot cannot reopen a locked contestant',()=>{
  const c=makeClient();
  c.accept(snapshot({revision:2,serverTime:1300,contestants:[{...c.state.contestants[0],voting:'locked',epoch:3}]}));
  c.accept(snapshot({serverTime:1400}));
  assert.equal(c.state.revision,2);
  assert.equal(c.state.contestants[0].voting,'locked');
});

test('same-revision snapshots and counts respect server time',()=>{
  const c=makeClient();
  c.consume('counts',{revision:1,streamId:'server-a',serverTime:1300,counts:[{id:'c',votes:9}]});
  c.accept(snapshot({serverTime:1200}));
  assert.equal(c.state.contestants[0].votes,9);
  c.consume('counts',{revision:1,streamId:'server-a',serverTime:1250,counts:[{id:'c',votes:2}]});
  assert.equal(c.state.contestants[0].votes,9);
});

test('count updates cannot reveal unpublished counts or cross a control epoch',()=>{
  const c=makeClient();
  c.accept(snapshot({serverTime:1300,contestants:[{...c.state.contestants[0],published:false,votes:null}]}));
  c.consume('counts',{revision:1,streamId:'server-a',serverTime:1400,counts:[{id:'c',votes:8}]});
  assert.equal(c.state.contestants[0].votes,null);
  c.consume('counts',{revision:2,streamId:'server-a',serverTime:1500,counts:[{id:'c',votes:20}]});
  assert.equal(c.state.revision,1);
});

test('late response from identity A cannot overwrite restored identity B',async()=>{
  const c=makeClient();
  let finish;
  c.api=()=>new Promise(resolve=>{finish=resolve;});
  const request=c.vote(c.state.contestants[0],true);
  ++c.identityEpoch;c.state=null;
  c.accept(snapshot({me:{id:'other',version:1,votes:[],bannedUntil:0}}));
  finish({me:{id:'u',version:99,votes:['c'],bannedUntil:0},voted:true});
  assert.equal(await request,false);
  assert.equal(c.state.me.id,'other');
  assert.deepEqual(c.state.me.votes,[]);
});

test('private SSE from another identity is ignored',()=>{
  const c=makeClient();
  c.consume('me',{id:'other',version:100,votes:['c'],bannedUntil:0});
  assert.equal(c.state.me.id,'u');
  assert.deepEqual(c.state.me.votes,[]);
});

test('snapshot started before identity change cannot overwrite the new identity',async()=>{
  const c=makeClient();let finish;c.api=()=>new Promise(resolve=>{finish=resolve;});
  const request=c.refresh();++c.identityEpoch;c.state=null;
  c.accept(snapshot({me:{id:'other',version:2,votes:['c'],bannedUntil:0}}));
  finish(snapshot({serverTime:2000}));
  await request;
  assert.equal(c.state.me.id,'other');
  assert.deepEqual(c.state.me.votes,['c']);
});

test('simultaneous clicks make one request and preserve affirmative semantics',async()=>{
  const c=makeClient();let calls=0,finish;
  c.api=(path,options)=>{calls++;assert.equal(JSON.parse(options.body).voted,true);return new Promise(resolve=>{finish=resolve;});};
  const first=c.vote(c.state.contestants[0],true);
  assert.equal(await c.vote(c.state.contestants[0],true),false);
  finish({me:{id:'u',version:2,votes:['c'],bannedUntil:0},voted:true});
  assert.equal(await first,true);assert.equal(calls,1);
  assert.deepEqual(c.state.me.votes,['c']);
});

test('message batches deduplicate and deletions remove the displayed item',()=>{
  const c=makeClient(),m={id:'m',text:'好笑',highlight:false,createdAt:1001};
  c.consume('messages',{messages:[m]});c.consume('messages',{messages:[m]});
  assert.equal(c.state.messages.length,1);
  c.consume('message_deleted',{id:'m'});
  assert.equal(c.state.messages.length,0);
});

test('new server stream accepts its authoritative snapshot after restart',()=>{
  const c=makeClient();
  c.accept(snapshot({revision:20}));
  c.accept(snapshot({revision:2,streamId:'server-b',serverTime:3000}));
  assert.equal(c.state.streamId,'server-b');
  assert.equal(c.state.revision,2);
});

test('late message POST response cannot resurrect a deleted message',()=>{
  const c=makeClient(),m={id:'removed',text:'已删除',highlight:false,createdAt:1100};
  c.consume('messages',{messages:[m]});
  c.consume('message_deleted',{id:m.id});
  c.consume('messages',{messages:[m]});
  assert.equal(c.state.messages.length,0);
});

test('late snapshot retains newer chat even without a control revision change',()=>{
  const c=makeClient(),m={id:'new',text:'新的弹幕',highlight:false,createdAt:1400};
  c.consume('messages',{messages:[m]});
  c.accept(snapshot({serverTime:1300}));
  assert.equal(c.state.messages.length,1);
  assert.equal(c.state.messages[0].id,'new');
});

test('profile response cannot overwrite a later personal vote or nickname',async()=>{
  const c=makeClient();let finish;
  c.api=()=>new Promise(resolve=>{finish=resolve;});
  const saving=c.updateProfile('旧昵称');
  c.consume('me',{id:'u',version:4,username:'新昵称',votes:['c'],bannedUntil:0});
  finish({me:{id:'u',version:2,username:'旧昵称',votes:[],bannedUntil:0}});
  assert.equal(await saving,true);
  assert.equal(c.state.me.username,'新昵称');
  assert.deepEqual(c.state.me.votes,['c']);
});

test('profile response from previous identity is ignored after recovery',async()=>{
  const c=makeClient();let finish;
  c.api=()=>new Promise(resolve=>{finish=resolve;});
  const saving=c.updateProfile('观众甲');
  ++c.identityEpoch;c.state=null;
  c.accept(snapshot({me:{id:'other',version:1,username:'观众乙',votes:[],bannedUntil:0}}));
  finish({me:{id:'u',version:99,username:'观众甲',votes:[],bannedUntil:0}});
  assert.equal(await saving,false);
  assert.equal(c.state.me.username,'观众乙');
});

test('homepage follows show change while direct link remains pinned',()=>{
  const root=makeClient();root.showSlug='default';let switched=0;
  root.addEventListener('show-changed',()=>switched++);
  root.consume('show_changed',{activeSlug:'night'});
  assert.equal(switched,1);
  const direct=makeClient();direct.showSlug='default';direct.directShow='default';
  direct.addEventListener('show-changed',()=>switched++);
  direct.consume('show_changed',{activeSlug:'night'});
  assert.equal(switched,1);assert.equal(direct.showSlug,'default');
});

test('all requests use selected show and explicit entry mode',()=>{
  const c=makeClient();c.showSlug='friday';
  assert.equal(c.endpoint('/api/votes/c'),'/api/votes/c?show=friday&entry=root');
  c.directShow='friday';
  assert.equal(c.endpoint('/api/events'),'/api/events?show=friday&entry=direct');
});

test('late response from a previous show is discarded',async()=>{
  const c=makeClient();const original=globalThis.fetch;let finish;
  globalThis.fetch=()=>new Promise(resolve=>{finish=resolve;});
  try{
    const request=c.api('/api/snapshot');++c.contextEpoch;
    finish({ok:true,json:async()=>snapshot()});
    await assert.rejects(request,{name:'AbortError'});
  }finally{globalThis.fetch=original;}
});

test('only actor-pack imports extend the request timeout and internal options never reach fetch',async(t)=>{
  const c=new VoteClient(true);c.accept(snapshot());
  const durations=[],requests=[],cleared=[];
  t.mock.method(globalThis,'setTimeout',(_callback,duration)=>{durations.push(duration);return durations.length;});
  t.mock.method(globalThis,'clearTimeout',timer=>cleared.push(timer));
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    requests.push({path,options});return {ok:true,json:async()=>({ok:true,state:snapshot()})};
  });
  await c.action('upsert_contestant',{contestant:{name:'导师'}});
  await c.action('apply_actor_pack',{packId:'finals-2026',migrateRoles:true});
  await c.api('/api/admin/state');
  assert.deepEqual(durations,[12000,90000,12000]);
  assert.deepEqual(cleared,[1,2,3]);
  assert(requests.every(({options})=>!Object.hasOwn(options,'timeoutMs')));
  assert(requests.every(({options})=>options.signal instanceof AbortSignal));
  assert.equal(JSON.parse(requests[1].options.body).action,'apply_actor_pack');
});

test('raffle samples are bounded to the current stream/control round and never rewind',()=>{
  const c=makeClient();c.accept({...c.state,live:{mode:'raffle',raffle:{id:'r',peers:[],participants:0}}});
  const sample={streamId:'server-a',revision:1,serverTime:1500,roundId:'r',participants:200,peers:[{id:'p',progress:12}]};
  c.consume('raffle',sample);assert.equal(c.state.live.raffle.participants,200);
  for(const old of [{streamId:'other'}, {revision:0}, {roundId:'old'}, {serverTime:1400}]) c.consume('raffle',{...sample,...old,participants:1});
  assert.equal(c.state.live.raffle.participants,200);
  c.accept(snapshot({serverTime:1200,live:{mode:'raffle',raffle:{id:'r',participants:3,peers:[]}}}));
  assert.equal(c.state.live.raffle.participants,200);
});

test('late personal events cannot remove joined/progress in the current raffle round',()=>{
  const c=makeClient();c.accept({...c.state,live:{mode:'raffle',raffle:{id:'r'}},me:{...c.state.me,raffle:{roundId:'r',joined:true,sequence:4,progress:15}}});
  c.consume('me',{...c.state.me,version:2,raffle:{roundId:'old',joined:true,sequence:99,progress:100}});
  assert.equal(c.state.me.raffle.roundId,'r');assert.equal(c.state.me.raffle.progress,15);
  c.acceptRaffleMe({roundId:'r',joined:true,sequence:3,progress:1});assert.equal(c.state.me.raffle.progress,15);
});

test('latest media clock survives delayed snapshots and older screen reports',()=>{
  const c=makeClient();c.accept({...c.state,live:{mode:'finale',finale:{revision:7,position:0,startedAt:1000,playing:true}}});
  c.consume('finale_clock',{streamId:'server-a',revision:1,serverTime:3000,finale:{revision:7,position:2,startedAt:3000,playing:true}});
  c.accept(snapshot({serverTime:1500,live:{mode:'finale',finale:{revision:7,position:0,startedAt:1000,playing:true}}}));
  assert.equal(c.state.live.finale.position,2);
  c.consume('finale_clock',{streamId:'server-a',revision:1,serverTime:4000,finale:{revision:6,position:1}});
  assert.equal(c.state.live.finale.revision,7);
});

test('inactive live modes and irrevocable mentor votes never send cancellation writes',async()=>{
  const c=makeClient();let calls=0;c.api=async()=>{calls++;return {};};
  c.accept({...c.state,live:{mode:'finale'}});assert.equal(await c.vote(c.state.contestants[0],true),false);
  c.accept({...c.state,live:{mode:'vote'}});
  assert.equal(await c.vote({...c.state.contestants[0],role:'mentor'},false),false);
  assert.equal(calls,0);
});

test('clock offset uses request midpoint and prefers less delayed samples',()=>{
  const c=makeClient();c.measureClock(1200,1000,1100);assert.equal(c.serverOffset,150);
  c.measureClock(2100,1400,2400);assert.equal(c.serverOffset,150);
  c.measureClock(2700,2500,2540);assert.equal(c.serverOffset,180);
});

test('a late progress acknowledgement for a replaced identity is ignored',async()=>{
  const c=makeClient();c.accept({...c.state,live:{mode:'raffle',raffle:{id:'r'}}});let finish;
  c.api=()=>new Promise(resolve=>finish=resolve);
  const request=c.raffleProgress({roundId:'r',sequence:1,progress:1});
  ++c.identityEpoch;c.state=null;c.accept(snapshot({me:{id:'other',votes:[],version:1},live:{mode:'raffle',raffle:{id:'r'}}}));
  finish({me:{roundId:'r',joined:true,progress:1,sequence:1}});
  assert.equal(await request,null);assert.equal(c.state.me.raffle,undefined);
});

test('compatibility polling discovers short rounds from a tiny revision probe',()=>{
  const c=makeClient(), pulse={revision:1,streamId:'server-a',mode:'vote'};
  assert.equal(c.pollNeedsSnapshot(pulse,Date.now()),false);
  assert.equal(c.pollNeedsSnapshot({...pulse,revision:2,mode:'raffle'},Date.now()),true);
  assert.equal(c.pollNeedsSnapshot({...pulse,mode:'finale'},Date.now()),true);
  assert.equal(c.pollNeedsSnapshot(pulse,Date.now()-15000),true);
  assert.equal(c.pollNeedsSnapshot({...pulse,streamId:'restart'},Date.now()),true);
});

