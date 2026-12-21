# Local stack benchmark provenance

These cases are original, offline Git fixtures inspired by public GitHub reports. They do not contain upstream source code, production logs, live tracker records, or private data. The existing Edge Stamp, Courier Labels, and Signal rollout cases are fictional.

| Split | Case | Public source and adaptation |
| --- | --- | --- |
| Dev | `portal-deep-link-migration` | [expressjs/express#5936](https://github.com/expressjs/express/issues/5936): an Express 5 upgrade rejects a legacy wildcard. The fixture pairs a root-inclusive route migration with a separate web checkout that must consume named path segments. |
| Dev | `inventory-query-migration` | [axios/axios#5058](https://github.com/axios/axios/issues/5058): the v1 serializer changed from a direct function to an options shape. The fixture models the default repeated bracket keys and a downstream server that must retain legacy bare-key support. |
| Dev | `cdn-subpath-incident` | [vitejs/vite discussions#13910](https://github.com/vitejs/vite/discussions/13910): an app under a subpath requests a module but receives HTML. The fixture separates build manifests from ingress rules and includes successful preview and stale canary evidence. |
| Holdout | `catalog-async-discovery` | [isaacs/node-glob#541](https://github.com/isaacs/node-glob/issues/541): a caller carried its old promisification into a promise-based glob release. The fixture moves the async boundary across a catalog library and exporter. |
| Holdout | `breadcrumb-policy-hook` | [getsentry/sentry-javascript#10600](https://github.com/getsentry/sentry-javascript/pull/10600): Replay moved from a scope listener to a before-add hook. The fixture pairs consumer hook migration with immutable filtering and redaction in a shared policy. |
| Holdout | `linux-lockfile-incident` | [npm/cli#4828](https://github.com/npm/cli/issues/4828): a generated lockfile can omit optional dependencies for other platforms. The fixture asks which binary the active job could not install, using the job record, target matrix, and selected lockfile instead of older or sample evidence. |

Run `node --test tools/autoresearch/stack.test.mjs` for offline positive and negative controls. Behavioral graders run separate from the workspaces' source and constrain changes to the requested files. Incident graders require the exact correlated evidence and unchanged checkouts. No package installation, forge login, or model call is needed for these controls.
