---
"@omega/core": patch
"@omega/cli": patch
---

Security: where commands run without a kernel sandbox, `omega chat` asks about more commands that change where programs are found, when the folder belongs to the project. The `commandApprover` of a `LocalSandbox` with `commandApproval` is asked about them too, or, with `ask: "approveTool"`, the run's `approveTool`. A program that runs your project's code anyway is still not affected, and in a kernel sandbox nothing changes.

Changed: where nobody can answer, as in a script that runs `omega chat -p`, the refusal of such a command says what to do instead.

Upgrade: if a script's chat runs such a command without a kernel sandbox, put it in a file of the project and run that (`sh ./build.sh`), or write the program's path. A `commandApprover` that answers by its own rules can now get such a command: let it return `true` for the ones that are to run, or set `commandApproval.autoApproveMaxRisk` to `"high"` or `unattended: true` on the policy.
