import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTakenRecords } from '../scripts/lib/sales-source.mjs';

const record = (agent, month, marker) => ({ a: agent, m: month, d: `${month}-01`, marker });

test('персональный файл заменяет в Д6 только совпадающие месяцы агента', () => {
  const personal = record('Симарева Ольга', '2026-10', 'personal');
  const octoberDuplicate = record('Симарева Ольга', '2026-10', 'duplicate');
  const november = record('Симарева Ольга', '2026-11', 'november');
  const otherAgent = record('Морозова Анна', '2026-11', 'other-agent');
  const parsed = [
    { agents: new Set(['Симарева Ольга']), records: [personal] },
    { agents: new Set(['Симарева Ольга', 'Морозова Анна']), records: [octoberDuplicate, november, otherAgent] },
  ];

  const result = selectTakenRecords(parsed);

  assert.deepEqual(result.taken, [personal, november, otherAgent]);
  assert.deepEqual([...result.personalAgents], ['Симарева Ольга']);
});

test('персональные записи агента сохраняются целиком', () => {
  const october = record('Симарева Ольга', '2026-10', 'october');
  const november = record('Симарева Ольга', '2026-11', 'november');
  const parsed = [{ agents: new Set(['Симарева Ольга']), records: [october, november] }];

  assert.deepEqual(selectTakenRecords(parsed).taken, [october, november]);
});
