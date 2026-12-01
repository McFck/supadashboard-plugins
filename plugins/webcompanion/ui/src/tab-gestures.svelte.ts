import { KineticScroll, type PluginBrowserAction } from '@supadashboard/kit';
import { HOLD_MS, point } from './gesture';
import { dropAt, item, laneOf, type Drop, type Item } from './tab-drop';

type Move = Extract<PluginBrowserAction, { kind: 'move_tab' }>;
type Point = { x: number; y: number };
type Gesture =
  | { kind: 'idle' }
  | { kind: 'press'; id: number; source: Item; origin: Point; icon: HTMLElement | null }
  | { kind: 'reorder'; id: number; source: Item; point: Point }
  /** A hold on the icon opened the display menu; the finger is still down. */
  | { kind: 'menu'; id: number };
/** Opens the tab's display menu at `icon`; false when there is nowhere to send the tab. */
type IconHold = (tab: number, icon: HTMLElement) => boolean;

const holdSlopPx = 16;

export class TabGestures {
  dragging = $state<number | null>(null);
  pressing = $state<number | null>(null);
  drop = $state<Drop>();
  #gesture: Gesture = { kind: 'idle' };
  #lifetime = new AbortController();
  #pressListeners: AbortController | null = null;
  #scroll: KineticScroll;
  #position = 0;
  #hold: ReturnType<typeof setTimeout> | undefined;
  #frame = 0;
  #suppressClick = false;

  constructor(
    private viewport: HTMLElement,
    track: HTMLElement,
    private horizontal: boolean,
    private send: (action: Move) => void,
    private iconHold: IconHold,
  ) {
    this.#scroll = new KineticScroll(
      viewport,
      track,
      {
        onInput() {},
        onRest() {},
        onMove: (value) => {
          this.#position = value;
        },
      },
      { axis: horizontal ? 'x' : 'y', dragThreshold: holdSlopPx },
    );
    this.#scroll.scrollTo(0, false);
    const options = { capture: true, signal: this.#lifetime.signal };
    viewport.addEventListener('pointerdown', this.#down, options);
    viewport.addEventListener('pointermove', this.#move, options);
    viewport.addEventListener('pointerup', this.#up, options);
    viewport.addEventListener('pointercancel', this.#cancel, options);
    viewport.addEventListener('lostpointercapture', this.#lostCapture, options);
    viewport.addEventListener('pointerleave', this.#leave, { signal: this.#lifetime.signal });
    viewport.addEventListener('click', this.#click, options);
    viewport.addEventListener('contextmenu', this.#contextMenu, options);
    viewport.addEventListener('focusin', this.#focus, options);
  }

  destroy() {
    this.#lifetime.abort();
    this.#reset();
    this.#scroll.destroy();
  }

  key(event: KeyboardEvent) {
    if (!(event.target instanceof Element)) {
      return;
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const source = item(event.target);
      const icon = source?.node.querySelector('[data-tab-icon]');
      if (source && icon instanceof HTMLElement && this.iconHold(source.id, icon)) {
        event.preventDefault();
      }
      return;
    }
    if (!event.altKey) {
      return;
    }
    const previous = this.horizontal ? 'ArrowLeft' : 'ArrowUp';
    const next = this.horizontal ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== previous && event.key !== next) {
      return;
    }
    const source = item(event.target);
    if (!source) {
      return;
    }
    event.preventDefault();
    const lane = laneOf(this.viewport, source);
    const forward = event.key === next;
    const target = lane[lane.findIndex(({ id }) => id === source.id) + (forward ? 1 : -1)];
    if (target) {
      this.send({
        kind: 'move_tab',
        tab: source.id,
        anchor: target.id,
        side: forward ? 'after' : 'before',
      });
    }
  }

  #down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) {
      return;
    }
    this.#reset();
    this.#suppressClick = false;
    const source = item(event.target.closest('[data-tab-select]'));
    if (!source) {
      return;
    }
    const press: Extract<Gesture, { kind: 'press' }> = {
      kind: 'press',
      id: event.pointerId,
      source,
      origin: point(event),
      icon: event.target.closest<HTMLElement>('[data-tab-icon]'),
    };
    this.#gesture = press;
    this.pressing = source.id;
    // Track window-level moves/releases while pending so a host page swipe capturing on an ancestor cancels hold & press.
    const pressListeners = new AbortController();
    this.#pressListeners = pressListeners;
    const winCapture = { capture: true, signal: pressListeners.signal };
    window.addEventListener('pointermove', this.#move, winCapture);
    window.addEventListener('pointerup', this.#up, winCapture);
    window.addEventListener('pointercancel', this.#cancel, winCapture);
    this.#hold = setTimeout(() => {
      if (this.#gesture !== press || !source.node.isConnected) {
        return;
      }
      this.#pressListeners?.abort();
      this.#pressListeners = null;
      this.pressing = null;
      this.#scroll.scrollTo(this.#position, false);
      this.#suppressClick = true;
      if (press.icon?.isConnected && this.iconHold(source.id, press.icon)) {
        this.#gesture = { kind: 'menu', id: press.id };
      } else {
        this.viewport.setPointerCapture(event.pointerId);
        this.#gesture = { kind: 'reorder', id: press.id, source, point: press.origin };
        this.dragging = source.id;
      }
    }, HOLD_MS);
  };

  #move = (event: PointerEvent) => {
    const gesture = this.#gesture;
    if (gesture.kind === 'idle' || gesture.kind === 'menu' || gesture.id !== event.pointerId) {
      return;
    }
    const position = point(event);
    if (gesture.kind === 'press') {
      if (
        Math.max(
          Math.abs(position.x - gesture.origin.x),
          Math.abs(position.y - gesture.origin.y),
        ) >= holdSlopPx
      ) {
        this.#reset();
      }
      return;
    }
    gesture.point = position;
    this.#locate(gesture);
    if (!this.#frame) {
      this.#frame = requestAnimationFrame(this.#edgeScroll);
    }
  };

  #locate({ source, point }: Extract<Gesture, { kind: 'reorder' }>) {
    const drop = dropAt(this.viewport, source, point, this.horizontal);
    if (
      drop?.anchor !== this.drop?.anchor ||
      drop?.side !== this.drop?.side ||
      drop?.axis !== this.drop?.axis
    ) {
      this.drop = drop;
    }
  }

  #edgeScroll = () => {
    this.#frame = 0;
    const gesture = this.#gesture;
    if (gesture.kind !== 'reorder') {
      return;
    }
    const box = this.viewport.getBoundingClientRect();
    const position = this.horizontal ? gesture.point.x - box.left : gesture.point.y - box.top;
    const length = this.horizontal ? box.width : box.height;
    const edge = Math.min(length / 4, 32);
    const delta = Math.max(0, position - length + edge) - Math.max(0, edge - position);
    if (delta === 0 || position < 0 || position > length) {
      return;
    }
    const previous = this.#position;
    this.#scroll.scrollTo(previous + delta / 3, false);
    if (this.#position !== previous) {
      this.#locate(gesture);
      this.#frame = requestAnimationFrame(this.#edgeScroll);
    }
  };

  #up = (event: PointerEvent) => {
    const gesture = this.#gesture;
    if (gesture.kind === 'idle' || gesture.id !== event.pointerId) {
      return;
    }
    if (gesture.kind === 'reorder' && this.drop && gesture.source.node.isConnected) {
      const { anchor, side } = this.drop;
      this.send({ kind: 'move_tab', tab: gesture.source.id, anchor, side });
    }
    this.#reset();
  };

  #cancel = (event: PointerEvent) => {
    if (this.#gesture.kind !== 'idle' && this.#gesture.id === event.pointerId) {
      this.#reset();
    }
  };

  #leave = (event: PointerEvent) => {
    if (this.#gesture.kind === 'press') {
      this.#cancel(event);
    }
  };

  #lostCapture = (event: PointerEvent) => {
    if (event.target === this.viewport) {
      this.#cancel(event);
    }
  };

  #reset() {
    clearTimeout(this.#hold);
    cancelAnimationFrame(this.#frame);
    this.#pressListeners?.abort();
    this.#pressListeners = null;
    this.#frame = 0;
    this.#gesture = { kind: 'idle' };
    this.pressing = null;
    this.dragging = null;
    this.drop = undefined;
  }

  #click = (event: MouseEvent) => {
    if (this.#suppressClick && event.detail > 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  #contextMenu = (event: MouseEvent) => {
    if (this.#gesture.kind !== 'idle') {
      event.preventDefault();
    }
  };

  #focus = (event: FocusEvent) => {
    if (!(event.target instanceof HTMLElement) || this.#gesture.kind !== 'idle') {
      return;
    }
    const box = this.viewport.getBoundingClientRect();
    const child = event.target.getBoundingClientRect();
    const leading = this.horizontal ? child.left - box.left : child.top - box.top;
    const trailing = this.horizontal ? child.right - box.right : child.bottom - box.bottom;
    if (leading < 0 || trailing > 0) {
      this.#scroll.scrollTo(this.#position + Math.min(0, leading) + Math.max(0, trailing), false);
    }
  };
}
