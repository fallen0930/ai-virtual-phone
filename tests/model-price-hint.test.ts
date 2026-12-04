import { describe, expect, it } from "vitest";
import {
    extractPriceHint,
    priceHintPatch,
    shouldAutoFetchModels,
} from "@/lib/model-price-hint";
import type { ApiPricing } from "@/lib/settings-types";

// 新建 API 方案时的两处自动化（她报的现场）：
//   1. 「拉取模型列表」原来是纯手动按钮，每次新建都要点一下才出下拉；
//   2. 中转站的模型名常把价格写在名字尾巴上（形如 `xx-xx-0.01`），
//      单价框却要从头手打。
// 本文件只测纯策略（不发请求、不碰 DOM）：名字里什么算价格、什么必须当版本号放过。
//
// 阈值口径（她定的决策点 1）：只认 **小于 1** 的正小数。版本号（gpt-4.5、
// deepseek-v3.2、claude-3.7）都 ≥ 1，靠这条与「必须在尾巴上」一起挡掉。
// 代价是 1.5/2 这类每 1K 的价认不出来，由她手填 —— 这是有意不处理的已知限制。

describe("环境前置（证明红只可能来自功能未实现）", () => {
    it("vitest 是 Node 环境、@ 别名能解析已有 lib", async () => {
        // 这条不 import 被测模块：它绿，说明运行器与路径别名都是通的；
        // 下面若出现「Cannot find module @/lib/model-price-hint」就是文件还不存在。
        expect(typeof window).toBe("undefined");
        const targetLength = await import("@/lib/narrative-writer/target-length");
        expect(typeof targetLength.normalizeNarrativeTargetWords).toBe("function");
    });
});

describe("从模型名里认价格：该认的", () => {
    it("尾巴上用连字符接的小数（她最常见的形态）", () => {
        expect(extractPriceHint("claude-sonnet-4-0.01")).toBe(0.01);
        expect(extractPriceHint("grok-4-0.005")).toBe(0.005);
        expect(extractPriceHint("gpt-4o-mini-0.0003")).toBe(0.0003);
    });

    it("空格分隔的小数", () => {
        expect(extractPriceHint("gpt-4o 0.003")).toBe(0.003);
        expect(extractPriceHint("claude 0.01")).toBe(0.01);
    });

    it("冒号分隔（含全角冒号）", () => {
        expect(extractPriceHint("deepseek-v3:0.01")).toBe(0.01);
        expect(extractPriceHint("kimi-k2：0.02")).toBe(0.02);
    });

    it("括号包裹，价格不在尾巴上也认", () => {
        expect(extractPriceHint("【0.01】claude-3.5-sonnet")).toBe(0.01);
        expect(extractPriceHint("claude-sonnet(0.01)")).toBe(0.01);
        expect(extractPriceHint("gpt-4o [0.005] 备用")).toBe(0.005);
    });

    it("带倍率/货币单位的尾巴", () => {
        expect(extractPriceHint("claude-sonnet-4-0.5x")).toBe(0.5);
        expect(extractPriceHint("gpt-4o ×0.02")).toBe(0.02);
        expect(extractPriceHint("deepseek-chat 0.01元")).toBe(0.01);
        expect(extractPriceHint("deepseek-chat $0.01")).toBe(0.01);
        expect(extractPriceHint("deepseek-chat:0.01/1m")).toBe(0.01);
        expect(extractPriceHint("claude-3.7-sonnet 0.01/次")).toBe(0.01);
    });

    it("整串就是一个小数", () => {
        expect(extractPriceHint("0.01")).toBe(0.01);
    });

    it("出现多处价格时取最后一个（input/output 写法里取输出价）", () => {
        expect(extractPriceHint("claude 0.01/0.03")).toBe(0.03);
    });
});

describe("从模型名里认价格：必须当版本号放过的", () => {
    it("名字里根本没有小数", () => {
        expect(extractPriceHint("gpt-4o")).toBeNull();
        expect(extractPriceHint("claude-3-5-sonnet-20241022")).toBeNull();
        expect(extractPriceHint("deepseek-r1")).toBeNull();
        expect(extractPriceHint("mistral-nemo-12b-2407")).toBeNull();
        expect(extractPriceHint("")).toBeNull();
        expect(extractPriceHint("   ")).toBeNull();
    });

    it("小数紧贴字母：是版本号不是价格", () => {
        expect(extractPriceHint("qwen2.5-72b")).toBeNull();
        expect(extractPriceHint("llama3.1-70b-instruct")).toBeNull();
        expect(extractPriceHint("qwen3-0.6b")).toBeNull();
        expect(extractPriceHint("gemma3-4b")).toBeNull();
    });

    it("小数在名字中间、后面还有词：是版本号不是价格", () => {
        expect(extractPriceHint("glm-4.5-air")).toBeNull();
        expect(extractPriceHint("gemini-2.5-flash-lite-preview-09-2025")).toBeNull();
        expect(extractPriceHint("claude-3.7-sonnet-latest")).toBeNull();
    });

    it("大于等于 1 的小数一律不认（决策点 1 的阈值）", () => {
        expect(extractPriceHint("gpt-4.5")).toBeNull();
        expect(extractPriceHint("deepseek-v3.2")).toBeNull();
        expect(extractPriceHint("claude-sonnet-4-1.5")).toBeNull();
        expect(extractPriceHint("claude-sonnet-4-1.0")).toBeNull();
    });

    it("零不是价格", () => {
        expect(extractPriceHint("claude-free-0.0")).toBeNull();
        expect(extractPriceHint("claude-free-0")).toBeNull();
    });

    it("纯整数不当价格（避免 1024 / 70 / 128k 这类噪音）", () => {
        expect(extractPriceHint("llama-3.3-70b")).toBeNull();
        expect(extractPriceHint("gpt-4o-128k")).toBeNull();
    });
});

describe("选中模型后该往配置里写什么", () => {
    it("认得出价格时只写 amount，计价方式保持她当前选择不动", () => {
        const existing: ApiPricing = { mode: "per_1k_tokens", amount: 9 };
        const patch = priceHintPatch("claude-sonnet-4-0.01", existing);
        expect(patch).not.toBeNull();
        expect(patch?.pricing?.amount).toBe(0.01);
        expect(patch?.pricing?.mode).toBe("per_1k_tokens");
    });

    it("manual 也不被改成 per_call", () => {
        const patch = priceHintPatch("gpt-4o 0.003", { mode: "manual", amount: 0 });
        expect(patch?.pricing?.mode).toBe("manual");
        expect(patch?.pricing?.amount).toBe(0.003);
    });

    it("原本没有 pricing 时用 UI 的默认档 per_call", () => {
        const patch = priceHintPatch("grok-4-0.005", undefined);
        expect(patch?.pricing).toEqual({ mode: "per_call", amount: 0.005 });
    });

    it("认不出价格就返回 null，调用方什么都不写", () => {
        expect(priceHintPatch("qwen2.5-72b", { mode: "per_call", amount: 0.5 })).toBeNull();
        expect(priceHintPatch("gpt-4o", undefined)).toBeNull();
    });
});

describe("新建弹窗该不该自动拉模型列表", () => {
    it("没填 Key 不拉，免得静默失败", () => {
        expect(shouldAutoFetchModels({ provider: "OpenAI", apiKey: "" })).toBe(false);
        expect(shouldAutoFetchModels({ provider: "Custom", apiKey: "", baseUrl: "https://x.com/v1" })).toBe(false);
    });

    it("Custom 没填 Base URL 不拉（determineBaseUrl 给不出地址）", () => {
        expect(shouldAutoFetchModels({ provider: "Custom", apiKey: "sk-1" })).toBe(false);
    });

    it("有 Key 且地址能定下来就拉：自定义中转站 / 官方服务商 / Google 原生", () => {
        expect(shouldAutoFetchModels({ provider: "Custom", apiKey: "sk-1", baseUrl: "https://x.com/v1" })).toBe(true);
        expect(shouldAutoFetchModels({ provider: "OpenAI", apiKey: "sk-1" })).toBe(true);
        expect(shouldAutoFetchModels({ provider: "Google", apiKey: "g-1" })).toBe(true);
    });

    it("新建时同文件夹继承来的 Key 只有空格也算没填", () => {
        expect(shouldAutoFetchModels({ provider: "OpenAI", apiKey: "   " })).toBe(false);
    });
});
