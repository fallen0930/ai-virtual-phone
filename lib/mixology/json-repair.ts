// lib/mixology/json-repair.ts
// AI 代写的 JSON 有两类高频毛病，直接 JSON.parse 会挂，导入前先救一把：
// ① 包了 ``` 代码围栏、或前后带了说明文字——掐出首个 { 到最后一个 } 之间的部分；
// ② 字符串值里混进了真实换行/制表符（JSON 不允许控制字符）——就地转义。
// 修不动的结构错误（少括号、缺逗号）照旧报"不是有效的 JSON"，不做魔改猜测。
//
// 从 transfer.ts 原样搬来：文件导入与「贴 AI 成品」两条路共用同一份救法，
// 免得一边能贴进来、另一边说不是有效 JSON。

/** 救回一段可能带围栏/裸换行的文本，返回可交给 JSON.parse 的字符串（救不动给 null） */
export function repairJsonText(text: string): string | null {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    let body = fenced ? fenced[1] : text;
    const objStart = body.indexOf("{");
    const arrStart = body.indexOf("[");
    const start = objStart < 0 ? arrStart : arrStart < 0 ? objStart : Math.min(objStart, arrStart);
    const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
    if (start < 0 || end <= start) return null;
    body = body.slice(start, end + 1);
    let out = "";
    let inStr = false;
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (!inStr) {
            if (ch === '"') inStr = true;
            out += ch;
            continue;
        }
        if (ch === "\\") { out += ch + (body[i + 1] ?? ""); i++; continue; }
        if (ch === '"') { inStr = false; out += ch; continue; }
        if (ch === "\n") { out += "\\n"; continue; }
        if (ch === "\r") continue;
        if (ch === "\t") { out += "\\t"; continue; }
        out += ch;
    }
    return out;
}

/** 先按原样 parse，失败再救一把；两条路都走不通返回 { ok: false } */
export function parseJsonWithRepair(text: string): { ok: true; value: unknown } | { ok: false } {
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch {
        const repaired = repairJsonText(text);
        if (repaired === null) return { ok: false };
        try {
            return { ok: true, value: JSON.parse(repaired) };
        } catch {
            return { ok: false };
        }
    }
}
