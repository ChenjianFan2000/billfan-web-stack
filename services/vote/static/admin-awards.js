import {$,$$,node,button,toast} from './ui.js?v=9';

/** Awards are operator-selected results, independent of voting and raffle prizes. */
export function initAdminAwards(client,{act,confirm,canAct}){
  let showKey='',listSignature='',optionSignature='',rosterSignature='',homeMode='';
  let editing=null,drag=null,selectedWinners=new Set();
  const live=()=>client.state?.live||{};
  const awards=()=>live().awards||{};
  const items=()=>awards().items||[];
  const actors=()=>client.state?.contestants||[];
  const item=id=>items().find(value=>value.id===id);
  const context=()=>({slug:client.showSlug||client.state?.show?.slug||'default',epoch:client.contextEpoch,revision:client.state?.revision});
  const sameContext=token=>token.slug===context().slug&&token.epoch===context().epoch;
  const ready=()=>canAct()&&Array.isArray(awards().items);
  const sceneReady=()=>ready()&&live().raffle?.status!=='running';
  const fingerprint=value=>JSON.stringify(value&&[value.id,value.name,value.contestantIds,value.showVotes]);
  const validWinners=value=>Boolean(value?.contestantIds?.length)&&value.contestantIds.every(id=>actors().some(actor=>actor.id===id));
  const currentIndex=()=>items().findIndex(value=>value.id===awards().currentId);
  const nextAward=()=>items()[currentIndex()+1];
  const editorChanged=()=>editing?.id&&fingerprint(item(editing.id))!==editing.original;

  function clearDrag(){
    drag=null;
    $$('.award-row').forEach(row=>row.classList.remove('is-dragging','drop-before','drop-after'));
  }
  function availability(){
    const enabled=ready(),canShow=sceneReady(),next=nextAward();
    $('#new-award').disabled=!enabled||items().length>=100;
    $('#award-standby').disabled=!canShow;
    $('#award-next').disabled=!canShow||!validWinners(next);
    $('#award-select').disabled=!canShow||!items().length;
    $('#award-jump').disabled=!canShow||!validWinners(item($('#award-select').value));
    $('#save-award').disabled=!enabled||!editing||Boolean(editorChanged())||selectedWinners.size>50;
    $('#reload-award').disabled=!enabled;
    $$('#award-list [data-award-edit],#award-list [data-award-delete],#award-list input').forEach(control=>control.disabled=!enabled);
    $$('#award-list [data-award-show]').forEach(control=>control.disabled=!canShow||!validWinners(item(control.dataset.awardShow)));
    $$('#award-list [data-award-move]').forEach(control=>{
      const index=items().findIndex(value=>value.id===control.dataset.awardId);
      control.disabled=!enabled||(control.dataset.awardMove==='up'?index<=0:index>=items().length-1);
    });
    $$('#award-list [data-award-drag]').forEach(control=>{control.disabled=!enabled;control.draggable=enabled&&items().length>1;});
    if(drag&&!enabled)clearDrag();
  }
  function editorMessage(message){
    $('#award-error').textContent=message;$('#award-error').hidden=!message;
  }
  function closeEditor(){
    editing=null;selectedWinners.clear();rosterSignature='';$('#award-form').hidden=true;
    $('#reload-award').hidden=true;editorMessage('');
  }
  function editAward(value=null){
    if(!ready())return;
    editing={...context(),id:value?.id||'',original:fingerprint(value)};
    selectedWinners=new Set(value?.contestantIds||[]);rosterSignature='';
    $('#award-editor-title').textContent=value?'编辑颁奖奖种':'创建颁奖奖种';
    $('#award-name').value=value?.name||'';$('#award-show-votes').checked=value?.showVotes??false;
    $('#award-winner-search').value='';$('#award-form').hidden=false;$('#reload-award').hidden=true;editorMessage('');
    renderWinnerChoices();availability();$('#award-name').focus();
    $('#award-form').scrollIntoView?.({behavior:'smooth',block:'nearest'});
  }
  function renderWinnerChoices(){
    if(!editing)return;
    const roster=actors().slice().sort((a,b)=>(a.order||0)-(b.order||0));
    const missing=[...selectedWinners].filter(id=>!roster.some(actor=>actor.id===id));
    const signature=JSON.stringify([roster.map(actor=>[actor.id,actor.name,actor.group,actor.role]),missing]);
    if(signature!==rosterSignature){
      rosterSignature=signature;const list=$('#award-winner-choices');list.replaceChildren();
      const choices=[...roster,...missing.map(id=>({id,name:'已移除演员（请取消勾选）',group:id,missing:true}))];
      for(const actor of choices){
        const label=node('label','award-winner-choice'),check=node('input');check.type='checkbox';check.value=actor.id;
        check.checked=selectedWinners.has(actor.id);check.dataset.awardWinner=actor.id;
        const copy=node('span');copy.append(node('strong','',actor.name),node('small','',
          actor.missing?actor.group:(actor.role==='mentor'?'导师':'选手')+(actor.group?' · '+actor.group:'')));
        label.dataset.search=(actor.name+' '+(actor.group||'')).toLocaleLowerCase();
        check.addEventListener('change',()=>{
          if(check.checked)selectedWinners.add(actor.id);else selectedWinners.delete(actor.id);
          editorMessage('');renderWinnerCount();availability();
        });
        label.append(check,copy);list.append(label);
      }
      if(!choices.length)list.append(node('p','fine-print','还没有演员，请先在「选手与票数」添加演员。'));
    }
    filterWinners();renderWinnerCount();
  }
  function filterWinners(){
    const query=$('#award-winner-search').value.trim().toLocaleLowerCase();
    $$('#award-winner-choices .award-winner-choice').forEach(label=>label.hidden=!label.dataset.search.includes(query));
  }
  function renderWinnerCount(){
    $('#award-winner-count').textContent='已选 '+selectedWinners.size+' / 50 位';
    if(selectedWinners.size>50)editorMessage('每个奖种最多选择 50 位获奖者，请取消部分勾选。');
  }
  function markDrop(row,after){
    $$('.award-row').forEach(value=>value.classList.remove('drop-before','drop-after'));
    if(row&&row.dataset.awardId!==drag?.id)row.classList.add(after?'drop-after':'drop-before');
  }
  function dragStillValid(token){
    return token&&sameContext(token)&&token.revision===client.state?.revision&&ready();
  }
  async function reorder(ids,token,focusId){
    if(!dragStillValid(token)){toast('现场状态已更新，请按最新奖种顺序重新拖动。');render();return;}
    if(ids.join('\n')===items().map(value=>value.id).join('\n'))return;
    const saved=await act('award_reorder',{awardIds:ids},'颁奖顺序已保存');
    if(saved&&sameContext(token)){
      render();
      $$('#award-list [data-award-drag]').find(control=>control.dataset.awardDrag===focusId)?.focus();
    }
  }
  function moveAward(id,direction){
    if(!ready())return;
    const token=context(),ids=items().map(value=>value.id),from=ids.indexOf(id),to=from+direction;
    if(from<0||to<0||to>=ids.length)return;
    [ids[from],ids[to]]=[ids[to],ids[from]];reorder(ids,token,id);
  }
  async function showAward(id){
    if(sceneReady()&&validWinners(item(id)))await act('award_select',{awardId:id},'已切换颁奖奖种');
  }
  function renderList(){
    const signature=JSON.stringify([items(),live().mode,awards().currentId,actors().map(actor=>[actor.id,actor.name])]);
    if(signature===listSignature)return;
    listSignature=signature;const list=$('#award-list');list.replaceChildren();
    if(!items().length){list.append(node('div','empty-card','还没有颁奖奖种，点击「添加奖种」开始配置。'));return;}
    items().forEach((value,index)=>{
      const row=node('article','award-row');row.dataset.awardId=value.id;
      const isCurrent=live().mode==='awards'&&awards().currentId===value.id;
      row.classList.toggle('is-current',isCurrent);
      const handle=button('⠿','award-drag-handle');handle.dataset.awardDrag=value.id;handle.draggable=true;
      handle.title='拖动调整颁奖顺序；也可按上、下方向键';handle.setAttribute('aria-label','调整「'+value.name+'」顺序，当前第 '+(index+1)+' 项');
      handle.addEventListener('keydown',event=>{
        if(['ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();moveAward(value.id,event.key==='ArrowUp'?-1:1);}
      });
      handle.addEventListener('dragstart',event=>{
        if(!ready()||items().length<2){event.preventDefault();return;}
        drag={...context(),id:value.id,ids:items().map(item=>item.id)};row.classList.add('is-dragging');
        if(event.dataTransfer){event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',value.id);}
      });
      handle.addEventListener('dragend',clearDrag);
      row.addEventListener('dragover',event=>{
        if(!drag)return;event.preventDefault();
        if(event.dataTransfer)event.dataTransfer.dropEffect='move';
        const rect=row.getBoundingClientRect();markDrop(row,event.clientY>rect.top+rect.height/2);
      });
      row.addEventListener('dragleave',event=>{if(!row.contains(event.relatedTarget))row.classList.remove('drop-before','drop-after');});
      row.addEventListener('drop',event=>{
        if(!drag)return;event.preventDefault();const token=drag;
        const after=row.classList.contains('drop-after'),ids=token.ids.filter(id=>id!==token.id);
        clearDrag();if(value.id===token.id)return;
        const target=ids.indexOf(value.id);if(target<0)return;
        ids.splice(target+(after?1:0),0,token.id);reorder(ids,token,token.id);
      });
      const copy=node('div','award-row-copy'),heading=node('h3','');
      heading.append(node('span','award-position',String(index+1).padStart(2,'0')),node('span','',value.name));
      if(isCurrent)heading.append(node('span','badge current','正在颁发'));
      const winnerNames=value.contestantIds.map(id=>actors().find(actor=>actor.id===id)?.name||'已移除演员');
      copy.append(heading,node('p','',winnerNames.length?winnerNames.join('、'):'待设置获奖者 · 可保存为草稿'));
      const votes=node('label','check-label award-votes-toggle'),check=node('input');check.type='checkbox';check.checked=value.showVotes;
      check.setAttribute('aria-label','「'+value.name+'」在颁奖大屏展示票数');
      check.addEventListener('change',async()=>{
        const latest=item(value.id);if(!ready()||!latest){check.checked=value.showVotes;return;}
        const token=context();await act('award_save',{award:{...latest,showVotes:check.checked}},'颁奖票数展示已更新');
        if(sameContext(token)){listSignature='';render();}
      });
      votes.append(check,node('span','','展示票数'));copy.append(votes);
      const actions=node('div','award-row-actions');
      const show=button('展示','button compact',()=>showAward(value.id));show.dataset.awardShow=value.id;
      const edit=button('编辑','button compact',()=>{const latest=item(value.id);if(latest)editAward(latest);});edit.dataset.awardEdit=value.id;
      const remove=button('删除','text-button',()=>{
        if(!ready())return;const token=context(),original=fingerprint(item(value.id));
        confirm('删除「'+value.name+'」？','删除后将从颁奖顺序移除；如果正在展示这个奖种，大屏会返回颁奖待机。',async()=>{
          if(!sameContext(token)||original!==fingerprint(item(value.id))){toast('奖种或场次已更新，请核对后重新删除。');return;}
          if(ready())await act('award_delete',{awardId:value.id},'颁奖奖种已删除');
        });
      });remove.dataset.awardDelete=value.id;
      actions.append(show,edit,remove);
      const order=node('div','award-order-buttons');
      for(const [name,direction,label] of [['up',-1,'上移'],['down',1,'下移']]){
        const control=button(direction<0?'↑':'↓','button compact',()=>moveAward(value.id,direction));
        control.dataset.awardMove=name;control.dataset.awardId=value.id;control.setAttribute('aria-label',label+'「'+value.name+'」');order.append(control);
      }
      row.append(handle,copy,actions,order);list.append(row);
    });
  }
  function render(){
    if(!client.state)return;
    const token=context(),key=token.slug+':'+token.epoch;
    if(key!==showKey){
      showKey=key;listSignature='';optionSignature='';homeMode='';clearDrag();closeEditor();$('#award-select').replaceChildren();
    }
    if(drag&&!dragStillValid(drag)){clearDrag();toast('现场状态已更新，已取消本次拖动，请重新排序。');}
    const mode=live().mode,current=item(awards().currentId),next=nextAward();
    if(homeMode!==mode){homeMode=mode;$('#home-awards').open=mode==='awards';}
    $('#home-awards-status').textContent=mode==='awards'?(current?'正在颁发：'+current.name:'颁奖待机'):items().length+' 个奖种已配置';
    $('#award-current').textContent=mode==='awards'?(current?'正在颁发 · '+(currentIndex()+1)+' / '+items().length+' · '+current.name:(client.state.title||'旦口喜剧大赛')+' 颁奖典礼 · 待机'):'颁奖尚未开始';
    $('#award-next').textContent=current?'下一个奖种 →':'显示第一个奖种 →';
    $('#award-next-hint').textContent=!items().length?'添加奖种后即可开始颁奖。':!next?'已是最后一个奖种，可返回颁奖待机，或下方准备片尾曲。':
      '接下来：'+next.name+(validWinners(next)?'':' · 请先设置获奖者');
    if(live().raffle?.status==='running')$('#award-next-hint').textContent='抽奖进行中，请结束本轮后再切换到颁奖。';
    const signature=JSON.stringify(items().map(value=>[value.id,value.name,value.contestantIds]));
    if(signature!==optionSignature){
      optionSignature=signature;const select=$('#award-select'),previous=select.value;
      select.replaceChildren(new Option(items().length?'请选择要展示的奖种':'还没有颁奖奖种',''));
      items().forEach((value,index)=>select.add(new Option(String(index+1).padStart(2,'0')+' · '+value.name+(validWinners(value)?'':'（待设置获奖者）'),value.id)));
      if(item(previous))select.value=previous;else if(current)select.value=current.id;
    }
    renderList();renderWinnerChoices();
    if(editing&&editorChanged()){
      editorMessage(item(editing.id)?'其他管理员已更新这个奖种。请重新载入后再编辑，避免覆盖最新配置。':'这个奖种已被删除，请关闭表单后重新添加。');
      $('#reload-award').hidden=!item(editing.id);
    }
    availability();
  }
  $('#new-award').addEventListener('click',()=>editAward());
  $('#cancel-award').addEventListener('click',closeEditor);
  $('#reload-award').addEventListener('click',()=>{const value=item(editing?.id);if(value)editAward(value);});
  $('#award-winner-search').addEventListener('input',filterWinners);
  $('#award-select').addEventListener('change',availability);
  $('#award-jump-form').addEventListener('submit',event=>{event.preventDefault();showAward($('#award-select').value);});
  $('#award-standby').addEventListener('click',async()=>{if(sceneReady())await act('award_standby',{},'已切回颁奖待机');});
  $('#award-next').addEventListener('click',async()=>{if(sceneReady()&&validWinners(nextAward()))await act('award_next',{},'已切换到下一个奖种');});
  $('#award-form').addEventListener('submit',async event=>{
    event.preventDefault();if(!editing||!ready()||!sameContext(editing))return;
    if(editorChanged()){render();return;}
    const name=$('#award-name').value.trim();
    if(!name||Array.from(name).length>60){editorMessage('奖种名称需为 1–60 个字符。');return;}
    if(selectedWinners.size>50){editorMessage('每个奖种最多选择 50 位获奖者。');return;}
    if([...selectedWinners].some(id=>!actors().some(actor=>actor.id===id))){editorMessage('有演员已被移除，请取消对应勾选后再保存。');return;}
    const token=editing,award={name,contestantIds:[...selectedWinners],showVotes:$('#award-show-votes').checked};
    if(editing.id)award.id=editing.id;
    if(await act('award_save',{award},'颁奖奖种已保存')&&sameContext(token)&&editing===token){closeEditor();render();}
  });
  return {render,availability};
}
