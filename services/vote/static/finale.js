/* One small precomputed cue file, local animation; no audio or per-frame network. */
let cuePromise;
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
const fallbackCues = {version:1,duration:183.856,bpm:141,beatOffset:0,cues:[],beats:[]};

export function loadFinaleCues() {
  if (!cuePromise) {
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),9000);
    cuePromise = fetch('/assets/finale-cues.json?v=4', {cache:'force-cache',signal:controller.signal})
      .then(response => { if (!response.ok) throw new Error('节奏文件未就绪'); return response.json(); })
      .then(data => {if(data.version!==1||!Array.isArray(data.cues))throw new Error('节奏文件格式不正确');return data;})
      .catch(() => {cuePromise=null;return fallbackCues;})
      .finally(()=>clearTimeout(timeout));
  }
  return cuePromise;
}

/** Server-authoritative playback position in seconds (MV offset is applied by cueAt callers). */
export function finaleTime(finale = {}, serverNowMs = Date.now()) {
  const position = Math.max(0, Number(finale.position) || 0);
  const elapsed = finale.playing && finale.startedAt ? Math.max(0, (serverNowMs - Number(finale.startedAt)) / 1000) : 0;
  // When the authorized projector stops reporting, preserve its last known playhead.
  const staleScreen = finale.clockSource === 'screen' && finale.screenSeenAt && serverNowMs - finale.screenSeenAt > 8000;
  return position + (staleScreen ? Math.min(elapsed, 8) : elapsed);
}

export function cueAt(data = fallbackCues, seconds = 0) {
  const cues = data.cues || [];
  if (!cues.length || seconds < 0 || seconds > (data.duration || Infinity)) return {energy:.12,brightness:.3,beat:0};
  let lo = 0, hi = cues.length - 1;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (cues[mid][0] <= seconds) lo = mid; else hi = mid-1; }
  const a = cues[lo], b = cues[Math.min(lo+1, cues.length-1)];
  const mix = b[0] > a[0] ? clamp((seconds-a[0])/(b[0]-a[0]),0,1) : 0;
  let beat = 0;
  const beats = data.beats || [];
  if (beats.length) {
    lo=0; hi=beats.length-1;
    while (lo < hi) { const mid=Math.ceil((lo+hi)/2); if (beats[mid]<=seconds) lo=mid; else hi=mid-1; }
    const age=seconds-beats[lo];
    beat=age>=0?Math.exp(-age*9):0;
  }
  return {energy:a[1]+(b[1]-a[1])*mix,brightness:a[2]+(b[2]-a[2])*mix,beat};
}

// Cache the area under each energy segment once. Sampling an absolute playhead
// yields the same continuous motion after reconnect/seek on every device.
const energyAreas = new WeakMap();
function integratedEnergy(data, seconds) {
  const points=data.cues||[];const t=Math.max(0,Number(seconds)||0);
  if(!points.length)return t*.12;
  let areas=energyAreas.get(data);
  if(!areas){
    areas=[0];
    for(let i=1;i<points.length;i++)areas.push(areas[i-1]+Math.max(0,points[i][0]-points[i-1][0])*(points[i-1][1]+points[i][1])/2);
    energyAreas.set(data,areas);
  }
  const end=Math.min(t,Number(data.duration)||points[points.length-1][0]);
  let lo=0,hi=points.length-1;
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(points[mid][0]<=end)lo=mid;else hi=mid-1;}
  const a=points[lo],b=points[Math.min(lo+1,points.length-1)];
  const elapsed=Math.max(0,end-a[0]);
  const slope=b[0]>a[0]?(b[1]-a[1])/(b[0]-a[0]):0;
  return areas[lo]+elapsed*a[1]+.5*slope*elapsed*elapsed;
}

export function cueTravel(data=fallbackCues, seconds=0, speed=1, automatic=true) {
  const t=Math.max(0,Number(seconds)||0);const multiplier=clamp(speed,.1,4);
  return .055*multiplier*(automatic?.35*t+1.6*integratedEnergy(data,t):t);
}

export class Starfield {
  constructor(canvas, {mobile = false} = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d', {alpha:false});
    this.mobile = mobile; this.running = false; this.final = {}; this.now = () => Date.now();
    this.cues = fallbackCues; this.motion = {x:0,y:0}; this.frame=0; this.lastFrame=0;
    this.reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.points = Array.from({length:mobile?150:230}, (_,i) => ({
      angle:(i*2.39996323)%(Math.PI*2),depth:((i*73+19)%229)/229,size:.5+(i%7)/5,
    }));
    this.resize=()=>{
      const rect=canvas.getBoundingClientRect();
      const dpr=Math.min(mobile?1.5:2,globalThis.devicePixelRatio||1);
      this.width=Math.max(1,rect.width);this.height=Math.max(1,rect.height);
      canvas.width=Math.round(this.width*dpr);canvas.height=Math.round(this.height*dpr);
      this.ctx?.setTransform(dpr,0,0,dpr,0,0);
    };
    this.tick=stamp=>{
      if(!this.running)return;
      this.frame=requestAnimationFrame(this.tick);
      if(typeof document!=='undefined'&&document.hidden)return;
      if(stamp-this.lastFrame<(this.mobile?40:32))return;
      this.lastFrame=stamp; this.draw(stamp);
    };
    if(typeof ResizeObserver!=='undefined'){this.observer=new ResizeObserver(this.resize);this.observer.observe(canvas);}
    else globalThis.addEventListener?.('resize',this.resize);
    this.resize();
    this.fetchCues();
  }
  fetchCues(){this.cueRetryAt=Date.now()+15000+Math.random()*15000;loadFinaleCues().then(cues=>{this.cues=cues;});}
  update(finale, serverNowMsFn) { this.final=finale||{};if(typeof serverNowMsFn==='function')this.now=serverNowMsFn; }
  setMotion(x,y) {this.motion={x:clamp(x,-1,1),y:clamp(y,-1,1)};}
  start(){if(this.running||!this.ctx)return;this.running=true;this.lastFrame=0;this.resize();this.frame=requestAnimationFrame(this.tick);}
  stop(){this.running=false;cancelAnimationFrame(this.frame);}
  destroy(){this.stop();this.observer?.disconnect();globalThis.removeEventListener?.('resize',this.resize);}
  draw(stamp) {
    const c=this.ctx,w=this.width,h=this.height,f=this.final;
    if(!c||!w||!h)return;
    if(this.cues===fallbackCues&&Date.now()>=this.cueRetryAt)this.fetchCues();
    const seconds=finaleTime(f,this.now());
    const cueSeconds=seconds-(Number(f.offsetMs)||0)/1000;
    const cue=cueAt(this.cues,cueSeconds);
    const automatic=f.auto!==false;
    const bpm=clamp(f.bpm||this.cues.bpm||141,40,240);
    let beat=automatic&&this.cues.beats?.length?cue.beat:Math.exp(-(((cueSeconds*bpm/60)%1+1)%1)*7);
    const rhythm=f.rhythm||'straight';
    if(rhythm==='half')beat=Math.exp(-(((cueSeconds*bpm/120)%1+1)%1)*7);
    else if(rhythm==='double')beat=Math.exp(-(((cueSeconds*bpm/30)%1+1)%1)*7);
    else if(rhythm==='swing'){
      const phase=((cueSeconds*bpm/60)%1+1)%1;
      beat=Math.max(Math.exp(-phase*12),phase>=.66?Math.exp(-(phase-.66)*15)*.6:0);
    }
    const energy=automatic?cue.energy:.5;
    const baseHue=Number.isFinite(Number(f.hue))?Number(f.hue):215;
    const hue=automatic?baseHue+(cue.brightness-.5)*68+energy*28:baseHue;
    const saturation=clamp(f.saturation??72,0,100);
    const speed=clamp(f.speed||1,.1,4)*(automatic?.35+energy*1.6:1);
    const density=Math.min(this.points.length,clamp(f.density||80,10,180)+(automatic?Math.round(energy*25):0));
    const active=f.playing&&!this.reduced;
    const glow=this.reduced?.18:Math.min(.6,.15+beat*.16+energy*.16);
    c.fillStyle=`hsl(${hue} ${saturation*.65}% ${3.5+energy*3}%)`;c.fillRect(0,0,w,h);
    const centerX=w*(.5+this.motion.x*.035),centerY=h*(.49+this.motion.y*.035);
    const halo=c.createRadialGradient(centerX,centerY,0,centerX,centerY,Math.max(w,h)*.75);
    halo.addColorStop(0,`hsla(${hue},${saturation}%,38%,${glow})`);
    halo.addColorStop(.55,`hsla(${hue},${saturation}%,15%,.12)`);halo.addColorStop(1,'transparent');
    c.fillStyle=halo;c.fillRect(0,0,w,h);
    const span=Math.hypot(w,h)*.7;
    const travel=cueTravel(this.cues,cueSeconds,f.speed||1,automatic)*(this.reduced?.015/.055:1);
    for(let i=0;i<density;i++){
      const p=this.points[i];const z=(p.depth+travel)%1;
      const radius=Math.pow(z,1.8)*span;
      const spiral=this.reduced?0:Math.sin(seconds*.08+i*.1)*.12;
      const angle=p.angle+spiral;
      const x=centerX+Math.cos(angle)*radius,y=centerY+Math.sin(angle)*radius;
      const alpha=.18+z*.65;
      const size=p.size*(.4+z*1.3)*(1+beat*.13);
      c.fillStyle=`hsla(${hue},${saturation*.6}%,88%,${alpha})`;
      c.beginPath();c.arc(x,y,size,0,Math.PI*2);c.fill();
      if(active&&z>.5){
        const tail=Math.min(32,z*z*speed*(4+energy*11));
        c.strokeStyle=`hsla(${hue},${saturation}%,76%,${alpha*.34})`;c.lineWidth=Math.max(.6,size*.7);
        c.beginPath();c.moveTo(x,y);c.lineTo(x-Math.cos(angle)*tail,y-Math.sin(angle)*tail);c.stroke();
      }
    }
    // Broad soft rings breathe; no full-screen flashes or rapid strobing.
    if(!this.reduced&&f.playing){
      c.strokeStyle=`hsla(${hue},${saturation}%,72%,${.025+beat*.03})`;c.lineWidth=1;
      for(let i=0;i<3;i++){c.beginPath();c.ellipse(centerX,centerY,w*(.12+i*.1+beat*.012),h*(.12+i*.1+beat*.012),0,0,Math.PI*2);c.stroke();}
    }
  }
}
