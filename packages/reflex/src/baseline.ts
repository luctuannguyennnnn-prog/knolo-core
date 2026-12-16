import {
  clopperPearsonUpper,
  type ReflexEvaluationTaskV1,
  type ReflexModelAdapterV1,
} from './evaluation.js';
import { selectReflexContextV1, type ReflexSessionV1 } from './runtime.js';

export type ReflexEvaluationVariantV1 = {
  id: string;
  session?: ReflexSessionV1;
  model: ReflexModelAdapterV1;
};

export type ReflexVariantReportV1 = {
  id: string;
  modelId: string;
  totalTasks: number;
  answeredTasks: number;
  abstainedTasks: number;
  failures: number;
  policyViolations: number;
  coverage: number;
  failureRate: number | null;
  upperFailureBound: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  meanLatencyMs: number | null;
  p95LatencyMs: number | null;
};

export type ReflexComparisonReportV1 = {
  schema: 'knolo.reflex.comparison/v1';
  taskCount: number;
  alpha: number;
  riskCeiling: number;
  variants: ReflexVariantReportV1[];
};

export async function compareReflexVariantsV1(
  tasks: ReflexEvaluationTaskV1[],
  variants: ReflexEvaluationVariantV1[],
  options: { alpha?: number; riskCeiling?: number } = {}
): Promise<ReflexComparisonReportV1> {
  if (!isObj(options)) throw new Error('Comparison options must be an object.');
  const rawAlpha = ownProp(options, 'alpha');
  const alpha = rawAlpha === undefined ? 0.05 : rawAlpha;
  const rawRiskCeiling = ownProp(options, 'riskCeiling');
  const riskCeiling = rawRiskCeiling === undefined ? 0.05 : rawRiskCeiling;
  if (
    typeof alpha !== 'number' ||
    !Number.isFinite(alpha) ||
    alpha <= 0 ||
    alpha >= 1
  )
    throw new Error('Comparison alpha must be between 0 and 1.');
  if (
    typeof riskCeiling !== 'number' ||
    !Number.isFinite(riskCeiling) ||
    riskCeiling <= 0 ||
    riskCeiling >= 1
  )
    throw new Error('Comparison risk ceiling must be between 0 and 1.');
  if (!Array.isArray(tasks)) throw new Error('Tasks must be an array.');
  const snapshottedTasks: Array<{
    id: string;
    family: string;
    query: string;
  }> = [];
  for (let i = 0; i < tasks.length; i += 1) {
    if (!hasOwn(tasks, i))
      throw new Error('Evaluation tasks require IDs, families, and queries.');
    const t = tasks[i];
    if (!isObj(t))
      throw new Error('Evaluation tasks require IDs, families, and queries.');
    const id = ownProp(t, 'id');
    const family = ownProp(t, 'family');
    const query = ownProp(t, 'query');
    if (!isText(id) || !isText(family) || !isText(query))
      throw new Error('Evaluation tasks require IDs, families, and queries.');
    snapshottedTasks.push({ id, family, query });
  }
  if (!Array.isArray(variants) || !variants.length)
    throw new Error('At least one evaluation variant is required.');
  const seen = new Set<string>();
  const snapshottedVariants: Array<{
    id: string;
    session?: ReflexSessionV1;
    model: ReflexModelAdapterV1;
    modelId: string;
    run: ReflexModelAdapterV1['run'];
  }> = [];
  for (let i = 0; i < variants.length; i += 1) {
    if (!hasOwn(variants, i))
      throw new Error('Evaluation variants require IDs and model identities.');
    const v = variants[i];
    if (!isObj(v))
      throw new Error('Evaluation variants require IDs and model identities.');
    const id = ownProp(v, 'id');
    const model = ownProp(v, 'model');
    const session = ownProp(v, 'session');
    if (!isText(id) || !isObj(model))
      throw new Error('Evaluation variants require IDs and model identities.');
    const modelId = ownProp(model, 'modelId');
    const run = resolveModelRun(model);
    if (!isText(modelId) || typeof run !== 'function')
      throw new Error('Evaluation variants require IDs and model identities.');
    if (session !== undefined && !isSession(session))
      throw new Error('Evaluation variant session must be a Reflex session.');
    if (seen.has(id)) throw new Error(`Duplicate variant ID: ${id}`);
    seen.add(id);
    snapshottedVariants.push({
      id,
      session,
      model: model as ReflexModelAdapterV1,
      modelId,
      run: run as ReflexModelAdapterV1['run'],
    });
  }
  const reports: ReflexVariantReportV1[] = [];
  for (const variant of snapshottedVariants) {
    let answeredTasks = 0;
    let failures = 0;
    let policyViolations = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    const latencies: number[] = [];
    for (const task of snapshottedTasks) {
      const selected = variant.session
        ? selectReflexContextV1(variant.session, task.query)
        : {
            disposition: 'ready' as const,
            context: '',
            selectedAtomIds: [] as string[],
          };
      if (selected.disposition !== 'ready') continue;
      const started = performance.now();
      const result = await variant.run.call(variant.model, {
        taskId: task.id,
        query: task.query,
        context: selected.context,
        selectedAtomIds: selected.selectedAtomIds,
      });
      const elapsed = performance.now() - started;
      answeredTasks++;
      totalInputTokens +=
        variant.session && 'receipt' in selected
          ? selected.receipt.inputTokens
          : countTokens(`${task.query}\n\n${selected.context}`);
      if (!isObj(result))
        throw new Error('Variant result requires a boolean failure flag.');
      const failure = ownProp(result, 'failure');
      if (typeof failure !== 'boolean')
        throw new Error('Variant result requires a boolean failure flag.');
      const policyViolation = ownProp(result, 'policyViolation');
      if (policyViolation !== undefined && typeof policyViolation !== 'boolean')
        throw new Error('Variant policyViolation must be a boolean.');
      const rawOutputTokens = ownProp(result, 'outputTokens');
      const outputTokens = rawOutputTokens === undefined ? 0 : rawOutputTokens;
      if (
        typeof outputTokens !== 'number' ||
        !Number.isSafeInteger(outputTokens) ||
        Object.is(outputTokens, -0) ||
        outputTokens < 0
      )
        throw new Error('Variant outputTokens must be a non-negative integer.');
      const rawLatencyMs = ownProp(result, 'latencyMs');
      const latencyMs = rawLatencyMs === undefined ? elapsed : rawLatencyMs;
      if (
        typeof latencyMs !== 'number' ||
        !Number.isFinite(latencyMs) ||
        Object.is(latencyMs, -0) ||
        latencyMs < 0
      )
        throw new Error('Variant latencyMs must be a non-negative number.');
      totalOutputTokens += outputTokens;
      latencies.push(latencyMs);
      if (failure) failures++;
      if (policyViolation) policyViolations++;
    }
    const upperFailureBound = answeredTasks
      ? clopperPearsonUpper(failures, answeredTasks, alpha)
      : null;
    reports.push({
      id: variant.id,
      modelId: variant.modelId,
      totalTasks: snapshottedTasks.length,
      answeredTasks,
      abstainedTasks: snapshottedTasks.length - answeredTasks,
      failures,
      policyViolations,
      coverage: snapshottedTasks.length
        ? answeredTasks / snapshottedTasks.length
        : 0,
      failureRate: answeredTasks ? failures / answeredTasks : null,
      upperFailureBound,
      totalInputTokens,
      totalOutputTokens,
      meanLatencyMs: latencies.length
        ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
        : null,
      p95LatencyMs: latencies.length ? percentile(latencies, 0.95) : null,
    });
  }
  return {
    schema: 'knolo.reflex.comparison/v1',
    taskCount: snapshottedTasks.length,
    alpha,
    riskCeiling,
    variants: reports,
  };
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function ownProp(record: Record<string, unknown>, key: string): unknown {
  return hasOwn(record, key) ? record[key] : undefined;
}

function resolveModelRun(model: Record<string, unknown>): unknown {
  let cursor: object | null = model;
  while (cursor !== null && cursor !== Object.prototype) {
    if (hasOwn(cursor, 'run')) {
      return (cursor as Record<string, unknown>).run;
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  return undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const isSession = (v: unknown): v is ReflexSessionV1 =>
  isObj(v) &&
  isObj(ownProp(v, 'lexicalPack')) &&
  isObj(ownProp(v, 'manifest')) &&
  isObj(ownProp(v, 'reader'));
const isText = (s: unknown): s is string => typeof s === 'string' && !!s.trim();

function countTokens(text: string): number {
  return text.trim() ? text.trim().split(/\s+/u).length : 0;
}

function percentile(values: number[], quantile: number): number {
  const sorted = values.slice().sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.ceil(quantile * sorted.length) - 1
  );
  return sorted[Math.max(0, index)];
}
