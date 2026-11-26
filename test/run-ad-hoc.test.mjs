import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'persona.mjs');

function reviewer(name, extra = {}) {
  return {
    name, archetype: 'novice', role: 'One-off reviewer',
    summary: `${name} reviews one frozen artifact once, for this run only, and reports what blocked them.`,
    primary_goal: 'Decide without outside help',
    goals: ['finish the task'], frustrations: ['jargon'], motivations: ['speed'],
    behaviors: ['skims first'], needs: ['plain words'],
    scenarios: [{title: 'Reviewing a frozen board', description: 'Opens the board cold and must decide every question.'}], ...extra,
  };
}

function home() {
  return mkdtempSync(path.join(tmpdir(), 'run-ad-hoc-'));
}

function persona(env, args, input) {
  return spawnSync(process.execPath, [BIN, ...args], {env: {...process.env, PERSONA_LAB_HOME: env}, input, encoding: 'utf8'});
}

test('run new accepts one-off reviewers via --ad-hoc and records them on the roster', () => {
  const h = home();
  const file = path.join(h, 'panel.json');
  writeFileSync(file, JSON.stringify([reviewer('Cold Reader'), reviewer('Red Team', {archetype: 'red-team', recall: 'all'})]));
  const r = persona(h, ['run', 'new', 'Review board', '--artifact', 'board', '--version', 'v1', '--ad-hoc', file, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const run = JSON.parse(r.stdout);
  assert.equal(run.roster.length, 2);
  const shown = JSON.parse(persona(h, ['show', run.roster[1], '--json']).stdout);
  assert.equal(shown.lifespan, 'temporary');
  assert.equal(shown.recall, 'none', 'a temporary persona can never recall beyond its run');
  assert.ok(shown.tags.includes('ad-hoc') && shown.tags.includes('board'));
  assert.equal(shown.evidence[0].source_type, 'synthetic');
  assert.equal(shown.provenance, 'synthetic-assumed');
});

test('temporary personas are hidden from list and search but listed with --include-temporary', () => {
  const h = home();
  const r = persona(h, ['run', 'new', 'Review', '--artifact', 'a', '--version', 'v1', '--ad-hoc', '-', '--json'], JSON.stringify([reviewer('Phone Owner')]));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(persona(h, ['list', '--json']).stdout).count, 0);
  assert.equal(JSON.parse(persona(h, ['list', '--include-temporary', '--json']).stdout).count, 1);
  assert.doesNotMatch(persona(h, ['search', 'Phone']).stdout, /Phone Owner/);
});

test('an incomplete ad-hoc reviewer is refused and nothing is saved', () => {
  const h = home();
  const bad = {name: 'Half Done', archetype: 'novice', role: 'x'};
  const r = persona(h, ['run', 'new', 'Review', '--artifact', 'a', '--version', 'v1', '--ad-hoc', '-'], JSON.stringify([reviewer('Fine'), bad]));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Half Done.*incomplete.*scenarios/s);
  assert.equal(JSON.parse(persona(h, ['list', '--include-temporary', '--json']).stdout).count, 0);
});

test('run new still requires a roster from --personas or --ad-hoc', () => {
  const r = persona(home(), ['run', 'new', 'Review', '--artifact', 'a', '--version', 'v1']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--personas id1,id2 or --ad-hoc/);
});
