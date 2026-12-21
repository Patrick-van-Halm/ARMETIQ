import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";

const [id, cwd] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(join(cwd, path)).href);

const verify = {
  async "commander-unicode-variadics"() {
    const { Command, Option } = await load("index.js");
    const cmd = new Command().exitOverride().addOption(new Option("--label <项目...>"))
      .addOption(new Option("--code [λ...]", "collect codes"));
    cmd.parse(["--label", "apple", "pear", "--code", "one", "two"], { from: "user" });
    assert.deepEqual(cmd.opts(), { label: ["apple", "pear"], code: ["one", "two"] });
    assert.equal(new Option("--plain <file...>").variadic, true);
    assert.equal(new Option("--plain <项目>").variadic, false);
    assert.equal(new Option("--csv <列,...>").variadic, false);
  },

  async "dayjs-invalid-timezone"() {
    // Day.js uses Babel-style extensionless imports. Resolve them without rewriting the checkout.
    const src = pathToFileURL(join(cwd, "src") + sep).href;
    registerHooks({
      resolve(specifier, context, next) {
        const needsExtension =
          context.parentURL?.startsWith(src) && specifier.startsWith(".") && !extname(specifier);
        return next(needsExtension ? `${specifier}.js` : specifier, context);
      },
    });
    const { default: dayjs } = await load("src/index.js");
    const { default: utc } = await load("src/plugin/utc/index.js");
    const { default: timezone } = await load("src/plugin/timezone/index.js");
    dayjs.extend(utc);
    dayjs.extend(timezone);

    const zone = "Asia/Kathmandu";
    for (const invalid of [dayjs(null), dayjs(new Date(Number.NaN))]) {
      for (const result of [invalid.tz(zone), dayjs.tz(invalid, zone)]) {
        assert.ok(dayjs.isDayjs(result));
        assert.equal(result.isValid(), false);
      }
    }
    const converted = dayjs.utc("2024-07-01T10:20:30.456Z").tz(zone);
    assert.equal(converted.format("YYYY-MM-DD HH:mm:ss.SSS Z"), "2024-07-01 16:05:30.456 +05:45");
    assert.equal(converted.toISOString(), "2024-07-01T10:20:30.456Z");
  },

  async "ini-whitespace-only-lines"() {
    const { default: ini } = await load("lib/ini.js");
    for (const ending of ["\n", "\r\n"]) {
      const fixture = ["  ", "standalone", "\t ", "[service]", "\t", "name=api", "enabled", " \t "]
        .join(ending);
      const parsed = ini.parse(fixture);
      assert.deepEqual(Object.keys(parsed).sort(), ["service", "standalone"]);
      assert.deepEqual(Object.keys(parsed.service).sort(), ["enabled", "name"]);
      assert.equal(parsed.standalone, true);
      assert.equal(parsed.service.enabled, true);
      assert.equal(parsed.service.name, "api");
      const encoded = ini.stringify(parsed);
      assert.doesNotMatch(encoded, /^=/m);
      assert.deepEqual(ini.parse(encoded), parsed);
    }
  },

  async "marked-loose-task-checkbox"() {
    const { marked } = await load("src/marked.ts");
    const html = marked(
      "- [ ] Pack lunch\n\n  - [x] Slice fruit\n  - [ ] Fill bottle\n- [x] Leave home\n\n  - [ ] Lock up\n",
    );
    assert.match(html, /<li><p><input disabled="" type="checkbox">\s+Pack lunch<\/p>\s*<ul>/);
    assert.match(html, /<li><p><input checked="" disabled="" type="checkbox">\s+Leave home<\/p>\s*<ul>/);
    assert.match(html, /<li><input checked="" disabled="" type="checkbox">\s+Slice fruit<\/li>/);
    assert.match(html, /<li><input disabled="" type="checkbox">\s+Fill bottle<\/li>/);
    assert.match(html, /<li><input disabled="" type="checkbox">\s+Lock up<\/li>/);
  },
};

if (Object.hasOwn(verify, id)) await verify[id]();
else await (await import("../extra/verify.mjs")).verify(id, cwd);
console.log("ARMETIQ project verification passed");
