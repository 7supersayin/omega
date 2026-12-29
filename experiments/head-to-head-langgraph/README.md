# LangGraph head-to-head

## Purpose

Preserve the dated comparison harness between Omega and LangGraph or Deep Agents
implementations.

## Status and claim

- Status: archived harness.
- Allowed claim: the retained examples reproduce the historical adapter shape.
- Non-claim: it is not a current competitor benchmark or a general superiority
  result.

The Python implementations remain in `examples/head-to-head-langgraph/`. They
and the Omega side were written for and measured with `gpt-4o-mini`, which OpenAI
ends on 14 January 2027. After that day, name another model on both sides. The
historical internal report is not public evidence. A future comparison must create
a new run record with pinned dependencies, models, prompts, budgets, graders, and
source commits rather than infer a result from the archived harness.
