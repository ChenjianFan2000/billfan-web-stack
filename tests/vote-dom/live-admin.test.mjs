/**
 * Non-visual integration checks: actual HTML/ES modules run in JSDOM, with a
 * deliberately in-memory fetch/SSE fake. No browser, networking, or screenshots.
 * Run from this directory: npm ci && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM, VirtualConsole} from 'jsdom';

const ROOT=fileURLToPath(new URL('../../services/vote/static/',import.meta.url));
const ORIGIN='https://vote.billfan.cn';
const PASSWORD='test-only-dom-password';
const TOKEN='v'.repeat(43);
const clone=value=>JSON.parse(JSON.stringify(value));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const errors=[];
process.on('unhandledRejection',error=>errors.push(error?.stack||String(error)));

async function until(predicate,label,timeout=3500){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(predicate())return;await pause(10);}
  throw new Error('DOM wait timed out: '+label);
}

class MockApi {
  constructor(options={}){
    this.calls=[];this.streams=new Set();this.admin=Boolean(options.admin);
    this.revision=5;this.clock=Date.now();this.currentId='c_1';this.title='旦口喜剧大赛';
    this.me={id:'u_one',username:options.username||'',votes:options.votes||[],version:1,bannedUntil:0};
    this.contestants=[
      {id:'c_1',name:'姜饼',group:'新人组',order:0,status:'performing',voting:'open',epoch:1,published:false,rawVotes:2,adjustmentTotal:0,adjustments:[]},
      {id:'c_2',name:'小鱼',group:'公开组',order:1,status:'performed',voting:'locked',epoch:3,published:true,rawVotes:11,adjustmentTotal:1,adjustments:[{id:'a_1',delta:1,reason:'现场互动奖励',public:true,createdAt:this.clock}]},
      {id:'c_3',name:'阿北',group:'新人组',order:2,status:'upcoming',voting:'pending',epoch:0,published:false,rawVotes:0,adjustmentTotal:0,adjustments:[]}
    ];
    this.messages=[];this.audit=[];this.closed=false;
    this.showSlug='default';this.activeSlug='default';this.showRevision=0;
    this.shows=[{slug:'default',title:this.title,url:'/s/default'}];
  }
  state(admin=false){
    return clone({revision:this.revision,streamId:'mock-process',serverTime:++this.clock,title:this.title,currentId:this.currentId,
      show:{slug:this.showSlug,title:this.title,url:'/s/'+this.showSlug},analytics:{audienceCount:4,currentStageNewAudience:2},
      contestants:this.contestants.map(c=>({id:c.id,name:c.name,group:c.group,order:c.order,status:c.status,voting:c.voting,epoch:c.epoch,published:c.published,
        votes:admin||c.published?Math.max(0,c.rawVotes+c.adjustmentTotal):null,
        adjustments:admin?c.adjustments:c.published?c.adjustments.filter(a=>a.public).map(({public:_,...a})=>a):[],
        ...(admin?{rawVotes:c.rawVotes,adjustmentTotal:c.adjustmentTotal}:{})})),
      messages:this.messages.filter(m=>admin||!m.deleted).map(m=>admin?m:{id:m.id,text:m.text,username:m.username,highlight:m.highlight,createdAt:m.createdAt}),
      limits:{voteMs:50,messageMs:50,maxMessageLength:80},...(admin?{audit:this.audit}:{})});
  }
  snapshot(){return {...this.state(),me:clone(this.me)};}
  json(value,status=200){return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});}
  fail(code,message,status=409,extra={}){return this.json({error:{code,message},...extra},status);}
  emit(type,data,admin=false){
    const frame=new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n');
    for(const item of this.streams){if(item.admin===admin&&!item.closed)item.controller.enqueue(frame);}
  }
  updateControl(){this.emit('state',this.state());this.emit('admin_state',this.state(true),true);}
  stream(admin,signal){
    const item={admin,closed:false,controller:null};
    const body=new ReadableStream({
      start:controller=>{
        item.controller=controller;this.streams.add(item);
        const initial=admin?this.state(true):this.snapshot();
        controller.enqueue(new TextEncoder().encode('event: '+(admin?'admin_state':'snapshot')+'\ndata: '+JSON.stringify(initial)+'\n\n'));
      },
      cancel:()=>{item.closed=true;this.streams.delete(item);}
    });
    const stop=()=>{if(!item.closed){item.closed=true;try{item.controller.close();}catch(_){}this.streams.delete(item);}};
    if(signal?.aborted)stop();else signal?.addEventListener('abort',stop,{once:true});
    return new Response(body,{status:200,headers:{'content-type':'text/event-stream'}});
  }
  async fetch(input,options={}){
    const url=new URL(String(input),ORIGIN);assert.equal(url.origin,ORIGIN,'All application requests stay same-origin');
    const method=options.method||'GET';const body=options.body?JSON.parse(options.body):null;
    this.calls.push({path:url.pathname,url:url.href,method,body,headers:options.headers});
    if(this.closed)throw new Error('Mock server closed');
    if(url.pathname==='/api/entry')return this.json({slug:url.searchParams.get('show')||this.activeSlug,title:this.title,activeSlug:this.activeSlug});
    if(url.pathname==='/api/admin/shows'){
      let managedSlug;
      if(method==='POST'){
        if(body.action==='create'){managedSlug=body.slug||'show-1234abcd';this.shows.push({slug:managedSlug,title:body.title,url:'/s/'+managedSlug});}
        if(body.action==='activate')this.activeSlug=body.slug;
        this.showRevision++;
      }
      return this.json({shows:this.shows,activeSlug:this.activeSlug,revision:this.showRevision,...(managedSlug?{managedSlug}:{})});
    }
    if(url.pathname==='/api/admin/state'&&url.searchParams.get('show'))this.showSlug=url.searchParams.get('show');
    if(url.pathname==='/api/admin/state'&&this.holdInitialAdminProbe&&!this.probeHeld){
      this.probeHeld=true;
      const response=this.fail('admin_required','请重新登录',401);
      return new Promise(resolve=>{this.releaseInitialAdminProbe=()=>resolve(response);});
    }
    if(url.pathname==='/api/session')return this.json({token:TOKEN,userId:this.me.id,recoveryCode:TOKEN,restored:'token',snapshot:this.snapshot()});
    if(url.pathname==='/api/snapshot')return this.json(this.snapshot());
    if(url.pathname==='/api/profile'){
      assert.equal(method,'PUT');
      this.me.username=body.username;this.me.version++;
      this.emit('me',clone(this.me));return this.json({me:clone(this.me)});
    }
    if(url.pathname==='/api/events')return this.stream(false,options.signal);
    if(url.pathname.startsWith('/api/votes/')){
      const id=decodeURIComponent(url.pathname.split('/').at(-1));const c=this.contestants.find(c=>c.id===id);
      if(c.voting!=='open')return this.fail('vote_locked','该选手已经锁票',409,{state:this.state()});
      const before=this.me.votes.includes(id);
      this.me.votes=this.me.votes.filter(value=>value!==id);
      if(body.voted)this.me.votes.push(id);
      if(before!==body.voted){this.me.version++;c.rawVotes+=body.voted?1:-1;}
      this.emit('me',clone(this.me));
      return this.json({voted:body.voted,contestantId:id,me:clone(this.me),revision:this.revision,replayed:false});
    }
    if(url.pathname==='/api/messages'){
      const message={id:'m_'+(this.messages.length+1),text:body.text,username:this.me.username||'现场观众',highlight:false,createdAt:++this.clock,userId:this.me.id,deleted:false};
      this.messages.push(message);this.emit('messages',{messages:[message]});
      return this.json({message,replayed:false});
    }
    if(url.pathname==='/api/admin/session'){
      if(body.password!==PASSWORD)return this.fail('invalid_password','管理密码不正确',401);
      this.admin=true;return this.json({ok:true,state:this.state(true)});
    }
    if(url.pathname.startsWith('/api/admin/')&&!this.admin)return this.fail('admin_required','请重新登录',401);
    if(url.pathname==='/api/admin/state')return this.json(this.state(true));
    if(url.pathname==='/api/admin/events')return this.stream(true,options.signal);
    if(url.pathname==='/api/admin/logout'){this.admin=false;return this.json({ok:true});}
    if(url.pathname==='/api/admin/action')return this.action(body);
    throw new Error('Unexpected mock request '+method+' '+url.pathname);
  }
  action(body){
    if(this.conflictOnce){this.conflictOnce=false;this.revision++;return this.fail('revision_conflict','另一位管理员已更新',409,{state:this.state(true)});}
    assert.equal(body.expectedRevision,this.revision,'Mutations carry current revision');
    assert.ok(body.requestId?.length>=8,'Mutations carry a unique request id');
    const c=this.contestants.find(c=>c.id===body.contestantId);
    switch(body.action){
      case 'lock':c.voting='locked';c.epoch++;break;
      case 'open':c.voting='open';c.epoch++;break;
      case 'lock_all':for(const c of this.contestants)if(c.voting==='open'){c.voting='locked';c.epoch++;}break;
      case 'select':{
        const previous=this.contestants.find(c=>c.id===this.currentId);
        if(previous&&previous.id!==c.id){previous.status='performed';if(body.lockPrevious){previous.voting='locked';previous.epoch++;}}
        this.currentId=c.id;c.status='performing';break;
      }
      case 'set_status':c.status=body.status;if(this.currentId===c.id&&c.status!=='performing')this.currentId=null;break;
      case 'publish':for(const c of this.contestants)if(body.contestantIds.includes(c.id))c.published=body.visible;break;
      case 'upsert_contestant':case 'import_contestants':{
        const values=body.action==='import_contestants'?body.contestants:[body.contestant];
        for(const v of values){
          if(v.name.length>60||v.group.length>40)return this.fail('invalid_input','组别需为 1 至 40 个字符',422);
          const old=this.contestants.find(c=>c.id===v.id);
          if(old)Object.assign(old,v);
          else this.contestants.push({...v,id:'c_'+(this.contestants.length+1),status:'upcoming',voting:'pending',epoch:0,published:false,rawVotes:0,adjustmentTotal:0,adjustments:[]});
        }break;
      }
      case 'adjust':{
        const a={id:'a_'+(c.adjustments.length+1),delta:body.delta,reason:body.reason,public:body.public,createdAt:++this.clock};
        c.adjustmentTotal+=body.delta;c.adjustments.push(a);break;
      }
      case 'message':this.messages.push({id:'m_'+(this.messages.length+1),text:body.text,highlight:body.highlight??true,createdAt:++this.clock,userId:null,deleted:false});break;
      case 'delete_message':this.messages.find(m=>m.id===body.messageId).deleted=true;break;
      case 'ban':this.me.bannedUntil=body.seconds?Date.now()+body.seconds*1000:0;this.me.version++;this.emit('me',clone(this.me));break;
      case 'settings':this.title=body.title;break;
      case 'remove_contestant':this.contestants=this.contestants.filter(c=>c.id!==body.contestantId);break;
      default:throw new Error('Unimplemented action '+body.action);
    }
    this.revision++;this.audit.unshift({id:this.revision,action:body.action,detail:body,createdAt:++this.clock});
    this.updateControl();return this.json({ok:true,state:this.state(true),replayed:false});
  }
  close(){this.closed=true;for(const item of this.streams){item.closed=true;try{item.controller.close();}catch(_){}}this.streams.clear();}
}

async function fixture(page,{url,server=new MockApi()}={}){
  const localErrors=[];const vc=new VirtualConsole();
  vc.on('jsdomError',error=>localErrors.push(error.stack||String(error)));
  const dom=new JSDOM(await fs.readFile(path.join(ROOT,page+'.html'),'utf8'),{url:url||ORIGIN+(page==='index'?'/':'/'+page),runScripts:'outside-only',virtualConsole:vc});
  const w=dom.window;
  Object.defineProperty(w.document,'hidden',{value:false,writable:true,configurable:true});
  w.matchMedia=media=>({matches:false,media,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
  w.BroadcastChannel=class {postMessage(){}close(){}};
  w.TextEncoder=TextEncoder;w.TextDecoder=TextDecoder;w.Response=Response;w.ReadableStream=ReadableStream;
  w.fetch=(...args)=>server.fetch(...args);
  let clipboard='';Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async value=>{clipboard=value;}}});
  w.addEventListener('error',event=>localErrors.push(event.error?.stack||event.message));
  w.addEventListener('unhandledrejection',event=>localErrors.push(event.reason?.stack||String(event.reason)));
  const context=dom.getInternalVMContext(), modules=new Map();
  async function load(file){
    if(modules.has(file))return modules.get(file);
    const pending=(async()=>{
      const module=new vm.SourceTextModule(await fs.readFile(file,'utf8'),{context,identifier:file});
      await module.link((specifier,reference)=>load(path.resolve(path.dirname(reference.identifier),specifier.split('?')[0])));
      return module;
    })();
    modules.set(file,pending);
    return pending;
  }
  await (await load(path.join(ROOT,page==='admin'?'admin.js':'app.js'))).evaluate();
  const $=selector=>w.document.querySelector(selector), $$=selector=>[...w.document.querySelectorAll(selector)];
  const click=selector=>{const element=typeof selector==='string'?$(selector):selector;assert.ok(element,'click target exists');element.click();};
  const input=(selector,value)=>{const e=$(selector);e.value=value;e.dispatchEvent(new w.Event('input',{bubbles:true}));};
  const change=selector=>$(selector).dispatchEvent(new w.Event('change',{bubbles:true}));
  const submit=selector=>$(selector).dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const clean=()=>{
    w.document.hidden=true;w.document.dispatchEvent(new w.Event('visibilitychange'));server.close();dom.window.close();
    assert.deepEqual(localErrors,[],'No DOM runtime errors');
  };
  return {w,$,$$,click,input,change,submit,server,clean,localErrors,get clipboard(){return clipboard;}};
}

class LiveMockApi extends MockApi {
  constructor(){
    super({admin:true});this.contestants[0].role='mentor';
    this.live={mode:'vote',eggThresholds:[10,30,60],prizes:[],raffle:null,finale:{bpm:140.95,rhythm:'straight',hue:225,saturation:78,density:70,speed:1,auto:true,offsetMs:0,playing:false,requestedPlaying:false,position:0,startedAt:0,revision:0}};
    this.users=[{id:'u_1',username:'善良的<svg onload=x>',nicknameStatus:'active',nicknameReason:'',lastSeenAt:Date.now(),active:true},{id:'u_2',username:'热情的小猫',nicknameStatus:'active',nicknameReason:'',lastSeenAt:Date.now(),active:true}];this.roster=[];
  }
  state(admin=false){const state=super.state(admin);state.live=clone(this.live);state.contestants=state.contestants.map(c=>{const actor=this.contestants.find(x=>x.id===c.id);return {...c,role:actor?.role||'contestant',posterUrl:actor?.posterUrl||'',portraitUrl:actor?.portraitUrl||'',eggVariants:actor?.eggVariants||[],posterFace:actor?.posterFace||{x:50,y:28,scale:1.5}};});return state;}
  async fetch(input,options={}){
    const url=new URL(String(input),ORIGIN);
    if(url.pathname==='/api/admin/audience')return this.json({users:this.users,total:this.users.length,offset:0,limit:50});
    if(url.pathname==='/api/admin/raffle/players')return this.json({roundId:this.live.raffle?.roundId,activePlayers:this.roster,selectedUserIds:this.live.raffle?.selectedUserIds||[],serverTime:++this.clock,revision:this.revision,streamId:'mock-process'});
    return super.fetch(input,options);
  }
  action(body){
    const recognized=['live_mode','live_settings','nickname_review','raffle_prize','raffle_delete_prize','raffle_start','raffle_select','raffle_finish','finale_settings','finale_transport'];
    if(!recognized.includes(body.action))return super.action(body);
    assert.equal(body.expectedRevision,this.revision);assert.ok(body.requestId.length>=8);
    switch(body.action){
      case 'live_mode':{
        if(body.mode==='mentor_result'){const actor=this.contestants.find(c=>c.id===body.contestantId);if(!actor||actor.role!=='mentor'||!actor.published||actor.voting!=='locked')return this.fail('mentor_result_unavailable','请先锁定导师投票并公布鸡蛋数。');}
        this.live.mode=body.mode;this.live.resultContestantId=body.contestantId||null;break;
      }
      case 'live_settings':this.live.eggThresholds=body.eggThresholds;break;
      case 'nickname_review':{const user=this.users.find(x=>x.id===body.userId);user.nicknameStatus=body.decision==='reject'?'rejected':'active';user.nicknameReason=body.reason||'';break;}
      case 'raffle_prize':{const p={...body.prize,id:body.prize.id||'p_'+(this.live.prizes.length+1)};const index=this.live.prizes.findIndex(x=>x.id===p.id);if(index>=0)this.live.prizes[index]=p;else this.live.prizes.push(p);break;}
      case 'raffle_delete_prize':this.live.prizes=this.live.prizes.filter(p=>p.id!==body.prizeId);break;
      case 'raffle_start':{const p=this.live.prizes.find(p=>p.id===body.prizeId);this.live.mode='raffle';this.live.raffle={id:'r_1',roundId:'r_1',prizeId:p.id,prize:p,status:'running',startedAt:Date.now(),endsAt:Date.now()+p.duration*1000,participants:2,peers:[],selectedUserIds:[],winners:[]};this.roster=this.users.map((u,i)=>({id:u.id,username:u.username,progress:50+i*120,active:true}));break;}
      case 'raffle_select':this.live.raffle.selectedUserIds=body.userIds;break;
      case 'raffle_finish':if(body.userIds!==undefined)this.live.raffle.selectedUserIds=body.userIds;this.live.raffle.status='finished';this.live.raffle.winners=this.roster.filter(p=>this.live.raffle.selectedUserIds.includes(p.id));break;
      case 'finale_settings':Object.assign(this.live.finale,body.settings);this.live.finale.revision++;break;
      case 'finale_transport':{const f=this.live.finale;if(body.position!==undefined)f.position=body.position;if(body.command==='reset')f.position=0;if(['play','pause','reset'].includes(body.command))f.playing=f.requestedPlaying=body.command==='play';f.startedAt=Date.now();f.revision++;break;}
    }
    this.revision++;this.audit.unshift({id:this.revision,action:body.action,detail:body,createdAt:++this.clock});this.updateControl();return this.json({ok:true,state:this.state(true),replayed:false});
  }
}

test('new admin: actor role and face controls reach upsert without losing existing fields',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');
    const row=f.$$('.admin-contestant')[0];f.click([...row.querySelectorAll('button')].find(b=>b.textContent==='编辑'));
    assert.equal(f.$('#contestant-role').value,'mentor');f.$('#contestant-role').value='contestant';f.input('#contestant-face-x','62');f.input('#contestant-face-y','22');f.input('#contestant-face-scale','2');f.submit('#contestant-form');
    await until(()=>f.$('#contestant-dialog').hidden,'saved actor');
    const request=f.server.calls.find(c=>c.body?.action==='upsert_contestant');assert.equal(request.body.contestant.role,'contestant');assert.deepEqual(request.body.contestant.posterFace,{x:62,y:22,scale:2});assert.equal(request.body.contestant.name,'姜饼');
  }finally{f.clean();}
});
test('new admin: replacing a vertical poster immediately updates the real portrait and supports face targeting',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');
    const row=f.$$('.admin-contestant')[0];f.click([...row.querySelectorAll('button')].find(b=>b.textContent==='编辑'));
    f.w.URL.createObjectURL=()=>ORIGIN.replace('https:','blob:https:')+'/new-poster';f.w.URL.revokeObjectURL=()=>{};
    const file=new f.w.File(['poster'],'vertical.png',{type:'image/png'});Object.defineProperty(f.$('#contestant-poster'),'files',{value:[file],configurable:true});
    f.change('#contestant-poster');
    const poster=f.$('#contestant-poster-preview'),portrait=f.$('#contestant-face-preview');
    for(const image of [poster,portrait]){Object.defineProperty(image,'naturalWidth',{value:1000,configurable:true});Object.defineProperty(image,'naturalHeight',{value:2000,configurable:true});}
    poster.getBoundingClientRect=()=>({left:0,top:0,width:200,height:280});
    f.input('#contestant-face-scale','6');portrait.dispatchEvent(new f.w.Event('load'));
    poster.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true,clientX:65,clientY:56}));
    assert.equal(f.$('#contestant-face-x').value,'25');assert.equal(f.$('#contestant-face-y').value,'20');assert.equal(f.$('#contestant-face-scale').max,'8');
    assert.equal(portrait.src,'blob:'+ORIGIN+'/new-poster');assert.equal(portrait.dataset.portrait,'poster');
    assert.equal(portrait.style.width,'600%');assert.equal(portrait.style.height,'1200%');assert.equal(portrait.style.left,'-100%');assert.equal(portrait.style.top,'-190%');
    assert.ok(parseFloat(f.$('.poster-face-guide').style.width)>23,'crop guide follows the same face scale');
    poster.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true,clientX:5,clientY:56}));assert.equal(f.$('#contestant-face-x').value,'25','letterboxing does not change face coordinates');
  }finally{f.clean();}
});
test('new admin: names render as text and reject/restore updates server state',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');f.click('[data-tab="audience"]');await until(()=>f.$$('.audience-card').length===2,'names loaded');
    assert.equal(f.$$('#audience-list svg').length,0);assert.ok(f.$('#audience-list').textContent.includes('<svg onload=x>'));
    f.click(f.$('[data-review="reject"]'));f.input('#nickname-review-reason','请改成友善的昵称');f.submit('#nickname-review-form');
    await until(()=>f.server.users[0].nicknameStatus==='rejected'&&f.$('#nickname-review-dialog').hidden,'rejected');
    await until(()=>f.$('[data-review="approve"]'),'restore offered');f.click('[data-review="approve"]');await until(()=>f.server.users[0].nicknameStatus==='active','restored');
  }finally{f.clean();}
});
test('new admin: continuous ranking slider and complete drawing workflow remain on homepage',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');
    assert.equal(f.$('#panel-live').hidden,true);
    assert.ok(f.$('#home-mentor').contains(f.$('#mentor-result-form')));
    assert.ok(f.$('#home-finale').contains(f.$('#finale-play')));
    f.click('[data-tab="live"]');f.click('#new-raffle-prize');f.input('#raffle-prize-name','快乐大奖');f.input('#raffle-duration','9');f.input('#raffle-winner-count','1');f.input('#raffle-ranking-bias','100');
    assert.match(f.$('#raffle-ranking-bias-help').textContent,/前 1 名/);
    f.submit('#raffle-prize-form');assert.equal(f.$('#raffle-prize-error').hidden,false);assert.equal(f.server.live.prizes.length,0);
    f.input('#raffle-duration','30');f.input('#raffle-ranking-bias','62.5');f.submit('#raffle-prize-form');await until(()=>f.server.live.prizes.length===1&&f.$('#raffle-prize-form').hidden,'prize saved');
    assert.equal(f.server.live.prizes[0].rankingBias,62.5);assert.equal(f.server.live.prizes[0].weights,undefined);
    f.click('[data-tab="lineup"]');f.click('[data-scene-tab="raffle"]');assert.equal(f.$('#panel-live').hidden,true);assert.equal(f.$('#home-raffle').open,true);
    f.click('#raffle-start');f.click('#confirm-submit');await until(()=>f.$$('.raffle-player').length===2,'full players loaded');
    assert.ok(f.$('#home-raffle').contains(f.$('#raffle-player-search')));assert.ok(f.$('#home-raffle').contains(f.$('#raffle-finish')));
    assert.ok(f.$('#raffle-player-list').textContent.includes('170 m'),'raw progress not capped at 100');
    const selected=f.$$('.raffle-player').find(row=>row.textContent.includes('热情的小猫')).querySelector('input');selected.checked=true;selected.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    assert.equal(f.$('#save-and-finish-raffle').disabled,false);f.click('#save-and-finish-raffle');assert.match(f.$('#confirm-text').textContent,/保存当前勾选的 1 位/);f.click('#confirm-submit');
    await until(()=>f.$('#raffle-winners').textContent.includes('热情的小猫'),'winner rendered');
    assert.equal(f.server.live.raffle.status,'finished');assert.equal(f.$('#save-raffle-selected').disabled,true);
    const draws=f.server.calls.filter(c=>c.body?.action==='raffle_finish');assert.equal(draws.length,1);assert.deepEqual(draws[0].body.userIds,['u_2']);
    assert.equal(f.server.calls.filter(c=>c.body?.action==='raffle_select').length,0,'saving selections and drawing is atomic');
  }finally{f.clean();}
});
test('new admin: legacy prizes switch to slider rules only when saved',async()=>{
  const server=new LiveMockApi();server.live.prizes=[{id:'p_old',name:'旧奖种',description:'',duration:30,winnerCount:2,weights:[{minProgress:0,weight:1},{minProgress:20,weight:3}]}];
  const f=await fixture('admin',{server});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');f.click('[data-tab="live"]');f.click('#edit-raffle-prize');
    assert.equal(f.$('#raffle-legacy-hint').hidden,false);assert.equal(f.$('#raffle-ranking-bias').value,'50');assert.equal(server.live.prizes[0].rankingBias,undefined);
    f.input('#raffle-ranking-bias','0');assert.match(f.$('#raffle-ranking-bias-help').textContent,/机会相同/);f.submit('#raffle-prize-form');
    await until(()=>server.live.prizes[0].rankingBias===0,'equal probability saved');assert.equal(server.live.prizes[0].weights,undefined);
  }finally{f.clean();}
});
test('new admin: an old drawing confirmation cannot finish a replacement round',async()=>{
  const server=new LiveMockApi();server.live.prizes=[{id:'p_1',name:'大奖',duration:30,winnerCount:1,rankingBias:100}];const f=await fixture('admin',{server});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');f.click('#raffle-start');f.click('#confirm-submit');await until(()=>!f.$('#raffle-finish').disabled,'round ready');f.click('#raffle-finish');
    server.live.raffle={...server.live.raffle,id:'r_replacement',roundId:'r_replacement'};server.updateControl();await pause(30);f.click('#confirm-submit');await pause(30);
    assert.equal(server.calls.filter(c=>c.body?.action==='raffle_finish').length,0);assert.equal(server.live.raffle.status,'running');
  }finally{f.clean();}
});
test('new admin: homepage publishes current actor without selecting lineup rows',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#publish-current').disabled,'admin live');f.click('#publish-current');await until(()=>f.server.contestants[0].published&&!f.$('#publish-current').disabled,'published');
    assert.match(f.$('#publish-current').textContent,/隐藏/);f.click('#publish-current');await until(()=>!f.server.contestants[0].published,'hidden again');
  }finally{f.clean();}
});
test('new admin: finale settings survive stream refresh and transport follows selected mode',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');f.click('[data-tab="live"]');assert.equal(f.$('#finale-play').disabled,true);f.click('#finale-prepare');await until(()=>!f.$('#finale-play').disabled,'finale ready');
    for(const key of ['bpm','rhythm','hue'])assert.equal(f.$('#finale-'+key).disabled,true,'Song-controlled setting stays locked in automatic mode');
    for(const key of ['saturation','density','speed','offset'])assert.equal(f.$('#finale-'+key).disabled,false,'Automatic mode retains artistic master controls');
    f.click('[data-finale-offset="20"]');f.server.updateControl();await pause(30);assert.equal(f.$('#finale-offset').value,'20','Unsaved alignment nudge survives a stream refresh');
    f.$('#finale-auto').value='false';f.change('#finale-auto');assert.equal(f.$('#finale-bpm').disabled,false);
    f.input('#finale-bpm','136');f.input('#finale-offset','1500');f.server.updateControl();await pause(30);assert.equal(f.$('#finale-bpm').value,'136','unsaved parameters retained');f.submit('#finale-settings-form');await until(()=>f.server.live.finale.bpm===136&&!f.$('#finale-play').disabled,'params saved');assert.equal(f.server.live.finale.offsetMs,1500);assert.equal(f.server.live.finale.auto,false);
    f.click('#finale-play');await until(()=>f.server.live.finale.playing&&!f.$('#finale-pause').disabled,'playing');f.click('#finale-pause');await until(()=>!f.server.live.finale.playing&&!f.$('#finale-play').disabled,'paused');f.input('#finale-seek','20');f.submit('#finale-seek-form');await until(()=>f.server.live.finale.position===20&&!f.$('#finale-reset').disabled,'seek');f.click('#finale-reset');f.click('#confirm-submit');await until(()=>f.server.live.finale.position===0,'reset');
    assert.equal(f.$('#open-stage-screen').getAttribute('href'),'/s/default/screen');
  }finally{f.clean();}
});
test('new admin: mentor reveal locks and publishes before switching scene',async()=>{
  const f=await fixture('admin',{server:new LiveMockApi()});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');f.click('[data-tab="live"]');assert.equal(f.$('#mentor-result-select').value,'c_1');f.submit('#mentor-result-form');f.click('#confirm-submit');await until(()=>f.server.live.mode==='mentor_result','reveal');
    const actions=f.server.calls.filter(c=>c.body?.action).map(c=>c.body.action);assert.deepEqual(actions,['lock','publish','live_mode']);assert.equal(f.server.contestants[0].voting,'locked');assert.equal(f.server.contestants[0].published,true);
  }finally{f.clean();}
});
test('new admin: revealing an unopened mentor locks voting before publication',async()=>{
  const server=new LiveMockApi();server.contestants[0].voting='pending';const f=await fixture('admin',{server});
  try{
    await until(()=>!f.$('#mentor-result-form button').disabled,'mentor controls ready');f.submit('#mentor-result-form');f.click('#confirm-submit');await until(()=>server.live.mode==='mentor_result','unopened mentor revealed');
    const actions=server.calls.filter(c=>c.body?.action).map(c=>c.body.action);assert.deepEqual(actions,['lock','publish','live_mode']);assert.equal(server.contestants[0].voting,'locked');
  }finally{f.clean();}
});
test('new admin: mentor confirmation uses current voting state after another admin reopens it',async()=>{
  const server=new LiveMockApi();server.contestants[0].voting='locked';const f=await fixture('admin',{server});
  try{
    await until(()=>!f.$('#mentor-result-form button').disabled,'mentor controls ready');f.submit('#mentor-result-form');
    server.contestants[0].voting='open';server.revision++;server.updateControl();await until(()=>!f.$('#lock-voting').disabled,'reopened state received');f.click('#confirm-submit');
    await until(()=>server.live.mode==='mentor_result','reopened mentor revealed');assert.equal(server.calls.filter(c=>c.body?.action==='lock').length,1);assert.equal(server.contestants[0].voting,'locked');
  }finally{f.clean();}
});
test('new admin: dirty manual choices survive running broadcasts and expire clearly when someone else draws',async()=>{
  const server=new LiveMockApi();server.live.prizes=[{id:'p_1',name:'大奖',duration:30,winnerCount:1,rankingBias:100}];const f=await fixture('admin',{server});
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');f.click('#raffle-start');f.click('#confirm-submit');await until(()=>f.$$('.raffle-player').length===2,'players ready');
    const cat=()=>f.$$('.raffle-player').find(row=>row.textContent.includes('热情的小猫')).querySelector('input');cat().checked=true;cat().dispatchEvent(new f.w.Event('change',{bubbles:true}));
    server.live.raffle.selectedUserIds=['u_1'];server.revision++;server.updateControl();await pause(30);assert.equal(cat().checked,true,'live roster refresh keeps local draft');assert.match(f.$('#raffle-selection-hint').textContent,/另一位管理员/);
    server.live.raffle.status='finished';server.live.raffle.winners=[server.roster[0]];server.revision++;server.updateControl();await until(()=>f.$('#raffle-selection-hint').textContent.includes('未保存的勾选没有生效'),'expired selection explained');
    assert.equal(cat().checked,false);assert.equal(f.$$('.raffle-player input:checked').length,1);assert.equal(f.$('#save-and-finish-raffle').disabled,true);assert.match(f.$('#raffle-selected-count').textContent,/已指定 1 人/);
  }finally{f.clean();}
});
test('new admin: homepage freezes the playhead and detects a stale screen without another broadcast',async()=>{
  const server=new LiveMockApi();const f=await fixture('admin',{server});const originalNow=f.w.Date.now;
  try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');const stamp=Date.now();
    server.live.mode='finale';Object.assign(server.live.finale,{playing:true,requestedPlaying:true,position:12,startedAt:stamp,screenSeenAt:stamp,clockSource:'screen',clockStale:false});server.revision++;server.updateControl();
    await until(()=>f.$('#finale-playing-status').textContent==='正在播放','screen initially playing');
    f.w.Date.now=()=>stamp+9000;await until(()=>f.$('#finale-playing-status').textContent==='大屏时钟暂时中断','screen timeout detected locally');assert.equal(f.$('#finale-time').textContent,'00:20');
    f.w.Date.now=()=>stamp+30000;await pause(1100);assert.equal(f.$('#finale-time').textContent,'00:20');assert.match(f.$('#home-finale-status').textContent,/大屏时钟暂时中断/);
  }finally{f.w.Date.now=originalNow;f.clean();}
});
test('new admin: no async errors',async()=>{await pause(30);assert.deepEqual(errors,[]);});


test('admin previews all artwork levels locally without changing votes, publication or live mode',async()=>{
  const server=new LiveMockApi();server.contestants[0].eggVariants=Array.from({length:4},(_,i)=>'/media/posters/preview-'+i+'.webp');
  const f=await fixture('admin',{server});try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');
    const before=server.calls.filter(c=>c.method==='POST').length;
    const preview=[...f.$$('.admin-contestant')[0].querySelectorAll('button')].find(b=>b.textContent==='预览谢幕');f.click(preview);
    assert.equal(f.$('#panel-live').hidden,false);assert.equal(f.$$('.egg-variant-card').length,4);
    f.click('.egg-variant-card[data-egg-level="3"]');
    assert.equal(f.$('#egg-preview-amount').textContent,'60');assert.match(f.$('#egg-preview-image').src,/preview-3.webp$/);
    assert.equal(f.$('.egg-variant-card[data-egg-level="3"]').getAttribute('aria-pressed'),'true');
    assert.equal(server.calls.filter(c=>c.method==='POST').length,before);assert.equal(server.live.mode,'vote');assert.equal(server.contestants[0].published,false);assert.equal(server.contestants[0].rawVotes,2);
    assert.equal(f.$('#inspect-actor-pack').hidden,true,'finals pack is absent from other shows');
  }finally{f.clean();}
});

test('admin previews six tiers locally and preserves legacy boundaries when switching artwork',async()=>{
  const server=new LiveMockApi();server.live.eggThresholds=[10,30,60,80,100];
  server.contestants[0].eggVariants=Array.from({length:6},(_,i)=>'/media/posters/extended-'+i+'.webp');
  Object.assign(server.contestants[1],{role:'mentor',eggVariants:Array.from({length:4},(_,i)=>'/media/posters/legacy-'+i+'.webp')});
  const f=await fixture('admin',{server});try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');
    const before=server.calls.filter(c=>c.method==='POST').length;
    f.click('[data-tab="live"]');
    assert.equal(f.$$('.egg-variant-card').length,6);
    for(const [level,count] of [[4,80],[5,100]]){
      f.click('.egg-variant-card[data-egg-level="'+level+'"]');
      assert.equal(f.$('#egg-preview-amount').textContent,String(count));
      assert.ok(f.$('#egg-preview-image').src.endsWith('extended-'+level+'.webp'));
    }
    f.$('#egg-preview-select').value=server.contestants[1].id;f.$('#egg-preview-select').dispatchEvent(new f.w.Event('change',{bubbles:true}));
    assert.equal(f.$$('.egg-variant-card').length,4);
    assert.equal(f.$('#egg-preview-amount').textContent,'0');
    f.click('.egg-variant-card[data-egg-level="3"]');
    assert.equal(f.$('#egg-preview-amount').textContent,'60');
    assert.match(f.$('#egg-preview-image').src,/legacy-3.webp$/);
    assert.equal(server.calls.filter(c=>c.method==='POST').length,before);
  }finally{f.clean();}
});

class PackMockApi extends LiveMockApi{
  constructor(){super();this.showSlug='show-e13d592d';this.activeSlug=this.showSlug;this.shows.push({slug:this.showSlug,title:'旦口喜剧大赛决赛',url:'/s/'+this.showSlug});}
  async fetch(input,options={}){
    const url=new URL(String(input),ORIGIN);
    if(url.pathname==='/api/admin/actor-packs/finals-2026')return this.json({packId:'finals-2026',title:'决赛海报',showSlug:this.showSlug,digest:'fixture',revision:this.revision,ready:true,actorCount:3,matchedCount:3,needsRoleMigration:true,issues:[],eggThresholds:{before:[10,30,60],after:[10,30,60,80,100],changed:true},actors:this.contestants.map(c=>({id:c.id,name:c.name,roleChanges:c.role!=='mentor',variantCount:6}))});
    return super.fetch(input,options);
  }
  action(body){
    if(body.action!=='apply_actor_pack')return super.action(body);
    assert.equal(body.packId,'finals-2026');assert.equal(body.migrateRoles,true);assert.equal(body.expectedRevision,this.revision);
    this.contestants.forEach(c=>c.role='mentor');this.revision++;this.updateControl();return this.json({ok:true,state:this.state(true),replayed:false});
  }
}

test('finals pack requires successful current preflight and confirms one atomic import',async()=>{
  const server=new PackMockApi();const f=await fixture('admin',{url:ORIGIN+'/admin?show=show-e13d592d',server});try{
    await until(()=>!f.$('#lock-voting').disabled,'admin live');assert.equal(f.$('#inspect-actor-pack').hidden,false);
    f.click('#inspect-actor-pack');await until(()=>!f.$('#apply-actor-pack').disabled,'preflight ready');
    assert.equal(f.$$('.actor-pack-match').length,3);f.click('#apply-actor-pack');
    assert.equal(f.$('#confirm-dialog').hidden,false);
    assert.match(f.$('#actor-pack-status').textContent,/10 \/ 30 \/ 60 \/ 80 \/ 100/);
    assert.match(f.$('#confirm-dialog').textContent,/10 \/ 30 \/ 60 \/ 80 \/ 100/);
    server.revision++;server.updateControl();await until(()=>f.$('#apply-actor-pack').disabled,'preflight invalidated');f.click('#confirm-submit');await pause(15);
    assert.equal(server.calls.filter(c=>c.body?.action==='apply_actor_pack').length,0,'stale review cannot import');
    f.click('#inspect-actor-pack');await until(()=>!f.$('#apply-actor-pack').disabled,'fresh preflight');
    f.click('#apply-actor-pack');f.click('#confirm-submit');await until(()=>f.$('#actor-pack-panel').hidden,'import complete');
    assert.equal(server.calls.filter(c=>c.body?.action==='apply_actor_pack').length,1);assert(server.contestants.every(c=>c.role==='mentor'));assert.equal(server.contestants[0].rawVotes,2);assert.equal(server.currentId,'c_1');
  }finally{f.clean();}
});
