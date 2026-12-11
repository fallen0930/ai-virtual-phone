// tests/mixology-craft-field-alias.test.ts
// 「改材料片段」的老报错是 field「初始认知」不是这件角色卡可编辑的字段——
// 委托词与制作说明全说中文框名，工具却要英文路径，中间那步翻译由模型现猜，猜错就整张字段地图重吐。
// 这套用例钉住：中文框名与字段键之间只许有一张表（craft-paste 里那张），小卷与编辑器共用。
//
// 纯函数测试，不碰存储、不碰浏览器接口，也不需要 mock。
import { describe, expect, it } from "vitest";

import { MIX_CRAFT_FIELD_LABELS, resolveMixCraftField } from "@/lib/mixology/craft-paste";
import { MIX_SLOT_ORDER, type MixMaterialKind } from "@/lib/mixology/types";

type Matched = { ok: true; key: string; label: string; index?: number };

function resolved(kind: MixMaterialKind, raw: string): Matched | null {
    const result = resolveMixCraftField(kind, raw);
    return result.ok ? (result as unknown as Matched) : null;
}

function candidatesOf(kind: MixMaterialKind, raw: string): string[] {
    const result = resolveMixCraftField(kind, raw);
    return result.ok ? [] : result.candidates.map((c) => String(c.key));
}

describe("中文框名 → 字段键（角色卡）", () => {
    it("委托词里的框名逐个都能落到字段", () => {
        expect(resolved("character", "基础信息")?.key).toBe("baseInfo");
        expect(resolved("character", "性格")?.key).toBe("personality");
        expect(resolved("character", "外貌")?.key).toBe("appearance");
        expect(resolved("character", "背景")?.key).toBe("background");
        expect(resolved("character", "世界观")?.key).toBe("worldview");
        expect(resolved("character", "初始认知")?.key).toBe("cognition");
        expect(resolved("character", "关系与身份")?.key).toBe("relations");
        expect(resolved("character", "当前剧情")?.key).toBe("plot");
        expect(resolved("character", "附加设定")?.key).toBe("extra");
        expect(resolved("character", "开场白")?.key).toBe("openings");
        expect(resolved("character", "示例对话")?.key).toBe("examples");
        expect(resolved("character", "开场画布")?.key).toBe("canvas");
    });

    it("【】包装、多余空白、带模板变量的写法都认", () => {
        expect(resolved("character", "【外貌】")?.key).toBe("appearance");
        expect(resolved("character", " 对 {{user}} 的初始认知 ")?.key).toBe("cognition");
        expect(resolved("character", "**初始认知**")?.key).toBe("cognition");
    });

    it("说半截也能落，只要只有一个可能", () => {
        expect(resolved("character", "认知")?.key).toBe("cognition");
        expect(resolved("character", "剧情")?.key).toBe("plot");
        expect(resolved("character", "画布")?.key).toBe("canvas");
    });

    it("英文字段键原样照旧能用，不因为加了别名而变", () => {
        expect(resolved("character", "cognition")?.key).toBe("cognition");
        expect(resolved("character", "baseInfo")?.key).toBe("baseInfo");
        // content 不是角色卡的字段，英文写法也一样不认
        expect(resolved("character", "content")).toBeNull();
    });

    it("一框式的大字段要叫全名，半截话一律落具体框", () => {
        expect(resolved("character", "世界与剧情")?.key).toBe("worldText");
        expect(resolved("character", "角色资料")?.key).toBe("profileText");
        expect(resolved("character", "剧情")?.key).toBe("plot");
    });

    it("带序号的口语叫法折成下标（第 1 条 = 下标 0）", () => {
        expect(resolved("character", "开场白")).toMatchObject({ key: "openings" });
        expect(resolved("character", "开场白2")).toMatchObject({ key: "openings", index: 1 });
        expect(resolved("character", "开场白 3")).toMatchObject({ key: "openings", index: 2 });
        expect(resolved("character", "示例对话3")).toMatchObject({ key: "examples", index: 2 });
    });

    it("回执上印的中文标签与界面同源", () => {
        expect(resolved("character", "初始认知")?.label).toBe(MIX_CRAFT_FIELD_LABELS.cognition);
    });
});

describe("中文框名 → 字段键（其余各类）", () => {
    it("单正文类都落到 content", () => {
        expect(resolved("preface", "序言")?.key).toBe("content");
        expect(resolved("base", "扮演总纲")?.key).toBe("content");
        expect(resolved("base", "总纲")?.key).toBe("content");
        expect(resolved("flavor", "文风")?.key).toBe("content");
        expect(resolved("glass", "正文输出要求")?.key).toBe("content");
        expect(resolved("strength", "最高优先级要求")?.key).toBe("content");
        expect(resolved("checklist", "输出格式检查")?.key).toBe("content");
        expect(resolved("persona", "用户人设")?.key).toBe("content");
        expect(resolved("persona", "你的名字")?.key).toBe("userName");
    });

    it("代码类各自的框名", () => {
        expect(resolved("ticket", "输出契约")?.key).toBe("contract");
        expect(resolved("ticket", "渲染代码")?.key).toBe("renderHtml");
        expect(resolved("ticket", "建议记住的变量")?.key).toBe("vars");
        expect(resolved("garnish", "外观CSS")?.key).toBe("css");
        expect(resolved("filter", "清洗规则")?.key).toBe("rules");
        expect(resolved("mechanism", "钩子逻辑")?.key).toBe("script");
        expect(resolved("mechanism", "界面代码")?.key).toBe("panelHtml");
        expect(resolved("mechanism", "需要的连接器")?.key).toBe("connectors");
        expect(resolved("mechanism", "运行方式")?.key).toBe("trusted");
    });

    it("别类说过的框名不会串到这件材料上", () => {
        expect(resolved("character", "序言")).toBeNull();
        expect(resolved("preface", "外貌")).toBeNull();
        expect(resolved("flavor", "渲染代码")).toBeNull();
    });

    it("委托词点名的框名即使与别的框有包含关系，也按委托词落", () => {
        expect(resolved("mechanism", "代码")?.key).toBe("script");
    });

    it("确实有两个框都说得通时不猜，只回候选", () => {
        const result = resolveMixCraftField("character", "开场");
        expect(result.ok).toBe(false);
        expect(candidatesOf("character", "开场").sort()).toEqual(["canvas", "openings"]);
    });

    it("完全对不上的说法给空候选，并且带上这一类能填的字段", () => {
        const result = resolveMixCraftField("character", "今天天气");
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.reason).toBe("unknown");
            expect(result.candidates).toEqual([]);
            expect(result.available.length).toBeGreaterThan(6);
        }
    });
});

describe("13 类全覆盖", () => {
    it("每一类都至少有一个中文框名能落到字段", () => {
        const probes: [MixMaterialKind, string][] = [
            ["character", "外貌"], ["persona", "你的名字"], ["preface", "序言"], ["base", "总纲"],
            ["flavor", "文风"], ["glass", "输出要求"], ["strength", "最高优先级要求"],
            ["ticket", "输出契约"], ["garnish", "外观CSS"], ["encore", "渲染代码"],
            ["checklist", "核对清单"], ["filter", "清洗规则"], ["mechanism", "钩子逻辑"],
        ];
        expect(probes.map(([k]) => k).slice().sort().join(",")).toBe(MIX_SLOT_ORDER.slice().sort().join(","));
        for (const [kind, label] of probes) {
            expect(resolved(kind, label), `${kind}/${label}`).toBeTruthy();
        }
    });
});
