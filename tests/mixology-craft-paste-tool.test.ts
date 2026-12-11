import { beforeEach, describe, expect, it, vi } from "vitest";

// 用户把外部 AI 的角色卡成品贴给小卷时，以前要它把近万字逐字段重打一遍（十几轮工具调用，
// 一撞输出上限就整笔丢）。现在整段塞进 paste，一次落完——解析口径与编辑器共用 craft-paste。
// 存储按同项目已有用例的做法：只换落盘的读写（内存数组），创建/更新/校验走真实实现。

import { mixToolBuildRecipe, mixToolCreateMaterial, mixToolUpdateMaterial } from "@/lib/mixology/mascot-tools";
import { resetMascotTaskLedger } from "@/lib/mascot-task-ledger";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    materials: [] as Row[],
    recipes: [] as Row[],
}));

vi.mock("@/lib/mixology/storage", () => ({
    MIX_CABINET_UPDATED_EVENT: "mix-cabinet-updated",
    getMixMaterial: (id: string) => db.materials.find((m) => m.id === id) ?? null,
    isMixBuiltinId: (id: string) => String(id || "").startsWith("mixbuiltin"),
    listMixBuiltins: (kind?: string) => db.materials.filter((m) => String(m.id).startsWith("mixbuiltin") && (!kind || m.kind === kind)),
    loadMixCabinet: () => db.materials.filter((m) => !String(m.id).startsWith("mixbuiltin")),
    loadMixRecipes: () => db.recipes,
    saveMixMaterial: (material: Row) => {
        const index = db.materials.findIndex((m) => m.id === material.id);
        if (index >= 0) db.materials[index] = material;
        else db.materials.push(material);
    },
    saveMixRecipe: (recipe: Row) => {
        const index = db.recipes.findIndex((r) => r.id === recipe.id);
        if (index >= 0) db.recipes[index] = recipe;
        else db.recipes.push(recipe);
    },
    findMixConnector: () => null,
    loadMixConnectors: () => [],
    saveMixConnector: () => undefined,
    deleteMixConnector: () => undefined,
}));

const CARD_PASTE = [
    "【角色名】林野",
    "【一句话介绍】认得你每周三来，却三年没问过你名字。",
    "【标签】现代都市、暗恋、便利店",
    "【基础信息】27 岁 / 183cm / 便利店夜班店员",
    "【性格】嘴上嫌弃手上诚实，叫错他的餐他通常自己吃掉。",
    "【外貌】高瘦，制服袖子总卷到手肘",
    "【背景】三年前从老家搬来，夜班为了付学费",
    "【世界观】普通现代都市，没有超自然设定",
    "【初始认知】只知道你是常客，不知道名字",
    "【关系与身份】熟客（微妙的默契）/ 新同事（他带你）",
    "【当前剧情】雨夜，打烊前十分钟",
    "【附加设定】店长老周只在白班出现",
    "【开场白】他把竹签码齐：「今天也加班到这个点？」\n---\n他撑着伞站在店门口，像是等了很久。",
    "【示例对话】\nuser：你还记得我吗？\nchar：「周三，关东煮不加辣。」",
    "【开场画布】\n```html\n<div style=\"max-width:440px\">晏迟</div>\n```",
].join("\n");

function materialOf(id: string): Row {
    return db.materials.find((m) => m.id === id) ?? {};
}

function idFrom(result: { data?: unknown }): string {
    return String(String(result.data ?? "").match(/id: (\S+?)）/)?.[1] ?? "");
}

describe("小卷整段贴成品", () => {
    beforeEach(() => {
        db.materials = [];
        db.recipes = [];
        resetMascotTaskLedger();
    });

    it("创建材料带 paste：一次调用落全九框 + 开场白拆条 + 示例对话拆轮 + 画布剥围栏", () => {
        const result = mixToolCreateMaterial({ kind: "character", paste: CARD_PASTE });
        expect(result.success, String(result.error ?? "")).toBe(true);
        const card = materialOf(idFrom(result));
        expect(card.name).toBe("林野");
        expect(card.charName).toBe("林野");
        expect(card.tags).toEqual(["现代都市", "暗恋", "便利店"]);
        expect(card.personality).toContain("叫错他的餐");
        expect(card.cognition).toContain("不知道名字");
        expect((card.openings as string[]).length).toBe(2);
        expect(card.examples).toEqual([{ role: "user", text: "你还记得我吗？" }, { role: "char", text: "「周三，关东煮不加辣。」" }]);
        expect(String(card.canvas)).toBe('<div style="max-width:440px">晏迟</div>');
        // 回执说清认出了哪几项，模型不必回读
        expect(String(result.data)).toContain("整段成品·粘贴认出了");
    });

    it("显式字段参数覆盖 paste，paste 只补没传的那些", () => {
        const result = mixToolCreateMaterial({ kind: "character", name: "我自己起的名字", personality: "以我写的为准", paste: CARD_PASTE });
        expect(result.success, String(result.error ?? "")).toBe(true);
        const card = materialOf(idFrom(result));
        expect(card.name).toBe("我自己起的名字");
        expect(card.personality).toBe("以我写的为准");
        // 没显式传的底细仍从 paste 来
        expect(card.appearance).toContain("卷到手肘");
    });

    it("更新材料带 paste：改到的框换掉，没贴到的框原样留着", () => {
        const created = mixToolCreateMaterial({ kind: "character", name: "旧名", personality: "旧性格", openings: ["旧开场白"] });
        const id = idFrom(created);
        const result = mixToolUpdateMaterial({
            id,
            paste: ["【角色名】林野", "【性格】嘴上嫌弃手上诚实。", "【开场白】新的一条。\n---\n另一条。"].join("\n"),
        });
        expect(result.success, String(result.error ?? "")).toBe(true);
        const card = materialOf(id);
        expect(card.name).toBe("林野");
        expect(card.personality).toContain("嘴上嫌弃");
        expect((card.openings as string[]).length).toBe(2);
        // paste 没提的字段不该被抹掉
        expect(card.canvas).toBeUndefined();
        expect(card.appearance).toBeUndefined();
        expect(String(result.data)).toContain("整段成品·粘贴认出了");
    });

    it("贴进来的是别的种类的 JSON 时不硬套，报错说清原因", () => {
        const created = mixToolCreateMaterial({ kind: "character", name: "林野", openings: ["开场"], personality: "性格" });
        const id = idFrom(created);
        const result = mixToolUpdateMaterial({ id, paste: '{"kind":"base","name":"总纲","content":"你将完全成为{{char}}。"}' });
        expect(result.success).toBe(false);
        expect(String(result.error)).toContain("没认出");
        expect(String(result.error)).toContain("基底");
        // 一个字段都没改
        expect(materialOf(id).name).toBe("林野");
        expect(materialOf(id).personality).toBe("性格");
    });

    it("新建副本的每件材料也吃 paste（同一条创建路径）", () => {
        const result = mixToolBuildRecipe({
            name: "测试杯",
            materials: [
                { kind: "character", paste: CARD_PASTE },
                { kind: "base", paste: "【材料名】克制版\n【一句话介绍】不替玩家说话\n【标签】通用\n【扮演总纲】- 绝不代替{{user}}说话。" },
            ],
        });
        expect(result.success, String(result.error ?? "")).toBe(true);
        const character = db.materials.find((m) => m.kind === "character");
        const base = db.materials.find((m) => m.kind === "base");
        expect(character?.name).toBe("林野");
        expect(String(base?.content)).toContain("绝不代替");
    });
});
