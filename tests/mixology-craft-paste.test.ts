import { describe, expect, it } from "vitest";

// 特调委托词（lib/mixology/crafting-guides.ts）让外部 AI 按【框名】分段输出，
// 或注明「要 JSON」时给一份 JSON。但编辑器只有逐框输入框——她拿到 AI 成品只能一段段手抄，
// 小卷把整段成品落进酒柜也要拆成十几次工具调用。
// 这套测试锁住解析器：两种输入都能一次认全，认不出的段落不许静默丢掉。

import { parseMixCraftOutput } from "@/lib/mixology/craft-paste";

/** 按委托词的实际产出形态写的一份角色卡成品 */
const CHARACTER_SECTIONS = `【角色名】林野
【一句话介绍】便利店夜班，认得你每周三来，却三年没问过你名字。
【标签】现代都市、暗恋、久别重逢、便利店
【基础信息】
27 岁 / 183cm / 便利店夜班店员
白天在读夜校

【性格】
嘴上嫌弃手上诚实。工作人员叫错他的餐，他通常自己吃掉。

【外貌】高瘦，总把制服外套袖子卷到手肘
【背景】三年前从老家搬来，夜班是为了付学费
【世界观】普通现代都市，没有超自然设定
【初始认知】只知道你是每周来三次的常客，不知道名字
【关系与身份】熟客（微妙的默契）/ 新同事（他带你）
【当前剧情】雨夜，打烊前十分钟，店里只剩你们两个
【附加设定】店长老周只在白班出现
【开场白】【便利店 · 打烊前十分钟】
他把关东煮的竹签码齐，抬眼看你。「今天也加班到这个点？」

*又是这个时间。*
---
雨夜，他撑着伞站在店门口，像是等了很久。「伞有点小。」
【示例对话】
user：你还记得我吗？
char：「周三，关东煮不加辣。」他顿了顿，「记得。」
user：那你为什么不问我名字？
char：「问了就得还。」他把灯关了，「早点回去。」
【开场画布】
\`\`\`html
<div style="max-width:440px">晏迟</div>
\`\`\`
`;

describe("分段输入（【框名】）", () => {
    it("角色卡一次认全：元信息、九个资料框、开场白拆条、示例对话拆轮、画布剥围栏", () => {
        const r = parseMixCraftOutput("character", CHARACTER_SECTIONS);
        expect(r.format).toBe("sections");
        expect(r.values.name).toBe("林野");
        expect(r.values.charName).toBe("林野");
        expect(r.values.hook).toContain("三年没问过你名字");
        expect(r.values.tags).toEqual(["现代都市", "暗恋", "久别重逢", "便利店"]);
        expect(r.values.baseInfo).toContain("183cm");
        expect(r.values.personality).toContain("叫错他的餐");
        expect(r.values.appearance).toContain("卷到手肘");
        // 【世界观】→worldview、【初始认知】→cognition（编辑器标签是「对{{user}}的初始认知」）
        expect(r.values.worldview).toContain("没有超自然设定");
        expect(r.values.cognition).toContain("不知道名字");
        expect(r.values.relations).toContain("新同事");
        expect(r.values.plot).toContain("打烊前十分钟");
        expect(r.values.extra).toContain("老周");
        // 开场白按单独一行 --- 拆成两条，条内的空行与正文标记保留
        expect(r.values.openings?.length).toBe(2);
        expect(r.values.openings?.[0]).toContain("*又是这个时间。*");
        expect(r.values.openings?.[1]).toContain("伞有点小");
        // 示例对话按 user：/char： 拆轮
        expect(r.values.examples).toEqual([
            { role: "user", text: "你还记得我吗？" },
            { role: "char", text: "「周三，关东煮不加辣。」他顿了顿，「记得。」" },
            { role: "user", text: "那你为什么不问我名字？" },
            { role: "char", text: "「问了就得还。」他把灯关了，「早点回去。」" },
        ]);
        // 画布去掉 ``` 围栏，HTML 本体一个字不少
        expect(r.values.canvas).toBe('<div style="max-width:440px">晏迟</div>');
        expect(r.unknown).toEqual([]);
    });

    it("内容紧跟框名同一行、或换行另起，两种写法都认", () => {
        const a = parseMixCraftOutput("character", "【性格】惜字如金");
        const b = parseMixCraftOutput("character", "【性格】\n惜字如金");
        expect(a.values.personality).toBe("惜字如金");
        expect(b.values.personality).toBe("惜字如金");
    });

    it("框名被 markdown 符号包裹（**【性格】**、>【性格】）也能认领", () => {
        expect(parseMixCraftOutput("character", "**【性格】**嘴硬").values.personality).toBe("嘴硬");
        expect(parseMixCraftOutput("character", "> 【性格】嘴硬").values.personality).toBe("嘴硬");
    });

    it("没写的框保持空缺，不会被塞进空串以外的垃圾", () => {
        const r = parseMixCraftOutput("character", "【角色名】阿澈\n【开场白】雨夜里他递来一把伞。");
        expect(r.values.name).toBe("阿澈");
        expect(r.values.personality).toBeUndefined();
        expect(r.values.canvas).toBeUndefined();
        expect(r.values.openings).toEqual(["雨夜里他递来一把伞。"]);
        expect(r.matched).toEqual(["name", "openings"]);
    });

    it("开场白没有 --- 分隔时算一条，不会整段丢掉", () => {
        const r = parseMixCraftOutput("character", "【开场白】【店门口】他站着没动。");
        expect(r.values.openings).toEqual(["【店门口】他站着没动。"]);
    });

    it("委托词里有框、编辑器却没有对应字段的段落，走 notes 而不是被当成未认出", () => {
        const r = parseMixCraftOutput("mechanism", [
            "【材料名】掷骰面板",
            "【玩法方案】玩家点按钮掷 d20，结果用 mix.say 说进对局",
            "【运行方式】沙盒",
            "【需要的连接器】无",
            "【钩子逻辑】function onAfterReply(ctx) { return { store: { 轮数: String(ctx.turnCount) } }; }",
            "【界面代码】<div>面板</div>",
        ].join("\n"));
        expect(r.values.name).toBe("掷骰面板");
        expect(r.values.script).toContain("onAfterReply");
        expect(r.values.panelHtml).toBe("<div>面板</div>");
        expect(r.values.trusted).toBe(false);
        expect(r.values.connectors).toEqual([]);
        expect(r.notes.join("\n")).toContain("玩法方案");
        expect(r.unknown).toEqual([]);
    });

    it("运行方式写了信任模式 → trusted 为真", () => {
        const r = parseMixCraftOutput("mechanism", "【材料名】朗读\n【运行方式】信任模式，因为要直接改正文 DOM");
        expect(r.values.trusted).toBe(true);
    });

    it("小票的「建议记住的变量」解析成 name + 初始值", () => {
        const r = parseMixCraftOutput("ticket", [
            "【材料名】好感进度",
            "【输出契约】好感度: 0-100 整数",
            "【渲染代码】<div>{{RAW}}</div>",
            "【预览示例数据】好感度: 62",
            "【建议记住的变量】",
            "- 好感度：50",
            "- 关系阶段 = 陌生",
            "- 今日流言",
        ].join("\n"));
        expect(r.values.contract).toContain("0-100");
        expect(r.values.renderHtml).toBe("<div>{{RAW}}</div>");
        expect(r.values.previewRaw).toBe("好感度: 62");
        expect(r.values.vars).toEqual([
            { name: "好感度", initial: "50" },
            { name: "关系阶段", initial: "陌生" },
            { name: "今日流言" },
        ]);
    });

    it("滤网规则按「查找 → 替换 → 模式 → 说明」逐行拆，（删除）折成空串", () => {
        const r = parseMixCraftOutput("filter", [
            "【材料名】去星号",
            "【清洗规则】",
            "\\*\\* → （删除） → 仅显示 → 去掉满屏加粗星号",
            "——+ →  — → 进上下文 → 破折号收成一个",
        ].join("\n"));
        expect(r.values.rules).toEqual([
            { find: "\\*\\*", replace: "", mode: "display" },
            { find: "——+", replace: "—", mode: "context" },
        ]);
    });

    it("外观 CSS 带围栏时剥掉，正文一个字不少", () => {
        const r = parseMixCraftOutput("garnish", "【材料名】墨色\n【外观 CSS】\n```css\n.mix-dialogue { color: #ffd479 }\n```");
        expect(r.values.css).toBe(".mix-dialogue { color: #ffd479 }");
    });

    it("认不出的段落并进兜底字段（角色卡→附加设定），并在 unknown 里点名", () => {
        const r = parseMixCraftOutput("character", "【角色名】林野\n【彩蛋设定】他抽屉里有一张没寄出的车票");
        expect(r.unknown.map((u) => u.label)).toEqual(["彩蛋设定"]);
        expect(r.mergedInto).toBe("extra");
        expect(r.values.extra).toContain("### 彩蛋设定");
        expect(r.values.extra).toContain("没寄出的车票");
    });

    it("没有兜底字段的种类（小票）只列出未认出的段落，不污染契约", () => {
        const r = parseMixCraftOutput("ticket", "【材料名】小票\n【输出契约】契约正文\n【设计手记】这张卡想做什么");
        expect(r.unknown.map((u) => u.label)).toEqual(["设计手记"]);
        expect(r.mergedInto).toBeNull();
        expect(r.values.contract).toBe("契约正文");
    });

    it("整段认不出任何框时返回空 values 并给出说明", () => {
        const r = parseMixCraftOutput("character", "这就是一段没有框标记的散文。");
        expect(r.values.name).toBeUndefined();
        expect(r.notes.join("\n")).toContain("没认出");
    });
});

describe("JSON 输入", () => {
    it("裸对象一次认全，openings/examples 原样收下", () => {
        const json = JSON.stringify({
            kind: "character",
            name: "林野",
            charName: "林野",
            hook: "钩子",
            tags: ["现代都市", "暗恋"],
            baseInfo: "27 岁",
            openings: ["开场一", "开场二"],
            examples: [{ role: "user", text: "u" }, { role: "char", text: "c" }],
            canvas: "<div>x</div>",
        });
        const r = parseMixCraftOutput("character", json);
        expect(r.format).toBe("json");
        expect(r.values.name).toBe("林野");
        expect(r.values.tags).toEqual(["现代都市", "暗恋"]);
        expect(r.values.openings).toEqual(["开场一", "开场二"]);
        expect(r.values.examples?.[1]).toEqual({ role: "char", text: "c" });
        expect(r.values.canvas).toBe("<div>x</div>");
    });

    it("被 ```json 围栏包住、或前后带说明文字也能救回来", () => {
        const body = '{"kind":"base","name":"总纲","content":"你将完全成为{{char}}。"}';
        expect(parseMixCraftOutput("base", "好的，这是成品：\n```json\n" + body + "\n```\n请查收。").values.content)
            .toBe("你将完全成为{{char}}。");
    });

    it("字符串值里混进真实换行时按 \\n 救回，不整份拒收", () => {
        const broken = '{\n"kind":"glass",\n"name":"杯型",\n"content":"第一行\n第二行"\n}';
        const r = parseMixCraftOutput("glass", broken);
        expect(r.format).toBe("json");
        expect(r.values.content).toBe("第一行\n第二行");
    });

    it("数组输入取第一件种类匹配的；种类不符时说明而不是硬套", () => {
        const arr = JSON.stringify([
            { kind: "flavor", name: "文风A", content: "短句" },
            { kind: "flavor", name: "文风B", content: "长句" },
        ]);
        expect(parseMixCraftOutput("flavor", arr).values.name).toBe("文风A");
        const wrong = parseMixCraftOutput("flavor", JSON.stringify({ kind: "base", name: "总纲", content: "x" }));
        expect(wrong.values.name).toBeUndefined();
        expect(wrong.notes.join("\n")).toContain("种类");
    });

    it("JSON 里的分框字段与一框式字段都收：profileText/worldText 原样带上", () => {
        const r = parseMixCraftOutput("character", JSON.stringify({
            kind: "character",
            name: "林野",
            profileMode: "freeform",
            profileText: "## 性格\n嘴硬",
            worldText: "## 世界观\n现代都市",
            openings: ["开场"],
        }));
        expect(r.values.profileMode).toBe("freeform");
        expect(r.values.profileText).toBe("## 性格\n嘴硬");
        expect(r.values.worldText).toBe("## 世界观\n现代都市");
    });
});
