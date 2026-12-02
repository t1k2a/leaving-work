import { expect, test, type Locator, type Page } from '@playwright/test';

declare global {
  interface Window {
    gameTestClock: {
      advance: (steps: number, stepsPerFrame: number) => void;
      setHidden: (hidden: boolean) => void;
    };
  }
}

async function installGameClock(page: Page) {
  await page.addInitScript(() => {
    // Run animation frames on demand while leaving the app's fixed-step loop in charge.
    let wallTime = 0;
    let nextFrameId = 0;
    let hidden = false;
    const pending = new Map<number, FrameRequestCallback>();

    window.requestAnimationFrame = (callback) => {
      const id = ++nextFrameId;
      pending.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => pending.delete(id);
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    window.gameTestClock = {
      advance(steps, stepsPerFrame) {
        for (let remaining = steps; remaining > 0; remaining -= stepsPerFrame) {
          // A tiny margin keeps a nominal fixed step from rounding below its boundary.
          wallTime += Math.min(remaining, stepsPerFrame) * (1000 / 120 + 0.000001);
          const scheduled = Array.from(pending.values());
          pending.clear();
          for (const callback of scheduled) callback(wallTime);
        }
      },
      setHidden(value) {
        hidden = value;
        document.dispatchEvent(new Event('visibilitychange'));
      },
    };
  });
}

async function advance(page: Page, steps: number, stepsPerFrame = 1) {
  await page.evaluate(([count, batch]) => window.gameTestClock.advance(count, batch), [steps, stepsPerFrame]);
}

function frameImage(playfield: Locator) {
  return playfield.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
}

function pressSpace(playfield: Locator, repeat = false) {
  return playfield.dispatchEvent('keydown', { key: ' ', code: 'Space', repeat });
}

function tapOrClick(playfield: Locator, isMobile: boolean) {
  return isMobile ? playfield.tap() : playfield.click();
}

async function flipAfterDrop(page: Page, isMobile: boolean, dropSteps: number) {
  const playfield = page.locator('#playfield');
  await tapOrClick(playfield, isMobile);
  await advance(page, 1);
  await advance(page, dropSteps, 10);
  await tapOrClick(playfield, isMobile);
}

async function clearStage(page: Page, isMobile: boolean) {
  await flipAfterDrop(page, isMobile, 120);
  await advance(page, 480, 10);
  await expect(page.locator('#result')).toBeVisible();
}

async function pauseAndResume(page: Page) {
  await page.evaluate(() => {
    window.gameTestClock.setHidden(true);
    window.gameTestClock.advance(600, 10);
    window.gameTestClock.setHidden(false);
    window.gameTestClock.advance(1, 1);
  });
}

test('T04 | 退勤画面から遊んで戻っても退勤登録・LINE送信は走らない', async ({ page, context, isMobile, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const writes: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const checkoutEndpoint = /\/(?:work_records|checkout(?:API)?|lineWebhook|message\/push)(?:\/|$)/i;
    if (checkoutEndpoint.test(url.pathname) || (url.origin !== origin && request.method() !== 'GET')) {
      writes.push(`${request.method()} ${url.pathname}`);
      await route.abort();
    } else if (url.origin !== origin) {
      await route.abort();
    } else {
      await route.continue();
    }
  });

  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00+09:00'));
  await page.goto('/');
  const announcements = page.getByRole('button', { name: 'お知らせ' });
  await announcements.click();
  await expect(page.getByText('新しいゲーム「退勤ベーコン」ができました')).toBeVisible();
  await announcements.click();
  await installGameClock(page);
  await page.getByRole('link', { name: 'ゲームをプレイする' }).click();
  await expect(page).toHaveURL(/\/game\/index\.html$/);
  await expect(page.locator('#stage-count')).toHaveText('1 / 2');

  await clearStage(page, isMobile);
  await page.getByRole('link', { name: '退勤画面へ' }).click();
  await expect(page).toHaveURL(`${origin}/`);
  await expect(page.getByRole('link', { name: 'ゲームをプレイする' })).toBeVisible();
  expect(writes).toEqual([]);
});

test.describe('退勤ベーコン', () => {
  test.beforeEach(async ({ page }) => {
    await installGameClock(page);
    await page.goto('/game/index.html');
    await advance(page, 1);
  });

  test('T05 | スペース長押し、返している間の連打と追加の指を無視する', async ({ page, isMobile }) => {
    const playfield = page.locator('#playfield');
    const status = page.locator('#status');
    const ready = await frameImage(playfield);
    await page.keyboard.press('Space');
    await expect(status).toHaveText('タップで落とす');

    await tapOrClick(playfield, isMobile);
    await expect(status).toHaveText('タップでフライパンを返す');
    await advance(page, 12);
    const afterTap = await frameImage(playfield);
    expect(afterTap).not.toBe(ready);

    await page.locator('#retry').click();
    await expect(status).toHaveText('タップで落とす');
    expect(await frameImage(playfield)).toBe(ready);
    await page.reload();
    await advance(page, 1);
    await playfield.focus();
    await pressSpace(playfield);
    await pressSpace(playfield, true);
    await advance(page, 12);
    expect(await frameImage(playfield)).toBe(afterTap);

    await pressSpace(playfield);
    await advance(page, 4);
    const duringFlip = await frameImage(playfield);
    expect(duringFlip).not.toBe(afterTap);
    await advance(page, 64);
    const afterFlip = await frameImage(playfield);

    await page.reload();
    await advance(page, 1);
    await playfield.focus();
    await pressSpace(playfield);
    await advance(page, 12);
    await pressSpace(playfield);
    await pressSpace(playfield);
    await advance(page, 4);
    expect(await frameImage(playfield)).toBe(duringFlip);

    await pressSpace(playfield);
    await advance(page, 44);
    await playfield.dispatchEvent('pointerdown', {
      pointerType: 'touch', button: 0, pointerId: 2, isPrimary: false, bubbles: true,
    });
    await pressSpace(playfield, true);
    await advance(page, 20);
    expect(await frameImage(playfield)).toBe(afterFlip);
  });

  test('T06 | クリア後の再挑戦・次の面・最初からと、落下からの自動再試行', async ({ page, isMobile }) => {
    const stageCount = page.locator('#stage-count');
    const status = page.locator('#status');
    const result = page.locator('#result');
    const again = page.locator('#again');
    const next = page.locator('#next');

    await clearStage(page, isMobile);
    await expect(again).toHaveText('もう一度');
    await again.click();
    await advance(page, 120, 10);
    await expect(stageCount).toHaveText('1 / 2');
    await expect(status).toHaveText('タップで落とす');
    await expect(result).toBeHidden();

    await clearStage(page, isMobile);
    await next.click();
    await expect(stageCount).toHaveText('2 / 2');
    await expect(page.locator('#objective')).toHaveText('パンケーキにベーコンを乗せよう');
    await expect(status).toHaveText('タップで落とす');
    await expect(result).toBeHidden();

    await tapOrClick(page.locator('#playfield'), isMobile);
    await advance(page, 1);
    await advance(page, 795, 10);
    await expect(status).toHaveText('ベーコンが落ちました');
    await pauseAndResume(page);
    await expect(status).toHaveText('ベーコンが落ちました');
    await advance(page, 90, 10);
    await expect(stageCount).toHaveText('2 / 2');
    await expect(status).toHaveText('タップで落とす');

    await clearStage(page, isMobile);
    await expect(page.locator('#result-title')).toHaveText('全2面クリア');
    await expect(next).toBeHidden();
    await expect(again).toHaveText('最初から遊ぶ');
    await again.click();
    await expect(stageCount).toHaveText('1 / 2');
    await expect(status).toHaveText('タップで落とす');
  });

  test('T06 | 第2面を再読み込みすると第1面に戻る', async ({ page, isMobile }) => {
    await clearStage(page, isMobile);
    await page.locator('#next').click();
    await expect(page.locator('#stage-count')).toHaveText('2 / 2');
    await page.reload();
    await expect(page.locator('#stage-count')).toHaveText('1 / 2');
    await expect(page.locator('#status')).toHaveText('タップで落とす');
  });

  test('T07 | 幅375pxで操作部が収まり、非表示の間は飛行も成功判定も止まる', async ({ page, isMobile }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const playfield = page.locator('#playfield');
    const controls = [
      page.locator('#objective'),
      playfield,
      page.locator('#status'),
      page.locator('#retry'),
      page.getByRole('link', { name: '退勤画面へ' }),
    ];
    for (const control of controls) await expect(control).toBeInViewport({ ratio: 1 });
    const dimensions = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
    expect(dimensions.width).toBeLessThanOrEqual(dimensions.viewportWidth);
    expect(dimensions.height).toBeLessThanOrEqual(dimensions.viewportHeight);

    await flipAfterDrop(page, isMobile, 120);
    await advance(page, 30, 10);
    const beforePause = await frameImage(playfield);
    await pauseAndResume(page);
    expect(await frameImage(playfield)).toBe(beforePause);
    await expect(page.locator('#result')).toBeHidden();
    await advance(page, 370, 10);
    expect(await frameImage(playfield)).not.toBe(beforePause);
    await pauseAndResume(page);
    await expect(page.locator('#result')).toBeHidden();
    await advance(page, 40, 10);
    await expect(page.locator('#result')).toBeVisible();
  });
});
