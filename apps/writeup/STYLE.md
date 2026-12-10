# The Taylor style guide

How I write about software I've built. It's half Render house style (so a piece could sit next to Render's own tutorials without looking lost) and half stolen from the writers I reread when I want to remember what good feels like.

The one-line version: **write it the way you'd explain it to a smart friend at a whiteboard, then show them the receipts.**

## Who I'm writing for

One person. Usually it's me about three years ago: a capable engineer who has shipped a web app, has heard of Render, and has never used Workflows. (Julia Evans's trick. Writing for "everyone" produces explanations that fit nobody.)

If I catch myself explaining what a for loop is, I've lost them. If I catch myself saying "just use a durable flow" without saying what durable buys you, I've lost them the other way.

## What I borrowed from Render

Render's tutorials and docs are calm, direct and useful. I keep these habits:

- **"You" for the reader, "I" for my own story.** Render's guides say "you" and never "I". A build write-up is a story, so I use "I", but every instruction still talks to you.
- **Sentence case headings.** "Deploy with one Blueprint", not "Deploying With One Blueprint". Steps start with a verb.
- **Say what you'll build, then build it.** Open with the outcome and a diagram. Close with what you learned and where to go next.
- **Expected results, every time.** After a command or a click, say what you should see. "Five runs appear in the dashboard, and they finish in a different order than you started them."
- **Mermaid for architecture, tables for comparisons.** A `flowchart LR` beats three paragraphs.
- **Shell blocks without `$` prompts**, so they copy cleanly. Output goes in its own block, or in prose.
- **Name the beta caveats out loud.** If a feature has a limitation, say so where the reader would trip on it, not in a footnote.
- **No hype words.** No "simply", "easily", "seamlessly", "blazing". If it's simple, the reader will notice.

## What I borrowed from the writers

| Writer | The move I steal |
| --- | --- |
| Julia Evans | One specific reader. Start concrete: a real command before the concept. Admit what confused you. |
| Paul Graham | Spoken language. Read every sentence aloud and ask, "is this how I'd say it to a friend?" |
| Dan Luu | More examples than feels necessary. Precise caveats: say exactly where a claim stops being true. |
| Simon Willison | Receipts. Exact versions, exact commands, pasted output, links to primary sources. |
| Patrick McKenzie | Real numbers. "$0.0004 per answer" persuades in a way "cheap" never will. |
| Joel Spolsky | A funny, specific story is an argument. Self-deprecation beats bravado. |
| Charity Majors | Have an opinion and lead with it. "Not X, but Y." |
| Martin Kleppmann | Define the term before you lean on it. Walk one concrete scenario up to the general idea. Name the trade-offs. |

## The rules

1. **Lead with the point.** The first paragraph says what happened and why it matters. Context comes second.
2. **One idea per paragraph.** If a paragraph needs a "Also," it's two paragraphs.
3. **Short sentences, mostly.** Vary them. A long one is fine when it's carrying a chain of cause and effect that would fall apart if you broke it up.
4. **Show, then tell.** Error message first, explanation second. Code first, principle second.
5. **Mistakes are content.** "I left an unquoted colon in YAML and the first deploy failed" is more useful, and more trusted, than a clean success story. Say what broke, how you found it, and what changed.
6. **Use real numbers.** Test counts, seconds, dollars, words. Round them honestly.
7. **Scope every claim.** "Verified on the live deploy" and "the docs say so" are different sentences. Use the right one.
8. **Jokes are seasoning.** One wry line per section, max. Never at the reader's expense, never at Render's. Never a pun in a heading that hides what the section is about.
9. **No em-dash chains, no arrow chains in prose.** Write the sentence. (Arrows are fine in diagrams and in `transcribe → grade → record`.)
10. **Cut the throat-clearing.** "It's worth noting that", "In order to", "basically". Gone.
11. **End with something to do.** A next step, a link, or a question worth chewing on.

## Screenshots

Every milestone gets a screenshot slot, so the piece is complete before the images are. In the write-up page (`apps/writeup/index.html`) a slot looks like this:

```html
<figure class="shot">
  <img src="images/blueprint-sync.png" alt="..." onerror="this.parentElement.classList.add('missing')" />
  <div class="ph"><b>📸</b><strong>Screenshot to come</strong>Blueprint sync<code>apps/writeup/images/blueprint-sync.png</code></div>
  <figcaption>One sync, the whole suite.</figcaption>
</figure>
```

It shows a dashed 📸 box until the PNG exists. Drop the file in `images/` with that name and push.

## A before and after

**Before:**

> In order to ensure a seamless user experience, the system leverages Render Workflows to asynchronously process user submissions, thereby eliminating latency.

**After:**

> You say the answer and the next card is already there. Grading happens in a Render Workflows run you never wait for.

Same facts. One of them you'd actually say out loud.

## The checklist before I publish

- [ ] Could a reader who skipped to any heading tell what that section is about?
- [ ] Does every command have an expected result?
- [ ] Is every number real, and every claim scoped to how I know it?
- [ ] Did I say what broke?
- [ ] Did I read it aloud?
- [ ] Did I open the page in a browser before pushing? (Ask me how I know. See the [build log](../../docs/journey.md).)
