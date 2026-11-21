# Why reloads no longer wait for optional data

The reload path now finishes its initial HTML response before it asks for optional catalog or allowance data. The browser can display the page while those requests wait.

Welcome renders its static hero, navigation, and practice links on the server. After hydration, the existing anonymous client loads counts, contest names, and the trainer preview. The preview reserves its final height while loading. No session or user credentials enter the public catalog loader.

Signed-in pages still validate identity and check the profile before rendering. Those checks decide redirects. The layouts reuse the identity already validated by the hook. The browser then reads allowance through `/api/ai/allowance`, which requires authentication and returns private, non-cacheable data. Pending allowance has its own display state instead of appearing disabled or exhausted.

Last-active reporting also starts after mount. It uses the user's existing RLS-scoped client. A conditional update prevents another tab from replacing a fresher timestamp. The update is best effort and can be canceled if the browser closes. It no longer controls whether a document appears.

## Why the final design uses browser enrichment

Two candidate designs separated optional data from access decisions. Server streaming kept the reads on the server. Browser enrichment completed the initial document before starting them.

The streaming prototype failed the default compressed-preview browser test. Headers arrived, but the initial body waited for the held data. An identity-encoded diagnostic received the first body chunk before the data completed. This establishes a local compression-path limitation, not a claim about every production proxy.

Browser enrichment passed with normal browser compression settings. It adds an allowance endpoint and displays optional content later. It avoids depending on partial-response flushing. Welcome without JavaScript retains its static hero and actions, but its optional catalog preview requires JavaScript.

## What the browser check proves

The local browser fixture used no production credentials. It held each optional dependency separately and checked for visible content before release and final content after release.

Before the changes, the observed results were:

```json
{"path":"/welcome","visibleBeforeRelease":false,"dataAfterRelease":true}
{"path":"/usage","visibleBeforeRelease":false,"dataAfterRelease":true}
```

A separate stale-activity reproduction also returned `visibleBeforeRelease: false` before moving that write.

After the changes, all three cases returned:

```json
{"path":"/welcome","held":"catalog","visibleBeforeRelease":true,"dataAfterRelease":true}
{"path":"/usage","held":"allowance","visibleBeforeRelease":true,"dataAfterRelease":true}
{"path":"/usage","held":"activity","visibleBeforeRelease":true,"dataAfterRelease":true}
```

No browser exceptions were observed. The browser checks also passed for the guest redirect, incomplete-profile redirect, allowance authentication, no-store headers, neutral offline entry, and static Welcome content with JavaScript disabled.

These tests prove that the three held optional requests no longer block visible page content. They do not prove that every intermittent blank reload has the same cause. Required identity and profile checks, server startup, response delivery, and blocking CSS can still delay the first paint. Real signed-in production timing remains unmeasured because the existing benchmark account did not authenticate.

Fix Root Causes moved optional work off the document path. Attack the Premise rejected streaming after the normal browser gate failed. Prove It Works required visible content while the dependency remained held, rather than accepting a passing build as proof.

The normal-configuration production build passed after restoring fixture overrides. A separate guest browser smoke check rendered the static hero and a real catalog preview without browser exceptions. Type checking reported zero errors and one existing whiteboard warning. All 1,531 unit tests passed. Comment review removed four narrating lines in two blocks and retained the early-rejection explanation. No code changes or constraint encodings came from that review.
