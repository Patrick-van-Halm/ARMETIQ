---
name: dot-lab
description: Lab research - measure whether a product, part, or idea works as intended. Use to test code, performance, security, usability, data quality, or a model, or to compare versions.
---

# Lab research

To measure is to know: test the product, its parts, or scenarios to see whether they work as intended. Lab builds fit and certainty; pair it with Showroom for expertise (see `dot-research-plan`).

| Method | Use when | How |
|---|---|---|
| Unit test | Checking a function or module | Write or run focused tests that fail on the bug and pass on the fix. |
| Component test | A subsystem must work alone | Test it in isolation with its dependencies stubbed. |
| System test | Before release | Run the whole system against its requirements, end to end. |
| Usability testing | Users interact with it | Drive the UI through real tasks; record where a user would get stuck. |
| Non-functional test | Speed, load, or limits matter | Measure response time, memory, throughput, or resilience under realistic conditions. |
| Security test | It handles input, secrets, or access | Probe for injection, auth bypass, and exposed data; run available scanners. |
| A/B testing | Small changes are hard to judge | Compare versions on one measured outcome with everything else equal. |
| Computer simulation | The real system is unavailable | Model it and run scenarios; state the model's assumptions. |
| Data analytics | Behaviour shows in logs or metrics | Query and measure the data to answer a specific question. |
| Inferential statistics | Testing a hypothesis on numbers | Choose a test, state the hypothesis, and report the effect and its significance. |
| Data quality check | Conclusions rest on data | Check completeness, validity, duplicates, and bias before using it. |
| Model validation / Model evaluation | Using a model's output | Validate on held-out data; compare models and check usefulness with stakeholders. |
| Hardware validation | Hardware may cause errors | Test the hardware against its specification. |

Done when each claim about behaviour is backed by a measurement you ran, with the command or setup that reproduces it.

Report per test: what was measured, how to reproduce it, the result, and whether it meets the requirement.

Based on ictresearchmethods.nl (HBO-i, CC0).
