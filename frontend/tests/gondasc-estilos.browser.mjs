// Prova dirigida com Chromium; o smoke do frontend não instala navegador.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
test("C1/C2: estilo calculado das células convertidas vence o padrão ui-table", async () => {
    const { chromium } = createRequire(new URL("package.json", root))("playwright");
    const css = read("frontend/src/styles/ondas-web.css");
    const classes = new Set();
    function visit(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const f = path.join(dir, entry.name);
            if (entry.isDirectory())
                visit(f);
            else if (f.endsWith(".tsx"))
                for (const cell of fs.readFileSync(f, "utf8").matchAll(/<(?:td|th)\b[^>]*className="([^"]+)"/g))
                    for (const c of cell[1].split(" "))
                        if (c.startsWith("ondas-") || (/-style-[a-f0-9]+$/.test(c) && css.includes("." + c)))
                            classes.add(c);
        }
    }
    visit(new URL("frontend/src/modules/", root).pathname.replace(/^\/([A-Z]:)/, "$1"));
    const rules = [...classes].map(c => ({ c, declarations: css.match(new RegExp("\\." + c + "(?=[\\s,{])[^{}]*\\{([^}]+)"))?.[1] ?? "" }));
    assert.ok(rules.length > 0);
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        await page.setContent(`<style>${read("frontend/src/styles/tokens/tokens.css")}\n${read("frontend/src/styles/global.css").replace(/^@import[^;]+;/gm, "")}\n${read("frontend/src/styles/app.css")}\n${css}</style><table class="ui-table"><thead></thead><tbody></tbody></table><table class="pat-ab-table"><thead></thead><tbody></tbody></table>`);
        const failures = await page.evaluate((rules) => {
            const failures = [];
            for (const { c, declarations } of rules)
                for (const tag of ["td", "th"]) {
                    const actual = document.createElement(tag);
                    const reference = document.createElement(tag);
                    actual.className = c;
                    reference.className = c;
                    reference.style.cssText = declarations;
                    for (const cell of [actual, reference]) {
                        const table = document.createElement("table");
                        table.className = c.startsWith("ondas-") ? "ui-table" : "pat-ab-table";
                        table.style.cssText = "width:640px;table-layout:fixed";
                        const section = document.createElement(tag === "th" ? "thead" : "tbody");
                        const row = document.createElement("tr");
                        row.className = "pat-ab-row";
                        row.append(cell, document.createElement(tag), document.createElement(tag));
                        section.append(row);
                        table.append(section);
                        document.body.append(table);
                    }
                    for (const property of reference.style) {
                        const got = getComputedStyle(actual).getPropertyValue(property);
                        const expected = getComputedStyle(reference).getPropertyValue(property);
                        if (got !== expected)
                            failures.push(`${c} ${tag} ${property}: ${got} != ${expected}`);
                    }
                }
            return failures;
        }, rules);
        assert.deepEqual(failures, []);
        await page.locator("body").evaluate((body) => { const strip = document.createElement("div"); strip.className = "pat-ab-detail-actions ondas-recortes"; body.append(strip); });
        assert.equal(await page.locator(".ondas-recortes").evaluate((el) => getComputedStyle(el).marginBottom), "16px");
    }
    finally {
        await browser.close();
    }
});
