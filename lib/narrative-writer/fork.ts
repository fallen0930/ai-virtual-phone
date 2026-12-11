// lib/narrative-writer/fork.ts
// 执笔插件 · 分叉时的记忆继承。
//
// 规则（栗子定）：
// - 末尾分叉（子会话保留了父会话的每一条消息）→ 全量深拷贝父记忆作为子会话起点。
// - 中间分叉（只保留到某一条消息为止）→ 一律不复制，子会话从空记忆开始，
//   由玩家在执笔面板用「补抽」从保留下来的对话重建。判断拿不准时也按中间分叉处理，宁可少给不能串。
//
// 深拷贝时卡片 id 保持不变（命名空间已按 sessionId 分开，同 id 不冲突），关联 ID 原样带过去。
// 记忆卡、情感卡、线索卡、伏笔卡一并按同一规则复制：悬念台账讲的就是"这场戏埋了什么没收"，
// 属于历史而不是当前进度，末尾分叉必须整份带走。
// 但执笔状态与上下文层级不能照搬：id 改指子会话、轮次按子会话自己的消息重算、
// lastCompressedTurn 不得超过子会话 currentTurn。
//
// 失败处理：任何一步出错都清掉已经写进子会话命名空间的数据，绝不留半份；
// 且分叉本身照常成功（本函数只负责"要不要带记忆"，不阻断创建支线）。
//
// 2026-12-08 拆出 copyNarrativeSnapshot：「支线复制成独立对局」没有父子关系，
// 但复制动作一模一样，于是判定（要不要）与执行（怎么复制）分成两层——
// copyNarrativeOnFork 管判定，copyNarrativeBetweenSessions 直接执行。

import { getMixSession } from "@/lib/mixology/storage";
import type { MixSession } from "@/lib/mixology/types";
import { computeCurrentTurn } from "./writer";
import {
  exportAllNarrativeDataForMigration,
  purgeNarrativeSessionData,
  saveContextHierarchy,
  saveEmotionCard,
  saveForeshadowCard,
  saveMemoryCard,
  saveThreadCard,
  saveWaterLevel,
  saveWriterState,
} from "./storage";

export type ForkCopyResult = {
  /** 是否判定为末尾分叉（false = 中间分叉或拿不准，未复制） */
  endFork: boolean;
  /** 记忆是否成功复制进子会话 */
  copied: boolean;
  memories: number;
  emotions: number;
  /** 复制过去的线索卡张数（悬念资产同样属于"这场戏的历史"） */
  threads: number;
  /** 复制过去的伏笔卡张数 */
  foreshadows: number;
};

/** 判定末尾分叉：子会话留下了父会话的每一条消息，且父会话非空。其余一律当中间分叉。 */
function isEndFork(parent: MixSession | null, child: MixSession): boolean {
  if (!parent) return false;
  // 父会话一条消息都没有（turns 为空）时无从判断，保守当作中间分叉。
  // 注意：只有开场白（turns.length === 1 且是 assistant）且子会话同样等长时，
  // 仍会按下面的“消息条数相等”判为末尾分叉。
  if (parent.turns.length === 0) return false;
  // forkMixSession 用 turns.slice(0, clamped+1) 造子会话，
  // 只有分叉点落在最后一条消息上，子会话才与父会话等长——即"末尾分叉"。
  return child.turns.length === parent.turns.length;
}

/**
 * 分叉后把父会话记忆复制进子会话命名空间。
 * 由两个分叉入口在 forkMixSession 之后 await 调用。
 */
export async function copyNarrativeOnFork(child: MixSession): Promise<ForkCopyResult> {
  const parentId = child.parentId;
  const parent = parentId ? getMixSession(parentId) : null;

  if (!isEndFork(parent, child) || !parent) {
    // 中间分叉 / 父级已不存在 / 判断拿不准：不复制，子会话空记忆起步。
    return {
      endFork: false,
      copied: false,
      memories: 0,
      emotions: 0,
      threads: 0,
      foreshadows: 0,
    };
  }

  const result = await copyNarrativeSnapshot(child.id, parent.id, child.turns);
  return { endFork: true, ...result };
}

/**
 * 把 sourceId 的执笔数据整份复制进 targetId 命名空间。
 *
 * 与 copyNarrativeOnFork 的分工：那个函数管"要不要复制"（末尾分叉才复制），
 * 本函数只管"怎么复制"，判定交给调用方——所以它既能被分叉复用，也能被
 * 「支线复制成独立对局」这种没有父子关系的场景直接用。
 *
 * targetTurns 是目标会话自己的正文：轮次与压缩进度一律按它重算，不能照搬来源的。
 * 任何一步失败都会清掉已经写进目标的数据，不留半份。
 */
export async function copyNarrativeBetweenSessions(
  sourceId: string,
  targetId: string,
  targetTurns: MixSession["turns"],
): Promise<ForkCopyResult> {
  const result = await copyNarrativeSnapshot(targetId, sourceId, targetTurns);
  // 这条入口没有"末尾/中间"之分：调用方给什么正文就复制什么记忆
  return { endFork: true, ...result };
}

type CopyCounts = Omit<ForkCopyResult, "endFork">;

async function copyNarrativeSnapshot(
  targetId: string,
  sourceId: string,
  targetTurns: MixSession["turns"],
): Promise<CopyCounts> {
  let memories = 0;
  let emotions = 0;
  let threads = 0;
  let foreshadows = 0;
  try {
    const snapshot = await exportAllNarrativeDataForMigration(sourceId);

    // 记忆卡：整卡原样深拷贝（对象已是每次 parse 出来的独立副本），id 与关联 ID 不改。
    for (const card of snapshot.memories) {
      await saveMemoryCard(targetId, card);
      memories++;
    }
    for (const card of snapshot.emotions) {
      await saveEmotionCard(targetId, card);
      emotions++;
    }
    // 线索卡 / 伏笔卡：整卡原样带走，剧情态（线索状态、伏笔状态）也照搬——
    // 目标会话继承的是来源那一场已经演到哪一步，不是重新开始。
    for (const card of snapshot.threads) {
      await saveThreadCard(targetId, card);
      threads++;
    }
    for (const card of snapshot.foreshadows) {
      await saveForeshadowCard(targetId, card);
      foreshadows++;
    }

    // 水位：来源记录过的每个作用域原样带过去（未记录的交给目标会话默认值）。
    for (const water of Object.values(snapshot.waterLevels)) {
      if (water) await saveWaterLevel(targetId, water);
    }

    // 执笔状态：结构沿用来源，但归属与轮次按目标会话自己的正文重算。
    const targetCurrentTurn = computeCurrentTurn(targetTurns);
    const writerState = {
      ...snapshot.writerState,
      id: targetId,
      currentTurn: targetCurrentTurn,
      lastExtractedTurn: Math.min(snapshot.writerState.lastExtractedTurn, targetCurrentTurn),
    };
    await saveWriterState(targetId, writerState);

    // 上下文层级：压缩进度沿用，但压缩过的回合不能比目标会话实际回合数还大。
    if (snapshot.hierarchy) {
      await saveContextHierarchy(targetId, {
        ...snapshot.hierarchy,
        lastCompressedTurn: Math.min(snapshot.hierarchy.lastCompressedTurn ?? 0, targetCurrentTurn),
      });
    }

    console.log(`[NarrativeWriter] copyNarrativeSnapshot: 来源 ${sourceId} → 目标 ${targetId}，已复制 ${memories} 记忆卡 / ${emotions} 情感卡 / ${threads} 线索卡 / ${foreshadows} 伏笔卡`);
    return { copied: true, memories, emotions, threads, foreshadows };
  } catch (error) {
    // 复制中途失败：清掉已落进目标命名空间的一切，不留半份；调用方的动作本身不因此失败。
    console.error(`[NarrativeWriter] copyNarrativeSnapshot 复制失败，正在清理目标 ${targetId} 的残留数据：`, error);
    try {
      purgeNarrativeSessionData(targetId);
    } catch (cleanupError) {
      console.error("[NarrativeWriter] copyNarrativeSnapshot 清理残留数据也失败：", cleanupError);
    }
    return {
      copied: false,
      memories: 0,
      emotions: 0,
      threads: 0,
      foreshadows: 0,
    };
  }
}
