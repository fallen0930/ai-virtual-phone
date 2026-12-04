/**
 * 统一剪贴板写入。
 *
 * Android WebView / 非安全上下文里 `navigator.clipboard` 直接是 undefined，
 * 早期各处实现都靠 try/catch 吞掉，表现为「点了没反应」。这里保留 textarea +
 * execCommand 的兜底路径，并把成功与否回报给调用方，UI 才能只在真的写进去之后
 * 才对勾。
 */

function writeWithTextarea(text: string): boolean {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    // 不能 display:none（iOS/WebView 会拒绝选中），也不能让页面跳位
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
        ok = document.execCommand("copy");
    } catch {
        ok = false;
    }
    document.body.removeChild(ta);
    return ok;
}

/** 返回是否真的写进了剪贴板；空串一律算失败，避免复制出一个看不见的内容 */
export function copyTextToClipboard(text: string): Promise<boolean> {
    if (!text) return Promise.resolve(false);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        return navigator.clipboard.writeText(text).then(
            () => true,
            () => writeWithTextarea(text),
        );
    }
    return Promise.resolve(writeWithTextarea(text));
}
