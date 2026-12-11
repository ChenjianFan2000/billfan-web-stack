/** Actual awards controls and HTML in JSDOM; the transport is an in-memory fake. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM,VirtualConsole} from 'jsdom';

const ROOT=fileURLToPath(new URL('../../services/vote/static/',import.meta.url));
const clone=value=>JSON.parse(JSON.stringify(value));
const turn=()=>new Promise(resolve=>setTimeout(resolve,0));
const initialItems=()=>[
  {id:'a1',name:'最佳人气奖',contestantIds:['c1'],showVotes:true},
  {id:'a2',name:'最佳创意奖',contestantIds:['c2','c3'],showVotes:false},
  {id:'a3',name:'特别奖',contestantIds:['c3'],showVotes:false},
];

async function fixture(){
  const errors=[],console=new VirtualConsole();console.on('jsdomError',error=>errors.push(String(error)));
  const dom=new JSDOM(await fs.readFile(path.join(ROOT,'admin.html'),'utf8'),{
    url:'https://vote.billfan.cn/admin',runScripts:'outside-only',virtualConsole:console,
  });
  const w=dom.window,$=selector=>w.document.querySelector(selector),$$=selector=>[...w.document.querySelectorAll(selector)];
  w.matchMedia=()=>({matches:true});
  $('#login-view').hidden=true;$('#admin-main').hidden=false;
  const client={live:true,showSlug:'default',contextEpoch:0,state:{revision:7,title:'旦口喜剧大赛',show:{slug:'default'},contestants:[
    {id:'c1',name:'阿甲',role:'contestant',group:'新人组',order:0},
    {id:'c2',name:'阿乙',role:'mentor',group:'导师组',order:1},
    {id:'c3',name:'阿丙',role:'contestant',group:'公开组',order:2},
  ],live:{mode:'vote',raffle:null,awards:{currentId:null,currentAward:null,items:initialItems()}}}};
  const calls=[],confirmations=[];let busy=false,controls,failNext=false,holdResolve;
  const state=()=>client.state.live.awards;
  async function act(action,values){
    if(busy||!client.live)return false;
    calls.push({action,values:clone(values),revision:client.state.revision,slug:client.showSlug});
    busy=true;controls.availability();
    if(holdResolve===true)await new Promise(resolve=>{holdResolve=resolve;});
    if(failNext){failNext=false;busy=false;controls.render();return false;}
    if(action==='award_save'){
      const value=clone(values.award),old=state().items.find(item=>item.id===value.id);
      if(old)Object.assign(old,value);else state().items.push({...value,id:'a'+(state().items.length+1)});
    }else if(action==='award_reorder')state().items=values.awardIds.map(id=>state().items.find(item=>item.id===id));
    else if(action==='award_delete'){
      state().items=state().items.filter(item=>item.id!==values.awardId);
      if(state().currentId===values.awardId)state().currentId=null;
    }else if(action==='award_standby'){state().currentId=null;client.state.live.mode='awards';}
    else if(action==='award_select'){state().currentId=values.awardId;client.state.live.mode='awards';}
    else if(action==='award_next'){
      const index=state().items.findIndex(item=>item.id===state().currentId);
      state().currentId=state().items[index+1].id;client.state.live.mode='awards';
    }else throw new Error('Unexpected action '+action);
    client.state.revision++;busy=false;controls.render();return true;
  }
  const modules=new Map(),context=dom.getInternalVMContext();
  async function load(file){
    if(modules.has(file))return modules.get(file);
    const pending=(async()=>{
      const module=new vm.SourceTextModule(await fs.readFile(file,'utf8'),{context,identifier:file});
      await module.link((specifier,reference)=>load(path.resolve(path.dirname(reference.identifier),specifier.split('?')[0])));
      return module;
    })();modules.set(file,pending);return pending;
  }
  const module=await load(path.join(ROOT,'admin-awards.js'));await module.evaluate();
  controls=module.namespace.initAdminAwards(client,{act,canAct:()=>client.live&&!busy,confirm:(title,text,callback)=>confirmations.push({title,text,callback})});
  controls.render();
  function input(selector,value){const element=$(selector);element.value=value;element.dispatchEvent(new w.Event('input',{bubbles:true}));}
  function toggle(selector,value=true){const element=$(selector);element.checked=value;element.dispatchEvent(new w.Event('change',{bubbles:true}));}
  function submit(selector){$(selector).dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));}
  const transfer={effectAllowed:'',dropEffect:'',setData(){}};
  function dragEvent(element,type,y=75){
    const event=new w.Event(type,{bubbles:true,cancelable:true});
    Object.defineProperties(event,{clientY:{value:y},dataTransfer:{value:transfer}});element.dispatchEvent(event);return event;
  }
  function startDrag(id){dragEvent($('[data-award-drag="'+id+'"]'),'dragstart');}
  function dropOn(id,after=true){
    const row=$('.award-row[data-award-id="'+id+'"]');row.getBoundingClientRect=()=>({top:0,height:100});
    dragEvent(row,'dragover',after?75:25);dragEvent(row,'drop');
  }
  return {w,$,$$,client,calls,controls,state,input,toggle,submit,startDrag,dropOn,confirmations,
    fail(){failNext=true;},hold(){holdResolve=true;},release(){const resolve=holdResolve;holdResolve=null;resolve?.();},
    close(){dom.window.close();assert.deepEqual(errors,[]);}};
}

test('awards admin: ceremony controls appear before finale and save multiple actors without publishing votes',async()=>{
  const f=await fixture();try{
    const sceneButtons=f.$$('[data-scene]').map(button=>button.dataset.scene);
    assert.ok(sceneButtons.indexOf('awards')<sceneButtons.indexOf('finale'));
    assert.ok(f.$('#home-awards').compareDocumentPosition(f.$('#home-finale'))&f.w.Node.DOCUMENT_POSITION_FOLLOWING);
    f.$('#new-award').click();f.input('#award-name','最佳搭档奖');f.toggle('[data-award-winner="c1"]');f.toggle('[data-award-winner="c2"]');
    f.toggle('#award-show-votes',false);f.submit('#award-form');await turn();
    assert.deepEqual(f.calls[0],{action:'award_save',values:{award:{name:'最佳搭档奖',contestantIds:['c1','c2'],showVotes:false}},revision:7,slug:'default'});
    assert.equal(f.$('#award-form').hidden,true);assert.equal(f.client.state.live.mode,'vote');
    assert.equal(f.calls.some(call=>call.action==='publish'),false);
  }finally{f.close();}
});

test('awards admin: first, next, direct jump and standby use server actions and stop at the last award',async()=>{
  const f=await fixture();try{
    f.$('#award-next').click();await turn();assert.equal(f.state().currentId,'a1');assert.equal(f.$('#home-awards').open,true);
    f.$('#award-next').click();await turn();assert.equal(f.state().currentId,'a2');
    f.$('#award-select').value='a3';f.$('#award-select').dispatchEvent(new f.w.Event('change'));f.submit('#award-jump-form');await turn();
    assert.equal(f.state().currentId,'a3');assert.equal(f.$('#award-next').disabled,true);assert.match(f.$('#award-next-hint').textContent,/最后一个/);
    f.$('#award-standby').click();await turn();assert.equal(f.state().currentId,null);assert.match(f.$('#award-current').textContent,/旦口喜剧大赛 颁奖典礼/);
    assert.deepEqual(f.calls.map(call=>call.action),['award_next','award_next','award_select','award_standby']);
    assert.equal(f.calls.some(call=>call.action==='finale_transport'),false);
  }finally{f.close();}
});

test('awards admin: drag handles persist complete order and keyboard moves preserve the current award',async()=>{
  const f=await fixture();try{
    f.state().currentId='a2';f.client.state.live.mode='awards';f.controls.render();
    f.startDrag('a1');f.dropOn('a3');await turn();
    assert.deepEqual(f.calls[0].values,{awardIds:['a2','a3','a1']});assert.equal(f.state().currentId,'a2');
    const handle=f.$('[data-award-drag="a1"]');handle.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}));await turn();
    assert.deepEqual(f.calls[1].values,{awardIds:['a2','a1','a3']});
    assert.equal(f.w.document.activeElement.dataset.awardDrag,'a1');
    assert.equal(f.$('[data-award-id="a2"][data-award-move="up"]').disabled,true);
  }finally{f.close();}
});

test('awards admin: a revision update or show switch cancels an in-flight drag without sending stale order',async()=>{
  const f=await fixture();try{
    f.startDrag('a1');f.client.state.revision++;f.controls.render();f.dropOn('a3');await turn();assert.equal(f.calls.length,0);
    assert.match(f.$('#toast').textContent,/取消本次拖动/);
    f.startDrag('a1');f.client.state.revision++;f.dropOn('a3');await turn();assert.equal(f.calls.length,0,'drop also checks revision before the next render');
    f.startDrag('a2');f.client.showSlug='next-show';f.client.contextEpoch++;f.controls.render();f.dropOn('a3');await turn();assert.equal(f.calls.length,0);
  }finally{f.close();}
});

test('awards admin: a rejected reorder restores authoritative order and does not retry',async()=>{
  const f=await fixture();try{
    f.fail();f.startDrag('a1');f.dropOn('a3');await turn();
    assert.equal(f.calls.length,1);assert.deepEqual(f.$$('.award-row').map(row=>row.dataset.awardId),['a1','a2','a3']);
    assert.equal(f.$('[data-award-drag="a1"]').disabled,false);
  }finally{f.close();}
});

test('awards admin: typing survives live updates, remote edits require reload, and changing show clears the editor',async()=>{
  const f=await fixture();try{
    f.$('[data-award-edit="a1"]').click();f.input('#award-name','我正在编辑');f.toggle('[data-award-winner="c2"]');
    f.client.state.revision++;f.controls.render();assert.equal(f.$('#award-name').value,'我正在编辑');assert.equal(f.$('[data-award-winner="c2"]').checked,true);
    f.state().items[0].name='另一管理员的新奖名';f.client.state.revision++;f.controls.render();
    assert.equal(f.$('#award-name').value,'我正在编辑');assert.equal(f.$('#save-award').disabled,true);assert.match(f.$('#award-error').textContent,/其他管理员/);
    f.submit('#award-form');await turn();assert.equal(f.calls.length,0);
    f.$('#reload-award').click();assert.equal(f.$('#award-name').value,'另一管理员的新奖名');assert.equal(f.$('#save-award').disabled,false);
    f.client.showSlug='new-show';f.client.contextEpoch++;f.controls.render();assert.equal(f.$('#award-form').hidden,true);
    f.submit('#award-form');await turn();assert.equal(f.calls.length,0);
  }finally{f.close();}
});

test('awards admin: vote visibility can be toggled directly and untrusted labels render as text',async()=>{
  const f=await fixture();try{
    f.state().items[0].name='<img src=x onerror=alert(1)>';f.client.state.contestants[0].name='<svg onload=alert(1)>';f.controls.render();
    assert.equal(f.$('#award-list img'),null);assert.equal(f.$('#award-list svg'),null);
    f.toggle('.award-row[data-award-id="a1"] .award-votes-toggle input',false);await turn();
    assert.equal(f.calls[0].action,'award_save');assert.equal(f.calls[0].values.award.showVotes,false);
    assert.deepEqual(f.calls[0].values.award.contestantIds,['c1']);
    f.$('[data-award-edit="a1"]').click();assert.equal(f.$('#award-winner-choices svg'),null);
  }finally{f.close();}
});

test('awards admin: drafts, active raffle, disconnection and pending writes guard scene changes',async()=>{
  const f=await fixture();try{
    f.state().items[0].contestantIds=[];f.controls.render();assert.equal(f.$('#award-next').disabled,true);assert.match(f.$('#award-next-hint').textContent,/设置获奖者/);
    f.state().items[0].contestantIds=['c1'];f.client.state.live.raffle={status:'running'};f.controls.render();
    assert.equal(f.$('#award-next').disabled,true);assert.equal(f.$('#new-award').disabled,false);assert.equal(f.$('[data-award-drag="a1"]').disabled,false);
    f.client.state.live.raffle=null;f.client.live=false;f.controls.availability();
    assert.equal(f.$('#new-award').disabled,true);assert.equal(f.$('#award-standby').disabled,true);assert.equal(f.$('[data-award-drag="a1"]').draggable,false);
    f.client.live=true;f.controls.availability();f.hold();f.$('#award-next').click();
    assert.equal(f.$('#award-next').disabled,true);f.$('#award-next').click();assert.equal(f.calls.length,1);
    f.release();await turn();assert.equal(f.state().currentId,'a1');assert.equal(f.$('#award-next').disabled,false);
  }finally{f.close();}
});

test('awards admin: delete confirmation cannot remove an award updated remotely',async()=>{
  const f=await fixture();try{
    f.$('[data-award-delete="a1"]').click();assert.equal(f.confirmations.length,1);
    f.state().items[0].name='已更新';f.controls.render();await f.confirmations[0].callback();assert.equal(f.calls.length,0);
    f.$('[data-award-delete="a1"]').click();await f.confirmations[1].callback();assert.equal(f.calls[0].action,'award_delete');
  }finally{f.close();}
});
