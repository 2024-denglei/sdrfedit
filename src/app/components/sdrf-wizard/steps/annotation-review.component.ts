import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { WizardStateService } from '../../../core/services/wizard-state.service';
import type { ValidationError } from '../../../core/services/pyodide-validator.service';
import { MAPPINGS } from '../../../core/utils/annotation-review';
import { protocolColumns } from '../../../core/utils/protocol-fields';
import { buildWizardExpansionRows, dataFileName, isSampleNameMirrorColumn, isWizardSkippedCharacteristic } from '../../../core/models/wizard';

@Component({
  selector: 'wizard-annotation-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <details class="review" (toggle)="mappingOpen.set($any($event.target).open)">
      <summary>Sample and file mappings · {{ wizard.state().dataFiles.length }} files</summary>
      @if (mappingOpen()) {
        <p>Find a sample, pool member, raw file or channel to see its assignments.</p>
        <input type="search" aria-label="Filter mappings" placeholder="Sample, file or channel" [value]="query()"
          (input)="query.set($any($event.target).value); limit.set(25)" />
        <p>{{ matches().length }} matching rows</p>
        @for (row of matches().slice(0,limit()); track $index) {
          <div class="change">
            <strong>{{ row.source }} {{ row.members }}</strong>
            <div>{{ row.channel }} · F{{ row.fraction }} · T{{ row.replicate }}</div>
            <span>→ {{ row.file }}</span>
          </div>
        }
        @if (matches().length > limit()) {
          <button type="button" (click)="limit.set(limit()+25)">Show 25 more</button>
        }
        <button type="button" (click)="wizard.goToStep(2)">Edit in Runs &amp; Files</button>
      }
    </details>
    <details class="review">
      <summary>AI changes &amp; evidence · {{ history().length }} actions · {{ locks().length }} locked</summary>
      <p>Review applied changes by field. Locks prevent assistant edits to the entire field. You can still edit it manually.</p>
      <div class="controls">
        <select aria-label="Review field" [value]="field()" (change)="field.set($any($event.target).value)">
          <option value="">All fields</option>
          @for (name of fields(); track name) {
            <option [value]="name">{{ locks().includes(name) ? 'Locked · ' : '' }}{{ name }}</option>
          }
        </select>
        @if (field()) {
          <button type="button" (click)="wizard.toggleAiLock(field())">
            {{ locks().includes(field()) ? 'Unlock AI edits' : 'Lock AI edits' }}
          </button>
        }
        <button type="button" (click)="download()">Download review report</button>
      </div>
      <p>History shows values at the time of each action. Check the preview for later edits.</p>
      @for (entry of history(); track $index) {
        <details class="entry">
          <summary>{{ entry.field }} · {{ entry.changes.length }} changes</summary>
          <small>{{ entry.time }} · {{ entry.operation }}</small>
          @for (change of entry.changes; track $index) {
            <div class="change">
              <strong>{{ change.target }}</strong>
              <del>{{ change.before || '(empty)' }}</del>
              <span>→ {{ change.after || '(empty)' }}</span>
            </div>
          }
          @if (entry.reasoning) { <p>{{ entry.reasoning }}</p> }
          @for (citation of entry.citations; track $index) {
            <p><strong>{{ citation.source }}</strong> ·
              @if (citation.url) {
                <a [href]="citation.url" target="_blank" rel="noopener noreferrer">{{ citation.title }}</a>
              } @else { {{ citation.title }} }
              {{ citation.anchor }} {{ citation.snippet }}
            </p>
          } @empty { <p>No citation attached to this action. Verify against the original source.</p> }
          <button type="button" (click)="edit(entry.field)">Review in wizard</button>
        </details>
      } @empty { <p>No recorded AI changes for this selection.</p> }
    </details>
  `,
  styles: [`
    .review { margin-bottom: 12px; padding: 14px; border: 1px solid #cbd5e1; border-radius: 8px; color: #24364c; font-size: 13px; overflow-wrap: anywhere; }
    summary { cursor: pointer; font-weight: 600; line-height: 1.5; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; }
    button, select, input { font: inherit; padding: 6px 10px; border: 1px solid #a8bdce; color: #174967; background: white; border-radius: 5px; max-width: 100%; cursor: pointer; }
    button:hover { background: #eef7fb; }
    .entry { padding: 10px 0; border-top: 1px solid #dce5ed; }
    .change { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; padding: 6px; background: #f7fafc; }
    del { color: #913a30; }
    .change span { color: #176342; }
    @media(max-width: 540px) { .change { grid-template-columns: 1fr; } }
  `],
})
export class AnnotationReviewComponent {
  readonly wizard = inject(WizardStateService);
  readonly issues = input.required<ValidationError[]>();
  readonly status = input.required<string>();
  readonly field = signal('');
  readonly query = signal('');
  readonly limit = signal(25);
  readonly mappingOpen = signal(false);
  readonly mappings = computed(() => {
    const state = this.wizard.state();
    const names = new Map(state.samples.map(s => [s.index, s.sourceName]));
    return buildWizardExpansionRows(state).map(row => ({
      source: row.sourceName, file: dataFileName(row.fileName), channel: row.label,
      fraction: row.fractionId, replicate: row.technicalReplicate,
      members: row.pooledSampleIndices?.length ? '(' + row.pooledSampleIndices.map(i => names.get(i)).join(', ') + ')' : '',
    }));
  });
  readonly matches = computed(() => {
    const text = this.query().trim().toLowerCase();
    return this.mappings().filter(row => !text ||
      [row.source, row.file, row.channel, row.members].some(value => value.toLowerCase().includes(text)));
  });
  readonly locks = computed(() => this.wizard.state().aiLockedFields || []);
  readonly fields = computed(() => {
    const state = this.wizard.state();
    return [...new Set([MAPPINGS, ...this.locks(), ...state.characteristicColumns
      .filter(c => !isSampleNameMirrorColumn(c.name) && !isWizardSkippedCharacteristic(c.name) && c.name !== 'characteristics[material type]')
      .map(c => c.name), ...protocolColumns(state).map(c => c.name),
      ...(state.annotationChanges || []).map(c => c.field)])];
  });
  readonly history = computed(() => (this.wizard.state().annotationChanges || [])
    .filter(c => !this.field() || c.field === this.field()).reverse());

  edit(name: string) {
    this.wizard.goToStep(name === MAPPINGS ? 2 : name.startsWith('characteristics[') ? 1 : 3);
  }

  download() {
    const state = this.wizard.state();
    const report = {
      accession: state.projectAccession, snapshot: state.templateSnapshotId, templates: state.selectedTemplates,
      generatedAt: new Date().toISOString(), status: this.status(), issues: this.issues(),
      lockedFields: this.locks(), appliedAiChanges: state.annotationChanges || [],
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type:'application/json'}));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = (state.projectAccession || 'wizard') + '.review.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
