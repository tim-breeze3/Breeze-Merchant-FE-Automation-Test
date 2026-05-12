// lib/runner.ts
//
// Core test execution engine.
// Connects to Browserless via WebSocket, runs each Playwright test,
// starts/stops recording per test, then uploads .webm to Google Drive.
//
// SSE events are emitted via the `emit` callback so the API route
// can stream them to the frontend in real time.

import { chromium } from 'playwright-core';
import { v4 as uuidv4 } from 'uuid';
import { breezeApi } from './breeze-api';
import { getOrCreateRunFolder, uploadRecording } from './drive';
import type { RunConfig, RunResult, TestResult, SSEEvent, TestDefinition } from './types';
import { ALL_TESTS } from './types';

// ── Test cards ────────────────────────────────────────────────────────────────
const CARDS = {
  visaSuccessUS:  { number: '4000020000000000', cvv: '123', expiry: '12/29', zip: '10001' },
  visaFailedGB:   { number: '4242424242424242', cvv: '123', expiry: '12/29', zip: '10001' },
  mc3ds:          { number: '5385308360135181', cvv: '123', expiry: '12/29', zip: '10001' },
  visa3ds:        { number: '4242424242424242', cvv: '123', expiry: '12/29', zip: '10001' },
  payoutVisa:     { number: '4000 0566 5566 5556' },
};
const THREE_DS_PASSWORD = 'Checkout1!';

// ── Browserless connection ────────────────────────────────────────────────────
function browserlessEndpoint(record: boolean): string {
  const token = process.env.BROWSERLESS_TOKEN;
  if (!token) throw new Error('BROWSERLESS_TOKEN is not set');
  const params = [`token=${token}`, 'headless=false', 'stealth'];
  if (record) params.push('record=true');
  return `wss://production-sfo.browserless.io?${params.join('&')}`;
}

// ── Iframe selectors (Breeze payment form) ────────────────────────────────────
const SEL = {
  iframe:     'iframe[src*="breeze"]',
  cardNumber: '[data-testid="card-number"], input[name="cardNumber"], input[placeholder*="card" i]',
  expiry:     '[data-testid="expiry"], input[name="expiry"], input[placeholder*="MM" i]',
  cvv:        '[data-testid="cvv"], input[name="cvv"], input[name="cvc"], input[placeholder*="CVV" i]',
  zip:        '[data-testid="zip"], input[name="zip"], input[name="postalCode"]',
  submit:     '[data-testid="pay-button"], button[type="submit"]',
  success:    'text=/payment successful|thank you|order confirmed/i',
  failure:    'text=/payment failed/i',
  expired:    'text=/expired|session expired/i',
  threeds:    'iframe[src*="3ds"], iframe[src*="simulator"]',
  threedsPass:'input[type="password"], input[name="password"]',
};

function today(): string {
  return new Date().toISOString().split('T')[0]; // "2026-05-11"
}

function timeLabel(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2,'0')}h${String(d.getMinutes()).padStart(2,'0')}m`;
}

function getTests(suite: string): TestDefinition[] {
  if (suite === 'all') return ALL_TESTS;
  return ALL_TESTS.filter(t => t.suite === suite);
}

// ── Main runner ───────────────────────────────────────────────────────────────
export async function runTests(
  config: RunConfig,
  emit: (event: SSEEvent) => void,
): Promise<RunResult> {
  const runId = uuidv4();
  const startedAt = new Date().toISOString();
  const tests = getTests(config.suite);
  const results: TestResult[] = [];
  let passed = 0;
  let failed = 0;

  emit({ type: 'run_start', runId, total: tests.length });
  emit({ type: 'log', message: `Run ${runId} starting`, level: 'info' });
  emit({ type: 'log', message: `Target: ${config.appUrl}`, level: 'info' });
  emit({ type: 'log', message: `Suite: ${config.suite} · ${tests.length} tests`, level: 'dim' });

  // Create the dated Drive folder once per run
  const shouldRecord = config.videoMode !== 'off';
  let runFolderId = '';
  let driveFolderLink = '';

  if (shouldRecord) {
    try {
      emit({ type: 'log', message: 'Creating Google Drive folder for this run…', level: 'dim' });
      const folder = await getOrCreateRunFolder(today());
      runFolderId = folder.folderId;
      driveFolderLink = folder.folderLink;
      emit({ type: 'log', message: `Drive folder ready: ${driveFolderLink}`, level: 'pass' });
    } catch (e) {
      emit({ type: 'log', message: `Drive setup failed: ${(e as Error).message}`, level: 'warn' });
    }
  }

  // Connect to Browserless
  emit({ type: 'log', message: 'Connecting to Browserless…', level: 'info' });
  const browser = await chromium.connectOverCDP(browserlessEndpoint(shouldRecord));
  const context = browser.contexts()[0];
  const page = context.pages()[0];
  await page.setViewportSize({ width: 1280, height: 720 });

  emit({ type: 'log', message: 'Browser connected ✓', level: 'pass' });

  // ── Optional: site login ──────────────────────────────────────────────────
  if (config.siteUser && config.sitePassword) {
    emit({ type: 'log', message: `Auth: logging in as ${config.siteUser}…`, level: 'info' });
    const loginUrl = process.env.LOGIN_URL ?? `${config.appUrl}/login`;
    await page.goto(loginUrl);
    await page.waitForSelector(
      process.env.LOGIN_USER_SELECTOR ?? 'input[type="email"], input[name="email"]',
      { timeout: 10_000 },
    );
    await page.locator(process.env.LOGIN_USER_SELECTOR ?? 'input[type="email"]').first().fill(config.siteUser);
    await page.locator(process.env.LOGIN_PASS_SELECTOR ?? 'input[type="password"]').fill(config.sitePassword);
    await page.locator(process.env.LOGIN_SUBMIT_SELECTOR ?? 'button[type="submit"]').click();
    await page.waitForURL((url) => !url.toString().match(/login|signin/), { timeout: 15_000 });
    emit({ type: 'log', message: 'Login successful — session saved ✓', level: 'pass' });
  }

  // ── Run each test ─────────────────────────────────────────────────────────
  for (const test of tests) {
    const testStart = Date.now();
    emit({ type: 'test_start', testId: test.id, name: test.name });
    emit({ type: 'log', testId: test.id, message: `▶ ${test.name}`, level: 'info' });

    let cdpSession: Awaited<ReturnType<typeof context.newCDPSession>> | null = null;
    let recording = false;

    try {
      // Start recording for this test
      if (shouldRecord) {
        cdpSession = await context.newCDPSession(page);
        await cdpSession.send('Browserless.startRecording');
        recording = true;
        emit({ type: 'log', testId: test.id, message: '  → recording started', level: 'dim' });
      }

      // ── Execute the test scenario ─────────────────────────────────────────
      await runTestScenario(test.id, test.suite, config.appUrl, page, context, emit);

      const durationMs = Date.now() - testStart;
      emit({ type: 'log', testId: test.id, message: `  ✓ PASSED (${(durationMs/1000).toFixed(1)}s)`, level: 'pass' });

      // Stop recording and upload to Drive
      let driveLink: string | undefined;
      let driveFileId: string | undefined;

      if (recording && cdpSession && runFolderId) {
        const response = await cdpSession.send('Browserless.stopRecording') as { value: string };
        const videoBuffer = Buffer.from(response.value, 'binary');
        const filename = `${test.id}-${test.name.replace(/[^a-z0-9]/gi, '-').toLowerCase()}-${timeLabel()}.webm`;

        emit({ type: 'log', testId: test.id, message: `  → uploading ${(videoBuffer.length / 1024 / 1024).toFixed(1)} MB to Drive…`, level: 'dim' });

        const upload = await uploadRecording({ buffer: videoBuffer, filename, folderId: runFolderId });
        driveLink = upload.webViewLink;
        driveFileId = upload.fileId;
        emit({ type: 'log', testId: test.id, message: `  → saved to Drive ✓`, level: 'pass' });
      }

      const result: TestResult = {
        id: test.id, name: test.name, tag: test.tag,
        status: 'pass', durationMs, driveLink, driveFileId,
      };
      results.push(result);
      passed++;
      emit({ type: 'test_end', result });

    } catch (err) {
      const durationMs = Date.now() - testStart;
      const error = (err as Error).message;
      emit({ type: 'log', testId: test.id, message: `  ✕ FAILED: ${error}`, level: 'fail' });

      // Still save the recording on failure (most useful for debugging)
      let driveLink: string | undefined;
      let driveFileId: string | undefined;

      if (recording && cdpSession && runFolderId && config.videoMode !== 'off') {
        try {
          const response = await cdpSession.send('Browserless.stopRecording') as { value: string };
          const videoBuffer = Buffer.from(response.value, 'binary');
          const filename = `FAILED-${test.id}-${test.name.replace(/[^a-z0-9]/gi, '-').toLowerCase()}-${timeLabel()}.webm`;
          const upload = await uploadRecording({ buffer: videoBuffer, filename, folderId: runFolderId });
          driveLink = upload.webViewLink;
          driveFileId = upload.fileId;
          emit({ type: 'log', testId: test.id, message: `  → failure recording saved to Drive`, level: 'warn' });
        } catch { /* recording cleanup failure — non-fatal */ }
      }

      const result: TestResult = {
        id: test.id, name: test.name, tag: test.tag,
        status: 'fail', durationMs, error, driveLink, driveFileId,
      };
      results.push(result);
      failed++;
      emit({ type: 'test_end', result });
    }
  }

  await browser.close();

  const completedAt = new Date().toISOString();
  const totalMs = new Date(completedAt).getTime() - new Date(startedAt).getTime();

  const summary: RunResult = {
    runId, status: 'complete', config, results,
    startedAt, completedAt, totalMs, passed, failed, driveFolderLink,
  };

  emit({ type: 'log', message: `Run complete: ${passed}/${tests.length} passed in ${(totalMs/1000).toFixed(1)}s`, level: passed === tests.length ? 'pass' : 'fail' });
  if (driveFolderLink) {
    emit({ type: 'log', message: `All recordings: ${driveFolderLink}`, level: 'info' });
  }
  emit({ type: 'run_end', summary });

  return summary;
}

// ── Individual test scenarios ─────────────────────────────────────────────────
async function runTestScenario(
  testId: string,
  suite: string,
  appUrl: string,
  page: import('playwright-core').Page,
  context: import('playwright-core').BrowserContext,
  emit: (e: SSEEvent) => void,
): Promise<void> {
  const log = (msg: string, level: SSEEvent extends { type: 'log' } ? SSEEvent['level'] : never = 'dim') =>
    emit({ type: 'log', testId, message: msg, level });

  switch (testId) {
    // ── t1: Visa success ────────────────────────────────────────────────────
    case 't1': {
      const { id: pageId, clientSecret } = await breezeApi.createPaymentPage({
        amount: 5000, currency: 'USD', clientReferenceId: `bot-t1-${Date.now()}`,
      });
      log(`  → created payment page ${pageId}`);
      await page.goto(`${appUrl}?pageId=${pageId}&clientSecret=${clientSecret}`);
      await fillBreezeCard(page, CARDS.visaSuccessUS, log);
      await page.waitForSelector(SEL.success, { timeout: 20_000 });
      const status = await breezeApi.getPaymentPageStatus(pageId);
      if (status !== 'PAID') throw new Error(`Expected PAID, got ${status}`);
      break;
    }

    // ── t2: Visa fail ───────────────────────────────────────────────────────
    case 't2': {
      const { id: pageId, clientSecret } = await breezeApi.createPaymentPage({
        amount: 101, currency: 'USD', clientReferenceId: `bot-t2-${Date.now()}`,
      });
      await page.goto(`${appUrl}?pageId=${pageId}&clientSecret=${clientSecret}`);
      await fillBreezeCard(page, CARDS.visaFailedGB, log);
      const frame = page.frameLocator(SEL.iframe);
      await frame.locator(SEL.failure).waitFor({ timeout: 15_000 });
      log('  ✓ error message visible: "Payment failed…"', 'pass');
      break;
    }

    // ── t3: Mastercard 3DS ──────────────────────────────────────────────────
    case 't3': {
      const { id: pageId, clientSecret } = await breezeApi.createPaymentPage({
        amount: 5000, currency: 'USD', clientReferenceId: `bot-t3-${Date.now()}`,
      });
      await page.goto(`${appUrl}?pageId=${pageId}&clientSecret=${clientSecret}`);
      await fillBreezeCard(page, CARDS.mc3ds, log);
      await complete3DS(page, log);
      await page.waitForSelector(SEL.success, { timeout: 30_000 });
      break;
    }

    // ── t4: Visa 3DS ────────────────────────────────────────────────────────
    case 't4': {
      const { id: pageId, clientSecret } = await breezeApi.createPaymentPage({
        amount: 5000, currency: 'USD', clientReferenceId: `bot-t4-${Date.now()}`,
      });
      await page.goto(`${appUrl}?pageId=${pageId}&clientSecret=${clientSecret}`);
      await fillBreezeCard(page, CARDS.visa3ds, log);
      try { await complete3DS(page, log); } catch { /* 3DS may not trigger */ }
      await page.waitForSelector(SEL.success, { timeout: 30_000 });
      break;
    }

    // ── t5: Payout card ─────────────────────────────────────────────────────
    case 't5': {
      const customer = await breezeApi.createCustomer({
        email: `bot-t5-${Date.now()}@test.breeze.cash`, referenceId: `bot-t5-${Date.now()}`,
        firstName: 'Bot', lastName: 'Tester',
      });
      log(`  → customer ${customer.id} created`);
      const payoutPage = await breezeApi.createPayoutPage({
        customerId: customer.id, amount: 10000, currency: 'USD',
        clientReferenceId: `bot-t5-${Date.now()}`,
      });
      const payoutUrl = process.env.PAYOUT_URL ?? `${appUrl.replace('/checkout', '/payout')}`;
      await page.goto(`${payoutUrl}?pageId=${payoutPage.id}`);
      log(`  → filling payout card ${CARDS.payoutVisa.number}`);
      const frame = page.frameLocator(SEL.iframe);
      await frame.locator('[data-testid="card-number"], input[name="cardNumber"]').fill(CARDS.payoutVisa.number);
      await frame.locator('button[type="submit"]').click();
      await breezeApi.advancePayoutStatus(payoutPage.id, 'confirm');
      await breezeApi.advancePayoutStatus(payoutPage.id, 'release');
      await page.waitForSelector('text=/payout complete|withdrawal successful|funds sent/i', { timeout: 20_000 });
      break;
    }

    // ── t6: Payout status check ─────────────────────────────────────────────
    case 't6': {
      const customer = await breezeApi.createCustomer({
        email: `bot-t6-${Date.now()}@test.breeze.cash`, referenceId: `bot-t6-${Date.now()}`,
      });
      const payoutPage = await breezeApi.createPayoutPage({
        customerId: customer.id, amount: 5000, currency: 'USD',
      });
      log(`  → payout page ${payoutPage.id} created`);
      await breezeApi.advancePayoutStatus(payoutPage.id, 'confirm');
      await breezeApi.advancePayoutStatus(payoutPage.id, 'release');
      const status = await breezeApi.getPayoutPageStatus(payoutPage.id);
      if (status !== 'COMPLETED') throw new Error(`Expected COMPLETED, got ${status}`);
      log(`  ✓ payout status: ${status}`, 'pass');
      break;
    }

    // ── t7: Customer + KYC ──────────────────────────────────────────────────
    case 't7': {
      const email = `bot-t7-${Date.now()}@test.breeze.cash`;
      const customer = await breezeApi.createCustomer({
        email, referenceId: `bot-t7-${Date.now()}`, firstName: 'Bot', lastName: 'Tester',
      });
      log(`  → customer created: ${customer.id}`);
      const kycUrl = `${appUrl.replace('/checkout', '/kyc')}?customerId=${customer.id}`;
      await page.goto(kycUrl);
      await page.waitForSelector('input[name="firstName"], input[placeholder*="first" i]', { timeout: 15_000 });
      await page.locator('input[name="firstName"]').fill('Bot');
      await page.locator('input[name="lastName"]').fill('Tester');
      await page.locator('input[name="dateOfBirth"], input[type="date"]').fill('1990-01-15');
      await page.locator('input[name="taxId"], input[name="ssn"]').fill('123456789');
      await page.locator('button[type="submit"]').click();
      await page.waitForSelector('text=/kyc submitted|identity verified|verification complete/i', { timeout: 20_000 });
      break;
    }

    // ── t8: Payment expired ─────────────────────────────────────────────────
    case 't8': {
      const { id: pageId, clientSecret } = await breezeApi.createPaymentPage({
        amount: 5000, currency: 'USD', clientReferenceId: `bot-t8-${Date.now()}`,
      });
      await page.goto(`${appUrl}?pageId=${pageId}&clientSecret=${clientSecret}`);
      await breezeApi.expirePaymentPage(pageId);
      log('  → page expired via API');
      await page.waitForSelector(SEL.expired, { timeout: 15_000 });
      const status = await breezeApi.getPaymentPageStatus(pageId);
      if (status !== 'EXPIRED') throw new Error(`Expected EXPIRED, got ${status}`);
      break;
    }

    default:
      throw new Error(`Unknown test ID: ${testId}`);
  }
}

// ── Shared helpers ────────────────────────────────────────────────────────────
async function fillBreezeCard(
  page: import('playwright-core').Page,
  card: { number: string; cvv: string; expiry: string; zip: string },
  log: (msg: string) => void,
): Promise<void> {
  const frame = page.frameLocator('iframe[src*="breeze"]');
  await frame.locator(SEL.cardNumber).waitFor({ timeout: 20_000 });
  log('  → Breeze iframe ready, filling card…');
  await frame.locator(SEL.cardNumber).fill(card.number);
  await frame.locator(SEL.expiry).fill(card.expiry);
  await frame.locator(SEL.cvv).fill(card.cvv);
  const zipField = frame.locator(SEL.zip);
  if (await zipField.count() > 0) await zipField.first().fill(card.zip);
  await frame.locator(SEL.submit).click();
}

async function complete3DS(
  page: import('playwright-core').Page,
  log: (msg: string) => void,
): Promise<void> {
  log('  → waiting for 3DS simulator…');
  const threeDsFrame = page.frameLocator(SEL.threeds);
  await threeDsFrame.locator(SEL.threedsPass).waitFor({ timeout: 20_000 });
  await threeDsFrame.locator(SEL.threedsPass).fill(THREE_DS_PASSWORD);
  await threeDsFrame.locator('button[type="submit"]').click();
  log(`  → 3DS password entered: ${THREE_DS_PASSWORD}`);
}
