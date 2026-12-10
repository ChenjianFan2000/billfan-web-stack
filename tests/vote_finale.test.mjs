import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {finaleTime,cueAt,cueTravel} from '../services/vote/static/finale.js';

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

test('attached-song cues are bounded, monotone, small and carry reproducible provenance',async()=>{
  const bytes=await fs.readFile(new URL('../services/vote/static/assets/finale-cues.json',import.meta.url));const data=JSON.parse(bytes);
  assert(bytes.length<20000);assert.equal(data.sourceSha256,'a27da5daf6209a82d650201adc377801a41ff2acc24bb7b18a555589fd53c27e');
  assert(data.duration>183&&data.duration<185);assert(data.bpm>=40&&data.bpm<=240);assert(data.beats.length>200);
  assert(data.beats.every((v,i)=>Number.isFinite(v)&&v>=0&&(!i||v>data.beats[i-1])));
  assert(data.cues.every((v,i)=>v.length===3&&(!i||v[0]>data.cues[i-1][0])&&v.slice(1).every(n=>n>=0&&n<=1)));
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
