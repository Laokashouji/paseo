---
name: paseo-cards
description: Render rich interactive declarative cards in Paseo conversations via ```paseo-view blocks or view_show. Use for comparisons/charts, review or implementation checklists (with item annotations), workspace code/diff/CSV/JSON/screenshot views via source references, multi-field forms, or live status dashboards. Skip single decisions, simple Q&A and routine code edits.
---

Paseo supports declarative interactive cards in foreground conversations (never use them in background subagents, and never use them to replace blocking tool permission approvals).

## When to use a card

Use a card when structured UI is clearly easier to scan, review, or act on than plain prose or raw Markdown dumps:

- **Comparisons & charts** — KPI summaries (`stat_grid` / `metric`), sortable comparison tables (`table`), native SVG charts (`chart`: `bar`, `line`, `pie`, `donut`), or multi-page drill-down (`pages` + `push_page`).
- **Plans, checklists & review findings** — ordered steps or findings (`checklist` with `variant: "steps"`, `table`, or `row`). Users can annotate individual checklist items, table rows, or static rows directly into Paseo's quote/comment tray and send all feedback together.
- **Workspace files, diffs, data & screenshots (`source`)** — instead of retyping code, diffs, JSON/CSV output, or encoding images, reference files directly with `source` so the daemon loads them safely from the agent workspace or `/tmp`.
- **Multi-field forms** — use a separate `field` for each answer and one `button` with `action.submit: true`.

### When asking for decisions

Count questions that need separate answers. Ask a single question in plain text, even when the user has several options. “Proceed or stop?” and “Which of these three plans?” each need only one answer. Do not split a question or add a confirmation card.

When wrapping up with two or more independent decisions, collect them on one card so the user can answer each separately. If `decision_upsert` supports batch creation, use it once with the first item at the top level and the remaining questions in `additionalItems`. Otherwise use one inline form at the end of your reply. Do not duplicate the questions across cards.

Skip cards for simple Q&A, short explanations, or normal coding turns. Always include key conclusions in normal reply text too, and always provide a plain-text `fallback`.

## Two delivery rails

1. **Inline fence (` ```paseo-view `)** — default and lowest-friction choice for one-shot summaries, charts, tables, plans, code/diff/image views, and multi-question forms when the decision board is unavailable. Place summary, comparison, and decision-form inline cards at the **end** of your reply after the prose explanation; only embed a card mid-reply when illustrating a specific section.
2. **Live MCP card (`view_show` / `view_update` / `view_get`)** — use when the card should update in place across turns (for example, a live build/QA dashboard). Keep the returned `view_...` ID to call `view_update`. Never pass a buttons-only live card without explanatory context.

## Workspace data references (`source`)

Avoid copying file contents or command output into card JSON. Supported on `code`, `diff`, `table`, `chart`, and `image`:

- **Code snippet**: `{ "type": "code", "title": "Auth check", "source": { "kind": "file", "path": "src/auth.ts", "fromLine": 12, "toLine": 40 } }`
- **Git diff**: `{ "type": "diff", "title": "Working tree", "source": { "kind": "git_diff", "path": "packages/app" } }` (optional `ref`: commit SHA or `HEAD~1..HEAD`)
- **Table / Chart from JSON, JSONL, or CSV**: `{ "type": "table", "source": { "kind": "file", "path": "/tmp/report.csv", "maxRows": 50 } }` or `{ "type": "chart", "chartType": "bar", "title": "Benchmarks", "source": { "kind": "file", "path": "/tmp/bench.json", "categoryKey": "name", "valueKeys": ["before", "after"] } }`
- **Local screenshot / image**: `{ "type": "image", "source": { "kind": "file", "path": "/tmp/screenshot.png" }, "caption": "After fix" }`

Paths must stay inside the agent workspace or `/tmp`; symlinks escaping those roots are rejected.

## Item annotations (`annotatable`)

In interactive conversations, `checklist`, `table`, and non-action `row` items automatically offer an inline annotate button that adds the item to Paseo's quote/comment tray so the user can collect multiple notes and send them in one message. Pass `"annotatable": false` to hide it on an item, or `"annotatable": true` on an action `row` to opt in.

## Choice & Multi-choice UX conventions

- `field` with `kind: "choice"` or `"multichoice"` automatically renders **one option per row with numbered prefixes (`1.`, `2.`, …)** and appends a built-in **Other (free-text)** option at the bottom.
- Do **not** add a manual `"Other"` option or an extra free-text field unless you need a dedicated multi-line notes box.
- Set `"allowCustom": false` only when the answer must strictly match one of the listed option values.
- Put your recommended option first and pass `"value": "<recommended>"` as the default when appropriate.

## Minimal schema & example

Required top-level fields: `fallback` (plain text) and `sections` (1–16 sections, each with `items`). Optional: `version: 1`, `title`, `subtitle`, `pages` (up to 8 named drill-down pages). Never collect passwords/secrets or embed raw HTML.

Supported item `type`s: `stat_grid`, `metric`, `chart`, `table`, `progress`, `checklist`, `row`, `field`, `segmented`, `button`, `link`, `code`, `diff`, `file_tree`, `image`, `grid`, `carousel`, `text`, `markdown`, `divider`, `empty`, `loading`.

Supported `field` `kind`s: `choice`, `multichoice`, `toggle`, `text`, `multiline`, `number`, `date`, `time`, `datetime`.

Form control keys: `field` requires `name`, `label`, and `kind` (use `name`, not `id`, and reference the same `name` in `action.requireFields`); `segmented` requires `name` and `options`.

Supported `action` `kind`s: `reply` (`{ kind: "reply", id, reply, submit?: true, requireFields?: [...], confirm?: "..." }`), `push_page` (`{ kind: "push_page", id, page }`), `pop_page` (`{ kind: "pop_page", id }`), `open` (`{ kind: "open", id, url }`).

```paseo-view
{
  "version": 1,
  "title": "Release preferences",
  "subtitle": "Choose the rollout target and log retention separately",
  "fallback": "Rollout target (canary or full) and log retention (7 or 30 days)?",
  "sections": [
    {
      "items": [
        {
          "type": "field",
          "name": "rollout_mode",
          "label": "Release target",
          "kind": "choice",
          "value": "canary",
          "options": [
            { "value": "canary", "label": "Canary first (Recommended)" },
            { "value": "full", "label": "Full rollout" }
          ]
        },
        {
          "type": "field",
          "name": "log_retention",
          "label": "Log retention",
          "kind": "choice",
          "options": [
            { "value": "7", "label": "7 days" },
            { "value": "30", "label": "30 days" }
          ]
        },
        {
          "type": "button",
          "label": "Send decisions",
          "variant": "primary",
          "action": {
            "kind": "reply",
            "id": "send_decisions",
            "reply": "Here are my release preferences",
            "submit": true,
            "requireFields": ["rollout_mode", "log_retention"]
          }
        }
      ]
    }
  ]
}
```
