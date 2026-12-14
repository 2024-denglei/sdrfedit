import { PROTOCOL_COLUMNS, protocolChoiceForFile, protocolOutputValue } from '../utils/protocol-fields';
/**
 * Wizard Generator Service
 *
 * Converts WizardState into an SdrfTable structure.
 */

import { templateFieldValue } from '../utils/template-fields';
import { dataFileName, dataFileUri } from '../utils/data-file-reference';

import { Injectable } from '@angular/core';
import {
  WizardState,
  canonicalLabel,
  assayNameForFile,
  WizardModification,
  WizardFactor,
  factorCandidates,
  resolveFactorValue,
  resolveRunFactorValue,
  templateFieldError,
  WizardExpansionRow,
  WizardSampleEntry,
  SDRF_SPEC_VERSION,
  formatSdrfSemver,
  getSampleTemplateId,
  getDefaultMaterialType,
  isHumanTemplate,
  isCellLineTemplate,
  hasCellLinesExperiment,
  getSpecialtyCharacteristicKey,
  isWizardSkippedCharacteristic,
  isSampleNameMirrorColumn,
  materializeSampleFieldsFromChoices,
  buildWizardExpansionRows,
  buildModifiersFromExpansion,
} from '../models/wizard';
import { SdrfTable, createEmptyTable } from '../models/sdrf-table';
import { SdrfColumn, ColumnType, Modifier } from '../models/sdrf-column';

@Injectable({ providedIn: 'root' })
export class WizardGeneratorService {
  private expansionRows: WizardExpansionRow[] = [];

  /**
   * Generate an SdrfTable from wizard state.
   */
  generate(state: WizardState): SdrfTable {
    state = materializeSampleFieldsFromChoices(state);
    this.expansionRows = buildWizardExpansionRows(state);
    const table = createEmptyTable(Math.max(1, this.expansionRows.length));
    let columnPosition = 0;
    const sampleTemplate = getSampleTemplateId(state);
    const experiments = state.experimentTemplates || [];

    table.columns.push(this.createSourceNameColumn(state, columnPosition++));

    const charCols = (state.characteristicColumns || []).filter(
      c => !isWizardSkippedCharacteristic(c.name)
    );

    const names = new Set<string>();
    if (!charCols.length) {
      for (const key of ['organism', 'disease', 'organism part']) names.add(`characteristics[${key}]`);
      if (isHumanTemplate(sampleTemplate)) {
        names.add('characteristics[sex]');
        names.add('characteristics[age]');
      }
      if (hasCellLinesExperiment(state) || isCellLineTemplate(sampleTemplate)) names.add('characteristics[cell line]');
    }
    names.add('characteristics[material type]');
    for (const meta of charCols) {
      if (meta.requirement === 'required' || this.hasCharacteristicOutputValue(state, meta.name)) names.add(meta.name);
    }
    for (const name of ['characteristics[strain/breed]', 'characteristics[developmental stage]']) {
      if (this.hasCharacteristicOutputValue(state, name)) names.add(name);
    }
    for (const { columnName } of state.dynamicColumnDefaults) {
      if (columnName.startsWith('characteristics[') && !isWizardSkippedCharacteristic(columnName)) names.add(columnName);
    }
    for (const factor of state.factors) {
      if (factor.enabled && factor.sourceCharacteristic) names.add(factor.sourceCharacteristic);
    }
    for (const name of names) {
      table.columns.push(name === 'characteristics[material type]'
        ? this.createMaterialTypeColumn(sampleTemplate, experiments, columnPosition++)
        : this.createCharacteristicColumn(state, name, columnPosition++));
    }

    // Biological replicate
    table.columns.push(this.createBiologicalReplicateColumn(state, columnPosition++));

    // Assay / technology (data section — use comment priority for column ordering)
    table.columns.push(this.createAssayNameColumn(state, columnPosition++));
    table.columns.push(this.createTechnologyTypeColumn(columnPosition++));

    // Technical columns (always emit tech replicate — SDRF requires the column even when all = 1)
    table.columns.push(this.createFractionColumn(state, columnPosition++));
    table.columns.push(this.createLabelColumn(state, columnPosition++));
    table.columns.push(this.createDataAcquisitionMethodColumn(state, columnPosition++));
    table.columns.push(this.createTechnicalReplicateColumn(state, columnPosition++));

    // Instrument & Protocol
    table.columns.push(this.createInstrumentColumn(state, columnPosition++));
    table.columns.push(this.createCleavageAgentColumn(state, columnPosition++));

    // Recommended search parameters: omit unfilled columns, preserve explicit unknowns.
    for (const [name, tolerance] of [
      ['precursor mass tolerance', state.precursorMassTolerance],
      ['fragment mass tolerance', state.fragmentMassTolerance],
    ]) {
      if (!tolerance?.trim()) continue;
      table.columns.push({
        name: `comment[${name}]`, type: 'comment',
        value: tolerance.trim(), modifiers: [],
        columnPosition: columnPosition++, isRequired: false,
      });
    }

    // Modifications
    for (const mod of state.modifications) {
      table.columns.push(this.createModificationColumn(mod, columnPosition++));
    }

    // Data file
    table.columns.push(this.createDataFileColumn(state, columnPosition++));

    // Versioning metadata
    table.columns.push(this.createSdrfVersionColumn(columnPosition++));
    for (const templateCol of this.createSdrfTemplateColumns(state, columnPosition)) {
      table.columns.push(templateCol);
      columnPosition++;
    }

    // Factor values (after data section)
    for (const factor of state.factors.filter(f => f.enabled && f.name.trim())) {
      table.columns.push(this.createFactorColumn(state, factor, columnPosition++));
    }

    if (state.templateSnapshotId) this.applyEffectiveSchema(table, state);
    this.applyProtocolAssignments(table, state);
    this.applyFileLocations(table);
    const accession = state.projectAccession?.match(/^PXD\d+$/i)?.[0]?.toUpperCase();
    if (accession) table.metadata = { ...table.metadata, filename: `${accession}.sdrf.tsv` };
    return table;
  }

  private findSample(state: WizardState, sampleIndex?: number): WizardSampleEntry | undefined {
    if (sampleIndex == null) return undefined;
    return state.samples.find(s => s.index === sampleIndex);
  }

  /** Build modifiers from expansion rows; omit values equal to defaultValue when provided. */
  private modsFromRows(
    getValue: (row: WizardExpansionRow) => string,
    defaultValue?: string
  ): { value: string; modifiers: Modifier[] } {
    const built = buildModifiersFromExpansion(this.expansionRows, getValue, defaultValue);
    return {
      value: built.value,
      modifiers: built.modifiers as Modifier[],
    };
  }

  private termOrStringValue(
    value: { label: string } | string | null | undefined,
    fallback = 'not available'
  ): string {
    if (value == null) return fallback;
    if (typeof value === 'string') return value;
    return value.label.toLowerCase();
  }

  // ============ Column Generators ============

  private createSourceNameColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(r => r.sourceName);
    return {
      name: 'source name',
      type: 'source_name',
      value: value || state.samples[0]?.sourceName || '',
      modifiers,
      columnPosition: position,
      isRequired: true,
    };
  }

  /** Per-sample assignments take precedence over legacy drafts and shared defaults. */
  private createCharacteristicColumn(state: WizardState, name: string, position: number): SdrfColumn {
    const definition = state.effectiveColumns?.find(c => c.name === name);
    const choices = state.characteristicChoices[name];
    const samples = new Map(state.samples.map(sample => [sample.index, sample]));
    const unknown = 'not available';
    const key = getSpecialtyCharacteristicKey(name);
    const legacyValue = (sample?: WizardSampleEntry): string => {
      switch (key) {
        case 'organism': return this.termOrStringValue(sample?.organism || state.organism);
        case 'disease': return this.termOrStringValue(sample?.disease || state.disease);
        case 'organism part': return this.termOrStringValue(sample?.organismPart || state.organismPart);
        case 'age': return sample?.age || state.defaultAge;
        case 'sex': return sample?.sex || state.defaultSex || '';
        case 'cell line': return sample?.cellLine || state.defaultCellLine || 'not applicable';
        case 'strain/breed': return state.strainBreed;
        case 'developmental stage': return state.developmentalStage;
        default: return '';
      }
    };
    const shared = choices?.length === 1 ? choices[0].value : undefined;
    const fallback = choices ? shared || unknown :
      state.dynamicColumnDefaults.find(d => d.columnName === name)?.value.trim() ||
      legacyValue() || definition?.default || unknown;
    const valueFor = (index?: number): string => {
      const sample = index == null ? undefined : samples.get(index);
      const assigned = sample?.characteristicValues?.[name];
      if (assigned !== undefined) return assigned.trim() || unknown;
      if (choices) return shared || unknown;
      return sample?.customCharacteristics?.[name]?.trim() || legacyValue(sample) || fallback;
    };
    const pooled = definition && !templateFieldError(definition, 'pooled') ? 'pooled' : unknown;
    const values = this.modsFromRows(row => {
      if (isSampleNameMirrorColumn(name)) return row.sourceName;
      if (row.role !== 'pooled') return valueFor(row.sampleIndex);
      const members = row.pooledSampleIndices || [];
      if (!members.length || members.some(i => !samples.has(i))) return unknown;
      const memberValues = members.map(valueFor);
      if (memberValues.every(value => value === memberValues[0])) return memberValues[0];
      return memberValues.includes(unknown) ? unknown : pooled;
    });
    return {
      name, type: 'characteristics', columnPosition: position,
      value: values.value || fallback, modifiers: values.modifiers,
      isRequired: definition?.requirement === 'required' || ['organism', 'disease', 'organism part'].includes(key || ''),
      ...(key === 'organism' ? { ontologyType: 'ncbitaxon' as const } :
        key === 'disease' ? { ontologyType: 'mondo' as const } :
        key === 'organism part' ? { ontologyType: 'uberon' as const } : {}),
    };
  }

  private createMaterialTypeColumn(
    sampleTemplate: string | null,
    experimentTemplates: string[],
    position: number
  ): SdrfColumn {
    return {
      name: 'characteristics[material type]',
      type: 'characteristics',
      value: getDefaultMaterialType(sampleTemplate, experimentTemplates),
      modifiers: [],
      columnPosition: position,
      isRequired: true,
    };
  }

  private createBiologicalReplicateColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(r => String(r.biologicalReplicate));
    return {
      name: 'characteristics[biological replicate]',
      type: 'characteristics',
      value: value || '1',
      modifiers,
      columnPosition: position,
    };
  }

  private createAssayNameColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(row => assayNameForFile(row.fileName));
    return {
      name: 'assay name',
      type: 'comment',
      value: value || 'assay',
      modifiers,
      columnPosition: position,
      isRequired: true,
    };
  }

  private createTechnologyTypeColumn(position: number): SdrfColumn {
    return {
      name: 'technology type',
      type: 'comment',
      value: 'proteomic profiling by mass spectrometry',
      modifiers: [],
      columnPosition: position,
      isRequired: true,
    };
  }

  private createDataAcquisitionMethodColumn(state: WizardState, position: number): SdrfColumn {
    const method = state.acquisitionMethod || 'dda';

    const byMethod: Record<string, string> = {
      dia: 'NT=Data-independent acquisition;AC=PRIDE:0000450',
      dda: 'NT=Data-dependent acquisition;AC=PRIDE:0000627',
      prm: 'NT=Parallel reaction monitoring;AC=PRIDE:0000629',
      srm: 'NT=Selected reaction monitoring;AC=PRIDE:0000630',
    };
    const value = byMethod[method] || byMethod['dda'];

    return {
      name: 'comment[proteomics data acquisition method]',
      type: 'comment',
      value,
      modifiers: [],
      columnPosition: position,
      isRequired: true,
    };
  }

  private createFractionColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(r => String(r.fractionId));
    const allOne = this.expansionRows.length === 0 || this.expansionRows.every(r => r.fractionId === 1);
    return {
      name: 'comment[fraction identifier]',
      type: 'comment',
      value: value || '1',
      modifiers: allOne ? [] : modifiers,
      columnPosition: position,
      isRequired: true,
    };
  }

  private createLabelColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(r => canonicalLabel(r.label));
    const allSame =
      this.expansionRows.length === 0 ||
      this.expansionRows.every(r => r.label === this.expansionRows[0].label);
    return {
      name: 'comment[label]',
      type: 'comment',
      value: value || 'label free sample',
      modifiers: allSame ? [] : modifiers,
      columnPosition: position,
      isRequired: true,
    };
  }

  private createTechnicalReplicateColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(r => String(r.technicalReplicate));
    return {
      name: 'comment[technical replicate]',
      type: 'comment',
      value: value || '1',
      modifiers,
      columnPosition: position,
      isRequired: true,
    };
  }

  private createInstrumentColumn(state: WizardState, position: number): SdrfColumn {
    let value = 'not available';
    if (state.instrument) {
      value = state.instrument.id
        ? `NT=${state.instrument.label};AC=${state.instrument.id}`
        : state.instrument.label;
    }

    return {
      name: 'comment[instrument]',
      type: 'comment',
      value,
      modifiers: [],
      columnPosition: position,
      isRequired: true,
      ontologyType: 'ms',
    };
  }

  private createCleavageAgentColumn(state: WizardState, position: number): SdrfColumn {
    let value = 'not available';
    if (state.cleavageAgent) {
      value = `NT=${state.cleavageAgent.name};AC=${state.cleavageAgent.msAccession}`;
    }

    return {
      name: 'comment[cleavage agent details]',
      type: 'comment',
      value,
      modifiers: [],
      columnPosition: position,
      isRequired: true,
    };
  }

  private createModificationColumn(mod: WizardModification, position: number): SdrfColumn {
    // Spec order: NT → AC → remaining keys (MT, TA, PP, ...)
    const parts = [`NT=${mod.name}`];
    if (mod.unimodAccession) {
      parts.push(`AC=${mod.unimodAccession}`);
    }
    parts.push(`MT=${mod.type}`);
    parts.push(`TA=${mod.targetAminoAcids}`);
    if (mod.position) {
      parts.push(`PP=${mod.position}`);
    }

    return {
      name: 'comment[modification parameters]',
      type: 'comment',
      value: parts.join(';'),
      modifiers: [],
      columnPosition: position,
      isRequired: true,
    };
  }

  private createDataFileColumn(state: WizardState, position: number): SdrfColumn {
    const { value, modifiers } = this.modsFromRows(r => dataFileName(r.fileName));
    return {
      name: 'comment[data file]',
      type: 'comment',
      value: value || 'data.raw',
      modifiers,
      columnPosition: position,
      isRequired: true,
    };
  }

  /** File names and locations are per-file metadata, never shared protocol defaults. */
  private applyFileLocations(table: SdrfTable): void {
    const dataColumn = table.columns.find(column => column.name === 'comment[data file]');
    if (dataColumn) Object.assign(dataColumn, this.modsFromRows(row => dataFileName(row.fileName)));

    const uriIndex = table.columns.findIndex(column => column.name === 'comment[file uri]');
    if (uriIndex >= 0 || this.expansionRows.some(row => !!dataFileUri(row))) {
      const column: SdrfColumn = {
        name: 'comment[file uri]', type: 'comment',
        ...this.modsFromRows(row => dataFileUri(row) || 'not available'),
        columnPosition: 0, isRequired: uriIndex >= 0 && !!table.columns[uriIndex].isRequired,
      };
      if (uriIndex >= 0) table.columns[uriIndex] = column;
      else {
        // Preserve known repository locations even when a template omits this optional column.
        const dataIndex = table.columns.findIndex(c => c.name === 'comment[data file]');
        const factorIndex = table.columns.findIndex(c => c.type === 'factor_value');
        table.columns.splice(dataIndex >= 0 ? dataIndex + 1 : factorIndex >= 0 ? factorIndex : table.columns.length, 0, column);
      }
    }
    table.columns.forEach((column, index) => { column.columnPosition = index; });
  }

  private createSdrfVersionColumn(position: number): SdrfColumn {
    // Validator expects semantic version with leading "v" (e.g. v3.0.0), not 3.0.0
    return {
      name: 'comment[sdrf version]',
      type: 'comment',
      value: formatSdrfSemver(SDRF_SPEC_VERSION),
      modifiers: [],
      columnPosition: position,
    };
  }

  private createSdrfTemplateColumns(state: WizardState, startPosition: number): SdrfColumn[] {
    const refs = state.leafTemplateRefs || [];
    return refs.map((ref, i) => ({
      name: 'comment[sdrf template]', type: 'comment' as ColumnType,
      value: `${ref.name} ${formatSdrfSemver(ref.version)}`,
      modifiers: [], columnPosition: startPosition + i,
    }));
  }

  private applyEffectiveSchema(table: SdrfTable, state: WizardState): void {
    if (!state.effectiveColumns?.length || !state.leafTemplateRefs?.length) {
      throw new Error('Resolve the selected template snapshot before generating SDRF.');
    }
    const existing = table.columns;
    const columns: SdrfColumn[] = [];
    for (const definition of state.effectiveColumns) {
      const explicit = state.dynamicTemplateValues?.[definition.name];
      const defaultValue = templateFieldValue(state, definition);
      let adapted = existing.filter(c => c.name === definition.name);
      // Technology type is governed by the template enum, never by the legacy MS default.
      if (definition.name === 'technology type') adapted = [];
      if (definition.name === 'comment[instrument]' && !state.instrument) adapted = [];
      if (definition.name === 'comment[cleavage agent details]' && !state.cleavageAgent) adapted = [];
      if ((explicit !== undefined && !definition.name.startsWith('characteristics[')) || !adapted.length) {
        if (defaultValue || definition.requirement === 'required') {
          columns.push({ name: definition.name,
            type: definition.name.startsWith('characteristics[') ? 'characteristics' : definition.name === 'source name' ? 'source_name' : 'comment',
            value: defaultValue, modifiers: [], columnPosition: 0,
            isRequired: definition.requirement === 'required' });
        }
      } else {
        for (const column of adapted) {
          columns.push({ ...column, isRequired: definition.requirement === 'required',
            value: column.type !== 'characteristics' && column.value === 'not available' && defaultValue ? defaultValue : column.value });
        }
      }
    }
    columns.push(...existing.filter(c => c.type === 'factor_value'));
    const priority = (c: SdrfColumn) => c.type === 'source_name' ? 0 : c.type === 'characteristics' ? 1 : c.name === 'assay name' ? 2 : c.name === 'technology type' ? 3 : c.type === 'factor_value' ? 5 : 4;
    columns.sort((a, b) => priority(a) - priority(b));
    table.columns = columns.map((column, columnPosition) => ({ ...column, columnPosition }));
    table.metadata = { ...table.metadata, templateSnapshotId: state.templateSnapshotId,
      templateRefs: state.leafTemplateRefs };
  }

  /** Expand raw-file assignments to every SDRF channel row belonging to that file. */
  private applyProtocolAssignments(table: SdrfTable, state: WizardState): void {
    for (const [name, field] of Object.entries(state.protocolFields || {})) {
      const definition = state.effectiveColumns?.find(c => c.name === name);
      if (state.templateSnapshotId && !definition) continue;
      const used = this.expansionRows.map(row => protocolChoiceForFile(field, row.fileName)?.value);
      const hasValue = used.some(value => value !== undefined);
      const existingIndex = table.columns.findIndex(column => column.name === name);
      const insertionIndex = existingIndex < 0 ? table.columns.length : existingIndex;
      table.columns = table.columns.filter(column => column.name !== name);
      if (!hasValue && definition?.requirement !== 'required') continue;
      const count = name === PROTOCOL_COLUMNS.modifications
        ? Math.max(1, ...used.map(value => Array.isArray(value) ? value.length : 0)) : 1;
      const columns: SdrfColumn[] = Array.from({ length: count }, (_, index) => ({
        name, type: 'comment',
        ...this.modsFromRows(row => protocolOutputValue(state, name, row.fileName, index)),
        columnPosition: 0, isRequired: definition?.requirement === 'required',
        ...(name === PROTOCOL_COLUMNS.instrument ? { ontologyType: 'ms' as const } : {}),
      }));
      table.columns.splice(insertionIndex, 0, ...columns);
    }
    table.columns.forEach((column, index) => { column.columnPosition = index; });
  }

  private createFactorColumn(
    state: WizardState,
    factor: WizardFactor,
    position: number
  ): SdrfColumn {
    const name = `factor value[${factor.name.trim().toLowerCase()}]`;
    const candidates = factorCandidates(state, factor);
    const defaultValue = candidates.length === 1 ? candidates[0] : 'not available';
    const modifiers = this.modsFromRows(row => {
      if (factor.scope === 'run') return resolveRunFactorValue(state.msRuns.find(run => run.id === row.runId), factor) || 'not available';
      if (row.role === 'pooled') {
        const values = (row.pooledSampleIndices || []).map(i => {
          const member = this.findSample(state, i);
          return member ? resolveFactorValue(state, member, factor) : '';
        });
        return values[0] && values.every(v => v === values[0]) ? values[0] : 'not available';
      }
      const sample = this.findSample(state, row.sampleIndex);
      return sample ? resolveFactorValue(state, sample, factor) || 'not available' : 'not available';
    }, defaultValue).modifiers;

    return {
      name,
      type: 'factor_value',
      value: defaultValue,
      modifiers,
      columnPosition: position,
    };
  }

  private hasCharacteristicOutputValue(state: WizardState, columnName: string): boolean {
    if (state.samples.some(sample => !!sample.characteristicValues?.[columnName]?.trim())) return true;
    const key = getSpecialtyCharacteristicKey(columnName);
    switch (key) {
      case 'organism':
        return !!(
          state.organism ||
          state.samples.some(s => !!s.organism)
        );
      case 'disease':
        return !!(
          (typeof state.disease === 'string' && state.disease.trim()) ||
          (typeof state.disease === 'object' && state.disease?.label) ||
          state.samples.some(s => !!s.disease)
        );
      case 'organism part':
        return !!(
          (typeof state.organismPart === 'string' && state.organismPart.trim()) ||
          (typeof state.organismPart === 'object' && state.organismPart?.label) ||
          state.samples.some(s => !!s.organismPart)
        );
      case 'sex':
        return !!(state.defaultSex || state.samples.some(s => !!s.sex));
      case 'age':
        return !!(state.defaultAge?.trim() || state.samples.some(s => !!s.age?.trim()));
      case 'cell line':
        return !!(
          state.defaultCellLine?.trim() ||
          state.samples.some(s => !!s.cellLine?.trim())
        );
      case 'strain/breed':
        return !!state.strainBreed?.trim();
      case 'developmental stage':
        return !!state.developmentalStage?.trim();
      default: {
        const def = state.dynamicColumnDefaults.find(d => d.columnName === columnName);
        if (def?.value?.trim()) return true;
        return state.samples.some(
          s => !!s.customCharacteristics?.[columnName]?.trim()
        );
      }
    }
  }
}
