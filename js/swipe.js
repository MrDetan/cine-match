/**
 * Tactile 60fps pointer-based swipe controller for the top movie card.
 * Handles touch drag, mouse drag, quick flicks, back-card depth reveal,
 * stamp opacity feedback, tap-to-inspect, safe timer cancellation, and
 * gesture-busy reporting so remote real-time snapshots never interrupt a drag.
 */
export class SwipeDeckController {
  constructor({ onSwipe, onTap, onIdle }) {
    this.onSwipe = onSwipe;
    this.onTap = onTap;
    this.onIdle = onIdle;
    this.activeCard = null;
    this.backCard = null;
    this.activeMovie = null;
    this.isDragging = false;
    this.isAnimatingOut = false;
    this.flyOutTimer = null;
    this.cleanupFns = [];
  }

  isBusy() {
    return this.isDragging || this.isAnimatingOut;
  }

  attach(topCard, backCard, movie) {
    this.detach();
    this.activeCard = topCard;
    this.backCard = backCard || null;
    this.activeMovie = movie;
    this.isDragging = false;
    this.isAnimatingOut = false;

    if (!topCard) return;

    const likeStamp = topCard.querySelector('.stamp-like');
    const nopeStamp = topCard.querySelector('.stamp-nope');

    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let currentX = 0;
    let currentY = 0;
    let startTime = 0;
    let moved = false;

    const resetBackCard = (animate) => {
      if (!this.backCard) return;
      this.backCard.style.transition = animate
        ? 'transform 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.34s ease'
        : 'none';
      this.backCard.style.transform = '';
      this.backCard.style.opacity = '';
    };

    const updateTransforms = (dx, dy) => {
      const width = Math.max(topCard.offsetWidth || 320, 260);
      const progress = Math.min(Math.abs(dx) / (width * 0.34), 1);
      const rotation = Math.max(-18, Math.min(18, dx * 0.048));

      topCard.style.transform = `translate3d(${dx}px, ${dy * 0.35}px, 0) rotate(${rotation}deg)`;

      if (likeStamp) likeStamp.style.opacity = dx > 12 ? String(progress) : '0';
      if (nopeStamp) nopeStamp.style.opacity = dx < -12 ? String(progress) : '0';

      topCard.classList.toggle('is-leaning-like', dx > 28);
      topCard.classList.toggle('is-leaning-nope', dx < -28);

      if (this.backCard) {
        const scale = 0.95 + progress * 0.05;
        const translateY = 12 - progress * 12;
        const opacity = 0.65 + progress * 0.35;
        this.backCard.style.transition = 'none';
        this.backCard.style.transform = `translate3d(0, ${translateY}px, 0) scale(${scale})`;
        this.backCard.style.opacity = String(opacity);
      }
    };

    const onPointerDown = (e) => {
      if (this.isAnimatingOut || pointerId !== null) return;
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target.closest('button')) return;

      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      currentX = 0;
      currentY = 0;
      startTime = performance.now();
      moved = false;
      this.isDragging = true;

      topCard.setPointerCapture?.(pointerId);
      topCard.style.transition = 'none';
      topCard.classList.add('is-dragging');
    };

    const onPointerMove = (e) => {
      if (pointerId === null || e.pointerId !== pointerId || this.isAnimatingOut) return;
      currentX = e.clientX - startX;
      currentY = e.clientY - startY;

      if (!moved && Math.hypot(currentX, currentY) > 7) {
        moved = true;
      }
      if (moved) {
        updateTransforms(currentX, currentY);
      }
    };

    const finishDrag = (e, cancelled) => {
      if (pointerId === null || e.pointerId !== pointerId) return;
      const elapsed = Math.max(1, performance.now() - startTime);
      const velocityX = currentX / elapsed; // px/ms

      topCard.releasePointerCapture?.(pointerId);
      topCard.classList.remove('is-dragging');
      pointerId = null;
      this.isDragging = false;

      if (cancelled) {
        this._snapBack(topCard, likeStamp, nopeStamp, resetBackCard);
        this.onIdle?.();
        return;
      }

      if (!moved && elapsed < 360) {
        this._snapBack(topCard, likeStamp, nopeStamp, resetBackCard);
        this.onTap?.(this.activeMovie);
        this.onIdle?.();
        return;
      }

      const threshold = Math.min((topCard.offsetWidth || 320) * 0.28, 108);
      const isQuickFlick = Math.abs(velocityX) > 0.55 && Math.abs(currentX) > 38;

      if (currentX > threshold || (isQuickFlick && currentX > 0)) {
        this._flyOut('like', currentY);
      } else if (currentX < -threshold || (isQuickFlick && currentX < 0)) {
        this._flyOut('pass', currentY);
      } else {
        this._snapBack(topCard, likeStamp, nopeStamp, resetBackCard);
        this.onIdle?.();
      }
    };

    const onPointerUp = (e) => finishDrag(e, false);
    const onPointerCancel = (e) => finishDrag(e, true);

    topCard.addEventListener('pointerdown', onPointerDown);
    topCard.addEventListener('pointermove', onPointerMove);
    topCard.addEventListener('pointerup', onPointerUp);
    topCard.addEventListener('pointercancel', onPointerCancel);

    this.cleanupFns.push(() => {
      topCard.removeEventListener('pointerdown', onPointerDown);
      topCard.removeEventListener('pointermove', onPointerMove);
      topCard.removeEventListener('pointerup', onPointerUp);
      topCard.removeEventListener('pointercancel', onPointerCancel);
    });
  }

  triggerSwipe(choice) {
    if (!this.activeCard || !this.activeMovie || this.isAnimatingOut || this.isDragging) return false;
    const likeStamp = this.activeCard.querySelector('.stamp-like');
    const nopeStamp = this.activeCard.querySelector('.stamp-nope');
    if (choice === 'like' && likeStamp) likeStamp.style.opacity = '1';
    if (choice === 'pass' && nopeStamp) nopeStamp.style.opacity = '1';
    this.activeCard.classList.toggle('is-leaning-like', choice === 'like');
    this.activeCard.classList.toggle('is-leaning-nope', choice === 'pass');
    this._flyOut(choice, -14);
    return true;
  }

  _snapBack(card, likeStamp, nopeStamp, resetBackCard) {
    card.style.transition = 'transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)';
    card.style.transform = 'translate3d(0, 0, 0) rotate(0deg)';
    card.classList.remove('is-leaning-like', 'is-leaning-nope');
    if (likeStamp) likeStamp.style.opacity = '0';
    if (nopeStamp) nopeStamp.style.opacity = '0';
    resetBackCard(true);
  }

  _flyOut(choice, currentY = 0) {
    if (this.isAnimatingOut || !this.activeCard || !this.activeMovie) return;
    this.isAnimatingOut = true;

    const card = this.activeCard;
    const movie = this.activeMovie;
    const dir = choice === 'like' ? 1 : -1;
    const exitX = dir * Math.max(window.innerWidth * 1.15, 480);
    const exitRotate = dir * 20;

    card.style.transition = 'transform 0.28s cubic-bezier(0.32, 0, 0.67, 0), opacity 0.26s ease';
    card.style.transform = `translate3d(${exitX}px, ${currentY * 0.4 + 24}px, 0) rotate(${exitRotate}deg)`;
    card.style.opacity = '0';

    if (this.backCard) {
      this.backCard.style.transition = 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.28s ease';
      this.backCard.style.transform = 'translate3d(0, 0, 0) scale(1)';
      this.backCard.style.opacity = '1';
    }

    window.clearTimeout(this.flyOutTimer);
    this.flyOutTimer = window.setTimeout(() => {
      this.flyOutTimer = null;
      this.isAnimatingOut = false;
      this.onSwipe?.(movie, choice);
      this.onIdle?.();
    }, 245);
  }

  detach() {
    window.clearTimeout(this.flyOutTimer);
    this.flyOutTimer = null;
    this.isDragging = false;
    this.isAnimatingOut = false;
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
    this.activeCard = null;
    this.backCard = null;
    this.activeMovie = null;
  }
}
