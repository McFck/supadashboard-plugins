(() => {
  if (globalThis.webcompanionPointer) {
    return;
  }
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText =
    'all:initial!important;position:fixed!important;inset:0!important;contain:strict!important;pointer-events:none!important;z-index:2147483647!important';
  const cursor = document.createElement('div');
  cursor.style.cssText =
    'position:absolute;width:14px;height:14px;translate:-50% -50%;will-change:transform;border:2px solid white;border-radius:50%;box-shadow:0 0 0 2px #111,0 0 0 4px #2563eb;pointer-events:none';
  host.attachShadow({ mode: 'closed' }).append(cursor);
  let last;
  let pressed;
  let hovered;
  let hoverPath = [];
  let hide;
  const clamp = (value, size) => Math.round(Math.max(0, Math.min(value, size - 1, 32767)));

  const FOCUSABLE =
    'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"])';
  const NATIVE_CLICK =
    'a[href],label,summary,input[type="checkbox"],input[type="radio"],button[type="submit"],input[type="submit"]';

  function targetAt(x, y) {
    let doc = document;
    let win = window;
    let localX = x;
    let localY = y;
    let target = doc.elementFromPoint(localX, localY);
    for (let depth = 0; depth < 16 && target; depth++) {
      if (target.shadowRoot) {
        const child = target.shadowRoot.elementFromPoint(localX, localY);
        if (child && child !== target) {
          target = child;
          continue;
        }
      }
      if (target.tagName === 'IFRAME') {
        try {
          const frameDoc = target.contentDocument;
          const frameWin = target.contentWindow;
          if (frameDoc && frameWin) {
            const rect = target.getBoundingClientRect();
            const nextX = localX - rect.left;
            const nextY = localY - rect.top;
            const inner = frameDoc.elementFromPoint(nextX, nextY);
            if (inner) {
              doc = frameDoc;
              win = frameWin;
              localX = nextX;
              localY = nextY;
              target = inner;
              continue;
            }
          }
        } catch {
          // Cross-origin iframes cannot be pierced from a top-frame content script.
        }
      }
      break;
    }
    return target ? { target, win, x: localX, y: localY } : null;
  }

  function event(target, type, buttons, relatedTarget = null, point = null) {
    const win = point?.win ?? target.ownerDocument?.defaultView ?? window;
    const clientX = point ? point.x : last.x;
    const clientY = point ? point.y : last.y;
    const moving = /(?:move|over|out|enter|leave)$/.test(type);
    const boundary = /(?:enter|leave)$/.test(type);
    const options = {
      bubbles: !boundary,
      composed: !boundary,
      cancelable: !boundary,
      view: win,
      clientX,
      clientY,
      screenX: Math.round((win.screenX ?? 0) + clientX),
      screenY: Math.round((win.screenY ?? 0) + clientY),
      button: 0,
      buttons,
      relatedTarget,
      detail: /^(?:mousedown|mouseup|click)$/.test(type) ? 1 : 0,
    };
    const PointerCtor = win.PointerEvent ?? PointerEvent;
    const MouseCtor = win.MouseEvent ?? MouseEvent;
    const synthetic = type.startsWith('pointer')
      ? new PointerCtor(type, {
          ...options,
          button: moving ? -1 : 0,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        })
      : new MouseCtor(type, options);
    return target.dispatchEvent(synthetic);
  }

  function path(target) {
    const nodes = [];
    for (let node = target; node;) {
      nodes.push(node);
      node = node.parentElement ?? node.getRootNode().host ?? null;
    }
    return nodes;
  }

  function commonAncestor(downPath, upPath) {
    for (const node of upPath) {
      if (node.isConnected && downPath.includes(node)) {
        return node;
      }
    }
    return downPath.find((node) => node.isConnected) ?? null;
  }

  function focusTarget(target) {
    const doc = target.ownerDocument ?? document;
    const win = doc.defaultView ?? window;
    const match = path(target).find(
      (node) => node instanceof win.HTMLElement && node.matches(FOCUSABLE),
    );
    if (match) {
      match.focus({ preventScroll: true });
    } else if (doc.activeElement instanceof win.HTMLElement && doc.activeElement !== doc.body) {
      doc.activeElement.blur();
    }
  }

  function nativeActivatable(target) {
    const win = target.ownerDocument?.defaultView ?? window;
    return path(target).find(
      (node) => node instanceof win.HTMLElement && node.matches(NATIVE_CLICK),
    );
  }

  function hover(target) {
    if (target === hovered) {
      globalThis.webcompanionHover.settle(hoverPath);
      return;
    }
    const buttons = pressed ? 1 : 0;
    const previous = hoverPath;
    hoverPath = path(target);
    globalThis.webcompanionHover.settle(hoverPath);
    if (hovered?.isConnected) {
      event(hovered, 'pointerout', buttons, target);
      event(hovered, 'mouseout', buttons, target);
    }
    for (const node of previous) {
      if (node.isConnected && !hoverPath.includes(node)) {
        event(node, 'pointerleave', buttons, target);
        event(node, 'mouseleave', buttons, target);
      }
    }
    if (target) {
      event(target, 'pointerover', buttons, hovered);
      event(target, 'mouseover', buttons, hovered);
    }
    for (let index = hoverPath.length - 1; index >= 0; index--) {
      const node = hoverPath[index];
      if (!previous.includes(node)) {
        event(node, 'pointerenter', buttons, hovered);
        event(node, 'mouseenter', buttons, hovered);
      }
    }
    hovered = target;
  }

  function position(dx, dy) {
    if (innerWidth < 1 || innerHeight < 1) {
      return;
    }
    const x = clamp((last?.x ?? innerWidth / 2) + dx, innerWidth);
    const y = clamp((last?.y ?? innerHeight / 2) + dy, innerHeight);
    return { x, y };
  }

  function show(point) {
    const { x, y } = point;
    if (!host.isConnected || last?.x !== x || last?.y !== y) {
      cursor.style.transform = `translate(${x}px, ${y}px)`;
    }
    last = point;
    if (!host.isConnected) {
      document.documentElement.append(host);
    }
    clearTimeout(hide);
    hide = setTimeout(cancel, 3000);
  }

  function moveCursor({ dx, dy }) {
    const point = position(dx, dy);
    if (!point) {
      return false;
    }
    show(point);
    return true;
  }

  function moveTarget() {
    const hit = targetAt(last.x, last.y);
    hover(hit?.target ?? null);
    if (hit) {
      const receiver = pressed?.isConnected ? pressed : hit.target;
      event(receiver, 'pointermove', pressed ? 1 : 0, null, hit);
      event(receiver, 'mousemove', pressed ? 1 : 0, null, hit);
    }
  }

  function down(hit) {
    const target = hit.target;
    pressed = target;
    const pointerAllowed = event(target, 'pointerdown', 1, null, hit);
    const mouseAllowed = pointerAllowed ? event(target, 'mousedown', 1, null, hit) : false;
    if (pointerAllowed && mouseAllowed && target.isConnected) {
      focusTarget(target);
    }
  }

  function up(cancelled = false, hit = null) {
    const target = pressed;
    pressed = undefined;
    if (target?.isConnected) {
      event(target, cancelled ? 'pointercancel' : 'pointerup', 0, null, hit);
      event(target, 'mouseup', 0, null, hit);
    }
  }

  function cancel() {
    clearTimeout(hide);
    up(true);
    hover(null);
    host.remove();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancel();
    }
  });
  window.addEventListener('pagehide', cancel);
  document.addEventListener(
    'scroll',
    () => {
      if (last && host.isConnected) {
        hover(targetAt(last.x, last.y)?.target ?? null);
      }
    },
    true,
  );

  function input(action) {
    if (action.kind === 'cancel') {
      cancel();
      return true;
    }
    if (document.hidden || !['begin', 'down', 'up', 'click'].includes(action.kind)) {
      return false;
    }
    const point = position(0, 0);
    if (!point) {
      return false;
    }
    const hit = targetAt(point.x, point.y);
    show(point);
    hover(hit?.target ?? null);
    if (!hit) {
      return false;
    }
    switch (action.kind) {
      case 'begin':
        globalThis.webcompanionHover.prepare();
        event(hit.target, 'mousemove', 0, null, hit);
        return true;
      case 'down':
        down(hit);
        return true;
      case 'up':
        up(false, hit);
        return true;
      case 'click': {
        const downPath = path(hit.target);
        down(hit);
        up(false, hit);
        const after = targetAt(last.x, last.y);
        const clickTarget = commonAncestor(downPath, after ? path(after.target) : []);
        if (clickTarget?.isConnected) {
          const activatable = nativeActivatable(clickTarget);
          if (activatable) {
            activatable.click();
          } else {
            event(clickTarget, 'click', 0, null, after ?? hit);
          }
        }
        return true;
      }
    }
  }

  globalThis.webcompanionPointer = {
    input,
    moveCursor,
    moveTarget,
    anchor: () => last && [last.x, last.y],
  };
})();
