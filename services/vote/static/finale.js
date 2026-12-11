/* One shared musical score. Phones render locally: no microphone, audio download,
 * frame broadcasts, or accumulated animation clocks. */
import {OceanRenderer} from './ocean-renderer.js?v=9';

let cuePromise;
const clamp=(value,min,max)=>Math.min(max,Math.max(min,Number(value)||0));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=value=>{const t=clamp(value,0,1);return t*t*(3-2*t);};
const fallbackCues={version:2,duration:183.856,bpm:141,cues:[],beats:[],hits:[],phrases:[]};

export function loadFinaleCues(){
  if(!cuePromise){
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),9000);
    cuePromise=fetch('/assets/finale-cues.json?v=9',{cache:'force-cache',signal:controller.signal})
      .then(response=>{if(!response.ok)throw new Error('节奏文件未就绪');return response.json();})
      .then(data=>{
        if(![1,2].includes(data.version)||!Array.isArray(data.cues)||!data.cues.length||
          !Number.isFinite(data.duration)||data.duration<=0)throw new Error('节奏文件格式不正确');
        return data;
      })
      .catch(()=>{cuePromise=null;return fallbackCues;}).finally(()=>clearTimeout(timeout));
  }
  return cuePromise;
}

/** Server-authoritative media position. Apply MV offset exactly once at sampling. */
export function finaleTime(finale={},serverNowMs=Date.now()){
  const position=Math.max(0,Number(finale.position)||0);
  const elapsed=finale.playing&&finale.startedAt?Math.max(0,(serverNowMs-Number(finale.startedAt))/1000):0;
  const staleScreen=finale.clockSource==='screen'&&finale.screenSeenAt&&serverNowMs-finale.screenSeenAt>8000;
  return position+(staleScreen?Math.min(elapsed,8):elapsed);
}

function indexAt(points,seconds,column=0){
  if(!points.length)return -1;
  const value=i=>column===null?points[i]:points[i][column];
  if(seconds<value(0))return -1;
  let lo=0,hi=points.length-1;
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(value(mid)<=seconds)lo=mid;else hi=mid-1;}
  return lo;
}

/** Recording attacks include syncopation BETWEEN grid beats. The v2 grid groups
 * phrases, and never invents kicks during silence. */
export function cueAt(data=fallbackCues,seconds=0){
  const calm={energy:.12,brightness:.3,bass:0,body:0,air:0,beat:0,hit:0,kick:0,snare:0,shimmer:0,pulseAge:10};
  const cues=data.cues||[];
  if(!cues.length||seconds<0||seconds>data.duration)return calm;
  const i=Math.max(0,indexAt(cues,seconds)),a=cues[i],b=cues[Math.min(i+1,cues.length-1)];
  const blend=b[0]>a[0]?clamp((seconds-a[0])/(b[0]-a[0]),0,1):0;
  const sample=(column,fallback)=>clamp(mix(a[column]??fallback,b[column]??fallback,blend),0,1);
  const result={...calm,energy:sample(1,.12),brightness:sample(2,.3),bass:sample(3,0),body:sample(4,0),air:sample(5,0)};
  if(data.version>=2||Array.isArray(data.hits)){
    const hits=data.hits||[];
    // Previous strong kicks keep breathing beneath later quiet hi-hats.
    for(let n=indexAt(hits,seconds);n>=0&&seconds-hits[n][0]<1.4;n--){
      const hit=hits[n],age=seconds-hit[0],strength=clamp(hit[1],0,1);
      const envelope=strength*Math.exp(-age*8);
      if(envelope>result.hit){result.hit=envelope;result.pulseAge=age;}
      result.kick=Math.max(result.kick,clamp(hit[2],0,1)*Math.exp(-age*6.3));
      result.snare=Math.max(result.snare,clamp(hit[3],0,1)*Math.exp(-age*10));
      result.shimmer=Math.max(result.shimmer,clamp(hit[4],0,1)*Math.exp(-age*13));
    }
    result.beat=result.hit;
  }else{
    const beats=data.beats||[],n=indexAt(beats,seconds,null);
    if(n>=0){result.pulseAge=seconds-beats[n];result.beat=result.hit=Math.exp(-result.pulseAge*9);result.kick=result.beat*.7;}
  }
  return result;
}

const energyAreas=new WeakMap();
function integratedEnergy(data,seconds){
  const points=data.cues||[],t=Math.max(0,Number(seconds)||0);
  if(!points.length)return t*.12;
  let areas=energyAreas.get(data);
  if(!areas){
    areas=[0];
    for(let i=1;i<points.length;i++)areas.push(areas[i-1]+Math.max(0,points[i][0]-points[i-1][0])*(points[i-1][1]+points[i][1])/2);
    energyAreas.set(data,areas);
  }
  const end=Math.min(t,Number(data.duration)||points[points.length-1][0]);
  const i=Math.max(0,indexAt(points,end)),a=points[i],b=points[Math.min(i+1,points.length-1)];
  const elapsed=Math.max(0,end-a[0]),slope=b[0]>a[0]?(b[1]-a[1])/(b[0]-a[0]):0;
  return areas[i]+elapsed*a[1]+.5*slope*elapsed*elapsed;
}

export function cueTravel(data=fallbackCues,seconds=0,speed=1,automatic=true){
  const t=Math.max(0,Number(seconds)||0),multiplier=clamp(speed,.1,4);
  return .055*multiplier*(automatic?.35*t+1.6*integratedEnergy(data,t):t);
}

function rgb(hex){return [1,3,5].map(at=>parseInt(hex.slice(at,at+2),16)/255);}
function palette(name,base,crest,accent){return {name,base:rgb(base),crest:rgb(crest),accent:rgb(accent)};}
// Authored colours inspired by 花海 / 胡闹 / 太阳 / 月亮 / 有你就好.
// Acts follow measured arrangement changes, not asserted word-level timestamps.
const PALETTES=[
  palette('深海蓝','#1236b8','#3ae5ff','#b3bbff'),
  palette('极光青','#046d94','#66ffe0','#528bff'),
  palette('花海紫','#5b24bc','#f26dff','#3ce4ff'),
  palette('胡闹粉','#9c125f','#ff6fbe','#ffc482'),
  palette('日光金','#a64713','#ffca55','#fff0af'),
  palette('月光银','#23419c','#bde8ff','#b3a5ff'),
  palette('薄荷海','#006978','#46f5bd','#a4ffea'),
  palette('落日橘','#b53238','#ff9365','#ffdf85'),
];
const ACTS=[
  {at:0,name:'星海初醒',motif:[0,1,0,5],power:.36},
  {at:12,name:'把烦恼放生',motif:[0,1,6,0],power:.53},
  {at:26,name:'花海向北',motif:[1,2,0,2],power:.65},
  {at:33,name:'一起胡闹',motif:[2,1,3,0,3,1,2,4],power:.94},
  {at:72,name:'有你就好',motif:[5,1,6,2],power:.60},
  {at:90,name:'笑声再起',motif:[2,3,1,0,3,4,2,1],power:.94},
  {at:120,name:'背着太阳奔跑',motif:[4,7,3,4,7,1,5,0],power:.86},
  {at:134,name:'全场共鸣',motif:[2,1,3,4,0,3,1,7],power:1},
  {at:169,name:'渺小不再独自奔跑',motif:[5,1,4,1,5,4],power:.72},
];
const scoreCache=new WeakMap();
function scoreFor(data){
  let score=scoreCache.get(data);if(score)return score;
  const phrases=data.phrases||[];
  score=phrases.map((phrase,index)=>{
    const act=ACTS.reduce((a,b)=>phrase[0]>=b.at?b:a,ACTS[0]);
    const first=phrases.findIndex(p=>p[0]>=act.at),local=index-Math.max(0,first);
    const energy=clamp(phrase[2],0,1),brightness=clamp(phrase[3],0,1),contrast=clamp(phrase[4],0,1);
    const theme=PALETTES[act.motif[local%act.motif.length]];
    const color={name:theme.name,base:theme.base.map((v,i)=>mix(v,theme.crest[i],brightness*.12)),
      crest:theme.crest.map((v,i)=>mix(v,theme.accent[i],brightness*.22)),accent:theme.accent};
    return {start:phrase[0],end:phrase[1],palette:color,section:act.name,
      power:clamp(act.power*.68+energy*.32,.2,1),contrast,direction:[-.72,.84,-1.2,.35][index%4],
      sweep:clamp((phrase[1]-phrase[0])*(.62-energy*.18-contrast*.12),.55,1.65)};
  });
  scoreCache.set(data,score);return score;
}

function hueColor(hue,saturation,lightness){
  const s=saturation/100,l=lightness/100,a=s*Math.min(l,1-l);
  return [0,8,4].map(n=>{const k=(n+hue/30)%12;return l-a*Math.max(-1,Math.min(k-3,9-k,1));});
}
function manualPulse(seconds,settings){
  let rate=clamp(settings.bpm||141,40,240)/60;
  if(settings.rhythm==='half')rate/=2;else if(settings.rhythm==='double')rate*=2;
  const phase=((seconds*rate)%1+1)%1,beat=Math.exp(-phase*7);
  return settings.rhythm==='swing'?Math.max(beat,phase>=2/3?Math.exp(-(phase-2/3)*15)*.6:0):beat;
}

/** Pure, seekable show state. seconds is SONG time, after the MV offset. */
export function choreographyAt(data=fallbackCues,seconds=0,settings={}){
  const automatic=settings.auto!==false,t=Math.max(0,Number(seconds)||0);
  const cue=cueAt(data,seconds),active=seconds>=0&&(!automatic||seconds<=data.duration&&data.cues?.length>0);
  const score=scoreFor(data),phraseIndex=indexAt(data.phrases||[],t),entry=score[Math.max(0,phraseIndex)];
  const previous=score[Math.max(0,phraseIndex-1)]||entry;
  let currentPalette=entry?.palette||PALETTES[0],previousPalette=previous?.palette||currentPalette;
  let transition=entry&&phraseIndex>0?smooth((t-entry.start)/entry.sweep):1;
  let beat=cue.beat,kick=cue.kick,snare=cue.snare,shimmer=cue.shimmer;
  if(!automatic){
    const hue=((Number(settings.hue??225)%360)+360)%360;
    currentPalette={name:'手动星海',base:hueColor(hue,85,32),crest:hueColor((hue+24)%360,95,67),accent:hueColor((hue+325)%360,80,74)};
    previousPalette=currentPalette;transition=1;
    beat=seconds>=0?manualPulse(seconds,settings):0;kick=beat;snare=beat*.45;shimmer=beat*.3;
  }
  if(automatic&&!active){beat=kick=snare=shimmer=0;transition=1;}
  const elapsed=automatic?Math.min(t,data.duration||t):t;
  return {...cue,active,automatic,energy:automatic?cue.energy:.62,beat,kick,snare,shimmer,
    palette:currentPalette,previousPalette,transition,phraseIndex,phraseStart:entry?.start||0,
    section:entry?.section||'等待星海',direction:entry?.direction||-.72,power:entry?.power||.36,
    contrast:entry?.contrast||0,travel:cueTravel(data,elapsed,settings.speed??1,automatic),seconds:elapsed};
}

function seedNumber(seed){
  let hash=2166136261;
  for(const char of String(seed??'dankou'))hash=Math.imul(hash^char.charCodeAt(0),16777619);
  return (hash>>>0)/4294967296;
}

export class Starfield{
  constructor(canvas,{mobile=false,seed='dankou'}={}){
    this.canvas=canvas;this.mobile=mobile;this.running=false;this.final={};this.now=()=>Date.now();
    this.cues=fallbackCues;this.motion={x:0,y:0};this.motionTarget={x:0,y:0};this.motionAt=0;
    this.frame=0;this.lastFrame=0;this.destroyed=false;
    this.reduced=typeof matchMedia!=='undefined'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.renderer=new OceanRenderer(canvas,{mobile,seed:seedNumber(seed)});
    this.ctx=this.renderer.ctx;this.quality=1;this.slowFrames=0;
    this.resize=()=>{
      const rect=canvas.getBoundingClientRect();this.width=Math.max(1,rect.width);this.height=Math.max(1,rect.height);
      const budget=(mobile?520000:1150000)*this.quality;
      const dpr=Math.min(mobile?1.5:2,globalThis.devicePixelRatio||1,Math.sqrt(budget/(this.width*this.height)));
      this.renderer.resize(this.width,this.height,dpr);
    };
    this.tick=stamp=>{
      if(!this.running||this.destroyed)return;
      this.frame=requestAnimationFrame(this.tick);
      if(typeof document!=='undefined'&&document.hidden)return;
      const interval=this.reduced?80:mobile?1000/30:1000/40;
      if(stamp-this.lastFrame<interval-1)return;
      // Degrade pixels, never the shared musical clock, on overloaded devices.
      if(this.lastFrame&&stamp-this.lastFrame>100)this.slowFrames++;else this.slowFrames=Math.max(0,this.slowFrames-1);
      if(this.slowFrames>30&&this.quality>.55){this.quality*=.75;this.slowFrames=0;this.resize();}
      this.lastFrame=stamp;this.draw();
    };
    if(typeof ResizeObserver!=='undefined'){this.observer=new ResizeObserver(this.resize);this.observer.observe(canvas);}
    else globalThis.addEventListener?.('resize',this.resize);
    this.visibility=()=>{if(typeof document!=='undefined'&&!document.hidden)this.lastFrame=0;};
    globalThis.document?.addEventListener('visibilitychange',this.visibility);
    this.resize();this.fetchCues();
  }
  fetchCues(){
    if(this.loading||this.destroyed)return;
    this.loading=true;this.cueRetryAt=Date.now()+15000+Math.random()*15000;
    loadFinaleCues().then(cues=>{if(!this.destroyed)this.cues=cues;}).finally(()=>{this.loading=false;});
  }
  update(finale,serverNowMsFn){this.final=finale||{};if(typeof serverNowMsFn==='function')this.now=serverNowMsFn;}
  setMotion(x,y){this.motionTarget={x:clamp(x,-1,1),y:clamp(y,-1,1)};}
  start(){if(this.running||this.destroyed)return;this.running=true;this.lastFrame=0;this.resize();this.frame=requestAnimationFrame(this.tick);}
  stop(){
    this.running=false;cancelAnimationFrame(this.frame);
    this.motion={x:0,y:0};this.motionTarget={x:0,y:0};this.motionAt=0;
  }
  destroy(){this.stop();this.destroyed=true;this.observer?.disconnect();globalThis.removeEventListener?.('resize',this.resize);globalThis.document?.removeEventListener('visibilitychange',this.visibility);this.renderer.destroy();}
  draw(){
    if(this.cues===fallbackCues&&Date.now()>=this.cueRetryAt)this.fetchCues();
    // Touch parallax eases toward the finger and back to centre on release.
    // This local easing never changes the shared song position or drum timing.
    const stamp=globalThis.performance?.now?.()??Date.now();
    const elapsed=this.motionAt?clamp(stamp-this.motionAt,0,80):1000/30;
    this.motionAt=stamp;
    const amount=1-Math.exp(-elapsed/160);
    for(const axis of ['x','y'])this.motion[axis]=mix(this.motion[axis],this.motionTarget[axis],amount);
    const seconds=finaleTime(this.final,this.now())-(Number(this.final.offsetMs)||0)/1000;
    const state=choreographyAt(this.cues,seconds,this.final);
    this.renderer.draw(state,{reduced:this.reduced,motion:this.motion,saturation:clamp(this.final.saturation??78,0,100)/100,
      density:clamp(this.final.density??70,10,180)/100});
  }
}
