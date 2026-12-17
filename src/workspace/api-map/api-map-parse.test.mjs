import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { parseHits } from "./api-map-parse.ts";

function hits(file, ...lines) {
  return lines.flatMap((text, index) =>
    text ? [{ file, line: index + 1, text }] : [],
  );
}

test("maps Nest controllers and literal API client calls", () => {
  const endpoints = parseHits([
    ...hits("apps/api/src/main.ts", "app.setGlobalPrefix('api');"),
    ...hits(
      "apps/api/src/users.controller.ts",
      "@Controller('users')",
      "@Get()",
      "@Patch(':id')",
      "@All('health')",
    ),
    ...hits(
      "apps/other/src/subscription.controller.ts",
      "@Controller()",
      "@Get('/api/unsubscribe')",
    ),
    ...hits(
      "ui/queries.ts",
      "api.fetchJSON<User[]>('/api/users');",
      "return api.fetchJSON<User>(",
      `  \`/api/users/\${id}\`,`,
      "  'PATCH',",
      ");",
      "api.fetchRaw('/api/users/unknown-method', method);",
      "api.sendMultipartFormData('/api/files');",
    ),
  ]);
  assert.deepEqual(
    endpoints.map(({ role, method, name }) => [role, method, name]),
    [
      ["provider", "GET", "/api/users"],
      ["provider", "PATCH", "/api/users/{}"],
      ["provider", "ANY", "/api/users/health"],
      ["provider", "GET", "/api/unsubscribe"],
      ["consumer", "GET", "/api/users"],
      ["consumer", "PATCH", "/api/users/{}"],
      ["consumer", "POST", "/api/files"],
    ],
  );
});

test("links same-file CMS helper calls to Strapi routes only when no exact route exists", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false },
  });
  try {
    const { buildContracts, mergeScans } = await vite.ssrLoadModule(
      "/src/workspace/api-map/api-map-model.ts",
    );
    const endpoints = [
      ...hits(
        "cms/src/api/scene/content-types/scene/schema.json",
        '"pluralName": "menu-scenes"',
      ),
      ...hits(
        "cms/src/api/scene/routes/scene.ts",
        'export default factories.createCoreRouter("api::scene.scene");',
      ),
      ...hits(
        "cms/src/api/scene/routes/custom.ts",
        "method: 'GET',",
        "path: '/status',",
      ),
      ...hits(
        "server/scenes.ts",
        "this.load<Scene>('menu-scenes');",
        "this.load<Scene>('status');",
        "this.other('menu-scenes');",
        "fetch('/menu-scenes');",
        "private async load<T>(",
        "  endpoint: string,",
        "): Promise<T> {",
        `  const href = \`\${this.config.get('cmsApiUrl')}/\${endpoint}?\`;`,
        "  const url = new URL(href);",
        "  return fetch(url);",
      ),
      ...hits("server/other.ts", "this.load('unrelated');"),
    ];
    function contracts(hits) {
      return buildContracts(
        mergeScans(
          [],
          [
            {
              label: "workspace",
              path: "test",
              target: "local",
              hits,
              truncated: false,
              error: null,
            },
          ],
        ),
      );
    }
    function linked(hits) {
      return contracts(hits).filter(({ status }) => status === "linked");
    }
    assert.deepEqual(
      linked(endpoints).map(({ name, consumers }) => [
        name,
        consumers.map(({ file, line }) => [file, line]),
      ]),
      [
        ["/api/menu-scenes", [["server/scenes.ts", 1]]],
        ["/api/status", [["server/scenes.ts", 2]]],
      ],
    );
    assert.deepEqual(
      contracts(endpoints)
        .filter(({ name }) => name === "/api/menu-scenes/{}")
        .map(({ method }) => method),
      ["DELETE", "GET", "PUT"],
    );
    assert.deepEqual(
      linked([
        ...endpoints,
        ...hits("server/routes.ts", "router.get('/menu-scenes', handler);"),
      ]).map(({ name, consumers }) => [
        name,
        consumers.map(({ line }) => line),
      ]),
      [
        ["/api/status", [2]],
        ["/menu-scenes", [1, 4]],
      ],
    );
  } finally {
    await vite.close();
  }
});
