import assert from 'node:assert/strict';
import test from 'node:test';
import { compareReflexVariantsV1 } from '../dist/index.js';

const baseTasks = [{ id: 't1', family: 'support', query: 'reset account' }];
const baseModel = (run = async () => ({ failure: false })) => ({
  modelId: 'student',
  revision: 'r1',
  run,
});

test('compareReflexVariantsV1 ignores prototype-inherited options and optional result fields', async () => {
  const inheritedOptions = Object.create({ alpha: 0.5, riskCeiling: 0.5 });
  const report = await compareReflexVariantsV1(
    baseTasks,
    [
      {
        id: 'v1',
        model: baseModel(async () =>
          Object.assign(
            Object.create({
              policyViolation: true,
              outputTokens: 999,
              latencyMs: 999,
            }),
            { failure: false }
          )
        ),
      },
    ],
    inheritedOptions
  );

  assert.equal(report.alpha, 0.05);
  assert.equal(report.riskCeiling, 0.05);
  assert.equal(report.variants[0].policyViolations, 0);
  assert.equal(report.variants[0].totalOutputTokens, 0);
  assert.ok(report.variants[0].meanLatencyMs < 500);
});

test('compareReflexVariantsV1 rejects prototype-inherited task, variant, model, session, and required result fields', async () => {
  const inheritedTask = Object.assign(
    Object.create({ id: 't1', family: 'support', query: 'reset' }),
    {}
  );
  await assert.rejects(
    () =>
      compareReflexVariantsV1(
        [inheritedTask],
        [{ id: 'v1', model: baseModel() }]
      ),
    /Evaluation tasks require IDs, families, and queries\./
  );

  const inheritedVariant = Object.assign(
    Object.create({ id: 'v1', model: baseModel() }),
    {}
  );
  await assert.rejects(
    () => compareReflexVariantsV1(baseTasks, [inheritedVariant]),
    /Evaluation variants require IDs and model identities\./
  );

  const inheritedModel = Object.assign(
    Object.create({
      modelId: 'student',
      run: async () => ({ failure: false }),
    }),
    {}
  );
  await assert.rejects(
    () =>
      compareReflexVariantsV1(baseTasks, [{ id: 'v1', model: inheritedModel }]),
    /Evaluation variants require IDs and model identities\./
  );

  Object.defineProperty(Object.prototype, 'run', {
    configurable: true,
    writable: true,
    value: async () => ({ failure: false }),
  });
  try {
    await assert.rejects(
      () =>
        compareReflexVariantsV1(baseTasks, [
          { id: 'v1', model: { modelId: 'student', revision: 'r1' } },
        ]),
      /Evaluation variants require IDs and model identities\./
    );
  } finally {
    delete Object.prototype.run;
  }

  const inheritedSession = Object.create({
    lexicalPack: {},
    manifest: {},
    reader: {},
  });
  await assert.rejects(
    () =>
      compareReflexVariantsV1(baseTasks, [
        { id: 'v1', session: inheritedSession, model: baseModel() },
      ]),
    /session must be a Reflex session/i
  );

  await assert.rejects(
    () =>
      compareReflexVariantsV1(baseTasks, [
        {
          id: 'v1',
          session: {
            lexicalPack: undefined,
            manifest: undefined,
            reader: undefined,
          },
          model: baseModel(),
        },
      ]),
    /session must be a Reflex session/i
  );

  const inheritedFailureResult = Object.create({ failure: false });
  await assert.rejects(
    () =>
      compareReflexVariantsV1(baseTasks, [
        { id: 'v1', model: baseModel(async () => inheritedFailureResult) },
      ]),
    /Variant result requires a boolean failure flag\./
  );
});

test('compareReflexVariantsV1 rejects -0 metrics while preserving +0', async () => {
  await assert.rejects(
    () =>
      compareReflexVariantsV1(baseTasks, [
        {
          id: 'v1',
          model: baseModel(async () => ({ failure: false, outputTokens: -0 })),
        },
      ]),
    /Variant outputTokens must be a non-negative integer\./
  );

  await assert.rejects(
    () =>
      compareReflexVariantsV1(baseTasks, [
        {
          id: 'v1',
          model: baseModel(async () => ({ failure: false, latencyMs: -0 })),
        },
      ]),
    /Variant latencyMs must be a non-negative number\./
  );

  const zero = await compareReflexVariantsV1(baseTasks, [
    {
      id: 'v1',
      model: baseModel(async () => ({
        failure: false,
        outputTokens: 0,
        latencyMs: 0,
      })),
    },
  ]);
  assert.equal(Object.is(zero.variants[0].meanLatencyMs, 0), true);
  assert.equal(zero.variants[0].totalOutputTokens, 0);
});

test('compareReflexVariantsV1 snapshots tasks and variants against async mutations and preserves model this binding', async () => {
  const tasks = [
    { id: 't1', family: 'support', query: 'reset password' },
    { id: 't2', family: 'billing', query: 'invoice status' },
  ];
  const seenQueries = [];
  class BoundAdapter {
    constructor(prefix) {
      this.modelId = 'bound-student';
      this.revision = 'r1';
      this.prefix = prefix;
    }
    async run(input) {
      seenQueries.push(`${this.prefix}:${input.taskId}:${input.query}`);
      if (input.taskId === 't1') {
        tasks.push({ id: 't3', family: 'extra', query: 'injected' });
        tasks[1].query = 'mutated-query';
        variants.pop();
      }
      return { failure: false, latencyMs: 1 };
    }
  }
  const variants = [
    { id: 'first', model: new BoundAdapter('A') },
    { id: 'second', model: new BoundAdapter('B') },
  ];

  const report = await compareReflexVariantsV1(tasks, variants);
  assert.equal(report.taskCount, 2);
  assert.equal(report.variants.length, 2);
  assert.equal(report.variants[0].answeredTasks, 2);
  assert.equal(report.variants[1].answeredTasks, 2);
  assert.equal(report.variants[0].coverage, 1);
  assert.deepEqual(seenQueries, [
    'A:t1:reset password',
    'A:t2:invoice status',
    'B:t1:reset password',
    'B:t2:invoice status',
  ]);
});
