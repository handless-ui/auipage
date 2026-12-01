// ChatContentRuntime 的真实实现：把 AuiPage 推来的片段落成 DOM，并返回更新函数做流式增量
import { ChatContentRuntime } from "@auipage/core";
import { renderMarkdown, escapeHtml } from "../md.js";

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
}

function prettyArgs(args) {
    try {
        const text = JSON.stringify(args || {}, null, 2);
        return text === "{}" ? "（无参数）" : text;
    } catch (e) {
        return String(args);
    }
}

function prettyResult(result) {
    if (result instanceof Error) return result.message;
    if (typeof result === "string") return result.slice(0, 600);
    try {
        return JSON.stringify(result, null, 2).slice(0, 600);
    } catch (e) {
        return String(result);
    }
}

const SUGGESTIONS = [
    "auipage 是什么",
    "我现在在看哪一篇",
    "这一页属于哪个分组",
    "文档索引收录了多少",
    "展开这一节",
    "试一次工具失败"
];

// 回答正文里被反引号包起来、又正好是这些问句时，转成可点击的入口
const ASKABLE = new Set(SUGGESTIONS.concat([
    "连不上模型怎么办",
    "停止和取消有什么区别",
    "会话历史怎么存",
    "流式解析怎么做",
    "零依赖是怎么做到的",
    "工具是前端跑还是后端跑"
]));

export function createChatView(container, scope) {
    let assistantTurn = null;
    let loadingEl = null;
    let emptyEl = null;

    function scrollToEnd() {
        // 同步贴一次，再在定时器里补一次：流式内容会在这一轮之后继续长高
        container.scrollTop = container.scrollHeight;
        setTimeout(function () {
            container.scrollTop = container.scrollHeight;
        }, 0);
    }

    function hideEmpty() {
        if (emptyEl) {
            emptyEl.remove();
            emptyEl = null;
        }
    }

    function showEmpty() {
        hideEmpty();
        emptyEl = el("div", "agt-empty");
        emptyEl.appendChild(el("h2", "", "你好，我是 auipage 助手"));
        emptyEl.appendChild(el("p", "", "可以问我这套文档里的任意一篇，也可以让我解释某个包的实现。回答会实时流式输出，工具调用也看得见。"));

        const guide = el("div", "agt-guide");
        [
            ["1", "先试演示", "不联网、不要密钥，直接点下面的问题"],
            ["2", "本机接 Ollama", "设置里填 localhost:11434，按提示放行 CORS"],
            ["3", "接自己的网关", "任意允许跨域的 OpenAI 兼容地址"]
        ].forEach(function (row) {
            const item = el("div", "agt-guide-item");
            item.appendChild(el("b", "", row[0]));
            item.appendChild(el("span", "", row[1]));
            item.appendChild(el("small", "", row[2]));
            guide.appendChild(item);
        });
        emptyEl.appendChild(guide);

        const box = el("div", "agt-chips");
        SUGGESTIONS.forEach(function (text) {
            const chip = el("button", "agt-chip", text);
            chip.type = "button";
            chip.addEventListener("click", function () {
                if (scope.onAsk) scope.onAsk(text);
            });
            box.appendChild(chip);
        });
        emptyEl.appendChild(box);
        container.appendChild(emptyEl);
    }

    function newTurn(role) {
        hideEmpty();
        const turn = el("div", "agt-turn agt-" + role);
        if (role === "assistant") {
            const avatar = el("div", "agt-ava");
            const logoUrl = window.__AGH_LOGO__ || "";
            if (logoUrl) {
                const mark = document.createElement("img");
                mark.src = logoUrl;
                mark.alt = "";
                mark.onerror = function () { mark.remove(); avatar.textContent = "AI"; };
                avatar.appendChild(mark);
            } else {
                avatar.textContent = "AI";
            }
            turn.appendChild(avatar);
        }
        const body = el("div", "agt-body");
        turn.appendChild(body);
        container.appendChild(turn);
        scrollToEnd();
        return { turn: turn, body: body };
    }

    function renderUser(part) {
        const spot = newTurn("user");
        const text = el("div", "agt-text");
        text.innerHTML = renderMarkdown(part.text || "");
        spot.body.appendChild(text);
        scrollToEnd();
    }

    // 流式思考时展开，思考结束（开始正文/工具）后自动收起
    function closeLiveThinks() {
        if (!assistantTurn || !assistantTurn.body) return;
        assistantTurn.body.querySelectorAll('.agt-think[data-live="1"]').forEach(function (box) {
            box.dataset.live = "";
            box.open = false;
            const label = box.querySelector("summary");
            if (label) label.textContent = "思考过程";
        });
    }

    function renderThinking(part, live) {
        const spot = assistantTurn || newTurn("assistant");
        if (loadingEl) {
            loadingEl.remove();
            loadingEl = null;
        }
        assistantTurn = spot;
        const box = el("details", "agt-think");
        if (live) box.dataset.live = "1";
        box.open = !!live;
        const summary = el("summary", "");
        summary.textContent = live ? "正在思考…" : "思考过程";
        box.appendChild(summary);
        const pre = el("div", "agt-think-body");
        box.appendChild(pre);
        pre.textContent = part.text || "";
        spot.body.appendChild(box);
        scrollToEnd();
        return function (delta) {
            pre.textContent += delta || "";
            scrollToEnd();
        };
    }

    function decorate(block) {
        if (!block) return;
        Array.from(block.querySelectorAll(".agt-hits-toggle")).forEach(function (toggle) {
            if (toggle.dataset.bound) return;
            toggle.dataset.bound = "1";
            toggle.addEventListener("click", function () {
                const list = toggle.parentNode.querySelector("ul");
                if (!list) return;
                list.hidden = !list.hidden;
                toggle.classList.toggle("is-open", !list.hidden);
                toggle.setAttribute("aria-expanded", list.hidden ? "false" : "true");
            });
        });
        if (!scope.onFill) return;
        Array.from(block.querySelectorAll("code")).forEach(function (node) {
            const text = node.textContent.trim();
            if (!ASKABLE.has(text)) return;
            const ask = el("button", "agt-ask", text);
            ask.type = "button";
            ask.title = "把这句话填进输入框";
            ask.addEventListener("click", function () {
                scope.onFill(text);
            });
            node.replaceWith(ask);
        });
    }

    function renderText(part) {
        closeLiveThinks();
        const spot = assistantTurn || newTurn("assistant");
        assistantTurn = spot;
        if (loadingEl) {
            loadingEl.remove();
            loadingEl = null;
        }
        const block = el("div", "agt-text");
        spot.body.appendChild(block);

        let raw = part.text || "";
        let frame = null;
        block.innerHTML = renderMarkdown(raw);
        decorate(block);
        scrollToEnd();

        return function (delta) {
            raw += delta || "";
            if (frame) return;
            frame = setTimeout(function () {
                frame = null;
                block.innerHTML = renderMarkdown(raw);
                decorate(block);
                scrollToEnd();
            }, 16);
        };
    }

    function renderLoading() {
        const spot = assistantTurn || newTurn("assistant");
        assistantTurn = spot;
        if (loadingEl) return null;
        loadingEl = el("div", "agt-dots");
        loadingEl.innerHTML = "<i></i><i></i><i></i>";
        spot.body.appendChild(loadingEl);
        scrollToEnd();
        return null;
    }

    function renderToolCall(part) {
        closeLiveThinks();
        const spot = assistantTurn || newTurn("assistant");
        assistantTurn = spot;
        if (loadingEl) {
            loadingEl.remove();
            loadingEl = null;
        }

        const card = el("div", "agt-tool");
        const head = el("div", "agt-tool-head");
        const dot = el("span", "agt-tool-dot");
        const name = el("code", "agt-tool-name");
        const status = el("span", "agt-tool-status");
        head.appendChild(dot);
        head.appendChild(name);
        head.appendChild(status);
        const body = el("div", "agt-tool-body");
        const pre = el("pre", "");
        body.appendChild(pre);
        card.appendChild(head);
        card.appendChild(body);
        spot.body.appendChild(card);

        const paint = function (value) {
            const state = value.status || "pending";
            card.dataset.status = state;
            name.textContent = value.name || "tool";
            const waiting = state !== "pending" && typeof value.render === "function" && !card.dataset.custom;
            status.textContent = state === "pending" ? "调用中" : (waiting ? "等待确认" : (state === "success" ? "已完成" : "失败"));
            if (waiting) card.dataset.status = "pending";
            pre.textContent = prettyArgs(value.args);
            if (state !== "pending") {
                const out = el("pre", "agt-tool-result");
                out.textContent = prettyResult(value.result);
                body.innerHTML = "";
                body.appendChild(pre);
                body.appendChild(out);

                // 自定义工具卡：render 存在时让页面接管这次交互，并把用户选择回灌给 Agent
                if (typeof value.render === "function" && !card.dataset.custom) {
                    card.dataset.custom = "1";
                    body.innerHTML = "";
                    const custom = el("div", "agt-tool-custom");
                    custom.appendChild(el("div", "agt-tool-custom-label", "自定义工具卡 · render 接管"));
                    const data = value.result || {};
                    custom.appendChild(el("div", "agt-tool-custom-topic", "要展开：" + String(data.topic || "当前小节")));
                    const actions = el("div", "agt-tool-custom-actions");
                    const go = el("button", "agt-btn agt-btn-main", "继续展开");
                    const skip = el("button", "agt-btn", "先跳过");
                    go.type = "button";
                    skip.type = "button";
                    actions.appendChild(go);
                    actions.appendChild(skip);
                    custom.appendChild(actions);
                    body.appendChild(custom);

                    return new Promise(function (resolve) {
                        go.addEventListener("click", function () { resolve("用户确认继续：" + String(data.topic || "当前小节")); });
                        skip.addEventListener("click", function () { resolve("用户跳过：" + String(data.topic || "当前小节")); });
                    });
                }
            }
        };

        paint(part);
        scrollToEnd();

        return function (value) {
            const pending = paint(value || {});
            scrollToEnd();
            return pending;
        };
    }

    const runtime = new ChatContentRuntime({
        init: function (messages) {
            container.innerHTML = "";
            assistantTurn = null;
            loadingEl = null;
            if (!(messages || []).length) showEmpty();
            (messages || []).forEach(function (message) {
                const parts = Array.isArray(message.content) ? message.content : [];
                if (message.role === "user") {
                    parts.forEach(function (part) {
                        if (part && part.type === "text") renderUser(part);
                    });
                    return;
                }
                parts.forEach(function (part) {
                    if (!part) return;
                    if (part.type === "text") renderText(part);
                    else if (part.type === "thinking") renderThinking(part);
                    else if (part.type === "tool-call") renderToolCall(part);
                });
            });
            assistantTurn = null;
            scrollToEnd();
        },
        append: function (role, part) {
            if (!part) return;
            if (role === "user") {
                assistantTurn = null;
                if (loadingEl) {
                    loadingEl.remove();
                    loadingEl = null;
                }
                renderUser(part);
                return;
            }
            if (part.type === "loading") return renderLoading();
            if (part.type === "thinking") return renderThinking(part, true);
            if (part.type === "tool-call") return renderToolCall(part);
            return renderText(part);
        }
    });

    showEmpty();

    return {
        runtime: runtime,
        showEmpty: showEmpty,
        isDemo: scope.isDemo,
        pushUser: function (text) {
            assistantTurn = null;
            renderUser({ type: "text", text: text });
        },
        reset: function () {
            container.innerHTML = "";
            assistantTurn = null;
            loadingEl = null;
        }
    };
}
