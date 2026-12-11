import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {finaleTime,cueAt,cueTravel,choreographyAt} from '../services/vote/static/finale.js';
import {OceanRenderer} from '../services/vote/static/ocean-renderer.js';

test('finale playhead follows server time, preserves pause, and caps a lost screen clock',()=>{
  assert.equal(finaleTime({position:12,startedAt:1000,playing:true},3500),14.5);
  assert.equal(finaleTime({position:12,startedAt:1000,playing:false},3500),12);
  assert.equal(finaleTime({position:12,startedAt:1000,playing:true},500),12);
  assert.equal(finaleTime({position:12,startedAt:1000,playing:true,clockSource:'screen',screenSeenAt:1000},14000),20);
});

test('cue interpolation is continuous and pre-song cue time stays calm',()=>{
  const cues={duration:3,cues:[[0,.1,.2],[1,.7,.8],[2,.4,.5]],beats:[.2,1.2,2.2]};
  const halfway=cueAt(cues,.5);assert(Math.abs(halfway.energy-.4)<1e-8);assert(Math.abs(halfway.brightness-.5)<1e-8);
  assert.equal(cueAt(cues,-2).beat,0);assert.equal(cueAt(cues,4).beat,0);assert.equal(cueAt(cues,1.2).beat,1);
});

test('v2 drum envelopes follow measured off-grid attacks instead of the tempo grid',()=>{
  const data={version:2,duration:4,cues:[[0,.5,.5,.3,.4,.6],[4,.5,.5,.3,.4,.6]],
    beats:[1,2,3],hits:[[1.137,.8,.9,.1,.2],[2.327,.3,.05,.8,.25]]};
  assert.equal(cueAt(data,1).beat,0,'a predicted quarter note is not a recorded attack');
  const kick=cueAt(data,1.137),decay=cueAt(data,1.32),snare=cueAt(data,2.327);
  assert(kick.beat>.7);assert(kick.kick>kick.snare);
  assert(decay.beat>0&&decay.beat<kick.beat,'an impact fades after its actual arrival');
  assert(cueAt(data,2).beat<.05,'the next tempo-grid position cannot manufacture a new pulse');
  assert(snare.snare>snare.kick);assert(snare.beat>0&&snare.beat<kick.beat*.6,'quiet measured attacks stay weaker');
  assert.equal(cueAt({...data,hits:[]},2).beat,0,'v2 data with no attacks stays calm even when a beat grid exists');
  assert.equal(cueAt(data,-.1).beat,0);assert.equal(cueAt(data,4.1).beat,0);
});

test('v2 frequency-band interpolation remains continuous between acoustic samples',()=>{
  const data={version:2,duration:1,cues:[[0,.1,.2,.3,.4,.5],[1,.7,.8,.9,.2,.1]],beats:[],hits:[]};
  const halfway=cueAt(data,.5);
  for(const [key,expected] of Object.entries({energy:.4,brightness:.5,bass:.6,body:.3,air:.3})){
    assert(Math.abs(halfway[key]-expected)<1e-8,`${key} interpolates without quantized jumps`);
  }
});

test('attached-song cues are bounded, monotone, small and carry reproducible provenance',async()=>{
  const bytes=await fs.readFile(new URL('../services/vote/static/assets/finale-cues.json',import.meta.url));const data=JSON.parse(bytes);
  assert.equal(data.version,2);assert(bytes.length<120000);assert(gzipSync(bytes).length<45000);
  assert.equal(data.sourceSha256,'a27da5daf6209a82d650201adc377801a41ff2acc24bb7b18a555589fd53c27e');
  assert(data.duration>183&&data.duration<185);assert(data.bpm>=40&&data.bpm<=240);assert(data.beats.length>200);
  const normalized=value=>Number.isFinite(value)&&value>=0&&value<=1;
  const validTime=value=>Number.isFinite(value)&&value>=0&&value<=data.duration;
  assert(data.beats.every((v,i)=>validTime(v)&&(!i||v>data.beats[i-1])));
  assert(data.cues.every((v,i)=>v.length===6&&validTime(v[0])&&(!i||v[0]>data.cues[i-1][0])&&v.slice(1).every(normalized)));
  assert(data.hits.length>100);
  assert(data.hits.every((v,i)=>v.length===5&&validTime(v[0])&&(!i||v[0]>data.hits[i-1][0])&&v.slice(1).every(normalized)));
  assert(data.phrases.length>20);
  assert(data.phrases.every((v,i)=>v.length===5&&validTime(v[0])&&validTime(v[1])&&v[1]>v[0]&&(!i||v[0]>=data.phrases[i-1][1])&&v.slice(2).every(normalized)));
  assert(data.accents.every((v,i)=>v.length===2&&validTime(v[0])&&(!i||v[0]>data.accents[i-1][0])&&normalized(v[1])));
  assert(data.hits.some(hit=>data.beats.every(beat=>Math.abs(beat-hit[0])>.08)), 'syncopated attacks must survive independently of the beat clock');
});


test('automatic star travel integrates energy continuously at late-song cue changes',()=>{
  const cues={duration:184,cues:[[0,.2,.3],[120,.2,.3],[120.5,.9,.8],[184,.9,.8]]};
  const at=cueTravel(cues,120.2);const later=cueTravel(cues,120.21);
  assert(later>at,'flow stays forward during an energy ramp');
  assert(later-at<.01*.055*(.35+1.6),'speed is bounded by instantaneous energy, never elapsed song time');
  assert.equal(cueTravel(cues,120.21),later,'seek/reconnect reproduces the same absolute phase');
  assert.equal(cueTravel(cues,-4),0);
  assert.equal(cueTravel({cues:[]},10,1,true),.055*(3.5+1.6*1.2));
});

const scoreFixture=()=>({version:2,duration:6,bpm:140,
  cues:[[0,.4,.3,.2,.3,.4],[3,.9,.8,.8,.9,.9],[6,.2,.4,.1,.2,.3]],
  beats:[.1,.5,1,1.5,2,2.5,3,3.5,4,4.5,5,5.5],
  hits:[[.13,.8,.9,.1,.3],[1.37,.3,.1,.7,.2],[2.12,.9,.8,.2,.4],[4.32,.7,.8,.3,.5]],
  phrases:[[0,2,.4,.4,.2],[2,4,.9,.8,.7],[4,6,.6,.7,.5]],accents:[]});

test('a phrase sweeps from the previous palette through a partial wave to full new coverage',()=>{
  const data=scoreFixture(),before=choreographyAt(data,1.99),arrival=choreographyAt(data,2),middle=choreographyAt(data,2.35),settled=choreographyAt(data,3.9);
  assert.equal(arrival.phraseIndex,1);assert.equal(arrival.phraseStart,2);assert.equal(arrival.transition,0);
  assert.deepEqual(arrival.previousPalette,before.palette);
  assert.notDeepEqual(arrival.palette,arrival.previousPalette,'the next phrase can replace an entire hue family');
  assert(middle.transition>0&&middle.transition<1,'a wide wave has time to visibly cross part of the screen');
  assert.equal(settled.transition,1,'the arriving colour fully replaces the earlier colour');
});

test('late join, seeking backwards and reconnecting reproduce the same shared show state',()=>{
  const data=scoreFixture(),direct=choreographyAt(data,4.48,{auto:true,speed:1.3});
  for(const time of [0,.5,2.1,5.9,-4,3.1,25])choreographyAt(data,time,{auto:true,speed:1.3});
  assert.deepEqual(choreographyAt(data,4.48,{auto:true,speed:1.3}),direct);
  assert.equal(direct.phraseIndex,2);assert(direct.beat>0);assert(direct.travel>0);
});

test('automatic choreography cannot be replaced by stale manual tempo, rhythm or hue settings',()=>{
  const data=scoreFixture();
  const a=choreographyAt(data,2.12,{auto:true,bpm:40,rhythm:'half',hue:0});
  const b=choreographyAt(data,2.12,{auto:true,bpm:240,rhythm:'double',hue:320});
  assert.deepEqual(a,b);assert.equal(a.beat,cueAt(data,2.12).beat);
  const manual=choreographyAt(data,2.12,{auto:false,bpm:60,rhythm:'straight',hue:0});
  const recoloured=choreographyAt(data,2.12,{auto:false,bpm:60,rhythm:'straight',hue:180});
  assert.notDeepEqual(manual.palette,recoloured.palette);
  assert.equal(choreographyAt(data,1,{auto:false,bpm:60,rhythm:'straight'}).beat,1);
  assert(choreographyAt(data,1,{auto:false,bpm:60,rhythm:'half'}).beat<.1);
  assert.equal(choreographyAt(data,.5,{auto:false,bpm:60,rhythm:'double'}).beat,1);
});

test('MV offset applies once and paused server playheads preserve the same visual frame',()=>{
  const data=scoreFixture(),finale={position:3.12,startedAt:1000,playing:false,offsetMs:1000,auto:true};
  const sample=now=>choreographyAt(data,finaleTime(finale,now)-finale.offsetMs/1000,finale);
  assert.deepEqual(sample(2000),sample(8000));
  assert(Math.abs(sample(2000).seconds-2.12)<1e-8);
  assert(Math.abs(sample(2000).beat-cueAt(data,2.12).beat)<1e-8);
  const before=choreographyAt(data,-2),finished=choreographyAt(data,20),later=choreographyAt(data,40);
  assert.equal(before.active,false);assert.equal(before.beat,0);assert.equal(before.travel,0);
  assert.equal(finished.active,false);assert.equal(finished.beat,0);assert.equal(finished.kick,0);
  assert.deepEqual(later,finished,'finished show stops advancing instead of inventing more music');
});

test('all song positions yield finite normalized colour and envelope values',async()=>{
  const data=JSON.parse(await fs.readFile(new URL('../services/vote/static/assets/finale-cues.json',import.meta.url)));
  const names=new Set();
  for(let time=-1;time<=data.duration+1;time+=.1){
    const state=choreographyAt(data,time);names.add(state.palette.name);
    for(const key of ['energy','beat','kick','snare','shimmer','transition','power']){
      assert(Number.isFinite(state[key])&&state[key]>=0&&state[key]<=1,`${key} at ${time}`);
    }
    for(const palette of [state.palette,state.previousPalette]){
      for(const colour of [palette.base,palette.crest,palette.accent]){
        assert.equal(colour.length,3);assert(colour.every(value=>Number.isFinite(value)&&value>=0&&value<=1));
      }
    }
    assert(Number.isFinite(state.travel)&&state.travel>=0);
    assert(Number.isFinite(state.seconds)&&state.seconds>=0&&state.seconds<=data.duration);
  }
  assert(names.size>=6,'the complete song has materially different colour acts');
});

function canvasRecorder(){
  let commands=[];
  const record=(name,args)=>{
    for(const value of args)if(typeof value==='number')assert(Number.isFinite(value),`${name} receives only finite coordinates`);
    commands.push([name,...args]);
  };
  const context=new Proxy({}, {
    get(_target,name){
      if(name==='createRadialGradient')return(...args)=>{record(name,args);return{addColorStop:(...values)=>record('colorStop',values)};};
      return(...args)=>record(name,args);
    },
    set(_target,name,value){record(name,[typeof value==='object'?'gradient':value]);return true;},
  });
  const canvas={dataset:{},getContext:type=>type==='2d'?context:null,addEventListener(){},removeEventListener(){}};
  return{canvas,read(){const snapshot=commands;commands=[];return snapshot;}};
}

test('Canvas2D fallback draws finite deterministic waves on portrait and landscape screens',()=>{
  const data=scoreFixture(),recording=canvasRecorder(),renderer=new OceanRenderer(recording.canvas,{mobile:true,seed:.37});
  const options={reduced:false,motion:{x:.23,y:-.17},saturation:.78,density:1};
  try{
    for(const [width,height]of [[390,844],[1280,720]]){
      renderer.resize(width,height,1.3);recording.read();
      const state=choreographyAt(data,2.35);
      renderer.draw(state,options);const direct=recording.read();assert(direct.length>500);
      renderer.draw(choreographyAt(data,5.1),options);recording.read();
      renderer.draw(state,options);assert.deepEqual(recording.read(),direct,'rendering after a seek produces the same frame');
    }
  }finally{renderer.destroy();}
});

test('reduced Canvas2D motion suppresses travel, shaking and transient expansions',()=>{
  const recording=canvasRecorder(),renderer=new OceanRenderer(recording.canvas,{mobile:true,seed:.2});
  try{
    renderer.resize(390,844,1);recording.read();
    const state=choreographyAt(scoreFixture(),2.35);
    const options={reduced:true,motion:{x:0,y:0},saturation:.78,density:1};
    renderer.draw(state,options);const calm=recording.read();
    renderer.draw({...state,seconds:900,travel:999,kick:1,snare:1,shimmer:1,pulseAge:.01},{...options,motion:{x:1,y:-1}});
    assert.deepEqual(recording.read(),calm);
  }finally{renderer.destroy();}
});
