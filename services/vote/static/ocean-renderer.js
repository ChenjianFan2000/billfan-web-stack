/* Procedural aurora, liquid colour fronts and a field of luminous stars.
 * One WebGL draw, no textures or external dependencies. Canvas2D is a complete
 * fallback for older phones and lost GPU contexts. All motion uses song time. */
const TAU=Math.PI*2;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const css=(color,alpha=1)=>'rgba('+color.map(v=>Math.round(clamp(v,0,1)*255)).join(',')+','+alpha+')';
const mixColor=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const sat=(color,saturation)=>{
  const light=color[0]*.2126+color[1]*.7152+color[2]*.0722;
  return color.map(v=>clamp(light+(v-light)*(saturation/.78),0,1));
};

const VERTEX=`attribute vec2 a_position;
void main(){gl_Position=vec4(a_position,0.0,1.0);}`;

const FRAGMENT=`
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_resolution;
uniform vec2 u_motion;
uniform vec3 u_base,u_crest,u_accent,u_previousBase,u_previousCrest,u_previousAccent;
uniform float u_time,u_travel,u_energy,u_kick,u_snare,u_shimmer,u_transition,u_direction;
uniform float u_power,u_density,u_seed,u_reduced,u_pulseAge;
uniform float u_bass,u_body,u_air;

float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);
}
float fbm(vec2 p){
  float v=.56*noise(p);
  p=mat2(.8,.6,-.6,.8)*p*2.03+3.1;v+=.28*noise(p);
  p=mat2(.8,.6,-.6,.8)*p*2.01-2.2;v+=.14*noise(p);
  return v;
}
float stars(vec2 p,float scale,float layer){
  vec2 grid=p*scale+vec2(u_seed*71.0+layer*19.0,layer*7.0);
  vec2 cell=floor(grid),q=fract(grid)-.5;
  float n=hash(cell),n2=hash(cell+7.13);
  vec2 center=vec2(n-.5,n2-.5)*.68;
  vec2 d=q-center;
  float radius=mix(.012,.035,n2);
  float core=exp(-dot(d,d)/(radius*radius));
  float halo=exp(-length(d)*24.0)*.20;
  float cross=exp(-abs(d.x)*180.0-abs(d.y)*18.0)+exp(-abs(d.y)*180.0-abs(d.x)*18.0);
  float rare=step(.987,n);
  float blink=.68+.32*sin(u_time*(.55+n)+n*70.0);
  return (core+halo+cross*rare*.32)*step(1.-clamp(u_density*.36,.05,.70),n)*blink;
}
void main(){
  vec2 uv=gl_FragCoord.xy/u_resolution;
  uv.y=1.-uv.y;
  float aspect=u_resolution.x/u_resolution.y;
  vec2 p=(uv-.5)*vec2(aspect,1.0);
  p-=u_motion*vec2(.045,.035)*(1.-u_reduced);
  float clock=u_travel*(1.-u_reduced);
  float kick=u_kick*(1.-u_reduced),snare=u_snare*(1.-u_reduced);
  float shimmer=u_shimmer*(1.-u_reduced);
  // The sea dances inside a steady frame. Drum hits widen the ribbons below;
  // they never jerk or zoom the audience's entire view.
  p+=vec2(sin(clock*.82),sin(clock*.59))*.055*(1.-u_reduced);

  // A new colour front enters from an alternating diagonal, crosses half the
  // screen, then completely replaces the previous phrase's palette.
  vec2 normal=vec2(cos(u_direction),sin(u_direction));
  float axis=dot(uv-.5,normal)*1.45;
  float curl=sin(uv.y*8.0+uv.x*3.4+clock*.95)*.085;
  curl+=(noise(uv*5.0+clock*.15)-.5)*.11;
  float front=u_transition*2.65-1.325-axis+curl;
  float mask=mix(smoothstep(-.075,.075,front),u_transition,u_reduced);
  vec3 base=mix(u_previousBase,u_base,mask);
  vec3 crest=mix(u_previousCrest,u_crest,mask);
  vec3 accent=mix(u_previousAccent,u_accent,mask);
  float edge=exp(-abs(front)*24.0)*(1.-u_reduced)*step(.001,u_transition)*step(u_transition,.999);

  // Domain-warped, overlapping tides: broad colour body, filament crests and
  // soft foamy detail instead of a uniform radial-gradient screensaver.
  vec2 flow=p*2.2+vec2(clock*.30,-clock*.38);
  float n=fbm(flow+vec2(.0,clock*.08));
  float n2=fbm(flow*1.6+vec2(n*2.1,-n*1.7));
  float current=p.y*(5.8-kick*.7)+p.x*2.7+n*(4.4+u_bass*1.1)+clock*.72;
  float fold=sin(current)+sin(current*.57+2.6+n2*2.)*(.55+u_energy*.16);
  float ribbon=exp(-abs(fold)*(4.8-kick*1.65));
  float silk=pow(.5+.5*sin(current*3.5+n2*5.0),12.0);
  float cloud=smoothstep(.18,.82,n2);
  float basin=exp(-length(p-vec2(-.2,.26))*1.5);
  vec3 col=base*(.10+cloud*.40+u_energy*.13+u_bass*.07);
  col+=crest*(ribbon*(.16+u_power*.52+kick*.36)+silk*(.045+u_air*.12))*(.5+cloud*.65);
  col+=accent*pow(cloud,3.0)*(.12+u_body*.30);
  col+=base*basin*.25;
  col+=mix(crest,accent,.22)*edge*(.40+u_power*.28);
  // Measured kick opens a soft expanding pressure wave; never a white strobe.
  vec2 origin=vec2(.10*sin(u_direction*2.),.12);
  float distanceTo=length((p-origin)*vec2(.78,1.0));
  float ring=exp(-abs(distanceTo-(.08+u_pulseAge*1.1))*24.0);
  col+=crest*ring*kick*.40;
  col*=1.0+kick*.20+snare*.085;

  // Parallax is local; the tide timing, dominant colour and drum accents are shared.
  vec2 far=p+vec2(clock*.006,-clock*.009);
  float dust=stars(far,28.,1.)*.43+stars(p+vec2(clock*.020,-clock*.032),15.,2.);
  float near=stars(p+vec2(clock*.035,-clock*.050),8.,3.);
  col+=(mix(crest,vec3(1.),.78)*dust+mix(accent,vec3(1.),.72)*near)*(.75+shimmer*.65+snare*.24);
  // Keep the entire phone luminous at a distance, while retaining a dark depth.
  col*=.92+.20*u_power;
  float vignette=1.-.26*pow(clamp(length((uv-.5)*1.35),0.,1.),1.8);
  col=1.-exp(-col*1.42);
  gl_FragColor=vec4(pow(max(col*vignette,vec3(0.)),vec3(.91)),1.0);
}`;

export class OceanRenderer{
  constructor(canvas,{mobile=false,seed=0}={}){
    this.canvas=canvas;this.mobile=mobile;this.seed=seed;this.destroyed=false;
    this.points=Array.from({length:mobile?230:390},(_,i)=>({
      x:((i*73+19)%389)/389,y:((i*137+31)%397)/397,
      z:.2+(i%13)/16,size:.55+(i%7)*.23,phase:i*2.39996+seed*37,
    }));
    this.onContextLost=event=>{event.preventDefault();this.useFallback();if(this.width)this.resize(this.width,this.height,this.dpr);};
    try{
      if(typeof WebGLRenderingContext!=='undefined'){
        this.gl=canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,stencil:false,powerPreference:'low-power',preserveDrawingBuffer:false});
      }
      if(this.gl){this.initGL();canvas.addEventListener('webglcontextlost',this.onContextLost);this.backend='webgl';}
      else this.useFallback();
    }catch{this.useFallback();}
    canvas.dataset.renderer=this.backend;
  }
  initGL(){
    const gl=this.gl;
    const compile=(type,source)=>{
      const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)){const error=gl.getShaderInfoLog(shader);gl.deleteShader(shader);throw new Error(error);}
      return shader;
    };
    const vertex=compile(gl.VERTEX_SHADER,VERTEX),fragment=compile(gl.FRAGMENT_SHADER,FRAGMENT);
    const program=gl.createProgram();gl.attachShader(program,vertex);gl.attachShader(program,fragment);gl.linkProgram(program);
    gl.deleteShader(vertex);gl.deleteShader(fragment);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS)){gl.deleteProgram(program);throw new Error('星海渲染器无法启动');}
    this.program=program;gl.useProgram(program);
    this.buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
    const attribute=gl.getAttribLocation(program,'a_position');gl.enableVertexAttribArray(attribute);gl.vertexAttribPointer(attribute,2,gl.FLOAT,false,0,0);
    this.uniforms={};
    for(const name of ['resolution','motion','base','crest','accent','previousBase','previousCrest','previousAccent','time','travel','energy','kick','snare','shimmer','transition','direction','power','density','seed','reduced','pulseAge','bass','body','air'])this.uniforms[name]=gl.getUniformLocation(program,'u_'+name);
  }
  useFallback(){
    this.backend='canvas2d';
    // A canvas that has owned a WebGL context cannot subsequently become 2D.
    if(this.gl&&!this.fallback){
      const surface=this.canvas.ownerDocument?.createElement('canvas');
      if(surface){
        surface.className=this.canvas.className;surface.style.cssText=this.canvas.style.cssText;
        surface.style.pointerEvents='none';surface.setAttribute('aria-hidden','true');
        this.canvas.after(surface);this.fallback=surface;
      }
    }
    this.ctx=(this.fallback||this.canvas).getContext('2d',{alpha:false});
    this.canvas.dataset.renderer=this.backend;
  }
  resize(width,height,dpr){
    this.width=width;this.height=height;this.dpr=dpr;
    const surface=this.fallback||this.canvas;
    surface.width=Math.max(1,Math.round(width*dpr));surface.height=Math.max(1,Math.round(height*dpr));
    if(this.backend==='webgl')this.gl.viewport(0,0,surface.width,surface.height);
    else this.ctx?.setTransform(dpr,0,0,dpr,0,0);
  }
  draw(state,options){
    if(this.destroyed||!this.width||!this.height)return;
    const colors={};
    for(const key of ['base','crest','accent']){
      colors[key]=sat(state.palette[key],options.saturation);
      colors['previous'+key[0].toUpperCase()+key.slice(1)]=sat(state.previousPalette[key],options.saturation);
    }
    if(this.backend==='webgl'){
      const gl=this.gl,u=this.uniforms;
      gl.uniform2f(u.resolution,this.canvas.width,this.canvas.height);
      gl.uniform2f(u.motion,options.motion.x,options.motion.y);
      for(const [key,value]of Object.entries(colors))gl.uniform3fv(u[key],value);
      const values={time:options.reduced?0:state.seconds,travel:state.travel*(this.mobile?2.4:1.8),energy:state.energy,kick:state.kick,snare:state.snare,
        shimmer:state.shimmer,transition:state.transition,direction:state.direction,power:state.power,density:options.density,
        seed:this.seed,reduced:options.reduced?1:0,pulseAge:state.pulseAge,bass:state.bass,body:state.body,air:state.air};
      for(const [key,value]of Object.entries(values))gl.uniform1f(u[key],value);
      gl.drawArrays(gl.TRIANGLES,0,6);
    }else if(this.ctx)this.drawCanvas(state,options,colors);
  }
  drawCanvas(s,o,colors){
    const c=this.ctx,w=this.width,h=this.height;
    const time=o.reduced?0:s.seconds,travel=o.reduced?0:s.travel*(this.mobile?2.4:1.8),kick=o.reduced?0:s.kick;
    const motion=o.reduced?{x:0,y:0}:o.motion;
    const paint=(base,crest,accent)=>{
      c.fillStyle=css(base.map(v=>v*.23));c.fillRect(0,0,w,h);
      const positions=[[.18,.32,crest],[.78,.76,accent],[.78,.16,base]];
      for(const [x,y,color]of positions){
        const glow=c.createRadialGradient(w*x,h*y,0,w*x,h*y,Math.max(w,h)*.82);
        glow.addColorStop(0,css(color,.26+s.energy*.16+kick*.06));glow.addColorStop(.5,css(color,.13));glow.addColorStop(1,css(color,0));
        c.fillStyle=glow;c.fillRect(0,0,w,h);
      }
    };
    if(o.reduced){
      paint(mixColor(colors.previousBase,colors.base,s.transition),mixColor(colors.previousCrest,colors.crest,s.transition),mixColor(colors.previousAccent,colors.accent,s.transition));
    }else{
      paint(colors.previousBase,colors.previousCrest,colors.previousAccent);
      const nx=Math.cos(s.direction),ny=Math.sin(s.direction),extent=(Math.abs(nx)*w+Math.abs(ny)*h)*.5;
      const wave=(s.transition*2.7-1.35)*extent;
      const edgeY=x=>h*.5+(wave-nx*(x-w*.5))/ny+Math.sin(x/w*7+travel*.6)*h*.055;
      c.save();c.beginPath();
      const top=ny>0?-h:h*2;
      c.moveTo(-w*.1,top);
      for(let i=0;i<=36;i++){const x=(-.1+i/30)*w;c.lineTo(x,edgeY(x));}
      c.lineTo(w*1.1,top);c.closePath();c.clip();paint(colors.base,colors.crest,colors.accent);c.restore();
      if(s.transition>0&&s.transition<1){
        for(let band=4;band>=0;band--){
          c.strokeStyle=css(colors.crest,.06+(4-band)*.04);c.lineWidth=(band*6+2)*(1+kick*.3);c.beginPath();
          for(let i=0;i<=36;i++){const x=(-.1+i/30)*w;if(i)c.lineTo(x,edgeY(x));else c.moveTo(x,edgeY(x));}c.stroke();
        }
      }
    }
    const crest=mixColor(colors.previousCrest,colors.crest,s.transition),accent=mixColor(colors.previousAccent,colors.accent,s.transition);
    c.save();c.globalCompositeOperation='lighter';
    // Nested translucent filaments form a broad luminous sea across the phone.
    for(let band=0;band<12;band++){
      const phase=travel*.80+band*.19,level=.20+band*.06;
      c.beginPath();
      for(let j=0;j<=32;j++){
        const height=o.reduced?.12:.15+s.energy*.065+kick*.07;
        const detail=o.reduced?.026:.045+s.bass*.022;
        const sway=o.reduced?0:Math.sin(travel*.82)*.055;
        const x=j/32*w,y=h*(level+Math.sin(j/32*5.4+phase)*height+Math.sin(j/32*11-phase*.8)*detail+sway)+motion.y*h*.025;
        if(j)c.lineTo(x,y);else c.moveTo(x,y);
      }
      c.strokeStyle=css(band%3?crest:accent,.03+s.energy*.04+kick*.035);c.lineWidth=h*(band%3===0?.036:.012);c.stroke();
      c.strokeStyle=css(crest,.06+s.energy*.06);c.lineWidth=.8; c.stroke();
    }
    const count=Math.min(this.points.length,Math.round(75+o.density*95));
    for(let i=0;i<count;i++){
      const p=this.points[i],x=((p.x+travel*.026*p.z+this.seed*.3)%1)*w+motion.x*16*p.z;
      const y=((p.y-travel*.038*p.z)%1+1)%1*h+motion.y*18*p.z;
      const sparkle=.65+.35*Math.sin(time*(.5+p.z)+p.phase),size=p.size*(.7+p.z*.5)*(1+kick*.30);
      const light=mixColor(crest,[1,1,1],.75);
      c.fillStyle=css(light,(.35+p.z*.5)*sparkle);c.beginPath();c.arc(x,y,size,0,TAU);c.fill();
      if(i%11===0){
        c.strokeStyle=css(light,.25+sparkle*.25);c.lineWidth=.6;c.beginPath();
        const length=size*(3+(o.reduced?0:s.shimmer)*2);c.moveTo(x-length,y);c.lineTo(x+length,y);c.moveTo(x,y-length);c.lineTo(x,y+length);c.stroke();
        const glow=c.createRadialGradient(x,y,0,x,y,size*6);glow.addColorStop(0,css(crest,.22));glow.addColorStop(1,css(crest,0));c.fillStyle=glow;c.fillRect(x-size*6,y-size*6,size*12,size*12);
      }
    }
    if(kick>.05){
      c.strokeStyle=css(crest,kick*.22);c.lineWidth=3+kick*6;c.beginPath();
      c.ellipse(w*.5,h*.57,(.08+s.pulseAge*1.1)*Math.max(w,h),(.05+s.pulseAge*.75)*Math.max(w,h),0,0,TAU);c.stroke();
    }
    c.restore();
  }
  destroy(){
    if(this.destroyed)return;this.destroyed=true;
    this.canvas.removeEventListener('webglcontextlost',this.onContextLost);
    if(this.gl){if(this.buffer)this.gl.deleteBuffer(this.buffer);if(this.program)this.gl.deleteProgram(this.program);}
    this.fallback?.remove();
  }
}
