import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { constants, inflateRawSync } from "node:zlib";

const checks = {
  async "camelcase-caseless-word-boundary"(load) {
    const { default: camelCase } = await load("index.js");
    const separated = camelCase("用户-id");
    assert.equal(separated, "用户Id");
    assert.equal(camelCase(separated), separated);
    assert.equal(camelCase("foo中文BAR"), "foo中文Bar");
    assert.equal(camelCase("אבBar"), "אבBar");
    assert.equal(camelCase("用户ID", { preserveConsecutiveUppercase: true }), "用户ID");
    assert.equal(camelCase("foo!Bar"), "foo!bar");
    assert.equal(camelCase("foo2Bar", { capitalizeAfterNumber: false }), "foo2Bar");
  },

  async "jsep-empty-computed-member"(load) {
    const { default: jsep } = await load("src/jsep.js");
    assert.equal(jsep("[]").type, "ArrayExpression");
    const member = jsep("items[1 + offset]");
    assert.equal(member.type, "MemberExpression");
    assert.equal(member.computed, true);
    assert.equal(member.property.type, "BinaryExpression");
    for (const expression of ["items[]", "items[ \t ]", "items[0].name[]"]) {
      assert.throws(() => jsep(expression), Error, `should reject ${expression}`);
    }
  },

  async "nanoid-fractional-custom-size"(load) {
    for (const entry of ["index.js", "index.browser.js"]) {
      const { customRandom } = await load(entry);
      const generate = customRandom("abcd", 4, (size) =>
        Uint8Array.from({ length: size }, (_, index) => index + 1),
      );
      assert.equal(generate(), "adcb", entry);
      assert.equal(generate(0), "", entry);
      assert.equal(generate(4.5), "adcb", entry);
    }
  },

  async "underscore-null-numeric-extrema"(load) {
    const { default: max } = await load("modules/max.js");
    const { default: min } = await load("modules/min.js");
    const rows = [["low", 2], ["high", 9]];
    assert.equal(max(rows, 1), rows[1]);
    assert.equal(min(rows, 1), rows[0]);
    assert.equal(max([2, 9]), 9);
    assert.equal(min([2, 9]), 2);
    for (const collection of [null, undefined]) {
      assert.equal(max(collection, 0), Number.NEGATIVE_INFINITY);
      assert.equal(min(collection, 0), Number.POSITIVE_INFINITY);
    }
  },

  async "js-yaml-sorted-anchor-order"(loadSource) {
    const { dump, load } = await loadSource("src/index.ts");
    const shared = { retries: 3 };
    shared.self = shared;
    const input = { worker: shared, api: shared };
    for (const [options, keys] of [
      [{}, ["worker", "api"]],
      [{ sortKeys: true }, ["api", "worker"]],
      [{ sortKeys: (a, b) => b.localeCompare(a) }, ["worker", "api"]],
    ]) {
      const parsed = load(dump(input, options));
      assert.deepEqual(Object.keys(parsed), keys);
      assert.equal(parsed.api, parsed.worker);
      assert.equal(parsed.api.self, parsed.api);
      assert.equal(parsed.api.retries, 3);
    }
    const nested = load(dump({ z: { nested: shared }, a: [shared] }, { sortKeys: true }));
    assert.equal(nested.a[0], nested.z.nested);
  },

  async "pako-fixed-strategy-stored-block"(load) {
    const { deflateRaw } = await load("src/index.ts");
    // These byte values cost nine bits each in a fixed Huffman block.
    let state = 0x1265fbd9;
    const mostlyLiterals = Uint8Array.from({ length: 1024 }, () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return 144 + ((state >>> 0) % 112);
    });
    const repeatedBytes = new Uint8Array(1024).fill(65);
    for (const [input, blockType] of [[mostlyLiterals, 0], [repeatedBytes, 1]]) {
      const output = deflateRaw(input, { level: 6, strategy: constants.Z_FIXED });
      assert.deepEqual(inflateRawSync(output), Buffer.from(input));
      assert.equal((output[0] >>> 1) & 3, blockType);
    }
  },

  async "path-to-regexp-empty-text-tokens"(load) {
    const { TokenData, parse, stringify } = await load("src/index.ts");
    for (const [type, prefix] of [["param", ":"], ["wildcard", "*"]]) {
      for (const [suffix, expected] of [["tail", '"key"tail'], ["𝛼", '"key"𝛼'], ["/tail", "key/tail"], ["", "key"]]) {
        const data = new TokenData([
          { type: "text", value: "/" },
          { type, name: "key" },
          { type: "text", value: "" },
          { type: "text", value: "" },
          { type: "text", value: suffix },
        ]);
        const pattern = stringify(data);
        assert.equal(pattern, `/${prefix}${expected}`);
        assert.deepEqual(parse(pattern).tokens[1], { type, name: "key" });
      }
    }
  },

  async "semver-long-range-build-metadata"(load) {
    const { default: Range } = await load("classes/range.js");
    const build = `sha512.${"a".repeat(251)}3`;
    assert.equal(new Range(`4.17.0+${build}`, { loose: true }).range, "4.17.0");
    assert.equal(new Range(`> 1.2.3+${build}`).range, ">1.2.3");
    assert.equal(new Range(`1.2.3+${build} - 2.0.0`).range, ">=1.2.3 <=2.0.0");
    const range = new Range(`>=1.2.3-beta+${build} <2.0.0+${build} || 3.0.0`);
    assert.equal(range.range, ">=1.2.3-beta <2.0.0||3.0.0");
    assert.equal(range.test("1.2.3-beta.1"), true);
    assert.equal(range.test("1.2.4-beta"), false);
    assert.equal(range.test("2.0.0"), false);
    assert.equal(range.test("3.0.0"), true);
  },
};

export async function verify(id, cwd) {
  assert.ok(Object.hasOwn(checks, id), `Unknown extra project case: ${id}`);
  await checks[id]((path) => import(pathToFileURL(join(cwd, path)).href));
}
