import type { Page } from '@playwright/test';
import { test, expect, makeRun, RESUME, JOB_URL, SUBJECT, BODY, TIMESTAMP, FAILURE_MESSAGE } from './fixtures';

async function fillForm(page: Page) {
  await page.getByLabel('Job posting URL').fill(JOB_URL);
  await page.getByLabel('Resume (plain text)').fill(RESUME);
}

test('recruiter choice survives reload and pre-fills approval with the chosen contact', async ({ page, api }) => {
  const run = makeRun('choose-recruiter', 'completed', { mode: 'live' });
  run.status = 'waiting';
  run.recruiterContacts = [
    { id: 'first', name: 'First Recruiter', position: 'Technical Recruiter', email: 'first@example.com', confidence: 95, relevanceScore: 95, matchReason: 'Publicly posted about hiring for this role', signalType: 'linkedin_hiring_post', linkedinUrl: 'https://www.linkedin.com/in/first-recruiter', verificationStatus: 'public_web', domain: 'example.com', organization: 'Example', provider: 'Gemini Web Research', simulated: false },
    { id: 'chosen', name: 'Chosen Partner', position: 'Talent Partner', email: 'chosen@example.com', confidence: null, relevanceScore: null, matchReason: 'Tagged/thanked in a LinkedIn new-hire post', signalType: 'linkedin_announcement_tag', linkedinUrl: null, verificationStatus: 'pattern_inferred_mx_ok', domain: 'example.com', organization: 'Example', provider: 'Gemini Web Research', simulated: false },
  ];
  run.steps[3] = { ...run.steps[3]!, status: 'waiting', startedAt: null, output: {} };
  run.steps[4] = { ...run.steps[4]!, status: 'waiting', startedAt: null, output: {} };
  api.runs.set(run.id, run);
  await page.goto('/?run=choose-recruiter');
  await expect(page.getByTestId('panel-recruiter-selection')).toBeVisible();
  await expect(page.getByTestId('button-select-recruiter')).toBeDisabled();
  await expect(page.getByTestId('panel-draft-approval')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Confidence: not provided', { exact: false })).toBeVisible();
  await expect(page.getByText('New-hire post tag', { exact: false })).toBeVisible();
  await expect(page.getByText('Why likely in charge: Tagged/thanked in a LinkedIn new-hire post', { exact: false })).toBeVisible();
  await page.getByRole('radio', { name: /Chosen Partner/ }).check();
  await page.getByTestId('button-select-recruiter').click();
  await expect(page.getByTestId('panel-recruiter-selection')).toHaveCount(0);
  await expect(page.getByTestId('input-draft-to')).toHaveValue('chosen@example.com');
  await expect(page.getByTestId('input-draft-body')).toHaveValue(/Hi Chosen Partner,/);
  expect(api.selections).toEqual([{ contactId: 'chosen' }]);
  expect(api.approvals).toEqual([]);
  await page.reload();
  await expect(page.getByTestId('text-selected-recruiter')).toContainText('chosen@example.com');
  await expect(page.getByTestId('input-draft-to')).toHaveValue('chosen@example.com');
});

test('reviewed draft edits survive refreshes and validation errors, then save exactly once', async ({ page, api }) => {
  const run = makeRun('review-draft', 'completed', { mode: 'live' });
  run.status = 'waiting';
  run.steps[4] = { ...run.steps[4]!, status: 'waiting', startedAt: null,
    output: { to: 'original@example.com', subject: SUBJECT, body: BODY, approvalRequired: true } };
  api.runs.set(run.id, run);
  await page.goto('/?run=review-draft');
  await expect(page.getByLabel('Recipient', { exact: true })).toHaveValue('original@example.com');
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue(SUBJECT);
  const edits = { confirmed: true, to: 'reviewed@example.org', subject: 'Reviewed résumé — opportunity', body: 'Hi,\n\nOnly reviewed text.\n\nZoë  ' };
  await page.getByLabel('Recipient', { exact: true }).fill(edits.to);
  await page.getByLabel('Subject', { exact: true }).fill(edits.subject);
  await page.getByLabel('Body', { exact: true }).fill('   ');
  await expect(page.getByTestId('button-confirm-draft')).toBeDisabled();
  await page.getByLabel('Body', { exact: true }).fill(edits.body);
  expect(api.approvals).toEqual([]);
  api.approvalError = 'Please review this email.';
  await page.getByTestId('button-confirm-draft').click();
  await expect(page.getByRole('alert')).toContainText('Please review this email.');
  await expect.poll(() => api.detailReads.length).toBeGreaterThan(1);
  await expect(page.getByLabel('Body', { exact: true })).toHaveValue(edits.body);
  await expect(page.getByLabel('Recipient', { exact: true })).toHaveValue(edits.to);
  api.approvalError = null;
  await page.getByTestId('button-confirm-draft').click();
  await expect(page.getByTestId('link-gmail-draft')).toBeVisible();
  expect(api.approvals).toEqual([edits, edits]);
  await expect(page.getByTestId('panel-draft-approval')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('text-email-subject')).toHaveText(edits.subject);
  await expect(page.getByTestId('text-email-body')).toHaveText(edits.body);
  await expect(page.getByTestId('text-step-output')).toContainText(edits.to);
});

test('UTF-8 text upload preserves Unicode and strips the BOM in the submitted resume', async ({ page, api }) => {
  await page.goto('/');
  await page.getByLabel('Job posting URL').fill(JOB_URL);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Load .txt' }).click();
  await (await chooser).setFiles({ name: 'résumé.TXT', mimeType: 'text/plain', buffer: Buffer.from(`\uFEFF${RESUME}`) });
  await expect(page.getByLabel('Resume (plain text)')).toHaveValue(RESUME);
  await expect(page.getByTestId('text-resume-length')).toHaveText(RESUME.length.toLocaleString());
  await expect(page.getByTestId('form-new-run')).toContainText('résumé.TXT');
  await expect(page.getByTestId('text-file-error')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start demo run' }).click();
  await expect(page).toHaveURL(/\/\?run=created-1$/);
  expect(api.creates).toEqual([{ jobUrl: JOB_URL, resumeText: RESUME, mode: 'demo' }]);
});

test('unsupported and malformed uploads explain errors without replacing valid resume text', async ({ page, api }) => {
  await page.goto('/');
  await fillForm(page);
  const cases = [
    { name: 'resume.pdf', buffer: Buffer.from('%PDF-1.7'), error: 'formatted document. Export it as plain text (.txt)' },
    { name: 'resume.docx', buffer: Buffer.from('PK'), error: 'formatted document. Export it as plain text (.txt)' },
    { name: 'resume.csv', buffer: Buffer.from(RESUME), error: 'Only plain-text .txt files are accepted.' },
    { name: 'large.txt', buffer: Buffer.alloc(102401, 65), error: 'the limit is 100KB' },
    { name: 'binary.txt', buffer: Buffer.from([65, 0, 66]), error: 'contains binary data' },
    { name: 'encoding.txt', buffer: Buffer.from([0xc3, 0x28]), error: 'not valid UTF-8' },
    { name: 'short.txt', buffer: Buffer.from('Too short'), error: 'fewer than 40 characters' },
    { name: 'characters.txt', buffer: Buffer.from('a'.repeat(50001)), error: 'the limit is 50,000' },
  ];
  for (const upload of cases) {
    await page.getByTestId('input-file').setInputFiles({ ...upload, mimeType: 'text/plain' });
    await expect(page.getByTestId('text-file-error')).toContainText(upload.error);
    await expect(page.getByLabel('Resume (plain text)')).toHaveValue(RESUME);
  }
  // Re-selecting the same filename must work after an error.
  await page.getByTestId('input-file').setInputFiles({ name: 'short.txt', mimeType: 'text/plain', buffer: Buffer.from(RESUME) });
  await expect(page.getByTestId('text-file-error')).toHaveCount(0);
  await page.getByLabel('clear file name').click();
  await expect(page.getByLabel('Resume (plain text)')).toHaveValue(RESUME);
  expect(api.creates).toEqual([]);
});

test('mode changes are explicit and live requests never inherit demo failure controls', async ({ page, api }) => {
  api.providers = { recruiterSearch: true, llm: true, gmail: true, canLive: true, signedIn: true };
  await page.goto('/');
  await fillForm(page);
  await expect(page.getByRole('button', { name: 'Start demo run' })).toBeVisible();
  await expect(page.getByText('Every provider is simulated.', { exact: false })).toBeVisible();
  await page.getByTestId('button-fail-3').click();
  await page.getByTestId('button-mode-live').click();
  await expect(page.getByTestId('button-fail-3')).toHaveCount(0);
  await expect(page.getByText('Choose a returned recruiter before Google Gemini generates outreach.', { exact: false })).toBeVisible();
  await page.getByTestId('button-mode-demo').click();
  await expect(page.getByTestId('button-fail-3')).toBeVisible();
  await page.getByTestId('button-mode-live').click();
  await page.getByRole('button', { name: 'Start live run' }).click();
  await expect(page.getByTestId('status-run')).toHaveText('completed');
  await expect(page.getByText('Live · Recruiter Finder + Gemini + Gmail', { exact: true })).toBeVisible();
  expect(api.creates).toEqual([{ jobUrl: JOB_URL, resumeText: RESUME, mode: 'live' }]);
});

test('SSE completion refreshes the detail and history; email and draft output are inspectable', async ({ page, api }) => {
  api.createStatus = 'running';
  await page.goto('/');
  await fillForm(page);
  await page.getByRole('button', { name: 'Start demo run' }).click();
  await expect(page.getByTestId('status-run')).toHaveText('completed');
  await expect(page.getByTestId('status-stream')).toHaveText('Stream closed');
  await expect(page.getByTestId('row-run-created-1')).toContainText('demo · completed');
  expect(api.streamUrls).toHaveLength(1);
  expect(new URL(api.streamUrls[0]!).searchParams.get('after')).toBe('1');
  expect(api.detailReads).toContain('created-1');
  await page.getByTestId('button-step-4').click();
  await expect(page.getByTestId('panel-step')).toContainText('Step 4 · Generate outreach with Gemini');
  await expect(page.getByTestId('text-email-subject')).toHaveText(SUBJECT);
  await expect(page.getByTestId('text-email-body')).toHaveText(BODY);
  await expect(page.getByTestId('card-email')).toContainText('Email preview — not sent');
  await page.getByTestId('button-step-5').click();
  await expect(page.getByTestId('text-step-output')).toContainText('"draftCreated": false');
  await expect(page.getByTestId('text-step-output')).toContainText('"simulated": true');
  await page.getByTestId('button-step-1').click();
  await expect(page.getByTestId('card-email')).toHaveCount(0);
});

test('intentional failure skips later steps and retry navigation preserves both attempts', async ({ page, api }) => {
  await page.goto('/');
  await fillForm(page);
  await page.getByTestId('button-fail-3').click();
  await page.getByRole('button', { name: 'Start demo run' }).click();
  await expect(page.getByTestId('status-run')).toHaveText('failed');
  await expect(page.getByTestId('text-step-error')).toHaveText(FAILURE_MESSAGE);
  expect(api.creates[0]?.demoFailureStep).toBe(3);
  for (const step of [4, 5]) {
    await expect(page.getByTestId(`button-step-${step}`)).toContainText('skipped');
  }
  await page.getByTestId('button-step-4').click();
  await expect(page.getByTestId('panel-step')).toContainText('Nothing ran here.');
  await expect(page.getByTestId('card-email')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry as new attempt' }).click();
  await expect(page).toHaveURL(/\/\?run=retry-1$/);
  await expect(page.getByTestId('status-run')).toHaveText('completed');
  await expect(page.getByTestId('button-retry')).toHaveCount(0);
  await expect(page.getByTestId('link-retry-of')).toHaveText('created-');
  expect(api.retries).toEqual(['created-1']);
  await page.getByTestId('link-retry-of').click();
  await expect(page).toHaveURL(/\/\?run=created-1$/);
  await expect(page.getByTestId('status-run')).toHaveText('failed');
  await page.getByTestId('row-run-retry-1').click();
  await expect(page.getByTestId('status-run')).toHaveText('completed');
  await page.reload();
  await expect(page).toHaveURL(/\/\?run=retry-1$/);
  await expect(page.getByTestId('status-run')).toHaveText('completed');
  await expect(page.getByTestId('link-retry-of')).toBeVisible();
  await expect(page.getByTestId('row-run-created-1')).toContainText('failed');
  await expect(page.getByTestId('row-run-retry-1')).toContainText('completed · retry');
});

test('failed retry stays on the original attempt and displays a useful error', async ({ page, api }) => {
  api.runs.set('failed-run', makeRun('failed-run', 'failed'));
  api.retryError = 'Retry unavailable. Please try again.';
  await page.goto('/?run=failed-run');
  await page.getByTestId('button-retry').click();
  await expect(page.getByTestId('text-retry-error')).toHaveText(api.retryError);
  await expect(page).toHaveURL(/run=failed-run$/);
  await expect(page.getByTestId('button-retry')).toBeEnabled();
});

test('refresh restores an active run and stream disconnections recover through polling', async ({ page, api }) => {
  api.runs.set('active-run', makeRun('active-run', 'running'));
  api.streamMode = 'disconnect';
  await page.goto('/?run=active-run');
  await expect(page.getByTestId('status-run')).toHaveText('running');
  await expect.poll(() => api.streamUrls.length).toBeGreaterThanOrEqual(1);
  await page.reload();
  await expect(page).toHaveURL(/run=active-run$/);
  await expect(page.getByTestId('status-run')).toHaveText('running');
  await expect(page.getByTestId('status-stream')).toHaveText('Polling fallback');
  expect(api.streamUrls.length).toBeGreaterThanOrEqual(4);
  for (const url of api.streamUrls) expect(new URL(url).searchParams.get('after')).toBe('1');
  const reads = api.detailReads.length;
  api.runs.set('active-run', makeRun('active-run'));
  await expect(page.getByTestId('status-run')).toHaveText('completed');
  await expect(page.getByTestId('status-stream')).toHaveText('Stream closed');
  expect(api.detailReads.length).toBeGreaterThan(reads);
  await expect(page.getByTestId('row-run-active-run')).toContainText('completed');
});

for (const width of [320, 390]) {
  test(`event details expand, wrap, and collapse at ${width}px without page overflow`, async ({ page, api }) => {
    await page.setViewportSize({ width, height: 844 });
    const run = makeRun('phone-run', 'failed');
    // A replay/snapshot can arrive out of order; the UI must sort by event ID.
    run.events.reverse();
    api.runs.set('phone-run', run);
    await page.goto('/?run=phone-run');
    const events = page.getByTestId('list-events');
    await expect(events.locator('button')).toHaveCount(4);
    expect(await events.locator('button').evaluateAll(buttons => buttons.map(b => b.getAttribute('data-testid'))))
      .toEqual(['row-event-1', 'row-event-2', 'row-event-3', 'row-event-4']);
    await page.getByTestId('row-event-2').click();
    const details = events.locator('li').filter({ has: page.getByTestId('row-event-2') }).locator('dl');
    await expect(details).toBeVisible();
    await expect(details.locator('dd')).toHaveText([TIMESTAMP, '3', '125ms', 'DEMO_FAILURE', FAILURE_MESSAGE]);
    const bounds = await details.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByTestId('row-event-1').click();
    await expect(details).toHaveCount(0);
    await expect(events.locator('dl')).toContainText('0 (run lifecycle)');
    await page.getByTestId('row-event-1').click();
    await expect(events.locator('dl')).toHaveCount(0);
  });
}
