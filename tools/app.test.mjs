// node --test tools/app.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { setAnswer, addDecision, prompt } from './app.mjs';

const map = `# Map

## Client questions

| # | Row | Question | Answer |
|---|---|---|---|
| Q-1 | F-001 | Keep "a | b"? | OPEN |
| Q-2 | F-002 | Which figure? | OPEN |
`;

test('setAnswer writes only the matching row', () => {
  const out = setAnswer(map, 'Q-2', 'keep both | ask client');
  assert.match(out, /\| Q-2 \| F-002 \| Which figure\? \| keep both \/ ask client \|/);
  assert.match(out, /\| Q-1 \| F-001 \| .* \| OPEN \|/);
  assert.throws(() => setAnswer(map, 'Q-9', 'x'), /not found/);
});

test('addDecision appends inside the Decisions section', () => {
  const md = '# T\n\n## Decisions\n- one\n\n## Later\ntext\n';
  const out = addDecision(md, 'two');
  assert.equal(out, '# T\n\n## Decisions\n- one\n- two\n\n## Later\ntext\n');
  assert.equal(addDecision('## Decisions\n- one\n', 'two'), '## Decisions\n- one\n- two\n');
});

test('build prompt carries the per-job settings', () => {
  assert.equal(prompt({ kind: 'build', job: 'x', colour: 'none', redesign: 'p2' }), 'Job: jobs/x\nColour scope: none\nRedesign pages: p2\nDecisions from chat: none');
});
