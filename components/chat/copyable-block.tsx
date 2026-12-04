"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyTextToClipboard } from "@/lib/clipboard";
import { BLOCK_COPY_FEEDBACK_MS, normalizeCodeBlockText, pickBlockCopyText } from "@/lib/chat-block-copy";

/**
 * 气泡里的「一块」= 一个复制单位。
 *
 * 两件事必须同时成立，缺一个她仍然只能整条复制：
 * 1. 长按气泡的那条链路（chat-room.tsx 的 handleMessagePointerDown 会 preventDefault，
 *    气泡本身 user-select:none）要在块这一层被掐断，否则块内根本选不出字；
 * 2. 块自己给出一个看得见的复制入口，贴着内容，不藏在手势里。
 */

/** 读一块的可见文本。iframe 里传 contentDocument.body 进来，走同一套取词。 */
export function readRenderedText(el: Element | null | undefined): string {
    if (!el) return "";
    const rendered = typeof (el as HTMLElement).innerText === "string"
        ? (el as HTMLElement).innerText
        : el.textContent ?? "";
    return normalizeCodeBlockText(rendered);
}

export function BlockCopyButton({
    getText,
    className,
    title = "复制这一段",
}: {
    getText: () => string;
    className?: string;
    title?: string;
}) {
    const [copied, setCopied] = useState(false);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current);
    }, []);

    const handleCopy = useCallback(() => {
        const text = getText();
        if (!text) return;
        void copyTextToClipboard(text).then((ok) => {
            if (!ok) return;
            setCopied(true);
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => setCopied(false), BLOCK_COPY_FEEDBACK_MS);
        });
    }, [getText]);

    return (
        <button
            type="button"
            className={["chat-copy-block-btn", className].filter(Boolean).join(" ")}
            title={title}
            aria-label={title}
            // 长按按钮不该开整条消息的菜单，也不该拖出选区
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                handleCopy();
            }}
        >
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
        </button>
    );
}

/** 包一层，把 <pre> / 表格容器变成「能滑、能选、能单独复制」的块 */
export function CopyableBlock({
    children,
    className,
}: {
    children: React.ReactNode;
    className?: string;
}) {
    const contentRef = useRef<HTMLDivElement>(null);
    const getText = useCallback(() => readRenderedText(contentRef.current), []);

    return (
        <div
            className={["chat-copy-block", className].filter(Boolean).join(" ")}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="chat-copy-block-content" ref={contentRef}>
                {children}
            </div>
            <BlockCopyButton getText={getText} />
        </div>
    );
}

/** 卡片式块（iframe）用的取词：读不到渲染文本时退回 HTML 源码解析 */
export function frameCopyText(
    frame: HTMLIFrameElement | null,
    htmlSource: string,
): string {
    let rendered = "";
    try {
        rendered = readRenderedText(frame?.contentDocument?.body);
    } catch {
        rendered = "";
    }
    return pickBlockCopyText(rendered, htmlSource);
}
