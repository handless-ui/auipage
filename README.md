# [auipage](https://github.com/handless-ui/auipage)

> 智能体应用框架。AuiPage 管住状态流转，模型、存储和 UI 都从端口接入。

<p>
    <a href="https://github.com/handless-ui/auipage/issues"><img src="https://img.shields.io/github/issues/handless-ui/auipage" alt="issue"></a>
    <a href="https://github.com/handless-ui/auipage" target="_blank"><img alt="GitHub repo stars" src="https://img.shields.io/github/stars/handless-ui/auipage?style=social"></a>
    <a href="https://github.com/handless-ui/auipage"><img src="https://img.shields.io/github/forks/handless-ui/auipage" alt="forks"></a>
    <a href="https://gitee.com/handless-ui/auipage" target="_blank"><img src="https://gitee.com/handless-ui/auipage/badge/star.svg" alt="gitee stars"></a>
    <a href="https://gitee.com/handless-ui/auipage"><img src="https://gitee.com/handless-ui/auipage/badge/fork.svg" alt="gitee forks"></a>
</p>

**你负责模型和界面，auipage 负责把它们接成一条可替换的链路。** `AuiPage` 管住流式片段怎么拼、工具调用怎么在服务端和浏览器之间来回、会话与历史怎么保持前后端一致；模型、存储、UI 都通过端口接入，不绑定其中任何一个。

## 30 秒看效果

仓库根目录本身就是一个可运行的最小示例：一个真实模型、三个适配器、两套运行时、一对前后端工具。

```bash
pnpm i
npm run dev
# http://127.0.0.1:20000/
```

默认接本地 [ollama](https://ollama.com/) 的 `qwen3.5`；不想装 ollama 也能跑，改 `src/apis/chat.js` 里的 `baseURL` / `apiKey` / `model` 三行，接任意 OpenAI 兼容服务即可。

单测 `npm test:unit` 不依赖网络；要连同真实模型跑一遍 `AUIPAGE_OLLAMA=1 npm run test:spec`。

## 它替你省掉什么

| 你要做的事 | 没有框架时 | auipage 接管 |
| --- | --- | --- |
| 流式回复 | 自己切 SSE、处理跨包片段、把增量拼成一条消息 | `AuiPage` 收片段、拼文本、管理分段 |
| 工具调用 | 自己解析 `tool_calls`、执行、回灌模型、处理多轮循环 | `Agent` 跑完循环，前端工具经 `CreateTool` 桥接 |
| 会话与历史 | 自己维护 threadId、消息组、切会话、落库时机 | 三套 Adapter + 两个 Runtime 的固定接缝 |
| 中途收手 | 自己 abort 请求、清理半截消息、决定这一轮要不要入库 | `stop()` 主动结束（内容保留）、`cancel()` 取消（可撤销），消息组分别标 `stopped` / `cancelled`（0.2.0） |

## 四个运行时包，可以只用其中一个

依赖自底向上：`fetch` ← `model` ← `agent`；`core` 与 `agent` 并列，只共享 `@auipage/types`，互不依赖，也不依赖任何 UI 框架。`fetch` 没有运行时依赖。

| 包 | 一句话 | 可以不用它吗 |
| --- | --- | --- |
| [`@auipage/fetch`](./packages/fetch) | 浏览器 / Node 同一份流式 fetch，SSE 自动切事件 | 可以。原生 `fetch` + `ReadableStream`、axios、undici |
| [`@auipage/model`](./packages/model) | OpenAI 风格 `chat/completions`，流式与工具调用切片已拼好 | 可以。官方 SDK、Vercel AI SDK、自己手写解析 |
| [`@auipage/agent`](./packages/agent) | 多轮工具调用循环 + `CreateTool` 前后端桥接 | 可以。自己写 `while` 循环，或用别的 Agent 框架 |
| [`@auipage/core`](./packages/core) | `AuiPage` + 三个 Adapter + 两个 Runtime | 可以。自己写状态机，或用现成的聊天 UI 库 |

另有 `@auipage/types`：纯类型包，只有声明文件，没有运行时代码；四个运行时包都依赖它，但你不必直接使用。

## Vue / React 项目，用官方组件库更简单

框架解决的是状态流转，组件库解决的是“把状态落到某一种组件树”。两件事分开，所以同一套 `@auipage/core` 可以接 Vue、React，也可以接你自己的 UI。

| 包 | 基于 | 它替你接好 | 不负责 |
| --- | --- | --- | --- |
| [`@auipage/vue`](https://github.com/handless-ui/auipage-vue) | `@auipage/core` | `AuiRuntimeProvider`、Vue 响应式 store、`ChatContent` / `ThreadList`、作用域插槽 | 业务状态机、HTTP / SSE、CSS |
| [`@auipage/react`](https://github.com/handless-ui/auipage-react) | `@auipage/core` | `AuiRuntimeProvider`、React store、`ChatContent` / `ThreadList`、render-prop | 业务状态机、HTTP / SSE、CSS |

固定用 Vue 或 React 时，直接装对应组件库：它会把 `@auipage/core` 带进来，不需要再单独装核心包。只有换 UI 框架、或想自己实现 Runtime 时，才需要从 `@auipage/core` 开始手搭。

**自由组合是设计前提**，不是妥协。你可以：

- 只用 `@auipage/model`，自己处理流式渲染；
- 用 `model` + `agent`，服务端跑循环，页面自己画；
- 用全套，把 `ChatTransport.run` 换成任何东西——包括一个假的生成器；
- 用 `@auipage/core`，但 UI 侧完全自己实现。

## 设计原理：三条链路，两个接缝

![auipage 的分层：外部世界、Adapter、AuiPage、Runtime、界面](./docs/assets/img/architecture.svg)

它只做中间那段，所以把“能换的”都推到边上：

- **接缝 1 · Adapter**：模型、存储、会话来源都从这三个口进来；换服务商只改 `ChatTransport`，换数据库只改 `MessageHistory`。
- **接缝 2 · Runtime**：会话列表和消息内容各有一个运行时基类；换 React、Vue 或原生 DOM，只改这里。
- **AuiPage 本身不依赖 agent 或 UI 框架**；`core` 只共享 `types`，流程控制只有这一份。
- `fetch → model → agent` 只是默认实现链，`core` 与 `agent` 并列，每个运行时包都能单独拆掉。

## 一条消息走完的路

![从用户输入到 Runtime 渲染的职责链](./docs/assets/img/message-flow.svg)

这张图看的是职责链与六步生命周期；谁先调用、谁在等、流何时回流，见[文档首页的请求时序图](https://handless-ui.github.io/auipage/#request-sequence)。输入经 `AuiPage` 交给 `ChatTransport`，模型返回的增量变成 `StreamEvent`；需要工具时由 `Agent` 编排，前端或服务端执行后把结果回灌，再继续生成。你真正要实现的，只有最左边和最右边。

## 文档

文档按“先跑通一条链路，再按需加装”的顺序组织，共 40 页；每章都能单独跑：

1. [总览](https://handless-ui.github.io/auipage/)：一条消息走完的路
2. [跑起示例](https://handless-ui.github.io/auipage/guide/start.html)：仓库里的最小示例
3. [安装与接入](https://handless-ui.github.io/auipage/guide/install.html)：装上 `@auipage/core`，接第一条链路
4. [接真实模型](https://handless-ui.github.io/auipage/guide/model.html)：手写版 vs `@auipage/model`
5. [工具与桥接](https://handless-ui.github.io/auipage/guide/tool.html)：工具循环、`MessageStream` / `CreateTool` 与前后端分工
6. [核心编排](https://handless-ui.github.io/auipage/guide/core.html)：把散件收进 Adapter + Runtime
7. [界面层](https://handless-ui.github.io/auipage/guide/ui.html)：同一份逻辑，换一种渲染
8. [智能体对接矩阵](https://handless-ui.github.io/auipage/guide/agent-matrix.html)：12 类框架与协议映射
9. [API 参考](https://handless-ui.github.io/auipage/packages/index.html)：五套包的完整接口

本地预览文档站：`npm run docs:dev`，然后打开 `http://localhost:20001/docs/`。

## 用 React / Vue 的话

核心层之上的两套无头组件库，直接给出运行时实现，`AuiPage` 逻辑仍然只有一份：

- [@auipage/react](https://github.com/handless-ui/auipage-react) —— 同结构，render-prop 渲染
- [@auipage/vue](https://github.com/handless-ui/auipage-vue) —— 同结构，作用域插槽渲染

## 版权

MIT License

Copyright (c) [zxl20070701](https://zxl20070701.github.io/notebook/home.html) 走一步，再走一步
