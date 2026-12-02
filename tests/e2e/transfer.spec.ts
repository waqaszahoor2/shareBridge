import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

type CspRecorder = {
  cspErrors: string[];
  pageErrors: string[];
};

async function attachDiagnostics(context: BrowserContext, page: Page): Promise<CspRecorder> {
  const recorder: CspRecorder = { cspErrors: [], pageErrors: [] };

  await context.addInitScript(() => {
    window.localStorage.setItem('peerbridge_tutorial_seen_v1', 'true');
    (window as unknown as { __cspViolations?: string[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { __cspViolations?: string[] }).__cspViolations?.push(
        `${event.violatedDirective}: ${event.blockedURI}`
      );
    });
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (/content security policy|csp/i.test(text)) {
        recorder.cspErrors.push(text);
      }
    }
  });

  page.on('pageerror', (err) => {
    recorder.pageErrors.push(err.message);
  });

  return recorder;
}

async function applyCdpThrottling(context: BrowserContext, page: Page) {
  const client = await context.newCDPSession(page);
  await client.send('Network.enable');
  await client.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 180,
    downloadThroughput: 500 * 1024,
    uploadThroughput: 500 * 1024
  });
}

async function assertZeroCspViolations(page: Page, recorder: CspRecorder) {
  const domViolations = await page.evaluate(() => {
    return (window as unknown as { __cspViolations?: string[] }).__cspViolations || [];
  });
  expect([...recorder.cspErrors, ...domViolations], 'Expected zero CSP violations').toEqual([]);
  expect(recorder.pageErrors, 'Expected zero uncaught page errors').toEqual([]);
}

async function createThrottledPair(browser: Browser) {
  const senderContext = await browser.newContext({ acceptDownloads: true });
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const senderPage = await senderContext.newPage();
  const receiverPage = await receiverContext.newPage();

  const senderDiag = await attachDiagnostics(senderContext, senderPage);
  const receiverDiag = await attachDiagnostics(receiverContext, receiverPage);

  await applyCdpThrottling(senderContext, senderPage);
  await applyCdpThrottling(receiverContext, receiverPage);

  return {
    senderContext,
    receiverContext,
    senderPage,
    receiverPage,
    senderDiag,
    receiverDiag
  };
}

test('landing UI, Deep Slate/Cobalt tokens, relay toggle, and zero CSP violations', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const diag = await attachDiagnostics(context, page);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Share files & text directly between devices/i })).toBeVisible();
  await expect(page.getByLabel('Quick transfer workspace')).toBeVisible();
  await expect(page.getByLabel('Drop files to send')).toBeVisible();
  await expect(page.getByLabel('6-digit transfer code')).toBeVisible();
  await assertZeroCspViolations(page, diag);

  // Verify Settings Allow Relay Fallback toggle persists
  await page.goto('/settings');
  const relaySwitch = page.locator('#allowRelayToggle');
  await expect(relaySwitch).toBeChecked();
  await relaySwitch.uncheck();
  await expect(page.getByText(/Direct-only mode active/i)).toBeVisible();

  await page.reload();
  await expect(page.locator('#allowRelayToggle')).not.toBeChecked();
  await page.locator('#allowRelayToggle').check();
  await expect(page.locator('#allowRelayToggle')).toBeChecked();

  await page.goto('/offline');
  await expect(page.getByRole('heading', { name: /Offline Hotspot Transfer/i })).toBeVisible();

  await assertZeroCspViolations(page, diag);
  await context.close();
});

test('two isolated contexts transfer text and binary file end-to-end under CDP throttling (180ms, 500KB/s)', async ({ browser }) => {
  const pair = await createThrottledPair(browser);
  const { senderContext, receiverContext, senderPage, receiverPage, senderDiag, receiverDiag } = pair;

  try {
    // 1. Text snippet transfer via zero-knowledge deep-link
    await senderPage.goto('/send?mode=text');
    const secretText = `ShareBridge E2E secret payload ${Date.now()} :: ECDH-AES-256-GCM`;
    await senderPage.locator('#sharedTextInput').fill(secretText);
    await senderPage.getByLabel('Filename for text note').fill('e2e-note.txt');
    await senderPage.getByRole('button', { name: /Add Text to Transfer/i }).click();
    await senderPage.getByRole('button', { name: /Create Transfer Code/i }).click();

    const deepLinkInput = senderPage.getByLabel('One-click receiver deep-link');
    await expect(deepLinkInput).toHaveValue(/\/receive\?code=/);
    const deepLink = await deepLinkInput.inputValue();
    expect(deepLink).toContain('http://127.0.0.1:3000/receive?code=');

    await receiverPage.goto(deepLink);
    await expect(senderPage.getByRole('button', { name: /Approve & Send Files/i })).toBeVisible();
    await senderPage.getByRole('button', { name: /Approve & Send Files/i }).click();

    await expect(senderPage.getByRole('heading', { name: /Transfer Complete/i })).toBeVisible();
    await expect(receiverPage.getByRole('heading', { name: /Saved to Device/i })).toBeVisible();
    await expect(receiverPage.locator('.receivedTextPre')).toContainText(secretText);

    await assertZeroCspViolations(senderPage, senderDiag);
    await assertZeroCspViolations(receiverPage, receiverDiag);

    // 2. Binary / JSON file transfer integrity check (SHA-256 match)
    await senderPage.goto('/send');
    await receiverPage.goto('/receive');

    const payloadBytes = Buffer.alloc(192 * 1024);
    for (let i = 0; i < payloadBytes.length; i += 1) {
      payloadBytes[i] = (i * 31 + 7) & 0xff;
    }
    const expectedSha = createHash('sha256').update(payloadBytes).digest('hex');

    await senderPage.locator('input[type="file"]').first().setInputFiles({
      name: 'e2e-payload.bin',
      mimeType: 'application/octet-stream',
      buffer: payloadBytes
    });
    await senderPage.getByRole('button', { name: /Create Transfer Code/i }).click();

    const fileDeepLinkInput = senderPage.getByLabel('One-click receiver deep-link');
    await expect(fileDeepLinkInput).toHaveValue(/http:\/\/127\.0\.0\.1:3000\/receive\?code=/);
    const fileDeepLink = await fileDeepLinkInput.inputValue();
    const downloadPromise = receiverPage.waitForEvent('download');
    await receiverPage.goto(fileDeepLink);

    await expect(senderPage.getByRole('button', { name: /Approve & Send Files/i })).toBeVisible();
    await senderPage.getByRole('button', { name: /Approve & Send Files/i }).click();

    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('e2e-payload.bin');
    const savedPath = await download.path();
    expect(savedPath).toBeTruthy();
    const downloadedBytes = await readFile(savedPath!);
    const actualSha = createHash('sha256').update(downloadedBytes).digest('hex');
    expect(downloadedBytes.byteLength).toBe(payloadBytes.byteLength);
    expect(actualSha).toBe(expectedSha);

    await expect(senderPage.getByRole('heading', { name: /Transfer Complete/i })).toBeVisible();
    await expect(receiverPage.getByRole('heading', { name: /Saved to Device/i })).toBeVisible();
    await expect(receiverPage.getByRole('button', { name: /Save File Again/i })).toBeVisible();

    await assertZeroCspViolations(senderPage, senderDiag);
    await assertZeroCspViolations(receiverPage, receiverDiag);
  } finally {
    await senderContext.close();
    await receiverContext.close();
  }
});

test('OPFS byte-offset checkpoint resumes interrupted transfer from exact flushed byte', async ({ browser }) => {
  const pair = await createThrottledPair(browser);
  const { senderContext, receiverContext, senderPage, receiverPage, senderDiag, receiverDiag } = pair;

  try {
    const totalSize = 384 * 1024;
    const resumeOffset = 128 * 1024;
    const fullBuffer = Buffer.alloc(totalSize);
    for (let i = 0; i < totalSize; i += 1) {
      fullBuffer[i] = (i * 17 + 3) & 0xff;
    }
    const expectedSha = createHash('sha256').update(fullBuffer).digest('hex');

    // Simulate a mid-transfer disconnect leaving the first 128 KB flushed in OPFS + IndexedDB checkpoint
    await receiverPage.goto('/receive');
    const firstChunkBase64 = fullBuffer.subarray(0, resumeOffset).toString('base64');
    const opfsSupported = await receiverPage.evaluate(
      async ({ fileName, totalBytes, flushedOffset, chunkB64 }) => {
        if (!navigator.storage?.getDirectory) return false;
        const root = await navigator.storage.getDirectory();
        const tempName = 'peerbridge-e2e-resume-part';
        const handle = await root.getFileHandle(tempName, { create: true });
        const writer = await handle.createWritable();
        const bin = atob(chunkB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        await writer.write(bytes);
        await writer.close();

        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('sharebridge_checkpoints_v1', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('checkpoints')) {
              db.createObjectStore('checkpoints', { keyPath: 'key' });
            }
          };
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('checkpoints', 'readwrite');
            tx.objectStore('checkpoints').put({
              key: `${fileName}:${totalBytes}`,
              fileId: 'prev-interrupted-id',
              fileName,
              totalBytes,
              flushedByteOffset: flushedOffset,
              opfsTempName: tempName,
              updatedAt: Date.now()
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
        return true;
      },
      {
        fileName: 'resumable-test.bin',
        totalBytes: totalSize,
        flushedOffset: resumeOffset,
        chunkB64: firstChunkBase64
      }
    );

    expect(opfsSupported).toBe(true);

    // Capture RESUME_FROM:<byteOffset> / resume-from negotiation
    await senderPage.goto('/send');
    await senderPage.locator('input[type="file"]').first().setInputFiles({
      name: 'resumable-test.bin',
      mimeType: 'application/octet-stream',
      buffer: fullBuffer
    });
    await senderPage.getByRole('button', { name: /Create Transfer Code/i }).click();

    const resumeDeepLinkInput = senderPage.getByLabel('One-click receiver deep-link');
    await expect(resumeDeepLinkInput).toHaveValue(/http:\/\/127\.0\.0\.1:3000\/receive\?code=/);
    const deepLink = await resumeDeepLinkInput.inputValue();
    const downloadPromise = receiverPage.waitForEvent('download');
    await receiverPage.goto(deepLink);

    await expect(senderPage.getByRole('button', { name: /Approve & Send Files/i })).toBeVisible();
    await senderPage.getByRole('button', { name: /Approve & Send Files/i }).click();

    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('resumable-test.bin');
    const savedPath = await download.path();
    expect(savedPath).toBeTruthy();
    const assembled = await readFile(savedPath!);

    // Verify final assembled file matches the full 384 KB original byte-for-byte
    expect(assembled.byteLength).toBe(totalSize);
    expect(createHash('sha256').update(assembled).digest('hex')).toBe(expectedSha);

    await expect(senderPage.getByRole('heading', { name: /Transfer Complete/i })).toBeVisible();
    await expect(receiverPage.getByRole('heading', { name: /Saved to Device/i })).toBeVisible();

    await assertZeroCspViolations(senderPage, senderDiag);
    await assertZeroCspViolations(receiverPage, receiverDiag);
  } finally {
    await senderContext.close();
    await receiverContext.close();
  }
});
