/**
 * Forms made in Network OS, served on joinwestpeek.com (Scooter, 28 Nov 2026: "Add "Forms" to the
 * left menu. I can create a form, edit its questions, open and close it, and see the answers.
 * Publishing a form creates its page on joinwestpeek.com, so I don't need to ask anyone to build it.
 * Closing a form keeps its answers. ... This is also where I make Update forms.").
 *
 * The form lives in Network OS (its `forms` tab). This file is the joinwestpeek.com half, with no
 * Cloudflare globals so scripts/test_lead_delivery.mjs runs it under Node:
 *   - normalizeForm(): the one reading of Network OS's form record. Anything it cannot read safely
 *     (an unknown question type, a bad id, no questions) is refused, never guessed.
 *   - renderForm(): the form's HTML, drawn into the community page (functions/f/[slug].js). EVERY
 *     form gets name, email, and the separate, UNTICKED, optional newsletter box in his words
 *     ("Marketing and newsletter consent is a separate unchecked box"); the box cannot be left out,
 *     pre-ticked or made required (validate:community-site renders forms and checks).
 *   - readAnswers(): checks a submission against the form as Network OS has it NOW (a forged
 *     question, a choice that is not on the list, a missing required answer are refused).
 *
 * Contract with Network OS (west-peek-network-os builds the other half; functions/_lib/network-os.mjs):
 *   GET  /api/intake/forms/<slug>        { ok, form: FORM }   404 when no such published form
 *   GET  /api/intake/forms/current-update { ok, form: FORM }   404 when no Update form is open
 *   FORM = { slug, title, intro, status: "open" | "closed", kind: "standard" | "update",
 *            updated_at, questions: [{ id, label, help, type, required, options }] }
 *   type is one of QUESTION_TYPES. A draft (never published) form is not returned at all.
 */

export const FORM_LEAD_TYPE = 'site_form';
export const QUESTION_TYPES = ['short', 'long', 'email', 'choice', 'checkboxes'];
/** The newsletter box (Scooter, 28 Nov 2026, word for word): separate, unchecked, optional. */
export const NEWSLETTER_LABEL = 'Send me West Peek news and event invites (optional).';
/** A preview-only sample form, so a preview with no Network OS still shows the page. Never production. */
export const SAMPLE_SLUG = 'preview-sample';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const QID_RE = /^[a-z0-9_]{1,40}$/;
const LIMITS = { title: 140, intro: 1200, label: 300, help: 500, option: 140, options: 30, questions: 40, short: 500, long: 5000 };
const RESERVED_IDS = ['name', 'email', 'newsletter', 'email_code', 'website', 'lead_type'];

const str = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function validSlug(slug) {
  return SLUG_RE.test(String(slug || ''));
}

/**
 * The form as this site may use it, or { error } naming what is wrong with the record. A form with a
 * question this site cannot draw is refused whole: a half-drawn form would collect half-answers.
 */
export function normalizeForm(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'no_form' };
  const slug = String(raw.slug || '').trim().toLowerCase();
  if (!validSlug(slug)) return { error: 'bad_slug' };
  const status = raw.status === 'open' ? 'open' : raw.status === 'closed' ? 'closed' : null;
  if (!status) return { error: 'bad_status' };
  const title = str(raw.title, LIMITS.title);
  if (!title) return { error: 'no_title' };
  const list = Array.isArray(raw.questions) ? raw.questions : [];
  if (!list.length || list.length > LIMITS.questions) return { error: 'bad_questions' };
  const seen = new Set();
  const questions = [];
  for (const q of list) {
    const id = String(q?.id || '').trim();
    const type = String(q?.type || '').trim();
    const label = str(q?.label, LIMITS.label);
    if (!QID_RE.test(id) || RESERVED_IDS.includes(id) || seen.has(id)) return { error: 'bad_question_id', id };
    if (!QUESTION_TYPES.includes(type)) return { error: 'bad_question_type', id };
    if (!label) return { error: 'no_question_label', id };
    seen.add(id);
    const options = (Array.isArray(q.options) ? q.options : []).map((o) => str(o, LIMITS.option)).filter(Boolean).slice(0, LIMITS.options);
    if ((type === 'choice' || type === 'checkboxes') && options.length < 1) return { error: 'no_options', id };
    if (new Set(options).size !== options.length) return { error: 'duplicate_option', id };
    questions.push({ id, type, label, help: str(q.help, LIMITS.help), required: q.required === true, options: type === 'choice' || type === 'checkboxes' ? options : [] });
  }
  return {
    form: {
      slug, title, status, questions,
      intro: str(raw.intro, LIMITS.intro),
      kind: raw.kind === 'update' ? 'update' : 'standard',
      updated_at: str(raw.updated_at, 40)
    }
  };
}

/** The preview-only sample (labelled as one on the page). Used only when the host is a preview. */
export function sampleForm() {
  return normalizeForm({
    slug: SAMPLE_SLUG, status: 'open', kind: 'standard', updated_at: '2026-11-28T00:00:00Z',
    title: 'Sample form (preview only)',
    intro: 'This sample shows how a form made in Network OS looks on joinwestpeek.com. It exists only on preview links and never collects anything.',
    questions: [
      { id: 'company', type: 'short', label: 'Company', required: false },
      { id: 'stage', type: 'choice', label: 'Where is the business today?', required: true, options: ['Idea', 'Early revenue', 'Growing'] },
      { id: 'help', type: 'checkboxes', label: 'What would help most?', required: false, options: ['Introductions', 'Feedback', 'Events'] },
      { id: 'note', type: 'long', label: 'Anything else we should know?', required: false }
    ]
  }).form;
}

const fieldName = (q) => `q_${q.id}`;

function questionHtml(q) {
  const id = `f-${q.id}`;
  const req = q.required ? ' required' : '';
  const reqMark = q.required ? '' : ' <span class="wpc-form__opt">(optional)</span>';
  const help = q.help ? `<p class="small" id="${id}-help">${escapeHtml(q.help)}</p>` : '';
  const describedBy = q.help ? ` aria-describedby="${id}-help"` : '';
  if (q.type === 'choice' || q.type === 'checkboxes') {
    const input = q.type === 'choice' ? 'radio' : 'checkbox';
    const opts = q.options.map((o, i) => `<label class="wpc-check" for="${id}-${i}"><input type="${input}" id="${id}-${i}" name="${fieldName(q)}" value="${escapeHtml(o)}"${q.type === 'choice' ? req : ''}> ${escapeHtml(o)}</label>`).join('\n      ');
    return `<fieldset class="wpc-form__q"${describedBy}${q.type === 'checkboxes' && q.required ? ' data-required-group' : ''}>
      <legend>${escapeHtml(q.label)}${reqMark}</legend>
      ${help}
      ${opts}
    </fieldset>`;
  }
  const control = q.type === 'long'
    ? `<textarea id="${id}" name="${fieldName(q)}" rows="5" maxlength="${LIMITS.long}"${req}${describedBy}></textarea>`
    : `<input id="${id}" name="${fieldName(q)}" type="${q.type === 'email' ? 'email' : 'text'}" maxlength="${LIMITS.short}"${req}${describedBy}>`;
  return `<div class="wpc-form__q"><label for="${id}">${escapeHtml(q.label)}${reqMark}</label>
      ${help}
      ${control}</div>`;
}

/**
 * The page body for one form. `sample` marks the preview-only sample. A closed form says so in plain
 * words and draws no fields (his rule: closing keeps the answers; nothing new is taken in).
 */
export function renderForm(form, { sample = false } = {}) {
  const head = `<p class="wpc-kicker">${form.kind === 'update' ? 'The Update' : 'West Peek form'}</p>
  <h1>${escapeHtml(form.title)}</h1>
  ${form.intro ? form.intro.split(/\n{2,}/).map((p) => `<p class="lede">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('\n  ') : ''}`;
  if (form.status !== 'open') {
    return `<section class="wpc-form-page" data-form-state="closed">
  ${head}
  <div class="wpc-form__closed" role="status"><h2>This form is closed</h2><p>It is no longer taking answers. Thank you to everyone who filled it in. For anything else, email <a href="mailto:os@joinwestpeek.com">os@joinwestpeek.com</a>.</p><p><a class="wpc-btn" href="/">Back to West Peek</a></p></div>
</section>`;
  }
  return `<section class="wpc-form-page" data-form-state="open">
  ${sample ? '<p class="wpc-form__sample" role="note">Preview only: a sample form. Nothing typed here is sent.</p>' : ''}
  ${head}
  <form data-westpeek-form data-bot-check="turnstile" action="/api/lead" method="POST"
        data-fallback-email="os@joinwestpeek.com"
        data-success-panel="true"
        data-success-title="Thank you. We have your answers."
        data-success="A person at West Peek reads every answer."
        data-success-link="/" data-success-link-label="Back to West Peek">
    <input type="hidden" name="site" value="community">
    <input type="hidden" name="lead_type" value="${FORM_LEAD_TYPE}">
    <input type="hidden" name="form_slug" value="${escapeHtml(form.slug)}">
    <input type="hidden" name="form_updated_at" value="${escapeHtml(form.updated_at)}">
    <!-- Bot trap. Genuinely hidden: no label, display:none, not focusable. -->
    <input type="text" name="website" autocomplete="off" tabindex="-1" aria-hidden="true" style="display:none">
    <div class="wpc-form__q"><label for="f-name">Your name</label>
      <input id="f-name" name="name" autocomplete="name" maxlength="120" required></div>
    <div class="wpc-form__q"><label for="f-email">Your email</label>
      <input id="f-email" name="email" type="email" autocomplete="email" maxlength="200" required></div>
    ${form.questions.map(questionHtml).join('\n    ')}
    <label class="wpc-check wpc-form__news" for="f-newsletter"><input type="checkbox" id="f-newsletter" name="newsletter" value="yes" data-newsletter-box> ${escapeHtml(NEWSLETTER_LABEL)}</label>
    <div class="wpc-code" data-email-code hidden>
      <button type="button" class="wpc-btn wpc-btn--ghost" data-email-code-send>Email me a code</button>
      <label for="f-code">6-digit code from that email</label>
      <input id="f-code" name="email_code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6">
      <p class="small" data-email-code-status role="status" aria-live="polite">To add you to our news list we confirm the address is yours with a code. No password.</p>
    </div>
    <p class="small">A person at West Peek reviews every answer. Only West Peek sees your name and email. See <a href="/privacy">how we keep answers</a>.</p>
    <button type="submit" class="wpc-btn"${sample ? ' disabled aria-disabled="true"' : ''}>Send</button>
    <div class="small" data-form-status role="status" aria-live="polite"></div>
  </form>
</section>`;
}

/**
 * Checks one submission's answers against the form. Returns { answers: [{ id, label, value }] } with
 * every question in the form's order (value '' when left blank), or { error, id } for the first
 * problem: form_closed, missing_answer, invalid_answer, answer_too_long. Fields that are not one of
 * the form's questions are ignored, never stored. A checkboxes value may arrive as an array.
 */
export function readAnswers(form, fields) {
  if (form.status !== 'open') return { error: 'form_closed' };
  const answers = [];
  for (const q of form.questions) {
    const raw = fields[fieldName(q)];
    const values = (Array.isArray(raw) ? raw : raw == null ? [] : [raw]).map((v) => str(v, LIMITS.long + 1)).filter(Boolean);
    if (q.type !== 'checkboxes' && values.length > 1) return { error: 'invalid_answer', id: q.id };
    if (q.required && !values.length) return { error: 'missing_answer', id: q.id };
    const max = q.type === 'long' ? LIMITS.long : LIMITS.short;
    if (values.some((v) => v.length > max)) return { error: 'answer_too_long', id: q.id };
    if ((q.type === 'choice' || q.type === 'checkboxes') && values.some((v) => !q.options.includes(v))) return { error: 'invalid_answer', id: q.id };
    if (q.type === 'email' && values.length && !EMAIL_RE.test(values[0])) return { error: 'invalid_answer', id: q.id };
    if (q.type === 'checkboxes' && new Set(values).size !== values.length) return { error: 'invalid_answer', id: q.id };
    answers.push({ id: q.id, label: q.label, value: q.type === 'checkboxes' ? values : values[0] || '' });
  }
  return { answers };
}
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** The plain-text lines Scooter's email carries for one answer set. */
export function answersMail(form, answers, { name, email, newsletter, submittedAt }) {
  return {
    subject: `Form answers: ${form.title}`,
    text: [
      `New answers to "${form.title}" (joinwestpeek.com/f/${form.slug}). They are in the Network OS review queue.`,
      '',
      `Name: ${name || 'not given'}`,
      `Email: ${email}`,
      `News list: ${newsletter ? 'ticked "Send me West Peek news and event invites" (email confirmed with a code)' : 'not ticked'}`,
      '',
      ...answers.map((a) => `${a.label}\n  ${Array.isArray(a.value) ? (a.value.join(', ') || '(left blank)') : (a.value || '(left blank)')}`),
      '',
      `Submitted: ${submittedAt}`
    ].join('\n')
  };
}

/** The page when there is no form to draw: plain words and the one next step. */
export function stateBody(kind) {
  if (kind === 'not_found') {
    return `<section class="wpc-form-page" data-form-state="not_found">
  <h1>We can't find that form</h1>
  <p>The link may be mistyped, or the form is no longer published. For anything else, email <a href="mailto:os@joinwestpeek.com">os@joinwestpeek.com</a>.</p>
  <p><a class="wpc-btn" href="/">Back to West Peek</a></p>
</section>`;
  }
  return `<section class="wpc-form-page" data-form-state="unavailable">
  <h1>This form can't load right now</h1>
  <p>Nothing is wrong on your side. Please try again in a few minutes, or email <a href="mailto:os@joinwestpeek.com">os@joinwestpeek.com</a>.</p>
  <p><a class="wpc-btn" href="">Try again</a></p>
</section>`;
}

/** Puts a title and a body into the built shell (sites/community/form-page.html). */
export function fillPage(shell, { title, body }) {
  const t = /<!--FORM:title-->[\s\S]*?<!--\/FORM:title-->/;
  const b = /<!--FORM:body-->[\s\S]*?<!--\/FORM:body-->/;
  if (!t.test(shell) || !b.test(shell)) return null;
  return shell.replace(t, () => escapeHtml(title)).replace(b, () => body);
}

/**
 * The whole answer for one form page. `got` is network-os.mjs's result for the form. A preview host
 * with the sample slug gets the labelled sample; production never does.
 */
export function pageFor(shell, got, { slug, preview }) {
  let status = 200;
  let title = 'West Peek form';
  let body;
  if (preview && slug === SAMPLE_SLUG) {
    const form = sampleForm();
    title = form.title;
    body = renderForm(form, { sample: true });
  } else if (got.state === 'ok') {
    const norm = normalizeForm(got.data && got.data.form);
    if (norm.form) {
      title = norm.form.title;
      body = renderForm(norm.form);
    } else {
      console.error('form page: Network OS sent a form this site cannot draw', JSON.stringify({ slug, error: norm.error, id: norm.id }));
      status = 503;
      body = stateBody('unavailable');
    }
  } else if (got.state === 'not_found') {
    status = 404;
    title = 'Form not found';
    body = stateBody('not_found');
  } else {
    console.error(`form page${got.state === 'not_configured' ? ' NAMED_STOP=NETWORK_OS_INTAKE_NOT_CONFIGURED' : ''}`, JSON.stringify({ slug, state: got.state, status: got.status }));
    status = 503;
    title = 'Form unavailable';
    body = stateBody('unavailable');
  }
  const html = fillPage(shell, { title, body });
  return html ? { status, html } : null;
}
