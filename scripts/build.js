const { readdirSync } = require("fs");
const { join } = require("path");
const { readJSON, writePlain } = require("oipage/nodejs/disk/index.js");
const { rollup } = require("rollup");
const { terser } = require("rollup-plugin-terser");
const rollupConfig = require("./rollup.config.js");

const ROOT = join(__dirname, "..");
const PKGS_DIR = join(ROOT, "packages");

// ---- 收集所有需要构建的包 ----
const allPkgs = {};
for (const name of readdirSync(PKGS_DIR)) {
    const pkgDir = join(PKGS_DIR, name);
    const pkgJSON = readJSON(join(pkgDir, "package.json"));
    if (pkgJSON.exports || pkgJSON.main) {
        const internalDeps = Object.keys(pkgJSON.dependencies || {})
            .filter(d => d.startsWith("@auipage/"))
            .map(d => d.replace("@auipage/", ""));
        allPkgs[name] = { pkgJSON, pkgDir, internalDeps };
    }
}

// ---- 拓扑排序 ----
const order = [];
const visiting = new Set();
const visited = new Set();
function visit(name) {
    if (visited.has(name)) return;
    if (visiting.has(name)) {
        throw new Error(`循环依赖: ${name}`);
    }
    visiting.add(name);
    for (const dep of allPkgs[name].internalDeps) {
        if (allPkgs[dep]) visit(dep);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
}
for (const name of Object.keys(allPkgs)) visit(name);

// ---- 按顺序逐个构建 ----
(async () => {
    for (const pkgName of order) {
        const { pkgJSON, pkgDir } = allPkgs[pkgName];

        const bundle = await rollup({
            input: join(pkgDir, "src/index.js"),
            external: rollupConfig.external,
            plugins: rollupConfig.plugins
        });

        const banner = `/*! @auipage/${pkgName} v${pkgJSON.version} */`;
        const distDir = join(pkgDir, "dist");
        const umdName = "auipage_" + pkgName;

        // 1) ESM 未压缩 —— bundler / 原生 ESM 用，自包含
        await bundle.write({
            format: "esm",
            banner,
            file: join(distDir, "index.js")
        });

        // 2) CJS 压缩 —— Node.js require 用，自包含（oipage 除外）
        await bundle.write({
            format: "cjs",
            banner,
            file: join(distDir, "index.cjs"),
            plugins: [terser({ compress: true, mangle: true })]
        });

        // 3) UMD 压缩混淆 —— 浏览器 <script> 引入，全局变量挂 auipage_xxx
        await bundle.write({
            format: "umd",
            name: umdName,
            banner,
            file: join(distDir, "index.min.js"),
            plugins: [terser({ compress: true, mangle: true })]
        });

        // 类型声明桥接
        writePlain(join(distDir, "index.d.ts"), `export * from '../types/index'`);

        await bundle.close();
        console.log(`✓ @auipage/${pkgName} (ESM + CJS + min)`);
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});
