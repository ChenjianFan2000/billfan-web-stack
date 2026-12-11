import {$, node, toast, errorMessage} from './ui.js?v=8';
import {MotionInput} from './motion.js?v=8';
import {applyPortrait} from './portrait.js?v=8';
import {feedback, reduceMotion} from './effects.js?v=8';
import {eggLevel, applyEggArtwork} from './egg-art.js?v=8';

const motionMessages = {
  idle: '点击启用体感，跟着现场一起动起来。', checking: '请允许访问动作与方向，然后轻轻晃动测试。',
  ready: '体感已就绪 · 握紧手机，留意身边的人。', denied: '未获得运动权限。可重新授权，也可使用下面的手势操作。',
  unsupported: '当前浏览器不提供运动数据，请使用手势操作。', insecure: '体感需要 HTTPS 安全连接，请使用手势操作。',
  'no-data': '暂未收到运动数据。检查微信/系统运动权限，或直接使用手势操作。'
};
const isMentor = c => c?.role === 'mentor';

export class LiveMobile {
  constructor(client, {editNickname}) {
    this.client = client; this.editNickname = editNickname;
    this.sensor = new MotionInput(); this.mode = ''; this.roundId = ''; this.ownId = '';
    this.localProgress = 0; this.ackProgress = 0; this.sequence = 0;
    this.lastStroke = 0; this.flushAt = 0; this.batch = null; this.inFlight = null;
    this.joinRequest = null; this.joining = false; this.progressIdentity = -1; this.progressContext = -1;
    this.armed = false; this.throwing = false; this.armGeneration = 0;
    this.finaleUiUntil = 0; this.finalePlaying = false;
    this.reducedPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.themeColor = document.querySelector('meta[name="theme-color"]');
    this.defaultThemeColor = this.themeColor?.getAttribute('content') || '#991401';
    this.throwRequest = null; this.eggReplay = null; this.replayPhase = ''; this.replayTimer = 0;
    this.lastStrongMotionAt = 0; this.eggContext = '';
    this.panel = node('section', 'live-interaction'); this.panel.id = 'live-interaction'; this.panel.hidden = true;
    this.panel.innerHTML = `
      <header class="interaction-heading"><span class="interaction-brand">旦口 · LIVE</span><button class="live-nickname" type="button">我的昵称</button></header>
      <section class="live-wait live-view" data-view="wait" hidden><span class="live-orbit" aria-hidden="true">✳</span><p class="eyebrow">A LITTLE BREAK. MORE LAUGHS.</p><h1>好戏，还在继续。</h1><p class="wait-message">跟着主持人的节奏，一起等待下一份快乐。</p><img src="/assets/mascot-sign.jpg" alt="旦口吉祥物" width="130" height="150"></section>
      <section class="mentor-result-mobile live-view" data-view="result" hidden aria-labelledby="phone-result-name">
        <p class="eyebrow">ALL YOUR LOVE, IN EGGS.</p><p class="phone-result-kicker">导师谢幕 · 快乐认证</p>
        <h1 id="phone-result-name">等待导师结果</h1>
        <div class="phone-result-score" aria-live="polite"><strong class="phone-egg-count">—</strong><span>颗鸡蛋</span></div>
        <figure class="phone-result-art"><img class="phone-result-image" alt="导师谢幕状态" decoding="async"><figcaption class="phone-result-level">等待揭晓</figcaption></figure>
        <p class="phone-result-caption">快乐已经送达，即将为你揭晓。</p><p class="phone-result-note">谢谢你，让今晚如此好笑。</p>
      </section>
      <section class="raffle-mobile live-view" data-view="raffle" hidden>
        <div class="raffle-heading"><p class="eyebrow">SWIM TOWARD YOUR LUCK</p><h1 class="raffle-prize">快乐，游向你。</h1><p class="raffle-description"></p></div>
        <div class="raffle-clock"><span>距离揭晓</span><strong class="raffle-seconds">—</strong><span>秒</span><span class="raffle-people"></span></div>
        <div class="swim-sea" aria-label="小旦口游泳赛道"><div class="swim-horizon"></div><span class="swim-finish" aria-hidden="true">LUCK<br>→</span><div class="swim-peers"></div><div class="my-swimmer"><span class="my-swim-name">我</span><img src="/assets/mascot-jump.jpg" alt="我的小旦口" width="84" height="88"><span class="swim-ripple"></span></div></div>
        <div class="swim-score"><div><strong class="my-progress">0</strong><span> 次前进</span></div><p class="swim-save-note" role="status">每前进一步，都让幸运更靠近。</p></div>
        <p class="raffle-rule">游得越远，中奖机会越大；获奖名单以现场揭晓为准。</p>
        <div class="raffle-controls"><button class="button primary full join-raffle" type="button">加入这一轮</button><button class="button full stroke-button" type="button" hidden>点按划水 · 前进一步 ↗</button><button class="text-button enable-motion" type="button">启用 / 重新授权体感</button></div>
        <p class="motion-status" role="status"></p><p class="swim-sample-note">赛道仅展示部分玩家 · 你的已确认进度会自动保存</p>
        <section class="raffle-results" aria-live="polite" hidden><span class="winner-gift" aria-hidden="true">✦</span><p class="eyebrow">LUCK FOUND YOU</p><h2 class="raffle-result-title">幸运名单揭晓</h2><p class="raffle-collection">结束后到台侧领取</p><ul class="raffle-winners"></ul></section>
      </section>
      <section class="phone-finale live-view" data-view="finale" hidden aria-label="跟着音乐一起呼吸的星海">
        <canvas class="phone-stars" aria-hidden="true"></canvas>
        <button class="finale-reveal" type="button" aria-label="显示星海控制" aria-controls="finale-phone-controls" aria-expanded="true"></button>
        <div class="phone-finale-caption"><p class="eyebrow">ONE SONG. ONE OCEAN OF STARS.</p><span class="finale-star-mark" aria-hidden="true">✦</span><h1>举起这一点星光<br>我们就是星海</h1><p class="finale-song-title">《你就说旦口不旦口》</p><p class="finale-play-status" role="status">等待主持人播放片尾曲</p><button class="join-finale" type="button">举起手机 · 点亮星海 <span aria-hidden="true">↗</span></button><p class="finale-brightness-hint">屏幕亮一些，今晚我们都发光。</p></div>
        <div id="finale-phone-controls" class="finale-tools"><div class="finale-tool-row"><button class="text-button enable-motion" type="button">开启晃动感应</button><button class="text-button finale-calm" type="button" aria-pressed="false">减弱动效</button></div><p class="motion-status" role="status"></p><p class="finale-touch-hint">轻划屏幕也能拨动星海 · 轻点唤回控制</p></div>
      </section>`;
    $('.public-main')?.append(this.panel);
    this.mentor = node('section', 'mentor-interaction'); this.mentor.hidden = true;
    this.mentor.innerHTML = `
      <p class="egg-kicker">导师专属 · 喜欢就送 TA 一颗蛋</p>
      <div class="egg-scene" tabindex="0" role="group" aria-label="准备后可晃动手机或向上划动投掷鸡蛋">
        <div class="egg-target"><div class="egg-target-head"><img src="/assets/mascot-sign.jpg" alt="导师"></div><div class="egg-target-body"><div class="egg-impact" aria-hidden="true"><span class="egg-yolk"></span><i></i><i></i><i></i><i></i></div></div></div>
        <div class="egg-float"><span class="egg-shine"></span><span class="egg-face">⌣</span></div>
        <span class="egg-replay-caption" aria-live="polite"></span><span class="egg-trail" aria-hidden="true"></span>
        <span class="egg-gesture">握紧手机 · 向前挥动</span>
      </div>
      <p class="egg-status" role="status">准备好，把快乐投向舞台。</p>
      <button class="button primary full arm-egg" type="button">准备投掷 ↗</button>
      <div class="egg-armed-controls" hidden><button class="button full tap-egg" type="button">点按投掷 / 在鸡蛋上向上划</button><button class="text-button cancel-egg" type="button">取消准备</button></div>
      <button class="text-button replay-egg" type="button" hidden>回看这次命中 ↻</button>
      <p class="motion-status" role="status"></p>
      <details class="motion-help"><summary>体感没有反应？</summary><p>先允许“动作与方向”访问，再挥动测试；若系统没有弹出授权、拒绝了授权，或微信不提供数据，仍可使用点按 / 向上划动。不要松手或真的抛出手机。</p><label>识别灵敏度 <select class="motion-sensitivity"><option value="1">标准</option><option value="0.7">更灵敏</option><option value="1.3">降低误触</option></select></label><button class="text-button enable-motion" type="button">重新授权 / 测试</button></details>
      <p class="egg-fine-print">每位导师一颗蛋 · 准备可取消，投出成功后不可撤回</p>`;
    $('.vote-area')?.after(this.mentor);
    this.panel.querySelector('.live-nickname').addEventListener('click', editNickname);
    [this.panel, this.mentor].forEach(root => root.querySelectorAll('.enable-motion').forEach(button => button.addEventListener('click', () => {
      if (this.mode === 'finale') this.revealFinaleControls();
      this.sensor.setActive(true); this.sensor.request();
    })));
    $('.arm-egg', this.mentor).addEventListener('click', () => this.arm());
    $('.cancel-egg', this.mentor).addEventListener('click', () => this.cancelArm());
    $('.tap-egg', this.mentor).addEventListener('click', () => this.throwEgg());
    $('.replay-egg', this.mentor).addEventListener('click', () => this.replayEgg());
    $('.motion-sensitivity', this.mentor).addEventListener('change', event => this.sensor.setSensitivity(event.target.value));
    $('.join-raffle', this.panel).addEventListener('click', () => this.join());
    $('.stroke-button', this.panel).addEventListener('click', () => this.stroke());
    $('.finale-calm', this.panel).addEventListener('click', () => {
      this.calm = !this.calm; this.revealFinaleControls(); this.renderFinale();
    });
    this.finalePanel = $('.phone-finale', this.panel);
    $('.join-finale', this.panel).addEventListener('click', () => this.joinFinale());
    $('.finale-reveal', this.panel).addEventListener('click', () => {
      if (Date.now() - (this.lastFinaleDragAt || 0) > 400) this.revealFinaleControls();
    });
    this.finalePanel.addEventListener('keydown', event => {
      if (event.key === 'Tab') { this.finaleKeyboardFocus = true; this.revealFinaleControls(); }
      if (event.key === 'Escape') { this.finaleKeyboardFocus = false; this.finaleUiUntil = 0; this.updateFinaleControls(); }
    });
    this.finalePanel.addEventListener('focusin', () => {
      if (Date.now() - (this.finalePointerAt || 0) > 500) this.finaleKeyboardFocus = true;
      if (this.finaleKeyboardFocus) this.revealFinaleControls();
    });
    this.reducedPreference?.addEventListener?.('change', () => { if (this.mode === 'finale') this.renderFinale(); });
    this.bindFinaleTouch();
    this.bindSwipe($('.egg-scene', this.mentor), () => this.throwEgg('swipe'), true);
    this.bindSwipe($('.swim-sea', this.panel), () => this.stroke(), false);
    this.sensor.addEventListener('status', () => this.renderMotion());
    this.sensor.addEventListener('throw', () => this.throwEgg('motion'));
    this.sensor.addEventListener('shake', () => this.stroke());
    const tilt = event => {
      const {x, y, force, spin} = event.detail;
      if (force > 4 || spin > 70) this.lastStrongMotionAt = Date.now();
      if (!this.mentor.hidden && !this.throwing && !this.eggReplay) {
        $('.egg-float', this.mentor).style.setProperty('--tilt-x', (x * 25).toFixed(1) + 'px');
        $('.egg-float', this.mentor).style.setProperty('--tilt-y', (y * 17).toFixed(1) + 'px');
        $('.egg-float', this.mentor).style.setProperty('--tilt-r', (x * 19).toFixed(1) + 'deg');
      }
      if (this.mode === 'finale' && !this.finaleTouching) this.starfield?.setMotion(x, y);
    };
    this.sensor.addEventListener('tilt', tilt); this.sensor.addEventListener('frame', tilt);
    this.tickTimer = setInterval(() => this.tick(), 250);
    client.addEventListener('change', () => this.render());
    client.addEventListener('connection', () => this.render());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.cancelArm(); this.starfield?.stop(); this.finaleTouching = false; this.releaseFinaleWakeLock();
        if (this.eggReplay) {
          clearTimeout(this.replayTimer); this.replayTimer = 0; this.replayPhase = 'waiting';
          this.eggReplay.readyAt = Date.now() + 400;
          this.mentor.classList.remove('replaying', 'hit'); this.mentor.classList.add('replay-waiting');
        }
      } else { this.render(); this.tryEggReplay(); this.requestFinaleWakeLock(); }
    });
    window.addEventListener('pagehide', () => { this.starfield?.stop(); this.sensor.setActive(false); this.releaseFinaleWakeLock(); });
    window.addEventListener('pageshow', () => { this.render(); this.tryEggReplay(); this.requestFinaleWakeLock(); });
    this.renderMotion();
  }
  contestant() { return this.client.state?.contestants?.find(c => c.id === this.client.state.currentId); }
  canThrow() {
    const c = this.contestant();
    return this.mode === 'vote' && isMentor(c) && c.voting === 'open' && this.client.live &&
      !this.throwing && !this.eggReplay && !this.client.pending.size && Date.now() >= this.client.nextVoteAt && !this.client.state.me?.votes?.includes(c.id);
  }
  bindSwipe(element, callback, upward) {
    let start;
    const begin = (x, y) => { start = {x, y, at: Date.now()}; };
    const finish = (x, y) => {
      if (start && Date.now() - start.at < 950 && (upward ? start.y - y > 65 : Math.hypot(x - start.x, y - start.y) > 65)) callback();
      start = null;
    };
    if (window.PointerEvent) {
      element.addEventListener('pointerdown', e => { begin(e.clientX, e.clientY); element.setPointerCapture?.(e.pointerId); });
      element.addEventListener('pointerup', e => finish(e.clientX, e.clientY));
      element.addEventListener('pointercancel', () => { start = null; });
    } else {
      element.addEventListener('touchstart', e => { const t = e.touches[0]; if (t) begin(t.clientX, t.clientY); }, {passive: true});
      element.addEventListener('touchend', e => { const t = e.changedTouches[0]; if (t) finish(t.clientX, t.clientY); }, {passive: true});
      element.addEventListener('touchcancel', () => { start = null; });
    }
  }
  async arm() {
    if (!this.canThrow()) return;
    const generation = ++this.armGeneration;
    this.armed = true; this.mentor.classList.remove('hit'); this.mentor.classList.add('armed');
    this.sensor.setActive(true);
    const permission = this.sensor.request(); // must originate synchronously in this click
    this.renderMentor();
    await permission;
    if (generation !== this.armGeneration) return;
    this.renderMentor();
  }
  cancelArm() { ++this.armGeneration; this.armed = false; this.mentor.classList.remove('armed'); this.renderMentor(); }
  async throwEgg(input = 'tap') {
    if (!this.armed || this.throwing || !this.canThrow() || document.hidden) return;
    const c = this.contestant(), identity = this.client.identityEpoch, context = this.client.contextEpoch;
    const request = {actorId: c.id, identity, context, input, sentAt: Date.now()};
    this.throwRequest = request;
    this.armed = false; this.throwing = true; this.mentor.classList.remove('armed', 'hit'); this.mentor.classList.add('sending');
    this.renderMentor();
    let success = false;
    try { success = await this.client.vote(c, true); }
    catch (error) {
      if (this.eggContextMatches(request)) {
        success = Boolean(this.client.state?.me?.votes?.includes(c.id));
        if (!success) toast(errorMessage(error));
      }
    }
    finally {
      // Old replies cannot animate a different mentor or release a newer request.
      if (this.throwRequest === request) {
        this.throwRequest = null; this.throwing = false; this.mentor.classList.remove('sending');
        if (success && this.eggContextMatches(request)) {
          this.eggReplay = {...request, readyAt: Math.max(request.sentAt + (input === 'motion' ? 1100 : 480), Date.now() + 160), deadline: Date.now() + 2600};
          this.replayPhase = 'waiting'; this.mentor.classList.add('replay-waiting');
          this.tryEggReplay();
        }
        this.renderMentor();
      }
    }
  }
  eggContextMatches(value) {
    return value && value.identity === this.client.identityEpoch && value.context === this.client.contextEpoch &&
      value.actorId === this.contestant()?.id && this.mode === 'vote';
  }
  clearEggReplay() {
    clearTimeout(this.replayTimer); this.replayTimer = 0; this.eggReplay = null; this.replayPhase = '';
    this.mentor.classList.remove('replaying', 'replay-waiting', 'hit');
    $('.egg-replay-caption', this.mentor).textContent = '';
  }
  replayEgg() {
    const c = this.contestant();
    if (!isMentor(c) || this.mode !== 'vote' || this.throwing || !this.client.state.me?.votes?.includes(c.id)) return;
    this.clearEggReplay();
    this.eggReplay = {actorId: c.id, identity: this.client.identityEpoch, context: this.client.contextEpoch, input: 'replay', readyAt: Date.now(), deadline: Date.now()};
    this.replayPhase = 'waiting'; this.tryEggReplay();
  }
  tryEggReplay() {
    const replay = this.eggReplay;
    if (!replay || this.replayPhase !== 'waiting') return;
    clearTimeout(this.replayTimer); this.replayTimer = 0;
    if (!this.eggContextMatches(replay)) { this.clearEggReplay(); return; }
    if (document.hidden) return; // Return to the phone first; replay does not expire in the background.
    const settleAt = replay.input === 'motion' ? Math.min(replay.deadline, this.lastStrongMotionAt + 380) : 0;
    const delay = Math.max(0, replay.readyAt - Date.now(), settleAt - Date.now());
    if (delay) { this.replayTimer = setTimeout(() => this.tryEggReplay(), Math.min(delay, 300)); return; }
    this.replayPhase = 'flying'; this.mentor.classList.remove('replay-waiting', 'hit');
    void this.mentor.offsetWidth; this.mentor.classList.add('replaying');
    $('.egg-replay-caption', this.mentor).textContent = reduceMotion() ? '这一颗蛋，已送达！' : 'TA 试图闪躲…';
    this.renderMentor();
    const finish = () => {
      if (this.eggReplay !== replay || !this.eggContextMatches(replay)) return;
      this.mentor.classList.remove('replaying'); this.mentor.classList.add('hit');
      this.eggReplay = null; this.replayPhase = ''; this.replayTimer = 0;
      $('.egg-replay-caption', this.mentor).textContent = '闪躲未遂，好笑到裂开！';
      this.renderMentor();
    };
    this.replayTimer = setTimeout(() => {
      if (this.eggReplay !== replay || !this.eggContextMatches(replay)) return;
      this.replayPhase = 'hit'; this.mentor.classList.add('hit');
      $('.egg-replay-caption', this.mentor).textContent = '闪躲未遂，好笑到裂开！';
      try { navigator.vibrate?.([25, 30, 45]); } catch (_) { /* Optional haptics. */ }
      this.renderMentor();
      this.replayTimer = setTimeout(finish, reduceMotion() ? 0 : 1000);
    }, reduceMotion() ? 0 : 1060);
  }
  renderMentor() {
    const c = this.contestant(), mentor = this.mode === 'vote' && isMentor(c);
    const context = [this.client.contextEpoch, this.client.identityEpoch, c?.id, this.mode].join(':');
    if (context !== this.eggContext) {
      this.eggContext = context; this.clearEggReplay(); this.throwRequest = null; this.throwing = false;
      this.mentor.classList.remove('sending'); this.armed = false;
    }
    this.mentor.hidden = !mentor;
    const voteArea = $('.vote-area'); if (voteArea) voteArea.hidden = mentor;
    if (!mentor) { this.armed = false; return; }
    const voted = this.client.state?.me?.votes?.includes(c.id);
    if (!this.canThrow()) this.armed = false;
    this.mentor.classList.toggle('armed', this.armed);
    const image = $('.egg-target-head img', this.mentor);
    applyPortrait(image, c);
    const arm = $('.arm-egg', this.mentor); arm.hidden = this.armed;
    arm.disabled = !this.canThrow();
    arm.textContent = this.throwing ? '已经出手 · 正在确认…' : this.eggReplay ? (this.replayPhase === 'waiting' ? '✓ 已送达 · 等你看回手机' : '精彩命中回放中…') : voted ? '✓ 已砸中 · 这一颗已保存' : c.voting !== 'open' ? '等待主持人开启砸蛋' : !this.client.live ? '正在重新连接现场…' : '准备投掷 ↗';
    $('.egg-armed-controls', this.mentor).hidden = !this.armed;
    $('.replay-egg', this.mentor).hidden = !voted || Boolean(this.eggReplay) || this.throwing;
    $('.egg-status', this.mentor).textContent = this.throwing ? '正在确认，暂时不要重复投掷。' : this.eggReplay ? (this.replayPhase === 'waiting' ? '握稳手机，精彩回放马上开始。' : '鸡蛋已保存，看看 TA 能不能躲过这一颗。') : voted ? '谢谢你的快乐认证。去看看舞台上的 TA 吧！' : this.armed ? '已经准备好！向前挥动手机，或在鸡蛋上向上划。' : '准备好，把快乐投向舞台。';
  }
  async join() {
    if (this.client.state?.me?.needsNickname) { this.editNickname(); return; }
    const round = this.client.state?.live?.raffle;
    if (this.mode !== 'raffle' || !round || round.status !== 'running' || !this.client.live || this.joinRequest) return;
    this.sensor.setActive(true); this.sensor.request();
    const request = {roundId: round.id, identity: this.client.identityEpoch, context: this.client.contextEpoch};
    this.joinRequest = request; this.joining = true; this.renderRaffle();
    const isCurrent = () => this.joinRequest === request && this.roundId === request.roundId &&
      this.client.identityEpoch === request.identity && this.client.contextEpoch === request.context;
    try { await this.client.joinRaffle(round.id); }
    catch (error) { if (isCurrent()) toast(errorMessage(error)); }
    finally {
      if (this.joinRequest === request) {
        this.joinRequest = null; this.joining = false;
        if (this.roundId === request.roundId && this.client.identityEpoch === request.identity && this.client.contextEpoch === request.context) this.renderRaffle();
      }
    }
  }
  stroke() {
    if (this.mode !== 'raffle' || document.hidden) return;
    const round = this.client.state?.live?.raffle, me = this.client.state?.me?.raffle;
    if (!round || !me?.joined || me.roundId !== round.id || round.status !== 'running' ||
        this.client.now() >= round.endsAt || !this.client.live || Date.now() - this.lastStroke < 280) return;
    // At most a small, bounded tail can await the mobile network.
    if (this.localProgress - this.ackProgress >= 12) return;
    this.lastStroke = Date.now(); ++this.localProgress;
    $('.my-swimmer', this.panel).classList.remove('swim-kick');
    void $('.my-swimmer', this.panel).offsetWidth;
    $('.my-swimmer', this.panel).classList.add('swim-kick');
    this.renderProgress();
  }
  async flush() {
    const round = this.client.state?.live?.raffle;
    if (this.inFlight || !round || round.status !== 'running' || !this.client.live ||
        this.client.now() >= round.endsAt || (!this.batch && this.localProgress <= this.ackProgress)) return;
    const id = this.roundId, identity = this.client.identityEpoch, context = this.client.contextEpoch;
    this.batch ||= {roundId: id, sequence: this.sequence + 1, progress: this.localProgress};
    const batch = this.batch, request = {roundId: id, identity, context}; this.inFlight = request;
    this.lastFlushSent = Date.now();
    const isCurrent = () => this.inFlight === request && this.roundId === id &&
      identity === this.client.identityEpoch && context === this.client.contextEpoch;
    try {
      const response = await this.client.raffleProgress(batch);
      if (!response || !isCurrent()) return;
      const extra = Math.max(0, this.localProgress - batch.progress);
      this.sequence = response.me.sequence; this.ackProgress = response.me.progress;
      this.localProgress = response.me.progress + extra; this.batch = null; this.progressError = '';
    } catch (error) {
      if (!isCurrent()) return;
      this.flushAt = Date.now() + Math.max(error.retryAfterMs || 1800, 900);
      this.progressError = '进度等待确认，网络恢复后会重试。';
      if (error.status === 409 || error.status === 422) {
        this.batch = null;
        try {
          const current = await this.client.api('/api/live/raffle/state');
          // Recovery can itself outlive a round or identity change, just like the original write.
          if (!isCurrent()) return;
          this.client.acceptRaffleMe(current.me);
          if (current.me?.roundId === id) { this.sequence = current.me.sequence; this.localProgress = this.ackProgress = current.me.progress; }
        } catch (_) { /* Next SSE/snapshot restores the authoritative state. */ }
      }
    } finally {
      // A late request from an old round must never release the new round's in-flight slot.
      if (this.inFlight === request) { this.inFlight = null; this.renderProgress(); }
    }
  }
  renderProgress() {
    const round = this.client.state?.live?.raffle; if (!round) return;
    const progress = $('.my-progress', this.panel);
    if (progress.textContent !== String(this.localProgress)) { progress.textContent = this.localProgress; feedback(progress, 'number', {duration: 220}); }
    const waiting = Math.max(0, this.localProgress - this.ackProgress);
    $('.swim-save-note', this.panel).textContent = !this.client.live ? '连接恢复后可继续划水，已确认进度仍然保留。' :
      this.client.now() >= round.endsAt ? '本轮已截止，按服务器已确认进度开奖。' :
      this.progressError || (waiting ? '已确认 ' + this.ackProgress + ' · ' + waiting + ' 步同步中' : '进度已确认 · 继续游向幸运');
    const max = Math.max(60, this.localProgress + 12, ...(round.peers || []).map(p => p.progress + 12));
    $('.my-swimmer', this.panel).style.left = (7 + Math.min(.86, this.localProgress / max) * 78) + '%';
  }
  renderRaffle() {
    const round = this.client.state?.live?.raffle; if (!round || this.mode !== 'raffle') return;
    const me = this.client.state?.me?.raffle, own = this.client.state?.me?.id;
    if (round.id !== this.roundId || this.ownId !== own || this.progressIdentity !== this.client.identityEpoch || this.progressContext !== this.client.contextEpoch) {
      this.roundId = round.id; this.ownId = own; this.batch = null; this.progressError = '';
      this.progressIdentity = this.client.identityEpoch; this.progressContext = this.client.contextEpoch;
      this.inFlight = null; this.joinRequest = null; this.joining = false;
      this.localProgress = this.ackProgress = me?.roundId === round.id ? me.progress || 0 : 0;
      this.sequence = me?.roundId === round.id ? me.sequence || 0 : 0;
      this.flushAt = Date.now() + 700 + Math.random() * 900;
      this.lastFlushSent = 0;
    } else if (me?.roundId === round.id && me.sequence >= this.sequence && me.progress >= this.ackProgress) {
      this.ackProgress = me.progress; this.sequence = me.sequence; this.localProgress = Math.max(this.localProgress, me.progress);
    }
    const joined = me?.joined && me.roundId === round.id, finished = round.status !== 'running';
    $('.raffle-prize', this.panel).textContent = round.prize?.name || '快乐，游向你。';
    $('.raffle-description', this.panel).textContent = round.prize?.description || '让你的小旦口向前游，幸运就在前方。';
    const bias = round.prize?.rankingBias;
    $('.raffle-rule', this.panel).textContent = bias === 0 ? '本轮完全等概率，每位参与者都有相同的随机抽取机会。' : bias === 100 ? '本轮按已确认进度排名取前 ' + (round.prize?.winnerCount || 1) + ' 名；同进度按加入先后排序。' : '游得越远，中奖机会越大；获奖名单以现场揭晓为准。';
    $('.raffle-people', this.panel).textContent = (round.participants || 0) + ' 人已加入';
    $('.my-swim-name', this.panel).textContent = this.client.state?.me?.username || '我的小旦口';
    $('.join-raffle', this.panel).hidden = Boolean(joined || finished);
    $('.join-raffle', this.panel).disabled = !this.client.live || this.joining;
    $('.join-raffle', this.panel).textContent = this.joining ? '正在进入赛道…' : '加入这一轮';
    $('.stroke-button', this.panel).hidden = !joined || finished;
    $('.stroke-button', this.panel).disabled = !this.client.live || this.client.now() >= round.endsAt;
    $('.raffle-controls', this.panel).hidden = finished;
    $('.raffle-results', this.panel).hidden = !finished;
    const peers = $('.swim-peers', this.panel);
    const existing = new Map([...peers.children].map(element => [element.dataset.player, element]));
    const visiblePeers = (round.peers || []).filter(p => p.id !== own).slice(0, 5);
    const visibleIds = new Set(visiblePeers.map(p => p.id));
    for (const [id, element] of existing) if (!visibleIds.has(id)) element.remove();
    const max = Math.max(60, this.localProgress + 12, ...(round.peers || []).map(p => p.progress + 12));
    visiblePeers.forEach((p, index) => {
      let swimmer = existing.get(p.id);
      if (!swimmer) {
        swimmer = node('div', 'peer-swimmer'); swimmer.dataset.player = p.id;
        const img = node('img'); img.src = '/assets/mascot-jump.jpg'; img.alt = ''; img.width = 37; img.height = 40;
        swimmer.append(img, node('span')); peers.append(swimmer); feedback(swimmer, 'fade');
      }
      swimmer.style.top = (18 + index * 36) + 'px';
      swimmer.style.left = (8 + Math.min(.86, p.progress / max) * 78) + '%';
      $('span', swimmer).textContent = p.username || '现场的观众';
    });
    const results = $('.raffle-results', this.panel);
    if (finished) {
      const winners = round.winners || [], won = winners.some(p => p.id === own || p.userId === own);
      $('.raffle-result-title', this.panel).textContent = won ? '幸运是你！' : winners.length ? '幸运名单揭晓，为他们鼓掌！' : '本轮已结束，等待下一轮快乐';
      $('.raffle-collection', this.panel).hidden = !winners.length;
      const signature = JSON.stringify([round.id, own, winners]);
      if (results.dataset.result !== signature) {
        const firstReveal = results.dataset.round !== round.id;
        results.dataset.result = signature; results.dataset.round = round.id;
        const list = $('.raffle-winners', this.panel); list.replaceChildren();
        winners.forEach((p, index) => {
          const item = node('li', (p.id === own || p.userId === own) ? 'my-win' : '', '✦ ' + (p.username || '现场的观众'));
          list.append(item); if (firstReveal) feedback(item, 'enter', {delay: Math.min(index, 6) * 80});
        });
        if (firstReveal) { feedback(results, 'modal', {duration: 600}); feedback($('.winner-gift', results), 'confirm', {duration: 900}); }
      }
      this.localProgress = this.ackProgress; this.batch = null;
    } else { delete results.dataset.result; delete results.dataset.round; }
    this.renderProgress(); this.updateCountdown();
  }
  updateCountdown() {
    const round = this.client.state?.live?.raffle; if (!round) return;
    const seconds = Math.max(0, Math.ceil((round.endsAt - this.client.now()) / 1000));
    const counter = $('.raffle-seconds', this.panel), value = round.status === 'running' ? String(seconds) : '0';
    if (counter.textContent !== value) {
      counter.textContent = value; if (seconds <= 5 && round.status === 'running') feedback(counter, 'confirm', {duration: 380});
    }
    $('.raffle-clock', this.panel).classList.toggle('final-seconds', seconds <= 5 && round.status === 'running');
    if (!seconds) { $('.stroke-button', this.panel).disabled = true; this.renderProgress(); }
  }
  revealFinaleControls() {
    this.finaleUiUntil = Date.now() + 5500;
    this.updateFinaleControls();
  }
  updateFinaleControls() {
    if (this.mode !== 'finale') return;
    const playing = Boolean(this.client.state?.live?.finale?.playing);
    const focused = this.finaleKeyboardFocus && this.finalePanel.contains(document.activeElement);
    const immersed = playing && !focused && Date.now() >= this.finaleUiUntil;
    if (this.finalePanel.classList.contains('immersed') === immersed) return;
    this.finalePanel.classList.toggle('immersed', immersed);
    $('.finale-reveal', this.panel).setAttribute('aria-expanded', String(!immersed));
    for (const element of this.finalePanel.querySelectorAll('.phone-finale-caption, .finale-tools')) {
      // Older embedded browsers may not implement inert; tabindex is also restored.
      element.inert = immersed;
      element.setAttribute('aria-hidden', String(immersed));
      element.querySelectorAll('button').forEach(button => { button.tabIndex = immersed ? -1 : 0; });
      if (immersed && element.contains(document.activeElement)) document.activeElement.blur?.();
    }
  }
  bindFinaleTouch() {
    const area = this.finalePanel;
    const begin = (x, y, target) => {
      this.finaleKeyboardFocus = false; this.finalePointerAt = Date.now();
      if (target.closest?.('.finale-tools, .join-finale')) return;
      this.finaleTouching = true; this.finaleTouchStart = {x, y};
    };
    const move = (x, y) => {
      if (!this.finaleTouching || this.mode !== 'finale') return;
      const rect = area.getBoundingClientRect();
      if (rect.width && rect.height) this.starfield?.setMotion((x - rect.left) / rect.width * 2 - 1, (y - rect.top) / rect.height * 2 - 1);
      if (Math.hypot(x - this.finaleTouchStart.x, y - this.finaleTouchStart.y) > 12) this.lastFinaleDragAt = Date.now();
    };
    const finish = () => { this.finaleTouching = false; this.starfield?.setMotion(0, 0); };
    if (window.PointerEvent) {
      area.addEventListener('pointerdown', event => begin(event.clientX, event.clientY, event.target), {passive: true});
      area.addEventListener('pointermove', event => move(event.clientX, event.clientY), {passive: true});
      area.addEventListener('pointerup', finish, {passive: true});
      area.addEventListener('pointercancel', finish, {passive: true});
      area.addEventListener('pointerleave', finish, {passive: true});
    } else {
      area.addEventListener('touchstart', event => { const p = event.touches[0]; if (p) begin(p.clientX, p.clientY, event.target); }, {passive: true});
      area.addEventListener('touchmove', event => { const p = event.touches[0]; if (p) move(p.clientX, p.clientY); }, {passive: true});
      area.addEventListener('touchend', finish, {passive: true});
      area.addEventListener('touchcancel', finish, {passive: true});
    }
  }
  joinFinale() {
    if (this.mode !== 'finale') return;
    this.finaleAwakeWanted = true;
    // Both requests originate in this click. Full-viewport CSS remains the fallback
    // in iOS/embedded browsers that do not offer the Fullscreen API.
    try {
      if (!document.fullscreenElement) this.finalePanel.requestFullscreen?.({navigationUI: 'hide'})?.catch?.(() => {});
    } catch (_) { /* The same canvas already fills the visible viewport. */ }
    this.requestFinaleWakeLock();
    $('.join-finale', this.panel).textContent = '星海已点亮 · 再次全屏 ↗';
    this.revealFinaleControls();
  }
  async requestFinaleWakeLock() {
    if (!this.finaleAwakeWanted || this.mode !== 'finale' || document.hidden || !navigator.wakeLock?.request || this.wakeLock || this.wakeRequest) return;
    const request = {}; this.wakeRequest = request;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (this.wakeRequest !== request || !this.finaleAwakeWanted || this.mode !== 'finale' || document.hidden) { await lock.release(); return; }
      this.wakeLock = lock;
      lock.addEventListener?.('release', () => { if (this.wakeLock === lock) this.wakeLock = null; });
    } catch (_) { /* Wake lock is an optional browser capability. */ }
    finally { if (this.wakeRequest === request) this.wakeRequest = null; }
  }
  releaseFinaleWakeLock() {
    this.wakeRequest = null;
    const lock = this.wakeLock; this.wakeLock = null;
    try { lock?.release()?.catch?.(() => {}); } catch (_) { /* Already released. */ }
  }
  updateFinaleStatus() {
    const finale = this.client.state?.live?.finale || {};
    const text = !this.client.live ? '正在重连现场 · 已保留当前星海' :
      finale.clockStale ? '正在重新对齐现场播放…' :
      finale.requestedPlaying && !finale.playing ? '等待现场 MV 起播，星光会同步亮起。' :
      !finale.playing && finale.position > 0 ? '片尾曲已暂停，星海与你一起等候。' :
      this.starfield && !this.starfield.cues?.beats?.length && finale.auto !== false ? '正在准备歌曲光谱，请保持页面打开。' :
      finale.playing ? '同一段旋律，同一次心跳。' : '等待主持人播放片尾曲';
    const status = $('.finale-play-status', this.panel);
    if (status.textContent !== text) status.textContent = text;
  }
  async renderFinale() {
    if (this.mode !== 'finale') { this.starfield?.stop(); return; }
    const finale = this.client.state?.live?.finale || {};
    if (this.finalePlaying !== Boolean(finale.playing)) { this.finalePlaying = Boolean(finale.playing); this.revealFinaleControls(); }
    this.updateFinaleStatus();
    $('.phone-finale', this.panel).classList.toggle('playing', Boolean(finale.playing));
    const reduced = Boolean(this.calm || this.reducedPreference?.matches);
    const calmButton = $('.finale-calm', this.panel);
    calmButton.setAttribute('aria-pressed', String(reduced));
    calmButton.textContent = this.reducedPreference?.matches ? '系统已减弱动效' : reduced ? '恢复动效' : '减弱动效';
    calmButton.disabled = Boolean(this.reducedPreference?.matches);
    this.updateFinaleControls();
    try {
      if (!this.starfield) {
        this.finaleImport ||= import('./finale.js?v=8');
        const {Starfield} = await this.finaleImport;
        if (this.mode !== 'finale' || document.hidden) return;
        this.starfield ||= new Starfield($('.phone-stars', this.panel), {mobile: true, seed: this.client.state?.me?.id || 'audience'});
      }
      // Soft motion preserves the common score and percussion timing.
      this.starfield.reduced = Boolean(this.calm || this.reducedPreference?.matches);
      this.starfield.update(this.client.state?.live?.finale || {}, () => this.client.now());
      if (document.hidden) this.starfield.stop(); else this.starfield.start();
    } catch (_) { this.finaleImport = null; $('.finale-play-status', this.panel).textContent = '正在准备星空，请保持页面打开。'; }
  }
  renderMotion() {
    [this.panel, this.mentor].forEach(root => root.querySelectorAll('.motion-status').forEach(p => { p.textContent = motionMessages[this.sensor.status] || motionMessages.idle; }));
    $('.finale-tools .motion-status', this.panel).textContent = this.sensor.status === 'idle' ? '开启晃动感应，让星光随着你的手轻轻流动。' :
      this.sensor.status === 'ready' ? '晃动感应已就绪 · 一起轻轻摇摆' : motionMessages[this.sensor.status] || motionMessages.idle;
    if (this.mode === 'finale' && ['denied', 'unsupported', 'no-data', 'insecure'].includes(this.sensor.status)) this.revealFinaleControls();
  }
  renderMentorResult() {
    const state = this.client.state, live = state?.live || {};
    const current = state?.contestants?.find(c => c.id === live.resultContestantId) || this.contestant();
    const panel = $('.mentor-result-mobile', this.panel);
    const published = Boolean(current?.published && current.votes !== null && current.votes !== undefined);
    const result = eggLevel(published ? current.votes : 0, live.eggThresholds);
    const key = JSON.stringify([this.client.showSlug, this.client.contextEpoch, state?.streamId, current, published, result.level]);
    if (key === this.resultKey) return;
    this.resultKey = key;
    panel.dataset.eggLevel = String(result.level);
    $('#phone-result-name', panel).textContent = current?.name || '等待导师结果';
    $('.phone-egg-count', panel).textContent = published ? result.count.toLocaleString('zh-CN') : '—';
    $('.phone-result-art', panel).hidden = !current;
    if (current) applyEggArtwork($('.phone-result-image', panel), current, result.level);
    $('.phone-result-level', panel).textContent = published ? result.label : '等待揭晓';
    $('.phone-result-caption', panel).textContent = published ? result.caption : '快乐已经送达，即将为你揭晓。';
    feedback($('.phone-result-art', panel), 'enter', {duration: 500});
  }
  render() {
    const state = this.client.state; if (!state) return;
    const mode = state.live?.mode || 'vote';
    const changedMode = mode !== this.mode;
    if (mode !== this.mode) {
      this.cancelArm(); this.mode = mode;
      this.themeColor?.setAttribute('content', mode === 'finale' ? '#050817' : this.defaultThemeColor);
      if (mode !== 'finale') {
        this.starfield?.stop(); this.starfield?.setMotion(0, 0); this.finaleTouching = false;
        this.finaleAwakeWanted = false; this.releaseFinaleWakeLock();
        if (document.fullscreenElement === this.finalePanel) { try { document.exitFullscreen?.()?.catch?.(() => {}); } catch (_) { /* Optional fullscreen. */ } }
      } else { this.finaleUiUntil = Date.now() + 6500; this.finaleKeyboardFocus = false; }
    }
    this.panel.hidden = mode === 'vote';
    document.body.classList.toggle('live-takeover', mode !== 'vote');
    document.body.classList.toggle('finale-takeover', mode === 'finale');
    this.panel.querySelectorAll('.live-view').forEach(section => { section.hidden = section.dataset.view !== (mode === 'mentor_result' ? 'result' : ['raffle','finale'].includes(mode) ? mode : 'wait'); });
    if (changedMode) {
      const view = mode === 'vote' ? $('.ticket') || $('.players-list') : this.panel.querySelector('.live-view:not([hidden])');
      feedback(view, 'enter', {duration: 480});
    }
    $('.live-nickname', this.panel).textContent = (state.me?.username || '我的昵称') + ' · 修改';
    $('.wait-message', this.panel).textContent = mode === 'mentor_result' ? '导师的快乐认证已经送到，请看现场大屏！' : '跟着主持人的节奏，一起等待下一份快乐。';
    this.renderMentor();
    if (mode === 'mentor_result') this.renderMentorResult();
    this.sensor.setActive(isMentor(this.contestant()) && mode === 'vote' || ['raffle','finale'].includes(mode));
    if (mode === 'raffle') this.renderRaffle();
    if (mode === 'finale') this.renderFinale();
  }
  tick() {
    if (document.hidden) return;
    if (this.mode === 'raffle') {
      this.updateCountdown();
      const remaining = (this.client.state?.live?.raffle?.endsAt || 0) - this.client.now();
      if (remaining > 0 && remaining < 2200 && Date.now() - (this.lastFlushSent || 0) >= 800) this.flushAt = Math.min(this.flushAt, Date.now());
      if (Date.now() >= this.flushAt) { this.flushAt = Date.now() + 1100 + Math.random() * 550; this.flush(); }
    }
    if (this.mode === 'finale' && this.client.live && Date.now() >= (this.clockProbeAt || 0)) {
      this.clockProbeAt = Date.now() + 42000 + Math.random() * 9000;
      this.client.api('/api/clock').catch(() => {});
    }
    if (this.mode === 'finale') { this.updateFinaleControls(); this.updateFinaleStatus(); }
  }
}
