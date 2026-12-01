const pluginNodeResolve = require("@rollup/plugin-node-resolve")
const pluginCommonjs = require("@rollup/plugin-commonjs")

// 移除 docs 构建用的标记注释：// #doc:* 和 // #end
const DOC_COMMENT_RE = /^\s*\/\/\s*#doc:[^\n]*\n?/gm
const DOC_END_RE    = /^\s*\/\/\s*#end\s*\n?/gm
// 移除其他源码文件自带的 banner 注释（/*! ... */），避免多个 banner 混入
const BANNER_COMMENT_RE = /^\s*\/\*![^\n]*\*\/\n?/gm

function stripDocMarksPlugin() {
    return {
        name: "strip-doc-marks",
        transform(code, id) {
            if (!id.endsWith(".js")) return null
            return {
                code: code
                    .replace(DOC_COMMENT_RE, "")
                    .replace(DOC_END_RE, "")
                    .replace(BANNER_COMMENT_RE, ""),
                map: null
            }
        }
    }
}

module.exports = {
    // 全部 bundle，产物彻底自包含
    // 消费方不需要再装 @auipage/* 或 oipage 子依赖
    //
    // resolve.conditionNames 让 rollup 在处理 exports 条件时
    // 优先走 development → 源码，而不是 import → 旧的 dist
    resolve: {
        conditions: ["development", "import", "default"]
    },
    plugins: [
        stripDocMarksPlugin(),
        pluginNodeResolve({
            // 让 node-resolve 也认 development 条件
            exportConditions: ["development", "import", "default"]
        }),
        pluginCommonjs()
    ]
}
