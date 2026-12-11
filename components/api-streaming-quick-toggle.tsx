"use client";

// 流式开关的就地入口：快捷面板的 API 行、特调模型徽章上都能一眼看到、点一下翻面。
//
// 为什么值得单独一个控件：不支持 SSE 的中转站必须关掉流式才能出杯，
// 以前这个状态只在设置页最底下那个 Toggle 上看得见，快捷面板里完全看不出来——
// 她只能逐条进设置页翻。现在标识就在单价、模型旁边，点一下就换。
//
// 写入一律走 lib/api-streaming.ts 的精准单字段更新：
// 手里这份 config 叠加了「当前模型」覆盖，整包回写会把临时模型固化进 defaultModel。

import { useCallback, useEffect, useState } from "react";
import { Zap, ZapOff } from "lucide-react";
import type { ApiConfig } from "@/lib/settings-types";
import {
    API_STREAMING_UPDATED_EVENT,
    getApiConfigStreaming,
    isStreamingEnabled,
    streamingQuickLabel,
    toggleApiConfigStreaming,
} from "@/lib/api-streaming";
import "@/styles/api-streaming-quick-toggle.css";

type Props = {
    config: ApiConfig;
    /** row = 快捷面板列表项；badge = 特调模型徽章里的一行 */
    variant?: "row" | "badge";
};

export function ApiStreamingQuickToggle({ config, variant = "row" }: Props) {
    const [enabled, setEnabled] = useState(() => isStreamingEnabled(config));

    // 外部（设置页、别的入口）改过 → 同步
    useEffect(() => {
        setEnabled(isStreamingEnabled(config));
    }, [config.enableStreaming, config]);

    // 同一次点击里另一个入口也改了 → 跟着刷新（值没变时不广播，所以还要靠下面的校准）
    useEffect(() => {
        const handler = (event: Event) => {
            const detail = (event as CustomEvent<{ configId?: string; enabled?: boolean }>).detail;
            if (!detail || detail.configId !== config.id) return;
            setEnabled(detail.enabled !== false);
        };
        window.addEventListener(API_STREAMING_UPDATED_EVENT, handler);
        return () => window.removeEventListener(API_STREAMING_UPDATED_EVENT, handler);
    }, [config.id]);

    const flip = useCallback(() => {
        toggleApiConfigStreaming(config.id);
        // 以盘上那份为准校准：值没变时不会广播，只信事件会留在旧值上
        const actual = getApiConfigStreaming(config.id);
        if (actual !== undefined) setEnabled(actual);
    }, [config.id]);

    const label = streamingQuickLabel({ enableStreaming: enabled });
    const title = enabled
        ? "这条 key 走流式（边生成边显示）· 点一下切成非流式"
        : "这条 key 走非流式（等整包返回才显示）· 点一下切成流式";

    return (
        <div
            className={`asq-root asq-root--${variant}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <button
                type="button"
                className="asq-trigger"
                data-streaming={enabled ? "true" : "false"}
                onClick={flip}
                title={title}
                aria-label={title}
            >
                {enabled ? <Zap size={11} /> : <ZapOff size={11} />}
                <span className="asq-trigger-text">{label}</span>
            </button>
        </div>
    );
}
