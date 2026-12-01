import test from 'node:test';
import assert from 'node:assert/strict';
import { lessons, lessonProgress } from '../lib/lessons.mjs';
import { applyAction } from '../lib/git.mjs';

for (const [id, lesson] of Object.entries(lessons)) {
  test('exercise: ' + id, () => {
    let session = lesson.setup();
    const baseline = session.past.length;
    if (!lesson.steps.length) return assert.equal(lessonProgress(id, session, baseline).complete, false);
    assert.ok(lessonProgress(id, session, baseline).next);
    for (const step of lesson.steps) {
      const action = step.action || { type: 'resolve', path: '集合地点.txt', choice: 'theirs' };
      session = applyAction(session, action);
    }
    assert.equal(lessonProgress(id, session, baseline).complete, true);
    const previous = applyAction(session, { type: 'undo' });
    assert.equal(lessonProgress(id, previous, baseline).complete, false);
  });
}
