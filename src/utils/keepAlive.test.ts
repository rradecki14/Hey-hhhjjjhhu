import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldAutoResumeMedia,
  sleepUnthrottled,
  withActiveTaskLock,
  yieldWithoutThrottle,
} from './keepAlive';

test('shouldAutoResumeMedia detects involuntary browser media pauses accurately', () => {
  assert.equal(
    shouldAutoResumeMedia({ wantsPlaying: true, isBusy: false, paused: true }),
    true
  );
  assert.equal(
    shouldAutoResumeMedia({ wantsPlaying: true, isBusy: false, paused: false, ended: true }),
    true
  );
  assert.equal(
    shouldAutoResumeMedia({ wantsPlaying: false, isBusy: false, paused: true }),
    false
  );
  assert.equal(
    shouldAutoResumeMedia({ wantsPlaying: true, isBusy: true, paused: true }),
    false
  );
  assert.equal(
    shouldAutoResumeMedia({ wantsPlaying: true, isBusy: false, paused: false, ended: false }),
    false
  );
});

test('yieldWithoutThrottle, sleepUnthrottled, and withActiveTaskLock resolve cleanly', async () => {
  await yieldWithoutThrottle();
  await sleepUnthrottled(10);
  const res = await withActiveTaskLock('test-lock', async () => 'done');
  assert.equal(res, 'done');
});
