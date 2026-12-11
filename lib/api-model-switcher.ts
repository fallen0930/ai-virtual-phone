// lib/api-model-switcher.ts
// 「一个 key 多个模型」快捷切换的核心层。
//
// 设计要点：绝不改 ApiConfig.defaultModel。设置页编辑、API 分组移动、导入导出都基于
// defaultModel 读写，如果把临时选择写进去，用户切一次模型就等于永久改了那条配置。
// 这里把「当前选中的模型」单独按 configId 存，读取配置时再叠加上去。

import type { ApiConfig } from "./settings-types";

// 刻意不 import api-helpers：那条链会经 api-accounts 回到 settings-storage，形成循环。
// 这里只用到基础地址解析，按同一份映射内联（改动 api-helpers 时记得同步）。
function resolveBaseUrl(config: { provider: string; baseUrl?: string }): string {
    if (config.baseUrl) return config.baseUrl;
    switch (config.provider) {
        case "OpenAI": return "https://api.openai.com/v1";
        case "Anthropic": return "https://api.anthropic.com/v1";
        case "Google": return "https://generativelanguage.googleapis.com/v1beta";
        case "DeepSeek": return "https://api.deepseek.com/v1";
        case "Groq": return "https://api.groq.com/openai/v1";
        case "OpenRouter": return "https://openrouter.ai/api/v1";
        case "Moonshot": return "https://api.moonshot.cn/v1";
        case "Zhipu": return "https://open.bigmodel.cn/api/paas/v4";
        case "SiliconFlow": return "https://api.siliconflow.cn/v1";
        case "TogetherAI": return "https://api.together.xyz/v1";
        default: return "";
    }
}

/** 切换后派发，特调徽章 / 快捷面板 / 聊天胶囊据此刷新 */
export const API_MODEL_SWITCHED_EVENT = "api-model-switched";

const ACTIVE_KEY = "ai_phone_api_active_models_v1";
const CACHE_KEY = "ai_phone_api_model_cache_v1";

type ActiveMap = Record<string, string>;
type CacheEntry = { models: string[]; fingerprint: string; fetchedAt: number };
type CacheMap = Record<string, CacheEntry>;

// 内存镜像：localStorage 被禁用/写满时，至少本次会话内切换仍然有效
let activeMemory: ActiveMap | null = null;
let cacheMemory: CacheMap | null = null;

function readStore<T extends object>(key: string): T {
    if (typeof window === "undefined") return {} as T;
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return {} as T;
        const parsed = JSON.parse(raw) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : {} as T;
    } catch {
        return {} as T;
    }
}

function writeStore(key: string, value: object): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* 隐私模式 / 配额满：内存态照常工作，只是刷新页面后丢失 */
    }
}

function loadActive(): ActiveMap {
    if (!activeMemory) activeMemory = readStore<ActiveMap>(ACTIVE_KEY);
    return activeMemory;
}

function loadCache(): CacheMap {
    if (!cacheMemory) cacheMemory = readStore<CacheMap>(CACHE_KEY);
    return cacheMemory;
}

/** 当前是否被模型覆盖（用于显示「恢复默认」） */
export function getActiveModel(configId: string): string | undefined {
    return loadActive()[configId];
}

export function getAllActiveModels(): Record<string, string> {
    return { ...loadActive() };
}

/**
 * 切换模型。传 undefined / 空串 = 恢复该 key 的默认模型。
 * 同一次点击里派发事件，UI 立刻刷新，不必等下一次绑定变更。
 */
export function setActiveModel(configId: string, model: string | undefined): void {
    const next = { ...loadActive() };
    const trimmed = model?.trim();
    if (trimmed) next[configId] = trimmed;
    else delete next[configId];
    activeMemory = next;
    writeStore(ACTIVE_KEY, next);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(API_MODEL_SWITCHED_EVENT, { detail: { configId, model: trimmed } }));
    }
}

/** 把叠加了「当前模型」的配置返回给调用方。未切换时原样返回（保持引用稳定）。 */
export function applyModelOverride(config: ApiConfig): ApiConfig {
    const active = getActiveModel(config.id);
    if (!active || active === config.defaultModel) return config;
    return { ...config, defaultModel: active };
}

/**
 * 模型名排序（2026-12-08）。
 *
 * 站方 `/models` 返回的顺序基本是它自己内部的 id 序，中转站更是想到什么排什么，
 * 她在几十条里找一个模型只能靠滚动。所以排序落在**取数层**：快捷面板与设置页
 * 共用这一份口径，以后再加入口也不会又长歪。
 *
 * 规则：自然序（gpt-2 在 gpt-10 前面）、大小写不敏感、去重、不动调用方的数组。
 * 带中括号前缀的中转站名字（"[AIS][次][0.03] claude-sonnet-4"）会先按前缀聚成一族，
 * 族内再按模型名排——同一家族的摆在一起才看得清。
 *
 * 为什么手写比较而不是 Intl.Collator：Collator 的结果跟着运行环境 locale 变
 * （开发机 Node 解析成 zh-CN，手机 WebView 又是另一套），同一份数据在两端排出两个
 * 顺序就等于没排。这里按"数字块比大小、其余按码点比"自己实现，任何设备结果一致。
 */
function compareModelIds(a: string, b: string): number {
    const left = a.toLowerCase();
    const right = b.toLowerCase();
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
        const lDigit = left[i] >= "0" && left[i] <= "9";
        const rDigit = right[j] >= "0" && right[j] <= "9";
        if (lDigit && rDigit) {
            // 连续数字当成一个数比：gpt-2 排在 gpt-10 前面
            let ie = i;
            let je = j;
            while (ie < left.length && left[ie] >= "0" && left[ie] <= "9") ie++;
            while (je < right.length && right[je] >= "0" && right[je] <= "9") je++;
            const ln = Number(left.slice(i, ie));
            const rn = Number(right.slice(j, je));
            if (ln !== rn) return ln - rn;
            i = ie;
            j = je;
            continue;
        }
        if (lDigit !== rDigit) {
            // 一边是数字一边不是：数字段先（gpt-1 排在 gpt-o 前面）
            return lDigit ? -1 : 1;
        }
        const lc = left[i];
        const rc = right[j];
        if (lc !== rc) return lc < rc ? -1 : 1;
        i++;
        j++;
    }
    // 前缀相同，短的在前
    return (left.length - i) - (right.length - j);
}

export function sortModelIds(models: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of models ?? []) {
        if (typeof raw !== "string") continue;
        const model = raw.trim();
        if (!model || seen.has(model)) continue;
        seen.add(model);
        out.push(model);
    }
    return out.sort(compareModelIds);
}

/**
 * 触发器上显示的那一小截模型名。
 *
 * 以前快捷面板写死 15 个字符，中转站的名字开头全是 "[AIS][次][0.03] " 这种前缀，
 * 15 个字符被前缀吃光，真正有辨识度的部分一个字都看不见。行布局改成两行之后
 * 模型这一列能拿到整行宽度，上限放宽到 26；设置页里空间更大，给到 40。
 * 徽章那颗还是窄的，保持 19 不撑破悬浮球。
 */
export type ModelLabelVariant = "row" | "badge" | "form";
const TRIGGER_LIMITS: Record<ModelLabelVariant, number> = { row: 26, badge: 19, form: 40 };

export function modelTriggerLabel(model: string | null | undefined, variant: ModelLabelVariant = "row"): string {
    const text = typeof model === "string" ? model.trim() : "";
    if (!text) return "选模型";
    const limit = TRIGGER_LIMITS[variant] ?? 26;
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** key / 地址变了就重新拉，避免把上一个站点的模型列表套到新站上 */
export function configFingerprint(config: ApiConfig): string {
    return `${config.provider}|${config.baseUrl ?? ""}|${config.apiKey.slice(-6)}`;
}

export function getCachedModels(configId: string, fingerprint: string): string[] | undefined {
    const entry = loadCache()[configId];
    if (!entry || entry.fingerprint !== fingerprint || !Array.isArray(entry.models)) return undefined;
    // 老缓存里可能还是站方原序，读的时候按同一口径排一遍
    return sortModelIds(entry.models);
}

export function clearCachedModels(configId: string): void {
    const next = { ...loadCache() };
    delete next[configId];
    cacheMemory = next;
    writeStore(CACHE_KEY, next);
}

/**
 * 拉取该 key 可用的模型列表。与设置页 api-settings.tsx 的 fetchModels 同一套解析规则：
 * Gemini 原生走 ?key= + models[].name，OpenAI 兼容走 Bearer + data[].id。
 * 结果按 configId + 指纹缓存，切换时不用每次都打 /models。
 */
export async function fetchModelsForConfig(
    config: ApiConfig,
    options?: { force?: boolean; signal?: AbortSignal },
): Promise<string[]> {
    const fingerprint = configFingerprint(config);
    if (!options?.force) {
        const cached = getCachedModels(config.id, fingerprint);
        if (cached) return cached;
    }

    const baseUrl = resolveBaseUrl(config);
    if (!baseUrl) throw new Error("缺少 Base URL");
    if (!config.apiKey) throw new Error("缺少 API Key");

    const isGoogleNative = config.provider === "Google";
    // 用户常把完整端点填进 Base URL（如 .../v1/chat/completions），拼 /models 前剥掉
    const modelsBase = baseUrl
        .replace(/\/$/, "")
        .replace(/\/(chat\/completions|completions|embeddings|messages)$/i, "");
    const modelsUrl = /\/models$/i.test(modelsBase) ? modelsBase : `${modelsBase}/models`;
    const url = isGoogleNative
        ? `${modelsUrl}?key=${encodeURIComponent(config.apiKey)}`
        : modelsUrl;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (!isGoogleNative) headers["Authorization"] = `Bearer ${config.apiKey}`;

    const response = await fetch(url, { method: "GET", headers, signal: options?.signal });
    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData?.error?.message || `HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    let models: string[] = [];
    if (isGoogleNative && Array.isArray(data?.models)) {
        models = data.models
            .map((m: { name?: string }) => (m.name || "").replace(/^models\//, ""))
            .filter(Boolean);
    } else if (Array.isArray(data?.data)) {
        models = data.data.map((m: { id?: string }) => m.id).filter(Boolean);
    } else {
        throw new Error("返回数据格式不符合预期");
    }

    // 顺序在取数这一步就定下来（缓存里存的也是排好序的那份）
    const next = { ...loadCache() };
    next[config.id] = { models: sortModelIds(models), fingerprint, fetchedAt: Date.now() };
    cacheMemory = next;
    writeStore(CACHE_KEY, next);
    return next[config.id].models;
}
