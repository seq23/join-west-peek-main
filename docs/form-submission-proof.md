# Changed-form submission proof

The existing Entity Validation job runs `npm run test:form-proof` and
`npm run validate:form-proof -- --run`. The documented `~/bin/land` checks every
PR check and refuses a failure. No remote branch settings or external land script
are changed here.

The read-only command `npm run validate:form-proof` passes without network calls
when no form path changed. Otherwise it refuses until the execution lane runs.
`FORM_PROOF_BASE` must resolve to the PR base; CI supplies the event base SHA and
fetches full history. The diff includes staged, unstaged, deleted and untracked
files locally. It reads both old and new HTML so deleting a form cannot bypass it.
Missing git history fails closed.

Coverage is deliberately conservative: form-containing HTML, shared/site scripts,
functions, workers, the form register and build script. These include the auth,
rate-limit and persistence dependencies as well as the visible form. A backend-only
change may therefore also need proof. Documentation and check-only changes do not.

For a form PR, add `.form-submission-proof.json` with `tests` entries. Each entry has
`paths` (exact changed paths covered) and `test` (a repo file matching
`scripts/form-proof/<name>.mjs`). The module exports a default async function receiving:

- `marker`: unique TEST marker for this execution; never use customer information.
- `reserve()`: reserve the configured submission allowance before sending.
- `post(path, fields)`: JSON POST containing the marker as one field's exact value.
- `adminList(path, rowsKey, markerKey, idKey)`: authenticated GET of the actual admin
  list; requires a row containing the exact marker and a nonempty string record ID.
  Use `null` for rowsKey when the response itself is the array.

The test must await POST and admin-list verification. Skips, a success response alone,
a claimed receipt file, an old marker, missing rows, and non-2xx responses cannot pass.
Choose the application's real admin-list route; the proof module and its coverage
remain reviewable code, just like other integration tests. Tests execute anew on each
CI run, so receipts cannot be reused across commits. Output never prints credentials,
submission fields or admin records. Unit-test HTTP responses are synthetic and prove
only the guard behavior, not delivery.

Execution needs a dedicated preview and test principal configured through
`FORM_PROOF_ORIGIN` (HTTPS origin), `FORM_PROOF_AUTH` (complete Authorization header),
and `FORM_PROOF_RESERVED_POSTS` (1–4 reserved POST attempts for this run). Provision
these separately; never point the runner at production or give it real customer data.
The allowance is shared across tests, consumed before a request, and never retried
by the runner. Reserve actual available rate-limit slots before configuring it; this
local allowance does not allocate provider quota or reset rate limits. A 429 blocks.
No credentials, provider capacity, preview deployment or live submission is established
by this guard-only change. JSON POST/JSON admin-list routes are currently supported;
other transports need a reviewed harness extension before they can supply proof.
