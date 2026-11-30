---
name: paseo-cards
description: Render rich interactive declarative cards in Paseo conversations via view_show or ```paseo-view blocks. Use when presenting 2+ options/decisions, structured comparisons/charts, multi-field forms, or status dashboards in a Paseo session; skip for simple Q&A or routine code edits.
---

Paseo supports declarative interactive cards in foreground conversations (never use them in background subagents, and never use them to replace blocking tool permission approvals).

## When to use a card

Use a card when structured UI is clearly easier to scan or act on than plain prose:

- **Decisions & trade-offs** — 2+ concrete options where the user picks a direction, or a multi-question batch (prefer `field` with `kind: "choice"` / `"multichoice"` + a `button` with `action.submit: true`).
- **Comparisons & metrics** — KPI summaries (`stat_grid` / `metric`), sortable comparison tables (`table`), native SVG charts (`chart`: `bar`, `line`, `pie`, `donut`), or multi-page drill-down (`pages` + `push_page`).
- **Status & checklists** — release/migration progress (`progress`, `checklist` with `variant: "steps"`).

Skip cards for one-off answers, short explanations, or normal coding turns. Always include key conclusions in normal reply text too, and always provide a plain-text `fallback`.

## Two delivery rails

1. **Inline fence (` ```paseo-view `)** — best for one-shot summaries, charts, tables, and decision forms embedded directly in your reply.
2. **Live MCP card (`view_show` / `view_update` / `view_get`)** — best when the card should update in place across turns (for example, a live build/QA dashboard). Keep the returned `view_...` ID to call `view_update`.

## Choice & Multi-choice UX conventions

- `field` with `kind: "choice"` or `"multichoice"` automatically renders **one option per row with numbered prefixes (`1.`, `2.`, …)** and appends a built-in **Other (free-text)** option at the bottom.
- Do **not** add a manual `"Other"` option or an extra free-text field unless you need a dedicated multi-line notes box.
- Set `"allowCustom": false` only when the answer must strictly match one of the listed option values.
- Put your recommended option first and pass `"value": "<recommended>"` as the default when appropriate.

## Minimal schema & example

Required top-level fields: `fallback` (plain text) and `sections` (1–16 sections, each with `items`). Recommended/optional: `version: 1`, `title`, `subtitle`, `pages` (up to 8 named drill-down pages). Never collect passwords/secrets or embed raw HTML.

Supported item `type`s: `stat_grid`, `metric`, `chart`, `table`, `progress`, `checklist`, `row`, `field`, `segmented`, `button`, `link`, `code`, `diff`, `file_tree`, `image`, `grid`, `carousel`, `text`, `markdown`, `divider`, `empty`, `loading`.

Supported `field` `kind`s: `choice`, `multichoice`, `toggle`, `text`, `multiline`, `number`, `date`, `time`, `datetime`.

Supported `action` `kind`s: `reply` (`{ kind: "reply", id, reply, submit?: true, requireFields?: [...], confirm?: "..." }`), `push_page` (`{ kind: "push_page", id, page }`), `pop_page` (`{ kind: "pop_page", id }`), `open` (`{ kind: "open", id, url }`).

```paseo-view
{
  "version": 1,
  "title": "Choose deployment strategy",
  "subtitle": "Pick an approach or type a custom preference below",
  "fallback": "Choose a deployment strategy: 1) Blue-green cutover (Recommended), 2) Rolling update.",
  "sections": [
    {
      "items": [
        {
          "type": "field",
          "name": "strategy",
          "label": "Rollout strategy",
          "kind": "choice",
          "value": "blue_green",
          "options": [
            {
              "value": "blue_green",
              "label": "Blue-green cutover (Recommended)",
              "description": "Zero downtime with instant rollback."
            },
            {
              "value": "rolling",
              "label": "Rolling update",
              "description": "Lower peak resource usage."
            }
          ]
        },
        {
          "type": "button",
          "label": "Confirm",
          "variant": "primary",
          "icon": "check",
          "action": {
            "kind": "reply",
            "id": "confirm-strategy",
            "reply": "Proceed with my selected deployment strategy.",
            "submit": true
          }
        }
      ]
    }
  ]
}
```
