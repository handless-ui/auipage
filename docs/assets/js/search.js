/* 文档全站搜索：读取构建期生成的 assets/agent/index.json
 *
 * 只做三件事：拉索引、按关键词打分、跳到对应页面的小节锚点。
 * 不依赖任何框架或第三方库；三个文档站共用同一份。
 */
(function () {
    "use strict";

    var modal = document.querySelector("[data-search]");
    if (!modal) return;

    var input = modal.querySelector("[data-search-input]");
    var resultsBox = modal.querySelector("[data-search-results]");
    var meta = modal.querySelector("[data-search-meta]");
    var panel = modal.querySelector(".doc-search-panel");
    var indexUrl = modal.getAttribute("data-index") || "assets/agent/index.json";
    var base = modal.getAttribute("data-base") || "./";

    var index = null;
    var loading = false;
    var items = [];
    var active = -1;
    var lastFocus = null;
    var timer = null;

    function normalize(text) {
        return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
    }

    function escapeHtml(text) {
        return String(text)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function clip(text, query) {
        var flat = String(text || "").replace(/\\n|\\t|\\r/g, " ").replace(/\s+/g, " ").trim();
        if (!flat) return "";
        var q = normalize(query);
        var at = q ? flat.toLowerCase().indexOf(q) : -1;
        var start = at > 30 ? at - 30 : 0;
        var body = flat.slice(start, start + 150);
        return (start > 0 ? "…" : "") + body + (start + 150 < flat.length ? "…" : "");
    }

    function samePage(pagePath) {
        var here = decodeURIComponent(location.pathname);
        return here.slice(-pagePath.length - 1) === "/" + pagePath || here.slice(-pagePath.length) === pagePath;
    }

    function pageHref(page, section) {
        var anchor = section && section.a ? "#" + section.a : "";
        if (anchor && samePage(page.p)) return anchor;
        return base + page.p + anchor;
    }

    function score(section, query, tokens) {
        var h = normalize(section.h);
        var x = normalize(section.x);
        var k = normalize((section.k || []).join(" "));
        var total = 0;

        if (h === query) total += 120;
        else if (h.indexOf(query) !== -1) total += 80;
        if (k.indexOf(query) !== -1) total += 40;
        if (x.indexOf(query) !== -1) total += 18;

        tokens.forEach(function (token) {
            if (h.indexOf(token) !== -1) total += 12;
            else if (k.indexOf(token) !== -1) total += 6;
            else if (x.indexOf(token) !== -1) total += 3;
        });

        return total;
    }

    function setMeta(text) {
        if (meta) meta.textContent = text;
    }

    function renderEmpty(title, detail) {
        resultsBox.innerHTML = '<div class="doc-search-empty"><b>' + escapeHtml(title) + "</b><span>" + escapeHtml(detail) + "</span></div>";
        items = [];
        active = -1;
    }

    function render() {
        var query = normalize(input.value);
        if (!query) {
            setMeta("输入关键词，搜索标题、正文和代码");
            renderEmpty("搜索文档", "试试 ContentPart、AuiPage、tool-call");
            return;
        }

        if (loading) {
            setMeta("正在加载索引…");
            renderEmpty("正在加载", "第一次搜索会读取 assets/agent/index.json");
            return;
        }

        if (!index) {
            renderEmpty("索引不可用", "请确认 docs/assets/agent/index.json 已生成");
            return;
        }

        var tokens = query.split(" ").filter(Boolean);
        var hits = [];
        index.pages.forEach(function (page) {
            (page.s || []).forEach(function (section) {
                var value = score(section, query, tokens);
                if (value > 0) hits.push({ page: page, section: section, score: value });
            });
        });

        hits.sort(function (a, b) {
            return b.score - a.score || a.page.t.localeCompare(b.page.t);
        });
        hits = hits.slice(0, 20);

        if (!hits.length) {
            setMeta("没有匹配结果");
            renderEmpty("没有找到", "换一个更短的关键词，或直接看左侧目录");
            return;
        }

        setMeta(hits.length + " 条结果");
        resultsBox.innerHTML = hits.map(function (hit, i) {
            var page = hit.page;
            var section = hit.section;
            var title = section.h || page.t;
            var snippet = clip(section.x, query);
            return '<a class="doc-search-row' + (i === 0 ? " is-active" : "") + '" href="' + escapeHtml(pageHref(page, section)) + '" data-search-row="' + i + '">' +
                '<span class="doc-search-row-head"><span class="doc-search-group">' + escapeHtml(page.g || "文档") + "</span><b>" + escapeHtml(title) + "</b></span>" +
                '<span class="doc-search-page">' + escapeHtml(page.t) + "</span>" +
                (snippet ? '<span class="doc-search-snippet">' + escapeHtml(snippet) + "</span>" : "") +
                "</a>";
        }).join("");

        items = hits.map(function (hit) {
            return pageHref(hit.page, hit.section);
        });
        active = 0;
    }

    function select(delta) {
        if (!items.length) return;
        active = (active + delta + items.length) % items.length;
        Array.prototype.forEach.call(resultsBox.querySelectorAll("[data-search-row]"), function (row, i) {
            row.classList.toggle("is-active", i === active);
        });
        var row = resultsBox.querySelector('[data-search-row="' + active + '"]');
        if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
    }

    function openIndex() {
        if (index || loading) return;
        loading = true;
        render();
        fetch(indexUrl)
            .then(function (response) {
                if (!response.ok) throw new Error("HTTP " + response.status);
                return response.json();
            })
            .then(function (data) {
                index = data;
                loading = false;
                render();
            })
            .catch(function () {
                loading = false;
                index = null;
                render();
            });
    }

    function open(trigger) {
        if (!modal.hidden) return;
        lastFocus = trigger || document.activeElement;
        modal.hidden = false;
        modal.setAttribute("aria-hidden", "false");
        document.body.classList.add("doc-search-open");
        openIndex();
        render();
        window.setTimeout(function () {
            input.focus();
            input.select();
        }, 30);
    }

    function close() {
        if (modal.hidden) return;
        modal.hidden = true;
        modal.setAttribute("aria-hidden", "true");
        document.body.classList.remove("doc-search-open");
        if (lastFocus && typeof lastFocus.focus === "function") {
            lastFocus.focus({ preventScroll: true });
        }
    }

    // 关闭按钮在 panel 内部，panel 会阻止冒泡，所以这里必须直接绑
    Array.prototype.forEach.call(modal.querySelectorAll("[data-search-close]"), function (el) {
        el.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            close();
        });
    });

    document.addEventListener("click", function (event) {
        if (event.target.closest("[data-search-open]")) {
            event.preventDefault();
            open(event.target.closest("[data-search-open]"));
            return;
        }
        if (!modal.hidden && event.target.closest("[data-search-close]")) {
            event.preventDefault();
            close();
        }
    });

    document.addEventListener("keydown", function (event) {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            open(document.activeElement);
            return;
        }
        if (modal.hidden) return;
        if (event.key === "Escape") {
            event.preventDefault();
            close();
        }
    });

    input.addEventListener("input", function () {
        window.clearTimeout(timer);
        timer = window.setTimeout(render, 80);
    });

    input.addEventListener("keydown", function (event) {
        if (event.isComposing) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            select(1);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            select(-1);
        } else if (event.key === "Enter") {
            event.preventDefault();
            if (items[active]) location.href = items[active];
        }
    });

    // 点击结果行时走浏览器默认跳转；这里只阻止点击面板空白处关闭
    panel.addEventListener("click", function (event) {
        event.stopPropagation();
    });

    modal.addEventListener("click", function (event) {
        if (event.target === modal) close();
    });

    render();
})();
