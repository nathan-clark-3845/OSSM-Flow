import test from 'node:test';
import assert from 'node:assert/strict';
import { requestedMotion, MotionHistory } from '../motion-comparison.mjs';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const source = [{ at: 0, pos: 0 }, { at: 5000, pos: 100 }, { at: 10000, pos: 0 }, { at: 12000, pos: 0 }];
const motion = (scriptMs, settings = {}) => ({ ...{ minimum: 0, maximum: 100, reversed: false, rate: 1 }, ...settings,
  ...requestedMotion(source, scriptMs, settings), source, profile: settings.profile || 'same-settings' });

test('requested motion respects depth, reversal and real playback speed', () => {
  const actions = [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }, { at: 2000, pos: 0 }];
  const normal = requestedMotion(actions, 250, { minimum: 20, maximum: 80, rate: 2 });
  near(normal.position, 35); near(normal.velocity, 120); assert.equal(normal.phase, 'extend');
  const reverse = requestedMotion(actions, 250, { minimum: 20, maximum: 80, rate: 2, reversed: true });
  near(reverse.position, 65); near(reverse.velocity, -120); assert.equal(reverse.phase, 'retract');
  assert.equal(requestedMotion(actions, 950).reversing, true);
  assert.equal(requestedMotion(actions, 1000).phase, 'retract');
  assert.equal(requestedMotion(actions, 950, { minimum: 40, maximum: 40 }).reversing, false);
  assert.equal(requestedMotion(actions, -1).speed, 0); assert.equal(requestedMotion(actions, 3000).speed, 0);
  assert.equal(requestedMotion(source, 11000).phase, 'hold');
});

test('motion graph separates pauses, seeks and settings changes', () => {
  const history = new MotionHistory();
  for (const at of [0, 50, 100, 150]) history.add(at, motion(at));
  history.add(200, null);
  history.add(250, motion(250)); history.add(300, motion(300));
  history.add(350, motion(2000));
  history.add(400, motion(2050, { profile: 'changed-range' }));
  const frame = history.frame(400);
  assert.deepEqual(frame.map(segment => segment.length), [4, 2, 1, 1]);
  near(frame[0][2].position, 2); near(frame[0][2].speed, 20);
  assert.deepEqual(history.frame(30400), []);
});
