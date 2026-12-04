/**
 * 聊天气泡里「嵌入块」的取词策略。
 *
 * 背景：`.chat-markdown>*`（styles/animations.css）给代码块、表格加了横向滚动，
 * ```html 卡片自己带内滚——它们看起来是一个个「能滑的文本框」，但复制入口只有长按
 * 菜单里那一个「复制」，复制的是整条消息原文。这里负责把「这一块」变成该复制的文本。
 *
 * 两套归一规则刻意不同，别合并：
 * - 代码块 / 表格是她当内容看的（诗、信、剧本、数值表），中间空行与缩进都是内容；
 * - AI 生成的 HTML 卡片里换行是排版产物，不压掉会复制出一堆空行。
 */

/** 复制成功后对勾停留时长；必须有限，否则按钮卡在「已复制」状态 */
export const BLOCK_COPY_FEEDBACK_MS = 1400;

/** 代码块 / 表格：只归一行尾、折 NBSP、掐首尾空白，中间一律不动 */
export function normalizeCodeBlockText(raw: string): string {
    return raw
        .replace(/\r\n?/g, "\n")
        .replace(/\u00a0/g, " ")
        .replace(/^[ \t\n]+/, "")
        .replace(/[ \t\n]+$/, "");
}

/** 这些元素整段丢掉：复制出来的是噪音，不是内容 */
const DROP_ELEMENTS = /<(script|style|noscript|title|template|svg)\b[\s\S]*?<\/\1>/gi;

/** 这些结束标签算换行；td/th 也换行，否则一行表格会被黏成一长串 */
const LINE_BREAK_END = /<\/(?:p|div|section|article|header|footer|aside|main|ul|ol|li|dl|dt|dd|table|thead|tbody|tr|td|th|h[1-6]|blockquote|pre|figcaption)\s*>/gi;

const NAMED_ENTITIES: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    middot: "·",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    lsquo: "‘",
    rsquo: "’",
    ldquo: "“",
    rdquo: "”",
};

function decodeEntities(text: string): string {
    return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
        if (body.startsWith("#")) {
            const code = /^#[xX]/.test(body)
                ? parseInt(body.slice(2), 16)
                : parseInt(body.slice(1), 10);
            if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
                try {
                    return String.fromCodePoint(code);
                } catch {
                    return whole;
                }
            }
            return whole;
        }
        const key = body.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : whole;
    });
}

/**
 * 退路：iframe 还没加载完、或读不到 contentDocument 时，从 HTML 源码抠文本。
 * 顺序有讲究——先删 script/style 再剥标签，否则 JS 里的 `a < b` 会被当成标签吃掉一段。
 */
export function htmlSourceToPlainText(html: string): string {
    if (!html) return "";
    const text = html
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(DROP_ELEMENTS, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(LINE_BREAK_END, "\n")
        .replace(/<[^>]*>/g, "");
    return normalizeCodeBlockText(decodeEntities(text))
        .replace(/[ \t]+$/gm, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/** iframe 里量到的渲染文本优先（隐藏元素不该被复制），拿不到才用源码解析 */
export function pickBlockCopyText(renderedText: string | null | undefined, htmlSource = ""): string {
    const rendered = normalizeCodeBlockText(renderedText ?? "");
    if (rendered) return rendered;
    return htmlSourceToPlainText(htmlSource);
}
