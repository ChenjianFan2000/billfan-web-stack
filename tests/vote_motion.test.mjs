import test from 'node:test';
import assert from 'node:assert/strict';
import {MotionDetector, MotionInput} from '../services/vote/static/motion.js';

const event = force => ({acceleration:{x:force,y:0,z:0},accelerationIncludingGravity:{x:0,y:0,z:9.8}});
function warm(detector) { for (let t=0;t<=500;t+=50) detector.sample(event(0),t); }

test('rest, gravity and small movements never cast a vote',()=>{
  const d=new MotionDetector();let throws=0,shakes=0;
  for(let t=0;t<5000;t+=30){const s=d.sample({accelerationIncludingGravity:{x:Math.sin(t/500)*2,y:0,z:9.8}},t);throws+=Boolean(s?.throw);shakes+=Boolean(s?.shake);}
  assert.equal(throws,0);assert.equal(shakes,0);
});

test('deliberate acceleration then release detects one throw with refractory period',()=>{
  const d=new MotionDetector();warm(d);
  assert.equal(d.sample(event(28),600).throw,false);
  assert.equal(d.sample(event(30),640).throw,false);
  assert.equal(d.sample(event(3),700).throw,true);
  d.sample(event(35),800);
  assert.equal(d.sample(event(0),860).throw,false);
  for(let t=900;t<2100;t+=100)d.sample(event(0),t);
  d.sample(event(25),2100);
  assert.equal(d.sample(event(0),2160).throw,true);
});

test('long background gaps reset sensor calibration before accepting another throw',()=>{
  const d=new MotionDetector();warm(d);d.sample(event(30),600);
  assert.equal(d.sample(event(0),700).throw,true);
  assert.equal(d.sample(event(35),10000).throw,false);
  assert.equal(d.sample(event(0),10060).throw,false);
});

test('shake events are bounded and null/NaN sensor data is ignored',()=>{
  const d=new MotionDetector();warm(d);let count=0;
  for(let t=550;t<3550;t+=20) count+=Boolean(d.sample(event(12),t)?.shake);
  assert.ok(count<=10&&count>=8);
  assert.equal(new MotionDetector().sample({acceleration:{x:null,y:NaN,z:0}},20),null);
});

function environment(){
  globalThis.window=new EventTarget();window.isSecureContext=true;
  globalThis.document=new EventTarget();document.hidden=false;
}

test('both iOS permissions are invoked during the user activation before awaiting either',async()=>{
  environment();const called=[];let resolveMotion,resolveOrientation;
  window.DeviceMotionEvent={requestPermission(){called.push('motion');return new Promise(r=>resolveMotion=r);}};
  window.DeviceOrientationEvent={requestPermission(){called.push('orientation');return new Promise(r=>resolveOrientation=r);}};
  const input=new MotionInput();input.setActive(true);const request=input.request();
  assert.deepEqual(called,['motion','orientation']);
  resolveMotion('granted');resolveOrientation('denied');
  assert.equal(await request,true,'Motion remains usable without optional orientation');
  assert.equal(input.attached,true);document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(input.attached,false);input.destroy();
});

test('denied/insecure/unsupported sensors report fallback state instead of claiming enabled',async()=>{
  environment();const input=new MotionInput();
  assert.equal(await input.request(),false);assert.equal(input.status,'unsupported');
  window.DeviceMotionEvent={requestPermission:()=>Promise.resolve('denied')};
  assert.equal(await input.request(),false);assert.equal(input.status,'denied');
  window.isSecureContext=false;assert.equal(await input.request(),false);assert.equal(input.status,'insecure');
  input.destroy();
});
