import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { kvGet, kvRemove, kvSet } from "@/lib/kv-db";
import { loadApiConfigsRaw, saveApiConfigs } from "@/lib/settings-storage";
import { setActiveModel } from "@/lib/api-model-switcher";
import type { ApiConfig } from "@/lib/settings-types";

/**
 * 快捷切换里看不见"这条 key 是不是流式"（2026-12-08 用户报）。
 *
 * 代码事实：`enableStreaming` 全仓只在设置页那条开关上出现（api-settings.tsx 的 Toggle），
 * 快捷面板与特调徽章一个字符都没露。她分不清某站到底是 SSE 还是整包返回，
 * 只能逐条进设置页看——而"不支持 SSE 的站必须关掉流式"恰好是踩过的坑（见非流式取证探针）。
 *
 * 口径：标识 + 就地可切。因此这里钉四件事：
 *   1) 判定口径与调用端一致：没这个字段 = 流式（normalizeApiConfig 也这么补）；
 *   2) 写入只动 enableStreaming 这一个字段，绝不把临时模型固化进 defaultModel
 *      （和单价快调同一条纪律，见 lib/api-pricing.ts 的注释）；
 *   3) 值没变就不写、不广播，免得界面白抖；
 *   4) 界面确实挂上了入口，快捷行也从"三个控件挤一行"改成两行布局。
 *
 * 环境说明：Node 下 `typeof window === "undefined"`，settings-storage 会短路，
 * 所以这里挂最小 window/localStorage 桩，读写走 kv-db 的进程内内存缓存。
 * 「落盘后重读 / 刷新后仍在」未覆盖，需手动确认。
 */

const CONFIGS_KEY = "ai_phone_api_configs_v1";
const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const CONFIG_ID = `test_stream_cfg_${suffix}`;
const OTHER_ID = `test_stream_other_${suffix}`;

const dispatched: Array<{ type: string; detail?: unknown }> = [];

beforeAll(() => {
  vi.stubGlobal("window", {
    localStorage: undefined,
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      dispatched.push({ type: event.type, detail: event.detail });
      return true;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  vi.stubGlobal("CustomEvent", class {
    type: string;
    detail?: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  });
});

function seed(configs: ApiConfig[]): void {
  saveApiConfigs(configs);
}

function baseConfig(extra?: Partial<ApiConfig>): ApiConfig {
  return {
    id: CONFIG_ID,
    name: "中转站·主力",
    provider: "Custom",
    apiKey: "sk-streamabcd1234",
    baseUrl: "https://stream.example.test/v1",
    defaultModel: "[AIS][次][0.03] claude-sonnet-4",
    enableImageRecognition: false,
    enableImageGeneration: false,
    pricing: { mode: "per_call", amount: 0.03 },
    ...extra,
  } as ApiConfig;
}

beforeEach(() => {
  dispatched.length = 0;
});

afterAll(() => {
  kvRemove(CONFIGS_KEY);
  kvSet(CONFIGS_KEY, "");
  vi.unstubAllGlobals();
});

async function apiStreaming() {
  const mod = await import("@/lib/api-streaming");
  return mod;
}

describe("流式判定口径", () => {
  it("没有 enableStreaming 字段按流式算，与设置页开关同口径", async () => {
    const { isStreamingEnabled, streamingQuickLabel } = await apiStreaming();
    expect(isStreamingEnabled({} as ApiConfig)).toBe(true);
    expect(isStreamingEnabled({ enableStreaming: undefined } as ApiConfig)).toBe(true);
    expect(isStreamingEnabled({ enableStreaming: true } as ApiConfig)).toBe(true);
    expect(isStreamingEnabled({ enableStreaming: false } as ApiConfig)).toBe(false);
    expect(streamingQuickLabel({} as ApiConfig)).toBe("流式");
    expect(streamingQuickLabel({ enableStreaming: false } as ApiConfig)).toBe("非流式");
  });

  it("保存过的老配置读出来也是流式（normalize 补默认值）", async () => {
    seed([baseConfig()]);
    const raw = loadApiConfigsRaw();
    const { isStreamingEnabled } = await apiStreaming();
    expect(raw[0].enableStreaming).toBe(true);
    expect(isStreamingEnabled(raw[0])).toBe(true);
  });
});

describe("流式就地切换的写入", () => {
  it("关掉流式只改 enableStreaming，单价/模型/key 一个字都不动", async () => {
    seed([baseConfig()]);
    const before = loadApiConfigsRaw()[0];
    const { setApiConfigStreaming } = await apiStreaming();

    expect(setApiConfigStreaming(CONFIG_ID, false)).toBe(true);

    const after = loadApiConfigsRaw()[0];
    expect(after.enableStreaming).toBe(false);
    expect(after.pricing).toEqual(before.pricing);
    expect(after.defaultModel).toBe(before.defaultModel);
    expect(after.apiKey).toBe(before.apiKey);
    expect(after.name).toBe(before.name);
    expect(after.baseUrl).toBe(before.baseUrl);
    // 另一条配置不受牵连
    expect(loadApiConfigsRaw()).toHaveLength(1);
  });

  it("绝不把临时切换的模型固化进 defaultModel", async () => {
    seed([baseConfig()]);
    setActiveModel(CONFIG_ID, "[供3][次][0.03] gemini-2.5-pro");
    const { toggleApiConfigStreaming } = await apiStreaming();

    toggleApiConfigStreaming(CONFIG_ID);
    toggleApiConfigStreaming(CONFIG_ID);

    const raw = loadApiConfigsRaw()[0];
    expect(raw.defaultModel).toBe("[AIS][次][0.03] claude-sonnet-4");
    // 业务读取口仍然看临时覆盖，说明两边互不污染
    expect(raw.enableStreaming).toBe(true);
  });

  it("来回切两次回到原值，值没变时不写盘也不广播", async () => {
    seed([baseConfig({ enableStreaming: false })]);
    const { setApiConfigStreaming, toggleApiConfigStreaming, API_STREAMING_UPDATED_EVENT } = await apiStreaming();

    expect(toggleApiConfigStreaming(CONFIG_ID)).toBe(true);
    expect(loadApiConfigsRaw()[0].enableStreaming).toBe(true);
    expect(dispatched.filter(e => e.type === API_STREAMING_UPDATED_EVENT)).toHaveLength(1);

    // 再设成同一个值：不写、不广播
    expect(setApiConfigStreaming(CONFIG_ID, true)).toBe(false);
    expect(dispatched.filter(e => e.type === API_STREAMING_UPDATED_EVENT)).toHaveLength(1);

    expect(toggleApiConfigStreaming(CONFIG_ID)).toBe(true);
    expect(loadApiConfigsRaw()[0].enableStreaming).toBe(false);
  });

  it("广播里带上 configId 与新值，界面据此刷新", async () => {
    seed([baseConfig(), baseConfig({ id: OTHER_ID, name: "另一条" })]);
    const { setApiConfigStreaming, API_STREAMING_UPDATED_EVENT } = await apiStreaming();

    setApiConfigStreaming(OTHER_ID, false);

    const event = dispatched.find(e => e.type === API_STREAMING_UPDATED_EVENT);
    expect(event, "没有广播流式变更事件").toBeTruthy();
    expect(event!.detail).toMatchObject({ configId: OTHER_ID, enabled: false });
    // 只动被点的那条
    expect(loadApiConfigsRaw().find(c => c.id === CONFIG_ID)!.enableStreaming).toBe(true);
  });

  it("配置 id 不存在时返回 false，不凭空写库", async () => {
    seed([baseConfig()]);
    const before = kvGet(CONFIGS_KEY);
    const { setApiConfigStreaming, toggleApiConfigStreaming } = await apiStreaming();

    expect(setApiConfigStreaming(`nope_${suffix}`, false)).toBe(false);
    expect(toggleApiConfigStreaming(`nope_${suffix}`)).toBe(false);
    expect(kvGet(CONFIGS_KEY)).toBe(before);
    expect(dispatched).toHaveLength(0);
  });
});

describe("界面接线守卫", () => {
  const src = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8");

  it("快捷面板的 API 行挂了流式控件，不再三个控件挤一行", () => {
    const float = src("components/quick-action-float.tsx");
    expect(float).toContain("ApiStreamingQuickToggle");
    expect(float).toContain("ApiPricingQuickEdit");
    expect(float).toContain("ApiModelPicker");

    const css = src("styles/api-model-picker.css");
    const row = css.slice(css.indexOf(".quick-action-api-row"));
    // 两行布局：控件单独占一行，可换行；名称列不再被挤到最窄
    expect(row).toMatch(/flex-wrap:\s*wrap|grid-template-rows/);
  });

  it("特调徽章详情里也有流式一行", () => {
    const badge = src("components/mixology/mix-model-badge.tsx");
    expect(badge).toContain("ApiStreamingQuickToggle");
    expect(badge).toContain("流式");
  });

  it("流式控件本身只走精准写入，不整包回写配置", () => {
    const toggle = src("components/api-streaming-quick-toggle.tsx");
    expect(toggle).toContain("toggleApiConfigStreaming");
    expect(toggle).toContain("API_STREAMING_UPDATED_EVENT");
    expect(toggle).not.toContain("saveApiConfigs");
    expect(toggle).not.toContain("loadApiConfigs(");
  });

  it("快捷行的模型名不再被 15 个字符截断", async () => {
    const { modelTriggerLabel } = await import("@/lib/api-model-switcher");
    expect(modelTriggerLabel).toBeTypeOf("function");
    const long = "[AIS][次][0.03] claude-sonnet-4-20250514";
    expect(modelTriggerLabel(long, "row").length).toBeLessThanOrEqual(26);
    expect(modelTriggerLabel(long, "row")).toContain("claude");
    expect(modelTriggerLabel(long, "form")).toContain("20250514");
    expect(modelTriggerLabel(long, "badge").length).toBeLessThanOrEqual(19);
  });
});
