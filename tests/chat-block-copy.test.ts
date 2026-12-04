import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    BLOCK_COPY_FEEDBACK_MS,
    htmlSourceToPlainText,
    normalizeCodeBlockText,
    pickBlockCopyText,
} from "@/lib/chat-block-copy";

// 她 2026-12-02 报：小卷的消息里经常嵌着一块「能滑动查看的文本框」，但复制入口只有长按菜单
// 里那一个「复制」，写死复制 m.content（整条原文，含旁白/状态栏/块外内容）。想只拿那段，
// 只能滑着看完再手打。
// 根因两处：
//   1) styles/animations.css:18 `.chat-markdown>* { overflow-x:auto; scrollbar-width:none }`
//      把围栏代码块 <pre>、markdown 表格变成了「能滑但看不见滚动条」的框；```html 卡片
//      （.chat-html-inline-frame）自己带 max-height 内滚。三块都只能整条复制。
//   2) styles/chat.css:1012 + chat-room.tsx:4877 气泡是 user-select:none 且长按 preventDefault，
//      所以块内连半句都选不出来。
// 本文件守的是：这三类块各自给出「只复制这一段」的入口，且块内允许文字选中。

const BUBBLE_PATH = path.join(process.cwd(), "components", "chat", "message-bubble.tsx");
const COPYABLE_PATH = path.join(process.cwd(), "components", "chat", "copyable-block.tsx");
const CLIPBOARD_PATH = path.join(process.cwd(), "lib", "clipboard.ts");
const CHAT_CSS_PATH = path.join(process.cwd(), "styles", "chat.css");

const bubble = fs.readFileSync(BUBBLE_PATH, "utf8");
const chatCss = fs.readFileSync(CHAT_CSS_PATH, "utf8");

/** 取 MARKDOWN_COMPONENTS 这个对象字面量的正文，避免匹配到别处的同名变量 */
function markdownComponentsBody(src: string): string {
    const start = src.indexOf("const MARKDOWN_COMPONENTS");
    if (start < 0) throw new Error("message-bubble.tsx 里找不到 MARKDOWN_COMPONENTS");
    const open = src.indexOf("{", start);
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") {
            depth--;
            if (depth === 0) return src.slice(open, i + 1);
        }
    }
    throw new Error("MARKDOWN_COMPONENTS 花括号没闭合");
}

/** 抓一条规则的声明体，允许它写在逗号分组里 */
function ruleBody(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`^${escaped}(?:\\s*,[^{]*)?\\s*\\{([\\s\\S]*?)\\}`, "m").exec(chatCss);
    if (!m) throw new Error(`styles/chat.css 里找不到规则：${selector}`);
    return m[1];
}

// ── 一、块内文本的取法：代码块不许被"顺手整理"坏了 ──────────────

describe("代码块文本的归一", () => {
    it("保留块内空行：她复制的是诗/信/剧本，空行是内容的一部分", () => {
        const raw = "第一行\n\n\n第四行";
        expect(normalizeCodeBlockText(raw)).toBe("第一行\n\n\n第四行");
    });

    it("只掐首尾空白与换行，中间一律不动", () => {
        expect(normalizeCodeBlockText("\n\n  甲\n  乙  \n\n")).toBe("甲\n  乙");
    });

    it("缩进必须原样留着（复制出去还要能对齐）", () => {
        expect(normalizeCodeBlockText("列\n    缩进四格")).toBe("列\n    缩进四格");
    });

    it("CRLF 归成 LF，否则复制到 Android 记事本里全是 ^M", () => {
        expect(normalizeCodeBlockText("甲\r\n乙")).toBe("甲\n乙");
    });

    it("不换行的 NBSP 折成普通空格", () => {
        expect(normalizeCodeBlockText("甲\u00a0\u00a0乙")).toBe("甲  乙");
    });
});

describe("AI 互动卡片源码退化成纯文本", () => {
    it("script / style / 注释都不许混进复制结果", () => {
        const html = `<div><style>.x{color:red}</style><script>alert(1)</script><!-- 悄悄话 -->正文</div>`;
        expect(htmlSourceToPlainText(html)).toBe("正文");
    });

    it("<br> 与块级结束标签折成换行，不能把两段黏成一行", () => {
        const html = `<p>第一段</p><p>第二段</p>换<br>行`;
        expect(htmlSourceToPlainText(html)).toBe("第一段\n第二段\n换\n行");
    });

    it("这里才允许把 3 个以上空行压成 2 个（HTML 排版空行不是内容）", () => {
        const html = `<p>一</p><div></div><div></div><div></div><p>二</p>`;
        expect(htmlSourceToPlainText(html)).toBe("一\n\n二");
    });

    it("还原常见实体，&amp; 不能原样复制出去", () => {
        expect(htmlSourceToPlainText(`<p>A &amp; B &lt;tag&gt; &quot;引&quot; &#39;单&#39; &#65;</p>`))
            .toBe('A & B <tag> "引" \'单\' A');
    });

    it("表格单元各占一行，不会全挤成一坨", () => {
        const html = `<table><tr><td>名</td><td>值</td></tr></table>`;
        expect(htmlSourceToPlainText(html).split("\n").filter(Boolean)).toEqual(["名", "值"]);
    });
});

describe("复制哪一份文本的优先级", () => {
    it("iframe 里量到的渲染文本优先——隐藏元素不该被复制出来", () => {
        expect(pickBlockCopyText("屏幕上的字", "<p>源码里的字</p>")).toBe("屏幕上的字");
    });

    it("渲染文本是空白时退回源码解析（iframe 还没加载完）", () => {
        expect(pickBlockCopyText("   \n ", "<p>源码里的<b>字</b></p>")).toBe("源码里的字");
    });

    it("两份都拿不到时返回空串，让调用方决定不复制", () => {
        expect(pickBlockCopyText(null, "")).toBe("");
    });

    it("复制成功的对勾反馈时长是有限值，不能卡住不还原", () => {
        expect(BLOCK_COPY_FEEDBACK_MS).toBeGreaterThan(400);
        expect(BLOCK_COPY_FEEDBACK_MS).toBeLessThanOrEqual(3000);
    });
});

// ── 二、三类块都得真的挂上入口 ──────────────

describe("代码块 / 表格 / 互动卡片接入块级复制", () => {
    const components = markdownComponentsBody(bubble);

    it("围栏代码块有 pre 覆写，不再是裸 <pre>", () => {
        expect(components).toMatch(/pre:\s*\(/);
    });

    it("pre 覆写渲染的是 CopyableBlock，不是自己手写一个没按钮的 div", () => {
        expect(components).toMatch(/pre:[\s\S]{0,400}<CopyableBlock/);
    });

    it("表格覆写把 .chat-markdown-table-wrap 包进 CopyableBlock", () => {
        expect(components).toMatch(/table:[\s\S]{0,400}<CopyableBlock[\s\S]{0,400}chat-markdown-table-wrap/);
    });

    it("互动卡片在放大按钮旁多了一个块级复制按钮", () => {
        // 从函数名切到下一个函数，别用 `[\s\S]*?\n}` —— 参数解构的收尾 } 也在第 0 列
        const start = bubble.indexOf("function ChatHtmlInlineFrame");
        const end = bubble.indexOf("function HtmlPreviewCard", start + 1);
        const frame = start >= 0 && end > start ? bubble.slice(start, end) : "";
        expect(frame.length, "找不到 ChatHtmlInlineFrame 函数体").toBeGreaterThan(200);
        expect(frame).toMatch(/BlockCopyButton/);
        // 卡片文本要从 iframe 的渲染结果里取（frameCopyText），不能复制整段 HTML 源码了事
        expect(frame).toMatch(/frameCopyText/);
        expect(fs.readFileSync(COPYABLE_PATH, "utf8")).toMatch(/contentDocument/);
    });

    it("复制入口只吃块自己的文本，不吃整条消息", () => {
        expect(fs.existsSync(COPYABLE_PATH), "缺 components/chat/copyable-block.tsx").toBe(true);
        const src = fs.readFileSync(COPYABLE_PATH, "utf8");
        expect(src).toMatch(/innerText|textContent/);
    });
});

describe("块内允许文字选中", () => {
    it("块内容显式放开 user-select，压过气泡的 select:none", () => {
        const body = ruleBody(".chat-copy-block-content");
        expect(body).toMatch(/user-select:\s*text/);
        expect(body).toMatch(/-webkit-user-select:\s*text/);
    });

    it("按钮本体不许被选中，否则长按复制键会拖出一个选区", () => {
        const body = ruleBody(".chat-copy-block-btn");
        expect(body).toMatch(/user-select:\s*none/);
    });

    it("块级容器要挡住气泡的长按手势，否则 preventDefault 把选区掐死", () => {
        const src = fs.readFileSync(COPYABLE_PATH, "utf8");
        expect(src).toMatch(/onPointerDown=\{[\s\S]{0,120}stopPropagation/);
    });

    it("复制按钮自己也要挡住冒泡，点它不该顺带弹出整条消息的菜单", () => {
        const src = fs.readFileSync(COPYABLE_PATH, "utf8");
        const btn = src.slice(src.indexOf("function BlockCopyButton"));
        expect(btn).toMatch(/onPointerDown=\{[\s\S]{0,160}stopPropagation/);
    });

    it("绝对定位的按钮不能跟着横向滚动滑走：外层容器不许是滚动容器", () => {
        // animations.css:18 给 .chat-markdown>* 加了 overflow-x:auto，
        // 会把我们这层包裹变成滚动容器，把按钮带跑。必须用更高优先级压回去。
        const body = ruleBody(".chat-markdown > .chat-copy-block");
        expect(body).toMatch(/overflow(-x)?:\s*visible/);
    });
});

describe("剪贴板兜底", () => {
    it("Android WebView 非安全上下文时 navigator.clipboard 是 undefined，必须有 execCommand 兜底", () => {
        const src = fs.readFileSync(CLIPBOARD_PATH, "utf8");
        expect(src).toMatch(/execCommand/);
    });

    it("复制要回报成功与否，按钮的对勾不能凭空亮", () => {
        const src = fs.readFileSync(CLIPBOARD_PATH, "utf8");
        expect(src).toMatch(/Promise<boolean>/);
    });
});
