// 连接诊断：直接对 baseURL 发一次最小的 chat/completions，把失败翻译成用户能懂的结论。
// 这里刻意使用 @auipage/fetch（而不是原生 fetch），把 data / http-error / timeout / abort 这套事件真正跑一遍。
import { fetch } from "@auipage/fetch/src/index.js";

function stamp(start) {
    return Math.max(1, Math.round(performance.now() - start));
}

function mixedContent(base) {
    if (typeof location === "undefined" || location.protocol !== "https:") return "";
    if (!/^http:\/\//.test(base) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(base)) return "";
    return "文档站是 HTTPS，浏览器会拦掉 http:// 的非回环地址（混合内容）；请换成 https:// 网关，或在本机调试。";
}

export function probe(provider, timeout) {
    if (!provider) return Promise.resolve({ level: "error", message: "没有可用的模型配置", steps: [] });
    if (provider.protocol === "demo") {
        return Promise.resolve({ level: "ok", message: "演示模型无需联网，立即可用", steps: ["演示模型 · 无网络请求"] });
    }

    const base = String(provider.baseURL || "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) {
        return Promise.resolve({ level: "error", message: "地址需要以 http:// 或 https:// 开头：" + base, steps: [] });
    }

    const mixed = mixedContent(base);
    if (mixed) {
        return Promise.resolve({ level: "error", message: mixed, steps: ["未发起请求：混合内容"] });
    }

    if (typeof fetch !== "function") {
        return Promise.resolve({ level: "error", message: "当前环境没有可用的 fetch", steps: [] });
    }

    const limit = Math.min(Number(timeout || 8000), 15000);
    const start = performance.now();
    const steps = ["开始请求 " + base + "/chat/completions"];
    let status = 0;
    let body = "";
    let httpError = null;

    const ready = fetch({
        url: base + "/chat/completions",
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + (provider.apiKey || "none")
        },
        body: {
            model: provider.model,
            messages: [{ role: "user", content: "ping" }],
            stream: false,
            max_tokens: 1
        },
        timeout: limit
    });

    const done = ready.then(function (res) {
        return new Promise(function (resolve, reject) {
            res.on("http-error", function (meta) {
                httpError = meta;
                steps.push("HTTP " + meta.status + " · " + stamp(start) + "ms");
            });
            res.on("data", function (chunk) {
                body += String(chunk && chunk.toString ? chunk.toString() : chunk);
                if (!status) status = res.status || 0;
                if (steps.length < 2) steps.push("收到响应 · " + stamp(start) + "ms");
            });
            res.on("end", function () {
                status = res.status || status;
                if (status && !httpError) steps.push("HTTP " + status + " · " + stamp(start) + "ms");
                steps.push("响应结束 · " + stamp(start) + "ms");
                resolve({ status: status, httpError: httpError, body: body });
            });
            res.on("error", reject);
        });
    }).catch(function (error) {
        steps.push("请求失败 · " + stamp(start) + "ms");
        return { error: error, status: status, httpError: httpError, body: body };
    });

    return done.then(function (result) {
        if (result.error) {
            const message = String(result.error && result.error.message || result.error);
            if (/超时|timeout/i.test(message)) {
                return {
                    level: "warn",
                    message: "等了 " + Math.round(limit / 1000) + " 秒没有响应：服务没启动，或地址不可达。",
                    steps: steps
                };
            }
            return {
                level: "error",
                message: "请求被浏览器拦住了：多半是该地址没开跨域（CORS）。本机 Ollama 可用 OLLAMA_ORIGINS=" +
                    (typeof location !== "undefined" ? location.origin : "*") +
                    " 重启；临时调试可用 --disable-web-security 的独立浏览器。",
                steps: steps
            };
        }

        if (result.status >= 200 && result.status < 300) {
            return { level: "ok", message: "连接成功，可以用这个地址对话。", steps: steps };
        }
        if (result.status === 401 || result.status === 403) {
            return { level: "warn", message: "能连上，但密钥被拒（HTTP " + result.status + "）：检查 API Key。", steps: steps };
        }
        if (result.status === 404) {
            return {
                level: "warn",
                message: "地址通了，但找不到接口或模型（HTTP 404）：确认 baseURL 是否带 /v1、模型名是否存在。",
                steps: steps
            };
        }
        if (result.status) {
            return { level: "warn", message: "地址可达，但返回 HTTP " + result.status + "，检查服务日志。", steps: steps };
        }
        return {
            level: "warn",
            message: "请求结束了，但没有拿到明确状态：" + String(result.body || "").slice(0, 80),
            steps: steps
        };
    });
}

export function ollamaHint() {
    const origin = typeof location !== "undefined" ? location.origin : "https://handless-ui.github.io";
    return "OLLAMA_ORIGINS=" + origin + " ollama serve";
}
