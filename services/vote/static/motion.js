/* Sensor data stays on this device. A throw needs a deliberate peak and release. */
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const vector = value => value && [value.x, value.y, value.z].every(finite) ? [value.x, value.y, value.z] : null;
const requestSensorPermission = constructor => {
  try { return typeof constructor?.requestPermission === 'function' ? constructor.requestPermission() : Promise.resolve('granted'); }
  catch (error) { return Promise.reject(error); }
};

export class MotionDetector {
  constructor() { this.sensitivity = 1; this.reset(); }
  reset() {
    this.gravity = null; this.lastAt = 0; this.warmAt = null;
    this.lastShake = -Infinity; this.lastThrow = -Infinity; this.peak = null;
  }
  sample(event, at) {
    if (!finite(at)) return null;
    if (this.lastAt && (at - this.lastAt > 1000 || at < this.lastAt)) this.reset();
    if (this.lastAt && at - this.lastAt < 16) return null;
    this.lastAt = at;
    const raw = vector(event.accelerationIncludingGravity);
    let acceleration = vector(event.acceleration);
    if (!acceleration && raw) {
      if (!this.gravity) this.gravity = [...raw];
      this.gravity = this.gravity.map((g, i) => g * .92 + raw[i] * .08);
      acceleration = raw.map((v, i) => v - this.gravity[i]);
    }
    const rotation = event.rotationRate;
    const rates = rotation ? [rotation.alpha, rotation.beta, rotation.gamma].filter(finite) : [];
    if (!acceleration && !rates.length) return null;
    if (this.warmAt === null) this.warmAt = at;
    const force = acceleration ? Math.hypot(...acceleration) : 0;
    const spin = rates.length ? Math.hypot(...rates) : 0;
    const output = {force, spin, shake: false, throw: false,
      x: clamp((raw?.[0] || 0) / 8, -1, 1), y: clamp((raw?.[1] || 0) / 10, -1, 1)};
    if (at - this.warmAt < 450) return output;
    const scale = this.sensitivity;
    if ((force > 9 * scale || spin > 210 * scale) && at - this.lastShake >= 300) {
      output.shake = true; this.lastShake = at;
    }
    // Magnitudes avoid Android/iOS axis and portrait/landscape differences.
    const impulse = Math.max(force / 19, spin / 420);
    if (at - this.lastThrow > 1250) {
      if (impulse > scale && !this.peak) this.peak = {at, strength: impulse};
      if (this.peak) {
        this.peak.strength = Math.max(this.peak.strength, impulse);
        const elapsed = at - this.peak.at;
        if (elapsed > 650) this.peak = null;
        else if (elapsed >= 32 && impulse < this.peak.strength * .55) {
          output.throw = true; this.lastThrow = at; this.peak = null;
        }
      }
    }
    return output;
  }
}

export class MotionInput extends EventTarget {
  constructor() {
    super(); this.detector = new MotionDetector(); this.status = 'idle';
    this.allowed = false; this.wanted = false; this.attached = false;
    this.lastSample = 0; this.lastOrientation = 0;
    this.motion = event => {
      const sample = this.detector.sample(event, performance.now());
      if (!sample || document.hidden) return;
      this.lastSample = Date.now();
      if (this.status !== 'ready') this.setStatus('ready');
      this.dispatchEvent(new CustomEvent('frame', {detail: sample}));
      if (sample.shake) this.dispatchEvent(new Event('shake'));
      if (sample.throw) this.dispatchEvent(new Event('throw'));
    };
    this.orientation = event => {
      if (!finite(event.beta) || !finite(event.gamma) || document.hidden) return;
      const at = performance.now(); if (at - this.lastOrientation < 33) return;
      this.lastOrientation = at;
      this.dispatchEvent(new CustomEvent('tilt', {detail: {
        x: clamp(event.gamma / 40, -1, 1), y: clamp((event.beta - 35) / 50, -1, 1)
      }}));
    };
    this.visibility = () => this.sync();
    document.addEventListener('visibilitychange', this.visibility);
  }
  setStatus(value) { this.status = value; this.dispatchEvent(new CustomEvent('status', {detail: value})); }
  setActive(value) { this.wanted = Boolean(value); this.sync(); }
  setSensitivity(value) { this.detector.sensitivity = clamp(Number(value) || 1, .6, 1.5); this.detector.reset(); }
  async request() {
    if (typeof window.isSecureContext === 'boolean' && !window.isSecureContext) { this.setStatus('insecure'); return false; }
    if (!window.DeviceMotionEvent) { this.setStatus('unsupported'); return false; }
    this.setStatus('checking');
    try {
      // Call both permission methods before the first await: preserve user activation in iOS/WeChat.
      const motionPermission = requestSensorPermission(window.DeviceMotionEvent);
      const orientationPermission = requestSensorPermission(window.DeviceOrientationEvent);
      const permissions = await Promise.allSettled([motionPermission, orientationPermission]);
      this.allowed = permissions[0].status === 'fulfilled' && permissions[0].value === 'granted';
      if (!this.allowed) { this.setStatus('denied'); return false; }
      this.sync();
      return true;
    } catch (_) { this.setStatus('denied'); return false; }
  }
  sync() {
    const attach = this.wanted && this.allowed && !document.hidden;
    if (attach === this.attached) return;
    this.attached = attach; this.detector.reset(); clearTimeout(this.probe);
    if (attach) {
      this.lastSample = 0;
      window.addEventListener('devicemotion', this.motion, {passive: true});
      window.addEventListener('deviceorientation', this.orientation, {passive: true});
      this.probe = setTimeout(() => { if (!this.lastSample) this.setStatus('no-data'); }, 2500);
    } else {
      window.removeEventListener('devicemotion', this.motion);
      window.removeEventListener('deviceorientation', this.orientation);
    }
  }
  destroy() { this.setActive(false); clearTimeout(this.probe); document.removeEventListener('visibilitychange', this.visibility); }
}
