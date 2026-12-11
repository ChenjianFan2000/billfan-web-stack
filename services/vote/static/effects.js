/* Brief, event-driven feedback. Nothing here adds polling or network traffic. */
const active = new WeakMap();
export const reduceMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

export function feedback(element, kind = 'enter', options = {}) {
  if (!element || document.hidden || reduceMotion() || typeof element.animate !== 'function') return;
  const frames = {
    enter: [{opacity: 0, transform: 'translateY(12px)'}, {opacity: 1, transform: 'translateY(0)'}],
    confirm: [{transform: 'scale(1)'}, {transform: 'scale(1.045)', offset: .4}, {transform: 'scale(1)'}],
    number: [{opacity: .45, transform: 'translateY(5px)'}, {opacity: 1, transform: 'translateY(0)'}],
    modal: [{opacity: 0, transform: 'translateY(18px) scale(.97)'}, {opacity: 1, transform: 'translateY(0) scale(1)'}],
    fade: [{opacity: 0}, {opacity: 1}],
  };
  active.get(element)?.cancel();
  const animation = element.animate(frames[kind] || frames.enter, {duration: kind === 'confirm' ? 460 : 360, easing: 'cubic-bezier(.2,.7,.2,1)', ...options});
  active.set(element, animation);
  animation.finished?.then(() => { if (active.get(element) === animation) active.delete(element); }).catch(() => {});
}
