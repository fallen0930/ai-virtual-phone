import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { kvKeysWithPrefix, kvRemove } from "@/lib/kv-db";
import {
  buildMixSessionForest,
  filterMixSessionRoots,
  getMixSession,
  loadMixSessions,
  saveMixSession,
} from "@/lib/mixology/storage";
import * as mixEngine from "@/lib/mixology/engine";
import { forkMixSession } from "@/lib/mixology/engine";
import { mixSessionTitle, type MixSession, type MixTurn } from "@/lib/mixology/types";
import * as narrativeFork from "@/lib/narrative-writer/fork";
import {
  getContextHierarchy,
  getWriterState,
  listEmotionCards,
  listMemoryCards,
  purgeNarrativeSessionData,
  saveContextHierarchy,
  saveEmotionCard,
  saveMemoryCard,
  saveWaterLevel,
  saveWriterState,
} from "@/lib/narrative-writer/storage";
import type { MemoryCard } from "@/lib/narrative-writer/types";
import { createDefaultWaterLevel, createDefaultWriterState } from "@/lib/narrative-writer/types";

/**
 * 支线「复制成独立对局」。
 *
 * 她要这条的起因：世界树里玩到一条很好玩的支线，想把它单独拎出来当一局继续玩，
 * 但原树不能动——那条支线还得留在主线里。口径（2026-12-08 定）：
 * **复制一份成新局，原树不动**，不是原地脱谱。
 *
 * 因此这里钉四件事：
 *   1) 新局是干净的根局：谱系字段（parentId/rootId/depth/forkTurnIndex）与树坐标全空，
 *      能出现在对局列表的门面局口径（filterMixSessionRoots）里；
 *   2) 正文与状态整份带走，而且是深拷贝——在新局里改写一轮，原支线一个字都不变；
 *   3) 原支线仍挂在原父节点下、下级支线也留在原树（这条是"复制"与"脱谱"的分水岭）；
 *   4) 执笔记忆按新局 id 复制一份，来源那一份不动；中途失败不留半份。
 *
 * 环境说明：Node 下 `typeof window === "undefined"`，kv-db 只走进程内内存缓存，
 * 「落盘后重读 / 刷新后仍在」未覆盖，需手动确认（见 tests/MANUAL_CHECKLIST.md）。
 * 会话 id 每次运行随机生成，测完自己删。
 */

const failControl = vi.hoisted(() => ({ failEmotions: false }));

vi.mock("@/lib/narrative-writer/storage", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/narrative-writer/storage")>();
  return {
    ...actual,
    saveEmotionCard: async (sessionId: string, card: never) => {
      if (failControl.failEmotions) {
        failControl.failEmotions = false;
        throw new Error("注入：复制中途失败");
      }
      return actual.saveEmotionCard(sessionId, card);
    },
  };
});

const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const createdSessionIds: string[] = [];

function makeSessionId(tag: string): string {
  const id = `testdup_${tag}_${suffix}_${Math.random().toString(36).slice(2, 6)}`;
  createdSessionIds.push(id);
  return id;
}

function rnd(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** 未实现时按断言失败报出来，而不是模块解析错误 */
function requireDuplicateFn(): (id: string, opts?: { name?: string }) => MixSession {
  const fn = (mixEngine as Record<string, unknown>).duplicateMixSessionAsStandalone;
  expect(fn, "engine.duplicateMixSessionAsStandalone 尚未实现").toBeTypeOf("function");
  return fn as (id: string, opts?: { name?: string }) => MixSession;
}

function requireCopyBetweenSessions(): (
  sourceId: string,
  targetId: string,
  targetTurns: MixTurn[],
) => Promise<{ copied: boolean; memories: number; emotions: number; threads: number; foreshadows: number }> {
  const fn = (narrativeFork as Record<string, unknown>).copyNarrativeBetweenSessions;
  expect(fn, "fork.copyNarrativeBetweenSessions 尚未实现").toBeTypeOf("function");
  return fn as ReturnType<typeof requireCopyBetweenSessions>;
}

function makeTurns(rounds: number): MixTurn[] {
  const base = 1_700_000_000_000;
  const turns: MixTurn[] = [];
  for (let i = 1; i <= rounds; i += 1) {
    turns.push({ id: `dup_u_${i}_${rnd()}`, role: "user", text: `用户第 ${i} 轮`, createdAt: base + i * 2 });
    turns.push({
      id: `dup_a_${i}_${rnd()}`,
      role: "assistant",
      text: `角色第 ${i} 轮`,
      createdAt: base + i * 2 + 1,
      state: { 好感度: String(i * 10) },
    });
  }
  return turns;
}

function makeSession(id: string, turns: MixTurn[], extra?: Partial<MixSession>): MixSession {
  return {
    id,
    recipe: {
      id: `recipe_${id}`,
      name: "测试配方",
      slots: {},
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
    charName: "测试角色",
    userName: "小栗",
    openingIndex: 0,
    turns,
    state: { 好感度: "30", 地点: "当铺" },
    mechanismStore: { mat_1: { 次数: "7", 底稿: "abc" } },
    historyLimit: 12,
    panelBox: { mat_1: { x: 12, y: 34, w: 200, h: 120 } },
    bgTune: { mask: 20, blur: 3 },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...extra,
  };
}

function makeMemory(id: string, content: string): MemoryCard {
  const now = Date.now();
  return {
    id,
    kind: "memory",
    主体: "角色",
    主类型: "经历节点",
    内容: content,
    作用域: "戏内层",
    置信档: "高",
    置信度: 0.9,
    状态: "生效",
    证据: content,
    来源轮次: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function makeEmotion(id: string) {
  const now = Date.now();
  return {
    id,
    kind: "emotion" as const,
    主体: "角色" as const,
    类别: "瞬时情绪" as const,
    标签: "平静" as const,
    强度: 0.5,
    作用域: "戏内层" as const,
    证据: "来源场情绪",
    置信档: "高" as const,
    置信度: 0.9,
    状态: "生效" as const,
    createdAt: now,
    updatedAt: now,
  };
}

/** 造一棵最小世界树：根 + 一条支线（默认在中间轮分叉） */
function seedBranch(branchName: string, keepTurns = 3, rounds = 5) {
  const parentId = makeSessionId("parent");
  saveMixSession(makeSession(parentId, makeTurns(rounds), { rootId: parentId }));
  const branch = forkMixSession(parentId, keepTurns - 1, { branchName, branchNote: "偷账本那条" });
  createdSessionIds.push(branch.id);
  return { parentId, branch };
}

beforeEach(() => {
  failControl.failEmotions = false;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  failControl.failEmotions = false;
  vi.restoreAllMocks();
  for (const sid of createdSessionIds) {
    purgeNarrativeSessionData(sid);
    kvRemove(`mixology_session_turns_${sid}`);
  }
  createdSessionIds.length = 0;
  kvRemove("mixology_sessions_v1");
});

describe("支线复制成独立对局 · 新局口径", () => {
  it("新局谱系字段与树坐标全空，并且算门面局", () => {
    const { branch } = seedBranch("当铺夜谈");
    const duplicate = requireDuplicateFn();
    const copy = duplicate(branch.id);
    createdSessionIds.push(copy.id);

    expect(copy.id).not.toBe(branch.id);
    expect(copy.parentId).toBeUndefined();
    expect(copy.rootId).toBeUndefined();
    expect(copy.depth).toBeUndefined();
    expect(copy.forkTurnIndex).toBeUndefined();
    expect(copy.treeX).toBeUndefined();
    expect(copy.treeY).toBeUndefined();

    const roots = filterMixSessionRoots(loadMixSessions());
    expect(roots.some(s => s.id === copy.id)).toBe(true);
    expect(roots.some(s => s.id === branch.id)).toBe(false);
    // 落库了，不是只返回一个内存对象
    expect(getMixSession(copy.id)?.id).toBe(copy.id);
  });

  it("正文整份带走：轮数一致、内容与轮 id 逐条相等", () => {
    const { branch } = seedBranch("全线复制", 4, 6);
    const duplicate = requireDuplicateFn();
    const copy = duplicate(branch.id);
    createdSessionIds.push(copy.id);

    expect(copy.turns.length).toBe(branch.turns.length);
    expect(copy.turns.map(t => t.text)).toEqual(branch.turns.map(t => t.text));
    expect(copy.turns.map(t => t.id)).toEqual(branch.turns.map(t => t.id));
  });

  it("配方快照、角色名、记住的值、机括存储、面板摆放、轮数上限一起带走", () => {
    const { branch } = seedBranch("带状态", 2, 4);
    const duplicate = requireDuplicateFn();
    const copy = duplicate(branch.id);
    createdSessionIds.push(copy.id);

    expect(copy.recipe.id).toBe(branch.recipe.id);
    expect(copy.charName).toBe(branch.charName);
    expect(copy.userName).toBe(branch.userName);
    expect(copy.openingIndex).toBe(branch.openingIndex);
    expect(copy.historyLimit).toBe(12);
    expect(copy.bgTune).toEqual({ mask: 20, blur: 3 });
    expect(copy.state).toEqual(branch.state);
    expect(copy.mechanismStore).toEqual(branch.mechanismStore);
    expect(copy.panelBox).toEqual(branch.panelBox);
    // 支线名保留，标题一眼认得出是哪条线
    expect(copy.branchName).toBe("带状态");
    expect(mixSessionTitle(copy)).toBe("带状态");
  });

  it("是深拷贝：改新局的一轮，原支线一个字都不变", () => {
    const { branch } = seedBranch("深拷贝", 2, 4);
    const before = branch.turns[0].text;
    const duplicate = requireDuplicateFn();
    const copy = duplicate(branch.id);
    createdSessionIds.push(copy.id);

    expect(copy.turns[0]).not.toBe(branch.turns[0]);
    copy.turns[0].text = "在新局里改写的一轮";
    copy.state = { ...(copy.state ?? {}), 好感度: "999" };
    saveMixSession(copy);

    const source = getMixSession(branch.id)!;
    expect(source.turns[0].text).toBe(before);
    expect(source.state?.好感度).not.toBe("999");
  });

  it("原树不动：原支线仍挂在父节点下，父级正文没被动过", () => {
    const { parentId, branch } = seedBranch("原树不动", 3, 6);
    const duplicate = requireDuplicateFn();
    const copy = duplicate(branch.id);
    createdSessionIds.push(copy.id);

    const forest = buildMixSessionForest(loadMixSessions());
    const parentNode = forest.find(node => node.session.id === parentId)!;
    expect(parentNode.children.map(c => c.session.id)).toContain(branch.id);
    expect(parentNode.children.map(c => c.session.id)).not.toContain(copy.id);
    expect(parentNode.children.find(c => c.session.id === branch.id)!.session.turns.length)
      .toBe(branch.turns.length);
    // 6 轮 = 12 条消息（一问一答各一条）
    expect(getMixSession(parentId)!.turns.length).toBe(12);
  });

  it("支线的下级支线留在原树，不会被新局抢走", () => {
    const { parentId, branch } = seedBranch("有下级", 2, 4);
    const grandchild = forkMixSession(branch.id, 1, { branchName: "下级支线" });
    createdSessionIds.push(grandchild.id);

    const duplicate = requireDuplicateFn();
    const copy = duplicate(branch.id);
    createdSessionIds.push(copy.id);

    const forest = buildMixSessionForest(loadMixSessions());
    const branchNode = forest
      .find(node => node.session.id === parentId)!
      .children.find(c => c.session.id === branch.id)!;
    expect(branchNode.children.map(c => c.session.id)).toEqual([grandchild.id]);
    const copyNode = forest.find(node => node.session.id === copy.id)!;
    expect(copyNode.children).toHaveLength(0);
  });

  it("支线名提为新局的对局名；显式传名则以传名为准", () => {
    const { branch } = seedBranch("命名口径", 2, 4);
    const duplicate = requireDuplicateFn();

    const named = duplicate(branch.id, { name: "独立的一局" });
    createdSessionIds.push(named.id);
    expect(named.name).toBe("独立的一局");

    const plain = duplicate(branch.id);
    createdSessionIds.push(plain.id);
    // 对局列表只认 name，不提上来她就在一堆「角色 · 配方」里认不出这条线
    expect(plain.name).toBe("命名口径");
    expect(plain.branchName).toBe("命名口径");
    expect(mixSessionTitle(plain)).toBe("命名口径");
  });

  it("复制不存在的支线要报错，不静默造空局", () => {
    const duplicate = requireDuplicateFn();
    expect(() => duplicate(`dup_missing_${suffix}`)).toThrow();
  });
});

describe("支线复制成独立对局 · 执笔记忆", () => {
  async function seedSourceMemory(sourceId: string) {
    await saveMemoryCard(sourceId, makeMemory(`${sourceId}_m1`, "来源记忆一"));
    await saveMemoryCard(sourceId, makeMemory(`${sourceId}_m2`, "来源记忆二"));
    await saveEmotionCard(sourceId, makeEmotion(`${sourceId}_e1`));
    await saveWaterLevel(sourceId, { ...createDefaultWaterLevel("戏内层"), 水位: "L3" });
    await saveWriterState(sourceId, {
      ...createDefaultWriterState(sourceId),
      currentTurn: 4,
      lastExtractedTurn: 4,
    });
    await saveContextHierarchy(sourceId, {
      L2_章节摘要: [{ turnRange: [1, 1], summary: "来源摘要", createdAt: 1 }],
      L3_全局大纲: "来源大纲",
      lastCompressedAt: 1,
      lastCompressedTurn: 9,
    });
  }

  it("卡片整份带进新局命名空间，来源那一份不动", async () => {
    const sourceId = makeSessionId("mem_source");
    const targetId = makeSessionId("mem_target");
    await seedSourceMemory(sourceId);

    const copy = requireCopyBetweenSessions();
    const result = await copy(sourceId, targetId, makeTurns(2));

    expect(result.copied).toBe(true);
    expect(result.memories).toBe(2);
    expect(result.emotions).toBe(1);

    expect((await listMemoryCards(targetId)).map(c => c.内容).sort())
      .toEqual(["来源记忆一", "来源记忆二"]);
    expect((await listEmotionCards(targetId)).length).toBe(1);
    expect((await listMemoryCards(sourceId)).length).toBe(2);

    const state = await getWriterState(targetId);
    expect(state?.id).toBe(targetId);
    // 新局只有 2 轮：轮次按新局正文重算，抽取进度不得越过
    expect(state?.currentTurn).toBe(2);
    expect(state?.lastExtractedTurn).toBeLessThanOrEqual(2);

    const hierarchy = await getContextHierarchy(targetId);
    expect(hierarchy?.lastCompressedTurn).toBeLessThanOrEqual(2);

    const sourceState = await getWriterState(sourceId);
    expect(sourceState?.currentTurn).toBe(4);
    expect(sourceState?.lastExtractedTurn).toBe(4);
  });

  it("中途失败清干净新局命名空间，来源不受影响", async () => {
    const sourceId = makeSessionId("mem_fail_source");
    const targetId = makeSessionId("mem_fail_target");
    await seedSourceMemory(sourceId);

    failControl.failEmotions = true;
    const copy = requireCopyBetweenSessions();
    const result = await copy(sourceId, targetId, makeTurns(2));

    expect(result.copied).toBe(false);
    expect(kvKeysWithPrefix(`narrative:${targetId}:`)).toEqual([]);
    expect((await listMemoryCards(sourceId)).length).toBe(2);
  });

  it("来源没有记忆时返回 0 张，不报错", async () => {
    const sourceId = makeSessionId("mem_empty_source");
    const targetId = makeSessionId("mem_empty_target");
    const copy = requireCopyBetweenSessions();
    await expect(copy(sourceId, targetId, makeTurns(1))).resolves.toMatchObject({
      copied: true,
      memories: 0,
      emotions: 0,
    });
  });
});

describe("既有分叉入口没被重构改坏", () => {
  it("末尾分叉仍复制记忆、中间分叉仍不复制", async () => {
    const parentId = makeSessionId("regress_parent");
    saveMixSession(makeSession(parentId, makeTurns(3), { rootId: parentId }));
    await saveMemoryCard(parentId, makeMemory(`${parentId}_m1`, "旧口径回归"));

    // 末尾分叉 = 分叉点落在最后一条消息上（3 轮 = 6 条消息，索引 5）
    const endChild = forkMixSession(parentId, 5, { branchName: "末尾分叉" });
    createdSessionIds.push(endChild.id);
    const midChild = forkMixSession(parentId, 1, { branchName: "中间分叉" });
    createdSessionIds.push(midChild.id);

    const onFork = narrativeFork.copyNarrativeOnFork;
    expect(onFork).toBeTypeOf("function");

    const endResult = await onFork(endChild);
    expect(endResult.endFork).toBe(true);
    expect(endResult.memories).toBe(1);

    const midResult = await onFork(midChild);
    expect(midResult.endFork).toBe(false);
    expect(midResult.memories).toBe(0);
    expect(await listMemoryCards(midChild.id)).toHaveLength(0);
  });
});

describe("界面接线守卫", () => {
  const src = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8");

  it("世界树节点上有「复制成独立对局」入口，并真的调复制与记忆继承", () => {
    const tree = src("components/mixology/mix-session-tree.tsx");
    expect(tree).toContain("复制成独立对局");
    expect(tree).toContain("duplicateMixSessionAsStandalone");
    expect(tree).toContain("copyNarrativeBetweenSessions");
  });

  it("分叉与开番外的既有入口还在（复制不该顶掉它们）", () => {
    const tree = src("components/mixology/mix-session-tree.tsx");
    expect(tree).toContain("forkMixSession");
    expect(tree).toContain("startMixSpinoff");
    expect(tree).toContain("当前开新支线");
  });

  it("复制出来的新局不会顺手把原支线的谱系改掉", () => {
    const engine = src("lib/mixology/engine.ts");
    const start = engine.indexOf("duplicateMixSessionAsStandalone");
    expect(start, "engine.ts 里还没有 duplicateMixSessionAsStandalone").toBeGreaterThan(-1);
    const body = engine.slice(start, start + 2600);
    expect(body).toContain("parentId: undefined");
    expect(body).toContain("rootId: undefined");
    expect(body).not.toContain("saveMixSession(source)");
  });
});
