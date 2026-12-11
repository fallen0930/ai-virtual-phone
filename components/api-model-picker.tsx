"use client";

// 通用「模型快切」按钮：一个 key 拉到多少个模型，就直接在这里点选，
// 不用为了让某个模型能被快捷切换而再去建一条 API 配置。
// 用于：快捷面板 API 列表项、特调模式的当前模型徽章。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Loader2, RefreshCw, RotateCcw, Search, X } from "lucide-react";
import type { ApiConfig } from "@/lib/settings-types";
import {
    API_MODEL_SWITCHED_EVENT,
    configFingerprint,
    fetchModelsForConfig,
    getActiveModel,
    getCachedModels,
    modelTriggerLabel,
    setActiveModel,
    sortModelIds,
    type ModelLabelVariant,
} from "@/lib/api-model-switcher";
import "@/styles/api-model-picker.css";

type Props = {
    config: ApiConfig;
    /** row = 快捷面板列表项；badge = 特调模型徽章；form = 设置页里选默认模型 */
    variant?: "row" | "badge" | "form";
    /**
     * 受控用法（设置页建/改 API）：给 onPick 就**不写临时覆盖**，
     * 而是把选中的模型交回调用方——那里写的才是 defaultModel。
     * 不给 onPick 时保持原来的"这个 key 临时切个模型"语义。
     */
    onPick?: (model: string) => void;
    /** 受控用法下触发器显示的值（一般是 config.defaultModel） */
    value?: string;
};

const PANEL_WIDTH = 276;
const PANEL_HEIGHT = 336;

const LABEL_VARIANT: Record<"row" | "badge" | "form", ModelLabelVariant> = {
    row: "row",
    badge: "badge",
    form: "form",
};

function shorten(text: string, max: number): string {
    const t = text.trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function ApiModelPicker({ config, variant = "row", onPick, value }: Props) {
    const controlled = typeof onPick === "function";
    const [open, setOpen] = useState(false);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const [models, setModels] = useState<string[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");
    const [active, setActive] = useState<string | undefined>(() => getActiveModel(config.id));
    const triggerRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);

    // config.defaultModel 已经是叠加过覆盖的结果；active 只用来标「已切换」状态和恢复默认。
    // 受控用法（设置页）显示调用方给的值，没值就退回这条配置自己的 defaultModel。
    const current = controlled
        ? (value ?? config.defaultModel ?? "")
        : (active || config.defaultModel || "");

    useEffect(() => {
        setActive(getActiveModel(config.id));
    }, [config.id]);

    useEffect(() => {
        const handler = () => setActive(getActiveModel(config.id));
        window.addEventListener(API_MODEL_SWITCHED_EVENT, handler);
        return () => window.removeEventListener(API_MODEL_SWITCHED_EVENT, handler);
    }, [config.id]);

    const load = useCallback(async (force: boolean) => {
        setLoading(true);
        setError("");
        try {
            const cached = force ? undefined : getCachedModels(config.id, configFingerprint(config));
            setModels(cached && cached.length > 0 ? cached : await fetchModelsForConfig(config, { force }));
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setModels([]);
        } finally {
            setLoading(false);
        }
    }, [config]);

    const toggle = useCallback(() => {
        if (open) {
            setOpen(false);
            return;
        }
        const rect = triggerRef.current?.getBoundingClientRect();
        if (rect) {
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const left = Math.min(Math.max(8, rect.right - PANEL_WIDTH), Math.max(8, vw - PANEL_WIDTH - 8));
            let top = rect.bottom + 6;
            // 下方放不下就向上翻，避免面板被手机屏幕底边切掉
            if (top + PANEL_HEIGHT > vh && rect.top > PANEL_HEIGHT) top = rect.top - PANEL_HEIGHT - 6;
            setPos({ top, left });
        }
        setOpen(true);
        setQuery("");
        void load(false);
    }, [open, load]);

    // 点面板外关闭；捕获阶段监听，抢在外层拖拽/点击处理之前
    useEffect(() => {
        if (!open) return;
        const onDown = (event: PointerEvent) => {
            const target = event.target as Node;
            if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
            setOpen(false);
        };
        document.addEventListener("pointerdown", onDown, true);
        return () => document.removeEventListener("pointerdown", onDown, true);
    }, [open]);

    const filtered = useMemo(() => {
        // 顺序在取数层就定好了，这里再排一次兜住老缓存；搜索只过滤不改顺序
        const sorted = sortModelIds(models);
        const q = query.trim().toLowerCase();
        return q ? sorted.filter(m => m.toLowerCase().includes(q)) : sorted;
    }, [models, query]);

    const choose = (model: string) => {
        if (onPick) {
            // 受控用法：写什么由调用方决定（设置页写的是 defaultModel）
            onPick(model);
            setOpen(false);
            return;
        }
        setActiveModel(config.id, model);
        setActive(model);
        setOpen(false);
    };

    const reset = () => {
        setActiveModel(config.id, undefined);
        setActive(undefined);
        setOpen(false);
    };

    return (
        <div
            className={`amp-root amp-root--${variant}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <button
                ref={triggerRef}
                type="button"
                className="amp-trigger"
                data-active={!controlled && active ? "true" : undefined}
                onClick={toggle}
                title={controlled
                    ? `选择默认模型（当前：${current || "未设置"}）`
                    : `切换这个 key 下的模型（当前：${current || "未设置"}）`}
            >
                <span className="amp-trigger-text">{modelTriggerLabel(current, LABEL_VARIANT[variant])}</span>
                {!controlled && active ? <span className="amp-dot" title="已临时切换模型" /> : null}
                <ChevronDown size={11} className={open ? "amp-chevron is-open" : "amp-chevron"} />
            </button>
            {open && pos ? createPortal(
                <div
                    ref={panelRef}
                    className="amp-panel"
                    style={{ top: pos.top, left: pos.left, width: PANEL_WIDTH }}
                >
                    <div className="amp-panel-head">
                        <span className="amp-panel-title">{controlled ? "选择默认模型" : "切换模型"}</span>
                        <span className="amp-panel-sub">{shorten(config.name || config.provider, 18)}</span>
                        <button type="button" className="amp-icon-btn" onClick={() => setOpen(false)} aria-label="关闭">
                            <X size={12} />
                        </button>
                    </div>
                    <div className="amp-search">
                        <Search size={12} />
                        <input
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder="搜索模型名"
                            aria-label="搜索模型名"
                        />
                        <button
                            type="button"
                            className="amp-icon-btn"
                            onClick={() => void load(true)}
                            disabled={loading}
                            title="重新拉取模型列表"
                            aria-label="重新拉取模型列表"
                        >
                            <RefreshCw size={12} className={loading ? "amp-spin" : undefined} />
                        </button>
                    </div>
                    {error ? <div className="amp-error">{error}</div> : null}
                    {loading && models.length === 0 ? (
                        <div className="amp-loading"><Loader2 size={13} className="amp-spin" />拉取中…</div>
                    ) : null}
                    <div className="amp-list">
                        {!loading && filtered.length === 0 ? (
                            <div className="amp-empty">
                                {models.length === 0 ? "没有可用模型，点右上角刷新重试" : "没有匹配的模型"}
                            </div>
                        ) : filtered.map(model => (
                            <button
                                key={model}
                                type="button"
                                className="amp-item"
                                data-selected={model === current ? "true" : undefined}
                                onClick={() => choose(model)}
                                title={model}
                            >
                                <span>{modelTriggerLabel(model, "form")}</span>
                                {model === current ? <Check size={12} /> : null}
                            </button>
                        ))}
                    </div>
                    {!controlled && active ? (
                        <button type="button" className="amp-reset" onClick={reset}>
                            <RotateCcw size={11} />恢复这条 key 的默认模型
                        </button>
                    ) : null}
                </div>,
                document.body,
            ) : null}
        </div>
    );
}
