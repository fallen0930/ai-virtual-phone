import { beforeEach, describe, expect, it, vi } from "vitest";

// 她报的痛点：小卷改一次材料要在十几行字段地图里找路径，找不到就反复报错重来。
// 这里钉三件事：① 中文框名能直接当 field；② 整段改由宿主从用户那条消息取原文，
// 模型一个字都不重打（fromUser）；③ 改完的回执不再倒整张地图。
// 存储按同项目已有用例：只换落盘读写为内存数组，创建/定点编辑/校验/落库走真实实现。

import { mixToolCreateMaterial, mixToolPatchMaterial, mixToolUpdateMaterial } from "@/lib/mixology/mascot-tools";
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

const CARD = [
    "【角色名】林野",
    "【一句话介绍】认得你每周三来，却三年没问过你名字。",
    "【标签】现代都市、暗恋、便利店",
    "【基础信息】27 岁 / 183cm / 便利店夜班店员",
    "【性格】嘴上嫌弃手上诚实。",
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

/** 改过一轮的成品：九框文案全换，用来验 fromUser 整段覆盖 */
const REVISED_CARD = [
    "【角色名】林野",
    "【基础信息】28 岁 / 183cm / 便利店夜班店员",
    "【性格】嘴上嫌弃手上诚实，替你把最暖的那份留着。",
    "【外貌】高瘦，袖口卷到手肘，指节有旧疤",
    "【背景】今年辞了夜班，改守白班",
    "【世界观】普通现代都市，多了一条雨夜传闻",
    "【初始认知】已经知道你的名字，装作不知道",
    "【关系与身份】熟客，也是他写进日记的人",
    "【当前剧情】打烊后一起走的那段路",
    "【附加设定】老周开始催他招人",
    "【开场白】他把灯关到只剩一盏：「今天……也一起走？」\n---\n他把伞倾向你这边，自己湿了半边肩。",
    "【示例对话】\nuser：你记得我名字？\nchar：「周三，关东煮不加辣——云舒。」",
].join("\n");

function materialOf(id: string): Row {
    return db.materials.find((m) => m.id === id) ?? {};
}

function dataOf(result: { data?: unknown }): string {
    return String(result.data ?? "");
}

function errorOf(result: { error?: unknown }): string {
    return String(result.error ?? "");
}

function idFrom(result: { data?: unknown }): string {
    return String(String(result.data ?? "").match(/id: (\S+?)）/)?.[1] ?? "");
}

function createCard(): string {
    const result = mixToolCreateMaterial({ kind: "character", paste: CARD });
    expect(result.success, errorOf(result)).toBe(true);
    return idFrom(result);
}

/** 宿主侧上下文：小卷看不到，只有 ctx 传进去才取得到 */
function turnWith(text: string) {
    return { history: [{ role: "user", text }, { role: "assistant", text: "好的，我来改。" }] };
}

describe("中文框名直接当 field", () => {
    beforeEach(() => {
        db.materials = [];
        db.recipes = [];
        resetMascotTaskLedger();
    });

    it("「初始认知」能找到 cognition，改完落盘", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({
            id,
            field: "初始认知",
            find: "不知道名字",
            replace: "连名字都还没问过",
        });
        expect(result.success, errorOf(result)).toBe(true);
        expect(String(materialOf(id).cognition)).toContain("连名字都还没问过");
    });

    it("「开场白2」折成 openings.1，另一条不动", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({
            id,
            edits: [{ field: "开场白2", find: "等了很久", replace: "等了半小时" }],
        });
        expect(result.success, errorOf(result)).toBe(true);
        const openings = materialOf(id).openings as string[];
        expect(openings[1]).toContain("等了半小时");
        expect(openings[0]).toContain("竹签码齐");
    });

    it("带【】和空白的写法、以及半截话都认", () => {
        const id = createCard();
        expect(mixToolPatchMaterial({ id, field: "【外貌】", find: "手肘", replace: "小臂" }).success).toBe(true);
        expect(mixToolPatchMaterial({ id, field: " 角   色 资 料 ", content: "一框式正文" }).success).toBe(true);
        expect(mixToolPatchMaterial({ id, field: "附加设定", find: "老周", replace: "周店长" }).success).toBe(true);
        expect(String(materialOf(id).appearance)).toContain("小臂");
    });

    it("说法盖住两个框时不猜，只回候选，且一个字段都没改", () => {
        const id = createCard();
        const before = JSON.stringify(materialOf(id));
        const result = mixToolPatchMaterial({ id, field: "开场", find: "竹签", replace: "冰棍" });
        expect(result.success).toBe(false);
        expect(errorOf(result)).toContain("不止一个框");
        expect(errorOf(result)).toContain("开场白");
        expect(errorOf(result)).toContain("开场画布");
        expect(JSON.stringify(materialOf(id))).toBe(before);
    });

    it("完全对不上的说法给候选清单，而不是整张带锚点的地图", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({ id, field: "天气", find: "雨夜", replace: "晴夜" });
        expect(result.success).toBe(false);
        expect(errorOf(result)).toContain("不是这件角色卡的框");
        expect(errorOf(result)).toContain("cognition");
        expect(errorOf(result)).not.toContain("开头：");
    });

    it("序号超出实际条数时说清有几条", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({ id, field: "开场白9", find: "竹签", replace: "冰棍" });
        expect(result.success).toBe(false);
        expect(errorOf(result)).toContain("只有 2 条");
    });

    it("不点第几条时拒绝猜，并列出可选下标", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({ id, field: "开场白", find: "竹签", replace: "冰棍" });
        expect(result.success).toBe(false);
        expect(errorOf(result)).toContain("有 2 条");
        expect(errorOf(result)).toContain("openings.0");
        expect(errorOf(result)).toContain("openings.1");
    });

    it("英文路径的老写法一个不变", () => {
        const id = createCard();
        expect(mixToolPatchMaterial({ id, field: "cognition", find: "常客", replace: "每周三来的那个人" }).success).toBe(true);
        expect(mixToolPatchMaterial({ id, field: "openings.0", find: "竹签", replace: "冰棍" }).success).toBe(true);
        expect(String(materialOf(id).openings)).toContain("冰棍");
    });

    it("单正文类同样吃中文框名（序言）", () => {
        const made = mixToolCreateMaterial({ kind: "preface", name: "雨夜序言", content: "便利店关东煮的热气糊在玻璃上。" });
        expect(made.success, errorOf(made)).toBe(true);
        const id = idFrom(made);
        const result = mixToolPatchMaterial({ id, field: "序言", find: "玻璃", replace: "冷窗" });
        expect(result.success, errorOf(result)).toBe(true);
        expect(String(materialOf(id).content)).toContain("冷窗");
    });
});

describe("整段一键修改（fromUser 宿主取文）", () => {
    beforeEach(() => {
        db.materials = [];
        db.recipes = [];
        resetMascotTaskLedger();
    });

    it("fromUser 一次覆盖所有框：成品只在用户消息里，参数里一个字都没有", () => {
        const id = createCard();
        const ctx = turnWith(`照这个再改一遍：\n\n${REVISED_CARD}`);
        const result = mixToolPatchMaterial({ id, fromUser: true }, ctx);
        expect(result.success, errorOf(result)).toBe(true);
        const card = materialOf(id);
        expect(String(card.background)).toContain("改守白班");
        expect(String(card.cognition)).toContain("装作不知道");
        expect((card.openings as string[])[0]).toContain("只剩一盏");
        expect(JSON.stringify(card.examples)).toContain("云舒");
        expect(dataOf(result)).toContain("直接取自你这条消息");
    });

    it("整段覆盖 + 定点补刀同一次调用，一批落盘", () => {
        const id = createCard();
        const ctx = turnWith(REVISED_CARD);
        const result = mixToolPatchMaterial({
            id,
            fromUser: true,
            edits: [{ field: "当前剧情", find: "那段路", replace: "那段雪路" }],
        }, ctx);
        expect(result.success, errorOf(result)).toBe(true);
        expect(String(materialOf(id).plot)).toContain("雪路");
        expect(String(materialOf(id).extra)).toContain("催他招人");
    });

    it("用户这条消息太短时报清楚，且不改动任何东西", () => {
        const id = createCard();
        const before = JSON.stringify(materialOf(id));
        const result = mixToolPatchMaterial({ id, fromUser: true }, turnWith("改一下"));
        expect(result.success).toBe(false);
        expect(errorOf(result)).toContain("没有成形的正文");
        expect(JSON.stringify(materialOf(id))).toBe(before);
    });

    it("显式字段参数优先于整段成品", () => {
        const id = createCard();
        const ctx = turnWith(REVISED_CARD);
        const result = mixToolPatchMaterial({ id, fromUser: true, plot: "以我手写的这句为准" }, ctx);
        expect(result.success, errorOf(result)).toBe(true);
        expect(String(materialOf(id).plot)).toBe("以我手写的这句为准");
    });

    it("更新材料 / 创建材料同样吃 fromUser", () => {
        const id = createCard();
        const ctx = turnWith(REVISED_CARD);
        const updated = mixToolUpdateMaterial({ id, fromUser: true }, ctx);
        expect(updated.success, errorOf(updated)).toBe(true);
        expect(String(materialOf(id).personality)).toContain("最暖的那份");

        const created = mixToolCreateMaterial({ kind: "character", fromUser: true }, turnWith(`${REVISED_CARD}\n【材料名】雨夜便利店`));
        expect(created.success, errorOf(created)).toBe(true);
        expect(String(materialOf(id).name)).toBe("林野");
    });
});

describe("回执瘦身", () => {
    beforeEach(() => {
        db.materials = [];
        db.recipes = [];
        resetMascotTaskLedger();
    });

    it("改一处只回那一行，没动的框不再带锚点重吐", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({ id, field: "初始认知", find: "常客", replace: "老面孔" });
        expect(result.success, errorOf(result)).toBe(true);
        const receipt = dataOf(result);
        expect(receipt).toContain("cognition");
        expect(receipt).not.toContain("· appearance");
        expect(receipt).not.toContain("· background");
        expect(receipt).toContain("mode:outline");
        // 回执短到能塞进一轮历史：整张地图当年是 16 行、约 1000 字
        expect(receipt.length).toBeLessThan(900);
    });

    it("地图行带中文框名，读取材料 outline 才给全量", () => {
        const id = createCard();
        const result = mixToolPatchMaterial({ id, field: "外貌", find: "手肘", replace: "小臂" });
        expect(dataOf(result)).toContain("外貌");
    });
});
