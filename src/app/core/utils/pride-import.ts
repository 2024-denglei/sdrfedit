import type { WizardAction } from '../models/assistant';
import type { WizardDataFile } from '../models/wizard';
import type { PrideCatalogue } from '../services/pride-archive.service';

const IMPORT = 'replaceWithUnassignedFileNames';

function referencedNames(action: WizardAction): string[] {
  const value = action.args[0];
  if (action.op === IMPORT) {
    if (!Array.isArray(value)) throw new Error('Expected a list of RAW file names for import.');
    return value;
  }
  if (action.op === 'applyRunsFilesPlan') {
    const plan = value as { groups?: { files?: { fileName: string }[] }[] };
    return plan.groups?.flatMap(group => group.files?.map(file => file.fileName) ?? []) ?? [];
  }
  if (action.op === 'assignFilesToRunsByName' && Array.isArray(value)) {
    return value.flatMap(([, files]) => files.map((row: string | unknown[]) => Array.isArray(row) ? row[0] : row));
  }
  return [];
}

/** Complete the automatic batch before registration so review, undo and replay see the same actions. */
export async function verifiedPrideActions(
  actions: WizardAction[], files: WizardDataFile[], load: () => Promise<PrideCatalogue>
): Promise<WizardAction[]> {
  const existing = new Set(files.map(file => file.fileName.trim()));
  const names = new Set(actions.flatMap(referencedNames).map(name => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Every RAW file needs an exact, non-empty name.');
    return name.trim();
  }));
  const missing = [...names].filter(name => !existing.has(name));
  const remaining = actions.filter(action => action.op !== IMPORT);
  // Ignore redundant pool replacements, including any model-supplied download URLs.
  if (!missing.length) return remaining;
  const { accession, fileNames, fileUrls } = await load();
  const verified = new Set(fileNames);
  const unknown = missing.filter(name => !verified.has(name));
  if (unknown.length) {
    throw new Error(`Missing from the PRIDE RAW list for ${accession}: ${unknown.join(', ')}. Check the exact names in Runs & Files. No files were changed.`);
  }
  const unassigned = files.filter(file => !file.runId).map(file => file.fileName);
  if (files.length && remaining.some(action => action.op === 'assignDataFilesToRun')) {
    throw new Error('Importing files could change row numbers. Use exact file names for assignments in Runs & Files.');
  }
  const urls = Object.fromEntries(missing.filter(name => Object.hasOwn(fileUrls, name)).map(name => [name, fileUrls[name]]));
  const label = `Import ${missing.length} verified RAW file name(s) from ${accession}`;
  return [{
    step: 'runs-files', op: IMPORT, args: [[...unassigned, ...missing], urls],
    label, confidence: 'high', reasoning: 'Verified against the PRIDE file list before grouping. Existing files are kept.',
    citations: [{ source: 'pride', title: accession, snippet: label,
      url: `https://www.ebi.ac.uk/pride/archive/projects/${accession}` }],
  }, ...remaining];
}
