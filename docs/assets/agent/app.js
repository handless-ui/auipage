/* 由 apis/agent/build.mjs 生成，勿手改 */
/*! @auipage/core v0.2.0 */
function toHistoryMessages (value) {

    let messages = [], index = -1;
    for (let message of value.messages || []) {

        if (index != -1 && messages[index].role === message.role) {
            // 复制内容数组，避免改写入参消息对象
            messages[index].content.push(...message.content);
        } else {
            messages.push(Object.assign({}, message, { content: (message.content || []).slice() }));
            index = messages.length - 1;
        }
    }

    value.messages = messages;
    return value;
}

// 挂载适配器/运行时：name 缺失时回退到配置对象的 key，避免直接崩function mount(aui, list, suffix) {
    const result = {};
    for (const [key, instance] of Object.entries(list || {})) {
        if (!instance) continue;
        instance.aui = aui;
        const name = typeof instance.name === "string" ? instance.name : "";
        result[name.replace(suffix, "") || key.replace(suffix, "")] = instance;
    }
    return result;
}// 适配器调用：Promise 就等完成，同步值直接处理，同步返回 undefined 视为未实现function invoke(target, method, apply, args) {
    if (!target || typeof target[method] !== "function") return;
    let ret;
    try {
        ret = target[method].apply(target, args || []);
    } catch (e) {
        return;
    }
    if (ret === void 0 || ret === null) return;
    if (typeof ret.then === "function") {
        ret.then(apply, function () { });
        return;
    }
    if (typeof apply === "function") apply(ret);
}// 安全调用：返回值可能为 void / Promise，异常与拒绝都不外泄function callSafely(fn, arg) {
    if (typeof fn !== "function") return;
    try {
        const ret = fn(arg);
        if (ret && typeof ret.then === "function") ret.then(null, function () { });
    } catch (e) { /* 忽略视图与上报通道异常 */ }
}

// 视图更新函数：runtime 的 append 允许返回 void（类型契约如此），这里统一兜底
function asUpdater(ret) {
    return typeof ret === "function" ? ret : null;
}// content 规范化为片段数组：字符串按整段处理，避免逐字符渲染function normalizeContent(content) {
    if (Array.isArray(content)) return content;
    if (content === void 0 || content === null) return [];
    if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
    return [content];
}// 取消时等待 next() 落定的兜底上限（毫秒），防止适配器忽略 signal 时页面停在执行中const DEFAULT_STOP_TIMEOUT = 5000;

// 被取消的任务：后续分片与工具结果一律丢弃；被 stop 则继续把结果落地
function isCancelled(task) {
    return !!(task.endRequest && task.endRequest.status === "cancelled");}function AuiPage(options) {
    options = options || {};

    // 连接适配器和运行时视图
    this.adapter = mount(this, options.adapter, "Adapter");
    this.runtime = mount(this, options.runtime, "Runtime");

    // 工具注册
    this.tools_execute = {};
    this.tools_render = {};
    this.tools_description = [];
    for (let tool of options.tools || []) {
        this.tools_execute[tool.description.function.name] = tool.execute;
        this.tools_render[tool.description.function.name] = tool.render;
        this.tools_description.push({ description: tool.description });
    }

    // 当前是否在执行中
    this.isExecuting = false;

    // 当前激活的会话ID
    this.currentThreadId = void 0;

    // 当前会话内容
    this.currentMessages = [];

    // 任务生命周期事件：task:start / task:end
    this._events = { "task:start": [], "task:end": [] };

    // 任务自增序号，用于生成 taskId
    this._taskSeq = 0;

    // 当前正在执行的任务句柄（sendMessage 进入执行期时写入）
    this._currentTask = null;

    // 取消时等待 next 落定的兜底时长
    this._stopTimeout = options.stopTimeout > 0 ? options.stopTimeout : DEFAULT_STOP_TIMEOUT;

    // 请求对话列表
    invoke(this.adapter.ThreadList, "list", (threads) => {
        this.runtime.ThreadList?.init(threads);
    });
}// 触发生命周期事件；handler 抛错被吞掉，避免影响 sendMessage 主流程AuiPage.prototype._emit = function (event, payload) {
    let handlers = this._events[event];
    if (!handlers) return;
    // 复制一份，防止 off() 在回调中修改原数组
    handlers.slice().forEach(function (fn) {
        try { fn(payload); } catch (e) { /* 吞掉 handler 异常 */ }
    });
};

// 订阅生命周期事件
AuiPage.prototype.on = function (event, handler) {
    if (!this._events[event]) this._events[event] = [];
    this._events[event].push(handler);
    return this;
};

// 取消订阅
AuiPage.prototype.off = function (event, handler) {
    let list = this._events[event];
    if (!list) return this;
    let idx = list.indexOf(handler);
    if (idx >= 0) list.splice(idx, 1);
    return this;
};// 交给界面渲染，同时登记显示条目：取消时据此告诉界面涉及哪几条AuiPage.prototype._render = function (task, role, part) {
    const content = this.runtime.ChatContent;
    if (!content || typeof content.append !== "function") return;

    task.displayed.push({ index: task.displayed.length, role: role, part: part });
    return content.append(role, part);
};AuiPage.prototype.sendMessage = function (message) {
    let _this = this;

    return new Promise((resolve, reject) => {

        if (this.isExecuting) return reject("当前正在执行中");

        if (!message || typeof message !== "object") return reject("消息格式不正确");

        // content 规范化：字符串包成单个 text 片段，避免逐字符渲染
        const content = normalizeContent(message.content);
        const input = Array.isArray(message.content) ? message : Object.assign({}, message, { content });

        this.isExecuting = true;

        // 取消通道：signal 交给适配器，由它透传到底层 HTTP / 模型请求
        const controller = typeof AbortController === "function" ? new AbortController() : null;

        let generator;
        try {
            generator = this.adapter.ChatTransport.run({
                messages: [input],
                context: {
                    history: this.currentMessages,
                    tools: this.tools_description,
                    signal: controller ? controller.signal : void 0
                }
            });
        } catch (error) {
            // run() 同步抛错：复位状态，否则页面永久卡在“执行中”
            this.isExecuting = false;
            reject(error);
            return;
        }

        if (!generator || typeof generator.next !== "function") {
            this.isExecuting = false;
            reject("ChatTransport.run() 返回空值");
            return;
        }

        // 结束信号：工具或界面里发起 stop / cancel 时唤醒等待中的流程
        let signalEnd;
        const endSignal = new Promise(function (resolve) { signalEnd = resolve; });

        // 写入任务上下文，供后续协同使用
        let taskId = String(++this._taskSeq);
        const task = this._currentTask = {
            taskId,
            message: input,
            generator,
            controller,
            cacheMessages: [input],
            displayed: [],
            preType: "",
            preText: "",
            textTypes: ["loading", "thinking", "text"],
            streamFun: void 0,
            tool_calls: {},
            resolve,
            reject,
            ended: false,
            endRequest: null,
            endSignal: { promise: endSignal, resolve: signalEnd },
            busy: false,
            nextPending: false
        };

        // 任务开始生命周期
        this._emit("task:start", {
            taskId,
            threadId: this.currentThreadId,
            message: input
        });

        // 回显用户消息
        for (let i = 0; i < content.length; i++) {
            this._render(task, input.role, content[i]);
        }const finishEnd = () => {
            const request = task.endRequest;
            if (task.ended || !request) return;
            this._finalize(request.status, true, null, request.by, task);
        };

        const pump = () => {
            if (task.ended) return;
            if (task.endRequest) return finishEnd();

            let step;
            try {
                step = generator.next();
            } catch (error) {
                this._finalize("error", false, error);
                return;
            }

            task.nextPending = true;

            Promise.resolve(step).then(function (res) {
                task.nextPending = false;

                // next 未决期间发起过结束请求：此刻已落定，可以安全收尾
                if (task.endRequest) return finishEnd();
                if (task.ended) return;

                if (res && res.done) {
                    _this._finalize("complete", true);
                    return;
                }

                task.busy = true;
                _this._handleChunk(task, res).then(function () {
                    task.busy = false;

                    if (task.endRequest) return finishEnd();
                    if (task.ended) return;
                    pump();}, function (error) {
                    task.busy = false;

                    if (task.endRequest) return finishEnd();
                    _this._finalize("error", false, error);
                });
            }, function (error) {
                task.nextPending = false;

                if (task.endRequest) return finishEnd();
                _this._finalize("error", false, error);
            });
        };

        pump();

    });
};

/**
 * 统一结束请求：stopped 当成功收尾，cancelled 当取消。
 * 有分片或工具正在处理时不立即收尾，等它把手上的结果落完再结束，
 * 否则这次工具调用会从消息里丢掉。
 *
 * @param {"stopped"|"cancelled"} status 结束状态
 * @param {"user"|"tool"} by 发起方
 * @param {object} [task] 指定任务；工具侧传入自己所属的任务，避免打到下一轮
 * @returns {boolean} 当时是否有可结束的任务
 */AuiPage.prototype._requestEnd = function (status, by, task) {
    task = task || this._currentTask;
    if (!task || task.ended) return false;
    if (task.endRequest) return true;

    task.endRequest = { status: status, by: by };

    // 中断底层请求；适配器把 context.signal 透传下去即可立即停止
    callSafely(function () {
        if (task.controller) task.controller.abort();
    });

    // 唤醒可能卡在界面交互里的流程
    callSafely(task.endSignal.resolve);

    if (task.busy || task.nextPending) {
        // 等着当前分片落定；兜底超时防止适配器忽略 signal 时页面停在执行中
        const _this = this;
        task.stopTimer = setTimeout(function () {
            _this._finalize(status, true, null, by, task);
        }, this._stopTimeout);
        if (task.stopTimer && typeof task.stopTimer.unref === "function") task.stopTimer.unref();

        return true;
    }

    this._finalize(status, true, null, by, task);
    return true;
};/**
 * 主动结束当前任务：当作成功收尾——内容保留、入库标记 stopped、sendMessage 正常 resolve。
 * 与 cancel 的区别只在这份“怎么收下这一轮”的口径，不在谁点的。
 *
 * @returns {boolean} 当时是否有正在执行的任务
 */AuiPage.prototype.stop = function () {
    return this._requestEnd("stopped", "user");
};

/**
 * 取消当前任务：中断底层请求，已产出的部分照常入库并标记 cancelled，
 * task:end 附带 displayed，界面可自行撤销。
 *
 * @returns {boolean} 当时是否有正在执行的任务
 */
AuiPage.prototype.cancel = function () {
    return this._requestEnd("cancelled", "user");
};

/**
 * 交给工具的任务控制句柄：execute / render 里直接调用 stop() 或 cancel()。
 *
 * @param {object} task 任务句柄
 * @param {object} call 工具调用分片
 */
AuiPage.prototype._toolControl = function (task, call) {
    const _this = this;
    return {
        taskId: task.taskId,
        toolCallId: call.id,
        stop: function () { return _this._requestEnd("stopped", "tool", task); },
        cancel: function () { return _this._requestEnd("cancelled", "tool", task); }
    };
};/**
 * 处理单个生成器分片。文本类分片按类型累积并通过 streamFun 流式追加，
 * 工具调用分片交给 _handleToolCall。
 *
 * @param {object} task 当前任务句柄
 * @param {{value: object, done: boolean}} chunk 生成器返回项
 */AuiPage.prototype._handleChunk = async function (task, chunk) {
    if (!task || task.ended || task.endRequest) return;

    const value = (chunk && chunk.value) || {};
    const text = typeof value.text === "string" ? value.text : "";

    // 类型变了，或者是一种特殊类型
    if (value.type != task.preType || !task.textTypes.includes(value.type)) {
        task.streamFun = void 0;

        if (task.preText) {
            task.cacheMessages.push({
                role: "assistant",
                content: [{ type: task.preType, text: task.preText }]
            });
            task.preText = "";
            task.preType = "";
        }

        if (!task.textTypes.includes(value.type)) {
            if (value.type === "tool-call") await this._handleToolCall(task, value);
        } else {
            task.preText = text;
            task.preType = value.type;
            task.streamFun = this._render(task, "assistant", value);
        }

    } else {
        task.preText += text;
        if (task.streamFun) callSafely(task.streamFun, value.text);
    }
};/**
 * 工具调用分片：pending 时挂上视图并执行前端工具，success/error 时回填后端工具结果。
 *
 * @param {object} task 当前任务句柄
 * @param {object} call 工具调用分片
 */AuiPage.prototype._handleToolCall = async function (task, call) {

    // 工具开始调用（前端工具 + 后端工具）
    if (call.status === "pending") {
        const updater = asUpdater(this._render(task, "assistant", call));
        if (updater) task.tool_calls[call.id] = updater;

        // 后端工具由 ChatTransport 自己执行，这里只挂视图
        if (call.caller !== "frontend") return;

        // 前端工具需要自己执行；第二个参数是任务控制句柄，工具里可直接 stop / cancel
        const execute = this.tools_execute[call.name];
        const control = this._toolControl(task, call);
        let result, status;

        if (typeof execute === "function") {
            try {
                result = await execute(call.args, control);
                status = "success";
            } catch (error) {
                result = error;
                status = "error";
            }
        } else {
            result = new Error("未注册的工具：" + call.name);
            status = "error";
        }

        // 工具执行期间被取消：结果丢弃；被 stop 则继续把这次调用的结果落地
        if (task.ended || isCancelled(task)) return;

        const render = this.tools_render[call.name];// 需要视图交互获取结果        if (typeof render === "function" && updater) {
            const pending = Promise.resolve(updater(Object.assign({}, call, {
                result: result,
                status: status,
                render: render,
                taskId: control.taskId,
                stop: control.stop,
                cancel: control.cancel
            })));

            // 界面还挂着等交互时被结束：放弃等待，按 execute 的结果收尾
            const outcome = await Promise.race([
                pending.then(function (value) {
                    return { value: value };
                }, function (error) {
                    return { error: error };
                }),
                task.endRequest
                    ? Promise.resolve({ ended: true })
                    : task.endSignal.promise.then(function () { return { ended: true }; })
            ]);

            if (task.ended || isCancelled(task)) return;

            if (outcome.ended) {
                callSafely(updater, Object.assign({}, call, { result: result, status: status }));
                delete task.tool_calls[call.id];

                task.cacheMessages.push({
                    role: "assistant",
                    content: [{
                        type: "tool-call",
                        name: call.name,
                        args: call.args,
                        result,
                        status
                    }]
                });

                return;
            }

            let result_ui = outcome.error !== void 0 ? outcome.error : outcome.value;
            let status_ui = outcome.error !== void 0 ? "error" : "success";

            callSafely(updater, Object.assign({}, call, { result: result_ui, status: status_ui }));
            delete task.tool_calls[call.id];

            task.cacheMessages.push({
                role: "assistant",
                content: [{
                    type: "tool-call",
                    name: call.name,
                    args: call.args,
                    result,
                    status,
                    ui: { status: status_ui, result: result_ui }
                }]
            });

            invoke(this.adapter.ChatTransport, "response", null, ["tool-result", {
                id: call.id,
                status: status_ui,
                result: result_ui
            }]);
        }// 没有可用的视图入口，就当作纯工具调用
        else {
            if (updater) {
                callSafely(updater, Object.assign({}, call, { result, status }));
                delete task.tool_calls[call.id];
            }

            task.cacheMessages.push({
                role: "assistant",
                content: [{
                    type: "tool-call",
                    name: call.name,
                    args: call.args,
                    result,
                    status
                }]
            });

            invoke(this.adapter.ChatTransport, "response", null, ["tool-result", {
                id: call.id,
                result,
                status
            }]);
        }

        return;}

    // 工具调用结束（后端工具）    if (call.status === "success" || call.status === "error") {
        if (task.tool_calls[call.id]) {
            callSafely(task.tool_calls[call.id], call);
            delete task.tool_calls[call.id];

            task.cacheMessages.push({
                role: "assistant",
                content: [{
                    type: "tool-call",
                    name: call.name,
                    args: call.args,
                    result: call.result,
                    status: call.status
                }]
            });
        }
    }};

/**
 * 收尾 sendMessage 任务。统一处理：残留文本归并、入库、isExecuting 复位、
 * 发出 task:end 事件、释放 Promise。
 *
 * @param {"complete"|"stopped"|"error"|"cancelled"} status 任务结束原因
 * @param {boolean} isHistory 是否走入库分支（complete / stopped / cancelled 为 true，error 为 false）
 * @param {Error|string} [err] status === "error" 时附带的错误对象
 * @param {"user"|"tool"} [by] stopped / cancelled 时的发起方
 * @param {object} [taskArg] 指定任务；兜底计时器传入，避免落到下一轮
 */AuiPage.prototype._finalize = async function (status, isHistory, err, by, taskArg) {
    let task = taskArg || this._currentTask;
    if (!task || task.ended) return;
    task.ended = true;

    // 清理兜底计时器，并释放还在等结束信号的流程
    if (task.stopTimer && typeof clearTimeout === "function") clearTimeout(task.stopTimer);
    task.stopTimer = null;
    callSafely(task.endSignal.resolve);

    // 1. 残留文本归并到 cacheMessages
    if (task.preText) {
        task.cacheMessages.push({
            role: "assistant",
            content: [{ type: task.preType, text: task.preText }]
        });
        task.preText = "";
        task.preType = "";
    }

    // 2. 让生成器停止继续产出（此时 next() 已 settle，可安全调用）
    if (typeof task.generator.return === "function") {
        callSafely(function () { return task.generator.return(); });
    }// 3. 入库；失败降级为 error，避免前端误以为消息已保存
    let failure = status === "error" ? err : null;

    if (isHistory && !failure) {
        try {
            let historyMessages = toHistoryMessages({ messages: task.cacheMessages });

            // 主动结束与取消也入库，只打标记；存或丢由 MessageHistory.append 自己决定
            if (status === "stopped" || status === "cancelled") historyMessages.status = status;

            if (this.currentThreadId === void 0) {
                let newThread = await this.adapter.ThreadList?.new?.(historyMessages);

                if (!newThread) throw new Error("新建会话失败");

                await Promise.resolve(this.runtime.ThreadList?.append(newThread));
                this.activeThread(newThread.threadId, true);
            }

            this.currentMessages.push(historyMessages);
            await this.adapter.MessageHistory?.append?.(this.currentThreadId, historyMessages);
        } catch (e) {
            failure = e;
        }
    }

    // 4. 复位、emit task:end、释放 Promise
    if (this._currentTask === task) {
        this.isExecuting = false;
        this._currentTask = null;
    }

    const finalStatus = failure ? "error" : status;

    const payload = {
        taskId: task.taskId,
        threadId: this.currentThreadId,
        message: task.message,
        status: finalStatus
    };

    // 主动结束 / 取消时说明是谁发起的；取消另附已显示条目，界面据此决定是否撤销
    if (finalStatus === "stopped" || finalStatus === "cancelled") payload.by = by || "user";
    if (finalStatus === "cancelled") payload.displayed = task.displayed;

    this._emit("task:end", payload);

    if (finalStatus === "error") task.reject(failure || new Error("任务执行失败"));
    else if (finalStatus === "cancelled") task.reject("已取消");
    else task.resolve();
};AuiPage.prototype.activeThread = function (threadId, __noLoad__) {
    if (this.currentThreadId === threadId) return;

    // 已经有执行的，不允许切换
    if (this.isExecuting && !__noLoad__) return;

    this.currentThreadId = threadId;
    this.runtime.ThreadList?.active(threadId);

    if (threadId === void 0) {
        this.currentMessages = [];
        this.runtime.ChatContent?.init([]);
        return;
    }

    if (__noLoad__) return;

    // 加载历史消息
    invoke(this.adapter.MessageHistory, "load", (messages) => {
        this.currentMessages = messages;

        let plainMessages = [];
        messages.forEach(item => {
            plainMessages.push(...item.messages);
        });
        this.runtime.ChatContent?.init(plainMessages);
    }, [threadId]);
};AuiPage.prototype.deleteThread = function (threadId) {
    invoke(this.adapter.ThreadList, "delete", () => {
        this.runtime.ThreadList?.delete(threadId);

        if (threadId === this.currentThreadId) this.newThread();
    }, [threadId]);
};

AuiPage.prototype.archiveThread = function (threadId) {
    invoke(this.adapter.ThreadList, "archive", () => {
        this.runtime.ThreadList?.archive(threadId);

        if (threadId === this.currentThreadId) this.newThread();
    }, [threadId]);
};

AuiPage.prototype.unarchiveThread = function (threadId) {
    invoke(this.adapter.ThreadList, "unarchive", () => {
        this.runtime.ThreadList?.unarchive(threadId);
    }, [threadId]);
};AuiPage.prototype.newThread = function () {
    this.activeThread(void 0);
};

function initOption$1(setOption, defaultOption) {
    for (const key in setOption) {
        defaultOption[key] = setOption[key];
    }

    return defaultOption;
}

let EmptyFunction = () => void 0;

const DEFAUTL_OPTIONS$4 = {
    run: EmptyFunction,
    response: EmptyFunction,
};function ChatTransportAdapter(options) {
    this.name="ChatTransportAdapter";    let value = initOption$1(options, { ...DEFAUTL_OPTIONS$4 });
    for (let key in DEFAUTL_OPTIONS$4) {
        this[key] = value[key];
    }}

const DEFAUTL_OPTIONS$3 = {
    load: EmptyFunction,
    append: EmptyFunction
};

function MessageHistoryAdapter(options) {
    this.name="MessageHistoryAdapter";

    let value = initOption$1(options, { ...DEFAUTL_OPTIONS$3 });
    for (let key in DEFAUTL_OPTIONS$3) {
        this[key] = value[key];
    }
}

const DEFAUTL_OPTIONS$2 = {
    list: EmptyFunction,
    new: EmptyFunction,
    archive: EmptyFunction,
    unarchive: EmptyFunction,
    delete: EmptyFunction
};function ThreadListAdapter(options) {
    this.name="ThreadListAdapter";

    let value = initOption$1(options, { ...DEFAUTL_OPTIONS$2 });
    for (let key in DEFAUTL_OPTIONS$2) {
        this[key] = value[key];
    }
}

const DEFAUTL_OPTIONS$1 = {
    init: EmptyFunction,
    active: EmptyFunction,
    delete: EmptyFunction,
    archive: EmptyFunction,
    unarchive: EmptyFunction,
    append: EmptyFunction,
};

function ThreadListRuntime(options) {
    this.name="ThreadListRuntime";
    
    let value = initOption$1(options, { ...DEFAUTL_OPTIONS$1 });
    for (let key in DEFAUTL_OPTIONS$1) {
        this[key] = value[key];
    }
}

const DEFAUTL_OPTIONS = {
    init: EmptyFunction,
    append: EmptyFunction,
};function ChatContentRuntime(options) {
    this.name="ChatContentRuntime";

    let value = initOption$1(options, { ...DEFAUTL_OPTIONS });
    for (let key in DEFAUTL_OPTIONS) {
        this[key] = value[key];
    }
}

function MessageStream(send, end) {
    this.send = send || EmptyFunction;
    this.end = end || EmptyFunction;
}

// 页面消息（富片段）→ 模型线上消息（纯文本 + tool_calls / tool 结果）

// 入参既可以是历史消息组数组，也可以是纯消息数组function flatten(input) {
    const list = [];
    for (const item of input || []) {
        if (!item) continue;
        if (Array.isArray(item.messages)) list.push(...item.messages);
        else list.push(item);
    }
    return list;
}// 只拼接 text 片段；thinking / loading 与自定义片段不进模型上下文
function textOf(parts) {
    let text = "";
    for (const part of parts) {
        if (!part || part.type !== "text" || typeof part.text !== "string") continue;
        text += part.text;
    }
    return text;
}

function contentOf(value) {
    if (typeof value === "string") return value;
    if (value instanceof Error) return String(value);
    try {
        const text = JSON.stringify(value);
        return typeof text === "string" ? text : "";
    } catch (e) {
        return String(value);
    }
}

/**
 * 把页面侧的历史消息转换为模型可用的 ChatMessage 数组。
 *
 * @param {Array} input 历史消息组数组（HistoryMessageGroup[]）或消息数组（ChatContentMessage[]）
 * @returns {Array} 可直接作为 completions.messages 的数组
 */
function toModelMessages(input) {
    const messages = flatten(input);
    const result = [];
    let seq = 0;

    for (const message of messages) {
        const parts = Array.isArray(message.content) ? message.content : [];
        const text = typeof message.content === "string" ? message.content : textOf(parts);        // 只保留已结束的工具调用，避免模型收到没有结果的 tool_call
        const calls = parts.filter(part => part
            && part.type === "tool-call"
            && typeof part.name === "string"
            && (part.status === "success" || part.status === "error"));

        if (calls.length === 0) {
            if (text) result.push({ role: message.role, content: text });
            continue;
        }

        // 历史片段可能没有 id，这里补一个稳定 id，让 tool 消息能对应上
        const tool_calls = calls.map(call => ({
            id: call.id || ("call_" + (++seq)),
            type: "function",
            function: {
                name: call.name,
                arguments: JSON.stringify(call.args || {})
            }
        }));

        result.push({ role: "assistant", content: text || void 0, tool_calls });

        calls.forEach((call, i) => {
            const payload = call.ui && call.ui.status ? call.ui.result : call.result;
            result.push({
                role: "tool",
                tool_call_id: tool_calls[i].id,
                tool_name: call.name,
                content: contentOf(payload)
            });
        });}

    return result;
}

// #doc:shape
function defineTool (options) {
    return {
        description: {
            type: "function",
            function: {
                name: options.name,
                description: options.description,
                parameters: options.parameters
            }
        },
        execute: options.execute,
        render: options.render
    };
// #end
}

// 中文按「字级 bigram」切，英文/数字按单词切；构建期与浏览器共用同一套规则，保证索引与查询对得上。
const STOP = new Set([
    "的", "了", "是", "在", "和", "与", "也", "就", "都", "而", "及", "或", "一个", "这个", "那个",
    "怎么", "怎样", "如何", "什么", "为什么", "哪些", "哪一", "可以", "能否", "是否", "需要", "一下",
    "the", "a", "an", "of", "to", "and", "or", "is", "are", "in", "on", "for", "with", "how", "what"
]);

const CJK = /[\u4e00-\u9fa5]/;

function latinTokens(run, push) {
    // 驼峰与下划线拆开：handleChoices -> handle choices
    run.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[_\-.]/g, " ")
        .split(/\s+/)
        .forEach(function (word) {
            const w = word.toLowerCase();
            if (w.length >= 2 && !STOP.has(w)) push(w);
        });
}

function tokenize(source) {
    const tokens = [];
    const text = String(source == null ? "" : source).toLowerCase();
    const push = function (token) {
        if (token && !STOP.has(token)) tokens.push(token);
    };

    let run = "";
    let latin = true;
    const flush = function () {
        if (!run) return;
        if (latin) latinTokens(run, push);
        else {
            if (run.length === 1) push(run);
            for (let i = 0; i + 1 < run.length; i++) push(run.slice(i, i + 2));
        }
        run = "";
    };

    for (const ch of text) {
        const isCjk = CJK.test(ch);
        const isWord = /[a-z0-9]/.test(ch);
        if (isCjk) {
            if (run && latin) flush();
            latin = false;
            run += ch;
        } else if (isWord) {
            if (run && !latin) flush();
            latin = true;
            run += ch;
        } else {
            flush();
        }
    }
    flush();
    return tokens;
}

// 本地检索：构建期生成 index.json，这里按需加载 + BM25 变体打分，不联网、不引入向量库。

const K1 = 1.2;
const B = 0.62;

let loading = null;
let state = null;

function root() {
    if (window.__AGH_ROOT__) return window.__AGH_ROOT__;
    return "assets/agent/";
}

function loadIndex() {
    if (state) return Promise.resolve(state);
    if (loading) return loading;
    const version = (typeof window !== "undefined" && window.__AGH_VERSION__) || "";
    loading = fetch(root() + "index.json" + (version ? "?v=" + encodeURIComponent(version) : ""), { cache: "no-cache" })
        .then(function (res) {
            if (!res.ok) throw new Error("index " + res.status);
            return res.json();
        })
        .then(function (json) {
            return installIndex(json);
        })
        .catch(function () {
            loading = null;
            return null;
        });
    return loading;
}

function installIndex(json) {
    const docs = [];
    (json.pages || []).forEach(function (page) {
        (page.s || []).forEach(function (section) {
            const k = section.k || [];
            const counts = new Map();
            for (let i = 0; i + 1 < k.length; i += 2) counts.set(k[i], k[i + 1]);
            docs.push({
                page: page.p,
                pageTitle: page.t,
                group: page.g,
                anchor: section.a,
                heading: section.h,
                text: section.x || "",
                counts: counts,
                titleTokens: new Set(tokenize(page.t + " " + section.h)),
                len: (section.x || "").length
            });
        });
    });

    const postings = new Map();
    let totalLen = 0;
    docs.forEach(function (doc, id) {
        totalLen += doc.len;
        doc.id = id;
        doc.counts.forEach(function (tf, token) {
            let list = postings.get(token);
            if (!list) postings.set(token, list = []);
            list.push(id, tf);
        });
    });

    state = { docs: docs, postings: postings, avg: totalLen / Math.max(1, docs.length) };
    return state;
}

function idf(df) {
    const n = state.docs.length;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

function rank(query, options) {
    if (!state) return [];
    const opts = options || {};
    const tokens = tokenize(query);
    if (!tokens.length) return [];

    const weights = new Map();
    tokens.forEach(function (token) {
        weights.set(token, (weights.get(token) || 0) + 1);
    });

    const scores = new Map();
    weights.forEach(function (weight, token) {
        const list = state.postings.get(token);
        if (!list) return;
        const df = list.length / 2;
        const tokenIdf = idf(df);
        for (let i = 0; i < list.length; i += 2) {
            const id = list[i];
            const tf = list[i + 1];
            const doc = state.docs[id];
            const norm = 1 - B + B * doc.len / Math.max(1, state.avg);
            let score = tokenIdf * (tf * (K1 + 1)) / (tf + K1 * norm) * weight;
            if (doc.titleTokens.has(token)) score *= 2.2;
            scores.set(id, (scores.get(id) || 0) + score);
        }
    });

    const parts = String(query || "").split(/\s+/)
        .map(function (part) { return part.replace(/[？?。，,]/g, ""); })
        .filter(function (part) { return part.length >= 3; });
    const results = [];
    scores.forEach(function (score, id) {
        const doc = state.docs[id];
        parts.forEach(function (part) {
            if (doc.heading.replace(/\s/g, "").includes(part)) score += 5;
            if (doc.pageTitle.replace(/\s/g, "").includes(part)) score += 12;
            if (doc.text.replace(/\s/g, "").includes(part)) score += 3;
        });
        if (opts.pageRel && doc.page === opts.pageRel) score *= 1.45;
        results.push({
            page: doc.page,
            pageTitle: doc.pageTitle,
            group: doc.group,
            anchor: doc.anchor,
            heading: doc.heading,
            text: doc.text,
            score: score
        });
    });

    return results.sort(function (a, b) { return b.score - a.score; }).slice(0, 12);
}

// 工具注册表：
// - 前端工具：Agent 侧只有 description，真正执行在 AuiPage.tools_execute，结果经 ChatTransport.response 回传；
// - 适配器侧工具（scope: "adapter"）：execute 在 transport 内执行，用来演示 CreateTool 的 backend 分支；
// - DEMO_ONLY_TOOLS：只在演示模式挂载，避免真实模型误调用。

const pageInfo = defineTool({
    name: "page_info",
    description: "读取用户当前正在阅读的文档页：标题、分组、地址。用户问『我在看哪一篇』时调用。",
    parameters: {
        type: "object",
        properties: {},
        required: []
    },
    execute: function () {
        const heading = document.querySelector(".pagehead h1");
        const crumbs = document.querySelector(".pagehead .crumbs");
        return {
            title: (heading && heading.textContent || document.title || "").trim(),
            section: (crumbs && crumbs.textContent || "").replace(/\s+/g, " ").trim(),
            url: location.pathname.split("/").slice(-3).join("/")
        };
    }
});

const listPages = defineTool({
    name: "list_pages",
    description: "列出文档站当前已有的分组与页数，用于回答『文档里都有什么』。",
    parameters: {
        type: "object",
        properties: {},
        required: []
    },
    execute: function () {
        const links = Array.from(document.querySelectorAll(".tree a"));
        const groups = Array.from(document.querySelectorAll(".tree .group")).map((el) => el.textContent.trim());
        return {
            count: links.length,
            groups: groups,
            first: links.slice(0, 3).map((a) => a.textContent.trim())
        };
    }
});

// 适配器侧执行：不依赖页面 DOM，execute 在 transport 里跑
const docStats = defineTool({
    name: "doc_stats",
    description: "读取当前构建的文档索引统计：页数、小节数、索引体积。回答『索引有多大/收录了多少』时调用。",
    parameters: {
        type: "object",
        properties: {},
        required: []
    },
    execute: async function () {
        const index = await loadIndex();
        if (!index) return { pages: 0, sections: 0, version: "missing" };
        const pages = new Set(index.docs.map(function (doc) { return doc.page; })).size;
        return {
            pages: pages,
            sections: index.docs.length,
            version: "build"
        };
    }
});
docStats.scope = "adapter";

// 自定义工具卡：execute 只返回上下文，真正的交互在 render 里
const deepDive = defineTool({
    name: "deep_dive",
    description: "当用户想继续展开某个小节时，弹一张确认卡，让用户决定是否继续深挖。",
    parameters: {
        type: "object",
        properties: {
            topic: { type: "string", description: "要展开的小节或问题" }
        },
        required: ["topic"]
    },
    execute: function (args) {
        return { topic: String((args && args.topic) || "当前小节") };
    },
    render: function (data) {
        return data;
    }
});

// 仅演示模式挂载：让「工具失败」这条路径也能被看见
const demoFail = defineTool({
    name: "demo_fail",
    description: "仅用于演示：这个工具会故意抛错，用来观察工具失败卡与错误回灌。",
    parameters: {
        type: "object",
        properties: {},
        required: []
    },
    execute: function () {
        throw new Error("演示工具失败：这是刻意抛出的错误");
    }
});

const TOOLS = [pageInfo, listPages, docStats, deepDive];
const DEMO_ONLY_TOOLS = [demoFail];
const ALL_TOOLS = TOOLS.concat(DEMO_ONLY_TOOLS);

// 极简 markdown 渲染：只支持这套文档/对话实际用到的语法，输出前统一转义
function escapeHtml(text) {
    return String(text == null ? "" : text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function inline(text) {
    let out = escapeHtml(text);
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return out;
}

function renderMarkdown(source) {
    const lines = String(source == null ? "" : source).split("\n");
    const html = [];
    let inCode = false;
    let codeLines = [];
    let listTag = "";
    let para = [];

    const flushPara = function () {
        if (!para.length) return;
        html.push("<p>" + inline(para.join(" ")) + "</p>");
        para = [];
    };
    const closeList = function () {
        if (listTag) {
            html.push("</" + listTag + ">");
            listTag = "";
        }
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (/^```/.test(line)) {
            if (inCode) {
                html.push('<pre><code>' + escapeHtml(codeLines.join("\n")) + "</code></pre>");
                inCode = false;
                codeLines = [];
            } else {
                flushPara();
                closeList();
                inCode = true;
            }
            continue;
        }
        if (inCode) {
            codeLines.push(line);
            continue;
        }
        if (!line.trim()) {
            flushPara();
            closeList();
            continue;
        }

        // 命中清单：结构化标记，由这里拼 HTML；流式没收尾时 JSON 解析失败就先不渲染
        if (/^%%HITS\s/.test(line.trim())) {
            let data = null;
            try {
                data = JSON.parse(line.trim().slice(6));
            } catch (e) {
                data = null;
            }
            if (data && Array.isArray(data.items)) {
                flushPara();
                closeList();
                const items = data.items.filter(function (item) {
                    if (!item || typeof item.href !== "string") return false;
                    if (/^[a-z][a-z0-9+.-]*:/i.test(item.href)) return /^https?:\/\//i.test(item.href);
                    return !/^\/\//.test(item.href);
                }).map(function (item) {
                    return '<li><a href="' + escapeHtml(item.href) + '">' + escapeHtml(item.label) + "</a></li>";
                }).join("");
                html.push('<div class="agt-hits"><button type="button" class="agt-hits-toggle" aria-expanded="false">' + escapeHtml(data.title || "") + '</button><ul hidden>' + items + "</ul></div>");
            }
            continue;
        }
        const heading = line.match(/^(#{1,4})\s+(.+)$/);
        if (heading) {
            flushPara();
            closeList();
            const level = Math.min(4, heading[1].length + 2);
            html.push("<h" + level + ">" + inline(heading[2]) + "</h" + level + ">");
            continue;
        }
        const ordered = line.match(/^\s*\d+\.\s+(.+)$/);
        const bullet = line.match(/^\s*[-*]\s+(.+)$/);
        if (ordered || bullet) {
            flushPara();
            const want = ordered ? "ol" : "ul";
            if (listTag !== want) {
                closeList();
                html.push("<" + want + ">");
                listTag = want;
            }
            html.push("<li>" + inline((ordered || bullet)[1]) + "</li>");
            continue;
        }
        closeList();
        para.push(line);
    }

    if (inCode && codeLines.length) html.push('<pre><code>' + escapeHtml(codeLines.join("\n")) + "</code></pre>");
    flushPara();
    closeList();
    return html.join("");
}

// ChatContentRuntime 的真实实现：把 AuiPage 推来的片段落成 DOM，并返回更新函数做流式增量

function el$1(tag, cls, text) {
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

function createChatView(container, scope) {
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
        emptyEl = el$1("div", "agt-empty");
        emptyEl.appendChild(el$1("h2", "", "你好，我是 auipage 助手"));
        emptyEl.appendChild(el$1("p", "", "可以问我这套文档里的任意一篇，也可以让我解释某个包的实现。回答会实时流式输出，工具调用也看得见。"));

        const guide = el$1("div", "agt-guide");
        [
            ["1", "先试演示", "不联网、不要密钥，直接点下面的问题"],
            ["2", "本机接 Ollama", "设置里填 localhost:11434，按提示放行 CORS"],
            ["3", "接自己的网关", "任意允许跨域的 OpenAI 兼容地址"]
        ].forEach(function (row) {
            const item = el$1("div", "agt-guide-item");
            item.appendChild(el$1("b", "", row[0]));
            item.appendChild(el$1("span", "", row[1]));
            item.appendChild(el$1("small", "", row[2]));
            guide.appendChild(item);
        });
        emptyEl.appendChild(guide);

        const box = el$1("div", "agt-chips");
        SUGGESTIONS.forEach(function (text) {
            const chip = el$1("button", "agt-chip", text);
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
        const turn = el$1("div", "agt-turn agt-" + role);
        if (role === "assistant") {
            const avatar = el$1("div", "agt-ava");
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
        const body = el$1("div", "agt-body");
        turn.appendChild(body);
        container.appendChild(turn);
        scrollToEnd();
        return { turn: turn, body: body };
    }

    function renderUser(part) {
        const spot = newTurn("user");
        const text = el$1("div", "agt-text");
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
        const box = el$1("details", "agt-think");
        if (live) box.dataset.live = "1";
        box.open = !!live;
        const summary = el$1("summary", "");
        summary.textContent = live ? "正在思考…" : "思考过程";
        box.appendChild(summary);
        const pre = el$1("div", "agt-think-body");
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
            const ask = el$1("button", "agt-ask", text);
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
        const block = el$1("div", "agt-text");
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
        loadingEl = el$1("div", "agt-dots");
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

        const card = el$1("div", "agt-tool");
        const head = el$1("div", "agt-tool-head");
        const dot = el$1("span", "agt-tool-dot");
        const name = el$1("code", "agt-tool-name");
        const status = el$1("span", "agt-tool-status");
        head.appendChild(dot);
        head.appendChild(name);
        head.appendChild(status);
        const body = el$1("div", "agt-tool-body");
        const pre = el$1("pre", "");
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
                const out = el$1("pre", "agt-tool-result");
                out.textContent = prettyResult(value.result);
                body.innerHTML = "";
                body.appendChild(pre);
                body.appendChild(out);

                // 自定义工具卡：render 存在时让页面接管这次交互，并把用户选择回灌给 Agent
                if (typeof value.render === "function" && !card.dataset.custom) {
                    card.dataset.custom = "1";
                    body.innerHTML = "";
                    const custom = el$1("div", "agt-tool-custom");
                    custom.appendChild(el$1("div", "agt-tool-custom-label", "自定义工具卡 · render 接管"));
                    const data = value.result || {};
                    custom.appendChild(el$1("div", "agt-tool-custom-topic", "要展开：" + String(data.topic || "当前小节")));
                    const actions = el$1("div", "agt-tool-custom-actions");
                    const go = el$1("button", "agt-btn agt-btn-main", "继续展开");
                    const skip = el$1("button", "agt-btn", "先跳过");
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

// 会话列表：按日期分组（今天 / 昨天 / 具体日期 / 已归档），最近活跃的排在最上面。
// 列表、归档标记与消息历史都落 localStorage；写失败（隐私模式/配额）就退化成内存。

const THREAD_KEY = "auipage.docs.agent.v1.threads";
const HISTORY_KEY = "auipage.docs.agent.v1.history";
const MAX_THREADS = 30;
const MAX_GROUPS = 40;

function titleOf(group) {
    const messages = (group && group.messages) || [];
    for (const message of messages) {
        if (message.role !== "user") continue;
        const parts = Array.isArray(message.content) ? message.content : [];
        const text = parts.filter((p) => p && p.type === "text").map((p) => p.text).join("").trim();
        if (text) return text.length > 24 ? text.slice(0, 24) + "…" : text;
    }
    return "新对话";
}

function read(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
    } catch (e) {
        return fallback;
    }
}

function write(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch (e) {
        return false;
    }
}

function dayKey(ts) {
    const date = new Date(ts || 0);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function dayLabel(ts) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = dayKey(ts);
    if (day === today) return "今天";
    if (day === today - 86400000) return "昨天";
    const date = new Date(day);
    return (date.getMonth() + 1) + "月" + date.getDate() + "日";
}

function shortDate(ts) {
    const date = new Date(ts || 0);
    return (date.getMonth() + 1) + "/" + date.getDate();
}

function timeLabel(ts) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return dayKey(ts) === today ? clock(ts) : shortDate(ts);
}

function clock(ts) {
    if (!ts) return "";
    const date = new Date(ts);
    const pad = function (n) { return n < 10 ? "0" + n : String(n); };
    return pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function stampOf(item) {
    return item.updatedAt || item.createdAt || 0;
}

function pageIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const body = document.createElementNS("http://www.w3.org/2000/svg", "path");
    body.setAttribute("d", "M7 3.5h6.4L19 9.1v10.1a1.4 1.4 0 0 1-1.4 1.4h-10A1.4 1.4 0 0 1 6.2 19.2V5.1A1.4 1.4 0 0 1 7.6 3.5Z");
    body.setAttribute("fill", "none");
    body.setAttribute("stroke", "currentColor");
    body.setAttribute("stroke-width", "1.4");
    body.setAttribute("stroke-linejoin", "round");
    const fold = document.createElementNS("http://www.w3.org/2000/svg", "path");
    fold.setAttribute("d", "M13.2 3.9v5.2h5.4");
    fold.setAttribute("fill", "none");
    fold.setAttribute("stroke", "currentColor");
    fold.setAttribute("stroke-width", "1.4");
    fold.setAttribute("stroke-linejoin", "round");
    svg.appendChild(body);
    svg.appendChild(fold);
    return svg;
}

function createThreads(container, hooks) {
    const savedThreads = read(THREAD_KEY, []);
    const threads = Array.isArray(savedThreads) ? savedThreads.slice(0, MAX_THREADS) : [];
    const history = new Map();
    const savedHistory = read(HISTORY_KEY, {});
    Object.keys(savedHistory || {}).forEach(function (id) {
        if (Array.isArray(savedHistory[id])) history.set(id, savedHistory[id].slice(-MAX_GROUPS));
    });

    const items = new Map();     // threadId -> row
    const groupMap = new Map();  // dayKey(ts) -> group
    let activeId = null;
    let archGroup = null;

    function saveThreads() {
        write(THREAD_KEY, threads.slice(0, MAX_THREADS));
    }

    function saveHistory() {
        const plain = {};
        history.forEach(function (value, key) { plain[key] = value; });
        write(HISTORY_KEY, plain);
    }

    /* ---------------------------------------------------------- 分组 */

    function makeGroup(label) {
        const box = document.createElement("div");
        box.className = "agt-group";
        const head = document.createElement("div");
        head.className = "agt-group-head";
        head.textContent = label;
        const list = document.createElement("div");
        list.className = "agt-group-list";
        box.appendChild(head);
        box.appendChild(list);
        container.appendChild(box);
        return { box: box, head: head, list: list };
    }

    function ensureArchGroup() {
        if (!archGroup) {
            archGroup = makeGroup("已归档");
            archGroup.box.classList.add("is-arch");
            container.appendChild(archGroup.box);
        }
        return archGroup;
    }

    function ensureDayGroup(ts) {
        const key = dayKey(ts);
        if (groupMap.has(key)) return groupMap.get(key);
        const group = makeGroup(dayLabel(ts));
        group.box.dataset.day = String(key);
        groupMap.set(key, group);

        // 新日期组要插在「比它更早的日期组」之前、已归档组之前
        let before = archGroup ? archGroup.box : null;
        groupMap.forEach(function (other) {
            if (other === group) return;
            const day = parseInt(other.box.dataset.day, 10);
            if (day < key && (!before || before === archGroup.box || parseInt(before.dataset.day || "0", 10) < day)) {
                before = other.box;
            }
        });
        container.insertBefore(group.box, before);
        return group;
    }

    function groupOf(row) {
        const box = row && row.closest ? row.closest(".agt-group") : null;
        if (!box) return null;
        if (archGroup && box === archGroup.box) return archGroup;
        return groupMap.get(parseInt(box.dataset.day, 10)) || null;
    }

    function dropEmptyGroup(group) {
        if (!group) return;
        if (group === archGroup) {
            if (!group.list.children.length) {
                group.box.remove();
                archGroup = null;
            }
            return;
        }
        if (group.list.children.length) return;
        groupMap.delete(parseInt(group.box.dataset.day, 10));
        group.box.remove();
    }

    function insertRow(group, row, ts) {
        let before = null;
        Array.from(group.list.children).forEach(function (node) {
            if (before) return;
            const other = threads.find(function (t) { return t.threadId === node.dataset.id; });
            if (other && stampOf(other) < ts) before = node;
        });
        group.list.insertBefore(row, before);
    }

    function paintArchHead() {
        if (!archGroup) return;
        const count = archGroup.list.children.length;
        archGroup.head.textContent = count ? "已归档 · " + count : "已归档";
    }

    /* ---------------------------------------------------------- 行 */

    function closeMenus() {
        container.querySelectorAll(".agt-thread.is-menu").forEach(function (node) {
            node.classList.remove("is-menu");
        });
    }
    document.addEventListener("click", closeMenus);

    function menuItem(label, danger, onClick) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "agt-menu-item" + (danger ? " is-danger" : "");
        button.textContent = label;
        button.addEventListener("click", function (event) {
            event.stopPropagation();
            closeMenus();
            onClick();
        });
        return button;
    }

    function makeRow(item) {
        const row = document.createElement("div");
        row.className = "agt-thread";
        row.dataset.id = item.threadId;
        if (item.archived) row.classList.add("is-archived");

        const mark = document.createElement("span");
        mark.className = "agt-thread-icon";
        mark.appendChild(pageIcon());
        row.appendChild(mark);

        const main = document.createElement("button");
        main.type = "button";
        main.className = "agt-thread-main";
        const label = document.createElement("span");
        label.className = "agt-thread-title";
        label.textContent = item.title || "新对话";
        main.appendChild(label);
        main.addEventListener("click", function () {
            if (item.archived) return;
            if (hooks && hooks.onSelect) hooks.onSelect(item.threadId);
        });
        row.appendChild(main);

        const date = document.createElement("span");
        date.className = "agt-thread-date";
        date.textContent = timeLabel(item.createdAt);
        row.appendChild(date);

        const more = document.createElement("button");
        more.type = "button";
        more.className = "agt-thread-more";
        more.setAttribute("aria-label", "更多操作");
        more.textContent = "⋯";
        more.addEventListener("click", function (event) {
            event.stopPropagation();
            const open = row.classList.contains("is-menu");
            closeMenus();
            if (!open) row.classList.add("is-menu");
        });
        row.appendChild(more);

        const menu = document.createElement("div");
        menu.className = "agt-thread-menu";
        if (item.archived) {
            menu.appendChild(menuItem("恢复", false, function () {
                if (hooks && hooks.onUnarchive) hooks.onUnarchive(item.threadId);
            }));
        } else {
            menu.appendChild(menuItem("归档", false, function () {
                if (hooks && hooks.onArchive) hooks.onArchive(item.threadId);
            }));
        }
        menu.appendChild(menuItem("删除", true, function () {
            if (hooks && hooks.onDelete) hooks.onDelete(item.threadId);
        }));
        row.appendChild(menu);

        return row;
    }

    function paintActive() {
        items.forEach(function (node, id) {
            node.classList.toggle("is-active", id === activeId);
        });
        const current = threads.find((t) => t.threadId === activeId);
        if (hooks && hooks.onTitle) hooks.onTitle(current ? current.title : "新对话");
    }

    /* ---------------------------------------------------------- Runtime */

    function bumpThread(threadId) {
        const row = items.get(threadId);
        const item = threads.find((t) => t.threadId === threadId);
        if (!row || !item || item.archived) return;
        const from = groupOf(row);
        const before = stampOf(item);
        item.updatedAt = Date.now();
        row.querySelector(".agt-thread-date").textContent = shortDate(stampOf(item));
        if (dayKey(before) === dayKey(item.updatedAt)) {
            insertRow(from, row, stampOf(item));
        } else {
            row.remove();
            dropEmptyGroup(from);
            insertRow(ensureDayGroup(item.updatedAt), row, stampOf(item));
        }
        saveThreads();
    }

    const runtime = new ThreadListRuntime({
        init: function () {
            container.innerHTML = "";
            items.clear();
            groupMap.clear();
            archGroup = null;
            threads.slice().sort(function (a, b) { return stampOf(b) - stampOf(a); }).forEach(function (item) {
                runtime.append(item);
            });
            paintActive();
        },
        append: function (item) {
            if (!item || items.has(item.threadId)) return;
            const row = makeRow(item);
            const group = item.archived ? ensureArchGroup() : ensureDayGroup(stampOf(item));
            items.set(item.threadId, row);
            insertRow(group, row, stampOf(item));
            paintArchHead();
            paintActive();
        },
        active: function (threadId) {
            activeId = threadId;
            paintActive();
        },
        bump: bumpThread,
        delete: function (threadId) {
            const row = items.get(threadId);
            const group = row ? groupOf(row) : null;
            items.delete(threadId);
            history.delete(threadId);
            if (row) {
                row.classList.add("is-leaving");
                setTimeout(function () {
                    row.remove();
                    dropEmptyGroup(group);
                    paintArchHead();
                }, 160);
            }
        },
        archive: function (threadId) {
            const row = items.get(threadId);
            const item = threads.find((t) => t.threadId === threadId);
            if (!row || !item) return;
            const from = groupOf(row);
            const group = ensureArchGroup();
            row.remove();
            const fresh = makeRow(item);
            items.set(threadId, fresh);
            group.list.insertBefore(fresh, group.list.firstChild);
            dropEmptyGroup(from);
            paintArchHead();
            paintActive();
        },
        unarchive: function (threadId) {
            const row = items.get(threadId);
            const item = threads.find((t) => t.threadId === threadId);
            if (!row || !item) return;
            const from = groupOf(row);
            row.remove();
            const fresh = makeRow(item);
            items.set(threadId, fresh);
            insertRow(ensureDayGroup(stampOf(item)), fresh, stampOf(item));
            dropEmptyGroup(from);
            paintArchHead();
            paintActive();
        }
    });

    /* ---------------------------------------------------------- Adapter */

    runtime.bump = bumpThread;

    const adapter = new ThreadListAdapter({
        list: function () {
            return threads.slice();
        },
        new: function (group) {
            const now = Date.now();
            const item = {
                threadId: "t_" + now.toString(36) + Math.random().toString(36).slice(2, 5),
                title: titleOf(group),
                createdAt: now,
                updatedAt: now,
                archived: false
            };
            threads.unshift(item);
            if (threads.length > MAX_THREADS) threads.length = MAX_THREADS;
            saveThreads();
            return item;
        },
        delete: function (threadId) {
            const at = threads.findIndex((t) => t.threadId === threadId);
            if (at >= 0) threads.splice(at, 1);
            saveThreads();
            return true;
        },
        archive: function (threadId) {
            const item = threads.find((t) => t.threadId === threadId);
            if (item) item.archived = true;
            saveThreads();
            return true;
        },
        unarchive: function (threadId) {
            const item = threads.find((t) => t.threadId === threadId);
            if (item) item.archived = false;
            saveThreads();
            return true;
        }
    });

    const messageHistory = new MessageHistoryAdapter({
        load: function (threadId) {
            return (history.get(threadId) || []).slice();
        },
        append: function (threadId, group) {
            if (!history.has(threadId)) history.set(threadId, []);
            history.get(threadId).push(group);
            if (history.get(threadId).length > MAX_GROUPS) history.set(threadId, history.get(threadId).slice(-MAX_GROUPS));
            saveHistory();
            const item = threads.find((t) => t.threadId === threadId);
            if (item) {
                item.title = titleOf({ messages: [].concat.apply([], history.get(threadId).map(function (g) { return g.messages || []; })) });
                const row = items.get(threadId);
                if (row) row.querySelector(".agt-thread-title").textContent = item.title;
                bumpThread(threadId);
            }
            return true;
        }
    });

    return { adapter: adapter, runtime: runtime, messageHistory: messageHistory, threads: threads };
}

/*! @auipage/agent v0.2.0 */
// 极简 EventEmitter：on / off / emit，供 Response 复用
let Emitter$2 = class Emitter {
  constructor() {
    this._events = Object.create(null);
  }

  on(event, listener) {
    if (typeof listener !== 'function') return this;
    const list = this._events[event] || (this._events[event] = []);
    list.push(listener);
    return this;
  }

  off(event, listener) {
    const list = this._events[event];
    if (!list) return this;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) delete this._events[event];
    return this;
  }  emit(event, ...args) {
    const list = this._events[event];
    if (!list || list.length === 0) return false;
    // 复制一份再触发，避免 off 回调过程中影响本次派发
    for (const fn of list.slice()) {
      try {
        fn.apply(null, args);
      } catch (e) {
        // 单个监听器异常不影响其它监听器，也不再冒泡成进程级异常
        console.error(e);
      }
    }
    return true;}
};

// Response：暴露 on/off 事件机制，承载 status / headers / 流式 data/end/error

let Response$2 = class Response extends Emitter$2 {
  constructor() {
    super();    this.status = 0;
    this.headers = {};
    this.ok = false;
    this._done = false; // 标记是否已经 end/error，防止重复触发
    this._sseMode = false; // SSE 模式：按 \n\n 分割事件，提取 data: 字段原始字符串
    this._sseBuffer = ''; // SSE 缓冲区，处理 chunk 边界
    this._cancel = null; // 由 createFetch 注入，用于中断底层请求
    this._errorPending = null; // 消费者还没来得及注册时就发生的错误，注册后补发}

  // 注册监听；error 是一次性终态，注册时若已发生则补发  on(event, listener) {
    super.on(event, listener);
    if (event === 'error' && this._errorPending) {
      const err = this._errorPending;
      this._errorPending = null;
      // 异步补发，避免在注册栈里同步回调
      queueMicrotask(() => this.emit('error', err));
    }
    return this;}

  // 主动取消请求，失败统一从 error 事件返回
  cancel() {
    if (this._cancel) this._cancel();
    return this;
  }

  // 统一读取响应头：浏览器是 Headers 对象，Node 是普通对象
  header(name) {
    const headers = this.headers;
    if (!headers) return undefined;
    if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
    return headers[name];
  }

  // 提供一个统一入口让 adapter 推数据，屏蔽 Emitter 的细节
  _push(type, payload) {
    if (this._done && type !== 'error') return;

    // SSE 模式：缓冲 + 按 \n\n 分割，提取 data: 字段原始字符串    if (type === 'data' && this._sseMode) {
      this._sseBuffer += payload;

      // 按 \n\n 分割出完整事件，最后一段可能不完整
      const parts = this._sseBuffer.split(/\r{0,1}\n\r{0,1}\n/);
      this._sseBuffer = parts.pop();

      for (const part of parts) {
        const payload = this._extractSSEData(part);
        if (payload !== null) {
          this.emit('data', payload);
        }
      }
      return;}

    if (type === 'end') {
      // SSE 模式下，flush 缓冲区残留
      if (this._sseMode && this._sseBuffer.trim()) {
        const payload = this._extractSSEData(this._sseBuffer);
        if (payload !== null) {
          this.emit('data', payload);
        }
        this._sseBuffer = '';
      }
      this._done = true;
    }
    if (type === 'error') {
      this._done = true;
      const listeners = this._events && this._events['error'];
      if (!listeners || listeners.length === 0) {
        // 消费者还没注册监听，先缓存，注册时补发
        this._errorPending = payload;
        return;
      }
    }

    this.emit(type, payload);
  }

  // 从一个 SSE 事件块中提取 data: 字段内容（去掉前缀，多行用 \n 拼接）  _extractSSEData(raw) {
    const dataLines = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith('data:')) {
        dataLines.push(line.replace(/^data:\s*/, '').replace(/\r$/, ''));
      }
    }
    if (dataLines.length === 0) return null;
    return dataLines.join('\n');}
};

// fetch 工厂：注入 adapter，返回对外的 fetch 函数

// 只有普通对象才自动 JSON 序列化，ArrayBufferView / Blob / FormData 等保持原样
function isPlainBody$2(body) {
  return Object.prototype.toString.call(body) === '[object Object]';
}

function createFetch$2(adapter) {  return function fetch(options) {
    // 必须返回 Promise<response>，让调用方能 .then(res => res.on(...))
    return new Promise((resolve, reject) => {
      if (!options || !options.url) {
        reject(new Error('fetch: options.url is required'));
        return;
      }

      // 请求体是普通对象时自动序列化，避免 Node 端 req.write(object) 抛 TypeError
      if (isPlainBody$2(options.body)) {
        options = Object.assign({}, options, { body: JSON.stringify(options.body) });
      }

      const response = new Response$2();
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      let failed = false;

      response._cancel = () => { if (controller) controller.abort(); };

      // adapter 调用前先把 response 交出去，确保 .then(res => ...) 里能立刻 on(...) 注册监听
      // 用 queueMicrotask 推后一拍，避免同步 resolve 后用户立刻注册的监听错过首个 data
      queueMicrotask(() => resolve(response));const clearTimer = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };      const hooks = {
        onResponse(meta) {
          if (meta && typeof meta.status === 'number') {
            response.status = meta.status;
            response.ok = meta.status >= 200 && meta.status < 300;
          }
          if (meta && meta.headers) {
            response.headers = meta.headers;

            // 自动检测 SSE：浏览器 Headers 对象用 get()，Node 的 plain object 用 []
            const contentType =
              (typeof meta.headers.get === 'function' && meta.headers.get('content-type')) ||
              meta.headers['content-type'] ||
              '';
            if (contentType.includes('text/event-stream')) {
              response._sseMode = true;
            }
          }

          // 非 2xx 单独通知：不占用 error 事件、不锁 _done，错误体照常投递
          if (response.status >= 400) {
            response.emit('http-error', { status: response.status, headers: response.headers });
          }
        },
        onData(chunk) {
          response._push('data', chunk);
        },
        onEnd() {
          clearTimer();
          response._push('end');
        },
        onError(err) {
          if (failed) return;
          failed = true;
          clearTimer();
          // 错误同时通过 error 事件 和 catch 暴露，避免遗漏
          response._push('error', err);
          reject(err);
        }
      };const abortWith = (err) => {
        if (controller) controller.abort();
        hooks.onError(err);
      };

      // 超时：到点先中断底层请求，再走统一错误通道
      if (options.timeout > 0) {
        timer = setTimeout(() => {
          timer = null;
          abortWith(new Error('fetch: 请求超时（' + options.timeout + 'ms）'));
        }, options.timeout);
      }

      // 外部 signal
      if (options.signal) {
        if (options.signal.aborted) {
          abortWith(new Error('fetch: 请求已取消'));
          return;
        }
        options.signal.addEventListener('abort', () => {
          abortWith(new Error('fetch: 请求已取消'));
        });
      }

      // 把内部 controller 的 signal 交给 adapter，adapter 可据此中断底层请求
      const requestOptions = controller ? Object.assign({}, options, { signal: controller.signal }) : options;

      let ret;
      try {
        ret = adapter(requestOptions, hooks);
      } catch (err) {
        hooks.onError(err);
        return;
      }
      // adapter 允许返回 Promise，失败也要走同一条错误通道
      if (ret && typeof ret.then === 'function') ret.then(null, hooks.onError);});
  };
}

// 浏览器环境适配器：基于原生 fetch + ReadableStream
// adapter 协议：(options, { onData, onEnd, onError, onResponse }) => void
function browserAdapter$2(options, { onData, onEnd, onError, onResponse }) {
  const { url, method = 'GET', headers = {}, body, signal } = options;

  if (typeof fetch !== 'function') {
    onError(new Error('Global fetch is not available in this environment'));
    return;
  }

  fetch(url, { method, headers, body, signal })
    .then(async (res) => {
      if (typeof onResponse === 'function') {
        onResponse({
          status: res.status || 0,
          headers: res.headers || {}
        });
      }

      // 没有 body（例如 204）直接结束
      if (!res.body) {
        onEnd();
        return;
      }      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');

      // 循环读取流直到 done
      // 用 async IIFE 形式启动，错误统一走 onError
      (async () => {
        try {
          // eslint-disable-next-line no-constant-condition
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              onEnd();
              return;
            }
            // value 是 Uint8Array，解码为字符串
            onData(decoder.decode(value, { stream: true }));}
        } catch (err) {
          onError(err);
        }
      })();
    })
    .catch((err) => onError(err));
}

// Node 环境适配器：基于 http / https，天然流式输出
// adapter 协议：(options, { onData, onEnd, onError, onResponse }) => void
// 运行时不通过顶层 import 静态拉取 node 内置模块，而是 await import 按需加载，
// 避免在浏览器 / bundler 解析阶段触发对 'http' / 'https' / 'url' 的静态分析。
async function nodeAdapter$2(options, { onData, onEnd, onError, onResponse }) {  const [{ default: http }, { default: https }, { URL }] = await Promise.all([
    import('http'),
    import('https'),
    import('url')
  ]);const { url, method = 'GET', headers = {}, body, signal } = options;

  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    onError(e);
    return;
  }

  const isHttps = parsed.protocol === 'https:';
  const lib = isHttps ? https : http;

  const reqOptions = {
    method,
    hostname: parsed.hostname,
    port: parsed.port || (isHttps ? 443 : 80),
    path: parsed.pathname + parsed.search,
    headers
  };  const req = lib.request(reqOptions, (res) => {
    // 把 status / headers 同步给 Response（若上游关心）
    if (typeof onResponse === 'function') {
      onResponse({
        status: res.statusCode || 0,
        headers: res.headers || {}
      });
    }

    res.setEncoding('utf8');
    res.on('data', (chunk) => onData(chunk));
    res.on('end', () => onEnd());
    res.on('error', (err) => onError(err));
  });

  req.on('error', (err) => onError(err));// 取消 / 超时：直接中断底层请求，错误从 req 的 error 事件返回  if (signal) {
    if (signal.aborted) {
      onError(new Error('请求已取消'));
      return;
    }
    signal.addEventListener('abort', () => {
      req.destroy(new Error('请求已取消'));});
  }

  if (body != null) {
    req.write(body);
  }
  req.end();
}

// 入口：环境判断 + 选择 adapter，构造并导出 fetch

// 浏览器存在 window / document；Node 不存在。SSR 环境需要 polyfill 时也能正确走 nodeAdapterconst isBrowser$2 = typeof window !== 'undefined' && typeof window.document !== 'undefined';

const adapter$2 = isBrowser$2 ? browserAdapter$2 : nodeAdapter$2;

const fetch$1$2 = createFetch$2(adapter$2);

// 字符串转 JSON，适配 LLM 返回的各种流式格式：
// 单条 JSON（含 pretty-printed 的多行）、带 "data: " 前缀的 SSE、多条 SSE 事件、NDJSON
function stripDataPrefix$1(text) {
    return text.replace(/^data:\s*/, "");
}

function tryParse$1(text) {
    try {
        return { value: JSON.parse(text) };
    } catch (e) {
        return null;
    }
}

function parseOne$1(text, origin) {
    const parsed = tryParse$1(stripDataPrefix$1(text.trim()));
    if (!parsed) throw new SyntaxError("模型返回无法解析：" + String(origin).slice(0, 120));
    return parsed.value;
}

// 错误响应体（{"error":{...}}）直接抛出，交给调用方转成 reject
function checkError$1(result) {
    if (Array.isArray(result)) {
        for (const item of result) {
            if (item && item.error) throw item.error;
        }
        return result;
    }
    if (result && result.error) throw result.error;
    return result;
}

function parseString$1 (value) {
    let text = String(value == null ? "" : value).trim();

    // 结束标记：可能单独出现，也可能紧跟在最后一条事件后面    text = text.replace(/data:\s*\[DONE\]$/, "").trim();
    if (text === "" || text === "[DONE]") return [];// 单条：带 data: 前缀或裸 JSON
    let single = tryParse$1(stripDataPrefix$1(text)) || tryParse$1(text);
    if (single) return checkError$1(single.value);

    // 多条 SSE 事件，以 "\n\ndata: " 分隔    const parts = text.split(/\r?\n\r?\ndata: /);
    if (parts.length > 1) return checkError$1(parts.map(part => parseOne$1(part, text)));// NDJSON：逐行 JSON（跳过空行和 ":" 注释行）
    const lines = text.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith(":"));
    if (lines.length > 1) return checkError$1(lines.map(line => parseOne$1(line, text)));

    throw new SyntaxError("模型返回无法解析：" + text.slice(0, 120));
}

// 解析 LLM 返回的推理内容（reasoning / reasoning_content）
// 将 <think>...</think> 形式的内容从 reasoning 字段中剥离出来
function parseReasoning$1(reasoning, content) {
    if (!/<\/think>/.test(reasoning)) return reasoning;

    const parts = reasoning.split("</think>");
    const thinkPart = parts[0].replace("<think>", "");
    return {
        reasoning: thinkPart,
        content: parts[1] + (content || "")
    };
}

const OPEN$1 = "<think>";
const CLOSE$1 = "</think>";

// 计算文本尾部与标签前缀的最长匹配长度
// 用于标签可能被截断在 chunk 边界的情况（如收到 "</thi"）function partialTagLength$1(text, tag) {
    const max = Math.min(tag.length - 1, text.length);
    for (let len = max; len > 0; len--) {
        if (text.endsWith(tag.slice(0, len))) return len;
    }
    return 0;}

// 部分模型（如 MiniMax-M3）会把思考过程以 <think>...</think> 形式混在 content 中
// 这里把它剥离出来：思考片段归 thinkback，其余归正文
// 流式时标签可能分散在多个 chunk，依赖 state.inThink / state.thinkBuf 跨 chunk 记录状态
// 返回 { thinking, content }
function extractThink$1(content, state) {
    const buf = (state.thinkBuf || "") + content;
    state.thinkBuf = "";

    // 正处于思考块内：寻找 </think>
    if (state.inThink) {
        const end = buf.indexOf(CLOSE$1);
        if (end === -1) {
            const hold = partialTagLength$1(buf, CLOSE$1);
            state.thinkBuf = buf.slice(buf.length - hold);
            return { thinking: buf.slice(0, buf.length - hold), content: "" };
        }
        state.inThink = false;
        const rest = extractThink$1(buf.slice(end + CLOSE$1.length), state);
        return { thinking: buf.slice(0, end) + rest.thinking, content: rest.content };
    }

    // 正常正文：寻找 <think>
    const start = buf.indexOf(OPEN$1);
    if (start === -1) {
        const hold = partialTagLength$1(buf, OPEN$1);
        state.thinkBuf = buf.slice(buf.length - hold);
        return { thinking: "", content: buf.slice(0, buf.length - hold) };
    }

    const end = buf.indexOf(CLOSE$1, start);
    if (end !== -1) {
        const rest = extractThink$1(buf.slice(end + CLOSE$1.length), state);
        return {
            thinking: buf.slice(start + OPEN$1.length, end) + rest.thinking,
            content: buf.slice(0, start) + rest.content
        };
    }

    // 有 <think> 无 </think>：进入思考态
    state.inThink = true;
    const body = buf.slice(start + OPEN$1.length);
    const hold = partialTagLength$1(body, CLOSE$1);
    state.thinkBuf = body.slice(body.length - hold);
    return { thinking: body.slice(0, body.length - hold), content: buf.slice(0, start) };
}

// 流结束时调用：冲刷 extractThink 留下的截断残留，按当前所处模式归属输出
function flushThink$1(state) {
    const buf = state.thinkBuf || "";
    state.thinkBuf = "";
    return state.inThink ? { thinking: buf, content: "" } : { thinking: "", content: buf };
}

// 新调用的槽位：保留原始字段形状，只保证 function.arguments 是字符串
function normalizeCall$1(toolCall) {
    const fn = toolCall.function || {};
    return {
        ...toolCall,
        function: {
            ...fn,
            arguments: typeof fn.arguments === "string" ? fn.arguments : ""
        }
    };
}

// 续片：按 index 优先归并，否则追加到最后一个槽位function mergeToolCall$1(state, toolCall) {
    if (!state._toolSlots) state._toolSlots = new Map();

    const calls = state.tool_calls;
    const index = typeof toolCall.index === "number" ? toolCall.index : null;
    const hasId = typeof toolCall.id === "string" && toolCall.id !== "";

    // 带 id 视为新调用；同 id 重复下发时复用已有槽位
    if (hasId) {
        const exist = calls.find(call => call.id === toolCall.id);
        if (exist) {
            appendArguments$1(exist, toolCall);
            return;
        }
        const slot = normalizeCall$1(toolCall);
        calls.push(slot);
        if (index !== null) state._toolSlots.set(index, slot);
        return;
    }

    let slot = index !== null ? state._toolSlots.get(index) : null;
    if (!slot && calls.length) slot = calls[calls.length - 1];

    // 首片就没有 id：建占位槽位，后续分片补齐参数
    if (!slot) {
        slot = normalizeCall$1(toolCall);
        calls.push(slot);
        if (index !== null) state._toolSlots.set(index, slot);
        return;
    }

    appendArguments$1(slot, toolCall);}

function appendArguments$1(slot, toolCall) {
    const fn = toolCall.function || {};
    if (fn.name && !slot.function.name) slot.function.name = fn.name;
    if (typeof fn.arguments === "string") slot.function.arguments += fn.arguments;
}

// 处理单批 choices 数据：累加 content、拼装 tool_calls、回调 thinkback / logback
function handleChoices$1(choices, { logback, thinkback }, state) {
    if (!Array.isArray(choices)) return;

    for (let i = 0; i < choices.length; i++) {
        const delta = choices[i].delta;

        // 推理内容（reasoning / reasoning_content 字段）
        let reasoning = delta.reasoning || delta.reasoning_content;
        if (reasoning) {
            const parsed = parseReasoning$1(reasoning, delta.content);
            if (typeof parsed === "object") {
                reasoning = parsed.reasoning;
                delta.content = parsed.content;
            }
            if (thinkback) thinkback(reasoning);
        }

        // 正文内容：剥离混在 content 中的 <think>...</think> 思考片段
        if (delta.content) {
            const extracted = extractThink$1(delta.content, state);
            if (extracted.thinking && thinkback) thinkback(extracted.thinking);
            if (extracted.content) {
                if (logback) logback(extracted.content);
                state.content += extracted.content;
            }
        }

        // 工具调用分片
        if (Array.isArray(delta.tool_calls)) {
            for (const toolCall of delta.tool_calls) {
                mergeToolCall$1(state, toolCall);
            }
        }
    }
}

// 流结束时调用：把 <think> 标签截断残留冲刷到对应回调
function flushThinkBuffer$1(state, { logback, thinkback }) {
    const flushed = flushThink$1(state);
    if (flushed.thinking && thinkback) thinkback(flushed.thinking);
    if (flushed.content) {
        if (logback) logback(flushed.content);
        state.content += flushed.content;
    }
}

// 统一把各种错误形态收敛成 Error，保证 Promise 一定 settle
function toError$1(value, fallback) {
    if (value instanceof Error) return value;
    if (value && typeof value.message === "string") return new Error(value.message);
    try {
        return new Error(String(value));
    } catch (e) {
        return new Error(fallback || "模型请求失败");
    }
}

// HTTP 错误：尽量带出响应体里的 error.message，方便定位
function errorFromHttp$1(meta, body) {
    const status = meta && meta.status;
    let detail = "";

    if (body) {
        try {
            const parsed = JSON.parse(body);
            const raw = parsed && parsed.error;
            detail = (raw && (raw.message || raw)) || "";
        } catch (e) {
            detail = String(body).slice(0, 200);
        }
        if (detail && typeof detail !== "string") detail = JSON.stringify(detail);
    }

    return new Error("模型服务返回 HTTP " + status + (detail ? "：" + detail : ""));
}

function completions$1(params, logback, thinkback) {
    return new Promise((resolve, reject) => {        const state = { content: "", tool_calls: [] };
        const callbacks = { logback, thinkback };

        let buffer = "";
        let httpError = null;
        let streamError = null;
        let settled = false;

        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        const fail = value => finish(reject, toError$1(value, "模型请求失败"));const body = {
            model: this.model,
            messages: params.messages,
            tools: params.tools ? params.tools.map(tool => tool.description) : [],
            stream: params.stream,
        };
        const temperature = params.temperature != null ? params.temperature : this.temperature;
        const topP = params.topP != null ? params.topP : this.topP;
        const maxTokens = params.maxTokens != null ? params.maxTokens : this.maxTokens;
        if (temperature != null) body.temperature = temperature;
        if (topP != null) body.top_p = topP;
        if (maxTokens != null) body.max_tokens = maxTokens;fetch$1$2({
            url: `${this.baseURL.replace(/\/+$/, "")}/chat/completions`,
            method: "POST",
            headers: {
                "Authorization": `Bearer ${this.apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            timeout: params.timeout != null ? params.timeout : this.timeout,
            signal: params.signal}).then(res => {

            // 非 2xx：非流式等错误体读完再判，流式直接中断
            res.on("http-error", meta => {
                httpError = meta;
                if (params.stream) fail(errorFromHttp$1(meta));
            });

            // 数据流            res.on("data", chunk => {
                if (settled) return;
                if (!params.stream) {
                    buffer += chunk;
                    return;
                }
                let parsed;
                try {
                    parsed = parseString$1(chunk.toString());
                } catch (e) {
                    streamError = e;
                    fail(e);return;
                }
                try {
                    const items = Array.isArray(parsed) ? parsed : [parsed];
                    for (const item of items) handleChoices$1(item.choices, callbacks, state);
                } catch (e) {
                    fail(e);
                }
            });

            // 结束
            res.on("end", () => {
                if (!params.stream) {
                    if (httpError) {
                        fail(errorFromHttp$1(httpError, buffer));
                        return;
                    }
                    try {
                        const parsed = parseString$1(buffer);
                        const choices = parsed && parsed.choices;
                        if (!choices || !choices[0] || !choices[0].message) {
                            throw new Error("模型响应缺少 choices[0].message");
                        }
                        handleChoices$1([{ delta: choices[0].message }], callbacks, state);
                    } catch (e) {
                        fail(e);
                        return;
                    }
                } else if (streamError) {
                    fail(streamError);
                    return;
                } else if (httpError) {
                    fail(errorFromHttp$1(httpError));
                    return;
                }

                // 冲刷 <think> 标签截断残留
                flushThinkBuffer$1(state, callbacks);
                finish(resolve, { content: state.content, tool_calls: state.tool_calls });
            });

            res.on("error", err => fail(err));
        }).catch(err => fail(err));

    });
}

function Model$1(fields) {
    this.model = fields.model;
    this.apiKey = fields.apiKey;
    this.baseURL = fields.baseURL;

    // 可选请求参数：显式传入才写进请求体，保持旧行为不变
    this.temperature = fields.temperature;
    this.topP = fields.topP;
    this.maxTokens = fields.maxTokens;
    this.timeout = fields.timeout;}

Model$1.prototype.completions = completions$1;

/**
 * 根据模型返回的 tool_calls，依次在 _this.tools 中查找匹配的工具并执行，
 * 返回与 tool_calls 等长的结果数组（同步值/异步值都会被规范化）。
 *
 * @param {Object} _this Agent 实例
 * @param {Array}  tool_calls 模型返回的工具调用列表
 * @returns {Promise<Array>} 每个工具的执行结果，未匹配到的槽位会被填入错误说明字符串
 */
function callFuns(_this, tool_calls) {    const tasks = (tool_calls || []).map(call => {
        const fn = (call && call.function) || {};
        const tool = (_this.tools || []).find(
            t => t.description.function.name === fn.name
        );

        if (!tool) {
            return Promise.resolve("工具" + fn.name + "不存在");
        }

        if (typeof tool.execute !== "function") {
            return Promise.resolve("工具" + fn.name + "缺少 execute");
        }

        let args;
        try {
            // 无参工具：arguments 为空字符串或缺失时按 {} 处理
            args = typeof fn.arguments === "string" && fn.arguments.trim() ? JSON.parse(fn.arguments) : {};
        } catch (e) {
            return Promise.resolve("参数解析失败:" + e);
        }

        try {
            // 工具内部报错（含同步抛错）也不要阻断对话，转成字符串继续往下走
            return Promise.resolve(tool.execute(args)).catch(e => "运行出错:" + e);
        } catch (e) {
            return Promise.resolve("运行出错:" + e);}
    });

    return Promise.all(tasks);
}

/**
 * 把一次工具调用的执行结果转成 tool 消息。
 */
function toToolMessage(call, value) {
    return {
        role: "tool",
        tool_call_id: call.id,
        tool_name: call.function.name,
        content: typeof value === "string" ? value : (JSON.stringify(value) + "")
    };
}

/**
 * 把模型响应按 role 追加到 messages，返回是否还有工具调用需要下一轮处理。
 */
function appendAssistantMessage(messages, result) {
    if (result.content) {
        messages.push({ role: "assistant", content: result.content });
    }
    if (result.tool_calls && result.tool_calls.length > 0) {
        messages.push({ role: "assistant", tool_calls: result.tool_calls });
        return true;
    }
    return false;
}

/**
 * 执行模型对话循环：
 * 1. 调用模型获取响应
 * 2. 若返回工具调用，依次执行工具并将结果追加到 messages，继续循环
 * 3. 否则将最终内容 resolve 给调用方
 */
async function runConversation(_this, messages, logback, thinkback) {

    // maxSteps 为 0 表示不限制    const maxSteps = _this.maxSteps > 0 ? _this.maxSteps : Infinity;

    for (let step = 1; step <= maxSteps; step++) {

        const result = await _this.model.completions({
            messages,
            tools: _this.tools,
            stream: _this.stream,
            signal: _this.signal || void 0,
        }, logback, thinkback);

        const hasToolCalls = appendAssistantMessage(messages, result);

        if (!hasToolCalls) {
            return result.content;
        }

        const toolResults = await callFuns(_this, result.tool_calls);

        result.tool_calls.forEach((call, i) => {
            messages.push(toToolMessage(call, toolResults[i]));
        });}

    throw new Error("工具调用步骤超过 maxSteps 上限：" + _this.maxSteps);
}

function initOption(setOption, defaultOption) {
    for (const key in setOption) {
        defaultOption[key] = setOption[key];
    }

    return defaultOption;
}

function CreateTool(ms) {
    this.ms = ms;
}

/**
 * 包装一个工具。
 *
 * @param {object} input description + 可选 execute（缺省即前端工具）
 * @param {object} [options] { timeout } 前端工具等待页面回传的超时毫秒数，0 表示不限制
 */
CreateTool.prototype.create = function ({ description, execute }, options) {
    let _this = this;
    const timeout = options && options.timeout > 0 ? options.timeout : 0;

    return {
        description,
        execute: async function (args) {
            let toolInfo = {
                type: "tool-call",
                status: "pending",
                id: Date.now().toString() + "_" + Math.random().toString(36).substring(2).toUpperCase(),
                name: description.function.name,
                caller: execute ? "backend" : "frontend",
                args
            };

            // 后端工具调用            if (execute) {
                _this.ms.send(toolInfo); // 开始调用工具

                let result, status;
                try {
                    result = await execute(args);
                    status = "success"; // 调用成功
                } catch (error) {
                    result = error;
                    status = "error"; // 调用失败
                }

                _this.ms.send(initOption({ // 结束调用工具
                    status,
                    result
                }, toolInfo));

                // 失败继续抛出，由 callFuns 统一转成给模型的错误文本
                if (status === "error") throw result;

                return result;}

            // 前端工具调用
            let settle = null;
            let timer = null;

            const done = () => {
                if (timer) { clearTimeout(timer); timer = null; }
                delete globalThis[toolInfo.id];
            };

            // 先建好 Promise 再推事件，避免页面同步回传时 _resolve 还不存在
            const waiting = new Promise((resolve, reject) => {
                settle = { resolve, reject };
            });

            globalThis[toolInfo.id] = function (result, status) {
                if (!settle) return;
                const current = settle;
                settle = null;
                done();
                if (status === "error") current.reject(result);
                else current.resolve(result);
            };

            if (timeout > 0) {
                timer = setTimeout(() => {
                    if (!settle) return;
                    const current = settle;
                    settle = null;
                    done();
                    current.reject(new Error("前端工具调用超时：" + description.function.name));
                }, timeout);
            }

            try {
                _this.ms.send(toolInfo); // 开始调用工具
            } catch (error) {
                settle = null;
                done();
                throw error;
            }

            return waiting;
        }
    };
};

function Agent(option) {
    option = option || {};    this.model = new Model$1(option.model);
    this.tools = option.tools || [];
    this.systemPrompt = option.systemPrompt || "";
    this.stream = option.stream || false;

    // 工具调用循环上限，0 表示不限制
    this.maxSteps = option.maxSteps > 0 ? option.maxSteps : 0;

    // 取消信号，透传给每次模型请求
    this.signal = option.signal || null;}

Agent.prototype.generate = function (messages, logback, thinkback) {
    if (!Array.isArray(messages)) messages = [];

    // 注入 system 提示词；首条已是同内容时跳过，避免复用同一数组时累积（原地修改，保持契约）    if (this.systemPrompt) {
        let first = messages[0];
        if (!first || first.role !== "system" || first.content !== this.systemPrompt) {
            messages.unshift({
                role: "system",
                content: this.systemPrompt
            });
        }
    }return runConversation(this, messages, logback, thinkback);
};

// ChatTransportAdapter 的真实实现：
// run() 把 Agent 的流（logback / thinkback / CreateTool 事件）转成 AuiPage 认的 generator；
// response() 把页面工具的返回值回传给 CreateTool 等待中的 Promise（globalThis[toolId]）。

const SYSTEM_PROMPT = [
    "你是 auipage 文档站的助手，只回答与这套框架、这份文档相关的问题。",
    "回答用中文，简洁、具体，能引用篇目时用「第 N 篇」的写法。",
    "需要文档内容时调用工具，不要凭印象编造篇目或代码。",
    "如果你其实是演示模型，不要假装能联网或能执行命令。"
].join("\n");

function createTransport(options) {
    const getProvider = options.getProvider;

    const adapter = new ChatTransportAdapter({
        run: function (request) {
            const provider = getProvider();
            if (!provider) throw new Error("还没有可用的模型配置");

            const context = (request && request.context) || {};
            const messages = (request && request.messages) || [];
            const signal = context.signal;

            // 队列通道：Agent 的回调与工具事件都往这里写，generator 逐条取给 AuiPage
            const queue = [];
            let wake = null;
            let finished = false;
            let failure = null;

            const notify = function () {
                const resume = wake;
                wake = null;
                if (resume) resume();
            };
            const push = function (value) {
                queue.push(value);
                notify();
            };

            const stream = new MessageStream(
                function (info) { push(Object.assign({ type: "tool-call" }, info)); },
                function () { /* 这里没有 SSE 结束语义，留给 generator 收尾 */ }
            );
            const bridge = new CreateTool(stream);

            // 前端工具只给 description，真正执行在 AuiPage；带 scope=adapter 的工具在适配器侧执行
            const baseTools = options.tools || [];
            const demoOnly = provider.protocol === "demo" ? (options.demoTools || []) : [];
            const registry = provider.tools === false ? [] : baseTools.concat(demoOnly);
            const tools = registry.map(function (tool) {
                if (tool.scope === "adapter" && typeof tool.execute === "function") {
                    return bridge.create({ description: tool.description, execute: tool.execute });
                }
                return bridge.create({ description: tool.description });
            });

            const agent = new Agent({
                model: provider.model,
                tools: tools,
                systemPrompt: SYSTEM_PROMPT,
                stream: provider.stream !== false,
                maxSteps: Number(provider.maxSteps) > 0 ? Number(provider.maxSteps) : 3,
                signal: signal
            });
            // Agent 内部会 new Model(option.model)，这里换成工厂产物（真实 Model 或演示 Model）
            agent.model = options.createModel(provider);

            const input = toModelMessages([].concat(context.history || [], messages));

            push({ type: "loading", text: "" });

            agent.generate(
                input,
                function (text) { push({ type: "text", text: text }); },
                function (text) { push({ type: "thinking", text: text }); }
            ).then(function () {
                finished = true;
                notify();
            }, function (error) {
                failure = error;
                finished = true;
                notify();
            });

            return (async function* () {
                while (true) {
                    if (queue.length) {
                        yield queue.shift();
                        continue;
                    }
                    if (finished) {
                        if (failure) throw failure;
                        return;
                    }
                    await new Promise(function (resolve) { wake = resolve; });
                }
            })();
        },

        response: function (type, payload) {
            if (type !== "tool-result" || !payload) return;
            const waiter = globalThis[payload.id];
            if (typeof waiter !== "function") return;
            waiter(payload.result, payload.status);
        }
    });

    return adapter;
}

/*! @auipage/fetch v0.2.0 */
// 极简 EventEmitter：on / off / emit，供 Response 复用
let Emitter$1 = class Emitter {
  constructor() {
    this._events = Object.create(null);
  }

  on(event, listener) {
    if (typeof listener !== 'function') return this;
    const list = this._events[event] || (this._events[event] = []);
    list.push(listener);
    return this;
  }

  off(event, listener) {
    const list = this._events[event];
    if (!list) return this;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) delete this._events[event];
    return this;
  }  emit(event, ...args) {
    const list = this._events[event];
    if (!list || list.length === 0) return false;
    // 复制一份再触发，避免 off 回调过程中影响本次派发
    for (const fn of list.slice()) {
      try {
        fn.apply(null, args);
      } catch (e) {
        // 单个监听器异常不影响其它监听器，也不再冒泡成进程级异常
        console.error(e);
      }
    }
    return true;}
};

// Response：暴露 on/off 事件机制，承载 status / headers / 流式 data/end/error

let Response$1 = class Response extends Emitter$1 {
  constructor() {
    super();    this.status = 0;
    this.headers = {};
    this.ok = false;
    this._done = false; // 标记是否已经 end/error，防止重复触发
    this._sseMode = false; // SSE 模式：按 \n\n 分割事件，提取 data: 字段原始字符串
    this._sseBuffer = ''; // SSE 缓冲区，处理 chunk 边界
    this._cancel = null; // 由 createFetch 注入，用于中断底层请求
    this._errorPending = null; // 消费者还没来得及注册时就发生的错误，注册后补发}

  // 注册监听；error 是一次性终态，注册时若已发生则补发  on(event, listener) {
    super.on(event, listener);
    if (event === 'error' && this._errorPending) {
      const err = this._errorPending;
      this._errorPending = null;
      // 异步补发，避免在注册栈里同步回调
      queueMicrotask(() => this.emit('error', err));
    }
    return this;}

  // 主动取消请求，失败统一从 error 事件返回
  cancel() {
    if (this._cancel) this._cancel();
    return this;
  }

  // 统一读取响应头：浏览器是 Headers 对象，Node 是普通对象
  header(name) {
    const headers = this.headers;
    if (!headers) return undefined;
    if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
    return headers[name];
  }

  // 提供一个统一入口让 adapter 推数据，屏蔽 Emitter 的细节
  _push(type, payload) {
    if (this._done && type !== 'error') return;

    // SSE 模式：缓冲 + 按 \n\n 分割，提取 data: 字段原始字符串    if (type === 'data' && this._sseMode) {
      this._sseBuffer += payload;

      // 按 \n\n 分割出完整事件，最后一段可能不完整
      const parts = this._sseBuffer.split(/\r{0,1}\n\r{0,1}\n/);
      this._sseBuffer = parts.pop();

      for (const part of parts) {
        const payload = this._extractSSEData(part);
        if (payload !== null) {
          this.emit('data', payload);
        }
      }
      return;}

    if (type === 'end') {
      // SSE 模式下，flush 缓冲区残留
      if (this._sseMode && this._sseBuffer.trim()) {
        const payload = this._extractSSEData(this._sseBuffer);
        if (payload !== null) {
          this.emit('data', payload);
        }
        this._sseBuffer = '';
      }
      this._done = true;
    }
    if (type === 'error') {
      this._done = true;
      const listeners = this._events && this._events['error'];
      if (!listeners || listeners.length === 0) {
        // 消费者还没注册监听，先缓存，注册时补发
        this._errorPending = payload;
        return;
      }
    }

    this.emit(type, payload);
  }

  // 从一个 SSE 事件块中提取 data: 字段内容（去掉前缀，多行用 \n 拼接）  _extractSSEData(raw) {
    const dataLines = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith('data:')) {
        dataLines.push(line.replace(/^data:\s*/, '').replace(/\r$/, ''));
      }
    }
    if (dataLines.length === 0) return null;
    return dataLines.join('\n');}
};

// fetch 工厂：注入 adapter，返回对外的 fetch 函数

// 只有普通对象才自动 JSON 序列化，ArrayBufferView / Blob / FormData 等保持原样
function isPlainBody$1(body) {
  return Object.prototype.toString.call(body) === '[object Object]';
}

function createFetch$1(adapter) {  return function fetch(options) {
    // 必须返回 Promise<response>，让调用方能 .then(res => res.on(...))
    return new Promise((resolve, reject) => {
      if (!options || !options.url) {
        reject(new Error('fetch: options.url is required'));
        return;
      }

      // 请求体是普通对象时自动序列化，避免 Node 端 req.write(object) 抛 TypeError
      if (isPlainBody$1(options.body)) {
        options = Object.assign({}, options, { body: JSON.stringify(options.body) });
      }

      const response = new Response$1();
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      let failed = false;

      response._cancel = () => { if (controller) controller.abort(); };

      // adapter 调用前先把 response 交出去，确保 .then(res => ...) 里能立刻 on(...) 注册监听
      // 用 queueMicrotask 推后一拍，避免同步 resolve 后用户立刻注册的监听错过首个 data
      queueMicrotask(() => resolve(response));const clearTimer = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };      const hooks = {
        onResponse(meta) {
          if (meta && typeof meta.status === 'number') {
            response.status = meta.status;
            response.ok = meta.status >= 200 && meta.status < 300;
          }
          if (meta && meta.headers) {
            response.headers = meta.headers;

            // 自动检测 SSE：浏览器 Headers 对象用 get()，Node 的 plain object 用 []
            const contentType =
              (typeof meta.headers.get === 'function' && meta.headers.get('content-type')) ||
              meta.headers['content-type'] ||
              '';
            if (contentType.includes('text/event-stream')) {
              response._sseMode = true;
            }
          }

          // 非 2xx 单独通知：不占用 error 事件、不锁 _done，错误体照常投递
          if (response.status >= 400) {
            response.emit('http-error', { status: response.status, headers: response.headers });
          }
        },
        onData(chunk) {
          response._push('data', chunk);
        },
        onEnd() {
          clearTimer();
          response._push('end');
        },
        onError(err) {
          if (failed) return;
          failed = true;
          clearTimer();
          // 错误同时通过 error 事件 和 catch 暴露，避免遗漏
          response._push('error', err);
          reject(err);
        }
      };const abortWith = (err) => {
        if (controller) controller.abort();
        hooks.onError(err);
      };

      // 超时：到点先中断底层请求，再走统一错误通道
      if (options.timeout > 0) {
        timer = setTimeout(() => {
          timer = null;
          abortWith(new Error('fetch: 请求超时（' + options.timeout + 'ms）'));
        }, options.timeout);
      }

      // 外部 signal
      if (options.signal) {
        if (options.signal.aborted) {
          abortWith(new Error('fetch: 请求已取消'));
          return;
        }
        options.signal.addEventListener('abort', () => {
          abortWith(new Error('fetch: 请求已取消'));
        });
      }

      // 把内部 controller 的 signal 交给 adapter，adapter 可据此中断底层请求
      const requestOptions = controller ? Object.assign({}, options, { signal: controller.signal }) : options;

      let ret;
      try {
        ret = adapter(requestOptions, hooks);
      } catch (err) {
        hooks.onError(err);
        return;
      }
      // adapter 允许返回 Promise，失败也要走同一条错误通道
      if (ret && typeof ret.then === 'function') ret.then(null, hooks.onError);});
  };
}

// 浏览器环境适配器：基于原生 fetch + ReadableStream
// adapter 协议：(options, { onData, onEnd, onError, onResponse }) => void
function browserAdapter$1(options, { onData, onEnd, onError, onResponse }) {
  const { url, method = 'GET', headers = {}, body, signal } = options;

  if (typeof fetch !== 'function') {
    onError(new Error('Global fetch is not available in this environment'));
    return;
  }

  fetch(url, { method, headers, body, signal })
    .then(async (res) => {
      if (typeof onResponse === 'function') {
        onResponse({
          status: res.status || 0,
          headers: res.headers || {}
        });
      }

      // 没有 body（例如 204）直接结束
      if (!res.body) {
        onEnd();
        return;
      }      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');

      // 循环读取流直到 done
      // 用 async IIFE 形式启动，错误统一走 onError
      (async () => {
        try {
          // eslint-disable-next-line no-constant-condition
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              onEnd();
              return;
            }
            // value 是 Uint8Array，解码为字符串
            onData(decoder.decode(value, { stream: true }));}
        } catch (err) {
          onError(err);
        }
      })();
    })
    .catch((err) => onError(err));
}

// Node 环境适配器：基于 http / https，天然流式输出
// adapter 协议：(options, { onData, onEnd, onError, onResponse }) => void
// 运行时不通过顶层 import 静态拉取 node 内置模块，而是 await import 按需加载，
// 避免在浏览器 / bundler 解析阶段触发对 'http' / 'https' / 'url' 的静态分析。
async function nodeAdapter$1(options, { onData, onEnd, onError, onResponse }) {  const [{ default: http }, { default: https }, { URL }] = await Promise.all([
    import('http'),
    import('https'),
    import('url')
  ]);const { url, method = 'GET', headers = {}, body, signal } = options;

  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    onError(e);
    return;
  }

  const isHttps = parsed.protocol === 'https:';
  const lib = isHttps ? https : http;

  const reqOptions = {
    method,
    hostname: parsed.hostname,
    port: parsed.port || (isHttps ? 443 : 80),
    path: parsed.pathname + parsed.search,
    headers
  };  const req = lib.request(reqOptions, (res) => {
    // 把 status / headers 同步给 Response（若上游关心）
    if (typeof onResponse === 'function') {
      onResponse({
        status: res.statusCode || 0,
        headers: res.headers || {}
      });
    }

    res.setEncoding('utf8');
    res.on('data', (chunk) => onData(chunk));
    res.on('end', () => onEnd());
    res.on('error', (err) => onError(err));
  });

  req.on('error', (err) => onError(err));// 取消 / 超时：直接中断底层请求，错误从 req 的 error 事件返回  if (signal) {
    if (signal.aborted) {
      onError(new Error('请求已取消'));
      return;
    }
    signal.addEventListener('abort', () => {
      req.destroy(new Error('请求已取消'));});
  }

  if (body != null) {
    req.write(body);
  }
  req.end();
}

// 入口：环境判断 + 选择 adapter，构造并导出 fetch

// 浏览器存在 window / document；Node 不存在。SSR 环境需要 polyfill 时也能正确走 nodeAdapterconst isBrowser$1 = typeof window !== 'undefined' && typeof window.document !== 'undefined';

const adapter$1 = isBrowser$1 ? browserAdapter$1 : nodeAdapter$1;

const fetch$1$1 = createFetch$1(adapter$1);

// 字符串转 JSON，适配 LLM 返回的各种流式格式：
// 单条 JSON（含 pretty-printed 的多行）、带 "data: " 前缀的 SSE、多条 SSE 事件、NDJSON
function stripDataPrefix(text) {
    return text.replace(/^data:\s*/, "");
}

function tryParse(text) {
    try {
        return { value: JSON.parse(text) };
    } catch (e) {
        return null;
    }
}

function parseOne(text, origin) {
    const parsed = tryParse(stripDataPrefix(text.trim()));
    if (!parsed) throw new SyntaxError("模型返回无法解析：" + String(origin).slice(0, 120));
    return parsed.value;
}

// 错误响应体（{"error":{...}}）直接抛出，交给调用方转成 reject
function checkError(result) {
    if (Array.isArray(result)) {
        for (const item of result) {
            if (item && item.error) throw item.error;
        }
        return result;
    }
    if (result && result.error) throw result.error;
    return result;
}

function parseString (value) {
    let text = String(value == null ? "" : value).trim();

    // 结束标记：可能单独出现，也可能紧跟在最后一条事件后面
    // #doc:done
    text = text.replace(/data:\s*\[DONE\]$/, "").trim();
    if (text === "" || text === "[DONE]") return [];
    // #end

    // 单条：带 data: 前缀或裸 JSON
    let single = tryParse(stripDataPrefix(text)) || tryParse(text);
    if (single) return checkError(single.value);

    // 多条 SSE 事件，以 "\n\ndata: " 分隔
    // #doc:multi
    const parts = text.split(/\r?\n\r?\ndata: /);
    if (parts.length > 1) return checkError(parts.map(part => parseOne(part, text)));
    // #end

    // NDJSON：逐行 JSON（跳过空行和 ":" 注释行）
    const lines = text.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith(":"));
    if (lines.length > 1) return checkError(lines.map(line => parseOne(line, text)));

    throw new SyntaxError("模型返回无法解析：" + text.slice(0, 120));
}

// 解析 LLM 返回的推理内容（reasoning / reasoning_content）
// 将 <think>...</think> 形式的内容从 reasoning 字段中剥离出来
function parseReasoning(reasoning, content) {
    if (!/<\/think>/.test(reasoning)) return reasoning;

    const parts = reasoning.split("</think>");
    const thinkPart = parts[0].replace("<think>", "");
    return {
        reasoning: thinkPart,
        content: parts[1] + (content || "")
    };
}

const OPEN = "<think>";
const CLOSE = "</think>";

// 计算文本尾部与标签前缀的最长匹配长度
// 用于标签可能被截断在 chunk 边界的情况（如收到 "</thi"）
// #doc:partial
function partialTagLength(text, tag) {
    const max = Math.min(tag.length - 1, text.length);
    for (let len = max; len > 0; len--) {
        if (text.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
// #end
}

// 部分模型（如 MiniMax-M3）会把思考过程以 <think>...</think> 形式混在 content 中
// 这里把它剥离出来：思考片段归 thinkback，其余归正文
// 流式时标签可能分散在多个 chunk，依赖 state.inThink / state.thinkBuf 跨 chunk 记录状态
// 返回 { thinking, content }
function extractThink(content, state) {
    const buf = (state.thinkBuf || "") + content;
    state.thinkBuf = "";

    // 正处于思考块内：寻找 </think>
    if (state.inThink) {
        const end = buf.indexOf(CLOSE);
        if (end === -1) {
            const hold = partialTagLength(buf, CLOSE);
            state.thinkBuf = buf.slice(buf.length - hold);
            return { thinking: buf.slice(0, buf.length - hold), content: "" };
        }
        state.inThink = false;
        const rest = extractThink(buf.slice(end + CLOSE.length), state);
        return { thinking: buf.slice(0, end) + rest.thinking, content: rest.content };
    }

    // 正常正文：寻找 <think>
    const start = buf.indexOf(OPEN);
    if (start === -1) {
        const hold = partialTagLength(buf, OPEN);
        state.thinkBuf = buf.slice(buf.length - hold);
        return { thinking: "", content: buf.slice(0, buf.length - hold) };
    }

    const end = buf.indexOf(CLOSE, start);
    if (end !== -1) {
        const rest = extractThink(buf.slice(end + CLOSE.length), state);
        return {
            thinking: buf.slice(start + OPEN.length, end) + rest.thinking,
            content: buf.slice(0, start) + rest.content
        };
    }

    // 有 <think> 无 </think>：进入思考态
    state.inThink = true;
    const body = buf.slice(start + OPEN.length);
    const hold = partialTagLength(body, CLOSE);
    state.thinkBuf = body.slice(body.length - hold);
    return { thinking: body.slice(0, body.length - hold), content: buf.slice(0, start) };
}

// 流结束时调用：冲刷 extractThink 留下的截断残留，按当前所处模式归属输出
function flushThink(state) {
    const buf = state.thinkBuf || "";
    state.thinkBuf = "";
    return state.inThink ? { thinking: buf, content: "" } : { thinking: "", content: buf };
}

// 新调用的槽位：保留原始字段形状，只保证 function.arguments 是字符串
function normalizeCall(toolCall) {
    const fn = toolCall.function || {};
    return {
        ...toolCall,
        function: {
            ...fn,
            arguments: typeof fn.arguments === "string" ? fn.arguments : ""
        }
    };
}

// 续片：按 index 优先归并，否则追加到最后一个槽位
// #doc:merge
function mergeToolCall(state, toolCall) {
    if (!state._toolSlots) state._toolSlots = new Map();

    const calls = state.tool_calls;
    const index = typeof toolCall.index === "number" ? toolCall.index : null;
    const hasId = typeof toolCall.id === "string" && toolCall.id !== "";

    // 带 id 视为新调用；同 id 重复下发时复用已有槽位
    if (hasId) {
        const exist = calls.find(call => call.id === toolCall.id);
        if (exist) {
            appendArguments(exist, toolCall);
            return;
        }
        const slot = normalizeCall(toolCall);
        calls.push(slot);
        if (index !== null) state._toolSlots.set(index, slot);
        return;
    }

    let slot = index !== null ? state._toolSlots.get(index) : null;
    if (!slot && calls.length) slot = calls[calls.length - 1];

    // 首片就没有 id：建占位槽位，后续分片补齐参数
    if (!slot) {
        slot = normalizeCall(toolCall);
        calls.push(slot);
        if (index !== null) state._toolSlots.set(index, slot);
        return;
    }

    appendArguments(slot, toolCall);
// #end
}

function appendArguments(slot, toolCall) {
    const fn = toolCall.function || {};
    if (fn.name && !slot.function.name) slot.function.name = fn.name;
    if (typeof fn.arguments === "string") slot.function.arguments += fn.arguments;
}

// 处理单批 choices 数据：累加 content、拼装 tool_calls、回调 thinkback / logback
function handleChoices(choices, { logback, thinkback }, state) {
    if (!Array.isArray(choices)) return;

    for (let i = 0; i < choices.length; i++) {
        const delta = choices[i].delta;

        // 推理内容（reasoning / reasoning_content 字段）
        let reasoning = delta.reasoning || delta.reasoning_content;
        if (reasoning) {
            const parsed = parseReasoning(reasoning, delta.content);
            if (typeof parsed === "object") {
                reasoning = parsed.reasoning;
                delta.content = parsed.content;
            }
            if (thinkback) thinkback(reasoning);
        }

        // 正文内容：剥离混在 content 中的 <think>...</think> 思考片段
        if (delta.content) {
            const extracted = extractThink(delta.content, state);
            if (extracted.thinking && thinkback) thinkback(extracted.thinking);
            if (extracted.content) {
                if (logback) logback(extracted.content);
                state.content += extracted.content;
            }
        }

        // 工具调用分片
        if (Array.isArray(delta.tool_calls)) {
            for (const toolCall of delta.tool_calls) {
                mergeToolCall(state, toolCall);
            }
        }
    }
}

// 流结束时调用：把 <think> 标签截断残留冲刷到对应回调
function flushThinkBuffer(state, { logback, thinkback }) {
    const flushed = flushThink(state);
    if (flushed.thinking && thinkback) thinkback(flushed.thinking);
    if (flushed.content) {
        if (logback) logback(flushed.content);
        state.content += flushed.content;
    }
}

// 统一把各种错误形态收敛成 Error，保证 Promise 一定 settle
function toError(value, fallback) {
    if (value instanceof Error) return value;
    if (value && typeof value.message === "string") return new Error(value.message);
    try {
        return new Error(String(value));
    } catch (e) {
        return new Error(fallback || "模型请求失败");
    }
}

// HTTP 错误：尽量带出响应体里的 error.message，方便定位
function errorFromHttp(meta, body) {
    const status = meta && meta.status;
    let detail = "";

    if (body) {
        try {
            const parsed = JSON.parse(body);
            const raw = parsed && parsed.error;
            detail = (raw && (raw.message || raw)) || "";
        } catch (e) {
            detail = String(body).slice(0, 200);
        }
        if (detail && typeof detail !== "string") detail = JSON.stringify(detail);
    }

    return new Error("模型服务返回 HTTP " + status + (detail ? "：" + detail : ""));
}

function completions(params, logback, thinkback) {
    return new Promise((resolve, reject) => {

        // #doc:state
        const state = { content: "", tool_calls: [] };
        const callbacks = { logback, thinkback };

        let buffer = "";
        let httpError = null;
        let streamError = null;
        let settled = false;

        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        const fail = value => finish(reject, toError(value, "模型请求失败"));
        // #end

        // #doc:body
        const body = {
            model: this.model,
            messages: params.messages,
            tools: params.tools ? params.tools.map(tool => tool.description) : [],
            stream: params.stream,
        };
        const temperature = params.temperature != null ? params.temperature : this.temperature;
        const topP = params.topP != null ? params.topP : this.topP;
        const maxTokens = params.maxTokens != null ? params.maxTokens : this.maxTokens;
        if (temperature != null) body.temperature = temperature;
        if (topP != null) body.top_p = topP;
        if (maxTokens != null) body.max_tokens = maxTokens;
        // #end

        fetch$1$1({
            url: `${this.baseURL.replace(/\/+$/, "")}/chat/completions`,
            method: "POST",
            headers: {
                "Authorization": `Bearer ${this.apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            timeout: params.timeout != null ? params.timeout : this.timeout,
            signal: params.signal
        // #end
        }).then(res => {

            // 非 2xx：非流式等错误体读完再判，流式直接中断
            res.on("http-error", meta => {
                httpError = meta;
                if (params.stream) fail(errorFromHttp(meta));
            });

            // 数据流
            // #doc:stream
            res.on("data", chunk => {
                if (settled) return;
                if (!params.stream) {
                    buffer += chunk;
                    return;
                }
                let parsed;
                try {
                    parsed = parseString(chunk.toString());
                } catch (e) {
                    streamError = e;
                    fail(e);
            // #end
                    return;
                }
                try {
                    const items = Array.isArray(parsed) ? parsed : [parsed];
                    for (const item of items) handleChoices(item.choices, callbacks, state);
                } catch (e) {
                    fail(e);
                }
            });

            // 结束
            res.on("end", () => {
                if (!params.stream) {
                    if (httpError) {
                        fail(errorFromHttp(httpError, buffer));
                        return;
                    }
                    try {
                        const parsed = parseString(buffer);
                        const choices = parsed && parsed.choices;
                        if (!choices || !choices[0] || !choices[0].message) {
                            throw new Error("模型响应缺少 choices[0].message");
                        }
                        handleChoices([{ delta: choices[0].message }], callbacks, state);
                    } catch (e) {
                        fail(e);
                        return;
                    }
                } else if (streamError) {
                    fail(streamError);
                    return;
                } else if (httpError) {
                    fail(errorFromHttp(httpError));
                    return;
                }

                // 冲刷 <think> 标签截断残留
                flushThinkBuffer(state, callbacks);
                finish(resolve, { content: state.content, tool_calls: state.tool_calls });
            });

            res.on("error", err => fail(err));
        }).catch(err => fail(err));

    });
}

// #doc:ctor
function Model(fields) {
    this.model = fields.model;
    this.apiKey = fields.apiKey;
    this.baseURL = fields.baseURL;

    // 可选请求参数：显式传入才写进请求体，保持旧行为不变
    this.temperature = fields.temperature;
    this.topP = fields.topP;
    this.maxTokens = fields.maxTokens;
    this.timeout = fields.timeout;
// #end
}

Model.prototype.completions = completions;

// 模型服务配置：默认种子 + 本地持久化（增删改由设置页驱动）

const KEY = "auipage.docs.agent.v1.providers";

const DEMO_ID = "demo";
const OLLAMA_ID = "ollama-local";

function seed() {
    return {
        schema: 1,
        activeId: DEMO_ID,
        list: [
            {
                id: OLLAMA_ID,
                name: "Ollama 本地",
                protocol: "openai",
                builtin: false,
                readonly: false,
                baseURL: "http://localhost:11434/v1",
                model: "qwen3.5",
                apiKey: "",
                temperature: 0.7,
                topP: 1,
                maxTokens: 2048,
                timeout: 60000,
                tools: true,
                stream: true,
                maxSteps: 3,
                description: "本机推理，零数据外传"
            },
            {
                id: DEMO_ID,
                name: "本地模型（演示）",
                protocol: "demo",
                builtin: true,
                readonly: true,
                model: "auipage-demo",
                description: "无需联网与密钥，用预置脚本演示完整对话与工具流程"
            }
        ]
    };
}

function normalize(value) {
    if (!value || !Array.isArray(value.list) || !value.list.length) return seed();

    // 演示模型必须一直在：用户即使旧数据里没有它，也补回来
    if (!value.list.some((item) => item && item.id === DEMO_ID)) {
        value.list = value.list.concat(seed().list.filter((item) => item.id === DEMO_ID));
    }
    if (!value.list.some((item) => item && item.id === value.activeId)) {
        value.activeId = value.list[0].id;
    }
    // 旧配置补齐新增字段，避免 undefined 传到模型层
    value.list = value.list.map(function (item) {
        if (!item || item.protocol === "demo") return item;
        return Object.assign({
            temperature: 0.7,
            topP: 1,
            maxTokens: 2048,
            timeout: 60000,
            tools: true,
            stream: true,
            maxSteps: 3
        }, item);
    });
    value.schema = 1;
    return value;
}

function loadProviders() {
    try {
        const raw = localStorage.getItem(KEY);
        if (!raw) return seed();
        return normalize(JSON.parse(raw));
    } catch (e) {
        return seed();
    }
}

function saveProviders(state) {
    try {
        localStorage.setItem(KEY, JSON.stringify(normalize(state)));
        return true;
    } catch (e) {
        // 隐私模式或配额满：不阻断对话，只在界面上提示
        return false;
    }
}

function activeProvider(state) {
    const list = state.list || [];
    return list.find((item) => item.id === state.activeId) || list[0];
}

function setActive(state, id) {
    if (!(state.list || []).some((item) => item.id === id)) return state;
    state.activeId = id;
    saveProviders(state);
    return state;
}

function isDemo(provider) {
    return !!provider && provider.protocol === "demo";
}

function newProviderId() {
    return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// 新增或就地更新一条配置（编辑时保留 id）
function upsertProvider(state, input) {
    const item = {
        id: input.id || newProviderId(),
        name: String(input.name || "").trim() || "自定义模型",
        protocol: "openai",
        builtin: false,
        readonly: false,
        baseURL: String(input.baseURL || "").trim(),
        model: String(input.model || "").trim(),
        apiKey: String(input.apiKey || ""),
        temperature: input.temperature === "" || input.temperature == null ? 0.7 : Number(input.temperature),
        topP: input.topP === "" || input.topP == null ? 1 : Number(input.topP),
        maxTokens: Number(input.maxTokens) || 2048,
        timeout: Number(input.timeout) || 60000,
        tools: input.tools !== false,
        stream: input.stream !== false,
        maxSteps: Number(input.maxSteps) || 3,
        description: "浏览器直连的自定义服务"
    };

    const index = (state.list || []).findIndex((one) => one && one.id === item.id);
    if (index >= 0) {
        const old = state.list[index];
        if (old.readonly) return state;
        state.list[index] = item;
    } else {
        state.list.push(item);
    }
    saveProviders(state);
    return state;
}

function removeProvider(state, id) {
    const target = (state.list || []).find((one) => one && one.id === id);
    if (!target || target.readonly) return state;
    state.list = state.list.filter((one) => one.id !== id);
    if (state.activeId === id) state.activeId = DEMO_ID;
    saveProviders(state);
    return state;
}

// 把检索结果拼成「摘录式」回答：只用原文句子，附命中清单，不生成新事实。

// 只覆盖文档里真实出现的说法，不做通用近义词猜测
const ALIASES = [
    [/零依赖|不用装|无依赖|不装依赖/, "一个包都不用 npm install 依赖"],
    [/会话历史|历史消息|消息历史/, "会话 历史 message history toModelMessages"],
    [/一轮对话|一轮/, "一轮对话 runConversation"],
    [/前端工具|后端工具/, "前端工具 后端工具 CreateTool"] ,
    [/跨域|连不上|CORS/, "跨域 CORS"],
    [/流式|SSE/, "流式 SSE 解析"]
];

function expand(query) {
    let text = String(query || "");
    ALIASES.forEach(function (pair) {
        if (pair[0].test(text)) text += " " + pair[1];
    });
    return text;
}

function docsBase() {
    return window.__AGH_DOCS_BASE__ || "";
}

function pageRel() {
    return window.__AGH_PAGE__ || "";
}

function sentences(text) {
    const list = String(text || "")
        .split(/(?<=[。！？；])/)
        .map(function (item) { return item.trim(); })
        .filter(Boolean);
    return list.length ? list : String(text || "").trim() ? [String(text).trim()] : [];
}

function cut(text, max) {
    const flat = String(text || "").replace(/\s+/g, " ");
    if (flat.length <= max) return flat;
    return flat.slice(0, max - 1) + "…";
}

function bestSentence(section, query) {
    const parts = sentences(section.text);
    if (!parts.length) return "";
    const tokens = Array.from(new Set(tokenize(query)));
    let best = parts[0];
    let bestScore = -1;
    parts.forEach(function (part, index) {
        let hits = 0;
        tokens.forEach(function (token) {
            if (part.toLowerCase().includes(token)) hits += 1;
        });
        const score = hits * 2 - index * 0.2;
        if (score > bestScore) {
            bestScore = score;
            best = part;
        }
    });
    return best;
}

function directAnswer(section, query) {
    const parts = sentences(section.text);
    if (!parts.length) return "";
    let answer = bestSentence(section, query);
    const next = parts[parts.indexOf(answer) + 1];
    if (answer.length < 50 && next && answer.length + next.length <= 120) answer += next;
    if (answer.length <= 128) return answer;
    const head = answer.slice(0, 126);
    const comma = Math.max(head.lastIndexOf("，"), head.lastIndexOf("；"), head.lastIndexOf("、"));
    return (comma > 60 ? head.slice(0, comma) : head) + "…";
}

function pointOf(section, query) {
    return cut(bestSentence(section, query), 78);
}

function hitsHtml(results) {
    const top = results.slice(0, 5);
    const pages = new Set(top.map(function (item) { return item.page; })).size;
    const items = top.map(function (item) {
        return {
            href: docsBase() + item.page + "#" + item.anchor,
            label: "《" + item.pageTitle + "》" + (item.heading ? " · " + item.heading : "")
        };
    });
    // 结构化标记交给渲染层拼 DOM，避免把模型输出当 HTML 直接塞进页面
    return "%%HITS " + JSON.stringify({
        title: "命中 " + top.length + " 处 · " + pages + " 篇",
        items: items
    });
}

function buildAnswer(query, results) {
    const top = results[0];
    const answer = directAnswer(top, query);
    const lines = ["关于「" + cut(query, 22) + "」：", "", answer];
    let bodyLength = answer.length + 12;

    const used = new Set([top.page + "#" + top.anchor]);
    const points = [];
    results.slice(1).forEach(function (item) {
        if (points.length >= 2) return;
        const id = item.page + "#" + item.anchor;
        if (used.has(id)) return;
        const point = pointOf(item, query);
        if (!point || point === answer) return;
        const line = "- " + point + "（" + item.pageTitle + " · " + item.heading + "）";
        if (bodyLength + line.length > 330) return;
        used.add(id);
        bodyLength += line.length;
        points.push(line);
    });

    if (points.length) {
        lines.push("", "这几处也相关：");
        points.forEach(function (line) { lines.push(line); });
    }
    lines.push("", hitsHtml(results));
    return lines.join("\n");
}

async function retrieveAnswer(query) {
    const index = await loadIndex();
    if (!index) return { ok: false, text: "", think: "", results: [] };

    const results = rank(expand(query), { pageRel: pageRel() });
    const top = results[0];
    if (!top || top.score < 10) {
        return { ok: false, text: "", think: "文档里没有足够接近的内容。", results: results.slice(0, 3) };
    }

    const pages = new Set(results.slice(0, 5).map(function (item) { return item.page; })).size;
    return {
        ok: true,
        text: buildAnswer(query, results),
        think: "在 " + (index.docs.length || 0) + " 节文档里检索，命中 " + Math.min(results.length, 5) + " 处（" + pages + " 篇），按原文整理回答。",
        results: results
    };
}

function noHitAnswer(query, results) {
    const near = results && results.length
        ? "比较接近的是《" + results[0].pageTitle + "》里的「" + results[0].heading + "」，但没有直接对应这句话的段落。"
        : "这套文档里暂时没有相关内容。";
    return [
        "文档里没有直接写到「" + cut(query, 20) + "」。",
        "",
        near,
        "",
        "可以换成文档里的说法再问一次：",
        "",
        "- `流式解析怎么做`",
        "- `工具是前端跑还是后端跑`",
        "- `零依赖是怎么做到的`"
    ].join("\n");
}

// 演示模型：不联网、不发请求，用预置脚本走完「真实」的框架链路。
// 契约与 @auipage/model 的 Model 完全一致：completions(params, logback, thinkback) → { content, tool_calls }


const SLICE = 3;      // 每次吐几个字
const TICK = 16;      // 每片间隔毫秒

function lastUserText(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        const item = messages[i];
        if (item && item.role === "user") {
            if (typeof item.content === "string") return item.content;
            if (Array.isArray(item.content)) {
                return item.content.map((p) => (p && p.text) || "").join("");
            }
        }
    }
    return "";
}

function lastToolMessages(messages) {
    const list = [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const item = messages[i];
        if (!item || item.role !== "tool") break;
        list.unshift(item);
    }
    return list;
}

/* ------------------------------------------------------------------ 脚本库 */

function introAnswer() {
    return [
        "auipage 是一个「智能体网页」开发框架，把一次对话拆成四段可替换的零件：",
        "",
        "- **@auipage/fetch** —— 一次请求返回两个东西：一个 Promise，和一个能一直 `on(\"data\")` 的对象；",
        "- **@auipage/model** —— 拼 `/chat/completions`、解析 SSE、把 `tool_calls` 按 `index` 归并；",
        "- **@auipage/agent** —— `maxSteps` 工具循环：模型要工具就执行、要文本就收尾；",
        "- **@auipage/core** —— `AuiPage` 管一轮对话的状态：合并带、工具卡片、停止与取消、入库。",
        "",
        "你现在看到的这个面板就是完整用了这四个包：界面只是适配器，对话状态全部由 `AuiPage` 驱动。"
    ].join("\n");
}

function toolAnswer() {
    return [
        "工具调用在 auipage 里是**两条通道**，这个面板把两条都跑了一遍：",
        "",
        "1. **后端工具**：`CreateTool.create({ description, execute })` 里带 `execute`，`await` 完直接返回结果；",
        "2. **前端工具**：不带 `execute`，`CreateTool` 抛一个 `tool-call` 事件给页面，页面执行完再用",
        "   `ChatTransport.response(\"tool-result\", { id, result, status })` 回传——`globalThis[toolId]` 就是那个等待中的 Promise。",
        "",
        "所以「模型说要用工具」和「工具在哪跑」是两件事：模型只管要，跑在哪由 `caller` 决定。",
        "你可以直接问「我现在在看哪一篇」来触发一次工具调用，卡片会出现 `pending → success`。"
    ].join("\n");
}

function corsAnswer() {
    return [
        "连不上通常不是这个面板坏了，而是**浏览器在拦跨域请求**：",
        "",
        "- Ollama 默认只允许同源，需要 `OLLAMA_ORIGINS=*` 再重启；",
        "- 官方 OpenAI 与多数国内网关默认不许浏览器直连；",
        "- 文档站如果是 `https`，直连 `http://localhost` 还会被**混合内容**拦掉。",
        "",
        "三种解法：给服务端加 CORS 头、用同源前缀做代理、或临时用 `--disable-web-security` 的独立浏览器配置。",
        "设置页里的「诊断」会直接告诉你卡在哪一层（跨域、预检、鉴权还是地址不通）。"
    ].join("\n");
}

function stopAnswer() {
    return [
        "`AuiPage` 把「停止」和「取消」当两个语义处理：",
        "",
        "- `stop()`：停止继续生成，但已经生成的内容会正常入库；",
        "- `cancel()`：取消这次对话，`status: \"cancelled\"`，是否入库交给 `MessageHistory.append` 决定。",
        "",
        "两者最后都落到 `_requestEnd` → `controller.abort()`，所以底层 HTTP 是真的断了，不是只停界面。",
        "你可以发一句长回答然后点停止，观察气泡上出现「已停止」。"
    ].join("\n");
}

function threadAnswer() {
    return [
        "会话历史分三层，都不会互相污染：",
        "",
        "- `ThreadList`：会话列表与归档；",
        "- `MessageHistory`：按轮分组的消息，入库前会用 `toHistoryMessages` 把相邻同角色焊成一条；",
        "- `AuiPage.currentMessages`：当前会话的内存副本，切会话时整体换掉。",
        "",
        "这个面板的会话是内存态（刷新会丢），持久化在 W4 阶段接上。"
    ].join("\n");
}

function fallbackAnswer() {
    return [
        "我是**本地演示模型**：回答来自预置脚本 + 本地文档检索，不联网、不调用任何真实模型。",
        "",
        "这样你能在没有任何配置的情况下，完整体验一遍「流式输出、工具卡片、停止、入库」。",
        "",
        "问文档里的实现细节时，我会先检索 23 页原文，再摘句子回答，并给出命中位置。",
        "",
        "可以试试问我（点一下会填进输入框）：",
        "",
        "- `auipage 是什么`",
        "- `工具是怎么调用的`",
        "- `我现在在看哪一篇`（会真的触发一次工具调用）",
        "- `连不上模型怎么办`"
    ].join("\n");
}

function parseToolContent(item) {
    try {
        return JSON.parse(item.content);
    } catch (e) {
        return item.content;
    }
}

function afterToolAnswer(items) {
    const names = items.map(function (item) { return item.tool_name || ""; });
    const values = items.map(parseToolContent);
    const lines = ["工具返回了，这一轮一共 " + items.length + " 次调用：", ""];

    values.forEach(function (value, i) {
        const name = names[i] || "tool";
        if (name === "page_info" && value && typeof value === "object") {
            lines.push("- **page_info**：当前页《" + (value.title || "未知") + "》，分组 " + (value.section || "未标注") + "；");
        } else if (name === "list_pages" && value && typeof value === "object") {
            lines.push("- **list_pages**：侧栏 " + (value.count || 0) + " 个链接，分组 " + ((value.groups || []).join(" / ") || "未分组") + "；");
        } else if (name === "doc_stats" && value && typeof value === "object") {
            lines.push("- **doc_stats**：索引收录 " + (value.pages || 0) + " 页 / " + (value.sections || 0) + " 节；");
        } else if (name === "demo_fail") {
            lines.push("- **demo_fail**：失败了 —— " + String(value || "未知错误").slice(0, 80) + "；");
        } else if (name === "deep_dive") {
            lines.push("- **deep_dive**：用户的选择是「" + String(value && value.topic || value || "继续") + "」；");
        } else {
            lines.push("- **" + name + "**：" + String(value).slice(0, 80) + "；");
        }
    });

    lines.push("");
    lines.push("上面的结果都经 `role: \"tool\"` 消息回灌后才生成这段回答；失败的工具不会中断循环，会被转成文本继续走。");
    return lines.join("\n");
}

/* ------------------------------------------------------------------ 意图路由 */

async function plan(messages) {
    const tools = lastToolMessages(messages);
    if (tools.length) {
        return { think: "工具结果回来了，整理一下。", text: afterToolAnswer(tools), calls: [] };
    }

    const q = lastUserText(messages);

    if (/并行|两个工具|多项工具|属于哪个分组/.test(q)) {
        return {
            think: "这个问题可以同时问页面和文档目录，一次发两个工具调用。",
            text: "我同时查一下当前页和文档目录。",
            calls: [
                { name: "page_info", args: "{}" },
                { name: "list_pages", args: "{}" }
            ]
        };
    }
    if (/哪一篇|这篇|当前|页面|我在看/.test(q)) {
        return {
            think: "这个问题需要知道用户当前页面，先调 page_info 工具。",
            text: "我先看一下你正停在哪个页面。",
            calls: [{ name: "page_info", args: "{}" }]
        };
    }
    if (/索引|收录|多少页|多少节|文档统计/.test(q)) {
        return {
            think: "问索引规模，调适配器侧工具 doc_stats。",
            text: "我读一下构建出来的索引统计。",
            calls: [{ name: "doc_stats", args: "{}" }]
        };
    }
    if (/展开|深挖|确认卡|自定义卡/.test(q)) {
        return {
            think: "需要一张自定义交互卡，调 deep_dive。",
            text: "我给你弹一张确认卡，你决定要不要继续。",
            calls: [{ name: "deep_dive", args: JSON.stringify({ topic: "当前小节" }) }]
        };
    }
    if (/工具失败|失败演示|故意失败/.test(q)) {
        return {
            think: "演示失败路径，调 demo_fail。",
            text: "这次故意让工具失败，观察错误如何回灌。",
            calls: [{ name: "demo_fail", args: "{}" }]
        };
    }
    if (/auipage\s*是什么|auipage是什么|介绍.{0,4}auipage|auipage.{0,4}框架/.test(q)) {
        return { think: "问的是产品本身，按四个包的结构讲。", text: introAnswer(), call: null };
    }
    if (/工具是怎么被调用的|工具怎么调用|tool.{0,6}调用/.test(q)) {
        return { think: "工具问题是这套框架的核心，先讲两条通道。", text: toolAnswer(), call: null };
    }
    if (/跨域|CORS|cors|连不上|报错|401|403/.test(q)) {
        return { think: "连不上绝大多数是跨域，按三层排查讲。", text: corsAnswer(), call: null };
    }
    if (/停止|取消|stop|cancel|中断/.test(q)) {
        return { think: "停止与取消的语义容易混，讲清楚两者差异。", text: stopAnswer(), call: null };
    }
    if (/会话|历史|thread|归档/.test(q)) {
        return { think: "会话分三层，按存储边界讲。", text: threadAnswer(), call: null };
    }
    const found = await retrieveAnswer(q);
    if (found.ok) {
        return { think: found.think, text: found.text, call: null };
    }
    return {
        think: "脚本没命中，文档检索也没有足够接近的段落。",
        text: q ? noHitAnswer(q, found.results) : fallbackAnswer(),
        call: null
    };
}

/* ------------------------------------------------------------------ 模型实现 */

function DemoModel() {
    this.model = "auipage-demo";
    this.id = DEMO_ID;
}

DemoModel.prototype.completions = function (params, logback, thinkback) {
    const signal = params.signal;
    const messages = params.messages || [];

    return Promise.resolve(plan(messages)).then(function (planned) {
        return new Promise(function (resolve, reject) {
        let content = "";
        let aborted = false;
        const calls = (planned.calls && planned.calls.length)
            ? planned.calls
            : (planned.call ? [planned.call] : []);

        // 步骤队列：先思考、再正文、最后（可选）抛 tool_calls
        const steps = [];
        if (planned.think) steps.push({ kind: "think", text: planned.think });
        if (planned.text) steps.push({ kind: "text", text: planned.text });
        if (calls.length) steps.push({ kind: "call" });

        let stepIndex = 0;
        let cursor = 0;

        const stop = function () {
            if (aborted) return;
            aborted = true;
            const error = new Error("已取消");
            error.name = "AbortError";
            reject(error);
        };

        if (signal) {
            if (signal.aborted) return reject(new Error("已取消"));
            signal.addEventListener("abort", stop, { once: true });
        }

        const tick = function () {
            if (aborted) return;

            const step = steps[stepIndex];
            if (!step) {
                if (!calls.length) return resolve({ content: content, tool_calls: [] });
                return resolve({
                    content: content,
                    tool_calls: calls.map(function (call, i) {
                        return {
                            id: "call_" + Date.now().toString(36) + "_" + i,
                            type: "function",
                            function: { name: call.name, arguments: call.args }
                        };
                    })
                });
            }

            if (step.kind === "call") {
                stepIndex++;
                return setTimeout(tick, TICK);
            }

            const piece = step.text.slice(cursor, cursor + SLICE);
            if (!piece) {
                stepIndex++;
                cursor = 0;
                return setTimeout(tick, TICK);
            }
            cursor += SLICE;

            if (step.kind === "think") {
                if (thinkback) thinkback(piece);
            } else {
                content += piece;
                if (logback) logback(piece);
            }
            setTimeout(tick, TICK);
        };

        setTimeout(tick, 220);
        });
    });
};

// 模型工厂：真实配置走 @auipage/model 的 Model，演示配置走本地 DemoModel

function createModel(provider) {
    if (provider && provider.protocol === "demo") return new DemoModel();
    return new Model({
        model: provider.model,
        apiKey: provider.apiKey,
        baseURL: provider.baseURL,
        temperature: provider.temperature,
        topP: provider.topP,
        maxTokens: provider.maxTokens,
        timeout: provider.timeout
    });
}

function describeProvider(provider) {
    if (!provider) return "未配置模型";
    if (provider.protocol === "demo") return "演示模式 · 不联网";
    return provider.model + " · " + shortHost(provider.baseURL);
}

function shortHost(url) {
    try {
        return new URL(url).host;
    } catch (e) {
        return String(url || "").replace(/^https?:\/\//, "").split("/")[0];
    }
}

// 极简 EventEmitter：on / off / emit，供 Response 复用
class Emitter {
  constructor() {
    this._events = Object.create(null);
  }

  on(event, listener) {
    if (typeof listener !== 'function') return this;
    const list = this._events[event] || (this._events[event] = []);
    list.push(listener);
    return this;
  }

  off(event, listener) {
    const list = this._events[event];
    if (!list) return this;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) delete this._events[event];
    return this;
  }

  // #doc:emit
  emit(event, ...args) {
    const list = this._events[event];
    if (!list || list.length === 0) return false;
    // 复制一份再触发，避免 off 回调过程中影响本次派发
    for (const fn of list.slice()) {
      try {
        fn.apply(null, args);
      } catch (e) {
        // 单个监听器异常不影响其它监听器，也不再冒泡成进程级异常
        console.error(e);
      }
    }
    return true;
  // #end
  }
}

// Response：暴露 on/off 事件机制，承载 status / headers / 流式 data/end/error

class Response extends Emitter {
  constructor() {
    super();
    // #doc:state
    this.status = 0;
    this.headers = {};
    this.ok = false;
    this._done = false; // 标记是否已经 end/error，防止重复触发
    this._sseMode = false; // SSE 模式：按 \n\n 分割事件，提取 data: 字段原始字符串
    this._sseBuffer = ''; // SSE 缓冲区，处理 chunk 边界
    this._cancel = null; // 由 createFetch 注入，用于中断底层请求
    this._errorPending = null; // 消费者还没来得及注册时就发生的错误，注册后补发
    // #end
  }

  // 注册监听；error 是一次性终态，注册时若已发生则补发
  // #doc:replay
  on(event, listener) {
    super.on(event, listener);
    if (event === 'error' && this._errorPending) {
      const err = this._errorPending;
      this._errorPending = null;
      // 异步补发，避免在注册栈里同步回调
      queueMicrotask(() => this.emit('error', err));
    }
    return this;
  // #end
  }

  // 主动取消请求，失败统一从 error 事件返回
  cancel() {
    if (this._cancel) this._cancel();
    return this;
  }

  // 统一读取响应头：浏览器是 Headers 对象，Node 是普通对象
  header(name) {
    const headers = this.headers;
    if (!headers) return undefined;
    if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
    return headers[name];
  }

  // 提供一个统一入口让 adapter 推数据，屏蔽 Emitter 的细节
  _push(type, payload) {
    if (this._done && type !== 'error') return;

    // SSE 模式：缓冲 + 按 \n\n 分割，提取 data: 字段原始字符串
    // #doc:sse
    if (type === 'data' && this._sseMode) {
      this._sseBuffer += payload;

      // 按 \n\n 分割出完整事件，最后一段可能不完整
      const parts = this._sseBuffer.split(/\r{0,1}\n\r{0,1}\n/);
      this._sseBuffer = parts.pop();

      for (const part of parts) {
        const payload = this._extractSSEData(part);
        if (payload !== null) {
          this.emit('data', payload);
        }
      }
      return;
    // #end
    }

    if (type === 'end') {
      // SSE 模式下，flush 缓冲区残留
      if (this._sseMode && this._sseBuffer.trim()) {
        const payload = this._extractSSEData(this._sseBuffer);
        if (payload !== null) {
          this.emit('data', payload);
        }
        this._sseBuffer = '';
      }
      this._done = true;
    }
    if (type === 'error') {
      this._done = true;
      const listeners = this._events && this._events['error'];
      if (!listeners || listeners.length === 0) {
        // 消费者还没注册监听，先缓存，注册时补发
        this._errorPending = payload;
        return;
      }
    }

    this.emit(type, payload);
  }

  // 从一个 SSE 事件块中提取 data: 字段内容（去掉前缀，多行用 \n 拼接）
  // #doc:extract
  _extractSSEData(raw) {
    const dataLines = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith('data:')) {
        dataLines.push(line.replace(/^data:\s*/, '').replace(/\r$/, ''));
      }
    }
    if (dataLines.length === 0) return null;
    return dataLines.join('\n');
  // #end
  }
}

// fetch 工厂：注入 adapter，返回对外的 fetch 函数

// 只有普通对象才自动 JSON 序列化，ArrayBufferView / Blob / FormData 等保持原样
function isPlainBody(body) {
  return Object.prototype.toString.call(body) === '[object Object]';
}

function createFetch(adapter) {
  // #doc:factory
  return function fetch(options) {
    // 必须返回 Promise<response>，让调用方能 .then(res => res.on(...))
    return new Promise((resolve, reject) => {
      if (!options || !options.url) {
        reject(new Error('fetch: options.url is required'));
        return;
      }

      // 请求体是普通对象时自动序列化，避免 Node 端 req.write(object) 抛 TypeError
      if (isPlainBody(options.body)) {
        options = Object.assign({}, options, { body: JSON.stringify(options.body) });
      }

      const response = new Response();
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      let failed = false;

      response._cancel = () => { if (controller) controller.abort(); };

      // adapter 调用前先把 response 交出去，确保 .then(res => ...) 里能立刻 on(...) 注册监听
      // 用 queueMicrotask 推后一拍，避免同步 resolve 后用户立刻注册的监听错过首个 data
      queueMicrotask(() => resolve(response));
  // #end

      const clearTimer = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };

      // #doc:hooks
      const hooks = {
        onResponse(meta) {
          if (meta && typeof meta.status === 'number') {
            response.status = meta.status;
            response.ok = meta.status >= 200 && meta.status < 300;
          }
          if (meta && meta.headers) {
            response.headers = meta.headers;

            // 自动检测 SSE：浏览器 Headers 对象用 get()，Node 的 plain object 用 []
            const contentType =
              (typeof meta.headers.get === 'function' && meta.headers.get('content-type')) ||
              meta.headers['content-type'] ||
              '';
            if (contentType.includes('text/event-stream')) {
              response._sseMode = true;
            }
          }

          // 非 2xx 单独通知：不占用 error 事件、不锁 _done，错误体照常投递
          if (response.status >= 400) {
            response.emit('http-error', { status: response.status, headers: response.headers });
          }
        },
        onData(chunk) {
          response._push('data', chunk);
        },
        onEnd() {
          clearTimer();
          response._push('end');
        },
        onError(err) {
          if (failed) return;
          failed = true;
          clearTimer();
          // 错误同时通过 error 事件 和 catch 暴露，避免遗漏
          response._push('error', err);
          reject(err);
        }
      };
      // #end

      // #doc:abort
      const abortWith = (err) => {
        if (controller) controller.abort();
        hooks.onError(err);
      };

      // 超时：到点先中断底层请求，再走统一错误通道
      if (options.timeout > 0) {
        timer = setTimeout(() => {
          timer = null;
          abortWith(new Error('fetch: 请求超时（' + options.timeout + 'ms）'));
        }, options.timeout);
      }

      // 外部 signal
      if (options.signal) {
        if (options.signal.aborted) {
          abortWith(new Error('fetch: 请求已取消'));
          return;
        }
        options.signal.addEventListener('abort', () => {
          abortWith(new Error('fetch: 请求已取消'));
        });
      }

      // 把内部 controller 的 signal 交给 adapter，adapter 可据此中断底层请求
      const requestOptions = controller ? Object.assign({}, options, { signal: controller.signal }) : options;

      let ret;
      try {
        ret = adapter(requestOptions, hooks);
      } catch (err) {
        hooks.onError(err);
        return;
      }
      // adapter 允许返回 Promise，失败也要走同一条错误通道
      if (ret && typeof ret.then === 'function') ret.then(null, hooks.onError);
      // #end
    });
  };
}

// 浏览器环境适配器：基于原生 fetch + ReadableStream
// adapter 协议：(options, { onData, onEnd, onError, onResponse }) => void
function browserAdapter(options, { onData, onEnd, onError, onResponse }) {
  const { url, method = 'GET', headers = {}, body, signal } = options;

  if (typeof fetch !== 'function') {
    onError(new Error('Global fetch is not available in this environment'));
    return;
  }

  fetch(url, { method, headers, body, signal })
    .then(async (res) => {
      if (typeof onResponse === 'function') {
        onResponse({
          status: res.status || 0,
          headers: res.headers || {}
        });
      }

      // 没有 body（例如 204）直接结束
      if (!res.body) {
        onEnd();
        return;
      }

      // #doc:read
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');

      // 循环读取流直到 done
      // 用 async IIFE 形式启动，错误统一走 onError
      (async () => {
        try {
          // eslint-disable-next-line no-constant-condition
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              onEnd();
              return;
            }
            // value 是 Uint8Array，解码为字符串
            onData(decoder.decode(value, { stream: true }));
      // #end
          }
        } catch (err) {
          onError(err);
        }
      })();
    })
    .catch((err) => onError(err));
}

// Node 环境适配器：基于 http / https，天然流式输出
// adapter 协议：(options, { onData, onEnd, onError, onResponse }) => void
// 运行时不通过顶层 import 静态拉取 node 内置模块，而是 await import 按需加载，
// 避免在浏览器 / bundler 解析阶段触发对 'http' / 'https' / 'url' 的静态分析。
async function nodeAdapter(options, { onData, onEnd, onError, onResponse }) {
  // #doc:lazy
  const [{ default: http }, { default: https }, { URL }] = await Promise.all([
    import('http'),
    import('https'),
    import('url')
  ]);
  // #end

  const { url, method = 'GET', headers = {}, body, signal } = options;

  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    onError(e);
    return;
  }

  const isHttps = parsed.protocol === 'https:';
  const lib = isHttps ? https : http;

  const reqOptions = {
    method,
    hostname: parsed.hostname,
    port: parsed.port || (isHttps ? 443 : 80),
    path: parsed.pathname + parsed.search,
    headers
  };

  // #doc:req
  const req = lib.request(reqOptions, (res) => {
    // 把 status / headers 同步给 Response（若上游关心）
    if (typeof onResponse === 'function') {
      onResponse({
        status: res.statusCode || 0,
        headers: res.headers || {}
      });
    }

    res.setEncoding('utf8');
    res.on('data', (chunk) => onData(chunk));
    res.on('end', () => onEnd());
    res.on('error', (err) => onError(err));
  });

  req.on('error', (err) => onError(err));
  // #end

  // 取消 / 超时：直接中断底层请求，错误从 req 的 error 事件返回
  // #doc:abort
  if (signal) {
    if (signal.aborted) {
      onError(new Error('请求已取消'));
      return;
    }
    signal.addEventListener('abort', () => {
      req.destroy(new Error('请求已取消'));
  // #end
    });
  }

  if (body != null) {
    req.write(body);
  }
  req.end();
}

// 入口：环境判断 + 选择 adapter，构造并导出 fetch

// 浏览器存在 window / document；Node 不存在。SSR 环境需要 polyfill 时也能正确走 nodeAdapter
// #doc:pick
const isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';

const adapter = isBrowser ? browserAdapter : nodeAdapter;

const fetch$1 = createFetch(adapter);

// 连接诊断：直接对 baseURL 发一次最小的 chat/completions，把失败翻译成用户能懂的结论。
// 这里刻意使用 @auipage/fetch（而不是原生 fetch），把 data / http-error / timeout / abort 这套事件真正跑一遍。

function stamp(start) {
    return Math.max(1, Math.round(performance.now() - start));
}

function mixedContent(base) {
    if (typeof location === "undefined" || location.protocol !== "https:") return "";
    if (!/^http:\/\//.test(base) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(base)) return "";
    return "文档站是 HTTPS，浏览器会拦掉 http:// 的非回环地址（混合内容）；请换成 https:// 网关，或在本机调试。";
}

function probe(provider, timeout) {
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

    if (typeof fetch$1 !== "function") {
        return Promise.resolve({ level: "error", message: "当前环境没有可用的 fetch", steps: [] });
    }

    const limit = Math.min(Number(timeout || 8000), 15000);
    const start = performance.now();
    const steps = ["开始请求 " + base + "/chat/completions"];
    let status = 0;
    let body = "";
    let httpError = null;

    const ready = fetch$1({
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

function ollamaHint() {
    const origin = typeof location !== "undefined" ? location.origin : "https://handless-ui.github.io";
    return "OLLAMA_ORIGINS=" + origin + " ollama serve";
}

// 设置页：模型服务的增删改、测试连接、切换当前使用（数据落在 localStorage）

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
}

function field(labelText, input) {
    const wrap = el("label", "agt-field");
    wrap.appendChild(el("span", "", labelText));
    wrap.appendChild(input);
    return wrap;
}

function textInput(type, value, placeholder) {
    const input = el("input", "");
    input.type = type;
    input.value = value == null ? "" : value;
    if (placeholder) input.placeholder = placeholder;
    return input;
}

function checkInput(labelText, checked) {
    const wrap = el("label", "agt-check");
    const input = el("input", "");
    input.type = "checkbox";
    input.checked = !!checked;
    wrap.appendChild(input);
    wrap.appendChild(el("span", "", labelText));
    return { wrap: wrap, input: input };
}

function createSettings(options) {
    const state = options.state;
    const onChange = options.onChange || function () {};

    const root = el("section", "agt-settings");

    const dialog = el("div", "agt-set-dialog");
    const head = el("div", "agt-set-head");
    const title = el("h2", "agt-set-title", "模型服务");
    const sub = el("span", "agt-set-sub", "浏览器直连 · 需要跨域");
    const back = el("button", "agt-set-close");
    back.type = "button";
    back.setAttribute("aria-label", "关闭设置");
    back.textContent = "×";
    head.appendChild(title);
    head.appendChild(sub);
    head.appendChild(back);
    dialog.appendChild(head);
    root.appendChild(dialog);

    const body = el("div", "agt-set-body");
    dialog.appendChild(body);

    const note = el("div", "agt-set-note");
    note.innerHTML =
        "<p><b>浏览器直连需要跨域（CORS）</b>　这里填的地址是浏览器直接请求的，对方必须允许跨域，" +
        "否则会显示「请求被浏览器拦住」。本机 Ollama 启动时放行本站来源：</p>" +
        "<p class=\"agt-cmd\"><code id=\"agt-ollama-cmd\">" + ollamaHint() + "</code>" +
        "<button type=\"button\" class=\"agt-copy\" id=\"agt-copy-hint\">复制</button></p>" +
        "<p class=\"is-dim\">文档站是 HTTPS 时，直连 http://localhost 可能被混合内容策略拦住；" +
        "Safari / 企业策略下尤其常见，优先用允许 CORS 的 https 网关。</p>";
    body.appendChild(note);
    note.querySelector("#agt-copy-hint").addEventListener("click", function () {
        const cmd = note.querySelector("#agt-ollama-cmd").textContent;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(cmd);
        }
    });

    const grid = el("div", "agt-set-grid");
    body.appendChild(grid);

    const foot = el("div", "agt-set-foot");
    const privacy = el("p", "agt-set-privacy", "模型配置与会话只保存在这台设备的浏览器里，不会上传服务器。");
    const clear = el("button", "agt-clear", "清除全部本地数据");
    clear.type = "button";
    let armed = false;
    clear.addEventListener("click", function () {
        if (!armed) {
            armed = true;
            clear.classList.add("is-armed");
            clear.textContent = "再点一次确认清除";
            setTimeout(function () {
                armed = false;
                clear.classList.remove("is-armed");
                clear.textContent = "清除全部本地数据";
            }, 3000);
            return;
        }
        try {
            Object.keys(localStorage).forEach(function (key) {
                if (key.indexOf("auipage.docs.agent.v1.") === 0) localStorage.removeItem(key);
            });
        } catch (e) { /* ignore */ }
        location.reload();
    });
    foot.appendChild(privacy);
    foot.appendChild(clear);
    body.appendChild(foot);

    const editor = el("div", "agt-editor");
    const editorCard = el("div", "agt-editor-card");
    editor.appendChild(editorCard);
    root.appendChild(editor);

    let editingId = null;

    function closeEditor() {
        editor.classList.remove("is-open");
        editingId = null;
    }

    editor.addEventListener("click", function (event) {
        if (event.target === editor) closeEditor();
    });

    function openEditor(provider) {
        editingId = provider ? provider.id : null;
        editorCard.innerHTML = "";

        const heading = el("h3", "", provider ? "编辑模型服务" : "添加模型服务");
        editorCard.appendChild(heading);

        const form = el("div", "agt-editor-form");
        const name = textInput("text", provider ? provider.name : "", "例如 我的 qwen");
        const base = textInput("text", provider ? provider.baseURL : "", "http://localhost:11434/v1");
        const model = textInput("text", provider ? provider.model : "", "qwen3.5");
        const key = textInput("password", provider ? provider.apiKey : "", "本地服务通常留空");
        const temp = textInput("number", provider ? provider.temperature : 0.7, "0.7");
        const topP = textInput("number", provider ? provider.topP : 1, "1");
        const maxTokens = textInput("number", provider ? provider.maxTokens : 2048, "2048");
        const timeout = textInput("number", provider ? provider.timeout : 60000, "60000");
        const maxSteps = textInput("number", provider ? provider.maxSteps : 3, "3");
        const stream = checkInput("流式输出", !provider || provider.stream !== false);
        const tools = checkInput("挂载工具", !provider || provider.tools !== false);

        form.appendChild(field("服务名称", name));
        form.appendChild(field("接口地址 baseURL", base));
        form.appendChild(field("模型名", model));
        form.appendChild(field("API Key", key));

        const row = el("div", "agt-editor-row agt-params");
        row.appendChild(field("温度", temp));
        row.appendChild(field("topP", topP));
        row.appendChild(field("maxTokens", maxTokens));
        row.appendChild(field("超时 ms", timeout));
        form.appendChild(row);

        const row2 = el("div", "agt-editor-row agt-extra");
        row2.appendChild(field("工具步数上限", maxSteps));
        const switches = el("div", "agt-switches");
        switches.appendChild(stream.wrap);
        switches.appendChild(tools.wrap);
        row2.appendChild(switches);
        form.appendChild(row2);
        editorCard.appendChild(form);

        const tip = el("p", "agt-editor-tip", "协议固定为 OpenAI 兼容（POST /chat/completions）。");
        editorCard.appendChild(tip);

        const foot = el("div", "agt-editor-foot");
        const cancel = el("button", "agt-btn");
        cancel.type = "button";
        cancel.textContent = "取消";
        const save = el("button", "agt-btn agt-btn-main");
        save.type = "button";
        save.textContent = "保存";
        foot.appendChild(cancel);
        foot.appendChild(save);
        editorCard.appendChild(foot);

        cancel.addEventListener("click", closeEditor);
        save.addEventListener("click", function () {
            const baseValue = base.value.trim();
            if (!/^https?:\/\//.test(baseValue)) {
                tip.textContent = "接口地址需要以 http:// 或 https:// 开头。";
                tip.classList.add("is-bad");
                return;
            }
            if (!model.value.trim()) {
                tip.textContent = "模型名不能为空，例如 qwen3.5。";
                tip.classList.add("is-bad");
                return;
            }

            options.upsert({
                id: editingId,
                name: name.value,
                baseURL: baseValue,
                model: model.value,
                apiKey: key.value,
                temperature: temp.value,
                topP: topP.value,
                maxTokens: maxTokens.value,
                timeout: timeout.value,
                maxSteps: maxSteps.value,
                stream: stream.input.checked,
                tools: tools.input.checked
            });
            closeEditor();
            paint();
            onChange();
        });

        editor.classList.add("is-open");
        setTimeout(function () { base.focus(); }, 30);
    }

    function card(provider) {
        const box = el("article", "agt-card");
        const top = el("div", "agt-card-top");
        const name = el("b", "", provider.name);
        top.appendChild(name);
        if (provider.readonly) {
            const badge = el("span", "agt-badge", "内置 · 只读");
            top.appendChild(badge);
        }
        if (provider.id === state.activeId) {
            const badge = el("span", "agt-badge agt-badge-on", "当前使用");
            top.appendChild(badge);
        }
        box.appendChild(top);

        box.appendChild(el("div", "agt-card-line", provider.protocol === "demo"
            ? "不联网 · 预置脚本回答"
            : provider.baseURL));
        box.appendChild(el("div", "agt-card-line is-dim", provider.protocol === "demo"
            ? "演示模型 · auipage-demo"
            : "模型 " + provider.model + (provider.apiKey ? " · 已填密钥" : " · 无密钥")));
        if (provider.protocol !== "demo") {
            box.appendChild(el("div", "agt-card-line is-dim",
                "温度 " + provider.temperature + " · topP " + provider.topP +
                " · " + (provider.stream === false ? "非流式" : "流式") +
                " · 工具" + (provider.tools === false ? "关闭" : "开启") +
                " · 最多 " + (provider.maxSteps || 3) + " 步"));
        }

        const result = el("p", "agt-card-result");
        box.appendChild(result);

        const actions = el("div", "agt-card-actions");

        const test = el("button", "agt-btn");
        test.type = "button";
        test.textContent = "测试连接";
        test.addEventListener("click", function () {
            test.disabled = true;
            result.className = "agt-card-result";
            result.textContent = "正在请求 " + (provider.protocol === "demo" ? "演示模型" : provider.baseURL) + " …";
            const oldSteps = box.querySelector(".agt-probe-steps");
            if (oldSteps) oldSteps.remove();
            probe(provider, Math.min(provider.timeout || 8000, 10000)).then(function (report) {
                result.className = "agt-card-result is-" + report.level;
                result.textContent = report.message;
                if (report.steps && report.steps.length) {
                    const list = el("ul", "agt-probe-steps");
                    report.steps.forEach(function (line) { list.appendChild(el("li", "", line)); });
                    box.appendChild(list);
                }
                test.disabled = false;
            });
        });
        actions.appendChild(test);

        if (!provider.readonly) {
            const edit = el("button", "agt-btn");
            edit.type = "button";
            edit.textContent = "编辑";
            edit.addEventListener("click", function () { openEditor(provider); });
            actions.appendChild(edit);
        }

        if (provider.id !== state.activeId) {
            const use = el("button", "agt-btn");
            use.type = "button";
            use.textContent = "设为当前";
            use.addEventListener("click", function () {
                options.activate(provider.id);
                paint();
                onChange();
            });
            actions.appendChild(use);
        }

        if (!provider.readonly) {
            const del = el("button", "agt-btn is-danger");
            del.type = "button";
            del.textContent = "删除";
            del.addEventListener("click", function () {
                options.remove(provider.id);
                paint();
                onChange();
            });
            actions.appendChild(del);
        }

        box.appendChild(actions);
        return box;
    }

    function paint() {
        grid.innerHTML = "";
        (state.list || []).forEach(function (provider) {
            grid.appendChild(card(provider));
        });

        const add = el("button", "agt-card agt-card-add");
        add.type = "button";
        add.appendChild(el("span", "", "＋ 添加模型服务"));
        add.appendChild(el("small", "", "填一个允许跨域的 OpenAI 兼容地址"));
        add.addEventListener("click", function () { openEditor(null); });
        grid.appendChild(add);
    }

    back.addEventListener("click", function () {
        root.classList.remove("is-open");
        options.onBack && options.onBack();
    });

    root.addEventListener("click", function (event) {
        if (event.target === root) {
            root.classList.remove("is-open");
            options.onBack && options.onBack();
        }
    });

    paint();

    return {
        root: root,
        open: function () {
            paint();
            root.classList.add("is-open");
        },
        close: function () {
            root.classList.remove("is-open");
        }
    };
}

// 面板装配：AuiPage + 四个适配器 + 输入区 + 模型切换

let instance = null;

function html(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
}

function buildPanel() {
    const mask = html("div", "agt-mask");
    const panel = html("div", "agt-panel");

    const side = html("aside", "agt-side");
    const brand = html("div", "agt-brand");
    const logo = html("div", "agt-brand-logo");
    const logoUrl = window.__AGH_LOGO__ || "";
    if (logoUrl) {
        const mark = document.createElement("img");
        mark.src = logoUrl;
        mark.alt = "";
        mark.onerror = function () { mark.remove(); logo.textContent = "A"; };
        logo.appendChild(mark);
    } else {
        logo.textContent = "A";
    }
    brand.appendChild(logo);
    const brandText = html("div", "agt-brand-text");
    brandText.appendChild(html("b", "", "auipage 助手"));
    brandText.appendChild(html("span", "", "文档站内智能体"));
    brand.appendChild(brandText);
    side.appendChild(brand);

    const newBtn = html("button", "agt-new");
    newBtn.type = "button";
    newBtn.textContent = "+ 新对话";
    side.appendChild(newBtn);

    const threadList = html("div", "agt-threads");
    side.appendChild(threadList);

    const sideFoot = html("div", "agt-side-foot");
    sideFoot.textContent = "会话存在本机浏览器，可归档或删除";
    side.appendChild(sideFoot);
    panel.appendChild(side);

    const main = html("main", "agt-main");
    const head = html("header", "agt-head");
    const sideToggle = html("button", "agt-sidetoggle", "☰");
    sideToggle.type = "button";
    sideToggle.setAttribute("aria-label", "会话列表");
    head.appendChild(sideToggle);
    const title = html("div", "agt-title", "新对话");
    head.appendChild(title);

    const actions = html("div", "agt-actions");
    const setBtn = html("button", "agt-setbtn", "设置");
    setBtn.type = "button";
    const modelSelect = html("select", "agt-model");
    const closeBtn = html("button", "agt-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.textContent = "×";
    actions.appendChild(setBtn);
    actions.appendChild(modelSelect);
    actions.appendChild(closeBtn);
    head.appendChild(actions);
    main.appendChild(head);
    panel.appendChild(main);

    // 手机上面板全屏，会话列表收成抽屉
    const scrim = html("div", "agt-scrim");
    panel.appendChild(scrim);
    function drawer(open) {
        side.classList.toggle("is-open", !!open);
        scrim.classList.toggle("is-on", !!open);
    }
    sideToggle.addEventListener("click", function () { drawer(!side.classList.contains("is-open")); });
    scrim.addEventListener("click", function () { drawer(false); });

    const notice = html("div", "agt-notice");
    const noticeText = html("span", "agt-notice-text");
    const noticeClose = html("button", "agt-notice-close");
    noticeClose.type = "button";
    noticeClose.textContent = "知道了";
    notice.appendChild(noticeText);
    notice.appendChild(noticeClose);
    main.appendChild(notice);

    const cors = html("div", "agt-cors");
    cors.innerHTML = "<b>需要跨域</b><span>浏览器直连该地址，服务端必须允许 CORS；本机 Ollama 可用 <code>OLLAMA_ORIGINS=*</code> 启动，或使用带 <code>--disable-web-security</code> 的浏览器临时访问。</span>";
    main.appendChild(cors);

    const chatBox = html("div", "agt-chat");
    const chatInner = html("div", "agt-chat-inner");
    chatBox.appendChild(chatInner);
    main.appendChild(chatBox);

    const compose = html("div", "agt-compose");
    const input = html("textarea", "agt-input");
    input.rows = 1;
    input.placeholder = "问点什么，比如「auipage 是什么」";
    compose.appendChild(input);

    const bar = html("div", "agt-compose-bar");
    const hint = html("span", "agt-hint", "Enter 发送 · Shift+Enter 换行");
    const sendBtn = html("button", "agt-send");
    sendBtn.type = "button";
    sendBtn.setAttribute("aria-label", "发送");
    sendBtn.textContent = "↑";
    const stopBtn = html("button", "agt-stop");
    stopBtn.type = "button";
    stopBtn.textContent = "停止";
    bar.appendChild(hint);
    bar.appendChild(stopBtn);
    bar.appendChild(sendBtn);
    compose.appendChild(bar);
    main.appendChild(compose);

    const status = html("footer", "agt-status");
    main.appendChild(status);

    mask.appendChild(panel);
    return {
        mask: mask,
        panel: panel,
        title: title,
        modelSelect: modelSelect,
        closeBtn: closeBtn,
        notice: notice,
        noticeText: noticeText,
        noticeClose: noticeClose,
        chatBox: chatInner,
        input: input,
        sendBtn: sendBtn,
        stopBtn: stopBtn,
        status: status,
        threadList: threadList,
        newBtn: newBtn,
        setBtn: setBtn,
        cors: cors,
        main: main
    };
}

function boot() {
    const ui = buildPanel();
    const state = loadProviders();

    let busy = false;

    ui.mask.addEventListener("click", function (event) {
        if (event.target === ui.mask) api.close();
    });
    ui.closeBtn.addEventListener("click", function () { api.close(); });

    const chatScope = { isDemo: function () { return isDemo(activeProvider(state)); } };
    const chat = createChatView(ui.chatBox, chatScope);
    chatScope.onAsk = function (text) {
        ui.input.value = text;
        submit();
    };
    chatScope.onFill = function (text) {
        ui.input.value = text;
        ui.input.focus();
        ui.input.setSelectionRange(text.length, text.length);
    };

    const threads = createThreads(ui.threadList, {
        onSelect: function (threadId) {
            if (busy) return;
            page.activeThread(threadId);
            drawer(false);
        },
        onTitle: function (text) {
            ui.title.textContent = text || "新对话";
        },
        onDelete: function (threadId) { page.deleteThread(threadId); },
        onArchive: function (threadId) { page.archiveThread(threadId); },
        onUnarchive: function (threadId) { page.unarchiveThread(threadId); }
    });

    const transport = createTransport({
        getProvider: function () { return activeProvider(state); },
        tools: TOOLS,
        demoTools: DEMO_ONLY_TOOLS,
        createModel: createModel
    });

    const page = new AuiPage({
        adapter: {
            ChatTransport: transport,
            ThreadList: threads.adapter,
            MessageHistory: threads.messageHistory
        },
        runtime: {
            ThreadList: threads.runtime,
            ChatContent: chat.runtime
        },
        tools: ALL_TOOLS
    });

    const settings = createSettings({
        state: state,
        upsert: function (input) {
            upsertProvider(state, input);
            if (!state.list.some((item) => item.id === state.activeId)) setActive(state, "demo");
        },
        remove: function (id) { removeProvider(state, id); },
        activate: function (id) { setActive(state, id); },
        onChange: function () { paintProviders(); refreshStatus(); },
        onBack: function () { ui.input.focus(); }
    });
    ui.panel.appendChild(settings.root);

    function refreshStatus() {
        const provider = activeProvider(state);
        const demo = isDemo(provider);
        ui.status.textContent = (demo ? "● 演示模式 · 不联网" : "● " + describeProvider(provider)) + " · 数据只在本机浏览器";
        ui.status.classList.toggle("is-demo", demo);

        ui.notice.classList.toggle("is-on", demo);
        ui.cors.classList.toggle("is-on", !demo);
        if (demo) {
            ui.noticeText.textContent = "当前是本地演示模型：回答来自预置脚本，用于体验交互与工具流程；配置自己的模型后即为真实对话。";
        }
    }

    function paintProviders() {
        ui.modelSelect.innerHTML = "";
        state.list.forEach(function (provider) {
            const option = document.createElement("option");
            option.value = provider.id;
            option.textContent = provider.protocol === "demo" ? provider.name : provider.model;
            option.selected = provider.id === state.activeId;
            ui.modelSelect.appendChild(option);
        });
    }

    ui.setBtn.addEventListener("click", function () {
        ui.settingsOpen = true;
        settings.open();
    });

    ui.status.addEventListener("click", function () {
        settings.open();
    });

    ui.modelSelect.addEventListener("change", function () {
        if (busy) {
            paintProviders();
            return;
        }
        setActive(state, ui.modelSelect.value);
        paintProviders();
        refreshStatus();
    });

    function setBusy(value) {
        busy = value;
        ui.stopBtn.classList.toggle("is-on", value);
        ui.sendBtn.classList.toggle("is-off", value);
        ui.input.setAttribute("aria-busy", value ? "true" : "false");
    }

    function autoGrow() {
        ui.input.style.height = "auto";
        ui.input.style.height = Math.min(150, ui.input.scrollHeight) + "px";
    }

    ui.input.addEventListener("input", autoGrow);
    ui.input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            submit();
        }
    });

    ui.sendBtn.addEventListener("click", submit);
    ui.stopBtn.addEventListener("click", function () {
        page.stop();
    });
    ui.newBtn.addEventListener("click", function () {
        if (busy) return;
        page.newThread();
        drawer(false);
    });
    ui.noticeClose.addEventListener("click", function () {
        ui.notice.classList.remove("is-on");
    });

    function sendText(text) {
        text = String(text || "").trim();
        if (busy || !text) return;

        setBusy(true);

        page.sendMessage({
            role: "user",
            content: [{ type: "text", text: text }]
        }).then(function () {
            setBusy(false);
        }, function (error) {
            setBusy(false);
            const reason = typeof error === "string" ? error : ((error && error.message) || "发送失败");
            chat.runtime.append("assistant", { type: "text", text: "⚠ " + reason });
            chat.runtime.append("assistant", { type: "text", text: "如果是「Failed to fetch / 请求被拦住」，点右上角「设置 → 测试连接」看诊断结论。" });
        });
    }

    function submit() {
        if (busy) return;
        const text = (ui.input.value || "").trim();
        if (!text) return;

        ui.input.value = "";
        autoGrow();
        sendText(text);
    }

    page.on("task:end", function (payload) {
        setBusy(false);
        if (payload && payload.status === "cancelled") {
            chat.runtime.append("assistant", { type: "text", text: "_（本轮已取消）_" });
        } else if (payload && payload.status === "stopped") {
            chat.runtime.append("assistant", { type: "text", text: "_（已停止生成）_" });
        }
    });

    document.body.appendChild(ui.mask);

    paintProviders();
    refreshStatus();

    const api = {
        page: page,
        send: sendText,
        show: function () {
            ui.mask.classList.add("is-open");
            setTimeout(function () { ui.input.focus(); }, 60);
        },
        close: function () {
            if (busy) page.cancel();
            ui.mask.classList.remove("is-open");
        },
        state: state
    };

    window.__auipageAgent = api;
    return api;
}

function open() {
    if (!instance) instance = boot();
    instance.show();
    return instance;
}

function close() {
    if (instance) instance.close();
}

export { close, open };
