import { Component, Input, Output, EventEmitter, inject, signal, OnDestroy, OnChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TemplateService, AttributeTerm } from '../../../core/services/template.service';
import { WizardStateService } from '../../../core/services/wizard-state.service';

@Component({
  selector: 'wizard-template-ontology-input', standalone: true, imports: [FormsModule],
  template: `
    <label [attr.for]="'ontology-' + column">Search a template-approved term</label>
    <div class="search-row"><input [id]="'ontology-' + column" type="search" [ngModel]="query()" (ngModelChange)="change($event)"
      (keydown.enter)="search()" placeholder="Enter a name or accession…" autocomplete="off" />
      <button type="button" (click)="search()" [disabled]="busy() || !query().trim()">Search</button></div>
    <button type="button" (click)="valueEntered.emit(query().trim())" [disabled]="busy() || !query().trim()">Use entered value</button>
    <p role="status">{{ busy() ? 'Checking template ontology constraints…' : message() }}</p>
    @if (results().length) {
      <div class="results" aria-label="Ontology search results">
        @for (term of results(); track term.id) {
          <button type="button" (click)="choose(term)">{{ term.label }} <small>{{ term.id }}</small></button>
        }
      </div>
    }
  `,
  styles: [`:host { display:block; min-width:0; } label {font-size:12px;color:#475569;} .search-row{display:flex;gap:8px;margin-top:6px;} input{min-width:0;flex:1;} input,button{font:inherit;font-size:13px;padding:9px;border:1px solid #cbd5e1;border-radius:6px;background:white;} button{cursor:pointer;} p{font-size:12px;color:#64748b;margin:6px 0;} .results{max-height:220px;overflow-y:auto;} .results button{display:block;text-align:left;width:100%;margin:4px 0;overflow-wrap:anywhere;} small{color:#64748b;} button:focus-visible,input:focus-visible{outline:2px solid #2563eb;}`],
})
export class TemplateOntologyInputComponent implements OnDestroy, OnChanges {
  @Input({required:true}) column = '';
  @Output() valueEntered = new EventEmitter<string>();
  @Output() termSelected = new EventEmitter<AttributeTerm>();
  private readonly templates = inject(TemplateService);
  private readonly wizard = inject(WizardStateService);
  readonly query = signal(''); readonly results = signal<AttributeTerm[]>([]);
  readonly busy = signal(false); readonly message = signal('');
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  change(query: string): void {
    this.query.set(query); this.message.set(''); this.generation++; this.results.set([]); this.busy.set(false);
    clearTimeout(this.timer);
    if (query.trim().length >= 2) this.timer = setTimeout(() => void this.search(), 350);
  }
  async search(): Promise<void> {
    clearTimeout(this.timer);
    const generation = ++this.generation, query = this.query().trim(), column = this.column;
    if (!query) return;
    const state = this.wizard.getState();
    this.busy.set(true); this.message.set(''); this.results.set([]);
    try {
      if (!state.templateSnapshotId) throw new Error('Select and resolve templates before searching.');
      const terms = await this.templates.searchAttribute(state.templateSnapshotId, state.selectedTemplates || [], column, query);
      if (generation !== this.generation || column !== this.column) return;
      this.results.set(terms);
      if (!terms.length) this.message.set('No matching term satisfies this attribute’s template rules.');
    } catch (error) {
      if (generation === this.generation) this.message.set(error instanceof Error ? error.message : 'Search unavailable. Try again.');
    } finally { if (generation === this.generation) this.busy.set(false); }
  }
  choose(term: AttributeTerm): void { this.termSelected.emit(term); this.change(''); }
  ngOnChanges(): void { this.change(''); }
  ngOnDestroy(): void { this.generation++; clearTimeout(this.timer); }
}
