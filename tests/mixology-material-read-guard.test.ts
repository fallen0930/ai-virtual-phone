import { beforeEach, describe, expect, it, vi } from "vitest";

// 她报的真机事故（mascot-diag-20261211-1634.json）：一轮任务 8 个回合、28 次工具调用，
// 全是「读取材料」，一次写都没有，最后她按了停止。日志里第 4~7 回合连着 18 次
// mode:"window"+anchor+radius——锚点没命中时旧实现照样返回 success，只把「原文开头」塞回去，
// 模型分不清"找错了"和"读到了"，就一路换锚点接着找；每次回执还重附整张字段地图
// （实测约 900 字 × 28 ≈ 25K 字符），上下文一路涨到 0.773 什么也没改。
// 这里钉四条：① 锚点未命中算失败并给候选框名；② 同一件材料局部读取封顶；
// ③ 字段地图每件材料每轮只给一次；④ fields 也吃中文框名。最后一条守卫是提示词里的硬约束。

import { mixToolCreateMaterial, mixToolReadMaterial } from "@/lib/mixology/mascot-tools";
import { buildMixMaterialBoardPrompt, listPinnedMaterialIds, resetMixMaterialBoard } from "@/lib/mixology/material-board";
import { resetMascotTaskLedger } from "@/lib/mascot-task-ledger";
import { MIXOLOGY_PROMPT } from "@/lib/mascot-prompts";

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

const CARD = [
    "【角色名】林野",
    "【一句话介绍】认得你每周三来，却三年没问过你名字。",
    "【标签】现代都市、暗恋、便利店",
    "【基础信息】27 岁 / 183cm / 便利店夜班店员",
    "【性格】嘴上嫌弃手上诚实，叫错他的餐他通常自己吃掉。",
    "【外貌】高瘦，制服袖子总卷到手肘",
    "【背景】三年前从老家搬来，夜班为了付学费",
    "【世界观】普通现代都市，没有超自然设定",
    "【初始认知】只知道你是常客，不知道名字",
    "【关系与身份】熟客（微妙的默契）",
    "【当前剧情】雨夜，打烊前十分钟",
    "【附加设定】店长老周只在白班出现",
    "【开场白】他把竹签码齐：「今天也加班到这个点？」\n---\n他撑着伞站在店门口，像是等了很久。",
    "【示例对话】\nuser：你还记得我吗？\nchar：「周三，关东煮不加辣。」",
].join("\n");

const OTHER_CARD = [
    "【角色名】沈砚",
    "【基础信息】32 岁 / 旧书铺老板",
    "【外貌】清瘦，总戴一副金丝眼镜",
    "【性格】话少，记账一笔不错。",
    "【开场白】他把书推过来：「这本，你拿去看。」",
].join("\n");

function materialId(result: { data?: unknown; success?: boolean; error?: string }): string {
    const id = String(String(result.data ?? "").match(/id: (\S+?)）/)?.[1] ?? "");
    if (!id) throw new Error(`创建材料没回 id：${String(result.error ?? result.data ?? "")}`);
    return id;
}

function createCard(paste: string = CARD): string {
    const created = mixToolCreateMaterial({ kind: "character", paste });
    expect(created.success, String(created.error ?? "")).toBe(true);
    return materialId(created);
}

const MAP_HEADER = "字段路径（改材料片段";
/** 锚点确实在这件材料正文里 */
const REAL_ANCHOR = "便利店夜班店员";
/** 整篇正文都搜不到这段 */
const FAKE_ANCHOR = "这句话这张卡里根本没有的内容";

beforeEach(() => {
    db.materials = [];
    db.recipes = [];
    resetMascotTaskLedger();
    resetMixMaterialBoard();
});

describe("① 锚点未命中算失败", () => {
    it("anchor 在正文里找不到 → success:false，明说没这段", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, mode: "window", anchor: FAKE_ANCHOR });
        expect(read.success).toBe(false);
        expect(String(read.error)).toContain("找不到");
        expect(String(read.error)).toContain("别再换锚点");
    });

    it("未命中的回执直接把中文框名当出路，并列出候选框", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, mode: "window", anchor: FAKE_ANCHOR });
        const error = String(read.error);
        expect(error).toContain("中文框名");
        expect(error).toContain("外貌");
        expect(error).toContain("初始认知");
    });

    it("未命中不再假装成功：不回正文开头、不重附整张字段地图", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, mode: "window", anchor: FAKE_ANCHOR });
        expect(String(read.data ?? "")).toBe("");
        expect(String(read.error)).not.toContain("原文开头");
        expect(String(read.error)).not.toContain(MAP_HEADER);
    });

    it("锚点命中时照常回局部窗口（别把有用的路堵死）", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, mode: "window", anchor: REAL_ANCHOR });
        expect(read.success, String(read.error ?? "")).toBe(true);
        expect(String(read.data)).toContain("附近原文");
        expect(String(read.data)).toContain(REAL_ANCHOR);
    });
});

describe("② 同一件材料局部读取封顶", () => {
    it("第 1、2 次局部读取回正文", () => {
        const id = createCard();
        const first = mixToolReadMaterial({ id, fields: ["appearance"] });
        expect(first.success, String(first.error ?? "")).toBe(true);
        expect(String(first.data)).toContain("【appearance】\n高瘦");
        const second = mixToolReadMaterial({ id, mode: "window", anchor: REAL_ANCHOR });
        expect(String(second.data)).toContain(REAL_ANCHOR);
    });

    it("第 3 次不再回正文：把整篇挂进常驻板并让她停读", () => {
        const id = createCard();
        mixToolReadMaterial({ id, fields: ["appearance"] });
        mixToolReadMaterial({ id, mode: "window", anchor: REAL_ANCHOR });
        const third = mixToolReadMaterial({ id, fields: ["appearance"] });
        expect(third.success, String(third.error ?? "")).toBe(true);
        expect(String(third.data)).not.toContain("高瘦");
        expect(String(third.data)).toContain("已在常驻板");
        expect(listPinnedMaterialIds()).toContain(id);
        expect(buildMixMaterialBoardPrompt()).toContain("高瘦");
    });

    it("封顶按材料分别计，不是整轮总闸", () => {
        const a = createCard();
        const b = materialId(mixToolCreateMaterial({ kind: "character", paste: OTHER_CARD }));
        mixToolReadMaterial({ id: a, fields: ["appearance"] });
        mixToolReadMaterial({ id: a, fields: ["appearance"] });
        mixToolReadMaterial({ id: a, fields: ["appearance"] });
        const other = mixToolReadMaterial({ id: b, fields: ["appearance"] });
        expect(String(other.data)).toContain("【appearance】\n清瘦，总戴一副金丝眼镜");
    });

    it("新一轮任务（常驻板重置）计数跟着清", () => {
        const id = createCard();
        mixToolReadMaterial({ id, fields: ["appearance"] });
        mixToolReadMaterial({ id, fields: ["appearance"] });
        mixToolReadMaterial({ id, fields: ["appearance"] });
        resetMixMaterialBoard();
        const again = mixToolReadMaterial({ id, fields: ["appearance"] });
        expect(String(again.data)).toContain("【appearance】\n高瘦");
    });
});

describe("③ 字段地图每件材料每轮只给一次", () => {
    it("第一次 outline 给地图", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, mode: "outline" });
        expect(read.success, String(read.error ?? "")).toBe(true);
        expect(String(read.data)).toContain(MAP_HEADER);
        expect(String(read.data)).toContain("baseInfo");
    });

    it("第二次只给一行指针，不倒整张地图", () => {
        const id = createCard();
        mixToolReadMaterial({ id, mode: "outline" });
        const again = mixToolReadMaterial({ id, mode: "outline" });
        expect(again.success, String(again.error ?? "")).toBe(true);
        expect(String(again.data)).not.toContain(MAP_HEADER);
        expect(String(again.data)).not.toContain("· baseInfo");
        expect(String(again.data)).toContain("地图前面给过");
        expect(String(again.data).length).toBeLessThan(300);
    });

    it("跨模式也算同一件材料：fields 读过之后 outline 不再刷地图", () => {
        const id = createCard();
        mixToolReadMaterial({ id, fields: ["appearance"] });
        const outline = mixToolReadMaterial({ id, mode: "outline" });
        expect(String(outline.data)).not.toContain(MAP_HEADER);
    });

    it("任务重置后地图可以重新给（新任务的新材料）", () => {
        const id = createCard();
        mixToolReadMaterial({ id, mode: "outline" });
        mixToolReadMaterial({ id, mode: "outline" });
        resetMixMaterialBoard();
        expect(String(mixToolReadMaterial({ id, mode: "outline" }).data)).toContain(MAP_HEADER);
    });
});

describe("④ fields 也吃中文框名", () => {
    // 断言盯的是「整框正文那一节」（【路径】+ 换行 + 原文）。字段地图里每行只是
    // 「· appearance（外貌｜12 字）｜开头：高瘦…」的 36 字锚点，撞不出这个形状。
    it("中文框名取到整框原文", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, fields: ["外貌"] });
        expect(read.success, String(read.error ?? "")).toBe(true);
        expect(String(read.data)).toContain("【appearance】\n高瘦，制服袖子总卷到手肘");
    });

    it("带占位符的框名（对{{user}}的初始认知）认得", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, fields: ["初始认知"] });
        expect(String(read.data)).toContain("【cognition】\n只知道你是常客");
    });

    it("对不上的名字仍说不存在，并把能填的框列出来", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, fields: ["不存在的框"] });
        expect(String(read.data)).toContain("不是这件材料可编辑的字段");
        expect(String(read.data)).toContain("候选");
        expect(String(read.data)).toContain("附加设定");
    });

    it("旧英文路径行为不变（content 之类照样能用）", () => {
        const id = createCard();
        const read = mixToolReadMaterial({ id, fields: ["appearance"] });
        expect(String(read.data)).toContain("【appearance】\n高瘦");
    });
});

describe("⑤ 指南里给「大改」指路（防回归）", () => {
    it("工作流明确整段重写走 fromUser，别逐处找锚点", () => {
        expect(MIXOLOGY_PROMPT).toContain("fromUser");
        expect(MIXOLOGY_PROMPT).toMatch(/整段|大改/);
        expect(MIXOLOGY_PROMPT).toMatch(/别逐处找锚点|不要逐处找锚点/);
    });

    it("写明局部读取的封顶口径，模型知道读第三次会被停", () => {
        expect(MIXOLOGY_PROMPT).toContain("最多局部读取 2 次");
    });
});
