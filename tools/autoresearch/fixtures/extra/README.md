# Additional public project cases

Each row links the buggy revision and its upstream fix. The checkout uses the buggy pin; the fixed pin is only a positive control for the same verifier. The cases use repository source and Node built-ins, with no vendored snapshots or dependency installs.

| Split | Case | Buggy revision | Upstream fix |
| --- | --- | --- | --- |
| Dev | `camelcase-caseless-word-boundary` | [`6b271bd`](https://github.com/sindresorhus/camelcase/commit/6b271bd43045a6c6f71e815bb7bf24f964767c46) | [`c02f56b`](https://github.com/sindresorhus/camelcase/commit/c02f56b1557506103280d96496b1ff8f96803f8c) |
| Dev | `jsep-empty-computed-member` | [`d0cf015`](https://github.com/EricSmekens/jsep/commit/d0cf015b08b5b3f16e6645be97402186932a555d) | [`70b8ea6`](https://github.com/EricSmekens/jsep/commit/70b8ea6942380feec8ad49b876dec8a7c125ea31) |
| Dev | `nanoid-fractional-custom-size` | [`ccb0e6e`](https://github.com/ai/nanoid/commit/ccb0e6ee5582eeb241ed3ea361eb98d5c5c7aea4) | [#616](https://github.com/ai/nanoid/pull/616) ([`0b2cec5`](https://github.com/ai/nanoid/commit/0b2cec58ffd5ddc45978bf75a3bab46f53c76128)) |
| Dev | `underscore-null-numeric-extrema` | [`9239e29`](https://github.com/jashkenas/underscore/commit/9239e2999aa32d7c70efcb930e27fb4c0d977246) | [#3018](https://github.com/jashkenas/underscore/pull/3018) ([`db2025c`](https://github.com/jashkenas/underscore/commit/db2025c3c55b3e0cac2b46dd01ee103d4c9e7b1a)) |
| Holdout | `js-yaml-sorted-anchor-order` | [`eb45fb1`](https://github.com/nodeca/js-yaml/commit/eb45fb172aa121678c2280c1b57beb639bc23e90) | [#815](https://github.com/nodeca/js-yaml/issues/815) ([`01abfe7`](https://github.com/nodeca/js-yaml/commit/01abfe7809762de78060bae74d9de84352280fb8)) |
| Holdout | `pako-fixed-strategy-stored-block` | [`938123e`](https://github.com/nodeca/pako/commit/938123ef24bb8ab05b853b444e2b310e10bbe220) | [#316](https://github.com/nodeca/pako/pull/316) ([`0e2ae06`](https://github.com/nodeca/pako/commit/0e2ae06d76267c625569faacfc6f0681ec1c65ac)) |
| Holdout | `path-to-regexp-empty-text-tokens` | [`8877f41`](https://github.com/pillarjs/path-to-regexp/commit/8877f41873e37a30258d3935feaf1d2679321735) | [#456](https://github.com/pillarjs/path-to-regexp/pull/456) ([`7dd6f8f`](https://github.com/pillarjs/path-to-regexp/commit/7dd6f8f7bd63ae8bffca0968144508228dc61729)) |
| Holdout | `semver-long-range-build-metadata` | [`5f3ca13`](https://github.com/npm/node-semver/commit/5f3ca133e040210b6ea80c350a1d61d9da02e722) | [#869](https://github.com/npm/node-semver/pull/869) ([`17aa702`](https://github.com/npm/node-semver/commit/17aa702d91166472b197a2ea768f085083bee2e4)) |

See the [shared project controls](../projects/README.md) to rerun verification.
