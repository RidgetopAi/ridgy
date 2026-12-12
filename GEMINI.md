# GEMINI.md — Mandrel Memory & Workflow Guide

## Mandrel Connection & Reference

- **Connection:** Configured in `~/.gemini/config/mcp_config.json` (`mandrel-brian` → `https://brian.mandrel.ridgetopai.net/mcp`, actor `antigravity`, connection `antigravity-desk`).
- **Lazy-loaded MCP tools (IMPORTANT):** In Antigravity CLI, `mandrel-brian` tools (`project`, `context`, `task`, `decision`, `graph`, etc.) do **not** appear as top-level tools — they are lazy-loaded behind `call_mcp_tool` (usually near the end of your tool declarations) and listed under `<mcp_servers>`. Always invoke them via `call_mcp_tool({ServerName:'mandrel-brian', ToolName:'<tool>', Arguments:{...}})`. **Never** claim Mandrel tools are missing without first checking for `call_mcp_tool` and attempting a call.
- **Source of truth:** Full reference lives at `~/Downloads/mandrel-local-guide.md`. If anything here disagrees with `discover({action:'explain', tool, op})`, **the server is right**.

### How work is organised in Mandrel

TreeWalker shows work as a tree, so thread structurally:

- **Tree:** every spine task carries `tree:<slug>`.
- **Spines:** one task per workstream. Open it with `branch_open` before working on it, and tag it `branch:<slug>` plus its state (`active / suspended / closed / parked`).
- **Position does the threading; tags are labels.** Don't add `task:`/`decision:` tags to a write made while standing on the right branch.
- **Records go on the branch as contexts, not only as task notes.** Task notes do not show on a branch in TreeWalker. While standing on a spine, store a context for each finding, defect (`error`), decision, merge summary (`completion`), and lesson so the branch reads as the story of the work.
- **Trunk:** handoffs and project-level decisions. `branch_close` before filing anything that doesn't belong to the open spine.

---

## Mandrel: persistent memory

Mandrel is our persistent memory and knowledge graph. With it, a cold session can resume without anyone re-explaining, and the work becomes a searchable **story** rather than scattered notes.

**The model in one line:** a **task is the spine**. Contexts and decisions thread onto it. Threading is **structural**: you *stand on* a branch, and your writes join it.

### Ground rules (they cost real time when ignored)

1. **Params are STRICT.** If you send one undeclared or misspelled param, the **whole call** is refused (`-32602 Unknown parameter(s)`). Do not guess a param name. Ask the server: `discover({action:'explain', tool:'task', op:'update'})`.
2. **Check `ok: true` after every write.** A refused write you never read looks exactly like a success.
3. **Never reach past the tools.** No raw SQL and no direct DB access. Embeddings, edges and trust are only created through the tools. If a tool can't do something, that's a product gap to name, not something to route around.
4. **Fetch by id with the `id` ARGUMENT**, never `id:abc123` inside `query`. The query has no `key:value` syntax and the server refuses it.
5. **Cite records with their `url` field.** Every write response carries `url` (an `/r/<id8>` deep link that resolves on the instance's Command UI). Paste that link. Never paste bare hex.

### The tool surface (gateway)

Ten tools. Each one is action-discriminated: `tool({action:'…', …})`.

| Tool | Actions you'll actually use |
|---|---|
| `discover` | `catalog`, `explain` (`tool`, `op`), `examples`, `contract`, `ping`, `status` |
| `context` | `store`, `search`, `recent`, `update`, `artifact` |
| `task` | `create`, `list`, `details`, `update`, `claim`, `renew`, `release`, `progress` |
| `decision` | `record`, `search`, `get`, `update`, `answer`, `discuss` |
| `project` | `current`, `switch`, `list`, `briefing`, `tags`, `move`, `create` |
| `session` | `status`, `start`, `end`, `list`, `get`, `heartbeat`, `activity` |
| `graph` | `branch_open`, `branch_current`, `branch_close`, `branch_history`, `branch_assign`, `link`, `links`, `unlink` |
| `recall_thread` | (flat) `anchor`, `altitude`, `depth`, `minTrust` |
| `smart_search`, `get_recommendations` | (flat) cross-type search and suggestions |

`discover({action:'catalog'})` returns the live count (`totalActions`). Don't hard-code it.
The old flat names (`context_store`, `task_update`, …) are still accepted on this build.

### Session start: do this before anything else

1. **`project({action:'current'})`** via `call_mcp_tool({ServerName:'mandrel-brian', ToolName:'project', Arguments:{action:'current'}})`: confirm you are on the expected project (if unbound, switch to the target project with `project({action:'switch', ...})`; if bound, the binding cannot drift and a mismatch returns `PROJECT_BINDING_MISMATCH`). Only say Mandrel is unavailable and stop if `call_mcp_tool` itself fails or is absent after checking your full tool list.
2. **Recall the live handoff:** `context({action:'search', tags:['ref:resume'], limit:1})`. For a full orientation in one call, use `project({action:'briefing'})`. It returns the latest live handoff, open tasks, live decisions and dead ends as markdown.
3. **Read the MODE and PATH lines back before acting.** Say *"Resuming <branch> in <MODE> mode; trunk is at <position>"*. If the handoff has **no MODE or no PATH, ASK.** Do not default to build.
4. **`graph({action:'branch_current'})`**: you may already be standing somewhere, because positions also open as a byproduct. If you're not, and the handoff names a spine, run `graph({action:'branch_open', id:'<id8>'})`.

**MODE taxonomy:** `facilitate` means talk it through, structure intent, don't pre-decide. `define-to-lock` means settle a definition and freeze it, without building. `build` means execute scoped work to done and tested. `debug` means trace a failure by measuring it, not guessing. `research` means gather and synthesize, with no commitment. **`facilitate` and `define-to-lock` are NOT build.** Don't file build tasks or start coding in them.

### Branch position: the default way to thread

`graph({action:'branch_open', id:'<id8>'})` puts you on a spine. The spine can be any record: a task, decision or context. While you stand there, **every `context` store, `decision` record and `task` create mints a DECLARED `informs` edge to the spine**, with no tags needed. `branch_current` shows where you are and `branch_close` steps off. `branch_history({id})` reads a branch back, closed branches included.

You can also name branches: `branch_open({name:'<product>-<topic>'})` opens a named branch. `branch_open({name, purpose})` starts a new one by writing a branch-charter context. Names are lowercase, 2 to 4 hyphenated words, and the first word is a product prefix from a fixed list. A refused name returns that list.

**Things that will surprise you:**

- **Positions open by themselves.** `task claim`, `task update` to `in_progress`, and even a `task create` (measured: `autoOpened:true`) open a position on that task. Those positions are `origin:'auto'`. Run `branch_current` before you assume anything.
- **Everything you create while positioned joins that branch**, including unrelated records. If you stop to file something unrelated, **`branch_close` first**. You can fix a wrong membership after the fact with `graph({action:'branch_assign', id:'<record>', spine:'<spine>'})` or `branch_unassign`. Both are audited.
- **The multi-id trunk rule.** If a write's **free text** names two or more task ids, it is demoted to the trunk (not a branch member), **but only from a position you did not declare**. A `branch_open` you ran yourself (`origin:'declared'`) outranks ids scraped from prose; an auto-opened position does not. Ids are scanned from `content` (context), `title`+`description` (task), and `title`+`description`+`rationale`+`problemStatement` (decision). Tags are not scanned. Don't use this as an escape hatch. Read the `positional` block in the response (`trunk`, `multiName`, `namedTaskIds`).
- **A `handoff` is always a trunk record**, whatever branch is open.
- **Explicit intent beats position.** A `links` argument or a `task:`/`decision:` tag threads by *that*, and position steps aside.

**The floor: no silent orphan.** Every store ends with at least one edge or a stated reason. An unpositioned context store falls back to a weak, non-trust-bearing `related_to` link to its nearest neighbour. Decisions and tasks get no such fallback, so give them a position or a link.

### Explicit links

`context store`, `decision record` **and `task create`** all accept `links` (max 25):

```js
links: [{ task: "<id8>" }]          // shorthand → informs
links: [{ decision: "<id8>" }]      // shorthand → decided_by
links: [{ context: "<id8>" }]       // shorthand → learned_from
links: [{ edgeType: "caused", to: "<id8>", toType: "context" }]
```

Edge types: `decided_by, caused, built_by, supersedes, possibly_supersedes, learned_from, proposed_by, informs, produced_outcome, depends_on, subtask_of, worked_on, related_to`.
An unresolvable link **warns** and never blocks the write (read `linkWarnings`).
To wire records after the fact: `graph({action:'link', from, fromType, to, toType, edgeType})`.
`task create` also takes `parentTaskId` (the only way to get `subtask_of`) and `dependencies` (which mints `depends_on`).

### Tag grammar: labels and lenses (position does the threading)

| Tag | Meaning |
|---|---|
| `task:<id8>` / `decision:<id8>` / `context:<id8>` | threads to that record (still mints edges) |
| `ref:<slug>` | memorable bookmark, resolve with `context search tags:['ref:<slug>']`. **Single colon**: `ref:a:b` is normalized to `ref:a-b` |
| `ref:resume` | the moving pointer to the newest handoff (the server adds it to every `handoff`) |
| `ws:<name>` | the workstream lane of a handoff (for parallel sessions; untagged = the default lane) |
| `tree:<slug>`, `branch:<slug>` + `active / suspended / closed / parked` | spine labels for big workstreams |
| `scope:company/product` · `owner:engineering/product/marketing/rnd/accounting/ops` · `tranche:safe/measured` | lens axes |
| `needs-human` | a task that needs a human decision |

A threading tag with a value outside its axis is stored **quarantined** as `invalid-<tag>` and reported in `tagWarnings`. Read the warnings.

### Writing records: which one, when

- **Context** (`context({action:'store', content, type, tags?, links?, metadata?})`): what happened, what you learned, where you are. Types: `code, decision, error, discussion, planning, completion, milestone, reflections, handoff, lessons, note`. Use `completion` for a finished piece of work (the run report), `error` for a defect with its cause and class, `milestone` for a release or other big moment, `handoff` for session continuity, and `note` for anything else.
- **Decision** (`decision({action:'record', …})`): a choice someone could later ask *"why?"* about. **Required:** `decisionType`, `title`, `description`, `rationale`, `impactLevel` (`low|medium|high|critical`). `decisionType` is one of `architecture, library, framework, pattern, api_design, database, deployment, security, performance, ui_ux, testing, tooling, process, naming_convention, code_style`. Set `successCriteria` up front, then later close the loop with `decision({action:'update', decisionId, outcomeStatus, outcomeNotes, lessonsLearned, implementationStatus})`. Outcomes are `unknown|successful|failed|mixed|too_early` and implementation statuses are `planned→in_progress→implemented→validated`. **Params are camelCase.**
- **Decision inbox** (a question for Brian): `decision record` with `answerStatus:'open'`, a `question`, and at least 2 `options` (`{key, label, pros:[≥1], cons:[≥1], recommended?}`). Brian answers with `decision({action:'answer', decisionId, option:'<key>', note?})`, or sends it back with `decision({action:'discuss', decisionId, note})`. The open inbox is `decision({action:'search', answerStatus:'open'})`.
- **Task** (`task({action:'create', title, type?, …})`): a unit of work, and the spine. `type` is one of `feature, bug, bugfix, refactor, test, review, docs, documentation, devops, general`. There is no `planning` type, so use `general`. Record progress with `task({action:'update', taskId, notes:'…'})`. **`notes` appends and can't destroy anything. `description` REPLACES the spec.** `metadata` is **merged** (`null` deletes a key). `tags` and `dependencies` **replace** the whole set, so to add one you send them all. `blockedOn: human|agent|external` and `dueAt` are real fields, so don't encode them as tags.

**Capture discipline** (`discover({action:'contract'})` has the full spec): at the end of every task, store a `completion` run report saying what you did, how you tested it, and what is verified versus only changed. When you understand a defect's cause, store one `error` per fix. To make a claim aggregatable, add `metadata.capture = {status:'verified', evidence:'<command> -> <output>'}`. The status is `verified` (evidence required), `believed`, or `refuted`. If nobody said, omit the block entirely.

### Handoff: write one before you stop (this is what makes a cold boot lossless)

`context({action:'store', type:'handoff', mode:'<MODE>', spine:'<id8>', tags:[…], content})`

- The server **always** ensures `ref:resume` on a handoff (it appends the tag if you forgot). Still pass it yourself and check the returned tags. In parallel sessions, **also pass `ws:<name>`**. The server finds which handoff a new one supersedes *per `ws:` lane*, so a research session's handoff won't retire the main session's.
- `mode` and `spine` are real params. `project briefing` renders them as the MODE and SPINE lines. **Standing on a branch is NOT a substitute for the tags.** Position answers "what does this belong to". `ref:resume` answers "which handoff is live".

```
★ HANDOFF — <date> (<one-line state>). Supersedes <prev id8>.

=== MODE ===
MODE: <facilitate | define-to-lock | build | debug | research>
<one line: what we ARE doing, and explicitly what NOT to do>

=== PATH ===
<tree:x> → trunk(@ "<position>") ⟶ branch:<y> [active|suspended|closed|parked]
(the return point, so a side-track never silently becomes the trunk)

=== WHERE WE ARE ===
<live state, with evidence: what shipped, what is in flight>

=== RESUME POINT ===
<the single next thing>

=== NEXT STEP ===
<the first concrete command or move>

=== ANCHORS ===
<task / decision / context links a future session needs, as url links>
```

**The five sections (plus PATH) are the whole handoff.** Test each line: *will it still be true next week?* If yes, it isn't resume state. Store it as its own context (a lesson or an `error`), or put it in `GEMINI.md`, and cite the id under ANCHORS. Don't add a TRAPS or LESSONS section. The handoff is rewritten every session, and each rewrite is a chance to drop a line.

### Reading it back

- `context search` with `query` (semantic) · with `tags` (exact, which is how `ref:` resolves) · with `id` (one record). `altitude: headline|summary|full` controls volume.
- `recall_thread({anchor:'<id8>' | 'ref:<slug>'})`: walks the graph both ways and returns the **story** in order, trust-annotated (`trusted / ok / unproven / stale / superseded / contradicted`) with an `abstain` list. `altitude:'current'` returns the current-state read model (active tasks, blockers, standing decisions, a recommended next action) instead of the history. **Don't act on a node it flags stale, superseded or contradicted without checking first.**
- `project briefing({spine?})`: a deterministic orientation, optionally scoped to one branch.
- `project tags({…})`: which tag values actually exist (tag filters need exact values).
