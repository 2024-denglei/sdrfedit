import type { WizardAction } from '../models/assistant';
import type { WizardState } from '../models/wizard';
import { buildWizardExpansionRows, dataFileName } from '../models/wizard';
import { protocolField, protocolChoiceForFile, serializeProtocolValue } from './protocol-fields';

export const MAPPINGS = 'Sample and file mappings';
export interface AnnotationChange {
  field: string;
  time: string;
  operation: string;
  changes: { target: string; before: string; after: string }[];
  reasoning: string;
  citations: WizardAction['citations'];
}

export function reviewField(op: string, args: unknown[], protocolName?: string): string | undefined {
  if (protocolName) return protocolName;
  if (op === 'setSampleCharacteristicValue') return String(args[1]);
  if (['addCharacteristicChoice','applyCharacteristicDraft','applyRoundRobin'].includes(op)) return String(args[0]);
  if (['setLabelConfig','applyRunsFilesPlan','autoPackSamplesIntoRuns','replaceWithUnassignedFileNames',
       'assignDataFilesToRun','assignFilesToRunsByName','setSourceNames','autoGenerateSourceNames','setSampleCount'].includes(op)) return MAPPINGS;
  return undefined;
}

function fieldValues(state: WizardState, field: string): Map<string, string> {
  const values = new Map<string,string>();
  if (field === MAPPINGS) {
    for (const f of state.dataFiles) values.set(dataFileName(f.fileName), 'Unassigned');
    if (state.dataFiles.length) for (const row of buildWizardExpansionRows(state)) {
      const key = dataFileName(row.fileName);
      const prior = values.get(key);
      const members = row.pooledSampleIndices?.map(i => state.samples.find(s => s.index === i)?.sourceName).join(', ');
      const description = `${row.label} → ${row.sourceName}${members ? ' ('+members+')' : ''} · fraction ${row.fractionId}, repeat ${row.technicalReplicate}`;
      values.set(key, prior && prior !== 'Unassigned' ? prior+' / '+description : description);
    }
  } else if (field.startsWith('characteristics[')) {
    const options = state.characteristicChoices[field] || [];
    for (const sample of state.samples) {
      const value = sample.characteristicValues?.[field] ?? (options.length === 1 ? options[0].value : '');
      values.set(`#${sample.index} ${sample.sourceName}`, value);
    }
    values.set('Candidate values', options.map(c => c.value).join(', '));
  } else {
    const protocol = protocolField(state,field);
    for (const f of state.dataFiles) {
      const choice = protocolChoiceForFile(protocol,f.fileName);
      const value = choice?.value;
      const rendered = Array.isArray(value)
        ? value.map((_,index) => serializeProtocolValue(value, index)).join(' · ')
        : value === undefined ? '' : serializeProtocolValue(value);
      values.set(dataFileName(f.fileName), rendered);
    }
  }
  return values;
}

/** Only citations attached to this operation are associated with the change. */
export function annotationChange(before: WizardState, after: WizardState, field: string, action: WizardAction): AnnotationChange | null {
  const oldValues = fieldValues(before,field);
  const newValues = fieldValues(after,field);
  const changes = Array.from(new Set([...oldValues.keys(), ...newValues.keys()]), target => ({
    target, before: oldValues.get(target) || '', after: newValues.get(target) || '',
  })).filter(c => c.before !== c.after);
  if (!changes.length) return null;
  return { field, changes, operation: action.op, time: new Date().toISOString(),
    reasoning: action.reasoning || '', citations: (action.citations || []).map(({source,title,anchor,snippet,url}) => ({
      source, title, anchor, snippet, url: url && /^https?:\/\//i.test(url) ? url.split(/[?#]/,1)[0] : null,
    })) };
}
