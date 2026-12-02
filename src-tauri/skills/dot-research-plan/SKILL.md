---
name: dot-research-plan
description: Plan research with the DOT framework before building or deciding. Use when the problem, requirements, technology choice, solution quality, or an unfamiliar domain needs investigation rather than an immediate answer.
---

# DOT research plan

Plan research as **triangulation**: combine strategies with opposing goals so the result has both fit (matches the user's context) and expertise (meets the state of the art), and both overview and certainty. Based on the DOT framework at ictresearchmethods.nl.

## Strategies

| Strategy | Goal | Skill |
|---|---|---|
| Library | What already exists: prior work, docs, patterns, competitors | `dot-library` |
| Field | The application context: users, stakeholders, their needs and data | `dot-field` |
| Lab | Measure whether something works as intended | `dot-lab` |
| Showroom | Hold work against existing work, standards, and experts | `dot-showroom` |
| Workshop | Explore and create options: ideas, prototypes, decisions | `dot-workshop` |

Library and Showroom build expertise; Field and Lab build fit. Library and Field give overview early; Lab and Showroom give certainty later. Workshop produces what the others test.

## Patterns

Match the research question to a pattern. A project can match several.

| Question | Pattern | Strategy sequence |
|---|---|---|
| What do the stakeholders really want? How do I help them get clear? | Clarify focus and scope | Field → Workshop (throwaway prototypes, maps) → Field to check fit; Library only to fill gaps |
| How do I understand this context well enough, using available work? | Solidify | Short loops Field ⇄ Library; break out to Workshop once Field makes sense |
| How do I monitor the quality of my solution? | Validate | Workshop artefact → Lab (fit with needs) + Showroom (professionalism) |
| Which technology fits this project? | Choose fitting technology | Library (candidates) → Field (criteria and weights) → Workshop (prototype top 2–3) → Lab (test) → decide |
| How do I keep the product meeting stakeholder needs throughout? | Realise as required | Iterate Field → Workshop → Lab, adjusting requirements each cycle |
| How do I build something state of the art, more widely applicable, or with a technique I don't know yet? | Realise as an expert | Library (expert techniques) → Workshop (build) → Showroom (expert validation) |

Each pattern has a known gap; cover it when it matters:

- Clarify focus and scope: no Lab check, may miss existing solutions; discard prototypes afterwards.
- Solidify: produces understanding, not a solution; include Workshop.
- Validate: link each check to the need it measures; set Showroom criteria up front.
- Choose fitting technology: no Showroom; guard against personal preference; include running costs and team skills as criteria.
- Realise as required: no Library or Showroom; name who owns and prioritises requirements.
- Realise as an expert: can lose the application context; keep stakeholders involved.

## Steps

1. State the research question in one sentence, and the decision or deliverable it serves.
2. Pick the matching pattern or patterns. When none fits, compose one from the strategy table.
3. Write the plan: per step, the strategy, one or two concrete methods from its skill, why, and the expected output. Done when the plan covers at least one fit strategy and one expertise strategy, and addresses the pattern's gap or states why it is acceptable.
4. Carry out each step, loading the strategy's skill for its methods. Ask another agent or the user first when they likely hold the answer (an expert interview), then dig where gaps remain.
5. Report: the pattern, per step the method used and what it found, how the findings agree or conflict, and the answer to the research question with its remaining uncertainty.

Keep the plan proportional: a small question gets a two-step plan, not the full pattern.
