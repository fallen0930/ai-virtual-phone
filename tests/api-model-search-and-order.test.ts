import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { kvRemove } from "@/lib/kv-db";
import {
  configFingerprint,
  fetchModelsForConfig,
  sortModelIds,
} from "@/lib/api-model-switcher";
import type { ApiConfig } from "@/lib/settings-types";

/**
 * 模型列表的顺序与搜索。
 *
 * 现网现象（2026-12-08 用户报）：
 *   1) 快捷切换的模型面板能搜，设置页建/改 API 时那个「默认模型」却是裸 `<select>`，
 *      几十上百条只能上下滚；
 *   2) 两边的顺序都是站方 `/models` 返回什么就什么，中转站基本按内部 id 排，
 *      在她看来就是"打乱的排序"。
 *
 * 代码事实：`fetchModelsForConfig`（api-model-switcher.ts）与设置页自己的 `fetchModels`
 * 都只做解析，没有任何排序。所以排序要落在**取数层**，两条入口共用同一份口径，
 * 免得以后又长歪。
 *
 * 这里钉三件事：
 *   1) sortModelIds 是自然排序（gpt-2 < gpt-10）、大小写不敏感、去重、不改入参数组；
 *   2) 拉取接口返回的列表已经排好序，缓存里也是排好序的；
 *   3) 设置页的默认模型入口换成可搜索面板，并且顺序跟着同一份 sortModelIds。
 *
 * 环境说明：Node 下挂最小 window/localStorage 桩，缓存走内存态。
 */

const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

beforeAll(() => {
  vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("CustomEvent", class {
    type: string;
    detail?: unknown;
    constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; }
  });
});

afterAll(() => {
  kvRemove("ai_phone_api_model_cache_v1");
  kvRemove("ai_phone_api_active_models_v1");
  vi.unstubAllGlobals();
});

describe("sortModelIds · 自然排序口径", () => {
  it("数字按大小排，不按字典序", () => {
    expect(sortModelIds(["gpt-10", "gpt-2", "gpt-1"])).toEqual(["gpt-1", "gpt-2", "gpt-10"]);
  });

  it("大小写不敏感，同族排在一起", () => {
    const out = sortModelIds(["zeta-max", "Alpha-pro", "alpha-mini", "Beta"]);
    expect(out.map(m => m.toLowerCase())).toEqual(["alpha-mini", "alpha-pro", "beta", "zeta-max"]);
  });

  it("中转站那种带中括号前缀的名字，按前缀分组再按名字排", () => {
    const out = sortModelIds([
      "[供3][次][0.03] gemini-2.5-pro",
      "[AIS][次][0.03] claude-sonnet-4",
      "[AIS][次][0.02] claude-3-7-sonnet",
    ]);
    expect(out).toEqual([
      "[AIS][次][0.02] claude-3-7-sonnet",
      "[AIS][次][0.03] claude-sonnet-4",
      "[供3][次][0.03] gemini-2.5-pro",
    ]);
  });

  it("去重，且不改调用方传进来的数组", () => {
    const input = ["b", "a", "b", "a"];
    const snapshot = [...input];
    expect(sortModelIds(input)).toEqual(["a", "b"]);
    expect(input).toEqual(snapshot);
  });

  it("空数组与非字符串项安全处理", () => {
    expect(sortModelIds([])).toEqual([]);
    expect(sortModelIds([undefined, "a", "", null, "b"] as unknown as string[])).toEqual(["a", "b"]);
  });
});

describe("拉取模型列表时就把顺序定下来", () => {
  const config: ApiConfig = {
    id: `test_models_cfg_${suffix}`,
    name: "测试站",
    provider: "Custom",
    apiKey: "sk-models123456",
    baseUrl: "https://models.example.test/v1",
    defaultModel: "",
    enableImageRecognition: false,
    enableImageGeneration: false,
  };

  const fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      data: [
        { id: "[AIS][次][0.03] claude-sonnet-4" },
        { id: "gpt-10" },
        { id: "[AIS][次][0.02] claude-3-7-sonnet" },
        { id: "gpt-2" },
      ],
    }),
  }));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("返回的列表已按自然序排好", async () => {
    const models = await fetchModelsForConfig(config, { force: true });
    expect(models).toEqual([
      "[AIS][次][0.02] claude-3-7-sonnet",
      "[AIS][次][0.03] claude-sonnet-4",
      "gpt-2",
      "gpt-10",
    ]);
  });

  it("缓存里存的也是排好序的那份", async () => {
    await fetchModelsForConfig(config, { force: true });
    const { getCachedModels } = await import("@/lib/api-model-switcher");
    const cached = getCachedModels(config.id, configFingerprint(config));
    expect(cached).toBeDefined();
    expect(cached).toEqual(sortModelIds(cached!));
  });
});

describe("界面接线守卫", () => {
  const src = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8");

  it("设置页的默认模型不再是裸 select，而是可搜索面板", () => {
    const settings = src("components/settings/api-settings.tsx");
    // 锚点用 label 的完整文案：源码里 "默认模型" 先出现在 testConnection 的提示语里，
    // 从那里 slice 会起点错位。
    const modelBlock = settings.slice(
      settings.indexOf("默认模型 (Default Model)"),
      settings.indexOf("计价方式"),
    );
    expect(modelBlock, "默认模型那段没找到").not.toBe("");
    expect(modelBlock).toContain("ApiModelPicker");
    expect(modelBlock).not.toContain("<select");
    // 手输框保留：站方没列出来的模型也得能填
    expect(modelBlock).toContain("defaultModel");
  });

  it("设置页拉模型也走同一份排序口径", () => {
    const settings = src("components/settings/api-settings.tsx");
    expect(settings).toContain("sortModelIds");
  });

  it("快捷面板的模型列表同样排过序", () => {
    const picker = src("components/api-model-picker.tsx");
    expect(picker).toContain("sortModelIds");
  });

  it("可搜索面板在设置页里是受控写法，选中的就是 defaultModel", () => {
    const settings = src("components/settings/api-settings.tsx");
    const modelBlock = settings.slice(
      settings.indexOf("默认模型 (Default Model)"),
      settings.indexOf("计价方式"),
    );
    expect(modelBlock).toContain("ApiModelPicker");
    expect(modelBlock).toMatch(/value=\{config\.defaultModel\}/);
    // 受控写法：选中的模型写回 defaultModel，而不是只落临时覆盖
    expect(modelBlock).toContain("onPick={");
    expect(modelBlock).toMatch(/updateConfig\(config\.id, \{ defaultModel/);
    // 换成可搜索面板不能把「按模型名认单价」这条洗掉
    expect(modelBlock).toContain("priceHintPatch");
  });
});
