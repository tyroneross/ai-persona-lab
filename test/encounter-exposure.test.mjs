import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scaffoldEncounter, validateEncounter } from '../lib/encounters.mjs';

const cli = fileURLToPath(new URL('../bin/persona.mjs', import.meta.url));

function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'persona-exposure-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(path.join(home, 'personas.json'), JSON.stringify({ personas: [
    { id: 'seat', name: 'Independent seat', recall: 'none' },
    { id: 'redteam', name: 'Red team', recall: 'none' },
  ] }));
  const invoke = args => spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', env: { ...process.env, PERSONA_LAB_HOME: home },
  });
  const call = args => {
    const result = invoke(args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const run = call(['run', 'new', 'Critique saved positions', '--artifact', 'brief',
    '--version', 'v1', '--personas', 'seat,redteam', '--json']);
  const record = (persona_id, extra = {}) => ({
    persona_id, run_id: run.run_id, artifact: run.artifact,
    started_at: '2026-11-13T00:00:00Z', blind: true,
    conditions: { viewports: ['source-only'] }, verbatim: 'Independent position.', ...extra,
  });
  let serial = 0;
  const input = value => {
    const file = path.join(home, `input-${++serial}.json`);
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const save = value => {
    const result = call(['encounter', 'save', input(value), '--json']);
    return JSON.parse(readFileSync(result.saved[0].path, 'utf8'));
  };
  const prior = save(record('seat'));
  const newArgs = shown => ['encounter', 'new', 'redteam', '--run', run.run_id,
    '--artifact', 'brief', '--version', 'v1', '--informed', shown.join(','), '--json'];
  return { call, invoke, run, record, input, save, prior, newArgs };
}

test('no-recall red team can see peer positions and stays linked through run close', t => {
  const f = fixture(t);
  const scaffold = f.call(f.newArgs([f.prior.encounter_id]));
  assert.equal(scaffold.blind, false);
  assert.deepEqual(scaffold.prior_encounters_shown, [f.prior.encounter_id]);
  scaffold.verbatim = 'I disagree with the seat position.';
  scaffold.findings = [];
  const saved = f.save(scaffold);
  assert.equal(saved.blind, false);
  assert.equal(saved.run_id, f.run.run_id);
  assert.equal(saved.unlinked_run_id, undefined);
  assert.deepEqual(saved.prior_encounters_shown, [f.prior.encounter_id]);
  const shown = f.call(['run', 'show', f.run.run_id, '--json']);
  assert.deepEqual(shown.lanes.map(lane => lane.kind), ['blind', 'debate']);
  assert.deepEqual(shown.lanes[1].encounter_ids, [saved.encounter_id]);
  assert.ok(shown.encounters.some(e => e.encounter_id === saved.encounter_id));
  f.call(['run', 'close', f.run.run_id, '--json']);
  const closed = f.call(['run', 'show', f.run.run_id, '--json']);
  assert.ok(closed.encounters.some(e => e.encounter_id === saved.encounter_id && !e.blind));
  const report = f.call(['run', 'report', f.run.run_id, '--json']);
  assert.match(readFileSync(report.report, 'utf8'), /· informed \(shown: enc_seat_/);
});

test('saving actual exposure is independent of recall permission', t => {
  const f = fixture(t);
  const own = f.save(f.record('redteam'));
  const saved = f.save(f.record('redteam', {
    blind: false, prior_encounters_shown: [f.prior.encounter_id, own.encounter_id],
    verbatim: 'I was shown both positions; this is an informed reaction.',
  }));
  assert.equal(saved.blind, false);
  assert.equal(saved.run_id, f.run.run_id);
  assert.deepEqual(saved.prior_encounters_shown, [f.prior.encounter_id, own.encounter_id]);
});

test('peer exposure does not widen own-history recall or accept missing encounters', t => {
  const f = fixture(t);
  const own = f.save(f.record('redteam'));
  for (const shown of [[own.encounter_id], [f.prior.encounter_id, own.encounter_id]]) {
    const result = f.invoke(f.newArgs(shown));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /recall.*none/s);
  }
  assert.equal(f.call(['recall', 'redteam', '--json']).included, 0);
  const missing = f.invoke(f.newArgs(['enc_missing']));
  assert.notEqual(missing.status, 0);
});

test('scaffold derives blindness from exposure and cannot discard prior positions', () => {
  const e = scaffoldEncounter({ persona_id: 'redteam', artifact: { slug: 'brief' },
    prior: ['enc_seat_brief'], blind: true });
  assert.equal(e.blind, false);
  assert.deepEqual(e.prior_encounters_shown, ['enc_seat_brief']);
  assert.equal(scaffoldEncounter({ persona_id: 'redteam', blind: false }).blind, true);
});

test('a caller cannot save exposed positions as blind or informed without exposure', t => {
  const f = fixture(t);
  for (const extra of [
    { blind: true, prior_encounters_shown: [f.prior.encounter_id] },
    { blind: false, prior_encounters_shown: [] },
  ]) {
    const record = f.record('redteam', extra);
    const result = f.invoke(['encounter', 'save', f.input(record), '--json']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /prior_encounters_shown/);
    assert.equal(validateEncounter({ schema_version: '1.0.0', encounter_id: 'negative', ...record }).ok, false);
  }
});
