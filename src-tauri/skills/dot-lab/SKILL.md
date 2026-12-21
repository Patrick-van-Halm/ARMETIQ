---
name: dot-lab
description: Does it actually work better? Use controlled comparisons for benchmarks, performance changes, model evaluation and suspicious measurements that need an independent reference. Skip routine verification.
---

# Test a claim

1. Define the observable result that would confirm or refute the claim. Reuse an existing reproduction or benchmark when it covers the same inputs and revision.
2. Establish a baseline. For a bug, reproduce the failing path and check a nearby working case. For performance, record the workload, environment and cache state.
3. Change one factor and repeat under comparable conditions. For noisy results, repeat both cases and report the spread. Check that the faster path still produces the right result.

Give the measured difference, reproduction steps and limits. If the baseline is missing, say what was verified without claiming an improvement. If the result contradicts the hypothesis, revisit the cause with `dot-workshop`.

Based on the DOT framework at ictresearchmethods.nl (HBO-i, CC0).
