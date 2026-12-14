import {
  canonicalLabel, dataFileName, fileIdentityError, isSampleNameMirrorColumn,
  resolveChannelSourceName, resolveRunLabelConfigId, templateFieldError,
} from '../models/wizard';
import type { WizardChannelAssignment, WizardSampleEntry, WizardState } from '../models/wizard';
import type { ValidationError } from '../services/pyodide-validator.service';
import { dataFileUri } from './data-file-reference';
import { serializeProtocolValue } from './protocol-fields';

/**
 * Reconcile the exported text with the original assignments. Do not reuse the
 * generator's expansion rows or modifiers: either may be the source of a loss.
 */
export function checkGeneratedTsv(state: WizardState, tsv: string): ValidationError[] {
  const issues: ValidationError[] = [];
  function report(message: string, row = -1, column: string | null = null, value: string | null = null,
                  level: 'error' | 'warning' = 'error') {
    issues.push({ message, row, column, value, level, suggestion: null });
  }
  const collision = fileIdentityError(state.dataFiles);
  if (collision) {
    report(collision, -1, 'comment[data file]');
    return issues;
  }
  const [headers, ...rows] = tsv.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/).map(line => line.split('\t'));
  const positions = new Map<string, number[]>();
  headers.forEach((name, i) => {
    if (!positions.has(name)) positions.set(name, []);
    positions.get(name)!.push(i);
  });
  const columns = state.effectiveColumns || [];
  const schema = new Map(columns.map(c => [c.name, c]));
  const fileColumn = 'comment[data file]';
  const labelColumn = 'comment[label]';
  const sourceColumn = 'source name';
  const present = (name: string) => positions.has(name);
  const required = new Set(columns.filter(c => c.requirement === 'required').map(c => c.name));
  for (const [name, choices] of Object.entries(state.characteristicChoices)) {
    if (schema.has(name) && choices.length && state.samples.some(s => s.characteristicValues?.[name] !== '')) required.add(name);
  }
  for (const [name, field] of Object.entries(state.protocolFields || {})) {
    if (schema.has(name) && (field.allChoiceId || Object.keys(field.assignments).length)) required.add(name);
  }
  if (state.dataFiles.some(file => dataFileUri(file))) required.add('comment[file uri]');
  const factors = state.factors.filter(f => f.enabled && f.name.trim());
  for (const factor of factors) required.add(`factor value[${factor.name.trim().toLowerCase()}]`);
  for (const name of required) {
    if (!present(name)) report('A required or assigned column is missing from the export.', -1, name);
  }

  // Match by acquisition, channel and source, allowing arbitrary row order.
  // Some non-MS schemas lack one or more of these identifiers.
  const key = (file: string, label: string, source: string) => JSON.stringify([
    present(fileColumn) ? file : '', present(labelColumn) ? label : '', present(sourceColumn) ? source : '',
  ]);
  const cell = (row: number, name: string) => rows[row][positions.get(name)?.[0] ?? -1] ?? '';
  const available = new Map<string, number[]>();
  rows.forEach((cells, row) => {
    if (cells.length !== headers.length) report('Row length does not match the header.', row);
    const id = key(cell(row, fileColumn), cell(row, labelColumn), cell(row, sourceColumn));
    if (!available.has(id)) available.set(id, []);
    available.get(id)!.push(row);
  });
  const samples = new Map(state.samples.map(s => [s.index, s]));
  const runs = new Map(state.msRuns.map(r => [r.id, r]));
  const warned = new Set<string>();
  const attributes = state.characteristicColumns.filter(c => present(c.name)
    && !['characteristics[material type]', 'characteristics[biological replicate]'].includes(c.name));
  function assigned(sample: WizardSampleEntry, name: string): string | undefined {
    const value = sample.characteristicValues?.[name];
    if (value !== undefined) return value.trim() || 'not available';
    const choices = state.characteristicChoices[name];
    return choices?.length === 1 ? choices[0].value : undefined;
  }

  for (const file of state.dataFiles) {
    const run = runs.get(file.runId || '');
    const filename = dataFileName(file.fileName);
    if (!run) {
      report(`No run assigned to ${filename}. Check Runs & Files.`, -1, fileColumn, filename);
      continue;
    }
    const lf = resolveRunLabelConfigId(run, state) === 'lf';
    const channels: WizardChannelAssignment[] = lf && run.sampleMappingMode === 'separate'
      ? [{role:'sample', label:'label free sample', sampleIndex:file.sampleIndex}]
      : run.channels.filter(c => c.role !== 'empty' && (!lf || run.sampleMappingMode !== 'rows' || c.mappingId === file.mappingId));
    if (!channels.length) report(`No channel mapping for ${filename}. Check Runs & Files.`, -1, fileColumn, filename);
    for (const channel of channels) {
      const source = resolveChannelSourceName(channel, state.samples);
      const label = canonicalLabel(channel.label);
      const context = `${filename} / ${label} / ${source}`;
      const row = available.get(key(filename, label, source))?.shift();
      if (row === undefined) {
        report(`Missing mapping for ${context}. Check Runs & Files.`, -1, fileColumn, filename);
        continue;
      }
      function compare(name: string, expected: string, occurrence = 0) {
        if (row === undefined || !present(name)) return;
        const index = positions.get(name)![occurrence];
        const actual = rows[row][index];
        if (actual !== expected) {
          report(`${context}: expected “${expected}”${occurrence ? ' in column occurrence ' + (occurrence + 1) : ''}, found “${actual ?? '(missing)'}”.`,
            row, name, actual ?? null);
        }
      }
      compare('comment[fraction identifier]', String(file.fractionId ?? 1));
      compare('comment[technical replicate]', String(file.technicalReplicate ?? 1));
      compare('comment[file uri]', dataFileUri(file) || 'not available');
      const pool = channel.role === 'pooled';
      const indices = pool ? channel.pooledSampleIndices || [] : channel.sampleIndex == null ? [] : [channel.sampleIndex];
      const members = indices.map(i => samples.get(i)).filter((s): s is WizardSampleEntry => !!s);
      const warn = (name: string, reason: string) => {
        const id = JSON.stringify([source, indices, name]);
        if (warned.has(id)) return;
        warned.add(id);
        report(`Review pool ${source}: ${reason}. Check Samples & Groups and Runs & Files.`, row, name, cell(row, name), 'warning');
      };
      if (pool && !members.length) warn(sourceColumn, 'no members were identified');
      if (!pool && members.length) compare('characteristics[biological replicate]', String(members[0].biologicalReplicate));
      for (const {name} of attributes) {
        if (isSampleNameMirrorColumn(name)) {
          compare(name, source);
          continue;
        }
        const values = members.map(s => assigned(s, name));
        if (!values.some(v => v !== undefined)) continue; // Legacy field without a structured assignment.
        if (pool && !values.every(v => v === values[0])) {
          const definition = schema.get(name);
          const complete = values.every(v => v && v !== 'not available');
          const expected = complete && definition && !templateFieldError(definition, 'pooled') ? 'pooled' : 'not available';
          compare(name, expected);
          warn(name, members.map((s,i) => s.sourceName + ' = ' + (values[i] ?? 'unassigned')).join(', '));
        } else if (values[0] !== undefined) compare(name, values[0]);
      }
      for (const factor of factors) {
        const name = `factor value[${factor.name.trim().toLowerCase()}]`;
        const shared = factor.values.length === 1 ? factor.values[0] : '';
        if (factor.scope === 'run') compare(name, run.factorValues?.[factor.name]?.trim() || shared || 'not available');
        else {
          const values = members.map(s => factor.sourceCharacteristic ? assigned(s, factor.sourceCharacteristic)
            : s.factorValues?.[factor.name]?.trim() || shared);
          const same = values.every(v => v === values[0]);
          compare(name, same && values[0] ? values[0] : 'not available');
          if (pool && !same) warn(name, 'members belong to different study groups');
        }
      }
      for (const [name, field] of Object.entries(state.protocolFields || {})) {
        if (!present(name)) continue;
        const id = field.allChoiceId ?? field.assignments[file.fileName];
        const choice = field.choices.find(c => c.id === id);
        const count = Math.max(positions.get(name)!.length, Array.isArray(choice?.value) ? choice.value.length : 1);
        for (let i = 0; i < count; i++) compare(name, serializeProtocolValue(choice?.value, i), i);
      }
    }
  }
  for (const bucket of available.values()) for (const row of bucket) {
    report('Unexpected or duplicated mapping. Check Runs & Files.', row, fileColumn, cell(row, fileColumn));
  }
  return issues;
}
