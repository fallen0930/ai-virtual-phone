// lib/api-pricing.ts
// 单价快调的写入层。
//
// 坑：快捷面板 / 特调徽章手里拿的是 loadApiConfigs() 的结果，那份配置叠加了
// 「当前模型」覆盖。若把整份 configs 写回，临时模型就被固化进 defaultModel。
// 所以这里只改 pricing 这一个字段，且基于 loadApiConfigsRaw() 的原始数据。

import type { ApiPricing, ApiPricingMode } from "./settings-types";
import { loadApiConfigsRaw, saveApiConfigs } from "./settings-storage";

/** 单价变更广播；快捷面板 / 特调徽章 / 设置页据此刷新 */
export const API_PRICING_UPDATED_EVENT = "api-pricing-updated";

const VALID_MODES: ApiPricingMode[] = ["per_call", "per_1k_tokens", "manual"];

/** 只保留合法字段，金额限制为非负有限数；amount<=0 视为未设单价 */
export function normalizePricing(pricing: ApiPricing | undefined | null): ApiPricing | undefined {
    if (!pricing) return undefined;
    const amount = Number(pricing.amount);
    if (!Number.isFinite(amount) || amount <= 0) return undefined;
    const mode: ApiPricingMode = VALID_MODES.includes(pricing.mode) ? pricing.mode : "per_call";
    return { mode, amount };
}

/**
 * 精准更新某条配置的单价。传 undefined 清除单价。
 * 返回是否真的写入（值没变则不写、不广播，避免界面抖动）。
 */
export function setApiConfigPricing(configId: string, pricing: ApiPricing | undefined): boolean {
    const configs = loadApiConfigsRaw();
    const index = configs.findIndex(c => c.id === configId);
    if (index < 0) return false;

    const nextPricing = normalizePricing(pricing);
    const current = configs[index].pricing;
    const same = (!current && !nextPricing)
        || (current && nextPricing && current.mode === nextPricing.mode && current.amount === nextPricing.amount);
    if (same) return false;

    const next = [...configs];
    next[index] = { ...configs[index], pricing: nextPricing };
    saveApiConfigs(next);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(API_PRICING_UPDATED_EVENT, { detail: { configId, pricing: nextPricing } }));
    }
    return true;
}
