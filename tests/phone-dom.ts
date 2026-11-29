import { afterAll, afterEach, beforeAll, beforeEach, jest, mock, spyOn } from "bun:test";
import { Window } from "happy-dom";
import { render } from "preact";
import { act } from "preact/test-utils";

export function usePhoneDom() {
  const window = new Window();
  const vibrate = mock((_pattern: number | number[]) => true);
  const globals = {
    window,
    document: window.document,
    Event: window.Event,
    HTMLElement: window.HTMLElement,
    Image: window.Image,
    KeyboardEvent: window.KeyboardEvent,
    confirm: () => false,
    navigator: window.navigator,
    ResizeObserver: window.ResizeObserver,
    matchMedia: window.matchMedia.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let root: HTMLDivElement;
  let extraMs: number;

  beforeAll(() => {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
    Object.defineProperty(window.navigator, "vibrate", { value: vibrate });
  });
  beforeEach(() => {
    jest.useFakeTimers();
    const start = Date.now();
    extraMs = 0;
    spyOn(performance, "now").mockImplementation(() => Date.now() - start + extraMs);
    vibrate.mockClear();
    root = document.createElement("div");
    document.body.appendChild(root);
  });
  afterEach(() => {
    act(() => render(null, root));
    root.remove();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  afterAll(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  });

  return {
    window,
    vibrate,
    get root() {
      return root;
    },
    advance(ms: number) {
      act(() => {
        jest.advanceTimersByTime(ms);
      });
    },
    elapseWithoutTimers(ms: number) {
      extraMs += ms;
    },
  };
}
