// lib/mixology/craft-paste.ts
// 独家特调 · 把「发给 AI 的制作说明」的成品一次认全。
//
// crafting-guides.ts 里的 13 份委托词早就规定了产出形态：按【框名】逐段输出，
// 或在想法里注明「要 JSON」时产出一份可导入的 JSON。缺的是另一头——编辑器只有逐框
// 输入框，作者拿到成品只能一段段手抄；小卷要把整段成品落库也得拆成十几次工具调用。
// 这里做那个"另一头"：一份文本进来，映射到该类编辑器的全部字段。
//
// 三条纪律：
// ① 框名表与委托词逐字对齐（含【初始认知】↔「对{{user}}的初始认知」这类标签差异）。
//    改了委托词的框名，必须回来改这张表，否则贴进来会静默少一项。
// ② 认不出的【段】不静默丢掉：有正文兜底字段的种类并进兜底框（角色卡→附加设定），
//    没有的（小票/外观/滤网/机括）原样列出来，让作者自己决定贴去哪。
// ③ 只认、不落库。填表单还是保存，由调用方决定。

import {
    MIX_KIND_LABELS,
    normalizeMixConnectorNames,
    parseMixTags,
    type MixFilterRule,
    type MixMaterialKind,
} from "./types";
import { parseJsonWithRepair } from "./json-repair";

export type MixCraftPasteFormat = "sections" | "json";

export type MixCraftExampleTurn = { role: "user" | "char"; text: string };
export type MixCraftTicketVar = { name: string; initial?: string };

/** 一次粘贴能落下的全部字段（键名与材料存储一致，编辑器与小卷各自映射到自己的 state） */
export type MixCraftPasteValues = {
    name?: string;
    charName?: string;
    hook?: string;
    tags?: string[];
    baseInfo?: string;
    personality?: string;
    appearance?: string;
    background?: string;
    worldview?: string;
    cognition?: string;
    relations?: string;
    plot?: string;
    extra?: string;
    openings?: string[];
    examples?: MixCraftExampleTurn[];
    canvas?: string;
    profileMode?: "form" | "freeform";
    profileText?: string;
    worldText?: string;
    userName?: string;
    content?: string;
    contract?: string;
    renderHtml?: string;
    previewRaw?: string;
    vars?: MixCraftTicketVar[];
    css?: string;
    rules?: MixFilterRule[];
    script?: string;
    panelHtml?: string;
    connectors?: string[];
    trusted?: boolean;
};

export type MixCraftPasteResult = {
    format: MixCraftPasteFormat;
    values: MixCraftPasteValues;
    /** 认领到的字段键（按成品里出现的顺序），给摘要用 */
    matched: (keyof MixCraftPasteValues)[];
    /** 没对上任何框、且已并入兜底字段的段落 */
    unknown: { label: string; text: string }[];
    /** unknown 并进了哪个字段；没有兜底字段时为 null（内容只在 unknown 里列着） */
    mergedInto: keyof MixCraftPasteValues | null;
    notes: string[];
};

/** 字段键 → 界面上说人话的名字（粘贴摘要与小卷回执共用） */
export const MIX_CRAFT_FIELD_LABELS: Record<keyof MixCraftPasteValues, string> = {
    name: "名称",
    charName: "角色名",
    hook: "一句话介绍",
    tags: "标签",
    baseInfo: "基础信息",
    personality: "性格",
    appearance: "外貌",
    background: "背景",
    worldview: "世界观",
    cognition: "对{{user}}的初始认知",
    relations: "关系与身份",
    plot: "当前剧情",
    extra: "附加设定",
    openings: "开场白",
    examples: "示例对话",
    canvas: "开场画布",
    profileMode: "资料写法",
    profileText: "角色资料（一框式）",
    worldText: "世界与剧情（一框式）",
    userName: "你的名字",
    content: "正文",
    contract: "输出契约",
    renderHtml: "渲染代码",
    previewRaw: "预览示例数据",
    vars: "要记住的项",
    css: "界面 CSS",
    rules: "清洗规则",
    script: "钩子逻辑",
    panelHtml: "界面代码",
    connectors: "需要的连接器",
    trusted: "运行方式",
};

/** 这些字段是代码，成品里常被 ``` 围栏或缩进裹着 */
const CODE_FIELDS = new Set<string>(["canvas", "renderHtml", "panelHtml", "css", "script"]);

/** 一框式的两个大字段＋开关：九个框的另一种写法，不参与"说半截"式模糊匹配 */
const FREEFORM_KEYS = new Set<keyof MixCraftPasteValues>(["profileText", "worldText", "profileMode"]);

/** 委托词的框名 → 字段键。键在查表前统一走 normLabel，写的时候照委托词原样写即可。 */
const COMMON_BOXES: Record<string, keyof MixCraftPasteValues> = {
    材料名: "name",
    名称: "name",
    一句话介绍: "hook",
    标签: "tags",
};

const KIND_BOXES: Record<MixMaterialKind, Record<string, keyof MixCraftPasteValues | "skip">> = {
    character: {
        角色名: "name",
        基础信息: "baseInfo",
        性格: "personality",
        外貌: "appearance",
        背景: "background",
        世界观: "worldview",
        初始认知: "cognition",
        "对{{user}}的初始认知": "cognition",
        关系与身份: "relations",
        当前剧情: "plot",
        附加设定: "extra",
        开场白: "openings",
        示例对话: "examples",
        开场画布: "canvas",
        画布: "canvas",
    },
    persona: { 你的名字: "userName", 用户人设: "content", 人设正文: "content" },
    preface: { 序言: "content" },
    base: { 扮演总纲: "content", 总纲: "content" },
    flavor: { 文风: "content" },
    glass: { 正文输出要求: "content", 输出要求: "content" },
    strength: { 最高优先级要求: "content" },
    checklist: { 输出格式检查: "content", 核对清单: "content" },
    ticket: {
        输出契约: "contract",
        渲染代码: "renderHtml",
        预览示例数据: "previewRaw",
        建议记住的变量: "vars",
        要记住的项: "vars",
    },
    encore: { 输出契约: "contract", 渲染代码: "renderHtml", 预览示例数据: "previewRaw" },
    garnish: { 外观CSS: "css", 界面CSS: "css", CSS: "css" },
    filter: { 清洗规则: "rules", 规则: "rules" },
    mechanism: {
        钩子逻辑: "script",
        代码: "script",
        界面代码: "panelHtml",
        需要的连接器: "connectors",
        运行方式: "trusted",
        // 委托词让 AI 写这两段，但编辑器没有对应字段：认出来、说明清楚，不算"没认出"
        玩法方案: "skip",
        对白按钮: "skip",
    },
};

/** 认不出框名时，段落并进哪个字段；没有合适正文框的种类不并（列出来给作者看） */const FALLBACK_FIELD: Partial<Record<MixMaterialKind, keyof MixCraftPasteValues>> = {
    character: "extra",
    persona: "content",
    preface: "content",
    base: "content",
    flavor: "content",
    glass: "content",
    strength: "content",
    checklist: "content",
};

/** 框名比对口径：去空白、去括号引号、小写——【 对 {{user}} 的初始认知 】也认 */
function normLabel(text: string): string {
    return text.replace(/[\s\u3000]/g, "").replace(/[{}《》「」『』“”"'`（）()\[\]·]/g, "").toLowerCase();
}

function buildLookup(kind: MixMaterialKind): Map<string, keyof MixCraftPasteValues | "skip"> {
    const map = new Map<string, keyof MixCraftPasteValues | "skip">();
    for (const source of [COMMON_BOXES, KIND_BOXES[kind]]) {
        for (const [label, target] of Object.entries(source)) map.set(normLabel(label), target);
    }
    return map;
}

/** 剥掉 ``` 围栏：整段裹着的取中间，只漏一半的掐那一行 */
function unwrapFence(text: string): string {
    const full = /^\s*```[^\n]*\n([\s\S]*?)\n?\s*```\s*$/.exec(text);
    if (full) return full[1].trim();
    let out = text;
    if (/^\s*```/.test(out)) out = out.replace(/^\s*```[^\n]*\n?/, "");
    if (/```\s*$/.test(out)) out = out.replace(/\n?```\s*$/, "");
    return out.trim();
}

/** AI 常把"没有内容"写成 无 / （无）/ 不需要，这类不算正文 */
function isNone(text: string): boolean {
    const t = text.replace(/[（）()【】\s。]/g, "").toLowerCase();
    return !t || t === "无" || t === "none" || t === "不需要" || t === "没有" || t === "留空" || t === "不涉及";
}

/** 开场白：委托词约定条与条之间用单独一行 --- 分隔（与编辑器的拆法同一口径） */
function splitOpenings(body: string): string[] {
    return body
        .split(/\n\s*(?:-{3,}|—{3,}|＊{3,})\s*\n/)
        .map((o) => o.trim())
        .filter(Boolean);
}

const EXAMPLE_ROLE = /^\s*(?:[-*·]\s*)?(user|char|玩家|角色|助手|assistant|human|u|a)\s*[：:]\s*(.*)$/i;

function parseExamples(body: string): MixCraftExampleTurn[] {
    const turns: MixCraftExampleTurn[] = [];
    for (const line of body.split(/\r?\n/)) {
        const m = EXAMPLE_ROLE.exec(line);
        if (m) {
            const role = /^(char|角色|a|assistant)$/i.test(m[1]) ? "char" : "user";
            turns.push({ role, text: m[2].trim() });
            continue;
        }
        // 不是角色行：接在上一轮正文里（AI 常把一轮写成两三行）
        const last = turns[turns.length - 1];
        if (last && line.trim()) last.text = `${last.text}\n${line.trim()}`;
    }
    return turns.filter((t) => t.text.trim());
}

const VAR_LINE = /^\s*(?:[-*·]|\d+[.)、])?\s*([^：:=]{1,20}?)\s*(?:[：:=]\s*(.+))?$/;

function parseVars(body: string): MixCraftTicketVar[] {
    const out: MixCraftTicketVar[] = [];
    for (const line of body.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const m = VAR_LINE.exec(line);
        if (!m) continue;
        const name = (m[1] ?? "").replace(/[`"'“”「」]/g, "").trim();
        if (!name || /[。！？]/.test(name)) continue;
        const initial = (m[2] ?? "").replace(/[`"'“”]/g, "").trim();
        if (out.some((v) => v.name === name)) continue;
        out.push(initial ? { name, initial } : { name });
    }
    return out;
}

/** 滤网一条：委托词要求「查找 → 替换 → 模式 → 说明」四个槽，用 → 隔开 */
function parseRules(body: string): { rules: MixFilterRule[]; skipped: number } {
    const rules: MixFilterRule[] = [];
    let skipped = 0;
    for (const line of body.split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (!/[→>]/.test(line)) { skipped += 1; continue; }
        const parts = line.split(/\s*(?:→|->|=>)\s*/).map((p) => p.trim());
        const find = (parts[0] ?? "").replace(/^[>\-*\s]+/, "").replace(/^`+|`+$/g, "").replace(/^["'“”]|["'“”]$/g, "").trim();
        if (!find) { skipped += 1; continue; }
        const rawReplace = (parts[1] ?? "").replace(/^`+|`+$/g, "").trim();
        const replace = /^(（删除）|删除|（空）|空|无|null)$/i.test(rawReplace) ? "" : rawReplace;
        const modeText = `${parts[2] ?? ""}${parts[3] ?? ""}`;
        const mode: MixFilterRule["mode"] = /上下文|context/i.test(modeText) ? "context" : "display";
        rules.push({ find, replace, mode });
    }
    return { rules, skipped };
}

/** 正文类字段：整段照收，只剥围栏 */
function prose(body: string): string | undefined {
    const text = unwrapFence(body).trim();
    return text && !isNone(text) ? text : undefined;
}

/** 代码类字段：剥围栏后原样保留（缩进与空行是版面的一部分，不压） */
function code(body: string): string | undefined {
    const text = unwrapFence(body).trim();
    return text && !isNone(text) ? text : undefined;
}

function firstName(body: string): string | undefined {
    const line = unwrapFence(body).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (!line) return undefined;
    const name = line.replace(/[。；;]+$/, "").replace(/^[《【]|》】$/g, "").trim();
    return name && !isNone(name) ? name.slice(0, 40) : undefined;
}

function firstLine(body: string): string | undefined {
    const text = unwrapFence(body).replace(/\s+/g, " ").trim();
    return text && !isNone(text) ? text : undefined;
}

/** 按字段键把一段正文换算成该落库的形状；返回 undefined 表示这段是空的，不覆盖 */
function applySection(kind: MixMaterialKind, target: keyof MixCraftPasteValues, body: string, values: MixCraftPasteValues): boolean {
    switch (target) {
        case "name": {
            const name = firstName(body);
            if (!name) return false;
            values.name = name;
            if (kind === "character") values.charName = name;
            return true;
        }
        case "hook": {
            const hook = firstLine(body);
            if (!hook) return false;
            values.hook = hook;
            return true;
        }
        case "tags": {
            const tags = parseMixTags(unwrapFence(body));
            if (!tags.length) return false;
            values.tags = tags;
            return true;
        }
        case "openings": {
            const openings = splitOpenings(unwrapFence(body));
            if (!openings.length) return false;
            values.openings = openings;
            return true;
        }
        case "examples": {
            const examples = parseExamples(unwrapFence(body));
            if (!examples.length) return false;
            values.examples = examples;
            return true;
        }
        case "vars": {
            const vars = parseVars(unwrapFence(body));
            if (!vars.length) return false;
            values.vars = vars;
            return true;
        }
        case "rules": {
            const { rules } = parseRules(unwrapFence(body));
            if (!rules.length) return false;
            values.rules = rules;
            return true;
        }
        case "connectors": {
            const text = unwrapFence(body);
            if (isNone(text)) {
                values.connectors = [];
                return true;
            }
            const names = normalizeMixConnectorNames(text.split(/[,，、|｜\s]+/));
            values.connectors = names;
            return names.length > 0;
        }
        case "trusted": {
            if (/信任/.test(body)) values.trusted = true;
            else if (/沙盒|默认/.test(body)) values.trusted = false;
            else return false;
            return true;
        }
        case "canvas":
        case "renderHtml":
        case "panelHtml":
        case "css":
        case "script": {
            const text = code(body);
            if (!text) return false;
            values[target] = text as never;
            return true;
        }
        default: {
            const text = prose(body);
            if (!text) return false;
            values[target] = text as never;
            return true;
        }
    }
}

// ── 分段（【框名】）输入 ─────────────────────────────

/** 框名要短、不带句读——开场白里的「【便利店 · 打烊前十分钟】」是场景行，不是框 */
function looksLikeBoxLabel(label: string): boolean {
    const clean = label.trim();
    if (!clean || clean.length > 8) return false;
    if (/\s/.test(clean)) return false;
    return !/[。！？；，、,.:：;…]/.test(clean);
}

const BOX_MARKER = /^\s*(?:[-*>#]+\s*)?(?:\*\*)?\s*【\s*([^】]{1,24})\s*】\s*(?:\*\*)?\s*(.*)$/;

function parseSections(kind: MixMaterialKind, raw: string): MixCraftPasteResult {
    const lookup = buildLookup(kind);
    const notes: string[] = [];
    const values: MixCraftPasteValues = {};
    const matched: (keyof MixCraftPasteValues)[] = [];
    const skippedLabels: string[] = [];

    type Section = { label: string; target: keyof MixCraftPasteValues | "unknown"; lines: string[] };
    const sections: Section[] = [];
    const preamble: string[] = [];
    let current: Section | null = null;

    for (const line of raw.split(/\r?\n/)) {
        const m = BOX_MARKER.exec(line);
        if (m) {
            const label = m[1].trim();
            const target = lookup.get(normLabel(label));
            if (target === "skip") {
                skippedLabels.push(label);
                current = null;
                continue;
            }
            if (target) {
                current = { label, target, lines: [m[2] ?? ""] };
                sections.push(current);
                continue;
            }
            // 开场白/示例对话正文里的【】是场景行，不能当框
            if (current && (current.target === "openings" || current.target === "examples")) {
                current.lines.push(line);
                continue;
            }
            if (looksLikeBoxLabel(label)) {
                current = { label, target: "unknown", lines: [m[2] ?? ""] };
                sections.push(current);
                continue;
            }
        }
        if (current) current.lines.push(line);
        else preamble.push(line);
    }

    const unknown: { label: string; text: string }[] = [];
    for (const section of sections) {
        const body = section.lines.join("\n");
        if (section.target === "unknown") {
            const text = prose(body) ?? "";
            if (text) unknown.push({ label: section.label, text });
            continue;
        }
        if (applySection(kind, section.target, body, values) && !matched.includes(section.target)) {
            matched.push(section.target);
        }
    }

    let mergedInto: keyof MixCraftPasteValues | null = null;
    const fallback = FALLBACK_FIELD[kind];
    if (unknown.length && fallback) {
        mergedInto = fallback;
        const block = unknown.map((u) => `### ${u.label}\n${u.text}`).join("\n\n");
        const before = typeof values[fallback] === "string" ? (values[fallback] as string) : "";
        values[fallback] = (before ? `${before}\n\n${block}` : block) as never;
        if (!matched.includes(fallback)) matched.push(fallback);
    }

    if (skippedLabels.length) {
        notes.push(`「${skippedLabels.join("、")}」是写给你自己看的设计说明，编辑器没有对应字段，未填入。`);
    }
    const lead = preamble.join("\n").trim();
    if (lead.length >= 20) notes.push(`开头有 ${lead.length} 字没落在任何框里（AI 的客套话？已忽略）。`);
    if (!matched.length && !unknown.length) {
        notes.push("没认出任何一个框。整段贴进来就行——照制作说明的【框名】分段，或注明「要 JSON」让 AI 给一份 JSON。");
    }

    return { format: "sections", values, matched, unknown, mergedInto, notes };
}

// ── JSON 输入 ────────────────────────────────────────

const PASTE_KEYS = Object.keys(MIX_CRAFT_FIELD_LABELS) as (keyof MixCraftPasteValues)[];

function asStringList(value: unknown): string[] | undefined {
    if (Array.isArray(value)) {
        const list = value.filter((v): v is string => typeof v === "string" && Boolean(v.trim())).map((v) => v.trim());
        return list.length ? list : undefined;
    }
    if (typeof value === "string" && value.trim()) return splitOpenings(value);
    return undefined;
}

function parseFromJson(kind: MixMaterialKind, parsed: unknown): MixCraftPasteResult | null {
    const items: unknown[] = [];
    const collect = (value: unknown) => {
        if (Array.isArray(value)) {
            value.forEach(collect);
            return;
        }
        if (value && typeof value === "object") items.push(value);
    };
    collect(parsed);
    const records = items.filter((item) => {
        const record = item as Record<string, unknown>;
        return typeof record.name === "string" || typeof record.kind === "string" || typeof record.content === "string";
    });
    if (!records.length) return null;

    const typed = records.filter((item) => (item as Record<string, unknown>).kind === kind);
    const untyped = records.filter((item) => !(item as Record<string, unknown>).kind);
    const record = (typed[0] ?? untyped[0]) as Record<string, unknown> | undefined;
    if (!record) {
        const found = (records[0] as Record<string, unknown>).kind;
        return {
            format: "json",
            values: {},
            matched: [],
            unknown: [],
            mergedInto: null,
            notes: [`这份 JSON 的种类是「${(MIX_KIND_LABELS as Record<string, string>)[String(found)] ?? String(found)}」，与当前在编的「${MIX_KIND_LABELS[kind]}」不符，没有填入。`],
        };
    }

    const values: MixCraftPasteValues = {};
    const matched: (keyof MixCraftPasteValues)[] = [];
    for (const key of PASTE_KEYS) {
        const raw = record[key];
        if (raw === undefined || raw === null) continue;
        switch (key) {
            case "tags": {
                const tags = Array.isArray(raw) ? raw.map(String) : [String(raw)];
                const list = parseMixTags(tags.join("、"));
                if (list.length) { values.tags = list; matched.push("tags"); }
                break;
            }
            case "openings": {
                const list = asStringList(raw);
                if (list?.length) { values.openings = list; matched.push("openings"); }
                break;
            }
            case "examples": {
                if (Array.isArray(raw)) {
                    const turns = raw
                        .map((item) => {
                            const e = (item ?? {}) as Record<string, unknown>;
                            const role = /^(char|assistant|角色|ai)$/i.test(String(e.role ?? "")) ? "char" : "user";
                            return { role: role as "user" | "char", text: String(e.text ?? "").trim() };
                        })
                        .filter((e) => e.text);
                    if (turns.length) { values.examples = turns; matched.push("examples"); }
                } else if (typeof raw === "string" && raw.trim()) {
                    const turns = parseExamples(raw);
                    if (turns.length) { values.examples = turns; matched.push("examples"); }
                }
                break;
            }
            case "vars": {
                if (Array.isArray(raw)) {
                    const list = raw
                        .map((item) => {
                            const v = (typeof item === "string" ? { name: item } : (item ?? {})) as Record<string, unknown>;
                            const name = String(v.name ?? "").trim();
                            const initial = String(v.initial ?? "").trim();
                            return name ? (initial ? { name, initial } : { name }) : null;
                        })
                        .filter((v): v is MixCraftTicketVar => Boolean(v));
                    if (list.length) { values.vars = list; matched.push("vars"); }
                } else if (typeof raw === "string" && raw.trim()) {
                    const list = parseVars(raw);
                    if (list.length) { values.vars = list; matched.push("vars"); }
                }
                break;
            }
            case "rules": {
                if (Array.isArray(raw)) {
                    const list: MixFilterRule[] = raw
                        .map((item) => {
                            const r = (item ?? {}) as Record<string, unknown>;
                            const find = String(r.find ?? "").trim();
                            if (!find) return null;
                            return { find, replace: String(r.replace ?? ""), mode: r.mode === "context" ? "context" as const : "display" as const };
                        })
                        .filter((r): r is MixFilterRule => Boolean(r));
                    if (list.length) { values.rules = list; matched.push("rules"); }
                } else if (typeof raw === "string" && raw.trim()) {
                    const { rules } = parseRules(raw);
                    if (rules.length) { values.rules = rules; matched.push("rules"); }
                }
                break;
            }
            case "connectors": {
                const names = normalizeMixConnectorNames(Array.isArray(raw) ? raw.map(String).join(",") : String(raw));
                values.connectors = names;
                matched.push("connectors");
                break;
            }
            case "trusted": {
                values.trusted = raw === true || /信任/.test(String(raw));
                matched.push("trusted");
                break;
            }
            case "profileMode": {
                if (raw === "freeform" || raw === "form") { values.profileMode = raw; matched.push("profileMode"); }
                break;
            }
            default: {
                const text = typeof raw === "string" ? raw.trim() : "";
                if (!text) break;
                values[key] = (CODE_FIELDS.has(key) ? unwrapFence(text) : text) as never;
                matched.push(key);
            }
        }
    }

    if (kind === "character" && values.charName && !values.name) {
        values.name = values.charName;
        matched.unshift("name");
    }
    if (kind === "character" && values.name && !values.charName) {
        values.charName = values.name;
        matched.push("charName");
    }

    const notes: string[] = [];
    if (!matched.length) notes.push("这段 JSON 里没有能认出的字段。");
    return { format: "json", values, matched, unknown: [], mergedInto: null, notes };
}

/**
 * 一次粘贴的总入口：先试 JSON（委托词的「要 JSON」口令），再退回【框名】分段。
 * 纯函数，不碰存储也不碰 DOM——编辑器填表单、小卷落库都调这一个。
 */
export function parseMixCraftOutput(kind: MixMaterialKind, raw: string): MixCraftPasteResult {
    const text = (raw ?? "").trim();
    if (!text) {
        return { format: "sections", values: {}, matched: [], unknown: [], mergedInto: null, notes: ["先贴内容再点填进表单。"] };
    }
    const attempt = parseJsonWithRepair(text);
    if (attempt.ok) {
        const fromJson = parseFromJson(kind, attempt.value);
        if (fromJson) return fromJson;
    }
    return parseSections(kind, text);
}

/** 摘要一行话：填了哪几项、哪几段没对上 */export function describeMixCraftPaste(result: MixCraftPasteResult): string {
    const parts: string[] = [];
    if (result.matched.length) {
        parts.push(`已填 ${result.matched.length} 项：${result.matched.map((k) => MIX_CRAFT_FIELD_LABELS[k]).join("、")}`);
    }
    if (result.unknown.length) {
        parts.push(result.mergedInto
            ? `${result.unknown.length} 段没对上框（${result.unknown.map((u) => u.label).join("、")}），已并入「${MIX_CRAFT_FIELD_LABELS[result.mergedInto]}」`
            : `${result.unknown.length} 段没对上框（${result.unknown.map((u) => u.label).join("、")}），未填入`);
    }
    if (!parts.length) parts.push("没认出任何可填的框");
    return [...parts, ...result.notes].join("；");
}

// ── 单个框名 → 字段键（小卷「改材料片段」的 field 用）──────────
// 委托词、制作说明、界面全都讲中文框名，而工具的 field 以前只吃英文路径：
// 模型写 field:"初始认知" 必被判成「不是可编辑字段」，然后整张字段地图重吐一遍让它自己找。
// 同一张表在这里补齐——中文框名、口语半截说法、带序号的「开场白2」都能落到字段键，
// 与 parseMixCraftOutput 用的是同一批别名，不会出现"贴认得、单改不认得"。

/** 委托词没写、但作者和小卷会这么叫的说法（只在各自种类内生效） */
const EXTRA_BOXES: Record<MixMaterialKind, Record<string, keyof MixCraftPasteValues | "skip">> = {
    character: { 角色资料: "profileText", 世界与剧情: "worldText", 资料写法: "profileMode", 九框: "profileMode" },
    persona: { 正文: "content", 人设: "content" },
    preface: { 正文: "content" },
    base: { 正文: "content" },
    flavor: { 正文: "content" },
    glass: { 正文: "content", 输出要求: "content" },
    strength: { 正文: "content" },
    checklist: { 正文: "content" },
    ticket: { 变量: "vars", 状态栏: "contract" },
    encore: { 变量: "vars" },
    garnish: { 正文: "css", 外观: "css", 样式: "css" },
    filter: { 规则: "rules" },
    mechanism: { 逻辑: "script", 界面: "panelHtml" },
};

/** 这一类材料能用 field 指到的字段（决定候选、也挡住"别类的框串过来"） */
function allowedFieldKeys(kind: MixMaterialKind): (keyof MixCraftPasteValues)[] {
    const keys = new Set<keyof MixCraftPasteValues>();
    for (const source of [COMMON_BOXES, KIND_BOXES[kind], EXTRA_BOXES[kind]]) {
        for (const target of Object.values(source)) if (target !== "skip") keys.add(target);
    }
    return [...keys];
}

export type MixCraftFieldCandidate = { key: keyof MixCraftPasteValues; label: string };

export type MixCraftFieldMatch =
    | { ok: true; key: keyof MixCraftPasteValues; label: string; index?: number }
    | { ok: false; reason: "ambiguous" | "unknown"; candidates: MixCraftFieldCandidate[]; available: MixCraftFieldCandidate[] };

/** 每个字段在这类材料下的全部叫法：委托词框名 + 界面标签 + 口语别名 */
function fieldAliases(kind: MixMaterialKind): Map<keyof MixCraftPasteValues, string[]> {
    const map = new Map<keyof MixCraftPasteValues, string[]>();
    const add = (key: keyof MixCraftPasteValues, label: string) => {
        const list = map.get(key) ?? [];
        list.push(normLabel(label));
        map.set(key, list);
    };
    for (const key of allowedFieldKeys(kind)) {
        add(key, MIX_CRAFT_FIELD_LABELS[key]);
        add(key, key);
    }
    for (const source of [COMMON_BOXES, KIND_BOXES[kind], EXTRA_BOXES[kind]]) {
        for (const [label, target] of Object.entries(source)) {
            if (target === "skip") continue;
            add(target as keyof MixCraftPasteValues, label);
        }
    }
    return map;
}

/** 「开场白2」「openings.0」这类带序号的说法：折成 (去序号的框名, 下标) */
function splitFieldIndex(raw: string): { label: string; index?: number } {
    const dotted = /^([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*(\d+)/.exec(raw.trim());
    if (dotted) return { label: dotted[1], index: Number(dotted[2]) };
    const numbered = /^(.*?)(?:第\s*)?(\d+)\s*(?:条|个|号|段|轮|期)?[】]?\s*$/.exec(raw.trim());
    if (numbered && numbered[1].trim() && !/[.{}]/.test(numbered[1])) {
        return { label: numbered[1].trim(), index: Number(numbered[2]) - 1 };
    }
    return { label: raw };
}

/**
 * 把作者/小卷写的任意框名落到字段键。
 * 口径：委托词点名的框名优先（哪怕它同时是别的框的子串）；只有一种可能才认，
 * 说得宽（如「开场」既是开场白又是开场画布）就回候选让它自己选，绝不猜。
 */
export function resolveMixCraftField(kind: MixMaterialKind, raw: string): MixCraftFieldMatch {
    const source = String(raw ?? "").trim();
    const available = allowedFieldKeys(kind).map((key) => ({ key, label: MIX_CRAFT_FIELD_LABELS[key] }));
    if (!source) return { ok: false, reason: "unknown", candidates: [], available };

    const { label: bareLabel, index } = splitFieldIndex(source);
    const n = normLabel(bareLabel);
    const aliases = fieldAliases(kind);
    if (!n) return { ok: false, reason: "unknown", candidates: [], available };

    const hitOf = (key: keyof MixCraftPasteValues) => ({ key, label: MIX_CRAFT_FIELD_LABELS[key], ...(index !== undefined ? { index } : {}) });

    // ① 框名逐字对上委托词/标签/别名（【初始认知】＝cognition）
    for (const [key, list] of aliases) {
        if (list.includes(n)) return { ok: true, ...hitOf(key) };
    }
    // ② 只有一种可能的包含关系（「认知」→ 对{{user}}的初始认知）
    //    一框式的两个大字段不参与"说半截"匹配：它们是九个框的另一种写法，
    //    「剧情」「资料」这种半截话该落到具体框上，说全「世界与剧情」才认它们。
    const fuzzy = new Set<keyof MixCraftPasteValues>();
    for (const [key, list] of aliases) {
        if (FREEFORM_KEYS.has(key)) continue;
        if (list.some((alias) => alias.length >= 2 && (n.includes(alias) || alias.includes(n)))) fuzzy.add(key);
    }
    if (fuzzy.size === 1) return { ok: true, ...hitOf([...fuzzy][0]) };
    if (fuzzy.size > 1) {
        return { ok: false, reason: "ambiguous", candidates: [...fuzzy].map((key) => ({ key, label: MIX_CRAFT_FIELD_LABELS[key] })), available };
    }
    return { ok: false, reason: "unknown", candidates: [], available };
}
