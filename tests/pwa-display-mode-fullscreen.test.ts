import { beforeEach, describe, expect, it, vi } from "vitest";

// 全屏与方向锁策略测试（2026-11-18 口径改版配套）。
// 她真机（Edge 安卓 / PKS110）报「显示不完整，因为强制竖屏导致无法全屏」：
// 旧代码两道闸把沉浸全屏挡死——① shouldRequestPwaFullscreen 对 Edge UA 一刀切排除；
// ② auto 策略下 orientation.lock 被拒就立刻 exitFullscreen（10-20 口径）。
// 本文件守新口径：Edge 默认同其它浏览器；auto 锁被拒也留在全屏里，
// 真转横由横屏看门狗退出全屏并判死（不再反复请求）。
//
// 环境：vitest 全局是 node（无 DOM），这里用 vi.stubGlobal 手工搭最小 window/document/
// screen/navigator 桩。模块在调用时才读全局，所以每个用例 resetModules 后动态 import
// 拿一份干净的模块级状态（portraitLockState / veto 是模块内 let）。

const EDGE_UA =
  "Mozilla/5.0 (Linux; Android 16; PKS110) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 EdgA/141.0.0.0";

type Listener = (event: unknown) => void;

function makeStubWorld() {
  const listeners = new Map<string, Listener[]>();
  const store = new Map<string, string>();

  const world = {
    cookie: "",
    fullscreenElement: null as unknown,
    requestFullscreen: vi.fn(() => {
      world.fullscreenElement = world.documentElement;
      return Promise.resolve();
    }),
    exitFullscreen: vi.fn(() => {
      world.fullscreenElement = null;
      return Promise.resolve();
    }),
    lock: vi.fn(() => Promise.reject(new Error("桩：壳拒绝锁方向"))),
    orientationType: "portrait-primary",
    listeners,
    fire(type: string) {
      for (const fn of listeners.get(type) ?? []) fn({ type });
    },
    documentElement: {} as unknown,
  };

  const documentStub = {
    get cookie() {
      return world.cookie;
    },
    set cookie(value: string) {
      world.cookie = value;
    },
    get fullscreenElement() {
      return world.fullscreenElement;
    },
    documentElement: world.documentElement,
    exitFullscreen: world.exitFullscreen,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  // requestFullscreen 挂在 documentElement 上（模块读 doc.requestFullscreen?.()）
  (world.documentElement as { requestFullscreen?: typeof world.requestFullscreen }).requestFullscreen =
    world.requestFullscreen;

  const windowStub = {
    matchMedia: () => ({ matches: false }),
    innerWidth: 390,
    innerHeight: 844,
    addEventListener(type: string, fn: Listener) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn));
    },
    dispatchEvent(event: { type: string }) {
      // 原样转发事件对象：策略变更 handler 要读 event.detail，不能只传 type
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    },
  };

  const screenStub = {
    get orientation() {
      return { type: world.orientationType, lock: world.lock };
    },
  };

  vi.stubGlobal("window", windowStub);
  vi.stubGlobal("document", documentStub);
  vi.stubGlobal("screen", screenStub);
  vi.stubGlobal("navigator", { userAgent: EDGE_UA });
  vi.stubGlobal(
    "CustomEvent",
    class {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    }
  );
  return world;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("pwa-display-mode 全屏与方向锁新口径", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("Edge UA 不再一刀切排除：无 cookie 偏好时也请求全屏", async () => {
    makeStubWorld();
    const mod = await import("@/lib/pwa-display-mode");
    expect(mod.shouldRequestPwaFullscreen()).toBe(true);
  });

  it("cookie 偏好仍可覆盖：standalone 不请求、fullscreen 请求", async () => {
    const world = makeStubWorld();
    world.cookie = "pwa_display_mode=standalone";
    const mod = await import("@/lib/pwa-display-mode");
    expect(mod.shouldRequestPwaFullscreen()).toBe(false);
    world.cookie = "pwa_display_mode=fullscreen";
    expect(mod.shouldRequestPwaFullscreen()).toBe(true);
  });

  it("auto + 锁被拒：留在全屏里，不立刻退出", async () => {
    const world = makeStubWorld();
    const mod = await import("@/lib/pwa-display-mode");
    mod.requestMobileImmersiveFullscreen();
    await flush();
    await flush();
    expect(world.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(world.lock).toHaveBeenCalledTimes(1);
    // 新口径核心：锁被拒也不退全屏（旧代码这里会 exitFullscreen 一次）
    expect(world.exitFullscreen).not.toHaveBeenCalled();
    expect(world.fullscreenElement).toBeTruthy();
  });

  it("auto + 锁被拒 + 真转横：看门狗退出全屏并判死，不再反复请求", async () => {
    const world = makeStubWorld();
    const mod = await import("@/lib/pwa-display-mode");
    mod.requestMobileImmersiveFullscreen();
    await flush();
    // 转横：看门狗应退出全屏
    world.orientationType = "landscape-primary";
    world.fire("orientationchange");
    await flush();
    expect(world.exitFullscreen).toHaveBeenCalledTimes(1);
    expect(world.fullscreenElement).toBeFalsy();
    // 判死：回竖屏后再点也不重新请求全屏（免得 进入→转横→退出 来回抖）
    world.orientationType = "portrait-primary";
    mod.requestMobileImmersiveFullscreen();
    await flush();
    expect(world.requestFullscreen).toHaveBeenCalledTimes(1);
  });

  it("always + 锁被拒：留在全屏里（语义不变）", async () => {
    const world = makeStubWorld();
    const mod = await import("@/lib/pwa-display-mode");
    mod.writeImmersiveFullscreenPolicy("always");
    mod.requestMobileImmersiveFullscreen();
    await flush();
    await flush();
    expect(world.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(world.exitFullscreen).not.toHaveBeenCalled();
  });

  it("never：从不请求全屏（语义不变）", async () => {
    const world = makeStubWorld();
    const mod = await import("@/lib/pwa-display-mode");
    mod.writeImmersiveFullscreenPolicy("never");
    mod.requestMobileImmersiveFullscreen();
    await flush();
    expect(world.requestFullscreen).not.toHaveBeenCalled();
  });

  it("策略改 never 当场退出我们请求来的全屏；改回 auto 清判死记录", async () => {
    const world = makeStubWorld();
    const mod = await import("@/lib/pwa-display-mode");
    mod.requestMobileImmersiveFullscreen();
    await flush();
    expect(world.fullscreenElement).toBeTruthy();
    mod.writeImmersiveFullscreenPolicy("never");
    await flush();
    expect(world.exitFullscreen).toHaveBeenCalledTimes(1);
    // 改回 auto：判死/锁状态清零，仍能重新请求全屏
    mod.writeImmersiveFullscreenPolicy("auto");
    mod.requestMobileImmersiveFullscreen();
    await flush();
    expect(world.requestFullscreen).toHaveBeenCalledTimes(2);
  });
});
