"use client";

// 单价快调：不用再跑设置页找那条配置改单价。
// 触发处显示当前单价，点开浮层直接改金额 / 计价方式，输入即时写库。
// 写入走 lib/api-pricing.ts 的精准单字段更新，不会把临时模型固化进 defaultModel。

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, X } from "lucide-react";
import type { ApiConfig, ApiPricingMode } from "@/lib/settings-types";
import { pricingLabel, pricingModeLabel } from "@/lib/api-accounts";
import { API_PRICING_UPDATED_EVENT, setApiConfigPricing } from "@/lib/api-pricing";
import "@/styles/api-pricing-quick-edit.css";

type Props = {
    config: ApiConfig;
    /** row = 快捷面板列表项；badge = 特调模型徽章 */
    variant?: "row" | "badge";
};

const MODES: ApiPricingMode[] = ["per_call", "per_1k_tokens", "manual"];
const QUICK_AMOUNTS = ["0.001", "0.01", "0.1", "1"];
const PANEL_WIDTH = 252;
const PANEL_HEIGHT = 262;

/** 与设置页一致：只留数字和一个小数点 */
function cleanAmount(raw: string): string {
    const filtered = raw.replace(/[^0-9.]/g, "");
    const firstDot = filtered.indexOf(".");
    return firstDot === -1
        ? filtered
        : filtered.slice(0, firstDot + 1) + filtered.slice(firstDot + 1).replace(/\./g, "");
}

export function ApiPricingQuickEdit({ config, variant = "row" }: Props) {
    const [open, setOpen] = useState(false);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const [amount, setAmount] = useState(() => config.pricing ? String(config.pricing.amount) : "");
    const [mode, setMode] = useState<ApiPricingMode>(() => config.pricing?.mode || "per_call");
    const triggerRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);

    // 外部（设置页等）改了单价 → 面板未打开时同步草稿
    useEffect(() => {
        if (open) return;
        setAmount(config.pricing ? String(config.pricing.amount) : "");
        setMode(config.pricing?.mode || "per_call");
    }, [config.pricing, open]);

    useEffect(() => {
        const handler = () => {
            if (open) return;
            setAmount(config.pricing ? String(config.pricing.amount) : "");
            setMode(config.pricing?.mode || "per_call");
        };
        window.addEventListener(API_PRICING_UPDATED_EVENT, handler);
        return () => window.removeEventListener(API_PRICING_UPDATED_EVENT, handler);
    }, [config.pricing, open]);

    const commit = useCallback((nextAmount: string, nextMode: ApiPricingMode) => {
        const parsed = Number(nextAmount);
        const valid = nextAmount !== "" && nextAmount !== "." && Number.isFinite(parsed) && parsed > 0;
        setApiConfigPricing(config.id, valid ? { mode: nextMode, amount: parsed } : undefined);
    }, [config.id]);

    const onAmount = (raw: string) => {
        const cleaned = cleanAmount(raw);
        setAmount(cleaned);
        commit(cleaned, mode);
    };

    const onMode = (nextMode: ApiPricingMode) => {
        setMode(nextMode);
        commit(amount, nextMode);
    };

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
            if (top + PANEL_HEIGHT > vh && rect.top > PANEL_HEIGHT) top = rect.top - PANEL_HEIGHT - 6;
            setPos({ top, left });
        }
        setOpen(true);
    }, [open]);

    // 点面板外关闭，捕获阶段抢在外层选择/拖拽之前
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

    const label = pricingLabel(config.pricing);

    return (
        <div
            className={`apr-root apr-root--${variant}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <button
                ref={triggerRef}
                type="button"
                className="apr-trigger"
                data-set={config.pricing ? "true" : undefined}
                onClick={toggle}
                title={`调整单价（当前：${label}）`}
            >
                <span className="apr-trigger-text">{label === "未设单价" ? "设单价" : label}</span>
                <ChevronDown size={10} className={open ? "apr-chevron is-open" : "apr-chevron"} />
            </button>
            {open && pos ? createPortal(
                <div
                    ref={panelRef}
                    className="apr-panel"
                    style={{ top: pos.top, left: pos.left, width: PANEL_WIDTH }}
                >
                    <div className="apr-panel-head">
                        <span className="apr-panel-title">调整单价</span>
                        <span className="apr-panel-sub">{config.name || config.provider}</span>
                        <button type="button" className="apr-icon-btn" onClick={() => setOpen(false)} aria-label="关闭">
                            <X size={12} />
                        </button>
                    </div>
                    <div className="apr-body">
                        <div className="apr-label">计价方式</div>
                        <div className="apr-modes">
                            {MODES.map(m => (
                                <button
                                    key={m}
                                    type="button"
                                    className="apr-mode"
                                    data-selected={mode === m ? "true" : undefined}
                                    onClick={() => onMode(m)}
                                >
                                    {pricingModeLabel(m)}
                                </button>
                            ))}
                        </div>
                        <div className="apr-label">单价（额度）</div>
                        <input
                            className="apr-input"
                            type="text"
                            inputMode="decimal"
                            value={amount}
                            onChange={(event) => onAmount(event.target.value)}
                            placeholder="例如 0.01"
                            aria-label="单价"
                        />
                        <div className="apr-quick">
                            {QUICK_AMOUNTS.map(value => (
                                <button
                                    key={value}
                                    type="button"
                                    className="apr-chip"
                                    data-selected={amount === value ? "true" : undefined}
                                    onClick={() => onAmount(value)}
                                >
                                    {value}
                                </button>
                            ))}
                        </div>
                        <div className="apr-current">
                            {amount && Number(amount) > 0 ? (
                                <><Check size={11} />当前：{pricingLabel({ mode, amount: Number(amount) })}</>
                            ) : "未设单价"}
                        </div>
                    </div>
                    {config.pricing ? (
                        <button
                            type="button"
                            className="apr-clear"
                            onClick={() => {
                                setAmount("");
                                setApiConfigPricing(config.id, undefined);
                            }}
                        >
                            清除单价
                        </button>
                    ) : null}
                </div>,
                document.body,
            ) : null}
        </div>
    );
}
