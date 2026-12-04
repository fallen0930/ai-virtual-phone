/**
 * 模型名里的价格识别 —— 新建/编辑 API 方案时的两点自动化。
 *
 * 组件（settings/api-settings.tsx）只调用这里的函数，判断口径不散落在 JSX 里。
 *
 * 为什么敢从名字里认价格：中转站常把价格直接写进模型名（形如 `xx-xx-0.01`），
 * 每次新建都要从头手打单价很烦。但模型名里天然全是数字
 * （gpt-4o / claude-3-5-sonnet / qwen2.5-72b / -0806），所以规则必须收紧到
 * 「只有长得像价格的小数才认」，宁可漏认也不误填 —— 认错的单价会算错账。
 *
 * 已知限制（有意不处理）：只认小于 1 的小数，所以 1.5、2 这类「每 1K token」价
 * 认不出来，仍需手填；放宽阈值会把 gpt-4.5、deepseek-v3.2 这种版本号当价格。
 */
import { determineBaseUrl } from "./api-helpers";
import type { ApiConfig, ApiPricing } from "./settings-types";

/** 价格上限（不含）：小于 1 才当价格，见文件头的已知限制 */
const PRICE_MAX_EXCLUSIVE = 1;

/** 小数左边允许的分隔符与货币前缀；字母或数字贴在小数左边一律视为版本号 */
const LEFT_DELIMITERS = new Set([
    " ", "\t", "\n", "-", "_", ":", "：", "|", "/", "(", ")", "[", "]",
    "【", "】", "（", "）", "<", ">", ",", "，", "$", "¥", "€", "×", "*", "#",
]);

/** 小数右边允许直接跟着的计费单位，用于 `0.5x` / `0.01元` / `0.01/1m` / `0.01/次` */
const UNIT_TAIL_RE = /^\s*(?:[×xX*\$¥€]|美元|美刀|美分|元|角|分|倍|cny|usd|\/\s*(?:1\s*[kKmM]|千\s*token|万\s*token|tokens?|tk|次|条))/;

/** 名字里所有「带小数点的数字」候选位置 */
const DECIMAL_RE = /\d+\.\d+|\.\d+/g;

/** 价格出现在末尾、被括号包住、或紧跟冒号时才算价格 */
const OPEN_BRACKETS = new Set(["(", "【", "［", "（", "["]);
const CLOSE_BRACKETS = new Set([")", "】", "］", "）", "]"]);
const COLONS = new Set([":", "："]);

/** 去掉尾巴上的计费单位，剩下的部分里不能再有字母或数字 */
function isTrailingPosition(rest: string): boolean {
    let tail = rest;
    // 连续单位（如 `0.01元/次`）最多剥两层，够用了
    for (let i = 0; i < 2; i += 1) {
        const matched = tail.match(UNIT_TAIL_RE);
        if (!matched) break;
        tail = tail.slice(matched[0].length);
    }
    return !/[A-Za-z0-9]/.test(tail);
}

/** 括号对包裹，或冒号后面 */
function isDelimitedPosition(name: string, start: number, end: number): boolean {
    const left = name[start - 1];
    const right = name[end];
    if (left !== undefined && COLONS.has(left)) return true;
    if (left !== undefined && OPEN_BRACKETS.has(left) && right !== undefined && CLOSE_BRACKETS.has(right)) return true;
    return false;
}

/**
 * 从模型名里认出单价（额度），认不出返回 null。
 * 多处命中时取**最后一个**：`claude 0.01/0.03` 这种进出价写法里，取的是输出价。
 */
export function extractPriceHint(name: string | undefined | null): number | null {
    if (!name) return null;
    let hint: number | null = null;
    for (const matched of name.matchAll(DECIMAL_RE)) {
        const start = matched.index ?? 0;
        const end = start + matched[0].length;
        const left = name[start - 1];
        // 字母/数字紧贴小数左边 → qwen2.5、llama3.1 这类版本号，跳过
        const leftOk = start === 0 || (left !== undefined && LEFT_DELIMITERS.has(left));
        if (!leftOk) continue;
        const value = Number(matched[0]);
        if (!Number.isFinite(value) || value <= 0 || value >= PRICE_MAX_EXCLUSIVE) continue;
        if (!isTrailingPosition(name.slice(end)) && !isDelimitedPosition(name, start, end)) continue;
        hint = value;
    }
    return hint;
}

/**
 * 选中某个模型后该写回配置的字段：只动单价数字，**计价方式保持她当前选择不变**。
 * 认不出价格返回 null，调用方就只写模型名、不碰计价。
 */
export function priceHintPatch(
    modelName: string | undefined | null,
    currentPricing?: ApiPricing,
): { pricing: ApiPricing } | null {
    const hint = extractPriceHint(modelName);
    if (hint === null) return null;
    return {
        pricing: {
            mode: currentPricing?.mode || "per_call",
            amount: hint,
        },
    };
}

/**
 * 打开新建配置弹窗时要不要自动拉一次模型列表。
 * 地址定不下来或没填 Key 就返回 false：这种时候拉了必然失败，
 * 静默跳过比弹一条「拉取失败」更好看。
 */
export function shouldAutoFetchModels(
    config: Pick<ApiConfig, "provider" | "apiKey"> & { baseUrl?: string },
): boolean {
    if (!config.apiKey || !config.apiKey.trim()) return false;
    return Boolean(determineBaseUrl(config));
}
