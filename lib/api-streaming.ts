// lib/api-streaming.ts
// 流式开关的就地写入层。
//
// 起因（2026-12-08 用户报）：快捷切换那几行里看得出单价、看得出模型，唯独看不出
// 这条 key 走不走流式。而不支持 SSE 的站必须关掉流式才能出杯（见 lib/mixology/nonstream-probe.ts
// 专门为此做的取证探针），她只能逐条点进设置页翻到最底下那个开关。
//
// 写入纪律与 lib/api-pricing.ts 完全一致：
// 快捷面板 / 特调徽章手里那份配置叠加了「当前模型」覆盖，整包回写会把临时选的模型
// 固化进 defaultModel。所以这里基于 loadApiConfigsRaw() 只改 enableStreaming 一个字段。

import type { ApiConfig } from "./settings-types";
import { loadApiConfigsRaw, saveApiConfigs } from "./settings-storage";

/** 流式开关变更广播；快捷面板 / 特调徽章 / 设置页据此刷新 */
export const API_STREAMING_UPDATED_EVENT = "api-streaming-updated";

/**
 * 这条配置走不走流式。
 *
 * 口径与调用端一致：字段缺省按"流式"算（normalizeApiConfig 补默认值也是 true，
 * 设置页那个 Toggle 写的是 `!== false`）。别在这里另立一套判断。
 */
export function isStreamingEnabled(config: Pick<ApiConfig, "enableStreaming"> | null | undefined): boolean {
    return config?.enableStreaming !== false;
}

/** 界面上显示的两个词——只允许这两个，别长成"流式输出/非流式输出"把行挤爆 */
export function streamingQuickLabel(config: Pick<ApiConfig, "enableStreaming"> | null | undefined): "流式" | "非流式" {
    return isStreamingEnabled(config) ? "流式" : "非流式";
}

/**
 * 精准更新某条配置的流式开关。
 * 返回是否真的写入（值没变则不写、不广播，避免界面白抖）。
 */
export function setApiConfigStreaming(configId: string, enabled: boolean): boolean {
    const configs = loadApiConfigsRaw();
    const index = configs.findIndex(c => c.id === configId);
    if (index < 0) return false;

    const current = isStreamingEnabled(configs[index]);
    const next = Boolean(enabled);
    if (current === next) return false;

    const list = [...configs];
    // 显式写布尔：老数据里这个字段可能压根不存在，点一次就要落成确定的 true/false
    list[index] = { ...configs[index], enableStreaming: next };
    saveApiConfigs(list);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(API_STREAMING_UPDATED_EVENT, { detail: { configId, enabled: next } }));
    }
    return true;
}

/** 就地翻面：流式 ↔ 非流式。返回是否发生了写入。 */
export function toggleApiConfigStreaming(configId: string): boolean {
    const configs = loadApiConfigsRaw();
    const config = configs.find(c => c.id === configId);
    if (!config) return false;
    return setApiConfigStreaming(configId, !isStreamingEnabled(config));
}

/**
 * 直接按 id 查盘上那份配置的流式状态。
 * 界面点完拿它校准：值没变时不广播，光靠事件会把本地状态留在旧值上。
 * 配置不存在返回 undefined（调用方自己决定怎么显示）。
 */
export function getApiConfigStreaming(configId: string): boolean | undefined {
    const config = loadApiConfigsRaw().find(c => c.id === configId);
    return config ? isStreamingEnabled(config) : undefined;
}
