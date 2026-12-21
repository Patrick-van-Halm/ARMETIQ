# Project cases

The standalone evaluator checks out the public repositories at pinned, buggy Git commits. The checkout includes the upstream license and notices unchanged. The prompts and functional checks are original; no source snapshots or upstream tests are vendored here.

| Project | License | Upstream fix |
| --- | --- | --- |
| [Commander](https://github.com/tj/commander.js) | MIT | [#2615](https://github.com/tj/commander.js/pull/2615) |
| [Day.js](https://github.com/iamkun/dayjs) | MIT | [#3180](https://github.com/iamkun/dayjs/pull/3180) |
| [ini](https://github.com/npm/ini) | ISC | [#201](https://github.com/npm/ini/pull/201) |
| [Marked](https://github.com/markedjs/marked) | MIT | [#4046](https://github.com/markedjs/marked/pull/4046) |

Setup needs Node.js 24+, Git, and HTTPS access to GitHub. Grading needs no package install or network access: validators load the edited sources in a separate Node process from a script outside the task checkout. This keeps checks out of the editable Git tree; it is not an OS sandbox for untrusted code.

The controls are skipped by default. To check that each upstream buggy revision fails and its fixed revision passes, run from the repository root:

```powershell
$env:ARMETIQ_TEST_UPSTREAM = "1"
node --test tools/autoresearch/projects.test.mjs
Remove-Item Env:ARMETIQ_TEST_UPSTREAM
```
