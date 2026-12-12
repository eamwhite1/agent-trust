// @ts-check
// The Seller form can submit to a token-protected escrow: the token comes from the link (?worker=ID&t=TOKEN) or is typed in.
const { test, expect } = require('@playwright/test');

const ID = 'AT-TEST-0001';
const API = 'https://mcp.cryptovault.co.uk';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

/** Mock the referee: the job lookup and POST /evaluate. Returns the list of /evaluate request bodies. */
async function mockReferee(page, evaluateReply) {
  const bodies = [];
  // The icon library comes from a CDN; the page script needs only its createIcons() call, so a stub keeps this test offline.
  await page.route(/lucide/, (route) => route.fulfill({ contentType: 'application/javascript', body: 'window.lucide={createIcons(){}}' }));
  // Calls the page makes on load that are not under test.
  await page.route(`${API}/xrp/price`, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"usd":1}' }));
  await page.route(`${API}/health`, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"status":"online"}' }));
  await page.route(`${API}/escrow/${ID}*`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({
      escrow_id: ID, status: 'LOCKED', task_description: 'Write the thing and say DONE.', buyer_name: 'Buyer',
      amount: '5 XRP', display_amount: '5 XRP', deadline: 'soon', attempts_remaining: 3, submission_count: 0,
    }) }));
  await page.route(`${API}/evaluate`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    bodies.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill({ ...evaluateReply(bodies[bodies.length - 1]), headers: CORS });
  });
  return bodies;
}

const approved = () => ({ status: 200, contentType: 'application/json', body: JSON.stringify({
  escrow_id: ID, status: 'approved', verdict: 'PASS', verdict_detail: { verdict: 'PASS', score: 92, summary: 'Done.' }, score: 92,
  auto_finish_queued: true, criteria_results: [], checks_run: [] }) });

const needsToken = (body) => body.evaluate_token
  ? approved()
  : { status: 403, contentType: 'application/json', body: JSON.stringify({ detail: 'A submit credential is required for this escrow: the buyer\'s evaluate_token or the worker\'s submit token.' }) };

test('the submit link fills the token, hides it from the address bar and the submit sends it as evaluate_token', async ({ page }) => {
  const bodies = await mockReferee(page, needsToken);
  await page.goto(`/?worker=${ID}&t=SECRET-WORKER-TOKEN`);
  await expect(page.locator('#worker-project-id')).toHaveValue(ID);
  await expect(page.locator('#worker-submit-token')).toHaveValue('SECRET-WORKER-TOKEN');
  expect(page.url()).not.toContain('SECRET-WORKER-TOKEN');                  // dropped from the address bar
  expect(page.url()).toContain(`worker=${ID}`);
  await page.fill('#work-proof', 'All DONE, delivered.');
  await page.click('#submit-btn');
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].escrow_id).toBe(ID);
  expect(bodies[0].evaluate_token).toBe('SECRET-WORKER-TOKEN');
  expect(bodies[0].work).toBe('All DONE, delivered.');
  await expect(page.locator('#submit-status')).not.toContainText('Enter your submit token');
});

test('a token typed into the form is sent, and without one the 403 tells the seller where to put it', async ({ page }) => {
  const bodies = await mockReferee(page, needsToken);
  await page.goto(`/?worker=${ID}`);
  await expect(page.locator('#worker-submit-token')).toHaveValue('');
  await page.fill('#work-proof', 'All DONE, delivered.');
  await page.click('#submit-btn');
  await expect(page.locator('#submit-status')).toContainText('Enter your submit token above');
  expect(bodies[0].evaluate_token).toBeUndefined();                          // nothing sent when the field is empty
  await page.fill('#worker-submit-token', 'TYPED-TOKEN');
  await page.click('#submit-btn');
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].evaluate_token).toBe('TYPED-TOKEN');
});

test('the token field is optional text with a hint, and the page has no em dashes in it', async ({ page }) => {
  await page.goto(`/?worker=${ID}`);
  const field = page.locator('#worker-submit-token');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await expect(page.locator('label[for="worker-submit-token"]')).toContainText('optional');
  const group = await page.locator('#worker-token-group').innerText();
  expect(group.includes('—')).toBe(false);
});
